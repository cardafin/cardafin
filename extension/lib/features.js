// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet does by itself, with no website in it: receive at a new
// address every time, see and control its own coins, pay (one person or
// many, ADA and tokens), send everything, tidy up, stake and choose how its
// vote is cast, sign for another computer that holds no keys (and the other
// way round), keep an address book and labels, read its own history, keep a
// backup, watch a wallet it cannot sign for, and choose who it asks about
// the chain.
//
// These are the calls of the wallet's own pages (`service.ui`). They are
// built on the same pieces a website's request goes through — the same coin
// lookup, the same reading of a transaction (`prepareSign`), the same words
// (`explain`) — so a payment made here is shown exactly as one a site asks
// for would be. lib/service.js hands this file what it needs (`ctx`) and
// adds the methods to its own.
//
// Everything a person writes here (labels, names, notes) and everything
// that says what they did (which addresses were handed out, who was paid)
// lives in `state.data`, which is inside the encrypted record.
//
// ARCHITECTURE.md § "The service API" lists every call with what it takes
// and returns: that list is what the wallet's screens are built from.

import { addVkeyWitnesses, encodeWitnessSet, keyHashOf, witnessesFrom } from '../vendor/core/tx.js';
import { bytesToHex, hexToBytes } from '../vendor/core/assets.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { parseCarried, toFrames } from './airgap.js';
import { displayName, formatQuantity } from './assets.js';
import { TTL_SLOTS, buildPayment, buildStaking, buildSweep, checkPayAddress } from './build.js';
import { analyseTx } from './cip30.js';
import { coinRows, refOf } from './coins.js';
import { cleanText, explain, tokenLabel } from './explain.js';
import { historyCsv, historyRow } from './history.js';
import * as permissions from './permissions.js';
import { PROVIDER_KINDS, PUBLIC_NETWORKS, checkChoice, providerBase } from './providers/index.js';
import { GAP, gapScan } from './scan.js';
import { NETWORKS, fail, fillData } from './storage.js';
import { open, openBackup, readBackupHeader, reseal, seal, sealBackup } from './vault.js';
import { verifyEd25519 } from './verify.js';
import { accountRecord as deriveAccount, fingerprintsOf, watchFrom, withKeys } from './wallets.js';
import { ROLE, accountView, enterpriseAddress } from './xpub.js';

/** How many addresses past the last used one may be handed out: what every other wallet looks through when it restores a phrase. */
export const RECEIVE_GAP = GAP;
export const BOOK_MAX = 500;
export const LABEL_MAX = 80;
/** A draft (a payment being put together, or a transaction brought in to be signed) is dropped after this long. */
export const DRAFT_TTL_MS = 30 * 60 * 1000;
export const DRAFTS_MAX = 20;
/** The largest token picture taken from a gateway. */
export const PICTURE_MAX_BYTES = 512 * 1024;
const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

const text = (value, max) => cleanText(String(value ?? ''), max);
const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return String(url);
  }
};

export function walletFeatures(ctx) {
  const { store, read, clock, drafts, networkOf, onMainnet, provider, within, payloadOf, walletOf, activeOf, unusable, addressesOf, utxosOf, ownerOf, viewOf, passwordRaw, prepareSign, signPrepared, chainCache, knownAddresses, notePaid } = ctx;

  // --- which wallet, which account ----------------------------------------------------------------

  /** The wallet and account a call is about: the ones named, else the ones in use. */
  function target(state, { walletId, account } = {}) {
    const wallet = walletId === undefined || walletId === null ? activeOf(state) : walletOf(state, walletId);
    if (!wallet) throw fail('NOT_FOUND', 'There is no wallet in use.');
    const why = unusable(state, wallet);
    if (why) throw fail('MAINNET', why);
    let index = null;
    if (wallet.kind === 'hd') {
      index = account === undefined || account === null ? wallet.activeAccount : account;
      if (!wallet.accounts.some((a) => a.index === index)) throw fail('NOT_FOUND', `There is no account ${index}.`);
    }
    return { wallet, account: index, key: `${wallet.id}/${index ?? 'key'}` };
  }

  const accountRecord = (wallet, index) => (wallet.kind === 'hd' ? wallet.accounts.find((a) => a.index === index) : null);
  const issuedOf = (state, key) => state.data.receive[key]?.issued ?? [];

  /** A private address (no stake part) of an account: role 0 to receive at, role 1 for change. */
  async function privateAddress(state, wallet, account, role, index) {
    return enterpriseAddress(networkOf(state).id, await accountView(accountRecord(wallet, account).xpubHex).hashAt(role, index));
  }

  /** Every private address this account has handed out (or sent change to), with its record. */
  async function privateAddresses(state, wallet, account, key) {
    if (wallet.kind !== 'hd') return [];
    const out = [];
    for (const i of issuedOf(state, key)) if (i.kind === 'private') out.push({ ...i, address: await privateAddress(state, wallet, account, i.role ?? 0, i.index) });
    return out;
  }

  /** The account's coins: on its ordinary addresses and on every private address it handed out. */
  async function coinsOf(state, wallet, account, key) {
    let own;
    try {
      own = await utxosOf(state, wallet, account);
    } catch {
      throw fail('NETWORK', 'The wallet could not reach the network.');
    }
    const priv = await privateAddresses(state, wallet, account, key);
    if (priv.length === 0) return own;
    let extra;
    try {
      extra = await within(provider(state).utxos(priv.map((p) => p.address)));
    } catch {
      throw fail('NETWORK', 'The wallet could not reach the network.');
    }
    const seen = new Set(own.map(refOf));
    return [...own, ...extra.filter((u) => !seen.has(refOf(u)))];
  }

  /** The next index of a chain that nothing — ordinary or private — has been handed out at or seen used. */
  async function nextIndex(state, wallet, account, key, role) {
    const networkId = networkOf(state).id;
    const record = accountRecord(wallet, account);
    const view = accountView(record.xpubHex);
    const seen = await knownAddresses(state, await view.reward(networkId));
    if (seen === null) throw fail('NETWORK', 'The wallet could not reach the network, so it cannot tell which addresses are new.');
    const taken = new Set(issuedOf(state, key).filter((i) => (i.role ?? 0) === role).map((i) => i.index));
    let lastUsed = -1;
    for (let i = 0, gap = 0; gap < RECEIVE_GAP && i < 2000; i += 1) {
      if (seen.has(await view.base(networkId, role, i))) {
        lastUsed = i;
        gap = 0;
      } else gap += 1;
    }
    let index = lastUsed + 1;
    while (taken.has(index)) index += 1;
    return { index, lastUsed, view, networkId };
  }

  // --- drafts -------------------------------------------------------------------------------------

  function keepDraft(draft) {
    const now = clock();
    for (const [id, d] of drafts) if (d.until <= now) drafts.delete(id);
    if (drafts.size >= DRAFTS_MAX) drafts.delete(drafts.keys().next().value);
    const id = globalThis.crypto.randomUUID();
    drafts.set(id, { ...draft, id, until: now + DRAFT_TTL_MS });
    return id;
  }

  function draftOf(id) {
    const d = drafts.get(String(id ?? ''));
    if (!d || d.until <= clock()) {
      drafts.delete(String(id ?? ''));
      throw fail('NOT_FOUND', 'That is no longer waiting. Start again.');
    }
    return d;
  }

  async function validity(state) {
    try {
      const tip = await within(provider(state).tip());
      return { ttl: tip.slot + TTL_SLOTS, expiresAt: tip.time + TTL_SLOTS * 1000 };
    } catch {
      // A network that does not say where it is: the payment carries no end date.
      return { ttl: undefined, expiresAt: null };
    }
  }

  async function paramsOf(state) {
    try {
      return await within(provider(state).params());
    } catch {
      throw fail('NETWORK', 'The wallet could not reach the network.');
    }
  }

  /** What the screen shows for a built transaction, and what is kept to sign it with. */
  async function draftFrom(state, wallet, account, key, built, { kind, action, recipients = [], extraNotes = [], extraWarnings = [], changeRecord = null }) {
    const ready = await prepareSign(state, wallet, built.txHex, false, { own: true }).catch((error) => {
      throw fail(error?.code === 'INVALID' ? 'INVALID' : 'REFUSED', sentence(error?.info ?? error?.message ?? 'this cannot be signed here'));
    });
    const view = explain({ kind: 'signTx', own: true, action, origin: '', wallet: { id: wallet.id, name: wallet.name }, account: { index: account }, mainnet: onMainnet(state), facts: ready.facts }, clock());
    view.notes = [...view.notes, ...extraNotes];
    view.warnings = [...extraWarnings, ...view.warnings];
    view.risky = view.warnings.length > 0;
    const sendingOff = onMainnet(state) && !ctx.mainnetSending;
    if (sendingOff) view.blocked = ctx.READ_ONLY;
    const draftId = keepDraft({ kind, walletId: wallet.id, account, key, txHex: built.txHex, ready, changeRecord, witnesses: [], network: state.network });
    return {
      draftId,
      kind,
      view,
      txHash: built.hash,
      fee: built.fee,
      inputs: built.inputs,
      change: built.change,
      minAdaAdded: built.minAdaAdded,
      deposit: built.deposit,
      refund: built.refund,
      withdrawn: built.withdrawn,
      // What spending these coins together shows the world; [] when nothing new. The screen shows `text` before the yes.
      links: built.links,
      recipients,
      // A watch-only wallet cannot sign here: the screen offers "Sign on another computer" (exportDraft) instead of "Send".
      canSign: !wallet.watch && !sendingOff,
      watchOnly: Boolean(wallet.watch),
      expiresAt: drafts.get(draftId).until,
    };
  }

  const sentence = (words) => {
    const s = String(words);
    return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.');
  };

  /**
   * Where change goes, given the coins that pay: back to an ordinary address
   * of the account when any coin spent is at one (nothing new is shown), and
   * to a new PRIVATE address when every coin spent is private — sending that
   * change to an ordinary address would tie the private coin to the
   * account's stake key for good.
   */
  async function changePlan(state, wallet, account, key) {
    if (wallet.kind !== 'hd') {
      const a = await addressesOf(state, wallet, account);
      return { pick: () => a.change, record: () => null };
    }
    const internal = await nextIndex(state, wallet, account, key, ROLE.internal);
    const ordinary = await internal.view.base(internal.networkId, ROLE.internal, internal.index);
    const hidden = await internal.view.enterprise(internal.networkId, ROLE.internal, internal.index);
    const allPrivate = (coins) => coins.length > 0 && coins.every((u) => {
      try {
        return addressBytes(u.address)[0] >> 4 === 6;
      } catch {
        return false;
      }
    });
    return {
      pick: (coins) => (allPrivate(coins) ? hidden : ordinary),
      // The private change address is remembered, so its coin is found again and its index is never used for an ordinary address.
      record: (coins) => (allPrivate(coins) ? { role: ROLE.internal, index: internal.index, kind: 'private', at: clock(), label: 'change' } : null),
    };
  }

  async function rememberIssued(key, record) {
    if (!record) return;
    await store.update((s) => {
      const slot = (s.data.receive[key] ??= { issued: [] });
      if (!slot.issued.some((i) => (i.role ?? 0) === (record.role ?? 0) && i.index === record.index)) slot.issued.push(record);
    });
  }

  // --- recipients ---------------------------------------------------------------------------------

  /**
   * What the wallet knows about an address someone is about to be paid at.
   * -> { address, valid, reason?, own, contract, book: { name, verified } | null, paidBefore: { count, last } | null,
   *      lookalike: { of, name } | null, warnings: [text] }
   * `lookalike`: the address starts and ends like one in the address book (or one paid before) but is not it — what a
   * clipboard hijacker or a "dust" payment made to look like a friend's address leaves behind.
   */
  async function assessRecipient(state, wallet, address) {
    const out = { address: String(address ?? ''), valid: false, own: false, contract: false, book: null, paidBefore: null, lookalike: null, warnings: [] };
    let bech32;
    try {
      bech32 = checkPayAddress(address, networkOf(state).id);
    } catch (error) {
      return { ...out, reason: error.message };
    }
    out.address = bech32;
    out.valid = true;
    const type = addressBytes(bech32)[0] >> 4;
    out.contract = [1, 3, 5, 7].includes(type);
    out.own = Boolean(wallet && (await ownerOf(wallet, bech32, 200)));
    const saved = state.data.book.find((b) => b.address === bech32);
    if (saved) out.book = { id: saved.id, name: saved.name, verified: saved.verified === true };
    const paid = state.data.paidTo[bech32];
    if (paid) out.paidBefore = { count: paid.count, last: paid.last };
    if (!saved && !paid && !out.own) {
      const known = [...state.data.book.map((b) => ({ address: b.address, name: b.name })), ...Object.keys(state.data.paidTo).map((a) => ({ address: a, name: null }))];
      const twin = known.find((k) => k.address !== bech32 && k.address.length === bech32.length && k.address.slice(0, 12) === bech32.slice(0, 12) && k.address.slice(-6) === bech32.slice(-6));
      const near = twin ?? known.find((k) => k.address !== bech32 && k.address.slice(-8) === bech32.slice(-8));
      if (near) {
        out.lookalike = { of: near.address, name: near.name };
        out.warnings.push(`This address starts or ends like ${near.name ? `“${text(near.name, 40)}” in your address book` : 'an address you paid before'}, but it is a different address. Check every character before you pay.`);
      }
    }
    if (out.contract) out.warnings.push('This is a smart contract\'s address. Money sent to a contract by hand usually cannot be got back.');
    if (out.paidBefore && !out.own) out.warnings.push(`You have paid this address ${out.paidBefore.count === 1 ? 'once' : `${out.paidBefore.count} times`} before. Paying an address again lets anyone see the payments go to the same person.`);
    if (saved && !saved.verified) out.warnings.push(`“${text(saved.name, 40)}” is in your address book, but you have not checked this address with them.`);
    return out;
  }

  // --- the methods --------------------------------------------------------------------------------

  const methods = {
    // ===== receive =====

    /**
     * A new address to be paid at: never one handed out before (while the gap allows).
     *   private: false  an ordinary address (it earns staking rewards; everyone can see it belongs to this account)
     *   private: true   an address with no stake part: nothing on the chain ties it to the account or to any other address
     * -> { address, index, private, path, reused, gapLeft, label, warnings }
     */
    async receiveAddress({ walletId, account, private: hidden = false, label } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      if (t.wallet.kind !== 'hd') {
        const a = await addressesOf(state, t.wallet, t.account);
        if (!a.first) throw fail('NOT_FOUND', 'The network lists no address for this stake address yet.');
        return { address: a.first, index: null, private: false, path: null, reused: true, gapLeft: 0, label: null, warnings: [t.wallet.kind === 'key' ? 'A single key has one address: everyone who pays you sees the same one.' : 'A watched stake address: this is one of its addresses, not a new one.'] };
      }
      const { index, lastUsed, view, networkId } = await nextIndex(state, t.wallet, t.account, t.key, ROLE.external);
      const clean = label === undefined || label === null ? null : text(label, LABEL_MAX) || null;
      // Other wallets that restore this phrase look only RECEIVE_GAP addresses past the last used one. Handing out
      // more than that would put money where they do not look: then the last one handed out is given again, and said so.
      if (index > lastUsed + RECEIVE_GAP) {
        const last = [...issuedOf(state, t.key)].filter((i) => (i.role ?? 0) === ROLE.external && i.kind === (hidden ? 'private' : 'base')).sort((a, b) => b.index - a.index)[0];
        const again = last?.index ?? lastUsed + 1;
        const address = hidden ? await view.enterprise(networkId, ROLE.external, again) : await view.base(networkId, ROLE.external, again);
        return { address, index: again, private: Boolean(hidden), path: `m/1852'/1815'/${t.account}'/0/${again}`, reused: true, gapLeft: 0, label: last?.label ?? null, warnings: [`${RECEIVE_GAP} addresses have been handed out and none of them has been paid yet. This is one of those again: new ones come when one of them is used.`] };
      }
      const address = hidden ? await view.enterprise(networkId, ROLE.external, index) : await view.base(networkId, ROLE.external, index);
      await rememberIssued(t.key, { role: ROLE.external, index, kind: hidden ? 'private' : 'base', at: clock(), label: clean });
      const warnings = [];
      if (hidden) warnings.push('A private address: nothing ties it to your other addresses. Money here earns no staking rewards, and only this wallet (or its backup) shows it: another wallet app restored from the same words will not list it.');
      if (t.wallet.watch) warnings.push('This wallet is watch-only. Make sure the wallet that holds its keys can spend from this address.');
      return { address, index, private: Boolean(hidden), path: `m/1852'/1815'/${t.account}'/0/${index}`, reused: false, gapLeft: lastUsed + RECEIVE_GAP - index, label: clean, warnings };
    },

    /**
     * Every address of the account the wallet knows: the ones the network has seen, and the ones handed out.
     * -> { stakeAddress, addresses: [{ address, kind: 'base' | 'private', role, index, used, label, issuedAt }], known }
     */
    async addresses({ walletId, account } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const a = await addressesOf(state, t.wallet, t.account);
      const labels = state.data.labels.addresses;
      const rows = new Map();
      for (const address of a.used) rows.set(address, { address, kind: 'base', role: null, index: null, used: a.chain, label: labels[address] ?? null, issuedAt: null });
      if (t.wallet.kind === 'hd') {
        const view = accountView(accountRecord(t.wallet, t.account).xpubHex);
        const networkId = networkOf(state).id;
        const priv = await privateAddresses(state, t.wallet, t.account, t.key);
        let holding = new Set();
        if (priv.length) {
          try {
            holding = new Set((await within(provider(state).utxos(priv.map((p) => p.address)))).map((u) => u.address));
          } catch {
            holding = null;
          }
        }
        for (const i of issuedOf(state, t.key)) {
          const address = i.kind === 'private' ? priv.find((p) => p.index === i.index && (p.role ?? 0) === (i.role ?? 0)).address : await view.base(networkId, i.role ?? 0, i.index);
          const before = rows.get(address);
          rows.set(address, { address, kind: i.kind, role: i.role ?? 0, index: i.index, used: i.kind === 'private' ? (holding ? holding.has(address) : null) : Boolean(before?.used), label: labels[address] ?? i.label ?? null, issuedAt: i.at ?? null });
        }
      }
      return { stakeAddress: a.reward, addresses: [...rows.values()], known: a.chain };
    },

    /**
     * Look for money on private addresses this wallet does not remember handing out (after restoring from the words
     * rather than from a backup). Walks each chain RECEIVE_GAP past the last one found: no address further along is named to the provider.
     * -> { found, asked }
     */
    async findPrivateCoins({ walletId, account } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      if (t.wallet.kind !== 'hd') return { found: 0, asked: 0 };
      const networkId = networkOf(state).id;
      const view = accountView(accountRecord(t.wallet, t.account).xpubHex);
      const p = provider(state);
      const isUsed = async (list) => {
        try {
          const holding = new Set((await within(p.utxos(list))).map((u) => u.address));
          if (typeof p.txs === 'function') for (const tx of await within(p.txs(list, { limit: 100 }))) for (const side of [...tx.inputs, ...tx.outputs]) if (list.includes(side.address)) holding.add(side.address);
          return holding;
        } catch {
          throw fail('NETWORK', 'The wallet could not reach the network.');
        }
      };
      let found = 0;
      let asked = 0;
      const records = [];
      for (const role of [ROLE.external, ROLE.internal]) {
        const scan = await gapScan({ addressAt: (i) => view.enterprise(networkId, role, i), isUsed, gap: RECEIVE_GAP });
        asked += scan.asked;
        for (const index of scan.used) records.push({ role, index, kind: 'private', at: clock(), label: role === ROLE.internal ? 'change' : null });
      }
      await store.update((s) => {
        const slot = (s.data.receive[t.key] ??= { issued: [] });
        for (const r of records) {
          const at = slot.issued.findIndex((i) => (i.role ?? 0) === r.role && i.index === r.index);
          if (at < 0) {
            slot.issued.push(r);
            found += 1;
          } else if (slot.issued[at].kind !== 'private') {
            slot.issued[at] = { ...slot.issued[at], kind: 'private' };
            found += 1;
          }
        }
      });
      chainCache.clear();
      return { found, asked };
    },

    // ===== coins =====

    /**
     * The account's coins, for coin control.
     * -> { coins: [{ ref, txHash, outputIndex, address, lovelace, tokens, label, addressLabel, frozen, private, cluster, datum }],
     *      total: { lovelace, frozenLovelace }, clusters }
     */
    async coins({ walletId, account } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const rows = coinRows(await coinsOf(state, t.wallet, t.account, t.key), { labels: state.data.labels.coins, addressLabels: state.data.labels.addresses, frozen: state.data.frozen });
      const sum = (list) => String(list.reduce((n, c) => n + BigInt(c.lovelace), 0n));
      return { coins: rows, total: { lovelace: sum(rows), frozenLovelace: sum(rows.filter((c) => c.frozen)) }, clusters: new Set(rows.map((c) => c.cluster)).size };
    },

    /** A note on a coin ('<tx>#<index>'). An empty label removes it. */
    async labelCoin({ ref, label } = {}) {
      if (typeof ref !== 'string' || !/^[0-9a-f]{64}#\d{1,5}$/.test(ref)) throw fail('INVALID', 'That is not a coin.');
      const clean = text(label, LABEL_MAX);
      await store.update((s) => {
        if (clean) s.data.labels.coins[ref] = clean;
        else delete s.data.labels.coins[ref];
        if (Object.keys(s.data.labels.coins).length > 5000) throw fail('INVALID', 'That is more labels than the wallet keeps.');
      });
      return { ref, label: clean || null };
    },

    /** A note on an address (yours or anybody's). An empty label removes it. */
    async labelAddress({ address, label } = {}) {
      const state = await read();
      const bech32 = checkPayAddress(address, networkOf(state).id);
      const clean = text(label, LABEL_MAX);
      await store.update((s) => {
        if (clean) s.data.labels.addresses[bech32] = clean;
        else delete s.data.labels.addresses[bech32];
        if (Object.keys(s.data.labels.addresses).length > 5000) throw fail('INVALID', 'That is more labels than the wallet keeps.');
      });
      return { address: bech32, label: clean || null };
    },

    /** Freeze a coin (it is never spent, by the wallet or by a site, and a site is not shown it) or let it go again. */
    async freezeCoin({ ref, frozen = true } = {}) {
      if (typeof ref !== 'string' || !/^[0-9a-f]{64}#\d{1,5}$/.test(ref)) throw fail('INVALID', 'That is not a coin.');
      await store.update((s) => {
        const set = new Set(s.data.frozen);
        if (frozen) set.add(ref);
        else set.delete(ref);
        if (set.size > 2000) throw fail('INVALID', 'That is more frozen coins than the wallet keeps.');
        s.data.frozen = [...set];
      });
      return { ref, frozen: Boolean(frozen) };
    },

    // ===== tokens =====

    /**
     * What the account holds, ADA first then each token, read from the chain and from the token's own metadata
     * (CIP-25 / CIP-68, parsed here; no picture is fetched: see tokenPicture).
     * -> { assets: [{ unit, name, ticker, decimals, quantity, text, isNft, suspicious, fingerprintable: policyId, picture }] }
     * `picture`: { kind: 'none' } | { kind: 'inline', url: 'data:image/…' } | { kind: 'remote' } (there is one, and it is not loaded:
     * call tokenPicture when "Load token pictures" is on).
     */
    async assets({ walletId, account } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const total = {};
      for (const u of await coinsOf(state, t.wallet, t.account, t.key)) for (const [unit, q] of Object.entries(u.assets ?? {})) total[unit] = (total[unit] ?? 0n) + BigInt(q);
      const units = Object.keys(total).filter((u) => u !== 'lovelace' && total[u] > 0n);
      let info = {};
      if (units.length) {
        try {
          info = (await within(provider(state).assets(units))) ?? {};
        } catch {
          info = {};
        }
      }
      const names = Object.fromEntries(Object.entries(info).map(([unit, i]) => [unit, { name: i.name || i.ticker, decimals: i.decimals ?? 0 }]));
      const assets = [{ unit: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, quantity: String(total.lovelace ?? 0n), text: formatQuantity(total.lovelace ?? 0n, 6), isNft: false, suspicious: false, policyId: null, picture: { kind: 'none' } }];
      for (const unit of units.sort()) {
        const i = info[unit] ?? {};
        const label = tokenLabel(unit, names);
        const decimals = Number.isInteger(i.decimals) && i.decimals >= 0 && i.decimals <= 19 ? i.decimals : 0;
        const image = typeof i.image === 'string' ? i.image : null;
        assets.push({
          unit,
          name: label.text,
          ticker: i.ticker && !label.suspicious ? text(i.ticker, 12) : null,
          decimals,
          quantity: String(total[unit]),
          text: formatQuantity(total[unit], decimals),
          isNft: Boolean(i.isNft),
          suspicious: label.suspicious,
          policyId: unit.slice(0, 56),
          assetName: displayName(unit.slice(56)),
          description: i.description ? text(i.description, 300) : null,
          picture: !image ? { kind: 'none' } : /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(image) && image.length <= 100_000 ? { kind: 'inline', url: image } : { kind: 'remote' },
        });
      }
      return { assets, loadTokenPictures: state.settings.loadTokenPictures === true };
    },

    /**
     * One token's picture, through the ONE gateway the person chose, and only when "Load token pictures" is on.
     * Only IPFS pictures are fetched (the gateway is asked for the content's own address): a picture at somebody's
     * https address is not, since fetching it would tell that server who looks.
     * -> { url: 'data:image/…;base64,…' } | { url: null, reason }
     */
    async tokenPicture({ unit } = {}) {
      const state = await read();
      if (state.settings.loadTokenPictures !== true) return { url: null, reason: 'off' };
      if (typeof unit !== 'string' || !/^[0-9a-f]{56,120}$/.test(unit)) throw fail('INVALID', 'That is not a token.');
      let image;
      try {
        image = (await within(provider(state).assets([unit])))?.[unit]?.image;
      } catch {
        return { url: null, reason: 'network' };
      }
      const cid = /^https:\/\/ipfs\.io\/ipfs\/([A-Za-z0-9]+(?:\/[A-Za-z0-9._~%-]+)*)$/.exec(String(image ?? ''))?.[1];
      if (!cid) return { url: null, reason: image ? 'not-ipfs' : 'none' };
      const gateway = String(state.settings.ipfsGateway).replace(/\/+$/, '');
      try {
        const res = await within(ctx.fetch(`${gateway}/ipfs/${cid}`, { method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', cache: 'force-cache' }));
        const type = String(res.headers?.get?.('content-type') ?? '').split(';')[0].trim().toLowerCase();
        if (!res.ok || !PICTURE_TYPES.includes(type)) return { url: null, reason: 'not-a-picture' };
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length === 0 || bytes.length > PICTURE_MAX_BYTES) return { url: null, reason: 'too-large' };
        let binary = '';
        for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
        return { url: `data:${type};base64,${globalThis.btoa(binary)}` };
      } catch {
        return { url: null, reason: 'network' };
      }
    },

    // ===== paying =====

    /** What the wallet knows about an address before it is paid (see assessRecipient). */
    async checkRecipient({ address, walletId } = {}) {
      const state = await read();
      const wallet = walletId ? walletOf(state, walletId) : activeOf(state);
      return assessRecipient(state, wallet, address);
    },

    /**
     * Put a payment together. Nothing is signed or sent: the answer is what the screen shows before the yes.
     *   recipients  [{ address, lovelace?, assets?: [{ unit, quantity }] }]  one or many; ADA and tokens together
     *   sendAll     everything in the account (or in `coins`) to the one recipient
     *   coins       refs picked by hand; left out, the wallet picks, out of one cluster of addresses when it can
     * -> { draftId, kind: 'send', view, txHash, fee, inputs, change, minAdaAdded, links, recipients: [assessRecipient…], canSign, watchOnly, expiresAt }
     */
    async quoteSend({ walletId, account, recipients, sendAll = false, coins } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      if (t.wallet.kind === 'stake') throw fail('WATCH_ONLY', 'A watched stake address cannot pay: the wallet does not know its keys or its account.');
      const list = Array.isArray(recipients) ? recipients : [];
      const assessed = [];
      for (const r of list) assessed.push(await assessRecipient(state, t.wallet, r?.address));
      const bad = assessed.findIndex((r) => !r.valid);
      if (bad >= 0) throw fail('INVALID', list.length > 1 ? `Recipient ${bad + 1}: ${assessed[bad].reason}` : assessed[bad].reason);
      const [utxos, params, { ttl }, change] = [await coinsOf(state, t.wallet, t.account, t.key), await paramsOf(state), await validity(state), await changePlan(state, t.wallet, t.account, t.key)];
      const built = buildPayment({ utxos, recipients: list, changeAddress: change.pick, params, ttl, networkId: networkOf(state).id, frozen: state.data.frozen, coins: Array.isArray(coins) ? coins : null, sendAll: sendAll === true });
      const warnings = [...new Set(assessed.flatMap((r) => r.warnings))];
      const notes = BigInt(built.minAdaAdded) > 0n ? [`${formatQuantity(built.minAdaAdded, 6)} ADA was added: every payment that carries tokens must carry at least that much ADA with them.`] : [];
      return draftFrom(state, t.wallet, t.account, t.key, built, { kind: 'send', action: 'Send', recipients: assessed, extraWarnings: warnings, extraNotes: notes, changeRecord: built.change.length ? change.record(built.coins) : null });
    },

    /**
     * A staking change: 'delegate' { poolId }, 'withdraw', 'stop', or 'vote' { drep: 'abstain' | 'noConfidence' | 'drep1…' }.
     * -> as quoteSend, with kind 'stake', and `governance` when the account's vote is set too.
     */
    async quoteStake({ walletId, account, action, poolId, drep } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      if (t.wallet.kind !== 'hd') throw fail('REFUSED', 'Staking is for a wallet with accounts (a recovery phrase or an account key).');
      const record = accountRecord(t.wallet, t.account);
      const a = await addressesOf(state, t.wallet, t.account);
      let info;
      try {
        info = await within(provider(state).account(a.reward));
      } catch {
        throw fail('NETWORK', 'The wallet could not reach the network.');
      }
      const [utxos, params, { ttl }, change] = [await coinsOf(state, t.wallet, t.account, t.key), await paramsOf(state), await validity(state), await changePlan(state, t.wallet, t.account, t.key)];
      const built = buildStaking({ utxos, changeAddress: change.pick, params, ttl, frozen: state.data.frozen, account: { stakeKeyHashHex: record.stakeKeyHashHex, stakeAddress: a.reward, registered: info.registered, rewards: info.rewards, poolId: info.poolId, drep: info.drep, deposit: info.deposit }, action, poolId, drep });
      const notes = built.governance === 'abstain' && action !== 'vote' ? ['The network pays out rewards only to an account that has said how its vote is cast. This also sets yours to abstain; you can change it any time.'] : [];
      const out = await draftFrom(state, t.wallet, t.account, t.key, built, { kind: 'stake', action: { delegate: 'Stake', withdraw: 'Collect', stop: 'Stop staking', vote: 'Set my vote' }[action], extraNotes: notes, changeRecord: built.change.length ? change.record(built.coins) : null });
      return { ...out, action, governance: built.governance };
    },

    /**
     * Tidy up: small coins (or the ones picked) into one coin at a new address of the account.
     * -> as quoteSend, with kind 'sweep'. `links` is never empty when coins of different clusters are merged: show it.
     */
    async quoteSweep({ walletId, account, coins, maxAda = 5 } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      if (t.wallet.kind === 'stake') throw fail('WATCH_ONLY', 'A watched stake address cannot pay.');
      const [utxos, params, { ttl }, change] = [await coinsOf(state, t.wallet, t.account, t.key), await paramsOf(state), await validity(state), await changePlan(state, t.wallet, t.account, t.key)];
      const built = buildSweep({ utxos, toAddress: change.pick, params, ttl, frozen: state.data.frozen, coins: Array.isArray(coins) ? coins : null, maxLovelace: BigInt(Math.max(1, Math.min(Number(maxAda) || 5, 1_000_000))) * 1_000_000n });
      const warnings = built.merged ? ['Tidying up puts these coins into one. Anyone can then see that their addresses belong to one wallet.'] : [];
      return draftFrom(state, t.wallet, t.account, t.key, built, { kind: 'sweep', action: 'Tidy up', extraWarnings: warnings, changeRecord: change.record(built.coins) });
    },

    /**
     * The yes to a draft: sign it and send it. On mainnet this is refused unless the build turned sending on.
     * -> { txHash }
     */
    async confirmDraft({ draftId } = {}) {
      const draft = draftOf(draftId);
      const now = await read();
      if (now.network !== draft.network) throw fail('REFUSED', 'The network changed. Start again.');
      if (draft.imported) throw fail('REFUSED', 'This transaction was brought in to be signed for another computer: it is not sent from here.');
      const wallet = walletOf(now, draft.walletId);
      if (wallet.watch) throw fail('WATCH_ONLY', 'This wallet is watch-only. Sign this on the computer that holds its keys.');
      let witnesses;
      try {
        witnesses = await signPrepared(now, draft.walletId, draft.ready, {});
      } catch (error) {
        throw fail(error?.code && typeof error.code === 'string' ? error.code : 'REFUSED', sentence(error?.info ?? error?.message ?? 'this could not be signed'));
      }
      const signed = addVkeyWitnesses(hexToBytes(draft.txHex), witnesses.map(([vkey, signature]) => ({ vkey: toHex(vkey), signature: toHex(signature) })));
      if (!signed.ok) throw fail('INVALID', 'The signed transaction could not be put together.');
      return submitSigned(now, draft, bytesToHex(signed.value));
    },

    /** Drop a draft. */
    async discardDraft({ draftId } = {}) {
      drafts.delete(String(draftId ?? ''));
      return {};
    },

    // ===== signing on another computer =====

    /**
     * A draft, to be carried to the computer that holds the keys: the unsigned transaction as hex and as frames
     * (lib/airgap.js) to show as QR codes one after another or to save as a file.
     * -> { txHex, frames: ['cardafin:tx:1/3:…', …], txHash }
     */
    async exportDraft({ draftId } = {}) {
      const draft = draftOf(draftId);
      const txHex = draft.witnesses.length ? withWitnesses(draft) : draft.txHex;
      return { txHex, frames: toFrames('tx', fromHex(txHex)), txHash: draft.ready.shape.hash };
    },

    /**
     * On the computer that holds the keys: read a transaction that was carried over (frames or hex; a camera gives
     * frames one at a time, so call again with all read so far).
     * -> { done: false, have, parts }                 more frames to come
     * -> { done: true, draftId, kind: 'imported', view, txHash, canSign }   what it does, before anything is signed
     */
    async importTransaction({ text: carried, frames, walletId } = {}) {
      let read_;
      try {
        read_ = parseCarried(frames ?? carried);
      } catch (error) {
        throw fail('INVALID', sentence(error.message));
      }
      if (!read_.done) return { done: false, have: read_.have, parts: read_.parts };
      if (read_.kind === 'sig') throw fail('INVALID', 'That is a signature, not a transaction. Bring it in where the payment was made.');
      const state = await read();
      const wallet = walletId ? walletOf(state, walletId) : activeOf(state);
      if (!wallet) throw fail('NOT_FOUND', 'There is no wallet in use.');
      if (read_.bytes.length > 64 * 1024) throw fail('INVALID', 'That transaction is too long.');
      const txHex = toHex(read_.bytes);
      let ready;
      try {
        ready = await prepareSign(state, wallet, txHex, true, { own: true });
      } catch (error) {
        throw fail('REFUSED', sentence(error?.info ?? error?.message ?? 'this wallet cannot sign that'));
      }
      const account = wallet.kind === 'hd' ? ready.where.find((w) => Number.isInteger(w.account))?.account ?? wallet.activeAccount : null;
      const view = explain({ kind: 'signTx', imported: true, origin: '', wallet: { id: wallet.id, name: wallet.name }, account: { index: account }, mainnet: onMainnet(state), facts: ready.facts }, clock());
      view.lead = 'This transaction was brought in from another computer. Check what it does before you sign: nobody has vouched for it.';
      if (ready.facts.inputs?.unknown > 0) view.notes = [...view.notes, 'This computer could not look up the coins it spends (it may be offline), so it shows where the money goes, not what leaves you in all.'];
      const draftId = keepDraft({ kind: 'imported', imported: true, walletId: wallet.id, account, txHex, ready, witnesses: [], network: state.network });
      return { done: true, draftId, kind: 'imported', view, txHash: ready.shape.hash, canSign: !wallet.watch && !view.blocked };
    },

    /**
     * Sign a transaction that was brought in. Nothing is sent: the answer is the signature, to carry back.
     * -> { witnessHex, frames: ['cardafin:sig:1/1:…'], txHash, keys }
     */
    async signImported({ draftId } = {}) {
      const draft = draftOf(draftId);
      if (!draft.imported) throw fail('INVALID', 'That is not a transaction that was brought in.');
      const now = await read();
      let witnesses;
      try {
        witnesses = await signPrepared(now, draft.walletId, draft.ready, {});
      } catch (error) {
        throw fail(error?.code && typeof error.code === 'string' ? error.code : 'REFUSED', sentence(error?.info ?? error?.message ?? 'this could not be signed'));
      }
      const set = encodeWitnessSet(witnesses.map(([vkey, signature]) => ({ vkey: toHex(vkey), signature: toHex(signature) })));
      drafts.delete(draft.id);
      return { witnessHex: bytesToHex(set), frames: toFrames('sig', set), txHash: draft.ready.shape.hash, keys: witnesses.length };
    },

    /**
     * Back where the payment was made: add the signature that was carried back. Each signature is checked against
     * the transaction before it is taken; one that does not fit is refused.
     * -> { done: false, have, parts } | { done: true, added, missing, complete }
     */
    async importSignature({ draftId, text: carried, frames } = {}) {
      const draft = draftOf(draftId);
      let read_;
      try {
        read_ = parseCarried(frames ?? carried);
      } catch (error) {
        throw fail('INVALID', sentence(error.message));
      }
      if (!read_.done) return { done: false, have: read_.have, parts: read_.parts };
      const found = witnessesFrom(read_.bytes);
      if (!found.ok || found.value.length === 0) throw fail('INVALID', 'That holds no signature.');
      const bodyHash = fromHex(draft.ready.shape.hash);
      const needed = new Set(neededKeys(draft));
      let added = 0;
      for (const w of found.value) {
        const hash = keyHashOf(w.vkey);
        if (!needed.has(hash)) throw fail('INVALID', 'That signature is from a key this payment does not need. It was not added.');
        if (!(await verifyEd25519(fromHex(w.vkey), bodyHash, fromHex(w.signature)))) throw fail('INVALID', 'That signature is not a signature of this payment. It was not added.');
        if (!draft.witnesses.some((x) => x.vkey === w.vkey)) {
          draft.witnesses.push({ vkey: w.vkey, signature: w.signature });
          added += 1;
        }
      }
      const have = new Set(draft.witnesses.map((w) => keyHashOf(w.vkey)));
      const missing = [...needed].filter((h) => !have.has(h)).length;
      return { done: true, added, missing, complete: missing === 0 };
    },

    /** Send a draft whose signatures were all brought back. -> { txHash } */
    async submitDraft({ draftId } = {}) {
      const draft = draftOf(draftId);
      const now = await read();
      if (now.network !== draft.network) throw fail('REFUSED', 'The network changed. Start again.');
      const have = new Set(draft.witnesses.map((w) => keyHashOf(w.vkey)));
      if (neededKeys(draft).some((h) => !have.has(h))) throw fail('INVALID', 'A signature is still missing.');
      return submitSigned(now, draft, withWitnesses(draft));
    },

    // ===== staking =====

    /** -> { stakeAddress, registered, poolId, rewards, drep, deposit, known } for the account. */
    async stakingInfo({ walletId, account } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const a = await addressesOf(state, t.wallet, t.account);
      try {
        const info = await within(provider(state).account(a.reward));
        return { stakeAddress: a.reward, registered: Boolean(info.registered), poolId: info.poolId ?? null, rewards: String(info.rewards ?? 0n), drep: info.drep ?? null, deposit: String(info.deposit ?? 0n), known: true };
      } catch {
        return { stakeAddress: a.reward, registered: false, poolId: null, rewards: '0', drep: null, deposit: '0', known: false };
      }
    },

    /** Stake pools from the chosen provider: -> { pools: [{ id, ticker, name, saturation, margin, fixedCost, pledge, liveStake, delegators, retiringEpoch }] } */
    async pools({ query } = {}) {
      const state = await read();
      const p = provider(state);
      if (typeof p.pools !== 'function') return { pools: [] };
      try {
        return { pools: (await within(p.pools({ query: String(query ?? '').slice(0, 80) }))).slice(0, 50).map((pool) => ({ ...pool, name: text(pool.name, 60), ticker: pool.ticker ? text(pool.ticker, 8) : null })) };
      } catch {
        throw fail('NETWORK', 'The wallet could not reach the network.');
      }
    },

    // ===== history =====

    /**
     * What happened in the account, newest first, from the chosen provider.
     * -> { rows: [{ hash, at, block, kind, lovelace, fee, feePaid, tokens, counterparties, labels, certs, withdrawn }], more: before | null }
     */
    async history({ walletId, account, before, limit = 20 } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const { rows } = await historyOf(state, t, { before, limit });
      const n = Math.max(1, Math.min(Number(limit) || 20, 100));
      return { rows, more: rows.length >= n ? rows[rows.length - 1].at : null };
    },

    /** The same as a CSV file's text, made here. -> { filename, csv, rows } */
    async historyCsv({ walletId, account, limit = 100 } = {}) {
      const state = await read();
      const t = target(state, { walletId, account });
      const { rows } = await historyOf(state, t, { limit: Math.min(Number(limit) || 100, 100) });
      const names = new Map(state.data.book.map((b) => [b.address, b.name]));
      const csv = historyCsv(rows, { labelOf: (address) => names.get(address) ?? state.data.labels.addresses[address] ?? '' });
      return { filename: `cardafin-${text(t.wallet.name, 30).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'wallet'}-${new Date(clock()).toISOString().slice(0, 10)}.csv`, csv, rows: rows.length };
    },

    // ===== the address book =====

    /** -> { contacts: [{ id, name, address, note, verified, at, paid: { count, last } | null }] } */
    async contacts() {
      const state = await read();
      return { contacts: state.data.book.map((b) => ({ ...b, paid: state.data.paidTo[b.address] ?? null })) };
    },

    /** Add a contact, or change one (`id`). A changed address is unchecked again. -> { contact } */
    async saveContact({ id, name, address, note } = {}) {
      const state = await read();
      const bech32 = checkPayAddress(address, networkOf(state).id);
      const clean = text(name, 40);
      if (!clean) throw fail('INVALID', 'A contact needs a name.');
      let contact;
      await store.update((s) => {
        const twin = s.data.book.find((b) => b.address === bech32 && b.id !== id);
        if (twin) throw fail('INVALID', `That address is already in your address book, as “${twin.name}”.`);
        const at = s.data.book.findIndex((b) => b.id === id);
        if (id !== undefined && id !== null && at < 0) throw fail('NOT_FOUND', 'There is no such contact.');
        if (at < 0 && s.data.book.length >= BOOK_MAX) throw fail('INVALID', `The address book holds ${BOOK_MAX} contacts.`);
        const before = at >= 0 ? s.data.book[at] : null;
        contact = { id: before?.id ?? `c-${toHex(globalThis.crypto.getRandomValues(new Uint8Array(6)))}`, name: clean, address: bech32, note: text(note, 200) || null, verified: before?.address === bech32 ? before.verified === true : false, at: before?.at ?? clock() };
        if (at >= 0) s.data.book[at] = contact;
        else s.data.book.push(contact);
      });
      return { contact };
    },

    /** Mark a contact's address as checked with its owner by another way (in person, a call), or not. -> { contact } */
    async verifyContact({ id, verified = true } = {}) {
      let contact;
      await store.update((s) => {
        contact = s.data.book.find((b) => b.id === id);
        if (!contact) throw fail('NOT_FOUND', 'There is no such contact.');
        contact.verified = verified === true;
      });
      return { contact };
    },

    async removeContact({ id } = {}) {
      await store.update((s) => {
        s.data.book = s.data.book.filter((b) => b.id !== id);
      });
      return {};
    },

    // ===== sites =====

    /**
     * Change what a site may do: `level` ('addresses' | 'balance' | 'sign'), which `account` it sees, or its daily
     * limit (`dailyAda`: a number of ADA, or null for none). The site never signs without asking, whatever is set here.
     */
    async setSiteAccess({ origin, walletId, level, account, dailyAda } = {}) {
      const o = permissions.normaliseOrigin(origin);
      if (!o) throw fail('INVALID', 'That is not a site.');
      const state = await store.update((s) => {
        const wallet = walletOf(s, walletId ?? s.activeWalletId);
        const change = {};
        if (level !== undefined) {
          if (!permissions.LEVELS.includes(level)) throw fail('INVALID', 'Choose one of the three kinds of access.');
          change.level = level;
        }
        if (account !== undefined) {
          if (wallet.kind !== 'hd' || !wallet.accounts.some((a) => a.index === account)) throw fail('NOT_FOUND', `There is no account ${account}.`);
          change.account = account;
        }
        if (dailyAda !== undefined) {
          if (dailyAda === null || dailyAda === '') change.dailyLovelace = null;
          else {
            const n = Number(dailyAda);
            if (!Number.isFinite(n) || n <= 0 || n > 45_000_000_000) throw fail('INVALID', 'A daily limit is a number of ADA above zero.');
            change.dailyLovelace = BigInt(Math.round(n * 1_000_000));
          }
        }
        if (!permissions.change(s, o, wallet.id, change)) throw fail('NOT_FOUND', 'That site is not connected to this wallet.');
      });
      // What the site had waiting was asked under the old rules.
      ctx.approvals.rejectOrigin(o, 'the site\'s access was changed');
      return viewOf(state);
    },

    // ===== where chain data comes from =====

    /**
     * For each network: who is asked, and so who learns which addresses this wallet looks at.
     * -> { network, current: { kind, host, url, learns }, networks: [{ id, name, kind, host, choices }] }
     */
    async providerInfo() {
      const state = await read();
      const describe = (network) => {
        const choice = state.data.providers[network];
        const url = providerBase({ network, devServer: state.settings.devServer, localNode: state.settings.localNode, choice });
        const kind = network === 'dev' ? 'dev' : network === 'local' ? 'local' : choice?.kind ?? 'koios';
        const yours = kind === 'local' || kind === 'dev' || kind === 'custom';
        return {
          id: network,
          name: NETWORKS[network].name,
          kind,
          host: hostOf(url),
          url,
          hasKey: Boolean(choice?.projectId),
          chosen: PUBLIC_NETWORKS.includes(network) ? Boolean(choice) : true,
          learns: yours
            ? `Only ${hostOf(url)} is asked. If that is your own server, nobody else learns which addresses are yours.`
            : `${hostOf(url)} is asked about your addresses, so it can tell they belong to one wallet and see where you connect from. What is on the chain is public either way.`,
          choices: PUBLIC_NETWORKS.includes(network) ? PROVIDER_KINDS : [],
        };
      };
      return { network: state.network, current: describe(state.network), networks: Object.keys(NETWORKS).map(describe) };
    },

    /**
     * Choose who a public network is read through: { network, kind: 'koios' } | { kind: 'blockfrost', projectId } |
     * { kind: 'custom', url, projectId? }. -> providerInfo, plus `permission`: the host the screen should ask Chrome for
     * (chrome.permissions.request, from the click that saved this).
     */
    async setProvider({ network, kind, url, projectId } = {}) {
      if (!PUBLIC_NETWORKS.includes(network)) throw fail('INVALID', 'Dev and Local are set by their own address in Settings.');
      let choice;
      try {
        choice = checkChoice({ kind, url, projectId });
      } catch (error) {
        throw fail('INVALID', error.message);
      }
      const state = await store.update((s) => {
        s.data.providers[network] = choice;
      });
      chainCache.clear();
      const base = providerBase({ network, devServer: state.settings.devServer, localNode: state.settings.localNode, choice });
      return { ...(await methods.providerInfo()), permission: `${new URL(base).origin}/*` };
    },

    // ===== watch-only =====

    /** What watchWallet would make of a text, without adding anything. -> { label } */
    async identifyWatch({ text: pasted } = {}) {
      return { label: (await watchFrom(pasted)).label };
    },

    /** Watch a wallet from its account public key (acct_xvk1…) or stake address: read everything, sign nothing. */
    async watchWallet({ text: pasted, name } = {}) {
      const { record } = await watchFrom(pasted, { name: text(name, 40) || 'Watched wallet' });
      const state = await store.update((s) => {
        if (!s.vault) throw fail('PASSWORD_REQUIRED', 'Set a password first. Even what a wallet only watches is kept encrypted under it.');
        const prints = new Set(fingerprintsOf(record));
        const twin = s.wallets.find((w) => w.id === record.id || fingerprintsOf(w).some((p) => prints.has(p)));
        if (twin) throw fail('INVALID', `This wallet is already here, as “${twin.name}”.`);
        s.wallets.push(record);
        s.activeWalletId = record.id;
      });
      return { walletId: record.id, state: await viewOf(state) };
    },

    // ===== backup =====

    /**
     * Everything needed to bring the wallet back on another computer — the wallets and their keys, labels, the
     * address book, frozen coins, addresses handed out, provider choices, settings — as ONE encrypted text. The
     * wallet's password is asked again, and the backup gets a password of its own (it may be the same one).
     * There is no other kind of export: nothing leaves in clear.
     * -> { filename, file }
     */
    async exportBackup({ password, backupPassword } = {}) {
      const raw = await passwordRaw(password);
      const state = await read();
      const wallets = [];
      for (const w of state.wallets) {
        if (w.builtin) continue; // the test wallets are public: adding them again is one press
        if (w.secret && Object.hasOwn(w.secret, 'plain')) throw fail('PASSWORD_REQUIRED', 'A wallet here still has its key stored without a password. Unlock once to encrypt it, then back up.');
        const { secret: _secret, ...record } = w;
        wallets.push({ record, payload: w.secret ? await open(raw, state.vault, w.id, w.secret) : null });
      }
      const { providers, ...data } = state.data;
      // A provider key is a secret of its own: it goes along, inside the encryption.
      const file = await sealBackup(backupPassword ?? password, { made: clock(), version: ctx.version, wallets, data: { ...data, providers }, settings: state.settings, network: state.network }, { iterations: await ctx.targetIterations() });
      return { filename: `cardafin-wallet-backup-${new Date(clock()).toISOString().slice(0, 10)}.json`, file };
    },

    /** Is this text a backup, before any password is asked? -> { version, iterations } (works while locked) */
    async backupInfo({ file } = {}) {
      const header = readBackupHeader(file);
      return { version: header.v, iterations: header.kdf.iterations };
    },

    /**
     * Bring a backup back. Wallets already here are left as they are; the rest are added. Labels, the address book
     * and the other notes are merged (what is here wins). With no password set yet, `password` sets it.
     * -> { added, skipped, state }
     */
    async importBackup({ file, backupPassword, password } = {}) {
      const before = await read();
      let fresh = null;
      const content = await openBackup(backupPassword, file, { minIterations: ctx.minIterations });
      if (!content || !Array.isArray(content.wallets)) throw fail('INVALID', 'That backup holds nothing this wallet can read.');
      if (!before.vault && (typeof password !== 'string' || password === '')) throw fail('PASSWORD_REQUIRED', 'Set a password first. A wallet\'s keys are kept only encrypted under it.');
      let added = 0;
      let skipped = 0;
      const state = await store.update(async (s) => {
        if (!s.vault) {
          const sealed = await reseal([], null, null, password, { iterations: await ctx.targetIterations() });
          s.vault = sealed.vault;
          fresh = sealed.raw;
          store.rekey(s, fresh);
        }
        const raw = fresh ?? await ctx.sessionRaw(s);
        if (!raw) throw fail('LOCKED', 'The wallet is locked.');
        for (const entry of content.wallets) {
          // A backup is somebody's file until it has been checked: each wallet's public record is made again here from
          // its key (never taken on the file's word), so what the wallet shows is what the key it holds can sign for.
          const record = await recordFromBackup(entry);
          if (!record) continue;
          const prints = new Set(fingerprintsOf(record));
          if (s.wallets.some((w) => w.id === record.id || fingerprintsOf(w).some((p) => prints.has(p)))) {
            skipped += 1;
            continue;
          }
          s.wallets.push(entry.payload ? { ...record, secret: await seal(raw, s.vault, record.id, entry.payload) } : record);
          added += 1;
        }
        const theirs = fillData(content.data);
        const book = new Set(s.data.book.map((b) => b.address));
        for (const b of theirs.book) if (b && typeof b.address === 'string' && !book.has(b.address) && s.data.book.length < BOOK_MAX) s.data.book.push({ id: String(b.id ?? `c-${s.data.book.length}`), name: text(b.name, 40), address: b.address, note: b.note ? text(b.note, 200) : null, verified: b.verified === true, at: Number(b.at) || clock() });
        s.data.labels.coins = { ...theirs.labels.coins, ...s.data.labels.coins };
        s.data.labels.addresses = { ...theirs.labels.addresses, ...s.data.labels.addresses };
        s.data.frozen = [...new Set([...s.data.frozen, ...theirs.frozen.filter((f) => typeof f === 'string')])];
        s.data.paidTo = { ...theirs.paidTo, ...s.data.paidTo };
        s.data.providers = { ...theirs.providers, ...s.data.providers };
        for (const [key, slot] of Object.entries(theirs.receive)) {
          const mine = (s.data.receive[key] ??= { issued: [] });
          for (const i of slot?.issued ?? []) if (Number.isInteger(i?.index) && !mine.issued.some((m) => (m.role ?? 0) === (i.role ?? 0) && m.index === i.index)) mine.issued.push(i);
        }
        if (!s.activeWalletId) s.activeWalletId = s.wallets.find((w) => !unusable(s, w))?.id ?? null;
      });
      if (fresh) await ctx.markUnlocked(state, fresh);
      return { added, skipped, state: await viewOf(await read()) };
    },
  };

  // --- helpers that need the methods' closures ----------------------------------------------------

  /**
   * One wallet out of a backup, as a record this wallet stands behind — or null when it does not hold together.
   * With a key: every account's public record is derived again from the key. Without one: a watch-only wallet, whose
   * public key or stake address is all there is to take. Names are cleaned; nothing else in the file is carried.
   */
  async function recordFromBackup(entry) {
    const given = entry?.record;
    if (!given || typeof given.id !== 'string' || !/^[a-z0-9-]{1,64}$/.test(given.id) || !['hd', 'key', 'stake'].includes(given.kind)) return null;
    const base = { id: given.id, name: text(given.name, 40) || 'Restored wallet', kind: given.kind, source: ['phrase', 'root', 'account', 'key', 'watch'].includes(given.source) ? given.source : 'watch', ...(given.testOnly === true ? { testOnly: true } : {}) };
    try {
      if (!entry.payload) {
        if (given.kind === 'stake') return /^[0-9a-f]{56}$/.test(String(given.stakeKeyHashHex)) ? { ...base, source: 'watch', watch: true, stakeKeyHashHex: given.stakeKeyHashHex, ...(given.script === true ? { script: true } : {}) } : null;
        if (given.kind !== 'hd' || !given.watch) return null;
        const { record } = await watchFrom(String(given.accounts?.[0]?.xpubHex ?? ''), { name: base.name });
        return { ...record, id: base.id };
      }
      if (given.kind === 'key') {
        const probe = { ...base, kind: 'key' };
        const publicKeyHex = toHex(await withKeys(probe, entry.payload, (keys) => keys.publicKey({})));
        return { ...base, source: 'key', keyFormat: text(given.keyFormat, 40), publicKeyHex, keyHashHex: keyHashOf(publicKeyHex) };
      }
      if (given.kind !== 'hd' || !Array.isArray(given.accounts) || given.accounts.length === 0 || given.accounts.length > 100) return null;
      const accounts = [];
      for (const a of given.accounts) accounts.push(await deriveAccount(entry.payload, a.index));
      const active = accounts.some((a) => a.index === given.activeAccount) ? given.activeAccount : accounts[0].index;
      const record = { ...base, accounts, activeAccount: active, ...(entry.payload.passphrase ? { passphrase: true } : {}) };
      if (base.source !== 'account') {
        // The accounts kept past the ones in use: one that is a site's receiving account, or that was paid into, must
        // come back as what it was (derived again from the key, like everything else) — or the money on it would not be
        // counted, and "Add account" could hand a site's receiving account to somebody else.
        const kept = [];
        for (const a of [given.next, ...(Array.isArray(given.more) ? given.more : [])].slice(0, 20)) {
          if (!Number.isInteger(a?.index) || a.index < 0 || a.index > 1000 || accounts.some((x) => x.index === a.index) || kept.some((x) => x.index === a.index)) continue;
          if (typeof a.inbox !== 'string' && a.found !== 'paid' && a.found !== 'used') continue;
          kept.push({ ...(await deriveAccount(entry.payload, a.index)), ...(typeof a.inbox === 'string' ? { inbox: text(a.inbox, 200) } : {}), ...(a.found === 'paid' || a.found === 'used' ? { found: a.found } : {}) });
        }
        kept.sort((a, b) => a.index - b.index);
        let last = Math.max(...accounts.map((a) => a.index), ...kept.map((a) => a.index)) + 1;
        while (accounts.some((a) => a.index === last)) last += 1;
        const spares = [...kept, ...(kept.some((a) => !a.found) ? [] : [await deriveAccount(entry.payload, last)])];
        record.next = spares[0];
        if (spares.length > 1) record.more = spares.slice(1);
      }
      return record;
    } catch {
      return null;
    }
  }

  /** The key hashes whose signatures a draft's transaction needs from this wallet. */
  function neededKeys(draft) {
    const shape = analyseTx(draft.txHex);
    return [...new Set(shape.requiredSigners)];
  }

  function withWitnesses(draft) {
    const signed = addVkeyWitnesses(hexToBytes(draft.txHex), draft.witnesses);
    if (!signed.ok) throw fail('INVALID', 'The signed transaction could not be put together.');
    return bytesToHex(signed.value);
  }

  async function submitSigned(state, draft, signedHex) {
    if (onMainnet(state) && !ctx.mainnetSending) throw fail('MAINNET', ctx.READ_ONLY);
    let txHash;
    try {
      txHash = await provider(state).submit(signedHex);
    } catch (error) {
      throw fail(error?.code === 'INVALID' ? 'REFUSED' : 'NETWORK', error?.code === 'INVALID' ? sentence(String(error.message).slice(0, 300)) : 'The payment could not be sent: the network could not be reached. Nothing was spent.');
    }
    await rememberIssued(draft.key, draft.changeRecord);
    // (Who was paid is written down where the signature is made: `signPrepared`. A payment signed on another computer
    // is written down here, where it is sent.)
    if (draft.witnesses.length > 0 && draft.ready.facts.readable) await store.update((s) => notePaid(s, draft.ready.facts.outputs.filter((o) => !o.yours && !o.contract).map((o) => o.address), clock()));
    drafts.delete(draft.id);
    chainCache.clear();
    await ctx.log({ origin: 'wallet', kind: draft.kind, outcome: 'approved', detail: draft.ready.detail });
    return { txHash };
  }

  async function historyOf(state, t, { before, limit = 20 } = {}) {
    const p = provider(state);
    if (typeof p.txs !== 'function') return { rows: [] };
    const a = await addressesOf(state, t.wallet, t.account);
    if (!a.chain) throw fail('NETWORK', 'The wallet could not reach the network.');
    const priv = await privateAddresses(state, t.wallet, t.account, t.key);
    // The addresses this wallet handed out (to be paid at, or for change) are its own whether or not they hold
    // anything now. A reader that lists only the addresses of a stake key that hold a coin (a local node's indexer)
    // would otherwise lose every transaction at an address that has been emptied since.
    const issued = [];
    if (t.wallet.kind === 'hd') {
      const view = accountView(accountRecord(t.wallet, t.account).xpubHex);
      const networkId = networkOf(state).id;
      for (const i of issuedOf(state, t.key)) if (i.kind !== 'private') issued.push(await view.base(networkId, i.role ?? 0, i.index));
      // Such a reader (`listsFundedOnly`) is asked about the account's addresses one by one, on both chains, until
      // RECEIVE_GAP in a row past the last one known: an address change came back to and was spent from is among them.
      if (p.listsFundedOnly === true) {
        const known = new Set([...a.all, ...issued]);
        for (const role of [ROLE.external, ROLE.internal]) {
          for (let i = 0, gap = 0; gap < RECEIVE_GAP && i < 500; i += 1) {
            const address = await view.base(networkId, role, i);
            gap = known.has(address) ? 0 : gap + 1;
            issued.push(address);
          }
        }
      }
    }
    const own = new Set([...a.all.filter(Boolean), ...issued, ...priv.map((x) => x.address)]);
    let txs;
    try {
      txs = await within(p.txs([...own], { ...(before !== undefined && before !== null ? { before: Number(before) } : {}), limit: Math.max(1, Math.min(Number(limit) || 20, 100)) }));
    } catch {
      throw fail('NETWORK', 'The wallet could not reach the network.');
    }
    const names = new Map(state.data.book.map((b) => [b.address, b.name]));
    const rows = txs.map((tx) => {
      const row = historyRow(tx, own, { stakeAddress: a.reward });
      return { ...row, labels: row.counterparties.map((address) => names.get(address) ?? state.data.labels.addresses[address] ?? null) };
    });
    return { rows };
  }

  return methods;
}
