// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /history — everything that came in and went out, by day; search, All / In
// / Out and the filters above it; the receipt of the row you picked on the
// right. ?open=<id> picks a row (an id from the list, a transaction hash or
// a payment id), so other pages can link straight to a receipt.

import { api, messageOf } from '/api.mjs';
import { shell } from '/shell.mjs';
import { h, fill, ada, byDay, timeOf, seg, query, saveFile, toast } from '/kit.mjs';
import { accountName, assetName, loadReceipt, mainAmount, openReceipt, receiptView, titleOf, whereOf } from '/receipt.mjs';
import { NO_FILTER, activeCount, filterItems, toCsv, totals } from '/pages/history-logic.mjs';

const app = await shell('history');

const state = {
  data: null,          // the answer of /v1/accounts/history
  error: null,
  open: query.get('open'),
  picked: null,        // the item whose receipt shows
  f: {
    ...NO_FILTER,
    q: query.get('q') ?? '',
    show: ['in', 'out'].includes(query.get('show')) ? query.get('show') : 'all',
    wallet: query.get('wallet') ?? '',
    account: query.get('account') ?? '',
    unit: query.get('coin') ?? '',
    from: query.get('from') ?? '',
    to: query.get('to') ?? '',
  },
  filterOpen: false,
};

const narrow = () => window.matchMedia('(max-width: 900px)').matches;
const assets = () => state.data?.assets ?? {};

// ---- the fixed parts ---------------------------------------------------------------------

const search = h('input.input.hx-search', { type: 'search', placeholder: 'Name, note, amount or receipt number', 'aria-label': 'Search your history', value: state.f.q, autocomplete: 'off', spellcheck: false });
const show = seg([{ value: 'all', label: 'All' }, { value: 'in', label: 'In' }, { value: 'out', label: 'Out' }], state.f.show, (v) => { state.f.show = v; changed(); }, { label: 'Which way' });
const filterButton = h('button.btn.hx-filter-btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'hx-filter' }, 'Filter ▾');
const filterPanel = h('div.hx-filter', { id: 'hx-filter', hidden: true });
const save = h('button.btn', { type: 'button' }, 'Save as a file');
const sum = h('p.hx-sum', { 'aria-live': 'polite' });
const list = h('div.hx-list', { role: 'listbox', 'aria-label': 'Payments' });
const detail = h('aside.hx-detail', { 'aria-label': 'Receipt' });

app.main.append(
  h('div.hx-head', h('h1', 'History'), save),
  h('div.hx-tools', search, show, filterButton),
  filterPanel,
  sum,
  h('div.hx-panes', list, h('div.hx-side', detail)));

// ---- small parts -------------------------------------------------------------------------

function outIcon() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M9.5 2.5h4v4', 'M13.5 2.5 7.5 8.5', 'M11.5 9.5v4h-9v-9h4']) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return svg;
}

/** The second line of an amount when Convert is on: what the ADA of it is worth. */
function worthLine(item, main) {
  if (!app.convert) return null;
  let lovelace = main.lovelace < 0n ? -main.lovelace : main.lovelace;
  if (lovelace === 0n && main.unit !== 'lovelace') lovelace = app.tokenLovelace(main.unit, item.amounts[main.unit]);
  return lovelace > 0n ? app.fiat(lovelace) : null;
}

function row(item) {
  const main = mainAmount(item, assets());
  const worth = worthLine(item, main);
  const where = whereOf(item);
  const sub = item.kind === 'rewards' ? where : [timeOf(item.at), where].filter(Boolean).join(', ');
  const button = h('button.item', { type: 'button', role: 'option', 'aria-selected': String(state.picked?.id === item.id), dataset: { id: item.id }, onclick: () => pick(item, { byHand: true }) },
    h('span.what', h('b', titleOf(item, assets())), h('span', sub)),
    h(`span.amt${main.incoming ? '.pos' : ''}`, h('span', h('b', main.text), main.more ? ` +${main.more}` : null), worth ? h('small', worth) : null));
  return h('div.hx-row', button,
    item.txHash
      ? h('a.hx-out', { href: `/explorer?tx=${item.txHash}`, target: '_blank', rel: 'noopener', 'aria-label': `Show ${item.receipt ?? 'it'} in the explorer, in a new window`, title: 'Show in the explorer' }, outIcon())
      : h('span.hx-out'));
}

// ---- filters -----------------------------------------------------------------------------

function drawFilter() {
  const data = state.data;
  if (!data) return;
  const wallets = [...new Map(data.accounts.map((a) => [a.walletId, a.walletName]))];
  const accounts = data.accounts.filter((a) => !state.f.wallet || a.walletId === state.f.wallet);
  const units = [...new Set(data.items.flatMap((i) => Object.keys(i.amounts ?? {})))].filter((u) => u !== 'lovelace').sort((a, b) => assetName(a, assets()).localeCompare(assetName(b, assets())));
  const set = (key) => (e) => {
    state.f[key] = e.target.value;
    if (key === 'wallet' && state.f.account && !data.accounts.some((a) => a.rewardAddress === state.f.account && a.walletId === state.f.wallet)) state.f.account = '';
    changed();
    if (key === 'wallet') drawFilter();
  };
  const field = (id, label, control) => h('div.field', h('label', { for: id }, label), control);
  const option = (value, label, current) => h('option', { value, selected: value === current }, label);
  fill(filterPanel,
    field('hx-f-wallet', 'Wallet', h('select.select', { id: 'hx-f-wallet', onchange: set('wallet') }, option('', 'Every wallet', state.f.wallet), wallets.map(([id, name]) => option(id, name, state.f.wallet)))),
    field('hx-f-account', 'Account', h('select.select', { id: 'hx-f-account', onchange: set('account') }, option('', 'Every account', state.f.account), accounts.map((a) => option(a.rewardAddress, accountName(a), state.f.account)))),
    field('hx-f-coin', 'Coin or token', h('select.select', { id: 'hx-f-coin', onchange: set('unit') }, option('', 'Everything', state.f.unit), option('lovelace', 'ADA', state.f.unit), units.map((u) => option(u, assetName(u, assets()), state.f.unit)))),
    field('hx-f-from', 'From', h('input.input', { id: 'hx-f-from', type: 'date', value: state.f.from, max: state.f.to || undefined, onchange: set('from') })),
    field('hx-f-to', 'To', h('input.input', { id: 'hx-f-to', type: 'date', value: state.f.to, min: state.f.from || undefined, onchange: set('to') })),
    h('button.linkbtn.hx-clear', { type: 'button', onclick: () => { Object.assign(state.f, { wallet: '', account: '', unit: '', from: '', to: '' }); changed(); drawFilter(); } }, 'Clear'));
}

function toggleFilter(open = !state.filterOpen) {
  state.filterOpen = open;
  filterPanel.hidden = !open;
  filterButton.setAttribute('aria-expanded', String(open));
  if (open) {
    drawFilter();
    filterPanel.querySelector('select')?.focus();
  }
}

// ---- the list ----------------------------------------------------------------------------

function shown() {
  return state.data ? filterItems(state.data.items, state.f, assets()) : [];
}

function draw() {
  const n = activeCount(state.f);
  filterButton.textContent = n ? `Filter · ${n} ▾` : 'Filter ▾';
  filterButton.classList.toggle('on', n > 0);
  if (state.error) {
    fill(sum, '');
    fill(list, h('p.none.hx-pad', state.error));
    return;
  }
  if (!state.data) {
    fill(sum, h('span.muted', 'Reading your history…'));
    return;
  }
  const items = shown();
  const all = state.data.items.length;
  const t = totals(items, { tokenLovelace: (unit, quantity) => app.tokenLovelace(unit, quantity) });
  const money = (lovelace) => (app.convert ? app.fiat(lovelace) : ada(lovelace));
  fill(sum,
    h('span', items.length === all ? `${all.toLocaleString('en-US')} payment${all === 1 ? '' : 's'}` : `${items.length.toLocaleString('en-US')} of ${all.toLocaleString('en-US')} payments`),
    h('span', 'In ', h('b.num.pos', money(t.inLovelace))),
    h('span', 'Out ', h('b.num', money(t.outLovelace))),
    h('span', { title: 'Network fees you paid. They are not in Out.' }, 'Fees ', h('b.num', money(t.feesLovelace))),
    t.unpriced ? h('span.muted', 'Tokens with no price are not counted') : null);
  save.disabled = items.length === 0;

  if (items.length === 0) {
    const filtered = all > 0;
    fill(list, h('div.none.hx-pad',
      h('p', filtered ? 'Nothing matches.' : 'Nothing here yet. What you receive and send shows up here.'),
      filtered ? h('button.linkbtn', { type: 'button', onclick: clearAll }, 'Show everything') : h('a', { href: '/receive' }, 'Receive')));
    return;
  }
  fill(list,
    byDay(items, (i) => i.at).map((group) => [h('h2.day', group.day), h('div.items', group.items.map(row))]),
    state.data.more ? h('p.muted.hx-pad', 'Only the newest are shown here. Older ones are in the explorer.') : null);
}

function clearAll() {
  Object.assign(state.f, NO_FILTER);
  search.value = '';
  show.set('all');
  if (state.filterOpen) drawFilter();
  changed();
}

/** A filter changed: redraw, and keep the address bar saying what is shown. */
function changed() {
  query.set({ q: state.f.q, show: state.f.show === 'all' ? '' : state.f.show, wallet: state.f.wallet, account: state.f.account, coin: state.f.unit, from: state.f.from, to: state.f.to }, { replace: true });
  draw();
}

// ---- the receipt -------------------------------------------------------------------------

function mark() {
  for (const b of list.querySelectorAll('.item')) b.setAttribute('aria-selected', String(b.dataset.id === state.picked?.id));
}

function showDetail() {
  if (!state.picked) {
    fill(detail, h('p.muted', state.data?.items.length ? 'Pick a row to see its receipt.' : ''));
    return;
  }
  fill(detail, receiptView(app, state.picked, { assets: assets() }));
  detail.scrollTop = 0;
}

let windowOpen = null;
function pick(item, { byHand = false, quiet = false } = {}) {
  state.picked = item;
  mark();
  if (!quiet) query.set({ open: item?.id ?? '' }, { replace: true });
  if (narrow() && byHand && item) {
    windowOpen?.close();
    openReceipt(app, item, { assets: assets(), onClose: () => { windowOpen = null; } }).then((m) => { windowOpen = m; });
    return;
  }
  showDetail();
}

const find = (id) => state.data?.items.find((i) => i.id === id || i.txHash === id || i.paymentId === id);

/** Pick what ?open= names; else the first row, so the pane is never empty. */
async function pickFromAddress({ scroll = true } = {}) {
  const id = query.get('open');
  if (!id) {
    pick(narrow() ? null : (shown()[0] ?? null), { quiet: true });
    return;
  }
  let item = find(id);
  if (!item) {
    // Older than the list goes, or made a moment ago: ask for it by itself.
    const found = await loadReceipt(id).catch(() => null);
    if (found) {
      state.data.assets = { ...state.data.assets, ...found.assets };
      item = found.item;
    }
  }
  if (!item) {
    fill(detail, h('p.muted', 'Nothing in your history has that number.'));
    return;
  }
  state.picked = item;
  mark();
  if (narrow()) {
    windowOpen?.close();
    windowOpen = await openReceipt(app, item, { assets: assets(), onClose: () => { windowOpen = null; } });
  } else showDetail();
  if (scroll) list.querySelector(`.item[data-id="${CSS.escape(item.id)}"]`)?.scrollIntoView({ block: 'center' });
}

// ---- wiring ------------------------------------------------------------------------------

let typing;
search.addEventListener('input', () => {
  clearTimeout(typing);
  typing = setTimeout(() => { state.f.q = search.value; changed(); }, 120);
});
filterButton.addEventListener('click', () => toggleFilter());
save.addEventListener('click', () => {
  const items = shown();
  const d = new Date();
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  saveFile(`cardafin-history-${day}.csv`, toCsv(items, assets()), 'text/csv;charset=utf-8');
  toast(`Saved ${items.length.toLocaleString('en-US')} row${items.length === 1 ? '' : 's'}`);
});
// Up and down move through the list, as in any list of rows.
list.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = [...list.querySelectorAll('.item')];
  const at = rows.indexOf(document.activeElement);
  const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
  if (!narrow()) next.click();
});
window.addEventListener('popstate', () => { if (state.data) pickFromAddress({ scroll: false }); });
// Convert or the currency changed: the second lines and the totals follow (the receipt redraws itself).
app.onChange(() => draw());

draw();
if (state.f.wallet || state.f.account || state.f.unit || state.f.from || state.f.to) toggleFilter(true);
try {
  state.data = await api('/v1/accounts/history');
} catch (error) {
  state.error = messageOf(error);
}
draw();
if (state.filterOpen) drawFilter();
if (state.data) await pickFromAddress();
