// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Token policies and mints in SQL.

import { randomBytes } from "node:crypto";

import type { NativeScript } from "../../core/native-script.ts";
import type { SqlDatabase } from "../../ports/database.ts";

export type MintStatus = "open" | "minted" | "expired" | "cancelled";

export type PolicyRecord = {
  policyId: string;
  ownerId: string;
  script: NativeScript;
  keyHash: string;
  lockedAfterSlot: number | null;
  lockedAfterAt: number | null;
  payFrom: string;
  createdAt: number;
};

/** One thing a mint makes, with what was typed about it. */
export type MintItem = {
  unit: string;
  /** The asset name, as text. */
  name: string;
  quantity: string;
  description?: string;
  image?: string;
  url?: string;
  collection?: string;
};

/** What cardafin keeps about a token made here, registry-style. */
export type TokenDetails = {
  unit: string;
  ownerId: string;
  policyId: string;
  kind: "token" | "nft";
  name: string;
  ticker: string | null;
  decimals: number;
  description: string | null;
  /** A link, or a small picture as a data URI. */
  image: string | null;
  url: string | null;
  /** The collection an NFT was made in, if any. */
  collection: string | null;
  createdAt: number;
  updatedAt: number;
};

export type MintRecord = {
  id: string;
  ownerId: string;
  policyId: string;
  script: NativeScript;
  unit: string;
  /** Positive mints, negative burns. */
  quantity: bigint;
  kind: "token" | "nft";
  name: string;
  ticker: string | null;
  decimals: number;
  payFrom: string;
  status: MintStatus;
  bodyHex: string;
  auxHex: string | null;
  fee: bigint;
  txHash: string | null;
  createdAt: number;
  expiresAt: number;
  /** Everything this mint makes, when it is more than `quantity` of `unit` alone, with the details typed. */
  items?: MintItem[] | null;
};

type PolicyRow = { policy_id: string; owner_id: string; script: string; key_hash: string; locked_after_slot: number | null; locked_after_at: number | null; pay_from: string; created_at: number };
type MintRow = {
  id: string; owner_id: string; policy_id: string; script: string; unit: string; quantity: string; kind: string; name: string; ticker: string | null; decimals: number;
  pay_from: string; status: string; body_hex: string; aux_hex: string | null; fee: number | string; tx_hash: string | null; created_at: number; expires_at: number; items?: string | null;
};
type DetailsRow = { unit: string; owner_id: string; policy_id: string; kind: string; name: string; ticker: string | null; decimals: number | string; description: string | null; image: string | null; url: string | null; collection: string | null; created_at: number | string; updated_at: number | string };

const num = (v: number | string | null): number | null => (v === null ? null : Number(v));

const toPolicy = (r: PolicyRow): PolicyRecord => ({
  policyId: r.policy_id,
  ownerId: r.owner_id,
  script: JSON.parse(r.script) as NativeScript,
  keyHash: r.key_hash,
  lockedAfterSlot: num(r.locked_after_slot),
  lockedAfterAt: num(r.locked_after_at),
  payFrom: r.pay_from,
  createdAt: Number(r.created_at),
});

const toMint = (r: MintRow): MintRecord => ({
  id: r.id,
  ownerId: r.owner_id,
  policyId: r.policy_id,
  script: JSON.parse(r.script) as NativeScript,
  unit: r.unit,
  quantity: BigInt(r.quantity),
  kind: r.kind === "nft" ? "nft" : "token",
  name: r.name,
  ticker: r.ticker,
  decimals: Number(r.decimals),
  payFrom: r.pay_from,
  status: r.status as MintStatus,
  bodyHex: r.body_hex,
  auxHex: r.aux_hex,
  fee: BigInt(r.fee),
  txHash: r.tx_hash,
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  items: r.items ? (JSON.parse(r.items) as MintItem[]) : null,
});

const toDetails = (r: DetailsRow): TokenDetails => ({
  unit: r.unit,
  ownerId: r.owner_id,
  policyId: r.policy_id,
  kind: r.kind === "nft" ? "nft" : "token",
  name: r.name,
  ticker: r.ticker,
  decimals: Number(r.decimals),
  description: r.description,
  image: r.image,
  url: r.url,
  collection: r.collection,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});

export class SqlTokenStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  newId(): string {
    return `mint_${randomBytes(9).toString("base64url")}`;
  }

  async policies(ownerId: string): Promise<PolicyRecord[]> {
    return (await this.#db.query<PolicyRow>("SELECT * FROM token_policies WHERE owner_id = $1 ORDER BY created_at", [ownerId])).map(toPolicy);
  }

  async policy(policyId: string): Promise<PolicyRecord | undefined> {
    const [row] = await this.#db.query<PolicyRow>("SELECT * FROM token_policies WHERE policy_id = $1", [policyId]);
    return row ? toPolicy(row) : undefined;
  }

  /** Kept once something was minted under it. The first record stands. */
  async savePolicy(p: PolicyRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_policies (policy_id, owner_id, script, key_hash, locked_after_slot, locked_after_at, pay_from, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (policy_id) DO NOTHING`,
      [p.policyId, p.ownerId, JSON.stringify(p.script), p.keyHash, p.lockedAfterSlot, p.lockedAfterAt, p.payFrom, p.createdAt],
    );
  }

  async insertMint(m: MintRecord): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_mints (id, owner_id, policy_id, script, unit, quantity, kind, name, ticker, decimals, pay_from, status, body_hex, aux_hex, fee, tx_hash, created_at, expires_at, items)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)`,
      [m.id, m.ownerId, m.policyId, JSON.stringify(m.script), m.unit, m.quantity.toString(), m.kind, m.name, m.ticker, m.decimals, m.payFrom, m.status, m.bodyHex, m.auxHex, Number(m.fee), m.txHash, m.createdAt, m.expiresAt, m.items ? JSON.stringify(m.items) : null],
    );
  }

  async mint(id: string): Promise<MintRecord | undefined> {
    const [row] = await this.#db.query<MintRow>("SELECT * FROM token_mints WHERE id = $1", [id]);
    return row ? toMint(row) : undefined;
  }

  async mints(ownerId: string): Promise<MintRecord[]> {
    return (await this.#db.query<MintRow>("SELECT * FROM token_mints WHERE owner_id = $1 ORDER BY created_at", [ownerId])).map(toMint);
  }

  async setStatus(id: string, status: MintStatus, txHash: string | null = null): Promise<void> {
    await this.#db.query("UPDATE token_mints SET status = $2, tx_hash = COALESCE($3, tx_hash) WHERE id = $1", [id, status, txHash]);
  }

  async expireStale(now: number): Promise<void> {
    await this.#db.query("UPDATE token_mints SET status = 'expired' WHERE status = 'open' AND expires_at <= $1", [now]);
  }

  async openCount(ownerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number }>("SELECT COUNT(*) AS n FROM token_mints WHERE owner_id = $1 AND status = 'open'", [ownerId]);
    return Number(row?.n ?? 0);
  }

  // --- details ---------------------------------------------------------------------------

  /** Kept when a token is first made; a later mint of the same unit does not overwrite what was edited since. */
  async saveDetailsOnce(d: TokenDetails): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_details (unit, owner_id, policy_id, kind, name, ticker, decimals, description, image, url, collection, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) ON CONFLICT (unit) DO NOTHING`,
      [d.unit, d.ownerId, d.policyId, d.kind, d.name, d.ticker, d.decimals, d.description, d.image, d.url, d.collection, d.createdAt, d.updatedAt],
    );
  }

  /** Change what may change: ticker, description, picture, link. Only the maker's own. */
  async updateDetails(ownerId: string, unit: string, patch: { ticker: string | null; description: string | null; image: string | null; url: string | null }, now: number): Promise<void> {
    await this.#db.query("UPDATE token_details SET ticker = $3, description = $4, image = $5, url = $6, updated_at = $7 WHERE unit = $1 AND owner_id = $2", [unit, ownerId, patch.ticker, patch.description, patch.image, patch.url, now]);
  }

  async details(unit: string): Promise<TokenDetails | undefined> {
    const [row] = await this.#db.query<DetailsRow>("SELECT * FROM token_details WHERE unit = $1", [unit]);
    return row ? toDetails(row) : undefined;
  }

  async detailsOf(ownerId: string): Promise<TokenDetails[]> {
    return (await this.#db.query<DetailsRow>("SELECT * FROM token_details WHERE owner_id = $1 ORDER BY created_at, unit", [ownerId])).map(toDetails);
  }

  /** The details kept for these units; all of them when `units` is undefined. */
  async detailsFor(units?: readonly string[]): Promise<TokenDetails[]> {
    if (units === undefined) return (await this.#db.query<DetailsRow>("SELECT * FROM token_details ORDER BY created_at, unit")).map(toDetails);
    const out: TokenDetails[] = [];
    for (let i = 0; i < units.length; i += 200) {
      const part = units.slice(i, i + 200);
      const marks = part.map((_, k) => `$${k + 1}`).join(", ");
      out.push(...(await this.#db.query<DetailsRow>(`SELECT * FROM token_details WHERE unit IN (${marks})`, [...part])).map(toDetails));
    }
    return out;
  }

  // --- a person's own sorting -----------------------------------------------------------

  async setShelf(ownerId: string, unit: string, aside: boolean, now: number): Promise<void> {
    await this.#db.query(
      `INSERT INTO token_shelf (owner_id, unit, aside, updated_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (owner_id, unit) DO UPDATE SET aside = excluded.aside, updated_at = excluded.updated_at`,
      [ownerId, unit, aside ? 1 : 0, now],
    );
  }

  /** unit → put aside (true) or kept with your coins (false). Units never sorted are absent. */
  async shelf(ownerId: string): Promise<Map<string, boolean>> {
    const rows = await this.#db.query<{ unit: string; aside: number | string }>("SELECT unit, aside FROM token_shelf WHERE owner_id = $1", [ownerId]);
    return new Map(rows.map((r) => [r.unit, Number(r.aside) === 1]));
  }
}
