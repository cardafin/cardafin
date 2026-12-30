// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Carrying a transaction between two computers that share no network: the
// one that watches (and builds the payment) and the one that holds the keys
// (and never goes online). What crosses is text — to be shown as QR codes,
// one after another, or saved as a file — in frames:
//
//   cardafin:<kind>:<part>/<parts>:<check>:<payload>
//
//   kind     'tx'  an unsigned (or partly signed) transaction, as CBOR
//            'sig' a witness set, as CBOR
//   part     1…parts (at most MAX_PARTS)
//   check    the first 8 hex digits of blake2b-256 over the WHOLE payload
//            (every part carries the same one): parts of two different
//            things are never put together, and a wrong or missing part is
//            noticed at the end
//   payload  base64url, CHUNK characters a part (a QR code a phone camera reads easily)
//
// A plain hex string is taken too (`parseCarried`): that is what other tools
// write. Nothing here knows what the bytes mean; the wallet reads them as it
// reads any transaction a site hands it, and shows the person what it does
// before anything is signed (lib/features.js).

import { blake2b } from '../vendor/core/blake2b.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';

export const KINDS = ['tx', 'sig'];
/** Characters of payload in one frame: about what a version-12 QR code holds at medium error correction. */
export const CHUNK = 300;
export const MAX_PARTS = 400;
const PREFIX = 'cardafin';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function toBase64Url(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '') + (i + 2 < bytes.length ? B64[n & 63] : '');
  }
  return out;
}

export function fromBase64Url(text) {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_-]*$/.test(text) || text.length % 4 === 1) throw new Error('not base64url');
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < text.length; i += 4) {
    const c = [0, 1, 2, 3].map((k) => (i + k < text.length ? B64.indexOf(text[i + k]) : 0));
    const n = (c[0] << 18) | (c[1] << 12) | (c[2] << 6) | c[3];
    out[o++] = (n >> 16) & 255;
    if (i + 2 < text.length) out[o++] = (n >> 8) & 255;
    if (i + 3 < text.length) out[o++] = n & 255;
  }
  return out.subarray(0, o);
}

const checkOf = (bytes) => toHex(blake2b(bytes, 32)).slice(0, 8);

/** Bytes -> the frames that carry them: ['cardafin:tx:1/3:9f2c11aa:…', …]. */
export function toFrames(kind, bytes, { chunk = CHUNK } = {}) {
  if (!KINDS.includes(kind)) throw new Error('unknown kind');
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('nothing to carry');
  const text = toBase64Url(bytes);
  const parts = Math.ceil(text.length / chunk);
  if (parts > MAX_PARTS) throw new Error('too large to carry this way');
  const check = checkOf(bytes);
  return Array.from({ length: parts }, (_, i) => `${PREFIX}:${kind}:${i + 1}/${parts}:${check}:${text.slice(i * chunk, (i + 1) * chunk)}`);
}

const FRAME = /^cardafin:(tx|sig):(\d{1,3})\/(\d{1,3}):([0-9a-f]{8}):([A-Za-z0-9_-]+)$/;

/** One frame, read: { kind, part, parts, check, payload } or null when the text is not one. */
export function parseFrame(text) {
  const m = FRAME.exec(String(text ?? '').trim());
  if (!m) return null;
  const part = Number(m[2]);
  const parts = Number(m[3]);
  if (part < 1 || parts < 1 || part > parts || parts > MAX_PARTS) return null;
  return { kind: m[1], part, parts, check: m[4], payload: m[5] };
}

/**
 * Frames put back together, in any order, repeats allowed (a camera sees the
 * same code many times).
 *   -> { done: false, kind, have: [part…], parts }        more to come
 *   -> { done: true, kind, bytes }                        all there, and the check holds
 * Throws when frames of different things are mixed, or the check does not hold.
 */
export function fromFrames(frames) {
  const read = [];
  for (const f of frames) {
    const p = typeof f === 'string' ? parseFrame(f) : f;
    if (!p) throw new Error('that is not a cardafin frame');
    read.push(p);
  }
  if (read.length === 0) throw new Error('nothing was read');
  const { kind, parts, check } = read[0];
  const byPart = new Map();
  for (const p of read) {
    if (p.kind !== kind || p.parts !== parts || p.check !== check) throw new Error('these parts belong to different things: start again');
    if (byPart.has(p.part) && byPart.get(p.part) !== p.payload) throw new Error('two different parts carry the same number: start again');
    byPart.set(p.part, p.payload);
  }
  if (byPart.size < parts) return { done: false, kind, parts, have: [...byPart.keys()].sort((a, b) => a - b) };
  let text = '';
  for (let i = 1; i <= parts; i += 1) text += byPart.get(i);
  const bytes = fromBase64Url(text);
  if (checkOf(bytes) !== check) throw new Error('the parts do not add up to what was sent: read them again');
  return { done: true, kind, bytes };
}

/**
 * Whatever a person pasted or a camera read: frames (one a line), or hex.
 * -> { done, kind?, bytes?, have?, parts? }. `kind` is undefined for hex: the bytes say what they are.
 */
export function parseCarried(input) {
  const lines = (Array.isArray(input) ? input : String(input ?? '').split(/\s+/)).map((l) => String(l).trim()).filter(Boolean);
  if (lines.length === 0) throw new Error('nothing was pasted');
  if (lines.length === 1 && /^([0-9a-fA-F]{2})+$/.test(lines[0])) return { done: true, kind: undefined, bytes: fromHex(lines[0].toLowerCase()) };
  return fromFrames(lines);
}
