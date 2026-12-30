// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paying people, on the seeded test network: who can be found, where a
// payment lands (a one-time inbox address, never handed out twice), the
// limits, who cannot be paid, moving money between one's own
// accounts. Signing and submitting, with the test wallet's real keys, is in
// test-wallet/test/payments.test.mjs.

import test from "node:test";
import assert from "node:assert/strict";

import { POOLS, poolByTicker, seededTestnet, testWalletAccount } from "../../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import { decodeTx } from "../../core/tx.ts";
import type { OutgoingEmail } from "../../ports/mailer.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import type { AccountLinkStore, CredentialRef, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { BOOK_MIGRATIONS } from "./book-migrations.ts";
import { BookService, INVITATION_SUBJECT } from "./book.ts";
import { SqlBookStore } from "./book-store.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { EMAILED_MESSAGE, MAX_OPEN_OWN, MAX_OPEN_PER_RECIPIENT, PAIR_QUOTES_PER_HOUR, MAX_OPEN_PER_PAYER, PaymentsService, buildFromParts, partsOf, shortOfAdaWords } from "./payments.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { AccountsService, INBOX_SIZE } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

const keyOf = (wallet: string, account: number) => TEST_WALLETS.find((w) => w.id === wallet)!.accounts[account]!.accountPublicKeyHex;
const shared = (wallet: string, ...accounts: number[]) => accounts.map((index) => ({ index, publicKeyHex: keyOf(wallet, index) }));
const stake = (wallet: string, account = 0) => testWalletAccount(wallet, account).rewardAddress;

type Who = { id: string; username: string; email: string; wallet?: string; displayName?: string };

async function world(people: Who[]) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...BOOK_MIGRATIONS]);
  /** How many statements the database has run: the same work for a member's email as for nobody's is counted here. */
  const work = { statements: 0 };
  const run = db.query.bind(db);
  db.query = ((sql: string, params?: never) => {
    work.statements += 1;
    return run(sql, params);
  }) as typeof db.query;
  const net = seededTestnet();
  const accounts = new Map<string, LinkedAccount>();
  for (const p of people) {
    accounts.set(p.id, {
      accountId: p.id,
      createdAt: 0,
      credentials: [
        { ref: { kind: "email", email: p.email }, linkedAt: 0 },
        ...(p.wallet ? [{ ref: { kind: "wallet" as const, rewardAddress: stake(p.wallet) }, linkedAt: 1, label: "Cardafin Web Wallet" }] : []),
      ],
    });
  }
  const links: AccountLinkStore = {
    get: async (id) => accounts.get(id),
    findByCredential: async (ref: CredentialRef) =>
      [...accounts.values()].find((a) => a.credentials.some((c) => c.ref.kind === ref.kind && JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(accounts.values().next().value!),
    link: async () => ok(accounts.values().next().value!),
    unlink: async () => ok(accounts.values().next().value!),
    touch: async () => {},
  };
  const directory: PeopleDirectory = {
    get: async (id) => people.filter((p) => p.id === id).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null }))[0],
    byUsername: async (u) => people.filter((p) => p.username === u).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null }))[0],
    searchUsernames: async (prefix) => people.filter((p) => p.username.startsWith(prefix)).map((p): Person => ({ accountId: p.id, username: p.username, displayName: p.displayName ?? null })),
  };
  const sent: OutgoingEmail[] = [];
  let now = 1_000_000;
  const clock = { now: () => now };
  const store = new SqlPaymentStore(db);
  const chain = { accounts: net, stake: net, assets: net, delegator: net, submitter: net };
  const accountsService = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock, payments: store });
  const mailer = { send: async (e: OutgoingEmail) => { sent.push(e); } };
  const bookStore = new SqlBookStore(db);
  const book = new BookService({ store: bookStore, payments: store, links, people: directory, mailer, clock, network: "Preview", siteUrl: "https://cardafin.example" });
  const payments = new PaymentsService({
    payments: store, accounts: accountsService, links, people: directory, chain, mailer, network: "Preview", clock,
    book: bookStore,
    invite: (s, email) => book.invite(s, { email, wantsToPay: true }),
  });
  const session = (id: string): Session => ({ id: `s-${id}`, accountId: id, client: "web", credential: { kind: "email", email: "x" }, issuedAt: 0, expiresAt: 1e15 });
  const connect = async (id: string, wallet: string, ...idx: number[]) => {
    const r = await accountsService.connect(session(id), { rewardAddress: stake(wallet), accounts: shared(wallet, ...idx), walletName: wallet, walletApp: "Cardafin Web Wallet" });
    assert.ok(r.ok, r.ok ? "" : r.error.message);
    return r.value;
  };
  return { db, net, store, payments, book, bookStore, work, accounts: accountsService, session, connect, sent, tick: (ms: number) => { now += ms; }, linksMap: accounts };
}

const PEOPLE: Who[] = [
  { id: "acct_alice", username: "alice_k", email: "alice@example.com", wallet: "alice", displayName: "Alice Kim" },
  { id: "acct_bob", username: "bob", email: "bob@example.com", wallet: "bob" },
  { id: "acct_frank", username: "frank", email: "frank@example.com", wallet: "frank" },
  { id: "acct_dave", username: "dave", email: "dave@example.com", wallet: "dave" },
];
const TEN_ADA = { lovelace: "10000000" };

test("finding people: usernames by prefix (never yourself, never someone hidden); emails and addresses are recognised, never looked up", async () => {
  const w = await world([...PEOPLE, { id: "acct_ali2", username: "alice_hidden", email: "h@example.com" }]);
  await w.payments.saveSettings(w.session("acct_ali2"), { findByUsername: false });
  const search = async (who: string, q: string) => {
    const found = await w.payments.search(w.session(who), q);
    assert.ok(found.ok);
    return found.value;
  };
  const found = await search("acct_bob", "@ali");
  const alice = { username: "alice_k", displayName: "Alice Kim", name: null, canPay: true, why: null };
  assert.deepEqual(found, { kind: "username", known: [], others: [alice], people: [alice], you: null, limited: null });
  assert.deepEqual((await search("acct_alice", "ali")).people, [], "not yourself");
  assert.deepEqual(await search("acct_bob", "someone@example.com"), { kind: "email", known: [], others: [], people: [], you: null, limited: null });
  const addr = testWalletAccount("carol", 0).address("base", "external", 0).address;
  assert.deepEqual(await search("acct_bob", addr), { kind: "address", known: [], others: [], people: [], you: null, limited: null, address: { valid: true } });
  const bad = await search("acct_bob", "addr1qxyz");
  assert.equal(bad.address?.valid, false);
});

test("paying @alice_k: a one-time address in her inbox — an unused account — one per payer until it is paid, never one another payer was shown, and nothing is handed out before the payer's funds are checked", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_frank", "frank", 0);
  const receiving = await w.payments.settings(w.session("acct_alice"));
  assert.equal(receiving.canReceive, true);
  assert.deepEqual([receiving.inbox?.accountIndex, receiving.inbox?.handedOut, receiving.receiveInto?.accountIndex, receiving.receiveInto?.private], [2, 0, 0, true], "into account 0, privately: account 2 is the spare");

  const q1 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, note: "for lunch" });
  assert.ok(q1.ok && q1.value.status === "open", q1.ok ? "" : q1.error.message);
  const inbox = testWalletAccount("alice", 2);
  const p1 = await w.store.get(q1.value.id);
  assert.equal(p1?.toAddress, inbox.address("enterprise", "external", 0).address, "Alice's account 2, enterprise #0: no stake part");
  assert.equal(q1.value.summary.to.oneTime, true);
  assert.equal(q1.value.summary.to.displayName, "Alice Kim");
  assert.equal(q1.value.summary.sends["lovelace"], "10000000");

  // Starting again costs Alice nothing: the same payer gets the address they were already shown.
  const q2 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: { lovelace: "12000000" } });
  assert.ok(q2.ok && q2.value.status === "open");
  const p2 = await w.store.get(q2.value.id);
  assert.deepEqual([p2?.toAddress, p2?.assets, p2?.note], [inbox.address("enterprise", "external", 0).address, { lovelace: 12_000_000n }, null], "the same address, the new amount, the old note gone");
  assert.equal(await w.store.countOpenByPayer("acct_bob"), 1, "and one payment open between them, not two");
  assert.ok((await w.payments.cancel(w.session("acct_bob"), q2.value.id)).ok);
  const q3 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q3.ok && q3.value.status === "open");
  assert.equal((await w.store.get(q3.value.id))?.toAddress, inbox.address("enterprise", "external", 0).address, "cancelling and starting again does not take another");
  w.tick(16 * 60 * 1000);
  const q4 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q4.ok && q4.value.status === "open");
  assert.equal((await w.store.get(q4.value.id))?.toAddress, inbox.address("enterprise", "external", 0).address, "nor does letting one run out");

  // Another payer never gets an address someone else was shown.
  const f1 = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(f1.ok && f1.value.status === "open");
  assert.equal((await w.store.get(f1.value.id))?.toAddress, inbox.address("enterprise", "external", 1).address);

  const tooMuch = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: { lovelace: "999000000000" } });
  assert.equal(tooMuch.ok ? "" : tooMuch.error.code, "INSUFFICIENT_FUNDS");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1], "no funds, no address");

  // Once money has come to the address, it is used: the same payer's next payment gets a new one.
  w.net.fund(inbox.address("enterprise", "external", 0).address, { lovelace: 10_000_000n });
  const q5 = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q5.ok && q5.value.status === "open");
  assert.equal((await w.store.get(q5.value.id))?.toAddress, inbox.address("enterprise", "external", 2).address);

  const settings = await w.payments.settings(w.session("acct_alice"));
  assert.equal(settings.inbox?.accountIndex, 2);
  assert.equal(settings.inbox?.handedOut, 3);
});

test("tokens and NFTs: they travel with their ada, which is added and shown", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const spend = await w.accounts.spendable("acct_bob", stake("bob"));
  assert.ok(spend.ok);
  const nft = Object.keys(spend.value.utxos.find((u) => Object.keys(u.assets).length > 1)!.assets).find((u) => u !== "lovelace")!;
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: { [nft]: "1" } });
  assert.ok(q.ok && q.value.status === "open", q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.sends[nft], "1");
  assert.ok(BigInt(q.value.summary.minAdaAdded) > 1_000_000n);
  assert.equal(q.value.summary.assets[0]?.kind, "nft");
});

test("limits: a payer has at most 5 payments open, and one at a time to any one person; one that ran out frees the payer and costs the person nothing", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const carol = testWalletAccount("carol", 0);
  for (let i = 0; i < MAX_OPEN_PER_PAYER; i++) assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { address: carol.address("base", "external", i).address }, amounts: TEN_ADA })).ok);
  const sixth = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.deepEqual(sixth.ok ? [] : [sixth.error.code, (sixth.error.details as { reason: string }).reason], ["RATE_LIMITED", "payer-open"]);
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [], "refused before any address of Alice's is touched");
  w.tick(16 * 60 * 1000);
  // To one person, the next payment replaces the last: twenty starts are one open payment and one address.
  for (let i = 0; i < 20; i++) assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  assert.equal(await w.store.countOpenByPayer("acct_bob"), 1);
  assert.equal(await w.store.countOpenToRecipient("acct_alice"), 1);
  w.tick(16 * 60 * 1000);
  const later = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(later.ok);
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0], "one address of Alice's, however often Bob started");
});

test("a payer's starts to one person are counted by the hour; a blocked sender gets no payment, no address and no invitation through", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_frank", "frank", 0);
  for (let i = 0; i < PAIR_QUOTES_PER_HOUR; i++) assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  const over = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.deepEqual(over.ok ? [] : [over.error.code, (over.error.details as { reason: string }).reason], ["RATE_LIMITED", "pair-quotes"]);
  assert.ok((await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok, "someone else's are their own");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1]);

  // Alice blocks Frank: his open payment to her is over, and he can start no other.
  assert.equal((await w.payments.block(w.session("acct_alice"), "@nobody_here")).ok, false);
  assert.equal((await w.payments.block(w.session("acct_alice"), "alice_k")).ok, false, "not yourself");
  assert.deepEqual(await w.payments.block(w.session("acct_alice"), "@Frank"), ok({ blocked: "@frank" }));
  assert.deepEqual((await w.payments.blocked(w.session("acct_alice"))).blocked.map((b) => b.username), ["frank"]);
  assert.deepEqual((await w.payments.blocked(w.session("acct_frank"))).blocked, [], "a block list is its owner's");
  assert.equal(await w.store.countOpenByPayer("acct_frank"), 0);
  const refused = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.deepEqual(refused.ok ? [] : [refused.error.code, (refused.error.details as { reason: string }).reason], ["INVALID_REQUEST", "not-taking-payments"]);
  assert.equal(refused.ok ? "" : refused.error.message, "@alice_k is not taking payments right now", "the words a paused person's payers get: a block is not told");
  const wallet = await w.payments.payAddress(w.session("acct_frank"), "@alice_k");
  assert.equal(wallet.ok ? "" : (wallet.error.details as { reason: string }).reason, "cannot-pay");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1], "no further address of hers");
  // His invitation to her address creates a row he can see, and reaches her neither by email nor in her book.
  w.sent.length = 0;
  assert.ok((await w.book.invite(w.session("acct_frank"), { email: "alice@example.com" })).ok);
  assert.equal(w.sent.length, 0);
  assert.deepEqual((await w.book.view(w.session("acct_alice"))).asked, []);
  assert.equal((await w.book.view(w.session("acct_frank"))).invited.length, 1, "to him it looks as any invitation does");
  // Unblocked, he can pay her again.
  assert.equal((await w.payments.unblock(w.session("acct_alice"), "frank")).ok, true);
  assert.equal((await w.payments.unblock(w.session("acct_alice"), "frank")).ok, false);
  assert.ok((await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
});

test("a person's queue: twenty unfinished payments from strangers fill it for other strangers — never for someone they know, never against the payer's own", async () => {
  const strangers: Who[] = Array.from({ length: MAX_OPEN_PER_RECIPIENT }, (_, i) => ({ id: `acct_s${i}`, username: `stranger${i}`, email: `s${i}@example.com` }));
  const w = await world([...PEOPLE, ...strangers]);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_frank", "frank", 0);
  for (const s of strangers) assert.ok((await w.payments.payAddress(w.session(s.id), "@alice_k")).ok);
  assert.ok((await w.payments.payAddress(w.session("acct_s0"), "@alice_k")).ok, "the queue never stops someone for what they hold in it themselves");
  const full = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.deepEqual(full.ok ? [] : [full.error.code, (full.error.details as { reason: string }).reason], ["RATE_LIMITED", "recipient-open"]);
  const fullWallet = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.equal(fullWallet.ok ? "" : (fullWallet.error.details as { reason: string }).reason, "recipient-open");
  assert.equal((await w.store.allocated(stake("alice", 2))).length, MAX_OPEN_PER_RECIPIENT, "and nothing more of hers was handed out");
  // Frank is in Alice's address book: strangers cannot keep him out.
  await w.bookStore.saveContact({ ownerId: "acct_alice", contactId: "acct_frank", savedAs: "frank", savedDisplay: null, now: 1 });
  assert.ok((await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  // And it empties by itself: fifteen minutes on, Bob is let in.
  w.tick(16 * 60 * 1000);
  assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
});

test("an inbox hands out 100, then the next unused account takes over; with none left, the account's own next address", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2, 3);
  await w.connect("acct_bob", "bob", 0);
  assert.ok((await w.payments.saveSettings(w.session("acct_alice"), { inboxRewardAddress: stake("alice", 2) })).ok);
  // A connection offers one unused account; with 2 now the inbox, the next connection offers 3.
  await w.connect("acct_alice", "alice", 0, 1, 2, 3);
  for (let i = 0; i < INBOX_SIZE; i++) {
    await w.store.insert({ id: w.store.newId(), kind: "receive", payerId: "acct_alice", payFrom: null, recipientId: "acct_alice", recipientVia: "self", recipientLabel: "x", recipientEmail: null, toAddress: null, inboxRewardAddress: stake("alice", 2), assets: {}, note: null, status: "shared", bodyHex: null, fee: null, txHash: null, createdAt: 1, expiresAt: null, paidAt: null });
  }
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open");
  assert.equal((await w.store.get(q.value.id))?.toAddress, testWalletAccount("alice", 3).address("enterprise", "external", 0).address, "account 3, from #0");
  assert.equal((await w.payments.settings(w.session("acct_alice"))).inbox?.accountIndex, 3);
  // Dave's wallet shared no spare account: he still receives — at his account's next address.
  await w.connect("acct_dave", "dave", 0);
  const plain = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(plain.ok && plain.value.status === "open");
  assert.equal(plain.value.summary.to.oneTime, false);
  assert.equal((await w.store.get(plain.value.id))?.toAddress, testWalletAccount("dave", 0).address("base", "external", 0).address);
});

test("someone whose wallet cardafin knows no address of yet cannot be paid — and is not said to have no wallet: refused, nothing waits, nobody is emailed", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  const refused = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.equal(refused.ok ? "" : (refused.error.details as { reason: string }).reason, "cannot-receive");
  assert.equal(refused.ok ? "" : refused.error.message, "@dave cannot be paid yet: their wallet has not given cardafin an address. They can fix it by opening Receive.");
  assert.equal(w.sent.length, 0, "no email");
  assert.deepEqual((await w.payments.activity(w.session("acct_bob"))).items, [], "nothing recorded");
  await w.connect("acct_dave", "dave", 0, 1);
  const now = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(now.ok && now.value.status === "open", "once he adds a wallet, he can be paid");
  assert.equal(now.value.summary.to.oneTime, true, "his wallet shared a spare: private");
});

test("paying an email never tells who is a member: one answer, the same work, an invitation by the address book's rules — unless the payer already knows whose it is", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const ask = async (email: string) => {
    const before = w.work.statements;
    const r = await w.payments.quote(w.session("acct_bob"), { to: { email }, amounts: TEN_ADA, note: "for lunch" });
    return { r, statements: w.work.statements - before };
  };
  // A member who can receive, nobody at all, a member with no wallet, and (below) a member hidden by email.
  const member = await ask("Alice@Example.com");
  const nobody = await ask("newcomer@example.com");
  const walletless = await ask("dave@example.com");
  for (const [who, email] of [[member, "alice@example.com"], [nobody, "newcomer@example.com"], [walletless, "dave@example.com"]] as const) {
    assert.deepEqual(who.r, ok({ status: "emailed", to: { label: email, via: "email" }, message: "We emailed them an invitation. Nothing has been sent. You can pay them once they accept." }));
  }
  assert.equal(EMAILED_MESSAGE, "We emailed them an invitation. Nothing has been sent. You can pay them once they accept.", "the words promise no money: nothing is held");
  assert.deepEqual([member.statements, walletless.statements], [nobody.statements, nobody.statements], "the database is asked exactly as much for a member as for nobody");
  // Nothing was built or held: no payment, no address of Alice's.
  assert.deepEqual(await w.store.forOwner("acct_bob"), []);
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), []);
  // Each address got the same email (but for its link), with nothing the payer wrote in it.
  const mails = ["alice@example.com", "newcomer@example.com", "dave@example.com"].map((to) => w.sent.filter((e) => e.to === to));
  assert.deepEqual(mails.map((m) => m.length), [1, 1, 1]);
  const shape = (e: OutgoingEmail) => [e.subject, e.text.replace(/(invite|token)=[A-Za-z0-9_-]+/g, "$1=…")];
  assert.deepEqual(shape(mails[0]![0]!), shape(mails[1]![0]!));
  assert.equal(mails[0]![0]!.subject, INVITATION_SUBJECT);
  assert.match(mails[0]![0]!.text, /^@bob wants to pay you on cardafin\./);
  assert.doesNotMatch(shape(mails[0]![0]!)[1]!, /lunch|10/, "not the note, not the amount");
  // Asking again says the same and sends nothing more today.
  const again = await ask("alice@example.com");
  assert.deepEqual(again.r, member.r);
  assert.equal(w.sent.filter((e) => e.to === "alice@example.com").length, 1);
  // The payer's own address is the one they are told about.
  const self = await w.payments.quote(w.session("acct_bob"), { to: { email: "bob@example.com" }, amounts: TEN_ADA });
  assert.equal(self.ok ? "" : (self.error.details as { reason: string }).reason, "self");

  // Alice accepts the invitation: that is when Bob learns who she is — and is told he can pay her now.
  const invitation = (await w.book.view(w.session("acct_alice"))).asked[0]!;
  assert.equal(invitation.from, "@bob");
  assert.ok((await w.book.accept(w.session("acct_alice"), { id: invitation.id })).ok);
  const told = w.sent.filter((e) => e.to === "bob@example.com");
  assert.deepEqual(told.map((e) => e.subject), ["Someone you wanted to pay is on cardafin now"]);
  assert.match(told[0]!.text, /alice@example\.com.*@alice_k/);
  const known = await w.payments.quote(w.session("acct_bob"), { to: { email: "alice@example.com" }, amounts: TEN_ADA });
  assert.ok(known.ok && known.value.status === "open", known.ok ? "" : known.error.message);
  assert.equal(known.value.summary.to.label, "alice@example.com");
  assert.equal(known.value.summary.to.oneTime, true);
  // Frank never invited her: her email tells him nothing, though she is in Bob's book.
  await w.connect("acct_frank", "frank", 0);
  const stranger = await w.payments.quote(w.session("acct_frank"), { to: { email: "alice@example.com" }, amounts: TEN_ADA });
  assert.ok(stranger.ok && stranger.value.status === "emailed");
  // Hidden by email, or taken out of Bob's book: the same answer as anyone, not a refusal that would say she is there.
  await w.payments.saveSettings(w.session("acct_alice"), { findByEmail: false });
  const hidden = await w.payments.quote(w.session("acct_bob"), { to: { email: "alice@example.com" }, amounts: TEN_ADA });
  assert.ok(hidden.ok && hidden.value.status === "emailed");
  await w.payments.saveSettings(w.session("acct_alice"), { findByEmail: true });
  assert.ok((await w.book.remove(w.session("acct_bob"), "alice_k")).ok);
  const removed = await w.payments.quote(w.session("acct_bob"), { to: { email: "alice@example.com" }, amounts: TEN_ADA });
  assert.ok(removed.ok && removed.value.status === "emailed");
});

test("who can pay: only people you have paid; paying from a big account warns; paying yourself is a move", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.connect("acct_frank", "frank", 0, 1);
  await w.payments.saveSettings(w.session("acct_alice"), { whoCanPay: "paid-before" });
  const refused = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.equal(refused.ok ? "" : (refused.error.details as { reason: string }).reason, "not-accepted");
  const big = await w.payments.quote(w.session("acct_frank"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(big.ok && big.value.status === "open", big.ok ? "" : big.error.message);
  assert.match(big.value.summary.warning ?? "", /holding 1,579 ₳/);
  const self = await w.payments.quote(w.session("acct_bob"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.equal(self.ok ? "" : (self.error.details as { reason: string }).reason, "self");
});

test("an inbox's one-time addresses are always looked at, however far apart: nothing handed out is ever lost", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  // Thirty-five addresses Alice gave out herself, one each to someone in particular.
  let last = "";
  for (let i = 0; i < 35; i++) {
    const given = await w.payments.receiveAddress(w.session("acct_alice"), { label: `customer ${i}` });
    assert.ok(given.ok && given.value.oneTime, given.ok ? "" : given.error.message);
    last = given.value.address;
  }
  w.net.fund(last, { lovelace: 33_000_000n });
  const wallet = (await w.accounts.overview(w.session("acct_alice"))).wallets[0]!;
  const view = await w.accounts.wallet(w.session("acct_alice"), wallet.id);
  assert.ok(view.ok);
  const inbox = view.value.stakeAccounts.find((a) => a.accountIndex === 2)!;
  assert.deepEqual(inbox.inbox, { handedOut: 35, size: INBOX_SIZE });
  assert.deepEqual([...inbox.addresses.enterprise, ...inbox.elsewhere].filter((r) => r.used).map((r) => r.index), [34], "#34, 34 past the last used — found");
  assert.equal(inbox.portfolio.lovelace, 33_000_000n);
});

test("a one-time address to share yourself; moving everything from the inbox to your account", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  const a = await w.payments.receiveAddress(w.session("acct_alice"));
  const b = await w.payments.receiveAddress(w.session("acct_alice"));
  assert.ok(a.ok && b.ok);
  assert.notEqual(a.value.address, b.value.address);
  assert.deepEqual([a.value.oneTime, a.value.accountIndex], [true, 2]);
  w.net.fund(a.value.address, { lovelace: 40_000_000n });
  w.net.fund(b.value.address, { lovelace: 2_000_000n });
  const move = await w.payments.move(w.session("acct_alice"), { from: stake("alice", 2), to: stake("alice", 0) });
  assert.ok(move.ok, move.ok ? "" : move.error.message);
  assert.equal(move.value.summary.coins, 2);
  assert.equal(move.value.summary.remaining, 0);
  assert.equal(BigInt(move.value.summary.moves["lovelace"]!) + BigInt(move.value.summary.fee), 42_000_000n);
  assert.equal(move.value.summary.toAddress, testWalletAccount("alice", 0).address("base", "external", 5).address, "Alice's next receive address");
  const into = await w.payments.move(w.session("acct_alice"), { from: stake("alice", 0), to: stake("alice", 2) });
  assert.match(into.ok ? "" : into.error.message, /only receives payments/);
  const used = await w.payments.saveSettings(w.session("acct_alice"), { inboxRewardAddress: stake("alice", 0) });
  assert.equal(used.ok ? "" : (used.error.details as { reason: string }).reason, "used");
});

// --- no setup: any wallet receives and pays ----------------------------------------------------

test("a wallet cardafin has no key for still pays: its coins by stake key, its change to the address its wallet gives", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_frank", "frank"); // linked only: no keys shared
  const noChange = await w.accounts.spendable("acct_frank", stake("frank"));
  assert.ok(noChange.ok);
  assert.equal(noChange.value.utxos.length, 4, "found through the stake key");
  const q = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open", q.ok ? "" : q.error.message);
  const fromWallet = testWalletAccount("frank", 0).address("base", "internal", 3).address;
  const q2 = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA, changeAddress: fromWallet });
  assert.ok(q2.ok && q2.value.status === "open");
  const decoded = decodeTx(Buffer.from(q2.value.txHex, "hex"));
  assert.ok(decoded.ok);
  assert.equal(decoded.value.body.outputs.at(-1)?.address, fromWallet, "the change goes where Frank's wallet said");
  const foreign = await w.payments.quote(w.session("acct_frank"), { to: { username: "alice_k" }, amounts: TEN_ADA, changeAddress: testWalletAccount("bob", 0).address("base", "external", 0).address });
  assert.ok(foreign.ok, "someone else's address is never used for change: cardafin falls back to one of Frank's");
});

test("a wallet cardafin has no key for still receives: at an address it already uses, or one its wallet gives", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.connect("acct_frank", "frank");
  const frank = await w.payments.quote(w.session("acct_bob"), { to: { username: "frank" }, amounts: TEN_ADA });
  assert.ok(frank.ok && frank.value.status === "open");
  assert.equal(frank.value.summary.to.oneTime, false);
  assert.ok(w.accounts.belongsTo(stake("frank"), (await w.store.get(frank.value.id))!.toAddress!), "one of Frank's own addresses");
  // Dave, linked only and never used: nothing known — until his wallet gives an address.
  await w.connect("acct_dave", "dave");
  const need = await w.payments.receiveAddress(w.session("acct_dave"));
  assert.equal(need.ok ? "" : (need.error.details as { reason: string }).reason, "need-wallet-address");
  const given = testWalletAccount("dave", 0).address("base", "external", 0).address;
  const wrong = await w.payments.receiveAddress(w.session("acct_dave"), { walletAddress: testWalletAccount("bob", 0).address("base", "external", 0).address });
  assert.equal(wrong.ok, false, "an address that is not his is refused");
  const got = await w.payments.receiveAddress(w.session("acct_dave"), { walletAddress: given });
  assert.ok(got.ok);
  assert.deepEqual([got.value.address, got.value.oneTime], [given, false]);
  const paid = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(paid.ok && paid.value.status === "open");
  assert.equal((await w.store.get(paid.value.id))?.toAddress, given);
});

test("receive into the account you choose (remembered); pay from the one you used last; pick coins by hand", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0, 1);
  await w.payments.saveSettings(w.session("acct_alice"), { mode: "open" });
  assert.ok((await w.payments.receiveAddress(w.session("acct_alice"), { rewardAddress: stake("alice", 1) })).ok);
  const r = await w.payments.settings(w.session("acct_alice"));
  assert.deepEqual([r.receiveInto?.accountIndex, r.receiveInto?.private], [1, false]);
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open");
  assert.ok(w.accounts.belongsTo(stake("alice", 1), (await w.store.get(q.value.id))!.toAddress!), "into Alice's account 1");

  const coins = await w.payments.coins(w.session("acct_bob"), stake("bob"));
  assert.ok(coins.ok);
  const small = coins.value.coins.filter((c) => BigInt(c.lovelace) < 2_000_000n).slice(0, 2).map((c) => c.ref);
  const tooSmall = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, coins: small });
  assert.equal(tooSmall.ok ? "" : (tooSmall.error.details as { reason: string }).reason, "picked-coins");
  const big = coins.value.coins[0]!.ref;
  const picked = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, coins: [big] });
  assert.ok(picked.ok && picked.value.status === "open");
  assert.equal((await w.payments.settings(w.session("acct_bob"))).payFrom?.accountIndex, 0);
});

test("between your own accounts: any amount, to the other account's next address; never to someone else's", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const q = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("alice", 1) }, amounts: TEN_ADA, payFrom: stake("alice", 0) });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.to.via, "self");
  assert.match(q.value.summary.to.label, /· Account 1$/);
  assert.equal(q.value.summary.warning, null, "no privacy warning: it is your own money");
  const record = await w.store.get(q.value.id);
  assert.equal(record?.kind, "move");
  assert.equal(record?.toAddress?.startsWith("addr_test1q"), true, "a base address of account 1");
  const same = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("alice", 0) }, amounts: TEN_ADA, payFrom: stake("alice", 0) });
  assert.equal(same.ok, false, "not to the paying account itself");
  const theirs = await w.payments.quote(w.session("acct_alice"), { to: { account: stake("bob", 0) }, amounts: TEN_ADA });
  assert.match(theirs.ok ? "" : theirs.error.message, /not on your profile/);
});

// --- a wallet paying by name: POST /v1/accounts/pay-address, GET /v1/accounts/notifications ---------

test("pay-address: a wallet gets the one-time inbox address a quote would hand out — the same one until it is paid to, never their other addresses", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const inbox = testWalletAccount("alice", 2);
  const a = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.ok(a.ok, a.ok ? "" : a.error.message);
  assert.deepEqual({ ...a.value }, { display: "@alice_k", displayName: "Alice Kim", address: inbox.address("enterprise", "external", 0).address, oneTime: true, expiresAt: 1_000_000 + 15 * 60 * 1000 });
  const b = await w.payments.payAddress(w.session("acct_bob"), "ALICE_K");
  assert.ok(b.ok);
  assert.equal(b.value.address, inbox.address("enterprise", "external", 0).address, "asking again is not a way to use up her addresses");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0]);
  // Paid to: used. The next payment from the same wallet gets the next one.
  w.net.fund(inbox.address("enterprise", "external", 0).address, { lovelace: 5_000_000n });
  const c = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.ok(c.ok);
  assert.equal(c.value.address, inbox.address("enterprise", "external", 1).address, "the next slot");
  // By email a wallet is told nothing — the same for a member as for nobody (the test below) — and nothing is handed out.
  const byEmail = await w.payments.payAddress(w.session("acct_bob"), " Alice@Example.com ");
  assert.equal(byEmail.ok ? "" : (byEmail.error.details as { reason: string }).reason, "cannot-pay");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0, 1]);
  const rec = await w.store.get((await w.store.forOwner("acct_alice")).find((p) => p.inboxIndex === 0)!.id);
  assert.equal(rec?.status, "given");
  assert.equal(rec?.payerId, "acct_bob");
  // Not a quote: nothing to expire, no payer slot used, not in anyone's activity.
  w.tick(16 * 60 * 1000);
  assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  assert.equal((await w.store.get(rec!.id))?.status, "given", "a given address is not expired: money may still arrive");
  assert.deepEqual((await w.payments.activity(w.session("acct_alice"))).items, []);
  assert.equal((await w.payments.settings(w.session("acct_alice"))).attemptsToday, 0);
  // Without a spare account: the account's own next address, as a quote would.
  await w.connect("acct_dave", "dave", 0);
  const dave = await w.payments.payAddress(w.session("acct_bob"), "@dave");
  assert.ok(dave.ok);
  assert.equal(dave.value.oneTime, false);
  assert.equal(dave.value.address, testWalletAccount("dave", 0).address("base", "external", 0).address);
});

test("pay-address: unknown, hidden, walletless, not accepting — one answer, whether or not they exist", async () => {
  const w = await world([...PEOPLE, { id: "acct_hid", username: "hidden", email: "hid@example.com", wallet: "carol" }]);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_hid", "carol", 0, 1);
  await w.payments.saveSettings(w.session("acct_hid"), { findByUsername: false, findByEmail: false });
  const words = async (to: string) => {
    const r = await w.payments.payAddress(w.session("acct_bob"), to);
    assert.equal(r.ok, false, to);
    // The message names what was typed; the rest is the same for everyone.
    return r.ok ? "" : `${r.error.code} ${(r.error.details as { reason: string }).reason} ${r.error.message.replace(/^\S+/, "X")}`;
  };
  const answer = await words("@nobody_here");
  assert.equal(answer, "INVALID_REQUEST cannot-pay X cannot be paid through cardafin yet");
  assert.equal(await words("@dave"), answer, "a member with no wallet");
  assert.equal(await words("@hidden"), answer, "hidden from username search");
  // An email: one answer of its own, the same for nobody, a member with no wallet, a hidden member — and a member who could be paid.
  const byEmail = await words("nobody@example.com");
  assert.equal(byEmail, "INVALID_REQUEST cannot-pay X cannot be paid from a wallet yet. Pay them from cardafin: we email them an invitation, and you can pay them once they accept. Nothing is sent until then.");
  assert.equal(await words("dave@example.com"), byEmail);
  assert.equal(await words("hid@example.com"), byEmail, "hidden from email search");
  assert.equal(await words("alice@example.com"), byEmail, "a member who can receive: a wallet is not told so");
  await w.payments.saveSettings(w.session("acct_alice"), { whoCanPay: "paid-before" });
  assert.equal(await words("@alice_k"), answer, "only accepts from people she paid");
  assert.equal(w.sent.length, 0, "no one is emailed or invited");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [], "nothing handed out");
  const self = await w.payments.payAddress(w.session("acct_bob"), "@bob");
  assert.equal(self.ok ? "" : (self.error.details as { reason: string }).reason, "self");
  const bad = await w.payments.payAddress(w.session("acct_bob"), "addr_test1xyz");
  assert.equal(bad.ok ? "" : bad.error.code, "INVALID_REQUEST");
});

test("pay-address: limited per session (refused asks count too)", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  for (let i = 0; i < PaymentsService.PAY_ADDRESS_PER_SESSION - 1; i++) assert.ok((await w.payments.payAddress(w.session("acct_bob"), "@alice_k")).ok);
  assert.equal((await w.payments.payAddress(w.session("acct_bob"), "@nobody")).ok, false);
  const over = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.equal(over.ok ? "" : over.error.code, "RATE_LIMITED");
  const other = { ...w.session("acct_bob"), id: "s-bob-phone" };
  assert.ok((await w.payments.payAddress(other, "@alice_k")).ok, "another session has its own allowance (on a server it is counted per profile, in the database)");
  w.tick(PaymentsService.PAY_ADDRESS_WINDOW_MS + 1);
  assert.ok((await w.payments.payAddress(w.session("acct_bob"), "@alice_k")).ok, "and the window moves on");
  assert.deepEqual(await w.store.allocated(stake("alice", 2)), [0], "and all of it cost Alice one address");
});

test("a wallet that shares only a receiving account's key (private payments to the @name, nothing else): paid by name at once, at a one-time address", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  // Dave's wallet signs in with account 0 and shares the key of account 1 alone: no key and no address of account 0.
  const dave = await w.accounts.connect(w.session("acct_dave"), { rewardAddress: stake("dave"), accounts: shared("dave", 1), walletName: "dave", walletApp: "Cardafin Web Wallet" });
  assert.ok(dave.ok);
  const found = await w.payments.search(w.session("acct_bob"), "@dave");
  assert.ok(found.ok);
  assert.deepEqual(found.value.others.map((p) => [p.username, p.canPay, p.why]), [["dave", true, null]]);
  const mine = await w.payments.settings(w.session("acct_dave"));
  assert.deepEqual([mine.canReceive, mine.receiving.private, mine.receiving.fix], [true, true, null]);
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "dave" }, amounts: TEN_ADA });
  assert.ok(q.ok && q.value.status === "open", q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.to.oneTime, true);
  assert.equal((await w.store.get(q.value.id))?.toAddress, testWalletAccount("dave", 1).address("enterprise", "external", 0).address);
  const wallet = await w.payments.payAddress(w.session("acct_frank"), "@dave");
  assert.ok(wallet.ok && wallet.value.oneTime);
});

test("notifications: one line per payment paid to you since the cursor, in one money format — and nothing about money 'waiting to be moved'", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  assert.deepEqual(await w.payments.notifications(w.session("acct_alice")), { items: [], cursor: 0 });

  // Bob's wallet paid a given address directly: cardafin sees the coins arrive.
  const given = await w.payments.payAddress(w.session("acct_bob"), "@alice_k");
  assert.ok(given.ok);
  w.net.fund(given.value.address, { lovelace: 7_000_000n });
  // And a payment through the site, paid.
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA, note: "lunch" });
  assert.ok(q.ok && q.value.status === "open");
  w.tick(1000);
  const paid = await w.store.update(q.value.id, { status: "paid", txHash: "ab".repeat(32), paidAt: 1_001_000 });
  w.net.fund(paid!.toAddress!, { lovelace: 10_000_000n });

  const first = await w.payments.notifications(w.session("acct_alice"));
  assert.equal("waiting" in first, false, "there is no 'waiting' count: money at a one-time address can be spent where it lies");
  assert.equal(first.cursor, 1_001_000);
  assert.deepEqual(first.items.map((i) => [i.kind, i.from, i.text, i.at]), [["received", "@bob", "@bob sent you ₳10.00", 1_001_000]], "one payment, one line");
  assert.equal(first.items[0]?.note, "lunch");
  assert.ok(first.items.every((i) => !JSON.stringify(i).includes(given.value.address)), "no address in the news");

  const again = await w.payments.notifications(w.session("acct_alice"), first.cursor);
  assert.deepEqual(again.items, [], "seen payments drop out, and nothing else is left to say");
  assert.deepEqual((await w.payments.notifications(w.session("acct_bob"))).items, [], "the payer gets no news of it");
});

// --- the Send and Receive pages ------------------------------------------------------------------

test("a payment out of several accounts: their coins pooled, and exactly what leaves each one adds up to what is sent and the fee", async () => {
  const w = await world([...PEOPLE, { id: "acct_grace", username: "grace", email: "grace@example.com", wallet: "grace" }]);
  await w.connect("acct_grace", "grace", 0, 1);
  const to = { address: testWalletAccount("carol", 0).address("base", "external", 0).address };
  const amounts = { lovelace: "5000000000" };
  const one = await w.payments.quote(w.session("acct_grace"), { to, amounts, payFrom: stake("grace", 0) });
  assert.equal(one.ok ? "" : one.error.code, "INSUFFICIENT_FUNDS", "account 0 alone does not hold 5,000 ada");
  const q = await w.payments.quote(w.session("acct_grace"), { to, amounts, payFrom: [stake("grace", 0), stake("grace", 1)] });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  const from = q.value.summary.from;
  assert.deepEqual(from.map((f) => [f.walletName, f.accountIndex]), [["grace", 0], ["grace", 1]]);
  const left = from.reduce((n, f) => n + BigInt(f.leaves["lovelace"] ?? 0), 0n);
  assert.equal(left, 5_000_000_000n + BigInt(q.value.summary.fee), "what leaves the two accounts is the payment and its fee, nothing else");
  for (const f of from) assert.ok(BigInt(f.leaves["lovelace"]!) > 0n, "each account listed gives something");
  // The transaction names a signer from both accounts, so one wallet signs for both.
  const tx = decodeTx(Buffer.from(q.value.txHex, "hex"));
  assert.ok(tx.ok && tx.value.body.requiredSigners.length >= 2);
  // Account 0 holds tokens, and nearly all its ada goes: its tokens come back to it, not to account 1.
  for (const f of from) assert.deepEqual(Object.keys(f.leaves), ["lovelace"], "nothing but the payment moves: no token changes account");
  const outputs = tx.ok ? tx.value.body.outputs : [];
  const tokensAt = (account: number) => outputs.filter((o) => w.accounts.belongsTo(stake("grace", account), o.address)).flatMap((o) => Object.keys(o.assets).filter((u) => u !== "lovelace"));
  assert.ok(tokensAt(0).length > 0, "account 0 gets its tokens back");
  assert.deepEqual(tokensAt(1), [], "account 1 gets none of them");

  // A token and ada together: the token out of the account that holds it, the ada out of both.
  const held = await w.accounts.spendable("acct_grace", stake("grace", 0));
  assert.ok(held.ok);
  const token = held.value.utxos.flatMap((u) => Object.entries(u.assets)).find(([unit, q]) => unit !== "lovelace" && q > 1n)![0];
  const mixed = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "6000000000", [token]: "2" }, payFrom: [stake("grace", 1), stake("grace", 0)] });
  assert.ok(mixed.ok, mixed.ok ? "" : mixed.error.message);
  const [one0, zero0] = [mixed.value.summary.from.find((f) => f.accountIndex === 1)!, mixed.value.summary.from.find((f) => f.accountIndex === 0)!];
  assert.deepEqual(Object.keys(one0.leaves), ["lovelace"], "account 1 has no such token: it gives ada only");
  assert.equal(zero0.leaves[token], "2", "account 0 gives the token, and exactly as much as is sent");
  assert.equal(BigInt(one0.leaves["lovelace"]!) + BigInt(zero0.leaves["lovelace"]!), 6_000_000_000n + BigInt(mixed.value.summary.fee));
  const tooMuch = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "7079000000" }, payFrom: [stake("grace", 0), stake("grace", 1)] });
  assert.equal(tooMuch.ok ? "" : tooMuch.error.code, "INSUFFICIENT_FUNDS", "what must stay beside the tokens cannot be sent");
  // One account that covers it is listed alone, and a move never comes out of the account it goes to.
  const small = await w.payments.quote(w.session("acct_grace"), { to, amounts: TEN_ADA, payFrom: [stake("grace", 1)] });
  assert.ok(small.ok);
  assert.deepEqual(small.value.summary.from.map((f) => f.accountIndex), [1]);
  assert.equal(BigInt(small.value.summary.from[0]!.leaves["lovelace"]!), 10_000_000n + BigInt(small.value.summary.fee));
  const own = await w.payments.quote(w.session("acct_grace"), { to: { account: stake("grace", 1) }, amounts: TEN_ADA, payFrom: [stake("grace", 0), stake("grace", 1)] });
  assert.match(own.ok ? "" : own.error.message, /different account/);
  const several = await w.payments.submit(w.session("acct_grace"), { id: small.value.id, witnessSetHex: ["a0", "zz"] });
  assert.match(several.ok ? "" : several.error.message, /witness set/, "a list of witness sets is read one by one: the first is fine, the second is refused");
  // A wallet that signed only what it could (CIP-30 partialSign) and left a key out: caught here, not by the network.
  const unsigned = await w.payments.submit(w.session("acct_grace"), { id: small.value.id, witnessSetHex: "a0" });
  assert.equal(unsigned.ok ? "" : (unsigned.error.details as { reason?: string } | undefined)?.reason, "missing-signatures");
  assert.match(unsigned.ok ? "" : unsigned.error.message, /did not sign for every address/);
});

test("an address for someone in particular: a label only you see, its own address, waiting until something comes", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  const alice = w.session("acct_alice");
  // The address the Receive page shows is the same on every visit, until it is used.
  const shown = await w.payments.receiveAddress(alice, { reuse: true });
  const again = await w.payments.receiveAddress(alice, { reuse: true });
  assert.ok(shown.ok && again.ok);
  assert.equal(again.value.address, shown.value.address);
  const bike = await w.payments.receiveAddress(alice, { label: "  Old bike,   second hand " });
  const acme = await w.payments.receiveAddress(alice, { label: "Acme, invoice 112" });
  assert.ok(bike.ok && acme.ok);
  assert.equal(bike.value.label, "Old bike, second hand");
  assert.equal(new Set([shown.value.address, bike.value.address, acme.value.address]).size, 3, "each its own one-time address");
  assert.equal((await w.payments.receiveAddress(alice, { label: "   " })).ok, false, "a label is needed");
  let list = (await w.payments.givenAddresses(alice)).addresses;
  assert.deepEqual(list.map((a) => [a.label, a.status, a.oneTime]).sort(), [["Acme, invoice 112", "waiting", true], ["Old bike, second hand", "waiting", true]], "the unlabelled one is not listed");
  w.net.fund(acme.value.address, { lovelace: 480_000_000n });
  w.net.fund(shown.value.address, { lovelace: 1_000_000n });
  list = (await w.payments.givenAddresses(alice)).addresses;
  const got = list.find((a) => a.label === "Acme, invoice 112")!;
  assert.deepEqual([got.status, got.received], ["received", { lovelace: "480000000" }]);
  assert.equal(list.find((a) => a.label === "Old bike, second hand")!.status, "waiting");
  // With an explorer to read (the dev console, a real network): the amount and the day are the chain's, also once it is moved on.
  const reading = new PaymentsService({ payments: w.store, accounts: w.accounts, links: {} as AccountLinkStore, chain: { accounts: w.net, stake: w.net, assets: w.net, explorer: w.net }, network: "Preview", clock: { now: () => 0 } });
  const seen = (await reading.givenAddresses(alice)).addresses.find((a) => a.label === "Acme, invoice 112")!;
  assert.deepEqual([seen.status, seen.received], ["received", { lovelace: "480000000" }]);
  assert.ok(seen.receivedAt !== null && seen.txHash !== null);
  assert.equal((await reading.givenAddresses(alice)).addresses.find((a) => a.label === "Old bike, second hand")!.status, "waiting");
  const next = await w.payments.receiveAddress(alice, { reuse: true });
  assert.ok(next.ok);
  assert.notEqual(next.value.address, shown.value.address, "once used, the page shows a new one");
  assert.deepEqual((await w.payments.givenAddresses(w.session("acct_bob"))).addresses, [], "only you see yours");
});

test("an address for someone in particular, with no spare account: the account's next addresses, one each; none without the wallet's key", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0);
  await w.connect("acct_alice", "alice", 0);
  const bob = w.session("acct_bob");
  const plain = await w.payments.receiveAddress(bob);
  const a = await w.payments.receiveAddress(bob, { label: "Rent" });
  const b = await w.payments.receiveAddress(bob, { label: "Deposit" });
  assert.ok(plain.ok && a.ok && b.ok, a.ok ? "" : a.error.message);
  assert.deepEqual([a.value.oneTime, b.value.oneTime], [false, false]);
  assert.equal(new Set([plain.value.address, a.value.address, b.value.address]).size, 3, "never the address everybody gets, never the same twice");
  assert.equal(b.value.index, a.value.index! + 1, "the second gets the one after");
  assert.equal((await w.payments.receiveAddress(bob)).ok && (await w.payments.receiveAddress(bob)).ok ? ((await w.payments.receiveAddress(bob)) as { value: { address: string } }).value.address : "", plain.value.address, "the address everybody gets stays as it was");
  assert.ok(w.accounts.belongsTo(stake("bob"), b.value.address));
  w.net.fund(b.value.address, { lovelace: 7_000_000n });
  const list = (await w.payments.givenAddresses(bob)).addresses;
  assert.deepEqual(list.map((x) => [x.label, x.status]).sort(), [["Deposit", "received"], ["Rent", "waiting"]]);
  // Money came to "Deposit", further down than the address everybody gets: that one moves on past both labelled ones.
  const after = await w.payments.receiveAddress(bob);
  assert.ok(after.ok);
  assert.equal(new Set([after.value.address, a.value.address, b.value.address]).size, 3);
  const paidByName = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(paidByName.ok, paidByName.ok ? "" : paidByName.error.message);
  assert.equal((await w.store.get(paidByName.value.id))!.toAddress, after.value.address, "a payment by username lands on the address everybody gets, never on a labelled one");

  // Frank signed in with his wallet but never shared its key.
  await w.accounts.register(w.session("acct_frank"), { rewardAddress: stake("frank") });
  const none = await w.payments.receiveAddress(w.session("acct_frank"), { label: "Rent" });
  assert.equal(none.ok ? "" : (none.error.details as { reason: string }).reason, "need-account-key");
});

test("send everything: all the ada of the accounts paid from less the exact fee, to the lovelace; tokens that are not sent stay in their own account", async () => {
  const w = await world([...PEOPLE, { id: "acct_grace", username: "grace", email: "grace@example.com", wallet: "grace" }]);
  await w.connect("acct_grace", "grace", 0, 1);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  const to = { address: testWalletAccount("carol", 0).address("base", "external", 0).address };
  const holds = async (account: number) => {
    const s = await w.accounts.spendable("acct_grace", stake("grace", account));
    assert.ok(s.ok);
    return s.value.utxos.reduce<Record<string, bigint>>((acc, u) => { for (const [k, v] of Object.entries(u.assets)) acc[k] = (acc[k] ?? 0n) + v; return acc; }, {});
  };
  const [h0, h1] = [await holds(0), await holds(1)];

  // One account that holds only ada: nothing comes back, nothing is rounded into the fee.
  assert.deepEqual(Object.keys(h1), ["lovelace"], "Grace's account 1 holds ada only");
  const one = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "1" }, payFrom: [stake("grace", 1)], all: true });
  assert.ok(one.ok, one.ok ? "" : one.error.message);
  const tx1 = decodeTx(Buffer.from(one.value.txHex, "hex"));
  assert.ok(tx1.ok);
  assert.equal(tx1.value.body.outputs.length, 1, "one output: the payment, and no change");
  assert.equal(BigInt(one.value.summary.sends["lovelace"]!) + BigInt(one.value.summary.fee), h1["lovelace"], "payment + fee is everything the account held");
  assert.ok(BigInt(one.value.summary.fee) < 200_000n, `the fee is the network's, not what was left over (${one.value.summary.fee})`);
  assert.deepEqual(one.value.summary.from.map((f) => [f.accountIndex, f.leaves]), [[1, { lovelace: String(h1["lovelace"]) }]]);
  assert.equal((await w.store.get(one.value.id))?.assets["lovelace"], BigInt(one.value.summary.sends["lovelace"]!), "the payment is recorded as what is really sent");
  assert.ok((await w.payments.cancel(w.session("acct_grace"), one.value.id)).ok);

  // Two accounts, one holding tokens: every lovelace that can go goes; the tokens return to account 0 with the least ada.
  const both = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "1" }, payFrom: [stake("grace", 0), stake("grace", 1)], all: true });
  assert.ok(both.ok, both.ok ? "" : both.error.message);
  const tx2 = decodeTx(Buffer.from(both.value.txHex, "hex"));
  assert.ok(tx2.ok);
  const back = tx2.value.body.outputs.filter((o) => w.accounts.belongsTo(stake("grace", 0), o.address));
  const backLovelace = back.reduce((n, o) => n + (o.assets["lovelace"] ?? 0n), 0n);
  const tokens = Object.keys(h0).filter((u) => u !== "lovelace");
  assert.ok(tokens.length > 0 && tokens.every((u) => back.some((o) => o.assets[u] === h0[u])), "every token is back in account 0");
  assert.equal(tx2.value.body.outputs.filter((o) => w.accounts.belongsTo(stake("grace", 1), o.address)).length, 0, "nothing goes back to account 1");
  assert.equal(BigInt(both.value.summary.sends["lovelace"]!) + BigInt(both.value.summary.fee) + backLovelace, h0["lovelace"]! + h1["lovelace"]!, "to the lovelace: payment + fee + what stays beside the tokens");
  assert.deepEqual(Object.keys(both.value.summary.sends), ["lovelace"], "no token travels");
  const leaves = both.value.summary.from.reduce((n, f) => n + BigInt(f.leaves["lovelace"] ?? 0), 0n);
  assert.equal(leaves, BigInt(both.value.summary.sends["lovelace"]!) + BigInt(both.value.summary.fee), "what the receipt says leaves the accounts is the payment and its fee");
  for (const f of both.value.summary.from) assert.deepEqual(Object.keys(f.leaves), ["lovelace"]);
  assert.ok((await w.payments.cancel(w.session("acct_grace"), both.value.id)).ok);

  // To a person: worked out against the one-time address it lands at, so it is still exact.
  const person = await w.payments.quote(w.session("acct_grace"), { to: { username: "alice_k" }, amounts: { lovelace: "1" }, payFrom: [stake("grace", 1)], all: true });
  assert.ok(person.ok, person.ok ? "" : person.error.message);
  assert.equal(person.value.summary.to.oneTime, true);
  assert.equal(BigInt(person.value.summary.sends["lovelace"]!) + BigInt(person.value.summary.fee), h1["lovelace"]);
  assert.equal(decodeTx(Buffer.from(person.value.txHex, "hex")).ok && (decodeTx(Buffer.from(person.value.txHex, "hex")) as { value: { body: { outputs: unknown[] } } }).value.body.outputs.length, 1);
  assert.ok((await w.payments.cancel(w.session("acct_grace"), person.value.id)).ok);

  // A token sent along with everything: it arrives, the rest of that token stays.
  const token = tokens.find((u) => h0[u]! > 1n)!;
  const mixed = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "1", [token]: "1" }, payFrom: [stake("grace", 0)], all: true });
  assert.ok(mixed.ok, mixed.ok ? "" : mixed.error.message);
  assert.equal(mixed.value.summary.sends[token], "1");
  assert.equal(mixed.value.summary.from[0]!.leaves[token], "1");
  const short = await w.payments.quote(w.session("acct_grace"), { to, amounts: { lovelace: "1", [token]: String(h0[token]! + 1n) }, payFrom: [stake("grace", 0)], all: true });
  assert.equal(short.ok ? "" : short.error.code, "INSUFFICIENT_FUNDS");
});

test("what people paid you is yours at once: the account payments land in counts in every total, and can pay", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const before = await w.accounts.overview(w.session("acct_alice"));
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok);
  const landed = (await w.store.get(q.value.id))!.toAddress!;
  // As if Bob's wallet had signed and the network taken it: ten ada at the one-time address.
  w.net.fund(landed, { lovelace: 10_000_000n });
  const after = await w.accounts.overview(w.session("acct_alice"));
  const wallet = after.wallets[0]!;
  const inbox = wallet.stakeAccounts.find((a) => a.inbox)!;
  assert.deepEqual([inbox.accountIndex, inbox.linked, inbox.yours, inbox.lovelace], [2, false, true, 10_000_000n], "it never signs in, and it is counted");
  assert.equal(after.portfolio.lovelace, before.portfolio.lovelace + 10_000_000n, "the total of everything went up by what was paid");
  assert.equal(after.portfolio.lovelace, wallet.stakeAccounts.filter((a) => a.yours).reduce((n, a) => n + a.lovelace, 0n), "the total is the accounts marked yours, added up");
  assert.equal(after.watching.lovelace, before.watching.lovelace, "none of it is 'watched'");
  // And it pays, like any account: everything in it, to the lovelace.
  const out = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: { lovelace: "1" }, payFrom: [inbox.rewardAddress], all: true });
  assert.ok(out.ok, out.ok ? "" : out.error.message);
  assert.equal(BigInt(out.value.summary.sends["lovelace"]!) + BigInt(out.value.summary.fee), 10_000_000n);
});

// Found walking the site as two people: Ben added a second wallet, payments then landed in an account
// of that one, and the ₳52 he had been paid before dropped out of his total into "watched".
test("the account payments used to land in still counts as yours after they land somewhere else", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const q = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(q.ok);
  w.net.fund((await w.store.get(q.value.id))!.toAddress!, { lovelace: 10_000_000n });
  const paid = await w.accounts.overview(w.session("acct_alice"));
  const was = paid.wallets[0]!.stakeAccounts.find((a) => a.inbox)!;
  // The inbox moves on (its hundred addresses are used up, or she chose to be paid into another wallet).
  const settings = await w.store.settings("acct_alice");
  await w.store.saveSettings({ ...settings, inboxRewardAddress: null }, Date.now());
  const after = await w.accounts.overview(w.session("acct_alice"));
  const now = after.wallets[0]!.stakeAccounts.find((a) => a.rewardAddress === was.rewardAddress)!;
  assert.deepEqual([now.inbox, now.linked, now.yours, now.lovelace], [false, false, true, 10_000_000n], "no longer where payments land, still hers");
  assert.equal(after.portfolio.lovelace, paid.portfolio.lovelace, "the total did not drop");
  assert.equal(after.watching.lovelace, paid.watching.lovelace, "and nothing of it became 'watched'");
});

/** As if the person's wallet had signed a link message: it may be connected from then on. */
function linkWallet(w: Awaited<ReturnType<typeof world>>, id: string, wallet: string): void {
  const account = w.linksMap.get(id)!;
  w.linksMap.set(id, { ...account, credentials: [...account.credentials, { ref: { kind: "wallet", rewardAddress: stake(wallet) }, linkedAt: 2, label: "Cardafin Web Wallet" }] });
}

// Adding a second wallet: when payments to the name move to it, and that the answer says so.
test("a second wallet that shares its keys takes over payments by name from a first that shared none, and the answer says so; a choice made on Receive stays", async () => {
  const w = await world(PEOPLE);
  const alice = w.session("acct_alice");
  const link = (wallet: string) => linkWallet(w, "acct_alice", wallet);
  const add = (wallet: string, ...idx: number[]) =>
    w.payments.tellingReceiving(alice, async () => {
      const r = await w.accounts.connect(alice, { rewardAddress: stake(wallet), accounts: shared(wallet, ...idx), walletName: wallet, walletApp: "Cardafin Web Wallet" });
      assert.ok(r.ok, r.ok ? "" : r.error.message);
      return r.value;
    });
  assert.equal(await w.payments.receivingWallet(w.session("acct_nobody")), null, "no wallet, nowhere to be paid");

  // The first wallet shares no key (as Lace and most do): it is paid, and nothing "moved".
  const first = await add("alice");
  assert.deepEqual([first.receiving?.walletName, first.receiving?.rewardAddress, first.receiving?.moved, first.receiving?.was], ["alice", stake("alice"), false, null]);
  assert.equal(first.result.wallet.name, "alice", "what connect answered is passed on");

  // A second wallet that shares its keys: its account 0 sorts before an account with no number.
  w.tick(1000);
  link("grace");
  const second = await add("grace", 0, 1);
  assert.deepEqual([second.receiving?.walletName, second.receiving?.rewardAddress, second.receiving?.moved], ["grace", stake("grace"), true]);
  assert.deepEqual([second.receiving?.was?.walletName, second.receiving?.was?.rewardAddress], ["alice", stake("alice")]);
  assert.equal((await w.payments.settings(alice)).receiveInto?.rewardAddress, stake("grace"), "the same answer Receive gives");

  // Switching back is the choice Receive saves, and from then on another wallet does not move it.
  const back = await w.payments.saveSettings(alice, { receiveRewardAddress: second.receiving!.was!.rewardAddress });
  assert.ok(back.ok);
  w.tick(1000);
  link("heidi");
  const third = await add("heidi", 0, 1);
  assert.deepEqual([third.receiving?.walletName, third.receiving?.moved, third.receiving?.was], ["alice", false, null]);
});

test("two wallets that both share account 0: the one added first keeps payments by name", async () => {
  const w = await world(PEOPLE);
  const bob = w.session("acct_bob");
  await w.connect("acct_bob", "bob", 0);
  w.tick(1000);
  linkWallet(w, "acct_bob", "grace");
  const added = await w.payments.tellingReceiving(bob, () => w.connect("acct_bob", "grace", 0, 1));
  assert.deepEqual([added.receiving?.walletName, added.receiving?.moved, added.receiving?.was], ["bob", false, null]);
});

// Found on the local devnet (a real node): 150 ada out of an account holding 54.65 and one holding
// 200 was accepted, but paid 0.49 ada of fee where 0.18 was due — the first account's leftover,
// too small for an output, had been handed to the network.
test("out of two accounts: a leftover too small for an output goes back with the other account's change, not into the fee", () => {
  const address = (wallet: number, index: number): string => testWalletAccount(["alice", "bob", "carol"][wallet]!, 0).address("base", "external", index).address;
  const coin = (wallet: number, index: number, lovelace: bigint) => ({ txHash: String(wallet * 10 + index).repeat(64).slice(0, 64), outputIndex: 0, address: address(wallet, index), assets: { lovelace } });
  const first = { utxos: [coin(0, 0, 34_830_715n), coin(0, 1, 19_823_367n)], changeAddress: address(0, 2) };
  const second = { utxos: [coin(1, 0, 200_000_000n)], changeAddress: address(1, 1) };
  const to = address(2, 0);
  const assets = { lovelace: 150_000_000n };
  const parts = partsOf([first, second], assets, to);
  assert.ok(parts.ok);
  assert.equal(parts.value[0]!.back, null, "the first account's leftover is a crumb");
  const built = buildFromParts(parts.value, to, assets);
  assert.ok(built.ok);
  assert.equal(built.value.dust, 0n);
  // The fee is what the ledger asks for that size, to the lovelace: 44 a byte (the is_valid flag is not weighed) and 155,381.
  assert.equal(built.value.fee, 44n * BigInt(built.value.size - 1) + 155_381n);
  assert.ok(built.value.fee < 200_000n, `fee ${built.value.fee}`);
  // Everything that went in comes out as the payment, the second account's change, and the fee.
  const out = built.value.body.outputs.reduce((n, o) => n + (o.assets["lovelace"] ?? 0n), 0n);
  assert.equal(out + built.value.fee, 254_654_082n);
  assert.deepEqual(built.value.body.outputs.map((o) => o.address), [to, second.changeAddress]);
});

// A token paid to a username lies in the account payments land in, with only the ada that came with it.
test("a token in a side account with hardly any ada: the token out of that account, the ada out of the main one of the same wallet", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  const side = testWalletAccount("alice", 2);
  const token = `${"ab".repeat(28)}424243`;
  // Bob starts a payment to her username: that is what makes account 2 the one payments land in. Then, as if he had sent a token.
  const paid = await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA });
  assert.ok(paid.ok);
  assert.equal((await w.store.get(paid.value.id))!.toAddress, side.address("enterprise", "external", 0).address);
  w.net.fund(side.address("enterprise", "external", 0).address, { lovelace: 1_200_000n, [token]: 5n });
  const to = { address: testWalletAccount("carol", 0).address("base", "external", 0).address };

  // Asked of the side account alone: its wallet signs for all of its accounts, so account 0 gives the ada.
  const q = await w.payments.quote(w.session("acct_alice"), { to, amounts: { [token]: "2" }, payFrom: [stake("alice", 2)] });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  const from = q.value.summary.from;
  assert.deepEqual(from.map((f) => f.accountIndex).sort(), [0, 2], "both accounts are named on the receipt");
  assert.deepEqual(from.find((f) => f.accountIndex === 2)!.leaves, { [token]: "2" }, "the side account gives the token and keeps its ada beside the three that stay");
  assert.equal(BigInt(from.find((f) => f.accountIndex === 0)!.leaves["lovelace"]!), BigInt(q.value.summary.sends["lovelace"]!) + BigInt(q.value.summary.fee), "the main account gives what travels with the token, and the fee");
  const tx = decodeTx(Buffer.from(q.value.txHex, "hex"));
  assert.ok(tx.ok);
  const at = (account: number) => tx.value.body.outputs.filter((o) => w.accounts.belongsTo(stake("alice", account), o.address));
  assert.deepEqual(at(2).map((o) => o.assets[token]), [3n], "three go back to the side account");
  assert.ok(at(0).length === 1 && at(0)[0]!.assets[token] === undefined, "the change is the main account's, and no token goes there");
  assert.ok(tx.value.body.requiredSigners.length >= 2, "keys of both accounts sign, in one window");

  // Asked for ada too: an account ticked by hand that is short of the ada asked for is still short.
  const withAda = await w.payments.quote(w.session("acct_alice"), { to, amounts: { [token]: "2", lovelace: "50000000" }, payFrom: [stake("alice", 2)] });
  assert.equal(withAda.ok ? "" : withAda.error.code, "INSUFFICIENT_FUNDS");

  // A wallet that signs for one account at a time (Lace, Eternl): nothing changes.
  const lace = await world(PEOPLE);
  const r = await lace.accounts.connect(lace.session("acct_alice"), { rewardAddress: stake("alice"), accounts: shared("alice", 0, 1, 2), walletName: "alice", walletApp: "Lace" });
  assert.ok(r.ok);
  await lace.connect("acct_bob", "bob", 0);
  assert.ok((await lace.payments.quote(lace.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  lace.net.fund(side.address("enterprise", "external", 0).address, { lovelace: 1_200_000n, [token]: 5n });
  assert.deepEqual(await lace.accounts.lenders("acct_alice", stake("alice", 2)), []);
  const refused = await lace.payments.quote(lace.session("acct_alice"), { to, amounts: { [token]: "2" }, payFrom: [stake("alice", 2)] });
  assert.equal(refused.ok ? "" : refused.error.code, "INSUFFICIENT_FUNDS");
});

test("partsOf: an account that holds the token and cannot pay its own way gives the token; the payer is first and pays the rest", () => {
  const address = (wallet: number, index: number): string => testWalletAccount(["alice", "bob", "carol"][wallet]!, 0).address("base", "external", index).address;
  const token = `${"cd".repeat(28)}54`;
  const lean = { utxos: [{ txHash: "11".repeat(32), outputIndex: 0, address: address(0, 0), assets: { lovelace: 1_150_000n, [token]: 1n } }], changeAddress: address(0, 1) };
  const rich = { utxos: [{ txHash: "22".repeat(32), outputIndex: 0, address: address(1, 0), assets: { lovelace: 90_000_000n } }], changeAddress: address(1, 1) };
  const to = address(2, 0);
  for (const order of [[lean, rich], [rich, lean]]) {
    const needed = { lovelace: 1_200_000n, [token]: 1n };
    const parts = partsOf(order, needed, to);
    assert.ok(parts.ok, parts.ok ? "" : parts.error.message);
    assert.equal(order[parts.value[0]!.account], rich, "the account with ada pays");
    assert.equal(parts.value[1]!.back, null, "the whole coin of the lean account goes: token and the ada beside it");
    const built = buildFromParts(parts.value, to, needed);
    assert.ok(built.ok, built.ok ? "" : built.error.message);
    assert.equal(built.value.dust, 0n);
    assert.deepEqual(built.value.body.outputs.map((o) => o.address), [to, rich.changeAddress], "the payment, and the change to the payer");
    assert.equal(built.value.body.outputs[1]!.assets["lovelace"], 90_000_000n + 1_150_000n - 1_200_000n - built.value.fee);
  }
  // Alone it is refused, as before.
  assert.equal(partsOf([lean], { lovelace: 1_200_000n, [token]: 1n }, to).ok, false);
});

test("choosing a pool for an account with no ada of its own: another account of the same wallet pays the fee and the deposit", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0, 1, 2);
  await w.connect("acct_bob", "bob", 0);
  // Account 2 is where payments to her username land: listed, and empty.
  assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { username: "alice_k" }, amounts: TEN_ADA })).ok);
  const pool = poolByTicker("STAR").poolId;
  const q = await w.payments.stake(w.session("acct_alice"), { rewardAddress: stake("alice", 2), action: "delegate", poolId: pool });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.feeFrom, stake("alice", 0));
  assert.equal(q.value.summary.registers, true);
  const tx = decodeTx(Buffer.from(q.value.txHex, "hex"));
  assert.ok(tx.ok);
  assert.ok(tx.value.body.outputs.every((o) => w.accounts.belongsTo(stake("alice", 0), o.address)), "the change goes back to the account that paid");
  // An account that pays for itself names nobody else.
  const own = await w.payments.stake(w.session("acct_alice"), { rewardAddress: stake("alice", 1), action: "delegate", poolId: pool });
  assert.equal(own.ok ? own.value.summary.feeFrom : "refused", null);
});

// Found on the local devnet: a profile made anew with a wallet whose next account (the one after those in use) had
// been used on the chain before had no account for one-time addresses, and what it was paid by username landed in the
// account the wallet was on. The wallet now shares the used account as the person's own and the first unused one
// after it (extension/test/spares.test.mjs); this is the site's half.
test("a wallet whose next account was used before: that account is listed as the person's, and payments land on one-time addresses of the first unused one after it", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0);
  // Bob's account 1 was used with this phrase elsewhere: five ada at its first address.
  w.net.fund(testWalletAccount("bob", 1).address("base", "external", 0).address, { lovelace: 5_000_000n });
  const shared = await w.connect("acct_bob", "bob", 0, 1, 2);
  assert.deepEqual([shared.listed, shared.available], [[0, 1], [2]], "account 1 is in use, account 2 is the spare");
  const view = (await w.accounts.overview(w.session("acct_bob"))).wallets[0]!;
  assert.deepEqual(view.stakeAccounts.map((a) => [a.accountIndex, a.yours, a.lovelace > 0n]), [[0, true, true], [1, true, true]], "the used account is his, and counted");

  const q = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.to.oneTime, true);
  assert.equal((await w.store.get(q.value.id))?.toAddress, testWalletAccount("bob", 2).address("enterprise", "external", 0).address, "account 2, one-time address #0");
  assert.equal((await w.payments.settings(w.session("acct_bob"))).inbox?.accountIndex, 2);
});

test("an account used only at its one-time addresses (an earlier profile was paid into it) is used: it is passed over too", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0);
  // Paid at one-time address #4 of account 1, and moved out since: nothing with its stake key was ever on chain.
  const once = testWalletAccount("bob", 1).address("enterprise", "external", 4).address;
  w.net.fund(once, { lovelace: 7_000_000n });
  w.net.empty(once);
  assert.deepEqual(await w.net.getAccountAddresses(stake("bob", 1)), [], "its stake key shows nothing");
  const shared = await w.connect("acct_bob", "bob", 0, 1, 2);
  assert.deepEqual([shared.listed, shared.available], [[0, 1], [2]]);
  const q = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal((await w.store.get(q.value.id))?.toAddress, testWalletAccount("bob", 2).address("enterprise", "external", 0).address, "not account 1's one-time addresses again: account 2's");
});

test("a wallet that shared no unused account: payments land at an address of the account it signs in with, never in the used one", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0);
  w.net.fund(testWalletAccount("bob", 1).address("base", "external", 0).address, { lovelace: 5_000_000n });
  // An older wallet, or a script: the accounts in use and the one after them, used or not.
  await w.connect("acct_bob", "bob", 0, 1);
  const q = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  assert.equal(q.value.summary.to.oneTime, false);
  const landed = (await w.store.get(q.value.id))!.toAddress!;
  assert.ok(w.accounts.belongsTo(stake("bob", 0), landed), "an ordinary address of account 0, which the wallet shows and signs for");
  // When the wallet shares the unused account later (it looks further now), payments move to one-time addresses of that.
  await w.connect("acct_bob", "bob", 0, 1, 2);
  const next = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(next.ok);
  assert.equal((await w.store.get(next.value.id))?.toAddress, testWalletAccount("bob", 2).address("enterprise", "external", 0).address);
});

test("a returning person keeps the account they were paid into: it has been used since, the wallet shares more accounts now, and payments still land in it", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_alice", "alice", 0);
  await w.connect("acct_bob", "bob", 0, 1);
  const first = await w.payments.quote(w.session("acct_alice"), { to: { username: "bob" }, amounts: TEN_ADA });
  assert.ok(first.ok);
  const inbox = testWalletAccount("bob", 1);
  assert.equal((await w.store.get(first.value.id))?.toAddress, inbox.address("enterprise", "external", 0).address);
  // It was paid; he spent some, and the change came back to an ordinary address of that account: used, by any measure.
  w.net.fund(inbox.address("enterprise", "external", 0).address, { lovelace: 10_000_000n });
  w.net.fund(inbox.address("base", "internal", 0).address, { lovelace: 3_000_000n });
  assert.ok((await w.net.getAccountAddresses(inbox.rewardAddress)).length > 0);
  // His wallet, which now looks past a used account, shares account 2 as well; and time passes.
  w.tick(60 * 60_000);
  const again = await w.connect("acct_bob", "bob", 0, 1, 2);
  assert.deepEqual([again.listed, again.available], [[0, 1], [2]]);
  await w.connect("acct_frank", "frank", 0);
  // Alice's first address was paid to, so her next payment gets a new one; Frank, another payer, the one after.
  for (const [index, payer] of [[1, "acct_alice"], [2, "acct_frank"]] as const) {
    const q = await w.payments.quote(w.session(payer), { to: { username: "bob" }, amounts: TEN_ADA });
    assert.ok(q.ok, q.ok ? "" : q.error.message);
    assert.equal((await w.store.get(q.value.id))?.toAddress, inbox.address("enterprise", "external", index).address, `still account 1, one-time address #${index}`);
  }
  const settings = await w.payments.settings(w.session("acct_bob"));
  assert.deepEqual([settings.inbox?.accountIndex, settings.inbox?.handedOut], [1, 3], "the paid-into account is the one stored on his profile");
});

test("staking and move transactions of one's own are capped too: twenty may wait for a signature at once, and they run out by themselves", async () => {
  const w = await world(PEOPLE);
  await w.connect("acct_bob", "bob", 0, 1);
  const stakeOnce = () => w.payments.stake(w.session("acct_bob"), { rewardAddress: stake("bob", 0), action: "delegate", poolId: POOLS[0]!.poolId });
  for (let i = 0; i < MAX_OPEN_OWN; i++) {
    const made = await stakeOnce();
    assert.ok(made.ok, made.ok ? "" : made.error.message);
  }
  const over = await stakeOnce();
  assert.deepEqual(over.ok ? [] : [over.error.code, (over.error.details as { reason: string }).reason], ["RATE_LIMITED", "own-open"]);
  const move = await w.payments.quote(w.session("acct_bob"), { to: { account: stake("bob", 1) }, amounts: TEN_ADA, payFrom: stake("bob", 0) });
  assert.equal(move.ok ? "" : (move.error.details as { reason: string }).reason, "own-open");
  assert.ok((await w.payments.quote(w.session("acct_bob"), { to: { address: testWalletAccount("carol", 0).address("base", "external", 0).address }, amounts: TEN_ADA })).ok, "paying someone is counted on its own");
  w.tick(16 * 60 * 1000);
  assert.ok((await stakeOnce()).ok);
});

test("not enough ADA, in words that are true: short; plenty in another account; and more than was asked for that still cannot all be sent", () => {
  const ADA = 1_000_000n;
  assert.deepEqual(shortOfAdaWords({ need: 900n * ADA, here: 150n * ADA, all: 150n * ADA, several: false }), { reason: "not-enough", message: "Not enough ADA: this payment needs about ₳900.00 and this account has ₳150.00." });
  assert.deepEqual(shortOfAdaWords({ need: 200n * ADA, here: 150n * ADA, all: 800n * ADA, several: false }), {
    reason: "other-accounts-have-it",
    message: "This account has ₳150.00 and this payment needs about ₳200.00. All your accounts together have ₳800.00: choose another account to pay from, or several.",
  });
  // Seen on a devnet: a wallet paid in eight accounts, six of them holding about one ada each (too little to be sent
  // from an account by itself). ₳55 of the ₳58.47 was asked for, and the answer read "needs about ₳55.00 and these
  // accounts have ₳58.474467".
  const crumbs = shortOfAdaWords({ need: 55n * ADA, here: 58_474_467n, all: 58_474_467n, could: 52_085_000n, several: true });
  assert.equal(crumbs.reason, "not-enough");
  assert.equal(crumbs.message, "Not enough ADA to send this: it needs about ₳55.00 and the network fee, and these accounts have ₳58.474467. Only about ₳52.085 of it can be sent: the rest pays the fee, has to stay beside tokens, or is too little in one account to be sent from it. Send less.");
  // The same with nothing said of how much could go, and for one account.
  assert.equal(shortOfAdaWords({ need: 10n * ADA, here: 10n * ADA, all: 10n * ADA, several: false }).message, "Not enough ADA to send this: it needs about ₳10.00 and the network fee, and this account has ₳10.00. Not all of it can be sent: some pays the fee, has to stay beside tokens, or is too little in one account to be sent from it. Send less.");
});
