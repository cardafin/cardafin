// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Known answers for the keys: the Icarus master key (CIP-3) with and without
// a passphrase, the CIP-1852 accounts and their addresses as CML derives
// them (test/vectors.mjs), 12-, 15- and 24-word phrases, the checksum and
// the word list — and what a passphrase ("25th word") changes.

import assert from 'node:assert/strict';
import test from 'node:test';

import { PHRASE_LENGTHS, cleanPassphrase, identifySecret, newWords, walletFrom, withKeys } from '../lib/wallets.js';
import { ROLE, accountView, baseAddress, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { verifyEd25519 } from '../lib/verify.js';
import { masterKeyFromEntropy } from '../vendor/keys/bip32.js';
import { mnemonicToEntropy } from '../vendor/keys/bip39.js';
import { toHex } from '../vendor/keys/bytes.js';
import { OWN_PHRASE, PASSWORD, harness } from './harness.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

// CIP-3, "Icarus" test vectors (https://cips.cardano.org/cip/CIP-3): the 15-word phrase, its entropy, and the root key
// without a passphrase and with the passphrase "foo".
const CIP3 = {
  phrase: 'eight country switch draw meat scout mystery blade tip drift useless good keep usage title',
  entropy: '46e62370a138a182a498b8e2885bc032379ddf38',
  root: 'c065afd2832cd8b087c4d9ab7011f481ee1e0721e78ea5dd609f3ab3f156d245d176bd8fd4ec60b4731c3918a2a72a0226c0cd119ec35b47e4d55884667f552a23f7fdcd4a10c6cd2c7393ac61d877873e248f417634aa3d812af327ffe9d620',
  rootFoo: '70531039904019351e1afb361cd1b312a4d0565d4ff9f8062d38acf4b15cce41d7b5738d9c893feea55512a3004acb0d222c35d3e3d5cde943a15a9824cbac59443cf67e589614076ba01e354b1a432e0e6db3b59e37fc56b5fb0222970a010e',
};
const rootHex = (k) => toHex(k.kL) + toHex(k.kR) + toHex(k.chainCode);

test('known answer (CIP-3, Icarus): the root key of the published phrase, without and with a passphrase', async () => {
  const entropy = await mnemonicToEntropy(CIP3.phrase);
  assert.equal(toHex(entropy), CIP3.entropy);
  assert.equal(rootHex(await masterKeyFromEntropy(entropy, '')), CIP3.root);
  assert.equal(rootHex(await masterKeyFromEntropy(entropy, 'foo')), CIP3.rootFoo);
});

test('known answer (CIP-1852, as CML derives): account keys, stake, payment, change and enterprise addresses, on both networks', async () => {
  const { record } = await walletFrom(await identifySecret(PHRASE), { name: 'v', accountsInUse: 2 });
  for (const expected of ACCOUNTS) {
    const account = record.accounts.find((a) => a.index === expected.index);
    assert.equal(account.xpubHex, expected.accountPublicKeyHex, `m/1852'/1815'/${expected.index}'`);
    const view = accountView(account.xpubHex);
    for (const networkId of [0, 1]) {
      const n = expected.networks[networkId];
      assert.equal(rewardAddress(networkId, await view.stakeHash()), n.reward);
      assert.equal(await view.base(networkId, ROLE.external, 0), n.first);
      assert.equal(await view.base(networkId, ROLE.external, 3), n.external3);
      assert.equal(await view.base(networkId, ROLE.internal, 0), n.change0);
      assert.equal(enterpriseAddress(networkId, await view.hashAt(ROLE.external, 5)), n.enterprise5);
      assert.equal(baseAddress(networkId, account.paymentKeyHashHex, account.stakeKeyHashHex), n.first);
    }
  }
});

test('phrases: 12, 15 and 24 words are made and read; the checksum and the word list are checked; anything else is refused with why', async () => {
  assert.deepEqual(PHRASE_LENGTHS, [12, 15, 24]);
  for (const count of PHRASE_LENGTHS) {
    const words = await newWords(count);
    assert.equal(words.length, count);
    const found = await identifySecret(words.join(' '));
    assert.deepEqual([found.type, found.words, found.entropy.length], ['phrase', count, (count / 3) * 4]);
    assert.notDeepEqual(await newWords(count), words, 'a new one every time');
  }
  await assert.rejects(newWords(13), { code: 'INVALID' });
  await assert.rejects(newWords(18), { code: 'INVALID' }, 'read, but not made');
  assert.equal((await identifySecret(CIP3.phrase)).words, 15);
  const twelve = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
  assert.equal((await identifySecret(twelve)).words, 12);
  await assert.rejects(identifySecret(twelve.replace(/about$/, 'abandon')), /checksum does not match/);
  await assert.rejects(identifySecret(twelve.replace('abandon', 'abandom')), /not in the BIP-39 word list: abandom/);
  await assert.rejects(identifySecret(`${twelve} abandon`), /12, 15, 18, 21 or 24 words; this has 13/);
  // However it was copied: numbered, on lines, with commas, in capitals.
  const copied = twelve.split(' ').map((w, i) => `${i + 1}. ${w.toUpperCase()}`).join(',\n');
  assert.deepEqual((await identifySecret(copied)).entropy, (await identifySecret(twelve)).entropy);
});

test('a passphrase ("25th word") makes the same words another wallet: other keys, other addresses — and it signs with those', async () => {
  const found = await identifySecret(CIP3.phrase);
  const plain = await walletFrom(found, { name: 'plain' });
  const withPass = await walletFrom(found, { name: 'passphrase', passphrase: 'foo' });
  assert.notEqual(withPass.record.accounts[0].xpubHex, plain.record.accounts[0].xpubHex);
  assert.equal(withPass.record.passphrase, true);
  assert.equal(plain.record.passphrase, undefined);
  assert.deepEqual(withPass.payload, { entropyHex: CIP3.entropy, passphrase: 'foo' });
  // The account key is the one the CIP-3 root key ("foo") leads to: derived here a second way, from that root key itself.
  const { hdAccount } = await import('../vendor/keys/hd.js');
  const k = await masterKeyFromEntropy(found.entropy, 'foo');
  assert.equal(rootHex(k), CIP3.rootFoo);
  assert.equal((await hdAccount({ master: k }, 0)).publicKeyHex, withPass.record.accounts[0].xpubHex);
  // And the private side signs with the key the public record names.
  const view = accountView(withPass.record.accounts[0].xpubHex);
  const body = new Uint8Array(32).fill(9);
  const [[publicKey, signature]] = await withKeys(withPass.record, withPass.payload, (keys) => keys.witness(body, [{ account: 0, role: ROLE.external, index: 2 }]));
  assert.equal(toHex(publicKey), await view.publicKeyAt(ROLE.external, 2));
  assert.equal(await verifyEd25519(publicKey, body, signature), true);
  // What a passphrase may be.
  assert.equal(cleanPassphrase(''), '');
  assert.equal(cleanPassphrase(undefined), '');
  assert.equal(cleanPassphrase('café'), 'café', 'normalised as BIP-39 says (NFKD)');
  assert.throws(() => cleanPassphrase('x'.repeat(257)), { code: 'INVALID' });
  assert.throws(() => cleanPassphrase(42), { code: 'INVALID' });
  await assert.rejects(walletFrom(await identifySecret('ab'.repeat(32)), { passphrase: 'foo' }), { code: 'INVALID', message: 'Only a recovery phrase takes a passphrase.' });
});

test('in the wallet: a phrase with a passphrase is its own wallet beside the same phrase without; the passphrase is kept encrypted and shown only with the words, after the password', async () => {
  const h = await harness();
  const a = await h.ui('importWallet', { text: OWN_PHRASE, name: 'Everyday' });
  const b = await h.ui('importWallet', { text: OWN_PHRASE, name: 'Hidden', passphrase: 'correct battery' });
  const s = await h.ui('state');
  assert.deepEqual(s.wallets.map((w) => [w.name, w.passphrase]), [['Everyday', false], ['Hidden', true]]);
  assert.notEqual(s.wallets[0].accounts[0].stakeAddress, s.wallets[1].accounts[0].stakeAddress);
  await assert.rejects(h.ui('importWallet', { text: OWN_PHRASE, passphrase: 'correct battery' }), { code: 'INVALID', message: 'This wallet is already here, as “Hidden”.' });
  assert.ok(!JSON.stringify(await h.storage.get(null)).includes('correct battery') && !JSON.stringify(await h.session.get(null)).includes('correct battery'));
  assert.ok(!JSON.stringify(await h.stored()).includes('correct battery'), 'not even in the decrypted state: only inside the wallet\'s own sealed secret');
  assert.deepEqual(await h.ui('revealWords', { walletId: a.walletId, password: PASSWORD }), { words: OWN_PHRASE.split(' '), passphrase: null });
  assert.deepEqual(await h.ui('revealWords', { walletId: b.walletId, password: PASSWORD }), { words: OWN_PHRASE.split(' '), passphrase: 'correct battery' });
  await assert.rejects(h.ui('revealWords', { walletId: b.walletId, password: 'not it at all' }), { code: 'BAD_PASSWORD' });
  // A new wallet of 12 or 15 words, with a passphrase, straight from the form.
  const { words } = await h.ui('newPhrase', { words: 15 });
  assert.equal(words.length, 15);
  const c = await h.ui('createWallet', { words, name: 'Fifteen', passphrase: 'x' });
  assert.equal(c.state.wallets.find((w) => w.id === c.walletId).passphrase, true);
  await assert.rejects(h.ui('newPhrase', { words: 20 }), { code: 'INVALID' });
});
