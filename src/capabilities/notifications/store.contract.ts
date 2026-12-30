// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The notification store as a contract: SQLite (store.test.ts) and Postgres
// (src/adapters/postgres/stores.pg-test.ts). The promises that matter: an
// event is recorded once per (profile, transaction) even when two workers
// try at the same instant; the right to email it goes to one caller; and a
// cursor comes back as it was saved.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { NOTIFICATIONS_MIGRATIONS } from "./migrations.ts";
import type { StoredEvent } from "./store.ts";
import { DEFAULT_NOTIFY_SETTINGS, SqlNotificationStore, SqlPaymentEventLog, toPaymentEvent } from "./store.ts";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);
const UNIT = `${"c".repeat(56)}53544152`;

export function notificationStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlNotificationStore, db: SqlDatabase) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, NOTIFICATIONS_MIGRATIONS);
        await fn(new SqlNotificationStore(db), db);
      } finally {
        await db.close();
      }
    });

  const event = (over: Partial<StoredEvent> = {}): Omit<StoredEvent, "status" | "confirmedAt" | "emailedAt"> => ({
    accountId: "acct_bob",
    txHash: HASH_A,
    // More lovelace than a double can hold exactly: it must come back to the last digit.
    assets: { lovelace: 9_007_199_254_740_993n, [UNIT]: 250n },
    outputs: [{ address: "addr_test1qexample", outputIndex: 1, assets: { lovelace: 9_007_199_254_740_993n, [UNIT]: 250n } }],
    wallet: { id: "wal_1", name: "web wallet 2" },
    account: { rewardAddress: "stake_test1uexample", index: 0 },
    from: { accountId: "acct_nadia", username: "nadia", address: "addr_test1qsender" },
    note: "for the “bike”",
    block: 1234,
    at: 1_700_000_000_000,
    seenAt: 1_700_000_005_000,
    quiet: false,
    ...over,
  });

  it("settings: the defaults until saved, then exactly what was saved", async (store) => {
    assert.deepEqual(await store.settings("acct_bob"), DEFAULT_NOTIFY_SETTINGS("acct_bob"));
    const saved = await store.saveSettings({ ownerId: "acct_bob", email: false, minLovelace: 45_000_000_000_000_000n, wallets: ["wal_1", "wal_2"] }, 77);
    assert.deepEqual(saved, { ownerId: "acct_bob", email: false, minLovelace: 45_000_000_000_000_000n, wallets: ["wal_1", "wal_2"], updatedAt: 77 });
    assert.deepEqual(await store.settings("acct_bob"), saved);
    await store.saveSettings({ ownerId: "acct_bob", email: true, minLovelace: 0n, wallets: "all" }, 78);
    assert.deepEqual(await store.settings("acct_bob"), { ownerId: "acct_bob", email: true, minLovelace: 0n, wallets: "all", updatedAt: 78 });
    assert.deepEqual(await store.settings("acct_other"), DEFAULT_NOTIFY_SETTINGS("acct_other"));
  });

  it("an event is recorded once per profile and transaction, and reads back whole", async (store) => {
    assert.equal(await store.record(event()), true);
    assert.equal(await store.record(event({ note: "a second try" })), false, "the same profile and transaction: refused");
    assert.equal(await store.record(event({ accountId: "acct_carol" })), true, "another profile watching the same account");
    assert.equal(await store.record(event({ txHash: HASH_B, account: { rewardAddress: "stake_test1uexample", index: null }, from: { accountId: null, username: null, address: null }, note: null, block: null })), true);
    const got = await store.get("acct_bob", HASH_A);
    assert.deepEqual(got, { ...event(), status: "seen", confirmedAt: null, emailedAt: null });
    const bare = await store.get("acct_bob", HASH_B);
    assert.equal(bare?.account.index, null);
    assert.equal(bare?.block, null);
    assert.deepEqual(bare?.from, { accountId: null, username: null, address: null });
    assert.deepEqual(toPaymentEvent(got!, "Preprod", 1240), {
      ...event(),
      id: `${HASH_A}:acct_bob`,
      phase: "seen",
      network: "Preprod",
      confirmations: 6,
      href: `/history?open=${HASH_A}`,
    });
  });

  it("two workers recording the same payment at once: one of them is told it is new", async (store) => {
    const results = await Promise.all(Array.from({ length: 8 }, () => store.record(event())));
    assert.equal(results.filter(Boolean).length, 1);
  });

  it("the right to email goes to one caller, once", async (store) => {
    await store.record(event());
    const claims = await Promise.all(Array.from({ length: 6 }, (_, i) => store.claimEmail("acct_bob", HASH_A, 100 + i)));
    assert.equal(claims.filter(Boolean).length, 1);
    assert.equal(await store.claimEmail("acct_bob", HASH_A, 999), false);
    assert.equal(await store.claimEmail("acct_bob", HASH_B, 999), false, "no such event");
    assert.ok(((await store.get("acct_bob", HASH_A))?.emailedAt ?? 0) >= 100);
  });

  it("seen → confirmed once; a payment that left the chain stops being listed", async (store) => {
    await store.record(event());
    await store.record(event({ txHash: HASH_B, seenAt: 1_700_000_006_000 }));
    assert.deepEqual((await store.unconfirmed()).map((e) => e.txHash), [HASH_A, HASH_B]);
    assert.equal(await store.confirm("acct_bob", HASH_A, 1236, 500), true);
    assert.equal(await store.confirm("acct_bob", HASH_A, 1236, 501), false);
    const confirmed = await store.get("acct_bob", HASH_A);
    assert.deepEqual([confirmed?.status, confirmed?.confirmedAt, confirmed?.block], ["confirmed", 500, 1236]);
    assert.equal(await store.markGone("acct_bob", HASH_A), false, "a confirmed payment is not un-happened");
    assert.equal(await store.markGone("acct_bob", HASH_B), true);
    assert.equal(await store.markGone("acct_bob", HASH_B), false);
    assert.deepEqual(await store.unconfirmed(), []);
    assert.deepEqual((await store.list("acct_bob")).map((e) => e.txHash), [HASH_A]);
  });

  it("the list is newest first, after a cursor, without the quiet ones unless asked — and the port reads the same", async (store, db) => {
    await store.record(event({ seenAt: 10 }));
    await store.record(event({ txHash: HASH_B, seenAt: 20, quiet: true }));
    await store.record(event({ txHash: "d".repeat(64), seenAt: 30 }));
    await store.record(event({ accountId: "acct_carol", seenAt: 40 }));
    assert.deepEqual((await store.list("acct_bob")).map((e) => e.seenAt), [30, 10]);
    assert.deepEqual((await store.list("acct_bob", { quiet: true })).map((e) => e.seenAt), [30, 20, 10]);
    assert.deepEqual((await store.list("acct_bob", { since: 10 })).map((e) => e.seenAt), [30]);
    assert.deepEqual((await store.list("acct_bob", { limit: 1 })).map((e) => e.seenAt), [30]);
    const log = new SqlPaymentEventLog(db, "Preview");
    assert.deepEqual((await log.recent("acct_bob", 0)).map((e) => [e.id, e.phase, e.network]), [[`${"d".repeat(64)}:acct_bob`, "seen", "Preview"], [`${HASH_A}:acct_bob`, "seen", "Preview"]]);
  });

  it("outputs of the same transaction to another account of the profile are added to the one event", async (store) => {
    await store.record(event({ assets: { lovelace: 3n }, outputs: [{ address: "addr_a", outputIndex: 0, assets: { lovelace: 3n } }] }));
    await store.addOutputs("acct_bob", HASH_A, [{ address: "addr_a", outputIndex: 0, assets: { lovelace: 3n } }, { address: "addr_b", outputIndex: 2, assets: { lovelace: 4n, [UNIT]: 1n } }]);
    const got = await store.get("acct_bob", HASH_A);
    assert.deepEqual(got?.outputs.map((o) => o.outputIndex), [0, 2]);
    assert.deepEqual(got?.assets, { lovelace: 7n, [UNIT]: 1n });
    await store.addOutputs("acct_bob", HASH_B, [{ address: "addr_b", outputIndex: 2, assets: { lovelace: 4n } }]);
    assert.equal(await store.get("acct_bob", HASH_B), undefined, "no event, nothing to add to");
  });

  it("a cursor comes back as it was saved, is replaced by the next, and can be dropped", async (store) => {
    assert.equal(await store.cursor("acct_bob", "stake_test1uexample"), undefined);
    const cursor = { ownerId: "acct_bob", rewardAddress: "stake_test1uexample", base: [HASH_A, HASH_B], apart: { addr_test1venterprise: [HASH_A], addr_test1vempty: [] }, startedAt: 5, lookedAt: 6 };
    await store.saveCursor(cursor);
    assert.deepEqual(await store.cursor("acct_bob", "stake_test1uexample"), cursor);
    await store.saveCursor({ ...cursor, base: [HASH_B], apart: {}, startedAt: 999, lookedAt: 9 });
    assert.deepEqual(await store.cursor("acct_bob", "stake_test1uexample"), { ...cursor, base: [HASH_B], apart: {}, lookedAt: 9 }, "when it started watching does not change");
    await store.saveCursor({ ...cursor, ownerId: "acct_carol" });
    assert.deepEqual((await store.cursorKeys()).map((k) => k.ownerId).sort(), ["acct_bob", "acct_carol"]);
    await store.dropCursor("acct_bob", "stake_test1uexample");
    assert.equal(await store.cursor("acct_bob", "stake_test1uexample"), undefined);
    assert.equal((await store.cursorKeys()).length, 1);
  });
}
