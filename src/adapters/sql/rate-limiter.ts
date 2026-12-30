// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// RateLimiter in the database: the same count on every instance, and still
// there after a restart. One statement per hit — an upsert that either
// opens a new window or adds to the open one — so the database, not this
// process, decides who is over the limit when requests race.
//
// The key is stored as its SHA-256: a key is often an email or an address,
// and this table has no need to know either.

import { createHash } from "node:crypto";

import type { Migration, SqlDatabase } from "../../ports/database.ts";
import type { RateLimiter } from "../../ports/limits.ts";

export const RATE_LIMIT_MIGRATIONS: readonly Migration[] = [
  {
    id: "core/001-rate-limits",
    statements: [
      `CREATE TABLE rate_limits (
         bucket TEXT PRIMARY KEY,
         hits BIGINT NOT NULL,
         expires_at BIGINT NOT NULL
       )`,
      "CREATE INDEX rate_limits_by_expiry ON rate_limits (expires_at)",
    ],
  },
];

const bucketOf = (key: string): string => createHash("sha256").update(key).digest("hex");

export class SqlRateLimiter implements RateLimiter {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  async take(key: string, limit: number, windowMs: number, now: number): Promise<boolean> {
    const [row] = await this.#db.query<{ hits: number }>(
      `INSERT INTO rate_limits (bucket, hits, expires_at) VALUES ($1, 1, $2)
       ON CONFLICT (bucket) DO UPDATE SET
         hits = CASE WHEN rate_limits.expires_at <= $3 THEN 1 ELSE rate_limits.hits + 1 END,
         expires_at = CASE WHEN rate_limits.expires_at <= $3 THEN excluded.expires_at ELSE rate_limits.expires_at END
       RETURNING hits`,
      [bucketOf(key), now + windowMs, now],
    );
    return Number(row?.hits ?? Number.POSITIVE_INFINITY) <= limit;
  }

  async full(key: string, limit: number, now: number): Promise<boolean> {
    const [row] = await this.#db.query<{ hits: number }>("SELECT hits FROM rate_limits WHERE bucket = $1 AND expires_at > $2", [bucketOf(key), now]);
    return Number(row?.hits ?? 0) >= limit;
  }

  async sweep(now: number): Promise<number> {
    return (await this.#db.query("DELETE FROM rate_limits WHERE expires_at <= $1 RETURNING bucket", [now])).length;
  }
}
