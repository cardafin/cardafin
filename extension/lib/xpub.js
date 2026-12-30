// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The public side of an account: from its account public key (public key ‖
// chain code, 64 bytes, what CIP-5 calls acct_xvk) to the key hash and the
// address at any role/index, with no private key anywhere. This is what lets
// the wallet show addresses, answer a site's read calls and find which of its
// keys a transaction names while it is locked.
//
// Soft derivation is BIP32-Ed25519 (Khovratovich & Law) as Cardano uses it:
//   Z = HMAC-SHA512(chainCode, 0x02 ‖ A ‖ le32(i))     A' = A + 8·ZL[0..28]·B
//   c = HMAC-SHA512(chainCode, 0x03 ‖ A ‖ le32(i))     chainCode' = c[32..64]
// test/xpub.test.mjs checks every hash here against the private derivation in
// vendor/keys/hd.js, which interop/hd.interop.mjs checks against CML.

import { blake2b224 } from '../vendor/keys/blake2b.js';
import { encode as encodeBech32 } from '../vendor/keys/bech32.js';
import { concat, fromHex, toHex } from '../vendor/keys/bytes.js';

// Role 3 is the DRep key of the account (CIP-105), index 0: what CIP-95's getPubDRepKey answers with.
export const ROLE = { external: 0, internal: 1, stake: 2, drep: 3 };

const P = 2n ** 255n - 19n;
const D = 37095705934669439343138083508754565189542113879843219016388785533085940283555n;
const SQRT_M1 = 19681161376707505956807079304988542015446066515923890162744021073123829784752n;
const GX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;
const GY = 46316835694926478169428394003475163141307993866256225615783033603165251855960n;

const mod = (a) => {
  const r = a % P;
  return r >= 0n ? r : r + P;
};

function pow(base, exp) {
  let result = 1n;
  let b = mod(base);
  let e = exp;
  while (e > 0n) {
    if (e & 1n) result = (result * b) % P;
    b = (b * b) % P;
    e >>= 1n;
  }
  return result;
}

export const ZERO = { X: 0n, Y: 1n, Z: 1n, T: 0n };
const BASE = { X: GX, Y: GY, Z: 1n, T: mod(GX * GY) };

// add-2008-hwcd-3: unified, so it doubles too.
export function add(p, q) {
  const a = mod((p.Y - p.X) * (q.Y - q.X));
  const b = mod((p.Y + p.X) * (q.Y + q.X));
  const c = mod(p.T * 2n * D * q.T);
  const d = mod(p.Z * 2n * q.Z);
  const e = b - a;
  const f = d - c;
  const g = d + c;
  const h = b + a;
  return { X: mod(e * f), Y: mod(g * h), Z: mod(f * g), T: mod(e * h) };
}

// TABLE[w][j] = j · 16^w · B: k·B in at most 64 additions.
let TABLE;
export function multiplyBase(k) {
  if (!TABLE) {
    TABLE = [];
    let start = BASE;
    for (let w = 0; w < 64; w += 1) {
      const row = [ZERO];
      for (let j = 1; j < 16; j += 1) row.push(add(row[j - 1], start));
      TABLE.push(row);
      start = add(row[15], start);
    }
  }
  let result = ZERO;
  let rest = k;
  for (let w = 0; w < 64 && rest > 0n; w += 1) {
    const nibble = Number(rest & 15n);
    if (nibble !== 0) result = add(result, TABLE[w][nibble]);
    rest >>= 4n;
  }
  return result;
}

export function toNumberLE(bytes) {
  let n = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) n = (n << 8n) | BigInt(bytes[i]);
  return n;
}

export function encodePoint(p) {
  const zInv = pow(p.Z, P - 2n);
  const x = mod(p.X * zInv);
  let y = mod(p.Y * zInv);
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(y & 0xffn);
    y >>= 8n;
  }
  if (x & 1n) out[31] |= 0x80;
  return out;
}

export function decodePoint(bytes) {
  if (bytes.length !== 32) return undefined;
  const sign = bytes[31] >> 7;
  const yBytes = Uint8Array.from(bytes);
  yBytes[31] &= 0x7f;
  const y = toNumberLE(yBytes);
  if (y >= P) return undefined;
  const y2 = mod(y * y);
  const u = mod(y2 - 1n);
  const v = mod(D * y2 + 1n);
  const v3 = mod(v * v * v);
  let x = mod(u * v3 * pow(u * v3 * v3 * v, (P - 5n) / 8n));
  const vx2 = mod(v * x * x);
  if (vx2 !== u) {
    if (vx2 === mod(-u)) x = mod(x * SQRT_M1);
    else return undefined;
  }
  if (x === 0n && sign === 1) return undefined;
  if (Number(x & 1n) !== sign) x = mod(-x);
  return { X: x, Y: y, Z: 1n, T: mod(x * y) };
}

async function hmacSha512(key, data) {
  const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
  return new Uint8Array(await globalThis.crypto.subtle.sign('HMAC', k, data));
}

function le32(i) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, i >>> 0, true);
  return out;
}

/** { publicKey, chainCode } → its soft child at `index`. */
export async function derivePublicChild(parent, index) {
  if (!Number.isInteger(index) || index < 0 || index >= 0x80000000) throw new Error('public derivation is for soft indices');
  const a = decodePoint(parent.publicKey);
  if (!a) throw new Error('not a curve point');
  const data = (tag) => concat(Uint8Array.of(tag), parent.publicKey, le32(index));
  const z = await hmacSha512(parent.chainCode, data(0x02));
  const c = await hmacSha512(parent.chainCode, data(0x03));
  const child = add(a, multiplyBase(8n * toNumberLE(z.slice(0, 28))));
  return { publicKey: encodePoint(child), chainCode: c.slice(32, 64) };
}

export function parseXpub(hex) {
  const bytes = fromHex(String(hex ?? ''));
  if (bytes.length !== 64) throw new Error('an account public key is 64 bytes');
  return { publicKey: bytes.slice(0, 32), chainCode: bytes.slice(32, 64) };
}

const HRP = { payment: ['addr_test', 'addr'], stake: ['stake_test', 'stake'] };

export function baseAddress(networkId, paymentHashHex, stakeHashHex) {
  return encodeBech32(HRP.payment[networkId], concat(Uint8Array.of(0x00 | networkId), fromHex(paymentHashHex), fromHex(stakeHashHex)));
}

export function enterpriseAddress(networkId, paymentHashHex) {
  return encodeBech32(HRP.payment[networkId], concat(Uint8Array.of(0x60 | networkId), fromHex(paymentHashHex)));
}

export function rewardAddress(networkId, stakeHashHex) {
  return encodeBech32(HRP.stake[networkId], concat(Uint8Array.of(0xe0 | networkId), fromHex(stakeHashHex)));
}

/** The account key as wallets export it: acct_xvk1… */
export const acctXvk = (xpubHex) => encodeBech32('acct_xvk', fromHex(xpubHex));

const views = new Map();

/**
 * One account seen from its public key. Key hashes are derived on demand and
 * kept (they are public), so the second question about a key is free.
 */
export function accountView(xpubHex) {
  if (views.has(xpubHex)) return views.get(xpubHex);
  const root = parseXpub(xpubHex);
  const roles = new Map();
  const hashes = new Map();
  const found = new Map(); // key hash hex -> { role, index }
  const scanned = { [ROLE.external]: 0, [ROLE.internal]: 0 };
  const roleKey = (role) => {
    if (!roles.has(role)) roles.set(role, derivePublicChild(root, role));
    return roles.get(role);
  };
  async function hashAt(role, index) {
    const id = `${role}/${index}`;
    if (!hashes.has(id)) {
      hashes.set(id, roleKey(role).then((k) => derivePublicChild(k, index)).then((k) => {
        const hex = toHex(blake2b224(k.publicKey));
        found.set(hex, { role, index });
        return hex;
      }));
    }
    return hashes.get(id);
  }
  const view = {
    xpubHex,
    hashAt,
    stakeHash: () => hashAt(ROLE.stake, 0),
    drepHash: () => hashAt(ROLE.drep, 0),
    /** The 32-byte public key at role/index, hex (what CIP-95 hands a site: public keys, never an account key). */
    async publicKeyAt(role, index) {
      return toHex((await derivePublicChild(await roleKey(role), index)).publicKey);
    },
    async enterprise(networkId, role, index) {
      return enterpriseAddress(networkId, await hashAt(role, index));
    },
    /** Where the key with this hash sits, looking at the stake key and the first `window` payment keys of each chain. */
    async locate(hashHex, window = 100) {
      const wanted = String(hashHex).toLowerCase();
      await hashAt(ROLE.stake, 0);
      if (found.has(wanted)) return found.get(wanted);
      for (let i = Math.min(scanned[ROLE.external], scanned[ROLE.internal]); i < window; i += 1) {
        const a = await hashAt(ROLE.external, i);
        const b = await hashAt(ROLE.internal, i);
        scanned[ROLE.external] = scanned[ROLE.internal] = i + 1;
        if (a === wanted || b === wanted) return found.get(wanted);
      }
      return found.get(wanted);
    },
    async base(networkId, role, index) {
      return baseAddress(networkId, await hashAt(role, index), await hashAt(ROLE.stake, 0));
    },
    async reward(networkId) {
      return rewardAddress(networkId, await hashAt(ROLE.stake, 0));
    },
  };
  views.set(xpubHex, view);
  return view;
}
