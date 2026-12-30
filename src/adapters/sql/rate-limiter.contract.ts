// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The RateLimiter port, as a contract: run on the in-memory one and on
// SQLite by rate-limiter.test.ts, and on real Postgres by
// rate-limiter.pg-test.ts. Whatever keeps the count, it must count the same.

import test from "node:test";
import assert from "node:assert/strict";

import type { RateLimiter } from "../../ports/limits.ts";

export function rateLimiterContract(label: string, open: () => Promise<{ limits: RateLimiter; close: () => Promise<void> }>): void {
  const it = (name: string, fn: (limits: RateLimiter) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const { limits, close } = await open();
      try {
        await fn(limits);
      } finally {
        await close();
      }
    });

  it("lets `limit` hits through in a window, and no more", async (limits) => {
    const seen: boolean[] = [];
    for (let i = 0; i < 5; i += 1) seen.push(await limits.take("k", 3, 1000, 100 + i));
    assert.deepEqual(seen, [true, true, true, false, false]);
  });

  it("opens a new window once the old one has closed", async (limits) => {
    for (let i = 0; i < 4; i += 1) await limits.take("k", 2, 1000, 100);
    assert.equal(await limits.take("k", 2, 1000, 1099), false, "still inside the window the first hit opened");
    assert.equal(await limits.take("k", 2, 1000, 1100), true, "the window closed: this hit opens the next");
    assert.equal(await limits.take("k", 2, 1000, 1101), true);
    assert.equal(await limits.take("k", 2, 1000, 1102), false);
  });

  it("counts each key on its own", async (limits) => {
    assert.equal(await limits.take("a", 1, 1000, 100), true);
    assert.equal(await limits.take("a", 1, 1000, 100), false);
    assert.equal(await limits.take("b", 1, 1000, 100), true);
  });

  it("full says whether a key is at its limit, and counts nothing", async (limits) => {
    assert.equal(await limits.full("k", 2, 100), false, "never seen");
    await limits.take("k", 2, 1000, 100);
    assert.equal(await limits.full("k", 2, 100), false);
    assert.equal(await limits.full("k", 2, 100), false, "asking did not count");
    await limits.take("k", 2, 1000, 100);
    assert.equal(await limits.full("k", 2, 100), true);
    assert.equal(await limits.full("k", 2, 1100), false, "the window closed");
  });

  it("is atomic: of many hits racing, exactly `limit` get through", async (limits) => {
    const results = await Promise.all(Array.from({ length: 40 }, () => limits.take("race", 7, 60_000, 500)));
    assert.equal(results.filter(Boolean).length, 7);
  });

  it("keeps counting after the limit, so a key that keeps hammering stays refused", async (limits) => {
    for (let i = 0; i < 50; i += 1) await limits.take("k", 2, 1000, 100);
    assert.equal(await limits.take("k", 2, 1000, 999), false);
  });

  it("sweep forgets closed windows and only those", async (limits) => {
    await limits.take("old", 1, 100, 0);
    await limits.take("new", 1, 10_000, 0);
    assert.equal(await limits.sweep(500), 1);
    assert.equal(await limits.take("new", 1, 10_000, 600), false, "the open window is still counted");
    assert.equal(await limits.take("old", 1, 100, 600), true);
  });

  it("takes any text as a key: an email, an address, something long", async (limits) => {
    const key = `email:${"x".repeat(2000)}@example.com:::ffff:10.0.0.1`;
    assert.equal(await limits.take(key, 1, 1000, 1), true);
    assert.equal(await limits.take(key, 1, 1000, 1), false);
  });
}
