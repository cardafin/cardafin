// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer: the network as anyone may see it, in boxes of dense tables.
// One page, the view in the query string: /explorer (overview), ?view=blocks|txs|tokens|pools, and one
// detail view each for ?tx= ?block= ?address= ?stake= ?token= ?pool=.
// ?q= searches and goes straight to what it finds. Public data only: the
// page never asks who you are (the rail does, to draw itself).

import { api, messageOf } from '../api.mjs';
import { h, fill, ada, qty, short, ago, dateTime, fillBar, coinMark, copyButton, info, box, pill, detail, notice } from '../kit.mjs';
import { shell } from '../shell.mjs';

// ---- pure parts (tested in explorer.test.mjs) ---------------------------

export const TABS = [
  { view: 'overview', label: 'Overview', href: '/explorer' },
  { view: 'blocks', label: 'Blocks', href: '/explorer?view=blocks' },
  { view: 'txs', label: 'Transactions', href: '/explorer?view=txs' },
  { view: 'tokens', label: 'Tokens', href: '/explorer?view=tokens' },
  { view: 'pools', label: 'Pools', href: '/explorer?view=pools' },
];

const DETAILS = ['tx', 'block', 'address', 'stake', 'token', 'pool'];
const TAB_OF = { tx: 'txs', block: 'blocks', token: 'tokens', pool: 'pools' };
export const KIND_NAMES = { payment: 'Payment', mint: 'Mint', faucet: 'Faucet', return: 'Return', delegation: 'Staking' };

/** What a query string asks for: { view, id, tab }. `?asset=` is the old name of `?token=`. */
export function routeOf(search) {
  const q = new URLSearchParams(search);
  for (const kind of DETAILS) {
    const id = (q.get(kind) ?? (kind === 'token' ? q.get('asset') : null) ?? '').trim();
    if (id) return { view: kind, id, tab: TAB_OF[kind] ?? null };
  }
  const text = (q.get('q') ?? '').trim();
  if (text) return { view: 'search', id: text, tab: null };
  const view = q.get('view');
  if (TABS.some((t) => t.view === view) && view !== 'overview') return { view, id: null, tab: view, other: q.get('kind') === 'other' };
  return { view: 'overview', id: null, tab: 'overview' };
}

/** Where one thing lives: hrefOf('tx', hash). A search hit's "asset" is a token here. */
export function hrefOf(kind, id) {
  return `/explorer?${kind === 'asset' ? 'token' : kind}=${encodeURIComponent(id)}`;
}

/** What a person typed, as the search wants it: "2,162,735" is a block number. */
export function searchText(text) {
  const t = String(text ?? '').trim();
  return /^\d{1,3}(,\d{3})+$/.test(t) ? t.replace(/,/g, '') : t;
}

/**
 * The one hit to go straight to: the only one, or the only one that is exactly
 * what was typed (an id, a ticker, a whole name). Otherwise none: show the list.
 */
export function bestHit(text, hits) {
  if (hits.length <= 1) return hits[0] ?? null;
  const t = String(text).trim().toLowerCase();
  const exact = hits.filter((hit) => {
    const label = String(hit.label ?? '').toLowerCase();
    return String(hit.id).toLowerCase() === t || label === t || label.startsWith(`${t} · `);
  });
  return exact.length === 1 ? exact[0] : null;
}

/** "Judy · account 0 · enterprise receive 5" → "Judy · account 0": who, not which address. */
export function personOf(label) {
  return label ? label.replace(/ · (enterprise )?(receive|change|address)( \d+)?$/, '') : label;
}

/** A name when names are on and there is one, else the address, shortened. */
export function ownerName(owner, label, names = true) {
  return names && label ? personOf(label) : short(owner, owner.startsWith('stake') ? 14 : 13, 6);
}

/** Two sides trading in one transaction: several spenders, and everything went back to them. */
export function isSwap(tx) {
  return tx.kind === 'payment' && tx.movement.from.length >= 2 && tx.movement.to.length === 0;
}

/** One line for who was in it: "Grace → Heidi", "Timo ↔ Dina", "Faucet → Ivan". */
export function whoLine(tx, names = true) {
  const name = (p) => ownerName(p.owner, p.label, names);
  const list = (people) => {
    const all = people.map(name);
    return all.length <= 2 ? all.join(', ') : `${all[0]}, ${all[1]} +${all.length - 2}`;
  };
  const { from, to } = tx.movement;
  if (tx.kind === 'faucet' || (tx.kind === 'mint' && tx.inputs === 0)) return to.length ? `Faucet → ${list(to)}` : 'Faucet';
  if (tx.kind === 'return') return `${list(from)} → Faucet`;
  if (isSwap(tx)) return `${name(from[0])} ↔ ${list(from.slice(1))}`;
  if (!to.length) return list(from) || 'The network';
  return `${list(from)} → ${list(to)}`;
}

const big = (v) => BigInt(v ?? 0);
const abs = (n) => (n < 0n ? -n : n);

/** { lovelace, tokens: [[unit, quantity]] } with the zeroes gone. */
export function splitAssets(assets = {}) {
  const tokens = Object.entries(assets).filter(([unit]) => unit !== 'lovelace').map(([unit, q]) => [unit, big(q)]).filter(([, q]) => q !== 0n);
  return { lovelace: big(assets.lovelace), tokens };
}

/** An amount of a token by what is known of it: "1,250 DRIP", "IvanArt01", "3 × IvanArt01". */
export function amountText(unit, quantity, info) {
  const q = abs(big(quantity));
  if (info?.kind === 'nft') return q === 1n ? info.name : `${qty(q)} × ${info.name}`;
  const name = info?.ticker ?? info?.name ?? `${unit.slice(0, 8)}…`;
  return `${qty(q, info?.decimals ?? 0)} ${name}`;
}

/** A value on one line: "₳12.50", "₳1.20 + 50 DRIP", "₳1.20 + 3 tokens". */
export function valueText(assets, infoOf = () => undefined) {
  const { lovelace, tokens } = splitAssets(assets);
  const parts = [];
  if (lovelace !== 0n || !tokens.length) parts.push(ada(lovelace));
  if (tokens.length === 1) parts.push(amountText(tokens[0][0], tokens[0][1], infoOf(tokens[0][0])));
  else if (tokens.length > 1) parts.push(`${tokens.length} tokens`);
  return parts.join(' + ');
}

/** What a list row says moved: { text, tone } with tone '', 'up', 'bad' or 'muted'. */
export function movedOf(tx, infoOf = () => undefined) {
  const made = splitAssets(tx.mint).tokens;
  if (tx.kind === 'mint' && tx.inputs > 0 && made.length) {
    const burnt = made.every(([, q]) => q < 0n);
    const sign = burnt ? '-' : '+';
    return { text: made.length === 1 ? `${sign}${amountText(made[0][0], made[0][1], infoOf(made[0][0]))}` : `${sign}${made.length} tokens`, tone: burnt ? 'bad' : 'up' };
  }
  if (isSwap(tx)) return { text: 'a swap', tone: 'muted' };
  const { lovelace, tokens } = splitAssets(tx.movement.moved);
  if (lovelace === 0n && !tokens.length) return { text: tx.kind === 'delegation' ? 'staking' : 'to itself', tone: 'muted' };
  return { text: valueText(tx.movement.moved, infoOf), tone: '' };
}

/** What a transaction did at each address: [{ address, label, went, came, change }], spenders first. */
export function perAddress(tx) {
  const rows = new Map();
  const row = (address, label) => {
    if (!rows.has(address)) rows.set(address, { address, label, went: {}, came: {}, change: {} });
    return rows.get(address);
  };
  const add = (into, assets, sign = 1n) => {
    for (const [unit, q] of Object.entries(assets)) {
      const next = big(into[unit]) + sign * big(q);
      if (next === 0n) delete into[unit];
      else into[unit] = next;
    }
  };
  for (const i of tx.inputList) { const r = row(i.address, i.label); add(r.went, i.assets); add(r.change, i.assets, -1n); }
  for (const o of tx.outputList) { const r = row(o.address, o.label); add(r.came, o.assets); add(r.change, o.assets); }
  return [...rows.values()];
}

/** Lovelace as a round figure: "64.2M", "45B", "48,288". */
export function roundAda(lovelace) {
  const n = Number(big(lovelace) / 1_000_000n);
  const one = (v, unit) => `${v >= 100 ? Math.round(v) : Math.round(v * 10) / 10}${unit}`;
  if (n >= 1e9) return one(n / 1e9, 'B');
  if (n >= 1e6) return one(n / 1e6, 'M');
  return n.toLocaleString('en-US');
}

/** "22 h", "35 min": what is left of something, from seconds. */
export function timeLeft(seconds) {
  const min = Math.max(1, Math.round(seconds / 60));
  return min < 90 ? `${min} min` : `${Math.round(min / 60)} h`;
}

/** Bytes for a person: "322 B", "1.4 kB". */
export function sizeText(bytes) {
  return bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} kB`;
}

/** How many slices tall each hour's column is: one a transaction until the busiest hour passes `most`. */
export function slicesOf(counts, most = 13) {
  const max = Math.max(0, ...counts);
  if (max <= most) return counts.slice();
  return counts.map((c) => (c === 0 ? 0 : Math.max(1, Math.round((c / max) * most))));
}

/** "31%" of a whole, from two lovelace amounts; "–" when there is no whole. */
export function shareText(part, whole, digits = 0) {
  const w = big(whole);
  if (w <= 0n) return '–';
  return `${(Number((big(part) * 100_000n) / w) / 1000).toFixed(digits)}%`;
}

/** A coin is a token the registry knows; the rest are "other tokens". */
export const isCoin = (asset) => asset.kind === 'token';

/** Tokens that match what was typed, by name, ticker, policy, unit or fingerprint. */
export function filterTokens(assets, text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return assets;
  return assets.filter((a) => [a.name, a.ticker, a.policyId, a.unit, a.fingerprint].some((v) => v && String(v).toLowerCase().includes(t)));
}

/** Most holders first, then by name. */
export function byHolders(assets) {
  return [...assets].sort((a, b) => b.holderCount - a.holderCount || String(a.name ?? '').localeCompare(String(b.name ?? '')));
}

// ---- the page -----------------------------------------------------------

const NAMES_KEY = 'cardafin:explorer:names';
const PAGE = 50;
const MOST = 200; // the server's cap on one list

const state = { app: null, names: true, assets: new Map(), assetList: null, view: null, run: 0, test: true };

const infoOf = (unit) => state.assets.get(unit);
// A hosted chain reader cannot count some things: null is "not known", shown as a dash, never as 0.
const num = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
const dash = () => h('span.muted', '–');
const when = (ms) => h('span', { title: dateTime(ms) }, ago(ms));
const link = (kind, id, text, cls = '') => h(`a${cls}`, { href: hrefOf(kind, id), title: String(id) }, text ?? String(id));
const sub = (...text) => h('span.sub', text);
/** A box: its title, something quiet on the right of its header bar, then its body. */
const section = (title, right, ...body) => box({ title, tools: right ?? undefined, cls: 'ex-sec' }, body);
const none = (text) => h('p.ex-none', text);
const wholeAda = (lovelace) => `₳${num(big(lovelace) / 1_000_000n)}`;
const imageOk = (src) => typeof src === 'string' && /^data:image\/(svg\+xml|png|jpeg|gif|webp);base64,/.test(src);
/** The square mark of a token: its picture when it carries one this page may show, else its first letter. */
const markOf = (a) => coinMark(imageOk(a.image) ? a : { ...a, image: null });
/** One figure of a strip: what it is, the figure, a quiet line under it. */
const tile = (label, value, ...under) => h('div.stat', h('div.strip-label', label), h('div.strip-value', value), h('div.strip-note', under));

const TAB = Object.fromEntries(TABS.map((t) => [t.view, { label: t.view === 'pools' ? 'Stake pools' : t.label, href: t.href }]));

/** cols: 'Name', '>Right-aligned', or '?Only with Show details'. rows: <tr> elements. */
function table(cols, rows, empty = 'Nothing here.') {
  if (!rows.length) return none(empty);
  const th = (c) => (c.startsWith('>') ? h('th.at-end', c.slice(1)) : c.startsWith('?') ? h('th.adv', c.slice(1)) : h('th', c));
  return h('div.scroll', h('table', h('thead', h('tr', cols.map(th))), h('tbody', rows)));
}

async function loadAssets(force = false) {
  if (state.assetList && !force) return state.assetList;
  const { assets } = await api('/v1/explorer/assets');
  state.assetList = assets;
  state.assets = new Map(assets.map((a) => [a.unit, a]));
  return assets;
}

/**
 * The first box of a view. Its header bar is the view's title: a mark, the
 * name, a pill for what kind of thing it is, an (i) for a sentence about it.
 * `id`: a whole hash or address on a row of its own, with Copy.
 */
function lead(title, { tag, about, id, pic, tools, foot, cls = '' } = {}, ...body) {
  return box({
    title: h('div.ex-h', pic ?? null, h('h1', title), tag ? pill(tag) : null, about ? info(about) : null),
    tools, foot, cls: `ex-lead${cls ? `.${cls}` : ''}`,
  },
  id ? h('div.ex-id', h('span.addr', id), copyButton(id)) : null,
  body);
}

/** Someone in a transaction: a stake address or an address, by name when names are on. */
function ownerLink(owner, label) {
  const named = state.names && label;
  return link(owner.startsWith('stake') ? 'stake' : 'address', owner, ownerName(owner, label, state.names), named ? '' : '.mono');
}

/** An address in a table: its name over it when it has one. */
function addressCell(address, label, kind = 'address') {
  if (state.names && label) return [link(kind, address, label), h('span.sub.mono', short(address, 14, 6))];
  return link(kind, address, short(address, 18, 8), '.mono');
}

/** Every asset of a value on its own line; ADA is one line among the rest. */
function valueLines(assets, { sign = false, full = false } = {}) {
  const { lovelace, tokens } = splitAssets(assets);
  const tone = (n) => (sign && n > 0n ? '.pos' : '');
  const mark = (n) => (sign && n > 0n ? '+' : n < 0n ? '-' : '');
  const lines = [];
  if (lovelace !== 0n || !tokens.length) lines.push(h(`span${tone(lovelace)}`, ada(lovelace, { sign, full })));
  for (const [unit, q] of tokens) lines.push(h(`a${tone(q)}`, { href: hrefOf('token', unit), title: unit }, `${mark(q)}${amountText(unit, q, infoOf(unit))}`));
  return h('div.lines', lines);
}

function tokenName(a) {
  return a.name ?? a.ticker ?? short(a.unit, 10, 6);
}

function txRow(tx, { full = true, block = true } = {}) {
  const moved = movedOf(tx, infoOf);
  return h('tr',
    full ? h('td', KIND_NAMES[tx.kind] ?? tx.kind) : null,
    h('td.who', link('tx', tx.hash, whoLine(tx, state.names))),
    full ? h('td', link('tx', tx.hash, short(tx.hash, 8, 4), '.mono')) : null,
    h(`td.num${moved.tone ? `.${moved.tone}` : ''}`, moved.text),
    full ? h('td.num', ada(tx.fee, { full: true })) : null,
    block ? h('td.num', link('block', tx.block, num(tx.block))) : null,
    h('td.num', when(tx.at)));
}

function blockRow(b, { full = true } = {}) {
  return h('tr',
    h('td.num.strong.l', link('block', b.number, num(b.number))),
    h('td', b.madeBy ? b.madeBy.ticker : dash()),
    h('td.num', b.txCount ? num(b.txCount) : dash()),
    full ? h('td.num', b.txCount ? sizeText(b.size) : dash()) : null,
    full ? h('td.num', b.txCount ? ada(b.fees, { full: true }) : dash()) : null,
    full ? h('td.num', num(b.epoch)) : null,
    full ? h('td.num', num(b.slot)) : null,
    h('td.num', when(b.at)));
}

function poolRow(p, { full = true } = {}) {
  return h('tr',
    h('td.strong', link('pool', p.poolId, p.ticker)),
    full ? h('td', p.name) : null,
    h('td.num.l', fillBar(p.saturationPercent), `${p.saturationPercent}%`),
    full ? h('td.num', wholeAda(p.liveStakeLovelace)) : null,
    h('td.num', `${p.marginPercent}%`),
    full ? h('td.num', wholeAda(p.fixedCostLovelace)) : null,
    full ? h('td.num', wholeAda(p.pledgeLovelace)) : null,
    full ? h('td.num', num(p.delegators.length)) : null,
    h('td.num', num(p.blocksMade)));
}

const byFull = (pools) => [...pools].sort((a, b) => b.saturationPercent - a.saturationPercent);

/** The grey bar under a list with a button that brings the next page; it goes away at the end. `more()` resolves true while there is more. */
function olderButton(more, label = 'Older') {
  const button = h('button.btn.sm.ex-more', { type: 'button' }, label);
  const bar = h('div.box-foot.ex-older', button);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (!(await more())) bar.remove();
    } catch (error) {
      bar.replaceWith(none(messageOf(error)));
    } finally {
      button.disabled = false;
    }
  });
  return bar;
}

// ---- views: the five tabs ----------------------------------------------

async function overview() {
  const [summary, latest, blocks, { pools }, assets] = await Promise.all([
    api('/v1/explorer/summary'),
    api('/v1/explorer/txs?limit=12'),
    api('/v1/explorer/blocks?limit=8'),
    api('/v1/explorer/pools'),
    loadAssets(true),
  ]);
  const tip = blocks.blocks[0];
  const coins = assets.filter(isCoin).length;
  const others = assets.length - coins;
  const hours = summary.txsByHour ?? [];
  const left = timeLeft((1 - summary.epochProgress) * summary.epochLengthSeconds);
  return {
    title: null,
    crumb: [],
    nodes: [
      h('h1.sr-only', 'Explorer'),
      h('section.strip.ex-tiles', { 'aria-label': 'The network now' },
        tile('Newest block', tip ? num(tip.number) : '–', tip ? [h('span', { title: dateTime(tip.at) }, ago(tip.at)), tip.madeBy ? `, by ${tip.madeBy.ticker}` : ''] : ''),
        tile('Epoch', num(summary.epoch), fillBar(summary.epochProgress * 100), `next in ${left}`),
        tile('Transactions', num(summary.txCount), `${num(summary.txsLast24h)} in 24 hours, ${num(summary.txsWaiting ?? 0)} waiting`),
        tile('Addresses used', num(summary.addressesUsed), `${num(summary.utxos)} unspent outputs `, info('An unspent output is a coin: what a transaction left at an address and nobody has spent yet. A balance is all of them added up.')),
        tile('ADA in circulation', roundAda(summary.circulatingLovelace), 'of 45B that can ever exist'),
        tile('Staked', shareText(summary.stakedLovelace, summary.circulatingLovelace), `₳${roundAda(summary.stakedLovelace)}, ${num(summary.stakeDelegated)} account${summary.stakeDelegated === 1 ? '' : 's'}`),
        tile('Stake pools', num(summary.pools), h('a', { href: '/explorer?view=pools' }, 'All pools')),
        tile('Coins', num(coins), `and ${num(others)} other token${others === 1 ? '' : 's'}. `, h('a', { href: '/explorer?view=tokens&kind=other' }, 'See them'))),
      h('div.split.ex-cols',
        h('div.lead',
          section('Latest transactions', h('a', { href: '/explorer?view=txs' }, 'All transactions'),
            table(['Who', '>Moved', '>Block', '>When'], latest.txs.map((tx) => txRow(tx, { full: false })), 'No transactions yet.'))),
        h('div.side',
          section('Transactions by the hour', sub(`${num(Math.max(0, ...hours))} in the busiest`), h('div.ex-chart', hourChart(hours))),
          section('Latest blocks', h('a', { href: '/explorer?view=blocks' }, 'All blocks'),
            table(['Block', 'Made by', '>Txs', '>When'], blocks.blocks.map((b) => blockRow(b, { full: false })))),
          section('Stake pools', h('a', { href: '/explorer?view=pools' }, 'All pools'),
            table(['Pool', 'Full', '>Margin', '>Blocks'], byFull(pools).slice(0, 5).map((p) => poolRow(p, { full: false })), 'No stake pools.')))),
    ],
  };
}

function hourChart(hours) {
  const slices = slicesOf(hours);
  const total = hours.reduce((n, c) => n + c, 0);
  return [
    h('div.ex-hours', { role: 'img', 'aria-label': `${num(total)} transactions in the last 24 hours, ${num(Math.max(0, ...hours))} in the busiest hour` },
      slices.map((n, i) => h(`span${i === slices.length - 1 ? '.now' : ''}`, { title: `${i === slices.length - 1 ? 'The last hour' : `${slices.length - i} hours ago`}: ${num(hours[i])}` }, Array.from({ length: n }, () => h('i'))))),
    h('div.ex-axis', h('span', '24 hours ago'), h('span', 'Now')),
  ];
}

async function blocksView() {
  const first = await api(`/v1/explorer/blocks?limit=${PAGE}`);
  const rows = first.blocks.map((b) => blockRow(b));
  const list = table(['Block', 'Made by', '>Transactions', '>Size', '>Fees', '>Epoch', '>Slot', '>When'], rows);
  // Page by number, not by distance from the tip: the tip moves on while you read.
  let next = first.blocks.length ? first.blocks.at(-1).number - 1 : -1;
  const more = async () => {
    const now = await api('/v1/explorer/blocks?limit=1');
    const page = await api(`/v1/explorer/blocks?limit=${PAGE}&offset=${Math.max(0, now.total - 1 - next)}`);
    list.querySelector('tbody').append(...page.blocks.map((b) => blockRow(b)));
    next = page.blocks.length ? page.blocks.at(-1).number - 1 : -1;
    return next >= 0;
  };
  return {
    title: 'Blocks',
    crumb: ['Blocks'],
    nodes: [
      lead('Blocks', { about: 'A block is a batch of transactions. A stake pool makes one about every 20 seconds.' },
        list, next >= 0 ? olderButton(more) : null),
    ],
  };
}

async function txsView() {
  await loadAssets();
  const first = await api(`/v1/explorer/txs?limit=${PAGE}`);
  const list = table(['Type', 'Who', 'Transaction', '>Moved', '>Fee', '>Block', '>When'], first.txs.map((tx) => txRow(tx)), 'No transactions yet.');
  // New ones push the list down while you read: page from the end, which does not move.
  let shown = first.txs.length;
  const fromEnd = first.total - shown;
  let left = fromEnd;
  const more = async () => {
    const now = await api('/v1/explorer/txs?limit=1');
    const take = Math.min(PAGE, left);
    const page = await api(`/v1/explorer/txs?limit=${take}&offset=${now.total - left}`);
    list.querySelector('tbody').append(...page.txs.map((tx) => txRow(tx)));
    shown += page.txs.length;
    left -= page.txs.length;
    return left > 0 && page.txs.length > 0;
  };
  return {
    title: 'Transactions',
    crumb: ['Transactions'],
    nodes: [
      lead('Transactions', { about: 'Everything that moved, newest first.', tools: sub(`${num(first.total)} in all`) },
        list, fromEnd > 0 ? olderButton(more) : null),
    ],
  };
}

async function tokensView(route) {
  const assets = byHolders(await loadAssets(true));
  const coins = assets.filter(isCoin);
  const others = assets.filter((a) => !isCoin(a));
  const other = Boolean(route.other);
  const list = other ? others : coins;
  const body = h('div.ex-list');
  const filter = h('input.input.sm.ex-filter', { type: 'search', placeholder: 'Name, ticker or policy', 'aria-label': 'Find a token by name, ticker or policy', autocomplete: 'off' });
  let shown = PAGE;
  const name = (a) => h('td', h('span.asset', markOf(a), link('token', a.unit, tokenName(a))));
  const ids = (a) => [
    h('td.mono', { title: a.policyId }, `${a.policyId.slice(0, 10)}…`),
    h('td.adv.mono', { title: a.fingerprint }, short(a.fingerprint, 12, 6)),
  ];
  const coinRow = (a) => h('tr',
    name(a),
    h('td.strong', a.ticker ?? dash()),
    h('td.num', qty(a.supply, a.decimals)),
    h('td.num', num(a.holderCount)),
    h('td.num', String(a.decimals)),
    ids(a));
  const otherRow = (a) => h('tr',
    name(a),
    h('td', a.kind === 'nft' ? '1 only' : 'Not in the registry'),
    h('td.num', qty(a.supply, a.decimals)),
    h('td.num', num(a.holderCount)),
    ids(a));
  const draw = () => {
    const found = filterTokens(list, filter.value);
    const typed = filter.value.trim();
    fill(body,
      other
        ? table(['Token', 'Kind', '>In existence', '>Holders', 'Policy', '?Fingerprint'], found.slice(0, shown).map(otherRow), typed ? `No token here matches “${typed}”.` : 'No other tokens on this network.')
        : table(['Coin', 'Ticker', '>In existence', '>Holders', '>Decimals', 'Policy', '?Fingerprint'], found.slice(0, shown).map(coinRow), typed ? `No coin matches “${typed}”.` : 'No coins on this network yet.'),
      found.length > shown ? h('div.box-foot.ex-older', h('button.btn.sm.ex-more', { type: 'button', onclick: () => { shown += PAGE; draw(); } }, `More (${num(found.length - shown)} left)`)) : null);
  };
  filter.addEventListener('input', () => { shown = PAGE; draw(); });
  draw();
  const tab = (label, count, href, on) => h('a', { href, 'aria-current': on ? 'page' : undefined }, label, h('span.count', num(count)));
  return {
    title: 'Tokens',
    crumb: ['Tokens'],
    nodes: [
      lead('Tokens', {
        about: 'Everything made on this network besides ADA, most holders first. A coin is in the registry, the public list of known tokens: that says who it is, not what it is worth.',
        tools: [h('div.seg', { role: 'navigation', 'aria-label': 'Kind of token' }, tab('Coins', coins.length, '/explorer?view=tokens', !other), tab('Other tokens', others.length, '/explorer?view=tokens&kind=other', other)), filter],
      }, body),
    ],
  };
}

async function poolsView() {
  const { pools } = await api('/v1/explorer/pools');
  return {
    title: 'Stake pools',
    crumb: ['Stake pools'],
    nodes: [
      lead('Stake pools', { about: 'Pools make the blocks, and earn rewards for it. People stake their ADA with one (they delegate it) and share the rewards. A pool over 100% full pays each of them less.' },
        table(['Pool', 'Name', 'Full', '>Live stake', '>Margin', '>Fixed cost', '>Pledge', '>Delegators', '>Blocks'], byFull(pools).map((p) => poolRow(p)), 'No stake pools on this network.')),
    ],
  };
}

// ---- views: one thing ----------------------------------------------------

const line = (label, value, cls = '') => h(`div.line${cls}`, h('span', label), h('span.num', value));
const kv = (...pairs) => h('dl.kv', pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', k), h('dd', v)]));
/** What a transaction carries besides money, said plainly when it is a message (label 674), else only that it is there. */
const messageOfMeta = (m) => (String(m.label) === '674' && Array.isArray(m.value?.msg) ? m.value.msg.join(' ') : null);

async function txView({ id }) {
  await loadAssets();
  const tx = await api(`/v1/explorer/tx?hash=${encodeURIComponent(id.toLowerCase())}`);
  const faucet = tx.kind === 'faucet' || (tx.kind === 'mint' && tx.inputList.length === 0);
  const people = (list) => (list.length ? h('div.ex-lines', list.map((p) => h('b', ownerLink(p.owner, p.label)))) : null);
  const from = faucet ? h('b', 'Test network faucet') : people(tx.movement.from) ?? h('span.muted', 'Nobody');
  const to = tx.kind === 'return' ? h('b', 'Test network faucet')
    : people(tx.movement.to) ?? h('span.muted', isSwap(tx) ? 'Each other: a swap' : tx.kind === 'delegation' ? 'Nobody: a staking change' : 'Nobody else: it came back to them');
  const moved = splitAssets(tx.movement.moved);
  const made = splitAssets(tx.mint).tokens;
  const deposit = big(tx.deposit);
  const tokenUnits = [...new Set([...tx.inputList, ...tx.outputList].flatMap((x) => Object.keys(x.assets)).concat(made.map(([u]) => u)).filter((u) => u !== 'lovelace'))];
  const sumOf = (list, unit) => list.reduce((n, x) => n + big(x.assets[unit]), 0n);
  const certName = { registration: 'Starts staking (registers)', delegation: 'Chooses a pool', deregistration: 'Stops staking (deregisters)' };
  const meta = tx.metadata ?? [];
  return {
    title: `Transaction ${short(tx.hash, 8, 4)}`,
    crumb: [TAB.txs, short(tx.hash, 8, 4)],
    nodes: [
      h('div.split.ex-facts',
        lead('Transaction', { tag: KIND_NAMES[tx.kind] ?? tx.kind, id: tx.hash, cls: 'lead', tools: h('span.status', h('i.dot'), 'In a block') },
          tx.note ? h('div.ex-pad', h('p.note', tx.note)) : null,
          h('div.receipt',
            h('div.parties', h('div.stack.tight', h('span.muted', 'From'), from), h('div.stack.tight', h('span.muted', 'To'), to)),
            h('div',
              isSwap(tx) ? line('Moved', 'a swap') : moved.lovelace !== 0n ? line('Moved', ada(moved.lovelace, { full: true })) : null,
              made.map(([unit, q]) => line(q > 0n ? 'Made' : 'Destroyed', link('token', unit, amountText(unit, q, infoOf(unit))))),
              moved.tokens.map(([unit, q]) => line(moved.lovelace === 0n ? 'Moved' : '', link('token', unit, amountText(unit, q, infoOf(unit))))),
              line('Network fee', ada(tx.fee, { full: true })),
              deposit > 0n ? line('Deposit, held while staking', ada(deposit, { full: true })) : null,
              deposit < 0n ? line('Deposit given back', ada(-deposit, { full: true })) : null,
              (tx.withdrawals ?? []).map((w) => line('Rewards taken out', ada(w.amount, { full: true })))),
            h('div', line('Date', dateTime(tx.at)), line('In block', link('block', tx.block, num(tx.block)))))),
        box({ title: 'Details', cls: 'side' },
          kv(
            ['When', ago(tx.at)],
            ['Epoch', h('span.num', num(tx.epoch))],
            ['Slot', h('span.num', num(tx.slot))],
            ['Size', h('span.num', sizeText(tx.size))],
            ['Went in', `${num(tx.inputList.length)} coin${tx.inputList.length === 1 ? '' : 's'}`],
            ['Came out', `${num(tx.outputList.length)} coin${tx.outputList.length === 1 ? '' : 's'}`]))),
      section('By address', sub('what it took from each, and what it left there'),
        table(['Address', '>Went in', '>Came out', '>Change'], perAddress(tx).map((r) => h('tr.top',
          h('td', addressCell(r.address, r.label)),
          h('td.num', Object.keys(r.went).length ? valueLines(r.went, { full: true }) : dash()),
          h('td.num', Object.keys(r.came).length ? valueLines(r.came, { full: true }) : dash()),
          h('td.num', Object.keys(r.change).length ? valueLines(r.change, { sign: true, full: true }) : h('span.muted', 'none')))), 'It touched no address.')),
      h('div.split.ex-cols.even',
        h('div', section('What went in', sub('the coins it spent'),
          table(['Address', '>Amount', 'Came from'], tx.inputList.map((i) => h('tr.top',
            h('td', addressCell(i.address, i.label)),
            h('td.num', valueLines(i.assets, { full: true })),
            h('td', link('tx', i.txHash, `${short(i.txHash, 8, 4)} #${i.outputIndex}`, '.mono')))), faucet ? 'Nothing: the faucet makes money from nowhere.' : 'Nothing.'))),
        h('div', section('What came out', sub('the coins it made'),
          table(['#', 'Address', '>Amount', 'Since'], tx.outputList.map((o) => h('tr.top',
            h('td.muted', String(o.outputIndex)),
            h('td', addressCell(o.address, o.label)),
            h('td.num', valueLines(o.assets, { full: true })),
            h('td', o.spentBy ? ['Spent in ', link('tx', o.spentBy, short(o.spentBy, 8, 4), '.mono')] : h('span.status', h('i.dot'), 'Still there')))), 'Nothing.')))),
      tokenUnits.length ? section('Tokens', sub('in it, and made or destroyed by it'),
        table(['Token', '>Went in', '>Came out', '>Made or destroyed'], tokenUnits.map((unit) => {
          const known = infoOf(unit);
          const change = big(tx.mint?.[unit]);
          const amount = (q) => (q === 0n ? dash() : qty(q, known?.decimals ?? 0));
          return h('tr',
            h('td', h('span.asset', markOf(known ?? { name: '?' }), link('token', unit, known ? tokenName(known) : short(unit, 10, 6)))),
            h('td.num', amount(sumOf(tx.inputList, unit))),
            h('td.num', amount(sumOf(tx.outputList, unit))),
            change === 0n ? h('td.num', dash()) : h(`td.num${change > 0n ? '.pos' : '.neg'}`, `${change > 0n ? '+' : '-'}${qty(abs(change), known?.decimals ?? 0)} ${change > 0n ? 'made' : 'destroyed'}`));
        }))) : null,
      tx.certificates.length ? section('Staking', null,
        table(['What', 'Stake address', 'Pool'], tx.certificates.map((c) => h('tr',
          h('td', certName[c.type] ?? c.type),
          h('td', addressCell(c.rewardAddress, c.label, 'stake')),
          h('td.strong', c.poolId ? link('pool', c.poolId, c.poolTicker ?? short(c.poolId)) : dash()))))) : null,
      section('Metadata', sub('what it carries besides money'),
        meta.length
          ? meta.map((m) => h('div.ex-meta-item',
            h('div.ex-meta-line', h('span.muted', `Label ${m.label}`), messageOfMeta(m) ? h('span', messageOfMeta(m)) : h('span.muted', 'Data, not a message')),
            detail(h('pre.ex-meta', JSON.stringify(m.value, null, 2)))))
          : none('None.')),
    ],
  };
}

async function blockView({ id }) {
  await loadAssets();
  const b = await api(`/v1/explorer/block?id=${encodeURIComponent(searchText(id).toLowerCase())}`);
  return {
    title: `Block ${num(b.number)}`,
    crumb: [TAB.blocks, num(b.number)],
    nodes: [
      lead(`Block ${num(b.number)}`, {
        id: b.hash,
        tools: h('div.ex-nav',
          b.previous !== null ? link('block', b.previous, `← ${num(b.previous)}`, '.btn.sm') : null,
          b.next !== null ? link('block', b.next, `${num(b.next)} →`, '.btn.sm') : h('span.sub', 'The newest block')),
      },
      kv(
        ['Made by', b.madeBy ? link('pool', b.madeBy.poolId, b.madeBy.ticker) : 'Not known'],
        ['When', [ago(b.at), h('span.muted', `, ${dateTime(b.at)}`)]],
        ['Epoch', h('span.num', num(b.epoch))],
        ['Slot', h('span.num', num(b.slot))],
        ['Transactions', h('span.num', num(b.txCount))],
        ['Size', h('span.num', b.txCount ? sizeText(b.size) : '–')],
        ['Fees', h('span.num', b.txCount ? ada(b.fees, { full: true }) : '–')])),
      section('Transactions', sub(num(b.txCount)),
        table(['Type', 'Who', 'Transaction', '>Moved', '>Fee', '>When'], b.txs.map((tx) => txRow(tx, { block: false })), 'None: the block is empty.')),
    ],
  };
}

/** A list the server gives newest-first up to a limit: ask for more by asking again, longer. */
function growing(load, draw, countOf) {
  const list = h('div.ex-list');
  let limit = PAGE;
  const paint = (data) => {
    const { shown, total } = countOf(data);
    const button = total > shown && limit < MOST ? olderButton(async () => {
      limit = Math.min(MOST, limit * 2);
      paint(await load(limit));
      return false;
    }) : null;
    fill(list, draw(data), button, total > shown && limit >= MOST ? h('p.ex-none.ex-cap', `The newest ${num(shown)} of ${num(total)}.`) : null);
  };
  return { box: list, paint, first: () => load(limit) };
}

const refRows = (txs) => txs.map((r) => h('tr.top',
  h('td', link('tx', r.hash, short(r.hash, 8, 4), '.mono')),
  h('td', KIND_NAMES[r.kind] ?? r.kind),
  h('td.num', Object.keys(r.net).length ? valueLines(r.net, { sign: true }) : h('span.muted', 'none')),
  h('td.num', link('block', r.block, num(r.block))),
  h('td.num', when(r.at))));

const holdingRows = (assets) => {
  const { lovelace, tokens } = splitAssets(assets);
  return [
    h('tr', h('td', h('span.asset', coinMark('lovelace'), h('b', 'ADA'))), h('td.num', ada(lovelace, { full: true }))),
    ...tokens.map(([unit, q]) => {
      const known = infoOf(unit);
      return h('tr',
        h('td', h('span.asset', markOf(known ?? { name: '?' }), link('token', unit, known ? tokenName(known) : short(unit, 10, 6)), known?.ticker && known.ticker !== known.name ? h('span.muted', known.ticker) : null)),
        h('td.num', qty(q, known?.decimals ?? 0)));
    }),
  ];
};

const KIND_TEXT = {
  base: 'Base: it can pay, and it counts toward a stake address',
  enterprise: 'Enterprise: it can pay, and earns nothing from staking',
  pointer: 'Pointer',
  'script-base': 'Held by a contract, with a stake part',
};

async function addressView({ id }) {
  await loadAssets();
  const list = growing((limit) => api(`/v1/explorer/address?address=${encodeURIComponent(id)}&limit=${limit}`),
    (a) => table(['Transaction', 'Type', '>Change here', '>Block', '>When'], refRows(a.txs), 'No transactions yet.'),
    (a) => ({ shown: a.txs.length, total: a.txCount }));
  const a = await list.first();
  list.paint(a);
  const named = state.names && a.label;
  return {
    title: named ? a.label : `Address ${short(a.address, 12, 6)}`,
    crumb: [named ? personOf(a.label) : short(a.address, 12, 6)],
    nodes: [
      h('div.split.ex-facts',
        lead(named ? a.label : 'Address', { tag: a.paymentIsScript ? 'Contract' : 'Address', id: a.address, cls: 'lead' },
          kv(
            ['Kind', KIND_TEXT[a.kind] ?? a.kind],
            ['Stake address', a.stakeAddress ? link('stake', a.stakeAddress, short(a.stakeAddress, 16, 8), '.mono') : 'None'],
            [a.paymentIsScript ? 'Contract hash' : 'Payment key hash', h('span.addr', a.paymentCredential ?? '–')],
            ['Used', a.used ? `Yes, in ${num(a.txCount)} transaction${a.txCount === 1 ? '' : 's'}` : 'Never'],
            ['Coins here now', h('span.num', num(a.utxos.length))])),
        h('div.side', section('What it holds', null, table(['Coin or token', '>Amount'], holdingRows(a.balance))))),
      section('Transactions', sub(`${num(a.txCount)}, newest first`), list.box),
      section('Coins here now', sub('each one is what a transaction left here, not spent yet'),
        table(['Left by', '>Amount'], a.utxos.map((u) => h('tr.top',
          h('td', link('tx', u.txHash, `${short(u.txHash, 8, 4)} #${u.outputIndex}`, '.mono')),
          h('td.num', valueLines(u.assets)))), a.used ? 'Empty now: everything here was spent.' : 'Nothing has ever been paid here.')),
    ],
  };
}

async function stakeView({ id }) {
  await loadAssets();
  const list = growing((limit) => api(`/v1/explorer/stake?address=${encodeURIComponent(id)}&limit=${limit}`),
    (s) => table(['Transaction', 'Type', '>Change here', '>Block', '>When'], refRows(s.txs), 'No transactions yet.'),
    (s) => ({ shown: s.txs.length, total: s.txCount }));
  const s = await list.first();
  list.paint(s);
  const certText = { registration: 'Started staking', delegation: 'Chose a pool', deregistration: 'Stopped staking' };
  const named = state.names && s.label;
  return {
    title: named ? s.label : `Stake address ${short(s.rewardAddress, 14, 6)}`,
    crumb: [named ? s.label : short(s.rewardAddress, 14, 6)],
    nodes: [
      h('div.split.ex-facts',
        lead(named ? s.label : 'Stake address', { tag: 'Stake address', id: s.rewardAddress, cls: 'lead', about: 'One stake address stands behind all the addresses of an account: what they hold together is what is staked.' },
          kv(
            ['Staking', s.registered ? 'Yes' : 'No'],
            ['Pool', s.poolId ? [h('b', link('pool', s.poolId, s.poolTicker ?? short(s.poolId))), s.delegatedSinceEpoch !== null ? h('span.muted', `, since epoch ${s.delegatedSinceEpoch}`) : null] : 'None'],
            ['Rewards waiting', h('span.num', ada(s.rewards, { full: true }))],
            ['Addresses used', h('span.num', num(s.addresses.length))],
            ['Stake key hash', h('span.addr', s.stakeCredential)])),
        h('div.side', section('What it holds', sub('in all its addresses'), table(['Coin or token', '>Amount'], holdingRows(s.total))))),
      section('Addresses', sub('the ones that were used'),
        table(['Address', '>Coins', '>Holds'], s.addresses.map((a) => h('tr.top',
          h('td', addressCell(a.address, a.label)),
          h('td.num', num(a.utxos)),
          h('td.num', valueLines(a.balance)))), 'None of its addresses was used yet.')),
      section('Transactions', sub(`${num(s.txCount)}, newest first`), list.box),
      section('Staking history', null,
        table(['What', 'Pool', 'Transaction', '>Epoch', '>When'], s.certificates.map((c) => h('tr',
          h('td', certText[c.type] ?? c.type),
          h('td.strong', c.poolId ? link('pool', c.poolId, c.poolTicker ?? short(c.poolId)) : dash()),
          h('td', link('tx', c.txHash, short(c.txHash, 8, 4), '.mono')),
          h('td.num', num(c.epoch)),
          h('td.num', when(c.at)))), 'It never staked.')),
    ],
  };
}

async function tokenView({ id }) {
  await loadAssets();
  const dec = (a, q) => qty(q, a.decimals);
  const list = growing((limit) => api(`/v1/explorer/asset?id=${encodeURIComponent(id.toLowerCase())}&limit=${limit}`),
    (a) => table(['Transaction', 'Type', '>Moved', '>When'], a.txs.map((t) => h('tr',
      h('td', link('tx', t.hash, short(t.hash, 8, 4), '.mono')),
      h('td', KIND_NAMES[t.kind] ?? t.kind),
      big(t.moved) > 0n ? h('td.num', dec(a, t.moved)) : h('td.at-end.muted', { title: 'It only came back to who had it' }, 'change only'),
      h('td.num', when(t.at)))), 'It has not moved yet.'),
    (a) => ({ shown: a.txs.length, total: a.txCount }));
  const a = await list.first();
  list.paint(a);
  const one = a.kind === 'nft';
  const supply = big(a.supply);
  return {
    title: tokenName(a),
    crumb: [TAB.tokens, tokenName(a)],
    nodes: [
      lead(tokenName(a), {
        tag: isCoin(a) ? 'Coin' : 'Token',
        pic: markOf(a),
      },
      a.description ? h('div.ex-pad', h('p', a.description)) : null,
      kv(
        ['Name', a.name ?? 'None'],
        ['Ticker', a.ticker ?? 'None'],
        ['Registry', isCoin(a) ? 'In it: a coin. That says who it is, not what it is worth.' : 'Not in it'],
        ['Policy', h('span.copy', h('span.addr', a.policyId), copyButton(a.policyId, 'Copy', 'linkbtn'))],
        ['Fingerprint', h('span.copy', h('span.addr', a.fingerprint), copyButton(a.fingerprint, 'Copy', 'linkbtn'))],
        ['Name on the network', h('span.addr', a.assetNameHex || '(empty)')])),
      h('section.strip.ex-tiles', { 'aria-label': 'In numbers' },
        tile('In existence', dec(a, a.supply), a.ticker ?? (one ? 'whole pieces' : 'units')),
        tile('Holders', num(a.holderCount), a.holderCount === 1 ? 'address' : 'addresses'),
        tile('Decimals', String(a.decimals), a.decimals ? `smallest piece ${(1 / 10 ** a.decimals).toFixed(a.decimals)}` : 'whole numbers only'),
        tile('Transactions', num(a.txCount), `${num(a.mints.length)} made or destroyed it`)),
      h('div.split.ex-cols.even',
        h('div', section('Holders', sub('most first'),
          table(['Address', '>Amount', '>Share'], a.holders.map((x) => h('tr.top',
            h('td', addressCell(x.address, x.label)),
            h('td.num', dec(a, x.quantity)),
            h('td.num', shareText(x.quantity, supply, 2)))), 'Nobody holds it now: all of it was destroyed.'),
          a.holderCount > a.holders.length ? h('p.ex-none.ex-cap', `The ${num(a.holders.length)} with the most, of ${num(a.holderCount)}.`) : null)),
        h('div',
          section('Made and destroyed', null,
            table(['Transaction', '>Amount', '>When'], a.mints.map((m) => {
              const q = big(m.quantity);
              return h('tr', h('td', link('tx', m.txHash, short(m.txHash, 8, 4), '.mono')), h(`td.num${q > 0n ? '.pos' : '.neg'}`, `${q > 0n ? '+' : '-'}${dec(a, abs(q))}`), h('td.num', when(m.at)));
            }), 'Nobody was seen making it on this network.')),
          section('Latest moves', sub(`${num(a.txCount)}, newest first`), list.box))),
    ],
  };
}

async function poolView({ id }) {
  const [p, latest] = await Promise.all([api(`/v1/explorer/pool?id=${encodeURIComponent(id.toLowerCase())}`), api(`/v1/explorer/blocks?limit=${MOST}`)]);
  const epoch = state.app.summary?.epoch;
  const mine = latest.blocks.filter((b) => b.madeBy?.poolId === p.poolId);
  const retired = p.retiringEpoch !== null && epoch !== undefined && p.retiringEpoch <= epoch;
  const staked = p.delegators.reduce((n, d) => n + big(d.stakeLovelace), 0n);
  return {
    title: `${p.ticker} · ${p.name}`,
    crumb: [TAB.pools, p.ticker],
    nodes: [
      lead(`${p.ticker} · ${p.name}`, { tag: retired ? 'Retired' : 'Stake pool', id: p.poolId }),
      p.retiringEpoch !== null ? notice('warn', retired ? `This pool retired in epoch ${p.retiringEpoch}. ADA staked with it earns nothing: choose another pool.` : `This pool retires in epoch ${p.retiringEpoch}. After that, ADA staked with it earns nothing.`) : null,
      h('section.strip.ex-tiles', { 'aria-label': 'In numbers' },
        tile('Full', [fillBar(p.saturationPercent), `${p.saturationPercent}%`], p.saturationPercent > 100 ? 'over 100%: it pays each less' : 'under 100%: it pays in full'),
        tile('Live stake', wholeAda(p.liveStakeLovelace), 'staked with it, as the pool reports'),
        tile('Margin', `${p.marginPercent}%`, 'of the rewards, kept by the pool'),
        tile('Fixed cost', wholeAda(p.fixedCostLovelace), 'kept each epoch, before the margin'),
        tile('Pledge', wholeAda(p.pledgeLovelace), 'the owners’ own ADA in it'),
        tile('Delegators', num(p.delegators.length), `stake addresses, ₳${roundAda(staked)} between them`),
        tile('Blocks', num(p.blocksMade), 'made so far'),
        tile('Lately', num(mine.length), `of the newest ${num(latest.blocks.length)} blocks`)),
      h('div.split.ex-cols.even',
        h('div', section('Delegators', sub('who stakes with it, most first'),
          table(['Stake address', '>Since epoch', '>Staked'], [...p.delegators].sort((x, y) => (big(y.stakeLovelace) > big(x.stakeLovelace) ? 1 : -1)).map((d) => h('tr.top',
            h('td', addressCell(d.rewardAddress, d.label, 'stake')),
            h('td.num', d.since !== null ? num(d.since) : dash()),
            h('td.num', ada(d.stakeLovelace)))), 'Nobody stakes with it yet.'))),
        h('div', section('Blocks it made lately', null,
          table(['Block', '>Txs', '>Slot', '>When'], mine.slice(0, 15).map((b) => h('tr',
            h('td.num.strong.l', link('block', b.number, num(b.number))),
            h('td.num', b.txCount ? num(b.txCount) : dash()),
            h('td.num', num(b.slot)),
            h('td.num', when(b.at)))), `None of the newest ${num(latest.blocks.length)} blocks.`)))),
    ],
  };
}

const HIT_NAMES = { tx: 'Transaction', block: 'Block', address: 'Address', stake: 'Stake address', asset: 'Token', pool: 'Stake pool' };

async function searchView({ id }) {
  const text = searchText(id);
  const { hits } = await api(`/v1/explorer/search?q=${encodeURIComponent(text)}`);
  const best = bestHit(text, hits);
  if (best) return { go: hrefOf(best.kind, best.id) };
  if (!hits.length) {
    return {
      title: 'Nothing found',
      crumb: ['Search'],
      nodes: [
        lead('Nothing found', {},
          h('div.empty',
            h('p', h('b', `Nothing on this network matches “${id}”.`)),
            h('p', 'Search takes a transaction id, a block number, an address, a stake address, a token name or ticker, or a pool ticker. Check it for a missing or wrong character; it may also be on another network.'))),
      ],
    };
  }
  return {
    title: `“${id}”`,
    crumb: ['Search'],
    nodes: [
      lead(`${num(hits.length)} matches`, { tools: sub(`for “${id}”`) },
        table(['Kind', 'Match'], hits.map((hit) => h('tr.top',
          h('td', HIT_NAMES[hit.kind] ?? hit.kind),
          h('td', hit.label && (state.names || hit.kind === 'asset' || hit.kind === 'pool')
            ? [link(hit.kind, hit.id, hit.label), h('span.sub.mono', short(hit.id, 20, 8))]
            : link(hit.kind, hit.id, hit.kind === 'block' ? num(hit.id) : short(hit.id, 24, 8), '.mono')))))),
    ],
  };
}

const VIEWS = { overview, blocks: blocksView, txs: txsView, tokens: tokensView, pools: poolsView, tx: txView, block: blockView, address: addressView, stake: stakeView, token: tokenView, pool: poolView, search: searchView };

const WHAT = { tx: 'transaction', block: 'block', address: 'address', stake: 'stake address', token: 'token', pool: 'stake pool' };

function problem(route, error) {
  if (error?.status === 404 || (error?.status === 400 && route.id)) {
    return [
      lead(`No such ${WHAT[route.view] ?? 'thing'}`, {},
        h('div.empty',
          h('p', h('b', `Nothing on this network has that ${route.view === 'block' ? 'number' : 'id'}.`)),
          h('p.addr', route.id),
          h('p', 'Check it for a missing or wrong character. It may also be on another network.'))),
    ];
  }
  if (error?.status === 503) return [lead('No explorer here', {}, h('div.empty', h('p', 'This server does not read the network, so there is nothing to show.')))];
  return [lead('That did not load', {}, h('div.empty', h('p', messageOf(error)), h('div.row', h('button.btn', { type: 'button', onclick: () => render() }, 'Try again'))))];
}

// ---- drawing and moving about -------------------------------------------

function frame(app) {
  const tabs = h('nav.tabs', { 'aria-label': 'Explorer' });
  const input = h('input.input.grow', { type: 'search', name: 'q', placeholder: 'Transaction, block, address, token or pool', 'aria-label': 'Search the network', autocomplete: 'off', spellcheck: false });
  const form = h('form.row.search', { role: 'search', onsubmit: (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (text) go(`/explorer?q=${encodeURIComponent(text)}`);
  } }, input, h('button.btn', { type: 'submit' }, 'Search'));
  const view = h('div.view.ex-page', { 'aria-live': 'polite' });
  const names = h('input.switch', { type: 'checkbox', checked: state.names, onchange: (e) => {
    state.names = e.target.checked;
    try { localStorage.setItem(NAMES_KEY, state.names ? '1' : '0'); } catch { /* a private window: the choice lasts for this page */ }
    render({ keep: true });
  } });
  const foot = h('footer.foot.ex-foot',
    h('span', 'cardafin · open source, Apache 2.0'),
    state.test ? h('span', 'Test network: everything on it is made up') : h('span', `${app.network.chain}: what you see here is real`),
    h('span.grow'),
    state.test ? h('label.check', { title: 'Names of known people and wallets, in place of raw addresses' }, names, 'Show names') : null,
    h('a', { href: '/help' }, 'Help'));
  app.main.append(h('header.box.ex-head', tabs, form), view, foot);
  return { tabs, input, view };
}

let parts;

function go(href, { replace = false } = {}) {
  history[replace ? 'replaceState' : 'pushState'](null, '', href);
  return render();
}

/** The header bar's breadcrumb: Home / Explorer / Transactions / 1a2b3c4d…ef01. */
function crumbs(trail = []) {
  const home = { label: 'Home', href: '/' };
  if (!trail.length) state.app.crumb(home, 'Explorer');
  else state.app.crumb(home, { label: 'Explorer', href: '/explorer' }, ...trail);
}

async function render({ keep = false } = {}) {
  const run = ++state.run;
  const route = routeOf(location.search);
  state.view = route.view;
  fill(parts.tabs, TABS.map((t) => h('a', { href: t.href, 'aria-current': t.view === route.tab ? 'page' : undefined }, t.label)));
  if (route.view === 'search') parts.input.value = route.id;
  else if (!keep) parts.input.value = '';
  if (!keep) parts.view.setAttribute('aria-busy', 'true');
  let result;
  try {
    result = await VIEWS[route.view](route);
  } catch (error) {
    result = { title: 'Not found', crumb: ['Not found'], nodes: problem(route, error) };
  }
  if (run !== state.run) return;
  if (result.go) return go(result.go, { replace: true });
  fill(parts.view, result.nodes);
  parts.view.removeAttribute('aria-busy');
  crumbs(result.crumb);
  document.title = result.title ? `${result.title} · Explorer · cardafin` : 'Explorer · cardafin';
  if (!keep) window.scrollTo(0, 0);
}

async function start() {
  const app = await shell('explorer', { open: true });
  state.app = app;
  state.test = app.summary ? app.summary.kind === 'test' : app.network.test;
  try { state.names = (localStorage.getItem(NAMES_KEY) ?? '1') === '1'; } catch { state.names = true; }
  // A real network has no names of its own to show.
  if (!state.test) state.names = false;
  parts = frame(app);

  // Links inside the explorer (and in the breadcrumb over it) change the view without loading the page again.
  const within = (e) => {
    const a = e.target.closest?.('a[href]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin || url.pathname !== '/explorer') return;
    e.preventDefault();
    go(url.pathname + url.search);
  };
  app.main.addEventListener('click', within);
  document.querySelector('.crumb')?.addEventListener('click', within);
  window.addEventListener('popstate', () => render());
  // The overview is the live one: it follows the network while it is open.
  setInterval(() => {
    if (!document.hidden && state.view === 'overview' && !document.querySelector('dialog[open]')) render({ keep: true });
  }, 20_000);
  await render();
}

if (globalThis.document) start();
