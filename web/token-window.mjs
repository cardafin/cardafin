// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Token window: everything about one coin or token, over whatever page
// you are on. Wallets, the wallet page, Tokens and the Explorer open it:
//
//   import { openToken } from '/token-window.mjs';
//   openToken(app, token)          // a holding: { unit, name, ticker, decimals, kind, image, quantity }
//   openToken(app, unit)           // or just its unit; the rest is asked
//   openToken(app, token, { onGraph(token) {…} })   // what "Put in the graph" does here
//
// And the few things about tokens that every page must agree on: what
// counts as a coin, which ones you starred, the square mark.

import { api } from '/api.mjs';
import { h, fill, qty, short, dateTime, modal, seg, copyButton, pill, skeleton, info, detail } from '/kit.mjs';
import { policyPiece, tellApart } from '/token-names.mjs';

// ---- what you chose, kept in this browser ----------------------------------

const read = (key) => { try { return JSON.parse(localStorage.getItem(`cardafin:${key}`) ?? '{}') ?? {}; } catch { return {}; } };
const write = (key, value) => { try { localStorage.setItem(`cardafin:${key}`, JSON.stringify(value)); } catch { /* private window */ } };
const listeners = new Set();
/** Called when a star or a "show it with your coins" choice changes. Returns a function that stops it. */
export function onTokenChoice(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const changed = () => { for (const fn of listeners) fn(); };

/** A coin by its nature: it has a ticker (it is in the registry) or it can be split. */
export const coinByNature = (t) => Boolean(t?.ticker) || Number(t?.decimals ?? 0) > 0;
/** Shown with your coins? Your own choice if you made one, else its nature. */
export function isCoin(t) {
  const mine = read('with-coins')[t.unit];
  return typeof mine === 'boolean' ? mine : coinByNature(t);
}
export function setWithCoins(unit, yes) { write('with-coins', { ...read('with-coins'), [unit]: Boolean(yes) }); changed(); }

export const isStarred = (unit) => read('stars')[unit] === true;
export function setStarred(unit, yes) {
  const all = read('stars');
  if (yes) all[unit] = true; else delete all[unit];
  write('stars', all);
  changed();
}

/** A token that came unasked stays apart until you say you want it. */
export const isKept = (unit) => read('kept')[unit] === true;
export function setKept(unit, yes) {
  const all = read('kept');
  if (yes) all[unit] = true; else delete all[unit];
  write('kept', all);
  changed();
}

// ---- small parts -------------------------------------------------------------

let styled = false;
function style() {
  if (styled || document.querySelector('link[href="/token-window.css"]')) return;
  styled = true;
  document.head.append(h('link', { rel: 'stylesheet', href: '/token-window.css' }));
}

export const tokenName = (t) => t.ticker ?? t.name ?? short(t.unit, 8, 6);

/**
 * The muted piece that tells `t` apart from another token of `list` listed
 * under the same name (token-names.mjs), or null when its name is alone.
 * `byPolicy`: the list already shows full names, so only the policy piece helps.
 */
export function apartOf(list, t, byPolicy = false) {
  const hint = tellApart(list).get(t.unit);
  if (!hint) return null;
  return h('span.apart.num', { title: `Policy ${t.unit.slice(0, 56)}` }, byPolicy ? policyPiece(t) : hint);
}

/** The square mark: its picture, or the first letters of its name. `size`: 'sm' | 'md' | 'card'. */
export function tokenMark(t, size = 'md') {
  style();
  const el = h(`span.tokmark.${size}`, { 'aria-hidden': 'true' });
  if (t.image && /^(data:image\/|https:\/\/|\/)/.test(t.image)) el.append(h('img', { src: t.image, alt: '' }));
  else {
    const words = String(t.name ?? t.ticker ?? '?').trim().split(/\s+/);
    el.textContent = (words.length > 1 ? words[0].charAt(0) + words[1].charAt(0) : words[0].charAt(0)).toUpperCase();
  }
  return el;
}

/** The outline star; filled when it is one of your favourites. */
export function starButton(unit) {
  style();
  const b = h('button.star', { type: 'button' });
  const paint = () => {
    const on = isStarred(unit);
    b.textContent = on ? '★' : '☆';
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'A favourite. Take the star off' : 'Make it a favourite');
    b.title = on ? 'A favourite' : 'Make it a favourite';
  };
  b.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); setStarred(unit, !isStarred(unit)); paint(); });
  paint();
  return b;
}

const quiet = (promise, fallback = null) => promise.catch(() => fallback);
const accountLabel = (w, a) => `${w.name} /${a.accountIndex ?? '?'}`;

// ---- the window ----------------------------------------------------------------

/**
 * Open the Token window. `token` is a holding or a unit. Resolves with the
 * window ({ el, body, close }) once it is drawn.
 */
export async function openToken(app, tokenOrUnit, { onGraph } = {}) {
  style();
  const unit = typeof tokenOrUnit === 'string' ? tokenOrUnit : tokenOrUnit.unit;
  const given = typeof tokenOrUnit === 'string' ? {} : tokenOrUnit;
  const m = modal({ title: 'Token', body: [h('div.tokwin-wait', skeleton(), skeleton('num'), skeleton())] });
  m.el.classList.add('tokwin');

  // What the network says, what you made, and which of your wallets hold it.
  const holders = (app.wallets?.wallets ?? []).filter((w) => [...(w.portfolio?.tokens ?? []), ...(w.portfolio?.nfts ?? [])].some((t) => t.unit === unit));
  const [chain, mine, views] = await Promise.all([
    quiet(api(`/v1/explorer/asset?id=${encodeURIComponent(unit)}&limit=1`)),
    app.signedIn ? quiet(api('/v1/assets/mine')) : null,
    Promise.all(holders.slice(0, 6).map((w) => quiet(api(`/v1/accounts/wallet?id=${encodeURIComponent(w.id)}`)))),
  ]);
  const made = (mine?.tokens ?? []).find((t) => t.unit === unit) ?? null;
  const t = {
    unit,
    name: chain?.name ?? given.name ?? made?.name ?? short(unit, 8, 6),
    ticker: chain?.ticker ?? given.ticker ?? null,
    decimals: chain?.decimals ?? given.decimals ?? 0,
    kind: chain?.kind && chain.kind !== 'unknown' ? chain.kind : given.kind ?? 'token',
    image: chain?.image ?? given.image ?? null,
    description: chain?.description ?? null,
  };

  // What you have: across everything proven yours, and where.
  const where = [];
  let have = 0n;
  for (const w of views.filter(Boolean)) {
    for (const a of w.stakeAccounts) {
      const held = [...a.portfolio.tokens, ...a.portfolio.nfts].find((x) => x.unit === unit);
      if (!held) continue;
      where.push(accountLabel(w, a));
      have += BigInt(held.quantity);
    }
  }
  if (!where.length && given.quantity !== undefined) have = BigInt(given.quantity);
  const supply = chain ? BigInt(chain.supply) : null;
  const youHave = have === 0n ? 'None' : supply === 1n && have === 1n ? 'The only one' : supply !== null && have === supply ? `All ${qty(have, t.decimals)}` : qty(have, t.decimals);

  const row = (label, value, extra) => (value === null || value === undefined ? null : h('div.tokwin-row', h('span', label, extra ? [' ', extra] : null), h('span', value)));
  const copied = (text, head, tail) => h('span.copy', h('span.mono', { title: text }, short(text, head, tail)), copyButton(text, 'Copy', 'linkbtn'));
  const natural = coinByNature(t);
  const why = natural
    ? (t.ticker && t.decimals ? 'It is in the registry, and it can be split.' : t.ticker ? 'It is in the registry.' : 'It can be split.')
    : 'It cannot be split, and it is not in the registry.';
  const withCoins = seg([{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], isCoin(t) ? 'yes' : 'no', (v) => setWithCoins(unit, v === 'yes'), { label: 'Show it with your coins' });
  // The policy id is what makes a token itself: two tokens can share a name and a ticker, never this.
  // So a piece of it shows plainly when another token you hold reads the same; otherwise only with Show details.
  const all = app.wallets?.portfolio ? [...(app.wallets.portfolio.tokens ?? []), ...(app.wallets.portfolio.nfts ?? [])] : [];
  const clash = Boolean(tellApart(all.some((x) => x.unit === unit) ? all : [...all, t]).get(unit));
  const policy = unit.slice(0, 56);
  const one = !t.decimals && !t.ticker && supply === 1n;

  const canSend = app.signedIn && have > 0n;
  fill(m.body,
    h('div.tokwin-head',
      tokenMark(t, 'md'),
      h('div.stack.tight', h('h3', t.name), t.ticker && t.ticker !== t.name ? h('span.muted.small', t.ticker) : null),
      h('div.tokwin-kind', pill(isCoin(t) ? 'Coin' : 'Token'), starButton(unit))),
    t.description ? h('p.tokwin-about', t.description) : null,
    h('div.pairs.tokwin-rows',
      app.signedIn ? row('You have', h(/^[\d,.]+$/.test(youHave) ? 'b.num' : 'b', youHave)) : null,
      where.length ? row('Held in', where.length > 3 ? `${where.slice(0, 3).join(', ')} and ${where.length - 3} more` : where.join(', ')) : null,
      row('In existence', supply === null ? null : h('span.num', qty(supply, t.decimals))),
      made ? row('Can more be made', made.open ? (made.lockedAfter ? `Yes, by you, until ${dateTime(made.lockedAfter)}` : 'Yes, by you') : made.lockedAfter ? `No, never. Fixed since ${dateTime(made.lockedAfter)}` : 'No, never') : null,
      made && app.profile?.username ? row('Made by', h('a', { href: `/@${app.profile.username}` }, `@${app.profile.username}`)) : null,
      row('Can be split', t.decimals ? `Yes, to ${t.decimals} decimal place${t.decimals === 1 ? '' : 's'}` : 'No'),
      app.signedIn ? row('Show it with your coins', withCoins, info(`${why} Your own choice is kept in this browser.`)) : null,
      clash ? row('Policy', h('span.mono', { title: policy }, policyPiece({ unit })), info('Another token you hold reads the same. The policy id tells them apart.')) : null,
      detail(row('Policy id', copied(policy, 10, 6))),
      chain?.fingerprint ? detail(row('Fingerprint', copied(chain.fingerprint, 12, 6))) : null,
      detail(row('Name on chain, hex', h('span.mono', unit.slice(56) || '(empty)'))),
      detail(row('In the registry', t.ticker ? 'Yes' : 'No')),
      detail(row('Decimals', h('span.num', String(t.decimals))))),
    h('div.modal-foot.tokwin-foot',
      h('a', { href: `/explorer?token=${encodeURIComponent(unit)}` }, 'See it in the explorer'),
      // Only where the page has a graph to put it in (it says so with `onGraph`).
      app.signedIn && onGraph ? h('button.btn', { type: 'button', onclick: () => { m.close(); onGraph({ ...given, ...t }); } }, 'Put in the graph') : null,
      canSend ? h('a.btn.primary', { href: `/send?unit=${encodeURIComponent(unit)}` }, 'Send') : null));
  return m;
}
