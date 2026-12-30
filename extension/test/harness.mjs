// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A wallet service with nothing real behind it: storage in memory, a clock
// the test moves, a provider that answers from a list, and approval windows
// that a test "clicks" by id.

import { createService } from '../lib/service.js';
import { createStore, memoryArea } from '../lib/storage.js';
import { fromHex } from '../lib/vault.js';
import { identifySecret, walletFrom } from '../lib/wallets.js';
import { TEST_WALLETS } from '../vendor/keys/test-wallets.js';

export const PASSWORD = 'correct horse battery';
export const SITE = 'https://dapp.example';
/** Far below the real count, so tests are quick; the real default has its own test. */
export const TEST_ITERATIONS = 1000;
export const phraseOf = (id) => TEST_WALLETS.find((t) => t.id === id).mnemonic;

/** A phrase that is nobody's test wallet. */
export const OWN_PHRASE = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';

/**
 * `lookup`: coins the network can be asked for by reference (`outputs`) besides the unspent ones — a contract's,
 * somebody else's, a spent one. Left out, the provider has no `outputs` at all, like a network that cannot answer that.
 */
/**
 * `chain`: the provider also answers what the wallet's own payments need — the protocol parameters, the tip, a stake
 * account (`account`: what it says of every stake address), pools — and, with `history`, the transactions of addresses.
 */
export function fakeProvider({ addresses = [], utxos = [], assets = {}, down = false, lookup, chain = false, account, history } = {}) {
  const calls = [];
  const guard = (name, value) => {
    calls.push(name);
    if (provider.down) throw Object.assign(new Error('could not reach the network'), { code: 'NETWORK' });
    return value;
  };
  const provider = {
    down,
    calls,
    submitted: [],
    addresses,
    utxoList: utxos,
    async accountAddresses() { return guard('accountAddresses', provider.addresses); },
    async utxos(asked) { return guard('utxos', provider.utxoList.filter((u) => asked.includes(u.address))); },
    async assets(units) { return guard('assets', Object.fromEntries(units.filter((u) => assets[u]).map((u) => [u, assets[u]]))); },
    ...(lookup
      ? {
          lookup,
          async outputs(refs) {
            const has = (u) => refs.some((r) => r.txHash === u.txHash && Number(r.outputIndex) === Number(u.outputIndex));
            return guard('outputs', [...provider.utxoList, ...provider.lookup].filter(has));
          },
        }
      : {}),
    ...(chain
      ? {
          account_: { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n, ...(account ?? {}) },
          async params() { return guard('params', { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2000000, poolDeposit: 500000000 }); },
          async tip() { return guard('tip', { slot: 1000, epoch: 5, time: Date.UTC(2026, 11, 23, 12), block: 77 }); },
          async account() { return guard('account', provider.account_); },
          async pools() { return guard('pools', [{ id: 'pool1test', ticker: 'TEST', name: 'A test pool', saturation: 0.1, margin: 0.02, fixedCost: '340000000', pledge: '0', liveStake: '0', delegators: 1, retiringEpoch: null, current: false }]); },
        }
      : {}),
    ...(history
      ? {
          history,
          async txs(asked, { limit = 20 } = {}) { return guard('txs', provider.history.filter((t) => [...t.inputs, ...t.outputs].some((x) => asked.includes(x.address))).slice(0, limit)); },
        }
      : {}),
    async submit(hex) {
      guard('submit');
      if (provider.refuse) throw Object.assign(new Error(provider.refuse), { code: 'INVALID' });
      provider.submitted.push(hex);
      return 'ab'.repeat(32);
    },
  };
  return provider;
}

/**
 * Storage as a version before the password rule could leave it: no password, and each wallet's key in clear
 * (`secret: { plain }`). `wallets`: [{ text, id?, name? }], `text` a phrase or a key; the first is the one in use.
 * `connected`: SITE is let in to every one of them on `network` (with the account keys).
 */
export async function plainStored(wallets, { network = 'dev', connected = false } = {}) {
  const records = [];
  for (const w of wallets) {
    const { record, payload } = await walletFrom(await identifySecret(w.text), { id: w.id, name: w.name ?? 'Old wallet' });
    records.push({ ...record, secret: { plain: payload }, testOnly: true });
  }
  const sites = connected ? { [SITE]: { wallets: Object.fromEntries(records.map((r) => [r.id, { at: 1, networks: [network], keys: true }])) } } : {};
  // Schema 2, as 1.0.0 wrote it: the wallet carries it over (lib/storage.js MIGRATIONS[2]).
  return { v: 2, vault: null, wallets: records, activeWalletId: records[0]?.id ?? null, network, settings: {}, sites, activity: [] };
}

/**
 * `password`: the wallet has a password from the start, and is unlocked, as every wallet must be before it holds a key
 * (PASSWORD_REQUIRED). `password: null` leaves it without one, for the tests of exactly that; so does `stored`.
 */
// `askLimit`: how many requests a site may make in a minute. A test makes many from one site with the clock standing
// still, so here there is no limit unless one is asked for (test/limits.test.mjs asks for the real one).
export async function harness({ provider = fakeProvider(), stored, mainnetSending = false, password = stored ? null : PASSWORD, askLimit = Infinity, screenLock } = {}) {
  const storage = memoryArea(stored ? { wallet: stored } : {});
  const session = memoryArea();
  const opened = [];
  const closed = [];
  const waiters = [];
  let now = Date.UTC(2026, 11, 23, 12);
  let windowId = 0;
  const locks = [];
  const make = () => createService({
    storage,
    session,
    clock: () => now,
    version: '1.0.0',
    mainnetSending,
    ...(screenLock === undefined ? {} : { screenLock }),
    askLimit,
    kdfIterations: TEST_ITERATIONS,
    minIterations: TEST_ITERATIONS,
    chainTimeoutMs: 200,
    providerFor: () => provider,
    async openWindow(id) {
      windowId += 1;
      const entry = { id, windowId };
      opened.push(entry);
      waiters.shift()?.(entry);
      return windowId;
    },
    async closeWindow(id) { closed.push(id); },
    scheduleLock: (when) => { locks.push(when); },
  });
  let service = make();
  const h = {
    get service() { return service; },
    /** The worker was stopped and started again: a new service over the same storage and session store. What waited is gone. */
    restart() { service = make(); },
    storage, session, provider, opened, closed, locks,
    /**
     * A call from the wallet's own pages. A yes is given by someone who read the request: the clock moves past the
     * moment the yes button comes alive first (APPROVE_READY_MS). `h.service.ui` is the call with no such patience.
     */
    ui: (method, params) => {
      if (method === 'answer' && params?.approve === true) now += 600;
      return service.ui(method, params);
    },
    page: (method, ...args) => service.page(SITE, method, args),
    from: (origin) => (method, ...args) => service.page(origin, method, args),
    advance(ms) { now += ms; },
    now: () => now,
    /**
     * What is stored, as the wallet itself reads it while unlocked: the clear part and, decrypted with the key the
     * session holds, the private part (wallets, sites, activity, data). Written back with `h.storage.set({ wallet })`
     * it is a state whose private part is not encrypted yet, which the wallet takes and encrypts at its next write.
     * `h.raw()` is what is really on disk.
     */
    stored: async () => {
      const key = (await session.get('session')).session?.key;
      const state = await createStore(storage, { keyFor: async () => (key ? fromHex(key) : null) }).read();
      return JSON.parse(JSON.stringify(state));
    },
    raw: async () => (await storage.get('wallet')).wallet,
    /** The next approval window to open (or the one already open and unanswered). */
    nextWindow() {
      const seen = h.seen ?? 0;
      if (opened.length > seen) {
        h.seen = seen + 1;
        return Promise.resolve(opened[seen]);
      }
      return new Promise((resolve) => waiters.push((entry) => { h.seen = opened.length; resolve(entry); }));
    },
    /** Start a page call that opens a window; returns { answer: promise, id, request }. */
    async asking(method, ...args) {
      const answer = h.page(method, ...args);
      answer.catch(() => {});
      const { id, windowId: win } = await h.nextWindow();
      return { answer, id, windowId: win, request: await h.ui('approval', { id }) };
    },
    async approve(method, ...args) {
      const a = await h.asking(method, ...args);
      await h.ui('answer', { id: a.id, approve: true, shareKeys: true });
      return a.answer;
    },
    /** A wallet from one of the test phrases, in use; `connect` also lets SITE in. */
    async withWallet(id = 'alice', { connect = false } = {}) {
      await h.ui('addTestWallets');
      await h.ui('useAccount', { walletId: id, account: 0 });
      if (connect) await h.approve('enable', { extensions: [{ cip: 104 }] });
      return h;
    },
  };
  if (password) await h.ui('setPassword', { password });
  return h;
}
