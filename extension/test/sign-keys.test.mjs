// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which keys sign. A transaction's coins are looked up when it is signed, and
// each key is found by derivation: never from the list of addresses the wallet
// remembered a moment ago. The first test is the fault seen on a real node — a
// used wallet, an early address emptied, new tokens landing at a later one —
// and failed before signing was changed (see coinsSpent in lib/service.js).
// Then: other people's coins, a coin the network cannot say anything about,
// and coins that carry an inline datum.

import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeValue, readCbor } from '../lib/cip30.js';
import { ROLE, accountView, enterpriseAddress } from '../lib/xpub.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { blake2b224 } from '../vendor/keys/blake2b.js';
import { fakeProvider, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE, TOKEN } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const view0 = accountView(ACCOUNTS[0].accountPublicKeyHex);
const at = (role, index) => view0.base(0, role, index);

const coin = (n, address, assets, extra = {}) => ({ txHash: n.toString(16).padStart(2, '0').repeat(32), outputIndex: 0, address, assets, ...extra });
const ref = (u) => ({ txHash: u.txHash, outputIndex: u.outputIndex });

async function vector(provider) {
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  await h.ui('addAccount', { walletId });
  await h.ui('useAccount', { walletId, account: 0 });
  await h.approve('enable', { extensions: [{ cip: 104 }] });
  return Object.assign(h, { walletId });
}

/** The payment key hashes that signed. */
const signers = (witnessSetHex) => readCbor(fromHex(witnessSetHex)).value.map[0][1].map(([vkey]) => toHex(blake2b224(vkey))).sort();
const row = (view, label) => view.rows.find((r) => r.label === label)?.lines.map((l) => l.text);

test('a coin that has just arrived at an address the wallet has not looked at is signed for, inside the 30 seconds the address list is kept', async () => {
  // A used wallet as a real node's reader lists it: only addresses holding a coin now. Receive addresses 0 and 5 hold one;
  // 1 to 4 were used and emptied, so they look new. The server (which knows the history) hands out 7 next, not 1.
  const first = coin(0x11, A0.first, { lovelace: 12_500_000n });
  const fifth = coin(0x55, await at(ROLE.external, 5), { lovelace: 3_000_000n });
  const provider = fakeProvider({ addresses: [first.address, fifth.address], utxos: [first, fifth] });
  const h = await vector(provider);
  assert.equal((await h.page('getUtxos')).length, 2, 'the wallet has looked: its list of addresses is now kept for 30 seconds');

  // Tokens are minted to receive address 7. The wallet has never seen that address.
  const seventh = coin(0x77, await at(ROLE.external, 7), { lovelace: 2_000_000n, [TOKEN]: 1n });
  provider.addresses.push(seventh.address);
  provider.utxoList.push(seventh);
  h.advance(5_000);

  // The site builds a bid out of the new token and some ADA, and asks for a signature straight away.
  const bid = tx({ inputs: [ref(first), ref(seventh)], outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n, [TOKEN]: 1n } }, { address: A0.first, assets: { lovelace: 9_330_000n } }] });
  const a = await h.asking('signTx', bid.hex, true);
  assert.deepEqual(row(a.request.view, 'You pay'), ['₳5.17', '1 DRIP'], 'both coins are counted as yours');
  await h.ui('answer', { id: a.id, approve: true });
  assert.deepEqual(signers(await a.answer), [await view0.hashAt(ROLE.external, 0), await view0.hashAt(ROLE.external, 7)].sort(), 'the key of address 7 signs too');

  // And signing taught the wallet what is there: it does not answer from the old list afterwards.
  assert.equal((await h.page('getUtxos')).length, 3);
});

test('the key is found by derivation: a coin far along the change chain, at an address beyond where the wallet looks for coins', async () => {
  const far = coin(0x66, await at(ROLE.internal, 150), { lovelace: 8_000_000n });
  // The network can be asked for a coin by its reference, and nothing lists this address for the wallet.
  const provider = fakeProvider({ addresses: [A0.first], utxos: [], lookup: [far] });
  const h = await vector(provider);
  const spend = tx({ inputs: [ref(far)], outputs: [{ address: STRANGER, assets: { lovelace: 7_830_000n } }] });
  assert.deepEqual(signers(await h.approve('signTx', spend.hex)), [await view0.hashAt(ROLE.internal, 150)]);
  assert.ok(provider.calls.includes('outputs'), 'asked by reference');
});

test('somebody else\'s coin: left to them when the site asks for this wallet\'s signature only; refused in words when it asks for all', async () => {
  const mine = coin(0x11, A0.first, { lovelace: 12_500_000n });
  const theirs = coin(0x99, STRANGER, { lovelace: 30_000_000n });
  const provider = fakeProvider({ addresses: [A0.first], utxos: [mine], lookup: [theirs] });
  const h = await vector(provider);
  const shared = tx({ inputs: [ref(mine), ref(theirs)], outputs: [{ address: A0.first, assets: { lovelace: 42_330_000n } }] });
  await assert.rejects(h.page('signTx', shared.hex, false), { code: 1, info: 'this wallet does not hold every key this transaction needs' });
  assert.equal(h.opened.length, 1, 'refused before any window (the one window was for connecting)');

  const a = await h.asking('signTx', shared.hex, true);
  assert.deepEqual(row(a.request.view, 'Not only yours'), ['Other people\'s money is in this too.']);
  assert.deepEqual(row(a.request.view, 'You pay'), ['Nothing']);
  assert.deepEqual(row(a.request.view, 'You get'), ['₳29.83']);
  await h.ui('answer', { id: a.id, approve: true });
  assert.deepEqual(signers(await a.answer), [await view0.hashAt(ROLE.external, 0)]);
});

test('a transaction that spends nothing of this wallet\'s and names none of its keys is not signed', async () => {
  const theirs = coin(0x99, STRANGER, { lovelace: 30_000_000n });
  const h = await vector(fakeProvider({ addresses: [A0.first], utxos: [], lookup: [theirs] }));
  const foreign = tx({ inputs: [ref(theirs)], outputs: [{ address: A0.first, assets: { lovelace: 29_830_000n } }] });
  await assert.rejects(h.page('signTx', foreign.hex, true), { code: 1, info: 'the transaction names no signers and none of the coins it spends is this wallet\'s' });
});

test('a coin the network says nothing about: the wallet signs for what it found, and the window says it could not see everything', async () => {
  const mine = coin(0x11, A0.first, { lovelace: 12_500_000n });
  const h = await vector(fakeProvider({ addresses: [A0.first], utxos: [mine] }));
  const odd = tx({ inputs: [ref(mine), { txHash: 'ee'.repeat(32), outputIndex: 4 }], outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n } }] });
  const a = await h.asking('signTx', odd.hex, true);
  assert.equal(row(a.request.view, 'You pay'), undefined, 'no sum is claimed');
  assert.deepEqual(a.request.view.notes, ['This wallet could not look up every coin this spends, so it shows where the money goes, not what leaves you in all.', 'Other signatures may be added before this is sent.']);
  await h.ui('answer', { id: a.id, approve: true });
  assert.deepEqual(signers(await a.answer), [await view0.hashAt(ROLE.external, 0)]);
});

test('with the network down, a transaction that names its signers is still signed, and nothing is claimed about sums', async () => {
  const h = await vector(fakeProvider({ addresses: [A0.first], utxos: [] }));
  h.provider.down = true;
  h.advance(60_000);
  const named = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n } }], requiredSigners: [await view0.hashAt(ROLE.external, 0)] });
  const a = await h.asking('signTx', named.hex);
  assert.equal(row(a.request.view, 'You pay'), undefined);
  assert.deepEqual(row(a.request.view, 'To someone else')?.slice(1), ['₳5.00']);
  await h.ui('answer', { id: a.id, approve: true });
  assert.deepEqual(signers(await a.answer), [await view0.hashAt(ROLE.external, 0)]);
});

// --- coins that carry an inline datum ---------------------------------------------------------

/** What a contract marks a pay-out with: Plutus Data, here Constr 0 [bytes, 0] (an output reference). */
const MARK = `d8799f5820${'ab'.repeat(32)}00ff`;

test('a coin marked with an inline datum counts in the balance, is handed to a site whole, and is signed for like any other', async () => {
  const plain = coin(0x11, A0.first, { lovelace: 12_500_000n });
  const marked = coin(0x44, A0.external3, { lovelace: 40_000_000n, [TOKEN]: 2n }, { inlineDatum: MARK });
  const h = await vector(fakeProvider({ addresses: [A0.first, A0.external3], utxos: [plain, marked] }));
  const balance = decodeValue(await h.page('getBalance'));
  assert.equal(balance.lovelace, 52_500_000n);
  assert.equal(balance[TOKEN], 2n);

  const [, handed] = await h.page('getUtxos');
  const [input, output] = readCbor(fromHex(handed)).value;
  assert.equal(toHex(input[0]), marked.txHash);
  assert.deepEqual(output.map.map(([k]) => k), [0n, 1n, 2n], 'the map form of an output: address, value, datum');
  assert.equal(output.map[1][1][0], 40_000_000n);
  assert.equal(output.map[2][1][0], 1n, 'an inline datum');
  assert.equal(output.map[2][1][1].tag, 24);
  assert.equal(toHex(output.map[2][1][1].value), MARK);
  const [, first] = readCbor(fromHex((await h.page('getUtxos'))[0])).value;
  assert.ok(Array.isArray(first), 'a coin without one stays the plain [address, value]');
  assert.equal((await h.page('getUtxos', toHex(Uint8Array.of(0x1a, 0x02, 0x62, 0x5a, 0x00)))).length, 1, 'and it is chosen to cover an amount (₳40)');
  assert.equal((await h.page('getCollateral')).length, 1, 'collateral is plain ADA: the unmarked coin');

  // Sent onward in an ordinary payment: its key signs, nothing else is asked.
  const onward = tx({ inputs: [ref(marked)], outputs: [{ address: STRANGER, assets: { lovelace: 39_830_000n, [TOKEN]: 2n } }] });
  const a = await h.asking('signTx', onward.hex);
  assert.match(a.request.view.title, /^Pay ₳39\.83 and 2 /);
  assert.deepEqual(row(a.request.view, 'You pay')?.[0], '₳40.00');
  await h.ui('answer', { id: a.id, approve: true });
  assert.deepEqual(signers(await a.answer), [await view0.hashAt(ROLE.external, 3)]);
});

test('a marked coin on a one-time address the person was paid at is found and signed for with that account\'s key', async () => {
  const h0 = await vector(fakeProvider({ addresses: [A0.first], utxos: [] }));
  const next = (await h0.page('getAccountPubs')).find((a) => a.index === 2);
  const paidView = accountView(next.publicKeyHex);
  const paid = coin(0x33, enterpriseAddress(0, await paidView.hashAt(ROLE.external, 9)), { lovelace: 40_000_000n }, { inlineDatum: MARK });
  const h = await vector(fakeProvider({ addresses: [A0.first], utxos: [paid] }));
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 40_000_000n);
  const onward = tx({ inputs: [ref(paid)], outputs: [{ address: STRANGER, assets: { lovelace: 39_830_000n } }] });
  assert.deepEqual(signers(await h.approve('signTx', onward.hex)), [await paidView.hashAt(ROLE.external, 9)]);
});
