// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The ChallengeStore port, as a contract: run on the in-memory store and on
// SQLite by store.test.ts, and on real Postgres by store.pg-test.ts.

import test from "node:test";
import assert from "node:assert/strict";

import type { Challenge, ChallengeStore } from "../../ports/challenges.ts";

const challenge = (nonce: string, over: Partial<Challenge> = {}): Challenge => ({
  nonce,
  domain: "cardafin.example.com",
  network: "Preprod",
  purpose: "login",
  issuedAt: 1_766_000_000_123,
  expiresAt: 1_766_000_300_123,
  ...over,
});

export function challengeStoreContract(label: string, open: () => Promise<{ store: ChallengeStore; close: () => Promise<void> }>): void {
  const it = (name: string, fn: (store: ChallengeStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const { store, close } = await open();
      try {
        await fn(store);
      } finally {
        await close();
      }
    });

  it("a challenge comes back exactly as it was issued — the signed message is rebuilt from it", async (store) => {
    const c = challenge("aa".repeat(32), { purpose: "link", network: "Preview", domain: "localhost:8787" });
    await store.issue(c);
    assert.deepEqual(await store.consume(c.nonce), c);
  });

  it("is used once: the second consume gets nothing", async (store) => {
    await store.issue(challenge("bb".repeat(32)));
    assert.ok(await store.consume("bb".repeat(32)));
    assert.equal(await store.consume("bb".repeat(32)), undefined);
    assert.equal(await store.consume("never-issued"), undefined);
  });

  it("of many consuming one nonce at once, exactly one gets it", async (store) => {
    await store.issue(challenge("cc".repeat(32)));
    const got = await Promise.all(Array.from({ length: 20 }, () => store.consume("cc".repeat(32))));
    assert.equal(got.filter((c) => c !== undefined).length, 1);
  });

  it("refuses a nonce that is already there rather than overwriting it", async (store) => {
    await store.issue(challenge("dd".repeat(32), { domain: "first.example" }));
    await assert.rejects(store.issue(challenge("dd".repeat(32), { domain: "second.example" })), /already exists/);
    assert.equal((await store.consume("dd".repeat(32)))?.domain, "first.example");
  });

  it("still returns an expired challenge (the verifier says it expired), and sweep removes only the expired", async (store) => {
    await store.issue(challenge("e1".repeat(32), { expiresAt: 100 }));
    await store.issue(challenge("e2".repeat(32), { expiresAt: 100 }));
    await store.issue(challenge("e3".repeat(32), { expiresAt: 5000 }));
    assert.equal((await store.consume("e1".repeat(32)))?.expiresAt, 100);
    assert.equal(await store.sweep(100), 1, "expiresAt <= now is expired");
    assert.equal(await store.consume("e2".repeat(32)), undefined);
    assert.ok(await store.consume("e3".repeat(32)));
  });
}
