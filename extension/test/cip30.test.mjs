// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The CIP-30 surface, as a page reaches it: every method, the windows, the
// error codes — and the answers themselves checked against test/vectors.mjs,
// which CML and Emurgo's cardano-message-signing produced for the same keys.

import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { analyseTx, decodeValue, encodeUtxo, encodeValue, paginate, readCbor, selectCollateral, selectUtxos } from '../lib/cip30.js';
import { identifySecret, walletFrom, withKeys } from '../lib/wallets.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { SITE, fakeProvider, harness } from './harness.mjs';
import { INPUT, STRANGER, bytes, rawTx, tx } from './txs.mjs';
import { ACCOUNTS, CBOR, PHRASE, SIGN_DATA, TOKEN, WITNESSES } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const A1 = ACCOUNTS[1].networks[0];

function ed25519Verify(vkeyHex, message, signatureHex) {
  const spki = Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(vkeyHex, 'hex')]);
  return verify(null, message, createPublicKey({ key: spki, format: 'der', type: 'spki' }), Buffer.from(signatureHex, 'hex'));
}

const UTXOS = [
  { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 12_500_000n } },
  { txHash: '22'.repeat(32), outputIndex: 1, address: A0.external3, assets: { lovelace: 29_500_000n, [TOKEN]: 300n } },
];

/** The "abandon … art" wallet with two accounts, connected to SITE, on a chain that knows two of its addresses. */
async function connected({ keys = true, provider = fakeProvider({ addresses: [A0.first, A0.external3], utxos: UTXOS }) } = {}) {
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  await h.ui('addAccount', { walletId });
  await h.ui('useAccount', { walletId, account: 0 });
  const a = await h.asking('enable', keys ? { extensions: [{ cip: 104 }] } : undefined);
  await h.ui('answer', { id: a.id, approve: true, shareKeys: keys });
  assert.equal(await a.answer, true);
  return Object.assign(h, { walletId, connectRequest: a.request });
}

const witnessesOf = (hex) => {
  const set = readCbor(fromHex(hex)).value;
  assert.deepEqual(set.map.map(([k]) => k), [0n], 'a witness set with vkey witnesses only');
  return set.map[0][1].map(([vkey, sig]) => ({ vkey: toHex(vkey), signature: toHex(sig) }));
};

test('before connecting: isEnabled is false and every other method is APIError Refused (-3)', async () => {
  const h = await (await harness()).withWallet('alice');
  assert.equal(await h.page('isEnabled'), false);
  for (const m of ['getNetworkId', 'getExtensions', 'getUtxos', 'getCollateral', 'getBalance', 'getUsedAddresses', 'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'signTx', 'signData', 'submitTx', 'getAccountPub', 'getAccountPubs', 'getAccountIndex', 'getWalletName']) {
    await assert.rejects(h.page(m), { code: -3 }, m);
  }
  await assert.rejects(h.page('exportKeys'), { code: -1 });
  await assert.rejects(h.page('constructor'), { code: -1 });
  for (const origin of ['null', '', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', 'file:///x']) await assert.rejects(h.from(origin)('isEnabled'), { code: -3 }, origin);
});

test('enable: the window names the wallet and account the site will see; no is Refused; closing it is no', async () => {
  const h = await (await harness()).withWallet('erin');
  const a = await h.asking('enable');
  assert.equal(a.request.kind, 'connect');
  assert.equal(a.request.origin, SITE);
  assert.deepEqual(a.request.view.rows[0].lines.map((l) => l.text), ['Erin /0', 'stake_test1uqpuujlq5w7w5dv…wqxmfq57']);
  assert.equal(a.request.view.shareKeys, null, 'the site did not ask for account keys');
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: -3, info: 'the connection was declined' });
  const b = await h.asking('enable');
  h.service.windowClosed(b.windowId);
  await assert.rejects(b.answer, { code: -3 });
  assert.equal(await h.page('isEnabled'), false);
  assert.equal(await h.approve('enable'), true);
  assert.equal(await h.page('isEnabled'), true);
  assert.equal(await h.page('enable'), true, 'already connected: no window');
  assert.equal(h.opened.length, 3);
  assert.deepEqual((await h.ui('state')).activity.map((x) => [x.kind, x.outcome]), [['connect', 'approved'], ['connect', 'declined'], ['connect', 'declined']]);
});

test('a site is let in to one wallet: using another one means asking again, and going back needs no new yes', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  await h.ui('useAccount', { walletId: 'bob', account: 0 });
  assert.equal(await h.page('isEnabled'), false);
  await assert.rejects(h.page('getRewardAddresses'), { code: -3 });
  await h.ui('useAccount', { walletId: 'erin', account: 1 });
  assert.equal(await h.page('isEnabled'), true);
  assert.equal(await h.page('getAccountIndex'), 0, 'it sees the ONE account it was given, whichever the person is looking at in the wallet');
  // The person can hand it another account, in the wallet.
  await h.ui('setSiteAccess', { origin: SITE, walletId: 'erin', account: 1 });
  assert.equal(await h.page('getAccountIndex'), 1);
  assert.equal(await h.from('https://other.example')('isEnabled'), false);
});

test('with no wallet at all, enable opens a window that explains and cannot be approved', async () => {
  const h = await harness();
  const a = await h.asking('enable');
  assert.match(a.request.view.blocked, /^There is no wallet yet\./);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: -3 });
});

test('addresses and network id: the ones CML derives for the same phrase', async () => {
  const h = await connected();
  assert.equal(await h.page('getNetworkId'), 0);
  // (This site was given the account keys, so the next account follows them: test/paid.test.mjs.)
  assert.deepEqual((await h.page('getRewardAddresses')).slice(0, 2), [A0.rewardHex, A1.rewardHex], 'the account in use first, then the wallet\'s others');
  const used = await h.page('getUsedAddresses');
  assert.equal(used[0], A0.firstHex);
  assert.equal(used.length, 2, 'the two addresses the network has seen');
  assert.equal((await h.ui('state')).wallets[0].accounts[0].paymentAddress, A0.first);
  const { addressBytes } = await import('../vendor/keys/cip30.js');
  assert.equal(await h.page('getChangeAddress'), toHex(addressBytes(A0.change0)), 'the first unused change address');
  assert.equal((await h.page('getUnusedAddresses')).length, 1);
  await h.ui('useAccount', { walletId: h.walletId, account: 1 });
  assert.deepEqual((await h.page('getRewardAddresses')).slice(0, 2), [A0.rewardHex, A1.rewardHex], 'the site\'s own account stays first: it does not follow the popup');
  await h.ui('setSiteAccess', { origin: SITE, walletId: h.walletId, account: 1 });
  assert.deepEqual((await h.page('getRewardAddresses')).slice(0, 2), [A1.rewardHex, A0.rewardHex]);
});

test('when the network cannot be asked: addresses still answer; balances and coins fail rather than say zero', async () => {
  const h = await connected({ provider: fakeProvider({ down: true }) });
  assert.deepEqual(await h.page('getUsedAddresses'), [A0.firstHex]);
  assert.equal(await h.page('getChangeAddress'), A0.firstHex);
  assert.deepEqual(await h.page('getUnusedAddresses'), []);
  for (const m of ['getBalance', 'getUtxos', 'getCollateral']) await assert.rejects(h.page(m), { code: -2, info: 'the wallet could not reach the network' }, m);
});

test('balance and UTxOs: the CBOR CML writes for the same coins', async () => {
  const h = await connected();
  assert.equal(await h.page('getBalance'), CBOR.withToken);
  assert.deepEqual(await h.page('getUtxos'), [CBOR.utxoAda, CBOR.utxoToken]);
  assert.deepEqual(await h.page('getUtxos', CBOR.adaOnly), [CBOR.utxoToken], 'enough to cover ₳12.50, largest first');
  assert.equal(await h.page('getUtxos', encodeValue({ lovelace: 99_000_000n }, A0.first)), null, 'not enough: null');
  assert.deepEqual(await h.page('getCollateral', { amount: '5000000' }), [CBOR.utxoAda], 'ADA-only coins');
  assert.equal(await h.page('getCollateral', { amount: CBOR.withToken }), null);
  await assert.rejects(h.page('getCollateral', { amount: 'lots' }), { code: -1 });
  await assert.rejects(h.page('getUtxos', 'zz'), { code: -1 });
  const ada = await connected({ provider: fakeProvider({ addresses: [A0.first], utxos: [UTXOS[0]] }) });
  assert.equal(await ada.page('getBalance'), CBOR.adaOnly);
  const empty = await connected({ provider: fakeProvider() });
  assert.equal(await empty.page('getBalance'), '00');
  assert.deepEqual(await empty.page('getUtxos'), []);
});

test('pagination: pages, and PaginateError { maxSize } past the end', async () => {
  const h = await connected();
  assert.deepEqual(await h.page('getUtxos', undefined, { page: 0, limit: 1 }), [CBOR.utxoAda]);
  assert.deepEqual(await h.page('getUtxos', undefined, { page: 1, limit: 1 }), [CBOR.utxoToken]);
  await assert.rejects(h.page('getUtxos', undefined, { page: 2, limit: 1 }), (e) => e.maxSize === 2 && e.toWire().maxSize === 2);
  await assert.rejects(h.page('getUsedAddresses', { page: -1, limit: 1 }), { code: -1 });
  assert.deepEqual(paginate([1, 2, 3], { page: 1, limit: 2 }), [3]);
});

test('signData (CIP-8): byte for byte what Emurgo\'s library signs, for the stake key and a payment key', async () => {
  const h = await connected();
  const stake = await h.asking('signData', A0.rewardHex, SIGN_DATA.payloadHex);
  assert.equal(stake.request.kind, 'signData');
  assert.equal(stake.request.view.rows[1].lines[0].text, 'cardafin test message: nothing moves');
  await h.ui('answer', { id: stake.id, approve: true });
  assert.deepEqual(await stake.answer, SIGN_DATA.stake);
  assert.deepEqual(await h.approve('signData', A0.reward, SIGN_DATA.payloadHex), SIGN_DATA.stake, 'bech32 is accepted too');
  assert.deepEqual(await h.approve('signData', A0.firstHex, SIGN_DATA.payloadHex), SIGN_DATA.payment);
  // Another account of the same wallet signs as itself, and the window says which.
  const other = await h.asking('signData', A1.rewardHex, SIGN_DATA.payloadHex);
  assert.equal(other.request.view.rows[0].lines[0].text, 'Vector /1');
  await h.ui('answer', { id: other.id, approve: true });
  assert.deepEqual(await other.answer, SIGN_DATA.account1Stake);
});

test('signData: errors are CIP-30\'s — no key (1), a script address (2), declined (3), bad arguments (-1)', async () => {
  const h = await connected();
  await assert.rejects(h.page('signData', `e0${'ab'.repeat(28)}`, '00'), { code: 1, info: 'this wallet holds no key for that address' });
  await assert.rejects(h.page('signData', ACCOUNTS[0].networks[1].rewardHex, '00'), { code: 1 }, 'a mainnet address on a test network');
  await assert.rejects(h.page('signData', STRANGER, '00'), { code: 1 });
  await assert.rejects(h.page('signData', `f0${'ab'.repeat(28)}`, '00'), { code: 2 });
  await assert.rejects(h.page('signData', `70${'ab'.repeat(28)}`, '00'), { code: 2 });
  await assert.rejects(h.page('signData', A0.rewardHex, 'not hex'), { code: -1 });
  await assert.rejects(h.page('signData', 'not an address', '00'), { code: -1 });
  const a = await h.asking('signData', A0.rewardHex, '00');
  h.service.windowClosed(a.windowId);
  await assert.rejects(a.answer, { code: 3 });
  assert.equal(h.opened.length, 2, 'no window for anything refused outright');
});

test('the signing code itself: the vkey witnesses CML makes over the same body hash', async () => {
  const { record, payload } = await walletFrom(await identifySecret(PHRASE), { name: 'v', accountsInUse: 2 });
  const out = await withKeys(record, payload, (keys) => keys.witness(fromHex(WITNESSES.bodyHash), [
    { account: 0, role: 2, index: 0 }, { account: 0, role: 0, index: 0 }, { account: 0, role: 1, index: 7 }, { account: 1, role: 2, index: 0 },
  ]));
  assert.deepEqual(out.map(([vkey, sig]) => ({ vkey: toHex(vkey), signature: toHex(sig) })), [WITNESSES.stake0, WITNESSES.external0, WITNESSES.change7, WITNESSES.stake1].map(({ vkey, signature }) => ({ vkey, signature })));
});

test('signTx: signs with the keys the body names, in any account, and returns a witness set that verifies', async () => {
  const h = await connected();
  const t = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n } }, { address: A0.change0, assets: { lovelace: 7_000_000n } }], requiredSigners: [WITNESSES.external0.keyHash, WITNESSES.change7.keyHash, WITNESSES.stake1.keyHash] });
  const a = await h.asking('signTx', t.hex);
  assert.equal(a.request.kind, 'signTx');
  assert.equal(a.request.view.title, 'Pay ₳5.00');
  assert.deepEqual(a.request.view.rows.find((r) => r.label === 'Signs with').lines.map((l) => l.text), ['Vector /0, Vector /1']);
  await h.ui('answer', { id: a.id, approve: true });
  const witnesses = witnessesOf(await a.answer);
  assert.deepEqual(witnesses.map((w) => w.vkey).sort(), [WITNESSES.external0.vkey, WITNESSES.change7.vkey, WITNESSES.stake1.vkey].sort());
  for (const w of witnesses) assert.ok(ed25519Verify(w.vkey, fromHex(t.hash), w.signature), 'a signature over this body\'s hash');
  assert.equal(analyseTx(t.hex).hash, t.hash);
});

test('signTx: with no signers named, it finds its own coins among the inputs; a stake key where a certificate needs it', async () => {
  const h = await connected();
  const spend = tx({ inputs: [{ txHash: '22'.repeat(32), outputIndex: 1 }], outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n } }] });
  const [w] = witnessesOf(await h.approve('signTx', spend.hex));
  assert.ok(ed25519Verify(w.vkey, fromHex(spend.hash), w.signature));
  assert.notEqual(w.vkey, WITNESSES.external0.vkey, 'the key of external address 3, where that coin sits');

  const stake = tx({ certificates: [{ type: 'stakeDelegation', credential: { kind: 'key', hash: ACCOUNTS[0].stakeKeyHash }, poolKeyHash: 'cd'.repeat(28) }] });
  const both = witnessesOf(await h.approve('signTx', stake.hex));
  assert.deepEqual(both.map((x) => x.vkey).sort(), [WITNESSES.stake0.vkey, WITNESSES.external0.vkey].sort(), 'the coin\'s key and the stake key');
});

test('signTx: errors — nothing of ours (1), a key we lack unless partial (1), declined (2), not a transaction (-1)', async () => {
  const h = await connected();
  const foreign = tx({ inputs: [{ txHash: '99'.repeat(32), outputIndex: 0 }] });
  await assert.rejects(h.page('signTx', foreign.hex), { code: 1, kind: 'TxSignError' });
  await assert.rejects(h.page('signTx', tx({ requiredSigners: ['ab'.repeat(28)], inputs: [{ txHash: '99'.repeat(32), outputIndex: 0 }] }).hex), { code: 1 });
  const mixed = tx({ requiredSigners: [WITNESSES.stake0.keyHash, 'ab'.repeat(28)] });
  await assert.rejects(h.page('signTx', mixed.hex, false), { code: 1, info: 'this wallet does not hold every key this transaction needs' });
  assert.equal(h.opened.length, 1, 'refused before any window');
  const partial = witnessesOf(await h.approve('signTx', mixed.hex, true));
  assert.equal(partial.length, 2, 'the stake key and the coin\'s key; the stranger\'s is left for them');
  for (const bad of ['nothex', '', '00', '8200a0']) await assert.rejects(h.page('signTx', bad), { code: -1 }, bad);
  const a = await h.asking('signTx', mixed.hex, true);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2, kind: 'TxSignError' });
  const b = await h.asking('signTx', mixed.hex, true);
  h.service.windowClosed(b.windowId);
  await assert.rejects(b.answer, { code: 2 });
});

test('signTx: a transaction it cannot read is still signed only after its own window; the wallet removed meanwhile is AccountChange', async () => {
  const h = await connected();
  const broken = rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, 'not outputs'], [2, 170000], [14, [bytes(WITNESSES.stake0.keyHash)]]]);
  const a = await h.asking('signTx', broken.hex);
  assert.equal(a.request.view.title, 'A website asks you to sign something cardafin cannot read fully');
  await h.ui('answer', { id: a.id, approve: true });
  const [w] = witnessesOf(await a.answer);
  assert.ok(ed25519Verify(w.vkey, fromHex(broken.hash), w.signature));

  const b = await h.asking('signTx', tx({ requiredSigners: [WITNESSES.stake0.keyHash] }).hex);
  await h.ui('removeWallet', { walletId: h.walletId });
  await assert.rejects(h.ui('answer', { id: b.id, approve: true }), { code: 'REFUSED' });
  await assert.rejects(b.answer, { code: -4 });
});

test('a single-key wallet: one key signs for its stake and payment address alike; it has no accounts', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: '11'.repeat(32) });
  await h.approve('enable', { extensions: [{ cip: 104 }] });
  const [reward] = await h.page('getRewardAddresses');
  const [used] = await h.page('getUsedAddresses');
  assert.equal(used.slice(2, 58), used.slice(58), 'payment and stake part are the same key');
  assert.equal(used.slice(58), reward.slice(2));
  const signed = await h.approve('signData', reward, '00');
  assert.match(signed.key, /^a4010103272006215820/);
  // It pays to an address of this network: that is what ties it here (a transaction tied to no network is not signed).
  const t = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] });
  const [w] = witnessesOf(await h.approve('signTx', t.hex));
  assert.ok(ed25519Verify(w.vkey, fromHex(t.hash), w.signature));
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }]);
  for (const m of ['getAccountPub', 'getAccountPubs', 'getAccountIndex']) await assert.rejects(h.page(m), { code: -1 }, m);
  assert.equal(await h.page('getWalletName'), 'Imported key');
});

test('CIP-104: account keys with the connection, in one window; the keys CML derives; the next account too', async () => {
  const h = await connected({ keys: true });
  assert.equal(h.connectRequest.view.shareKeys.label, 'Also let it see every account of Vector');
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }, { cip: 104 }]);
  const pubs = await h.page('getAccountPubs');
  assert.deepEqual(pubs.map((p) => [p.index, p.rewardAddress]), [[0, A0.reward], [1, A1.reward], [2, null]], 'the accounts in use, then the next one');
  assert.equal(pubs[0].publicKeyHex, ACCOUNTS[0].accountPublicKeyHex);
  assert.equal(pubs[1].publicKeyHex, ACCOUNTS[1].accountPublicKeyHex);
  assert.equal(await h.page('getAccountPub'), ACCOUNTS[0].accountPublicKeyHex);
  assert.equal(await h.page('getAccountIndex'), 0);
  assert.equal(await h.page('getWalletName'), 'Vector');
  assert.equal(h.opened.length, 1, 'no second window');
  assert.equal((await h.ui('state')).sites[0].sees, 'Sees everything in Vector');
});

test('CIP-104: a site that did not get the keys when connecting is asked once, for all accounts together', async () => {
  const h = await connected({ keys: false });
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }]);
  assert.equal((await h.ui('state')).sites[0].sees, 'Sees account /0 of Vector');
  const no = await h.asking('getAccountPubs');
  assert.equal(no.request.kind, 'accountKeys');
  assert.deepEqual(no.request.view.rows[0].lines.map((l) => l.text.slice(0, 2)), ['/0', '/1', '/2']);
  await h.ui('answer', { id: no.id, approve: false });
  await assert.rejects(no.answer, { code: -3 });
  assert.equal((await h.approve('getAccountPubs')).length, 3);
  assert.equal(await h.page('getAccountPub'), ACCOUNTS[0].accountPublicKeyHex, 'granted now: no window');
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }, { cip: 104 }]);
  assert.equal(h.opened.length, 3);
});

test('submitTx: the network\'s hash; a refusal is TxSendError Refused (1), no answer is Failure (2)', async () => {
  const h = await connected();
  const t = tx({});
  assert.equal(await h.page('submitTx', t.hex), 'ab'.repeat(32));
  assert.deepEqual(h.provider.submitted, [t.hex]);
  h.provider.refuse = 'BadInputsUTxO';
  await assert.rejects(h.page('submitTx', t.hex), { code: 1, kind: 'TxSendError', info: /BadInputsUTxO/ });
  h.provider.down = true;
  await assert.rejects(h.page('submitTx', t.hex), { code: 2, kind: 'TxSendError' });
  await assert.rejects(h.page('submitTx', 'xyz'), { code: -1 });
});

test('disconnect in the popup: the site is out, for every wallet, keys and all', async () => {
  const h = await connected();
  const s = await h.ui('disconnectSite', { origin: SITE });
  assert.deepEqual(s.sites, []);
  assert.equal(await h.page('isEnabled'), false);
  await assert.rejects(h.page('getAccountPubs'), { code: -3 });
});

test('values, selection and collateral helpers', () => {
  assert.deepEqual(decodeValue(CBOR.adaOnly), { lovelace: 12_500_000n });
  assert.deepEqual(decodeValue(CBOR.withToken), { lovelace: 42_000_000n, [TOKEN]: 300n });
  assert.equal(encodeValue({ lovelace: 42_000_000n, [TOKEN]: 300n }, A0.first), CBOR.withToken);
  assert.equal(encodeUtxo(UTXOS[1]), CBOR.utxoToken);
  assert.deepEqual(selectUtxos(UTXOS, { [TOKEN]: 1n }), [UTXOS[1]]);
  assert.equal(selectUtxos(UTXOS, { [TOKEN]: 301n }), null);
  assert.deepEqual(selectCollateral(UTXOS, 5_000_000n), [UTXOS[0]]);
  assert.equal(selectCollateral(UTXOS, 50_000_000n), null);
});
