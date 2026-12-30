// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /activity (and /history, its old address) — everything that came in and
// went out, one list by day; search, All / In / Out and the filters above
// it. A row opens its receipt in a sheet at the side. ?open=<id> opens one
// straight away (an id from the list, a transaction hash or a payment id),
// so emails and other pages can link to a receipt.

import { api, messageOf } from '/api.mjs';
import { shell } from '/shell.mjs';
import { h, fill, ada, byDay, timeOf, seg, query, saveFile, toast, sheet, skeleton, detail as adv, short, approx, kindPill } from '/kit.mjs';
import { accountName, assetName, loadReceipt, mainAmount, receiptView, titleOf, whereOf } from '/receipt.mjs';
import { NO_FILTER, activeCount, filterItems, toCsv, totals } from '/pages/history-logic.mjs';

const app = await shell('activity');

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

const assets = () => state.data?.assets ?? {};

// ---- the fixed parts ---------------------------------------------------------------------

const search = h('input.input.sm.hx-search', { type: 'search', placeholder: 'Search a name, a note, an amount', 'aria-label': 'Search your activity', value: state.f.q, autocomplete: 'off', spellcheck: false });
const show = seg([{ value: 'all', label: 'All' }, { value: 'in', label: 'In' }, { value: 'out', label: 'Out' }], state.f.show, (v) => { state.f.show = v; changed(); }, { label: 'Which way' });
const filterButton = h('button.btn.sm.hx-filter-btn', { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'hx-filter' }, 'Filter');
const filterPanel = h('div.hx-filter', { id: 'hx-filter', hidden: true });
const save = h('button.btn.sm', { type: 'button' }, 'Save as a file');
show.classList.add('hx-show');
const sum = h('p.hx-sum', { 'aria-live': 'polite' });
const list = h('div.hx-list', { 'aria-label': 'Payments' });
// Payment requests: what you are asked for (Pay, Decline), above everything that already happened.
const asks = h('div.hx-asks', { id: 'requests', 'aria-label': 'Payment requests' });
app.main.append(h('div.view.activity',
  h('section.box',
    h('div.box-head', h('h1', 'Activity'), h('div.tools.hx-tools', search, show, filterButton, save)),
    filterPanel,
    asks,
    sum,
    list)));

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
  const open = () => pick(item, { byHand: true });
  // The row is a plain row: what opens it by keyboard is the button in its second cell, whose
  // area covers the row (the system's .rowlink), so the explorer link beside it is not inside a button.
  return h('tr.click.hx-item', { 'aria-current': state.picked?.id === item.id ? 'true' : undefined, dataset: { id: item.id }, onclick: (e) => { if (!e.target.closest('a')) open(); } },
    h('td.hx-kind', kindPill(item)),
    h('td.hx-what', h('button.rowlink', { type: 'button', onclick: (e) => { e.stopPropagation(); open(); } }, h('b.clip', titleOf(item, assets()))), item.note ? h('span.muted.clip', ` ${item.note}`) : null, item.txHash ? adv(h('span.mono', ` ${short(item.txHash, 8, 6)}`)) : null),
    h('td.hx-when.muted.nowrap', item.kind === 'rewards' ? '' : timeOf(item.at)),
    h('td.hx-where.muted', h('span.clip', where)),
    h(`td.num.hx-amt${main.incoming ? '.pos' : ''}`, main.text.replace(/^-/, '−'), main.more ? ` +${main.more}` : null, worth ? h('small.muted', ` ${approx(worth)}`) : null),
    h('td.hx-out', item.txHash
      ? h('a', { href: `/explorer?tx=${item.txHash}`, target: '_blank', rel: 'noopener', 'aria-label': `Show ${item.receipt ?? 'it'} in the explorer, in a new window`, title: 'Show in the explorer' }, outIcon())
      : null));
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

const approxIf = (text) => approx(text);

function draw() {
  const n = activeCount(state.f);
  filterButton.textContent = n ? `Filter · ${n}` : 'Filter';
  filterButton.classList.toggle('on', n > 0);
  if (state.error) {
    fill(sum, '');
    fill(list, h('p.none.hx-pad', state.error));
    return;
  }
  if (!state.data) {
    fill(sum, h('span.muted', 'Reading your activity…'));
    fill(list, h('div.hx-pad', skeleton(), skeleton(), skeleton()));
    return;
  }
  const items = shown();
  const all = state.data.items.length;
  const t = totals(items, { tokenLovelace: (unit, quantity) => app.tokenLovelace(unit, quantity) });
  const money = (lovelace) => (app.convert ? app.fiat(lovelace) : ada(lovelace));
  fill(sum,
    h('span', items.length === all ? `${all.toLocaleString('en-US')} payment${all === 1 ? '' : 's'}` : `${items.length.toLocaleString('en-US')} of ${all.toLocaleString('en-US')} payments`),
    h('span', 'In ', h('b.num.pos', approxIf(money(t.inLovelace)))),
    h('span', 'Out ', h('b.num', approxIf(money(t.outLovelace)))),
    h('span', { title: 'Network fees you paid. They are not in Out.' }, 'Fees ', h('b.num', approxIf(money(t.feesLovelace)))),
    t.unpriced ? h('span.muted', 'Tokens with no price are not counted') : null);
  save.disabled = items.length === 0;

  if (items.length === 0) {
    const filtered = all > 0;
    fill(list, h('div.empty',
      h('h3', filtered ? 'Nothing matches' : 'Nothing here yet'),
      h('p', filtered ? 'No payment fits what you searched for and the filters you set.' : 'What you receive and send shows up here.'),
      h('div.row', filtered ? h('button.btn', { type: 'button', onclick: clearAll }, 'Show everything') : h('a.btn.primary', { href: '/receive' }, 'Receive'))));
    return;
  }
  fill(list,
    h('div.scroll', h('table.hx-table',
      h('thead', h('tr', h('th', 'Type'), h('th', 'Who or what'), h('th', 'Time'), h('th', 'Wallet'), h('th.at-end', 'Amount'), h('th', h('span.sr-only', 'Explorer')))),
      byDay(items, (i) => i.at).map((group) => h('tbody', h('tr.hx-day', h('th', { colSpan: 6, scope: 'rowgroup' }, group.day)), group.items.map(row))))),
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
  for (const b of list.querySelectorAll('.hx-item')) { if (b.dataset.id === state.picked?.id) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
}

let open = null; // the side sheet with the receipt, while it is open

/** The receipt of `item`, in a sheet at the side. Closing it lets go of the row. */
function showDetail() {
  const item = state.picked;
  if (open) { const was = open; open = null; was.close(); }
  if (!item) return;
  const m = sheet({ title: 'Receipt', body: [receiptView(app, item, { assets: assets() })], onClose: () => {
    if (open !== m) return;
    open = null;
    state.picked = null;
    mark();
    query.set({ open: '' }, { replace: true });
  } });
  m.body.classList.add('hx-detail');
  m.el.classList.add('rc-window');
  open = m;
}

function pick(item, { quiet = false } = {}) {
  state.picked = item;
  mark();
  if (!quiet) query.set({ open: item?.id ?? '' }, { replace: true });
  showDetail();
}

const find = (id) => state.data?.items.find((i) => i.id === id || i.txHash === id || i.paymentId === id);

/** Open what ?open= names. */
async function pickFromAddress({ scroll = true } = {}) {
  const id = query.get('open');
  if (!id) { if (state.picked) pick(null, { quiet: true }); return; }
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
    toast('Nothing in your activity has that number.', { bad: true });
    return;
  }
  state.picked = item;
  mark();
  showDetail();
  if (scroll) list.querySelector(`.hx-item[data-id="${CSS.escape(item.id)}"]`)?.scrollIntoView({ block: 'center' });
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
  saveFile(`cardafin-activity-${day}.csv`, toCsv(items, assets()), 'text/csv;charset=utf-8');
  toast(`Saved ${items.length.toLocaleString('en-US')} row${items.length === 1 ? '' : 's'}`);
});
// Up and down move through the list, as in any list of rows.
list.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const rows = [...list.querySelectorAll('.hx-item')];
  const at = rows.indexOf(document.activeElement?.closest('.hx-item'));
  const next = rows[at + (e.key === 'ArrowDown' ? 1 : -1)];
  if (at < 0 || !next) return;
  e.preventDefault();
  next.querySelector('.rowlink')?.focus();
});
window.addEventListener('popstate', () => { if (state.data) pickFromAddress({ scroll: false }); });
// Convert or the currency changed: the second lines and the totals follow (the receipt redraws itself).
app.onChange(() => draw());

async function drawAsks() {
  const found = await api('/v1/accounts/requests').catch(() => null);
  if (!found) return;
  const open = found.toYou.filter((r) => r.status === 'open');
  const mine = found.asked.filter((r) => r.status === 'open').length;
  const answer = (r, path, done) => async (e) => {
    e.target.disabled = true;
    try {
      await api(path, { method: 'POST', body: { id: r.id } });
      toast(done);
    } catch (error) {
      toast(messageOf(error));
    }
    await drawAsks();
  };
  fill(asks,
    open.map((r) => h('div.note.accent.hx-ask', { dataset: { request: r.id } },
      h('span', h('b', r.text.split(' — ')[0]), r.note ? ` — ${r.note}` : ''),
      h('span.row', h('a.btn.primary', { href: `/pay?r=${encodeURIComponent(r.id)}`, 'aria-label': `Pay: ${r.text.split(' — ')[0]}` }, 'Pay'), h('button.btn', { type: 'button', 'aria-label': `Decline: ${r.text.split(' — ')[0]}`, onclick: answer(r, '/v1/accounts/requests/decline', 'Declined. They are told.') }, 'Decline')))),
    mine ? h('p.muted.small.hx-pad', `You are waiting for ${mine} payment${mine === 1 ? '' : 's'} you asked for. `, h('a', { href: '/pay' }, 'See them')) : null);
}
drawAsks();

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
