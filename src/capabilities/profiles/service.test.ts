// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The profile as its owner sees it. Accounts come from a small in-memory
// AccountLinkStore: this module never imports sessions.

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { PROFILES_MIGRATIONS } from "./migrations.ts";
import { ProfileService } from "./service.ts";
import { SqlProfileStore } from "./store.ts";

const ACCOUNT: LinkedAccount = {
  accountId: "acct_1",
  createdAt: 100,
  credentials: [
    { ref: { kind: "email", email: "ajay@example.com" }, linkedAt: 100, lastUsedAt: 300 },
    { ref: { kind: "wallet", rewardAddress: "stake_test1uqexample" }, linkedAt: 200, label: "Lace", publicKeyHex: "ab".repeat(32) },
  ],
};

const SESSION: Session = { id: "s1", accountId: "acct_1", client: "web", credential: { kind: "email", email: "ajay@example.com" }, issuedAt: 300, expiresAt: 999 };

function accounts(known: LinkedAccount[]): AccountLinkStore {
  const byId = new Map(known.map((a) => [a.accountId, a]));
  return {
    get: async (id) => byId.get(id),
    findByCredential: async () => undefined,
    create: async () => ok(ACCOUNT),
    link: async () => ok(ACCOUNT),
    unlink: async () => ok(ACCOUNT),
    touch: async () => {},
  };
}

async function setup(known = [ACCOUNT]) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, PROFILES_MIGRATIONS);
  return new ProfileService({ profiles: new SqlProfileStore(db), accounts: accounts(known), clock: { now: () => 500 } });
}

const EMAIL_ONLY: LinkedAccount = { ...ACCOUNT, credentials: [ACCOUNT.credentials[0]!] };
const WALLET_ONLY: LinkedAccount = { ...ACCOUNT, credentials: [ACCOUNT.credentials[1]!] };

test("a profile needs an email, then a wallet, then a username — in that order, whichever it started with", async () => {
  // Started with an email: the wallet is missing, and a username does not make up for it.
  const emailFirst = await setup([EMAIL_ONLY]);
  assert.equal((await emailFirst.me(SESSION)).needs, "wallet");
  const named = await emailFirst.claimUsername(SESSION, "early_name");
  assert.ok(named.ok);
  assert.equal(named.value.needs, "wallet", "an email and a username without a wallet is not complete");

  // Started with a wallet: the email is asked for first.
  const walletFirst = await setup([WALLET_ONLY]);
  const me = await walletFirst.me(SESSION);
  assert.equal(me.needs, "email");
  assert.deepEqual(me.emails, []);

  // Both: only the username is left, and then nothing.
  const both = await setup();
  assert.equal((await both.me(SESSION)).needs, "username");
  const done = await both.claimUsername(SESSION, "ajay_george");
  assert.ok(done.ok);
  assert.equal(done.value.needs, null);
});

test("profile currency: USD until chosen, then what was chosen; only three capital letters", async () => {
  const profiles = await setup();
  assert.equal((await profiles.me(SESSION)).currency, "USD");
  const set = await profiles.setCurrency(SESSION, "INR");
  assert.ok(set.ok);
  assert.equal(set.value.currency, "INR");
  assert.equal((await profiles.me(SESSION)).currency, "INR");
  for (const bad of ["inr", "RUPEES", "", 7, null]) {
    const r = await profiles.setCurrency(SESSION, bad);
    assert.equal(r.ok ? "" : r.error.code, "INVALID_REQUEST", String(bad));
  }
  // It does not disturb the name or the username.
  await profiles.claimUsername(SESSION, "ajay_george");
  await profiles.setDisplayName(SESSION, "Ajay");
  const again = await profiles.setCurrency(SESSION, "EUR");
  assert.ok(again.ok);
  assert.deepEqual([again.value.username, again.value.displayName, again.value.currency], ["ajay_george", "Ajay", "EUR"]);
});

test("a new profile with an email and a wallet needs a username, and shows its emails and wallets", async () => {
  const profiles = await setup();
  const me = await profiles.me(SESSION);
  assert.equal(me.username, null);
  assert.equal(me.needs, "username");
  assert.deepEqual(me.emails, [{ email: "ajay@example.com", linkedAt: 100, lastUsedAt: 300 }]);
  assert.deepEqual(me.wallets, [{ rewardAddress: "stake_test1uqexample", label: "Lace", publicKeyHex: "ab".repeat(32), linkedAt: 200, lastUsedAt: null }]);
  assert.deepEqual(me.session.signedInWith, { kind: "email", value: "ajay@example.com" });
});

test("choosing a username: checked, claimed, and then the profile needs nothing", async () => {
  const profiles = await setup();
  assert.deepEqual(await profiles.check("Ajay_George"), { username: "ajay_george", available: true, problems: [], message: null });
  const claimed = await profiles.claimUsername(SESSION, "Ajay_George");
  assert.ok(claimed.ok);
  assert.equal(claimed.value.username, "ajay_george");
  assert.equal(claimed.value.needs, null);
  assert.deepEqual(await profiles.check("ajay_george"), { username: "ajay_george", available: false, problems: [], message: "That username is taken." });
});

test("a username that breaks the rules is explained, not just refused", async () => {
  const profiles = await setup();
  const short = await profiles.check("aj");
  assert.equal(short.available, false);
  assert.deepEqual(short.problems, ["length"]);
  assert.match(short.message ?? "", /3 to 30 characters/);
  const claim = await profiles.claimUsername(SESSION, "ajay george!");
  assert.equal(claim.ok ? "" : claim.error.code, "INVALID_REQUEST");
});

test("display name: trimmed, limited, clearable", async () => {
  const profiles = await setup();
  const set = await profiles.setDisplayName(SESSION, "  Ajay   George ");
  assert.ok(set.ok);
  assert.equal(set.value.displayName, "Ajay George");
  assert.equal((await profiles.setDisplayName(SESSION, "x".repeat(51))).ok, false);
  assert.equal((await profiles.setDisplayName(SESSION, "bad\u0000name")).ok, false);
  assert.equal((await profiles.setDisplayName(SESSION, 7)).ok, false);
  const cleared = await profiles.setDisplayName(SESSION, "");
  assert.ok(cleared.ok);
  assert.equal(cleared.value.displayName, null);
});

test("a session whose account is gone is told to sign in again", async () => {
  const profiles = await setup([]);
  await assert.rejects(profiles.me(SESSION), (e: { code?: string }) => e.code === "NOT_SIGNED_IN");
});

test("the public side of a profile: username, display name, since when — never emails or wallets", async () => {
  const profiles = await setup();
  assert.ok((await profiles.claimUsername(SESSION, "ajay_g")).ok);
  await profiles.setDisplayName(SESSION, "Ajay G");
  const seen = await profiles.publicProfile("@AJAY_G");
  assert.deepEqual(seen, { username: "ajay_g", displayName: "Ajay G", memberSince: 500 });
  assert.equal(JSON.stringify(seen).includes("example.com"), false);
  assert.equal(await profiles.publicProfile("nobody_here"), undefined);
  assert.equal(await profiles.publicProfile("not a name!"), undefined);
});

test("changing a username: only once one is chosen; taken names refused; the old one is free again", async () => {
  const profiles = await setup([ACCOUNT, { ...ACCOUNT, accountId: "acct_2" }]);
  const early = await profiles.changeUsername(SESSION, "new_name");
  assert.equal(early.ok ? "" : (early.error.details as { reason: string }).reason, "no-username");
  assert.ok((await profiles.claimUsername(SESSION, "first_name")).ok);
  assert.ok((await profiles.claimUsername({ ...SESSION, accountId: "acct_2" }, "taken_name")).ok);
  const taken = await profiles.changeUsername(SESSION, "Taken_Name");
  assert.equal(taken.ok ? "" : taken.error.code, "CONFLICT");
  const same = await profiles.changeUsername(SESSION, "first_name");
  assert.ok(same.ok, "your own name is not taken");
  const changed = await profiles.changeUsername(SESSION, "second_name");
  assert.ok(changed.ok);
  assert.equal(changed.value.username, "second_name");
  assert.equal((await profiles.check("first_name")).available, true);
  const bad = await profiles.changeUsername(SESSION, "x");
  assert.equal(bad.ok ? "" : bad.error.code, "INVALID_REQUEST");
});
