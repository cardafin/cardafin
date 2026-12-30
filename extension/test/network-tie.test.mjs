// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A transaction is signed only on the network it belongs to.
//
// The same keys sign on every network: a wallet's test-network address and
// its mainnet address differ by one nibble, not by a key. So a signature made
// while the wallet is on a test network — under a window that says "the money
// is made up" — is a valid mainnet signature if the bytes signed are a
// mainnet transaction. A site connected on a test network could build one
// that spends the same keys' real coins. The wallet therefore refuses, before
// any window opens, a transaction that says another network, that pays to or
// takes rewards from another network's addresses, or that nothing ties to
// this network at all. (docs/SECURITY-REVIEW.md, "The extension".)
//
// Every key here is a published test key.

import assert from 'node:assert/strict';
import test from 'node:test';

import { analyseTx } from '../lib/cip30.js';
import { enterpriseAddress } from '../lib/xpub.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { txHash } from '../vendor/core/tx.js';
import { toHex } from '../vendor/keys/bytes.js';
import { OWN_PHRASE, PASSWORD, harness } from './harness.mjs';
import { INPUT, STRANGER, bytes, rawTx, tx } from './txs.mjs';

const MAINNET_STRANGER = enterpriseAddress(1, '8e'.repeat(28));
const ELSEWHERE = /this transaction is for another network, so the wallet does not sign it here/;
const UNTIED = /nothing in this transaction says it is for this network/;

/** Erin's wallet on the Dev network (network id 0), connected to the site. */
async function onTestNetwork() {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const state = await h.ui('state');
  const me = state.wallets.find((w) => w.id === 'erin').accounts[0].paymentAddress;
  const [reward] = await h.page('getRewardAddresses');
  return { h, me, stakeHash: reward.slice(2), reward };
}

/** No window was opened: nothing is waiting for an answer. */
async function nothingAsked(h) {
  assert.deepEqual((await h.ui('state')).pending ?? [], []);
}

test('on a test network, a transaction that pays a mainnet address is refused before any window opens', async () => {
  const { h, stakeHash } = await onTestNetwork();
  const mainnetPayment = tx({ outputs: [{ address: MAINNET_STRANGER, assets: { lovelace: 900_000_000n } }], requiredSigners: [stakeHash] });
  await assert.rejects(h.page('signTx', mainnetPayment.hex), ELSEWHERE);
  await assert.rejects(h.page('signTx', mainnetPayment.hex, true), ELSEWHERE, 'asking for a partial signature changes nothing');
  // One mainnet output among honest ones is enough.
  const mixed = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }, { address: MAINNET_STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [stakeHash] });
  await assert.rejects(h.page('signTx', mixed.hex), ELSEWHERE);
  await nothingAsked(h);
});

test('a transaction that says it is for another network (its own network id) is refused, whatever else it holds', async () => {
  const { h, stakeHash } = await onTestNetwork();
  const says = (id, outputs) => rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, outputs], [2, 170000], [14, [bytes(stakeHash)]], [15, id]]);
  await assert.rejects(h.page('signTx', says(1, []).hex), ELSEWHERE);
  await assert.rejects(h.page('signTx', says(1, [[bytes(addressHex(STRANGER)), 1_000_000]]).hex), ELSEWHERE, 'even with a test-network address in it');
  await nothingAsked(h);
  // Saying this network is a tie: the window opens.
  const here = await h.asking('signTx', says(0, []).hex);
  await h.ui('answer', { id: here.id, approve: false });
  await assert.rejects(here.answer, { code: 2 });
});

test('rewards taken from, or collateral returned to, another network: refused', async () => {
  const { h, stakeHash, reward } = await onTestNetwork();
  const mainnetReward = `e1${reward.slice(2)}`;
  const withdrawal = rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, []], [2, 170000], [5, new Map([[bytes(mainnetReward), 5_000_000]])], [14, [bytes(stakeHash)]]]);
  await assert.rejects(h.page('signTx', withdrawal.hex), ELSEWHERE);
  const collateralReturn = rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, []], [2, 170000], [14, [bytes(stakeHash)]], [16, [bytes(addressHex(MAINNET_STRANGER)), 1_000_000]]]);
  await assert.rejects(h.page('signTx', collateralReturn.hex), ELSEWHERE);
  await nothingAsked(h);
});

test('the attack itself: no outputs to read, coins this network has never seen, the person\'s own key named as signer — refused', async () => {
  const { h, stakeHash } = await onTestNetwork();
  // What a mainnet drain looks like from a test network when it gives the address checks nothing to look at:
  // the coins it spends are the person's mainnet coins (unknown here), and everything goes to the fee or a deposit.
  const drain = tx({ inputs: [{ txHash: 'c0'.repeat(32), outputIndex: 1 }], outputs: [], fee: 900_000_000n, requiredSigners: [stakeHash] });
  await assert.rejects(h.page('signTx', drain.hex), UNTIED);
  await assert.rejects(h.page('signTx', drain.hex, true), UNTIED);
  // The same, written so that the wallet cannot read it at all.
  const unreadable = rawTx([[0, [[bytes('c0'.repeat(32)), 1]]], [1, 'not outputs'], [2, 900_000_000], [14, [bytes(stakeHash)]]]);
  await assert.rejects(h.page('signTx', unreadable.hex), UNTIED);
  await nothingAsked(h);
});

test('a coin the transaction spends that exists on this network ties it here; so does an address of this network', async () => {
  const { h, me, stakeHash } = await onTestNetwork();
  // No outputs (everything to the fee), but the coin is one this network knows: the person's own, here.
  h.provider.addresses = [me];
  h.provider.utxoList = [{ ...INPUT, address: me, assets: { lovelace: 5_000_000n } }];
  const feeOnly = await h.asking('signTx', tx({ outputs: [], fee: 5_000_000n, requiredSigners: [stakeHash] }).hex);
  await h.ui('answer', { id: feeOnly.id, approve: true });
  assert.match(await feeOnly.answer, /^a100/);
  // Unknown coins, but it pays to an address of this network: a transaction with that in it is not valid anywhere else.
  h.provider.utxoList = [];
  const paysHere = await h.asking('signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [stakeHash] }).hex);
  await h.ui('answer', { id: paysHere.id, approve: true });
  assert.match(await paysHere.answer, /^a100/);
});

test('the other way round: on mainnet, a test-network transaction is not signed either', async () => {
  const h = await harness({ mainnetSending: true });
  await h.ui('importWallet', { text: OWN_PHRASE });
  await h.ui('setNetwork', { network: 'mainnet' });
  await h.approve('enable');
  const [reward] = await h.page('getRewardAddresses');
  const stakeHash = reward.slice(2);
  await assert.rejects(h.page('signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [stakeHash] }).hex), ELSEWHERE);
  await assert.rejects(h.page('signTx', tx({ outputs: [], requiredSigners: [stakeHash] }).hex), UNTIED);
  const ok = await h.asking('signTx', tx({ outputs: [{ address: MAINNET_STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [stakeHash] }).hex);
  await h.ui('answer', { id: ok.id, approve: false });
  await assert.rejects(ok.answer, { code: 2 });
});

test('analyseTx reports the network a transaction names, and reads the body from where it really starts', () => {
  const shape = analyseTx(rawTx([[0, [[bytes(INPUT.txHash), 0]]], [1, [[bytes(addressHex(STRANGER)), 1], [bytes(addressHex(MAINNET_STRANGER)), 1], new Map([[0, bytes(addressHex(MAINNET_STRANGER))], [1, 1]])]], [2, 1], [15, 1]]).hex);
  assert.equal(shape.networkId, 1);
  assert.deepEqual(shape.addressNetworks, [0, 1, 1], 'old-style and map-style outputs alike');
  assert.equal(analyseTx(tx({}).hex).networkId, undefined);
  assert.deepEqual(analyseTx(tx({}).hex).addressNetworks, []);
  // A Byron address (type 8) says nothing about the network in its first byte: left out, not guessed.
  assert.deepEqual(analyseTx(rawTx([[0, []], [1, [[bytes('82d818582183581c' + 'ab'.repeat(28) + 'a0001a' + '00'.repeat(4)), 1]]], [2, 1]]).hex).addressNetworks, []);

  // The array around a transaction may be written with a longer header than it needs. The body is its first
  // element wherever that puts it: the hash that is signed must be the hash of the body that was shown.
  const body = new Map([[0, [[bytes(INPUT.txHash), 0]]], [1, []], [2, 170000]]);
  const bodyBytes = encodeCbor(body);
  const rest = encodeCbor([new Map(), true, null]).slice(1); // the three other elements, without their own array header
  for (const header of [[0x84], [0x98, 0x04], [0x99, 0x00, 0x04], [0x9a, 0x00, 0x00, 0x00, 0x04], [0x9b, 0, 0, 0, 0, 0, 0, 0, 0x04]]) {
    const whole = Uint8Array.from([...header, ...bodyBytes, ...rest]);
    assert.equal(analyseTx(toHex(whole)).hash, txHash(bodyBytes), `array header ${toHex(Uint8Array.from(header))}`);
  }
  assert.throws(() => analyseTx('a0'), /does not decode|\[body, witnesses, valid, aux\]/);
});

/** The bytes of a bech32 address, in hex. */
function addressHex(address) {
  const ALPHABET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l';
  const data = address.slice(address.lastIndexOf('1') + 1, -6);
  let acc = 0;
  let bits = 0;
  const out = [];
  for (const c of data) {
    acc = (acc << 5) | ALPHABET.indexOf(c);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out.push((acc >> bits) & 0xff);
    }
  }
  return toHex(Uint8Array.from(out));
}
