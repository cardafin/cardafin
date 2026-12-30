// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The public side agrees with the private side: every key hash and address
// lib/xpub.js derives from an account public key is the one vendor/keys
// derives from the secret, and the ones CML derived for "abandon … art".

import assert from 'node:assert/strict';
import test from 'node:test';

import { mnemonicToEntropy } from '../vendor/keys/bip39.js';
import { toHex } from '../vendor/keys/bytes.js';
import { createHdWallet } from '../vendor/keys/cip30.js';
import { hdAccount } from '../vendor/keys/hd.js';
import { ROLE, accountView, acctXvk, baseAddress, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { OWN_PHRASE, phraseOf } from './harness.mjs';

test('known answers: the account key of "abandon … art" and its stake address (as CML derives them)', async () => {
  const account = await hdAccount(await mnemonicToEntropy(OWN_PHRASE), 0);
  assert.equal(account.publicKeyHex, 'b3f8aad750c8f498d2882d1ecd74bf550e81870e89acaed82e8e10ef5871887091286d601ecfe0aafc2121154db787bf489ccf35c6b5db5d60096052c8b34c2f');
  const view = accountView(account.publicKeyHex);
  assert.equal(await view.reward(0), 'stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg');
  assert.match(acctXvk(account.publicKeyHex), /^acct_xvk1/);
});

test('public derivation gives the hashes private derivation gives, on every chain', async () => {
  for (const [id, index] of [['alice', 0], ['alice', 1], ['erin', 3]]) {
    const account = await hdAccount(await mnemonicToEntropy(phraseOf(id)), index);
    const view = accountView(account.publicKeyHex);
    assert.equal(await view.stakeHash(), toHex((await account.stakeKey()).keyHash));
    for (const [role, i] of [[ROLE.external, 0], [ROLE.external, 7], [ROLE.internal, 0], [ROLE.internal, 33], [ROLE.external, 99]]) {
      assert.equal(await view.hashAt(role, i), toHex((await account.key(role, i)).keyHash), `${id}/${index} ${role}/${i}`);
    }
  }
});

test('addresses: base, enterprise and reward are the ones the signing code signs for', async () => {
  const entropy = await mnemonicToEntropy(phraseOf('erin'));
  for (const networkId of [0, 1]) {
    const wallet = await createHdWallet(entropy, 0, networkId);
    const view = accountView(wallet.accountPublicKeyHex);
    assert.equal(await view.base(networkId, ROLE.external, 0), wallet.paymentAddress);
    assert.equal(await view.reward(networkId), wallet.rewardAddress);
    assert.equal(rewardAddress(networkId, wallet.keyHashHex), wallet.rewardAddress);
    const enterprise = enterpriseAddress(networkId, await view.hashAt(ROLE.external, 5));
    assert.equal((await wallet.keyFor(enterprise)).kind, 'enterprise');
    assert.equal((await wallet.keyFor(baseAddress(networkId, await view.hashAt(ROLE.internal, 2), wallet.keyHashHex))).kind, 'payment');
  }
  // The screenshots show Erin's first account: these are its addresses.
  const erin = await createHdWallet(entropy, 0, 0);
  assert.equal(erin.rewardAddress, 'stake_test1uqpuujlq5w7w5dvl5z20n2a4l9jlfz8cw4yf50m5y0wtvwqxmfq57');
  assert.match(erin.paymentAddress, /^addr_test1qzz2qa4ujvwt2kxe.*uqr4lhmy$/);
});

test('locate finds a key by its hash, and says nothing for a stranger\'s', async () => {
  const account = await hdAccount(await mnemonicToEntropy(phraseOf('bob')), 0);
  const view = accountView(account.publicKeyHex);
  assert.deepEqual(await view.locate(toHex((await account.stakeKey()).keyHash)), { role: ROLE.stake, index: 0 });
  assert.deepEqual(await view.locate(toHex((await account.key(ROLE.internal, 41)).keyHash)), { role: ROLE.internal, index: 41 });
  assert.deepEqual(await view.locate(toHex((await account.key(ROLE.external, 3)).keyHash)), { role: ROLE.external, index: 3 });
  assert.equal(await view.locate('ab'.repeat(28)), undefined);
  // The window bounds how far it looks, not what it already knows.
  const other = await hdAccount(await mnemonicToEntropy(phraseOf('bob')), 1);
  assert.equal(await accountView(other.publicKeyHex).locate(toHex((await other.key(ROLE.external, 60)).keyHash), 20), undefined, 'outside the window asked for');
  assert.deepEqual(await accountView(other.publicKeyHex).locate(toHex((await other.key(ROLE.external, 60)).keyHash)), { role: ROLE.external, index: 60 });
});
