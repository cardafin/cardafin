// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Talking to whatever Cardano wallet is in this browser (CIP-30): ours, Lace,
// Eternl and the rest. Everything a page needs before it asks a wallet to
// sign lives here, because real wallets differ in ways one wallet never
// shows:
//
//   * names: Lace calls itself "lace", Eternl "eternl"; some wallets appear
//     under two keys of window.cardano (an old name kept for old sites);
//   * enable(): Lace ignores its options; Eternl throws for an extension it
//     does not know, after the person already said yes; so an extension is
//     only asked for when the wallet lists it, and a refusal that is not the
//     person's "no" is tried again plainly;
//   * isEnabled(): Lace answers false on every fresh page until enable() is
//     called again, so "which wallet was let in" is also remembered here;
//   * a no: for about a second after the person declines its connect window,
//     Lace refuses every enable() at once, without asking, on that page and
//     on a reloaded one; then it asks again. So a refusal that comes back at
//     once is asked again after a moment. Eternl asks again every time, and
//     its window gives up after about 30 seconds;
//   * signTx(): Lace refuses `partialSign = false` whenever it cannot find
//     every input in its own view of the chain, so a wallet is always asked
//     to sign what it can, and the server checks nothing is missing. Eternl
//     signs nothing whose inputs its own servers do not know, either way;
//   * errors: CIP-30 says { code, info }; wallets throw Error subclasses
//     carrying those, strings, or nothing useful. walletProblem() reads all.

import { addressFromHex, rewardAddressFromHex } from './bech32.mjs';

/** Names as their makers write them. A wallet not listed is shown under the name it gives. */
const KNOWN_NAMES = {
  'cardafin wallet': 'Cardafin Web Wallet',
  lace: 'Lace',
  eternl: 'Eternl',
  nami: 'Nami',
  typhon: 'Typhon',
  typhoncip30: 'Typhon',
  'typhon wallet': 'Typhon',
  vespr: 'VESPR',
  yoroi: 'Yoroi',
  nufi: 'NuFi',
  begin: 'Begin',
  'begin wallet': 'Begin',
  gerowallet: 'GeroWallet',
  flint: 'Flint',
  'flint wallet': 'Flint',
};

const keys = new WeakMap();

// Anything in window.cardano with an apiVersion and an enable() is a wallet, whoever made it:
// there is no list of wallets a page must be on. One that gives no name goes by its key.
const isProvider = (wallet) => (typeof wallet === 'object' || typeof wallet === 'function') && wallet !== null
  && (typeof wallet.apiVersion === 'string' || typeof wallet.apiVersion === 'number') && typeof wallet.enable === 'function';

/** The name a wallet gives itself, or the key it sits under in window.cardano when it gives none. */
const nameOf = (wallet) => (typeof wallet?.name === 'string' && wallet.name.trim() !== '' ? wallet.name.trim() : String(keys.get(wallet) ?? ''));

/** What to call a wallet, for a person. */
export function walletLabel(wallet) {
  const name = nameOf(wallet);
  const known = KNOWN_NAMES[name.toLowerCase()];
  if (known) return known;
  // A name given all in lower case is a key, not a title.
  return name && name === name.toLowerCase() ? name.charAt(0).toUpperCase() + name.slice(1) : name || 'Wallet';
}

/**
 * The wallet's own picture, if it is one a page may show (a data: image), else null. Most wallets give
 * base64 ("data:image/png;base64,…"); Begin and GeroWallet give the SVG itself, percent-encoded
 * ("data:image/svg+xml,%3Csvg…"). Typhon gives a chrome-extension: address, which a page may not load.
 */
export function walletIcon(wallet) {
  return typeof wallet?.icon === 'string' && /^data:image\/(png|svg\+xml|jpeg|gif|webp)[;,]/i.test(wallet.icon) ? wallet.icon : null;
}

/** Is this our own wallet (the extension, or the test wallet built into the dev console)? */
export const isOurs = (wallet) => /cardafin/i.test(nameOf(wallet));

/** Where the wallet sits in window.cardano ("lace", "eternl", …), once discoverWallets has seen it. */
export const walletKey = (wallet) => keys.get(wallet) ?? nameOf(wallet).toLowerCase();

/**
 * The CIP-30 wallets in this browser, each once, ours first, then by name.
 * A wallet under two keys (the same object, or the same name) is listed once.
 */
export function discoverWallets(cardano) {
  const found = [];
  let entries = [];
  try {
    entries = Object.keys(cardano ?? {});
  } catch {
    return [];
  }
  for (const key of entries) {
    let wallet;
    try {
      wallet = cardano[key];
    } catch {
      continue;
    }
    if (!isProvider(wallet) || found.includes(wallet)) continue;
    const named = typeof wallet.name === 'string' && wallet.name.trim() !== '';
    const name = (named ? wallet.name.trim() : key).toLowerCase();
    const ours = /cardafin/i.test(name);
    // The same wallet again: under the same name, or a copy of itself under another wallet's
    // name (Begin also sits at "nami", NuFi can sit at "eternl", for old sites that only know
    // those), which shows by its enable() being the very same function. The first one stays,
    // unless the later key says it is the CIP-30 one (Typhon's "typhoncip30").
    // Our own wallet is one wallet under any of its names ("cardafin", and the earlier "cardafinweb").
    const at = found.findIndex((w) => w.enable === wallet.enable || nameOf(w).toLowerCase() === name || (ours && isOurs(w)));
    if (at !== -1) {
      if ((/cip30$/i.test(key) && !/cip30$/i.test(walletKey(found[at]))) || (ours && key === 'cardafin' && walletKey(found[at]) !== 'cardafin')) {
        keys.set(wallet, key);
        found[at] = wallet;
      }
      continue;
    }
    if (!keys.has(wallet)) keys.set(wallet, key);
    found.push(wallet);
  }
  const rank = (w) => (isOurs(w) ? 0 : 1);
  return found.sort((a, b) => rank(a) - rank(b) || walletLabel(a).localeCompare(walletLabel(b)));
}

const NETWORK_NAMES = { 0: 'Testnet', 1: 'Mainnet' };

const textOf = (error) => (typeof error === 'string' ? error : String(error?.info ?? error?.message ?? ''));

/** A wallet refusing a site that asked too often, or has too much waiting (the Cardafin Web Wallet's words). */
const ASKED_TOO_OFTEN = /asked the wallet too many times|too many requests are already waiting/i;

/** Did the person say no? APIError Refused (-3), the sign errors' UserDeclined, or words to that effect. */
export function isRefusal(error, kind = 'connect') {
  const code = error?.code;
  if (code === -3) return true;
  if (kind === 'data' && code === 3) return true;
  if (kind === 'tx' && code === 2) return true;
  return /declin|denied|reject|cancel|refus|user closed|closed by user/i.test(textOf(error));
}

/**
 * What went wrong with a wallet, as `{ reason, text }`. `reason` is one of
 * 'declined', 'empty' (no wallet made in it yet), 'locked', 'silent' (its
 * window was not answered in time), 'account' (it changed account),
 * 'unknown'. enableWallet adds 'blocked' (it refuses without asking, after an
 * earlier no on this page) and 'refused' (it refuses without asking, and
 * nobody said no).
 */
export function walletProblem(error, label = 'Your wallet') {
  const said = textOf(error).trim();
  if (error?.code === -4 || /account (has )?changed/i.test(said)) return { reason: 'account', text: `${label} changed account. Try again.` };
  if (/no (cardano )?wallet available|create or restore|no account set|no wallet (found|exists)|onboard/i.test(said)) {
    return { reason: 'empty', text: `${label} has no wallet set up for websites yet. Open ${label}, make or choose a wallet there, then try again.` };
  }
  // A wallet that refused because it is locked and stayed locked (ours says so in these words): that is not a "no".
  if (/stayed locked|wallet is locked/i.test(said)) return { reason: 'locked', text: `Could not connect. ${label} is locked. Unlock it and try again.` };
  // The Cardafin Web Wallet stops answering a site that asked it more than ten times in a minute, for a minute, and
  // says so in these words. Nobody said no: the person waits, and tries again.
  if (ASKED_TOO_OFTEN.test(said)) return { reason: 'often', text: `${label} is not answering this site for a minute, because it was asked too many times. Nothing was shared or sent. Wait a minute, then try again.` };
  if (isRefusal(error)) return { reason: 'declined', text: 'Connection was declined, so nothing was shared.' };
  if (/locked|unlock|password/i.test(said)) return { reason: 'locked', text: `Could not connect. ${label} is locked. Unlock it and try again.` };
  // Eternl gives up after 30 seconds with its window still open; answering there afterwards still counts.
  if (/timed? ?out|did not answer|not respond|connection closed/i.test(said)) return { reason: 'silent', text: `${label} waited for an answer in its window and gave up, so it is not connected. Choose it again, and answer in its window.` };
  const more = said && said.length <= 140 ? ` (${label} said: ${said.replace(/[.\s]+$/, '')}.)` : '';
  return { reason: 'unknown', text: `Could not connect. Unlock your wallet and try again.${more}` };
}

const supports = (wallet, cip) => {
  try {
    return Array.isArray(wallet.supportedExtensions) && wallet.supportedExtensions.some((e) => Number(e?.cip) === cip);
  } catch {
    return false;
  }
};

/** A stake address as a wallet gives it (hex bytes; a few give bech32) → stake1… / stake_test1…, or null. */
export function rewardBech32(given) {
  const text = String(given ?? '').trim();
  if (/^stake(_test)?1[a-z0-9]+$/.test(text)) return text;
  if (!/^[0-9a-fA-F]{58}$/.test(text)) return null;
  // Header e0/e1: a stake key. f0/f1 is a script, which no wallet key signs for.
  return /^[eE]/.test(text) ? rewardAddressFromHex(text.toLowerCase()) : null;
}

/** The stake addresses the wallet signs for now, active account first, as bech32. Never throws. */
export async function rewardAddressesOf(api) {
  try {
    const list = await api.getRewardAddresses();
    return (Array.isArray(list) ? list : []).map(rewardBech32).filter(Boolean);
  } catch {
    return [];
  }
}

/**
 * An address of the account the wallet is on now, as bech32 (addr1… /
 * addr_test1…). The change address is asked first, as every wallet has one;
 * then an address already used; then, for a wallet nobody has paid yet
 * (its used addresses are an empty list), one not yet used. Throws an Error
 * fit for a person if the wallet gives none.
 */
export async function addressOfWallet(api, label = 'Your wallet') {
  const first = (list) => (Array.isArray(list) ? list.find((a) => typeof a === 'string' && a !== '') : undefined);
  const asks = [
    async () => api.getChangeAddress(),
    async () => first(await api.getUsedAddresses()),
    async () => first(await api.getUnusedAddresses()),
  ];
  for (const ask of asks) {
    let given;
    try {
      given = await ask();
    } catch {
      continue;
    }
    const address = typeof given === 'string' ? addressFromHex(given.trim()) : '';
    if (/^addr(_test)?1[a-z0-9]{50,}$/.test(address)) return address;
  }
  throw new Error(`${label} gave no address. Open it, check it has a wallet set up, then try again.`);
}

// --- which wallet was let in, remembered -------------------------------------------------------

const REMEMBER_KEY = 'cardafin:wallets-here';

function readRemembered(storage) {
  try {
    const value = JSON.parse(storage?.getItem(REMEMBER_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

const storageHere = () => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
};

/** Note that this wallet let the site in, and which stake addresses it was on. Public addresses only. */
export function rememberWallet(wallet, rewardAddresses, storage = storageHere()) {
  if (!storage || !rewardAddresses?.length) return;
  try {
    const all = readRemembered(storage);
    all[walletKey(wallet)] = { rewards: rewardAddresses.slice(0, 20) };
    storage.setItem(REMEMBER_KEY, JSON.stringify(all));
  } catch {
    // a private window: nothing is remembered, and everything still works
  }
}

/** The stake addresses this wallet was on when it last let the site in, or []. */
export function rememberedRewards(wallet, storage = storageHere()) {
  const entry = readRemembered(storage)[walletKey(wallet)];
  return Array.isArray(entry?.rewards) ? entry.rewards.filter((r) => typeof r === 'string') : [];
}

export function forgetWallets(storage = storageHere()) {
  try {
    storage?.removeItem(REMEMBER_KEY);
  } catch {
    // nothing to forget
  }
}

/**
 * The wallet to ask, when a page knows which account it is for but not which
 * wallet: one already on that account, one that was on it last time, the one
 * the account was added with (`app`, the name it was added under), or else
 * the first there is (ours first). Never opens a window. `undefined` if the
 * browser has no wallet.
 */
export function chooseWallet({ rewardAddresses = [], app, signers = [], cardano = globalThis.window?.cardano ?? globalThis.cardano, storage } = {}) {
  const wallets = discoverWallets(cardano);
  const has = (list) => rewardAddresses.some((r) => list.includes(r));
  const connected = signers.find((s) => !s.remembered && has(s.rewardAddresses) && wallets.includes(s.wallet));
  if (connected) return connected.wallet;
  const before = wallets.find((w) => has(rememberedRewards(w, storage ?? storageHere())));
  if (before) return before;
  if (app) {
    const named = wallets.find((w) => w.name === app || walletLabel(w) === app);
    if (named) return named;
  }
  return wallets[0];
}

// --- connecting ----------------------------------------------------------------------------------

/** Wallets whose connect window was declined on this page load. */
const saidNo = new WeakSet();
/** A refusal quicker than this was not a person answering a window. */
const NO_WINDOW_MS = 300;
/**
 * How long to wait before asking again a wallet that refused without asking.
 * Lace does that for about a second after a no (2.5.3, measured: refusing in
 * 50 ms up to 914 ms after the no, its window back from 907 to 1369 ms
 * after), on the same page and on a reloaded one alike.
 */
const ASK_AGAIN_MS = 1500;

async function callEnable(wallet, options) {
  // A fresh options object each time: some wallets add to the list they are given.
  const call = () => (options ? wallet.enable({ extensions: options.extensions.map((e) => ({ ...e })) }) : wallet.enable());
  try {
    return await call();
  } catch (error) {
    // AccountChange: the wallet moved to another account since this page last asked. Ask once more.
    if (error?.code === -4) return call();
    throw error;
  }
}

/**
 * Connect and keep the CIP-30 api handle. `connectWallet` below is the
 * display-only version and stays as it was; anything that needs to sign
 * needs the handle, so it comes through here.
 *
 * `accountKeys` asks, in the same connection window, for the account keys
 * too (CIP-104) — of a wallet that says it knows that extension. Any other
 * wallet is asked plainly, and so is one that turns the extension down.
 *
 * A refusal that comes back faster than a person can answer a window is
 * the wallet's own, not the person's: it is asked once more after a moment
 * (`askAgainMs`), which is when Lace opens its window again after a no.
 */
export async function enableWallet(wallet, { accountKeys = false, askAgainMs = ASK_AGAIN_MS } = {}) {
  const label = walletLabel(wallet);
  let started = Date.now();
  const atOnce = () => Date.now() - started < NO_WINDOW_MS;
  const fail = (error) => {
    const problem = walletProblem(error, label);
    if (problem.reason === 'declined') {
      // Asked twice, a moment apart, and refused at once both times: the wallet is not asking the person at all.
      if (atOnce()) {
        // After a no on this page: it will not ask again here.
        if (saidNo.has(wallet)) return Object.assign(new Error(`${label} does not ask again on this page after a no. Reload the page, then connect again.`), { reason: 'blocked' });
        // With no no before it: nobody was asked, so nobody declined. NuFi answers so when it has no wallet set up
        // ({ code: -3, info: "User denied" } within 10 ms, no window; seen with NuFi 37.0.0).
        return Object.assign(new Error(`${label} refused without asking you. Open ${label}, check that it is unlocked and has a wallet set up, then choose it again.`), { reason: 'refused' });
      }
      saidNo.add(wallet);
    }
    return Object.assign(new Error(problem.text), { reason: problem.reason });
  };
  const connect = async () => {
    const extended = accountKeys && supports(wallet, 104);
    try {
      return await callEnable(wallet, extended ? { extensions: [{ cip: 104 }] } : undefined);
    } catch (error) {
      // A window nobody answered (Eternl gives up after 30 seconds) is not the extension being turned down:
      // asking again plainly would only wait on the same window for as long again.
      if (!extended || isRefusal(error) || walletProblem(error, label).reason === 'silent') throw error;
      return callEnable(wallet);
    }
  };
  let api;
  try {
    try {
      api = await connect();
    } catch (error) {
      if (!atOnce() || walletProblem(error, label).reason !== 'declined') throw error;
      await new Promise((resolve) => setTimeout(resolve, askAgainMs));
      started = Date.now();
      api = await connect();
    }
  } catch (error) {
    throw fail(error);
  }
  // CIP-30 says a wallet throws when the person says no. Some answer with nothing instead (GeroWallet: null;
  // Begin: an empty object). That is not a connection, and most likely a no: said as that, not as a fault.
  if (api === null || api === undefined || (typeof api === 'object' && Object.keys(api).length === 0)) {
    saidNo.add(wallet);
    throw Object.assign(new Error(`${label} did not connect, so nothing was shared. If you said no in its window, choose it again when you are ready.`), { reason: 'declined' });
  }
  if (typeof api.getNetworkId !== 'function') {
    throw Object.assign(new Error(`Could not connect. ${label} did not answer the way a Cardano wallet does.`), { reason: 'unknown' });
  }
  let networkId;
  try {
    networkId = Number(await api.getNetworkId());
  } catch (error) {
    throw fail(error);
  }
  saidNo.delete(wallet);
  rememberWallet(wallet, await rewardAddressesOf(api));
  return { name: wallet.name, label, networkId, network: NETWORK_NAMES[networkId] ?? 'Unknown network', api };
}

export async function connectWallet(wallet) {
  const { name, network } = await enableWallet(wallet);
  return { name, network };
}

/**
 * Have a wallet sign a transaction (CIP-30 signTx): the witness set, as hex.
 * The wallet is connected afresh and asked where it is now, every time: no
 * wallet reliably tells a page that its network or account changed. It must
 * be on the right network (`network`, the server's) and, when
 * `rewardAddresses` is given, on one of those accounts; otherwise a wallet
 * on another account would sign nothing useful, or refuse in words nobody
 * can act on. Throws what the wallet threw (`{ code, info }`), or
 * `{ code: 1 }` for the wrong account, or an Error.
 *
 * It is always asked to sign what it can (`partialSign = true`): Lace
 * refuses the strict form when it cannot find every input itself, though it
 * holds every key. Whether every key did sign is checked by the server when
 * the signatures are handed in (reason 'missing-signatures'), before
 * anything goes to the network.
 */
export async function signTxWith(wallet, txHex, { network, rewardAddresses, payee } = {}) {
  const connected = await enableWallet(wallet);
  if (network !== undefined && (network === 'Mainnet') !== (connected.networkId === 1)) {
    throw new Error(`${connected.label} is on ${connected.networkId === 1 ? 'Mainnet' : 'a test network'}, and cardafin here runs on ${network}. Switch the wallet's network, then sign again.`);
  }
  if (rewardAddresses?.length) {
    const now = await rewardAddressesOf(connected.api);
    if (now.length && !rewardAddresses.some((r) => now.includes(r))) {
      throw Object.freeze({ code: 1, info: 'the wallet is on another account and cannot sign for this account' });
    }
  }
  // `payee`: { name: '@ben' } when cardafin knows who is paid. A wallet that can show it (ours) says "cardafin says
  // this is @ben" beside the address; any other wallet is asked as CIP-30 says, and shows the address alone.
  const saying = payee?.name && typeof connected.api.experimental?.signTxSaying === 'function';
  const signed = saying ? await connected.api.experimental.signTxSaying(txHex, true, { payee: { name: String(payee.name) } }) : await connected.api.signTx(txHex, true);
  if (typeof signed !== 'string' || !/^([0-9a-fA-F]{2})+$/.test(signed)) {
    throw new Error(`${connected.label} answered with something that is not a signature. Nothing was sent.`);
  }
  return signed.toLowerCase();
}

/**
 * Why a wallet did not sign a transaction (CIP-30 signTx), for a person.
 * TxSignError: 1 the wallet itself could not or would not sign (it never got
 * as far as asking, or lacks a key), 2 the person said no. The two are kept
 * apart: one is the wallet's doing, the other the person's. Eternl cannot
 * sign what spends coins its own servers do not know (every coin of the dev
 * console's network, and one that arrived a moment ago): said in words.
 */
export function signTxProblem(error, label = 'Your wallet') {
  const code = error?.code;
  const said = textOf(error).trim();
  const more = said && said.length <= 140 ? ` It said: ${said.replace(/[.\s]+$/, '')}.` : '';
  if (code === 2) return 'You said no in the wallet, so nothing was sent.';
  if (ASKED_TOO_OFTEN.test(said)) return `${label} is not answering this site for a minute, because it was asked too many times. Nothing was sent. Wait a minute, then sign again.`;
  if (code === -3) return 'You did not let the wallet connect, so nothing was sent.';
  if (/locked|unlock/i.test(said)) return `${label} is locked. Unlock it, then sign again.`;
  // Eternl looks up every coin a transaction spends on its own servers before it shows anything to sign
  // ("ErrorSignTx.txCborInvalid;Could not resolve transaction input UTxOs: …#0").
  if (/could not resolve transaction input|txCborInvalid/i.test(said)) {
    return `${label} did not sign, so nothing was sent. It could not find the coins this spends: it looks them up on its own servers. `
      + `If they only just arrived, wait a minute and sign again. On a test network that only cardafin runs, ${label} cannot sign.`;
  }
  if (code === 1) return `${label} refused to sign this, so nothing was sent. It did not ask you.${more}`;
  if (isRefusal(error, 'tx')) return 'You said no in the wallet, so nothing was sent.';
  return said ? `${label} could not sign, so nothing was sent.${more}` : `${label} could not sign, so nothing was sent.`;
}
