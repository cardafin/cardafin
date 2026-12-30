// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The address book: who is kept and under which name, labels, and
// invitations by email — above all what an invitation does not tell.

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { OutgoingEmail } from "../../ports/mailer.ts";
import type { Person } from "../../ports/people.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { BOOK_MIGRATIONS } from "./book-migrations.ts";
import { BookService, INVITATION_SUBJECT, INVITES_PER_ADDRESS_PER_DAY, INVITES_PER_PAIR_PER_DAY, INVITES_PER_SENDER_PER_DAY, MAX_PENDING_INVITATIONS, RENEW_EVERY_MS, cleanText, namingOf } from "./book.ts";
import { SqlBookStore } from "./book-store.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { PaymentRecord } from "./payments-store.ts";
import { SqlPaymentStore } from "./payments-store.ts";

/** Why something was refused, as the page is told. */
const reasonOf = (r: Result<unknown>): string => (r.ok ? "" : ((r.error.details as { reason?: string } | undefined)?.reason ?? ""));
const session = (accountId: string): Session => ({ id: `s-${accountId}`, accountId, client: "web", credential: { kind: "email", email: "x@example.com" }, issuedAt: 0, expiresAt: 1e15 });
const ME = session("acct_me");
const NADIA = session("acct_nadia");
const AJAY = session("acct_ajay");
/** An address of the Preview test network, as the scenario makes them. */
const ADDRESS = "addr_test1vrhlg682gn7wkj8269endrn7vlkfzlm5xeekddge5e7djkczr7tta";

async function setup(opts: { siteUrl?: string | null } = {}) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...BOOK_MIGRATIONS]);
  const people = new Map<string, Person>([
    ["acct_me", { accountId: "acct_me", username: "abcc", displayName: null }],
    ["acct_nadia", { accountId: "acct_nadia", username: "nadia", displayName: null }],
    ["acct_ajay", { accountId: "acct_ajay", username: "ajay", displayName: "Ajay G" }],
  ]);
  const emails = new Map<string, string[]>([["acct_me", ["me@example.com"]], ["acct_nadia", ["nadia@example.com"]], ["acct_ajay", ["ajay@example.com", "ajay.second@example.com"]], ["acct_new", ["new@example.com"]]]);
  const account = (id: string): LinkedAccount | undefined =>
    emails.has(id) ? { accountId: id, createdAt: 0, credentials: emails.get(id)!.map((email) => ({ ref: { kind: "email" as const, email }, linkedAt: 0 })) } : undefined;
  const links: AccountLinkStore = {
    get: async (id) => account(id),
    findByCredential: async (ref) => {
      if (ref.kind !== "email") return undefined;
      const id = [...emails].find(([, list]) => list.includes(ref.email))?.[0];
      return id ? account(id) : undefined;
    },
    create: async () => ok(account("acct_me")!),
    link: async () => ok(account("acct_me")!),
    unlink: async () => ok(account("acct_me")!),
    touch: async () => {},
  };
  const mail: OutgoingEmail[] = [];
  let now = 1_000_000;
  const store = new SqlBookStore(db);
  const payments = new SqlPaymentStore(db);
  const book = new BookService({
    store,
    payments,
    links,
    people: { get: async (id) => people.get(id), byUsername: async (u) => [...people.values()].find((p) => p.username === u), searchUsernames: async () => [] },
    mailer: { send: async (e) => { mail.push(e); } },
    clock: { now: () => now },
    network: "Preview",
    ...(opts.siteUrl === null ? {} : { siteUrl: opts.siteUrl ?? "https://cardafin.example/" }),
  });
  const paid = (over: Partial<PaymentRecord>): Promise<PaymentRecord> =>
    payments.insert({
      id: payments.newId(), kind: "payment", payerId: "acct_me", payFrom: null, recipientId: "acct_nadia", recipientVia: "username", recipientLabel: "@nadia", recipientEmail: null,
      toAddress: null, inboxRewardAddress: null, assets: { lovelace: 4_800_000n }, note: null, status: "paid", bodyHex: null, fee: null, txHash: null, createdAt: now, expiresAt: null, paidAt: now, ...over,
    });
  const tokenIn = (m: OutgoingEmail): string => /invite=([A-Za-z0-9_-]+)/.exec(m.text)?.[1] ?? "";
  const stopIn = (m: OutgoingEmail): string => /stop\?token=([A-Za-z0-9_-]+)/.exec(m.text)?.[1] ?? "";
  return { book, store, payments, people, mail, paid, tokenIn, stopIn, tick: (ms: number) => { now += ms; }, at: () => now };
}

test("cleanText: trimmed, single-spaced, empty means none; too long or odd characters are refused, not cut", () => {
  assert.deepEqual(cleanText("  Nadia   from work ", 50, "name"), ok("Nadia from work"));
  assert.deepEqual(cleanText("   ", 50, "name"), ok(null));
  assert.deepEqual(cleanText(undefined, 50, "name"), ok(null));
  assert.equal(cleanText("x".repeat(51), 50, "name").ok, false);
  assert.equal(cleanText("a\u0007b", 50, "name").ok, false);
  assert.equal(cleanText(42, 50, "name").ok, false);
});

test("namingOf: the saved handle stays; a change is said only while you have not named them", () => {
  const saved = { savedAs: "nadia", savedDisplay: null, name: null };
  assert.deepEqual(namingOf(saved, { username: "nadia", displayName: null }), { shown: "@nadia", nowCalled: null });
  assert.deepEqual(namingOf(saved, { username: "nadia", displayName: "Nadia Osei" }), { shown: "@nadia", nowCalled: "Nadia Osei" });
  assert.deepEqual(namingOf(saved, { username: "nadia_o", displayName: null }), { shown: "@nadia", nowCalled: "@nadia_o" });
  assert.deepEqual(namingOf({ ...saved, name: "Nadia from work" }, { username: "nadia_o", displayName: "N" }), { shown: "Nadia from work", nowCalled: null });
  assert.deepEqual(namingOf({ savedAs: "ajay", savedDisplay: "Ajay G", name: null }, { username: "ajay", displayName: "Ajay G" }), { shown: "@ajay", nowCalled: null }, "the name they had when saved is no news");
});

test("people you paid, or who paid you, are kept — once, under the handle they had then", async () => {
  const { book, people, paid, tick } = await setup();
  assert.deepEqual((await book.view(ME)).people, []);
  await paid({ note: "Coffee" });
  tick(5000);
  await paid({ payerId: "acct_ajay", recipientId: "acct_me", recipientLabel: "@abcc" });
  await paid({ recipientId: "acct_nadia", status: "open", paidAt: null });
  await paid({ recipientId: null, recipientVia: "address", recipientLabel: ADDRESS });
  const first = await book.view(ME);
  assert.deepEqual(first.people.map((p) => [p.username, p.shown, p.nowCalled, p.lastAt]), [["ajay", "@ajay", null, 1_005_000], ["nadia", "@nadia", null, 1_000_000]], "the latest payment first");
  assert.deepEqual((await book.view(NADIA)).people.map((p) => p.username), ["abcc"], "and she has you");

  people.set("acct_nadia", { accountId: "acct_nadia", username: "nadia", displayName: "Nadia Osei" });
  const later = (await book.view(ME)).people.find((p) => p.username === "nadia")!;
  assert.deepEqual([later.shown, later.nowCalled, later.displayName], ["@nadia", "Nadia Osei", "Nadia Osei"]);

  assert.ok((await book.update(ME, "@nadia", { name: " Nadia from work ", note: "owes me a coffee" })).ok);
  const named = (await book.view(ME)).people.find((p) => p.username === "nadia")!;
  assert.deepEqual([named.shown, named.name, named.note, named.nowCalled], ["Nadia from work", "Nadia from work", "owes me a coffee", null]);
  assert.equal((await book.names("acct_me")).people.get("acct_nadia"), "Nadia from work");
  assert.ok((await book.update(ME, "nadia", { name: "", note: "" })).ok);
  assert.equal((await book.view(ME)).people.find((p) => p.username === "nadia")!.shown, "@nadia", "an empty name gives the handle back");
  assert.equal((await book.update(ME, "nadia", { name: "x".repeat(51) })).ok, false);
});

test("removing someone: gone, and the next payment does not bring them back; adding does", async () => {
  const { book, paid } = await setup();
  await paid({});
  assert.ok((await book.remove(ME, "nadia")).ok, "someone you paid can be removed before you ever opened the book");
  assert.equal((await book.remove(ME, "nadia")).ok, false);
  await paid({ note: "again" });
  assert.deepEqual((await book.view(ME)).people, []);
  assert.deepEqual((await book.view(NADIA)).people.map((p) => p.username), ["abcc"], "her book is her own");
  assert.deepEqual(await book.add(ME, "@Nadia"), ok({ username: "nadia" }));
  assert.deepEqual((await book.view(ME)).people.map((p) => p.username), ["nadia"]);
  const self = await book.add(ME, "abcc");
  assert.equal(reasonOf(self), "self");
  const nobody = await book.add(ME, "nobody_here");
  assert.equal(reasonOf(nobody), "not-found");
  assert.equal((await book.add(ME, "not a name")).ok, false);
});

test("labels: a real address of this network gets a name; a stake address, a mainnet address or no name does not", async () => {
  const { book } = await setup();
  const saved = await book.saveLabel(ME, { address: ` ${ADDRESS} `, name: "Café customer", note: "pays on Fridays" });
  assert.ok(saved.ok);
  assert.deepEqual(saved.ok && [saved.value.address, saved.value.name, saved.value.note], [ADDRESS, "Café customer", "pays on Fridays"]);
  assert.deepEqual((await book.names("acct_me")).labels.get(ADDRESS)?.name, "Café customer");
  assert.equal((await book.saveLabel(ME, { address: ADDRESS, name: "" })).ok, false);
  assert.equal((await book.saveLabel(ME, { address: "stake_test1up43xv7ylswv8d00kgp084hvhx0vw0psy6rhp6grwmfrhtq8ghpsk", name: "Stake" })).ok, false);
  assert.equal((await book.saveLabel(ME, { address: "addr1vx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzers66hrl8", name: "Mainnet" })).ok, false);
  assert.equal((await book.saveLabel(ME, { address: "not an address", name: "x" })).ok, false);
  const id = saved.ok ? saved.value.id : "";
  assert.equal((await book.updateLabel(NADIA, id, { name: "Hers" })).ok, false, "another profile cannot touch it");
  const renamed = await book.updateLabel(ME, id, { name: "Friday regular", note: null });
  assert.deepEqual(renamed.ok && [renamed.value.name, renamed.value.note], ["Friday regular", null]);
  assert.deepEqual((await book.view(NADIA)).labels, []);
  assert.ok((await book.removeLabel(ME, id)).ok);
  assert.equal((await book.removeLabel(ME, id)).ok, false);
});

test("an invitation emails a link; accepting it puts each in the other's book — and only then is anything told", async () => {
  const { book, mail, tokenIn } = await setup();
  const sent = await book.invite(ME, { email: " Ajay@Example.com ", name: "ajay" });
  assert.ok(sent.ok);
  assert.deepEqual(sent.ok && [sent.value.email, sent.value.shown], ["ajay@example.com", "ajay"]);
  assert.equal(mail.length, 1);
  assert.equal(mail[0]!.to, "ajay@example.com");
  assert.equal(mail[0]!.subject, INVITATION_SUBJECT, "the same subject on every invitation: nothing the sender chose");
  assert.match(mail[0]!.text, /^@abcc added you to their address book on cardafin/);
  assert.doesNotMatch(mail[0]!.text, /ajay\b(?!@)/i, "not the name the sender gave them either");
  assert.match(mail[0]!.text, /https:\/\/cardafin\.example\/invitations\/stop\?token=[A-Za-z0-9_-]{20,}/);
  assert.match(mail[0]!.text, /https:\/\/cardafin\.example\/address-book\?invite=[A-Za-z0-9_-]{20,}/);
  const view = await book.view(ME);
  assert.deepEqual([view.invited.length, view.people.length], [1, 0], "inviting a member tells the inviter nothing: no username, no person");
  assert.ok(!JSON.stringify(view).includes("Ajay G"));

  assert.deepEqual((await book.view(AJAY)).asked.map((a) => [a.from, a.fromName]), [["@abcc", null]], "the invited person sees it in their own book");
  assert.deepEqual((await book.view(NADIA)).asked, []);

  const accepted = await book.accept(AJAY, { token: tokenIn(mail[0]!) });
  assert.deepEqual(accepted, ok({ from: "@abcc" }));
  const mine = await book.view(ME);
  assert.deepEqual(mine.people.map((p) => [p.username, p.shown, p.name, p.nowCalled]), [["ajay", "ajay", "ajay", null]], "under the name you invited them as");
  assert.deepEqual(mine.invited, []);
  assert.deepEqual((await book.view(AJAY)).people.map((p) => p.shown), ["@abcc"]);
  assert.deepEqual((await book.view(AJAY)).asked, []);
  const twice = await book.accept(NADIA, { token: tokenIn(mail[0]!) });
  assert.equal(reasonOf(twice), "invitation-closed", "a link works once");
});

test("a link can be accepted with another email; by id only by the person it was sent to; never your own", async () => {
  const { book, mail, tokenIn } = await setup();
  const sent = await book.invite(ME, { email: "someone-else@example.com" });
  assert.ok(sent.ok);
  const id = sent.ok ? sent.value.id : "";
  assert.equal((await book.accept(NADIA, { id })).ok, false, "not sent to her: the id alone is not enough");
  const own = await book.accept(ME, { token: tokenIn(mail[0]!) });
  assert.equal(reasonOf(own), "self");
  assert.equal((await book.accept(NADIA, {})).ok, false);
  assert.equal((await book.accept(NADIA, { token: "x".repeat(32) })).ok, false);
  assert.ok((await book.accept(NADIA, { token: tokenIn(mail[0]!) })).ok, "whoever holds the link may accept it, whatever email they signed in with");
  assert.deepEqual((await book.view(ME)).people.map((p) => p.shown), ["@nadia"]);

  const second = await book.invite(ME, { email: "ajay.second@example.com" });
  assert.ok((await book.accept(AJAY, { id: second.ok ? second.value.id : "" })).ok, "sent to one of his emails: he accepts from his own book");
});

test("someone with no username yet is asked to choose one before accepting", async () => {
  const { book, mail, tokenIn } = await setup();
  await book.invite(ME, { email: "new@example.com" });
  const r = await book.accept(session("acct_new"), { token: tokenIn(mail[0]!) });
  assert.equal(reasonOf(r), "needs-username");
  assert.equal((await book.view(ME)).invited.length, 1, "and the invitation is still open");
});

test("New link: the old one dies, not more often than once a minute; Cancel; inviting the same email again is a new link", async () => {
  const { book, mail, tokenIn, tick } = await setup();
  const sent = await book.invite(ME, { email: "ajay@example.com" });
  const id = sent.ok ? sent.value.id : "";
  const soon = await book.renew(ME, id);
  assert.equal(soon.ok ? "" : soon.error.code, "RATE_LIMITED");
  tick(RENEW_EVERY_MS);
  assert.equal((await book.renew(NADIA, id)).ok, false, "only the owner");
  const renewed = await book.renew(ME, id);
  assert.ok(renewed.ok);
  assert.equal(mail.length, 2);
  assert.notEqual(tokenIn(mail[1]!), tokenIn(mail[0]!));
  assert.equal((await book.accept(AJAY, { token: tokenIn(mail[0]!) })).ok, false, "the old link is dead");
  tick(RENEW_EVERY_MS);
  // The invitation and one new link: that is what one sender may send one address in a day. The link they have keeps working.
  const third = await book.invite(ME, { email: "AJAY@example.com" });
  assert.deepEqual([third.ok ? "" : third.error.code, reasonOf(third), mail.length], ["RATE_LIMITED", "invitation-sent-today", 2]);
  assert.equal(reasonOf(await book.renew(ME, id)), "invitation-sent-today");
  tick(24 * 60 * 60 * 1000);
  const again = await book.invite(ME, { email: "AJAY@example.com" });
  assert.deepEqual([again.ok && again.value.id, mail.length, (await book.view(ME)).invited.length], [id, 3, 1], "one invitation per email");
  assert.ok((await book.cancel(ME, id)).ok);
  assert.equal((await book.cancel(ME, id)).ok, false);
  assert.equal((await book.accept(AJAY, { token: tokenIn(mail[2]!) })).ok, false, "cancelled: the link is dead");
  assert.deepEqual((await book.view(AJAY)).asked, []);
});

test("No thanks tells the inviter nothing; your own email and nonsense are refused; twenty at most wait", async () => {
  const { book } = await setup();
  const sent = await book.invite(ME, { email: "ajay@example.com" });
  const id = sent.ok ? sent.value.id : "";
  assert.ok((await book.decline(AJAY, { id })).ok);
  assert.deepEqual((await book.view(AJAY)).asked, []);
  assert.deepEqual((await book.view(ME)).invited.map((i) => i.id), [id], "to the inviter it still waits");
  assert.equal((await book.accept(AJAY, { id })).ok, false);

  const self = await book.invite(ME, { email: "ME@example.com" });
  assert.equal(reasonOf(self), "self");
  assert.equal((await book.invite(ME, { email: "not-an-email" })).ok, false);
  assert.equal((await book.invite(ME, { email: 7 })).ok, false);
  for (let i = 1; i < MAX_PENDING_INVITATIONS; i++) assert.ok((await book.invite(ME, { email: `friend${i}@example.com` })).ok);
  const tooMany = await book.invite(ME, { email: "one-more@example.com" });
  assert.equal(tooMany.ok ? "" : tooMany.error.code, "RATE_LIMITED");
});

test("without a site address the email has no link, and says where the invitation waits", async () => {
  const { book, mail } = await setup({ siteUrl: null });
  await book.invite(ME, { email: "ajay@example.com" });
  assert.doesNotMatch(mail[0]!.text, /https?:\/\//);
  assert.match(mail[0]!.text, /look in Address book/);
});

// --- invitations are an email cardafin sends for a stranger: rationed, plain, and stoppable (docs/SECURITY-REVIEW.md) ---

test("invitations are not a relay: cancel-and-invite-again buys nothing, a display name never travels, and a day's sends are counted per sender", async () => {
  const { book, mail, people, tick } = await setup();
  people.set("acct_me", { accountId: "acct_me", username: "abcc", displayName: "FREE MONEY at evil.example" });
  // Invite, cancel, invite, cancel…: the old loop sent an email every round.
  for (let i = 0; i < 6; i++) {
    const sent = await book.invite(ME, { email: "victim@example.com", name: "CLICK evil.example" });
    if (sent.ok) assert.ok((await book.cancel(ME, sent.value.id)).ok);
    else assert.equal(reasonOf(sent), "invitation-sent-today");
  }
  assert.equal(mail.length, INVITES_PER_PAIR_PER_DAY, "two emails to one address from one sender in a day, however they go about it");
  for (const m of mail) {
    assert.equal(m.subject, INVITATION_SUBJECT);
    assert.doesNotMatch(`${m.subject} ${m.text}`, /FREE MONEY|CLICK|evil\.example/, "nothing the sender wrote is in the email");
  }
  // Per sender, across addresses.
  mail.length = 0;
  let refused = "";
  for (let i = 0; i < INVITES_PER_SENDER_PER_DAY; i++) {
    const sent = await book.invite(ME, { email: `person${i}@example.com` });
    if (!sent.ok) { refused = reasonOf(sent); break; }
    assert.ok((await book.cancel(ME, sent.value.id)).ok);
  }
  assert.equal(refused, "invitations-today");
  assert.equal(mail.length, INVITES_PER_SENDER_PER_DAY - INVITES_PER_PAIR_PER_DAY, "twenty a day in all");
  tick(24 * 60 * 60 * 1000);
  assert.ok((await book.invite(ME, { email: "tomorrow@example.com" })).ok, "and the next day is a new day");
});

test("one address gets three invitations a day from everybody together; past that nothing is sent and the sender is told nothing different", async () => {
  const { book, mail } = await setup();
  const answers = [];
  for (const who of [ME, NADIA, AJAY, session("acct_new"), session("acct_fifth")]) {
    const sent = await book.invite(who, { email: "popular@example.com" });
    assert.ok(sent.ok, sent.ok ? "" : sent.error.message);
    answers.push(Object.keys(sent.value).sort().join());
  }
  assert.equal(mail.length, INVITES_PER_ADDRESS_PER_DAY);
  assert.equal(new Set(answers).size, 1, "the answer has the same shape whether or not an email left");
});

test("the link at the foot of an invitation stops every future invitation to that address, from anyone; the senders are told nothing", async () => {
  const { book, mail, stopIn, tick } = await setup();
  await book.invite(ME, { email: "ajay@example.com" });
  await book.invite(NADIA, { email: "ajay@example.com" });
  assert.equal(mail.length, 2);
  assert.equal((await book.view(AJAY)).asked.length, 2);
  // A token that is not one changes nothing, and answers the same.
  assert.equal(await book.stopByToken("x".repeat(32)), true);
  assert.equal(await book.stopByToken(7), true);
  assert.equal((await book.view(AJAY)).asked.length, 2);
  assert.equal(await book.stopByToken(stopIn(mail[0]!)), true);
  assert.deepEqual((await book.view(AJAY)).asked, [], "the ones waiting are closed");
  assert.equal((await book.view(ME)).invited.length, 1, "to their senders they still look as if they were waiting");
  assert.equal((await book.view(NADIA)).invited.length, 1);
  // From now on: the answer is the same, and no email leaves — today, tomorrow, from someone new.
  tick(24 * 60 * 60 * 1000);
  const later = await book.invite(session("acct_new"), { email: "AJAY@example.com" });
  assert.ok(later.ok);
  tick(RENEW_EVERY_MS);
  assert.ok((await book.renew(ME, (await book.view(ME)).invited[0]!.id)).ok);
  assert.equal(mail.length, 2, "nothing more was sent");
  assert.deepEqual((await book.view(AJAY)).asked, [], "and nothing shows in their book");
  // His other address never said stop.
  assert.ok((await book.invite(ME, { email: "ajay.second@example.com" })).ok);
  assert.equal(mail.length, 3);
  // Signed in, he can stop them all, and allow them again.
  assert.deepEqual(await book.setInvitations(AJAY, false), { invitations: "stopped" });
  assert.equal(await book.invitationsStopped(AJAY), true);
  assert.deepEqual((await book.view(AJAY)).asked, []);
  assert.deepEqual(await book.setInvitations(AJAY, true), { invitations: "allowed" });
  assert.equal(await book.invitationsStopped(AJAY), false);
});

test("someone you blocked cannot reach you with an invitation: no email, nothing in your book, and they cannot tell", async () => {
  const { book, mail, payments } = await setup();
  await payments.block("acct_ajay", "acct_me", 1);
  const sent = await book.invite(ME, { email: "ajay@example.com" });
  assert.ok(sent.ok);
  assert.equal(mail.length, 0);
  assert.deepEqual((await book.view(AJAY)).asked, []);
  assert.equal((await book.view(ME)).invited.length, 1);
  // Someone else's invitation to him arrives as ever.
  assert.ok((await book.invite(NADIA, { email: "ajay@example.com" })).ok);
  assert.equal(mail.length, 1);
  assert.deepEqual((await book.view(AJAY)).asked.map((a) => a.from), ["@nadia"]);
});
