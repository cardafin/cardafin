// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "/" — two pages in one address.
//
// Signed out: the front page. One line, two things to press, and cardafin
// itself in a small window (/pictures.mjs); then what it does in pictures:
// one name for all your wallets, a new address for every payment, where the
// money goes, tokens, the six contracts; then how to start, and what somebody
// who knows Cardano looks for. Real money is not switched on, and it says so.
//
// Signed in: Home. A strip of figures (total, what you can send, staked,
// rewards), your holdings (ADA and every token as equal rows) with your
// wallets under them, recent activity, and the last 30 days. /wallets shows this page
// too, so old links keep working; /wallets?show=addresses is the list of
// every address (an advanced view: /pages/addresses.mjs).

import { api, messageOf } from '/api.mjs';
import { shell, footer } from '/shell.mjs';
import { h, fill, ada, qty, approx, short, toast, busy, detail, skeleton, query, box, seg, kindPill, notice, pill } from '/kit.mjs';
import { CONTRACTS, CONTRACT_IDS, addressFan, appDemo, contractPicture, keysPicture, tokensPicture, walletsJoin } from '/pictures.mjs';

// ---- the front page's words, and two small glyphs (before anything is drawn: the page starts just below) ----

/** The front page's one line, and the one under it. Change them here. */
const HEADLINE = 'Cardano, made simple.';
const SUBLINE = 'One name for your wallets, payments, tokens and contracts.';
/** What somebody who knows Cardano looks for. Each is true of what is built: see the note beside it. */
const FACTS = [
  'Lace · Eternl · more',      // any CIP-30 wallet signs in and is linked (web/wallet.mjs)
  'Non-custodial',             // no key comes near the server: the wallet signs (web/auth.mjs, web/signer.mjs)
  'Staking',                   // choose a pool, take rewards (web/pages/wallet.mjs). A vote is only ever set to "abstain", so no DRep is claimed.
  'Plutus V3',                 // the six contracts (src/adapters/plutus/chain.ts)
  'New address per payment',   // payments to a @name (src/capabilities/accounts)
  'Open source',               // Apache 2.0
];

const SVG = 'http://www.w3.org/2000/svg';
function glyph(paths) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  for (const d of paths) { const p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.append(p); }
  return svg;
}
const walletGlyph = () => glyph(['M4 7.5h14.5a1.5 1.5 0 0 1 1.5 1.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18z', 'M4 7.5V6a1.5 1.5 0 0 1 1.5-1.5H17', 'M15.5 13.5h4.5']);
const tickGlyph = () => glyph(['M5 12.5l4.5 4.5L19 7.5']);

const OLD_LIST = location.pathname.startsWith('/wallets') && query.get('show') === 'addresses';
if (OLD_LIST) {
  await import('/pages/addresses.mjs');
} else {
  // "/" is for anyone; /wallets was always private, so signed out it still asks you to sign in.
  const app = await shell('home', { open: location.pathname === '/', slim: 'signed-out' });
  if (app.signedIn && app.profile?.needs) location.replace(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
  else if (app.signedIn) await home(app);
  else landing(app);
}

// ---- signed out ------------------------------------------------------------

function landing(app) {
  document.title = `cardafin · ${HEADLINE.replace(/\.$/, '')}`;
  app.main.classList.add('land-main');
  // What cardafin does, a card each: a picture, what it is called, and one line. The picture says the rest.
  const card = (id, title, text, picture) => h('section.box.land-card', { id, 'aria-labelledby': `${id}-t` },
    h('div.land-pic.px-lines', picture), h('div.land-tx', h('h3', { id: `${id}-t` }, title), h('p.muted', text)));
  const lead = (title, text) => h('div.land-head', h('h2', title), h('p.muted', text));
  const step = (glyph, label, href) => h(href ? 'a.land-step' : 'div.land-step', href ? { href } : null, h('i', { 'aria-hidden': 'true' }, glyph), label);
  const arrow = () => h('span.land-arr', { 'aria-hidden': 'true' }, '→');
  app.main.append(h('div.land',
    h('section.land-hero',
      h('div.land-lead',
        app.network.test ? pill('Test network · practice money', 'warn') : null,
        h('h1', HEADLINE),
        h('p.land-sub', SUBLINE),
        h('div.row', h('a.btn.primary', { href: '/signin' }, 'Get started'), h('a.btn', { href: '/explorer' }, 'Look around first'))),
      h('div.land-demo', { id: 'demo' }, appDemo())),
    h('section.land-wrap', { id: 'one-name' },
      lead('Everything under one name', 'Your keys never leave your wallet.'),
      h('div.land-four',
        card('wallets', 'One name, all your wallets', 'Bring the wallets you have.', walletsJoin()),
        card('private', 'Private by default', 'Each payment lands at a new address.', addressFan()),
        card('keys', 'Your keys stay with you', 'cardafin cannot move your money.', keysPicture()),
        card('tokens', 'Coins and tokens', 'Hold them, send them, make your own.', tokensPicture()))),
    h('section.land-wrap', { id: 'agreements' },
      lead('Agreements that keep themselves', 'Six ready-made contracts. No middleman holds anything.'),
      h('div.box.land-six', CONTRACT_IDS.map((id) => h('a.land-kind', { href: `/contracts?c=${id}`, dataset: { kind: id } },
        h('span.px-lines', contractPicture(id, { small: true })), h('b', CONTRACTS[id].title))))),
    h('section.land-wrap.land-two',
      box({ title: 'New to blockchain?', id: 'new', level: 'h2', tools: h('a', { href: '/help' }, 'New to Cardano? Start here') },
        h('div.land-steps', step(walletGlyph(), 'Get a wallet', '/get-wallet'), arrow(), step('@', 'Pick a name'), arrow(), step(tickGlyph(), 'Practise for free'))),
      box({ title: 'Already on Cardano?', id: 'known', level: 'h2' },
        h('ul.land-tags', FACTS.map((fact) => h('li', fact))))),
    h('footer.foot.land-foot',
      h('span', 'cardafin · open source, Apache 2.0'),
      h('span', 'Real money is not switched on yet'),
      h('span.grow'), h('a', { href: '/help' }, 'Help'), h('a', { href: '/explorer' }, 'Explorer'))));
}

// ---- signed in -------------------------------------------------------------

async function home(app) {
  document.title = 'Home · cardafin';
  const [{ heaps, holdingsOf, addWalletWindow, accountLabel, openReceiptFor, sums, percent, ABOUT_USABLE, ABOUT_STAKED }, { openToken, tokenName, onTokenChoice }] = await Promise.all([import('/pages/wallets-parts.mjs'), import('/token-window.mjs')]);
  const quiet = (promise, fallback = null) => promise.catch(() => fallback);
  const state = { look: null, lately: null, words: null, history: null, historyFailed: false, networkCoins: null, loaded: false, show: 'all' };
  const root = h('div.view.home');
  app.main.append(root);
  app.actions.append(
    h('a.btn.primary', { href: '/send' }, 'Send'),
    h('a.btn', { href: '/receive' }, 'Receive'),
    h('a.btn', { href: '/receive?tab=ask' }, 'Request'));

  const wallets = () => app.wallets?.wallets ?? [];
  const everything = () => app.wallets?.portfolio ?? { lovelace: '0', lockedLovelace: '0', tokens: [], nfts: [] };
  const isMine = (w) => w.stakeAccounts.some((a) => a.yours ?? a.linked);
  const mineIn = (w) => BigInt(w.portfolio.lovelace ?? 0) - BigInt(w.watchingLovelace ?? 0);
  const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
  const priceOf = (t) => { const l = app.tokenLovelace(t.unit, t.quantity); return l > 0n ? approx(app.fiat(l)) : null; };
  const dayMonth = (ms) => { const d = new Date(ms); return `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' })}`; };

  /** First and last of the last 30 days for a unit, in its smallest units, when the history knows it. */
  function span(unit) {
    const points = state.history?.points ?? [];
    if (points.length < 2) return null;
    const of = (p) => BigInt(p.assets?.[unit] ?? 0);
    // Held for less than the 30 days: the change is counted from the first day there was any, and says so.
    const start = points.findIndex((p) => of(p) > 0n);
    const since = start > 0 && start < points.length - 1 ? points[start] : null;
    return { first: of(since ?? points[0]), last: of(points.at(-1)), since: since?.at ?? null };
  }

  function addWallet() {
    addWalletWindow(app, async () => { await refresh(); });
  }

  // ---- the strip of figures: total, what you can send, staked, rewards -----

  function strip() {
    const all = everything();
    const mine = wallets().filter(isMine);
    const accounts = mine.flatMap((w) => w.stakeAccounts.filter((a) => a.yours ?? a.linked).map((a) => ({ ...a, walletId: w.id })));
    const s = sums(all, accounts.map((a) => ({ lovelace: a.lovelace, rewardsLovelace: a.rewardsLovelace, staked: Boolean(a.poolTicker) })));
    const month = span('lovelace');
    const change = month ? month.last - month.first : null;
    const total = app.convert ? app.fiat(all.lovelace).replace(/^[~\u2248]\s*/, '') : ada(all.lovelace);
    const under = app.convert ? ada(all.lovelace) : approx(app.fiat(all.lovelace));
    const pools = [...new Set(accounts.map((a) => a.poolTicker).filter(Boolean))];
    const withRewards = accounts.find((a) => BigInt(a.rewardsLovelace ?? 0) > 0n);
    const unstaked = accounts.find((a) => !a.poolTicker && BigInt(a.lovelace ?? 0) > 0n);
    const toAccount = (a, what) => `/wallet?id=${encodeURIComponent(a.walletId)}&show=${encodeURIComponent(a.rewardAddress)}${what ? `&do=${what}` : ''}`;
    return h('section.strip', { 'aria-label': 'Your money' },
      h('div.lead',
        h('div.strip-label', `Total, ${plural(mine.length || wallets().length, 'wallet')}`),
        h('h1.strip-value', { id: 'total' }, total),
        h('div.home-under',
          h('span.num.muted', { id: 'total-under' }, under),
          change !== null && change !== 0n ? h(`span.home-change${change > 0n ? '.pos' : ''}`, `${ada(change, { sign: true }).replace('-', '−')} · ${month.since ? `since ${dayMonth(month.since)}` : '30 days'}`) : null)),
      h('div', h('div.strip-label', 'You can send'), h('div.strip-value', app.money(s.usable)),
        h('div.strip-note', s.locked > 0n ? `${ada(s.locked)} stays with tokens` : ABOUT_USABLE.split('.')[0])),
      h('div', h('div.strip-label', 'Staked'), h('div.strip-value', percent(s.stakedPercent)),
        h('div.strip-note', pools.length === 1 ? `Pool ${pools[0]}` : pools.length ? plural(pools.length, 'pool') : unstaked ? h('a', { href: toAccount(unstaked, 'pool') }, 'Choose a pool') : 'Earns a little more ADA')),
      h('div', h('div.strip-label', 'Rewards'), h('div.strip-value', ada(s.rewards)),
        withRewards ? h('a.strip-note', { href: toAccount(withRewards, 'rewards') }, 'Take rewards') : h('div.strip-note', s.stakedPercent ? 'None to take yet' : 'Staked ADA earns these')));
  }

  // ---- the last 30 days, compact -------------------------------------------

  function chart() {
    if (state.historyFailed || !state.loaded) return null;
    const points = state.history?.points ?? [];
    const values = points.map((p) => Number(BigInt(p.assets?.lovelace ?? 0)) / 1e6);
    if (points.length < 2 || !values.some((v) => v !== 0)) return null;
    const NS = 'http://www.w3.org/2000/svg';
    const W = 1160, H = 96, top = 8, bottom = 88;
    const lo = Math.min(...values), hi = Math.max(...values);
    const range = hi - lo || 1;
    const x = (i) => (i / (values.length - 1)) * (W - 3);
    const y = (v) => bottom - ((v - lo) / range) * (bottom - top);
    const line = values.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('role', 'img');
    svg.setAttribute('class', 'home-chart');
    const round = (v) => Math.round(v).toLocaleString('en-US');
    svg.setAttribute('aria-label', `Your ADA over the last 30 days, from ${round(values[0])} to ${round(values.at(-1))}. Lowest ${round(lo)}, highest ${round(hi)}.`);
    const make = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.append(n); return n; };
    make('path', { class: 'grid', d: `M0 ${bottom}H${W}M0 ${(top + bottom) / 2}H${W}M0 ${top}H${W}` });
    make('path', { class: 'area', d: `${line}L${x(values.length - 1).toFixed(1)} ${H}L0 ${H}Z` });
    make('path', { class: 'line', d: line });
    return box({ title: 'Balance, 30 days', id: 'month', tools: h('span.num.muted.small', `₳${round(lo)} to ₳${round(hi)}`) },
      h('figure.home-fig', svg,
        h('figcaption', h('span', dayMonth(points[0].at)), h('span', 'Today'))));
  }

  // ---- needs a look -----------------------------------------------------------

  function looks() {
    const rows = (state.look?.items ?? []).map((item) => {
      const where = item.first ? accountLabel(item.first.walletName, item.first) : '';
      const to = item.first ? `/wallet?id=${encodeURIComponent(item.first.walletId)}&show=${encodeURIComponent(item.first.rewardAddress)}&do=pool` : '/receive';
      const say = {
        saturated: () => [`${item.count === 1 ? '1 account earns' : `${item.count} accounts earn`} less than ${item.count === 1 ? 'it' : 'they'} could`, `Too much is staked with ${item.pool}.`, 'Change pool'],
        retiring: () => [`${item.pool} is closing`, `It earns nothing after it closes. ${where} is staked with it.`, 'Change pool'],
        waiting: () => [`${item.count === 1 ? '1 request is' : `${item.count} requests are`} waiting to be paid`, item.note ?? 'Nothing has arrived yet.', 'See them'],
        unstaked: () => [`${ada(item.lovelace)} could earn a little more`, 'It is not staked. Staked money stays yours and can be spent at any time.', 'Choose a pool'],
      }[item.kind]?.();
      return say ? h('a.item', { href: to }, h('span.what', h('span', say[0]), h('span', say[1])), h('span.go', say[2])) : null;
    }).filter(Boolean);
    if (!rows.length) return null;
    return box({ title: 'Worth a look', id: 'look' }, h('div.items', rows));
  }

  // ---- holdings ------------------------------------------------------------

  function hold() {
    const all = everything();
    const { coins, tokens, apart } = heaps(all, new Set(state.look?.unasked ?? []));
    const mark = (text, isAda) => h(`span.coin${isAda ? '' : '.token'}`, { 'aria-hidden': 'true' }, text);
    const oneOfAKind = (t) => !t.decimals && BigInt(t.quantity) === 1n && !t.ticker;
    const heldIn = (unit) => {
      const inside = wallets().filter((w) => (unit === 'lovelace' ? BigInt(w.portfolio.lovelace ?? 0) > 0n : holdingsOf(w.portfolio).some((t) => t.unit === unit)));
      return inside.length === 1 ? inside[0].name : plural(inside.length, 'wallet');
    };
    const monthOf = (unit, decimals, isAda) => {
      const s = span(unit);
      // A change needs something to change from: with no history, or nothing held 30 days ago, a dash.
      const none = (why) => h('span.muted.home-none', { title: why, 'aria-label': why }, '\u2013');
      if (!s) return none('No history yet');
      if (s.first === 0n) return none('You did not hold this 30 days ago');
      const d = s.last - s.first;
      const title = s.since ? `Since ${dayMonth(s.since)}, when you first held it` : undefined;
      if (d === 0n) return h('span.muted', { title }, isAda ? '0.0%' : '0');
      if (isAda) {
        const pct = Number((d * 10000n) / (s.first || 1n)) / 100;
        return h(`span${d > 0n ? '.pos' : ''}`, { title }, `${d > 0n ? '+' : '−'}${Math.abs(pct).toFixed(1)}%`);
      }
      return h('span.muted', { title }, `${d > 0n ? '+' : ''}${qty(d, decimals).replace('-', '−')}`);
    };
    const row = (t) => {
      const isAda = t === 'ada';
      const name = isAda ? 'ADA' : tokenName(t);
      const about = isAda ? 'Cardano' : (t.name && t.name !== name ? t.name : '');
      const worth = isAda ? approx(app.fiat(all.lovelace)) : priceOf(t);
      return h(`tr${isAda ? '' : '.click'}`, isAda ? null : { tabIndex: 0, role: 'button', onclick: () => openToken(app, t), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openToken(app, t); } } },
        h('td', h('span.asset', mark(isAda ? '₳' : name.charAt(0).toUpperCase(), isAda),
          h('span.hold-name', h('b', name), about ? h('span.muted', about) : null,
            isAda ? null : detail(h('span.hold-policy.mono', `policy ${short(t.unit.slice(0, 56), 10, 6)}`))))),
        h('td.muted.hold-in', heldIn(isAda ? 'lovelace' : t.unit)),
        h('td.num', isAda ? ada(all.lovelace).slice(1) : qty(t.quantity, t.decimals)),
        h('td.num', worth ?? h('span.muted.hold-none', 'no price')),
        h('td.num', monthOf(isAda ? 'lovelace' : t.unit, isAda ? 6 : t.decimals, isAda)));
    };
    const rows = state.show === 'coins' ? ['ada', ...coins] : state.show === 'tokens' ? tokens : ['ada', ...coins, ...tokens];
    const filter = seg([{ value: 'all', label: 'All' }, { value: 'coins', label: 'Coins' }, { value: 'tokens', label: 'Tokens' }], state.show, (v) => { state.show = v; draw(); }, { label: 'Which holdings' });
    filter.id = 'hold-filter';
    const list = wallets();
    return box({ title: 'Holdings', id: 'hold', cls: 'lead', tools: [filter, h('a.btn.sm', { href: '/tokens?new=1' }, 'Make a token')] },
      rows.length
        ? h('div.scroll', h('table.hold',
          h('thead', h('tr', h('th', 'Asset'), h('th', 'Held in'), h('th.at-end', 'Balance'), h('th.at-end', 'Value'), h('th.at-end', '30 days'))),
          h('tbody', rows.map((t) => row(t)))))
        : h('div.none', 'You hold none of these.'),
      apart.length ? h('div.home-apart', h('span.muted', `${plural(apart.length, 'other token')} came unasked and ${apart.length === 1 ? 'is' : 'are'} kept apart.`), h('a', { href: '/tokens' }, 'Have a look')) : null,
      h('div.home-wallets', { id: 'wallets' },
        h('span.lbl', 'Wallets'),
        list.map((w) => h('a.home-wallet', { href: `/wallet?id=${encodeURIComponent(w.id)}`, title: isMine(w) ? undefined : 'Only watched, not in your total' },
          h('b', w.name),
          isMine(w) ? (w.label && w.label !== 'Cardafin Web Wallet' && w.label !== w.name ? h('span.muted', w.label) : null) : h('span.muted', 'watched'),
          h('span.num', app.walletMoney({ ...w, portfolio: { ...w.portfolio, lovelace: (isMine(w) ? mineIn(w) : BigInt(w.portfolio.lovelace ?? 0)).toString() } })),
          detail(h('span.mono', `${plural(w.stakeAccounts.length, 'account')} · ${short(w.stakeAccounts[0]?.rewardAddress ?? '', 12, 6)}`)))),
        h('button.linkbtn.home-add', { type: 'button', id: 'add-wallet', onclick: addWallet }, 'Add a wallet'),
        detail(h('a.home-every', { href: '/wallets?show=addresses' }, 'Every address'))));
  }

  // ---- recent activity -----------------------------------------------------------

  function lately() {
    const hist = state.lately;
    const now = new Date();
    const when = (ms) => {
      const d = new Date(ms);
      const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(ms).setHours(0, 0, 0, 0)) / 86_400_000);
      if (days === 0) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
      return days === 1 ? 'Yesterday' : dayMonth(ms);
    };
    let rows = [];
    if (hist?.items && state.words) {
      const { titleOf, mainAmount } = state.words;
      rows = hist.items.filter((i) => i.status !== 'waiting').slice(0, 7).map((i) => {
        const amount = mainAmount(i, hist.assets);
        return h('button.item.home-act', { type: 'button', onclick: () => openReceiptFor(app, i) },
          kindPill(i),
          h('span.what', h('span', titleOf(i, hist.assets)), h('span', [when(i.at), i.note].filter(Boolean).join(' · '))),
          h(`span.amt${amount.incoming ? '.pos' : ''}`, `${amount.text.replace(/^-/, '−')}${amount.more ? ` +${amount.more}` : ''}`));
      });
    }
    return box({ title: 'Recent activity', id: 'lately', cls: 'side', tools: h('a', { href: '/activity' }, 'View all') },
      !state.loaded ? h('div.box-body', skeleton(), skeleton(), skeleton())
        : rows.length ? h('div.items', rows)
          : h('div.empty', h('h3', 'Nothing yet'), h('p', 'What you send and receive shows here.')));
  }

  // ---- nothing yet -------------------------------------------------------------------

  function firstTime() {
    const p = everything();
    if (BigInt(p.lovelace) > 0n || holdingsOf(p).length || BigInt(app.wallets?.watching?.lovelace ?? 0) > 0n) return null;
    const name = app.profile?.username;
    const first = notice('accent', h('b', 'Your wallets are empty.'), ` To be paid, give someone ${name ? `your name, @${name}, or ` : ''}your address. `, h('a', { href: '/receive' }, 'Show my address'));
    first.classList.add('home-first');
    return first;
  }

  // ---- development only: add test money ---------------------------------------------------

  function testMoney() {
    if (!app.network.dev) return null;
    const accounts = wallets().flatMap((w) => w.stakeAccounts.map((a) => ({ value: a.rewardAddress, label: accountLabel(w.name, a, w.stakeAccounts.length) })));
    if (!accounts.length) return null;
    const to = h('select.select', { 'aria-label': 'Account' }, accounts.map((a) => h('option', { value: a.value }, a.label)));
    const amount = h('input.input.num', { 'aria-label': 'Amount', value: '1000', inputMode: 'decimal' });
    const what = h('select.select', { 'aria-label': 'Coin' }, h('option', { value: '' }, 'ADA'), (state.networkCoins ?? []).map((c) => h('option', { value: c.unit }, c.ticker)));
    const add = h('button.btn', { type: 'button' }, 'Add');
    add.addEventListener('click', () => busy(add, async () => {
      const n = Number(String(amount.value).replace(/,/g, ''));
      if (!(n > 0)) throw new Error('type an amount above zero');
      // A coin cannot travel alone: the network wants a little ADA with it.
      const body = what.value ? { rewardAddress: to.value, ada: 2, token: { unit: what.value, quantity: n } } : { rewardAddress: to.value, ada: n };
      const res = await fetch('/testnet/api/fund', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
      const answer = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(answer.error?.message ?? answer.error ?? 'could not add test money');
      toast(what.value ? `Added ${n.toLocaleString('en-US')} ${what.selectedOptions[0].textContent}, with ₳2.00 to carry it` : `Added ${ada(BigInt(Math.round(n * 1e6)))} of test money`);
      await refresh();
    }));
    return box({ title: 'Add test money', id: 'test-money', tools: pill('Development only', 'warn') },
      h('div.box-body', h('div.wl-fund', to, amount, what, add)));
  }

  // ---- all of it ------------------------------------------------------------------------

  function draw() {
    if (!wallets().length) {
      fill(root, h('section.box', h('div.empty',
        h('h3', 'Add your first wallet'),
        h('p', 'cardafin shows what is in your wallets and helps you pay people by name. It never holds your money: your keys stay in your wallet.'),
        h('div.row', h('button.btn.primary', { type: 'button', onclick: addWallet }, 'Add a wallet')),
        app.network.test ? h('p.small', 'This is a test network: the money on it is made up.') : null)));
      return;
    }
    const first = firstTime();
    fill(root, first, strip(), first ? testMoney() : null, looks(), h('div.split', hold(), lately()), chart(), first ? null : testMoney());
  }

  async function loadRest() {
    if (!wallets().length) { state.loaded = true; return; }
    const units = holdingsOf(everything()).map((t) => t.unit).slice(0, 12);
    const [look, lately_, words, coins, history] = await Promise.all([
      quiet(api('/v1/accounts/look')),
      quiet(api('/v1/accounts/history')),
      quiet(import('/receipt.mjs')),
      app.network.dev && !state.networkCoins ? quiet(api('/v1/explorer/assets')) : null,
      quiet(api(`/v1/accounts/balance-history?days=30${units.length ? `&units=${units.join(',')}` : ''}`)),
    ]);
    state.look = look;
    state.lately = lately_;
    state.words = words?.titleOf && words?.mainAmount ? words : null;
    state.history = history;
    state.historyFailed = !history;
    if (coins) state.networkCoins = coins.assets.filter((a) => a.ticker && a.kind === 'token');
    state.loaded = true;
  }

  async function refresh() {
    await app.reload();
    await loadRest();
    draw();
  }

  draw();
  loadRest().then(draw).catch((e) => toast(messageOf(e), { bad: true }));
  app.onChange(() => draw());
  onTokenChoice(() => draw());
  app.main.append(footer(app));
}
