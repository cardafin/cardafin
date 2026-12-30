// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Checking an Ed25519 signature (RFC 8032), for signatures that come from
// somewhere else: a witness carried back from the computer that holds the
// keys (lib/airgap.js) is checked against the transaction before it is
// added to it. Only public values are handled here, so this needs none of
// the care a signing routine does. The curve arithmetic is lib/xpub.js's.
//
// test/verify.test.mjs: RFC 8032's test vectors, and every answer compared
// with node's own verifier.

import { ZERO, add, decodePoint, encodePoint, multiplyBase, toNumberLE } from './xpub.js';

const L = 2n ** 252n + 27742317777372353535851937790883648493n;

function multiply(point, scalar) {
  let result = ZERO;
  let p = point;
  let k = scalar;
  while (k > 0n) {
    if (k & 1n) result = add(result, p);
    p = add(p, p);
    k >>= 1n;
  }
  return result;
}

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** True only for a valid signature of `message` by `publicKey`. Malformed keys and signatures are false, never a throw. */
export async function verifyEd25519(publicKey, message, signature) {
  try {
    if (!(publicKey instanceof Uint8Array) || !(signature instanceof Uint8Array) || !(message instanceof Uint8Array)) return false;
    if (publicKey.length !== 32 || signature.length !== 64) return false;
    const a = decodePoint(publicKey);
    const r = decodePoint(signature.subarray(0, 32));
    if (!a || !r) return false;
    const s = toNumberLE(signature.subarray(32, 64));
    if (s >= L) return false;
    const data = new Uint8Array(64 + message.length);
    data.set(signature.subarray(0, 32), 0);
    data.set(publicKey, 32);
    data.set(message, 64);
    const h = toNumberLE(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-512', data))) % L;
    // [s]B = R + [h]A
    return same(encodePoint(multiplyBase(s)), encodePoint(add(r, multiply(a, h))));
  } catch {
    return false;
  }
}
