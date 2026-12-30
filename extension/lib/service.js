// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's rules, with no browser in them: which wallets it holds, which
// one (and which account) is in use, the password and the lock, who was let
// in, what needs the person's yes, and which CIP-30 error a page gets back.
// background.js builds one with chrome's storage, session store, fetch, alarms
// and windows; tests build one with fakes (test/harness.mjs).
//
// Two doors, never mixed up:
//   ui(method, params)           what the wallet's own pages may call
//   page(origin, method, args)   what a website may call: CIP-30 and nothing else
// The background decides which door a message came through from the sender
// Chrome reports, never from anything the message says about itself.
//
// Secrets: a wallet's key is stored encrypted under the password
// (lib/vault.js), on every network: no wallet is made or imported before a
// password is set (PASSWORD_REQUIRED). A key that an earlier version stored
// plainly is still read as a record, but is not signed with until a password
// is set, which encrypts it and removes the plain copy. While
// unlocked, the vault key bytes sit in the session store; a private key is
// derived for one signature and dropped (lib/wallets.js withKeys). Everything
// shown or handed to a site is derived from public keys kept in the wallet
// record, so no method here returns a secret except `revealWords` (password
// asked every time) and `newPhrase` (words not stored yet).
//
// Mainnet: a password is required. Without one the wallet will not switch to
// mainnet, add a wallet there, or sign there. A test wallet, and any wallet
// whose key was ever kept without a password, cannot be used on mainnet at all.

import { inspectTx, poolIdOf } from '../vendor/core/tx.js';
import { decode as decodeBech32 } from '../vendor/keys/bech32.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { encode as encodeCbor } from '../vendor/keys/cbor.js';
import { addressBytes, bech32Address, describePayload } from '../vendor/keys/cip30.js';
import { MAX_WAITING, MAX_WAITING_PER_ORIGIN, createApprovals } from './approvals.js';
import {
  APIErrorCode,
  COLLATERAL_DEFAULT,
  Cip30Error,
  DataSignErrorCode,
  TxSendErrorCode,
  TxSignErrorCode,
  analyseTx,
  apiError,
  decodeValue,
  encodeUtxo,
  encodeValue,
  hexArg,
  invalid,
  paginate,
  selectCollateral,
  selectUtxos,
} from './cip30.js';
import { APPROVE_READY_MS, cleanText, clipOrigin, explain, netEffect, saidPayee } from './explain.js';
import * as permissions from './permissions.js';
import { AUTO_LOCK_CHOICES, CODES, KEEP_KEY_CHOICES, NETWORKS, SITE_IDLE_CHOICES, WalletError, createStore, fail } from './storage.js';
import { ITERATIONS, MIN_ITERATIONS, calibrate, checkNewPassword, needsUpgrade, passwordStrength, open, rawOpens, reseal, seal, unlock } from './vault.js';
import { PHRASE_LENGTHS, SOURCE_LABEL, SPARE_LIMIT, TEST_WALLETS, addAccount, addSpare, fingerprintsOf, identifySecret, newWords, reserveInbox, sparesOf, walletFrom, withKeys, wordsOf } from './wallets.js';
import { OWN_DOMAINS, assessSite } from './origins.js';
import { linksOf } from './coins.js';
import { readGovernance } from './governance.js';
import { walletFeatures } from './features.js';
import { ROLE, accountView, acctXvk, baseAddress, enterpriseAddress, rewardAddress } from './xpub.js';

export const WALLET_NAME = 'Cardafin Web Wallet';
/** CIP-104, "Account Public Key Export": a site asks for it with enable({ extensions: [{ cip: 104 }] }). */
export const ACCOUNT_KEY_CIP = 104;
/** CIP-95, the Conway governance extension: the account's DRep key and its stake keys, as public keys. */
export const GOVERNANCE_CIP = 95;
/** CIP-103, bulk signing: api.cip103.signTxs. */
export const BULK_SIGN_CIP = 103;
export const GAP_LIMIT = 20;
/** How many one-time addresses of the next account are looked at for money the person was paid (cardafin's INBOX_SIZE). */
export const PAID_REACH = 100;
/** How far along each chain of each account a key is looked for when a transaction needs one: well past where any wallet stops looking for coins. */
export const KEY_REACH = 200;

/** The longest transaction a page may hand over to be signed or sent, in bytes. (The network's own limit is 16 KB.) */
export const MAX_TX_BYTES = 64 * 1024;
/** The longest message a page may ask to have signed, in bytes. */
export const MAX_SIGN_DATA_BYTES = 16 * 1024;
/** No argument of any call from a page is longer than this many characters. */
const MAX_ARG_CHARS = 2 * MAX_TX_BYTES;

/**
 * How often one site may ask for the person's answer: more than ASK_LIMIT
 * requests within ASK_WINDOW_MS, and it is refused, with no window, for
 * ASK_COOL_DOWN_MS. (How many may wait at once is lib/approvals.js.)
 */
export const ASK_LIMIT = 10;
export const ASK_WINDOW_MS = 60_000;
export const ASK_COOL_DOWN_MS = 60_000;

/**
 * Wrong passwords: the first FREE_TRIES cost nothing; from then on every
 * wrong one makes the next try wait, TRY_DELAY_MS doubling each time up to
 * TRY_DELAY_MAX_MS. The count and the time are stored, so restarting the
 * worker or the browser does not clear them; the right password does.
 */
export const FREE_TRIES = 3;
export const TRY_DELAY_MS = 5_000;
export const TRY_DELAY_MAX_MS = 15 * 60_000;
export const tryDelayMs = (failed) => (failed < FREE_TRIES ? 0 : Math.min(TRY_DELAY_MAX_MS, TRY_DELAY_MS * 2 ** Math.min(failed - FREE_TRIES, 20)));

export { APPROVE_READY_MS, MAX_WAITING, MAX_WAITING_PER_ORIGIN };

const SESSION_KEY = 'session';
/** In the session store: when each site last asked, and until when it is refused. */
const ASKS_KEY = 'asks';
const NO_PASSWORD_YET = 'Set a password first. A wallet\'s keys are kept only encrypted under it.';
const PLAIN_KEY = 'This wallet\'s key was stored without a password. Set a password to keep using it.';
const ACTIVITY_LIMIT = 20;
/** Methods a locked wallet still answers. */
const WHILE_LOCKED = new Set(['state', 'unlock', 'lock', 'approval', 'answer', 'backupInfo', 'passwordStrength']);
const WATCH_ONLY = 'This wallet is watch-only: it holds no key to sign with.';

const hexOfAddress = (a) => toHex(addressBytes(a));
const cleanName = (name) => cleanText(name, 200).slice(0, 40);
const pathOf = (index) => `m/1852'/1815'/${index}'`;

/** Any error -> what the wallet's pages receive: { code, message }, nothing more. */
export function toUiError(error) {
  if (error instanceof WalletError) return error.toJSON();
  if (error && CODES.includes(error.code)) return { code: error.code, message: String(error.message ?? '') };
  if (error instanceof Cip30Error) return { code: 'REFUSED', message: error.info };
  // vendor/keys throws plain Errors whose messages are written for a person (a wrong word, a bad checksum).
  if (error instanceof Error && error.constructor === Error && error.message) return { code: 'INVALID', message: error.message.charAt(0).toUpperCase() + error.message.slice(1) + (/[.!?]$/.test(error.message) ? '' : '.') };
  return { code: 'INVALID', message: 'Something went wrong in the wallet.' };
}

/** Any error -> what a page receives: CIP-30's { code, info }. */
export function toWireError(error) {
  if (error instanceof Cip30Error) return error.toWire();
  if (error && typeof error.code === 'number' && typeof error.info === 'string') return { code: error.code, info: error.info };
  return { code: APIErrorCode.InternalError, info: 'the wallet could not answer' };
}

export function createService({
  storage,
  session,
  fetch: fetchFn = globalThis.fetch,
  clock = () => Date.now(),
  providerFor,
  openWindow,
  closeWindow,
  scheduleLock = () => {},
  // How many PBKDF2 rounds a new vault gets. Left out: as many as take about half a second on this computer
  // (lib/vault.js calibrate), measured once. A number: exactly that many (tests).
  kdfIterations,
  minIterations = MIN_ITERATIONS,
  version = '',
  chainTimeoutMs = 5000,
  mainnetSending = false,
  // Whether this browser tells the wallet that the computer's screen locked: 'yes', 'no' (it has no way to), or
  // 'unsure' (it has the event and does not promise to send it). Anything but 'yes' is said in Settings.
  screenLock = 'yes',
  askLimit = ASK_LIMIT,
} = {}) {
  // The vault key while unlocked, when the person chose to keep it in the worker's memory only (`settings.keepKey`).
  let memoryKey = null;
  const store = createStore(storage, { keyFor: (clear) => sessionRaw(clear) });
  let calibrated = null;
  /** The rounds a vault made (or brought up to date) now gets. */
  async function targetIterations() {
    if (Number.isInteger(kdfIterations)) return kdfIterations;
    calibrated ??= calibrate().catch(() => undefined);
    return (await calibrated) ?? undefined;
  }
  const approvals = createApprovals({ openWindow, closeWindow });
  /** Requests whose window last showed the locked view: their yes button is drawn (and waits) again after the unlock. */
  const approvalLocked = new Set();
  const providers = new Map();
  const chainCache = new Map();
  /** Payments the person is putting together in the wallet itself (lib/features.js): in memory only, gone at the lock. */
  const drafts = new Map();

  // --- reading the state ------------------------------------------------------------------------

  /** Wallets carried over from version 1 know their accounts only as acct_xvk: fill in the rest, once. */
  async function repaired(wallet) {
    if (wallet.kind !== 'hd' || wallet.accounts.every((a) => a.xpubHex)) return wallet;
    const accounts = [];
    for (const a of wallet.accounts) {
      if (a.xpubHex) {
        accounts.push(a);
        continue;
      }
      const xpubHex = toHex(decodeBech32(a.xvk).bytes);
      const view = accountView(xpubHex);
      accounts.push({ index: a.index, xpubHex, stakeKeyHashHex: await view.stakeHash(), paymentKeyHashHex: await view.hashAt(ROLE.external, 0) });
    }
    return { ...wallet, accounts };
  }

  async function read() {
    const state = await store.read();
    if (!state.wallets.some((w) => w.kind === 'hd' && w.accounts.some((a) => !a.xpubHex))) return state;
    return store.update(async (s) => {
      s.wallets = await Promise.all(s.wallets.map(repaired));
    });
  }

  const networkOf = (state) => NETWORKS[state.network];
  const onMainnet = (state) => state.network === 'mainnet';
  // Mainnet is read-only in this release: the wallet signs in (signData) and shows
  // what is there, but does not sign or send a transaction with real money. It is
  // switched on by building with `mainnetSending: true`, a decision for the owner.
  const READ_ONLY = 'Mainnet is read-only in this version of the wallet: it does not sign or send payments with real money yet.';

  // --- the lock ---------------------------------------------------------------------------------

  /** The vault key bytes while unlocked; null when locked or when there is no password. */
  async function sessionRaw(state) {
    if (!state.vault) return null;
    const s = memoryKey ?? (await session.get(SESSION_KEY))?.[SESSION_KEY];
    if (!s?.key) return null;
    if (s.until !== null && s.until <= clock()) {
      await lock();
      return null;
    }
    return fromHex(s.key);
  }

  /** 'open' (no password), 'locked' or 'unlocked'. */
  async function statusOf(state) {
    if (!state.vault) return 'open';
    return (await sessionRaw(state)) ? 'unlocked' : 'locked';
  }

  async function markUnlocked(state, raw) {
    const minutes = state.settings.autoLockMinutes;
    const until = minutes > 0 ? clock() + minutes * 60e3 : null;
    if (state.settings.keepKey === 'memory') {
      // Kept in this worker only: when Chrome stops the worker the key is gone and the wallet is locked.
      memoryKey = { key: toHex(raw), until };
      await session.remove(SESSION_KEY);
    } else {
      memoryKey = null;
      await session.set({ [SESSION_KEY]: { key: toHex(raw), until } });
    }
    await scheduleLock(until);
  }

  async function lock() {
    memoryKey = null;
    await session.remove(SESSION_KEY);
    await scheduleLock(null);
    store.forget();
    // Nothing a person was half-way through outlives the lock.
    drafts.clear();
    chainCache.clear();
  }

  /** The person is here: the auto-lock clock starts again. */
  async function touch(state) {
    const raw = await sessionRaw(state);
    if (raw && state.settings.autoLockMinutes > 0) await markUnlocked(state, raw);
  }

  // --- secrets ----------------------------------------------------------------------------------

  /** Was this wallet's key stored without a password (by a version that allowed it)? */
  const inClear = (wallet) => Boolean(wallet?.secret && Object.hasOwn(wallet.secret, 'plain'));

  /** A wallet's secret, for one use. A key that lies in clear is not used at all: a password comes first. */
  async function payloadOf(state, wallet) {
    if (wallet.watch || !wallet.secret) throw fail('WATCH_ONLY', WATCH_ONLY);
    if (inClear(wallet)) throw fail('PASSWORD_REQUIRED', PLAIN_KEY);
    const raw = await sessionRaw(state);
    if (!raw) throw fail('LOCKED', 'The wallet is locked.');
    return open(raw, state.vault, wallet.id, wallet.secret);
  }

  /**
   * Every key that lies in clear, encrypted under `raw`; the plain copy is
   * replaced, not kept beside it. Such a wallet stays marked `testOnly`: its
   * key was on disk unencrypted once, so it is never used on mainnet.
   */
  async function sealPlain(vault, wallets, raw) {
    const out = [];
    for (const w of wallets) out.push(inClear(w) ? { ...w, testOnly: true, secret: await seal(raw, vault, w.id, w.secret.plain) } : w);
    return out;
  }

  // --- wrong passwords --------------------------------------------------------------------------

  let passwordQueue = Promise.resolve();

  const waitWords = (ms) => {
    const seconds = Math.ceil(ms / 1000);
    return seconds < 90 ? `${seconds} ${seconds === 1 ? 'second' : 'seconds'}` : `${Math.ceil(seconds / 60)} minutes`;
  };

  /**
   * The vault key for a password, or BAD_PASSWORD; TOO_MANY_TRIES while a
   * wrong try is being waited out. Every place the password is asked comes
   * through here (unlock, show the words, change the password), one at a
   * time, so tries cannot be made side by side to get past the count.
   */
  function passwordRaw(password) {
    const run = passwordQueue.then(async () => {
      const state = await read();
      if (!state.vault) throw fail('NOT_FOUND', 'This wallet has no password.');
      const tries = state.tries ?? {};
      const failed = Number.isInteger(tries.failed) && tries.failed > 0 ? tries.failed : 0;
      const wait = (Number(tries.notBefore) || 0) - clock();
      if (wait > 0) throw fail('TOO_MANY_TRIES', `Too many wrong passwords. Try again in ${waitWords(wait)}.`);
      if (typeof password !== 'string' || password.length === 0) throw fail('BAD_PASSWORD', 'Enter your password.');
      let raw;
      try {
        raw = await unlock(state.vault, password, { minIterations });
      } catch (error) {
        if (error?.code !== 'BAD_PASSWORD') throw error;
        const delay = tryDelayMs(failed + 1);
        await store.update((s) => {
          s.tries = { failed: failed + 1, notBefore: delay ? clock() + delay : 0 };
        });
        throw delay ? fail('BAD_PASSWORD', `That password is not right. Wait ${waitWords(delay)} before the next try.`) : error;
      }
      if (failed > 0 || tries.notBefore) await store.update((s) => {
        delete s.tries;
      });
      return raw;
    });
    passwordQueue = run.catch(() => {});
    return run;
  }

  // --- how often a site may ask -----------------------------------------------------------------

  let asks = null; // Map origin -> { times: [ms], until: ms }, kept in the session store too: a restarted worker forgets nothing
  let asksLoading = null;

  async function asksLoaded() {
    if (!asks) {
      asksLoading ??= (async () => {
        let stored;
        try {
          stored = (await session.get(ASKS_KEY))?.[ASKS_KEY];
        } catch {
          stored = undefined;
        }
        asks = new Map(Object.entries(stored && typeof stored === 'object' ? stored : {}));
      })();
      await asksLoading;
    }
    return asks;
  }

  const askedTooOften = () => apiError(APIErrorCode.Refused, 'this site asked the wallet too many times; it is refused for a minute');
  const tooManyWaiting = () => apiError(APIErrorCode.Refused, 'too many requests are already waiting for an answer in the wallet');

  /**
   * Refuse a site that is being refused for asking too often; with `count`,
   * also count this request, and start refusing when it is one too many
   * (what the site has waiting is dropped then, too). Nothing between
   * reading the record and changing it waits, so requests made side by side
   * are each counted.
   */
  async function mayAsk(origin, { count = false } = {}) {
    const map = await asksLoaded();
    const now = clock();
    const seen = map.get(origin);
    if (seen?.until > now) throw askedTooOften();
    if (!count) return;
    const times = [...(Array.isArray(seen?.times) ? seen.times : []).filter((t) => t > now - ASK_WINDOW_MS && t <= now), now];
    const over = times.length > askLimit;
    map.set(origin, over ? { times: [], until: now + ASK_COOL_DOWN_MS } : { times, until: 0 });
    for (const [o, a] of map) if (!(a.until > now) && !(a.times ?? []).some((t) => t > now - ASK_WINDOW_MS)) map.delete(o);
    try {
      await session.set({ [ASKS_KEY]: Object.fromEntries(map) });
    } catch {
      // Kept in memory all the same.
    }
    if (over) {
      approvals.rejectOrigin(origin, 'the site asked too many times');
      throw askedTooOften();
    }
  }

  /** Before any work is done for a request that will need a window: is this site refused, or is the queue full? */
  async function roomToAsk(origin) {
    await mayAsk(origin);
    if (!approvals.room(origin)) throw tooManyWaiting();
  }

  // --- the mainnet rules ------------------------------------------------------------------------

  /** Why this wallet cannot be used on the network in use, or null if it can. */
  function unusable(state, wallet) {
    if (!onMainnet(state)) return null;
    if (!state.vault) return 'On mainnet the wallet needs a password.';
    if (wallet.builtin) return 'A test wallet: its words are public, so it cannot be used on mainnet.';
    if (wallet.testOnly) return 'Made without a password, for test money only. It cannot be used on mainnet.';
    return null;
  }

  function requirePasswordOnMainnet(state, what) {
    if (onMainnet(state) && !state.vault) throw fail('MAINNET', `Set a password before you ${what} on mainnet.`);
  }

  function activeOf(state) {
    const wallet = state.wallets.find((w) => w.id === state.activeWalletId);
    return wallet && !unusable(state, wallet) ? wallet : null;
  }

  const walletOf = (state, id) => {
    const wallet = state.wallets.find((w) => w.id === id);
    if (!wallet) throw fail('NOT_FOUND', 'There is no such wallet.');
    return wallet;
  };

  // --- what a wallet looks like from outside ----------------------------------------------------

  function accountsOf(wallet, networkId) {
    if (wallet.kind === 'stake') {
      // A watched stake address: the wallet knows the stake key's hash and nothing else. Its addresses are whatever the network lists.
      return [{ index: null, path: null, stakeAddress: stakeOnlyAddress(networkId, wallet), paymentAddress: null }];
    }
    if (wallet.kind === 'key') {
      return [{ index: null, path: null, stakeAddress: rewardAddress(networkId, wallet.keyHashHex), paymentAddress: baseAddress(networkId, wallet.keyHashHex, wallet.keyHashHex) }];
    }
    return wallet.accounts.map((a) => ({
      index: a.index,
      path: pathOf(a.index),
      stakeAddress: rewardAddress(networkId, a.stakeKeyHashHex),
      paymentAddress: baseAddress(networkId, a.paymentKeyHashHex, a.stakeKeyHashHex),
    }));
  }

  function activeAccountOf(wallet, networkId) {
    const accounts = accountsOf(wallet, networkId);
    return wallet.kind !== 'hd' ? accounts[0] : accounts.find((a) => a.index === wallet.activeAccount) ?? accounts[0];
  }

  /** The stake address of a watched stake key on a network (a script's stake address keeps its kind). */
  function stakeOnlyAddress(networkId, wallet) {
    return wallet.script ? bech32Address(fromHex((0xf0 | networkId).toString(16) + wallet.stakeKeyHashHex)) : rewardAddress(networkId, wallet.stakeKeyHashHex);
  }

  /**
   * The accounts a site given the keys gets: the ones in use, then the next
   * one. When the next one was found used on the network before (`lookFurther`),
   * the ones after it too, as far as the first that was not: `next` marks
   * that last one, `usedBefore` the ones passed over on the way.
   */
  function sharedAccounts(wallet, networkId) {
    const used = wallet.accounts.map((a) => ({ index: a.index, publicKeyHex: a.xpubHex, stakeAddress: rewardAddress(networkId, a.stakeKeyHashHex), next: false }));
    const spares = sparesOf(wallet);
    spares.forEach((a, i) => {
      const last = i === spares.length - 1;
      used.push({ index: a.index, publicKeyHex: a.xpubHex, stakeAddress: rewardAddress(networkId, a.stakeKeyHashHex), next: last, ...(last ? {} : { usedBefore: true }) });
    });
    return used;
  }

  async function viewOf(state) {
    const status = await statusOf(state);
    const net = networkOf(state);
    const locked = status === 'locked';
    return {
      name: WALLET_NAME,
      version,
      status,
      hasPassword: Boolean(state.vault),
      // A password comes before any wallet, on every network (createWallet, importWallet, addTestWallets: PASSWORD_REQUIRED).
      passwordRequired: !state.vault,
      // True when a key lies in clear from an earlier version: nothing is signed until a password is set (which encrypts it).
      needsPassword: !locked && state.wallets.some(inClear),
      // Wrong passwords: no try is taken before this time (ms); null when there is nothing to wait for.
      unlockNotBefore: Number(state.tries?.notBefore) > clock() ? Number(state.tries.notBefore) : null,
      network: state.network,
      networkName: net.name,
      networkId: net.id,
      testNetwork: net.test,
      networks: Object.entries(NETWORKS).map(([id, n]) => ({ id, name: n.name, test: n.test })),
      settings: { ...state.settings, autoLockChoices: AUTO_LOCK_CHOICES, keepKeyChoices: KEEP_KEY_CHOICES, siteIdleChoices: SITE_IDLE_CHOICES },
      // Signing and sending with real money is off unless this build turned it on.
      mainnetSending: Boolean(mainnetSending),
      // 'yes', 'no' or 'unsure': does the browser say when the computer's screen locks (the lock that follows it).
      screenLock: ['yes', 'no', 'unsure'].includes(screenLock) ? screenLock : 'no',
      activeWalletId: locked ? null : activeOf(state)?.id ?? null,
      wallets: locked ? [] : state.wallets.map((w) => ({
        id: w.id,
        name: w.name,
        kind: w.kind,
        source: w.source,
        sourceLabel: w.kind === 'key' ? `single key (${w.keyFormat})` : w.kind === 'stake' ? 'watch-only (a stake address)' : SOURCE_LABEL[w.source],
        // Watch-only: reads everything, signs nothing. `passphrase`: its recovery phrase has a passphrase ("25th word").
        watch: Boolean(w.watch),
        passphrase: Boolean(w.passphrase),
        builtin: Boolean(w.builtin),
        testOnly: Boolean(w.testOnly || w.builtin),
        needsPassword: inClear(w),
        unusable: unusable(state, w),
        canAddAccount: w.kind === 'hd' && w.source !== 'account' && !w.watch,
        hasWords: w.source === 'phrase',
        activeAccount: w.kind === 'hd' ? w.activeAccount : null,
        accounts: accountsOf(w, net.id),
      })),
      testWallets: TEST_WALLETS.map((t) => ({ id: t.id, name: t.name, accounts: t.accounts, description: t.description, here: state.wallets.some((w) => w.builtin === t.id) })),
      // `shown`: the origin for a narrow list, cut in the middle so the end of the host stays in sight (explain.js clipOrigin).
      sites: locked ? [] : permissions.list(state, activeOf(state)?.id ?? null, clock()).map((site) => ({ ...site, shown: clipOrigin(site.origin) })),
      // What a site may be given, for the screens that choose it.
      siteLevels: permissions.LEVELS.map((id) => ({ id, ...permissions.LEVEL_WORDS[id] })),
      phraseLengths: PHRASE_LENGTHS,
      activity: locked ? [] : state.activity.map((a) => ({ ...a, shown: clipOrigin(a.origin) })),
    };
  }

  async function log(entry) {
    await store.update((s) => {
      s.activity = [{ at: clock(), ...entry }, ...s.activity].slice(0, ACTIVITY_LIMIT);
    });
  }

  // --- the chain --------------------------------------------------------------------------------

  function provider(state) {
    // `choice`: who the person chose to read a public network through (Koios, Blockfrost with their own key, their own server).
    const choice = state.data?.providers?.[state.network];
    const key = `${state.network}|${state.settings.devServer}|${state.settings.localNode}|${choice ? JSON.stringify(choice) : ''}`;
    if (!providers.has(key)) {
      if (typeof providerFor !== 'function') throw fail('NETWORK', 'No network provider is available.');
      if (providers.size > 16) providers.clear();
      providers.set(key, providerFor(state.network, { fetch: fetchFn, devServer: state.settings.devServer, localNode: state.settings.localNode, choice }));
    }
    return providers.get(key);
  }

  function within(promise) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(fail('NETWORK', 'The network did not answer in time.')), chainTimeoutMs);
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
  }

  const cacheKey = (state, what) => `${state.network}|${state.settings.devServer}|${state.settings.localNode}|${state.data?.providers?.[state.network]?.kind ?? ''}|${what}`;

  /**
   * Every address the network has seen with this stake address, or null when
   * it cannot be asked. Kept for 30 seconds: good enough for showing things,
   * never for deciding which keys sign (see `coinsSpent`).
   */
  async function knownAddresses(state, stakeAddress) {
    const key = cacheKey(state, stakeAddress);
    const hit = chainCache.get(key);
    if (hit && hit.until > clock()) return hit.value;
    let value;
    try {
      value = new Set(await within(provider(state).accountAddresses(stakeAddress)));
    } catch {
      value = null;
    }
    chainCache.set(key, { value, until: clock() + (value ? 30e3 : 10e3) });
    return value;
  }

  /**
   * One account's addresses. Its first address is always listed as used, so a
   * site has somewhere to pay; the rest come from the network (base addresses
   * on both chains, until GAP_LIMIT in a row are unused). `chain` says whether
   * the network could be asked.
   */
  async function addressesOf(state, wallet, accountIndex) {
    const networkId = networkOf(state).id;
    if (wallet.kind === 'stake') {
      const reward = stakeOnlyAddress(networkId, wallet);
      const seen = await knownAddresses(state, reward);
      const list = [...(seen ?? [])].filter((address) => carriesStake(address, wallet.stakeKeyHashHex));
      return { reward, first: list[0] ?? null, used: list, unused: [], change: list[0] ?? null, all: list, chain: seen !== null };
    }
    if (wallet.kind === 'key') {
      const first = baseAddress(networkId, wallet.keyHashHex, wallet.keyHashHex);
      const reward = rewardAddress(networkId, wallet.keyHashHex);
      const seen = await knownAddresses(state, reward);
      return { reward, first, used: [first], unused: [], change: first, all: [first, enterpriseAddress(networkId, wallet.keyHashHex)], chain: seen !== null };
    }
    const account = wallet.accounts.find((a) => a.index === accountIndex);
    if (!account) throw apiError(APIErrorCode.AccountChange, 'the account changed; call enable() again');
    const reward = rewardAddress(networkId, account.stakeKeyHashHex);
    const first = baseAddress(networkId, account.paymentKeyHashHex, account.stakeKeyHashHex);
    const seen = await knownAddresses(state, reward);
    if (!seen) return { reward, first, used: [first], unused: [], change: first, all: [first], chain: false };
    const view = accountView(account.xpubHex);
    const used = [first];
    const firstUnused = {};
    // An index handed out as a PRIVATE address (lib/features.js) is never used for an ordinary one too: the two would
    // carry the same key hash, and anyone could tie the private address to the account by it.
    const privately = new Set((state.data?.receive?.[`${wallet.id}/${accountIndex}`]?.issued ?? []).filter((i) => i.kind === 'private').map((i) => `${i.role ?? 0}/${i.index}`));
    for (const role of [ROLE.external, ROLE.internal]) {
      let gap = 0;
      for (let i = 0; gap < GAP_LIMIT && i < 1000; i += 1) {
        const address = await view.base(networkId, role, i);
        if (seen.has(address)) {
          if (address !== first) used.push(address);
          gap = 0;
        } else {
          gap += 1;
          if (!privately.has(`${role}/${i}`)) firstUnused[role] ??= address;
        }
      }
    }
    // A reader that names only the addresses holding a coin now (a local node's indexer) leaves holes longer than
    // the gap wherever coins came and went: after a few dozen payments the newest change lies past GAP_LIMIT
    // emptied addresses, and the walk above stops short of it. So an address the reader names for this stake key
    // that the walk did not reach is looked for by its key, as far as a key is ever looked for (KEY_REACH), and
    // counted when it is this account's. (Seen on a devnet: a wallet with 3,691 ada showed 3,076.)
    for (const address of seen) {
      if (used.includes(address) || !carriesStake(address, account.stakeKeyHashHex)) continue;
      let at;
      try {
        at = await view.locate(toHex(addressBytes(address).subarray(1, 29)), KEY_REACH);
      } catch {
        at = undefined;
      }
      if (at && (at.role === ROLE.external || at.role === ROLE.internal) && (await view.base(networkId, at.role, at.index)) === address) used.push(address);
    }
    const unused = firstUnused[ROLE.external] && firstUnused[ROLE.external] !== first ? [firstUnused[ROLE.external]] : [];
    const change = firstUnused[ROLE.internal] ?? first;
    return { reward, first, used, unused, change, all: [...new Set([...used, ...unused, change])], chain: true };
  }

  /** The accounts past the ones in use where the person is, or may be, paid: all but those found used by another wallet. */
  const paidSpares = (wallet) => sparesOf(wallet).filter((a) => a.found !== 'used');

  /** Is this an address whose stake part is this key hash? */
  function carriesStake(address, stakeKeyHashHex) {
    try {
      const b = addressBytes(address);
      return b.length >= 57 && toHex(b.subarray(29, 57)) === stakeKeyHashHex;
    } catch {
      return false;
    }
  }

  /**
   * Where a site given the account keys has payments land: the one-time
   * addresses of the next account (enterprise addresses, `PAID_REACH` of
   * them: cardafin hands out at most that many per account). They carry no
   * stake key, so the network is asked about each by name.
   */
  async function paidAddresses(state, wallet) {
    const networkId = networkOf(state).id;
    const out = [];
    // Every account past the ones in use where the person may have been paid: payments land in the one the site chose
    // among them. One that another wallet with the same phrase used (`found: 'used'`) is not counted here: its money
    // was not paid on cardafin, and it is not this account's. (The wallet signs for it all the same: `coinsSpent`.)
    for (const spare of paidSpares(wallet)) {
      const view = accountView(spare.xpubHex);
      for (let i = 0; i < PAID_REACH; i += 1) out.push(enterpriseAddress(networkId, await view.hashAt(ROLE.external, i)));
      // What came back as change when some of it was spent sits on that account's ordinary addresses, which its stake key finds.
      for (const address of (await knownAddresses(state, rewardAddress(networkId, spare.stakeKeyHashHex))) ?? []) if (carriesStake(address, spare.stakeKeyHashHex)) out.push(address);
    }
    return out;
  }

  /** The coins on those addresses: what the person was paid and has not moved yet. Null when the network cannot be asked. */
  async function paidUtxos(state, wallet) {
    if (wallet.kind !== 'hd' || !wallet.next) return [];
    const key = `${state.network}|${state.settings.devServer}|${state.settings.localNode}|paid|${paidSpares(wallet).map((a) => a.xpubHex).join(',')}`;
    const hit = chainCache.get(key);
    if (hit && hit.until > clock()) return hit.value;
    let value;
    try {
      const paidAddressList = await paidAddresses(state, wallet);
      value = await within(provider(state).utxos(paidAddressList));
    } catch {
      value = null;
    }
    chainCache.set(key, { value, until: clock() + (value ? 30e3 : 10e3) });
    return value;
  }

  const refOf = (x) => `${x.txHash}#${Number(x.outputIndex)}`;

  /**
   * The coins a transaction spends, looked up NOW: Map "<tx>#<index>" -> coin.
   *
   * Signing must not lean on what the wallet remembers of the chain. It used
   * to: the keys were chosen from the coins on the addresses `knownAddresses`
   * had listed up to 30 seconds earlier, so a coin that had just arrived at
   * an address not on that list (tokens minted to a fresh receive address)
   * was not seen as this wallet's, its key was left out, and the network
   * refused the transaction for a missing signature — until the list ran out.
   *
   * So each input is asked for by its reference where the network can answer
   * that (`provider.outputs`), which also says where other people's and
   * contracts' coins lie. What is left is looked for among every coin of
   * every account of this wallet, on lists asked for afresh; and, last, on
   * the one-time addresses the person is paid at. Whose key a coin needs is
   * then worked out from its address by derivation (`keyOf`), not from any
   * list. A coin that cannot be found at all is simply not in the map.
   */
  async function coinsSpent(state, wallet, refs) {
    const wanted = new Set(refs.map(refOf));
    const found = new Map();
    if (wanted.size === 0) return found;
    const take = (list) => {
      for (const u of list ?? []) {
        const ref = refOf(u);
        if (wanted.has(ref) && !found.has(ref) && typeof u.address === 'string') found.set(ref, u);
      }
    };
    const done = () => found.size === wanted.size;
    let p;
    try {
      p = provider(state);
    } catch {
      return found;
    }
    if (typeof p.outputs === 'function') {
      try {
        take(await within(p.outputs(refs.map((r) => ({ txHash: r.txHash, outputIndex: Number(r.outputIndex) })))));
      } catch {
        // Not every network answers by reference; the lists below are asked instead.
      }
    }
    if (done()) return found;
    const networkId = networkOf(state).id;
    try {
      const addresses = new Set();
      if (wallet.kind === 'key') {
        addresses.add(baseAddress(networkId, wallet.keyHashHex, wallet.keyHashHex)).add(enterpriseAddress(networkId, wallet.keyHashHex));
      }
      const stakes = wallet.kind === 'key' ? [{ stakeKeyHashHex: wallet.keyHashHex }] : wallet.kind === 'stake' ? [] : everyAccount(wallet);
      for (const a of stakes) {
        if (a.xpubHex) addresses.add(await accountView(a.xpubHex).base(networkId, ROLE.external, 0));
        const reward = rewardAddress(networkId, a.stakeKeyHashHex);
        const listed = await within(p.accountAddresses(reward));
        // What was just learnt is what the next read sees too.
        chainCache.set(cacheKey(state, reward), { value: new Set(listed), until: clock() + 30e3 });
        for (const address of listed) addresses.add(address);
      }
      // …and on the private addresses this wallet handed out, which no stake key lists.
      for (const [key, slot] of Object.entries(state.data?.receive ?? {})) {
        if (!key.startsWith(`${wallet.id}/`) || wallet.kind !== 'hd') continue;
        const record = wallet.accounts.find((a) => `${wallet.id}/${a.index}` === key);
        for (const i of record ? slot?.issued ?? [] : []) if (i.kind === 'private') addresses.add(enterpriseAddress(networkId, await accountView(record.xpubHex).hashAt(i.role ?? 0, i.index)));
      }
      take(await within(p.utxos([...addresses])));
    } catch {
      // The network could not be asked: what was found so far is what there is.
    }
    for (const spare of sparesOf(wallet)) {
      if (done()) break;
      try {
        const view = accountView(spare.xpubHex);
        const oneTime = [];
        for (let i = 0; i < PAID_REACH; i += 1) oneTime.push(enterpriseAddress(networkId, await view.hashAt(ROLE.external, i)));
        take(await within(p.utxos(oneTime)));
      } catch {
        // As above.
      }
    }
    return found;
  }

  /** Is this the account what was paid is counted with? The wallet's first, so it is counted once. */
  const holdsPaid = (wallet, accountIndex) => wallet.kind === 'hd' && Boolean(wallet.next) && accountIndex === Math.min(...wallet.accounts.map((a) => a.index));

  /**
   * An account's coins. The wallet's first account also counts what the
   * person was paid at the next account's one-time addresses: the wallet
   * signs for those too, so a site sees money that can be spent.
   */
  async function utxosOf(state, wallet, accountIndex) {
    const a = await addressesOf(state, wallet, accountIndex);
    if (!a.chain) throw apiError(APIErrorCode.InternalError, 'the wallet could not reach the network');
    try {
      const own = await within(provider(state).utxos(a.all));
      if (!holdsPaid(wallet, accountIndex)) return own;
      const paid = (await paidUtxos(state, wallet)) ?? [];
      const seen = new Set(own.map((u) => `${u.txHash}#${u.outputIndex}`));
      return [...own, ...paid.filter((u) => !seen.has(`${u.txHash}#${u.outputIndex}`))];
    } catch {
      throw apiError(APIErrorCode.InternalError, 'the wallet could not reach the network');
    }
  }

  // --- whose key is this? -----------------------------------------------------------------------

  const everyAccount = (wallet) => (wallet.kind === 'hd' ? [...wallet.accounts, ...sparesOf(wallet)] : []);

  /**
   * For the signing window, the accounts past the ones in use. `paidAccounts`: where the person
   * is paid: the last of them (the unused one a site has payments land in), any that was found
   * used at its one-time addresses (`lookFurther`), and any whose one-time address a coin of this
   * transaction lies at (`oneTime`). `passedAccounts`: the others, which another wallet with the
   * same phrase used before. `paidAccount` is the first of `paidAccounts` (what the window was
   * told before there could be several).
   */
  function paidAccountsOf(wallet, oneTime = new Set()) {
    const spares = sparesOf(wallet).filter((a) => !wallet.accounts.some((x) => x.index === a.index));
    const paid = spares.filter((a, i) => i === spares.length - 1 || a.found === 'paid' || a.inbox || oneTime.has(a.index)).map((a) => a.index);
    const passed = spares.map((a) => a.index).filter((i) => !paid.includes(i));
    return { paidAccount: paid[0] ?? null, ...(paid.length > 1 ? { paidAccounts: paid } : {}), ...(passed.length > 0 ? { passedAccounts: passed } : {}) };
  }

  // --- the first account that is really unused --------------------------------------------------

  /**
   * Has the network seen this account? 'paid': something happened at one of
   * its first one-time addresses (where cardafin has payments to a username
   * land; they carry no stake key, and no wallet app uses them for anything
   * else). 'used': not that, but an address with its stake key is on the
   * network (another wallet with the same phrase). false: neither. Throws
   * when the network cannot be asked.
   */
  async function spareUsed(state, spare) {
    const networkId = networkOf(state).id;
    const p = provider(state);
    const view = accountView(spare.xpubHex);
    const oneTime = [];
    for (let i = 0; i < GAP_LIMIT; i += 1) oneTime.push(enterpriseAddress(networkId, await view.hashAt(ROLE.external, i)));
    // Where the network keeps what happened at an address, that is asked: an address paid and emptied was used. Else what lies there now.
    const paid = typeof p.txs === 'function' ? (await within(p.txs(oneTime, { limit: 1 }))).length > 0 : (await within(p.utxos(oneTime))).length > 0;
    if (paid) return 'paid';
    // Only an address that really carries this account's stake key counts: nothing is taken on a list's word.
    return (await within(p.accountAddresses(rewardAddress(networkId, spare.stakeKeyHashHex)))).some((address) => carriesStake(address, spare.stakeKeyHashHex)) ? 'used' : false;
  }

  /**
   * A site given the account keys has payments to the person land in the
   * first account after the ones in use that nothing has used. The wallet's
   * `next` is simply the account after the last one in use, and it may have
   * been used already: by another wallet with the same phrase, or as the
   * paid-into account of an earlier cardafin profile. So the wallet looks
   * on, one account at a time, until one is unused on this network (at most
   * SPARE_LIMIT), keeps the record of each (`more`, with `next` the spares),
   * and from then on shares, signs for and counts all of them. A used one is
   * shared too: it is the person's, and a profile that was paid into it
   * before goes on being paid there.
   *
   * Records are only ever added: what the wallet has shared it keeps signing
   * for, whatever the network says later. Needs the wallet unlocked (a new
   * account's key is derived from the secret) and the network; without
   * either, the wallet stays as it is. Asked at most every 30 seconds.
   */
  async function lookFurther(state, wallet) {
    if (wallet.kind !== 'hd' || !wallet.next || unusable(state, wallet)) return wallet;
    let current = wallet;
    try {
      while (sparesOf(current).length < SPARE_LIMIT) {
        const last = sparesOf(current).at(-1);
        const key = cacheKey(state, `spare|${last.xpubHex}`);
        const hit = chainCache.get(key);
        if (hit && hit.until > clock()) break;
        const verdict = await spareUsed(state, last);
        if (!verdict) {
          chainCache.set(key, { value: false, until: clock() + 30e3 });
          break;
        }
        // What was found of the account that is passed is kept with it: the signing window says it (`paidAccountsOf`).
        const marked = (a) => (a.index === last.index ? { ...a, found: verdict } : a);
        const passed = { ...current, next: marked(current.next), ...(current.more ? { more: current.more.map(marked) } : {}) };
        const grown = await addSpare(passed, await payloadOf(state, current));
        if (sparesOf(grown).length === sparesOf(current).length) break;
        const saved = await store.update((s) => {
          const i = s.wallets.findIndex((w) => w.id === wallet.id);
          // Added to what is stored now, never over it: another call may have looked further meanwhile.
          if (i >= 0 && sparesOf(s.wallets[i]).length < sparesOf(grown).length && s.wallets[i].next?.xpubHex === grown.next.xpubHex) s.wallets[i] = { ...s.wallets[i], next: grown.next, more: grown.more };
        });
        current = saved.wallets.find((w) => w.id === wallet.id) ?? grown;
      }
    } catch {
      // Locked, or the network could not be asked: what is known so far is what there is. Not asked again for ten seconds.
      const last = sparesOf(current).at(-1);
      if (last) chainCache.set(cacheKey(state, `spare|${last.xpubHex}`), { value: null, until: clock() + 10e3 });
    }
    return current;
  }

  /**
   * Where the key with this hash sits in this wallet: { account, role, index },
   * {} for a single key, or undefined. Found by derivation alone — every
   * account in use and the next one, receive and change chains, `KEY_REACH`
   * along each — so it does not matter whether the network, or the wallet,
   * has seen the address before.
   */
  async function keyOf(wallet, hashHex, stakeHint) {
    const wanted = String(hashHex).toLowerCase();
    if (wallet.kind === 'stake') return undefined;
    if (wallet.kind === 'key') return wanted === wallet.keyHashHex ? {} : undefined;
    for (const a of everyAccount(wallet)) if (a.stakeKeyHashHex === wanted) return { account: a.index, role: ROLE.stake, index: 0 };
    // The account's DRep key (CIP-105, role 3): what registers it as a representative and what its votes are signed with.
    for (const a of wallet.accounts) if ((await accountView(a.xpubHex).drepHash()) === wanted) return { account: a.index, role: ROLE.drep, index: 0 };
    // The account whose stake key the address carries is looked in first: that is nearly always where the key is.
    const accounts = everyAccount(wallet);
    const first = stakeHint ? accounts.find((a) => a.stakeKeyHashHex === stakeHint) : undefined;
    for (const a of first ? [first, ...accounts.filter((x) => x !== first)] : accounts) {
      const at = await accountView(a.xpubHex).locate(wanted, KEY_REACH);
      if (at) return { account: a.index, ...at };
    }
    return undefined;
  }

  /** Is this address this wallet's? { account } if so. A base address counts only with one of our stake keys. */
  async function ownerOf(wallet, address, reach = GAP_LIMIT) {
    let bytes;
    try {
      bytes = addressBytes(address);
    } catch {
      return undefined;
    }
    const type = bytes[0] >> 4;
    if (type !== 0x0 && type !== 0x6) return undefined;
    const payment = toHex(bytes.subarray(1, 29));
    if (wallet.kind === 'stake') return type === 0x0 && toHex(bytes.subarray(29, 57)) === wallet.stakeKeyHashHex ? { account: null } : undefined;
    if (wallet.kind === 'key') return payment === wallet.keyHashHex ? { account: null } : undefined;
    if (type === 0x0) {
      const stake = toHex(bytes.subarray(29, 57));
      const account = everyAccount(wallet).find((a) => a.stakeKeyHashHex === stake);
      if (!account) return undefined;
      return (await accountView(account.xpubHex).locate(payment)) ? { account: account.index } : undefined;
    }
    for (const a of everyAccount(wallet)) if (await accountView(a.xpubHex).locate(payment, reach)) return { account: a.index };
    return undefined;
  }

  // --- reading a transaction for the person -----------------------------------------------------

  const stringAssets = (assets) => Object.fromEntries(Object.entries(assets ?? {}).map(([k, v]) => [k, String(v)]));

  async function assetNames(state, units) {
    if (units.length === 0) return {};
    try {
      const info = (await within(provider(state).assets(units))) ?? {};
      return Object.fromEntries(Object.entries(info).map(([unit, i]) => [unit, { name: i.ticker || i.name, decimals: i.decimals ?? 0 }]));
    } catch {
      return {};
    }
  }

  /** Everything the approval window needs to say what a transaction does (lib/explain.js turns it into words). */
  async function txFacts(state, wallet, txHex, signing, spent = [], collateralCoins = []) {
    const networkId = networkOf(state).id;
    const parsed = inspectTx(fromHex(txHex));
    if (!parsed.ok) return { readable: false, reason: String(parsed.error.message).replace(/^not a transaction this wallet can read: /, ''), raw: txHex, signing };
    const tx = parsed.value;
    const stakeOwner = (hash) => everyAccount(wallet).find((a) => a.stakeKeyHashHex === hash)?.index ?? ((wallet.kind === 'key' && wallet.keyHashHex === hash) || (wallet.kind === 'stake' && wallet.stakeKeyHashHex === hash) ? null : undefined);
    const outputs = [];
    // Private addresses (no stake part) this wallet handed out may sit further along than the first few: look as far as the furthest.
    const reach = Math.max(GAP_LIMIT, ...Object.entries(state.data?.receive ?? {}).filter(([k]) => k.startsWith(`${wallet.id}/`)).flatMap(([, slot]) => (slot?.issued ?? []).map((i) => Number(i.index) + 1)).filter(Number.isFinite));
    for (const o of tx.outputs) {
      const own = await ownerOf(wallet, o.address, reach);
      let contract = false;
      try {
        const type = addressBytes(o.address)[0] >> 4;
        contract = type === 1 || type === 3 || type === 5 || type === 7;
      } catch {
        contract = false;
      }
      // An address the person saved themselves: the window names it, and says whether they checked it (lib/features.js, the address book).
      const saved = own ? undefined : (state.data?.book ?? []).find((b) => b.address === o.address);
      outputs.push({ address: o.address, assets: stringAssets(o.assets), yours: Boolean(own), account: own?.account ?? null, contract, datum: Boolean(o.datum), ...(saved ? { book: { name: saved.name, verified: saved.verified === true } } : {}) });
    }
    // Governance (lib/governance.js): votes, the certificates of a representative, and the combined delegations.
    const gov = readGovernance(txHex);
    const drepOwner = async (hash) => {
      if (wallet.kind !== 'hd') return undefined;
      for (const a of wallet.accounts) if ((await accountView(a.xpubHex).drepHash()) === hash) return a.index;
      return undefined;
    };
    const govCerts = new Map();
    for (const g of gov.certs) {
      const isDrep = g.type.startsWith('drep');
      const owner = g.credential.kind !== 'key' ? undefined : isDrep ? await drepOwner(g.credential.hash) : stakeOwner(g.credential.hash);
      govCerts.set(g.at, {
        type: g.type,
        own: owner !== undefined,
        account: owner ?? null,
        stakeAddress: !isDrep && g.credential.kind === 'key' ? rewardAddress(networkId, g.credential.hash) : null,
        ...(isDrep ? { drepHash: g.credential.hash } : {}),
        ...(g.deposit !== undefined ? { deposit: g.deposit } : {}),
        ...(g.refund !== undefined ? { refund: g.refund } : {}),
        ...(g.poolKeyHash ? { poolId: poolIdOf(g.poolKeyHash) } : {}),
        ...(g.drep ? { drep: g.drep.kind === 'key' || g.drep.kind === 'script' ? g.drep.hash : g.drep.kind } : {}),
        ...(g.anchorUrl !== undefined ? { anchorUrl: g.anchorUrl } : {}),
      });
    }
    const votes = [];
    for (const v of gov.votes) {
      const owner = v.voter.role === 'drep' && v.voter.kind === 'key' ? await drepOwner(v.voter.hash) : undefined;
      votes.push({ ...v, own: owner !== undefined, account: owner ?? null });
    }
    const certs = tx.certificates.map((c, at) => {
      if (c.type === 'other' && govCerts.has(at)) return govCerts.get(at);
      if (c.type === 'other') return { type: 'other', code: c.code, own: false };
      const owner = c.credential.kind === 'key' ? stakeOwner(c.credential.hash) : undefined;
      const out = { type: c.type, own: owner !== undefined, account: owner ?? null, stakeAddress: c.credential.kind === 'key' ? rewardAddress(networkId, c.credential.hash) : null };
      if (c.type === 'stakeRegistration' && c.deposit !== undefined) out.deposit = String(c.deposit);
      if (c.type === 'stakeDeregistration' && c.refund !== undefined) out.refund = String(c.refund);
      if (c.type === 'stakeDelegation') out.poolId = poolIdOf(c.poolKeyHash);
      if (c.type === 'voteDelegation') out.drep = c.drep.kind === 'key' || c.drep.kind === 'script' ? c.drep.hash : c.drep.kind;
      return out;
    });
    const withdrawals = tx.withdrawals.map((w) => {
      let hash;
      try {
        hash = toHex(addressBytes(w.rewardAddress).subarray(1, 29));
      } catch {
        hash = '';
      }
      const owner = stakeOwner(hash);
      return { rewardAddress: w.rewardAddress, amount: String(w.amount), own: owner !== undefined, account: owner ?? null };
    });
    // What goes in, by whose it is: 'yours', 'other' (another key), 'contract', or 'unknown' (the network could not say).
    const count = (whose) => spent.filter((c) => c.whose === whose).length;
    const yoursIn = {};
    for (const c of spent) {
      if (c.whose !== 'yours') continue;
      for (const [unit, q] of Object.entries(c.assets ?? {})) yoursIn[unit] = (yoursIn[unit] ?? 0n) + BigInt(q);
    }
    // Collateral: what of this wallet's is taken if the contract fails. Its own collateral coins, less what the
    // collateral return hands back to one of its own addresses. (The total the transaction declares is not used for
    // this: when the return goes to somebody else, the whole coin is lost to this wallet, whatever the total says.)
    let collateralRisk = null;
    if (tx.collateral.length > 0) {
      const put = {};
      for (const c of collateralCoins) {
        if (c.whose !== 'yours') continue;
        for (const [unit, q] of Object.entries(c.assets ?? {})) put[unit] = (put[unit] ?? 0n) + BigInt(q);
      }
      const back = tx.collateralReturn && (await ownerOf(wallet, tx.collateralReturn.address, reach)) ? tx.collateralReturn.assets : null;
      const risk = {};
      for (const [unit, q] of Object.entries(put)) {
        const left = q - BigInt(back?.[unit] ?? 0);
        if (left > 0n) risk[unit] = left;
      }
      // With no collateral return, a transaction that declares its total collateral is valid only if its collateral
      // coins add up to exactly that: no more than the total can be taken.
      if (!tx.collateralReturn && tx.totalCollateral !== null && risk.lovelace !== undefined && risk.lovelace > tx.totalCollateral) risk.lovelace = tx.totalCollateral;
      const known = collateralCoins.filter((c) => c.whose !== 'unknown').length;
      const yours = collateralCoins.filter((c) => c.whose === 'yours').length;
      collateralRisk = { yours, others: known - yours, unknown: tx.collateral.length - known, assets: stringAssets(risk), returnYours: tx.collateralReturn ? back !== null : null };
    }
    const units = [...new Set([...tx.outputs.flatMap((o) => Object.keys(o.assets)), ...Object.keys(tx.mint), ...Object.keys(yoursIn), ...Object.keys(collateralRisk?.assets ?? {})])].filter((u) => u !== 'lovelace');
    return {
      readable: true,
      fee: String(tx.fee),
      outputs,
      mint: Object.entries(tx.mint).map(([unit, q]) => ({ unit, quantity: String(q) })),
      certs,
      withdrawals,
      scripts: Boolean(tx.scripts),
      collateral: tx.collateral.length,
      totalCollateral: tx.totalCollateral === null ? null : String(tx.totalCollateral),
      collateralRisk,
      governance: Boolean(tx.governance),
      // What of the governance parts was read: `complete` false (a proposal, or anything not understood) keeps the window's title honest.
      gov: { complete: gov.complete, proposals: gov.proposals, votes },
      // What spending these coins together shows about the wallet (lib/coins.js): [] when nothing new.
      links: linksOf(spent.filter((c) => c.whose === 'yours' && c.address).map((c) => c.address)),
      otherFields: [...tx.otherFields],
      isValid: tx.isValid,
      metadata: tx.auxData !== null,
      donation: tx.donation === null ? null : String(tx.donation),
      inputs: { count: tx.inputs.length, yours: count('yours'), others: count('other'), contract: count('contract'), unknown: tx.inputs.length - count('yours') - count('other') - count('contract'), yoursAssets: stringAssets(yoursIn) },
      signing,
      names: await assetNames(state, units),
    };
  }

  // --- what a website may call ------------------------------------------------------------------

  const NOT_ALLOWED = {
    balance: 'this site was given the addresses only: the person can let it see the balance in the wallet',
    sign: 'this site may read only: the person can let it ask for signatures in the wallet',
  };

  /**
   * The wallet and the ONE account this site was given, for a call that
   * needs `need` ('addresses', 'balance' or 'sign'; lib/permissions.js). A
   * locked wallet cannot tell whether a site is connected (who is connected
   * is part of what is locked), so that is said first.
   */
  async function connected(origin, need = 'addresses') {
    const state = await read();
    if ((await statusOf(state)) === 'locked') throw apiError(APIErrorCode.Refused, 'the wallet is locked; call enable() to ask the person to unlock it');
    const wallet = activeOf(state);
    const now = clock();
    const grant = wallet ? permissions.grantFor(state, origin, wallet.id, { now }) : undefined;
    if (!grant) throw apiError(APIErrorCode.Refused, 'this site is not connected; call enable() first');
    if (!permissions.allows(grant, need)) throw apiError(APIErrorCode.Refused, NOT_ALLOWED[need]);
    let account = null;
    if (wallet.kind === 'hd') {
      account = Number.isInteger(grant.account) ? grant.account : wallet.activeAccount;
      if (!wallet.accounts.some((a) => a.index === account)) throw apiError(APIErrorCode.AccountChange, 'the account this site was given is gone; call enable() again');
    }
    // Using a permission keeps it alive (it runs out after `siteIdleDays` unused). Written at most once an hour.
    if (now - Number(grant.used ?? 0) >= 60 * 60 * 1000) await store.update((s) => { permissions.touch(s, origin, wallet.id, now); });
    return { state, wallet, account, grant };
  }

  /** Coins the person froze are not handed to a site, and not counted for it: it cannot build a payment out of them. */
  const notFrozen = (state, utxos) => {
    const frozen = new Set(state.data?.frozen ?? []);
    return frozen.size === 0 ? utxos : utxos.filter((u) => !frozen.has(refOf(u)));
  };

  const walletRef = (wallet) => ({ id: wallet.id, name: wallet.name });

  /** Run an approval; a "no" (or a closed window) becomes `declined()`. */
  async function ask(fields, onApprove, declined) {
    const origin = fields.origin;
    await mayAsk(origin, { count: true });
    // Working a request out takes a moment (the network is asked about its coins). A site disconnected in that moment
    // gets no window at all.
    if (fields.kind !== 'connect' && fields.wallet && !permissions.isConnected(await read(), origin, fields.wallet.id, undefined, clock())) throw apiError(APIErrorCode.Refused, 'this site is not connected; call enable() first');
    try {
      return await approvals.request(fields, async (answer) => {
        const now = await read();
        if ((await statusOf(now)) === 'locked') throw fail('LOCKED', 'The wallet is locked.');
        // The person may have disconnected the site while this waited. Everything but a request to connect is
        // approved only for a site that is, at this moment, let in to the wallet it was asked of.
        // (A wallet that was removed meanwhile is AccountChange, said by `stillThere` in onApprove.)
        if (fields.kind !== 'connect' && fields.kind !== 'unlock') {
          const walletId = fields.wallet?.id ?? activeOf(now)?.id;
          const there = now.wallets.some((w) => w.id === walletId);
          if (fields.wallet ? there && !permissions.isConnected(now, origin, walletId) : !there || !permissions.isConnected(now, origin, walletId)) throw apiError(APIErrorCode.Refused, 'this site is no longer connected to the wallet');
        }
        await touch(now);
        return onApprove(answer, now);
      });
    } catch (error) {
      if (error?.tooMany) throw tooManyWaiting();
      if (error?.declined) throw declined();
      throw error;
    }
  }

  /**
   * Is this cardafin's own site? Its real name (lib/origins.js OWN_DOMAINS, https only) — or, on the Dev network,
   * the cardafin server on this computer that the wallet is pointed at. Only the origin Chrome reports is looked at.
   */
  function isOwnSite(state, origin) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      return false;
    }
    if (url.protocol === 'https:' && OWN_DOMAINS.some((d) => url.hostname === d || url.hostname === `www.${d}`)) return true;
    return state.network === 'dev' && url.origin === state.settings.devServer;
  }

  /** The wallet a request was made for, if it is still there and still usable; else AccountChange. */
  function stillThere(state, walletId) {
    const wallet = state.wallets.find((w) => w.id === walletId);
    if (!wallet || unusable(state, wallet)) throw apiError(APIErrorCode.AccountChange, 'the wallet changed while the request was open');
    return wallet;
  }

  async function askForKeys(origin, state, wallet0) {
    const wallet = await lookFurther(state, wallet0);
    // (A spare that is another site's receiving account is that site's alone.)
    const accounts = sharedAccounts(wallet, networkOf(state).id).filter((a) => !sparesOf(wallet).some((x) => x.index === a.index && x.inbox && x.inbox !== origin));
    await ask(
      { kind: 'accountKeys', origin, wallet: walletRef(wallet), accounts: accounts.map(({ index, stakeAddress, next, usedBefore }) => ({ index, stakeAddress, next, ...(usedBefore ? { usedBefore } : {}) })) },
      async (_answer, now) => {
        stillThere(now, wallet.id);
        await store.update((s) => permissions.grantKeys(s, origin, wallet.id));
        await log({ origin, kind: 'accountKeys', outcome: 'approved', detail: `${wallet.name}: ${accounts.length} accounts` });
        return true;
      },
      () => {
        void log({ origin, kind: 'accountKeys', outcome: 'declined', detail: wallet.name });
        return apiError(APIErrorCode.Refused, 'the person declined to share the account public keys');
      },
    );
  }

  function needHd(wallet, what) {
    if (wallet.kind !== 'hd') throw invalid(`this wallet is a single key, not a recovery phrase: it has no ${what}`);
  }

  /** CIP-95: the stake public key of the site's account, in the list that matches what the network says of it. */
  async function stakeKeysBy(origin, registered) {
    const { state, wallet, account } = await connected(origin);
    needHd(wallet, 'stake key');
    const record = wallet.accounts.find((a) => a.index === account);
    let is;
    try {
      is = Boolean((await within(provider(state).account(rewardAddress(networkOf(state).id, record.stakeKeyHashHex))))?.registered);
    } catch {
      throw apiError(APIErrorCode.InternalError, 'the wallet could not reach the network');
    }
    return is === registered ? [await accountView(record.xpubHex).publicKeyAt(ROLE.stake, 0)] : [];
  }

  const proof = (info) => new Cip30Error('TxSignError', TxSignErrorCode.ProofGeneration, info);
  /** How many transactions one CIP-103 signTxs call may carry. */
  const MAX_BULK_TXS = 20;

  /**
   * Everything about a transaction that is worked out before the person is
   * asked: which of this wallet's keys it needs and where they sit, whose the
   * coins it spends are, and the facts the window is written from. Throws
   * TxSignError 1 (with why) for anything the wallet will not sign at all:
   * another network's transaction, a frozen coin, no key of ours, a
   * watch-only wallet, mainnet when sending is off.
   * -> { txHex, shape, where, facts, detail, paid }
   */
  async function prepareSign(state, wallet, txHex, partialSign, { own = false } = {}) {
    hexArg(txHex, 'tx');
    const shape = analyseTx(txHex);
    const why = unusable(state, wallet) ?? (onMainnet(state) && !state.vault ? 'On mainnet the wallet needs a password.' : null) ?? (inClear(wallet) ? 'this wallet has no password yet: open the wallet and set one, then try again' : null);
    if (why) throw proof(why);
    if (onMainnet(state) && !mainnetSending) throw proof(READ_ONLY);
    // A watch-only wallet reads a transaction and says what it does, and signs nothing: its own payments are carried
    // to the wallet that holds the keys (lib/airgap.js). A site's request to sign is refused.
    if (wallet.watch && !own) throw proof('this wallet is watch-only: it holds no key to sign with');

    const needed = new Set([...shape.requiredSigners]);
    const ownStake = new Set(wallet.kind === 'key' ? [wallet.keyHashHex] : everyAccount(wallet).map((a) => a.stakeKeyHashHex));
    for (const h of shape.stakeHashes) if (ownStake.has(h)) needed.add(h);
    // Governance (CIP-95): our own DRep keys, where the transaction registers, changes or retires one, or votes with one.
    const ownDreps = new Set();
    if (wallet.kind === 'hd') for (const a of wallet.accounts) ownDreps.add(await accountView(a.xpubHex).drepHash());
    for (const h of shape.drepHashes ?? []) if (ownDreps.has(h)) needed.add(h);
    const coins = await coinsSpent(state, wallet, [...shape.inputs, ...shape.collateral]);
    const frozen = new Set(state.data?.frozen ?? []);
    const oneTime = new Set();
    const whoseCoin = async (input) => {
      const coin = coins.get(refOf(input));
      if (!coin) return { whose: 'unknown', assets: null };
      let b;
      try {
        b = addressBytes(coin.address);
      } catch {
        return { whose: 'other', assets: coin.assets };
      }
      const type = b[0] >> 4;
      if ([1, 3, 5, 7].includes(type)) return { whose: 'contract', assets: coin.assets };
      if (![0, 2, 4, 6].includes(type)) return { whose: 'other', assets: coin.assets };
      const hash = toHex(b.subarray(1, 29));
      const at = await keyOf(wallet, hash, type === 0 && b.length >= 57 ? toHex(b.subarray(29, 57)) : undefined);
      const mine = Boolean(at);
      // A coin at an address with no stake part, in an account past the ones in use: a one-time address the person was paid at.
      if (at && type === 6 && Number.isInteger(at.account)) oneTime.add(at.account);
      // Somebody else's key: theirs to sign with. Asked for every signature, the wallet says it lacks one.
      if (mine || !partialSign) needed.add(hash);
      // A coin the person froze is not spent, whoever built the transaction.
      if (mine && frozen.has(refOf(input))) throw proof('this transaction spends a coin you froze in the wallet; unfreeze it there first');
      return { whose: mine ? 'yours' : 'other', assets: coin.assets, address: coin.address };
    };
    const spent = [];
    for (const input of shape.inputs) spent.push(await whoseCoin(input));
    const collateralCoins = [];
    for (const input of shape.collateral) collateralCoins.push(await whoseCoin(input));
    // The same keys sign on every network, so a signature made here is a signature there. A transaction
    // is signed only if it belongs to the network the wallet is on: it must not say another network, pay
    // to or take rewards from another network's addresses, and something in it must tie it to this one —
    // its own network id, an address of this network, or a coin it spends that exists on this network.
    // (Without this, a site connected on a test network could have a transaction signed that moves the
    // same keys' real money on mainnet, under a window that says the money is made up.)
    {
      const here = networkOf(state).id;
      const elsewhere = 'this transaction is for another network, so the wallet does not sign it here';
      if (shape.networkId !== undefined && shape.networkId !== here) throw proof(elsewhere);
      if (shape.addressNetworks.some((n) => n !== here)) throw proof(elsewhere);
      const tied = shape.networkId === here || shape.addressNetworks.length > 0 || shape.inputs.some((input) => coins.has(refOf(input)));
      if (!tied) throw proof('nothing in this transaction says it is for this network, so the wallet does not sign it');
    }
    const where = [];
    const missing = [];
    for (const hash of needed) {
      const at = await keyOf(wallet, hash);
      if (at) where.push(at);
      else missing.push(hash);
    }
    if (where.length === 0) {
      throw proof(needed.size === 0 ? 'the transaction names no signers and none of the coins it spends is this wallet\'s' : 'this wallet holds none of the keys this transaction needs');
    }
    if (missing.length > 0 && !partialSign) throw proof('this wallet does not hold every key this transaction needs');

    const signing = { accounts: [...new Set(where.map((w) => w.account).filter((a) => a !== undefined))].sort((a, b) => a - b), keys: where.length, missing: missing.length, partial: Boolean(partialSign), ...paidAccountsOf(wallet, oneTime) };
    const facts = await txFacts(state, wallet, txHex.toLowerCase(), signing, spent, collateralCoins);
    const detail = facts.readable ? `${facts.outputs.length} outputs, fee ${facts.fee}` : 'a transaction the wallet could not read';
    return { txHex: txHex.toLowerCase(), shape, where, facts, detail };
  }

  /** What a transaction takes out of this wallet in ADA, for a site's daily limit; null when the wallet cannot say. */
  function lovelaceLeaving(facts) {
    const net = facts?.readable ? netEffect(facts) : null;
    return net ? net.leaves.lovelace ?? 0n : null;
  }

  const limitOf = (grant, facts) => permissions.limitCheck(grant, lovelaceLeaving(facts), clock());

  /** The site's daily limit, looked at again at the moment of the yes (it may have been used up while this waited). */
  function checkLimitNow(now, origin, walletId, lovelace) {
    const live = permissions.grantFor(now, origin, walletId, { now: clock() });
    if (permissions.limitCheck(live, lovelace, clock())?.over) throw proof('this is more than the daily limit set for this site in the wallet');
  }

  /**
   * The yes: the witnesses of a prepared transaction, [[public key, signature], …]. Checked again, at this moment:
   * the wallet is still there and usable, mainnet's rules, the site's daily limit.
   */
  async function signPrepared(now, walletId, ready, { origin = null, countLimit = true } = {}) {
    const w = stillThere(now, walletId);
    if (onMainnet(now) && !mainnetSending) throw proof(READ_ONLY);
    if (onMainnet(now) && !ready.facts.readable) throw proof('on mainnet this wallet does not sign what it cannot read');
    requirePasswordOnMainnet(now, 'sign');
    const leaving = lovelaceLeaving(ready.facts);
    if (origin && countLimit) checkLimitNow(now, origin, walletId, leaving);
    const payload = await payloadOf(now, w);
    const witnesses = await withKeys(w, payload, (keys) => keys.witness(fromHex(ready.shape.hash), ready.where));
    // What was paid is remembered (in the encrypted part): the next time one of these addresses is paid, the wallet
    // says it was paid before; and a site's day is counted.
    await store.update((s) => {
      if (origin && countLimit && leaving !== null) permissions.recordSpend(s, origin, walletId, leaving, clock());
      if (ready.facts.readable) notePaid(s, ready.facts.outputs.filter((o) => !o.yours && !o.contract).map((o) => o.address), clock());
    });
    return witnesses;
  }

  /** Addresses this wallet has paid: address -> { count, last }. The 2,000 most recent are kept. */
  function notePaid(s, addresses, at) {
    for (const address of new Set(addresses)) s.data.paidTo[address] = { count: (s.data.paidTo[address]?.count ?? 0) + 1, last: at };
    const entries = Object.entries(s.data.paidTo);
    if (entries.length > 2000) for (const [address] of entries.sort((a, b) => a[1].last - b[1].last).slice(0, entries.length - 2000)) delete s.data.paidTo[address];
  }

  const pageMethods = {
    /** True when enable() would open no window: connected to the wallet in use, and unlocked. */
    async isEnabled(origin) {
      const state = await read();
      const wallet = activeOf(state);
      return Boolean(wallet) && permissions.isConnected(state, origin, wallet.id, undefined, clock()) && (await statusOf(state)) !== 'locked';
    },

    /**
     * Connect. The window says which wallet and account the site will see. A
     * site that asks for CIP-104 gets one more line in the same window: share
     * the public keys of this wallet's accounts too.
     */
    async enable(origin, [options] = []) {
      let state = await read();
      // A locked wallet does not know who is connected: that is part of what is locked. So the person unlocks first,
      // in the wallet's own window, and then the site is either connected already or asks to be.
      if ((await statusOf(state)) === 'locked') {
        await ask({ kind: 'unlock', origin }, async () => true, () => apiError(APIErrorCode.Refused, 'the wallet stayed locked'));
        state = await read();
      }
      const wallet = activeOf(state);
      const net = networkOf(state);
      if (wallet && permissions.isConnected(state, origin, wallet.id, undefined, clock())) return true;
      const wantsKeys = Array.isArray(options?.extensions) && options.extensions.some((e) => e?.cip === ACCOUNT_KEY_CIP);
      if (!wallet) {
        const why = onMainnet(state) && !state.vault ? 'On mainnet the wallet needs a password. Open the wallet and set one in Settings.' : state.wallets.length ? 'No wallet here can be used on this network. Open the wallet and add one.' : 'There is no wallet yet. Open the wallet from the toolbar and add one, then try again.';
        await ask({ kind: 'connect', origin, networkName: net.name, blocked: why }, async () => {
          throw new Cip30Error('APIError', APIErrorCode.Refused, 'the wallet has no wallet to connect');
        }, () => apiError(APIErrorCode.Refused, 'the connection was declined'));
        throw apiError(APIErrorCode.Refused, 'the connection was declined');
      }
      if (wallet.kind === 'stake') {
        await ask({ kind: 'connect', origin, networkName: net.name, blocked: 'The wallet in use only watches a stake address. Open the wallet and use another one, then try again.' }, async () => {
          throw new Cip30Error('APIError', APIErrorCode.Refused, 'the wallet in use cannot be connected');
        }, () => apiError(APIErrorCode.Refused, 'the connection was declined'));
        throw apiError(APIErrorCode.Refused, 'the connection was declined');
      }
      const account = activeAccountOf(wallet, net.id);
      const shareable = wantsKeys && wallet.kind === 'hd' && !wallet.watch;
      // What can be said about the name before the person trusts it (lib/origins.js): first time here, another alphabet, a look-alike.
      const site = assessSite(origin, { known: Object.keys(state.sites ?? {}), seen: state.data?.seen ?? {} });
      await store.update((s) => {
        if (!Object.hasOwn(s.data.seen, origin)) {
          const entries = Object.entries(s.data.seen);
          if (entries.length >= 500) delete s.data.seen[entries.sort((a, b) => a[1] - b[1])[0][0]];
          s.data.seen[origin] = clock();
        }
      });
      const canFresh = wallet.kind === 'hd' && wallet.source !== 'account' && !wallet.watch && !inClear(wallet);
      // A receiving account for this site alone: offered to a site that asks for account keys (CIP-104), by a wallet that can make one.
      const canInbox = wantsKeys && canFresh && Boolean(wallet.next);
      const ownSite = isOwnSite(state, origin);
      await ask(
        { kind: 'connect', origin, networkName: net.name, wallet: walletRef(wallet), account: { index: account.index, stakeAddress: account.stakeAddress }, wantsKeys: shareable, site, canFresh, canInbox, ownSite, watch: Boolean(wallet.watch) },
        async (answer, now) => {
          const w = stillThere(now, wallet.id);
          const level = permissions.LEVELS.includes(answer?.level) ? answer.level : permissions.DEFAULT_LEVEL;
          // Every account's keys is more than any one account: only with the fullest access, and never beside a fresh account
          // (whose whole point is that the site cannot tie it to the others).
          const fresh = canFresh && answer?.freshAccount === true;
          const keys = shareable && answer?.shareKeys === true && level === 'sign' && !fresh;
          // One receiving account's public key and no other: it goes with any account, a fresh one too (nothing ties
          // it to the rest), but only where the site may ask for signatures — that is where it is used.
          const wantsInbox = canInbox && answer?.inbox === true && level === 'sign';
          let inbox = null;
          let given = w.kind === 'hd' ? w.activeAccount : null;
          await store.update(async (s) => {
            if (fresh) {
              const i = s.wallets.findIndex((x) => x.id === wallet.id);
              const keep = s.wallets[i].activeAccount;
              const grown = await addAccount(s.wallets[i], await payloadOf(s, s.wallets[i]));
              given = grown.activeAccount;
              // The account in use in the popup stays the one the person was looking at.
              s.wallets[i] = { ...grown, activeAccount: keep };
            }
            if (wantsInbox) {
              const i = s.wallets.findIndex((x) => x.id === wallet.id);
              const reserved = await reserveInbox(s.wallets[i], await payloadOf(s, s.wallets[i]), origin);
              s.wallets[i] = reserved.record;
              inbox = reserved.index;
            }
            permissions.connect(s, origin, wallet.id, s.network, { keys, account: given, level, fresh, inbox }, clock());
          });
          chainCache.clear();
          await log({ origin, kind: 'connect', outcome: 'approved', detail: `${wallet.name}${given === null ? '' : ` /${given}`}${fresh ? ' (a new account for this site)' : ''}${keys ? ', with its account keys' : ''}${inbox === null ? '' : `, and a receiving account of its own (/${inbox})`}${level === 'sign' ? '' : `, ${level} only`}` });
          return true;
        },
        () => {
          void log({ origin, kind: 'connect', outcome: 'declined', detail: wallet.name });
          return apiError(APIErrorCode.Refused, 'the connection was declined');
        },
      );
      return true;
    },

    async getNetworkId(origin) {
      return networkOf((await connected(origin)).state).id;
    },

    /** The extensions in force for this site: 95 and 103 need nothing more than the connection; 104 is the keys grant. */
    async getExtensions(origin) {
      const { state, wallet } = await connected(origin);
      const shares = permissions.hasKeys(state, origin, wallet.id) || permissions.inboxOf(state, origin, wallet.id) !== null;
      return [{ cip: GOVERNANCE_CIP }, { cip: BULK_SIGN_CIP }, ...(shares ? [{ cip: ACCOUNT_KEY_CIP }] : [])];
    },

    // --- CIP-95: public keys only, of the ONE account the site was given ---

    /** The account's DRep key (m/1852'/1815'/account'/3/0), 32 bytes hex. */
    async getPubDRepKey(origin) {
      const { wallet, account } = await connected(origin);
      needHd(wallet, 'DRep key');
      return accountView(wallet.accounts.find((a) => a.index === account).xpubHex).publicKeyAt(ROLE.drep, 0);
    },

    /** The account's stake key, if the network says it is registered: [public key hex]. */
    async getRegisteredPubStakeKeys(origin) {
      return stakeKeysBy(origin, true);
    },

    async getUnregisteredPubStakeKeys(origin) {
      return stakeKeysBy(origin, false);
    },

    async getUtxos(origin, [amount, page] = []) {
      const { state, wallet, account } = await connected(origin, 'balance');
      const utxos = notFrozen(state, await utxosOf(state, wallet, account));
      let list = utxos;
      if (amount !== undefined && amount !== null) {
        list = selectUtxos(utxos, decodeValue(amount));
        if (list === null) return null;
      }
      return paginate(list, page).map(encodeUtxo);
    },

    async getCollateral(origin, [params] = []) {
      const { state, wallet, account } = await connected(origin, 'balance');
      let amount = COLLATERAL_DEFAULT;
      if (params?.amount !== undefined && params?.amount !== null) {
        const raw = params.amount;
        try {
          amount = typeof raw === 'string' && !/^\d+$/.test(raw) ? decodeValue(raw).lovelace : BigInt(raw);
        } catch (error) {
          if (error instanceof Cip30Error) throw error;
          throw invalid('amount is a number of lovelace or a CBOR coin');
        }
      }
      const picked = selectCollateral(notFrozen(state, await utxosOf(state, wallet, account)), amount);
      return picked ? picked.map(encodeUtxo) : null;
    },

    async getBalance(origin) {
      const { state, wallet, account } = await connected(origin, 'balance');
      const total = {};
      for (const u of notFrozen(state, await utxosOf(state, wallet, account))) {
        for (const [unit, q] of Object.entries(u.assets ?? {})) total[unit] = (total[unit] ?? 0n) + BigInt(q);
      }
      return encodeValue(total, (await addressesOf(state, wallet, account)).first);
    },

    async getUsedAddresses(origin, [page] = []) {
      const { state, wallet, account } = await connected(origin);
      return paginate((await addressesOf(state, wallet, account)).used, page).map(hexOfAddress);
    },

    async getUnusedAddresses(origin) {
      const { state, wallet, account } = await connected(origin);
      return (await addressesOf(state, wallet, account)).unused.map(hexOfAddress);
    },

    async getChangeAddress(origin) {
      const { state, wallet, account } = await connected(origin);
      return hexOfAddress((await addressesOf(state, wallet, account)).change);
    },

    /**
     * The stake address of the ONE account the site was given, and nothing
     * else: a site cannot use this to learn the person's other accounts.
     *
     * A site that was given the account keys (CIP-104) sees every account
     * anyway, so for it the list goes on: the wallet's other accounts, and
     * then the accounts past them whose keys it has too (payments to the
     * person land there, and the wallet signs for them), so it can ask for
     * a payment out of one without the person adding the account by hand.
     */
    async getRewardAddresses(origin) {
      const { state, wallet: stored, account } = await connected(origin);
      const networkId = networkOf(state).id;
      const shares = permissions.hasKeys(state, origin, stored.id);
      const wallet = shares ? await lookFurther(state, stored) : stored;
      const all = accountsOf(wallet, networkId);
      const first = all.find((a) => a.index === account) ?? all[0];
      const list = [first, ...(shares ? all.filter((a) => a !== first) : [])].map((a) => a.stakeAddress);
      if (shares) for (const spare of sparesOf(wallet)) if (!spare.inbox || spare.inbox === origin) list.push(rewardAddress(networkId, spare.stakeKeyHashHex));
      return list.map(hexOfAddress);
    },

    // --- CIP-104 in spirit: the account public keys (public key ‖ chain code, hex) ---

    async getAccountPub(origin) {
      const { state, wallet, account } = await connected(origin, 'sign');
      needHd(wallet, 'account public key');
      if (!permissions.hasKeys(state, origin, wallet.id)) await askForKeys(origin, state, wallet);
      return wallet.accounts.find((a) => a.index === account).xpubHex;
    },

    async getAccountPubs(origin) {
      const { state, wallet: stored } = await connected(origin, 'sign');
      needHd(stored, 'account public keys');
      // A site given a receiving account of its own, and not every account's keys, gets that one public key: no window,
      // no other account. `rewardAddress` is null, as for any account nothing was staked from: it is paid at one-time addresses.
      const inbox = permissions.inboxOf(state, origin, stored.id);
      if (inbox !== null && !permissions.hasKeys(state, origin, stored.id)) {
        const spare = sparesOf(stored).find((a) => a.index === inbox && a.inbox === origin);
        if (spare) return [{ index: spare.index, publicKeyHex: spare.xpubHex, rewardAddress: null, receiving: true }];
      }
      if (!permissions.hasKeys(state, origin, stored.id)) await askForKeys(origin, state, stored);
      // The accounts in use, the ones after them that were used before, and the first that is unused (`lookFurther`).
      const now = await read();
      const wallet = await lookFurther(now, stillThere(now, stored.id));
      // A spare that is another site's receiving account is that site's alone: it is left out, even for a site given "every account".
      const others = new Set(sparesOf(wallet).filter((a) => a.inbox && a.inbox !== origin).map((a) => a.index));
      return sharedAccounts(wallet, networkOf(state).id).filter((a) => !others.has(a.index)).map(({ index, publicKeyHex, stakeAddress, next }) => ({ index, publicKeyHex, rewardAddress: next ? null : stakeAddress }));
    },

    async getAccountIndex(origin) {
      const { wallet, account } = await connected(origin);
      needHd(wallet, 'accounts');
      return account;
    },

    async getWalletName(origin) {
      return (await connected(origin)).wallet.name;
    },

    // --- signatures: always a window ---

    async signData(origin, [address, payloadHex] = []) {
      if (typeof payloadHex === 'string' && payloadHex.length > 2 * MAX_SIGN_DATA_BYTES) throw invalid(`the payload is too long: this wallet signs messages of up to ${MAX_SIGN_DATA_BYTES} bytes`);
      if (typeof address === 'string' && address.length > 256) throw invalid('address must be bech32 or hex');
      const { state, wallet, account: given } = await connected(origin, 'sign');
      await roomToAsk(origin);
      if (wallet.watch) throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'this wallet is watch-only: it holds no key to sign with');
      if (inClear(wallet)) throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'this wallet has no password yet: open the wallet and set one, then try again');
      let bytes;
      try {
        bytes = addressBytes(address);
      } catch {
        throw invalid('address must be bech32 or hex');
      }
      if (typeof payloadHex !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(payloadHex)) throw invalid('the payload must be a hex string');
      const net = networkOf(state);
      const type = bytes[0] >> 4;
      if (type === 0x1 || type === 0x3 || type === 0x5 || type === 0x7 || type === 0xf) throw new Cip30Error('DataSignError', DataSignErrorCode.AddressNotPK, 'that address is a script address');
      const noKey = () => new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, 'this wallet holds no key for that address');
      if ((bytes[0] & 0x0f) !== net.id) throw noKey();
      // Which account signs: the one whose stake key the address carries (or is), else an enterprise address of the account in use.
      let signer;
      if (type === 0xe && bytes.length === 29) {
        const hash = toHex(bytes.subarray(1));
        if (wallet.kind === 'key') signer = hash === wallet.keyHashHex ? null : undefined;
        else signer = wallet.accounts.find((a) => a.stakeKeyHashHex === hash)?.index;
      } else {
        const own = await ownerOf(wallet, toHex(bytes));
        signer = own ? own.account : undefined;
        if (own && wallet.kind === 'hd' && !wallet.accounts.some((a) => a.index === own.account)) signer = undefined;
      }
      // The site has ONE account. An address of another account of this wallet is, to this site, not this wallet's:
      // answering for it would tell the site the two belong together. (A site given every account's keys knows already.)
      if (wallet.kind === 'hd' && signer !== undefined && signer !== given && !permissions.hasKeys(state, origin, wallet.id)) signer = undefined;
      if (signer === undefined) throw noKey();
      const bech32 = bech32Address(bytes);
      const fields = { kind: 'signData', origin, wallet: walletRef(wallet), account: { index: signer }, address: bech32, payload: describePayload(payloadHex) };
      const signed = await ask(
        fields,
        async (_answer, now) => {
          const w = stillThere(now, wallet.id);
          requirePasswordOnMainnet(now, 'sign');
          const payload = await payloadOf(now, w);
          return withKeys(w, payload, (keys) => keys.signData(signer, networkOf(now).id, toHex(bytes), payloadHex));
        },
        () => {
          void log({ origin, kind: 'signData', outcome: 'declined', detail: bech32 });
          return new Cip30Error('DataSignError', DataSignErrorCode.UserDeclined, 'the person declined to sign');
        },
      ).catch((error) => {
        if (error instanceof Cip30Error || error?.declined) throw error;
        if (error?.code === 'MAINNET' || error?.code === 'PASSWORD_REQUIRED' || error?.code === 'WATCH_ONLY') throw new Cip30Error('DataSignError', DataSignErrorCode.ProofGeneration, error.message);
        if (typeof error?.code === 'number') throw new Cip30Error('DataSignError', error.code, error.info ?? error.message);
        throw error;
      });
      await log({ origin, kind: 'signData', outcome: 'approved', detail: bech32 });
      return signed;
    },

    /**
     * Sign a transaction, after the person has read what it does. The keys
     * that sign: the ones the body names (required signers), the payment key
     * of every coin it spends or puts up as collateral that is this wallet's,
     * and this wallet's stake keys where a certificate or a withdrawal needs
     * them. The coins are looked up now (`coinsSpent`), and each key is found
     * by derivation in every account of the wallet in use, and the next one
     * (`keyOf`): nothing here depends on addresses the wallet happened to
     * have looked at before. A coin locked by somebody else's key is theirs
     * to sign for: with `partialSign` it is left to them (and the window says
     * other people's money is in it); without, the wallet says it does not
     * hold every key. Returns the witness set.
     */
    async signTx(origin, [txHex, partialSign = false, says] = []) {
      if (typeof txHex === 'string' && txHex.length > 2 * MAX_TX_BYTES) throw invalid(`the transaction is too long: this wallet signs transactions of up to ${MAX_TX_BYTES} bytes`);
      const { state, wallet: stored, account, grant } = await connected(origin, 'sign');
      await roomToAsk(origin);
      // A site that was given the account keys may be spending out of an account past the next one (`lookFurther`).
      const wallet = permissions.hasKeys(state, origin, stored.id) ? await lookFurther(state, stored) : stored;
      const ready = await prepareSign(state, wallet, txHex, Boolean(partialSign));
      const { facts, detail } = ready;
      const payee = saidPayee(says, facts);
      const limit = limitOf(grant, facts);
      const witnesses = await ask(
        // `said`: who the page says is paid, as far as the wallet shows it (explain.js, saidPayee). Never part of what is signed.
        { kind: 'signTx', origin, wallet: walletRef(wallet), account: { index: account }, mainnet: onMainnet(state), facts, ...(payee ? { said: { payee } } : {}), ...(limit ? { limit } : {}) },
        async (_answer, now) => signPrepared(now, wallet.id, ready, { origin }),
        () => {
          void log({ origin, kind: 'signTx', outcome: 'declined', detail });
          return new Cip30Error('TxSignError', TxSignErrorCode.UserDeclined, 'the person declined to sign the transaction');
        },
      ).catch((error) => {
        if (error?.code === 'MAINNET' || error?.code === 'PASSWORD_REQUIRED' || error?.code === 'WATCH_ONLY') throw proof(error.message);
        throw error;
      });
      await log({ origin, kind: 'signTx', outcome: 'approved', detail });
      return toHex(encodeCbor(new Map([[0, witnesses]])));
    },

    /**
     * CIP-103: several transactions, one window. `requests` is [{ cbor, partialSign }]. Each is worked out exactly as
     * signTx works one out, the window lists every one of them, and one yes signs them all — or none: a transaction
     * that could not be signed alone is refused here before any window, and names which.
     * Returns one witness set per transaction, in order.
     */
    async signTxs(origin, [requests] = []) {
      if (!Array.isArray(requests) || requests.length === 0) throw invalid('signTxs takes a list of { cbor, partialSign }');
      if (requests.length > MAX_BULK_TXS) throw invalid(`at most ${MAX_BULK_TXS} transactions can be signed in one go`);
      const items = requests.map((r) => (typeof r === 'string' ? { cbor: r, partialSign: false } : { cbor: r?.cbor, partialSign: r?.partialSign === true }));
      for (const item of items) if (typeof item.cbor === 'string' && item.cbor.length > 2 * MAX_TX_BYTES) throw invalid(`a transaction is too long: this wallet signs transactions of up to ${MAX_TX_BYTES} bytes`);
      const { state, wallet: stored, account, grant } = await connected(origin, 'sign');
      await roomToAsk(origin);
      const wallet = permissions.hasKeys(state, origin, stored.id) ? await lookFurther(state, stored) : stored;
      const ready = [];
      for (const [i, item] of items.entries()) {
        try {
          ready.push(await prepareSign(state, wallet, item.cbor, item.partialSign));
        } catch (error) {
          if (error instanceof Cip30Error) throw new Cip30Error(error.kind, error.code, `transaction ${i + 1} of ${items.length}: ${error.info}`);
          throw error;
        }
      }
      // The daily limit is for the day, not for each transaction: what leaves in all of them is counted together.
      let total = 0n;
      let known = true;
      for (const r of ready) {
        const net = r.facts.readable ? netEffect(r.facts) : null;
        if (!net) known = false;
        else total += net.leaves.lovelace ?? 0n;
      }
      const limit = permissions.limitCheck(grant, known ? total : null, clock());
      const detail = `${ready.length} transactions`;
      const sets = await ask(
        { kind: 'signTxs', origin, wallet: walletRef(wallet), account: { index: account }, mainnet: onMainnet(state), txs: ready.map((r) => ({ facts: r.facts })), ...(limit ? { limit } : {}) },
        async (_answer, now) => {
          const out = [];
          // The limit is checked once for all of them, then each is signed with the keys worked out for it.
          checkLimitNow(now, origin, wallet.id, known ? total : null);
          for (const r of ready) out.push(await signPrepared(now, wallet.id, r, { origin, countLimit: false }));
          if (known) await store.update((s) => permissions.recordSpend(s, origin, wallet.id, total, clock()));
          return out;
        },
        () => {
          void log({ origin, kind: 'signTxs', outcome: 'declined', detail });
          return new Cip30Error('TxSignError', TxSignErrorCode.UserDeclined, 'the person declined to sign the transactions');
        },
      ).catch((error) => {
        if (error?.code === 'MAINNET' || error?.code === 'PASSWORD_REQUIRED' || error?.code === 'WATCH_ONLY') throw proof(error.message);
        throw error;
      });
      await log({ origin, kind: 'signTxs', outcome: 'approved', detail });
      return sets.map((witnesses) => toHex(encodeCbor(new Map([[0, witnesses]]))));
    },

    async submitTx(origin, [txHex] = []) {
      if (typeof txHex === 'string' && txHex.length > 2 * MAX_TX_BYTES) throw new Cip30Error('TxSendError', TxSendErrorCode.Refused, `the transaction is too long: this wallet sends transactions of up to ${MAX_TX_BYTES} bytes`);
      const { state } = await connected(origin, 'sign');
      hexArg(txHex, 'tx');
      if (onMainnet(state) && !mainnetSending) throw new Cip30Error('TxSendError', TxSendErrorCode.Refused, READ_ONLY);
      try {
        const hash = await provider(state).submit(txHex);
        chainCache.clear();
        return hash;
      } catch (error) {
        const refused = error?.code === 'INVALID';
        throw new Cip30Error('TxSendError', refused ? TxSendErrorCode.Refused : TxSendErrorCode.Failure, `${refused ? 'the network refused the transaction' : 'the transaction could not be sent'}: ${String(error?.message ?? error).slice(0, 200)}`);
      }
    },
  };

  // --- what the wallet's own pages may call -----------------------------------------------------

  /** Add a wallet from what a person gave. Everything is checked again inside the write. */
  /**
   * No wallet without a password, on any network. With none set yet, the
   * call that adds the first wallet may bring the password with it
   * (`password`): it is set in the same write, so the key is never stored any
   * other way than encrypted. Without one: PASSWORD_REQUIRED.
   */
  async function addWallet(found, { name, fallback, accountsInUse, id, password, passphrase } = {}) {
    let created;
    let fresh = null;
    const state = await store.update(async (s) => {
      if (!s.vault) {
        if (password === undefined || password === null || password === '') throw fail('PASSWORD_REQUIRED', NO_PASSWORD_YET);
        checkNewPassword(password);
        // (Keys an earlier version left in clear are encrypted by the same stroke.)
        const sealed = await reseal(s.wallets.map((w) => (inClear(w) ? { ...w, testOnly: true } : w)), null, null, password, { iterations: await targetIterations() });
        s.vault = sealed.vault;
        s.wallets = sealed.wallets;
        delete s.tries;
        fresh = sealed.raw;
        store.rekey(s, fresh);
      }
      const raw = fresh ?? await sessionRaw(s);
      if (!raw) throw fail('LOCKED', 'The wallet is locked.');
      const { record, payload } = await walletFrom(found, { id, name: cleanName(name) || fallback, accountsInUse, passphrase });
      if (record.builtin) {
        const t = TEST_WALLETS.find((x) => x.id === record.builtin);
        if (onMainnet(s)) throw fail('MAINNET', 'That is a test wallet: its words are public. It cannot be used on mainnet.');
        record.id = t.id;
        if (!cleanName(name)) record.name = t.name;
      }
      const prints = new Set(fingerprintsOf(record));
      const twin = s.wallets.find((w) => w.id === record.id || fingerprintsOf(w).some((p) => prints.has(p)));
      if (twin) throw fail('INVALID', `This wallet is already here, as “${twin.name}”.`);
      record.secret = await seal(raw, s.vault, record.id, payload);
      s.wallets.push(record);
      s.activeWalletId = record.id;
      created = record.id;
    });
    if (fresh) await markUnlocked(state, fresh);
    return created;
  }

  function defaultName(state, base) {
    const taken = new Set(state.wallets.map((w) => w.name));
    if (!taken.has(base)) return base;
    for (let n = 2; ; n += 1) if (!taken.has(`${base} ${n}`)) return `${base} ${n}`;
  }

  const IMPORT_NAMES = { phrase: 'Restored wallet', root: 'Imported root key', account: 'Imported account', key: 'Imported key' };

  const uiMethods = {
    async state() {
      const state = await read();
      await touch(state);
      return viewOf(state);
    },

    async unlock({ password } = {}) {
      let state = await read();
      if (!state.vault) return viewOf(state);
      let raw = await passwordRaw(password);
      // With the password at hand, what is stored is brought up to date in one write: a vault in an older format, or
      // made with fewer rounds than this computer now asks for, is made again (new id, new salt, every key encrypted
      // again); a key in clear beside a password (an earlier version, or edited storage) is encrypted, the plain copy
      // gone; and everything private that an earlier version kept readable goes into the encrypted record.
      const iterations = await targetIterations();
      // A measured figure moves a little from one start to the next: a vault is made again only when it has fewer than
      // half the rounds this computer would give it now (or is in an older format).
      const floor = Number.isInteger(kdfIterations) ? kdfIterations : Math.max(ITERATIONS, Math.floor((iterations ?? ITERATIONS) / 2));
      state = await store.update(async (s) => {
        if (!s.vault || !(await rawOpens(s.vault, raw))) throw fail('BAD_PASSWORD', 'That password is not right.');
        if (needsUpgrade(s.vault, { iterations: floor })) {
          const sealed = await reseal(s.wallets.map((w) => (inClear(w) ? { ...w, testOnly: true } : w)), raw, s.vault, password, { iterations: Math.max(iterations ?? 0, s.vault.kdf.iterations) });
          s.vault = sealed.vault;
          s.wallets = sealed.wallets;
          raw = sealed.raw;
          store.rekey(s, raw);
        } else if (s.wallets.some(inClear)) {
          s.wallets = await sealPlain(s.vault, s.wallets, raw);
        }
        permissions.sweepExpired(s, clock());
      }, { key: raw });
      await markUnlocked(state, raw);
      return viewOf(state);
    },

    async lock() {
      await lock();
      return viewOf(await read());
    },

    /** For the form that sets a password: { score: 0…4, words }. A hint, not a rule: only the length is enforced. Nothing is kept. */
    async passwordStrength({ password } = {}) {
      return passwordStrength(password);
    },

    /** The first password: every key is encrypted under it from now on. */
    async setPassword({ password } = {}) {
      checkNewPassword(password);
      let raw;
      const state = await store.update(async (s) => {
        if (s.vault) throw fail('INVALID', 'There is a password already. Change it instead.');
        // Every key kept in clear until now is encrypted here, and its plain copy is replaced by the encrypted one.
        const sealed = await reseal(s.wallets.map((w) => (inClear(w) ? { ...w, testOnly: true } : w)), null, null, password, { iterations: await targetIterations() });
        s.vault = sealed.vault;
        s.wallets = sealed.wallets;
        delete s.tries;
        raw = sealed.raw;
        store.rekey(s, raw);
      });
      await markUnlocked(state, raw);
      return viewOf(state);
    },

    async changePassword({ oldPassword, password } = {}) {
      checkNewPassword(password);
      let raw;
      if (!(await read()).vault) throw fail('NOT_FOUND', 'There is no password yet.');
      const oldRaw = await passwordRaw(oldPassword);
      const state = await store.update(async (s) => {
        if (!s.vault || !(await rawOpens(s.vault, oldRaw))) throw fail('BAD_PASSWORD', 'That password is not right.');
        const sealed = await reseal(s.wallets.map((w) => (inClear(w) ? { ...w, testOnly: true } : w)), oldRaw, s.vault, password, { iterations: Math.max((await targetIterations()) ?? 0, s.vault.kdf.iterations) });
        s.vault = sealed.vault;
        s.wallets = sealed.wallets;
        raw = sealed.raw;
        store.rekey(s, raw);
      }, { key: oldRaw });
      await markUnlocked(state, raw);
      return viewOf(state);
    },

    /** 24 new words. Nothing is stored: the wallet exists only once createWallet is given them back. */
    async newPhrase({ words = 24 } = {}) {
      requirePasswordOnMainnet(await read(), 'create a wallet');
      return { words: await newWords(words) };
    },

    /** `password`: only when none is set yet; it is set with this, the first wallet (see addWallet). */
    async createWallet({ name, words, password, passphrase } = {}) {
      const text = Array.isArray(words) ? words.join(' ') : String(words ?? '');
      const found = await identifySecret(text);
      if (found.type !== 'phrase' || !PHRASE_LENGTHS.includes(found.words)) throw fail('INVALID', 'A new wallet is made from its 12, 15 or 24 words.');
      const walletId = await addWallet(found, { name, password, passphrase, fallback: defaultName(await read(), 'My wallet') });
      return { walletId, state: await viewOf(await read()) };
    },

    /** What importWallet would make of a text, without adding anything: for the form to say before you press. */
    async identify({ text } = {}) {
      const found = await identifySecret(text);
      return { type: found.type, label: found.label };
    },

    /**
     * Anything a person pastes, worked out (vendor/keys/keys.js identifySecret):
     * a recovery phrase or a root key becomes a wallet with accounts; an account
     * key a one-account wallet; any other signing key a single-key wallet.
     */
    async importWallet({ text, name, password, passphrase } = {}) {
      // Said before the text is even looked at: nothing a person pastes is worked on while it could not be stored safely.
      if (!(await read()).vault && (password === undefined || password === null || password === '')) throw fail('PASSWORD_REQUIRED', NO_PASSWORD_YET);
      const found = await identifySecret(text);
      const walletId = await addWallet(found, { name, password, passphrase, fallback: defaultName(await read(), IMPORT_NAMES[found.type]) });
      return { walletId, state: await viewOf(await read()) };
    },

    /** The ten test wallets (Alice … Judy), each added once. Test networks only. */
    async addTestWallets({ password } = {}) {
      const before = await read();
      if (onMainnet(before)) throw fail('MAINNET', 'Test wallets cannot be used on mainnet: their words are public.');
      let added = 0;
      for (const t of TEST_WALLETS) {
        const state = await read();
        if (state.wallets.some((w) => w.builtin === t.id || w.id === t.id)) continue;
        const keep = state.activeWalletId;
        await addWallet(await identifySecret(t.mnemonic), { id: t.id, name: t.name, accountsInUse: t.accounts, password });
        if (keep) await store.update((s) => { s.activeWalletId = keep; });
        added += 1;
      }
      return { added, state: await viewOf(await read()) };
    },

    async renameWallet({ walletId, name } = {}) {
      const clean = cleanName(name);
      if (!clean) throw fail('INVALID', 'A wallet needs a name.');
      return viewOf(await store.update((s) => {
        walletOf(s, walletId).name = clean;
      }));
    },

    async removeWallet({ walletId } = {}) {
      const state = await store.update((s) => {
        walletOf(s, walletId);
        s.wallets = s.wallets.filter((w) => w.id !== walletId);
        permissions.forgetWallet(s, walletId);
        for (const key of Object.keys(s.data.receive)) if (key.startsWith(`${walletId}/`)) delete s.data.receive[key];
        if (s.activeWalletId === walletId) s.activeWalletId = s.wallets.find((w) => !unusable(s, w))?.id ?? null;
      });
      return viewOf(state);
    },

    /** The 24 words again: only after the password, every time. */
    async revealWords({ walletId, password } = {}) {
      const state = await read();
      const wallet = walletOf(state, walletId);
      if (wallet.source !== 'phrase') throw fail('REFUSED', 'This wallet was not made from words.');
      if (!state.vault) throw fail('NEEDS_PASSWORD', 'Set a password first. The words are shown only after it.');
      const raw = await passwordRaw(password);
      if (inClear(wallet)) throw fail('PASSWORD_REQUIRED', PLAIN_KEY);
      const payload = await open(raw, state.vault, wallet.id, wallet.secret);
      // The passphrase is part of what brings the wallet back: shown with the words, and only here.
      return { words: await wordsOf(payload), passphrase: payload.passphrase ?? null };
    },

    /** Use this wallet, and this account of it. */
    async useAccount({ walletId, account } = {}) {
      return viewOf(await store.update((s) => {
        const wallet = walletOf(s, walletId);
        const why = unusable(s, wallet);
        if (why) throw fail('MAINNET', why);
        if (wallet.kind === 'hd' && account !== undefined && account !== null) {
          if (!wallet.accounts.some((a) => a.index === account)) throw fail('NOT_FOUND', `There is no account ${account}.`);
          wallet.activeAccount = account;
        }
        s.activeWalletId = wallet.id;
      }));
    },

    /** The next account (CIP-1852 account index), put in use. */
    async addAccount({ walletId } = {}) {
      return viewOf(await store.update(async (s) => {
        const i = s.wallets.findIndex((w) => w.id === walletId);
        if (i < 0) throw fail('NOT_FOUND', 'There is no such wallet.');
        const why = unusable(s, s.wallets[i]);
        if (why) throw fail('MAINNET', why);
        s.wallets[i] = await addAccount(s.wallets[i], await payloadOf(s, s.wallets[i]));
        s.activeWalletId = walletId;
      }));
    },

    /**
     * What the person was paid and has not moved yet: the coins on the next
     * account's one-time addresses, where cardafin has payments to a
     * username land. `{ account, lovelace, tokens, known }`; `known` is false
     * when the network could not be asked.
     */
    async paid({ walletId } = {}) {
      const state = await read();
      const stored = walletOf(state, walletId);
      if (stored.kind !== 'hd' || !stored.next || unusable(state, stored)) return { account: null, lovelace: '0', tokens: 0, known: true };
      const wallet = await lookFurther(state, stored);
      const utxos = await paidUtxos(state, wallet);
      let lovelace = 0n;
      const units = new Set();
      for (const u of utxos ?? []) {
        for (const [unit, q] of Object.entries(u.assets ?? {})) {
          if (unit === 'lovelace') lovelace += BigInt(q);
          else if (BigInt(q) > 0n) units.add(unit);
        }
      }
      return { account: paidAccountsOf(wallet).paidAccount ?? wallet.next.index, lovelace: String(lovelace), tokens: units.size, known: utxos !== null };
    },

    /** An account's public key, as a wallet exports it (acct_xvk1…): for pasting into a site by hand. */
    async accountKey({ walletId, account } = {}) {
      const wallet = walletOf(await read(), walletId);
      if (wallet.kind !== 'hd') throw fail('REFUSED', 'A single key has no account key.');
      const found = wallet.accounts.find((a) => a.index === account);
      if (!found) throw fail('NOT_FOUND', `There is no account ${account}.`);
      return { account: found.index, path: pathOf(found.index), acctXvk: acctXvk(found.xpubHex), hex: found.xpubHex };
    },

    async disconnectSite({ origin } = {}) {
      const state = await store.update((s) => permissions.disconnect(s, String(origin ?? '')));
      // What the site still had waiting goes with it (and anything approved later is checked again: `ask`).
      approvals.rejectOrigin(String(origin ?? ''), 'the site was disconnected');
      return viewOf(state);
    },

    async setNetwork({ network } = {}) {
      if (!Object.hasOwn(NETWORKS, network)) throw fail('INVALID', 'That is not a network this wallet knows.');
      const state = await store.update((s) => {
        if (network === 'mainnet' && !s.vault) throw fail('MAINNET', 'Set a password first. On mainnet the wallet does not work without one.');
        s.network = network;
        const active = s.wallets.find((w) => w.id === s.activeWalletId);
        if (!active || unusable(s, active)) s.activeWalletId = s.wallets.find((w) => !unusable(s, w))?.id ?? null;
      });
      approvals.rejectAll('the network changed');
      chainCache.clear();
      return viewOf(state);
    },

    async setSettings(params = {}) {
      const state = await store.update((s) => {
        for (const [key, value] of Object.entries(params)) {
          if (key === 'autoLockMinutes') {
            if (!AUTO_LOCK_CHOICES.includes(value)) throw fail('INVALID', 'Choose one of the times listed.');
            s.settings.autoLockMinutes = value;
          } else if (key === 'devServer') {
            let url;
            try {
              url = new URL(String(value));
            } catch {
              throw fail('INVALID', 'The Dev server is a web address, like http://localhost:8787.');
            }
            if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) throw fail('INVALID', 'The Dev server is a web address, like http://localhost:8787.');
            s.settings.devServer = url.origin;
          } else if (key === 'localNode') {
            // The devnet's own API, path and all (Yaci Store's is under /api/v1). Only ever on this computer:
            // a "Local" network somewhere else is somebody else's node saying what you hold.
            const wrong = 'The local node is a web address on this computer, like http://127.0.0.1:18080/api/v1.';
            let url;
            try {
              url = new URL(String(value));
            } catch {
              throw fail('INVALID', wrong);
            }
            if (url.protocol !== 'http:' || url.username || url.password || url.search || url.hash || !['127.0.0.1', 'localhost'].includes(url.hostname)) throw fail('INVALID', wrong);
            s.settings.localNode = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
          } else if (key === 'lockOnSystemLock' || key === 'loadTokenPictures') {
            if (typeof value !== 'boolean') throw fail('INVALID', 'That setting is on or off.');
            s.settings[key] = value;
          } else if (key === 'keepKey') {
            if (!KEEP_KEY_CHOICES.includes(value)) throw fail('INVALID', 'Choose one of the two ways listed.');
            s.settings.keepKey = value;
          } else if (key === 'siteIdleDays') {
            if (!SITE_IDLE_CHOICES.includes(value)) throw fail('INVALID', 'Choose one of the times listed.');
            s.settings.siteIdleDays = value;
          } else if (key === 'ipfsGateway') {
            // The one server token pictures are asked from, when the person turns them on. https only, and only its origin:
            // the wallet adds /ipfs/<content address> itself.
            const wrong = 'The gateway is an https address, like https://ipfs.io.';
            let url;
            try {
              url = new URL(String(value));
            } catch {
              throw fail('INVALID', wrong);
            }
            if (url.protocol !== 'https:' || url.username || url.password) throw fail('INVALID', wrong);
            s.settings.ipfsGateway = url.origin;
          } else {
            throw fail('INVALID', `Unknown setting ${key}.`);
          }
        }
      });
      chainCache.clear();
      const raw = await sessionRaw(state);
      if (raw) await markUnlocked(state, raw);
      return viewOf(state);
    },

    async clearActivity() {
      return viewOf(await store.update((s) => {
        s.activity = [];
      }));
    },

    /** What an approval window shows. While locked it gets the site and nothing else: unlock comes first. */
    async approval({ id } = {}) {
      const request = approvals.current(id);
      const state = await read();
      const status = await statusOf(state);
      const base = { id, kind: request.kind, origin: request.origin, status, networkName: networkOf(state).name, testNetwork: networkOf(state).test, mainnetSending: Boolean(mainnetSending), queue: approvals.place(id), readyAfterMs: APPROVE_READY_MS, unlockNotBefore: Number(state.tries?.notBefore) > clock() ? Number(state.tries.notBefore) : null };
      // While locked nothing is shown to say yes to: the yes button is drawn afresh after the unlock, and waits afresh.
      if (status === 'locked') {
        if (approvalLocked.size > 200) approvalLocked.clear();
        approvalLocked.add(id);
        return { ...base, locked: true };
      }
      // From the first time the window is handed what it will draw, a yes counts only after APPROVE_READY_MS:
      // a click that was on its way to the window before (a double click on the page, or on the request
      // before this one) is not an answer to something nobody has had time to see.
      approvals.painted(id, clock() + APPROVE_READY_MS, { again: approvalLocked.delete(id) });
      if (request.blocked) return { ...base, locked: false, view: { title: 'Nothing to connect to', lead: `${request.origin.replace(/^https?:\/\//, '')} asks to connect to your wallet.`, rows: [], warnings: [], notes: [], action: 'Connect', risky: false, blocked: request.blocked, readyAfterMs: APPROVE_READY_MS } };
      return { ...base, locked: false, view: explain(request, clock()) };
    },

    async answer({ id, approve, shareKeys, level, freshAccount, inbox } = {}) {
      if (approve === true) {
        // No is always taken. Yes, only to a request the window was given to draw, and not in its first moments.
        // (An unlock request has nothing to read: its yes is the password the person has just typed.)
        const readyAt = approvals.readyAt(id);
        if (approvals.current(id).kind !== 'unlock' && (readyAt === undefined || clock() < readyAt)) throw fail('TOO_SOON', 'That was too quick to have been read. Look at what is asked, then answer.');
      }
      return approvals.resolve(id, { approve: approve === true, shareKeys: shareKeys === true, level: permissions.LEVELS.includes(level) ? level : undefined, freshAccount: freshAccount === true, inbox: inbox === true });
    },
  };

  // What the wallet does by itself (lib/features.js): receive, coins, pay, stake, sign for another computer, the
  // address book, history, backups, watch-only, the choice of provider.
  Object.assign(uiMethods, walletFeatures({
    store, read, clock, drafts, approvals, version, minIterations, mainnetSending, READ_ONLY, fetch: fetchFn,
    networkOf, onMainnet, provider, within, payloadOf, walletOf, activeOf, unusable, addressesOf, utxosOf, ownerOf, viewOf, log,
    passwordRaw, prepareSign, signPrepared, chainCache, knownAddresses, notePaid, targetIterations, sessionRaw, markUnlocked,
  }));

  return {
    approvals,

    /** Lock now: the toolbar command, the browser starting, the computer's screen locking. Whatever waited for an answer is dropped. */
    async lockNow() {
      await lock();
      approvals.rejectAll('the wallet was locked');
    },

    /** chrome.idle said the computer is 'locked' (or 'idle', 'active'): lock with it, unless the person turned that off. */
    async systemState(idleState) {
      if (idleState !== 'locked') return;
      const state = await store.read();
      if (state.vault && state.settings.lockOnSystemLock !== false) {
        await lock();
        approvals.rejectAll('the wallet was locked');
      }
    },

    /** A call from the wallet's own pages. Resolves the value; throws a WalletError. */
    async ui(method, params) {
      const fn = Object.hasOwn(uiMethods, method) ? uiMethods[method] : undefined;
      if (!fn) throw fail('NOT_FOUND', `Unknown method ${String(method).slice(0, 40)}.`);
      if (!WHILE_LOCKED.has(method) && (await statusOf(await read())) === 'locked') throw fail('LOCKED', 'The wallet is locked.');
      try {
        return await fn(params && typeof params === 'object' ? params : {});
      } catch (error) {
        const { code, message } = toUiError(error);
        throw fail(code, message);
      }
    },

    /** A page's CIP-30 call, from `origin` as Chrome reported it. Throws a Cip30Error. */
    async page(origin, method, args) {
      const o = permissions.normaliseOrigin(origin);
      if (!o) throw apiError(APIErrorCode.Refused, 'requests must come from a web page');
      const fn = Object.hasOwn(pageMethods, method) ? pageMethods[method] : undefined;
      if (!fn) throw invalid(`unknown CIP-30 method "${String(method).slice(0, 40)}"`);
      // Nothing a page sends is worked on at any length: not a transaction, a message, an amount or an address.
      // (signTx and submitTx say so themselves, in their own kind of error.)
      if (Array.isArray(args) && (args.length > 8 || (method !== 'signTx' && method !== 'submitTx' && args.some((a) => typeof a === 'string' && a.length > MAX_ARG_CHARS)))) throw invalid('an argument is too long');
      try {
        return await fn(o, Array.isArray(args) ? args : []);
      } catch (error) {
        if (error instanceof Cip30Error) throw error;
        if (error?.declined) throw apiError(APIErrorCode.Refused, 'the person declined');
        if (error?.code === 'LOCKED' || error?.code === 'REFUSED' || error?.code === 'MAINNET' || error?.code === 'PASSWORD_REQUIRED') throw apiError(APIErrorCode.Refused, error.message);
        if (error?.code === 'INVALID' || error?.code === 'NOT_FOUND') throw invalid(error.message);
        if (typeof error?.code === 'number' && typeof error?.info === 'string') throw new Cip30Error('DataSignError', error.code, error.info);
        throw apiError(APIErrorCode.InternalError, 'the wallet could not answer');
      }
    },

    windowClosed(windowId) {
      approvals.windowClosed(windowId);
    },

    /** The auto-lock alarm: lock if the time has come (a later unlock may have moved it). */
    async alarm() {
      await sessionRaw(await store.read());
    },
  };
}
