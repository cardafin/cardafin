// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which websites were let in. state.sites is keyed by origin:
//
//   { '<origin>': { wallets: { '<walletId>': {
//       at,                first let in (ms)
//       used,              last time the site asked for anything (ms): a permission not used for
//                          `settings.siteIdleDays` days has run out
//       networks: ['dev'], the networks the person said yes on
//       account: 0,        the ONE account the site was given (null for a single-key wallet). It does not
//                          follow the account in use in the popup: two sites given two accounts cannot
//                          tell they are the same person, whichever account the person is looking at.
//       level,             'addresses' | 'balance' | 'sign' — what the site may ask for (LEVELS below)
//       keys: false,       the CIP-104 grant: the public keys of every account (so: everything in the wallet)
//       limit,             null, or { dailyLovelace: '<n>' }: the most ADA the site may have signed away in a day
//       spent,             { day: 'YYYY-MM-DD', lovelace: '<n>' } against that limit
//       fresh: true,       the account was made for this site alone
//   } } } }
//
// No level ever signs without asking: 'sign' means the site may ASK for a
// signature, and every one opens a window.

import { normaliseOrigin } from './origins.js';

export { normaliseOrigin };

/**
 * What a site may ask for, least first.
 *   addresses  the account's addresses and the network: enough to be paid, or to show "connected as …"
 *   balance    also what is in them: balance, coins, collateral
 *   sign       also to ask for signatures (each one asks the person) and to send a signed transaction
 */
export const LEVELS = ['addresses', 'balance', 'sign'];
export const DEFAULT_LEVEL = 'sign';
const rank = (level) => Math.max(0, LEVELS.indexOf(LEVELS.includes(level) ? level : DEFAULT_LEVEL));

export const LEVEL_WORDS = {
  addresses: { label: 'Addresses only', hint: 'It can see this account\'s addresses. Not what is in them, and it cannot ask you to sign.' },
  balance: { label: 'Addresses and balance', hint: 'It can also see what is in this account. It cannot ask you to sign.' },
  sign: { label: 'Addresses, balance, and it may ask you to sign', hint: 'Every signature still opens a window and waits for your yes.' },
};

const DAY_MS = 24 * 60 * 60 * 1000;

const grantOf = (state, origin, walletId) => state.sites?.[origin]?.wallets?.[walletId];

/** Has this permission run out for not being used? */
export function expired(state, grant, now) {
  const days = Number(state.settings?.siteIdleDays ?? 0);
  // A permission carried over from a version that did not keep the time has none yet: it is given one when the wallet is next unlocked.
  if (!(days > 0) || now === undefined || grant?.used === undefined || grant?.used === null) return false;
  return now - Number(grant.used) > days * DAY_MS;
}

/** The live permission of a site for a wallet on a network, or undefined. `now` left out: idleness is not looked at. */
export function grantFor(state, origin, walletId, { network = state.network, now } = {}) {
  if (!state.wallets.some((w) => w.id === walletId)) return undefined;
  const grant = grantOf(state, origin, walletId);
  if (!grant?.networks?.includes(network) || expired(state, grant, now)) return undefined;
  return grant;
}

export function isConnected(state, origin, walletId, network = state.network, now = undefined) {
  return Boolean(grantFor(state, origin, walletId, { network, now }));
}

export const hasKeys = (state, origin, walletId, network = state.network, now = undefined) => grantFor(state, origin, walletId, { network, now })?.keys === true;

/** May the site ask for something that needs `level`? */
export const allows = (grant, level) => Boolean(grant) && rank(grant.level) >= rank(level);

/** Let a site in to one account of one wallet on one network. Mutates `state`. */
export function connect(state, origin, walletId, network, { keys = false, account = null, level = DEFAULT_LEVEL, fresh = false, inbox = null } = {}, now = Date.now()) {
  const site = (state.sites[origin] ??= { wallets: {} });
  const prev = site.wallets[walletId];
  site.wallets[walletId] = {
    at: prev?.at ?? now,
    used: now,
    networks: [...new Set([...(prev?.networks ?? []), network])],
    account,
    level: LEVELS.includes(level) ? level : DEFAULT_LEVEL,
    keys: Boolean(prev?.keys) || keys,
    limit: prev?.limit ?? null,
    ...(prev?.spent ? { spent: prev.spent } : {}),
    ...(fresh || prev?.fresh ? { fresh: true } : {}),
    // A receiving account of the site's own (its index): the one public key it was given so that payments to the
    // person can each land on a new address. Not the keys of any other account.
    ...(Number.isInteger(inbox) ? { inbox } : Number.isInteger(prev?.inbox) ? { inbox: prev.inbox } : {}),
  };
  return state;
}

/** The receiving account a site was given for this wallet (its index), or null. */
export const inboxOf = (state, origin, walletId, network = state.network, now = undefined) => {
  const index = grantFor(state, origin, walletId, { network, now })?.inbox;
  return Number.isInteger(index) ? index : null;
};

export function grantKeys(state, origin, walletId) {
  const grant = grantOf(state, origin, walletId);
  if (grant) grant.keys = true;
  return state;
}

/** The site asked for something: its permission lives on. Written at most once an hour (returns whether it changed anything). */
export function touch(state, origin, walletId, now) {
  const grant = grantOf(state, origin, walletId);
  if (!grant || now - Number(grant.used ?? 0) < 60 * 60 * 1000) return false;
  grant.used = now;
  return true;
}

/** Change what a site may do, which account it sees, or its daily limit. Mutates `state`; false when there is no such permission. */
export function change(state, origin, walletId, { level, account, dailyLovelace } = {}) {
  const grant = grantOf(state, origin, walletId);
  if (!grant) return false;
  if (level !== undefined) {
    if (!LEVELS.includes(level)) throw new RangeError('level');
    grant.level = level;
    // Seeing every account's keys is more than "addresses only" or "balance" of one account: it goes when the level is lowered.
    if (level !== 'sign') grant.keys = false;
  }
  if (account !== undefined) grant.account = account;
  if (dailyLovelace !== undefined) grant.limit = dailyLovelace === null ? null : { dailyLovelace: String(BigInt(dailyLovelace)) };
  return true;
}

const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/**
 * The daily limit, against a payment of `lovelace` (a bigint; null when the
 * wallet could not work out what leaves): null when the site has no limit,
 * else { limit, spent, after, over } as strings of lovelace. `over` is true
 * when signing this would pass the limit, or when the amount is not known.
 */
export function limitCheck(grant, lovelace, now) {
  if (!grant?.limit?.dailyLovelace) return null;
  const limit = BigInt(grant.limit.dailyLovelace);
  const spent = grant.spent?.day === dayOf(now) ? BigInt(grant.spent.lovelace ?? 0) : 0n;
  if (lovelace === null || lovelace === undefined) return { limit: String(limit), spent: String(spent), after: null, over: true };
  const after = spent + BigInt(lovelace);
  return { limit: String(limit), spent: String(spent), after: String(after), over: after > limit };
}

/** A signature was given: count what left against the site's day. Mutates `state`. */
export function recordSpend(state, origin, walletId, lovelace, now) {
  const grant = grantOf(state, origin, walletId);
  if (!grant?.limit) return state;
  const day = dayOf(now);
  const spent = grant.spent?.day === day ? BigInt(grant.spent.lovelace ?? 0) : 0n;
  grant.spent = { day, lovelace: String(spent + BigInt(lovelace ?? 0)) };
  return state;
}

/** Forget a site altogether: every wallet, every network. */
export function disconnect(state, origin) {
  delete state.sites[origin];
  return state;
}

/** A wallet was removed: no site keeps anything of it. */
export function forgetWallet(state, walletId) {
  for (const [origin, site] of Object.entries(state.sites)) {
    delete site.wallets[walletId];
    if (Object.keys(site.wallets).length === 0) delete state.sites[origin];
  }
  return state;
}

/** Permissions that have run out are removed (called when the wallet is opened). Returns how many went. */
export function sweepExpired(state, now) {
  let gone = 0;
  for (const [origin, site] of Object.entries(state.sites ?? {})) {
    for (const [walletId, grant] of Object.entries(site.wallets ?? {})) {
      if (grant.used === undefined || grant.used === null) grant.used = now;
      if (expired(state, grant, now)) {
        delete site.wallets[walletId];
        gone += 1;
      }
    }
    if (Object.keys(site.wallets ?? {}).length === 0) delete state.sites[origin];
  }
  return gone;
}

/** "A", "A and B", "A, B and 3 more". */
export function nameList(names) {
  if (names.length <= 2) return names.join(' and ');
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

const SEES = { addresses: 'the addresses of', balance: 'the addresses and balance of', sign: '' };

/**
 * The Websites list, as the popup shows it: every site that was let in, whether
 * it is connected to the wallet in use now, and what it sees, in words.
 * `grants` is the same per wallet, for the screen that changes one.
 */
export function list(state, activeWalletId = state.activeWalletId, now = undefined) {
  const walletOf = (id) => state.wallets.find((w) => w.id === id);
  const nameOf = (id) => walletOf(id)?.name;
  const days = Number(state.settings?.siteIdleDays ?? 0);
  return Object.entries(state.sites ?? {})
    .map(([origin, site]) => {
      const ids = Object.keys(site.wallets ?? {}).filter((id) => nameOf(id) !== undefined && !expired(state, site.wallets[id], now));
      const order = state.wallets.map((w) => w.id);
      ids.sort((a, b) => order.indexOf(a) - order.indexOf(b));
      const withKeys = ids.filter((id) => site.wallets[id].keys);
      const without = ids.filter((id) => !site.wallets[id].keys);
      const one = (id) => {
        const g = site.wallets[id];
        const which = walletOf(id)?.kind === 'hd' && Number.isInteger(g.account) ? `account /${g.account} of ${nameOf(id)}` : nameOf(id);
        return `${SEES[LEVELS.includes(g.level) ? g.level : DEFAULT_LEVEL]} ${which}`.trim();
      };
      const sees = [];
      if (withKeys.length) sees.push(`Sees everything in ${nameList(withKeys.map(nameOf))}`);
      if (without.length) sees.push(`Sees ${nameList(without.map(one))}`);
      return {
        origin,
        connected: isConnected(state, origin, activeWalletId, state.network, now),
        walletIds: ids,
        sees: sees.join('. '),
        at: Math.min(...ids.map((id) => site.wallets[id].at ?? 0)),
        grants: ids.map((id) => {
          const g = site.wallets[id];
          const used = Number(g.used ?? now ?? g.at ?? 0);
          return {
            walletId: id,
            walletName: nameOf(id),
            account: g.account ?? null,
            level: LEVELS.includes(g.level) ? g.level : DEFAULT_LEVEL,
            keys: g.keys === true,
            networks: [...(g.networks ?? [])],
            fresh: g.fresh === true,
            inbox: Number.isInteger(g.inbox) ? g.inbox : null,
            used,
            expiresAt: days > 0 ? used + days * DAY_MS : null,
            dailyLimit: g.limit?.dailyLovelace ?? null,
            spentToday: now !== undefined && g.spent?.day === dayOf(now) ? g.spent.lovelace : '0',
          };
        }),
      };
    })
    .filter((s) => s.walletIds.length > 0)
    .sort((a, b) => a.at - b.at || a.origin.localeCompare(b.origin));
}
