// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /wallets?show=addresses — every address of every wallet, as one table. An
// advanced view: the links to it (on Home and on a wallet's "More") show only
// with "Show details" on. Filters, one wallet or all, and the whole list as a
// file. Loaded by /pages/home.mjs, which owns the address.

import { api } from '/api.mjs';
import { shell } from '/shell.mjs';
import { h, fill, ada, short, seg, box, copyButton, saveFile, skeleton, notice, pill } from '/kit.mjs';
import { helpLink } from '/help-sheet.mjs';
import { FILTERS, KIND, STATUS, counts, filterRows, toCsv } from '/pages/addresses-parts.mjs';

const app = await shell('home');
const SHOWN = 400;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
const wallets = () => app.wallets?.wallets ?? [];
const pick = { filter: 'all', wallet: new URLSearchParams(location.search).get('wallet') ?? '' };

app.crumb({ label: 'Home', href: '/' }, 'Every address');
document.title = 'Every address · cardafin';
const view = h('div.view.addr-view');
app.main.append(view);
fill(view, box({ title: 'Every address' }, h('div.box-body', skeleton(), skeleton(), skeleton('block'))));

let data;
try {
  data = await api('/v1/accounts/tracked');
} catch {
  fill(view, box({ title: 'Every address' }, h('div.box-body', notice('bad', 'The list cannot be read right now. Try again in a moment.'), h('div', h('a.btn', { href: '/' }, 'Back to Home')))));
}

function accountOf(r) {
  const many = wallets().find((w) => w.id === r.walletId)?.stakeAccounts.length > 1;
  return many && Number.isInteger(r.accountIndex) ? `${r.walletName}, account ${r.accountIndex}` : r.walletName;
}

function now(r) {
  const holds = (r.tokens ?? 0) + (r.nfts ?? 0);
  const text = STATUS[r.status] ?? r.status;
  const kind = r.status === 'used' || r.status === 'registered' ? 'good' : '';
  return [pill(text, kind), holds ? h('span.muted.small', ` ${plural(holds, 'token')}`) : null, r.where === 'found' ? h('span.muted.small', ' · found further down') : null];
}

function amount(r) {
  if (r.kind === 'stake') return BigInt(r.rewardsLovelace ?? 0) > 0n ? [ada(r.rewardsLovelace), h('span.muted.small', ' rewards')] : '';
  return BigInt(r.lovelace ?? 0) > 0n ? ada(r.lovelace) : '';
}

function draw() {
  const n = counts(data.rows, pick.wallet);
  const rows = filterRows(data.rows, pick);
  const shown = rows.slice(0, SHOWN);
  const filter = seg(Object.keys(FILTERS).map((value) => ({ value, label: h('span', FILTERS[value][0], h('span.count', String(n[value]))) })), pick.filter, (v) => { pick.filter = v; draw(); }, { label: 'Which addresses' });
  const which = h('select.select.sm.auto', { 'aria-label': 'Wallet', onchange: (e) => { pick.wallet = e.target.value; draw(); } },
    h('option', { value: '' }, 'All wallets'), wallets().map((w) => h('option', { value: w.id, selected: w.id === pick.wallet }, w.name)));
  const save = h('button.btn.sm', { type: 'button', onclick: () => saveFile('cardafin-addresses.csv', toCsv(rows), 'text/csv') }, 'Save as a file');
  fill(view,
    box({ title: h('h1', 'Every address', helpLink('inside', { about: 'What is inside a wallet' })), tools: [which, save], foot: null },
      h('div.box-body.addr-top',
        h('p.muted', `${plural(data.accounts, 'account')}, ${plural(data.used, 'address', 'addresses')} used, ${data.funded.toLocaleString('en-US')} with money. All of them are yours. Send and Receive choose the right one for you.`),
        h('div.scroll.addr-filter', filter)),
      rows.length
        ? h('div.scroll', h('table.dense.addr-table',
          h('thead', h('tr', h('th', 'Wallet'), h('th', 'Kind'), h('th', 'Path'), h('th', 'Address'), h('th', 'Now'), h('th.num', 'ADA'))),
          h('tbody', shown.map((r) => h('tr',
            h('td', accountOf(r)),
            h('td', KIND[r.kind] ?? r.kind),
            h('td.mono.addr-path', r.path ?? ''),
            h('td.nowrap', h('span.mono.addr-a', { title: r.address }, short(r.address, 16, 8)), ' ', copyButton(r.address, 'Copy', 'linkbtn')),
            h('td.nowrap', now(r)),
            h('td.num', amount(r)))))))
        : h('div.empty', h('h3', 'No address fits'), h('p', 'Choose another filter, or all wallets.')),
      rows.length > shown.length ? h('div.box-foot.row.spread', h('span.muted', `The first ${shown.length} of ${rows.length.toLocaleString('en-US')}. The file has them all.`), save.cloneNode(true)) : null));
  const again = view.querySelector('.box-foot .btn');
  if (again) again.addEventListener('click', () => saveFile('cardafin-addresses.csv', toCsv(rows), 'text/csv'));
}

if (data) {
  draw();
  app.onChange(draw);
}
