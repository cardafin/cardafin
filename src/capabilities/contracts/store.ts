// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Where the stand-in keeps its contracts, who is a party to each, and what a
// person opened last. In memory, or in SQL (the same on SQLite and Postgres:
// store.contract.ts runs against both).

import type { SqlDatabase } from "../../ports/database.ts";
import type { OutRef } from "./ledger.ts";

/** Who holds something that moved: the contract itself, or a person by the two halves of their address. */
export type Holder = "contract" | { readonly key: string; readonly stake: string | null };

export type HistoryLine = {
  readonly at: number;
  readonly by: string;
  readonly action: string;
  readonly label: string;
  /** Who made the step: the key that signed, where they are paid, the stake part of their account, and their username ("@ben") if they had one then. Absent on lines written before this was kept, and on a step that was lost. */
  readonly who?: { readonly key: string; readonly payment: string; readonly stake: string; readonly name: string | null };
  /** What changed hands in the step. */
  readonly moved?: readonly { readonly unit: string; readonly quantity: string; readonly from: Holder; readonly to: Holder }[];
  /** On the step that ended it: what lay in the contract just before, unit → quantity. */
  readonly emptied?: Readonly<Record<string, string>>;
};

/**
 * A transaction was handed to the network and is not known to be in a block
 * yet. Until it is, the contract is written down as that transaction would
 * leave it, and nothing can be done with it; if it never arrives, the
 * contract is put back to `before`.
 */
export type Pending = {
  readonly txId: string;
  readonly sentAt: number;
  /** After this moment (ms) the transaction cannot be put in a block any more, with time over for the network to show it. */
  readonly deadAt: number;
  /** What the step is called, for the line that says it was lost. */
  readonly label: string;
  /** The contract as it was before this step; null when this transaction is the one that makes it. */
  readonly before: { readonly status: "open" | "over"; readonly own: OutRef; readonly datum: unknown; readonly value: Readonly<Record<string, string>>; readonly updatedAt: number; readonly history: readonly HistoryLine[] } | null;
};

export type Held = {
  readonly id: string;
  readonly kind: string;
  readonly status: "open" | "over";
  readonly own: OutRef;
  /** The terms, as the kind's own type, with whole numbers written "123n" so they survive JSON. */
  readonly datum: unknown;
  /** unit → quantity */
  readonly value: Readonly<Record<string, string>>;
  /** Key hashes and stake hashes of everybody who is, or was, a party. */
  readonly parties: readonly string[];
  readonly openedAt: number;
  readonly updatedAt: number;
  readonly history: readonly HistoryLine[];
  /** Lovelace that lies in it only because the network wants ADA beside a token: about ₳2 on the stand-in, what the network asked on a real one. Absent: ₳2. */
  readonly beside?: string;
  /** Only on a real network, and only while the last step's transaction is on its way. */
  readonly pending?: Pending;
  /** People the terms name by an address, as they were known on cardafin when it was made: "@judy". */
  readonly names?: readonly { readonly key: string; readonly stake: string | null; readonly name: string }[];
};

export type Seen = { readonly what: string; readonly at: number };

export interface ContractStore {
  save(held: Held): Promise<void>;
  get(id: string): Promise<Held | undefined>;
  /** Every contract one of these is a party to, the newest first. */
  of(who: readonly string[], limit: number): Promise<Held[]>;
  see(accountId: string, what: string, at: number): Promise<void>;
  seen(accountId: string, limit: number): Promise<Seen[]>;
}

/** Whole numbers have no JSON form. */
export const pack = (value: unknown): string => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}n` : v));
export const unpack = (text: string): unknown => JSON.parse(text, (_k, v) => (typeof v === "string" && /^-?[0-9]+n$/.test(v) ? BigInt(v.slice(0, -1)) : v));

export class MemoryContractStore implements ContractStore {
  readonly #held = new Map<string, string>();
  readonly #seen = new Map<string, Map<string, number>>();

  async save(held: Held): Promise<void> {
    this.#held.set(held.id, pack(held));
  }

  async get(id: string): Promise<Held | undefined> {
    const body = this.#held.get(id);
    return body === undefined ? undefined : (unpack(body) as Held);
  }

  async of(who: readonly string[], limit: number): Promise<Held[]> {
    const mine = [...this.#held.values()].map((b) => unpack(b) as Held).filter((h) => h.parties.some((p) => who.includes(p)));
    return mine.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1)).slice(0, limit);
  }

  async see(accountId: string, what: string, at: number): Promise<void> {
    const mine = this.#seen.get(accountId) ?? new Map<string, number>();
    mine.set(what, at);
    this.#seen.set(accountId, mine);
  }

  async seen(accountId: string, limit: number): Promise<Seen[]> {
    return [...(this.#seen.get(accountId) ?? [])].map(([what, at]) => ({ what, at })).sort((a, b) => b.at - a.at || (a.what < b.what ? -1 : 1)).slice(0, limit);
  }
}

export class SqlContractStore implements ContractStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async save(held: Held): Promise<void> {
    await this.#db.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO contracts_held (id, kind, status, body, opened_at, updated_at) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (id) DO UPDATE SET status = excluded.status, body = excluded.body, updated_at = excluded.updated_at`,
        [held.id, held.kind, held.status, pack(held), held.openedAt, held.updatedAt],
      );
      for (const who of new Set(held.parties)) await tx.query("INSERT INTO contracts_parties (id, who) VALUES ($1, $2) ON CONFLICT (id, who) DO NOTHING", [held.id, who]);
    });
  }

  async get(id: string): Promise<Held | undefined> {
    const [row] = await this.#db.query<{ body: string }>("SELECT body FROM contracts_held WHERE id = $1", [id]);
    return row ? (unpack(row.body) as Held) : undefined;
  }

  async of(who: readonly string[], limit: number): Promise<Held[]> {
    if (who.length === 0) return [];
    const marks = who.map((_, i) => `$${i + 1}`).join(", ");
    const rows = await this.#db.query<{ body: string }>(
      `SELECT body FROM contracts_held WHERE id IN (SELECT id FROM contracts_parties WHERE who IN (${marks})) ORDER BY updated_at DESC, id ASC LIMIT ${Math.trunc(limit)}`,
      [...who],
    );
    return rows.map((r) => unpack(r.body) as Held);
  }

  async see(accountId: string, what: string, at: number): Promise<void> {
    await this.#db.query("INSERT INTO contracts_seen (account_id, what, at) VALUES ($1, $2, $3) ON CONFLICT (account_id, what) DO UPDATE SET at = excluded.at", [accountId, what, at]);
  }

  async seen(accountId: string, limit: number): Promise<Seen[]> {
    const rows = await this.#db.query<{ what: string; at: number | string }>(`SELECT what, at FROM contracts_seen WHERE account_id = $1 ORDER BY at DESC, what ASC LIMIT ${Math.trunc(limit)}`, [accountId]);
    return rows.map((r) => ({ what: r.what, at: Number(r.at) }));
  }
}
