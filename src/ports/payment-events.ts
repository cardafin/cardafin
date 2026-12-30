// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A payment arriving in one of a profile's wallets, as the payment watcher
// reports it — to the person (in the app, by email) and to anything else in
// this process that wants to know (the Websites area turns it into
// webhooks).
//
// The watcher looks at every address of every account of every wallet on a
// profile, so "a payment" is one transaction as it touched one account:
// everything it paid to that account's addresses, summed. One event per
// transaction per profile, ever: its `id` is the thing to de-duplicate on.
// It is reported twice — `seen` when the transaction is first found in a
// block, `confirmed` once it is deep enough not to be rolled back — and
// both reports carry the same id.
//
// This shape is a contract with other modules. Add fields; do not rename
// or remove them.

import type { Assets } from "../core/assets.ts";
import type { Network } from "../core/network.ts";

export type PaymentPhase = "seen" | "confirmed";

/** Who paid: a profile here when cardafin can tell, and the first address the money came from. */
export type PaymentSender = { readonly accountId: string | null; readonly username: string | null; readonly address: string | null };

export type PaymentEvent = {
  /** "<tx hash>:<profile account id>". The same for both phases. */
  readonly id: string;
  readonly phase: PaymentPhase;
  readonly network: Network;
  /** The profile that was paid (the sessions module's account id). */
  readonly accountId: string;
  readonly txHash: string;
  /** Everything the transaction paid to this account's addresses. */
  readonly assets: Assets;
  /** Where it landed, output by output. */
  readonly outputs: readonly { readonly address: string; readonly outputIndex: number; readonly assets: Assets }[];
  /** The wallet it arrived in, as the person named it. */
  readonly wallet: { readonly id: string; readonly name: string };
  /** The stake account of that wallet: its stake address and CIP-1852 account index ("/0"), when known. */
  readonly account: { readonly rewardAddress: string; readonly index: number | null };
  /**
   * Who paid, as far as cardafin can tell: a person here (by the payment
   * they made on cardafin, or by a wallet linked to their profile), else
   * the first address the money came from. Never an email.
   */
  readonly from: PaymentSender;
  /** A note the payer wrote on cardafin for this payment. Off chain. */
  readonly note: string | null;
  /** The block it is in, and that block's time (ms). Null where the chain reader cannot say. */
  readonly block: number | null;
  readonly at: number;
  /** When the watcher first saw it (ms). */
  readonly seenAt: number;
  /** Blocks on top of it when this report was made. */
  readonly confirmations: number;
  /** The receipt, as a path on this site: "/history?tx=<hash>". */
  readonly href: string;
  /**
   * True when the person's own settings say not to tell them (a wallet they
   * left out, an amount under their minimum). Other listeners still hear it.
   */
  readonly quiet: boolean;
};

export type PaymentListener = (event: PaymentEvent) => void | Promise<void>;

/** Where another module subscribes. Listeners run in this process; one that throws is logged and skipped. */
export interface PaymentFeed {
  /** Call `listener` for every payment event from now on. Returns how to stop. */
  onPayment(listener: PaymentListener): () => void;
}

/** What is already recorded, for a module that shows a person their news. */
export interface PaymentEventLog {
  /** Events for one profile first seen after `since` (ms), newest first; quiet ones left out. */
  recent(accountId: string, since: number, limit?: number): Promise<PaymentEvent[]>;
}

/** One stake account of one profile, as the watcher needs it. */
export type WatchedAccount = {
  readonly ownerId: string;
  readonly rewardAddress: string;
  readonly accountIndex: number | null;
  readonly walletId: string;
  readonly walletName: string;
  /**
   * Addresses of the account that carry no stake key (enterprise receive
   * and change), which no stake-address query finds: each is looked at on
   * its own. In derivation order, as far as the account is tracked. Empty
   * when cardafin has no account key.
   */
  readonly enterprise: readonly { readonly address: string; readonly role: "external" | "internal"; readonly index: number }[];
  /** Of those, the ones a payment is expected on now (one-time addresses handed out lately): looked at every round. */
  readonly expecting: readonly string[];
  /**
   * When the account came onto the profile (ms). A payment that arrived after
   * that and before the watcher's first look is news, not history. Absent:
   * whatever is there at the first look is where the watcher starts.
   */
  readonly since?: number;
};

/** The accounts module, as the watcher sees it. */
export interface WalletWatchSource {
  /** Every stake account of every profile that should be watched. */
  watchedAccounts(): Promise<WatchedAccount[]>;
  /**
   * Who sent a transaction, if cardafin knows: the payer of a payment made
   * here with this hash, else the profile one of these stake addresses is
   * linked to.
   *
   * `recipientId` is the profile being told. A payment's payer and note are
   * for the person who was paid: given a `recipientId`, the record of a
   * payment made here is used only if it was made to that profile. (Anyone
   * may watch any account by its public key; watching is not being paid.)
   */
  payerOf(txHash: string, stakeAddresses: readonly string[], recipientId?: string): Promise<{ accountId: string; note: string | null } | null>;
}
