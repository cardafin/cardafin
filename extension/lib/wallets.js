// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallet records: what is stored about a wallet, and the two halves it is
// made of.
//
//   the record   public. Name, kind, and for each account its public key
//                (public key ‖ chain code), stake key hash and first payment
//                key hash. Enough to show addresses, answer a site's read
//                calls and find which key a transaction names — with no
//                secret, so all of it works while the wallet is locked.
//   the payload  secret. One of
//                  { entropyHex, passphrase? }         a recovery phrase, and its passphrase ("25th word") if it has one
//                  { rootHex }                         a root key (kL ‖ kR ‖ chain code)
//                  { accountXprvHex, accountOnly }     one account's key
//                  { key: { kind, format, secretHex } } a single signing key
//                The service stores it encrypted (lib/vault.js), always: no
//                wallet is added before a password is set. `secret: { plain }`
//                is what a version before that rule left behind; the service
//                reads such a record but does not sign with it until a
//                password is set, which encrypts it.
//
// A watch-only wallet is a record with no payload at all: an account public
// key (`source: 'watch'`, kind 'hd') or a stake address (kind 'stake'). It
// reads everything and signs nothing.
//
// Private keys exist only inside withKeys(): derive, sign, forget. The key
// code itself is vendor/keys (the same files as test-wallet/lib, which
// interop/ checks against CML and Emurgo's message signing).

import { decode as decodeBech32 } from '../vendor/keys/bech32.js';
import { masterKeyFromEntropy } from '../vendor/keys/bip32.js';
import { blake2b224 } from '../vendor/keys/blake2b.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { createHdWallet, createWallet } from '../vendor/keys/cip30.js';
import { entropyToMnemonic, generateMnemonic } from '../vendor/keys/bip39.js';
import { signExtended } from '../vendor/keys/ed25519.js';
import { hdAccount, ROLE } from '../vendor/keys/hd.js';
import { deserialiseKey, extendedKeyOf, identifySecret, publicKeyOf, serialiseKey } from '../vendor/keys/keys.js';
import { TEST_WALLETS } from '../vendor/keys/test-wallets.js';
import { fail } from './storage.js';
import { accountView, ROLE as PUBLIC_ROLE } from './xpub.js';

export { TEST_WALLETS, identifySecret };

export const SOURCE_LABEL = { phrase: 'recovery phrase', root: 'root key', account: 'account key', key: 'single key', watch: 'watch-only' };

/** How many words a new phrase may have. 24 is the default; 12 and 15 are what other wallets made and still restore. */
export const PHRASE_LENGTHS = [12, 15, 24];
/** The longest passphrase ("25th word") taken, in characters. */
export const PASSPHRASE_MAX = 256;

export async function newWords(count = 24) {
  if (!PHRASE_LENGTHS.includes(count)) throw fail('INVALID', 'A recovery phrase has 12, 15 or 24 words.');
  return (await generateMnemonic(count)).split(' ');
}

/** A passphrase as it is used: the characters as typed, normalised (NFKD, as BIP-39 says). '' is no passphrase. */
export function cleanPassphrase(passphrase) {
  if (passphrase === undefined || passphrase === null || passphrase === '') return '';
  if (typeof passphrase !== 'string' || passphrase.length > PASSPHRASE_MAX) throw fail('INVALID', `A passphrase is text of at most ${PASSPHRASE_MAX} characters.`);
  return passphrase.normalize('NFKD');
}

export function randomId(prefix) {
  return `${prefix}-${toHex(globalThis.crypto.getRandomValues(new Uint8Array(8)))}`;
}

const split96 = (hex) => {
  const b = fromHex(hex);
  return { kL: b.slice(0, 32), kR: b.slice(32, 64), chainCode: b.slice(64, 96) };
};
const join96 = (k) => toHex(new Uint8Array([...k.kL, ...k.kR, ...k.chainCode]));

/**
 * What vendor/keys/hd.js derives from, for a payload. A phrase with a
 * passphrase is its Icarus master key (CIP-3: the passphrase is the PBKDF2
 * password, the entropy the salt), worked out here once per use.
 */
async function sourceOf(payload) {
  if (payload?.entropyHex && payload.passphrase) return { master: await masterKeyFromEntropy(fromHex(payload.entropyHex), payload.passphrase) };
  if (payload?.entropyHex) return fromHex(payload.entropyHex);
  if (payload?.rootHex) return { master: split96(payload.rootHex) };
  if (payload?.accountXprvHex) return { account: split96(payload.accountXprvHex), index: payload.accountOnly ?? 0 };
  throw fail('INVALID', 'This wallet has no key stored.');
}

/** The public record of one account. */
export async function accountRecord(payload, index) {
  const account = await hdAccount(await sourceOf(payload), index);
  return {
    index,
    xpubHex: account.publicKeyHex,
    stakeKeyHashHex: toHex((await account.stakeKey()).keyHash),
    paymentKeyHashHex: toHex((await account.key(ROLE.external, 0)).keyHash),
  };
}

/** The same record from an account public key alone (a watch-only wallet). */
async function accountRecordFromXpub(xpubHex, index = 0) {
  const view = accountView(xpubHex);
  return { index, xpubHex, stakeKeyHashHex: await view.stakeHash(), paymentKeyHashHex: await view.hashAt(PUBLIC_ROLE.external, 0) };
}

/**
 * A watch-only wallet from what a person pasted: an account public key
 * (acct_xvk1… or its 128 hex digits) or a stake address (stake1… /
 * stake_test1…). -> { record, label }. Anything private is refused here: a
 * key that can sign is imported, not watched.
 */
export async function watchFrom(text, { name } = {}) {
  const input = String(text ?? '').trim();
  if (input === '') throw fail('INVALID', 'Paste an account public key (acct_xvk1…) or a stake address (stake1…).');
  let xpubHex;
  if (/^[0-9a-fA-F]{128}$/.test(input)) xpubHex = input.toLowerCase();
  else {
    let decoded;
    try {
      decoded = decodeBech32(input);
    } catch {
      throw fail('INVALID', 'That is not an account public key or a stake address.');
    }
    if (decoded.hrp === 'acct_xvk' && decoded.bytes.length === 64) xpubHex = toHex(decoded.bytes);
    else if ((decoded.hrp === 'stake' || decoded.hrp === 'stake_test') && decoded.bytes.length === 29 && (decoded.bytes[0] >> 4 === 0xe || decoded.bytes[0] >> 4 === 0xf)) {
      const hash = toHex(decoded.bytes.subarray(1));
      const script = decoded.bytes[0] >> 4 === 0xf;
      return {
        record: { id: `watch-${hash.slice(0, 16)}`, name, kind: 'stake', source: 'watch', watch: true, stakeKeyHashHex: hash, ...(script ? { script: true } : {}) },
        label: 'stake address: watch what it holds, sign nothing',
      };
    } else if (/_xsk$|_sk$/.test(decoded.hrp)) throw fail('INVALID', 'That is a private key. To watch a wallet, paste its account PUBLIC key (acct_xvk1…) or its stake address.');
    else throw fail('INVALID', 'That is not an account public key or a stake address.');
  }
  let account;
  try {
    account = await accountRecordFromXpub(xpubHex, 0);
  } catch {
    throw fail('INVALID', 'That account public key is not a valid key.');
  }
  return {
    record: { id: `watch-${xpubHex.slice(0, 16)}`, name, kind: 'hd', source: 'watch', watch: true, accounts: [account], activeAccount: 0 },
    label: 'account public key: watch every address of the account, sign nothing',
  };
}

/** The phrase of a test wallet, if these are its entropy bytes. */
async function testWalletOf(entropy) {
  const phrase = await entropyToMnemonic(entropy);
  return TEST_WALLETS.find((t) => t.mnemonic === phrase);
}

/**
 * A new wallet from what identifySecret() made of a person's text:
 * { record, payload }. `accountsInUse` is how many accounts to start with.
 */
export async function walletFrom(found, { id, name, accountsInUse = 1, passphrase } = {}) {
  const pass = cleanPassphrase(passphrase);
  if (pass && found.type !== 'phrase') throw fail('INVALID', 'Only a recovery phrase takes a passphrase.');
  if (found.type === 'key') {
    const publicKey = await publicKeyOf(found.parsed);
    const keyHashHex = toHex(blake2b224(publicKey));
    return {
      record: { id: id ?? `key-${keyHashHex.slice(0, 16)}`, name, kind: 'key', source: 'key', keyFormat: found.parsed.format, publicKeyHex: toHex(publicKey), keyHashHex },
      payload: { key: serialiseKey(found.parsed) },
    };
  }
  let payload;
  let source;
  let builtin;
  if (found.type === 'phrase') {
    payload = { entropyHex: toHex(found.entropy), ...(pass ? { passphrase: pass } : {}) };
    source = 'phrase';
    // With a passphrase the same words are another wallet altogether: not the public test wallet.
    builtin = pass ? undefined : await testWalletOf(found.entropy);
  } else if (found.type === 'root') {
    payload = { rootHex: join96(found.master) };
    source = 'root';
  } else if (found.type === 'account') {
    payload = { accountXprvHex: join96(found.account), accountOnly: 0 };
    source = 'account';
  } else {
    throw fail('INVALID', 'That is not something this wallet can use.');
  }
  const count = source === 'account' ? 1 : Math.max(1, accountsInUse);
  const accounts = [];
  for (let i = 0; i < count; i += 1) accounts.push(await accountRecord(payload, i));
  const record = { id: id ?? randomId(source), name, kind: 'hd', source, accounts, activeAccount: 0 };
  // The account after the last one in use: a site given the account keys gets it too, as an inbox.
  if (source !== 'account') record.next = await accountRecord(payload, count);
  if (builtin) record.builtin = builtin.id;
  if (pass) record.passphrase = true;
  return { record, payload };
}

/**
 * The accounts after the ones in use that the wallet keeps a record of, and
 * signs for: `next`, and after it `more` when `next` turned out to have been
 * used on the network before (the phrase was used in another wallet, or with
 * an earlier cardafin profile). One after the other, lowest first; the last
 * is the first that was not found used.
 */
export const sparesOf = (record) => (record?.kind === 'hd' && record.next ? [record.next, ...(record.more ?? [])] : []);

/** How many accounts past the ones in use a wallet looks for the first unused one. */
export const SPARE_LIMIT = 20;

/** One more spare account, after the last one known (never an index that is an account in use). */
export async function addSpare(record, payload) {
  const spares = sparesOf(record);
  if (spares.length === 0 || spares.length >= SPARE_LIMIT) return record;
  let index = spares.at(-1).index + 1;
  while (record.accounts.some((a) => a.index === index)) index += 1;
  return { ...record, more: [...(record.more ?? []), await accountRecord(payload, index)] };
}

/**
 * Give a site a receiving account of its own (`inbox`): a spare nobody was given before and nothing was found on,
 * marked with the site it is for. The mark stays for good — the site has its public key — so the account is never
 * given to another site, and never becomes an account in use by "Add account".
 * -> { record, index } (index null when the wallet has no spare left to give).
 */
export async function reserveInbox(record, payload, origin) {
  if (record.kind !== 'hd' || !record.next || record.watch) return { record, index: null };
  const mine = sparesOf(record).find((a) => a.inbox === origin);
  if (mine) return { record, index: mine.index };
  let current = record;
  for (;;) {
    const free = sparesOf(current).find((a) => !a.inbox && !a.found);
    if (free) {
      const mark = (a) => (a.index === free.index ? { ...a, inbox: origin } : a);
      return { record: { ...current, next: mark(current.next), ...(current.more ? { more: current.more.map(mark) } : {}) }, index: free.index };
    }
    const grown = await addSpare(current, payload);
    if (sparesOf(grown).length === sparesOf(current).length) return { record: current, index: null };
    current = grown;
  }
}

/**
 * The next account of a wallet: the stored `next` moves in, and the spare after it (or a new one) is the new `next`.
 * A spare that is some site's receiving account (`inbox`) is passed over and stays a spare: the new account is the
 * first index after the ones in use that no site was given.
 */
export async function addAccount(record, payload) {
  if (record.watch) throw fail('WATCH_ONLY', 'A watch-only wallet has the one account it was given.');
  if (record.kind !== 'hd') throw fail('REFUSED', 'A single key has no accounts.');
  if (record.source === 'account') throw fail('REFUSED', 'This wallet is one account\'s key: it has no other accounts.');
  const spares = sparesOf(record);
  let index = Math.max(-1, ...record.accounts.map((a) => a.index)) + 1;
  while (spares.some((a) => a.index === index && a.inbox)) index += 1;
  const { more: _more, next: _next, ...kept } = record;
  if (spares.some((a) => a.inbox)) {
    const moved = spares.find((a) => a.index === index);
    const { found: _f, ...added } = moved ?? await accountRecord(payload, index);
    const left = spares.filter((a) => a.index !== index);
    return { ...kept, accounts: [...record.accounts, added], activeAccount: index, next: left[0], ...(left.length > 1 ? { more: left.slice(1) } : {}) };
  }
  // (What the wallet found of it while it was a spare, `found`, is not kept: it is an account in use now.)
  const { found: _found, ...added } = record.next?.index === index ? record.next : await accountRecord(payload, index);
  const [following, ...rest] = record.next?.index === index ? (record.more ?? []) : [];
  return { ...kept, accounts: [...record.accounts, added], activeAccount: index, next: following?.index === index + 1 ? following : await accountRecord(payload, index + 1), ...(following?.index === index + 1 && rest.length ? { more: rest } : {}) };
}

/** What tells two wallets apart: the public key of the first account, or of the key. */
export const fingerprintsOf = (record) => (record.kind === 'hd' ? record.accounts.map((a) => a.xpubHex) : record.kind === 'stake' ? [`stake:${record.stakeKeyHashHex}`] : [record.publicKeyHex]);

export async function wordsOf(payload) {
  if (!payload?.entropyHex) throw fail('REFUSED', 'Only a wallet made from a recovery phrase has words.');
  return (await entropyToMnemonic(fromHex(payload.entropyHex))).split(' ');
}

/**
 * The private side, for one request. fn gets:
 *   witness(bodyHashBytes, where)  where: [{ account, role, index }] for an HD wallet, [{}] for a single key
 *                                  -> [[publicKey, signature], …]
 *   signData(account, networkId, addressHex, payloadHex) -> { signature, key } (CIP-8), or throws DataSignError
 * A watch-only wallet has no private side: WATCH_ONLY.
 */
export async function withKeys(record, payload, fn) {
  if (record.watch || !payload) throw fail('WATCH_ONLY', 'This wallet is watch-only: it holds no key to sign with.');
  const accounts = new Map();
  const account = async (index) => {
    if (!accounts.has(index)) accounts.set(index, await hdAccount(await sourceOf(payload), index));
    return accounts.get(index);
  };
  const single = record.kind === 'key' ? deserialiseKey(payload.key) : null;
  return fn({
    async witness(bodyHash, where) {
      const out = [];
      for (const w of where) {
        const key = single
          ? { extended: await extendedKeyOf(single), publicKey: await publicKeyOf(single) }
          : await (await account(w.account)).key(w.role, w.index);
        out.push([key.publicKey, await signExtended(key.extended, bodyHash)]);
      }
      return out;
    },
    async signData(accountIndex, networkId, addressHex, payloadHex) {
      const wallet = single ? await createWallet(single, networkId) : await createHdWallet(await sourceOf(payload), accountIndex, networkId);
      return wallet.signData(addressHex, payloadHex);
    },
    /** The public key at a path, for checking a derivation against the record (never a private key). */
    async publicKey(where) {
      const key = single ? { publicKey: await publicKeyOf(single) } : await (await account(where.account)).key(where.role, where.index);
      return key.publicKey;
    },
  });
}
