// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { migrate } from "../../services/migrations.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";
import { SqliteDatabase } from "../sqlite/database.ts";
import { rateLimiterContract } from "./rate-limiter.contract.ts";
import { RATE_LIMIT_MIGRATIONS, SqlRateLimiter } from "./rate-limiter.ts";

rateLimiterContract("rate limiter in memory", async () => ({ limits: new MemoryRateLimiter(), close: async () => {} }));

rateLimiterContract("rate limiter on sqlite", async () => {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, RATE_LIMIT_MIGRATIONS);
  return { limits: new SqlRateLimiter(db), close: () => db.close() };
});

test("rate limiter on sqlite: the count is in the database, so a second instance (or a restart) sees it", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    await migrate(db, RATE_LIMIT_MIGRATIONS);
    const one = new SqlRateLimiter(db);
    const two = new SqlRateLimiter(db);
    assert.equal(await one.take("email:a@example.com", 2, 60_000, 10), true);
    assert.equal(await two.take("email:a@example.com", 2, 60_000, 11), true);
    assert.equal(await one.take("email:a@example.com", 2, 60_000, 12), false);
    assert.equal(await new SqlRateLimiter(db).full("email:a@example.com", 2, 13), true);
  } finally {
    await db.close();
  }
});

test("rate limiter on sqlite: the table holds a hash of the key, never the key", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    await migrate(db, RATE_LIMIT_MIGRATIONS);
    await new SqlRateLimiter(db).take("email:someone@example.com", 2, 60_000, 10);
    const rows = await db.query<{ bucket: string }>("SELECT bucket FROM rate_limits");
    assert.equal(rows.length, 1);
    assert.match(rows[0]!.bucket, /^[0-9a-f]{64}$/);
  } finally {
    await db.close();
  }
});
