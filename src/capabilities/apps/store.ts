// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The websites module in SQL: signing keys, websites and their keys,
// sign-in codes, who allowed what, payment requests and callback
// deliveries. The two things that must happen once happen in the database
// itself: a code is used by one UPDATE that only one caller can win, and a
// payment backs one request (a unique key). Runs on SQLite and Postgres.

import { isCardafinError } from "../../core/errors.ts";
import type { SqlDatabase, SqlRow, SqlValue } from "../../ports/database.ts";
import type { SecretBox } from "../../ports/secrets.ts";
import type { Jwk, SigningKey } from "./crypto.ts";

const num = (v: SqlValue | undefined): number => Number(v);
const numOrNull = (v: SqlValue | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const str = (v: SqlValue | undefined): string => String(v);
const strOrNull = (v: SqlValue | undefined): string | null => (v === null || v === undefined ? null : String(v));

/** `privateJwk` is null when the stored private half cannot be opened with the keys this server has: it can still be published, not signed with. */
export type StoredKey = Omit<SigningKey, "privateJwk"> & { privateJwk: Jwk | null; createdAt: number; retiredAt: number | null };

export type ClientRecord = {
  id: string;
  ownerId: string;
  domain: string;
  secretHash: string;
  secretHint: string;
  redirectUris: string[];
  webhookUrl: string | null;
  webhookSecret: string | null;
  createdAt: number;
  firstSigninAt: number | null;
};

export type CodeRecord = {
  codeHash: string;
  clientId: string;
  accountId: string;
  redirectUri: string;
  scope: string;
  codeChallenge: string;
  nonce: string | null;
  wallet: string | null;
  walletProvenAt: number | null;
  authTime: number;
  expiresAt: number;
  usedAt: number | null;
};

export type GrantRecord = { clientId: string; accountId: string; scope: string; wallet: string | null; createdAt: number; lastUsedAt: number };

export type TokenRecord = { tokenHash: string; clientId: string; accountId: string; codeHash: string; scope: string; wallet: string | null; expiresAt: number };

export type ApiKeyRecord = { id: string; clientId: string; name: string; keyHash: string; keyHint: string; createdAt: number; lastUsedAt: number | null; revokedAt: number | null };

export type PayStatus = "open" | "paid" | "confirmed" | "expired";

export type PayRequestRecord = {
  id: string;
  clientId: string | null;
  /** "api": a website's server asked with its key. "widget": a pay button made it. */
  via: "api" | "widget";
  origin: string | null;
  toAccountId: string;
  toUsername: string;
  unit: string;
  quantity: string;
  note: string | null;
  reference: string | null;
  status: PayStatus;
  paymentId: string | null;
  payerId: string | null;
  txHash: string | null;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
  confirmedAt: number | null;
};

export type DeliveryStatus = "waiting" | "delivered" | "failed";

export type DeliveryRecord = {
  id: string;
  clientId: string;
  event: string;
  url: string;
  payload: string;
  status: DeliveryStatus;
  attempts: number;
  nextAttemptAt: number | null;
  responseStatus: number | null;
  error: string | null;
  createdAt: number;
  finishedAt: number | null;
};

/** Where each sealed value lives: a value sealed for one row does not open in another. */
const webhookContext = (clientId: string): string => `apps_clients.webhook_secret:${clientId}`;
const signingKeyContext = (kid: string): string => `apps_signing_keys.private_jwk:${kid}`;

const toCode = (r: SqlRow): CodeRecord => ({
  codeHash: str(r["code_hash"]),
  clientId: str(r["client_id"]),
  accountId: str(r["account_id"]),
  redirectUri: str(r["redirect_uri"]),
  scope: str(r["scope"]),
  codeChallenge: str(r["code_challenge"]),
  nonce: strOrNull(r["nonce"]),
  wallet: strOrNull(r["wallet"]),
  walletProvenAt: numOrNull(r["wallet_proven_at"]),
  authTime: num(r["auth_time"]),
  expiresAt: num(r["expires_at"]),
  usedAt: numOrNull(r["used_at"]),
});

const toGrant = (r: SqlRow): GrantRecord => ({
  clientId: str(r["client_id"]),
  accountId: str(r["account_id"]),
  scope: str(r["scope"]),
  wallet: strOrNull(r["wallet"]),
  createdAt: num(r["created_at"]),
  lastUsedAt: num(r["last_used_at"]),
});

const toToken = (r: SqlRow): TokenRecord => ({
  tokenHash: str(r["token_hash"]),
  clientId: str(r["client_id"]),
  accountId: str(r["account_id"]),
  codeHash: str(r["code_hash"]),
  scope: str(r["scope"]),
  wallet: strOrNull(r["wallet"]),
  expiresAt: num(r["expires_at"]),
});

const toApiKey = (r: SqlRow): ApiKeyRecord => ({
  id: str(r["id"]),
  clientId: str(r["client_id"]),
  name: str(r["name"]),
  keyHash: str(r["key_hash"]),
  keyHint: str(r["key_hint"]),
  createdAt: num(r["created_at"]),
  lastUsedAt: numOrNull(r["last_used_at"]),
  revokedAt: numOrNull(r["revoked_at"]),
});

const toPay = (r: SqlRow): PayRequestRecord => ({
  id: str(r["id"]),
  clientId: strOrNull(r["client_id"]),
  via: str(r["via"]) === "api" ? "api" : "widget",
  origin: strOrNull(r["origin"]),
  toAccountId: str(r["to_account_id"]),
  toUsername: str(r["to_username"]),
  unit: str(r["unit"]),
  quantity: str(r["quantity"]),
  note: strOrNull(r["note"]),
  reference: strOrNull(r["reference"]),
  status: str(r["status"]) as PayStatus,
  paymentId: strOrNull(r["payment_id"]),
  payerId: strOrNull(r["payer_id"]),
  txHash: strOrNull(r["tx_hash"]),
  createdAt: num(r["created_at"]),
  expiresAt: num(r["expires_at"]),
  paidAt: numOrNull(r["paid_at"]),
  confirmedAt: numOrNull(r["confirmed_at"]),
});

const toDelivery = (r: SqlRow): DeliveryRecord => ({
  id: str(r["id"]),
  clientId: str(r["client_id"]),
  event: str(r["event"]),
  url: str(r["url"]),
  payload: str(r["payload"]),
  status: str(r["status"]) as DeliveryStatus,
  attempts: num(r["attempts"]),
  nextAttemptAt: numOrNull(r["next_attempt_at"]),
  responseStatus: numOrNull(r["response_status"]),
  error: strOrNull(r["error"]),
  createdAt: num(r["created_at"]),
  finishedAt: numOrNull(r["finished_at"]),
});

/**
 * `box` seals the two secrets this module must read back — a callback's
 * signing secret and the ID-token key's private half — before they are
 * stored. Without one (a unit test) they are stored as they are. A value
 * stored before sealing began is still read, and is sealed at the next start
 * (`sealStoredSecrets`).
 */
export class SqlAppsStore {
  readonly #db: SqlDatabase;
  readonly #box: SecretBox | undefined;

  constructor(db: SqlDatabase, box?: SecretBox) {
    this.#db = db;
    this.#box = box;
  }

  #seal(plain: string, context: string): string {
    return this.#box ? this.#box.seal(plain, context) : plain;
  }

  /** The plaintext, or null if it is sealed and nothing here opens it (the wrong key, a moved or changed value). */
  #open(stored: string | null, context: string): string | null {
    if (stored === null) return null;
    if (!this.#box) return /^sealed:v\d+:/.test(stored) ? null : stored;
    if (!this.#box.isSealed(stored)) return stored;
    try {
      return this.#box.open(stored, context);
    } catch {
      return null;
    }
  }

  #toKey = (r: SqlRow): StoredKey => {
    const kid = str(r["kid"]);
    const opened = this.#open(str(r["private_jwk"]), signingKeyContext(kid));
    return {
      kid,
      publicJwk: JSON.parse(str(r["public_jwk"])) as Jwk,
      privateJwk: opened === null ? null : (JSON.parse(opened) as Jwk),
      createdAt: num(r["created_at"]),
      retiredAt: numOrNull(r["retired_at"]),
    };
  };

  #toClient = (r: SqlRow): ClientRecord => {
    const id = str(r["id"]);
    return {
      id,
      ownerId: str(r["owner_id"]),
      domain: str(r["domain"]),
      secretHash: str(r["secret_hash"]),
      secretHint: str(r["secret_hint"]),
      redirectUris: JSON.parse(str(r["redirect_uris"])) as string[],
      webhookUrl: strOrNull(r["webhook_url"]),
      // Unreadable reads as "no secret": nothing is sent signed with a guess, and the owner makes a new one.
      webhookSecret: this.#open(strOrNull(r["webhook_secret"]), webhookContext(id)),
      createdAt: num(r["created_at"]),
      firstSigninAt: numOrNull(r["first_signin_at"]),
    };
  };

  /**
   * At start: seal every callback secret and signing key that is stored as
   * it is (from before they were sealed) or was sealed by an older key. A
   * value no key here opens is left alone and counted in `unreadable`.
   */
  async sealStoredSecrets(): Promise<{ sealed: number; unreadable: number }> {
    const box = this.#box;
    if (!box) return { sealed: 0, unreadable: 0 };
    let sealed = 0;
    let unreadable = 0;
    const reseal = async (table: string, idColumn: string, column: string, id: string, stored: string | null, context: string): Promise<void> => {
      if (stored === null || box.isCurrent(stored)) return;
      let plain: string;
      try {
        plain = box.isSealed(stored) ? box.open(stored, context) : stored;
      } catch {
        unreadable += 1;
        return;
      }
      // Only if it is still what was read: a change made meanwhile wins. (Table and column names are the constants below, never input.)
      const done = await this.#db.query(`UPDATE ${table} SET ${column} = $2 WHERE ${idColumn} = $1 AND ${column} = $3 RETURNING ${idColumn}`, [id, box.seal(plain, context), stored]);
      sealed += done.length;
    };
    for (const r of await this.#db.query("SELECT id, webhook_secret FROM apps_clients WHERE webhook_secret IS NOT NULL")) {
      await reseal("apps_clients", "id", "webhook_secret", str(r["id"]), strOrNull(r["webhook_secret"]), webhookContext(str(r["id"])));
    }
    for (const r of await this.#db.query("SELECT kid, private_jwk FROM apps_signing_keys")) {
      await reseal("apps_signing_keys", "kid", "private_jwk", str(r["kid"]), strOrNull(r["private_jwk"]), signingKeyContext(str(r["kid"])));
    }
    return { sealed, unreadable };
  }

  // ---- signing keys ----------------------------------------------------

  /** Newest first. A retired key is still listed: tokens it signed can be checked until they run out. */
  async signingKeys(): Promise<StoredKey[]> {
    return (await this.#db.query("SELECT * FROM apps_signing_keys ORDER BY created_at DESC, kid DESC")).map(this.#toKey);
  }

  async addSigningKey(key: SigningKey, now: number): Promise<void> {
    await this.#db.query("INSERT INTO apps_signing_keys (kid, public_jwk, private_jwk, created_at) VALUES ($1, $2, $3, $4)", [
      key.kid,
      JSON.stringify(key.publicJwk),
      this.#seal(JSON.stringify(key.privateJwk), signingKeyContext(key.kid)),
      now,
    ]);
  }

  /** Every key but `keepKid` stops signing now. */
  async retireSigningKeys(keepKid: string, now: number): Promise<void> {
    await this.#db.query("UPDATE apps_signing_keys SET retired_at = $2 WHERE kid <> $1 AND retired_at IS NULL", [keepKid, now]);
  }

  /** Forget keys retired before `before`, private half and all. */
  async dropSigningKeys(before: number): Promise<void> {
    await this.#db.query("DELETE FROM apps_signing_keys WHERE retired_at IS NOT NULL AND retired_at < $1", [before]);
  }

  // ---- websites --------------------------------------------------------

  /** undefined if this person already added that domain. */
  async createClient(c: Omit<ClientRecord, "webhookUrl" | "webhookSecret" | "firstSigninAt">): Promise<ClientRecord | undefined> {
    try {
      const [row] = await this.#db.query(
        `INSERT INTO apps_clients (id, owner_id, domain, secret_hash, secret_hint, redirect_uris, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
        [c.id, c.ownerId, c.domain, c.secretHash, c.secretHint, JSON.stringify(c.redirectUris), c.createdAt],
      );
      return row ? this.#toClient(row) : undefined;
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") return undefined;
      throw e;
    }
  }

  async client(id: string): Promise<ClientRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_clients WHERE id = $1", [id]);
    return row ? this.#toClient(row) : undefined;
  }

  async clientOf(ownerId: string, domain: string): Promise<ClientRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_clients WHERE owner_id = $1 AND domain = $2", [ownerId, domain]);
    return row ? this.#toClient(row) : undefined;
  }

  async clientsOf(ownerId: string): Promise<ClientRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_clients WHERE owner_id = $1 ORDER BY created_at, id", [ownerId])).map(this.#toClient);
  }

  async setSecret(id: string, secretHash: string, secretHint: string): Promise<void> {
    await this.#db.query("UPDATE apps_clients SET secret_hash = $2, secret_hint = $3 WHERE id = $1", [id, secretHash, secretHint]);
  }

  async setRedirectUris(id: string, uris: readonly string[]): Promise<void> {
    await this.#db.query("UPDATE apps_clients SET redirect_uris = $2 WHERE id = $1", [id, JSON.stringify(uris)]);
  }

  async setWebhook(id: string, url: string | null, secret: string | null): Promise<void> {
    await this.#db.query("UPDATE apps_clients SET webhook_url = $2, webhook_secret = $3 WHERE id = $1", [id, url, secret === null ? null : this.#seal(secret, webhookContext(id))]);
  }

  /** The first sign-in finishes a website's setup; later ones change nothing here. */
  async markSignedIn(id: string, now: number): Promise<void> {
    await this.#db.query("UPDATE apps_clients SET first_signin_at = $2 WHERE id = $1 AND first_signin_at IS NULL", [id, now]);
  }

  /** The website and everything that hangs off it. */
  async removeClient(id: string): Promise<void> {
    await this.#db.transaction(async (tx) => {
      for (const table of ["apps_codes", "apps_grants", "apps_tokens", "apps_api_keys", "apps_deliveries"]) {
        await tx.query(`DELETE FROM ${table} WHERE client_id = $1`, [id]);
      }
      await tx.query("DELETE FROM apps_clients WHERE id = $1", [id]);
    });
  }

  // ---- sign-in codes ---------------------------------------------------

  async addCode(c: Omit<CodeRecord, "usedAt">): Promise<void> {
    await this.#db.query(
      `INSERT INTO apps_codes (code_hash, client_id, account_id, redirect_uri, scope, code_challenge, nonce, wallet, wallet_proven_at, auth_time, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [c.codeHash, c.clientId, c.accountId, c.redirectUri, c.scope, c.codeChallenge, c.nonce, c.wallet, c.walletProvenAt, c.authTime, c.expiresAt],
    );
  }

  async code(codeHash: string): Promise<CodeRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_codes WHERE code_hash = $1", [codeHash]);
    return row ? toCode(row) : undefined;
  }

  /** Use a code: the row if this call is the one that used it, undefined if it was used already or does not exist. */
  async useCode(codeHash: string, now: number): Promise<CodeRecord | undefined> {
    const [row] = await this.#db.query("UPDATE apps_codes SET used_at = $2 WHERE code_hash = $1 AND used_at IS NULL RETURNING *", [codeHash, now]);
    return row ? toCode(row) : undefined;
  }

  async sweep(now: number): Promise<void> {
    await this.#db.query("DELETE FROM apps_codes WHERE expires_at < $1", [now - 3_600_000]);
    await this.#db.query("DELETE FROM apps_tokens WHERE expires_at < $1", [now]);
  }

  // ---- who allowed what ------------------------------------------------

  async saveGrant(g: Omit<GrantRecord, "createdAt" | "lastUsedAt">, now: number): Promise<void> {
    await this.#db.query(
      `INSERT INTO apps_grants (client_id, account_id, scope, wallet, created_at, last_used_at) VALUES ($1, $2, $3, $4, $5, $5)
       ON CONFLICT (client_id, account_id) DO UPDATE SET scope = excluded.scope, wallet = excluded.wallet, last_used_at = excluded.last_used_at`,
      [g.clientId, g.accountId, g.scope, g.wallet, now],
    );
  }

  async grant(clientId: string, accountId: string): Promise<GrantRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_grants WHERE client_id = $1 AND account_id = $2", [clientId, accountId]);
    return row ? toGrant(row) : undefined;
  }

  /** Newest use first, each with the website's domain. */
  async grantsOf(accountId: string): Promise<(GrantRecord & { domain: string })[]> {
    const rows = await this.#db.query(
      `SELECT g.*, c.domain AS domain FROM apps_grants g JOIN apps_clients c ON c.id = g.client_id
       WHERE g.account_id = $1 ORDER BY g.last_used_at DESC, g.client_id`,
      [accountId],
    );
    return rows.map((r) => ({ ...toGrant(r), domain: str(r["domain"]) }));
  }

  async countGrants(clientId: string): Promise<number> {
    const [row] = await this.#db.query("SELECT COUNT(*) AS n FROM apps_grants WHERE client_id = $1", [clientId]);
    return num(row?.["n"] ?? 0);
  }

  /** Stop: the permission, every token made under it and every code not yet used. True if there was one. */
  async revokeGrant(clientId: string, accountId: string): Promise<boolean> {
    return this.#db.transaction(async (tx) => {
      const gone = await tx.query("DELETE FROM apps_grants WHERE client_id = $1 AND account_id = $2 RETURNING client_id", [clientId, accountId]);
      await tx.query("DELETE FROM apps_tokens WHERE client_id = $1 AND account_id = $2", [clientId, accountId]);
      await tx.query("DELETE FROM apps_codes WHERE client_id = $1 AND account_id = $2", [clientId, accountId]);
      return gone.length > 0;
    });
  }

  // ---- access tokens ---------------------------------------------------

  async addToken(t: TokenRecord): Promise<void> {
    await this.#db.query(
      "INSERT INTO apps_tokens (token_hash, client_id, account_id, code_hash, scope, wallet, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
      [t.tokenHash, t.clientId, t.accountId, t.codeHash, t.scope, t.wallet, t.expiresAt],
    );
  }

  async token(tokenHash: string): Promise<TokenRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_tokens WHERE token_hash = $1", [tokenHash]);
    return row ? toToken(row) : undefined;
  }

  /** A code shown twice means it leaked: what it bought stops working. */
  async dropTokensOfCode(codeHash: string): Promise<void> {
    await this.#db.query("DELETE FROM apps_tokens WHERE code_hash = $1", [codeHash]);
  }

  // ---- API keys --------------------------------------------------------

  async addApiKey(k: Omit<ApiKeyRecord, "lastUsedAt" | "revokedAt">): Promise<void> {
    await this.#db.query("INSERT INTO apps_api_keys (id, client_id, name, key_hash, key_hint, created_at) VALUES ($1, $2, $3, $4, $5, $6)", [
      k.id,
      k.clientId,
      k.name,
      k.keyHash,
      k.keyHint,
      k.createdAt,
    ]);
  }

  async apiKeysOf(clientId: string): Promise<ApiKeyRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_api_keys WHERE client_id = $1 AND revoked_at IS NULL ORDER BY created_at, id", [clientId])).map(toApiKey);
  }

  /** A key that still works, by its hash. */
  async apiKeyByHash(keyHash: string): Promise<ApiKeyRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_api_keys WHERE key_hash = $1 AND revoked_at IS NULL", [keyHash]);
    return row ? toApiKey(row) : undefined;
  }

  async touchApiKey(id: string, now: number): Promise<void> {
    await this.#db.query("UPDATE apps_api_keys SET last_used_at = $2 WHERE id = $1", [id, now]);
  }

  async revokeApiKey(clientId: string, id: string, now: number): Promise<boolean> {
    const rows = await this.#db.query("UPDATE apps_api_keys SET revoked_at = $3 WHERE client_id = $1 AND id = $2 AND revoked_at IS NULL RETURNING id", [clientId, id, now]);
    return rows.length > 0;
  }

  // ---- payment requests ------------------------------------------------

  async addPayRequest(p: Pick<PayRequestRecord, "id" | "clientId" | "via" | "origin" | "toAccountId" | "toUsername" | "unit" | "quantity" | "note" | "reference" | "createdAt" | "expiresAt">): Promise<PayRequestRecord> {
    const [row] = await this.#db.query(
      `INSERT INTO apps_pay_requests (id, client_id, via, origin, to_account_id, to_username, unit, quantity, note, reference, status, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open', $11, $12) RETURNING *`,
      [p.id, p.clientId, p.via, p.origin, p.toAccountId, p.toUsername, p.unit, p.quantity, p.note, p.reference, p.createdAt, p.expiresAt],
    );
    return toPay(row!);
  }

  async payRequest(id: string): Promise<PayRequestRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_pay_requests WHERE id = $1", [id]);
    return row ? toPay(row) : undefined;
  }

  /** A website's own requests, newest first. */
  async payRequestsOf(clientId: string, limit: number): Promise<PayRequestRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_pay_requests WHERE client_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2", [clientId, limit])).map(toPay);
  }

  /**
   * An open request becomes paid, backed by one payment. Undefined if the
   * request is not open any more, or that payment already backs another
   * request (the unique key on payment_id).
   */
  async markPaid(id: string, paid: { paymentId: string; payerId: string; txHash: string | null; at: number }): Promise<PayRequestRecord | undefined> {
    try {
      const [row] = await this.#db.query(
        `UPDATE apps_pay_requests SET status = 'paid', payment_id = $2, payer_id = $3, tx_hash = $4, paid_at = $5
         WHERE id = $1 AND status = 'open' RETURNING *`,
        [id, paid.paymentId, paid.payerId, paid.txHash, paid.at],
      );
      return row ? toPay(row) : undefined;
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") return undefined;
      throw e;
    }
  }

  /** Paid becomes confirmed, once. */
  async markConfirmed(id: string, at: number): Promise<PayRequestRecord | undefined> {
    const [row] = await this.#db.query("UPDATE apps_pay_requests SET status = 'confirmed', confirmed_at = $2 WHERE id = $1 AND status = 'paid' RETURNING *", [id, at]);
    return row ? toPay(row) : undefined;
  }

  async expirePayRequests(now: number): Promise<void> {
    await this.#db.query("UPDATE apps_pay_requests SET status = 'expired' WHERE status = 'open' AND expires_at < $1", [now]);
  }

  /** Paid, not yet seen in a block: the ones worth another look. */
  async unconfirmed(limit: number): Promise<PayRequestRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_pay_requests WHERE status = 'paid' ORDER BY paid_at LIMIT $1", [limit])).map(toPay);
  }

  // ---- callback deliveries ---------------------------------------------

  async addDelivery(d: Pick<DeliveryRecord, "id" | "clientId" | "event" | "url" | "payload" | "createdAt">): Promise<DeliveryRecord> {
    const [row] = await this.#db.query(
      `INSERT INTO apps_deliveries (id, client_id, event, url, payload, status, attempts, next_attempt_at, created_at)
       VALUES ($1, $2, $3, $4, $5, 'waiting', 0, $6, $6) RETURNING *`,
      [d.id, d.clientId, d.event, d.url, d.payload, d.createdAt],
    );
    return toDelivery(row!);
  }

  async delivery(id: string): Promise<DeliveryRecord | undefined> {
    const [row] = await this.#db.query("SELECT * FROM apps_deliveries WHERE id = $1", [id]);
    return row ? toDelivery(row) : undefined;
  }

  async dueDeliveries(now: number, limit: number): Promise<DeliveryRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_deliveries WHERE status = 'waiting' AND next_attempt_at <= $1 ORDER BY next_attempt_at, id LIMIT $2", [now, limit])).map(toDelivery);
  }

  /**
   * Take a due delivery for one attempt: its next try is pushed out before
   * the request is made, so two pumps never send the same attempt. Undefined
   * if another pump took it first.
   */
  async claimDelivery(id: string, now: number, holdUntil: number): Promise<DeliveryRecord | undefined> {
    const [row] = await this.#db.query(
      `UPDATE apps_deliveries SET attempts = attempts + 1, next_attempt_at = $3
       WHERE id = $1 AND status = 'waiting' AND next_attempt_at <= $2 RETURNING *`,
      [id, now, holdUntil],
    );
    return row ? toDelivery(row) : undefined;
  }

  async finishDelivery(id: string, result: { status: DeliveryStatus; nextAttemptAt: number | null; responseStatus: number | null; error: string | null; at: number }): Promise<void> {
    await this.#db.query("UPDATE apps_deliveries SET status = $2, next_attempt_at = $3, response_status = $4, error = $5, finished_at = $6 WHERE id = $1", [
      id,
      result.status,
      result.nextAttemptAt,
      result.responseStatus,
      result.error,
      result.status === "waiting" ? null : result.at,
    ]);
  }

  /** Newest first. */
  async deliveriesOf(clientId: string, limit: number): Promise<DeliveryRecord[]> {
    return (await this.#db.query("SELECT * FROM apps_deliveries WHERE client_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2", [clientId, limit])).map(toDelivery);
  }

  async pruneDeliveries(before: number): Promise<void> {
    await this.#db.query("DELETE FROM apps_deliveries WHERE status <> 'waiting' AND created_at < $1", [before]);
  }
}
