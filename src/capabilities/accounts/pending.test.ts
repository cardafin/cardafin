// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Building on spent coins, and coins that carry an inline datum.
//
// The server's view of a wallet can be a few seconds behind the node. Here
// the reader is made to lag on purpose (it answers from a picture taken
// earlier) while transactions go to the live test network, signed with real
// keys: a second payment right after a first must not be built on the coins
// the first spent, and must not use the first one's change before the reader
// shows it. And when the node does refuse for spent coins, the person is told
// their last payment is still on its way.

import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as edSign } from "node:crypto";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { Testnet } from "../../adapters/testnet/testnet.ts";
import { encodeBaseAddress, encodeEnterpriseAddress, encodeRewardAddress } from "../../core/address.ts";
import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import { blake2b224 } from "../../core/blake2b.ts";
import { fail } from "../../core/errors.ts";
import { ok } from "../../core/result.ts";
import { encodeTx, encodeWitnessSet, inspectTx, witnessesFrom } from "../../core/tx.ts";
import { buildTx } from "../../core/tx-build.ts";
import type { Utxo } from "../../core/types.ts";
import { utxoRef } from "../../core/types.ts";
import type { AccountReader } from "../../ports/accounts.ts";
import type { TxSubmitter } from "../../ports/submit.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import { HOLD_MS, LISTED_MS, PendingSpends, STILL_ON_ITS_WAY, badInputsNamed, pendingFor, plainRefusal, saysInputsSpent, shortWhileHeld } from "../../services/pending-spends.ts";
import { AccountsFunds } from "./funds.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { PaymentsService } from "./payments.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { AccountsService } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

function key() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const raw = new Uint8Array(publicKey.export({ format: "der", type: "spki" }).subarray(-32));
  return { vkey: bytesToHex(raw), hash: bytesToHex(blake2b224(raw)), sign: (m: Uint8Array) => bytesToHex(edSign(null, m, privateKey)) };
}

const unwrap = <T>(r: { ok: true; value: T } | { ok: false; error: Error }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

const ME = "acct_me";
const ADA = 1_000_000n;

/**
 * One person with one wallet (a key of their own, linked by its stake
 * address), a live test network, and a reader that can be made to lag.
 */
async function world(coins: bigint[], opts: { marked?: bigint } = {}) {
  const net = new Testnet("Preview");
  const pay = key();
  const stake = key();
  const address = unwrap(encodeBaseAddress(0, pay.hash, stake.hash));
  const reward = unwrap(encodeRewardAddress(0, stake.hash));
  const stranger = unwrap(encodeEnterpriseAddress(0, "8e".repeat(28)));
  for (const lovelace of coins) net.fund(address, { lovelace });
  const marked = opts.marked !== undefined ? net.fund(address, { lovelace: opts.marked }, { inlineDatum: `d8799f5820${"ab".repeat(32)}00ff` }) : undefined;

  // The reader: live, or answering from a picture of the coins taken when `lag()` was called.
  let picture: Utxo[] | undefined;
  const reader: AccountReader = {
    network: "Preview",
    getAccountAddresses: (r) => net.getAccountAddresses(r),
    isUsed: (a) => net.isUsed(a),
    getUtxosBatch: async (addresses) => {
      if (!picture) return net.getUtxosBatch(addresses);
      const out = new Map<string, Utxo[]>(addresses.map((a) => [a, []]));
      for (const u of picture) out.get(u.address)?.push({ ...u, assets: { ...u.assets } });
      return out;
    },
  };
  const chain: { accounts: AccountReader; stake: Testnet; assets: Testnet; submitter: TxSubmitter } = { accounts: reader, stake: net, assets: net, submitter: net };

  const db = new SqliteDatabase(":memory:");
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const account: LinkedAccount = { accountId: ME, createdAt: 0, credentials: [{ ref: { kind: "email", email: "me@example.com" }, linkedAt: 0 }, { ref: { kind: "wallet", rewardAddress: reward }, linkedAt: 1, label: "Cardafin Web Wallet" }] };
  const links: AccountLinkStore = {
    get: async (id) => (id === ME ? account : undefined),
    findByCredential: async () => account,
    create: async () => ok(account),
    link: async () => ok(account),
    unlink: async () => ok(account),
    touch: async () => {},
  };
  let now = 1_000_000;
  const clock = { now: () => now };
  const store = new SqlPaymentStore(db);
  const accounts = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock, payments: store });
  const payments = new PaymentsService({ payments: store, accounts, links, chain, network: "Preview", clock });
  const session: Session = { id: "s", accountId: ME, client: "web", credential: { kind: "email", email: "me@example.com" }, issuedAt: 0, expiresAt: 1e15 };
  await accounts.records(ME);

  /** Sign a quoted transaction with the wallet's key, as the wallet would: a witness set, hex. */
  const signed = (txHex: string) => {
    const tx = unwrap(inspectTx(hexToBytes(txHex)));
    return { tx, witnessSetHex: bytesToHex(encodeWitnessSet([{ vkey: pay.vkey, signature: pay.sign(hexToBytes(tx.hash)) }])) };
  };
  const quote = (ada: bigint, extra: { all?: boolean } = {}) => payments.quote(session, { to: { address: stranger }, amounts: { lovelace: (ada * ADA).toString() }, payFrom: reward, ...extra });
  /** Quote, sign and submit a payment of `ada` to a stranger: the inputs it spent. */
  const pay1 = async (ada: bigint) => {
    const q = await quote(ada);
    assert.ok(q.ok, q.ok ? "" : q.error.message);
    const { tx, witnessSetHex } = signed(q.value.txHex);
    const sent = await payments.submit(session, { id: q.value.id, witnessSetHex });
    return { sent, inputs: tx.inputs.map((i) => `${i.txHash}#${i.outputIndex}`), id: q.value.id };
  };
  return {
    net, db, links, chain, clock, accounts, payments, session, reward, address, stranger, marked, quote, signed, pay: pay1,
    lag: async () => { picture = [...(await net.getUtxosBatch([address])).values()].flat(); },
    catchUp: () => { picture = undefined; },
    /** The reader between two answers: it lists none of the account's coins (the spent one is gone, the change is not there yet). */
    blind: () => { picture = []; },
    tick: (ms: number) => { now += ms; },
    spendable: async () => unwrap(await accounts.spendable(ME, reward)),
  };
}

test("a second payment right after a first is not built on the coins the first spent, while the reader still lists them", async () => {
  const w = await world([50n * ADA, 30n * ADA]);
  await w.lag();
  const first = await w.pay(10n);
  assert.ok(first.sent.ok, first.sent.ok ? "" : first.sent.error.message);
  assert.equal(first.inputs.length, 1, "one coin paid for it");

  // The reader is behind: it still lists the coin the first payment spent, and not its change.
  const seen = await w.spendable();
  assert.equal(seen.held, 1, "that coin is left out");
  assert.deepEqual(seen.utxos.map(utxoRef).filter((r) => first.inputs.includes(r)), []);
  assert.equal(seen.utxos.length, 1, "what is left is the other coin: the first one's change is not used before the reader shows it");

  const second = await w.pay(5n);
  assert.ok(second.sent.ok, second.sent.ok ? "" : `the node refused the second payment: ${second.sent.error.message}`);
  assert.deepEqual(second.inputs.filter((r) => first.inputs.includes(r)), [], "built on the other coin");
});

test("without that memory the same two payments fail at the node, and the person is told their last payment is still on its way", async () => {
  const w = await world([50n * ADA, 30n * ADA]);
  await w.lag();
  // The first transaction goes out some other way (another server, the wallet itself): this server never saw it submitted.
  const q = await w.quote(10n);
  assert.ok(q.ok);
  const { tx, witnessSetHex } = w.signed(q.value.txHex);
  // Put together as the server would: the body it made, and the wallet's signature.
  const sentElsewhere = await w.net.submitTx(encodeTx(tx.bodyBytes, unwrap(witnessesFrom(hexToBytes(witnessSetHex)))));
  assert.ok(sentElsewhere.ok, sentElsewhere.ok ? "" : sentElsewhere.error.message);
  assert.ok((await w.payments.cancel(w.session, q.value.id)).ok);

  // The reader still shows the spent coin, and nothing here knows better: the next payment is built on it.
  const next = await w.pay(45n);
  assert.equal(next.sent.ok, false);
  assert.ok(!next.sent.ok);
  assert.equal(next.sent.error.code, "CONFLICT");
  assert.equal(next.sent.error.message, "Your last payment is still on its way. Try again in a few seconds.");
  assert.equal((next.sent.error.details as { reason: string }).reason, "inputs-spent");
});

test("short of funds only because coins are on their way: 'wait', not 'you have too little'; once the reader has caught up, the change is used", async () => {
  const w = await world([50n * ADA]);
  await w.lag();
  const first = await w.pay(10n);
  assert.ok(first.sent.ok);

  const waiting = await w.quote(5n);
  assert.ok(!waiting.ok);
  assert.equal(waiting.error.code, "CONFLICT");
  assert.equal(waiting.error.message, STILL_ON_ITS_WAY);
  assert.equal((waiting.error.details as { reason: string }).reason, "coins-on-their-way");

  // A few seconds later the reader shows the first payment: its input is gone, its change is there.
  w.tick(8_000);
  w.catchUp();
  const seen = await w.spendable();
  assert.equal(seen.held, 0, "the spent coin is no longer listed, so nothing is held back");
  assert.equal(seen.utxos.length, 1, "the change");
  const second = await w.pay(5n);
  assert.ok(second.sent.ok, second.sent.ok ? "" : second.sent.error.message);

  // Truly too little is still said as that.
  const tooMuch = await w.quote(500n);
  assert.equal(tooMuch.ok ? "" : tooMuch.error.code, "INSUFFICIENT_FUNDS");
});

test("the reader has dropped the spent coin and does not list the change yet: still 'wait', not 'you can send nothing'", async () => {
  const w = await world([50n * ADA]);
  const first = await w.pay(10n);
  assert.ok(first.sent.ok);

  // Seen on a devnet: the indexer shows the coin as spent a moment before it shows the change. Nothing is held back
  // (the spent coin is not listed), and the account looks empty.
  w.blind();
  const between = await w.spendable();
  assert.deepEqual([between.utxos.length, between.held], [0, 1], "no coin to build on, and one transaction's change still to come");
  const waiting = await w.quote(5n);
  assert.ok(!waiting.ok);
  assert.equal(waiting.error.code, "CONFLICT");
  assert.equal(waiting.error.message, STILL_ON_ITS_WAY);
  assert.equal((waiting.error.details as { reason: string }).reason, "coins-on-their-way");

  // The reader lists the change: nothing is waited for, and the next payment is built on it.
  w.tick(3_000);
  w.catchUp();
  const seen = await w.spendable();
  assert.deepEqual([seen.utxos.length, seen.held], [1, 0], "the change, and nothing held back");
  const second = await w.pay(5n);
  assert.ok(second.sent.ok, second.sent.ok ? "" : second.sent.error.message);

  // A reader that never shows the change does not make "wait" last: after the hold, too little is too little.
  w.blind();
  w.tick(HOLD_MS + 1);
  const empty = await w.quote(5n);
  assert.equal(empty.ok ? "" : empty.error.code, "INSUFFICIENT_FUNDS");
});

test("the change that is waited for: of a transaction that spent the account's coins, until the reader lists it or it is spent", () => {
  const p = new PendingSpends(1000);
  const net = new Testnet("Preview");
  const from = unwrap(encodeEnterpriseAddress(0, key().hash));
  const to = unwrap(encodeEnterpriseAddress(0, "8e".repeat(28)));
  const coin = (txHash: string, address: string): Utxo => ({ txHash, outputIndex: 0, address, assets: { lovelace: 1n } });
  const funded = net.fund(from, { lovelace: 50n * ADA });
  const built = unwrap(buildTx({ utxos: [funded], outputs: [{ address: to, assets: { lovelace: 5n * ADA } }], changeAddress: from }));
  const tx = unwrap(inspectTx(encodeTx(built.bodyBytes, [])));
  const payer = (a: string) => a === from;
  const paid = (a: string) => a === to;

  // Whose coin it spends is known from the last time the reader listed it for an account.
  p.listed("stake_payer", [funded], 0);
  p.noteTx({ body: built.bodyBytes }, 0);
  assert.equal(p.waiting, 1);
  assert.equal(p.awaited([], 10, "stake_payer", payer), 1, "its change to the payer is not listed");
  assert.equal(p.awaited([], 10, "stake_paid", paid), 0, "who it pays did not send it: that is not their last payment");
  assert.equal(p.awaited([], 10, "stake_other", payer), 0, "nor an account whose coins it did not spend");
  assert.equal(p.awaited([coin(tx.hash, from)], 10, "stake_payer", payer), 0, "listed: it has arrived");
  assert.equal(p.awaited([coin("ff".repeat(32), from)], 10, "stake_payer", payer), 1, "another coin there says nothing of it");
  // Its change is spent by the next transaction: it arrived, whatever the reader lists.
  p.note([`${tx.hash}#1`], 20);
  assert.equal(p.awaited([], 30, "stake_payer", payer), 0);
  // The wait ends by itself.
  p.noteTx({ body: built.bodyBytes }, 100);
  assert.equal(p.awaited([], 1099, "stake_payer", payer), 1);
  assert.equal(p.awaited([], 1100, "stake_payer", payer), 0);
  assert.equal(p.waiting, 0);
  // A transaction that leaves the account nothing (everything was sent) is not waited for.
  const all = unwrap(buildTx({ utxos: [funded], outputs: [{ address: to, assets: { lovelace: 49n * ADA } }], changeAddress: to }));
  p.noteTx({ body: all.bodyBytes }, 2000);
  assert.equal(p.awaited([], 2010, "stake_payer", payer), 0);
  // And a coin nobody listed lately has no account: nothing is waited for on its behalf.
  const q = new PendingSpends(1000);
  q.listed("stake_payer", [funded], 0);
  q.noteTx({ body: built.bodyBytes }, LISTED_MS + 1);
  assert.equal(q.awaited([], LISTED_MS + 2, "stake_payer", payer), 0);
});

test("a transaction that never arrives does not lock its coins away: they are free again after a short time", async () => {
  const w = await world([50n * ADA]);
  const [coin] = (await w.spendable()).utxos;
  // Noted as sent, but the network never had it.
  w.accounts.pending.note([utxoRef(coin!)], w.clock.now());
  assert.equal((await w.spendable()).utxos.length, 0);
  assert.equal((await w.spendable()).held, 1);
  w.tick(HOLD_MS - 1);
  assert.equal((await w.spendable()).utxos.length, 0);
  w.tick(1);
  assert.deepEqual((await w.spendable()).utxos.map(utxoRef), [utxoRef(coin!)]);
  assert.equal(w.accounts.pending.size, 0, "and it is forgotten");
});

test("every module of one chain shares the memory: what the tokens or contracts module sent is left out of the next payment", async () => {
  const w = await world([50n * ADA, 30n * ADA]);
  await w.lag();
  // As the assets and contracts modules reach it: through the funds port, on a service of their own.
  const funds = new AccountsFunds({ db: w.db, links: w.links, chain: w.chain, network: "Preview", clock: w.clock });
  const before = unwrap(await funds.fundsOf(ME, w.reward));
  assert.equal(before.utxos.length, 2);
  assert.equal(before.held, 0);
  const q = await w.quote(10n);
  assert.ok(q.ok);
  funds.submitted(hexToBytes(q.value.txHex));
  const after = unwrap(await funds.fundsOf(ME, w.reward));
  assert.equal(after.utxos.length, 1);
  assert.equal(after.held, 1);
  assert.equal((await w.spendable()).held, 1, "the payments side sees it too");
  assert.equal(pendingFor(w.chain.accounts), w.accounts.pending);
});

test("the pieces: what is held and for how long, which refusals mean spent coins, and which coins a ledger refusal names", () => {
  const p = new PendingSpends(1000);
  const a: Utxo = { txHash: "aa".repeat(32), outputIndex: 0, address: "x", assets: { lovelace: 1n } };
  const b: Utxo = { ...a, outputIndex: 1 };
  assert.deepEqual(p.spendable([a, b], 0), { utxos: [a, b], held: 0 });
  p.note([utxoRef(a)], 0);
  assert.equal(p.holds(utxoRef(a), 999), true);
  assert.deepEqual(p.spendable([a, b], 999), { utxos: [b], held: 1 });
  assert.deepEqual(p.spendable([a, b], 1000), { utxos: [a, b], held: 0 });
  p.noteTx(new Uint8Array([1, 2, 3]), 0);
  assert.equal(p.size, 0, "what cannot be read holds nothing");

  for (const said of [
    "the test network refused the transaction: a coin it spends does not exist, or was already spent",
    "the network refused the transaction: All inputs are spent. Probably the transaction has already been included",
    "ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (fromList [TxIn …])))",
  ]) assert.equal(saysInputsSpent(said), true, said);
  assert.equal(saysInputsSpent("the network refused the transaction: FeeTooSmallUTxO"), false);
  const other = fail("INVALID_REQUEST", "the fee is too low");
  assert.equal(plainRefusal(other), other, "any other refusal is handed on as it came");
  assert.equal(shortWhileHeld(fail("INSUFFICIENT_FUNDS", "not enough ada"), 0).ok, false);
  const short = shortWhileHeld(fail("INSUFFICIENT_FUNDS", "not enough ada"), 0);
  assert.equal(short.ok ? "" : short.error.code, "INSUFFICIENT_FUNDS");

  // A real node's words (src/adapters/plutus/fixtures/devnet.json, "spent"), as they reach the server.
  const node = 'Error: {"contents":{"contents":{"contents":{"era":"ShelleyBasedEraConway","error":["ConwayUtxowFailure (UtxoFailure (BadInputsUTxO (NonEmptySet (fromList [TxIn (TxId {unTxId = SafeHash \\"239fee94028d5afe79c095a3734d8d3529b5d0a71a292f02032234884f101e0a\\"}) (TxIx {unTxIx = 0})]))))","ConwayUtxowFailure (UtxoFailure (ValueNotConservedUTxO Mismatch (RelEQ) {supplied: MaryValue (Coin 360000000) …';
  assert.deepEqual(badInputsNamed(node), ["239fee94028d5afe79c095a3734d8d3529b5d0a71a292f02032234884f101e0a#0"]);
  assert.deepEqual(badInputsNamed("All inputs are spent"), []);
});

// --- coins that carry an inline datum ---------------------------------------------------------

test("a coin marked with an inline datum (a contract's pay-out) counts in the balance and is spent in an ordinary payment", async () => {
  const w = await world([3n * ADA], { marked: 40n * ADA });
  const seen = await w.spendable();
  assert.equal(seen.utxos.length, 2);
  assert.equal(seen.utxos.find((u) => utxoRef(u) === utxoRef(w.marked!))?.inlineDatum, w.marked!.inlineDatum, "it is listed with its datum");
  assert.equal(seen.utxos.reduce((n, u) => n + (u.assets["lovelace"] ?? 0n), 0n), 43n * ADA, "and counted");
  const coins = await w.payments.coins(w.session, w.reward);
  assert.ok(coins.ok && coins.value.coins.some((c) => c.ref === utxoRef(w.marked!) && c.lovelace === (40n * ADA).toString()), "it can be picked by hand like any coin");

  // ₳41 cannot be paid without it.
  const sent = await w.pay(41n);
  assert.ok(sent.sent.ok, sent.sent.ok ? "" : sent.sent.error.message);
  assert.ok(sent.inputs.includes(utxoRef(w.marked!)), "the marked coin was sent onward");
  assert.equal((await w.net.getUtxosBatch([w.stranger])).get(w.stranger)?.[0]?.assets["lovelace"], 41n * ADA);
});

// --- one payment is sent once (docs/SECURITY-REVIEW.md: "two submits of one payment at once") ---

test("two submits of one payment at once: the network is handed it once, and both are told the same", async () => {
  const w = await world([50n * ADA]);
  const q = await w.quote(5n);
  assert.ok(q.ok, q.ok ? "" : q.error.message);
  const { witnessSetHex } = w.signed(q.value.txHex);
  // A submitter that takes its time, so the second submit arrives while the first is still at the network.
  let handed = 0;
  const real = w.chain.submitter!;
  w.chain.submitter = {
    currentSlot: () => real.currentSlot(),
    submitTx: async (tx) => {
      handed += 1;
      await new Promise((resolve) => setTimeout(resolve, 120));
      return real.submitTx(tx);
    },
  };
  const both = await Promise.all([w.payments.submit(w.session, { id: q.value.id, witnessSetHex }), w.payments.submit(w.session, { id: q.value.id, witnessSetHex }), w.payments.submit(w.session, { id: q.value.id, witnessSetHex })]);
  assert.equal(handed, 1, "submitted once");
  assert.ok(both.every((r) => r.ok), both.map((r) => (r.ok ? "ok" : r.error.message)).join(" | "));
  assert.equal(new Set(both.map((r) => (r.ok ? r.value.txHash : ""))).size, 1, "the same transaction hash to each");
  // Afterwards, asking again (a retry after a lost answer) is the same answer still, and still nothing more is sent.
  const later = await w.payments.submit(w.session, { id: q.value.id, witnessSetHex });
  assert.deepEqual(later, both[0]);
  assert.equal(handed, 1);
});

test("a submit the network refuses leaves the payment open: it can be sent again, and is then sent once", async () => {
  const w = await world([50n * ADA]);
  const q = await w.quote(5n);
  assert.ok(q.ok);
  const { witnessSetHex } = w.signed(q.value.txHex);
  const real = w.chain.submitter!;
  let down = true;
  w.chain.submitter = { currentSlot: () => real.currentSlot(), submitTx: async (tx) => (down ? fail("PROVIDER_ERROR", "the node is away") : real.submitTx(tx)) };
  const refused = await w.payments.submit(w.session, { id: q.value.id, witnessSetHex });
  assert.equal(refused.ok, false);
  assert.equal((await w.payments.activity(w.session)).items.find((i) => i.id === q.value.id)?.status, "open");
  down = false;
  const sent = await w.payments.submit(w.session, { id: q.value.id, witnessSetHex });
  assert.ok(sent.ok, sent.ok ? "" : sent.error.message);
  // A submitter that throws does not leave the payment claimed either.
  const q2 = await w.quote(3n);
  assert.ok(q2.ok, q2.ok ? "" : q2.error.message);
  w.chain.submitter = { currentSlot: () => real.currentSlot(), submitTx: async () => { throw new Error("socket hang up"); } };
  await assert.rejects(w.payments.submit(w.session, { id: q2.value.id, witnessSetHex: w.signed(q2.value.txHex).witnessSetHex }));
  assert.equal((await w.payments.activity(w.session)).items.find((i) => i.id === q2.value.id)?.status, "open");
});
