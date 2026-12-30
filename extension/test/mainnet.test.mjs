// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The mainnet rules. A password is required: without one the wallet will not
// switch to mainnet, add a wallet there, or sign there. Test wallets, and
// wallets whose key was ever kept without a password, cannot be used on
// mainnet at all. Every key in these tests is a published test key.

import assert from 'node:assert/strict';
import test from 'node:test';

import { OWN_PHRASE, PASSWORD, harness, phraseOf, plainStored } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';

/** Storage as it would be if something other than the wallet had set mainnet with no password. */
async function forcedMainnet(h) {
  const stored = await h.stored();
  await h.storage.set({ wallet: { ...stored, network: 'mainnet' } });
}

test('no password, no mainnet', async () => {
  const h = await harness({ password: null });
  await assert.rejects(h.ui('setNetwork', { network: 'mainnet' }), { code: 'MAINNET', message: 'Set a password first. On mainnet the wallet does not work without one.' });
  assert.equal((await h.ui('state')).network, 'dev');
  for (const network of ['preprod', 'preview', 'dev']) assert.equal((await h.ui('setNetwork', { network })).network, network);
  await assert.rejects(h.ui('setNetwork', { network: 'moon' }), { code: 'INVALID' });
});

test('with a password mainnet is allowed; the network id a site sees is 1 and addresses are mainnet ones', async () => {
  const h = await harness();
  const { walletId } = await h.ui('importWallet', { text: OWN_PHRASE, name: 'Real' });
  const s = await h.ui('setNetwork', { network: 'mainnet' });
  assert.deepEqual([s.network, s.networkId, s.testNetwork, s.activeWalletId], ['mainnet', 1, false, walletId]);
  assert.match(s.wallets[0].accounts[0].stakeAddress, /^stake1u/);
  assert.match(s.wallets[0].accounts[0].paymentAddress, /^addr1q/);
  await h.approve('enable');
  assert.equal(await h.page('getNetworkId'), 1);
  assert.match((await h.page('getRewardAddresses'))[0], /^e1/);
});

test('even if storage says mainnet with no password: nothing is created, imported, connected or signed', async () => {
  // Storage as only an earlier version (or an edit) could leave it: a wallet with its key in clear, no password, and mainnet.
  const h = await harness({ stored: await plainStored([{ text: phraseOf('erin'), id: 'erin', name: 'Erin' }], { connected: true }) });
  await forcedMainnet(h);
  await assert.rejects(h.ui('newPhrase'), { code: 'MAINNET' });
  const words = OWN_PHRASE.split(' ');
  await assert.rejects(h.ui('createWallet', { name: 'x', words }), { code: 'PASSWORD_REQUIRED', message: 'Set a password first. A wallet\'s keys are kept only encrypted under it.' });
  await assert.rejects(h.ui('importWallet', { text: OWN_PHRASE }), { code: 'PASSWORD_REQUIRED' });
  await assert.rejects(h.ui('importWallet', { text: '11'.repeat(32) }), { code: 'PASSWORD_REQUIRED' });
  await assert.rejects(h.ui('addTestWallets'), { code: 'MAINNET' });
  await assert.rejects(h.ui('useAccount', { walletId: 'erin', account: 0 }), { code: 'MAINNET' });
  await assert.rejects(h.ui('addAccount', { walletId: 'erin' }), { code: 'MAINNET' });
  const s = await h.ui('state');
  assert.equal(s.activeWalletId, null, 'no wallet is in use');
  assert.ok(s.wallets.every((w) => w.unusable === 'On mainnet the wallet needs a password.'));
  assert.equal(await h.page('isEnabled'), false);
  for (const [method, ...args] of [['getRewardAddresses'], ['signData', 'e1' + '00'.repeat(28), '00'], ['signTx', tx({}).hex]]) await assert.rejects(h.page(method, ...args), { code: -3 }, method);
  // enable() opens a window that can only be closed.
  const a = await h.asking('enable');
  assert.equal(a.request.view.blocked, 'On mainnet the wallet needs a password. Open the wallet and set one in Settings.');
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'REFUSED' });
  await assert.rejects(a.answer, { code: -3 });
});

test('test wallets cannot be used on mainnet at all, password or not', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const s = await h.ui('setNetwork', { network: 'mainnet' });
  assert.equal(s.activeWalletId, null);
  assert.ok(s.wallets.every((w) => w.unusable === 'A test wallet: its words are public, so it cannot be used on mainnet.'));
  await assert.rejects(h.ui('useAccount', { walletId: 'erin', account: 0 }), { code: 'MAINNET' });
  await assert.rejects(h.ui('addTestWallets'), { code: 'MAINNET', message: 'Test wallets cannot be used on mainnet: their words are public.' });
  await assert.rejects(h.ui('importWallet', { text: phraseOf('dave'), name: 'Looks like mine' }), { code: 'MAINNET', message: 'That is a test wallet: its words are public. It cannot be used on mainnet.' });
  assert.equal(await h.page('isEnabled'), false);
  await assert.rejects(h.page('getRewardAddresses'), { code: -3 });
  const a = await h.asking('enable');
  assert.equal(a.request.view.blocked, 'No wallet here can be used on this network. Open the wallet and add one.');
  await h.ui('answer', { id: a.id, approve: false });
});

test('a wallet whose key was once kept without a password stays a test-money wallet after one is set', async () => {
  const h = await harness({ stored: await plainStored([{ text: OWN_PHRASE, name: 'Early' }]) });
  const early = (await h.ui('state')).wallets[0].id;
  await h.ui('setPassword', { password: PASSWORD });
  const late = (await h.ui('importWallet', { text: '33'.repeat(32), name: 'Late' })).walletId;
  const s = await h.ui('setNetwork', { network: 'mainnet' });
  assert.equal(s.wallets.find((w) => w.id === early).unusable, 'Made without a password, for test money only. It cannot be used on mainnet.');
  assert.equal(s.wallets.find((w) => w.id === late).unusable, null);
  assert.equal(s.activeWalletId, late, 'the wallet in use moved to one that can be used');
  await assert.rejects(h.ui('useAccount', { walletId: early, account: 0 }), { code: 'MAINNET' });
});

test('mainnet is read-only by default: the wallet signs in there, but does not sign or send a transaction', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE });
  await h.ui('setNetwork', { network: 'mainnet' });
  await h.approve('enable');
  const [reward] = await h.page('getRewardAddresses');
  const payment = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] }).hex;
  await assert.rejects(h.page('signTx', payment), /read-only/);
  await assert.rejects(h.page('submitTx', payment), /read-only/);
  const a = await h.asking('signData', reward, '00');
  await h.ui('answer', { id: a.id, approve: true });
  assert.ok((await a.answer).signature, 'signing a message (signing in) still works');
});

test('signing on mainnet, once sending is switched on: only an encrypted, unlocked wallet signs; an unreadable transaction is never signed there', async () => {
  const h = await harness({ mainnetSending: true });
  await h.ui('importWallet', { text: OWN_PHRASE });
  await h.ui('setNetwork', { network: 'mainnet' });
  await h.approve('enable');
  const [reward] = await h.page('getRewardAddresses');
  const stakeHash = reward.slice(2);
  // A mainnet address: a transaction that pays to another network's address is not signed here at all (network-tie.test.mjs).
  const { enterpriseAddress } = await import('../lib/xpub.js');
  const a = await h.asking('signTx', tx({ outputs: [{ address: enterpriseAddress(1, '8e'.repeat(28)), assets: { lovelace: 1_000_000n } }], requiredSigners: [stakeHash] }).hex);
  await h.ui('lock');
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'LOCKED' });
  await h.ui('unlock', { password: PASSWORD });
  await h.ui('answer', { id: a.id, approve: true });
  assert.match(await a.answer, /^a100/);

  const { rawTx, bytes, INPUT } = await import('./txs.mjs');
  // It says it is for mainnet (field 15), so it gets as far as the window — which refuses it for being unreadable.
  const broken = rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, 'not outputs'], [2, 170000], [14, [bytes(stakeHash)]], [15, 1]]);
  const b = await h.asking('signTx', broken.hex);
  assert.equal(b.request.view.blocked, 'On mainnet this wallet does not sign what it cannot read.');
  await assert.rejects(h.ui('answer', { id: b.id, approve: true }), { code: 'REFUSED' });
  await assert.rejects(b.answer, { code: 1 });
});

test('changing the network ends every request that was waiting, and connections are per network', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, '00');
  await h.ui('setNetwork', { network: 'preprod' });
  await assert.rejects(a.answer, { code: 3 });
  assert.equal(await h.page('isEnabled'), false, 'let in on Dev is not let in on Preprod');
  await h.ui('setNetwork', { network: 'dev' });
  assert.equal(await h.page('isEnabled'), true);
});
