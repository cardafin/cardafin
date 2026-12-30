// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What any ContractStore has to do, whichever database is under it.

import test from "node:test";
import assert from "node:assert/strict";
import type { ContractStore, Held } from "./store.ts";

const held = (id: string, more: Partial<Held> = {}): Held => ({
  id,
  kind: "sell",
  status: "open",
  own: { txId: "ab".repeat(32), index: 0 },
  datum: { seller: "aa".repeat(28), price: 240_000_000n, until: 1_800_000_000_000n, buyer: null, payTo: { payment: { kind: "key", hash: "aa".repeat(28) }, stake: null } },
  value: { lovelace: "2000000" },
  parties: ["aa".repeat(28), "bb".repeat(28)],
  openedAt: 1000,
  updatedAt: 1000,
  history: [{ at: 1000, by: "seller", action: "open", label: "Put in" }],
  ...more,
});

export function contractStoreContract(name: string, make: () => Promise<ContractStore>): void {
  test(`${name}: what is saved comes back as it was, whole numbers and nothings included`, async () => {
    const store = await make();
    assert.equal(await store.get("one"), undefined);
    await store.save(held("one"));
    assert.deepEqual(await store.get("one"), held("one"));
  });

  test(`${name}: saving again replaces, and adds parties without dropping any`, async () => {
    const store = await make();
    await store.save(held("one"));
    await store.save(held("one", { status: "over", value: {}, updatedAt: 2000, parties: ["aa".repeat(28), "bb".repeat(28), "cc".repeat(28)] }));
    assert.equal((await store.get("one"))!.status, "over");
    assert.deepEqual((await store.of(["cc".repeat(28)], 10)).map((h) => h.id), ["one"]);
    assert.deepEqual((await store.of(["bb".repeat(28)], 10)).map((h) => h.id), ["one"]);
  });

  test(`${name}: "of" finds a party by any of their hashes, the newest first, once each`, async () => {
    const store = await make();
    await store.save(held("old", { updatedAt: 1000 }));
    await store.save(held("new", { updatedAt: 3000 }));
    await store.save(held("other", { updatedAt: 2000, parties: ["dd".repeat(28)] }));
    assert.deepEqual((await store.of(["aa".repeat(28), "bb".repeat(28)], 10)).map((h) => h.id), ["new", "old"]);
    assert.deepEqual((await store.of(["dd".repeat(28), "zz"], 10)).map((h) => h.id), ["other"]);
    assert.deepEqual(await store.of([], 10), []);
    assert.deepEqual(await store.of(["ee".repeat(28)], 10), []);
    assert.equal((await store.of(["aa".repeat(28)], 1)).length, 1);
  });

  test(`${name}: what a person opened, the newest first, each thing once`, async () => {
    const store = await make();
    await store.see("me", "kind:sell", 10);
    await store.see("me", "kind:auction", 20);
    await store.see("me", "kind:sell", 30);
    await store.see("you", "kind:borrow", 40);
    assert.deepEqual(await store.seen("me", 10), [{ what: "kind:sell", at: 30 }, { what: "kind:auction", at: 20 }]);
    assert.deepEqual(await store.seen("me", 1), [{ what: "kind:sell", at: 30 }]);
    assert.deepEqual(await store.seen("nobody", 10), []);
  });
}
