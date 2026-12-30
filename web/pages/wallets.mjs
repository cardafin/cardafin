// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /wallets — everything you have, in one place. Three panes: the rail, your
// wallets with "All wallets" first, and what they hold together: the total,
// what needs a look, the balance graph, what happened lately, coins and
// tokens. /wallets?show=addresses is every address, as a list.

import { api, messageOf } from '/api.mjs';
import { shell } from '/shell.mjs';
import { h, fill, ada, qty, fiatText, short, modal, toast, seg, info, menuButton, coinMark, query, copyButton, saveFile, busy } from '/kit.mjs';
import { openToken, tokenMark, tokenName, onTokenChoice, setKept, apartOf } from '/token-window.mjs';
import { hasHistory } from '/pages/history-logic.mjs';
import { ABOUT_STAKED, ABOUT_USABLE, accountLabel, addWalletWindow, adaPlus, connectedNote, heaps, holdingsOf, openReceiptFor, percent, sums } from '/pages/wallets-parts.mjs';

const app = await shell('wallets');
const quiet = (promise, fallback = null) => promise.catch(() => fallback);

const RANGES = [{ value: 30, label: 'Month' }, { value: 182, label: '6 months' }, { value: 365, label: 'Year' }];
const COLOURS = ['var(--accent)', '#b0672f', 'var(--pos)', '#7a5aa8', 'var(--warn)', 'var(--muted)'];

const state = {
  look: null,          // { items, unasked }
  lately: null,        // GET /v1/accounts/history: { items, assets }
  words: null,         // receipt.mjs, for the same words History uses
  activity: null,      // the older list, used when History is not there
  history: null,       // the balance history for `days` and the units in the graph
  historyFailed: false,
  days: 30,
  extra: [],           // units put in the graph, beside ADA (and Everything)
  hidden: new Set(),   // 'all' | 'lovelace' | unit: series taken out with ✕
  show: 'coins',       // what the figures at the top list: coins or tokens
  networkCoins: null,  // dev: what "Add test money" can add
};
const first = query.get('graph');
if (first && /^[0-9a-f]{56,120}$/.test(first)) state.extra.push(first);

const listPane = h('section.box.side.wl-list');
const mainPane = h('section.box.lead.wl-main');
app.main.append(h('div.split.wl-panes', listPane, mainPane));

const wallets = () => app.wallets?.wallets ?? [];
const everything = () => app.wallets?.portfolio ?? { lovelace: '0', lockedLovelace: '0', tokens: [], nfts: [] };
const provenAccounts = () => wallets().flatMap((w) => w.stakeAccounts.filter((a) => a.yours ?? a.linked).map((a) => ({ ...a, wallet: w })));
const known = () => new Map([everything(), ...wallets().map((w) => w.portfolio)].flatMap((p) => holdingsOf(p)).map((t) => [t.unit, t]));
const unasked = () => new Set(state.look?.unasked ?? []);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/** A portfolio's worth in lovelace: its ADA, and the tokens the rates know a price for. */
const worthAll = (p) => holdingsOf(p).reduce((n, t) => n + app.tokenLovelace(t.unit, t.quantity), BigInt(p.lovelace ?? 0));
const priceOf = (t) => { const l = app.tokenLovelace(t.unit, t.quantity); return l > 0n ? app.fiat(l) : 'no price'; };

// ---- the list pane ---------------------------------------------------------------------

/** A wallet is yours when cardafin has proof of one of its accounts (the server's one rule, `yours`); otherwise it is only watched. */
const isMine = (w) => w.stakeAccounts.some((a) => a.yours ?? a.linked);
/** What is yours in a wallet: everything in it, less what is in accounts only watched. */
const mineIn = (w) => BigInt(w.portfolio.lovelace ?? 0) - BigInt(w.watchingLovelace ?? 0);

function drawList() {
  const all = everything();
  const mine = wallets().filter(isMine);
  const watched = wallets().filter((w) => !isMine(w));
  const accounts = mine.reduce((n, w) => n + w.stakeAccounts.filter((a) => a.yours ?? a.linked).length, 0);
  const row = (href, current, name, sub, portfolio, money) => {
    const others = holdingsOf(portfolio).length;
    return h('a.item', { href, 'aria-current': current ? 'true' : undefined },
      h('span.what', h('b', name), h('span', sub)),
      h('span.amt', h('span', money), h('small', app.convert ? adaPlus(portfolio) : `${app.fiat(worthAll(portfolio))}${others ? ' in all' : ''}`)));
  };
  fill(listPane,
    h('div.box-head', h('h1', 'Wallets')),
    wallets().length ? h('div.items',
      row('/wallets', true, 'All wallets', `${plural(mine.length, 'wallet')}, ${plural(accounts, 'account')}`, all, app.money(app.convert ? worthAll(all) : all.lovelace)),
      mine.map((w) => row(`/wallet?id=${encodeURIComponent(w.id)}`, false, w.name, plural(w.stakeAccounts.length, 'account'), w.portfolio, app.walletMoney({ ...w, portfolio: { ...w.portfolio, lovelace: mineIn(w).toString() } }))),
      // Shown apart: cardafin has no proof these are yours, so they are in no total and nothing is paid from them.
      watched.length ? h('div.wl-watched', h('b', 'Only watched'), h('span.muted', 'Not in your total.')) : null,
      watched.map((w) => row(`/wallet?id=${encodeURIComponent(w.id)}`, false, w.name, `${plural(w.stakeAccounts.length, 'account')}, only watched`, w.portfolio, app.walletMoney(w)))) : null,
    h('div.box-body',
      h('div', h('button.btn', { type: 'button', onclick: addWallet }, 'Add a wallet')),
      wallets().length ? connectedNote() : null,
      wallets().length ? h('a', { href: '/wallets?show=addresses' }, 'Every address, as a list') : null));
}

function addWallet() {
  addWalletWindow(app, async (result) => {
    await refresh();
    if (result?.wallet?.id && wallets().length === 1) location.href = `/wallet?id=${encodeURIComponent(result.wallet.id)}`;
  });
}

// ---- the balance at the top ------------------------------------------------------------

function figure(label, value, under, onclick) {
  return h(onclick ? 'button.stat.big.wl-fig' : 'div.stat.big.wl-fig', onclick ? { type: 'button', onclick } : null, h('span', label), h('b', value), under ? h('small', under) : null);
}

function balance() {
  const all = everything();
  const { coins, tokens } = heaps(all, unasked());
  const s = sums(all, provenAccounts().map((a) => ({ lovelace: a.lovelace, rewardsLovelace: a.rewardsLovelace, staked: Boolean(a.poolTicker) })));
  const open = (t) => () => openToken(app, t, { onGraph: putInGraph });
  const which = menuButton(state.show === 'coins' ? 'Coins' : 'Tokens', [
    { label: `Coins (${coins.length + 1})`, onclick: () => { state.show = 'coins'; drawMain(); } },
    { label: `Tokens (${tokens.length})`, onclick: () => { state.show = 'tokens'; drawMain(); } },
  ], 'btn');
  const list = state.show === 'coins' ? coins : tokens;
  // With Convert on, the row is about worth: only what has a price is beside ADA.
  const shown = (app.convert ? list.filter((t) => app.tokenLovelace(t.unit, t.quantity) > 0n) : list).slice(0, 5);
  const figures = h('div.wl-figs',
    figure('ADA', ada(all.lovelace), app.fiat(all.lovelace)),
    shown.map((t) => figure([tokenName(t), apartOf(list, t)], qty(t.quantity, t.decimals), priceOf(t), open(t))),
    list.length > shown.length && !app.convert ? h('a.wl-more', { href: '/tokens' }, `${list.length - shown.length} more`) : null,
    h('span.wl-which', which));
  if (app.convert) figures.classList.add('small');

  const currency = h('select.select.auto', { 'aria-label': 'Currency', onchange: (e) => { const sel = document.querySelector('.rail-convert select'); if (sel) { sel.value = e.target.value; sel.dispatchEvent(new Event('change')); } } },
    Object.keys(app.rates.ada).map((c) => h('option', { value: c, selected: c === app.currency }, c)));

  return h('div.box-body.wl-balance',
    app.convert ? h('div.stack.tight', h('div.wl-total', h('b', app.fiat(worthAll(all))), currency), h('span.muted', 'Everything together')) : null,
    figures,
    h('div.stats',
      h('div.stat', h('span', 'ADA you can use ', info(ABOUT_USABLE)), h('b', ada(s.usable))),
      h('div.stat', h('span', 'Staked ', info(ABOUT_STAKED)), h('b', percent(s.stakedPercent))),
      h('div.stat', h('span', 'Rewards'), h('b', ada(s.rewards), app.convert && s.rewards > 0n ? h('small.muted.wl-aside', ` ${app.fiat(s.rewards)}`) : null))),
    h('p.wl-say', 'Your money is in your own wallets. cardafin shows it, and only your wallet can move it. ',
      app.network.test ? h('b', `This is a test network: the money is made up${app.rates.source === 'made-up' ? ', and so are the rates' : ''}.`) : null));
}

// ---- needs a look ----------------------------------------------------------------------

function lookRow(item) {
  const where = item.first ? accountLabel(item.first.walletName, item.first) : '';
  const to = item.first ? `/wallet?id=${encodeURIComponent(item.first.walletId)}&show=${encodeURIComponent(item.first.rewardAddress)}&do=pool` : '/receive';
  const many = (n) => (n === 1 ? '1 account earns' : `${n} accounts earn`);
  const say = {
    saturated: () => [`${many(item.count)} less than ${item.count === 1 ? 'it' : 'they'} could`, `Too much is staked with ${item.count === 1 ? 'its pool' : 'their pools'}. ${item.count === 1 ? 'It' : 'The first'} is ${where}, with ${item.pool}.`, 'Change pool'],
    retiring: () => [`${item.count === 1 ? '1 account is' : `${item.count} accounts are`} with a pool that is closing`, `${item.pool} closes in epoch ${item.epoch}, and earns nothing after that. ${item.count === 1 ? 'It' : 'The first'} is ${where}.`, 'Change pool'],
    waiting: () => [`${item.count === 1 ? '1 address is' : `${item.count} addresses are`} waiting to be paid`, item.note ?? 'You took them to share, and nothing has arrived yet.', 'See them'],
    unstaked: () => [`${ada(item.lovelace)} could earn a little more`, `It is in ${where}, and not staked${item.count > 1 ? `; so ${item.count === 2 ? 'is 1 more account' : `are ${item.count - 1} more accounts`}` : ''}. Staked, you can still spend it at any time.`, 'Choose a pool'],
  }[item.kind]?.();
  if (!say) return null;
  return h('div.wl-look', h(`i.dot.${item.tone === 'warn' ? 'warn' : 'off'}`), h('div.stack.tight', h('h3', say[0]), h('p.muted', say[1])), h('a.btn', { href: to }, say[2]));
}

function needsLook() {
  const items = (state.look?.items ?? []).map(lookRow).filter(Boolean);
  if (!items.length) return null;
  return h('section.box-body', h('div.row', h('h2', 'Needs a look ', h('span.count', String(items.length)))), h('div.wl-looks', items));
}

// ---- the balance graph -----------------------------------------------------------------

const dayMonth = (ms) => { const d = new Date(ms); return `${d.getDate()} ${d.toLocaleDateString('en-US', { month: 'short' })}`; };
const axisText = (v) => (Math.abs(v) >= 10_000 ? `${+(v / 1000).toFixed(1)}k` : Math.abs(v) >= 10 || v === 0 ? Math.round(v).toLocaleString('en-US') : String(+v.toPrecision(2)));

/** A round top for an axis from 0: four equal steps that end at or above `max`. */
function niceTop(max) {
  if (!(max > 0)) return 4;
  const step = max / 4;
  const pow = 10 ** Math.floor(Math.log10(step));
  const nice = [1, 1.25, 2, 2.5, 5, 10].find((m) => m * pow >= step) * pow;
  return nice * 4;
}

/** The lines the graph draws now: [{ id, name, colour, values, unit, text(v) }]. */
function seriesNow() {
  const points = state.history?.points ?? [];
  const k = known();
  const rate = app.rates.ada[app.currency] ?? 0;
  const out = [];
  const adaOf = (p) => Number(BigInt(p.assets.lovelace ?? 0)) / 1e6;
  if (app.convert) {
    const priced = (state.history?.units ?? []).filter((u) => u !== 'lovelace' && app.rates.tokens?.[u]);
    out.push({ id: 'all', name: 'Everything', unit: app.currency, values: points.map((p) => (adaOf(p) + priced.reduce((n, u) => n + Number(app.tokenLovelace(u, p.assets[u] ?? 0)) / 1e6, 0)) * rate), text: (v, o) => fiatText(v, app.currency, o) });
    out.push({ id: 'lovelace', name: 'ADA', unit: app.currency, values: points.map((p) => adaOf(p) * rate), text: (v, o) => fiatText(v, app.currency, o) });
  } else {
    out.push({ id: 'lovelace', name: 'ADA', unit: 'ADA', values: points.map(adaOf), text: (v, o) => ada(BigInt(Math.round(v * 1e6)), o) });
  }
  for (const unit of state.extra) {
    const t = k.get(unit) ?? { unit, name: short(unit, 6, 4), decimals: 0 };
    const scale = 10 ** (t.decimals ?? 0);
    const price = app.convert ? app.rates.tokens?.[unit] : undefined;
    out.push(price
      ? { id: unit, name: tokenName(t), unit: app.currency, values: points.map((p) => (Number(p.assets[unit] ?? 0) * price / 1e6) * rate), text: (v, o) => fiatText(v, app.currency, o) }
      : { id: unit, name: tokenName(t), unit: tokenName(t), values: points.map((p) => Number(p.assets[unit] ?? 0) / scale), text: (v, o) => `${o?.sign && v > 0 ? '+' : ''}${v.toLocaleString('en-US', { maximumFractionDigits: 2 })} ${tokenName(t)}` });
  }
  const shown = out.filter((s) => !state.hidden.has(s.id));
  (shown.length ? shown : out.slice(0, 1)).forEach((s, i) => { s.colour = COLOURS[i % COLOURS.length]; });
  return shown.length ? shown : out.slice(0, 1);
}

function drawChart(series, points) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 1000, H = 300;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `${series.map((s) => s.name).join(', ')} over time`);
  const make = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [key, v] of Object.entries(attrs)) { if (key === 'style') n.style.cssText = v; else n.setAttribute(key, v); } svg.append(n); return n; };
  for (let i = 0; i <= 4; i++) make('line', { class: 'axis', x1: 0, x2: W, y1: (H * i) / 4, y2: (H * i) / 4, 'vector-effect': 'non-scaling-stroke' });
  // One axis when every line is in the same unit; otherwise each line fills the height on its own scale.
  const oneAxis = series.every((s) => s.unit === series[0].unit);
  const sharedTop = niceTop(Math.max(...series.flatMap((s) => s.values), 0));
  const n = points.length;
  series.forEach((s, i) => {
    const top = oneAxis ? sharedTop : niceTop(Math.max(...s.values, 0));
    const xy = s.values.map((v, j) => `${((j / Math.max(1, n - 1)) * W).toFixed(1)},${(H - (Math.max(0, v) / top) * H).toFixed(1)}`);
    if (i === 0) make('path', { class: 'ar', d: `M${xy.join('L')}L${W},${H}L0,${H}Z` });
    make('path', { class: 'ln', d: `M${xy.join('L')}`, style: `stroke:${s.colour}`, 'vector-effect': 'non-scaling-stroke' });
  });
  const top = oneAxis ? sharedTop : niceTop(Math.max(...series[0].values, 0));
  const marks = n < 2 ? [] : [0, 1, 2, 3].map((i) => points[Math.round((i * (n - 1)) / 3)].at);
  return h('div.wl-chart',
    h('div.wl-chart-y', [4, 3, 2, 1, 0].map((i) => h('span', axisText((top * i) / 4)))),
    h('div.wl-chart-plot', svg),
    h('div.wl-chart-x', marks.map((at) => h('span', dayMonth(at)))));
}

function putInGraph(token) {
  if (!state.extra.includes(token.unit)) state.extra.push(token.unit);
  state.hidden.delete(token.unit);
  loadHistory().then(() => { drawMain(); document.getElementById('graph')?.scrollIntoView({ block: 'center' }); });
}

function graph() {
  const range = seg(RANGES, state.days, async (days) => { state.days = Number(days); await loadHistory(); drawMain(); }, { label: 'How far back' });
  const head = (...parts) => h('div.row.wl-graph-head', parts, range);
  if (state.historyFailed) return h('section.box-body', { id: 'graph' }, head(h('h2.grow', 'Over time')), h('p.none', 'The graph cannot be drawn on this network yet.'));
  if (!state.history) return h('section.box-body', { id: 'graph' }, head(h('h2.grow', 'Over time')), h('div.wl-chart-plot.skel'));
  const points = state.history.points;
  // Nothing ever came in: a flat line on a made-up axis says nothing. One line says what to do next.
  if (!hasHistory(points)) return h('section.box-body', { id: 'graph' }, h('div.row', h('h2', 'Over time')), h('p.none', 'Nothing here yet. ', h('a', { href: '/receive' }, 'Receive'), ' shows your address.'));
  const series = seriesNow();
  const lead = series[0];
  const change = lead.values.at(-1) - lead.values[0];
  const k = known();
  const addable = () => holdingsOf(everything()).filter((t) => !state.extra.includes(t.unit)).slice(0, 12)
    .map((t) => ({ label: tokenName(t), onclick: () => putInGraph(t) }))
    .concat([...state.hidden].map((id) => ({ label: id === 'all' ? 'Everything' : id === 'lovelace' ? 'ADA' : tokenName(k.get(id) ?? { unit: id }), onclick: () => { state.hidden.delete(id); drawMain(); } })));
  const canAdd = addable().length > 0;
  const adder = (label) => (canAdd ? menuButton(label, addable, 'linkbtn') : null);
  const remove = (s) => () => {
    if (state.extra.includes(s.id)) state.extra = state.extra.filter((u) => u !== s.id); else state.hidden.add(s.id);
    drawMain();
  };
  const chips = series.length > 1
    ? h('div.wl-chips', series.map((s) => h('span.wl-chip', h('i', { style: { background: s.colour } }), h('b', s.name), h('button.close', { type: 'button', 'aria-label': `Take ${s.name} out of the graph`, onclick: remove(s) }, '×'))), adder('+ Add'))
    : h('div', adder('+ Compare with a coin'));
  const mixed = !series.every((s) => s.unit === lead.unit);
  return h('section.box-body', { id: 'graph' },
    head(
      h('h2', app.convert && lead.id === 'all' ? `Everything in ${app.currency}` : lead.name),
      h(`span.num.${change < 0 ? 'neg' : 'pos'}`, change === 0 ? 'No change' : lead.text(change, { sign: true })),
      h('span.muted.grow', `since ${dayMonth(state.history.from)} ${new Date(state.history.from).getFullYear()}`)),
    drawChart(series, points),
    chips,
    mixed ? h('p.muted.wl-fine', `The numbers at the side are for ${lead.name}. Every other line is drawn to its own height.`) : null,
    app.convert ? h('p.muted.wl-fine', `Earlier days are shown at today's rate${app.rates.source === 'made-up' ? ', which is made up' : ''}.`) : null,
    state.history.complete ? null : h('p.muted.wl-fine', 'There is more history than could be read, so the graph starts later than you asked.'));
}

// ---- lately ------------------------------------------------------------------------------

function amountOf(item) {
  const k = known();
  const sign = item.direction === 'sent' ? '-' : item.direction === 'received' ? '+' : '';
  const units = Object.keys(item.assets).filter((u) => u !== 'lovelace');
  const lovelace = item.assets.lovelace;
  if (lovelace) return `${sign}${ada(lovelace)}${units.length ? ` +${units.length}` : ''}`;
  const t = k.get(units[0]);
  if (!units.length) return '';
  return `${sign}${t ? `${tokenName(t)} ${qty(item.assets[units[0]], t.decimals)}` : '1 token'}${units.length > 1 ? ` +${units.length - 1}` : ''}`;
}

/** The five newest things, as rows: from History when it is there, else from payments made through cardafin. */
function latelyRows() {
  const hist = state.lately;
  if (hist?.items && state.words) {
    const { titleOf, mainAmount, whereOf } = state.words;
    return hist.items.filter((i) => i.status !== 'waiting').slice(0, 5).map((i) => {
      const amount = mainAmount(i, hist.assets);
      const lead = i.kind === 'payment' ? (i.direction === 'in' ? 'From ' : i.direction === 'out' ? 'To ' : '') : '';
      return { item: i, at: i.at, title: `${lead}${titleOf(i, hist.assets)}`, where: whereOf(i), text: `${amount.text}${amount.more ? ` +${amount.more}` : ''}`, incoming: amount.incoming, lovelace: amount.unit === 'lovelace' ? amount.lovelace : 0n };
    });
  }
  const title = (i) => (i.direction === 'sent' ? `To ${i.counterpart}` : i.direction === 'received' ? `From ${i.counterpart}` : `Moved to ${i.counterpart}`);
  return (state.activity?.items ?? []).filter((i) => i.status === 'paid').slice(0, 5)
    .map((i) => ({ item: i, at: i.paidAt ?? i.createdAt, title: title(i), where: '', text: amountOf(i), incoming: i.direction === 'received', lovelace: BigInt(i.assets.lovelace ?? 0) }));
}

function lately() {
  const rows = latelyRows();
  const abs = (n) => (n < 0n ? -n : n);
  return h('section.box-body',
    h('div.row', h('h2.grow', 'Lately'), h('a', { href: '/history' }, 'All in History')),
    rows.length
      ? h('div.items', rows.map((r) => h('button.item.wl-late', { type: 'button', onclick: () => openReceiptFor(app, r.item) },
          h('span.muted', dayMonth(r.at)),
          h('b.clip', r.title),
          h('span.muted.clip', r.where),
          h('span.stack.tight', h(`span.amt${r.incoming ? '.pos' : ''}`, r.text), r.lovelace !== 0n ? h('span.amt.muted', app.fiat(abs(r.lovelace))) : null))))
      : h('p.none', 'Nothing has happened yet.'));
}

// ---- coins and tokens --------------------------------------------------------------------

function holdings() {
  const all = everything();
  const { coins, tokens, apart } = heaps(all, unasked());
  const open = (t) => () => openToken(app, t, { onGraph: putInGraph });
  const coinRow = (mark, name, amount, under, onclick) => h(onclick ? 'button.item.wl-coin' : 'div.item.wl-coin', onclick ? { type: 'button', onclick } : null,
    h('span.asset', mark, h('b', name)), h('span.stack.tight', h('span.amt', amount), h('span.amt.muted', under)));
  const cards = tokens.slice(0, 8);
  const apartLocked = apart.length;
  return [
    h('section.box-body',
      h('div.row', h('h2.grow', 'Coins and tokens'), h('a', { href: '/tokens?new=1' }, 'Create token'), h('a', { href: '/tokens' }, 'All tokens')),
      h('div.wl-hold',
        h('div.items',
          coinRow(coinMark('lovelace'), 'ADA', ada(all.lovelace), app.fiat(all.lovelace)),
          coins.map((t) => coinRow(coinMark(t), [tokenName(t), apartOf(coins, t)], qty(t.quantity, t.decimals), priceOf(t), open(t)))),
        tokens.length
          ? h('div.wl-cards', cards.map((t) => h('button.wl-card', { type: 'button', onclick: open(t) },
              tokenMark(t, 'card'), BigInt(t.quantity) > 1n ? h('span.wl-badge.num', qty(t.quantity, t.decimals)) : null, h('span.clip', t.name))),
              tokens.length > cards.length ? h('a.wl-card.more', { href: '/tokens' }, `${tokens.length - cards.length} more`) : null)
          : h('p.muted', 'No NFTs or other tokens yet.'))),
    apartLocked ? h('section.box-body.wl-apart',
      h('div.stack.tight', h('h3', `${plural(apartLocked, 'other')} came unasked`), h('p.muted', 'Kept apart from your tokens, so they are not in the way.')),
      h('button.linkbtn', { type: 'button', onclick: () => lookAtApart(apart) }, 'Have a look')) : null,
  ];
}

function lookAtApart(apart) {
  const m = modal({ title: 'Came unasked', body: [] });
  m.el.classList.add('tokwin');
  fill(m.body,
    h('p.muted', 'Someone sent these without you asking. They are yours, and they cost you nothing. Keep the ones you want with your tokens.'),
    h('div.items', apart.map((t) => h('div.item',
      h('button.linkbtn.asset', { type: 'button', onclick: () => { m.close(); openToken(app, t, { onGraph: putInGraph }); } }, tokenMark(t, 'sm'), h('span.clip', t.name)),
      h('span.row', h('span.num.muted', qty(t.quantity, t.decimals)), h('button.btn.sm', { type: 'button', onclick: () => { setKept(t.unit, true); m.close(); toast(`${t.name} is with your tokens now`); } }, 'Keep'))))));
}

// ---- a wallet with nothing in it yet: what to do next -------------------------------------

function firstTime() {
  const p = app.wallets?.portfolio;
  if (!p || BigInt(p.lovelace) > 0n || p.tokens?.length || p.nfts?.length || BigInt(app.wallets?.watching?.lovelace ?? 0) > 0n) return null;
  return h('section.note.wl-first',
    h('p', h('b', 'Nothing in your wallets yet.'), ` To be paid, give someone your ${app.profile?.username ? `username, @${app.profile.username}, or your ` : ''}address.`),
    h('div.row', h('a.btn.primary', { href: '/receive' }, 'Show my address')));
}

// ---- development only: add test money ----------------------------------------------------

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
  return h('section.box-body',
    h('div.row', h('h3', h('span.tag.warn', 'Development only'), ' Add test money')),
    h('div.wl-fund', to, amount, what, add));
}

// ---- every address, as a list ------------------------------------------------------------

const addresses = { data: null, filter: 'all', wallet: '' };

// (The same filters and file as the old /tracked page, which cannot be imported: it draws itself.)
const funded = (r) => BigInt(r.lovelace) > 0n || r.tokens + r.nfts > 0 || BigInt(r.rewardsLovelace ?? 0) > 0n;
const FILTERS = {
  all: ['All', () => true],
  used: ['Used', (r) => r.status === 'used' || r.status === 'used-empty'],
  funded: ['With money', funded],
  enterprise: ['Enterprise', (r) => r.kind.startsWith('enterprise')],
  change: ['Change', (r) => r.kind === 'change' || r.kind === 'enterprise-change'],
  stake: ['Stake', (r) => r.kind === 'stake'],
  found: ['Found further down', (r) => r.where === 'found'],
};
const filterRows = (rows, { filter, wallet }) => rows.filter((r) => (FILTERS[filter] ?? FILTERS.all)[1](r) && (!wallet || r.walletId === wallet));
const exact = (lovelace) => { const n = BigInt(lovelace ?? 0); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`; };
/** One cell of the file: quoted when it must be, and never read as a formula by a spreadsheet. */
function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
const toCsv = (rows) => [['wallet', 'account', 'kind', 'path', 'address', 'status', 'where', 'ada', 'rewards_ada', 'tokens', 'stake_address'],
  ...rows.map((r) => [r.walletName, r.accountIndex ?? '', r.kind, r.path ?? '', r.address, r.status, r.where, exact(r.lovelace), exact(r.rewardsLovelace), r.tokens + r.nfts, r.rewardAddress])]
  .map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';

async function drawAddresses() {
  fill(mainPane, h('div.box-head', h('h2', 'Every address'), h('a', { href: '/wallets' }, 'Back to all wallets')), h('div.box-body', h('p.muted', 'Reading every address…')));
  addresses.data ??= await quiet(api('/v1/accounts/tracked'));
  const data = addresses.data;
  if (!data) return fill(mainPane.lastChild, h('p.none', 'The list cannot be read right now.'));
  const KIND = { stake: 'Stake', receive: 'Receive', change: 'Change', enterprise: 'Enterprise', 'enterprise-change': 'Enterprise change', base: 'Receive or change' };
  const STATUS = { registered: 'Staking', 'not-registered': 'Not staking', used: 'Holds money', 'used-empty': 'Used, empty now', unused: 'Not used yet' };
  const body = h('div.box-body');
  const paint = () => {
    const rows = filterRows(data.rows, addresses);
    const shown = rows.slice(0, 400);
    fill(body,
      h('p.muted', `${plural(data.accounts, 'account')}, ${plural(data.used, 'address', 'addresses')} used, ${data.funded.toLocaleString('en-US')} with money. All of them are yours; Send and Receive choose the right one for you.`),
      h('div.row.spread',
        seg(Object.keys(FILTERS).map((value) => ({ value, label: FILTERS[value][0] })), addresses.filter, (v) => { addresses.filter = v; paint(); }, { label: 'Which addresses' }),
        h('div.row',
          h('select.select.auto', { 'aria-label': 'Wallet', onchange: (e) => { addresses.wallet = e.target.value; paint(); } }, h('option', { value: '' }, 'All wallets'), wallets().map((w) => h('option', { value: w.id, selected: w.id === addresses.wallet }, w.name))),
          h('button.btn', { type: 'button', onclick: () => saveFile('cardafin-addresses.csv', toCsv(rows), 'text/csv') }, 'Save as a file'))),
      h('div.scroll', h('table.dense.wl-addr',
        h('thead', h('tr', h('th', 'Wallet'), h('th', 'Kind'), h('th', 'Path'), h('th', 'Address'), h('th', 'Now'), h('th.at-end', '₳'))),
        h('tbody', shown.map((r) => h('tr',
          h('td', accountLabel(r.walletName, r)), h('td', KIND[r.kind] ?? r.kind), h('td.mono', r.path ?? ''),
          h('td.mono.nowrap', short(r.address, 16, 8), ' ', copyButton(r.address, 'Copy', 'linkbtn')),
          h('td', `${STATUS[r.status] ?? r.status}${r.tokens + r.nfts ? `, ${plural(r.tokens + r.nfts, 'token')}` : ''}${r.where === 'found' ? ', found further down' : ''}`),
          h('td.num', r.kind === 'stake' ? (BigInt(r.rewardsLovelace) > 0n ? `${ada(r.rewardsLovelace)} rewards` : '') : BigInt(r.lovelace) > 0n ? ada(r.lovelace) : '')))))),
      rows.length > shown.length ? h('p.muted', `The first ${shown.length} of ${rows.length.toLocaleString('en-US')}. The file has them all.`) : null,
      rows.length ? null : h('p.none', 'No address fits.'));
  };
  if (query.get('wallet')) addresses.wallet = query.get('wallet');
  paint();
  fill(mainPane, mainPane.firstChild, body);
}

// ---- putting it together -----------------------------------------------------------------

function drawMain() {
  if (query.get('show') === 'addresses' && wallets().length) return drawAddresses();
  if (!wallets().length) {
    return fill(mainPane,
      h('div.box-head', h('h2', 'All wallets')),
      h('div.box-body',
        h('p.muted', 'Add a wallet to see what is in it. cardafin shows your money and never holds it: your keys stay in your wallet, and only your wallet can move anything.'),
        h('div', h('button.btn.primary', { type: 'button', onclick: addWallet }, 'Add a wallet')),
        app.network.test ? h('p.muted', 'This is a test network: the money on it is made up.') : null));
  }
  const first = firstTime();
  fill(mainPane,
    h('div.box-head', h('h2', 'All wallets'), h('a.btn.primary', { href: '/send' }, 'Send'), h('a.btn', { href: '/receive' }, 'Receive')),
    // With nothing yet, what to do next comes first (and, in development, the test money with it).
    first ? h('div.box-body', first) : null, first ? testMoney() : null, balance(), needsLook(), graph(), lately(), holdings(), first ? null : testMoney());
}

async function loadHistory() {
  const units = [...new Set([...state.extra, ...(app.convert ? Object.keys(app.rates.tokens ?? {}).filter((u) => known().has(u)) : [])])].slice(0, 12);
  try {
    state.history = await api(`/v1/accounts/balance-history?days=${state.days}${units.length ? `&units=${units.join(',')}` : ''}`);
    state.historyFailed = false;
  } catch {
    state.history = null;
    state.historyFailed = true;
  }
}

async function loadRest() {
  if (!wallets().length) return;
  const [look, lately, words, coins] = await Promise.all([
    quiet(api('/v1/accounts/look')),
    quiet(api('/v1/accounts/history')),
    quiet(import('/receipt.mjs')),
    app.network.dev && !state.networkCoins ? quiet(api('/v1/explorer/assets')) : null,
    loadHistory(),
  ]);
  state.look = look;
  state.lately = lately;
  state.words = words?.titleOf && words?.mainAmount && words?.whereOf ? words : null;
  // Without History (or its words), what was paid through cardafin is still known.
  if (!state.lately?.items || !state.words) state.activity = await quiet(api('/v1/accounts/activity'));
  if (coins) state.networkCoins = coins.assets.filter((a) => a.ticker && a.kind === 'token');
}

async function refresh() {
  addresses.data = null;
  await app.reload();
  drawList();
  await loadRest();
  drawMain();
}

drawList();
drawMain();
loadRest().then(drawMain).catch((e) => toast(messageOf(e), { bad: true }));
app.onChange(() => { drawList(); if (query.get('show') !== 'addresses') loadHistory().then(drawMain); drawMain(); });
onTokenChoice(() => { drawList(); drawMain(); });
window.addEventListener('popstate', drawMain);
