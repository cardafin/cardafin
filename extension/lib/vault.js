// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The password and what it protects (THREAT-MODEL.md § the vault).
//
//   password -> PBKDF2-HMAC-SHA256, a random 16-byte salt, as many rounds as
//               take about half a second on this computer (never fewer than
//               600,000) -> 32 bytes -> an AES-256-GCM key
//
// The parameters are stored with the vault (`vault.kdf`), so they can be
// raised later: a vault made with fewer rounds than this computer now asks
// for, or in an older format, is rewritten at the next unlock, when the
// password is at hand (`needsUpgrade`, lib/service.js `unlock`).
//
// Why PBKDF2 and not Argon2id: the browser's WebCrypto has no Argon2. Using
// it would mean shipping somebody's implementation (WebAssembly, which needs
// `wasm-unsafe-eval` in the extension's content security policy, or plain
// JavaScript, which is slow enough that the memory cost would have to be set
// low). No audited one with a licence and a test-vector suite could be
// brought in under this project's rules, so the wallet keeps the one KDF the
// platform itself implements, natively and in constant time, and raises its
// cost instead. PBKDF2 is not memory-hard: a long password matters.
//
// Format 2 (this file writes only this):
//
//   vault: { v: 2, id: '<32 hex>', kdf: { name, hash, iterations, salt }, check: { iv, ct } }
//
// Everything encrypted under the key is AES-256-GCM with its own random
// 12-byte nonce, and its additional data names the vault and what the record
// is:  "cardafin-vault\n2\n<vault id>\n<purpose>"  with purpose `check`,
// `secret:<wallet id>` or `state`. A record moved to another wallet, another
// vault, another purpose or another format version does not decrypt.
//
// Format 1 (version 1.0.0) had no id and bound only the wallet's id; the 0.1
// wallet bound nothing. Both are still read (`open`, `rawOpens`), never
// written.
//
// The password itself is never kept. Nothing here logs.

import { fail } from './storage.js';

export const VAULT_VERSION = 2;
/** The fewest rounds a new vault is ever made with (OWASP's figure for PBKDF2-HMAC-SHA256). */
export const ITERATIONS = 600_000;
/** A stored vault claiming fewer rounds than this was tampered with (or is not ours): refuse it. */
export const MIN_ITERATIONS = 100_000;
/** …and one claiming more than this would only keep the computer busy: refuse it too. */
export const MAX_ITERATIONS = 20_000_000;
/** How long deriving the key should take on the computer the vault is made on. */
export const TARGET_MS = 500;
export const MIN_PASSWORD_LENGTH = 8;

const CHECK_TEXT = 'cardafin-wallet-vault-v1';
const enc = new TextEncoder();
const dec = new TextDecoder();

const subtle = () => globalThis.crypto.subtle;
const random = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export function fromHex(hex) {
  if (typeof hex !== 'string' || hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) throw fail('INVALID', 'The vault is damaged.');
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** A password to set: long enough to be worth the name. */
export function checkNewPassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) throw fail('INVALID', `Use a password of at least ${MIN_PASSWORD_LENGTH} characters.`);
}

/**
 * How hard a password is to guess, roughly, for the form that sets one:
 * { score: 0…4, words }. A count of what it is made of, not a promise: the
 * only rule the wallet enforces is the length.
 */
export function passwordStrength(password) {
  const p = String(password ?? '');
  if (p.length < MIN_PASSWORD_LENGTH) return { score: 0, words: `At least ${MIN_PASSWORD_LENGTH} characters.` };
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((re) => re.test(p)).length;
  const distinct = new Set(p).size;
  const sequence = /^(.)\1+$/.test(p) || /(0123|1234|2345|3456|4567|5678|6789|abcd|qwer|asdf|pass|word)/i.test(p);
  let score = 1;
  if (p.length >= 12 && distinct >= 6) score = 2;
  if (p.length >= 16 && distinct >= 8 && kinds >= 2) score = 3;
  if (p.length >= 20 && distinct >= 10) score = 4;
  if (sequence && score > 1) score -= 1;
  return { score, words: ['Too short.', 'Weak: easy to guess if someone copies your browser profile.', 'Fair.', 'Good.', 'Strong.'][score] };
}

/**
 * How many rounds take about `targetMs` here: a short run is timed and scaled.
 * Never under ITERATIONS, never over MAX_ITERATIONS / 2, rounded to 100,000.
 */
export async function calibrate({ targetMs = TARGET_MS, probe = 200_000, now = () => globalThis.performance.now() } = {}) {
  const material = await subtle().importKey('raw', enc.encode('calibration'), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(16);
  // The first run pays for start-up; the second is the measure.
  await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 10_000 }, material, 256);
  const t0 = now();
  await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: probe }, material, 256);
  const took = Math.max(0.5, now() - t0);
  return iterationsFor(took, probe, targetMs);
}

/** The arithmetic of `calibrate`, apart from the clock: `probe` rounds took `tookMs`. */
export function iterationsFor(tookMs, probe, targetMs = TARGET_MS) {
  const wanted = Math.round(((probe / tookMs) * targetMs) / 100_000) * 100_000;
  return Math.max(ITERATIONS, Math.min(MAX_ITERATIONS / 2, wanted));
}

function checkKdf(kdf, minIterations) {
  if (kdf?.name !== 'PBKDF2' || kdf.hash !== 'SHA-256' || (kdf.norm !== undefined && kdf.norm !== 'NFKC') || !Number.isInteger(kdf.iterations) || kdf.iterations < minIterations || kdf.iterations > MAX_ITERATIONS || typeof kdf.salt !== 'string' || kdf.salt.length < 32 || kdf.salt.length > 128) {
    throw fail('INVALID', 'The vault is damaged.');
  }
}

/** The 32 key bytes for a password and a stored `kdf` record. */
export async function deriveRaw(password, kdf, { minIterations = MIN_ITERATIONS } = {}) {
  if (typeof password !== 'string' || password.length === 0) throw fail('BAD_PASSWORD', 'Enter your password.');
  checkKdf(kdf, minIterations);
  // New vaults say `norm`: the password is normalised first, so the same password typed on another keyboard (an
  // accent as one character or as two) is the same password. Older vaults were made from the characters as typed.
  const bytes = enc.encode(kdf.norm === 'NFKC' ? password.normalize('NFKC') : password);
  try {
    const material = await subtle().importKey('raw', bytes, 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle().deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(kdf.salt), iterations: kdf.iterations }, material, 256));
  } finally {
    bytes.fill(0);
  }
}

async function aesKey(raw) {
  if (!(raw instanceof Uint8Array) || raw.length !== 32) throw fail('LOCKED', 'The wallet is locked.');
  return subtle().importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function encrypt(raw, bytes, aad) {
  const iv = random(12);
  const ct = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, await aesKey(raw), bytes));
  return { iv: toHex(iv), ct: toHex(ct) };
}

async function decrypt(raw, box, aad) {
  const params = { name: 'AES-GCM', iv: fromHex(box?.iv) };
  // The 0.1 wallet's records carry no additional data.
  if (aad !== undefined) params.additionalData = enc.encode(aad);
  return new Uint8Array(await subtle().decrypt(params, await aesKey(raw), fromHex(box?.ct)));
}

/** Is this a vault in the format this file writes? */
export const isCurrent = (vault) => vault?.v === VAULT_VERSION && typeof vault.id === 'string' && /^[0-9a-f]{32}$/.test(vault.id);

/** What a record is bound to. Format 2: the vault, its format and the purpose. Format 1: the purpose alone, as 1.0.0 wrote it. */
function aadOf(vault, purpose) {
  if (isCurrent(vault)) return `cardafin-vault\n${VAULT_VERSION}\n${vault.id}\n${purpose}`;
  if (purpose === 'check') return 'cardafin-wallet:check';
  if (purpose.startsWith('secret:')) return `cardafin-wallet:secret:${purpose.slice(7)}`;
  // Format 1 never encrypted anything else: nothing of another purpose opens under it.
  throw fail('INVALID', 'The vault is damaged.');
}

/** A new vault for a password: { vault: { v, id, kdf, check }, raw }. */
export async function createVault(password, { iterations = ITERATIONS } = {}) {
  checkNewPassword(password);
  const kdf = { name: 'PBKDF2', hash: 'SHA-256', norm: 'NFKC', iterations, salt: toHex(random(16)) };
  const raw = await deriveRaw(password, kdf, { minIterations: 1 });
  const vault = { v: VAULT_VERSION, id: toHex(random(16)), kdf };
  vault.check = await encrypt(raw, enc.encode(CHECK_TEXT), aadOf(vault, 'check'));
  return { vault, raw };
}

/** Do these key bytes open this vault? */
export async function rawOpens(vault, raw) {
  try {
    return dec.decode(await decrypt(raw, vault.check, vault.check?.form === 'v1' ? undefined : aadOf(vault, 'check'))) === CHECK_TEXT;
  } catch {
    return false;
  }
}

/** The key bytes, if the password is right; BAD_PASSWORD if not. */
export async function unlock(vault, password, options) {
  if (!vault?.kdf) throw fail('NOT_FOUND', 'This wallet has no password.');
  const raw = await deriveRaw(password, vault.kdf, options);
  if (!(await rawOpens(vault, raw))) throw fail('BAD_PASSWORD', 'That password is not right.');
  return raw;
}

/** Should this vault be written again, now that the password is at hand? An older format, or too few rounds for today. */
export function needsUpgrade(vault, { iterations = ITERATIONS } = {}) {
  return !isCurrent(vault) || vault.kdf.iterations < iterations || vault.check?.form === 'v1';
}

/** Encrypt one wallet's secret (a plain object) for the wallet with this id, in this vault. */
export async function seal(raw, vault, walletId, payload) {
  if (!isCurrent(vault)) throw fail('INVALID', 'The vault is in an older format: unlock it once to bring it up to date.');
  const bytes = enc.encode(JSON.stringify(payload));
  try {
    return await encrypt(raw, bytes, aadOf(vault, `secret:${walletId}`));
  } finally {
    bytes.fill(0);
  }
}

/** Decrypt one wallet's secret. A wrong key, a changed byte, another wallet's or another vault's record all fail the same way. */
export async function open(raw, vault, walletId, box) {
  try {
    if (box?.form === 'entropy-v1') return { entropyHex: toHex(await decrypt(raw, box, undefined)) };
    const bytes = await decrypt(raw, box, aadOf(vault, `secret:${walletId}`));
    try {
      return JSON.parse(dec.decode(bytes));
    } finally {
      bytes.fill(0);
    }
  } catch (error) {
    if (error?.code === 'LOCKED') throw error;
    throw fail('INVALID', 'The vault is damaged: this wallet\'s key does not decrypt.');
  }
}

/** Encrypt the private part of the wallet's state (lib/storage.js): one record, a new nonce every write. */
export async function sealState(raw, vault, object) {
  if (!isCurrent(vault)) throw fail('INVALID', 'The vault is in an older format: unlock it once to bring it up to date.');
  return encrypt(raw, enc.encode(JSON.stringify(object)), aadOf(vault, 'state'));
}

export async function openState(raw, vault, box) {
  try {
    return JSON.parse(dec.decode(await decrypt(raw, box, aadOf(vault, 'state'))));
  } catch (error) {
    if (error?.code === 'LOCKED') throw error;
    throw fail('INVALID', 'The vault is damaged: what the wallet stored does not decrypt.');
  }
}

/**
 * Every secret under a new vault: a new id, a new salt, a new check record,
 * each secret re-encrypted. `wallets` are the stored records; those with a
 * plain secret (kept without a password by an early version) are encrypted
 * for the first time; one with no secret at all (watch-only) is left as it
 * is. Returns { vault, wallets, raw }; nothing is changed in place.
 */
export async function reseal(wallets, oldRaw, oldVault, newPassword, { iterations = ITERATIONS } = {}) {
  const { vault, raw } = await createVault(newPassword, { iterations });
  const out = [];
  for (const wallet of wallets) {
    if (!wallet.secret) {
      out.push({ ...wallet });
      continue;
    }
    const payload = wallet.secret.plain ? wallet.secret.plain : await open(oldRaw, oldVault, wallet.id, wallet.secret);
    out.push({ ...wallet, secret: await seal(raw, vault, wallet.id, payload) });
  }
  return { vault, wallets: out, raw };
}

// --- backups -------------------------------------------------------------------------------------

export const BACKUP_FORMAT = 'cardafin-wallet-backup';
export const BACKUP_VERSION = 1;
/** The largest backup file read, in characters: a wallet's backup is a few kilobytes. */
export const BACKUP_MAX_CHARS = 4 * 1024 * 1024;

const backupAad = (file) => `${BACKUP_FORMAT}\n${file.v}\n${file.kdf.salt}\n${file.kdf.iterations}`;

/**
 * A backup: everything in `object` under a password of its own, as one JSON
 * text. Only the format, its version and the KDF parameters are readable;
 * they are bound into the encryption, so changing any of them breaks it.
 */
export async function sealBackup(password, object, { iterations = ITERATIONS } = {}) {
  checkNewPassword(password);
  const file = { format: BACKUP_FORMAT, v: BACKUP_VERSION, kdf: { name: 'PBKDF2', hash: 'SHA-256', norm: 'NFKC', iterations, salt: toHex(random(16)) } };
  const raw = await deriveRaw(password, file.kdf, { minIterations: 1 });
  const bytes = enc.encode(JSON.stringify(object));
  try {
    Object.assign(file, await encrypt(raw, bytes, backupAad(file)));
  } finally {
    bytes.fill(0);
    raw.fill(0);
  }
  return JSON.stringify(file);
}

/** What a text is, before any password is asked: { v, iterations } of a backup, or INVALID. */
export function readBackupHeader(text) {
  if (typeof text !== 'string' || text.length > BACKUP_MAX_CHARS) throw fail('INVALID', 'That is not a Cardafin Web Wallet backup.');
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw fail('INVALID', 'That is not a Cardafin Web Wallet backup.');
  }
  if (file?.format !== BACKUP_FORMAT || typeof file.iv !== 'string' || typeof file.ct !== 'string') throw fail('INVALID', 'That is not a Cardafin Web Wallet backup.');
  if (file.v !== BACKUP_VERSION) throw fail('INVALID', 'That backup was made by a newer version of the wallet.');
  return file;
}

/** The object a backup holds. BAD_PASSWORD for a wrong password or a changed file: the two cannot be told apart. */
export async function openBackup(password, text, { minIterations = MIN_ITERATIONS } = {}) {
  const file = readBackupHeader(text);
  const raw = await deriveRaw(password, file.kdf, { minIterations });
  try {
    return JSON.parse(dec.decode(await decrypt(raw, file, backupAad(file))));
  } catch {
    throw fail('BAD_PASSWORD', 'That password does not open this backup (or the file was changed).');
  } finally {
    raw.fill(0);
  }
}
