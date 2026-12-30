// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The receipt: one thing that happened, as a slip you can read, show in the
// explorer and save. History draws it in its right pane, the Address book
// under a payment, and any page can open it in a window:
//
//   import { receiptView, openReceipt } from '/receipt.mjs';
//   pane.append(receiptView(app, item));          // an element
//   openReceipt(app, item);                       // the same, over the page
//   openReceipt(app, 'pay_…' | '<tx hash>');      // or just its id
//
// `item` is a row of GET /v1/accounts/history. A row of the older
// /v1/accounts/activity works too: what it says is drawn at once, and the
// full receipt is asked for and filled in.
//
// The words and the amount formatting live here too, so a row in a list and
// its receipt never disagree.

import { api } from './api.mjs';
import { h, fill, ada, adaNumber, qty, short, dateTime, dateShort, timeOf, modal, saveFile } from './kit.mjs';

const LOVELACE = 'lovelace';
const big = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
const abs = (n) => (n < 0n ? -n : n);

let styled = false;
function style() {
  if (styled || !globalThis.document || document.querySelector('link[href="/receipt.css"]')) return;
  styled = true;
  document.head.append(h('link', { rel: 'stylesheet', href: '/receipt.css' }));
}

// ---- words -----------------------------------------------------------------------------

/** "Old shop (heavy) /28" */
export function accountName(account) {
  if (!account) return '';
  return account.accountIndex === null || account.accountIndex === undefined ? account.walletName : `${account.walletName} /${account.accountIndex}`;
}

/** What a coin or token is called: "ADA", its ticker, else its name. */
export function assetName(unit, assets = {}) {
  if (unit === LOVELACE) return 'ADA';
  const a = assets[unit];
  return a?.ticker ?? a?.name ?? short(unit, 8, 6);
}

/** "₳42.44", "DRIP 1", "IvanArt01": one amount of one coin or token. `sign` is "+", "-" or "". */
export function amountText(unit, quantity, assets = {}, { sign = '', full = false } = {}) {
  const n = abs(big(quantity));
  if (unit === LOVELACE) return `${sign}₳${adaNumber(n, { full })}`;
  const a = assets[unit];
  if (a?.kind === 'nft' && n === 1n) return `${sign}${assetName(unit, assets)}`;
  return `${sign}${assetName(unit, assets)} ${qty(n, a?.decimals ?? 0)}`;
}

/** The sign a row's amount carries: money in "+", out "-", your own moves none. */
export function signOf(item) {
  if (item.kind === 'mint') return item.status === 'burned' ? '-' : '+';
  if (item.kind === 'staking' || item.kind === 'move') return '';
  return item.direction === 'in' ? '+' : item.direction === 'out' ? '-' : '';
}

/** The units of an item, the one a row shows first. ADA leads unless it only went along with a token. */
export function unitsOf(item) {
  const units = Object.keys(item.amounts ?? {}).filter((u) => big(item.amounts[u]) !== 0n);
  const tokens = units.filter((u) => u !== LOVELACE);
  if (!units.includes(LOVELACE)) return tokens;
  const smallAda = tokens.length > 0 && abs(big(item.amounts[LOVELACE])) < 5_000_000n && item.madeWith !== 'cardafin';
  return smallAda ? [...tokens, LOVELACE] : [LOVELACE, ...tokens];
}

/**
 * What a row shows on the right: { text: "+₳42.44", more: 0, lovelace, incoming }.
 * `more` is how many other coins or tokens went with it ("+5"). A change of
 * pool or a move that only cost its fee shows the fee.
 */
export function mainAmount(item, assets = {}) {
  const units = unitsOf(item);
  const incoming = item.direction === 'in' || (item.kind === 'mint' && item.status !== 'burned');
  if (units.length === 0) {
    const cost = big(item.fee) + (big(item.deposit) > 0n ? big(item.deposit) : 0n);
    return { text: cost > 0n ? `-₳${adaNumber(cost)}` : '', more: 0, lovelace: cost > 0n ? -cost : 0n, incoming: false, unit: LOVELACE };
  }
  const [first, ...rest] = units;
  const sign = signOf(item);
  const lovelace = big(item.amounts[LOVELACE]);
  return { text: amountText(first, item.amounts[first], assets, { sign }), more: rest.length, lovelace: sign === '-' ? -abs(lovelace) : abs(lovelace), incoming, unit: first };
}

const partyBold = (p) => (p ? (p.name ?? (p.address ? short(p.address, 16, 6) : 'Someone')) : 'Someone');

/** The bold title of a row, and of the other side. */
export function titleOf(item, assets = {}) {
  if (item.kind === 'rewards') return 'Staking rewards';
  if (item.kind === 'move') return 'Between your accounts';
  if (item.kind === 'staking' && item.status === 'collected') return 'Rewards collected';
  if (item.kind === 'staking') return item.pool ? `Staking with ${item.pool}` : 'Staking change';
  if (item.kind === 'mint') {
    const names = Object.keys(item.amounts ?? {}).map((u) => assetName(u, assets));
    return `${item.status === 'burned' ? 'Burned' : 'Made'} ${names.length > 2 ? `${names.length} tokens` : names.join(' and ')}`.trim();
  }
  if (item.kind === 'test-money') return 'Test money';
  const other = item.direction === 'in' ? item.from : item.to;
  return `${partyBold(other)}${item.others > 0 ? ` and ${item.others} more` : ''}`;
}

/** The grey line under a row's title, without the time: the account, or what it waits for. */
export function whereOf(item) {
  if (item.status === 'waiting') return 'Waiting for your signature';
  if (item.kind === 'move' && item.from?.account && item.to?.account && item.from.account.rewardAddress !== item.to.account.rewardAddress) {
    return `${accountName(item.from.account)} to ${accountName(item.to.account)}`;
  }
  const more = item.account?.more ? ` and ${item.account.more} more` : '';
  return `${accountName(item.account)}${more}`;
}

const HEAD = {
  received: ['Received', '', 'Received'],
  sent: ['Sent', '', 'Sent'],
  moved: ['Moved', '', 'Moved'],
  waiting: ['Not sent yet', 'warn', 'Waiting'],
  minted: ['Made', '', 'Made'],
  burned: ['Burned', '', 'Burned'],
  done: ['Staking', '', 'Done'],
  collected: ['Rewards collected', '', 'Collected'],
  earned: ['Staking rewards', '', 'Earned'],
};

/** [title, dot colour, status word] */
export const headOf = (item) => HEAD[item.status] ?? ['Payment', 'off', ''];

const CAME_BY = { username: 'Your username', email: 'Your email', address: 'An address' };

/**
 * Everything a receipt says, as plain data: the page draws it and "Save
 * receipt" writes it out, from the same parts.
 *   { title, no, sub, dot, status, from: [bold, grey], to: [bold, grey],
 *     lines: [[label, value, sub?]], total: [label, value], details: [[label, value]] }
 */
export function receiptParts(item, { assets = {}, fiat, madeUpRates = true } = {}) {
  const [title, dot, status] = headOf(item);
  const lines = [];
  const details = [];
  const month = new Date(item.at).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });

  if (item.kind === 'rewards') {
    for (const r of item.rewards ?? []) {
      const how = r.times === null || r.times === undefined
        ? (r.sinceEpoch !== null && r.sinceEpoch !== undefined ? `since epoch ${r.sinceEpoch.toLocaleString('en-US')}` : 'so far')
        : `${r.times} time${r.times === 1 ? '' : 's'}`;
      lines.push([accountName(r), `₳${adaNumber(r.lovelace, { full: true })}`, [r.pool, how].filter(Boolean).join(', ')]);
    }
    const total = big(item.amounts?.[LOVELACE]);
    details.push(['Counted', dateTime(item.at)]);
    if (item.epoch !== null && item.epoch !== undefined) details.push(['Epoch', item.epoch.toLocaleString('en-US')]);
    if (fiat) details.push([madeUpRates ? 'Came to, that day' : 'Worth now', fiat(total)]);
    return { title, no: null, sub: month, dot, status, from: null, to: null, lines, total: ['Earned', `₳${adaNumber(total, { full: true })}`], details };
  }

  const units = unitsOf(item);
  const out = item.direction === 'out' || item.direction === 'self';
  let totalAda = 0n;
  const rest = [];
  units.forEach((u, i) => {
    const label = item.kind === 'payment' || item.kind === 'move' || item.kind === 'test-money'
      ? (i === 0 ? (item.note || (item.kind === 'move' ? 'Moved' : item.kind === 'test-money' ? 'From the test network' : 'Payment')) : assetName(u, assets))
      : item.status === 'collected' ? 'Staking rewards, into the account' : assetName(u, assets);
    const value = item.kind === 'mint'
      ? `${big(item.amounts[u]) < 0n ? '-' : ''}${qty(abs(big(item.amounts[u])), assets[u]?.decimals ?? 0)}`
      : amountText(u, item.amounts[u], assets, { full: true });
    lines.push([label, value]);
    if (u === LOVELACE) totalAda += abs(big(item.amounts[u]));
    else rest.push(amountText(u, item.amounts[u], assets));
  });
  if (big(item.carried) > 0n) {
    lines.push(['Plus ADA that travels with the token', `₳${adaNumber(item.carried, { full: true })}`]);
    totalAda += big(item.carried);
  }
  if (big(item.deposit) !== 0n) {
    lines.push([big(item.deposit) > 0n ? 'Deposit, held while you stake' : 'Deposit, returned', `₳${adaNumber(abs(big(item.deposit)), { full: true })}`]);
    if (big(item.deposit) > 0n) totalAda += big(item.deposit);
  }
  if (out && big(item.fee) > 0n) {
    lines.push(['Network fee', `₳${adaNumber(item.fee, { full: true })}`]);
    if (item.kind !== 'mint') totalAda += big(item.fee);
  }
  // A move keeps what it moved, and collected rewards stay yours: only the fee left.
  if (item.kind === 'move' || item.kind === 'mint' || item.status === 'collected') totalAda = big(item.fee);
  const totalLabel = item.kind === 'payment' || item.kind === 'test-money'
    ? (item.direction === 'in' ? 'Received' : item.status === 'waiting' ? 'To send' : 'Sent')
    : item.kind === 'mint' ? 'Paid' : item.kind === 'move' ? 'Paid to move it' : 'Paid';
  const totalValue = item.kind === 'payment' || item.kind === 'test-money'
    ? [totalAda > 0n ? `₳${adaNumber(totalAda, { full: true })}` : null, ...rest].filter(Boolean).join(' + ')
    : `₳${adaNumber(totalAda, { full: true })}`;

  const mine = (p) => [p?.name ?? 'You', accountName(p?.account) || null];
  const theirs = (p) => {
    if (!p) return ['Someone', null];
    return [`${partyBold(p)}${item.others > 0 ? ` and ${item.others} more` : ''}`, p.name && p.address ? short(p.address, 16, 6) : null];
  };
  const side = (p) => (p?.you ? mine(p) : theirs(p));

  details.push(['Date', dateTime(item.at)]);
  if (item.block !== null && item.block !== undefined) details.push(['In block', item.block.toLocaleString('en-US')]);
  if (fiat && item.kind === 'payment' && big(item.amounts?.[LOVELACE]) > 0n) {
    const word = item.direction === 'in' ? 'Came to' : 'Went for';
    details.push([madeUpRates ? `${word}, that day` : 'Worth now', fiat(abs(big(item.amounts[LOVELACE])))]);
  }
  if (item.addressLabel) details.push(['To your address', item.addressLabel]);
  if (item.requestId) details.push([item.direction === 'in' ? 'You asked for it' : 'They asked for it', 'A payment request']);
  if (item.kind === 'contract') details.push(['Kept by', 'cardafin, on this test network. Nothing left a wallet.']);
  if (item.cameBy && CAME_BY[item.cameBy]) details.push(['Came by', CAME_BY[item.cameBy]]);
  if (item.madeWith) details.push(['Made with', item.madeWith === 'cardafin' ? 'cardafin' : 'Another app']);
  if (item.note && lines[0]?.[0] !== item.note) details.push(['Note', item.note]);

  return { title, no: item.receipt ?? null, sub: null, dot, status, from: side(item.from), to: side(item.to), lines, total: [totalLabel, totalValue], details };
}

/** The receipt as text, for "Save receipt". */
export function receiptText(item, opts = {}) {
  const p = receiptParts(item, opts);
  const out = [`cardafin ${item.kind === 'rewards' ? 'staking rewards' : 'receipt'}${p.no ? ` No. ${p.no}` : ''}`, `${p.title}${p.sub ? `, ${p.sub}` : ''}${p.status && p.status !== p.title ? ` (${p.status})` : ''}`, ''];
  if (p.from) out.push(`From: ${p.from.filter(Boolean).join(', ')}`);
  if (p.to) out.push(`To: ${p.to.filter(Boolean).join(', ')}`);
  if (p.from || p.to) out.push('');
  for (const [label, value, sub] of p.lines) out.push(`${label}${sub ? ` (${sub})` : ''}: ${value}`);
  out.push(`${p.total[0]}: ${p.total[1]}`, '');
  for (const [label, value] of p.details) out.push(`${label}: ${value}`);
  if (item.txHash) out.push(`Transaction: ${item.txHash}`);
  if (opts.testNetwork) out.push('', 'Test network: this money is made up.');
  return `${out.join('\n')}\n`;
}

// ---- drawing ---------------------------------------------------------------------------

/** An item of /v1/accounts/history has `amounts`; one of /v1/accounts/activity has `assets` and `counterpart`. */
const isHistoryItem = (item) => Boolean(item && typeof item === 'object' && item.amounts && 'kind' in item && 'from' in item);

/** The little an activity item says, in a history item's shape, until the full one arrives. */
function fromActivity(a, app) {
  const you = { name: app.profile?.username ? `@${app.profile.username}` : null, address: null, you: true, account: null };
  const other = { name: a.counterpart ?? null, address: null, you: a.direction === 'self', account: null };
  const incoming = a.direction === 'received';
  return {
    id: a.txHash ?? a.id,
    kind: a.direction === 'self' ? 'move' : 'payment',
    direction: a.direction === 'self' ? 'self' : incoming ? 'in' : 'out',
    status: a.status === 'open' ? 'waiting' : a.direction === 'self' ? 'moved' : incoming ? 'received' : 'sent',
    receipt: a.txHash ? `${a.txHash.slice(0, 4)}-${a.txHash.slice(4, 8)}`.toUpperCase() : null,
    at: a.paidAt ?? a.createdAt ?? Date.now(),
    from: incoming ? other : you,
    to: incoming ? you : other,
    others: 0, person: null, label: null, account: null,
    amounts: a.assets ?? {}, carried: null, fee: incoming ? null : a.fee ?? null, deposit: null,
    note: a.note ?? null, txHash: a.txHash ?? null, block: null, epoch: null,
    madeWith: 'cardafin', cameBy: null, paymentId: a.id ?? null, pool: null, rewards: null,
  };
}

function draw(el, app, item, assets) {
  const madeUpRates = app.rates?.source === 'made-up';
  const opts = { assets, madeUpRates, fiat: app.convert ? (lovelace) => app.fiat(lovelace) : null, testNetwork: Boolean(app.network?.test) };
  const p = receiptParts(item, opts);
  const party = (label, lines) => h('div.stack.tight', h('span.muted', label), h('b', lines[0]), lines[1] ? h('span.muted.rc-sub', lines[1]) : null);
  const line = ([label, value, sub]) => h('div.line', h('span', label, sub ? h('small', sub) : null), h('span.num', value));
  const name = `cardafin-${item.kind === 'rewards' ? `staking-rewards-${item.epoch ?? ''}` : `receipt-${p.no ?? item.id}`}.txt`;
  el.dataset.id = item.id;
  fill(el,
    h('div.row.spread', h('div.stack.tight', h('b.rc-title', p.title), p.no ? h('span.num.rc-no', `No. ${p.no}`) : p.sub ? h('span.num', p.sub) : null), h('span.status', h(`i.dot${p.dot ? `.${p.dot}` : ''}`), p.status)),
    p.from || p.to ? h('div.parties', party('From', p.from ?? ['']), party('To', p.to ?? [''])) : null,
    h(`div.rc-items${item.kind === 'rewards' ? '.rc-rewards' : ''}`, p.lines.map(line), h('div.line.total', h('span', p.total[0]), h('span.num', p.total[1]))),
    h('div', p.details.map(([label, value]) => h('div.line', h('span', label), h('span.num', value)))),
    h('div.row',
      item.txHash ? h('a.btn.sm', { href: `/explorer?tx=${item.txHash}` }, 'Show in the explorer') : null,
      h('button.btn.sm', { type: 'button', onclick: () => saveFile(name, receiptText(item, opts)) }, item.kind === 'rewards' ? 'Save as a file' : 'Save receipt')));
  return el;
}

/** Ask the server for one item with what its receipt needs. Resolves null when there is none. */
export async function loadReceipt(id) {
  try {
    return await api(`/v1/accounts/history/item?id=${encodeURIComponent(id)}`);
  } catch (error) {
    if (error?.status === 404) return null;
    throw error;
  }
}

/**
 * The receipt of `item`, as an element. `opts.assets` is the history
 * answer's `assets` (names and decimals of tokens); without it, or for an
 * activity item, the rest is asked for and filled in when it arrives.
 * The element redraws itself when Convert or the currency changes, while it
 * is on the page.
 */
export function receiptView(app, item, { assets } = {}) {
  style();
  const el = h('div.receipt');
  let shown = isHistoryItem(item) ? item : fromActivity(item, app);
  let known = { ...(assets ?? {}) };
  const redraw = () => draw(el, app, shown, known);
  redraw();

  const missing = Object.keys(shown.amounts ?? {}).some((u) => u !== LOVELACE && !known[u]);
  if (!isHistoryItem(item) || missing) {
    loadReceipt(shown.paymentId ?? shown.txHash ?? shown.id).then((found) => {
      if (!found) return;
      shown = found.item;
      known = { ...known, ...found.assets };
      redraw();
    }).catch(() => { /* what is drawn stays */ });
  }
  const stop = app.onChange?.(() => { if (el.isConnected) redraw(); else stop?.(); });
  return el;
}

/**
 * The receipt in a window over the page. `itemOrId` is a history item, an
 * activity item, or an id: a history id, a transaction hash or a payment id.
 * Resolves with the window ({ el, body, close }).
 */
export async function openReceipt(app, itemOrId, { assets, onClose } = {}) {
  style();
  const m = modal({ title: 'Receipt', body: [], onClose });
  m.el.classList.add('rc-window');
  if (typeof itemOrId === 'string') {
    fill(m.body, h('p.muted.rc-wait', 'Looking for it…'));
    let found = null;
    try {
      found = await loadReceipt(itemOrId);
    } catch (error) {
      fill(m.body, h('p.rc-wait', error?.message ?? 'That could not be read.'));
      return m;
    }
    if (!found) {
      fill(m.body, h('p.rc-wait', 'Nothing in your history has that number.'));
      return m;
    }
    fill(m.body, receiptView(app, found.item, { assets: found.assets }));
  } else {
    fill(m.body, receiptView(app, itemOrId, { assets }));
  }
  (m.body.querySelector('.btn') ?? m.el.querySelector('.close'))?.focus();
  return m;
}

// Re-exported so pages that list payments say dates the same way.
export { dateShort, timeOf, ada };
