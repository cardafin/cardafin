// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// ChallengeStore in the database: a challenge issued by one instance can be
// answered at another, and "used once" is decided by the database, so it
// holds across instances and restarts — which the in-memory store
// (memory.ts) cannot promise beyond its own process.
//
// The three things the port asks for, each one statement:
//   * issue   — a plain INSERT on the nonce's primary key, never an upsert:
//               a nonce that exists is refused, not overwritten;
//   * consume — DELETE … RETURNING: read and removed in one step, so of two
//               verifications of one signature exactly one gets the row.
//               Expired rows are returned too; the verifier decides;
//   * sweep   — DELETE of everything expired.

import { CardafinError, isCardafinError } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Challenge, ChallengePurpose, ChallengeStore } from "../../ports/challenges.ts";
import { CHALLENGE_PURPOSES } from "../../ports/challenges.ts";
import type { SqlDatabase } from "../../ports/database.ts";

type Row = { nonce: string; domain: string; network: string; purpose: string; issued_at: number; expires_at: number };

export class SqlChallengeStore implements ChallengeStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async issue(challenge: Challenge): Promise<void> {
    try {
      await this.#db.query("INSERT INTO identity_challenges (nonce, domain, network, purpose, issued_at, expires_at) VALUES ($1, $2, $3, $4, $5, $6)", [
        challenge.nonce,
        challenge.domain,
        challenge.network,
        challenge.purpose,
        challenge.issuedAt,
        challenge.expiresAt,
      ]);
    } catch (e) {
      if (isCardafinError(e) && e.code === "CONFLICT") throw new CardafinError("INVALID_REQUEST", "a challenge with this nonce already exists");
      throw e;
    }
  }

  async consume(nonce: string): Promise<Challenge | undefined> {
    const [row] = await this.#db.query<Row>("DELETE FROM identity_challenges WHERE nonce = $1 RETURNING nonce, domain, network, purpose, issued_at, expires_at", [nonce]);
    if (!row) return undefined;
    // A purpose this code does not know is not a challenge it issued.
    if (!(CHALLENGE_PURPOSES as readonly string[]).includes(row.purpose)) return undefined;
    return {
      nonce: row.nonce,
      domain: row.domain,
      network: row.network as Network,
      purpose: row.purpose as ChallengePurpose,
      // Exact integers: the signed message is put together again from these.
      issuedAt: Number(row.issued_at),
      expiresAt: Number(row.expires_at),
    };
  }

  async sweep(now: number): Promise<number> {
    return (await this.#db.query("DELETE FROM identity_challenges WHERE expires_at <= $1 RETURNING nonce", [now])).length;
  }

  /** Outstanding challenges. For tests and for the cap on how many may wait. */
  async size(): Promise<number> {
    const [row] = await this.#db.query<{ n: number }>("SELECT COUNT(*) AS n FROM identity_challenges");
    return Number(row?.n ?? 0);
  }
}
