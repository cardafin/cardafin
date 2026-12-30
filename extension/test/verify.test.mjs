// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Checking an Ed25519 signature: RFC 8032's test vectors, and every answer
// compared with Node's own verifier.

import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import test from 'node:test';

import { verifyEd25519 } from '../lib/verify.js';
import { signSeed, publicKeyOfSeed } from '../vendor/keys/ed25519.js';

const hex = (s) => Uint8Array.from(Buffer.from(s, 'hex'));

// RFC 8032 §7.1: TEST 1, TEST 2, TEST 3.
const RFC = [
  { pub: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', msg: '', sig: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b' },
  { pub: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', msg: '72', sig: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00' },
  { pub: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025', msg: 'af82', sig: '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a' },
];

const spki = (publicKey) => createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(publicKey)]), format: 'der', type: 'spki' });
const nodeVerify = (publicKey, message, signature) => {
  try {
    return verify(null, message, spki(publicKey), signature);
  } catch {
    return false;
  }
};

test('RFC 8032 test vectors verify, and agree with Node', async () => {
  for (const v of RFC) {
    assert.equal(nodeVerify(hex(v.pub), hex(v.msg), hex(v.sig)), true, 'the vector itself, by Node');
    assert.equal(await verifyEd25519(hex(v.pub), hex(v.msg), hex(v.sig)), true);
  }
});

test('one changed bit anywhere — the message, the signature, the key — does not verify', async () => {
  const v = RFC[2];
  const flip = (bytes, at) => { const b = Uint8Array.from(bytes); b[at] ^= 1; return b; };
  assert.equal(await verifyEd25519(hex(v.pub), flip(hex(v.msg), 0), hex(v.sig)), false);
  for (const at of [0, 31, 32, 63]) assert.equal(await verifyEd25519(hex(v.pub), hex(v.msg), flip(hex(v.sig), at)), false, `signature byte ${at}`);
  assert.equal(await verifyEd25519(flip(hex(v.pub), 3), hex(v.msg), hex(v.sig)), false);
  assert.equal(await verifyEd25519(hex(RFC[0].pub), hex(v.msg), hex(v.sig)), false, 'another key');
});

test('malformed input is false, never a throw', async () => {
  const v = RFC[0];
  for (const [pub, msg, sig] of [
    [hex(v.pub).subarray(1), hex(v.msg), hex(v.sig)],
    [hex(v.pub), hex(v.msg), hex(v.sig).subarray(1)],
    [new Uint8Array(32).fill(255), hex(v.msg), hex(v.sig)],
    [hex(v.pub), hex(v.msg), new Uint8Array(64).fill(255)],
    ['d75a', '', 'e556'],
    [null, null, null],
  ]) assert.equal(await verifyEd25519(pub, msg, sig), false);
});

test('signatures made by this wallet\'s own signer, and by Node, are judged as Node judges them', async () => {
  for (let i = 0; i < 12; i += 1) {
    const seed = Uint8Array.from({ length: 32 }, (_, k) => (k * 7 + i * 13) & 255);
    const message = Uint8Array.from({ length: i * 9 }, (_, k) => (k + i) & 255);
    const publicKey = await publicKeyOfSeed(seed);
    const signature = await signSeed(seed, message);
    assert.equal(nodeVerify(publicKey, message, signature), true);
    assert.equal(await verifyEd25519(publicKey, message, signature), true);
    const wrong = Uint8Array.from(signature);
    wrong[(i * 5) % 64] ^= 0x40;
    assert.equal(await verifyEd25519(publicKey, message, wrong), nodeVerify(publicKey, message, wrong));
  }
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const raw = Uint8Array.from(publicKey.export({ format: 'der', type: 'spki' }).subarray(12));
  const message = Buffer.from('a transaction body hash, say');
  assert.equal(await verifyEd25519(raw, Uint8Array.from(message), Uint8Array.from(sign(null, message, privateKey))), true);
});
