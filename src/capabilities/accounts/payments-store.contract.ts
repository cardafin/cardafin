// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payments store as a contract: SQLite (payments-store.test.ts) and
// Postgres (src/adapters/postgres/stores.pg-test.ts). The one promise that
// matters most: an inbox slot is handed out once, ever — even to two payers
// at the same instant.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { PaymentRecord } from "./payments-store.ts";
import { DEFAULT_SETTINGS, SqlPaymentStore } from "./payments-store.ts";

export function paymentStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlPaymentStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ACCOUNTS_MIGRATIONS);
        await fn(new SqlPaymentStore(db));
      } finally {
        await db.close();
      }
    });

  const payment = (store: SqlPaymentStore, over: Partial<PaymentRecord> = {}): Omit<PaymentRecord, "inboxIndex"> => ({
    id: store.newId(),
    kind: "payment",
    payerId: "acct_payer",
    payFrom: null,
    recipientId: "acct_alice",
    recipientVia: "username",
    recipientLabel: "@alice",
    recipientEmail: null,
    toAddress: null,
    inboxRewardAddress: "stake_test1inbox",
    assets: { lovelace: 45_000_000_000_000_000n },
    note: null,
    status: "open",
    bodyHex: null,
    fee: null,
    txHash: null,
    createdAt: 1,
    expiresAt: 100,
    paidAt: null,
    ...over,
  });

  it("settings start private and findable, and are saved per profile", async (store) => {
    assert.deepEqual(await store.settings("acct_alice"), DEFAULT_SETTINGS("acct_alice"));
    await store.saveSettings({ ...DEFAULT_SETTINGS("acct_alice"), findByEmail: false, whoCanPay: "paid-before", inboxRewardAddress: "stake_test1x" }, 1);
    const s = await store.settings("acct_alice");
    assert.deepEqual([s.findByEmail, s.findByUsername, s.whoCanPay, s.inboxRewardAddress], [false, true, "paid-before", "stake_test1x"]);
    assert.deepEqual(await store.settings("acct_bob"), DEFAULT_SETTINGS("acct_bob"));
  });

  it("inbox slots: 0, 1, 2 … per inbox account, never reused; none without an inbox; amounts beyond 2^53 kept exactly", async (store) => {
    const a = await store.insert(payment(store));
    const b = await store.insert(payment(store));
    const other = await store.insert(payment(store, { inboxRewardAddress: "stake_test1other" }));
    const none = await store.insert(payment(store, { inboxRewardAddress: null }));
    assert.deepEqual([a.inboxIndex, b.inboxIndex, other.inboxIndex, none.inboxIndex], [0, 1, 0, null]);
    await store.update(a.id, { status: "cancelled" });
    assert.equal((await store.insert(payment(store))).inboxIndex, 2);
    assert.deepEqual(await store.allocated("stake_test1inbox"), [0, 1, 2]);
    assert.equal((await store.get(a.id))?.assets["lovelace"], 45_000_000_000_000_000n);
  });

  it("two payers at the same instant get two slots", async (store) => {
    const got = await Promise.all(Array.from({ length: 6 }, () => store.insert(payment(store))));
    assert.deepEqual(got.map((p) => p.inboxIndex).sort((x, y) => x! - y!), [0, 1, 2, 3, 4, 5]);
  });

  it("stale open payments expire; counts, attempts and paid-before look where they should", async (store) => {
    const open = await store.insert(payment(store, { expiresAt: 50 }));
    await store.insert(payment(store, { expiresAt: 500 }));
    assert.equal(await store.countOpenByPayer("acct_payer"), 2);
    assert.equal(await store.expireStale(100), 1);
    assert.equal((await store.get(open.id))?.status, "expired");
    assert.equal(await store.countOpenToRecipient("acct_alice"), 1);
    assert.equal(await store.abandonedTo("acct_alice", 0), 1);
    const paid = await store.insert(payment(store, { payerId: "acct_alice", recipientId: "acct_payer", status: "paid", inboxRewardAddress: null }));
    assert.ok(await store.hasPaid("acct_alice", "acct_payer"));
    assert.equal(await store.hasPaid("acct_payer", "acct_alice"), false);
    await store.update(paid.id, { txHash: "ab".repeat(32), fee: 170_000n, paidAt: 9 });
    assert.deepEqual([(await store.get(paid.id))?.fee, (await store.get(paid.id))?.paidAt], [170_000n, 9]);
    assert.equal((await store.forOwner("acct_alice")).length, 3, "two to her, one from her");
  });

  it("a payment is claimed for submitting by one caller, however many ask at once; it settles paid once, or is released", async (store) => {
    const p = await store.insert(payment(store, { bodyHex: "a0", expiresAt: 500 }));
    const claims = await Promise.all(Array.from({ length: 8 }, () => store.claimForSubmit(p.id, "acct_payer", 100, 0)));
    assert.equal(claims.filter(Boolean).length, 1, "one winner");
    assert.deepEqual([(await store.get(p.id))?.status, (await store.get(p.id))?.submitAt], ["submitting", 100]);
    assert.equal(await store.claimForSubmit(p.id, "acct_someone_else", 100, 0), undefined, "never by another profile");
    assert.equal(await store.expireStale(1000), 0, "a payment being sent does not run out under it");
    assert.equal(await store.countOpenByPayer("acct_payer"), 0);
    // The network refused: open again, claimable again.
    assert.equal(await store.releaseClaim(p.id), true);
    assert.equal(await store.releaseClaim(p.id), false);
    assert.equal((await store.get(p.id))?.status, "open");
    assert.ok(await store.claimForSubmit(p.id, "acct_payer", 200, 0));
    // A claim left by a process that died can be taken over once it is stale, and not before.
    assert.equal(await store.claimForSubmit(p.id, "acct_payer", 250, 150), undefined);
    assert.ok(await store.claimForSubmit(p.id, "acct_payer", 400, 300));
    const settled = await Promise.all([store.settlePaid(p.id, "ab".repeat(32), 410), store.settlePaid(p.id, "cd".repeat(32), 411)]);
    assert.deepEqual(settled.sort(), [false, true], "paid once");
    assert.equal((await store.get(p.id))?.status, "paid");
    assert.equal(await store.claimForSubmit(p.id, "acct_payer", 500, 0), undefined, "a paid payment is never claimed again");
    // Nothing without a built transaction is claimed.
    const bare = await store.insert(payment(store, { bodyHex: null }));
    assert.equal(await store.claimForSubmit(bare.id, "acct_payer", 100, 0), undefined);
  });

  it("an unfinished payment between a payer and a person is found and started again on its own address; a paid one never", async (store) => {
    const first = await store.insert(payment(store, { expiresAt: 50, note: "old" }));
    const others = await store.insert(payment(store, { payerId: "acct_other" }));
    assert.equal((await store.unfinishedBetween("acct_payer", "acct_alice", "stake_test1inbox"))?.id, first.id);
    assert.equal(await store.unfinishedBetween("acct_payer", "acct_alice", "stake_test1elsewhere"), undefined);
    assert.equal(await store.unfinishedBetween("acct_payer", "acct_nobody", "stake_test1inbox"), undefined);
    await store.expireStale(100);
    const fields = { payFrom: "stake_test1from", recipientVia: "username" as const, recipientLabel: "@alice", recipientEmail: null, assets: { lovelace: 7_000_000n }, note: null, createdAt: 200, expiresAt: 900 };
    assert.equal(await store.reopen(first.id, "acct_other", fields), undefined, "only its own payer");
    const racing = await Promise.all([store.reopen(first.id, "acct_payer", fields), store.reopen(first.id, "acct_payer", fields)]);
    assert.ok(racing.every(Boolean), "the same payer twice is the same payment twice");
    const again = (await store.get(first.id))!;
    assert.deepEqual([again.status, again.inboxIndex, again.assets, again.note, again.createdAt, again.expiresAt, again.bodyHex], ["open", 0, { lovelace: 7_000_000n }, null, 200, 900, null]);
    assert.deepEqual(await store.allocated("stake_test1inbox"), [0, 1], "no new slot");
    // A newer payment to the same person replaces the others that are open.
    const second = await store.insert(payment(store, { inboxRewardAddress: null }));
    assert.equal(await store.cancelOpenBetween("acct_payer", "acct_alice", second.id), 1);
    assert.deepEqual([(await store.get(first.id))?.status, (await store.get(second.id))?.status, (await store.get(others.id))?.status], ["cancelled", "open", "open"]);
    assert.deepEqual([await store.countOpenToRecipientFromOthers("acct_alice", "acct_payer"), await store.countOpenToRecipientFromOthers("acct_alice", "acct_other")], [1, 1]);
    // Paid: not unfinished, not reopened.
    await store.update(first.id, { status: "paid", txHash: "ab".repeat(32) });
    assert.equal(await store.unfinishedBetween("acct_payer", "acct_alice", "stake_test1inbox"), undefined);
    assert.equal(await store.reopen(first.id, "acct_payer", fields), undefined);
  });

  it("an address given to a payer's wallet is found again and given again; counted for others, not for the payer", async (store) => {
    const given = await store.insert(payment(store, { status: "given", toAddress: "addr_test1one", createdAt: 100, expiresAt: 200 }));
    assert.equal((await store.givenBetween("acct_payer", "acct_alice", "stake_test1inbox"))?.id, given.id);
    assert.equal(await store.givenBetween("acct_other", "acct_alice", "stake_test1inbox"), undefined);
    await store.regive(given.id, 300, 400);
    assert.deepEqual([(await store.get(given.id))?.createdAt, (await store.get(given.id))?.expiresAt], [300, 400]);
    assert.deepEqual([await store.countGivenToFromOthers("acct_alice", "acct_other", 0), await store.countGivenToFromOthers("acct_alice", "acct_payer", 0), await store.countGivenToFromOthers("acct_alice", "acct_other", 301)], [1, 0, 0]);
  });

  it("blocks: one row per pair, listed newest first to their owner only, and removing one is said once", async (store) => {
    await store.block("acct_alice", "acct_payer", 10);
    await store.block("acct_alice", "acct_payer", 20);
    await store.block("acct_alice", "acct_other", 30);
    assert.deepEqual(await store.blocked("acct_alice"), [{ blockedId: "acct_other", createdAt: 30 }, { blockedId: "acct_payer", createdAt: 10 }]);
    assert.deepEqual(await store.blocked("acct_payer"), []);
    assert.deepEqual([await store.isBlocked("acct_alice", "acct_payer"), await store.isBlocked("acct_payer", "acct_alice"), await store.isBlocked("", "acct_payer")], [true, false, false]);
    await store.insert(payment(store));
    await store.insert(payment(store, { payerId: "acct_other" }));
    assert.equal(await store.cancelAllOpenBetween("acct_payer", "acct_alice"), 1);
    assert.equal(await store.countOpenToRecipient("acct_alice"), 1);
    assert.deepEqual([await store.unblock("acct_alice", "acct_payer"), await store.unblock("acct_alice", "acct_payer")], [true, false]);
  });

  it("a payment started again is one version on and keeps the transaction it was; one replaced by another says which; only walked-away payments count as attempts", async (store) => {
    const first = await store.insert(payment(store, { bodyHex: "aa", createdAt: 10 }));
    assert.deepEqual([first.version, first.replacedBy, first.replacedBodyHex, first.requestId], [1, null, null, null]);
    const again = await store.reopen(first.id, "acct_payer", { payFrom: null, recipientVia: "username", recipientLabel: "@alice", recipientEmail: null, assets: { lovelace: 2n }, note: null, createdAt: 20, expiresAt: 200, requestId: "req_1" });
    assert.deepEqual([again?.version, again?.replacedBodyHex, again?.bodyHex, again?.requestId], [2, "aa", null, "req_1"]);
    const other = await store.insert(payment(store, { inboxRewardAddress: null, createdAt: 30, requestId: "req_2" }));
    assert.equal(other.requestId, "req_2");
    assert.equal(await store.cancelOpenBetween("acct_payer", "acct_alice", other.id), 1);
    assert.deepEqual([(await store.get(first.id))?.status, (await store.get(first.id))?.replacedBy], ["cancelled", other.id]);
    assert.equal(await store.abandonedTo("acct_alice", 0), 0, "cancelled or replaced is not an attempt somebody dropped");
    await store.update(other.id, { expiresAt: 40 });
    await store.expireStale(50);
    assert.equal(await store.abandonedTo("acct_alice", 0), 1, "run out unsigned is");
  });

  it("addresses other payers hold are told; a payer's own last unpaid address is found again; paid either way is known", async (store) => {
    await store.insert(payment(store, { inboxRewardAddress: null, toAddress: "addr_test1a", payerId: "acct_one" }));
    await store.insert(payment(store, { inboxRewardAddress: null, toAddress: "addr_test1b", payerId: "acct_two", status: "given", createdAt: 500 }));
    await store.insert(payment(store, { inboxRewardAddress: null, toAddress: "addr_test1c", payerId: "acct_two", status: "expired" }));
    assert.deepEqual((await store.addressesHeldFor("acct_alice", "acct_new", 100)).sort(), ["addr_test1a", "addr_test1b"]);
    assert.deepEqual(await store.addressesHeldFor("acct_alice", "acct_one", 600), [], "not one's own, and not one given long ago");
    assert.equal(await store.lastUnpaidAddress("acct_one", "acct_alice"), "addr_test1a");
    assert.equal(await store.lastUnpaidAddress("acct_new", "acct_alice"), undefined);
    assert.deepEqual([await store.paidEitherWay("acct_one", "acct_alice"), await store.paidEitherWay("acct_alice", "acct_one")], [false, false]);
    await store.insert(payment(store, { inboxRewardAddress: null, payerId: "acct_alice", recipientId: "acct_one", status: "paid", txHash: "ab".repeat(32) }));
    assert.deepEqual([await store.paidEitherWay("acct_one", "acct_alice"), await store.paidEitherWay("acct_alice", "acct_one"), await store.paidEitherWay("acct_two", "acct_alice")], [true, true, false]);
    assert.deepEqual((await store.paidByTx(["ab".repeat(32), "cd".repeat(32)])).map((p) => p.payerId), ["acct_alice"]);
  });

  it("whether receiving was private is remembered and a change is told once; notices are per profile, newest first; what was made here is known by its hash", async (store) => {
    assert.deepEqual(await store.markPrivate("acct_alice", true, 1), { was: null, changed: true });
    assert.deepEqual(await store.markPrivate("acct_alice", true, 2), { was: true, changed: false });
    const both = await Promise.all([store.markPrivate("acct_alice", false, 3), store.markPrivate("acct_alice", false, 3)]);
    assert.ok(both.filter((b) => b.changed).length <= 1 && both.some((b) => b.changed || b.was === false), "of two at once, at most one is told it changed");
    assert.deepEqual(await store.markPrivate("acct_alice", false, 4), { was: false, changed: false });
    assert.equal((await store.settings("acct_alice")).whoCanPay, "anyone", "and the settings themselves are untouched");
    await store.saveSettings({ ...(await store.settings("acct_alice")), whoCanPay: "nobody" }, 5);
    assert.equal((await store.settings("acct_alice")).whoCanPay, "nobody");
    assert.deepEqual(await store.markPrivate("acct_alice", false, 6), { was: false, changed: false }, "saving settings does not forget it");

    await store.addNotice({ ownerId: "acct_alice", kind: "privacy", text: "one", href: "/receive", now: 10 });
    await store.addNotice({ ownerId: "acct_alice", kind: "privacy", text: "two", href: "/receive", now: 20 });
    await store.addNotice({ ownerId: "acct_bob", kind: "privacy", text: "his", href: "/receive", now: 30 });
    assert.deepEqual((await store.notices("acct_alice", 0)).map((n) => n.text), ["two", "one"]);
    assert.deepEqual((await store.notices("acct_alice", 10)).map((n) => [n.text, n.kind, n.href, n.createdAt]), [["two", "privacy", "/receive", 20]]);

    await store.noteMade("11".repeat(32), 1);
    await store.noteMade("11".repeat(32), 2);
    await store.insert(payment(store, { kind: "stake", status: "paid", txHash: "22".repeat(32), inboxRewardAddress: null }));
    assert.deepEqual([...(await store.madeHere(["11".repeat(32), "22".repeat(32), "33".repeat(32)]))].sort(), ["11".repeat(32), "22".repeat(32)]);
    assert.deepEqual([...(await store.madeHere([]))], []);
    const shared = await store.insert(payment(store, { kind: "receive", status: "shared", payerId: "acct_alice", toAddress: "addr_test1label", note: "For Sam", inboxRewardAddress: null }));
    assert.equal((await store.sharedAddress("addr_test1label"))?.id, shared.id);
    assert.equal(await store.sharedAddress("addr_test1other"), undefined);
  });
}
