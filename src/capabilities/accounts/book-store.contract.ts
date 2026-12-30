// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The address-book store as a contract: SQLite (book-store.test.ts) and
// Postgres (add `bookStoreContract("book store on postgres", openTestSchema)`
// to src/adapters/postgres/stores.pg-test.ts).

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { BOOK_MIGRATIONS } from "./book-migrations.ts";
import { SqlBookStore } from "./book-store.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";

export function bookStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlBookStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, [...ACCOUNTS_MIGRATIONS, ...BOOK_MIGRATIONS]);
        await fn(new SqlBookStore(db));
      } finally {
        await db.close();
      }
    });

  it("a person is kept once, per owner; saving again changes nothing", async (store) => {
    const first = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia", savedDisplay: null, now: 10 });
    assert.deepEqual([first.savedAs, first.savedDisplay, first.name, first.note, first.status, first.createdAt], ["nadia", null, null, null, "saved", 10]);
    const again = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia_o", savedDisplay: "Nadia Osei", now: 20 });
    assert.deepEqual([again.savedAs, again.savedDisplay, again.createdAt], ["nadia", null, 10], "the handle they were saved under stays");
    await store.saveContact({ ownerId: "acct_other", contactId: "acct_nadia", savedAs: "nadia", savedDisplay: null, now: 30 });
    assert.equal((await store.contacts("acct_me")).length, 1);
    assert.equal((await store.contacts("acct_other")).length, 1);
    assert.equal(await store.contact("acct_me", "acct_nobody"), undefined);
  });

  it("your own name and note; removing keeps a row so they do not come back by themselves", async (store) => {
    await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia", savedDisplay: null, now: 1 });
    const named = await store.updateContact("acct_me", "acct_nadia", { name: "Nadia from work", note: "owes me a coffee" }, 2);
    assert.deepEqual([named?.name, named?.note, named?.updatedAt], ["Nadia from work", "owes me a coffee", 2]);
    assert.equal(await store.updateContact("acct_other", "acct_nadia", { name: "x", note: null }, 3), undefined, "only the owner's row");
    assert.equal(await store.removeContact("acct_me", "acct_nadia", 4), true);
    assert.equal(await store.removeContact("acct_me", "acct_nadia", 5), false, "removed once");
    const gone = await store.contact("acct_me", "acct_nadia");
    assert.deepEqual([gone?.status, gone?.name, gone?.note], ["removed", null, null]);
    assert.equal(await store.updateContact("acct_me", "acct_nadia", { name: "x", note: null }, 6), undefined, "a removed person cannot be named");
    const still = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia", savedDisplay: null, now: 7 });
    assert.equal(still.status, "removed", "a payment does not bring them back");
    const back = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia_o", savedDisplay: "Nadia Osei", now: 8, revive: true });
    assert.deepEqual([back.status, back.savedAs, back.savedDisplay, back.name], ["saved", "nadia_o", "Nadia Osei", null], "asked for again: saved as they are called now");
    await store.removeContact("acct_me", "acct_nadia", 9);
    const renamed = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "nadia_o", savedDisplay: "Nadia Osei", name: "N from the market", now: 10, revive: true });
    assert.deepEqual([renamed.status, renamed.name], ["saved", "N from the market"], "and under the name given this time");
    const kept = await store.saveContact({ ownerId: "acct_me", contactId: "acct_nadia", savedAs: "x", savedDisplay: null, name: "Other", now: 11, revive: true });
    assert.deepEqual([kept.name, kept.savedAs], ["N from the market", "nadia_o"], "someone already in the book is not renamed by being asked for again");
  });

  it("labels: one name per address and owner, renamed by labelling again, removed for good", async (store) => {
    const a = await store.saveLabel({ ownerId: "acct_me", address: "addr_test1landlord", name: "Landlord", note: null, now: 1 });
    const b = await store.saveLabel({ ownerId: "acct_me", address: "addr_test1landlord", name: "Rent", note: "first of the month", now: 2 });
    assert.equal(b.id, a.id);
    assert.deepEqual([b.name, b.note, b.createdAt, b.updatedAt], ["Rent", "first of the month", 1, 2]);
    await store.saveLabel({ ownerId: "acct_me", address: "addr_test1cafe", name: "Café", note: null, now: 3 });
    await store.saveLabel({ ownerId: "acct_other", address: "addr_test1landlord", name: "Theirs", note: null, now: 4 });
    assert.deepEqual((await store.labels("acct_me")).map((l) => l.name), ["Café", "Rent"], "by name");
    assert.equal(await store.updateLabel("acct_other", a.id, { name: "Stolen", note: null }, 5), undefined);
    assert.equal((await store.updateLabel("acct_me", a.id, { name: "Landlord", note: null }, 6))?.name, "Landlord");
    assert.equal(await store.removeLabel("acct_other", a.id), false);
    assert.equal(await store.removeLabel("acct_me", a.id), true);
    assert.equal(await store.label("acct_me", a.id), undefined);
  });

  it("invitations: found by token and by email, a new link kills the old one, accepted once", async (store) => {
    const inv = await store.createInvitation({ ownerId: "acct_me", email: "ajay@example.com", name: "ajay", tokenHash: "hash-1", now: 10 });
    assert.deepEqual([inv.status, inv.joinedId, inv.createdAt, inv.sentAt], ["pending", null, 10, 10]);
    await store.createInvitation({ ownerId: "acct_other", email: "ajay@example.com", name: null, tokenHash: "hash-2", now: 11 });
    assert.equal((await store.invitations("acct_me")).length, 1);
    assert.deepEqual((await store.invitationsTo(["ajay@example.com", "second@example.com"])).map((i) => i.ownerId), ["acct_me", "acct_other"]);
    assert.deepEqual(await store.invitationsTo([]), []);
    assert.equal((await store.invitationByToken("hash-1"))?.id, inv.id);
    const renewed = await store.renewInvitation(inv.id, "hash-3", 20);
    assert.deepEqual([renewed?.sentAt, renewed?.createdAt], [20, 10]);
    assert.equal(await store.invitationByToken("hash-1"), undefined, "the old link is dead");
    assert.equal(await store.closeInvitation(inv.id, "joined", "acct_ajay"), true);
    assert.equal(await store.closeInvitation(inv.id, "joined", "acct_someone"), false, "accepted once");
    assert.deepEqual([(await store.invitation(inv.id))?.status, (await store.invitation(inv.id))?.joinedId], ["joined", "acct_ajay"]);
    assert.deepEqual(await store.invitations("acct_me"), []);
    assert.equal(await store.renewInvitation(inv.id, "hash-4", 30), undefined, "nothing to renew once it is closed");
  });

  it("a declined invitation still looks open to its owner, is not offered again, and can be cancelled or asked again", async (store) => {
    const inv = await store.createInvitation({ ownerId: "acct_me", email: "no@example.com", name: null, tokenHash: "h1", now: 1 });
    assert.equal(await store.closeInvitation(inv.id, "declined"), true);
    assert.deepEqual((await store.invitations("acct_me")).map((i) => i.id), [inv.id], "the owner is told nothing");
    assert.deepEqual(await store.invitationsTo(["no@example.com"]), [], "and the invited person is not asked again");
    assert.equal(await store.closeInvitation(inv.id, "joined", "acct_x"), false, "a declined one cannot be accepted");
    assert.equal((await store.renewInvitation(inv.id, "h2", 2))?.status, "pending", "a new link asks again");
    assert.equal(await store.closeInvitation(inv.id, "declined"), true);
    assert.equal(await store.closeInvitation(inv.id, "cancelled"), true);
    assert.deepEqual(await store.invitations("acct_me"), []);
  });

  it("reward marks: one per account and epoch, the newest figure of an epoch kept, amounts beyond 2^53 exact", async (store) => {
    await store.markRewards({ rewardAddress: "stake_test1a", epoch: 500, rewards: 1_840_000n, poolId: "pool1gold", seenAt: 100 });
    await store.markRewards({ rewardAddress: "stake_test1a", epoch: 500, rewards: 1_900_000n, poolId: "pool1star", seenAt: 150 });
    await store.markRewards({ rewardAddress: "stake_test1a", epoch: 501, rewards: 45_000_000_000_000_001n, poolId: null, seenAt: 200 });
    await store.markRewards({ rewardAddress: "stake_test1b", epoch: 499, rewards: 7n, poolId: null, seenAt: 50 });
    const marks = await store.rewardMarks(["stake_test1a", "stake_test1b", "stake_test1none"]);
    assert.deepEqual(marks.map((m) => [m.rewardAddress, m.epoch, m.rewards, m.poolId, m.seenAt]), [
      ["stake_test1b", 499, 7n, null, 50],
      ["stake_test1a", 500, 1_900_000n, "pool1star", 100],
      ["stake_test1a", 501, 45_000_000_000_000_001n, null, 200],
    ]);
    assert.deepEqual(await store.rewardMarks([]), []);
  });

  it("an accepted invitation is how a payer knows whose an email is; an address that said stop is remembered by its hash only", async (store) => {
    const inv = await store.createInvitation({ ownerId: "acct_me", email: "ajay@example.com", name: null, tokenHash: "hash-pay-1", now: 10, wantsToPay: true });
    const plain = await store.createInvitation({ ownerId: "acct_me", email: "nadia@example.com", name: null, tokenHash: "hash-pay-2", now: 11 });
    assert.deepEqual([inv.wantsToPay, plain.wantsToPay], [true, false]);
    await store.markWantsToPay(plain.id);
    assert.equal((await store.invitation(plain.id))?.wantsToPay, true);
    assert.equal(await store.joinedInvitation("acct_me", "ajay@example.com"), undefined, "waiting is not accepted");
    assert.equal(await store.closeInvitation(inv.id, "joined", "acct_ajay"), true);
    assert.deepEqual([(await store.joinedInvitation("acct_me", "ajay@example.com"))?.joinedId, await store.joinedInvitation("acct_other", "ajay@example.com")], ["acct_ajay", undefined]);
    // Stop.
    const hash = "f".repeat(64);
    assert.deepEqual([await store.invitationsStopped(hash), await store.stopInvitations(hash, 20), await store.stopInvitations(hash, 21), await store.invitationsStopped(hash)], [false, true, false, true]);
    assert.equal(await store.declineAllTo("nadia@example.com"), 1);
    assert.deepEqual((await store.invitationsTo(["nadia@example.com"])), []);
    assert.equal((await store.invitations("acct_me")).length, 1, "to its sender it still looks as if it were waiting");
    assert.deepEqual([await store.allowInvitations(hash), await store.allowInvitations(hash), await store.invitationsStopped(hash)], [true, false, false]);
  });

  it("what the sender of an invitation wanted to pay is kept with it, and replaced by what they typed last", async (store) => {
    const plain = await store.createInvitation({ ownerId: "acct_a", email: "x@example.com", name: null, tokenHash: "h1", now: 1 });
    assert.deepEqual([plain.wantsToPay, plain.wantAssets, plain.wantNote], [false, null, null]);
    const paying = await store.createInvitation({ ownerId: "acct_a", email: "y@example.com", name: null, tokenHash: "h2", now: 1, wantsToPay: true, want: { assets: { lovelace: "18000000" }, note: "Yoga" } });
    assert.deepEqual([paying.wantsToPay, paying.wantAssets, paying.wantNote], [true, { lovelace: "18000000" }, "Yoga"]);
    await store.markWantsToPay(plain.id, { assets: { lovelace: "5" }, note: null });
    const now = await store.invitation(plain.id);
    assert.deepEqual([now?.wantsToPay, now?.wantAssets, now?.wantNote], [true, { lovelace: "5" }, null]);
    await store.markWantsToPay(paying.id);
    assert.deepEqual((await store.invitation(paying.id))?.wantAssets, { lovelace: "18000000" }, "marking alone keeps what was there");
  });
}
