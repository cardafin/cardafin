// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What may cross each hop, checked where it lands:
//
//   page -> content/bridge.js -> background -> lib/service.js   a website's calls
//   ui page -> background -> lib/service.js                     the wallet's own pages
//
// A message is data somebody else wrote. Before any of it reaches the
// wallet's rules it is checked here for what it IS — a known method, a
// short list of arguments, each a plain value of bounded size and depth —
// and anything else is refused without being looked at further. What it
// MEANS (is this hex a transaction? is this address ours?) is the service's
// business, and it says so in the right kind of error.
//
// content/bridge.js cannot import this file (a content script is not a
// module), so it carries the same list of methods and the same size limit
// inline; test/messages.test.mjs runs both against one table so they cannot
// drift apart.

/** Every method a page may call, and how many arguments it takes at most. */
export const PAGE_METHODS = Object.freeze({
  isEnabled: 0,
  enable: 1,
  getNetworkId: 0,
  getExtensions: 0,
  getUtxos: 2,
  getCollateral: 1,
  getBalance: 0,
  getUsedAddresses: 1,
  getUnusedAddresses: 0,
  getChangeAddress: 0,
  getRewardAddresses: 0,
  signTx: 3,
  signTxs: 1,
  signData: 2,
  submitTx: 1,
  // CIP-95
  getPubDRepKey: 0,
  getRegisteredPubStakeKeys: 0,
  getUnregisteredPubStakeKeys: 0,
  // experimental (documented in README.md): the account public keys, the account's index, the wallet's name
  getAccountPub: 0,
  getAccountPubs: 0,
  getAccountIndex: 0,
  getWalletName: 0,
});

/** The most a page's whole message may weigh, in characters of JSON: 20 transactions of 64 KB in hex, and room to spare. */
export const MAX_PAGE_MESSAGE_CHARS = 3_000_000;
/** The most a call from the wallet's own pages may weigh (a backup file being brought back is the largest thing). */
export const MAX_UI_MESSAGE_CHARS = 6_000_000;
export const MAX_DEPTH = 6;
export const MAX_KEYS = 64;
export const MAX_ITEMS = 256;

export class BadMessage extends Error {
  constructor(why) {
    super(why);
    this.name = 'BadMessage';
    this.bad = true;
  }
}

/**
 * A plain copy of `value`, or BadMessage: only null, booleans, finite
 * numbers, strings, arrays and plain objects, no deeper than MAX_DEPTH, no
 * object with more than MAX_KEYS keys, no array longer than MAX_ITEMS, and
 * no more than `budget` characters in all. `__proto__`, `constructor` and
 * `prototype` are never keys. `undefined` is kept only as an array item or
 * a missing argument (it becomes null in an array, as JSON would have it).
 */
export function plain(value, budget = { left: MAX_PAGE_MESSAGE_CHARS }, depth = 0) {
  if (value === null || value === undefined) return value === undefined && depth > 0 ? undefined : value;
  const t = typeof value;
  if (t === 'boolean') return value;
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new BadMessage('a number that is not a number');
    return value;
  }
  if (t === 'string') {
    budget.left -= value.length;
    if (budget.left < 0) throw new BadMessage('too large');
    return value;
  }
  if (t !== 'object') throw new BadMessage(`a ${t} cannot be sent`);
  if (depth >= MAX_DEPTH) throw new BadMessage('nested too deep');
  if (Array.isArray(value)) {
    if (value.length > MAX_ITEMS) throw new BadMessage('a list that is too long');
    budget.left -= value.length;
    if (budget.left < 0) throw new BadMessage('too large');
    return value.map((item) => {
      const v = plain(item, budget, depth + 1);
      return v === undefined ? null : v;
    });
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) throw new BadMessage('only plain objects can be sent');
  const keys = Object.keys(value);
  if (keys.length > MAX_KEYS) throw new BadMessage('an object with too many keys');
  const out = {};
  for (const key of keys) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw new BadMessage('a key that is not allowed');
    budget.left -= key.length;
    if (budget.left < 0) throw new BadMessage('too large');
    const v = plain(value[key], budget, depth + 1);
    if (v !== undefined) out[key] = v;
  }
  return out;
}

/** A page's call as it arrived at the background: -> { method, args } (a clean copy), or BadMessage. */
export function checkPageCall(message) {
  if (!message || typeof message !== 'object' || message.type !== 'cip30') throw new BadMessage('not a wallet call');
  const { method } = message;
  if (typeof method !== 'string' || !Object.hasOwn(PAGE_METHODS, method)) throw new BadMessage('unknown method');
  const raw = message.args === undefined ? [] : message.args;
  if (!Array.isArray(raw)) throw new BadMessage('arguments are a list');
  // Trailing arguments that were simply left out (undefined, which arrives as null) do not count.
  let length = raw.length;
  while (length > 0 && (raw[length - 1] === undefined || raw[length - 1] === null)) length -= 1;
  if (length > PAGE_METHODS[method]) throw new BadMessage('too many arguments');
  const args = plain(raw.slice(0, Math.max(length, 0)), { left: MAX_PAGE_MESSAGE_CHARS });
  return { method, args };
}

/** A call from the wallet's own pages: -> { method, params }, or BadMessage. */
export function checkUiCall(message) {
  if (!message || typeof message !== 'object' || message.type !== 'ui') throw new BadMessage('not a wallet call');
  const { method } = message;
  if (typeof method !== 'string' || !/^[a-zA-Z]{1,40}$/.test(method)) throw new BadMessage('unknown method');
  const params = message.params === undefined || message.params === null ? {} : plain(message.params, { left: MAX_UI_MESSAGE_CHARS });
  if (typeof params !== 'object' || Array.isArray(params)) throw new BadMessage('parameters are an object');
  return { method, params };
}

/**
 * Who sent a message, from what Chrome says of the sender (never from the message):
 *   { from: 'ui' }                      one of the wallet's own pages
 *   { from: 'page', origin, tabId }     a content script in the top frame of a web page
 *   null                                 anybody else: refused
 */
export function senderOf(sender, { extensionId, extensionOrigin }) {
  if (!sender || sender.id !== extensionId) return null;
  const fromOwnPage = sender.origin === extensionOrigin || (typeof sender.url === 'string' && sender.url.startsWith(`${extensionOrigin}/`));
  if (fromOwnPage && !(typeof sender.tab?.url === 'string' && /^https?:/i.test(sender.tab.url))) return { from: 'ui' };
  if (fromOwnPage) return null;
  if (!sender.tab || !Number.isInteger(sender.tab.id) || sender.frameId !== 0) return null;
  // A private window never reaches the wallet. The manifest says so ("incognito": "not_allowed") and Chromium and
  // Firefox then never run the wallet there; Safari does not read that key and lets a person switch the wallet on in
  // Private Browsing, so the rule is kept here too, for every browser.
  if (sender.tab.incognito === true) return null;
  let origin;
  try {
    origin = sender.origin ?? new URL(sender.url).origin;
  } catch {
    return null;
  }
  if (typeof origin !== 'string' || !/^https?:\/\//.test(origin)) return null;
  // The tab's own address must be the same origin: a frame cannot speak for the page around it.
  if (typeof sender.tab.url === 'string') {
    try {
      if (new URL(sender.tab.url).origin !== origin) return null;
    } catch {
      return null;
    }
  }
  return { from: 'page', origin, tabId: sender.tab.id };
}
