// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// History: receipt numbers, reading a transaction from its owner's side,
// rewards from marks — and the whole view over the seeded test network,
// joined with cardafin's payment records and the address book.

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount } from "../../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import type { ExplorerTx } from "../../ports/explorer.ts";
import type { Person } from "../../ports/people.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { BOOK_MIGRATIONS } from "./book-migrations.ts";
import { BookService } from "./book.ts";
import { SqlBookStore } from "./book-store.ts";
import { HistoryService, readTx, receiptNumber, rewardRows } from "./history.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import type { PaymentRecord } from "./payments-store.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { AccountsService } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

test("a receipt number is the start of the transaction hash; anything else is hashed first; both sides get the same", () => {
  assert.equal(receiptNumber("9e08c610" + "ab".repeat(28)), "9E08-C610");
  assert.equal(receiptNumber("443E3850" + "00".repeat(28)), "443E-3850");
  assert.match(receiptNumber("pay_abc"), /^[0-9A-F]{4}-[0-9A-F]{4}$/);
  assert.equal(receiptNumber("pay_abc"), receiptNumber("pay_abc"));
  assert.notEqual(receiptNumber("pay_abc"), receiptNumber("pay_abd"));
});

const ME = "stake_test1me";
const ME2 = "stake_test1me2";
const THEM = "stake_test1them";
const tx = (over: Partial<ExplorerTx>): ExplorerTx => ({
  hash: "aa".repeat(32), at: 1, epoch: 500, slot: 1, block: 1, kind: "payment", fee: 170_000n, inputs: 1, outputs: 2,
  movement: { from: [], to: [], moved: {} }, mint: {}, note: null, blockHash: "", size: 300, deposit: 0n, inputList: [], outputList: [], certificates: [], withdrawals: [], metadata: [], ...over,
});
const mine = (owner: string) => owner === ME || owner === ME2;

test("readTx: received, sent, moved, minted, staking, test money — each from the owner's side", () => {
  const received = readTx(tx({ movement: { from: [{ owner: THEM, label: "Timo Nair" }, { owner: "addr_test1x", label: null }], to: [{ owner: ME, label: null, assets: { lovelace: 42_440_000n } }], moved: { lovelace: 42_440_000n } } }), mine);
  assert.deepEqual([received?.kind, received?.direction, received?.status, received?.amounts, received?.fee, received?.others, received?.counterpart], ["payment", "in", "received", { lovelace: "42440000" }, null, 1, { owner: THEM, label: "Timo Nair" }]);

  const sent = readTx(tx({ movement: { from: [{ owner: ME, label: null }], to: [{ owner: THEM, label: null, assets: { lovelace: 4_800_000n, ab: 1n } }, { owner: "addr_test1y", label: null, assets: { lovelace: 1_000_000n } }], moved: {} } }), mine);
  assert.deepEqual([sent?.direction, sent?.status, sent?.amounts, sent?.fee, sent?.others, sent?.mine], ["out", "sent", { lovelace: "5800000", ab: "1" }, "170000", 1, [ME]]);

  const moved = readTx(tx({ movement: { from: [{ owner: ME, label: null }], to: [{ owner: ME2, label: null, assets: { lovelace: 100_000_000n } }], moved: {} } }), mine);
  assert.deepEqual([moved?.kind, moved?.direction, moved?.status, moved?.amounts, moved?.mine], ["move", "self", "moved", { lovelace: "100000000" }, [ME, ME2]]);
  const tidied = readTx(tx({ movement: { from: [{ owner: ME, label: null }], to: [], moved: {} } }), mine);
  assert.deepEqual([tidied?.kind, tidied?.amounts, tidied?.fee], ["move", {}, "170000"], "everything came back to the same account: only the fee went");

  const minted = readTx(tx({ kind: "mint", mint: { ab: 1000n }, movement: { from: [{ owner: ME, label: null }], to: [], moved: {} } }), mine);
  assert.deepEqual([minted?.kind, minted?.status, minted?.amounts], ["mint", "minted", { ab: "1000" }]);
  const burned = readTx(tx({ kind: "mint", mint: { ab: -5n }, movement: { from: [{ owner: ME, label: null }], to: [], moved: {} } }), mine);
  assert.deepEqual([burned?.status, burned?.amounts], ["burned", { ab: "-5" }]);

  const staking = readTx(tx({ kind: "delegation", deposit: 2_000_000n, certificates: [{ type: "registration", rewardAddress: ME, label: null, poolId: null, poolTicker: null }, { type: "delegation", rewardAddress: ME, label: null, poolId: "pool1gold", poolTicker: "GOLD" }], movement: { from: [{ owner: ME, label: null }], to: [], moved: {} } }), mine);
  assert.deepEqual([staking?.kind, staking?.direction, staking?.pool, staking?.deposit, staking?.fee], ["staking", "self", "GOLD", "2000000", "170000"]);

  const collected = readTx(tx({ withdrawals: [{ rewardAddress: ME, label: null, amount: 1_840_000n }, { rewardAddress: THEM, label: null, amount: 5n }], movement: { from: [{ owner: ME, label: null }], to: [], moved: {} } }), mine);
  assert.deepEqual([collected?.kind, collected?.direction, collected?.status, collected?.amounts, collected?.fee], ["staking", "self", "collected", { lovelace: "1840000" }, "170000"], "rewards taken into the wallet are yours before and after");

  const faucet = readTx(tx({ kind: "faucet", fee: 0n, movement: { from: [], to: [{ owner: ME, label: null, assets: { lovelace: 9_000_000_000n } }], moved: {} } }), mine);
  assert.deepEqual([faucet?.kind, faucet?.direction, faucet?.fee], ["test-money", "in", null]);

  assert.equal(readTx(tx({ movement: { from: [{ owner: THEM, label: null }], to: [{ owner: "addr_test1z", label: null, assets: { lovelace: 1n } }], moved: {} } }), mine), null, "nothing to do with you");
});

test("rewardRows: the first mark is everything so far, later ones what each epoch added; a withdrawal starts again", () => {
  const mark = (rewardAddress: string, epoch: number, rewards: bigint, seenAt = epoch * 10) => ({ rewardAddress, epoch, rewards, poolId: "pool1gold", seenAt });
  const rows = rewardRows([mark("a", 500, 1_840_000n), mark("b", 500, 500_000n), mark("a", 501, 1_900_000n), mark("b", 501, 500_000n), mark("a", 503, 2_100_000n), mark("b", 503, 30_000n), mark("c", 503, 0n)]);
  assert.deepEqual(rows.map((r) => [r.epoch, r.first, r.at, r.lines.map((l) => [l.rewardAddress, l.lovelace, l.times])]), [
    [503, false, 5030, [["a", 200_000n, 2], ["b", 30_000n, 2]]],
    [501, false, 5010, [["a", 60_000n, 1]]],
    [500, true, 5000, [["a", 1_840_000n, null], ["b", 500_000n, null]]],
  ]);
  assert.deepEqual(rewardRows([]), []);
});

// --- the whole view, on the seeded test network ------------------------------------------------

const OWNER = "acct_owner";
const SESSION: Session = { id: "s", accountId: OWNER, client: "web", credential: { kind: "email", email: "o@example.com" }, issuedAt: 0, expiresAt: 1e15 };
const keyOf = (wallet: string, account: number): string => TEST_WALLETS.find((w) => w.id === wallet)!.accounts[account]!.accountPublicKeyHex;

async function setup() {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...BOOK_MIGRATIONS]);
  const net = seededTestnet();
  const account: LinkedAccount = {
    accountId: OWNER,
    createdAt: 0,
    credentials: [{ ref: { kind: "email", email: "o@example.com" }, linkedAt: 0 }, { ref: { kind: "wallet", rewardAddress: testWalletAccount("grace", 0).rewardAddress }, linkedAt: 1, label: "Cardafin Web Wallet" }],
  };
  const links: AccountLinkStore = { get: async (id) => (id === OWNER ? account : undefined), findByCredential: async () => undefined, create: async () => ok(account), link: async () => ok(account), unlink: async () => ok(account), touch: async () => {} };
  const people = new Map<string, Person>([[OWNER, { accountId: OWNER, username: "abcc", displayName: null }], ["acct_nadia", { accountId: "acct_nadia", username: "nadia", displayName: "Nadia Osei" }]]);
  const directory = { get: async (id: string) => people.get(id), byUsername: async (u: string) => [...people.values()].find((p) => p.username === u), searchUsernames: async () => [] };
  let now = Date.now();
  const clock = { now: () => now };
  const chain = { accounts: net, stake: net, assets: net, explorer: net };
  const payments = new SqlPaymentStore(db);
  const marks = new SqlBookStore(db);
  const accounts = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock, payments });
  const book = new BookService({ store: marks, payments, links, people: directory, clock, network: "Preview" });
  const history = new HistoryService({ accounts, payments, book, marks, chain, people: directory, clock });
  const connected = await accounts.connect(SESSION, { rewardAddress: testWalletAccount("grace", 0).rewardAddress, accounts: [0, 1].map((index) => ({ index, publicKeyHex: keyOf("grace", index) })), walletName: "Grace" });
  assert.ok(connected.ok, connected.ok ? "" : connected.error.message);
  const record = (over: Partial<PaymentRecord>): Promise<PaymentRecord> =>
    payments.insert({
      id: payments.newId(), kind: "payment", payerId: OWNER, payFrom: testWalletAccount("grace", 0).rewardAddress, recipientId: "acct_nadia", recipientVia: "username", recipientLabel: "@nadia", recipientEmail: null,
      toAddress: null, inboxRewardAddress: null, assets: { lovelace: 4_800_000n }, note: null, status: "paid", bodyHex: null, fee: 170_000n, txHash: null, createdAt: now, expiresAt: null, paidAt: now, ...over,
    });
  return { net, history, book, record, accounts, tick: (ms: number) => { now += ms; } };
}

test("Grace's history: every transaction of her two accounts, newest first, each with a receipt number and a side", async () => {
  const { history } = await setup();
  const view = await history.view(SESSION);
  assert.equal(view.you, "@abcc");
  assert.deepEqual(view.accounts.map((a) => [a.walletName, a.accountIndex]), [["Grace", 0], ["Grace", 1]]);
  assert.equal(view.more, false);
  const txs = view.items.filter((i) => i.txHash);
  assert.ok(txs.length >= 20, `Grace has two weeks of history: ${txs.length}`);
  assert.deepEqual(txs.map((i) => i.at), [...txs.map((i) => i.at)].sort((a, b) => b - a));
  for (const i of txs) {
    assert.equal(i.receipt, receiptNumber(i.txHash!));
    assert.ok(i.block !== null && i.epoch !== null);
    assert.equal(i.account?.walletName, "Grace");
    assert.ok(i.direction === "in" ? i.to?.you && i.fee === null : i.from?.you, "your side is yours, and only the payer has a fee");
  }
  const received = txs.find((i) => i.kind === "payment" && i.direction === "in")!;
  assert.deepEqual([received.status, received.madeWith, received.to?.name, received.to?.account?.walletName, received.from?.you], ["received", "another", "@abcc", "Grace", false]);
  assert.ok(received.from?.name ?? received.from?.address, "the other side has a name or an address");
  assert.ok(BigInt(received.amounts["lovelace"] ?? "0") > 0n);
  const sent = txs.find((i) => i.kind === "payment" && i.direction === "out")!;
  assert.ok(BigInt(sent.fee ?? "0") > 0n);
  assert.ok(txs.some((i) => i.kind === "staking" && i.pool === "GOLD"), "choosing a pool is in the history");
  assert.ok(txs.some((i) => i.kind === "test-money" && i.from?.name === "Test network" && i.madeWith === null));
  for (const unit of new Set(txs.flatMap((i) => Object.keys(i.amounts)))) if (unit !== "lovelace") assert.ok(view.assets[unit]?.name, `${unit} is described`);
});

test("a payment made through cardafin names the person, carries the note, and says what was asked for", async () => {
  const { history, book, record } = await setup();
  const before = await history.view(SESSION);
  const out = before.items.find((i) => i.kind === "payment" && i.direction === "out" && i.txHash)!;
  const into = before.items.find((i) => i.kind === "payment" && i.direction === "in" && i.txHash)!;
  assert.deepEqual([out.person, out.madeWith, out.cameBy], [null, "another", null]);

  const asked = BigInt(out.amounts["lovelace"]!) - 1_000_000n;
  const paid = await record({ txHash: out.txHash, note: "Coffee", assets: { lovelace: asked } });
  await record({ txHash: into.txHash, payerId: "acct_nadia", payFrom: null, recipientId: OWNER, recipientLabel: "@abcc", note: "Taxi", assets: { lovelace: BigInt(into.amounts["lovelace"]!) } });
  const view = await history.view(SESSION);
  const coffee = view.items.find((i) => i.id === out.id)!;
  assert.deepEqual([coffee.to?.name, coffee.to?.address, coffee.person, coffee.note, coffee.madeWith, coffee.paymentId, coffee.amounts, coffee.carried], ["@nadia", null, "nadia", "Coffee", "cardafin", paid.id, { lovelace: asked.toString() }, "1000000"]);
  const taxi = view.items.find((i) => i.id === into.id)!;
  assert.deepEqual([taxi.from?.name, taxi.person, taxi.note, taxi.cameBy, taxi.madeWith], ["@nadia", "nadia", "Taxi", "username", "cardafin"]);
  assert.equal(view.items.length, before.items.length, "the same transactions, now with their people");

  await book.view(SESSION);
  assert.ok((await book.update(SESSION, "nadia", { name: "Nadia from work" })).ok);
  assert.equal((await history.view(SESSION)).items.find((i) => i.id === out.id)!.to?.name, "Nadia from work", "your own name for them is used");

  const byPayment = await history.item(SESSION, paid.id);
  assert.equal(byPayment?.item.id, out.id, "found by its payment id");
  assert.equal((await history.item(SESSION, out.txHash!))?.item.id, out.id, "and by its transaction hash");
  assert.equal(await history.item(SESSION, "ff".repeat(32)), null);
});

test("a label names an address in history; a payment waiting for a signature shows as waiting; one that ran out does not", async () => {
  const { history, book, record, tick } = await setup();
  const before = await history.view(SESSION);
  const unnamed = before.items.find((i) => i.kind === "payment" && i.direction === "in" && i.from?.address?.startsWith("addr_test"))!;
  assert.ok(unnamed, "someone paid Grace from a plain address");
  const label = await book.saveLabel(SESSION, { address: unnamed.from!.address!, name: "Regular client" });
  assert.ok(label.ok, label.ok ? "" : label.error.message);
  const named = (await history.view(SESSION)).items.find((i) => i.id === unnamed.id)!;
  assert.deepEqual([named.from?.name, named.label], ["Regular client", label.ok ? label.value.id : ""]);

  const open = await record({ status: "open", paidAt: null, expiresAt: Date.now() + 600_000, note: "Lunch" });
  const waiting = (await history.view(SESSION)).items.find((i) => i.id === open.id)!;
  assert.deepEqual([waiting.status, waiting.direction, waiting.to?.name, waiting.person, waiting.txHash, waiting.block, waiting.note], ["waiting", "out", "@nadia", "nadia", null, null, "Lunch"]);
  assert.equal(waiting.receipt, receiptNumber(open.id));
  tick(700_000);
  assert.equal((await history.view(SESSION)).items.find((i) => i.id === open.id), undefined, "fifteen minutes on, it never happened");
});

test("staking rewards: one row for everything so far, then one per epoch that paid, per account with its pool", async () => {
  const { net, history } = await setup();
  const first = (await history.view(SESSION)).items.filter((i) => i.kind === "rewards");
  assert.equal(first.length, 1);
  const so = first[0]!;
  assert.deepEqual([so.direction, so.status, so.receipt, so.txHash, so.madeWith], ["in", "earned", null, null, null]);
  assert.ok(so.rewards!.length >= 1);
  assert.equal(so.amounts["lovelace"], so.rewards!.reduce((n, r) => n + BigInt(r.lovelace), 0n).toString(), "the row is the sum of its accounts");
  assert.ok(so.rewards!.every((r) => r.times === null && r.walletName === "Grace"), "no count of payouts is claimed for what came before");
  assert.equal(so.rewards![0]!.pool, "GOLD");
  assert.equal(so.account?.more, so.rewards!.length - 1);
  assert.equal((await history.view(SESSION)).items.filter((i) => i.kind === "rewards").length, 1, "reading again adds nothing");

  const epoch = net.nextEpoch();
  const rows = (await history.view(SESSION)).items.filter((i) => i.kind === "rewards");
  assert.deepEqual(rows.map((r) => r.id), [`rewards-${epoch}`, so.id]);
  const paid = rows[0]!;
  assert.ok(paid.rewards!.every((r) => r.times === 1 && BigInt(r.lovelace) > 0n), "one epoch's worth each");
  const state = await net.getStakeAccount(testWalletAccount("grace", 0).rewardAddress);
  const line = (row: typeof paid) => BigInt(row.rewards!.find((r) => r.accountIndex === 0)?.lovelace ?? "0");
  assert.equal(line(paid) + line(so), state.rewardsLovelace, "the rows add up to what the chain says the account has");
});

test("an account that is only watched is not your history: a pasted key adds nothing to it", async () => {
  const { history, accounts } = await setup();
  const before = await history.view(SESSION);
  const pasted = await accounts.addKey(SESSION, { key: keyOf("ivan", 0), walletName: "Ivan (pasted key)" });
  assert.ok(pasted.ok && pasted.value.watchOnly);
  const after = await history.view(SESSION);
  assert.deepEqual(after.accounts.map((a) => [a.walletName, a.accountIndex]), [["Grace", 0], ["Grace", 1]], "Grace's account 1 was shared by the wallet that signed: hers. Ivan's is only watched");
  assert.equal(after.items.length, before.items.length);
  assert.ok(after.items.every((i) => i.account?.walletName !== "Ivan (pasted key)"));
});
