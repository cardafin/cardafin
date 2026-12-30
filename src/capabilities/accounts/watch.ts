// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The `WalletWatchSource` port, for the payment watcher: every stake account
// of every profile, with the addresses of each that no stake-key query can
// find (enterprise receive and change, derived from the account key as far
// as the account is tracked — and as far as one-time inbox addresses have
// been handed out), and who a payer is when cardafin can tell.
//
// The composition root hands it to the notifications module, which never
// learns how wallets or payments are kept.

import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Clock } from "../../ports/clock.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { WalletWatchSource, WatchedAccount } from "../../ports/payment-events.ts";
import type { AccountLinkStore } from "../../ports/sessions.ts";
import { TRACK_MAX } from "./discover.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { addressesFor } from "./service.ts";

/** A one-time address handed out this recently is one a payment is expected on. */
export const EXPECTING_FOR_MS = 24 * 60 * 60 * 1000;

type Row = {
  owner_id: string;
  reward_address: string;
  account_index: number | null;
  account_key: string | null;
  track_enterprise: number;
  track_enterprise_internal: number;
  created_at: number;
  wallet_id: string;
  wallet_name: string;
};

type Enterprise = WatchedAccount["enterprise"];

export class AccountsWatch implements WalletWatchSource {
  readonly #db: SqlDatabase;
  readonly #links: AccountLinkStore;
  readonly #payments: SqlPaymentStore;
  readonly #netId: 0 | 1;
  readonly #clock: Clock;
  /** Derived address lists, by account key and how far they go: derivation is the slow part, and these never change. */
  readonly #derived = new Map<string, Enterprise>();

  constructor(deps: { db: SqlDatabase; links: AccountLinkStore; network: Network; clock: Clock }) {
    this.#db = deps.db;
    this.#links = deps.links;
    this.#payments = new SqlPaymentStore(deps.db);
    this.#netId = networkId(deps.network);
    this.#clock = deps.clock;
  }

  #enterprise(keyHex: string, index: number, external: number, internal: number): Enterprise {
    const id = `${index}:${external}:${internal}:${keyHex}`;
    let list = this.#derived.get(id);
    if (!list) {
      const derived = addressesFor(keyHex, index, this.#netId);
      list = [
        ...derived.range("enterprise", "external", 0, external).map((d) => ({ address: d.address, role: "external" as const, index: d.index })),
        ...derived.range("enterprise", "internal", 0, internal).map((d) => ({ address: d.address, role: "internal" as const, index: d.index })),
      ];
      this.#derived.set(id, list);
      if (this.#derived.size > 5000) this.#derived.delete(this.#derived.keys().next().value!);
    }
    return list;
  }

  async watchedAccounts(): Promise<WatchedAccount[]> {
    const rows = await this.#db.query<Row>(
      `SELECT a.owner_id, a.reward_address, a.account_index, a.account_key, a.track_enterprise, a.track_enterprise_internal, a.created_at,
              g.id AS wallet_id, g.name AS wallet_name
       FROM stake_accounts a JOIN wallet_groups g ON g.id = a.group_id
       WHERE g.removed_at IS NULL
       ORDER BY a.owner_id, a.reward_address`,
    );
    // One-time inbox addresses: how far each inbox account has handed them out, and which are fresh.
    const since = this.#clock.now() - EXPECTING_FOR_MS;
    const reach = new Map<string, number>();
    for (const h of await this.#db.query<{ inbox_reward_address: string; top: number }>(
      "SELECT inbox_reward_address, MAX(inbox_index) AS top FROM payments WHERE inbox_reward_address IS NOT NULL AND inbox_index IS NOT NULL GROUP BY inbox_reward_address",
    )) {
      reach.set(h.inbox_reward_address, Number(h.top) + 1);
    }
    const fresh = new Map<string, Set<number>>();
    for (const h of await this.#db.query<{ inbox_reward_address: string; inbox_index: number }>(
      `SELECT inbox_reward_address, inbox_index FROM payments
       WHERE inbox_reward_address IS NOT NULL AND inbox_index IS NOT NULL AND created_at >= $1 AND status NOT IN ('expired', 'cancelled', 'finished')`,
      [since],
    )) {
      let set = fresh.get(h.inbox_reward_address);
      if (!set) fresh.set(h.inbox_reward_address, (set = new Set()));
      set.add(Number(h.inbox_index));
    }
    return rows.map((r) => {
      let enterprise: Enterprise = [];
      if (r.account_key) {
        const external = Math.min(TRACK_MAX, Math.max(Number(r.track_enterprise), reach.get(r.reward_address) ?? 0));
        try {
          enterprise = this.#enterprise(r.account_key, Number(r.account_index ?? 0), external, Math.min(TRACK_MAX, Number(r.track_enterprise_internal)));
        } catch {
          // A key that does not parse derives nothing; the account is still watched through its stake address.
          enterprise = [];
        }
      }
      const expected = fresh.get(r.reward_address);
      return {
        ownerId: r.owner_id,
        rewardAddress: r.reward_address,
        accountIndex: r.account_index === null ? null : Number(r.account_index),
        walletId: r.wallet_id,
        walletName: r.wallet_name,
        enterprise,
        expecting: expected ? enterprise.filter((e) => e.role === "external" && expected.has(e.index)).map((e) => e.address) : [],
        since: Number(r.created_at),
      };
    });
  }

  async payerOf(txHash: string, stakeAddresses: readonly string[], recipientId?: string): Promise<{ accountId: string; note: string | null } | null> {
    // A payment made here: cardafin submitted this very transaction for someone. Who paid, and the note they
    // wrote, are told to the person it was paid to — not to whoever else happens to be watching that account.
    const [made] = await this.#db.query<{ payer_id: string; note: string | null; recipient_id: string | null; to_address: string | null }>("SELECT payer_id, note, recipient_id, to_address FROM payments WHERE tx_hash = $1 AND kind = 'payment' ORDER BY created_at LIMIT 1", [txHash]);
    if (made && (recipientId === undefined || made.recipient_id === recipientId)) return { accountId: made.payer_id, note: made.note };
    // Paid to a plain address — one this very profile took to give to somebody (with a label, or a one-time one):
    // the payment was meant for them, so the payer and the note are theirs to know. Still not a watcher's.
    if (made && made.recipient_id === null && made.to_address !== null && recipientId !== undefined) {
      const shared = await this.#payments.sharedAddress(made.to_address);
      if (shared && shared.recipientId === recipientId) return { accountId: made.payer_id, note: made.note };
    }
    // Else a wallet linked to a profile — named only if that person lets themselves be found by username.
    for (const rewardAddress of stakeAddresses.slice(0, 5)) {
      const account = await this.#links.findByCredential({ kind: "wallet", rewardAddress });
      if (!account) continue;
      if ((await this.#payments.settings(account.accountId)).findByUsername) return { accountId: account.accountId, note: null };
    }
    return null;
  }
}
