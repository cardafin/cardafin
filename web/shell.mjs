// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The frame around every page: a dark rail on the left with the places, the
// network and the newest block; a slim header bar over the page with where
// you are, a field to pay or find anything, the page's own few actions and
// who you are. A page calls `shell('send')` and gets back where to draw and
// what is already known.
//
//   const app = await shell('send');                       // private: signed out → /signin
//   const app = await shell('explorer', { open: true });   // anyone may look
//   const app = await shell('send', { width: 'task' });    // the narrower column of a task page
//   { find: false }  no pay-or-find field in the header (Send has its own "To")
//   { slim: true }   no rail: one dark bar with the mark and the network (the landing, sign-in)
//   { bare: true }   no frame at all
//   app.main.append(...)
//   app.crumb({ label: 'Tokens', href: '/tokens' }, 'DRIP')   // the header's breadcrumb; the last part is where you are
//   app.actions.append(h('a.btn.primary', { href: '/send' }, 'Send'))   // compact actions in the header
//
// The frame is the Cardafin Design System's (web/cds/): <div class="app"> holds
// <header class="rail"> and <main class="frame" id="main">, which holds the
// .topbar and <div class="work">, where the page draws. The two menus (the
// network, and you) are its .menu, opened and closed by /cds/cds.js.

import { api } from './api.mjs';
import { devConfig } from './dev-config.mjs';
import { h, fill, ada, fiatText, prefs, plainField } from './kit.mjs';
import { findResults } from './find.mjs';
export { findResults, readPay } from './find.mjs';
import { listName } from './token-names.mjs';

/**
 * Every place. `rail`: 'main' or 'build', the group it has in the rail. The
 * rest are in the profile menu. `open`: anyone may see it, signed in or not.
 */
export const PLACES = [
  { id: 'home', href: '/', label: 'Home', rail: 'main', also: ['wallets', 'wallet'] },
  { id: 'send', href: '/send', label: 'Send', rail: 'main' },
  { id: 'receive', href: '/receive', label: 'Receive', rail: 'main' },
  { id: 'activity', href: '/activity', label: 'Activity', rail: 'main', also: ['history'] },
  { id: 'address-book', href: '/address-book', label: 'People', rail: 'main' },
  { id: 'tokens', href: '/tokens', label: 'Tokens', rail: 'build' },
  { id: 'contracts', href: '/contracts', label: 'Contracts', rail: 'build', open: true },
  { id: 'apps', href: '/apps', label: 'Developers', rail: 'build' },
  { id: 'explorer', href: '/explorer', label: 'Explorer', rail: 'build', open: true },
  { id: 'profile', href: '/profile', label: 'Profile' },
  { id: 'help', href: '/help', label: 'Help', open: true },
];

/** DEVELOPMENT ONLY: the dev console's own pages, listed under the network button where it says "Dev". */
export const DEV_PLACES = [
  { href: '/testnet', label: 'Test network' },
  { href: '/inbox', label: 'Test inbox' },
  { href: '/design', label: 'Design system' },
  { href: '/drafts', label: 'Drafts' },
];

/** Used only where the server has no /v1/rates: a test network, so the rates are made up anyway. */
const MADE_UP = { source: 'made-up', ada: { USD: 0.3807, EUR: 0.3521, GBP: 0.3012, INR: 32.36, JPY: 58.4, AUD: 0.5832, CAD: 0.5301 }, tokens: {} };

const store = {
  get(key, fallback) { try { return localStorage.getItem(`cardafin:${key}`) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(`cardafin:${key}`, value); } catch { /* private window */ } },
};

const NS = 'http://www.w3.org/2000/svg';
function svg(viewBox, parts, attrs = {}) {
  const el = document.createElementNS(NS, 'svg');
  el.setAttribute('viewBox', viewBox);
  el.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  for (const [tag, a] of parts) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(a)) n.setAttribute(k, v);
    el.append(n);
  }
  return el;
}

/** The cardafin mark: two open rings. `dark`: drawn on the rail or another dark ground. */
export function mark({ dark = true } = {}) {
  const el = svg('0 0 26 26', [
    ['path', { d: 'M19 8.2a7.4 7.4 0 1 0 0 9.6', fill: 'none', stroke: dark ? '#9FB4E0' : '#3A5BA0', 'stroke-width': 2.6 }],
    ['path', { d: 'M15.6 10.6a3.6 3.6 0 1 0 0 4.8', fill: 'none', stroke: dark ? '#FFFFFF' : 'currentColor', 'stroke-width': 2 }],
  ]);
  el.setAttribute('width', '20');
  el.setAttribute('height', '20');
  return el;
}

const glass = () => svg('0 0 16 16', [
  ['circle', { cx: 7, cy: 7, r: 5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 }],
  ['path', { d: 'M11 11l3.5 3.5', stroke: 'currentColor', 'stroke-width': 1.6 }],
]);

const quiet = (promise, fallback) => promise.catch(() => fallback);

/** Everything the frame shows, asked at once. */
async function load() {
  const session = await quiet(api('/v1/sessions/current'), { signedIn: false });
  const [profile, wallets, summary, rates, networks, dev] = await Promise.all([
    session.signedIn ? quiet(api('/v1/profiles/me'), null) : null,
    session.signedIn ? quiet(api('/v1/accounts/wallets'), null) : null,
    quiet(api('/v1/explorer/summary'), null),
    quiet(api('/v1/rates'), MADE_UP),
    quiet(api('/v1/networks'), null),
    devConfig(),
  ]);
  return { session, profile, wallets, summary, rates, networks, dev };
}

// ---- pay or find ---------------------------------------------------------
// What is offered for what was typed is worked out in /find.mjs.

/** The people this person knows: those in People, and whoever they paid or were paid by. Asked once a page. */
let knownOnce;
function knownPeople() {
  knownOnce ??= (async () => {
    const [book, history] = await Promise.all([quiet(api('/v1/accounts/book'), { people: [] }), quiet(api('/v1/accounts/history'), { items: [] })]);
    const people = new Map((book.people ?? []).map((p) => [p.username, { username: p.username, name: p.name ?? null, displayName: p.displayName ?? null }]));
    for (const item of history.items ?? []) {
      for (const side of [item.from, item.to]) {
        const name = side && !side.you && typeof side.name === 'string' && /^@[a-z0-9_]+$/.test(side.name) ? side.name.slice(1) : null;
        if (name && !people.has(name)) people.set(name, { username: name, name: null, displayName: null });
      }
    }
    return [...people.values()];
  })();
  return knownOnce;
}

function findBar(app) {
  // A search field, and said to be nothing else: no password manager, no contact or address book, has anything to offer here.
  const input = plainField(h('input', { type: 'search', id: 'paybar', name: 'q', placeholder: app.signedIn ? 'Pay or find a person, address, token' : 'Find an address, transaction, token', role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': 'paybar-list', 'aria-label': app.signedIn ? 'Pay or find a person, an address or a token' : 'Find an address, a transaction or a token' }));
  const list = h('div.listbox', { id: 'paybar-list', role: 'listbox', 'aria-label': 'What was found', hidden: true });
  let seq = 0;
  let timer;
  let drawnFor = null; // what was in the field when the list was last drawn
  const close = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); };
  const options = () => [...list.querySelectorAll('a')];
  const mark = (option) => {
    for (const o of options()) o.setAttribute('aria-selected', 'false');
    if (!option) { input.removeAttribute('aria-activedescendant'); return; }
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  };
  const select = (step) => {
    const all = options();
    if (!all.length) return;
    const at = all.findIndex((o) => o.getAttribute('aria-selected') === 'true');
    mark(all[(at + step + all.length) % all.length]);
  };
  async function run() {
    const mine = ++seq;
    const text = input.value;
    if (!text.trim()) { close(); return; }
    const p = app.wallets?.portfolio;
    const results = await findResults(text, {
      signedIn: app.signedIn,
      known: app.signedIn ? await knownPeople() : [],
      payees: (q) => api(`/v1/accounts/payees?q=${encodeURIComponent(q)}`),
      tokens: [...(p?.tokens ?? []), ...(p?.nfts ?? [])].map((t) => ({ unit: t.unit, ticker: t.ticker, name: t.name, label: listName(t) })),
      adaText: ada(p?.lovelace ?? 0),
      places: PLACES.filter((place) => app.signedIn || place.open),
    });
    if (mine !== seq) return;
    const rows = [];
    let group = '';
    results.forEach((r, i) => {
      if (r.group !== group) { group = r.group; rows.push(h('div.listbox-group', { role: 'presentation' }, group)); }
      rows.push(r.note
        ? h('div.listbox-none', { role: 'presentation' }, r.title)
        : h('a', { href: r.href, role: 'option', id: `paybar-o${i}`, 'aria-selected': 'false', tabIndex: -1 },
          h(`span.${r.coin ? `coin${r.token ? '.token' : ''}` : 'avatar'}`, { 'aria-hidden': 'true' }, r.avatar),
          h('span.what', h('b', r.title), h('span', r.sub)),
          h('span.go', r.go)));
    });
    fill(list, rows.length ? rows : h('div.listbox-none', { role: 'presentation' }, 'Nothing found.'));
    drawnFor = text;
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    mark(options()[0]);
  }
  input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(run, 120); });
  input.addEventListener('focus', () => { if (app.signedIn) knownPeople(); if (input.value.trim()) run(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) run(); else select(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); select(-1); }
    else if (e.key === 'Escape') { e.preventDefault(); if (list.hidden) { input.value = ''; input.blur(); } else close(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // Enter on what is marked. Straight after typing, what was typed is looked up first.
      const go = () => { const pick = list.querySelector('a[aria-selected="true"]') ?? options()[0]; if (pick) location.href = pick.href; };
      if (!list.hidden && drawnFor === input.value) { go(); return; }
      clearTimeout(timer);
      run().then(go);
    }
  });
  const wrap = h('div.combo', { role: 'search' }, h('label.find', glass(), input, h('kbd', { 'aria-hidden': 'true' }, '/')), list);
  wrap.addEventListener('focusout', (e) => { if (!wrap.contains(e.relatedTarget)) setTimeout(close, 120); });
  // A click on a row must not take the focus away first (the list would close under the pointer).
  list.addEventListener('mousedown', (e) => e.preventDefault());
  // "/" anywhere on the page goes to the bar, as in any app with one.
  document.addEventListener('keydown', (e) => {
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target;
    if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || t?.isContentEditable) return;
    e.preventDefault();
    input.focus();
  });
  return wrap;
}

/**
 * Draw the frame and resolve with the app:
 *   main        where the page draws
 *   signedIn, profile, wallets (the /v1/accounts/wallets answer), summary
 *   network     { name, test, dev }
 *   convert, currency, rates
 *   worth(lovelace) → a number in `currency`;  fiat(lovelace) → "~$12.30"
 *   money(lovelace) → what to show first: ADA, or the currency when Convert is on
 *   walletMoney(wallet), walletCurrency(id), setWalletCurrency(id, c)   a wallet can have its own currency
 *   details     is "Show details" on;  setDetails(on)
 *   crumb(...parts) the header's breadcrumb: { label, href } for where you came from, text for where you are
 *   actions         an element in the header for the page's own compact buttons
 *   onChange(fn)    called when Convert, the currency or Show details changes
 *   reload()        ask again and redraw the frame (after a payment, a new wallet…)
 */
export async function shell(page, { open = false, bare = false, slim = false, width = 'wide', find: wantFind = true } = {}) {
  let data = await load();
  if (!data.session.signedIn && !open) {
    location.replace(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
    return new Promise(() => {});
  }
  if (data.session.signedIn && data.profile?.needs && !open) {
    location.replace(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
    return new Promise(() => {});
  }

  // Without the rail: asked for, or the landing a signed-out person sees.
  if (slim === 'signed-out') slim = !data.session.signedIn;

  const listeners = new Set();
  const name = data.networks?.current ?? data.summary?.network ?? 'Preview';
  const dev = Boolean(data.dev);
  const app = {
    page,
    // Where the page draws. Inside the frame it is the system's <div class="work">, and <main id="main"> is the frame around it;
    // with no rail (slim, bare) it is <main> itself.
    main: h(`${bare || slim ? 'main' : 'div'}.work${width === 'task' ? '.task' : width === 'column' ? '.column' : ''}`, bare || slim ? { id: 'main' } : {}),
    signedIn: Boolean(data.session.signedIn),
    session: data.session,
    profile: data.profile,
    wallets: data.wallets,
    summary: data.summary,
    rates: data.rates ?? MADE_UP,
    network: { name: dev ? 'Dev' : name, chain: name, test: name !== 'Mainnet', dev },
    convert: store.get('convert', '0') === '1',
    currency: store.get('currency', data.profile?.currency ?? 'USD'),
    get details() { return prefs.details; },
    setDetails(on) { prefs.details = on; },
    worth(lovelace, currency = app.currency) {
      return (Number(BigInt(lovelace ?? 0)) / 1e6) * (app.rates.ada[currency] ?? 0);
    },
    /** What a token holding is worth in ADA (lovelace), when the rates know the token. */
    tokenLovelace(unit, quantity) {
      const price = app.rates.tokens?.[unit];
      return price ? BigInt(Math.round(Number(quantity) * price)) : 0n;
    },
    fiat(lovelace, opts) { return fiatText(app.worth(lovelace), app.currency, opts); },
    money(lovelace, opts) { return app.convert ? app.fiat(lovelace, opts) : ada(lovelace, opts); },
    /** A wallet may be shown in its own currency (wallet page → currency); otherwise yours. */
    walletCurrency(id) { return store.get(`currency:${id}`, '') || app.currency; },
    setWalletCurrency(id, currency) { store.set(`currency:${id}`, currency === app.currency ? '' : currency); changed(); },
    walletMoney(w, opts) { return app.convert ? fiatText(app.worth(w.portfolio.lovelace, app.walletCurrency(w.id)), app.walletCurrency(w.id), opts) : ada(w.portfolio.lovelace, opts); },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async reload() {
      data = await load();
      app.profile = data.profile;
      app.wallets = data.wallets;
      app.summary = data.summary;
      drawFrame();
      return app;
    },
  };
  const changed = () => { for (const fn of listeners) fn(app); };
  prefs.onChange(() => changed());

  // ---- the frame ---------------------------------------------------------
  const bar = h('div.topbar');
  const rail = h('header.rail');
  const slimbar = h('header.slimbar');
  const find = slim || !wantFind ? null : findBar(app);
  const crumbEl = h('nav.crumb', { 'aria-label': 'Where you are' });
  const place = PLACES.find((p) => p.id === page || p.also?.includes(page));
  app.actions = h('div.row.top-actions');
  /** app.crumb({ label: 'Tokens', href: '/tokens' }, 'DRIP'): the last part is where you are. */
  app.crumb = (...parts) => {
    const list = parts.flat().filter(Boolean).map((part) => (typeof part === 'string' ? { label: part } : part));
    fill(crumbEl, list.map((part, i) => (i < list.length - 1
      ? [h('a', { href: part.href ?? '/' }, part.label), h('span.sep', { 'aria-hidden': 'true' }, '/')]
      : h('b', { 'aria-current': 'page' }, part.label))));
    pageTitle.textContent = list.at(-1)?.label ?? '';
    return app;
  };
  // Every page has one main heading. A page that writes its own keeps it; one that does not gets
  // the name of where you are, for a screen reader to land on (it is not drawn).
  const pageTitle = h('h1.sr-only', { id: 'page-title' });
  const oneTitle = () => {
    const own = [...app.main.querySelectorAll('h1')].some((x) => x !== pageTitle);
    if (own) pageTitle.remove(); else if (!pageTitle.isConnected) app.main.prepend(pageTitle);
  };
  oneTitle();
  if (typeof MutationObserver === 'function') new MutationObserver(oneTitle).observe(app.main, { childList: true, subtree: true });
  const home = { label: 'Home', href: '/' };
  const title = place?.label ?? document.title.split(' · ')[0];
  if (!place || place.id === 'home') app.crumb(title);
  else if (place.rail) app.crumb(home, title);
  else app.crumb(home, title);

  const networkName = () => (app.network.test ? `${app.network.name} test network` : app.network.name);
  // Escape closes the rail when it is open on a narrow screen. (A menu that was open took the key: /cds/cds.js closed it.)
  document.addEventListener('keydown', (e) => {
    const menu = rail.querySelector('.rail-menu');
    if (e.key !== 'Escape' || e.defaultPrevented || menu?.getAttribute('aria-expanded') !== 'true') return;
    menu.setAttribute('aria-expanded', 'false');
  });

  // ---- the two menus: the network, and you -------------------------------------
  // Each is the system's .menu, used as a small panel (a head, links, switches): no role="menu", so Tab
  // moves through it. Its button names it with data-menu; /cds/cds.js opens it, places it, and closes it
  // on Escape, on a click outside and when the focus leaves. What is in it is drawn as it opens.

  function networkItems() {
    const others = (data.networks?.networks ?? []).filter((n) => n.url && !n.current);
    return [
      h('div.menu-head', h('b', networkName()), h('span', app.network.test ? 'Everything on it is made up: the money, the tokens and the prices.' : 'Real money.')),
      others.map((n) => h('a', { href: n.url + location.pathname }, `Switch to ${n.name}`)),
      // DEVELOPMENT ONLY: the dev console's own pages. A published server serves none of them and says "no dev tools".
      app.network.dev ? [others.length ? h('hr') : null, DEV_PLACES.map((d) => h('a', { href: d.href, dataset: { dev: '' }, 'aria-current': location.pathname === d.href ? 'page' : undefined }, d.label))] : null,
      app.summary ? [others.length || app.network.dev ? h('hr') : null, h('a', { href: '/explorer' }, 'Newest block\u00a0', h('span.num', app.summary.tip.block.toLocaleString('en-US')))] : null,
    ];
  }

  function profileItems() {
    const p = app.profile;
    const here = (id) => (id === page ? 'page' : undefined);
    const link = (pl) => h('a', { href: pl.href, 'aria-current': here(pl.id) }, pl.label);
    const by = (id) => PLACES.find((x) => x.id === id);
    // The theme and Show details are the system's own parts (data-theme-set, data-details): /cds/cds.js keeps them.
    const theme = h('div.seg', { id: 'theme', role: 'group', 'aria-label': 'Theme' },
      [['system', 'System'], ['light', 'Light'], ['dark', 'Dark']].map(([value, label]) => h('button', { type: 'button', 'data-theme-set': value, 'aria-pressed': String(prefs.theme === value) }, label)));
    const details = h('input.switch', { type: 'checkbox', id: 'show-details', 'data-details': '', checked: prefs.details });
    const convert = h('input.switch', { type: 'checkbox', id: 'convert', checked: app.convert, 'aria-label': 'Lead with your currency', onchange: (e) => { app.convert = e.target.checked; store.set('convert', app.convert ? '1' : '0'); changed(); } });
    const lead = h('span.stack.tight', `Lead with ${app.currency}`, h('small.muted', 'ADA first when off'));
    const currency = h('select.select.sm.auto', { id: 'menu-currency', 'aria-label': 'Currency', onchange: (e) => { app.currency = e.target.value; store.set('currency', app.currency); lead.firstChild.textContent = `Lead with ${app.currency}`; changed(); } },
      Object.keys(app.rates.ada).map((c) => h('option', { value: c, selected: c === app.currency }, c)));
    return [
      h('div.menu-head', h('b', p?.username ? `@${p.username}` : 'Your profile'), p?.emails?.[0]?.email ? h('span', p.emails[0].email) : null),
      ['profile', 'help'].map((id) => link(by(id))),
      h('hr'),
      h('label.menu-row', { for: 'show-details' }, h('span.stack.tight', 'Show details', h('small.muted', 'Addresses, keys, coin lists')), details),
      h('div.menu-row', h('span', 'Theme'), theme),
      h('label.menu-row', { for: 'menu-currency' }, h('span', 'Currency'), currency),
      h('label.menu-row', { for: 'convert' }, lead, convert),
      h('hr'),
      h('button', { type: 'button', id: 'sign-out', onclick: async () => { await quiet(api('/v1/sessions/signout', { method: 'POST', body: {} }), null); location.assign('/'); } }, 'Sign out'),
      app.rates.source === 'made-up' && app.network.test ? h('div.menu-note', 'Prices on a test network are made up.') : null,
    ];
  }

  const networkMenu = h('div.menu.panel', { id: 'network-menu', role: 'dialog', 'aria-label': 'Network', hidden: true });
  const profileMenu = h('div.menu.panel', { id: 'profile-menu', role: 'dialog', 'aria-label': 'You', hidden: true });

  const blockText = () => (app.summary ? `Block ${app.summary.tip.block.toLocaleString('en-US')}` : '');
  const blockEl = h('span.num');
  // The network: a dot and a word (the system's .net), and the menu it opens.
  const netButton = () => h(`button.net${app.network.test ? '.test' : ''}`, { type: 'button', id: 'network', 'data-menu': 'network-menu', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': `Network: ${networkName()}`, onclick: () => fill(networkMenu, networkItems()) },
    h('span.clip.grow', app.network.name, app.network.test ? h('small', ' test network') : null), h('span.caret', { 'aria-hidden': 'true' }));
  const meButton = () => {
    const p = app.profile;
    const initial = (p?.username ?? p?.emails?.[0]?.email ?? '?').charAt(0).toUpperCase();
    return h('button.me', { type: 'button', id: 'me', 'data-menu': 'profile-menu', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'aria-label': p?.username ? `Your profile, @${p.username}` : 'Your profile', onclick: () => fill(profileMenu, profileItems()) }, initial);
  };

  function drawRail() {
    const can = (pl) => app.signedIn || pl.open || pl.id === 'home';
    const link = (pl) => h('a', { href: pl.href, 'aria-current': pl.id === place?.id ? 'page' : undefined }, pl.label);
    const main = PLACES.filter((pl) => pl.rail === 'main' && can(pl));
    const build = PLACES.filter((pl) => pl.rail === 'build' && can(pl));
    const foot = h('div.rail-foot');
    // /cds/cds.js opens and closes the rail on a narrow screen: a press on .rail-menu.
    const menu = h('button.rail-menu', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'rail-body' }, 'Menu');
    blockEl.textContent = blockText();
    foot.append(netButton(), networkMenu);
    if (app.summary) foot.append(h('a.row.rail-block', { href: '/explorer' }, h('i.dot', { 'aria-hidden': 'true' }), blockEl));
    fill(rail,
      h('div.rail-top', h('a.brand', { href: '/', 'aria-label': 'cardafin, home' }, mark(), 'Cardafin'), menu),
      h('div.rail-body', { id: 'rail-body' },
        h('nav', { 'aria-label': 'Places' }, main.map(link), app.signedIn ? null : link(PLACES.find((pl) => pl.id === 'help'))),
        build.length ? [h('div.rail-group', { id: 'rail-build' }, app.signedIn ? 'Build' : 'Look around'), h('nav', { 'aria-labelledby': 'rail-build' }, build.map(link))] : null,
        foot));
  }

  function drawFrame() {
    networkMenu.hidden = true;
    profileMenu.hidden = true;
    if (slim) {
      const right = h('div.right', netButton(), networkMenu,
        page === 'signin' ? null : app.signedIn ? [meButton(), profileMenu] : h('a.btn.primary', { href: '/signin' }, 'Sign in'));
      fill(slimbar,
        h('a.brand', { href: '/', 'aria-label': 'cardafin, home' }, mark(), 'Cardafin'),
        page === 'signin' ? null : h('nav.links', { 'aria-label': 'Places' }, PLACES.filter((pl) => pl.open).map((pl) => h('a', { href: pl.href }, pl.label))),
        right);
      return;
    }
    drawRail();
    fill(bar, crumbEl, find,
      h('div.right', app.actions, app.signedIn ? [meButton(), profileMenu] : h('a.btn.primary', { href: '/signin' }, 'Sign in')));
  }

  const skip = () => h('a.sr-only.skip', { href: '#main' }, 'Skip to the page');
  if (bare) {
    // No frame at all: the page is the whole window.
    document.body.append(app.main);
  } else if (slim) {
    // No rail: one dark bar across the top, and the page under it, centred.
    drawFrame();
    document.body.append(skip(), h('div.app', h('div.frame', slimbar, app.main)));
  } else {
    drawFrame();
    document.body.append(skip(), h('div.app', rail, h('main.frame', { id: 'main' }, bar, app.main)));
  }

  // The newest block moves on; ask now and then while the page is open.
  if (!bare) {
    setInterval(async () => {
      if (document.hidden) return;
      const next = await quiet(api('/v1/explorer/summary'), null);
      if (next && next.tip.block !== app.summary?.tip.block) { app.summary = next; blockEl.textContent = blockText(); }
    }, 20_000);
  }
  return app;
}

/** The line at the bottom of a page. */
export function footer(app) {
  return h('footer.foot',
    h('span', 'cardafin · open source, Apache 2.0'),
    app?.network.test ? h('span', 'Test network: everything on it is made up') : null,
    h('span.grow'), h('a', { href: '/help' }, 'Help'), h('a', { href: '/explorer' }, 'Explorer'));
}
