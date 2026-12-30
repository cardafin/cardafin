// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Notification settings, payment events and the watcher's cursors, in SQL.
// Runs on SQLite and Postgres (store.contract.ts checks both).
//
// The promises that matter:
//   * `record` inserts an event once per (profile, transaction) and says
//     whether this call was the one that did — two workers, or one worker
//     restarted halfway, cannot both be told "new";
//   * `claimEmail` hands the right to send the email to exactly one caller;
//   * `confirm` moves seen → confirmed once, and says whether it did.

import type { Assets } from "../../core/assets.ts";
import type { Network } from "../../core/network.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { PaymentEvent, PaymentEventLog, PaymentPhase } from "../../ports/payment-events.ts";

/** How a profile wants to hear about payments. */
export type NotifySettings = {
  ownerId: string;
  /** Email each payment to the profile's email. */
  email: boolean;
  /** Say nothing about ADA-only payments smaller than this. A payment carrying a token is always worth a line. */
  minLovelace: bigint;
  /** The wallets to tell about: "all", or the chosen wallet ids. */
  wallets: "all" | string[];
  updatedAt: number;
};

export const DEFAULT_NOTIFY_SETTINGS = (ownerId: string): NotifySettings => ({ ownerId, email: true, minLovelace: 0n, wallets: "all", updatedAt: 0 });

export type EventStatus = PaymentPhase | "gone";

/** A payment event as stored: the event, and what has been done about it. */
export type StoredEvent = Omit<PaymentEvent, "phase" | "confirmations" | "network" | "id" | "href"> & {
  status: EventStatus;
  confirmedAt: number | null;
  emailedAt: number | null;
};

/** What the watcher knew of one profile's view of one account: the transactions with coins there, by where they sit. */
export type Cursor = {
  ownerId: string;
  rewardAddress: string;
  /** Transactions holding coins on addresses found through the stake key. */
  base: string[];
  /** The same for each address with no stake key, kept apart because those are not all looked at every round. */
  apart: Record<string, string[]>;
  startedAt: number;
  lookedAt: number;
};

type SettingsRow = { owner_id: string; email_on: number; min_lovelace: string; wallets: string; updated_at: number };
type EventRow = {
  owner_id: string;
  tx_hash: string;
  reward_address: string;
  account_index: number | null;
  wallet_id: string;
  wallet_name: string;
  assets: string;
  outputs: string;
  from_account_id: string | null;
  from_username: string | null;
  from_address: string | null;
  note: string | null;
  block: number | null;
  at: number;
  seen_at: number;
  status: string;
  confirmed_at: number | null;
  quiet: number;
  emailed_at: number | null;
};
type CursorRow = { owner_id: string; reward_address: string; known: string; started_at: number; looked_at: number };

const assetsToJson = (a: Assets): string => JSON.stringify(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()])));
const assetsFromJson = (text: string): Assets => {
  try {
    return Object.fromEntries(Object.entries(JSON.parse(text) as Record<string, string>).map(([k, v]) => [k, BigInt(v)]));
  } catch {
    return {};
  }
};
type Out = PaymentEvent["outputs"][number];
const outputsToJson = (outputs: readonly Out[]): string => JSON.stringify(outputs.map((o) => ({ address: o.address, outputIndex: o.outputIndex, assets: JSON.parse(assetsToJson(o.assets)) as unknown })));
const outputsFromJson = (text: string): Out[] => {
  try {
    return (JSON.parse(text) as { address: string; outputIndex: number; assets: Record<string, string> }[]).map((o) => ({ address: o.address, outputIndex: o.outputIndex, assets: assetsFromJson(JSON.stringify(o.assets)) }));
  } catch {
    return [];
  }
};
const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toSettings = (r: SettingsRow): NotifySettings => {
  let wallets: NotifySettings["wallets"] = "all";
  if (r.wallets !== "all") {
    try {
      const list = JSON.parse(r.wallets) as unknown;
      if (Array.isArray(list)) wallets = list.filter((w): w is string => typeof w === "string");
    } catch {
      wallets = "all";
    }
  }
  return { ownerId: r.owner_id, email: Number(r.email_on) === 1, minLovelace: /^\d+$/.test(r.min_lovelace) ? BigInt(r.min_lovelace) : 0n, wallets, updatedAt: Number(r.updated_at) };
};

const toEvent = (r: EventRow): StoredEvent => ({
  accountId: r.owner_id,
  txHash: r.tx_hash,
  assets: assetsFromJson(r.assets),
  outputs: outputsFromJson(r.outputs),
  wallet: { id: r.wallet_id, name: r.wallet_name },
  account: { rewardAddress: r.reward_address, index: numOrNull(r.account_index) },
  from: { accountId: r.from_account_id, username: r.from_username, address: r.from_address },
  note: r.note,
  block: numOrNull(r.block),
  at: Number(r.at),
  seenAt: Number(r.seen_at),
  quiet: Number(r.quiet) === 1,
  status: r.status === "confirmed" ? "confirmed" : r.status === "gone" ? "gone" : "seen",
  confirmedAt: numOrNull(r.confirmed_at),
  emailedAt: numOrNull(r.emailed_at),
});

/** The receipt for a transaction, as a path on this site. */
export const receiptPath = (txHash: string): string => `/history?open=${txHash}`;

/** A stored event as the port's event, for a listener or a list. */
export function toPaymentEvent(e: StoredEvent, network: Network, tipBlock: number | null = null): PaymentEvent {
  const { status, confirmedAt: _confirmedAt, emailedAt: _emailedAt, ...rest } = e;
  return {
    ...rest,
    id: `${e.txHash}:${e.accountId}`,
    phase: status === "confirmed" ? "confirmed" : "seen",
    network,
    confirmations: tipBlock !== null && e.block !== null ? Math.max(0, tipBlock - e.block) : 0,
    href: receiptPath(e.txHash),
  };
}

export class SqlNotificationStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  // --- settings ----------------------------------------------------------------------------

  async settings(ownerId: string): Promise<NotifySettings> {
    const [row] = await this.#db.query<SettingsRow>("SELECT * FROM notify_settings WHERE owner_id = $1", [ownerId]);
    return row ? toSettings(row) : DEFAULT_NOTIFY_SETTINGS(ownerId);
  }

  async saveSettings(s: Omit<NotifySettings, "updatedAt">, now: number): Promise<NotifySettings> {
    const [row] = await this.#db.query<SettingsRow>(
      `INSERT INTO notify_settings (owner_id, email_on, min_lovelace, wallets, updated_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (owner_id) DO UPDATE SET email_on = excluded.email_on, min_lovelace = excluded.min_lovelace, wallets = excluded.wallets, updated_at = excluded.updated_at
       RETURNING *`,
      [s.ownerId, s.email ? 1 : 0, s.minLovelace.toString(), s.wallets === "all" ? "all" : JSON.stringify(s.wallets), now],
    );
    if (!row) throw new Error("the notification settings could not be saved");
    return toSettings(row);
  }

  // --- events ------------------------------------------------------------------------------

  /**
   * Record a payment. True if this call recorded it; false if it was there
   * already (then nothing is changed, and nobody is to be told again).
   */
  async record(e: Omit<StoredEvent, "status" | "confirmedAt" | "emailedAt">): Promise<boolean> {
    const rows = await this.#db.query(
      `INSERT INTO notify_events (owner_id, tx_hash, reward_address, account_index, wallet_id, wallet_name, assets, outputs,
         from_account_id, from_username, from_address, note, block, at, seen_at, status, confirmed_at, quiet, emailed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'seen', NULL, $16, NULL)
       ON CONFLICT (owner_id, tx_hash) DO NOTHING RETURNING tx_hash`,
      [
        e.accountId,
        e.txHash,
        e.account.rewardAddress,
        e.account.index,
        e.wallet.id,
        e.wallet.name,
        assetsToJson(e.assets),
        outputsToJson(e.outputs),
        e.from.accountId,
        e.from.username,
        e.from.address,
        e.note,
        e.block,
        e.at,
        e.seenAt,
        e.quiet ? 1 : 0,
      ],
    );
    return rows.length === 1;
  }

  /**
   * The same transaction also paid another account of the same profile: add
   * those outputs to the event already there. Nobody is told twice.
   */
  async addOutputs(ownerId: string, txHash: string, outputs: readonly Out[]): Promise<void> {
    await this.#db.transaction(async (tx) => {
      const [row] = await tx.query<EventRow>("SELECT * FROM notify_events WHERE owner_id = $1 AND tx_hash = $2", [ownerId, txHash]);
      if (!row) return;
      const have = outputsFromJson(row.outputs);
      const fresh = outputs.filter((o) => !have.some((h) => h.outputIndex === o.outputIndex));
      if (fresh.length === 0) return;
      const all = [...have, ...fresh].sort((a, b) => a.outputIndex - b.outputIndex);
      const total: Assets = {};
      for (const o of all) for (const [unit, q] of Object.entries(o.assets)) total[unit] = (total[unit] ?? 0n) + q;
      await tx.query("UPDATE notify_events SET outputs = $3, assets = $4 WHERE owner_id = $1 AND tx_hash = $2", [ownerId, txHash, outputsToJson(all), assetsToJson(total)]);
    });
  }

  async get(ownerId: string, txHash: string): Promise<StoredEvent | undefined> {
    const [row] = await this.#db.query<EventRow>("SELECT * FROM notify_events WHERE owner_id = $1 AND tx_hash = $2", [ownerId, txHash]);
    return row ? toEvent(row) : undefined;
  }

  /** One profile's events first seen after `since`, newest first. Quiet ones only when asked for. */
  async list(ownerId: string, opts: { since?: number; limit?: number; quiet?: boolean } = {}): Promise<StoredEvent[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 50, 200));
    const rows = await this.#db.query<EventRow>(
      `SELECT * FROM notify_events WHERE owner_id = $1 AND seen_at > $2 AND status <> 'gone' ${opts.quiet ? "" : "AND quiet = 0"} ORDER BY seen_at DESC, tx_hash LIMIT ${limit}`,
      [ownerId, opts.since ?? 0],
    );
    return rows.map(toEvent);
  }

  /** Events seen and not yet confirmed, oldest first: the watcher's to-do list. */
  async unconfirmed(limit = 200): Promise<StoredEvent[]> {
    return (await this.#db.query<EventRow>(`SELECT * FROM notify_events WHERE status = 'seen' ORDER BY seen_at, tx_hash LIMIT ${Math.max(1, Math.min(limit, 1000))}`)).map(toEvent);
  }

  /** seen → confirmed. True if this call did it. */
  async confirm(ownerId: string, txHash: string, block: number | null, now: number): Promise<boolean> {
    return (
      await this.#db.query("UPDATE notify_events SET status = 'confirmed', confirmed_at = $3, block = COALESCE($4, block) WHERE owner_id = $1 AND tx_hash = $2 AND status = 'seen' RETURNING tx_hash", [ownerId, txHash, now, block])
    ).length === 1;
  }

  /** The transaction is no longer on chain (rolled back): the event stops being shown. True if this call did it. */
  async markGone(ownerId: string, txHash: string): Promise<boolean> {
    return (await this.#db.query("UPDATE notify_events SET status = 'gone' WHERE owner_id = $1 AND tx_hash = $2 AND status = 'seen' RETURNING tx_hash", [ownerId, txHash])).length === 1;
  }

  /** Take the right to email this event. True for exactly one caller, ever. */
  async claimEmail(ownerId: string, txHash: string, now: number): Promise<boolean> {
    return (await this.#db.query("UPDATE notify_events SET emailed_at = $3 WHERE owner_id = $1 AND tx_hash = $2 AND emailed_at IS NULL RETURNING tx_hash", [ownerId, txHash, now])).length === 1;
  }

  // --- cursors -----------------------------------------------------------------------------

  async cursor(ownerId: string, rewardAddress: string): Promise<Cursor | undefined> {
    const [row] = await this.#db.query<CursorRow>("SELECT * FROM notify_cursors WHERE owner_id = $1 AND reward_address = $2", [ownerId, rewardAddress]);
    if (!row) return undefined;
    let known: { base?: unknown; apart?: unknown } = {};
    try {
      known = JSON.parse(row.known) as typeof known;
    } catch {
      known = {};
    }
    const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    const apart: Record<string, string[]> = {};
    if (known.apart && typeof known.apart === "object") for (const [address, hashes] of Object.entries(known.apart as Record<string, unknown>)) apart[address] = list(hashes);
    return { ownerId: row.owner_id, rewardAddress: row.reward_address, base: list(known.base), apart, startedAt: Number(row.started_at), lookedAt: Number(row.looked_at) };
  }

  async saveCursor(c: Cursor): Promise<void> {
    await this.#db.query(
      `INSERT INTO notify_cursors (owner_id, reward_address, known, started_at, looked_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (owner_id, reward_address) DO UPDATE SET known = excluded.known, looked_at = excluded.looked_at`,
      [c.ownerId, c.rewardAddress, JSON.stringify({ base: c.base, apart: c.apart }), c.startedAt, c.lookedAt],
    );
  }

  /** Cursors for accounts a profile no longer has: gone with them. */
  async dropCursor(ownerId: string, rewardAddress: string): Promise<void> {
    await this.#db.query("DELETE FROM notify_cursors WHERE owner_id = $1 AND reward_address = $2", [ownerId, rewardAddress]);
  }

  async cursorKeys(): Promise<{ ownerId: string; rewardAddress: string }[]> {
    return (await this.#db.query<{ owner_id: string; reward_address: string }>("SELECT owner_id, reward_address FROM notify_cursors")).map((r) => ({ ownerId: r.owner_id, rewardAddress: r.reward_address }));
  }
}

/** The `PaymentEventLog` port, for a module that shows a person their news. */
export class SqlPaymentEventLog implements PaymentEventLog {
  readonly #store: SqlNotificationStore;
  readonly #network: Network;

  constructor(db: SqlDatabase, network: Network) {
    this.#store = new SqlNotificationStore(db);
    this.#network = network;
  }

  async recent(accountId: string, since: number, limit = 50): Promise<PaymentEvent[]> {
    return (await this.#store.list(accountId, { since, limit })).map((e) => toPaymentEvent(e, this.#network));
  }
}
