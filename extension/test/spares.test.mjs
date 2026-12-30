// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's "next account" (the one after the last in use) may have been
// used on the network before: by another wallet with the same phrase, or as
// the paid-into account of an earlier cardafin profile. A site given the
// account keys has payments land in an account NOTHING has used, so the
// wallet looks on until it finds one, shares the used ones on the way as the
// person's own, and signs for all of them. It never stops signing for an
// account it has shared.

import assert from 'node:assert/strict';
import test from 'node:test';

import { SPARE_LIMIT, accountRecord, identifySecret, walletFrom } from '../lib/wallets.js';
import { ROLE, accountView, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { toHex } from '../vendor/keys/bytes.js';
import { PASSWORD, fakeProvider, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const hexOf = (address) => toHex(addressBytes(address));

/** The public records of accounts 0…24 of the "abandon … art" phrase. */
const { payload } = await walletFrom(await identifySecret(PHRASE), { name: 'v' });
const RECORDS = [];
for (let i = 0; i < 25; i += 1) RECORDS.push(await accountRecord(payload, i));
const reward = (i) => rewardAddress(0, RECORDS[i].stakeKeyHashHex);
const base = (i, role = ROLE.external, index = 0) => accountView(RECORDS[i].xpubHex).base(0, role, index);
const slot = async (i, index) => enterpriseAddress(0, await accountView(RECORDS[i].xpubHex).hashAt(ROLE.external, index));

/**
 * A wallet with account 0 in use, connected with its keys shared. `seen`: account index -> the addresses the
 * network lists for its stake key. `history`: addresses something happened at (for a network that keeps that).
 */
async function wallet({ seen = {}, utxos = [], history } = {}) {
  const provider = fakeProvider({ utxos });
  provider.seen = { 0: [A0.first], ...seen };
  provider.accountAddresses = async (stake) => {
    provider.calls.push('accountAddresses');
    if (provider.down) throw Object.assign(new Error('could not reach the network'), { code: 'NETWORK' });
    const i = RECORDS.findIndex((_, n) => reward(n) === stake);
    return provider.seen[i] ?? [];
  };
  if (history) {
    provider.history = history;
    provider.txs = async (addresses) => (addresses.some((a) => provider.history.includes(a)) ? [{ hash: 'dd'.repeat(32) }] : []);
  }
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  const a = await h.asking('enable', { extensions: [{ cip: 104 }] });
  await h.ui('answer', { id: a.id, approve: true, shareKeys: true });
  await a.answer;
  return Object.assign(h, { walletId });
}
const stored = async (h) => (await h.stored()).wallets.find((w) => w.id === h.walletId);

test('a next account nothing has used: shared as before, and nothing more is derived', async () => {
  const h = await wallet();
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => [a.index, a.rewardAddress]), [[0, A0.reward], [1, null]]);
  assert.deepEqual(await h.page('getRewardAddresses'), [A0.rewardHex, hexOf(reward(1))]);
  assert.equal((await stored(h)).more, undefined);
});

test('a next account that was used before: it is shared as the person\'s own, and the first unused account after it is the next one', async () => {
  const h = await wallet({ seen: { 1: [await base(1)] } });
  const pubs = await h.page('getAccountPubs');
  assert.deepEqual(pubs.map((a) => [a.index, a.rewardAddress]), [[0, A0.reward], [1, reward(1)], [2, null]], 'the used one with its stake address, then the unused one');
  assert.deepEqual(pubs.map((a) => a.publicKeyHex), [RECORDS[0].xpubHex, RECORDS[1].xpubHex, RECORDS[2].xpubHex]);
  assert.deepEqual(await h.page('getRewardAddresses'), [A0.rewardHex, hexOf(reward(1)), hexOf(reward(2))], 'the wallet signs for all three');
  const record = await stored(h);
  assert.deepEqual([record.next.index, record.more.map((a) => a.index)], [1, [2]], 'kept: the wallet does not have to ask the network again to sign');
  assert.deepEqual(record.accounts.map((a) => a.index), [0], 'the accounts the person put in use are as they were');
});

test('the window that asks for the keys says which accounts were used before and which is the next', async () => {
  const provider = fakeProvider();
  provider.accountAddresses = async (stake) => (stake === reward(1) ? [await base(1)] : stake === reward(0) ? [A0.first] : []);
  const h = await harness({ provider });
  await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  // Connected without the keys; they are asked for afterwards, in a window of their own.
  const c = await h.asking('enable');
  await h.ui('answer', { id: c.id, approve: true });
  await c.answer;
  const a = await h.asking('getAccountPubs');
  const lines = a.request.view.rows.find((r) => r.label === 'Accounts').lines.map((l) => l.text);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /^\/0 {2}stake_test1[^ ]*$/, 'an account in use: nothing said of it');
  assert.match(lines[1], /^\/1 {2}stake_test1.*used before$/);
  assert.equal(lines[2], '/2  the next account, not used yet');
  await h.ui('answer', { id: a.id, approve: true });
  assert.equal((await a.answer).length, 3);
});

test('several used in a row are all passed; one used only at its one-time addresses counts as used', async () => {
  // /1 by its stake key, /2 by a coin at a one-time address of it (no stake key there), /3 by its stake key.
  const paid = { txHash: 'aa'.repeat(32), outputIndex: 0, address: await slot(2, 7), assets: { lovelace: 5_000_000n } };
  const h = await wallet({ seen: { 1: [await base(1)], 3: [await base(3, ROLE.internal, 2)] }, utxos: [paid] });
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => [a.index, a.rewardAddress === null]), [[0, false], [1, false], [2, false], [3, false], [4, true]]);

  // A network that keeps what happened: an account whose one-time address was paid and emptied was used.
  const emptied = await wallet({ history: [await slot(1, 0)] });
  assert.deepEqual((await emptied.page('getAccountPubs')).map((a) => a.index), [0, 1, 2]);
  // And one that was never touched is not, though the network keeps history.
  const fresh = await wallet({ history: [] });
  assert.deepEqual((await fresh.page('getAccountPubs')).map((a) => a.index), [0, 1]);
});

test('it does not look for ever: at most twenty accounts past the ones in use', async () => {
  const seen = {};
  for (let i = 1; i < 25; i += 1) seen[i] = [await base(i)];
  const h = await wallet({ seen });
  const pubs = await h.page('getAccountPubs');
  assert.equal(SPARE_LIMIT, 20);
  assert.deepEqual(pubs.map((a) => a.index), Array.from({ length: 21 }, (_, i) => i), 'account 0 and twenty after it');
});

test('the wallet signs for a coin of an account past the next one, and the window says what it knows of that account', async () => {
  // /1 was used elsewhere; the site has payments land in /2. A coin paid to a one-time address of /2, and one of /1's own.
  const paid = { txHash: 'ab'.repeat(32), outputIndex: 0, address: await slot(2, 0), assets: { lovelace: 9_000_000n } };
  const old = { txHash: 'ac'.repeat(32), outputIndex: 1, address: await base(1), assets: { lovelace: 30_000_000n } };
  const h = await wallet({ seen: { 1: [old.address] }, utxos: [paid, old] });
  await h.page('getAccountPubs');
  const spend = tx({ inputs: [{ txHash: paid.txHash, outputIndex: 0 }, { txHash: old.txHash, outputIndex: 1 }], outputs: [{ address: STRANGER, assets: { lovelace: 38_000_000n } }] });
  const a = await h.asking('signTx', spend.hex);
  assert.deepEqual(a.request.view.rows.find((r) => r.label === 'Signs with').lines.map((l) => l.text), ['Vector /1 (used before), Vector /2 (where you were paid)']);
  await h.ui('answer', { id: a.id, approve: true });
  assert.match(await a.answer, /^a100/);
});

test('a wallet that has not looked yet looks when it is asked to sign: a coin in an account past the next one is still signed for', async () => {
  // A new install of the wallet, connected with the keys at a time when the network could not be asked.
  const paid = { txHash: 'ad'.repeat(32), outputIndex: 0, address: await slot(2, 3), assets: { lovelace: 9_000_000n } };
  const h = await wallet({ seen: { 1: [await base(1)] }, utxos: [paid] });
  assert.equal((await stored(h)).more, undefined, 'connecting alone derives nothing');
  const spend = tx({ inputs: [{ txHash: paid.txHash, outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 8_800_000n } }] });
  assert.match(await h.approve('signTx', spend.hex), /^a100/);
  assert.deepEqual((await stored(h)).more.map((a) => a.index), [2, 3], 'account 2 holds the coin, so it was used too: 3 is the next');
});

test('what the wallet has shared it keeps: the network saying otherwise later, or not answering, changes nothing', async () => {
  const h = await wallet({ seen: { 1: [await base(1)] } });
  assert.equal((await h.page('getAccountPubs')).length, 3);
  h.provider.seen = { 0: [A0.first] };
  h.advance(120_000);
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1, 2], 'account 1 looks unused now: it is shared all the same');
  h.provider.down = true;
  h.advance(120_000);
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1, 2]);
  assert.equal((await h.page('getRewardAddresses')).length, 3);
});

test('when the network cannot be asked, or the wallet is locked, it shares what it knows and nothing fails', async () => {
  const h = await wallet({ seen: { 1: [await base(1)] } });
  h.provider.down = true;
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1], 'not looked: the next account as it is');
  h.provider.down = false;
  h.advance(60_000);
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1, 2], 'asked again later, it looks');

  // With a password: deriving a new account needs the secret, so it happens while unlocked, and what was found stays.
  const locked = await wallet({ seen: { 1: [await base(1)], 2: [await base(2)] } });
  assert.deepEqual((await locked.page('getAccountPubs')).map((a) => a.index), [0, 1, 2, 3]);
  await locked.ui('lock');
  await assert.rejects(locked.page('getAccountPubs'), /locked/);
  await locked.ui('unlock', { password: PASSWORD });
  assert.deepEqual((await locked.page('getAccountPubs')).map((a) => a.index), [0, 1, 2, 3]);
});

test('"+ Account" takes the next one, and the ones found after it move up', async () => {
  const h = await wallet({ seen: { 1: [await base(1)], 2: [await base(2)] } });
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1, 2, 3]);
  await h.ui('addAccount', { walletId: h.walletId });
  let record = await stored(h);
  assert.deepEqual([record.accounts.map((a) => a.index), record.next.index, (record.more ?? []).map((a) => a.index)], [[0, 1], 2, [3]]);
  assert.equal(record.next.xpubHex, RECORDS[2].xpubHex);
  await h.ui('addAccount', { walletId: h.walletId });
  await h.ui('addAccount', { walletId: h.walletId });
  record = await stored(h);
  assert.deepEqual([record.accounts.map((a) => a.index), record.next.index, record.more], [[0, 1, 2, 3], 4, undefined]);
  assert.equal(record.next.xpubHex, RECORDS[4].xpubHex, 'and past what was found, the next is derived as ever');
});

test('what was paid is counted with the first account, wherever past the ones in use it lies; an account another wallet used is not "paid"', async () => {
  const inFirst = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 12_000_000n } };
  const old = { txHash: 'ac'.repeat(32), outputIndex: 1, address: await base(1), assets: { lovelace: 30_000_000n } };
  const paid = { txHash: 'ab'.repeat(32), outputIndex: 0, address: await slot(2, 0), assets: { lovelace: 9_000_000n } };
  const h = await wallet({ seen: { 1: [old.address] }, utxos: [inFirst, old, paid] });
  await h.page('getAccountPubs');
  h.advance(60_000);
  assert.equal((await h.page('getUtxos')).length, 2, 'its own coin and the one it was paid; the ₳30 of the account used elsewhere are that account\'s');
  assert.deepEqual(await h.ui('paid', { walletId: h.walletId }), { account: 2, lovelace: '9000000', tokens: 0, known: true });
  // It is signed for all the same.
  const spend = tx({ inputs: [{ txHash: old.txHash, outputIndex: 1 }], outputs: [{ address: STRANGER, assets: { lovelace: 29_000_000n } }] });
  assert.match(await h.approve('signTx', spend.hex), /^a100/);
});

test('the window says "where you were paid" of an account whose one-time addresses were used, whatever coin it signs for now', async () => {
  // A returning person: paid into /1 before, spent some, and the change lies at an ordinary address of /1.
  const change = { txHash: 'ae'.repeat(32), outputIndex: 1, address: await base(1, ROLE.internal, 0), assets: { lovelace: 20_000_000n } };
  const h = await wallet({ seen: { 1: [change.address] }, utxos: [change], history: [await slot(1, 0)] });
  assert.deepEqual((await h.page('getAccountPubs')).map((a) => a.index), [0, 1, 2]);
  assert.equal((await stored(h)).next.found, 'paid');
  const spend = tx({ inputs: [{ txHash: change.txHash, outputIndex: 1 }], outputs: [{ address: STRANGER, assets: { lovelace: 19_000_000n } }] });
  const a = await h.asking('signTx', spend.hex);
  assert.deepEqual(a.request.view.rows.find((r) => r.label === 'Signs with').lines.map((l) => l.text), ['Vector /1 (where you were paid)']);
  await h.ui('answer', { id: a.id, approve: true });
  await a.answer;
});
