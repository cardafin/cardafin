// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { migrate } from "../../services/migrations.ts";
import { MemoryChallengeStore } from "./memory.ts";
import { IDENTITY_MIGRATIONS } from "./migrations.ts";
import { challengeStoreContract } from "./store.contract.ts";
import { SqlChallengeStore } from "./store.ts";

challengeStoreContract("challenge store in memory", async () => ({ store: new MemoryChallengeStore(), close: async () => {} }));

challengeStoreContract("challenge store on sqlite", async () => {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, IDENTITY_MIGRATIONS);
  return { store: new SqlChallengeStore(db), close: () => db.close() };
});

test("challenge store on sqlite: a challenge issued by one instance is answered, once, at another", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    await migrate(db, IDENTITY_MIGRATIONS);
    const a = new SqlChallengeStore(db);
    const b = new SqlChallengeStore(db);
    await a.issue({ nonce: "ab".repeat(32), domain: "cardafin.example.com", network: "Preprod", purpose: "login", issuedAt: 1, expiresAt: 2 });
    assert.equal(await b.size(), 1);
    assert.ok(await b.consume("ab".repeat(32)));
    assert.equal(await a.consume("ab".repeat(32)), undefined);
  } finally {
    await db.close();
  }
});
