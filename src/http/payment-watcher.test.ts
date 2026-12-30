// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payment watcher, on the seeded test network, with the real accounts
// store behind the `WalletWatchSource` port (wired the way the composition
// root wires it): a payment to a deep address is noticed once, survives a
// restart, is emailed once, and respects the person's settings.

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount } from "../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import type { Assets } from "../core/assets.ts";
import { ok } from "../core/result.ts";
import type { Utxo } from "../core/types.ts";
import type { AccountReader } from "../ports/accounts.ts";
import type { OutgoingEmail } from "../ports/mailer.ts";
import type { PaymentEvent } from "../ports/payment-events.ts";
import type { PeopleDirectory, Person } from "../ports/people.ts";
import type { AccountLinkStore, CredentialRef, LinkedAccount, Session } from "../ports/sessions.ts";
import { nullLogger } from "../services/logger.ts";
import { migrate } from "../services/migrations.ts";
// This test stands at the composition root, like src/http/services.ts: the one level allowed to know both modules.
import { ACCOUNTS_MIGRATIONS } from "../capabilities/accounts/migrations.ts";
import { SqlPaymentStore } from "../capabilities/accounts/payments-store.ts";
import { AccountsService } from "../capabilities/accounts/service.ts";
import { SqlWalletStore } from "../capabilities/accounts/store.ts";
import { AccountsWatch } from "../capabilities/accounts/watch.ts";
import type { ChainPorts } from "../capabilities/types.ts";
import { PaymentHub } from "../capabilities/notifications/hook.ts";
import { NOTIFICATIONS_MIGRATIONS } from "../capabilities/notifications/migrations.ts";
import { SqlNotificationStore } from "../capabilities/notifications/store.ts";
import type { WatcherOptions } from "../capabilities/notifications/watcher.ts";
import { DEV_NETWORK_WATCH, PaymentWatcher } from "../capabilities/notifications/watcher.ts";

const keyOf = (wallet: string, account: number) => TEST_WALLETS.find((w) => w.id === wallet)!.accounts[account]!.accountPublicKeyHex;
const stake = (wallet: string, account = 0) => testWalletAccount(wallet, account).rewardAddress;
const ADA = (n: number): Assets => ({ lovelace: BigInt(Math.round(n * 1_000_000)) });

type Who = { id: string; username: string; email: string; wallet: string };
const PEOPLE: Who[] = [
  { id: "acct_bob", username: "bob", email: "bob@example.com", wallet: "bob" },
  { id: "acct_nadia", username: "nadia", email: "nadia@example.com", wallet: "alice" },
  // Carol's profile holds the test wallet called Erin (whose money is on ordinary base addresses).
  { id: "acct_carol", username: "carol", email: "carol@example.com", wallet: "erin" },
];

async function world(opts: { watch?: Partial<WatcherOptions>; reader?: (net: AccountReader) => AccountReader } = {}) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...NOTIFICATIONS_MIGRATIONS]);
  let now = Date.UTC(2026, 11, 1, 12, 0, 0);
  const clock = { now: () => now };
  const net = seededTestnet({ now: clock.now });
  const linked = new Map<string, LinkedAccount>();
  for (const p of PEOPLE) {
    linked.set(p.id, {
      accountId: p.id,
      createdAt: 0,
      credentials: [
        { ref: { kind: "email", email: p.email }, linkedAt: 0 },
        { ref: { kind: "wallet", rewardAddress: stake(p.wallet) }, linkedAt: 1, label: "Cardafin Web Wallet" },
      ],
    });
  }
  const links: AccountLinkStore = {
    get: async (id) => linked.get(id),
    findByCredential: async (ref: CredentialRef) => [...linked.values()].find((a) => a.credentials.some((c) => JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(linked.values().next().value!),
    link: async () => ok(linked.values().next().value!),
    unlink: async () => ok(linked.values().next().value!),
    touch: async () => {},
  };
  const person = (p: Who | undefined): Person | undefined => (p ? { accountId: p.id, username: p.username, displayName: null } : undefined);
  const people: PeopleDirectory = {
    get: async (id) => person(PEOPLE.find((p) => p.id === id)),
    byUsername: async (u) => person(PEOPLE.find((p) => p.username === u)),
    searchUsernames: async () => [],
  };
  const chain: ChainPorts = { accounts: opts.reader ? opts.reader(net) : net, stake: net, assets: net, submitter: net, explorer: net };
  const accounts = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock, payments: new SqlPaymentStore(db) });
  const session = (id: string): Session => ({ id: `s-${id}`, accountId: id, client: "web", credential: { kind: "email", email: "x" }, issuedAt: 0, expiresAt: 1e15 });
  /** Connect a wallet, sharing its account keys, the way the wallets page does. */
  const connect = async (id: string, wallet: string, name: string, ...indices: number[]) => {
    const r = await accounts.connect(session(id), { rewardAddress: stake(wallet), accounts: indices.map((index) => ({ index, publicKeyHex: keyOf(wallet, index) })), walletName: name, walletApp: "Cardafin Web Wallet" });
    assert.ok(r.ok, r.ok ? "" : r.error.message);
  };
  const store = new SqlNotificationStore(db);
  const sent: OutgoingEmail[] = [];
  const heard: PaymentEvent[] = [];
  const hub = new PaymentHub();
  hub.onPayment((e) => {
    heard.push(e);
  });
  const watcher = () =>
    new PaymentWatcher({
      store,
      chain,
      source: new AccountsWatch({ db, links, network: "Preview", clock }),
      links,
      people,
      mailer: { send: async (e) => void sent.push(e) },
      hub,
      clock,
      log: nullLogger(),
      network: "Preview",
      siteUrl: "https://preview.example.com/",
      options: { ...DEV_NETWORK_WATCH, ...opts.watch },
    });
  return { db, net, store, sent, heard, hub, links, connect, watcher, tick: (ms: number) => { now += ms; }, clock };
}

/** Pay from one test wallet's account to an address, as a signed payment would land: inputs spent, change back. */
function pay(net: ReturnType<typeof seededTestnet>, fromWallet: string, to: string, lovelace: bigint, extra: Assets = {}): string {
  const from = testWalletAccount(fromWallet, 0);
  const fee = 180_000n;
  const mine = net.allUtxos().filter((u) => {
    const base = from.range("base", "external", 0, 30).concat(from.range("base", "internal", 0, 30)).map((d) => d.address);
    return base.includes(u.address) && Object.keys(u.assets).every((k) => k === "lovelace" || extra[k] !== undefined);
  });
  const coin = mine.find((u: Utxo) => (u.assets["lovelace"] ?? 0n) > lovelace + fee + 2_000_000n && Object.keys(extra).every((k) => (u.assets[k] ?? 0n) >= extra[k]!));
  assert.ok(coin, `${fromWallet} has no coin big enough`);
  const change: Assets = { ...coin.assets, lovelace: coin.assets["lovelace"]! - lovelace - fee };
  for (const [k, v] of Object.entries(extra)) {
    change[k] = (change[k] ?? 0n) - v;
    if (change[k] === 0n) delete change[k];
  }
  return net.applyTx({ inputs: [coin], outputs: [{ address: to, assets: { lovelace, ...extra } }, { address: from.address("base", "internal", 5).address, assets: change }], fee }).hash;
}

test("a payment to a deep address of an account is noticed once: recorded, told, emailed — and never again", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "web wallet 2", 0);
  await w.connect("acct_nadia", "alice", "Everyday", 0);
  const watcher = w.watcher();
  // The first look is the baseline: two weeks of history are not news.
  assert.deepEqual(await watcher.tick(), { looked: 2, events: 0, confirmed: 0, emails: 0, errors: 0 });
  assert.equal(w.sent.length, 0);

  // Receive address 73 of Bob's account: far past anything the wallet has used, never handed out.
  const deep = testWalletAccount("bob", 0).address("base", "external", 73).address;
  const hash = pay(w.net, "alice", deep, 42_440_000n);
  w.tick(1500);
  const round = await watcher.tick();
  assert.equal(round.events, 1);
  assert.equal(round.emails, 1);

  const [event] = await w.store.list("acct_bob");
  assert.equal(event?.txHash, hash);
  assert.deepEqual(event?.assets, { lovelace: 42_440_000n });
  assert.deepEqual(event?.outputs.map((o) => o.address), [deep]);
  assert.equal(event?.wallet.name, "web wallet 2");
  assert.equal(event?.account.index, 0);
  assert.equal(event?.from.username, "nadia");
  // Nadia's own change is not a payment to Nadia.
  assert.deepEqual(await w.store.list("acct_nadia"), []);

  assert.equal(w.sent.length, 1);
  assert.equal(w.sent[0]!.to, "bob@example.com");
  assert.equal(w.sent[0]!.subject, "You received ₳42.44 from @nadia in web wallet 2 /0");
  assert.match(w.sent[0]!.text, new RegExp(`Receipt: https://preview\\.example\\.com/history\\?open=${hash}`));
  assert.match(w.sent[0]!.text, /Preview test money/);
  assert.match(w.sent[0]!.html ?? "", /See the receipt/);

  assert.deepEqual(w.heard.map((e) => [e.phase, e.id, e.quiet]), [["seen", `${hash}:acct_bob`, false]]);

  // Looked at again and again: nothing new, nobody told twice.
  for (let i = 0; i < 3; i++) {
    w.tick(1500);
    assert.equal((await watcher.tick()).events, 0);
  }
  assert.equal(w.sent.length, 1);
  assert.equal((await w.store.list("acct_bob")).length, 1);
});

test("a payment that lands after a wallet is added and before the watcher first looks at it is told, once; what was there before is not", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  // The watcher has not looked yet (on a real network that can be half a minute). Nadia pays meanwhile.
  w.tick(4_000);
  const address = testWalletAccount("bob", 0).address("base", "external", 4).address;
  const hash = pay(w.net, "alice", address, 21_000_000n);
  w.tick(9_000);
  const watcher = w.watcher();
  const first = await watcher.tick();
  assert.equal(first.events, 1, "the payment made since the wallet was added, and none of the two weeks before it");
  assert.equal(first.emails, 1);
  assert.deepEqual((await w.store.list("acct_bob")).map((e) => [e.txHash, e.assets]), [[hash, { lovelace: 21_000_000n }]]);
  assert.equal(w.sent[0]!.subject, "You received ₳21.00 from @nadia in Bob /0");
  for (let i = 0; i < 3; i++) {
    w.tick(1500);
    assert.equal((await watcher.tick()).events, 0);
  }
  assert.equal(w.sent.length, 1);

  // And after a restart it is still told once.
  const again = w.watcher();
  w.tick(1500);
  assert.equal((await again.tick()).events, 0);
  assert.equal(w.sent.length, 1);
});

test("the person's own payment right after adding a wallet is not news; nor is anything when the first look comes more than a day late", async () => {
  const w = await world();
  await w.connect("acct_nadia", "alice", "Everyday", 0);
  w.tick(2_000);
  // Nadia pays Bob at once: her change comes back to her account, in a transaction newer than the link.
  pay(w.net, "alice", testWalletAccount("bob", 0).address("base", "external", 9).address, 3_000_000n);
  w.tick(2_000);
  assert.equal((await w.watcher().tick()).events, 0, "change from one's own payment");
  assert.deepEqual(await w.store.list("acct_nadia"), []);

  // Bob's wallet was added, and the watcher was off for two days (turned off, or the server was down).
  const late = await world();
  await late.connect("acct_bob", "bob", "Bob", 0);
  late.tick(60_000);
  pay(late.net, "alice", testWalletAccount("bob", 0).address("base", "external", 4).address, 5_000_000n);
  late.tick(2 * 24 * 60 * 60_000);
  assert.equal((await late.watcher().tick()).events, 0, "too long ago to be told as news: it starts from what is there");
  assert.equal(late.sent.length, 0);
});

test("it survives a restart: nothing is reported twice, and a payment made while it was down is found", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  const first = w.watcher();
  await first.tick();
  const deep = testWalletAccount("bob", 0).address("base", "internal", 41).address;
  const one = pay(w.net, "erin", deep, 7_000_000n);
  w.tick(1500);
  assert.equal((await first.tick()).events, 1);
  await first.stop();

  // Down. A second payment arrives meanwhile.
  const two = pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 88).address, 9_000_000n);
  w.tick(60_000);

  // A new process: no memory, the same database.
  const second = w.watcher();
  const round = await second.tick();
  assert.equal(round.events, 1, "only the payment made while it was down");
  assert.deepEqual((await w.store.list("acct_bob")).map((e) => e.txHash).sort(), [one, two].sort());
  assert.equal(w.sent.length, 2);
  assert.deepEqual(w.heard.filter((e) => e.phase === "seen").map((e) => e.txHash), [one, two]);
  w.tick(1500);
  assert.equal((await second.tick()).events, 0);
  assert.equal(w.sent.length, 2);
});

test("a crash between recording and emailing cannot email twice, and a recorded payment is never recorded again", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  const watcher = w.watcher();
  await watcher.tick();
  const hash = pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 30).address, 5_000_000n);
  w.tick(1500);
  await watcher.tick();
  assert.equal(w.sent.length, 1);
  // The cursor write after the event is lost (the process died in between): the transaction looks new again.
  const cursor = (await w.store.cursor("acct_bob", stake("bob")))!;
  assert.ok(cursor.base.includes(hash));
  await w.store.saveCursor({ ...cursor, base: cursor.base.filter((h) => h !== hash) });
  const fresh = w.watcher();
  const round = await fresh.tick();
  assert.equal(round.events, 0, "the row's key refuses a second event");
  assert.equal(round.emails, 0);
  assert.equal(w.sent.length, 1);
  assert.equal((await w.store.list("acct_bob")).filter((e) => e.txHash === hash).length, 1);
  assert.equal(await w.store.claimEmail("acct_bob", hash, 1), false, "the email was claimed once, for good");
});

test("settings: emails off, a minimum amount, and only the chosen wallets", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  const watcher = w.watcher();
  await watcher.tick();
  const bob = testWalletAccount("bob", 0);
  const [{ wallet_id: walletId }] = (await w.db.query<{ wallet_id: string }>("SELECT group_id AS wallet_id FROM stake_accounts WHERE owner_id = 'acct_bob'")) as [{ wallet_id: string }];

  // Emails off: recorded and told, not emailed.
  await w.store.saveSettings({ ownerId: "acct_bob", email: false, minLovelace: 0n, wallets: "all" }, 1);
  pay(w.net, "erin", bob.address("base", "external", 21).address, 3_000_000n);
  w.tick(1500);
  let round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 0]);
  assert.equal(w.sent.length, 0);
  assert.equal(w.heard.at(-1)!.quiet, false);

  // A minimum of 10 ADA: 4 ADA is recorded quietly — not shown, not emailed — and 12 ADA is emailed.
  await w.store.saveSettings({ ownerId: "acct_bob", email: true, minLovelace: 10_000_000n, wallets: "all" }, 2);
  const small = pay(w.net, "erin", bob.address("base", "external", 22).address, 4_000_000n);
  w.tick(1500);
  round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 0]);
  assert.equal(w.heard.at(-1)!.quiet, true, "subscribers still hear it, marked quiet");
  assert.ok(!(await w.store.list("acct_bob")).some((e) => e.txHash === small), "a quiet event is not in the person's list");
  assert.ok((await w.store.list("acct_bob", { quiet: true })).some((e) => e.txHash === small));
  pay(w.net, "erin", bob.address("base", "external", 23).address, 12_000_000n);
  w.tick(1500);
  round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 1]);
  assert.match(w.sent.at(-1)!.subject, /^You received ₳12\.00 from @carol in Bob \/0$/);

  // Another wallet chosen, not this one: quiet.
  await w.store.saveSettings({ ownerId: "acct_bob", email: true, minLovelace: 0n, wallets: ["wal_some_other"] }, 3);
  pay(w.net, "erin", bob.address("base", "external", 24).address, 50_000_000n);
  w.tick(1500);
  round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 0]);
  assert.equal(w.heard.at(-1)!.quiet, true);
  // This wallet chosen: told.
  await w.store.saveSettings({ ownerId: "acct_bob", email: true, minLovelace: 0n, wallets: [walletId] }, 4);
  pay(w.net, "erin", bob.address("base", "external", 25).address, 6_000_000n);
  w.tick(1500);
  round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 1]);
  assert.equal(w.sent.length, 2);
});

test("tokens are payments too, and a token is always worth a line whatever the minimum", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  await w.store.saveSettings({ ownerId: "acct_bob", email: true, minLovelace: 1_000_000_000n, wallets: "all" }, 1);
  const watcher = w.watcher();
  await watcher.tick();
  const unit = Object.keys(w.net.allUtxos().flatMap((u) => Object.entries(u.assets)).reduce<Record<string, bigint>>((all, [k, v]) => (k === "lovelace" ? all : { ...all, [k]: v }), {})).find((k) => k.endsWith(Buffer.from("DRIP").toString("hex")))!;
  assert.ok(unit, "the scenario has DRIP");
  // From the faucet: a payment with no sender to name.
  w.net.fund(testWalletAccount("bob", 0).address("base", "external", 60).address, { lovelace: 1_500_000n, [unit]: 2_500_000n });
  w.tick(1500);
  const round = await watcher.tick();
  assert.deepEqual([round.events, round.emails], [1, 1]);
  assert.equal(w.sent[0]!.subject, "You received ₳1.50 + 2.5 DRIP in Bob /0");
  assert.equal(w.heard[0]!.from.address, null);
});

test("enterprise addresses, which no stake key finds: a one-time inbox address deep in the account, and a tracked one", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  const bob = testWalletAccount("bob", 0);
  // An inbox address handed out at index 37: past the 20 the account tracks, known only through the payments table.
  const inbox = bob.address("enterprise", "external", 37).address;
  await w.db.query(
    `INSERT INTO payments (id, kind, payer_id, recipient_id, recipient_via, recipient_label, to_address, inbox_reward_address, inbox_index, assets, status, created_at)
     VALUES ('pay_1', 'payment', 'acct_carol', 'acct_bob', 'username', '@bob', $1, $2, 37, '{}', 'given', $3)`,
    [inbox, stake("bob"), w.clock.now()],
  );
  const watcher = w.watcher();
  await watcher.tick();
  const one = pay(w.net, "erin", inbox, 15_000_000n);
  const two = pay(w.net, "alice", bob.address("enterprise", "internal", 4).address, 2_000_000n);
  w.tick(1500);
  const round = await watcher.tick();
  assert.equal(round.events, 2);
  const events = await w.store.list("acct_bob");
  assert.deepEqual(events.map((e) => e.txHash).sort(), [one, two].sort());
  assert.deepEqual(events.find((e) => e.txHash === one)!.outputs.map((o) => o.address), [inbox]);
});

test("your own change and moves between your own accounts are not payments; someone else's payment to a second account is", async () => {
  const w = await world();
  // Nadia's profile has Alice's wallet, accounts 0 and 1.
  await w.connect("acct_nadia", "alice", "Everyday", 0, 1);
  await w.connect("acct_bob", "bob", "Bob", 0);
  const watcher = w.watcher();
  await watcher.tick();
  // Account 0 pays account 1 of the same profile.
  pay(w.net, "alice", testWalletAccount("alice", 1).address("base", "external", 9).address, 20_000_000n);
  // Account 0 pays Bob: Bob is paid; Nadia's change is nothing to tell her.
  pay(w.net, "alice", testWalletAccount("bob", 0).address("base", "external", 2).address, 1_000_000n);
  w.tick(1500);
  const round = await watcher.tick();
  assert.equal(round.events, 1);
  assert.deepEqual(await w.store.list("acct_nadia"), []);
  assert.equal((await w.store.list("acct_bob")).length, 1);
  // Bob pays Nadia's second account, deep.
  const hash = pay(w.net, "bob", testWalletAccount("alice", 1).address("base", "external", 64).address, 3_000_000n);
  w.tick(1500);
  assert.equal((await watcher.tick()).events, 1);
  const [event] = await w.store.list("acct_nadia");
  assert.equal(event?.txHash, hash);
  assert.equal(event?.account.index, 1);
  assert.equal(w.sent.at(-1)!.subject, "You received ₳3.00 from @bob in Everyday /1");
});

test("two profiles watching the same account each hear once; one transaction paying two accounts of a profile is one event", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  // Carol also watches Bob's account 0, from its key (watch-only).
  await w.db.query(
    `INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_watch', 'acct_carol', 'Watching Bob', 1)`,
  );
  await w.db.query(
    `INSERT INTO stake_accounts (owner_id, reward_address, group_id, account_index, account_key, track_external, track_internal, track_enterprise, track_enterprise_internal, status, source, grouped_by, created_at, updated_at)
     VALUES ('acct_carol', $1, 'wal_watch', 0, $2, 20, 20, 20, 20, 'active', 'paste', 'wallet', 1, 1)`,
    [stake("bob"), keyOf("bob", 0)],
  );
  const watcher = w.watcher();
  const baseline = await watcher.tick();
  assert.equal(baseline.looked, 1, "one stake account on chain, looked at once for both");
  const hash = pay(w.net, "alice", testWalletAccount("bob", 0).address("base", "external", 50).address, 8_000_000n);
  w.tick(1500);
  const round = await watcher.tick();
  assert.equal(round.events, 2);
  assert.deepEqual(w.heard.map((e) => e.id).sort(), [`${hash}:acct_bob`, `${hash}:acct_carol`]);
  assert.deepEqual(w.sent.map((e) => e.to).sort(), ["bob@example.com", "carol@example.com"]);

  // One transaction, two accounts of Nadia's profile.
  await w.connect("acct_nadia", "alice", "Everyday", 0, 1);
  await watcher.tick();
  const coin = w.net.allUtxos().find((u) => u.address === testWalletAccount("bob", 0).address("base", "external", 50).address)!;
  const both = w.net.applyTx({
    inputs: [coin],
    outputs: [
      { address: testWalletAccount("alice", 0).address("base", "external", 33).address, assets: ADA(3) },
      { address: testWalletAccount("alice", 1).address("base", "external", 34).address, assets: ADA(4) },
      { address: testWalletAccount("bob", 0).address("base", "internal", 1).address, assets: { lovelace: 8_000_000n - 7_000_000n - 180_000n } },
    ],
    fee: 180_000n,
  }).hash;
  w.tick(1500);
  const sentBefore = w.sent.filter((e) => e.to === "nadia@example.com").length;
  await watcher.tick();
  const mine = (await w.store.list("acct_nadia")).filter((e) => e.txHash === both);
  assert.equal(mine.length, 1);
  assert.deepEqual(mine[0]!.assets, { lovelace: 7_000_000n }, "both outputs, in the one event");
  assert.equal(w.sent.filter((e) => e.to === "nadia@example.com").length, sentBefore + 1);
});

test("seen, then confirmed once deep enough — each told once", async () => {
  const w = await world({ watch: { confirmations: 3 } });
  await w.connect("acct_bob", "bob", "Bob", 0);
  const watcher = w.watcher();
  await watcher.tick();
  const hash = pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 44).address, 5_000_000n);
  w.tick(1500);
  await watcher.tick();
  assert.deepEqual(w.heard.map((e) => e.phase), ["seen"]);
  // One block on the test network is 20 seconds: two blocks is not enough.
  w.tick(40_000);
  assert.equal((await watcher.tick()).confirmed, 0);
  w.tick(40_000);
  assert.equal((await watcher.tick()).confirmed, 1);
  assert.deepEqual(w.heard.map((e) => [e.phase, e.txHash]), [["seen", hash], ["confirmed", hash]]);
  assert.ok(w.heard[1]!.confirmations >= 3);
  assert.equal(w.heard[0]!.id, w.heard[1]!.id);
  w.tick(40_000);
  assert.equal((await watcher.tick()).confirmed, 0);
  assert.equal(w.sent.length, 1, "one email, at seen");
  assert.equal((await w.store.get("acct_bob", hash))?.status, "confirmed");
});

test("a listener that throws stops nothing; unsubscribing stops the calls", async () => {
  const w = await world();
  await w.connect("acct_bob", "bob", "Bob", 0);
  w.hub.onPayment(() => {
    throw new Error("a broken listener");
  });
  let calls = 0;
  const stop = w.hub.onPayment(async () => {
    calls += 1;
  });
  const watcher = w.watcher();
  await watcher.tick();
  pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 3).address, 2_000_000n);
  w.tick(1500);
  assert.equal((await watcher.tick()).events, 1);
  assert.equal(calls, 1);
  assert.equal(w.heard.length, 1);
  stop();
  pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 4).address, 2_000_000n);
  w.tick(1500);
  await watcher.tick();
  assert.equal(calls, 1);
  assert.equal(w.heard.length, 2);
});

test("pace: one question per idle account where the reader can answer for a whole stake account, and idle accounts are looked at less and less", async () => {
  const calls = { stake: 0, addresses: 0, batch: 0, batchAddresses: 0 };
  const w = await world({
    watch: { intervalMs: 20_000, maxIdleMs: 300_000, tickMs: 5_000, apartPerRound: 4, accountsRefreshMs: 0 },
    reader: (net) => ({
      network: net.network,
      isUsed: (a) => net.isUsed(a),
      getAccountAddresses: (r) => {
        calls.addresses += 1;
        return net.getAccountAddresses(r);
      },
      getUtxosBatch: (a) => {
        calls.batch += 1;
        calls.batchAddresses += a.length;
        return net.getUtxosBatch(a);
      },
      // What Blockfrost's /accounts/{stake}/utxos answers: every coin under the stake key.
      getStakeUtxos: async (r) => {
        calls.stake += 1;
        return [...(await net.getUtxosBatch(await net.getAccountAddresses(r))).values()].flat();
      },
    }),
  });
  // No account key: the account is its stake address alone, so nothing but the one question.
  await w.db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_b', 'acct_bob', 'Bob', 1)");
  await w.db.query(
    `INSERT INTO stake_accounts (owner_id, reward_address, group_id, account_index, account_key, track_external, track_internal, track_enterprise, track_enterprise_internal, status, source, grouped_by, created_at, updated_at)
     VALUES ('acct_bob', $1, 'wal_b', NULL, NULL, 20, 20, 20, 20, 'active', 'link', 'wallet', 1, 1)`,
    [stake("bob")],
  );
  const watcher = w.watcher();
  await watcher.tick();
  assert.deepEqual(calls, { stake: 1, addresses: 0, batch: 0, batchAddresses: 0 });

  // Idle: 20 s, then 30 s, then 45 s … between looks. Ten minutes of 5-second ticks is far fewer than 120 looks.
  for (let i = 0; i < 120; i++) {
    w.tick(5_000);
    await watcher.tick();
  }
  assert.ok(calls.stake <= 12, `looked ${calls.stake} times in ten idle minutes`);
  assert.ok(calls.stake >= 3);
  assert.equal(calls.batch, 0);

  // A payment brings it back to every 20 seconds.
  pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 70).address, 2_000_000n);
  w.tick(300_000);
  assert.equal((await watcher.tick()).events, 1);
  const before = calls.stake;
  for (let i = 0; i < 4; i++) {
    w.tick(5_000);
    await watcher.tick();
  }
  assert.equal(calls.stake, before + 1, "20 seconds later, and not before");
});

test("with an account key, enterprise addresses are all looked at the first time and then a few a round, in turn", async () => {
  const calls = { batchAddresses: [] as number[] };
  const w = await world({
    watch: { intervalMs: 20_000, maxIdleMs: 20_000, tickMs: 5_000, apartPerRound: 4, accountsRefreshMs: 0 },
    reader: (net) => ({
      network: net.network,
      isUsed: (a) => net.isUsed(a),
      getAccountAddresses: (r) => net.getAccountAddresses(r),
      getUtxosBatch: (a) => {
        calls.batchAddresses.push(a.length);
        return net.getUtxosBatch(a);
      },
      getStakeUtxos: async (r) => [...(await net.getUtxosBatch(await net.getAccountAddresses(r))).values()].flat(),
    }),
  });
  // Bob's wallet holds nothing on enterprise addresses, so none of them is looked at for holding coins.
  await w.connect("acct_bob", "bob", "Bob", 0);
  calls.batchAddresses.length = 0;
  const watcher = w.watcher();
  await watcher.tick();
  // 20 enterprise receive + 20 enterprise change (the default tracking), once.
  assert.deepEqual(calls.batchAddresses.slice(-1), [40]);
  calls.batchAddresses.length = 0;
  for (let i = 0; i < 3; i++) {
    w.tick(20_000);
    await watcher.tick();
  }
  assert.deepEqual(calls.batchAddresses, [4, 4, 4]);
  // Coins arrive on one of them: from then on it is looked at every round, with the next four.
  w.net.fund(testWalletAccount("bob", 0).address("enterprise", "external", 13).address, ADA(5));
  calls.batchAddresses.length = 0;
  let events = 0;
  for (let i = 0; i < 12; i++) {
    w.tick(20_000);
    events += (await watcher.tick()).events;
  }
  assert.equal(events, 1, "found within one turn of the 40");
  assert.deepEqual(calls.batchAddresses.slice(-2), [5, 5]);
});

test("linking a wallet reports none of its history, and removing and re-adding it starts afresh", async () => {
  const w = await world();
  const watcher = w.watcher();
  await watcher.tick();
  await w.connect("acct_bob", "bob", "Bob", 0);
  await watcher.tick();
  assert.equal((await w.store.list("acct_bob", { quiet: true })).length, 0);
  pay(w.net, "erin", testWalletAccount("bob", 0).address("base", "external", 5).address, 2_000_000n);
  // Bob takes the wallet off his profile before the watcher looks, then adds it back.
  await w.db.query("DELETE FROM stake_accounts WHERE owner_id = 'acct_bob'");
  w.tick(1500);
  await watcher.tick();
  assert.deepEqual(await w.store.cursorKeys(), []);
  await w.connect("acct_bob", "bob", "Bob", 0);
  w.tick(1500);
  assert.equal((await watcher.tick()).events, 0, "what arrived while it was not on the profile is history");
});
