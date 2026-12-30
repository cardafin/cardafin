// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The pieces of the dApp connector (CIP-30) that have no state in them: its
// errors, the CBOR a site sends and expects, pagination and coin selection.
// lib/service.js holds the methods themselves.
//
// Values are hex: addresses as their raw bytes, balances as a CBOR Value,
// UTxOs as CBOR TransactionUnspentOutput — encoded with the vendored core.
// Errors are CIP-30's: { code, info } (PaginateError: { maxSize }), which
// content/inject.js hands to the page.
//
// Decoding a dApp's transaction needs more of CBOR than core/cbor.ts (COSE
// only) or core/tx.ts (payments and mints only) will read — certificates,
// withdrawals, collateral, Plutus fields — so a small general reader is here.
// It reads; it never re-encodes: the body hash is over the bytes as sent.

import { blake2b } from '../vendor/core/blake2b.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { encodeOutput, encodeWitnessSet } from '../vendor/core/tx.js';
import { concat, fromHex, toHex } from '../vendor/keys/bytes.js';
import { addressBytes } from '../vendor/keys/cip30.js';

export const APIErrorCode = { InvalidRequest: -1, InternalError: -2, Refused: -3, AccountChange: -4 };
export const TxSignErrorCode = { ProofGeneration: 1, UserDeclined: 2 };
export const DataSignErrorCode = { ProofGeneration: 1, AddressNotPK: 2, UserDeclined: 3 };
export const TxSendErrorCode = { Refused: 1, Failure: 2 };

export class Cip30Error extends Error {
  constructor(kind, code, info, extra = {}) {
    super(info);
    this.name = kind;
    this.kind = kind;
    this.code = code;
    this.info = info;
    Object.assign(this, extra);
  }

  toWire() {
    if (this.kind === 'PaginateError') return { maxSize: this.maxSize };
    return { code: this.code, info: this.info };
  }
}

export const apiError = (code, info) => new Cip30Error('APIError', code, info);
export const invalid = (info) => apiError(APIErrorCode.InvalidRequest, info);

/** Any thrown thing -> what the page receives. Never more than a code and a sentence. */
export function toWireError(error) {
  if (error instanceof Cip30Error) return error.toWire();
  return { code: APIErrorCode.InternalError, info: 'the wallet could not answer' };
}

// --- a general CBOR reader -------------------------------------------------------------------

class CborError extends Error {}

/** Read one item at `pos`: { value, start, end }. Ints are bigint; maps are { map: [[k, v]] }; tags { tag, value }. */
export function readCbor(bytes, pos = 0, depth = 0) {
  if (depth > 64) throw new CborError('nested too deep');
  const start = pos;
  if (pos >= bytes.length) throw new CborError('truncated');
  const initial = bytes[pos++];
  const major = initial >> 5;
  const info = initial & 31;

  const readArg = () => {
    if (info < 24) return BigInt(info);
    const size = { 24: 1, 25: 2, 26: 4, 27: 8 }[info];
    if (!size) throw new CborError('bad length');
    if (pos + size > bytes.length) throw new CborError('truncated');
    let n = 0n;
    for (let i = 0; i < size; i += 1) n = (n << 8n) | BigInt(bytes[pos++]);
    return n;
  };
  const len = (n) => {
    if (n > BigInt(bytes.length)) throw new CborError('truncated');
    return Number(n);
  };

  if (major === 0) return { value: readArg(), start, end: pos };
  if (major === 1) return { value: -1n - readArg(), start, end: pos };
  if (major === 2 || major === 3) {
    let data;
    if (info === 31) {
      const chunks = [];
      while (bytes[pos] !== 0xff) {
        const c = readCbor(bytes, pos, depth + 1);
        if (!(c.value instanceof Uint8Array) && typeof c.value !== 'string') throw new CborError('bad chunk');
        chunks.push(typeof c.value === 'string' ? new TextEncoder().encode(c.value) : c.value);
        pos = c.end;
        if (pos >= bytes.length) throw new CborError('truncated');
      }
      pos += 1;
      data = concat(...chunks);
    } else {
      const n = len(readArg());
      if (pos + n > bytes.length) throw new CborError('truncated');
      data = bytes.slice(pos, pos + n);
      pos += n;
    }
    return { value: major === 2 ? data : new TextDecoder().decode(data), start, end: pos };
  }
  if (major === 4 || major === 5) {
    const items = [];
    const count = info === 31 ? Infinity : len(readArg()) * (major === 5 ? 2 : 1);
    while (items.length < count) {
      if (count === Infinity && bytes[pos] === 0xff) {
        pos += 1;
        break;
      }
      const item = readCbor(bytes, pos, depth + 1);
      items.push(item.value);
      pos = item.end;
    }
    if (major === 4) return { value: items, start, end: pos };
    const map = [];
    for (let i = 0; i < items.length; i += 2) map.push([items[i], items[i + 1]]);
    return { value: { map }, start, end: pos };
  }
  if (major === 6) {
    const tag = Number(readArg());
    const inner = readCbor(bytes, pos, depth + 1);
    return { value: { tag, value: inner.value }, start, end: inner.end };
  }
  if (info === 20) return { value: false, start, end: pos };
  if (info === 21) return { value: true, start, end: pos };
  if (info === 22 || info === 23) return { value: null, start, end: pos };
  throw new CborError('unsupported CBOR item');
}

export const isMap = (v) => Boolean(v) && typeof v === 'object' && Array.isArray(v.map);
export const mapGet = (m, key) => m.map.find(([k]) => k === BigInt(key))?.[1];
export const setItems = (v) => (Array.isArray(v) ? v : v && v.tag === 258 && Array.isArray(v.value) ? v.value : []);

export function hexArg(value, what) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(value)) throw invalid(`${what} must be hex`);
  return fromHex(value);
}

/** A CBOR Value (coin / [coin, multiasset]) -> { unit: bigint }. */
export function decodeValue(hex) {
  const bytes = hexArg(hex, 'amount');
  let item;
  try {
    item = readCbor(bytes);
  } catch {
    throw invalid('amount is not CBOR');
  }
  if (item.end !== bytes.length) throw invalid('amount has trailing bytes');
  const v = item.value;
  if (typeof v === 'bigint') return { lovelace: v };
  if (!Array.isArray(v) || typeof v[0] !== 'bigint' || !isMap(v[1])) throw invalid('amount is a coin or [coin, multiasset]');
  const out = { lovelace: v[0] };
  for (const [policy, names] of v[1].map) {
    if (!(policy instanceof Uint8Array) || policy.length !== 28 || !isMap(names)) throw invalid('a malformed multiasset');
    for (const [name, qty] of names.map) {
      if (!(name instanceof Uint8Array) || typeof qty !== 'bigint') throw invalid('a malformed asset');
      out[toHex(policy) + toHex(name)] = qty;
    }
  }
  return out;
}

const bigAssets = (assets) => Object.fromEntries(Object.entries(assets ?? {}).map(([u, q]) => [u, BigInt(q)]).filter(([, q]) => q !== 0n));

/** { unit: bigint } -> CBOR Value hex (the value half of a core-encoded output). */
export function encodeValue(assets, address) {
  const output = encodeOutput({ address, assets: { lovelace: 0n, ...bigAssets(assets) } });
  const prefix = 1 + encodeCbor(addressBytes(address)).length;
  return toHex(output.slice(prefix));
}

/**
 * A core Utxo -> CBOR TransactionUnspentOutput hex: [[tx_id, index], output].
 * A coin that carries a datum (a contract's pay-out is marked with an inline
 * one) is written in the map form with it — { 0: address, 1: value,
 * 2: [1, #6.24(datum)] } or 2: [0, datum hash] — so a site is handed the coin
 * as it is on chain; any other coin is the plain [address, value].
 */
export function encodeUtxo(utxo) {
  const input = encodeCbor([fromHex(utxo.txHash), Number(utxo.outputIndex)]);
  const assets = bigAssets(utxo.assets);
  const inline = typeof utxo.inlineDatum === 'string' && /^([0-9a-fA-F]{2})+$/.test(utxo.inlineDatum) ? fromHex(utxo.inlineDatum) : null;
  const hash = !inline && typeof utxo.datumHash === 'string' && /^[0-9a-fA-F]{64}$/.test(utxo.datumHash) ? fromHex(utxo.datumHash) : null;
  if (!inline && !hash) return toHex(concat(Uint8Array.of(0x82), input, encodeOutput({ address: utxo.address, assets })));
  const address = encodeCbor(addressBytes(utxo.address));
  const value = fromHex(encodeValue(assets, utxo.address));
  const datum = inline ? concat(Uint8Array.of(0x82, 0x01, 0xd8, 0x18), encodeCbor(inline)) : concat(Uint8Array.of(0x82, 0x00), encodeCbor(hash));
  return toHex(concat(Uint8Array.of(0x82), input, Uint8Array.of(0xa3, 0x00), address, Uint8Array.of(0x01), value, Uint8Array.of(0x02), datum));
}

/**
 * What a transaction asks of its signers. Reads the body as sent: its hash,
 * inputs, collateral, required signers, and the key credentials its
 * certificates and withdrawals name.
 */
export function analyseTx(txHex) {
  const bytes = hexArg(txHex, 'tx');
  let top;
  let body;
  try {
    top = readCbor(bytes);
    if (top.end !== bytes.length || !Array.isArray(top.value) || top.value.length < 3) throw new CborError('a transaction is [body, witnesses, valid, aux]');
    // Where the first element starts: after the array's own header, which is 1, 2, 3, 5 or 9 bytes long.
    // (Read from anywhere else, the bytes hashed and signed would not be the body that was shown.)
    const head = bytes[0];
    const first = head === 0x9f || (head >= 0x80 && head <= 0x97) ? 1 : head === 0x98 ? 2 : head === 0x99 ? 3 : head === 0x9a ? 5 : head === 0x9b ? 9 : 0;
    if (first === 0) throw new CborError('a transaction is [body, witnesses, valid, aux]');
    body = readCbor(bytes, first);
  } catch (error) {
    throw invalid(`the transaction does not decode (${error.message})`);
  }
  if (!isMap(body.value)) throw invalid('a transaction body is a map');
  const bodyBytes = bytes.slice(body.start, body.end);
  const ref = (i) => {
    if (!Array.isArray(i) || !(i[0] instanceof Uint8Array) || typeof i[1] !== 'bigint') throw invalid('an input is [tx id, index]');
    return { txHash: toHex(i[0]), outputIndex: Number(i[1]) };
  };
  const credHash = (cred) => (Array.isArray(cred) && cred[0] === 0n && cred[1] instanceof Uint8Array ? toHex(cred[1]) : undefined);
  const stakeHashes = new Set();
  // Governance (Conway): the DRep credentials its certificates name (16 register, 17 retire, 18 update) and the key
  // voters of its votes (body field 19). A wallet that holds one of these keys signs with it (CIP-95).
  const drepHashes = new Set();
  for (const cert of setItems(mapGet(body.value, 4))) {
    // [0, cred] (old registration) needs no witness; every other stake certificate names its credential second.
    if (Array.isArray(cert) && cert[0] !== 0n && typeof cert[0] === 'bigint' && cert[0] <= 14n) {
      const h = credHash(cert[1]);
      if (h) stakeHashes.add(h);
    }
    if (Array.isArray(cert) && typeof cert[0] === 'bigint' && cert[0] >= 16n && cert[0] <= 18n) {
      const h = credHash(cert[1]);
      if (h) drepHashes.add(h);
    }
  }
  const votes = mapGet(body.value, 19);
  if (isMap(votes)) {
    for (const [voter] of votes.map) {
      // [0 committee key | 2 DRep key | 4 pool key, hash]: a key that must sign the vote.
      if (Array.isArray(voter) && (voter[0] === 0n || voter[0] === 2n || voter[0] === 4n) && voter[1] instanceof Uint8Array && voter[1].length === 28) drepHashes.add(toHex(voter[1]));
    }
  }
  const withdrawals = mapGet(body.value, 5);
  if (isMap(withdrawals)) {
    for (const [addr] of withdrawals.map) {
      if (addr instanceof Uint8Array && addr.length === 29 && addr[0] >> 4 === 0x0e) stakeHashes.add(toHex(addr.subarray(1)));
    }
  }
  const fee = mapGet(body.value, 2);
  // Which network the transaction says it is for: its own network id (field 15), if it carries one, and the
  // network written into every Shelley address it pays to or takes rewards from (the low half of the first byte).
  // Byron addresses say nothing here and are left out.
  const networkOfAddress = (addr) => {
    if (!(addr instanceof Uint8Array) || addr.length === 0) return undefined;
    const type = addr[0] >> 4;
    return type <= 7 || type === 14 || type === 15 ? addr[0] & 0x0f : undefined;
  };
  const addressNetworks = [];
  for (const output of setItems(mapGet(body.value, 1))) {
    const n = networkOfAddress(isMap(output) ? mapGet(output, 0) : Array.isArray(output) ? output[0] : undefined);
    if (n !== undefined) addressNetworks.push(n);
  }
  for (const extra of [mapGet(body.value, 16)]) {
    // The collateral return is an output too.
    const n = networkOfAddress(isMap(extra) ? mapGet(extra, 0) : Array.isArray(extra) ? extra[0] : undefined);
    if (n !== undefined) addressNetworks.push(n);
  }
  if (isMap(withdrawals)) {
    for (const [addr] of withdrawals.map) {
      const n = networkOfAddress(addr);
      if (n !== undefined) addressNetworks.push(n);
    }
  }
  const declared = mapGet(body.value, 15);
  return {
    hash: toHex(blake2b(bodyBytes, 32)),
    networkId: typeof declared === 'bigint' ? Number(declared) : undefined,
    addressNetworks,
    inputs: setItems(mapGet(body.value, 0)).map(ref),
    collateral: setItems(mapGet(body.value, 13)).map(ref),
    requiredSigners: setItems(mapGet(body.value, 14)).filter((s) => s instanceof Uint8Array).map(toHex),
    stakeHashes: [...stakeHashes],
    drepHashes: [...drepHashes],
    fee: typeof fee === 'bigint' ? fee.toString() : '0',
  };
}

// --- pagination, selection -------------------------------------------------------------------

/** CIP-30 Paginate { page, limit }: a slice, or PaginateError { maxSize } past the end. */
export function paginate(items, page) {
  if (page === undefined || page === null) return items;
  const p = page.page;
  const limit = page.limit;
  if (!Number.isInteger(p) || !Number.isInteger(limit) || p < 0 || limit < 1) throw invalid('paginate is { page ≥ 0, limit ≥ 1 }');
  const maxSize = Math.ceil(items.length / limit);
  if (p > 0 && p >= maxSize) throw new Cip30Error('PaginateError', undefined, 'page out of range', { maxSize });
  return items.slice(p * limit, (p + 1) * limit);
}

const lovelaceOf = (u) => BigInt(u.assets?.lovelace ?? 0);
const onlyAda = (u) => Object.entries(u.assets ?? {}).every(([unit, q]) => unit === 'lovelace' || BigInt(q) === 0n);

/** UTxOs that together hold at least `amount` ({ unit: bigint }), or null. Largest first per unit. */
export function selectUtxos(utxos, amount) {
  const need = Object.entries(amount).filter(([, q]) => q > 0n);
  const chosen = [];
  const have = {};
  const take = (u) => {
    chosen.push(u);
    for (const [unit, q] of Object.entries(u.assets ?? {})) have[unit] = (have[unit] ?? 0n) + BigInt(q);
  };
  for (const [unit, q] of need) {
    const candidates = utxos.filter((u) => !chosen.includes(u) && BigInt(u.assets?.[unit] ?? 0) > 0n).sort((a, b) => (BigInt(b.assets[unit]) > BigInt(a.assets[unit]) ? 1 : -1));
    for (const u of candidates) {
      if ((have[unit] ?? 0n) >= q) break;
      take(u);
    }
    if ((have[unit] ?? 0n) < q) return null;
  }
  return chosen;
}

export const COLLATERAL_DEFAULT = 5_000_000n;

/** Pure-ada UTxOs for collateral: the smallest single one that covers `amount`, else up to three largest. */
export function selectCollateral(utxos, amount = COLLATERAL_DEFAULT) {
  const pure = utxos.filter(onlyAda).sort((a, b) => (lovelaceOf(a) > lovelaceOf(b) ? 1 : -1));
  const single = pure.find((u) => lovelaceOf(u) >= amount);
  if (single) return [single];
  const picked = [];
  let total = 0n;
  for (const u of [...pure].reverse().slice(0, 3)) {
    picked.push(u);
    total += lovelaceOf(u);
    if (total >= amount) return picked;
  }
  return null;
}

/** The payload as a person should see it: text if it is printable UTF-8, else hex. */
export function describePayload(payloadHex) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(fromHex(payloadHex));
    // eslint-disable-next-line no-control-regex
    if (!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return { kind: 'text', text };
  } catch {
    // not UTF-8
  }
  return { kind: 'hex', text: payloadHex };
}
