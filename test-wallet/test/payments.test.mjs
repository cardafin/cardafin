// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A payment from start to finish, with real keys: cardafin builds it, the
// test wallet shows it and signs it, the test network checks every
// signature and applies it. Then the recipient moves it out of the inbox —
// signed by the wallet with the inbox account's keys.

import assert from 'node:assert/strict';
import test from 'node:test';

import { seededTestnet, testWalletAccount } from '../../src/adapters/testnet/scenario.ts';
import { TEST_WALLETS as PUBLIC_WALLETS } from '../../src/adapters/testnet/test-wallets.ts';
import { SqliteDatabase } from '../../src/adapters/sqlite/database.ts';
import { ok } from '../../src/core/result.ts';
import { migrate } from '../../src/services/migrations.ts';
import { ACCOUNTS_MIGRATIONS } from '../../src/capabilities/accounts/migrations.ts';
import { PaymentsService } from '../../src/capabilities/accounts/payments.ts';
import { SqlPaymentStore } from '../../src/capabilities/accounts/payments-store.ts';
import { AccountsService } from '../../src/capabilities/accounts/service.ts';
import { SqlWalletStore } from '../../src/capabilities/accounts/store.ts';
import { DRIP } from '../../src/adapters/testnet/scenario.ts';
import { createWalletService } from '../lib/service.js';

const ORIGIN = 'http://localhost:8787';
const stake = (w, a = 0) => testWalletAccount(w, a).rewardAddress;
const keyOf = (w, a) => PUBLIC_WALLETS.find((x) => x.id === w).accounts[a].accountPublicKeyHex;

async function setup() {
  const db = new SqliteDatabase(':memory:');
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const people = [
    { id: 'acct_alice', username: 'alice_k', email: 'alice@example.com', wallet: 'alice' },
    { id: 'acct_bob', username: 'bob', email: 'bob@example.com', wallet: 'bob' },
  ];
  const accounts = new Map(people.map((p) => [p.id, { accountId: p.id, createdAt: 0, credentials: [{ ref: { kind: 'email', email: p.email }, linkedAt: 0 }, { ref: { kind: 'wallet', rewardAddress: stake(p.wallet) }, linkedAt: 1, label: 'Cardafin Web Wallet' }] }]));
  const links = {
    get: async (id) => accounts.get(id),
    findByCredential: async (ref) => [...accounts.values()].find((a) => a.credentials.some((c) => JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(null), link: async () => ok(null), unlink: async () => ok(null), touch: async () => {},
  };
  const person = (p) => p && { accountId: p.id, username: p.username, displayName: null };
  const directory = {
    get: async (id) => person(people.find((p) => p.id === id)),
    byUsername: async (u) => person(people.find((p) => p.username === u)),
    searchUsernames: async () => [],
  };
  const mail = [];
  const clock = { now: () => Date.now() };
  const store = new SqlPaymentStore(db);
  const chain = { accounts: net, stake: net, assets: net, delegator: net, submitter: net };
  const acc = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: 'Preview', clock, payments: store });
  const pay = new PaymentsService({ payments: store, accounts: acc, links, people: directory, chain, mailer: { send: async (e) => { mail.push(e); } }, network: 'Preview', clock });
  const session = (id) => ({ id: `s-${id}`, accountId: id, client: 'web', credential: { kind: 'email', email: 'x' }, issuedAt: 0, expiresAt: 1e15 });
  for (const [id, w, idx] of [['acct_alice', 'alice', [0, 1]], ['acct_bob', 'bob', [0, 1]]]) {
    const r = await acc.connect(session(id), { rewardAddress: stake(w), accounts: idx.map((i) => ({ index: i, publicKeyHex: keyOf(w, i) })), walletName: w });
    assert.ok(r.ok, r.ok ? '' : r.error.message);
  }

  let data = {};
  const asked = [];
  const wallet = createWalletService({
    storage: { async get() { return structuredClone(data); }, async set(p) { data = { ...data, ...structuredClone(p) }; } },
    askUser: async (request) => { asked.push(request); return true; },
  });
  await wallet.wallet('loadTestWallets');
  await wallet.page(ORIGIN, 'enable');
  return { net, store, pay, acc, session, mail, wallet, asked };
}

test('Alice pays @bob ada and a token; her wallet signs; the network accepts; Bob gets it at a one-time address and an email', async () => {
  const { net, store, pay, session, mail, wallet, asked } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '25000000', [DRIP.unit]: '100000000' }, note: 'thanks for dinner' });
  assert.ok(q.ok && q.value.status === 'open', q.ok ? '' : q.error.message);
  await wallet.wallet('selectWallet', ['alice']);
  const witnessSetHex = await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]);
  const shown = asked.at(-1);
  assert.equal(shown.kind, 'sign-tx');
  assert.equal(shown.outputs[0].yours, false);
  assert.deepEqual(shown.outputs[0].tokens.map((t) => [t.name, t.quantity]), [['DRIP', '100000000']]);
  assert.ok(shown.outputs.slice(1).every((o) => o.yours), 'the rest is change, back to Alice');

  const done = await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex });
  assert.ok(done.ok, done.ok ? '' : done.error.message);
  const to = (await store.get(q.value.id)).toAddress;
  assert.equal(to, testWalletAccount('bob', 1).address('enterprise', 'external', 0).address, "Bob's inbox, account 1, #0");
  const there = (await net.getUtxosBatch([to])).get(to);
  assert.equal(there[0].assets.lovelace, 25_000_000n);
  assert.equal(there[0].assets[DRIP.unit], 100_000_000n);
  assert.match(mail.find((m) => m.to === 'bob@example.com')?.text ?? '', /@alice_k sent you ₳25\.00 \+ 100 DRIP[\s\S]*thanks for dinner/);
  const bobSees = (await pay.activity(session('acct_bob'))).items[0];
  assert.deepEqual([bobSees.direction, bobSees.counterpart, bobSees.status, bobSees.note], ['received', '@alice_k', 'paid', 'thanks for dinner']);
  // Submitting it again (a double click, a retry after a lost answer) sends nothing more: the same answer, the same single payment.
  const again = await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex });
  assert.deepEqual(again, done, 'paid once');
  assert.equal((await net.getUtxosBatch([to])).get(to).length, 1, 'one coin arrived, not two');
  assert.equal(mail.filter((m) => m.to === 'bob@example.com').length, 1, 'and Bob was told once');
});

test("Bob moves his inbox to his account: his wallet signs with the inbox account's keys", async () => {
  const { net, pay, acc, session, wallet } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '30000000' } });
  await wallet.wallet('selectWallet', ['alice']);
  assert.ok((await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) })).ok);

  const move = await pay.move(session('acct_bob'), { from: stake('bob', 1), to: stake('bob', 0) });
  assert.ok(move.ok, move.ok ? '' : move.error.message);
  await wallet.wallet('selectWallet', ['bob']);
  const signed = await wallet.page(ORIGIN, 'signTx', [move.value.txHex, false]);
  const moved = await pay.submit(session('acct_bob'), { id: move.value.id, witnessSetHex: signed });
  assert.ok(moved.ok, moved.ok ? '' : moved.error.message);
  const landed = (await net.getUtxosBatch([move.value.summary.toAddress])).get(move.value.summary.toAddress);
  assert.equal(landed[0].assets.lovelace, 30_000_000n - BigInt(move.value.summary.fee));
  const inbox = await acc.spendable('acct_bob', stake('bob', 1));
  assert.equal(inbox.value.utxos.length, 0, 'the inbox is empty');
});

test('a signature that is not for this payment is refused before it is sent anywhere, and the payment stays open', async () => {
  const { pay, session, wallet } = await setup();
  // Two payments open at once: one to an address, one to Bob. (Two to Bob would be one: the second replaces the first.)
  const a = await pay.quote(session('acct_alice'), { to: { address: testWalletAccount('carol', 0).address('base', 'external', 0).address }, amounts: { lovelace: '5000000' } });
  const b = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { lovelace: '6000000' } });
  await wallet.wallet('selectWallet', ['alice']);
  const forB = await wallet.page(ORIGIN, 'signTx', [b.value.txHex, false]);
  const wrong = await pay.submit(session('acct_alice'), { id: a.value.id, witnessSetHex: forB });
  // The server checks each signature against the body it built itself: it is not left to the network to notice.
  assert.equal(wrong.ok ? '' : wrong.error.code, 'INVALID_SIGNATURE');
  assert.match(wrong.ok ? '' : wrong.error.message, /The wallet signed something other than this payment, so nothing was sent/);
  assert.ok((await pay.submit(session('acct_alice'), { id: b.value.id, witnessSetHex: forB })).ok);
});

// A token paid to a username lies in a side account with only the little ADA that came with it.
// Sending it on used to fail, or need ADA moved in first.
test('a token paid to @bob is sent on in one signing: the side account gives the token, his main account the ADA, and the change goes back there', async () => {
  const { net, store, pay, acc, session, wallet } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { [DRIP.unit]: '100000000' } });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  await wallet.wallet('selectWallet', ['alice']);
  assert.ok((await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) })).ok);
  const landed = (await store.get(q.value.id)).toAddress;
  const side = (await net.getUtxosBatch([landed])).get(landed)[0];
  assert.ok(side.assets.lovelace < 1_500_000n, `the side account holds only what travelled with the token: ${side.assets.lovelace}`);

  // Part of it, asked of the side account alone: the rest of the token goes back to the side account.
  const carol = testWalletAccount('carol', 0).address('base', 'external', 0).address;
  const main = async () => (await acc.spendable('acct_bob', stake('bob', 0))).value.utxos.reduce((n, u) => n + u.assets.lovelace, 0n);
  const mainBefore = await main();
  const part = await pay.quote(session('acct_bob'), { to: { address: carol }, amounts: { [DRIP.unit]: '40000000' }, payFrom: [stake('bob', 1)] });
  assert.ok(part.ok, part.ok ? '' : part.error.message);
  assert.deepEqual(part.value.summary.from.map((f) => f.accountIndex).sort(), [0, 1], 'both accounts are named');
  assert.equal(part.value.summary.from.find((f) => f.accountIndex === 1).leaves[DRIP.unit], '40000000');
  const left = part.value.summary.from.reduce((n, f) => n + BigInt(f.leaves.lovelace ?? 0), 0n);
  assert.equal(left, BigInt(part.value.summary.sends.lovelace) + BigInt(part.value.summary.fee), 'what leaves him is what travels with the token, and the fee');
  await wallet.wallet('selectWallet', ['bob']);
  const signed = await wallet.page(ORIGIN, 'signTx', [part.value.txHex, false]);
  const sent = await pay.submit(session('acct_bob'), { id: part.value.id, witnessSetHex: signed });
  assert.ok(sent.ok, sent.ok ? '' : sent.error.message);
  const got = (await net.getUtxosBatch([carol])).get(carol).find((u) => u.assets[DRIP.unit] === 40_000_000n);
  assert.ok(got, 'Carol has the 40 DRIP');
  const sideNow = (await acc.spendable('acct_bob', stake('bob', 1))).value.utxos;
  assert.equal(sideNow.reduce((n, u) => n + (u.assets[DRIP.unit] ?? 0n), 0n), 60_000_000n, 'the 60 DRIP not sent are still in the side account');
  assert.ok((await main()) < mainBefore, 'the ADA came out of the main account');

  // All that is left, in one more signing: nothing stays in the side account.
  const rest = await pay.quote(session('acct_bob'), { to: { address: carol }, amounts: { [DRIP.unit]: '60000000' }, payFrom: [stake('bob', 1)] });
  assert.ok(rest.ok, rest.ok ? '' : rest.error.message);
  const done = await pay.submit(session('acct_bob'), { id: rest.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [rest.value.txHex, false]) });
  assert.ok(done.ok, done.ok ? '' : done.error.message);
  assert.equal((await acc.spendable('acct_bob', stake('bob', 1))).value.utxos.length, 0, 'the side account is empty');
});

// The main account's ADA all lies in coins that hold tokens too (here: the very token that is sent). Only coins of ADA
// alone used to be lent, so the token in the side account could not be sent on.
test("a token paid to @bob is sent on when his main account's ADA all lies beside tokens: a coin of it is lent, and its own tokens go straight back to it", async () => {
  const { net, store, pay, acc, session, wallet } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { [DRIP.unit]: '100000000' } });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  await wallet.wallet('selectWallet', ['alice']);
  assert.ok((await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) })).ok);
  assert.ok((await store.get(q.value.id)).inboxRewardAddress, 'it landed in the side account');

  // Bob's main account: its one coin of ADA alone goes, and a coin of ₳30 with 7 DRIP in it comes.
  const coins = async (account) => (await acc.spendable('acct_bob', stake('bob', account))).value.utxos;
  for (const u of await coins(0)) if (Object.keys(u.assets).length === 1) net.empty(u.address);
  const mixedAt = testWalletAccount('bob', 0).address('base', 'internal', 2).address;
  net.fund(mixedAt, { lovelace: 30_000_000n, [DRIP.unit]: 7_000_000n });
  assert.ok((await coins(0)).every((u) => Object.keys(u.assets).length > 1), 'the main account has no coin of ADA alone');
  const totals = async (account) => {
    const out = {};
    for (const u of await coins(account)) for (const [unit, n] of Object.entries(u.assets)) out[unit] = (out[unit] ?? 0n) + n;
    return out;
  };
  const before = await totals(0);
  const sideBefore = await totals(1);

  const carol = testWalletAccount('carol', 0).address('base', 'external', 0).address;
  const part = await pay.quote(session('acct_bob'), { to: { address: carol }, amounts: { [DRIP.unit]: '40000000' }, payFrom: [stake('bob', 1)] });
  assert.ok(part.ok, part.ok ? '' : part.error.message);
  assert.deepEqual(part.value.summary.from.map((f) => f.accountIndex).sort(), [0, 1], 'both accounts are named');
  assert.equal(part.value.summary.from.find((f) => f.accountIndex === 1).leaves[DRIP.unit], '40000000', 'the DRIP sent is the side account\'s');
  assert.equal(part.value.summary.from.find((f) => f.accountIndex === 0).leaves[DRIP.unit], undefined, 'no DRIP leaves the main account');
  await wallet.wallet('selectWallet', ['bob']);
  const sent = await pay.submit(session('acct_bob'), { id: part.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [part.value.txHex, false]) });
  assert.ok(sent.ok, sent.ok ? '' : sent.error.message);
  assert.ok((await net.getUtxosBatch([carol])).get(carol).find((u) => u.assets[DRIP.unit] === 40_000_000n), 'Carol has the 40 DRIP');
  assert.equal((await totals(1))[DRIP.unit], 60_000_000n, 'the 60 DRIP not sent are still in the side account');
  const after = await totals(0);
  assert.deepEqual(Object.fromEntries(Object.entries(after).filter(([unit]) => unit !== 'lovelace')), Object.fromEntries(Object.entries(before).filter(([unit]) => unit !== 'lovelace')), "every token of the main account is still its own, its 7 DRIP too");
  const paid = before.lovelace - after.lovelace;
  // Some of what the main account paid lies in the side account now, beside the 60 DRIP that stayed: that did not leave him.
  const sideGained = (await totals(1)).lovelace - sideBefore.lovelace;
  assert.equal(paid - sideGained, BigInt(part.value.summary.sends.lovelace) + BigInt(part.value.summary.fee), 'what left him in all is what travels with the token, and the fee');
  assert.equal(part.value.summary.from.reduce((n, f) => n + BigInt(f.leaves.lovelace ?? 0), 0n), paid - sideGained, 'and the receipt says the same');
});

// The same, with nothing to lend but coins of ₳1.5 with an NFT in each: several are lent together, and their NFTs go back in one output.
test('several small coins with tokens are lent together when one is not enough', async () => {
  const { net, store, pay, acc, session, wallet } = await setup();
  const q = await pay.quote(session('acct_alice'), { to: { username: 'bob' }, amounts: { [DRIP.unit]: '100000000' } });
  await wallet.wallet('selectWallet', ['alice']);
  assert.ok((await pay.submit(session('acct_alice'), { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) })).ok);
  const coins = async (account) => (await acc.spendable('acct_bob', stake('bob', account))).value.utxos;
  for (const u of await coins(0)) if (Object.keys(u.assets).length === 1) net.empty(u.address);
  const tokensOf = async (account) => {
    const out = {};
    for (const u of await coins(account)) for (const [unit, n] of Object.entries(u.assets)) if (unit !== 'lovelace') out[unit] = (out[unit] ?? 0n) + n;
    return out;
  };
  const before = await tokensOf(0);
  const carol = testWalletAccount('carol', 0).address('base', 'external', 0).address;
  const all = await pay.quote(session('acct_bob'), { to: { address: carol }, amounts: { [DRIP.unit]: '100000000' }, payFrom: [stake('bob', 1)] });
  assert.ok(all.ok, all.ok ? '' : all.error.message);
  await wallet.wallet('selectWallet', ['bob']);
  const sent = await pay.submit(session('acct_bob'), { id: all.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [all.value.txHex, false]) });
  assert.ok(sent.ok, sent.ok ? '' : sent.error.message);
  assert.deepEqual(await tokensOf(0), before, 'every NFT of the main account is still its own');
  assert.equal((await coins(1)).length, 0, 'the side account is empty');
  void store;
});
