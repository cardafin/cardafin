// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /wallet?id=… — one wallet: its accounts on the left, and on the right the
// account you picked (its addresses as a map, staking, keys), or
// ?show=holdings (its coins and tokens), or ?show=more (add accounts, all
// addresses, rename, remove).

import { stopPaymentsWindow } from '/stop-payments.mjs';
import { api } from '/api.mjs';
import { helpLink } from '/help-sheet.mjs';
import { activateAccount, delegateTo, proveAccount, quoteMove, refreshFromWallet, removeStakeAccount, renameWallet, signAndSubmit, stakeWith } from '/auth.mjs';
import { shell } from '/shell.mjs';
import { h, fill, ada, adaNumber, qty, fiatText, short, modal, confirmBox, toast, seg, fillBar, query, copyButton, busy, box, pill, notice, detail, approx } from '/kit.mjs';
import { openToken, tokenMark, tokenName, starButton, isStarred, onTokenChoice, apartOf } from '/token-window.mjs';
import { accountLabel, addWalletWindow, adaPlus, coinLine, heaps, holdingsOf, percent, signingWallet, sums } from '/pages/wallets-parts.mjs';

const app = await shell('wallet');
const id = query.get('id');
const quiet = (promise, fallback = null) => promise.catch(() => fallback);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const tabs = h('nav.tabs.wp-tabs', { 'aria-label': 'Your wallets' });
const side = h('section.box.side.wp-side');
const main = h('div.lead.wp-main');
app.main.append(h('div.view', tabs, h('div.split', side, main)));

let view = null;        // the /v1/accounts/wallet answer
let pools = null;       // { epoch, pools }
let find = '';          // "Find an account or a pool"
const open = { chain: 'external', only: false, picked: null, all: false };

const CHAINS = [
  { id: 'external', name: 'Receive', about: 'to give to people (base)' },
  { id: 'internal', name: 'Change', about: 'what comes back after you pay (base)' },
  { id: 'enterprise', name: 'Enterprise', about: 'without a stake part: it earns nothing' },
  { id: 'enterpriseInternal', name: 'Enterprise change', about: 'what comes back, without a stake part', quiet: true },
];

const accountName = (a) => (a.accountIndex === null ? 'Account' : `Account ${a.accountIndex}`);
const money = (lovelace) => (app.convert ? fiat(lovelace) : ada(lovelace));
/** In this wallet's own currency, if it has one. */
const fiat = (lovelace) => fiatText(app.worth(lovelace, app.walletCurrency(id)), app.walletCurrency(id));
const has = (r) => BigInt(r.lovelace) > 0n || r.tokens + r.nfts > 0;
const usedCount = (a) => CHAINS.reduce((n, c) => n + cellsOf(a, c.id).filter((x) => x.state !== 'none' && x.state !== 'next').length, 0) + a.elsewhere.filter((r) => r.chain === null).length;

function current() {
  const show = query.get('show');
  if (show === 'holdings' || show === 'more') return null;
  return view.stakeAccounts.find((a) => a.rewardAddress === show) ?? view.stakeAccounts[0] ?? null;
}

function go(show, extra = {}) {
  query.set({ show, do: undefined, ...extra });
  open.picked = null;
  open.chain = 'external';
  open.only = false;
  draw();
  window.scrollTo(0, 0);
}

// ---- the strip of wallets across the top --------------------------------------------------

function drawTabs() {
  app.crumb({ label: 'Home', href: '/' }, view?.name ?? 'Wallet');
  fill(tabs,
    (app.wallets?.wallets ?? []).map((w) => h('a.wp-tab', { href: `/wallet?id=${encodeURIComponent(w.id)}`, 'aria-current': w.id === id ? 'page' : undefined }, w.name, h('span.num', app.walletMoney(w)))));
}

// ---- the wallet pane ----------------------------------------------------------------------

function rename() {
  const input = h('input.input', { id: 'wallet-name', value: view.name, maxLength: 40 });
  const save = h('button.btn.primary', { type: 'submit' }, 'Save');
  const m = modal({
    title: 'Name this wallet',
    body: [h('form.stack', { id: 'rename', onsubmit: (e) => { e.preventDefault(); busy(save, async () => { await renameWallet(id, input.value); m.close(); await load(); }); } },
      h('div.field', h('label', { for: 'wallet-name' }, 'Name'), input, h('span.hint', 'Only you see it. It changes nothing in the wallet itself.')),
      h('div.row.end', save))],
  });
  m.el.classList.add('tokwin');
  input.select();
}

function pencil() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', 'M2.5 13.5l.8-3.2 7.6-7.6 2.4 2.4-7.6 7.6zM9.7 3.9l2.4 2.4');
  svg.append(p);
  return h('button.wp-pencil', { type: 'button', 'aria-label': 'Rename this wallet', title: 'Rename', onclick: rename }, svg);
}

function drawSide() {
  const show = query.get('show');
  const cur = current();
  const p = view.portfolio;
  const used = view.stakeAccounts.reduce((n, a) => n + usedCount(a), 0);
  const many = view.stakeAccounts.length > 8;
  const q = find.trim().toLowerCase();
  const accounts = view.stakeAccounts.filter((a) => !q || accountName(a).toLowerCase().includes(q) || String(a.accountIndex) === q || (a.stake.pool ? `${a.stake.pool.ticker} ${a.stake.pool.name}` : 'not staked').toLowerCase().includes(q));
  const currency = app.convert ? h('select.select.auto.wp-cur', { 'aria-label': 'Show this wallet in', title: 'Show this wallet in', onchange: (e) => app.setWalletCurrency(id, e.target.value) },
    Object.keys(app.rates.ada).map((c) => h('option', { value: c, selected: c === app.walletCurrency(id) }, c))) : null;
  const rows = h('div.items',
    h('button.item', { type: 'button', 'aria-current': show === 'holdings' ? 'true' : undefined, onclick: () => go('holdings') },
      h('span.what', h('b', 'Coins and tokens'), h('span', 'ADA, and everything else in it')), h('span.amt', String(holdingsOf(p).length + 1))),
    accounts.map((a) => h('button.item', { type: 'button', 'aria-current': cur === a ? 'true' : undefined, onclick: () => go(a.rewardAddress) },
      h('span.what', h('b', accountName(a), (a.yours ?? a.linked) ? null : h('span.tag.wp-watch', 'Only watched')), h('span', a.stake.pool ? `Staked with ${a.stake.pool.ticker}` : 'Not staked')),
      h('span.amt', h('span', money(a.portfolio.lovelace)), h('small', app.convert ? adaPlus(a.portfolio) : holdingsOf(a.portfolio).length ? `+${holdingsOf(a.portfolio).length}` : '')))),
    q && !accounts.length ? h('p.muted.wp-none', 'No account fits.') : null,
    h('button.item', { type: 'button', 'aria-current': show === 'more' ? 'true' : undefined, onclick: () => go('more') }, h('span.what', h('b', 'More: add accounts, all addresses'))));
  const search = many ? h('input.input', { type: 'search', placeholder: 'Find an account or a pool', 'aria-label': 'Find an account or a pool', value: find, oninput: (e) => { find = e.target.value; drawSide(); side.querySelector('input[type=search]')?.focus(); } }) : null;
  fill(side,
    h('div.box-head', h('h1', view.name), pencil()),
    h('div.wp-about',
      h('div.wp-total', h('b.num', money(p.lovelace)), currency),
      app.convert ? h('span.muted.small', adaPlus(p)) : h('span.muted.small.num', approx(fiat(p.lovelace))),
      coinLine(p),
      h('span.muted.small', plural(view.stakeAccounts.length, 'account'), detail(h('span', `, ${plural(used, 'address', 'addresses')} used`))),
      search),
    rows);
}

// ---- an account: the address map ------------------------------------------------------------

/** Every number of one kind of address, in order: { index, state: money | used | next | none, row? }. */
function cellsOf(a, chain) {
  const byIndex = new Map();
  for (const r of a.addresses[chain] ?? []) byIndex.set(r.index, r);
  for (const r of a.elsewhere) if (r.chain === chain && r.index !== null) byIndex.set(r.index, r);
  const d = a.discovery[chain];
  if (!a.hasAccountKey || (!byIndex.size && d.lastUsed === null)) return [];
  const next = (d.lastUsed ?? -1) + 1;
  const count = Math.max(byIndex.size ? Math.max(...byIndex.keys()) + 1 : 0, next + 1);
  return Array.from({ length: count }, (_, index) => {
    const row = byIndex.get(index);
    const state = row && has(row) ? 'money' : row?.used ? 'used' : index === next ? 'next' : 'none';
    return { index, state, row };
  });
}

/** A short strip that sums up many numbers: each square stands for a run of them. */
function strip(cells, squares, big = false) {
  if (!cells.length) return h('span');
  const n = Math.min(squares, cells.length);
  const out = [];
  for (let i = 0; i < n; i++) {
    const run = cells.slice(Math.floor((i * cells.length) / n), Math.floor(((i + 1) * cells.length) / n));
    const withMoney = run.filter((c) => c.state === 'money').length;
    const state = withMoney ? 'money' : run.some((c) => c.state === 'used') ? 'used' : run.some((c) => c.state === 'next') ? 'next' : 'none';
    // In the big band a square is darker the more of its numbers hold money.
    out.push(h(`i.${state}`, big && withMoney ? { style: { opacity: String(0.45 + 0.55 * (withMoney / run.length)) } } : null));
  }
  return h(`span.wp-strip${big ? '.big' : ''}`, { 'aria-hidden': 'true' }, out);
}

function picked(a, cell) {
  const r = cell.row;
  const words = { money: 'Holds money', used: 'Used, empty now', next: 'Next in line', none: 'Not used yet' }[cell.state];
  if (!r) return h('p.note.wp-picked', h('b', `Number ${cell.index}: ${words}. `), 'cardafin lists its address once this wallet shows more of its numbers (More, then ask the wallet again).');
  return h('div.note.wp-picked',
    h('div.row.spread', h('b', `Number ${cell.index}: ${words}`), h('span.num', has(r) ? `${ada(r.lovelace)}${r.tokens + r.nfts ? ` +${r.tokens + r.nfts}` : ''}` : '')),
    h('div.addr', r.address),
    h('div.row', copyButton(r.address, 'Copy address'), h('span.muted.mono', r.path ?? ''), h('a', { href: `/explorer?address=${encodeURIComponent(r.address)}` }, 'See it in the explorer')));
}

function addressMap(a) {
  if (!a.hasAccountKey) {
    const rows = a.elsewhere;
    return box({ title: h('h2', 'Addresses ', h('span.count', `${rows.length.toLocaleString('en-US')} used, ${rows.filter(has).length} with money`)), cls: 'adv' },
      h('p.muted.wp-pad', 'This wallet has not shared its account key, so cardafin sees only the addresses that were used, and cannot tell receive from change. Open More and ask the wallet again to see them all. Lace and some other wallets never share it with a website: for those, copy the account public key from the wallet and paste it under Add a wallet.'),
      h('div.items', rows.slice(0, 40).map((r) => h('div.item', h('span.addr', short(r.address, 20, 8), ' ', copyButton(r.address, 'Copy', 'linkbtn')), h('span.amt', has(r) ? ada(r.lovelace) : 'empty')))));
  }
  const chains = CHAINS.map((c) => ({ ...c, cells: cellsOf(a, c.id) })).filter((c) => c.id === 'external' || c.id === 'internal' || c.cells.some((x) => x.state === 'money' || x.state === 'used'));
  let used = 0, withMoney = 0;
  const rows = [];
  for (const c of chains) {
    const u = c.cells.filter((x) => x.state === 'money' || x.state === 'used');
    const m = c.cells.filter((x) => x.state === 'money');
    used += u.length;
    withMoney += m.length;
    const isOpen = open.chain === c.id;
    const large = c.cells.length > 60;
    const sum = m.reduce((n, x) => n + BigInt(x.row.lovelace), 0n);
    rows.push(h('div.wp-kind', { 'aria-expanded': String(isOpen) },
      h('button.wp-kind-name', { type: 'button', onclick: () => { open.chain = isOpen ? null : c.id; open.picked = null; open.only = false; drawMain(); } },
        h('span.muted', isOpen ? '– ' : '+ '), h('b', c.name), h('small.muted', c.about)),
      isOpen && large ? h('span') : strip(c.cells, 13),
      h('span.num', u.length.toLocaleString('en-US')), h('span.num', m.length.toLocaleString('en-US')), h('span.num', adaNumber(sum))));
    if (!isOpen) continue;
    if (large) rows.push(strip(c.cells, 48, true));
    const shown = open.only ? c.cells.filter((x) => x.state === 'money') : c.cells;
    const pick = (cell) => { open.picked = open.picked === cell.index ? null : cell.index; drawMain(); };
    const findBox = h('input.input.sm.grow', { placeholder: 'Number or address', 'aria-label': 'Number or address' });
    const doFind = (e) => {
      e.preventDefault();
      const v = findBox.value.trim();
      const hit = c.cells.find((x) => String(x.index) === v || (v.length > 8 && x.row?.address === v));
      if (!hit) return toast(/^\d+$/.test(v) ? `There is no number ${v} here yet` : 'That address is not one of these', { bad: true });
      open.only = false;
      open.picked = hit.index;
      drawMain();
      document.querySelector('.wp-cells [aria-pressed="true"]')?.scrollIntoView({ block: 'center' });
    };
    if (u.length > 20) {
      rows.push(h('div.row.spread.wp-filter',
        seg([{ value: 'all', label: 'All' }, { value: 'money', label: `Only the ${m.length} with money` }], open.only ? 'money' : 'all', (v) => { open.only = v === 'money'; drawMain(); }, { cls: 'seg.wp-seg', label: 'Which numbers' }),
        h('form.row', { onsubmit: doFind }, findBox, h('button.btn.sm', { type: 'submit' }, 'Find'))));
    }
    rows.push(h(`div.cells.wp-cells${shown.length > 144 ? '.scrolls' : ''}`, shown.map((cell) =>
      h(`button${cell.state === 'none' ? '' : `.${cell.state}`}`, { type: 'button', 'aria-pressed': String(open.picked === cell.index), title: { money: 'Holds money', used: 'Used, empty now', next: 'Next in line', none: 'Not used yet' }[cell.state], onclick: () => pick(cell) }, String(cell.index)))));
    const sel = c.cells.find((x) => x.index === open.picked);
    if (sel) rows.push(picked(a, sel));
  }
  const pool = a.stake.pool;
  rows.push(h('div.wp-kind.stake',
    h('div.wp-kind-name', h('b', 'Stake'), h('small.muted', 'one for the account, in all its base addresses')),
    h('span.mono.nowrap', short(a.rewardAddress, 18, 6), ' ', copyButton(a.rewardAddress, 'Copy', 'linkbtn')),
    h('span.wp-stake-say', pool ? `${pool.ticker}, ${adaNumber(a.stake.rewardsLovelace)} in rewards` : 'Not staked')));

  return box({ title: h('h2', 'Addresses ', h('span.count', `${used.toLocaleString('en-US')} used, ${withMoney.toLocaleString('en-US')} with money`)), cls: 'adv' },
    h('div.box-body',
      h('p.muted.small', (a.yours ?? a.linked) ? 'All of them are yours, and lead to this account. Send and Receive choose the right one for you.' : 'All of them lead to this account.'),
      h('div.wp-kinds',
        h('div.wp-kind.head', h('span', 'Kind'), h('span', 'All its numbers'), h('span.at-end', 'Used'), h('span.at-end', 'With money'), h('span.at-end', '₳')),
        rows),
      h('div.legend', h('span', h('i.money'), 'Holds money'), h('span', h('i.used'), 'Used, empty now'), h('span', h('i.next'), 'Next in line'), h('span', h('i'), 'Not used yet'))));
}

// ---- an account: staking, keys, tidy up -----------------------------------------------------

const keeps = (p) => `${ada(p.fixedCostLovelace)} and ${p.marginPercent}% of what the whole pool earns`;

/** Why a staking transaction was not made or not sent, in plain words. */
function stakeError(e) {
  const reason = e?.details?.reason;
  if (reason === 'same-pool') return 'This account is already staked with that pool.';
  if (reason === 'no-such-pool') return 'That pool is not on this network any more. Choose another.';
  if (reason === 'pool-retired') return 'That pool has closed. Choose another.';
  if (reason === 'no-rewards') return 'There are no rewards to take yet.';
  if (reason === 'not-staked') return 'This account is not staked.';
  if (reason === 'payer-open') return 'You have several things waiting to be signed. Finish one, or wait a few minutes.';
  if (e?.code === 'INSUFFICIENT_FUNDS') return 'This account does not hold enough ADA for this. The first pool takes a ₳2.00 deposit, which comes back when you stop, and every change takes a small network fee. Put some ADA in the account first.';
  if (e?.code === 'NOT_CONFIGURED') return 'Sending is not switched on here yet, so staking cannot be changed.';
  // The network's own rule: rewards leave only an account that has said who votes for it.
  if (/DRep|drep|WdrlNotDelegated/.test(e?.message ?? '')) return 'The network wants this account to say who votes for it before its rewards can be taken. Take them again and choose to abstain.';
  return e?.message ?? String(e);
}

/**
 * Change an account's staking: `action` is 'delegate' (with a pool),
 * 'withdraw' or 'stop'. It is a transaction the wallet signs. Returns the
 * words to say afterwards.
 */
async function stakeNow(a, action, poolId, vote) {
  const wallet = await signingWallet(view.label, view.name);
  try {
    const { summary } = await stakeWith(wallet, a.rewardAddress, action, { poolId, vote });
    if (action === 'delegate') return summary.registers ? 'Pool chosen. ₳2.00 is set aside while you stake, and it starts earning in two epochs.' : 'Pool changed. It starts earning there in two epochs.';
    if (action === 'withdraw') return `${ada(summary.withdrawn)} of rewards are on their way into this account.`;
    return `Staking stopped. The ₳2.00 deposit is on its way back${BigInt(summary.withdrawn) > 0n ? `, with ${ada(summary.withdrawn)} of rewards` : ''}.`;
  } catch (e) {
    // Development only: the test wallet built into the dev console signs payments, not staking
    // transactions. On the Dev network a signed message does the same (never on a real one).
    if (app.network.dev && action !== 'withdraw' && /payments and native-script mints only/.test(e?.message ?? '')) {
      await delegateTo(wallet, a.rewardAddress, action === 'stop' ? null : poolId);
      return action === 'stop' ? 'Staking stopped' : 'Pool chosen. It starts earning there in two epochs.';
    }
    throw e;
  }
}

async function choosePool(a) {
  pools ??= await quiet(api('/v1/accounts/pools'));
  const error = h('p.neg', { role: 'alert' });
  const m = modal({ title: a.stake.pool ? 'Change pool' : 'Choose a pool', wide: true, body: [] });
  m.el.classList.add('tokwin');
  const choose = (poolId, button) => busy(button, async () => {
    error.textContent = '';
    let said;
    try {
      said = await stakeNow(a, poolId ? 'delegate' : 'stop', poolId);
    } catch (e) {
      error.textContent = stakeError(e);
      return;
    }
    m.close();
    toast(said);
    await load();
  });
  const list = (pools?.pools ?? []).slice().sort((x, y) => Number(x.retiringEpoch !== null) - Number(y.retiringEpoch !== null) || x.saturationPercent - y.saturationPercent);
  fill(m.body,
    h('p', `A pool does the staking for ${accountLabel(view.name, a, view.stakeAccounts.length)}. Your ADA stays in your account, and you can spend it at any time. Your wallet shows the transaction and asks you to sign it.`),
    h('p.muted', a.stake.registered ? 'Changing pool costs a small network fee.' : 'The first time, the network sets aside ₳2.00 while the account is staked. It comes back when you stop. There is a small network fee too.'),
    error,
    list.length ? h('div.scroll', h('table',
      h('thead', h('tr', h('th', 'Pool'), h('th', 'Name'), h('th', 'Full'), h('th', 'It keeps'), h('th'))),
      h('tbody', list.map((p) => {
        const mine = a.stake.pool?.poolId === p.poolId;
        const closed = p.retiringEpoch !== null;
        const b = h('button.btn.sm', { type: 'button', disabled: mine || (closed && p.retiringEpoch <= (pools.epoch ?? 0)) }, mine ? 'Yours now' : 'Choose');
        b.addEventListener('click', () => choose(p.poolId, b));
        return h('tr', { 'aria-current': mine ? 'true' : undefined },
          h('td', h('b', p.ticker)),
          h('td', p.name, closed ? h('div.neg', `Closes in epoch ${p.retiringEpoch}`) : p.saturationPercent > 100 ? h('div.neg', 'Too full: everyone in it earns less') : null),
          h('td.nowrap', fillBar(p.saturationPercent), h('span.num', `${p.saturationPercent}%`)),
          h('td', keeps(p)), h('td.at-end', b));
      })))) : h('p.none', 'The pools cannot be read right now.'),
    a.stake.pool ? h('div', (() => { const b = h('button.btn.quiet', { type: 'button' }, 'Stop staking'); b.addEventListener('click', () => choose(null, b)); return b; })()) : null);
}

function staking(a) {
  const pool = a.stake.pool;
  const mine = a.yours ?? a.linked;
  const change = h('button.btn.sm', { type: 'button', onclick: () => choosePool(a) }, pool ? 'Change pool' : 'Choose a pool');
  // Rewards sit beside the account until they are taken: a transaction, for a small network fee.
  const said = h('p.neg.wp-said', { role: 'alert' });
  const takes = (vote) => (e) => busy(e.currentTarget, async () => {
    fill(said);
    try {
      toast(await stakeNow(a, 'withdraw', undefined, vote));
      await load();
    } catch (err) {
      const text = stakeError(err);
      fill(said, text, /who votes for it/.test(text) ? [' ', h('button.linkbtn', { type: 'button', onclick: takes('abstain') }, 'Take them and abstain')] : null);
    }
  });
  const take = BigInt(a.stake.rewardsLovelace ?? 0) > 0n ? h('button.btn.sm', { type: 'button', id: 'take-rewards', onclick: takes() }, 'Take rewards') : null;
  const stop = pool ? h('button.btn.sm.danger', { type: 'button', id: 'stop-staking', onclick: (e) => busy(e.currentTarget, async () => {
    fill(said);
    try {
      toast(await stakeNow(a, 'stop'));
      await load();
    } catch (err) { fill(said, stakeError(err)); }
  }) }, 'Stop staking') : null;
  return box({ title: 'Staking', id: 'staking', tools: mine ? [change, take, stop] : null },
    pool ? h('div.pairs',
      h('div', h('span', 'Pool'), h('span', h('b', pool.ticker), ` ${pool.name}`, a.stake.delegatedSinceEpoch !== null ? detail(h('span', ` since epoch ${a.stake.delegatedSinceEpoch}`)) : null)),
      h('div', h('span', 'How full it is'), h('span', h('span', { class: pool.saturationPercent > 100 ? 'bad num' : 'num' }, `${pool.saturationPercent}%`), pool.saturationPercent > 100 ? ' Too full: everyone in it earns less.' : '')),
      h('div', h('span', 'The pool keeps'), h('span', keeps(pool))),
      pool.retiringEpoch !== null ? h('div', h('span', 'Closing'), h('span.neg', 'Soon. Choose another pool before it does.', detail(h('span', ` Epoch ${pool.retiringEpoch}.`)))) : null,
      h('div', h('span', 'Rewards to take'), h('span', h('span.num', ada(a.stake.rewardsLovelace)), BigInt(a.stake.rewardsLovelace ?? 0) > 0n ? h('span.muted.num', ` ${approx(fiat(a.stake.rewardsLovelace))}`) : null)))
      : h('div.box-body', h('p', h('span.status', h('i.dot.off'), 'Not staked'), '. This account earns nothing yet.')),
    h('div.wp-note', 'Staked ADA earns a little more ADA every five days. It stays in this account, and you can spend it at any time.', said));
}

function keys(a) {
  const line = (label, text, copy) => h('div', h('span', label), h('span', h('span.mono', text), copy ? [' ', copyButton(copy, 'Copy', 'linkbtn')] : null));
  return box({ title: 'Keys', id: 'keys', cls: 'adv', tools: h('a', { href: `/explorer?stake=${encodeURIComponent(a.rewardAddress)}` }, 'See this account in the explorer') },
    h('div.pairs',
      line('Stake address', short(a.rewardAddress, 17, 6), a.rewardAddress),
      a.key ? line('Account key', short(a.key.bech32, 15, 6), a.key.bech32) : line('Account key', 'Not shared by the wallet'),
      a.path ? line('Path', a.path) : null),
    h('div.wp-note', a.key ? 'The account key shows the whole account to whoever has it. It cannot spend.' : 'Without the account key, cardafin sees only the addresses this account has used.'));
}

function tidy(a) {
  const pieces = a.portfolio.utxoCount;
  if (pieces < 30) return null;
  const others = [...view.stakeAccounts.filter((x) => x !== a), ...view.available.map((x) => ({ ...x, unused: true }))];
  const start = () => {
    const to = h('select.select', { id: 'tidy-to' }, others.map((x) => h('option', { value: x.rewardAddress }, `${accountName(x)}${x.unused ? ', not used yet' : ''}`)));
    const goBtn = h('button.btn.primary', { type: 'button' }, 'Tidy up');
    const m = modal({ title: 'Tidy up', body: [] });
    m.el.classList.add('tokwin');
    goBtn.addEventListener('click', () => busy(goBtn, async () => {
      const q = await quoteMove(a.rewardAddress, to.value);
      await signAndSubmit(await signingWallet(view.label, view.name), q, undefined, { rewardAddresses: [a.rewardAddress] });
      m.close();
      toast(q.summary.remaining ? `${q.summary.coins} pieces put together. ${q.summary.remaining} are left: tidy up again.` : `${q.summary.coins} pieces put together`);
      await load();
    }));
    fill(m.body, others.length
      ? [h('p', `The ${pieces} pieces of ${accountName(a)} are put together as one, in another account of this wallet. Up to 60 go at a time. Your wallet shows the network fee before you say yes.`),
        h('div.field', h('label', { for: 'tidy-to' }, 'Put together in'), to),
        h('div.row.end', goBtn)]
      : [h('p', 'For now, tidying up moves everything into another account of the same wallet, and this wallet has only one here.'),
        h('p.muted', 'Open More and ask the wallet for its accounts again: it offers the next unused one.')]);
  };
  return notice('warn', `This account is in ${pieces} pieces, which makes payments cost more. Tidy up puts them together, for a network fee your wallet shows first. `,
    h('button.linkbtn', { type: 'button', onclick: start }, 'Tidy up'));
}

function account(a) {
  const prove = h('button.btn.sm', { type: 'button' }, 'Prove it is yours');
  prove.addEventListener('click', () => busy(prove, async () => { await proveAccount(await signingWallet(view.label, view.name), a.rewardAddress); toast('Proven yours'); await load(); }));
  const others = holdingsOf(a.portfolio);
  const { coins, tokens, apart } = heaps(a.portfolio);
  const rest = tokens.length + apart.length;
  const mine = a.yours ?? a.linked;
  return [
    box({ id: 'account', title: h('div.wp-title', h('h2', accountName(a)),
      a.linked ? pill('Proven yours', 'good') : a.yours ? null : pill('Only watched', 'warn'),
      a.inbox ? h('span.tag.accent', { title: 'Payments to your username land here, each at an address of its own' }, 'Payments land here') : null),
    tools: [
      mine ? null : prove,
      mine ? h('a.btn.sm.primary', { href: `/send?from=${encodeURIComponent(a.rewardAddress)}` }, 'Send') : null,
      h('a.btn.sm', { href: `/receive?into=${encodeURIComponent(a.rewardAddress)}` }, 'Receive')] },
    h('div.box-body',
      h('div.wp-amount',
        h('b.num', money(a.portfolio.lovelace)),
        app.convert ? h('span.muted.num', adaPlus(a.portfolio)) : h('span.muted.num', approx(fiat(a.portfolio.lovelace))),
        coins.map((t) => h('button.linkbtn.num.wp-coin', { type: 'button', onclick: () => openToken(app, t) }, `${tokenName(t)} ${qty(t.quantity, t.decimals)}`, apartOf(coins, t))),
        rest ? h('button.linkbtn.num.wp-coin', { type: 'button', onclick: () => go('holdings') }, plural(rest, 'token')) : null),
      mine ? null : notice('warn', h('b', 'Only watched. '), 'It is in no total and nothing is paid from it, until its wallet proves it is yours: press “Prove it is yours” and the wallet signs a message. ', h('a', { href: '/help#watched' }, 'What does “Only watched” mean?')),
      a.hasAccountKey ? null : h('div.wp-nokey', { id: 'no-account-key' },
        h('p.muted.small', 'cardafin knows this one account, by its stake address. That is enough to pay and to be paid. ', helpLink('get-wallet', { text: 'Why only one?' })),
        a.linked ? shareOthers(a) : null),
      tidy(a))),
    staking(a),
    addressMap(a),
    keys(a),
    h('p.muted.small.wp-hint', { 'aria-hidden': 'true' }, 'Addresses and keys of this account show with “Show details” on, in the menu under your initial.'),
  ];
}

/**
 * "Share your other accounts": offered, never needed. The wallet opens its own window and asks; a yes
 * lets cardafin list the wallet's other accounts and see every address of this one.
 */
function shareOthers(a) {
  const b = h('button.btn.sm', { type: 'button', id: 'share-accounts' }, 'Share your other accounts');
  b.addEventListener('click', () => busy(b, async () => {
    const r = await refreshFromWallet(await signingWallet(view.label, view.name), { rewardAddress: a.rewardAddress });
    toast(r.available?.length ? 'Shared. There is one more account you can add.' : 'Shared. cardafin now sees every address of this wallet.');
    await load();
  }));
  return b;
}

// ---- coins and tokens ----------------------------------------------------------------------

function holdings() {
  const p = view.portfolio;
  const s = sums(p, view.stakeAccounts.map((a) => ({ lovelace: a.portfolio.lovelace, rewardsLovelace: a.stake.rewardsLovelace, staked: Boolean(a.stake.pool) })));
  const { coins, tokens, apart } = heaps(p);
  const all = [...tokens, ...apart];
  const whereOf = (unit) => {
    const inAccounts = view.stakeAccounts.filter((a) => holdingsOf(a.portfolio).some((t) => t.unit === unit));
    return inAccounts.length === 1 ? accountName(inAccounts[0]) : plural(inAccounts.length, 'account');
  };
  const starredFirst = (list) => [...list].sort((x, y) => Number(isStarred(y.unit)) - Number(isStarred(x.unit)));
  const shown = open.all ? all : starredFirst(all).slice(0, 12);
  return [
    h('section.strip', { 'aria-label': 'ADA in this wallet' },
      h('div.lead', h('div.strip-label', 'ADA'), h('div.strip-value', ada(p.lovelace)), h('div.strip-note.num', approx(fiat(p.lovelace)))),
      h('div', h('div.strip-label', 'You can send'), h('div.strip-value', ada(s.usable)), h('div.strip-note', `${ada(s.locked)} stays with tokens`)),
      h('div', h('div.strip-label', 'Staked'), h('div.strip-value', percent(s.stakedPercent)), h('div.strip-note', 'Earns a little more ADA')),
      h('div', h('div.strip-label', 'Rewards'), h('div.strip-value', ada(s.rewards)), h('div.strip-note', 'On top of the ADA'))),
    box({ title: h('h2', 'Coins ', h('span.count', String(coins.length))) },
      coins.length ? h('div.items', starredFirst(coins).map((t) => h('div.item.wp-coinrow',
        starButton(t.unit),
        h('button.linkbtn.wp-coinname', { type: 'button', onclick: () => openToken(app, t) }, h('span.mono', tokenName(t)), t.ticker && t.name !== t.ticker ? h('span.muted', t.name) : null, apartOf(coins, t, true)),
        h('b.num', qty(t.quantity, t.decimals)),
        h('span.muted.at-end', whereOf(t.unit)))))
        : h('p.none', 'Only ADA so far.')),
    box({ title: h('h2', 'Tokens ', h('span.count', String(all.length))), tools: all.length > shown.length ? h('button.linkbtn', { type: 'button', onclick: () => { open.all = true; drawMain(); } }, `Show all ${all.length}`) : null },
      all.length ? h('div.box-body', h('div.wp-cards', shown.map((t) => h('button.wl-card', { type: 'button', onclick: () => openToken(app, t) },
        tokenMark(t, 'card'), h('b.clip', t.name), h('small.num', qty(t.quantity, t.decimals))))))
        : h('p.none', 'No other tokens in this wallet.'))];
}

// ---- more ------------------------------------------------------------------------------------

function more() {
  const linked = view.stakeAccounts.find((a) => a.linked);
  const ask = h('button.btn', { type: 'button' }, 'Ask the wallet again');
  ask.addEventListener('click', () => busy(ask, async () => {
    if (!linked) throw new Error('this wallet is only watched: its own wallet app has to connect first');
    const r = await refreshFromWallet(await signingWallet(view.label, view.name), { rewardAddress: linked.rewardAddress });
    toast(r.available.length ? 'It shared its accounts again. There is one more you can add.' : 'It shared its accounts again');
    await load();
  }));
  const removeAccount = (a) => {
    const b = h('button.btn.sm.danger', { type: 'button' }, 'Remove');
    b.addEventListener('click', async () => {
      const last = view.stakeAccounts.length === 1;
      const yes = await confirmBox({ title: `Remove ${accountName(a)}?`, text: `Its money stays where it is. cardafin just stops showing it${a.linked ? ', and it can no longer sign you in' : ''}.`, yes: 'Remove', danger: true });
      if (!yes) return;
      await busy(b, async () => {
        await removeStakeAccount(a.rewardAddress, { linked: a.linked });
        toast(`${accountName(a)} removed`);
        if (last) location.href = '/'; else { query.set({ show: 'more' }); await load(); }
      });
    });
    return b;
  };
  // The whole wallet leaves by one door: the server says first what stopping payments to it will do.
  const removeAll = h('button.btn.danger', { type: 'button', id: 'stop-payments-open' }, 'Stop payments to this wallet');
  removeAll.addEventListener('click', () => stopPaymentsWindow({ id, name: view.name, onDone: async ({ stopped }) => { if (stopped) location.href = '/'; } }));
  const from = view.provenance?.sourceWallets?.[0];
  const currency = h('select.select.auto', { id: 'wallet-currency', onchange: (e) => app.setWalletCurrency(id, e.target.value) },
    Object.keys(app.rates.ada).map((c) => h('option', { value: c, selected: c === app.walletCurrency(id) }, c)));
  return [h('section.box',
    h('div.box-head', h('h2', 'More')),
    h('section.box-body',
        h('h3', 'Add accounts'),
        h('p.muted', 'A wallet can have many accounts. cardafin lists the ones that were used, and offers the next one.'),
        view.available.length ? h('div.items', view.available.map((a) => {
          const b = h('button.btn.sm', { type: 'button' }, 'Add');
          b.addEventListener('click', () => busy(b, async () => { await activateAccount(a.rewardAddress); toast(`${accountName(a)} added`); await load(); }));
          return h('div.item', h('span', h('b', accountName(a)), h('span.muted', ' not used yet')), b);
        })) : null,
        h('div.row', ask, h('button.btn', { type: 'button', onclick: () => addWalletWindow(app, async () => { await load(); }) }, 'Add another wallet'))),
      h('section.box-body',
        h('h3', 'All addresses'),
        h('p.muted', 'Every address of this wallet in one list, to look through or to save as a file.'),
        detail(h('div', h('a.btn', { href: `/wallets?show=addresses&wallet=${encodeURIComponent(id)}` }, 'Every address, as a list')))),
      h('section.box-body',
        h('h3', 'This wallet'),
        h('dl.kv.wp-kv',
          h('dt', 'Name'), h('dd', view.name, ' ', h('button.linkbtn', { type: 'button', onclick: rename }, 'Rename')),
          h('dt', h('label', { for: 'wallet-currency' }, 'Shown in')), h('dd', currency, h('div.muted.wp-fine', 'What approximate values of this wallet are shown in. Your other wallets keep theirs.')),
          from ? [h('dt', 'Came from'), h('dd', `${from}, which shared ${view.stakeAccounts.length + view.available.length === 1 ? 'this account' : 'these accounts together'}`)] : null)),
      h('section.box-body',
        h('h3', 'Remove'),
        h('p.muted', 'If this wallet is lost, all cardafin can do is stop sending payments to it. Nothing happens to the money: it stays in the wallet, and only its recovery phrase reaches it.'),
        h('div.items', view.stakeAccounts.map((a) => h('div.item', h('span', h('b', accountName(a)), h('span.muted', ` ${ada(a.portfolio.lovelace)}`)), removeAccount(a)))),
        h('div', removeAll)))];
}

// ---- putting it together -----------------------------------------------------------------

function drawMain() {
  const show = query.get('show');
  const a = current();
  fill(main, show === 'holdings' ? holdings() : show === 'more' || !a ? more() : account(a));
}

function draw() {
  document.title = `${view.name} · cardafin`;
  drawTabs();
  drawSide();
  drawMain();
}

async function load() {
  const [next] = await Promise.all([quiet(api(`/v1/accounts/wallet?id=${encodeURIComponent(id ?? '')}`)), view ? app.reload() : null]);
  if (!next) {
    drawTabs();
    fill(side);
    fill(main, h('section.box', h('div.empty', h('h3', 'That wallet is not on your profile'), h('div.row', h('a.btn', { href: '/' }, 'Home')))));
    return;
  }
  view = next;
  draw();
}

await load();
if (view) {
  app.onChange(draw);
  onTokenChoice(draw);
  window.addEventListener('popstate', draw);
  const a = current();
  if (query.get('do') === 'pool' && a) choosePool(a);
  if (query.get('do') === 'rewards' && a) document.getElementById('take-rewards')?.focus();
}
