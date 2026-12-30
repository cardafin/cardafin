// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Two computers. One is online and holds no keys: it watches the wallet,
// builds the payment and sends it. The other holds the keys and is never
// online: it is shown the payment, signs it, and hands the signature back.
// What crosses between them is text (QR codes or a file).

import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { toFrames } from '../lib/airgap.js';
import { acctXvk } from '../lib/xpub.js';
import { inspectTx, keyHashOf } from '../vendor/core/tx.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { signSeed, publicKeyOfSeed } from '../vendor/keys/ed25519.js';
import { encodeWitnessSet } from '../vendor/core/tx.js';
import { PASSWORD, SITE, fakeProvider, harness } from './harness.mjs';
import { STRANGER } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const XPUB = ACCOUNTS[0].accountPublicKeyHex;
const COIN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 50_000_000n } };

/** The online computer: a watch-only wallet over a network that answers. */
async function watcher() {
  const provider = fakeProvider({ addresses: [A0.first], utxos: [COIN], lookup: [], chain: true });
  const h = await harness({ provider });
  const { walletId } = await h.ui('watchWallet', { text: acctXvk(XPUB), name: 'Cold savings' });
  return Object.assign(h, { walletId });
}

/** The offline computer: the keys, and no network at all. */
async function signer() {
  const h = await harness({ provider: fakeProvider({ down: true }) });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'The keys' });
  return Object.assign(h, { walletId });
}

test('a watch-only wallet: from an account public key it shows every address and what is there, and signs nothing', async () => {
  const h = await watcher();
  const s = await h.ui('state');
  const w = s.wallets[0];
  assert.deepEqual([w.name, w.watch, w.source, w.sourceLabel, w.canAddAccount, w.hasWords], ['Cold savings', true, 'watch', 'watch-only', false, false]);
  assert.equal(w.accounts[0].stakeAddress, A0.reward);
  assert.equal(w.accounts[0].paymentAddress, A0.first);
  assert.equal((await h.ui('coins', {})).total.lovelace, '50000000');
  assert.equal((await h.ui('receiveAddress', {})).index, 1);
  assert.equal((await h.ui('identifyWatch', { text: XPUB })).label, 'account public key: watch every address of the account, sign nothing');
  // There is no secret in it at all.
  const stored = (await h.stored()).wallets[0];
  assert.equal(stored.secret, undefined);
  await assert.rejects(h.ui('revealWords', { walletId: h.walletId, password: PASSWORD }), { code: 'REFUSED' });
  await assert.rejects(h.ui('addAccount', { walletId: h.walletId }), { code: 'WATCH_ONLY' });
  await assert.rejects(h.ui('watchWallet', { text: XPUB }), { code: 'INVALID', message: 'This wallet is already here, as “Cold savings”.' });
  // A site may look; a site cannot have anything signed.
  await h.approve('enable');
  assert.equal((await h.page('getUsedAddresses'))[0], A0.firstHex);
  await assert.rejects(h.page('signData', A0.rewardHex, '00'), { code: 1, info: 'this wallet is watch-only: it holds no key to sign with' });
  await assert.rejects(h.page('signTx', '84a0'), (e) => e.code === 1 || e.code === -1);
  assert.equal(h.opened.length, 1);
});

test('what is refused as "something to watch": a private key, a payment address, nonsense', async () => {
  const h = await harness();
  const { encode } = await import('../vendor/keys/bech32.js');
  await assert.rejects(h.ui('watchWallet', { text: encode('acct_xsk', new Uint8Array(96)) }), { code: 'INVALID', message: /That is a private key\. To watch a wallet, paste its account PUBLIC key/ });
  for (const bad of ['', 'hello', A0.first, 'ab'.repeat(63)]) await assert.rejects(h.ui('watchWallet', { text: bad }), { code: 'INVALID' });
  // A stake address is watched too: what the network lists for it, and nothing derived.
  const provider = fakeProvider({ addresses: [A0.first], utxos: [COIN], chain: true });
  const s = await harness({ provider });
  const { walletId, state } = await s.ui('watchWallet', { text: A0.reward, name: 'A friend' });
  assert.deepEqual([state.wallets[0].kind, state.wallets[0].sourceLabel, state.wallets[0].accounts[0].stakeAddress], ['stake', 'watch-only (a stake address)', A0.reward]);
  assert.equal((await s.ui('coins', { walletId })).total.lovelace, '50000000');
  await assert.rejects(s.ui('quoteSend', { walletId, recipients: [{ address: STRANGER, lovelace: '1000000' }] }), { code: 'WATCH_ONLY' });
  const call = s.page('enable');
  call.catch(() => {});
  const { id } = await s.nextWindow();
  assert.match((await s.ui('approval', { id })).view.blocked, /only watches a stake address/);
  await s.ui('answer', { id, approve: false });
  await assert.rejects(call, { code: -3 });
});

test('the whole round: built where there are no keys, signed where there is no network, sent where it was built', async () => {
  const online = await watcher();
  const offline = await signer();

  // 1. Online: put the payment together. It cannot be signed here.
  const q = await online.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2500000' }] });
  assert.deepEqual([q.canSign, q.watchOnly], [false, true]);
  assert.equal(q.view.title, 'Pay ₳2.50');
  await assert.rejects(online.ui('confirmDraft', { draftId: q.draftId }), { code: 'WATCH_ONLY' });
  await assert.rejects(online.ui('submitDraft', { draftId: q.draftId }), { code: 'INVALID', message: 'A signature is still missing.' });
  const carried = await online.ui('exportDraft', { draftId: q.draftId });
  assert.match(carried.frames[0], /^cardafin:tx:1\/\d+:[0-9a-f]{8}:/);
  assert.equal(carried.txHash, q.txHash);

  // 2. Offline: read it, frame by frame as a camera would, and see what it does before signing.
  assert.ok(carried.frames.length >= 1);
  let read;
  for (let n = 1; n <= carried.frames.length; n += 1) read = await offline.ui('importTransaction', { frames: carried.frames.slice(0, n) });
  assert.equal(read.done, true);
  assert.equal(read.txHash, q.txHash, 'the same transaction');
  assert.equal(read.view.rows.find((r) => r.label === 'To someone else').lines[0].full, STRANGER);
  assert.match(read.view.lead, /brought in from another computer\. Check what it does before you sign/);
  assert.match(read.view.notes.join(' '), /could not look up the coins it spends \(it may be offline\)/);
  assert.equal(read.canSign, true);
  assert.equal(offline.provider.submitted.length, 0);
  await assert.rejects(offline.ui('confirmDraft', { draftId: read.draftId }), { code: 'REFUSED' }, 'it is not sent from the computer that holds the keys');
  const signed = await offline.ui('signImported', { draftId: read.draftId });
  assert.equal(signed.keys, 1);
  assert.match(signed.frames[0], /^cardafin:sig:1\/1:/);
  assert.equal(offline.provider.submitted.length, 0, 'signing sends nothing');
  assert.ok(offline.provider.calls.every((c) => c !== 'submit'));

  // 3. Online again: the signature is checked against the payment, added, and the payment is sent.
  const back = await online.ui('importSignature', { draftId: q.draftId, frames: signed.frames });
  assert.deepEqual(back, { done: true, added: 1, missing: 0, complete: true });
  const { txHash } = await online.ui('submitDraft', { draftId: q.draftId });
  assert.equal(txHash, 'ab'.repeat(32));
  const tx = inspectTx(fromHex(online.provider.submitted[0])).value;
  assert.equal(tx.hash, q.txHash);
  assert.equal(tx.witnesses.length, 1);
  const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(tx.witnesses[0].vkey, 'hex')]), format: 'der', type: 'spki' });
  assert.equal(verify(null, Buffer.from(tx.hash, 'hex'), key, Buffer.from(tx.witnesses[0].signature, 'hex')), true);
  assert.deepEqual([keyHashOf(tx.witnesses[0].vkey)], tx.requiredSigners);
  // The watching wallet remembers who was paid, as if it had signed itself.
  assert.equal((await online.ui('checkRecipient', { address: STRANGER })).paidBefore.count, 1);
});

test('a signature that is not of this payment, or not by a key it needs, is refused and not added', async () => {
  const online = await watcher();
  const offline = await signer();
  const q = await online.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2500000' }] });
  const other = await online.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '3500000' }] });
  const carried = await online.ui('exportDraft', { draftId: other.draftId });
  const read = await offline.ui('importTransaction', { text: carried.txHex });
  const signed = await offline.ui('signImported', { draftId: read.draftId });
  // The right key, another payment's signature.
  await assert.rejects(online.ui('importSignature', { draftId: q.draftId, text: signed.witnessHex }), { code: 'INVALID', message: 'That signature is not a signature of this payment. It was not added.' });
  // A true signature of this payment by a key it does not ask for.
  const seed = new Uint8Array(32).fill(7);
  const stranger = encodeWitnessSet([{ vkey: toHex(await publicKeyOfSeed(seed)), signature: toHex(await signSeed(seed, fromHex(q.txHash))) }]);
  await assert.rejects(online.ui('importSignature', { draftId: q.draftId, text: toHex(stranger) }), { code: 'INVALID', message: 'That signature is from a key this payment does not need. It was not added.' });
  await assert.rejects(online.ui('importSignature', { draftId: q.draftId, text: 'a0' }), { code: 'INVALID', message: 'That holds no signature.' });
  await assert.rejects(online.ui('importSignature', { draftId: q.draftId, text: 'not hex' }), { code: 'INVALID' });
  await assert.rejects(online.ui('submitDraft', { draftId: q.draftId }), { code: 'INVALID', message: 'A signature is still missing.' });
  assert.equal(online.provider.submitted.length, 0);
  // The right one still goes through afterwards.
  assert.equal((await online.ui('importSignature', { draftId: other.draftId, frames: signed.frames })).complete, true);
});

test('what the offline computer will not sign: a transaction of another network, one that needs none of its keys, a signature mistaken for a transaction', async () => {
  const offline = await signer();
  const online = await watcher();
  const q = await online.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2500000' }] });
  const { txHex, frames } = await online.ui('exportDraft', { draftId: q.draftId });
  // Half the frames: it waits for the rest and says which it has.
  const long = toFrames('tx', fromHex(txHex), { chunk: 60 });
  assert.deepEqual(await offline.ui('importTransaction', { frames: [long[2], long[0]] }), { done: false, have: [1, 3], parts: long.length });
  await assert.rejects(offline.ui('importTransaction', { frames: toFrames('sig', fromHex('a0')) }), { code: 'INVALID', message: /That is a signature, not a transaction/ });
  await assert.rejects(offline.ui('importTransaction', { text: 'hello there' }), { code: 'INVALID' });
  // Another wallet's keys: it holds none this transaction needs.
  const stranger = await harness({ provider: fakeProvider({ down: true }) });
  await stranger.ui('addTestWallets');
  await assert.rejects(stranger.ui('importTransaction', { frames }), { code: 'REFUSED', message: /holds none of the keys this transaction needs/ });
  // On mainnet with sending off, nothing is signed, carried in or not.
  await offline.ui('setNetwork', { network: 'mainnet' });
  await assert.rejects(offline.ui('importTransaction', { frames }), { code: 'REFUSED' });
  void SITE;
});
