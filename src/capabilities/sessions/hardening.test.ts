// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The parts of sign-in that only show with a clock in hand: a session left
// alone runs out before its thirty days, a changed password ends the other
// sessions, limits live where a restart cannot reset them, and an
// authenticator key is stored sealed. On SQLite, with a clock that is moved
// by hand. (The same rules over HTTP: src/http/security.test.ts.)

import test from "node:test";
import assert from "node:assert/strict";

import { AesGcmSecretBox, newSecretKey, parseSecretKey } from "../../adapters/crypto/secret-box.ts";
import { TestInbox } from "../../adapters/memory/inbox.ts";
import { RATE_LIMIT_MIGRATIONS, SqlRateLimiter } from "../../adapters/sql/rate-limiter.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { fail } from "../../core/errors.ts";
import type { IdentityVerifier } from "../../ports/identity.ts";
import { migrate } from "../../services/migrations.ts";
import { nullLogger } from "../../services/logger.ts";
import { SqlTotpStore } from "./factors.ts";
import { SESSIONS_MIGRATIONS } from "./migrations.ts";
import { CODES_PER_CLIENT_PER_HOUR, PASSWORD_FAILS_PER_EMAIL, SESSION_IDLE_MS, SESSION_TTL_MS, SignInService, sqlSignInStores } from "./service.ts";
import { SqlAccountLinkStore, SqlSessionStore } from "./stores.ts";
import { matchTotp } from "./totp.ts";

const DAY = 24 * 60 * 60 * 1000;
const noWallets: IdentityVerifier = { verify: async () => fail("INVALID_SIGNATURE", "no wallets in this test") };

function box(name: string) {
  const parsed = parseSecretKey(`${name}:${newSecretKey()}`);
  assert.ok(parsed.ok);
  return new AesGcmSecretBox(parsed.value);
}

async function setup(db = new SqliteDatabase(":memory:"), secrets = box("test")) {
  await migrate(db, [...RATE_LIMIT_MIGRATIONS, ...SESSIONS_MIGRATIONS]);
  let now = Date.parse("2026-12-01T09:00:00Z");
  const clock = { now: () => now, advance: (ms: number) => { now += ms; } };
  const inbox = new TestInbox({ now: clock.now });
  const sessions = new SqlSessionStore(db);
  const accounts = new SqlAccountLinkStore(db);
  /** A service as a freshly started process would have it: nothing kept from before but the database. */
  const start = () =>
    new SignInService({ accounts, sessions, ...sqlSignInStores(db, secrets), limits: new SqlRateLimiter(db), mailer: inbox, identity: noWallets, network: "Preview", clock, log: nullLogger() });
  const service = start();
  const signIn = async (email: string, from = "10.0.0.1") => {
    const started = await service.startEmail(email, from);
    assert.ok(started.ok, started.ok ? "" : started.error.message);
    const signed = await service.verifyEmail(email, inbox.latestCode(email)!, "web");
    assert.ok(signed.ok && signed.value.signedIn);
    return signed.value;
  };
  return { db, clock, inbox, sessions, accounts, service, start, signIn, secrets };
}

test("a session nobody uses is over after two weeks, whatever its expiry says; one in use lives its thirty days and no longer", async () => {
  const s = await setup();
  const left = await s.signIn("left@example.com");
  const used = await s.signIn("used@example.com");
  assert.ok(SESSION_IDLE_MS < SESSION_TTL_MS);

  // Thirteen days on: both still good. Only one of them is used from here.
  s.clock.advance(13 * DAY);
  assert.ok(await s.sessions.authenticate(used.token, s.clock.now()));
  assert.ok(await s.sessions.authenticate(left.token, s.clock.now()));
  // Fourteen days after its last use, the other is over — and gone from the table, not merely refused.
  s.clock.advance(SESSION_IDLE_MS + 1);
  assert.equal(await s.sessions.authenticate(left.token, s.clock.now()), undefined);
  assert.equal(await s.sessions.get(left.session.id), undefined);
  // (That is day 27: the used one went idle too.) A session kept in use:
  const kept = await s.signIn("kept@example.com");
  for (let day = 0; day < 29; day += 1) {
    s.clock.advance(DAY);
    assert.ok(await s.sessions.authenticate(kept.token, s.clock.now()), `day ${day + 1}`);
  }
  // …still ends when its thirty days are up, however busy it was.
  s.clock.advance(DAY + 1);
  assert.equal(await s.sessions.authenticate(kept.token, s.clock.now()), undefined);
  await s.db.close();
});

test("the session list and the sweep know about idleness too", async () => {
  const s = await setup();
  const one = await s.signIn("list@example.com");
  s.clock.advance(SESSION_IDLE_MS + 1);
  const two = await s.signIn("list@example.com", "10.0.0.2");
  const listed = await s.service.listSessions(two.session);
  assert.deepEqual(listed.map((x) => x.id), [two.session.id], "a session that has run out idle is not listed as a way in");
  assert.equal(await s.sessions.get(one.session.id), undefined, "and signing in swept it away");
  await s.db.close();
});

test("changing a password ends every other session of the profile; setting the first one does not", async () => {
  const s = await setup();
  const laptop = await s.signIn("owner@example.com");
  const phone = await s.signIn("owner@example.com");
  const first = await s.service.setPassword(laptop.session, "a long first password 1");
  assert.ok(first.ok);
  assert.ok(await s.sessions.authenticate(phone.token, s.clock.now()), "nothing was replaced, so nobody is signed out");

  const changed = await s.service.setPassword(laptop.session, "a long second password 2", "a long first password 1");
  assert.ok(changed.ok);
  assert.equal(await s.sessions.authenticate(phone.token, s.clock.now()), undefined, "whoever else was signed in, is not");
  assert.ok(await s.sessions.authenticate(laptop.token, s.clock.now()), "the session that changed it stays");
  // A wrong current password changes nothing and ends nothing.
  const again = await s.signIn("owner@example.com");
  assert.equal((await s.service.setPassword(laptop.session, "a long third password 3", "not it")).ok, false);
  assert.ok(await s.sessions.authenticate(again.token, s.clock.now()));
  await s.db.close();
});

test("limits are counted in the database: a new process (a restart, another instance) starts where the last one stopped", async () => {
  const s = await setup();
  await s.signIn("victim@example.com");
  await s.service.setPassword((await s.signIn("victim@example.com")).session, "the right password 99");

  for (let i = 0; i < PASSWORD_FAILS_PER_EMAIL; i += 1) {
    const wrong = await s.service.passwordSignIn("victim@example.com", "guess", { client: "web" }, "203.0.113.9");
    assert.equal(wrong.ok ? "" : wrong.error.code, "INVALID_CODE");
  }
  // Another instance takes the next request: it knows.
  const other = s.start();
  const blocked = await other.passwordSignIn("victim@example.com", "the right password 99", { client: "web" }, "198.51.100.4");
  assert.equal(blocked.ok ? "" : blocked.error.code, "RATE_LIMITED", "even the right password, from elsewhere, waits");
  // Fifteen minutes later it works again.
  s.clock.advance(15 * 60 * 1000 + 1);
  assert.ok((await other.passwordSignIn("victim@example.com", "the right password 99", { client: "web" }, "198.51.100.4")).ok);

  // Codes asked for from one place: the count is shared too.
  let sent = 0;
  for (let i = 0; i < CODES_PER_CLIENT_PER_HOUR + 5; i += 1) {
    const service = i % 2 === 0 ? s.service : other;
    if ((await service.startEmail(`someone-${i}@example.com`, "192.0.2.77")).ok) sent += 1;
  }
  assert.equal(sent, CODES_PER_CLIENT_PER_HOUR);
  assert.equal((await s.start().startEmail("one-more@example.com", "192.0.2.77")).ok, false);
  assert.ok((await s.start().startEmail("one-more@example.com", "192.0.2.78")).ok, "another place is not held back");
  await s.db.close();
});

test("an authenticator key is stored sealed, opens for the account it belongs to, and for no other", async () => {
  const s = await setup();
  const who = await s.signIn("totp@example.com");
  const started = await s.service.totpSetup(who.session);
  assert.ok(started.ok);
  const secret = started.value.secret;
  const [pending] = await s.db.query<{ pending_secret: string }>("SELECT pending_secret FROM account_totp");
  assert.match(pending!.pending_secret, /^sealed:v1:test:/);
  assert.equal(pending!.pending_secret.includes(secret), false);

  // The first code turns it on; what is stored then is sealed again, for its own column.
  const code = (at: number) => {
    // The code the app would show: found by trying, as the service checks (matchTotp is the only door).
    for (let n = 0; n < 1_000_000; n += 1) {
      const text = String(n).padStart(6, "0");
      if (matchTotp(secret, text, at) !== undefined) return text;
    }
    throw new Error("no code");
  };
  const enabled = await s.service.totpEnable(who.session, code(s.clock.now()));
  assert.ok(enabled.ok, enabled.ok ? "" : enabled.error.message);
  const [on] = await s.db.query<{ secret: string; pending_secret: string | null }>("SELECT secret, pending_secret FROM account_totp");
  assert.match(on!.secret, /^sealed:v1:test:/);
  assert.equal(on!.pending_secret, null);
  assert.equal(JSON.stringify(await s.db.query("SELECT * FROM account_totp")).includes(secret), false);
  assert.equal((await new SqlTotpStore(s.db, s.secrets).get(who.account.accountId))?.secret, secret);

  // Copied onto another account's row, it does not open there: a row cannot borrow a key.
  const other = await s.signIn("other@example.com");
  await s.db.query("INSERT INTO account_totp (account_id, secret, enabled_at, last_step) VALUES ($1, $2, 1, 0)", [other.account.accountId, on!.secret]);
  await assert.rejects(new SqlTotpStore(s.db, s.secrets).get(other.account.accountId), /cannot read its authenticator keys/);
  // And with another server key: an error, never "the authenticator is off".
  await assert.rejects(new SqlTotpStore(s.db, box("other")).get(who.account.accountId), /cannot read its authenticator keys/);
  await assert.rejects(new SqlTotpStore(s.db).get(who.account.accountId), /cannot read its authenticator keys/, "nor with no key at all");
  await s.db.close();
});

test("authenticator keys stored before sealing began are sealed at start, once, and still work", async () => {
  const s = await setup();
  const who = await s.signIn("before@example.com");
  await s.db.query("INSERT INTO account_totp (account_id, secret, enabled_at, last_step) VALUES ($1, $2, 1, 0)", [who.account.accountId, "JBSWY3DPEHPK3PXP"]);
  const store = new SqlTotpStore(s.db, s.secrets);
  assert.equal((await store.get(who.account.accountId))?.secret, "JBSWY3DPEHPK3PXP", "read as it is until then");
  assert.deepEqual(await store.sealStoredSecrets(), { sealed: 1, unreadable: 0 });
  assert.deepEqual(await store.sealStoredSecrets(), { sealed: 0, unreadable: 0 }, "a second start seals nothing");
  const [row] = await s.db.query<{ secret: string }>("SELECT secret FROM account_totp");
  assert.match(row!.secret, /^sealed:v1:test:/);
  assert.equal((await store.get(who.account.accountId))?.secret, "JBSWY3DPEHPK3PXP");
  // Sealed by a key this server does not have: counted, and left alone.
  assert.deepEqual(await new SqlTotpStore(s.db, box("newer")).sealStoredSecrets(), { sealed: 0, unreadable: 1 });
  assert.equal((await s.db.query<{ secret: string }>("SELECT secret FROM account_totp"))[0]!.secret, row!.secret);
  await s.db.close();
});
