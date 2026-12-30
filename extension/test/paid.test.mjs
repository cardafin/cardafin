// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Money the person was paid by username lands on one-time addresses of the
// wallet's next account (the one a site given the account keys is told of).
// The wallet must sign for it, list it among the accounts it signs for, and
// count it, without the person adding that account by hand.

import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeValue } from '../lib/cip30.js';
import { identifySecret, walletFrom } from '../lib/wallets.js';
import { ROLE, accountView, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { SITE, fakeProvider, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const A1 = ACCOUNTS[1].networks[0];

/** The next account (index 2) of the "abandon … art" wallet with two accounts in use. */
const { record } = await walletFrom(await identifySecret(PHRASE), { name: 'v', accountsInUse: 2 });
const NEXT = record.next;
const nextReward = rewardAddress(0, NEXT.stakeKeyHashHex);
const slot = async (i) => enterpriseAddress(0, await accountView(NEXT.xpubHex).hashAt(ROLE.external, i));
const hexOf = (address) => toHex(addressBytes(address));

const OWN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 12_500_000n } };
const paidAt = async (i, lovelace = 40_000_000n) => ({ txHash: 'aa'.repeat(31) + String(i).padStart(2, '0'), outputIndex: 0, address: await slot(i), assets: { lovelace } });

async function connected({ keys = true, utxos } = {}) {
  const provider = fakeProvider({ addresses: [A0.first], utxos });
  // The fake answers "which addresses carry this stake key" with one list whatever the key: here it tells the keys apart.
  provider.ofNext = [];
  provider.accountAddresses = async (stake) => {
    if (provider.down) throw Object.assign(new Error('could not reach the network'), { code: 'NETWORK' });
    return stake === nextReward ? provider.ofNext : provider.addresses;
  };
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  await h.ui('addAccount', { walletId });
  await h.ui('useAccount', { walletId, account: 0 });
  const a = await h.asking('enable', keys ? { extensions: [{ cip: 104 }] } : undefined);
  await h.ui('answer', { id: a.id, approve: true, shareKeys: keys });
  await a.answer;
  return Object.assign(h, { walletId });
}

test('a site given the account keys is told the wallet signs for the next account too; a site without them is not', async () => {
  const withKeys = await connected({ utxos: [OWN] });
  assert.deepEqual(await withKeys.page('getRewardAddresses'), [A0.rewardHex, A1.rewardHex, hexOf(nextReward)], 'the account in use, the others, then the next one');
  await withKeys.ui('setSiteAccess', { origin: SITE, walletId: withKeys.walletId, account: 1 });
  assert.deepEqual(await withKeys.page('getRewardAddresses'), [A1.rewardHex, A0.rewardHex, hexOf(nextReward)]);

  const plain = await connected({ keys: false, utxos: [OWN] });
  assert.deepEqual(await plain.page('getRewardAddresses'), [A0.rewardHex], 'it has ONE account: it never learned of the wallet\'s other account, nor of the next one');
});

test('what was paid counts: in the balance and the coins of the first account, once, and in the wallet\'s own figure', async () => {
  const h = await connected({ utxos: [OWN, await paidAt(3), await paidAt(99, 2_000_000n)] });
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 54_500_000n, '12.5 of its own, 40 and 2 it was paid');
  assert.equal((await h.page('getUtxos')).length, 3);
  assert.deepEqual(await h.ui('paid', { walletId: h.walletId }), { account: 2, lovelace: '42000000', tokens: 0, known: true });

  await h.ui('setSiteAccess', { origin: SITE, walletId: h.walletId, account: 1 });
  assert.equal((await h.page('getUtxos')).length, 0, 'the second account does not count it again');
  await h.ui('setSiteAccess', { origin: SITE, walletId: h.walletId, account: 0 });

  const none = await connected({ utxos: [OWN] });
  assert.deepEqual(await none.ui('paid', { walletId: none.walletId }), { account: 2, lovelace: '0', tokens: 0, known: true });
});

test('change from spending some of it stays counted: it sits on an ordinary address of that same account, found by its stake key', async () => {
  const change = await accountView(NEXT.xpubHex).base(0, ROLE.internal, 0);
  const h = await connected({ utxos: [OWN, await paidAt(1, 5_000_000n), { txHash: 'cc'.repeat(32), outputIndex: 1, address: change, assets: { lovelace: 49_000_000n } }] });
  h.provider.ofNext = [change];
  h.advance(60_000);
  assert.deepEqual(await h.ui('paid', { walletId: h.walletId }), { account: 2, lovelace: '54000000', tokens: 0, known: true });
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 66_500_000n);
});

test('when the network cannot be asked, the wallet says it does not know rather than zero', async () => {
  const h = await connected({ utxos: [OWN] });
  h.provider.down = true;
  h.advance(60_000);
  assert.equal((await h.ui('paid', { walletId: h.walletId })).known, false);
});

test('signTx: a payment out of what was paid is signed with the next account\'s key, and the window says which account signs', async () => {
  const paid = await paidAt(3);
  const h = await connected({ utxos: [OWN, paid] });
  const keyHash = await accountView(NEXT.xpubHex).hashAt(ROLE.external, 3);

  // As cardafin builds it: the payment key hash of the coin is a required signer.
  const named = tx({ inputs: [{ txHash: paid.txHash, outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 39_000_000n } }], requiredSigners: [keyHash] });
  const a = await h.asking('signTx', named.hex, true);
  assert.deepEqual(a.request.view.rows.find((r) => r.label === 'Signs with').lines.map((l) => l.text), ['Vector /2 (where you were paid)']);
  await h.ui('answer', { id: a.id, approve: true });
  assert.match(await a.answer, /^a100/);

  // As any other site builds it: no signers named; the wallet finds the coin among its own.
  const bare = tx({ inputs: [{ txHash: paid.txHash, outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 39_000_000n } }] });
  assert.match(await h.approve('signTx', bare.hex), /^a100/);
  assert.equal(fromHex(named.hash).length, 32);
});

test('once the person adds that account themselves, it is an account like any other', async () => {
  const h = await connected({ utxos: [OWN, await paidAt(0)] });
  await h.ui('addAccount', { walletId: h.walletId });
  const list = await h.page('getRewardAddresses');
  assert.equal(list[0], A0.rewardHex, 'the site keeps the account it was given');
  assert.equal(list[2], hexOf(nextReward), 'the added account is one of the wallet\'s accounts now');
  assert.equal(list.length, 4, 'and the account after it is the next one');
  const paid = tx({ inputs: [{ txHash: 'aa'.repeat(31) + '00', outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [await accountView(NEXT.xpubHex).hashAt(ROLE.external, 0)] });
  const a = await h.asking('signTx', paid.hex, true);
  assert.deepEqual(a.request.view.rows.find((r) => r.label === 'Signs with').lines.map((l) => l.text), ['Vector /2']);
  await h.ui('answer', { id: a.id, approve: true });
  await a.answer;
});
