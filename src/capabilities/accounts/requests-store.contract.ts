// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payment-request store as a contract: SQLite (requests-store.test.ts)
// and Postgres (src/adapters/postgres/stores.pg-test.ts). What matters most:
// a request is closed once — paid by the first payment that lands, or
// declined, or cancelled, never two of them.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { RequestRecord } from "./requests-store.ts";
import { SqlRequestStore } from "./requests-store.ts";

export function requestStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlRequestStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ACCOUNTS_MIGRATIONS);
        await fn(new SqlRequestStore(db));
      } finally {
        await db.close();
      }
    });

  const request = (store: SqlRequestStore, over: Partial<RequestRecord> = {}) => ({
    id: store.newId(),
    askerId: "acct_ben",
    toKind: "username" as const,
    toId: "acct_maya",
    toEmail: null,
    assets: { lovelace: 45_000_000_000_000_000n },
    note: "Dinner",
    hidden: false,
    createdAt: 10,
    expiresAt: 1000,
    ...over,
  });

  it("a request is stored whole (amounts beyond 2^53 exact) and found by its id, which nobody could guess", async (store) => {
    const made = await store.create(request(store));
    assert.match(made.id, /^req_[A-Za-z0-9_-]{20}$/);
    assert.deepEqual(await store.get(made.id), { ...request(store), id: made.id, status: "open", closedAt: null, paidById: null, paymentId: null, txHash: null });
    assert.equal(await store.get("req_nothing"), undefined);
  });

  it("what a profile asked for, and what it is asked for: by name and by its emails, never the hidden ones, never its own", async (store) => {
    const byName = await store.create(request(store, { createdAt: 1 }));
    const byEmail = await store.create(request(store, { toKind: "email", toId: null, toEmail: "maya@example.com", createdAt: 2 }));
    await store.create(request(store, { hidden: true, createdAt: 3 }));
    await store.create(request(store, { toKind: "anyone", toId: null, createdAt: 4 }));
    await store.create(request(store, { askerId: "acct_maya", toKind: "email", toId: null, toEmail: "maya@example.com", createdAt: 5 }));
    assert.deepEqual((await store.askedOf("acct_maya", ["maya@example.com", "other@example.com"])).map((r) => r.id), [byEmail.id, byName.id]);
    assert.deepEqual((await store.askedOf("acct_maya", [])).map((r) => r.id), [byName.id]);
    assert.equal((await store.askedBy("acct_ben")).length, 4, "the asker sees all of theirs, the hidden one too");
    assert.deepEqual([await store.countOpenBy("acct_ben"), await store.countOpenBetween("acct_ben", "acct_maya")], [4, 2]);
    assert.deepEqual([await store.countOpenToFromOthers("acct_maya", []), await store.countOpenToFromOthers("acct_maya", ["acct_ben"]), await store.countOpenToFromOthers("acct_maya", ["acct_x", "acct_y"])], [1, 0, 1], "hidden ones and known askers are not counted");
  });

  it("closed once: paid by the first payment that lands, or declined, or cancelled — and run out when its time is over", async (store) => {
    const a = await store.create(request(store));
    const paid = await Promise.all([
      store.markPaid(a.id, { paidById: "acct_maya", paymentId: "pay_1", txHash: "ab".repeat(32) }, 50),
      store.markPaid(a.id, { paidById: "acct_other", paymentId: "pay_2", txHash: "cd".repeat(32) }, 50),
      store.close(a.id, "declined", 50),
    ]);
    assert.equal(paid.filter(Boolean).length, 1, "one of them, whichever came first");
    const b = await store.create(request(store));
    assert.deepEqual([await store.close(b.id, "declined", 60), await store.close(b.id, "cancelled", 61), await store.markPaid(b.id, { paidById: "x", paymentId: "y", txHash: "z" }, 62)], [true, false, false]);
    assert.deepEqual([(await store.get(b.id))?.status, (await store.get(b.id))?.closedAt], ["declined", 60]);
    const c = await store.create(request(store, { expiresAt: 100 }));
    const d = await store.create(request(store, { expiresAt: 300 }));
    assert.equal(await store.expireStale(200), 1);
    assert.deepEqual([(await store.get(c.id))?.status, (await store.get(c.id))?.closedAt, (await store.get(d.id))?.status], ["expired", 100, "open"]);
    const e = await store.create(request(store));
    assert.equal(await store.markPaid(e.id, { paidById: "acct_maya", paymentId: "pay_9", txHash: "ef".repeat(32) }, 70), true);
    const done = await store.get(e.id);
    assert.deepEqual([done?.status, done?.paidById, done?.paymentId, done?.txHash, done?.closedAt], ["paid", "acct_maya", "pay_9", "ef".repeat(32), 70]);
  });
}
