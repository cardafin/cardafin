// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet keeps (ARCHITECTURE.md § Storage): one object under the key
// `wallet` in chrome.storage.local, versioned, with migrations. Also the error
// every lib module throws: { code, message }.
//
// Schema 3 keeps two parts apart:
//
//   in clear    the vault's parameters (never a key), the network, the
//               settings the wallet needs while it is locked, and the count
//               of wrong passwords;
//   private     everything that says something about the person: the
//               wallets (their names, their PUBLIC keys, their encrypted
//               secrets), which is in use, the sites let in, the activity
//               list, labels, the address book, frozen coins, the addresses
//               handed out. Once there is a password this is one AES-GCM
//               record (`box`, lib/vault.js sealState), written whole on
//               every change with a new nonce.
//
// Why the public keys are private too: an account's public key lists every
// address of the account. Left readable, anyone who copies the browser
// profile (malware, a backup, a borrowed laptop) reads off what the person
// holds and every payment they ever made, without the password. So a locked
// wallet knows nothing: `read()` then gives no wallets, no sites and no
// activity, and what is stored says only that a wallet exists.
//
// `area` is anything shaped like chrome.storage.local: get(key) -> { [key]: value },
// set({ [key]: value }). memoryArea() is one for tests.

import { openState, sealState, isCurrent } from './vault.js';

export const SCHEMA_VERSION = 3;
export const STORAGE_KEY = 'wallet';

/** The networks, in the order Settings lists them. `id` is the CIP-30 network id. */
export const NETWORKS = {
  dev: { id: 0, name: 'Dev', test: true },
  local: { id: 0, name: 'Local', test: true },
  preprod: { id: 0, name: 'Preprod', test: true },
  preview: { id: 0, name: 'Preview', test: true },
  mainnet: { id: 1, name: 'Mainnet', test: false },
};

export const AUTO_LOCK_CHOICES = [5, 15, 60, 480, 0]; // minutes; 0: only when the browser closes

// PASSWORD_REQUIRED: no wallet is made, imported or signed with until a password is set.
// TOO_MANY_TRIES: wrong passwords; the next try has to wait (lib/service.js, the lock).
// WATCH_ONLY: the wallet holds no key for this (a watch-only wallet signs nothing).
// INSUFFICIENT_FUNDS: a payment the wallet builds itself cannot be paid for.
export const CODES = ['LOCKED', 'BAD_PASSWORD', 'NEEDS_PASSWORD', 'PASSWORD_REQUIRED', 'TOO_MANY_TRIES', 'TOO_SOON', 'NOT_FOUND', 'INVALID', 'NETWORK', 'REFUSED', 'MAINNET', 'WATCH_ONLY', 'INSUFFICIENT_FUNDS'];

export class WalletError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'WalletError';
    this.code = code;
  }

  toJSON() {
    return { code: this.code, message: this.message };
  }
}

/** A WalletError to throw: `throw fail('INVALID', 'why')`. */
export const fail = (code, message) => new WalletError(code, message);

export const DEFAULT_SETTINGS = Object.freeze({
  autoLockMinutes: 15,
  devServer: 'http://localhost:8787',
  // The Blockfrost-style API of a devnet on this computer (Yaci DevKit: cardafin's `npm run devnet -- up`).
  localNode: 'http://127.0.0.1:18080/api/v1',
  // Lock when the computer's screen locks (chrome.idle), as well as on the timer.
  lockOnSystemLock: true,
  // Where the vault key waits while the wallet is unlocked: 'session' (chrome.storage.session: memory only, survives the
  // worker being put to sleep) or 'memory' (the worker's own memory: gone, and the wallet locked, whenever Chrome stops
  // the worker — about 30 seconds after the last thing it did).
  keepKey: 'session',
  // A site that has not asked the wallet for anything in this many days is no longer connected. 0: never.
  siteIdleDays: 30,
  // Token pictures are somebody else's files on somebody else's server: not fetched unless this is on, and then only
  // through `ipfsGateway`.
  loadTokenPictures: false,
  ipfsGateway: 'https://ipfs.io',
});

/** The settings a person may change, and what each may be (lib/service.js setSettings checks the rest). */
export const KEEP_KEY_CHOICES = ['session', 'memory'];
export const SITE_IDLE_CHOICES = [0, 1, 7, 30, 90];

/** The private part, empty. `data` holds what version 1.1 added; its parts are named in ARCHITECTURE.md § Storage. */
export function defaultData() {
  return {
    book: [],                              // the address book
    labels: { coins: {}, addresses: {} },  // '<tx>#<index>' -> text; address -> text
    frozen: [],                            // '<tx>#<index>' of coins that are not to be spent
    receive: {},                           // '<walletId>/<account>' -> { next, issued: [{ index, kind, at, label }] }
    paidTo: {},                            // address -> { count, last } : addresses this wallet has paid, for the reuse warning
    providers: {},                         // network -> { kind, url?, projectId? } : where chain data comes from
    seen: {},                              // origin -> first time a site asked to connect
    shared: [],                            // native-script shared wallets (specified; not built yet)
  };
}

export const PRIVATE_KEYS = ['wallets', 'activeWalletId', 'sites', 'activity', 'data'];

export function privateDefaults() {
  return { wallets: [], activeWalletId: null, sites: {}, activity: [], data: defaultData() };
}

export function defaults() {
  return {
    v: SCHEMA_VERSION,
    vault: null,
    network: 'dev',
    settings: { ...DEFAULT_SETTINGS },
    ...privateDefaults(),
  };
}

/**
 * Migrations, by the version they upgrade *from*.
 *
 * 1 -> 2: version 1 (the "Cardafin Wallet" 0.1) always had a password and kept
 * wallets inside the vault, each with its entropy encrypted as raw bytes and
 * its accounts as acct_xvk strings. The wallets move up a level; their secret
 * keeps its old form (`form: 'entropy-v1'`, no wallet id bound in) and its
 * accounts are filled in from the account keys the first time the service
 * reads them (lib/service.js `repair`). Watch-only wallets, the address book
 * and the cardafin link are not carried: the website does those now.
 */
export const MIGRATIONS = {
  1(old) {
    const wallets = (old.vault?.wallets ?? []).filter((w) => w.kind === 'hd' && w.secret).map((w) => ({
      id: w.id,
      name: w.name,
      kind: 'hd',
      source: 'phrase',
      secret: { ...w.secret, form: 'entropy-v1' },
      accounts: (w.accounts ?? []).map((a) => ({ index: a.index, xvk: a.xvk })),
      activeAccount: old.active?.walletId === w.id ? old.active.account : w.accounts?.[0]?.index ?? 0,
    }));
    const sites = {};
    for (const [origin, site] of Object.entries(old.sites ?? {})) {
      if (wallets.some((w) => w.id === site.walletId)) sites[origin] = { wallets: { [site.walletId]: { at: site.connectedAt ?? 0, keys: false, networks: site.networks ?? [] } } };
    }
    return {
      v: 2,
      vault: old.vault?.kdf ? { kdf: old.vault.kdf, check: { ...old.vault.check, form: 'v1' } } : null,
      wallets,
      activeWalletId: wallets.some((w) => w.id === old.active?.walletId) ? old.active.walletId : wallets[0]?.id ?? null,
      network: old.network === 'mainnet' && old.settings?.mainnetEnabled !== true ? 'preview' : old.network ?? 'dev',
      settings: { autoLockMinutes: old.settings?.autoLockMinutes ?? 15, devServer: old.settings?.devServer ?? DEFAULT_SETTINGS.devServer },
      sites,
      activity: [],
    };
  },

  /**
   * 2 -> 3. A site's permission names the account it was given (until now
   * it followed whichever account was in use: it is fixed at the one in use
   * at this moment), what it may do (`level`: everything it could before)
   * and when it was last used. The private part is still in clear after
   * this step: it is encrypted at the next unlock, when the key is at hand
   * (lib/service.js `unlock`), together with the vault's own upgrade.
   */
  2(old) {
    const wallets = Array.isArray(old.wallets) ? old.wallets : [];
    const sites = {};
    for (const [origin, site] of Object.entries(old.sites ?? {})) {
      const grants = {};
      for (const [walletId, grant] of Object.entries(site?.wallets ?? {})) {
        const wallet = wallets.find((w) => w.id === walletId);
        grants[walletId] = { ...grant, account: wallet?.kind === 'hd' ? wallet.activeAccount ?? wallet.accounts?.[0]?.index ?? 0 : null, level: 'sign', limit: null };
      }
      sites[origin] = { ...site, wallets: grants };
    }
    return { ...old, v: 3, sites };
  },
};

/** Whatever was stored -> the current schema, defaults filled in. */
export function migrate(raw) {
  if (raw === undefined || raw === null) return defaults();
  if (typeof raw !== 'object' || Array.isArray(raw)) throw fail('INVALID', 'the stored wallet is not an object');
  let state = structuredClone(raw);
  let v = Number(state.v ?? 1);
  if (!Number.isInteger(v) || v < 1) throw fail('INVALID', 'the stored wallet has no version');
  if (v > SCHEMA_VERSION) throw fail('INVALID', `the stored wallet is from a newer version (schema ${v})`);
  while (v < SCHEMA_VERSION) {
    const step = MIGRATIONS[v];
    if (!step) throw fail('INVALID', `no migration from schema ${v}`);
    state = step(state);
    v += 1;
  }
  const base = defaults();
  const out = {
    ...base,
    ...state,
    v: SCHEMA_VERSION,
    network: Object.hasOwn(NETWORKS, state.network) ? state.network : base.network,
    settings: { ...base.settings, ...(state.settings ?? {}) },
    wallets: Array.isArray(state.wallets) ? state.wallets : [],
    sites: state.sites ?? {},
    activity: Array.isArray(state.activity) ? state.activity : [],
    data: fillData(state.data),
  };
  // The private part is in the box: nothing of it is made up here (the store fills it in, or leaves it empty while locked).
  if (isBox(out.box)) for (const k of PRIVATE_KEYS) delete out[k];
  else delete out.box;
  return out;
}

const isBox = (box) => Boolean(box) && typeof box.iv === 'string' && typeof box.ct === 'string';

/** `data` as stored, with every part there. */
export function fillData(data) {
  const base = defaultData();
  const d = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  return {
    ...base,
    ...d,
    book: Array.isArray(d.book) ? d.book : [],
    labels: { coins: { ...(d.labels?.coins ?? {}) }, addresses: { ...(d.labels?.addresses ?? {}) } },
    frozen: Array.isArray(d.frozen) ? d.frozen : [],
    receive: d.receive && typeof d.receive === 'object' ? d.receive : {},
    paidTo: d.paidTo && typeof d.paidTo === 'object' ? d.paidTo : {},
    providers: d.providers && typeof d.providers === 'object' ? d.providers : {},
    seen: d.seen && typeof d.seen === 'object' ? d.seen : {},
    shared: Array.isArray(d.shared) ? d.shared : [],
  };
}

// What a state read from the store carries, out of sight (never stored, never copied by a spread):
const KEY = Symbol('the vault key this state was opened with');
const SEALED = Symbol('read while locked: the private part is not here');
const tag = (state, symbol, value) => Object.defineProperty(state, symbol, { value, enumerable: false, configurable: true, writable: true });

/** Was this state read while the wallet was locked (so it shows no wallets, whatever is stored)? */
export const isSealed = (state) => state?.[SEALED] === true;

/**
 * Read / write the wallet state through an area. Writes are serialised.
 *
 * `keyFor(clearState)` gives the vault key bytes while the wallet is
 * unlocked, else null. With a key, `read()` gives the whole state and a
 * write encrypts the private part again. Without one, `read()` gives the
 * clear part with an empty private part, and a write leaves the encrypted
 * record exactly as it was: nothing done while locked can lose or replace
 * what is in it.
 */
export function createStore(area, { key = STORAGE_KEY, keyFor = async () => null } = {}) {
  let chain = Promise.resolve();
  // The record last opened or written, and what was in it: a site that asks the wallet ten things in a row does not
  // make it decrypt the same bytes ten times. Kept only while the same key opens the same bytes; dropped at the lock
  // (`forget`), so nothing decrypted outlives it here.
  let last = null;
  const sameBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  async function unbox(raw, vault, box) {
    if (last && last.ct === box.ct && last.iv === box.iv && last.vaultId === vault.id && sameBytes(last.raw, raw)) return structuredClone(last.priv);
    const priv = await openState(raw, vault, box);
    last = { ct: box.ct, iv: box.iv, vaultId: vault.id, raw: Uint8Array.from(raw), priv: structuredClone(priv) };
    return priv;
  }

  async function read({ key: given } = {}) {
    const state = migrate((await area.get(key))?.[key]);
    const raw = state.vault ? given ?? (await keyFor(state)) : null;
    if (state.box) {
      if (!state.vault) throw fail('INVALID', 'The vault is damaged.');
      if (raw) {
        const opened = await unbox(raw, state.vault, state.box);
        const priv = privateDefaults();
        for (const k of PRIVATE_KEYS) state[k] = opened?.[k] ?? priv[k];
        state.data = fillData(state.data);
        delete state.box;
        tag(state, KEY, raw);
      } else {
        Object.assign(state, privateDefaults());
        tag(state, SEALED, true);
      }
    } else if (raw) {
      tag(state, KEY, raw);
    }
    return state;
  }

  async function write(state) {
    const out = { ...state };
    if (state[SEALED]) {
      // Locked: the clear part may have changed (a wrong password was counted); the box is written back as it was read.
      for (const k of PRIVATE_KEYS) delete out[k];
      if (!isBox(out.box)) throw fail('LOCKED', 'The wallet is locked.');
    } else if (state.vault && state[KEY] && isCurrent(state.vault)) {
      const priv = {};
      for (const k of PRIVATE_KEYS) {
        priv[k] = state[k];
        delete out[k];
      }
      out.box = await sealState(state[KEY], state.vault, priv);
      last = { ct: out.box.ct, iv: out.box.iv, vaultId: state.vault.id, raw: Uint8Array.from(state[KEY]), priv: structuredClone(priv) };
    } else {
      // No password yet (nothing private exists but what an early version left), or a vault not yet brought up to date.
      delete out.box;
    }
    await area.set({ [key]: out });
  }

  return {
    read,
    write,
    /** The wallet was locked: nothing decrypted is kept here any longer. */
    forget() {
      if (last) last.raw.fill(0);
      last = null;
    },
    /** The key a state is written under from now on (a password was just set or changed). */
    rekey(state, raw) {
      tag(state, KEY, raw);
      if (state[SEALED]) delete state[SEALED];
      return state;
    },
    /**
     * fn(state) mutates or returns a new state; the result is written and returned. A throw writes nothing.
     * `key`: read with these key bytes (the password was just checked, and the session does not hold them yet).
     */
    update(fn, { key: given } = {}) {
      const run = chain.then(async () => {
        const state = await read({ key: given });
        const next = (await fn(state)) ?? state;
        if (next !== state) for (const symbol of [KEY, SEALED]) if (state[symbol] !== undefined && next[symbol] === undefined) tag(next, symbol, state[symbol]);
        await write(next);
        return next;
      });
      chain = run.catch(() => {});
      return run;
    },
  };
}

/** An in-memory area with chrome.storage's get/set shape. */
export function memoryArea(initial = {}) {
  const data = new Map(Object.entries(structuredClone(initial)));
  return {
    data,
    async get(key) {
      if (key === null || key === undefined) return Object.fromEntries([...data].map(([k, v]) => [k, structuredClone(v)]));
      const keys = Array.isArray(key) ? key : [key];
      const out = {};
      for (const k of keys) if (data.has(k)) out[k] = structuredClone(data.get(k));
      return out;
    },
    async set(items) {
      for (const [k, v] of Object.entries(items)) data.set(k, structuredClone(v));
    },
    async remove(key) {
      for (const k of Array.isArray(key) ? key : [key]) data.delete(k);
    },
  };
}
