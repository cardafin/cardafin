// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Payments in SQL: receive settings per profile, and every payment started
// — with the one-time inbox address it was given. An inbox slot (account,
// index) is handed out once, ever: the unique index guarantees it, even
// for two payers at the same instant. Runs on SQLite and Postgres.

import { randomBytes } from "node:crypto";

import type { Assets } from "../../core/assets.ts";
import { isCardafinError } from "../../core/errors.ts";
import type { SqlDatabase, SqlValue } from "../../ports/database.ts";

export type ReceiveMode = "inbox" | "open";
/**
 *   anyone       — whoever can find you
 *   paid-before  — only people you have paid
 *   nobody       — paused: no payment by your name or email until you turn it back on. Payers are told
 *                  "@name is not taking payments right now", the same words a blocked sender gets.
 */
export type WhoCanPay = "anyone" | "paid-before" | "nobody";

export type ReceiveSettings = {
  ownerId: string;
  mode: ReceiveMode;
  inboxRewardAddress: string | null;
  findByUsername: boolean;
  findByEmail: boolean;
  whoCanPay: WhoCanPay;
  /** The account paid from last, and so by default. */
  payFromRewardAddress: string | null;
  /** The account payments to you go to (your choice, last made). */
  receiveRewardAddress: string | null;
  /** For an account cardafin has no key for: an address its wallet gave. */
  receiveAddress: string | null;
};

export const DEFAULT_SETTINGS = (ownerId: string): ReceiveSettings => ({
  ownerId,
  mode: "inbox",
  inboxRewardAddress: null,
  findByUsername: true,
  findByEmail: true,
  whoCanPay: "anyone",
  payFromRewardAddress: null,
  receiveRewardAddress: null,
  receiveAddress: null,
});

/**
 *   payment  — to a person or an address
 *   receive  — a one-time inbox address the owner asked for, to share themselves
 *   move     — between one's own accounts: the inbox drain, the tidy-up
 *   stake    — a staking transaction of one's own account: choose a pool, take rewards, stop.
 *              Nothing is paid to anyone: it is here because it is built, signed and sent the same way
 */
export type PaymentKind = "payment" | "receive" | "move" | "stake";
/**
 *   open      — built, waiting for the payer's signature (expires)
 *   submitting — signed, and being handed to the network right now: claimed in one statement, so a second
 *               submit of the same payment finds it taken. It becomes `paid`, or `open` again if the network refused
 *   paid      — submitted
 *   expired   — not signed in time: its address is retired for good
 *   cancelled — the payer stopped
 *   waiting   — no longer made: paying someone who could not receive yet used to wait
 *   finished  — no longer made: a waiting payment the payer later paid
 *   shared    — a one-time address the owner took to share
 *   given     — an address handed to a payer's own wallet (POST /v1/accounts/pay-address): the wallet
 *               builds and submits the transaction itself, so cardafin never learns whether it was
 *               paid; the slot is retired like any other and the inbox always looks that far
 */
export type PaymentStatus = "open" | "submitting" | "paid" | "expired" | "cancelled" | "waiting" | "finished" | "shared" | "given";

export type PaymentRecord = {
  id: string;
  kind: PaymentKind;
  payerId: string;
  payFrom: string | null;
  recipientId: string | null;
  recipientVia: "username" | "email" | "address" | "self";
  recipientLabel: string;
  recipientEmail: string | null;
  toAddress: string | null;
  inboxRewardAddress: string | null;
  inboxIndex: number | null;
  assets: Assets;
  note: string | null;
  status: PaymentStatus;
  bodyHex: string | null;
  fee: bigint | null;
  txHash: string | null;
  createdAt: number;
  expiresAt: number | null;
  paidAt: number | null;
  /** When it was claimed for submitting (status `submitting`). */
  submitAt?: number | null;
  /** Which start of this payment it is: 1, then one more each time the payer starts it again. */
  version?: number;
  /** The payment that took its place, when the payer started another to the same person. */
  replacedBy?: string | null;
  /** The transaction it was before it was started again: a signature over this one is "replaced", not "wrong". */
  replacedBodyHex?: string | null;
  /** The payment request it answers, if any. */
  requestId?: string | null;
};

type SettingsRow = {
  owner_id: string;
  mode: string;
  inbox_reward_address: string | null;
  find_by_username: number | string;
  find_by_email: number | string;
  who_can_pay: string;
  pay_from_reward_address: string | null;
  receive_reward_address: string | null;
  receive_address: string | null;
};

type PaymentRow = {
  id: string;
  kind: string;
  payer_id: string;
  pay_from: string | null;
  recipient_id: string | null;
  recipient_via: string;
  recipient_label: string;
  recipient_email: string | null;
  to_address: string | null;
  inbox_reward_address: string | null;
  inbox_index: number | string | null;
  assets: string;
  note: string | null;
  status: string;
  body_hex: string | null;
  fee: number | string | null;
  tx_hash: string | null;
  created_at: number | string;
  expires_at: number | string | null;
  paid_at: number | string | null;
  submit_at?: number | string | null;
  version?: number | string | null;
  replaced_by?: string | null;
  replaced_body_hex?: string | null;
  request_id?: string | null;
};

const numOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));

const toSettings = (r: SettingsRow): ReceiveSettings => ({
  ownerId: r.owner_id,
  mode: r.mode === "open" ? "open" : "inbox",
  inboxRewardAddress: r.inbox_reward_address,
  findByUsername: Number(r.find_by_username) === 1,
  findByEmail: Number(r.find_by_email) === 1,
  whoCanPay: r.who_can_pay === "paid-before" ? "paid-before" : r.who_can_pay === "nobody" ? "nobody" : "anyone",
  payFromRewardAddress: r.pay_from_reward_address,
  receiveRewardAddress: r.receive_reward_address ?? null,
  receiveAddress: r.receive_address ?? null,
});

export const assetsToJson = (a: Assets): string => JSON.stringify(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()])));
const assetsFromJson = (s: string): Assets => Object.fromEntries(Object.entries(JSON.parse(s) as Record<string, string>).map(([k, v]) => [k, BigInt(v)]));

const toPayment = (r: PaymentRow): PaymentRecord => ({
  id: r.id,
  kind: r.kind as PaymentKind,
  payerId: r.payer_id,
  payFrom: r.pay_from,
  recipientId: r.recipient_id,
  recipientVia: r.recipient_via as PaymentRecord["recipientVia"],
  recipientLabel: r.recipient_label,
  recipientEmail: r.recipient_email,
  toAddress: r.to_address,
  inboxRewardAddress: r.inbox_reward_address,
  inboxIndex: numOrNull(r.inbox_index),
  assets: assetsFromJson(r.assets),
  note: r.note,
  status: r.status as PaymentStatus,
  bodyHex: r.body_hex,
  fee: r.fee === null ? null : BigInt(r.fee),
  txHash: r.tx_hash,
  createdAt: Number(r.created_at),
  expiresAt: numOrNull(r.expires_at),
  paidAt: numOrNull(r.paid_at),
  submitAt: numOrNull(r.submit_at),
  version: Number(r.version ?? 1),
  replacedBy: r.replaced_by ?? null,
  replacedBodyHex: r.replaced_body_hex ?? null,
  requestId: r.request_id ?? null,
});

export class SqlPaymentStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  // --- settings ---------------------------------------------------------------------------

  async settings(ownerId: string): Promise<ReceiveSettings> {
    const [row] = await this.#db.query<SettingsRow>("SELECT * FROM receive_settings WHERE owner_id = $1", [ownerId]);
    return row ? toSettings(row) : DEFAULT_SETTINGS(ownerId);
  }

  async saveSettings(s: ReceiveSettings, now: number): Promise<ReceiveSettings> {
    const [row] = await this.#db.query<SettingsRow>(
      `INSERT INTO receive_settings (owner_id, mode, inbox_reward_address, find_by_username, find_by_email, who_can_pay, pay_from_reward_address,
         receive_reward_address, receive_address, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (owner_id) DO UPDATE SET mode = excluded.mode, inbox_reward_address = excluded.inbox_reward_address,
         find_by_username = excluded.find_by_username, find_by_email = excluded.find_by_email, who_can_pay = excluded.who_can_pay,
         pay_from_reward_address = excluded.pay_from_reward_address, receive_reward_address = excluded.receive_reward_address,
         receive_address = excluded.receive_address, updated_at = excluded.updated_at
       RETURNING *`,
      [s.ownerId, s.mode, s.inboxRewardAddress, s.findByUsername ? 1 : 0, s.findByEmail ? 1 : 0, s.whoCanPay, s.payFromRewardAddress, s.receiveRewardAddress, s.receiveAddress, now],
    );
    return toSettings(row!);
  }

  /**
   * Whether payments by name arrived privately the last time it was worked out (null: never yet), and the
   * new answer written in its place. One statement decides, so of two readers at once only one is told
   * "it changed".
   */
  async markPrivate(ownerId: string, isPrivate: boolean, now: number): Promise<{ was: boolean | null; changed: boolean }> {
    const [before] = await this.#db.query<{ was_private: number | string | null }>("SELECT was_private FROM receive_settings WHERE owner_id = $1", [ownerId]);
    if (!before) await this.saveSettings(await this.settings(ownerId), now);
    const was = before?.was_private === null || before?.was_private === undefined ? null : Number(before.was_private) === 1;
    if (was === isPrivate) return { was, changed: false };
    const changed =
      (
        await this.#db.query("UPDATE receive_settings SET was_private = $2 WHERE owner_id = $1 AND (was_private IS NULL OR was_private <> $2) RETURNING owner_id", [ownerId, isPrivate ? 1 : 0])
      ).length === 1;
    return { was, changed };
  }

  // --- short notices to a person ------------------------------------------------------------------

  async addNotice(n: { ownerId: string; kind: string; text: string; href: string; now: number }): Promise<string> {
    const id = `ntc_${randomBytes(9).toString("base64url")}`;
    await this.#db.query("INSERT INTO account_notices (id, owner_id, kind, text, href, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [id, n.ownerId, n.kind, n.text, n.href, n.now]);
    return id;
  }

  /** A profile's notices made after `since`, newest first. */
  async notices(ownerId: string, since: number, limit = 50): Promise<{ id: string; kind: string; text: string; href: string; createdAt: number }[]> {
    return (
      await this.#db.query<{ id: string; kind: string; text: string; href: string; created_at: number | string }>(
        "SELECT id, kind, text, href, created_at FROM account_notices WHERE owner_id = $1 AND created_at > $2 ORDER BY created_at DESC, id LIMIT $3",
        [ownerId, since, limit],
      )
    ).map((r) => ({ id: r.id, kind: r.kind, text: r.text, href: r.href, createdAt: Number(r.created_at) }));
  }

  // --- transactions made here that are not payments (a mint, a contract step) -------------------------

  async noteMade(txHash: string, now: number): Promise<void> {
    await this.#db.query("INSERT INTO made_here (tx_hash, created_at) VALUES ($1, $2) ON CONFLICT (tx_hash) DO NOTHING", [txHash, now]);
  }

  /** Which of these transactions cardafin built and sent: payments, moves, staking, and whatever `noteMade` was told. */
  async madeHere(txHashes: readonly string[]): Promise<Set<string>> {
    const out = new Set<string>();
    for (let i = 0; i < txHashes.length; i += 200) {
      const batch = txHashes.slice(i, i + 200);
      const marks = batch.map((_, n) => `$${n + 1}`).join(", ");
      for (const r of await this.#db.query<{ tx_hash: string }>(`SELECT tx_hash FROM made_here WHERE tx_hash IN (${marks})`, batch)) out.add(r.tx_hash);
      for (const r of await this.#db.query<{ tx_hash: string }>(`SELECT tx_hash FROM payments WHERE tx_hash IN (${marks})`, batch)) out.add(r.tx_hash);
    }
    return out;
  }

  /** Payments made here and sent, by transaction: whoever made them, to whomever. */
  async paidByTx(txHashes: readonly string[]): Promise<PaymentRecord[]> {
    const out: PaymentRecord[] = [];
    for (let i = 0; i < txHashes.length; i += 200) {
      const batch = txHashes.slice(i, i + 200);
      const marks = batch.map((_, n) => `$${n + 1}`).join(", ");
      out.push(...(await this.#db.query<PaymentRow>(`SELECT * FROM payments WHERE kind = 'payment' AND status = 'paid' AND tx_hash IN (${marks}) ORDER BY created_at, id`, batch)).map(toPayment));
    }
    return out;
  }

  /** The address a profile took to share (with a label, or one-time), by the address itself. */
  async sharedAddress(address: string): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>("SELECT * FROM payments WHERE kind = 'receive' AND status = 'shared' AND to_address = $1 ORDER BY created_at, id LIMIT 1", [address]);
    return row ? toPayment(row) : undefined;
  }

  // --- payments -------------------------------------------------------------------------------

  newId(): string {
    return `pay_${randomBytes(9).toString("base64url")}`;
  }

  /**
   * Insert a payment. With an inbox account, it takes that account's next
   * slot — the first index never handed out — atomically; two at once get
   * two slots. Returns the record as stored.
   */
  async insert(p: Omit<PaymentRecord, "inboxIndex"> & { inboxIndex?: number | null }): Promise<PaymentRecord> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const [row] = await this.#db.query<PaymentRow>(
          `INSERT INTO payments (id, kind, payer_id, pay_from, recipient_id, recipient_via, recipient_label, recipient_email, to_address,
             inbox_reward_address, inbox_index, assets, note, status, body_hex, fee, tx_hash, created_at, expires_at, paid_at, request_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10,
             CASE WHEN CAST($10 AS TEXT) IS NULL THEN NULL ELSE (SELECT COALESCE(MAX(inbox_index), -1) + 1 FROM payments WHERE inbox_reward_address = CAST($10 AS TEXT)) END,
             $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
           RETURNING *`,
          [
            p.id, p.kind, p.payerId, p.payFrom, p.recipientId, p.recipientVia, p.recipientLabel, p.recipientEmail, p.toAddress,
            p.inboxRewardAddress, JSON.stringify(Object.fromEntries(Object.entries(p.assets).map(([k, v]) => [k, v.toString()]))),
            p.note, p.status, p.bodyHex, p.fee === null ? null : p.fee.toString(), p.txHash, p.createdAt, p.expiresAt, p.paidAt, p.requestId ?? null,
          ],
        );
        return toPayment(row!);
      } catch (e) {
        // Two payers took the same slot at once: the loser takes the next one.
        if (attempt === 4 || !(isCardafinError(e) && e.code === "CONFLICT")) throw e;
      }
    }
    throw new Error("no inbox slot could be taken");
  }

  async update(id: string, patch: Partial<Pick<PaymentRecord, "status" | "bodyHex" | "fee" | "txHash" | "toAddress" | "paidAt" | "expiresAt" | "payFrom">>): Promise<PaymentRecord | undefined> {
    const cols: Record<string, string> = { status: "status", bodyHex: "body_hex", fee: "fee", txHash: "tx_hash", toAddress: "to_address", paidAt: "paid_at", expiresAt: "expires_at", payFrom: "pay_from" };
    const sets: string[] = [];
    const values: SqlValue[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      values.push(typeof v === "bigint" ? v.toString() : (v as SqlValue));
      sets.push(`${cols[k]} = $${values.length}`);
    }
    if (sets.length === 0) return this.get(id);
    const [row] = await this.#db.query<PaymentRow>(`UPDATE payments SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, values);
    return row ? toPayment(row) : undefined;
  }

  async get(id: string): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>("SELECT * FROM payments WHERE id = $1", [id]);
    return row ? toPayment(row) : undefined;
  }

  /** Payments a profile made or received, newest first. */
  async forOwner(ownerId: string, limit = 100): Promise<PaymentRecord[]> {
    return (
      await this.#db.query<PaymentRow>("SELECT * FROM payments WHERE payer_id = $1 OR recipient_id = $1 ORDER BY created_at DESC, id LIMIT $2", [ownerId, limit])
    ).map(toPayment);
  }

  /** Every slot ever handed out for an inbox account. */
  async allocated(inboxRewardAddress: string): Promise<number[]> {
    return (
      await this.#db.query<{ inbox_index: number | string }>("SELECT inbox_index FROM payments WHERE inbox_reward_address = $1 ORDER BY inbox_index", [inboxRewardAddress])
    ).map((r) => Number(r.inbox_index));
  }

  /** Open payments that have run out of time become expired: their addresses are never used again. */
  async expireStale(now: number): Promise<number> {
    return (await this.#db.query("UPDATE payments SET status = 'expired' WHERE status = 'open' AND expires_at < $1 RETURNING id", [now])).length;
  }

  async countOpenByPayer(payerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE payer_id = $1 AND status = 'open' AND kind = 'payment'", [payerId]);
    return Number(row?.n ?? 0);
  }

  /** A profile's own staking and move transactions waiting for its signature. */
  async countOpenOwn(payerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE payer_id = $1 AND status = 'open' AND kind IN ('stake', 'move')", [payerId]);
    return Number(row?.n ?? 0);
  }

  async countOpenToRecipient(recipientId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND status = 'open' AND kind = 'payment'", [recipientId]);
    return Number(row?.n ?? 0);
  }

  /** Addresses handed to payers' wallets for this profile since `since` (still within their time). */
  async countGivenTo(recipientId: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND status = 'given' AND created_at >= $2", [recipientId, since]);
    return Number(row?.n ?? 0);
  }

  /**
   * Payments to a profile started since `since` that their payer walked away from: they ran out of time
   * unsigned. One the payer cancelled, or started again (which cancels the one before), is not an attempt
   * anybody dropped.
   */
  async abandonedTo(recipientId: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>(
      "SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND kind = 'payment' AND status = 'expired' AND created_at >= $2",
      [recipientId, since],
    );
    return Number(row?.n ?? 0);
  }

  /** Has `from` ever paid `to`? */
  async hasPaid(fromId: string, toId: string): Promise<boolean> {
    return (await this.#db.query("SELECT id FROM payments WHERE payer_id = $1 AND recipient_id = $2 AND status = 'paid' LIMIT 1", [fromId, toId])).length > 0;
  }

  /** Is there a paid payment between these two, either way? */
  async paidEitherWay(a: string, b: string): Promise<boolean> {
    return (
      await this.#db.query("SELECT id FROM payments WHERE kind = 'payment' AND status = 'paid' AND ((payer_id = $1 AND recipient_id = $2) OR (payer_id = $2 AND recipient_id = $1)) LIMIT 1", [a, b])
    ).length > 0;
  }

  /**
   * Addresses of a person that other payers hold right now: in a payment waiting for a signature, or handed
   * to a wallet since `givenSince`. A new payer is not given one of these.
   */
  async addressesHeldFor(recipientId: string, exceptPayerId: string, givenSince: number): Promise<string[]> {
    return (
      await this.#db.query<{ to_address: string }>(
        `SELECT DISTINCT to_address FROM payments WHERE recipient_id = $1 AND payer_id <> $2 AND kind = 'payment' AND to_address IS NOT NULL
           AND (status IN ('open', 'submitting') OR (status = 'given' AND created_at >= $3))`,
        [recipientId, exceptPayerId, givenSince],
      )
    ).map((r) => r.to_address);
  }

  /** The address this payer was last shown for this person and never paid to (an account's own address, not a one-time one). */
  async lastUnpaidAddress(payerId: string, recipientId: string): Promise<string | undefined> {
    const [row] = await this.#db.query<{ to_address: string }>(
      `SELECT to_address FROM payments WHERE payer_id = $1 AND recipient_id = $2 AND kind = 'payment' AND inbox_reward_address IS NULL AND to_address IS NOT NULL
         AND status IN ('open', 'expired', 'cancelled', 'given') AND tx_hash IS NULL
       ORDER BY created_at DESC, id LIMIT 1`,
      [payerId, recipientId],
    );
    return row?.to_address;
  }

  // --- one payment, sent once ----------------------------------------------------------------------

  /**
   * Claim an open payment for submitting, in one statement: of any number of
   * submits arriving together, one gets the record and the rest get nothing.
   * A claim older than `staleBefore` was left by a process that died half way:
   * it can be claimed again (the network takes a transaction once, whoever sends it).
   */
  async claimForSubmit(id: string, payerId: string, now: number, staleBefore: number): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>(
      `UPDATE payments SET status = 'submitting', submit_at = $3
       WHERE id = $1 AND payer_id = $2 AND body_hex IS NOT NULL AND (status = 'open' OR (status = 'submitting' AND submit_at < $4))
       RETURNING *`,
      [id, payerId, now, staleBefore],
    );
    return row ? toPayment(row) : undefined;
  }

  /** The claimed payment went out: paid. False if it was not claimed (never by two). */
  async settlePaid(id: string, txHash: string, now: number): Promise<boolean> {
    return (await this.#db.query("UPDATE payments SET status = 'paid', tx_hash = $2, paid_at = $3 WHERE id = $1 AND status = 'submitting' RETURNING id", [id, txHash, now])).length === 1;
  }

  /** The network refused the claimed payment: it is open again, for as long as it had left. */
  async releaseClaim(id: string): Promise<boolean> {
    return (await this.#db.query("UPDATE payments SET status = 'open', submit_at = NULL WHERE id = $1 AND status = 'submitting' RETURNING id", [id])).length === 1;
  }

  // --- a payer and a payee: one unfinished payment between them, one address ----------------------------

  /**
   * The payer's last unfinished payment to this person on this inbox account,
   * if any: open, run out or cancelled, and never sent. Its one-time address
   * was shown to this payer already, so the next payment from the same payer
   * uses it again instead of taking another of the person's addresses.
   */
  async unfinishedBetween(payerId: string, recipientId: string, inboxRewardAddress: string): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>(
      `SELECT * FROM payments WHERE payer_id = $1 AND recipient_id = $2 AND inbox_reward_address = $3 AND kind = 'payment'
         AND status IN ('open', 'expired', 'cancelled') AND tx_hash IS NULL
       ORDER BY created_at DESC, id LIMIT 1`,
      [payerId, recipientId, inboxRewardAddress],
    );
    return row ? toPayment(row) : undefined;
  }

  /** Start that payment again, on the address it already has. One statement: false if it was paid or claimed meanwhile. */
  async reopen(id: string, payerId: string, p: Pick<PaymentRecord, "payFrom" | "recipientVia" | "recipientLabel" | "recipientEmail" | "assets" | "note" | "createdAt" | "expiresAt"> & { requestId?: string | null }): Promise<PaymentRecord | undefined> {
    // It is another start of the same payment: one version on, and the transaction it was is kept, so that a
    // signature made over the old one can be told "this was replaced" instead of "this is wrong".
    const [row] = await this.#db.query<PaymentRow>(
      `UPDATE payments SET status = 'open', pay_from = $3, recipient_via = $4, recipient_label = $5, recipient_email = $6, assets = $7, note = $8,
         replaced_body_hex = COALESCE(body_hex, replaced_body_hex), version = version + 1, replaced_by = NULL, request_id = $11,
         body_hex = NULL, fee = NULL, created_at = $9, expires_at = $10, submit_at = NULL
       WHERE id = $1 AND payer_id = $2 AND kind = 'payment' AND status IN ('open', 'expired', 'cancelled') AND tx_hash IS NULL
       RETURNING *`,
      [id, payerId, p.payFrom, p.recipientVia, p.recipientLabel, p.recipientEmail, assetsToJson(p.assets), p.note, p.createdAt, p.expiresAt, p.requestId ?? null],
    );
    return row ? toPayment(row) : undefined;
  }

  /** A payer starts a new payment to someone: their other open ones to that person are over. */
  async cancelOpenBetween(payerId: string, recipientId: string, exceptId: string): Promise<number> {
    return (
      await this.#db.query("UPDATE payments SET status = 'cancelled', replaced_by = $3 WHERE payer_id = $1 AND recipient_id = $2 AND kind = 'payment' AND status = 'open' AND id <> $3 RETURNING id", [payerId, recipientId, exceptId])
    ).length;
  }

  /** Open payments to a person from everyone but `exceptPayerId` (whose own is about to be replaced). */
  async countOpenToRecipientFromOthers(recipientId: string, exceptPayerId: string): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND payer_id <> $2 AND status = 'open' AND kind = 'payment'", [recipientId, exceptPayerId]);
    return Number(row?.n ?? 0);
  }

  /** Addresses handed to other payers' wallets for this profile since `since`. */
  async countGivenToFromOthers(recipientId: string, exceptPayerId: string, since: number): Promise<number> {
    const [row] = await this.#db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM payments WHERE recipient_id = $1 AND payer_id <> $2 AND status = 'given' AND created_at >= $3", [recipientId, exceptPayerId, since]);
    return Number(row?.n ?? 0);
  }

  /** The last address handed to this payer's wallet for this person on this inbox account. */
  async givenBetween(payerId: string, recipientId: string, inboxRewardAddress: string): Promise<PaymentRecord | undefined> {
    const [row] = await this.#db.query<PaymentRow>(
      "SELECT * FROM payments WHERE payer_id = $1 AND recipient_id = $2 AND inbox_reward_address = $3 AND status = 'given' AND to_address IS NOT NULL ORDER BY created_at DESC, id LIMIT 1",
      [payerId, recipientId, inboxRewardAddress],
    );
    return row ? toPayment(row) : undefined;
  }

  /** The same address, handed out again: it counts from now. */
  async regive(id: string, now: number, expiresAt: number): Promise<void> {
    await this.#db.query("UPDATE payments SET created_at = $2, expires_at = $3 WHERE id = $1 AND status = 'given'", [id, now, expiresAt]);
  }

  // --- people a person will not be paid by -----------------------------------------------------------

  async block(ownerId: string, blockedId: string, now: number): Promise<void> {
    await this.#db.query("INSERT INTO payment_blocks (owner_id, blocked_id, created_at) VALUES ($1, $2, $3) ON CONFLICT (owner_id, blocked_id) DO NOTHING", [ownerId, blockedId, now]);
  }

  async unblock(ownerId: string, blockedId: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM payment_blocks WHERE owner_id = $1 AND blocked_id = $2 RETURNING owner_id", [ownerId, blockedId])).length > 0;
  }

  /** Whom `ownerId` has blocked, newest first. */
  async blocked(ownerId: string): Promise<{ blockedId: string; createdAt: number }[]> {
    return (await this.#db.query<{ blocked_id: string; created_at: number | string }>("SELECT blocked_id, created_at FROM payment_blocks WHERE owner_id = $1 ORDER BY created_at DESC, blocked_id", [ownerId])).map((r) => ({
      blockedId: r.blocked_id,
      createdAt: Number(r.created_at),
    }));
  }

  /** Has `ownerId` blocked `senderId`? */
  async isBlocked(ownerId: string, senderId: string): Promise<boolean> {
    return (await this.#db.query("SELECT owner_id FROM payment_blocks WHERE owner_id = $1 AND blocked_id = $2", [ownerId, senderId])).length > 0;
  }

  /** Cancel every open payment from one person to another (when the second blocks the first). */
  async cancelAllOpenBetween(payerId: string, recipientId: string): Promise<number> {
    return (await this.#db.query("UPDATE payments SET status = 'cancelled' WHERE payer_id = $1 AND recipient_id = $2 AND kind = 'payment' AND status = 'open' RETURNING id", [payerId, recipientId])).length;
  }
}
