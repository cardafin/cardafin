// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Payment requests in SQL: somebody asks to be paid — by one person (a
// @name), by whoever holds an email address, or by anyone with the link.
// Nothing is held or reserved by a request; it is a question, and the answer
// is an ordinary payment that names it. Runs on SQLite and Postgres
// (requests-store.contract.ts checks both).

import { randomBytes } from "node:crypto";

import type { Assets } from "../../core/assets.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import { assetsToJson } from "./payments-store.ts";

/**
 *   open      — waiting to be paid
 *   paid      — a payment that named it was sent
 *   declined  — the person asked said no
 *   cancelled — the asker took it back
 *   expired   — nobody answered in time
 */
export type RequestStatus = "open" | "paid" | "declined" | "cancelled" | "expired";

export type RequestTo = "username" | "email" | "anyone";

export type RequestRecord = {
  id: string;
  askerId: string;
  toKind: RequestTo;
  /** The profile asked, for a request to a @name. */
  toId: string | null;
  /** The address asked, for a request to an email (lowercase). Whose it is is never looked up when asking. */
  toEmail: string | null;
  assets: Assets;
  note: string | null;
  status: RequestStatus;
  /**
   * Never shown to the person asked: they blocked the asker. To the asker it is a request like any other
   * (so asking cannot be used to find out who blocked whom); it simply never gets an answer.
   */
  hidden: boolean;
  createdAt: number;
  expiresAt: number;
  closedAt: number | null;
  paidById: string | null;
  paymentId: string | null;
  txHash: string | null;
};

type Row = {
  id: string;
  asker_id: string;
  to_kind: string;
  to_id: string | null;
  to_email: string | null;
  assets: string;
  note: string | null;
  status: string;
  hidden: number | string;
  created_at: number | string;
  expires_at: number | string;
  closed_at: number | string | null;
  paid_by_id: string | null;
  payment_id: string | null;
  tx_hash: string | null;
};

const toRecord = (r: Row): RequestRecord => ({
  id: r.id,
  askerId: r.asker_id,
  toKind: r.to_kind === "username" || r.to_kind === "email" ? r.to_kind : "anyone",
  toId: r.to_id,
  toEmail: r.to_email,
  assets: Object.fromEntries(Object.entries(JSON.parse(r.assets) as Record<string, string>).map(([k, v]) => [k, BigInt(v)])),
  note: r.note,
  status: r.status as RequestStatus,
  hidden: Number(r.hidden) === 1,
  createdAt: Number(r.created_at),
  expiresAt: Number(r.expires_at),
  closedAt: r.closed_at === null ? null : Number(r.closed_at),
  paidById: r.paid_by_id,
  paymentId: r.payment_id,
  txHash: r.tx_hash,
});

export class SqlRequestStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  /** Long enough that a link cannot be guessed: it is the only thing a signed-out visitor needs. */
  newId(): string {
    return `req_${randomBytes(15).toString("base64url")}`;
  }

  async create(r: Pick<RequestRecord, "id" | "askerId" | "toKind" | "toId" | "toEmail" | "assets" | "note" | "hidden" | "createdAt" | "expiresAt">): Promise<RequestRecord> {
    const [row] = await this.#db.query<Row>(
      `INSERT INTO payment_requests (id, asker_id, to_kind, to_id, to_email, assets, note, status, hidden, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, $9, $10) RETURNING *`,
      [r.id, r.askerId, r.toKind, r.toId, r.toEmail, assetsToJson(r.assets), r.note, r.hidden ? 1 : 0, r.createdAt, r.expiresAt],
    );
    return toRecord(row!);
  }

  async get(id: string): Promise<RequestRecord | undefined> {
    const [row] = await this.#db.query<Row>("SELECT * FROM payment_requests WHERE id = $1", [id]);
    return row ? toRecord(row) : undefined;
  }

  /** Open requests past their time are over. */
  async expireStale(now: number): Promise<number> {
    return (await this.#db.query("UPDATE payment_requests SET status = 'expired', closed_at = expires_at WHERE status = 'open' AND expires_at < $1 RETURNING id", [now])).length;
  }

  /** What a profile asked for, newest first. */
  async askedBy(askerId: string, limit = 100): Promise<RequestRecord[]> {
    return (await this.#db.query<Row>("SELECT * FROM payment_requests WHERE asker_id = $1 ORDER BY created_at DESC, id LIMIT $2", [askerId, limit])).map(toRecord);
  }

  /**
   * What a profile is asked for: requests to it by name, and to any of its (lowercase) emails. Never the
   * hidden ones. Newest first.
   */
  async askedOf(toId: string, emails: readonly string[], limit = 100): Promise<RequestRecord[]> {
    const marks = emails.map((_, i) => `$${i + 3}`).join(", ");
    const byEmail = emails.length > 0 ? ` OR (to_kind = 'email' AND to_email IN (${marks}))` : "";
    return (
      await this.#db.query<Row>(
        `SELECT * FROM payment_requests WHERE hidden = 0 AND asker_id <> $1 AND ((to_kind = 'username' AND to_id = $1)${byEmail}) ORDER BY created_at DESC, id LIMIT $2`,
        [toId, limit, ...emails],
      )
    ).map(toRecord);
  }

  /** Open requests one profile has made to one person: asking again while one waits is the same question. */
  async countOpenBetween(askerId: string, toId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payment_requests WHERE asker_id = $1 AND to_id = $2 AND status = 'open'", [askerId, toId]);
    return Number(row?.n ?? 0);
  }

  /** Open requests to a person from everybody but these askers (the ones the person knows). */
  async countOpenToFromOthers(toId: string, known: readonly string[]): Promise<number> {
    const marks = known.map((_, i) => `$${i + 2}`).join(", ");
    const [row] = await this.#db.query<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM payment_requests WHERE to_id = $1 AND status = 'open' AND hidden = 0${known.length > 0 ? ` AND asker_id NOT IN (${marks})` : ""}`,
      [toId, ...known],
    );
    return Number(row?.n ?? 0);
  }

  /** Open requests a profile has out at once. */
  async countOpenBy(askerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payment_requests WHERE asker_id = $1 AND status = 'open'", [askerId]);
    return Number(row?.n ?? 0);
  }

  /**
   * Close an open request: declined, cancelled. One statement, so it is closed once; false if it was not
   * open any more.
   */
  async close(id: string, status: "declined" | "cancelled", now: number): Promise<boolean> {
    return (await this.#db.query("UPDATE payment_requests SET status = $2, closed_at = $3 WHERE id = $1 AND status = 'open' RETURNING id", [id, status, now])).length === 1;
  }

  /** A payment that named it was sent. One statement: a request is paid once, by the first payment that lands. */
  async markPaid(id: string, by: { paidById: string; paymentId: string; txHash: string }, now: number): Promise<boolean> {
    return (
      await this.#db.query("UPDATE payment_requests SET status = 'paid', closed_at = $2, paid_by_id = $3, payment_id = $4, tx_hash = $5 WHERE id = $1 AND status = 'open' RETURNING id", [
        id,
        now,
        by.paidById,
        by.paymentId,
        by.txHash,
      ])
    ).length === 1;
  }
}
