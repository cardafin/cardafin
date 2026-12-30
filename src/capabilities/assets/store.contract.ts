// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The token store as a contract: SQLite (store.test.ts) and Postgres
// (src/adapters/postgres/stores.pg-test.ts). A policy's script is kept once
// and never overwritten; amounts beyond 2^53 come back exactly.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ASSETS_MIGRATIONS } from "./migrations.ts";
import type { MintRecord } from "./store.ts";
import { SqlTokenStore } from "./store.ts";

export function tokenStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlTokenStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ASSETS_MIGRATIONS);
        await fn(new SqlTokenStore(db));
      } finally {
        await db.close();
      }
    });

  const sig = { type: "sig" as const, keyHash: "ab".repeat(28) };
  const mint = (store: SqlTokenStore, over: Partial<MintRecord> = {}): MintRecord => ({
    id: store.newId(), ownerId: "acct_grace", policyId: "cd".repeat(28), script: sig, unit: `${"cd".repeat(28)}4772616365`, quantity: 2n ** 62n,
    kind: "token", name: "Grace", ticker: "GRC", decimals: 2, payFrom: "stake_test1grace", status: "open", bodyHex: "a0", auxHex: null, fee: 190_000n,
    txHash: null, createdAt: 10, expiresAt: 100, items: null, ...over,
  });

  it("a mint is kept exactly, then minted or expired; open ones are counted", async (store) => {
    const m = mint(store);
    await store.insertMint(m);
    assert.deepEqual(await store.mint(m.id), m);
    assert.equal(await store.openCount("acct_grace"), 1);
    await store.setStatus(m.id, "minted", "ef".repeat(32));
    assert.deepEqual([(await store.mint(m.id))?.status, (await store.mint(m.id))?.txHash], ["minted", "ef".repeat(32)]);
    const burn = mint(store, { quantity: -5n, expiresAt: 50 });
    await store.insertMint(burn);
    await store.expireStale(60);
    assert.equal((await store.mint(burn.id))?.status, "expired");
    assert.equal((await store.mint(burn.id))?.quantity, -5n);
    assert.equal(await store.openCount("acct_grace"), 0);
    assert.deepEqual((await store.mints("acct_grace")).map((x) => x.id), [m.id, burn.id]);
  });

  it("a policy is saved once: the first script stands", async (store) => {
    const p = { policyId: "cd".repeat(28), ownerId: "acct_grace", script: sig, keyHash: "ab".repeat(28), lockedAfterSlot: 900, lockedAfterAt: 9_000, payFrom: "stake_test1grace", createdAt: 1 };
    await store.savePolicy(p);
    await store.savePolicy({ ...p, ownerId: "acct_mallory", lockedAfterSlot: null });
    assert.deepEqual(await store.policy(p.policyId), p);
    assert.deepEqual((await store.policies("acct_grace")).map((x) => x.policyId), [p.policyId]);
    assert.deepEqual(await store.policies("acct_mallory"), []);
  });

  it("a mint keeps everything it makes: a collection's items come back as typed", async (store) => {
    const items = [
      { unit: `${"cd".repeat(28)}4131`, name: "A1", quantity: "1", image: "ipfs://bafyexamplecid0001", collection: "A" },
      { unit: `${"cd".repeat(28)}4132`, name: "A2", quantity: "1", description: "The second" },
    ];
    const m = mint(store, { kind: "nft", quantity: 1n, unit: items[0]!.unit, items });
    await store.insertMint(m);
    assert.deepEqual((await store.mint(m.id))?.items, items);
  });

  it("details are kept once, edited only by their maker, and found by unit", async (store) => {
    const unit = `${"cd".repeat(28)}4772616365`;
    const d = { unit, ownerId: "acct_grace", policyId: "cd".repeat(28), kind: "token" as const, name: "Grace", ticker: "GRC", decimals: 2, description: "Points", image: null, url: "https://example.com/grc", collection: null, createdAt: 5, updatedAt: 5 };
    await store.saveDetailsOnce(d);
    await store.saveDetailsOnce({ ...d, ownerId: "acct_mallory", ticker: "EVIL" });
    assert.deepEqual(await store.details(unit), d);
    await store.updateDetails("acct_mallory", unit, { ticker: "EVIL", description: null, image: null, url: null }, 9);
    assert.deepEqual(await store.details(unit), d);
    await store.updateDetails("acct_grace", unit, { ticker: "GRCE", description: "Better points", image: "data:image/png;base64,AAAA", url: null }, 9);
    assert.deepEqual(await store.details(unit), { ...d, ticker: "GRCE", description: "Better points", image: "data:image/png;base64,AAAA", url: null, updatedAt: 9 });
    assert.deepEqual((await store.detailsOf("acct_grace")).map((x) => x.unit), [unit]);
    assert.deepEqual((await store.detailsFor([unit, "ef".repeat(28)])).map((x) => x.unit), [unit]);
    assert.deepEqual((await store.detailsFor()).length, 1);
    assert.deepEqual(await store.detailsFor([]), []);
  });

  it("a person's sorting: aside or kept, the last word stands, each person their own", async (store) => {
    await store.setShelf("acct_grace", "aa", true, 1);
    await store.setShelf("acct_grace", "bb", false, 1);
    await store.setShelf("acct_grace", "aa", false, 2);
    await store.setShelf("acct_heidi", "aa", true, 2);
    assert.deepEqual([...(await store.shelf("acct_grace"))].sort(), [["aa", false], ["bb", false]]);
    assert.deepEqual([...(await store.shelf("acct_heidi"))], [["aa", true]]);
  });
}
