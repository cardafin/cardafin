// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What History does with its list before drawing it: search, All / In / Out,
// the filters, the totals, and the file it saves. No DOM here, so it is
// tested as it is (history-logic.test.mjs).

import { adaNumber, qty } from '../kit.mjs';
import { accountName, amountText, assetName, headOf, mainAmount, titleOf, unitsOf, whereOf } from '../receipt.mjs';

const LOVELACE = 'lovelace';
const big = (v) => { try { return BigInt(v ?? 0); } catch { return 0n; } };
const abs = (n) => (n < 0n ? -n : n);

/** No filter at all. */
export const NO_FILTER = Object.freeze({ q: '', show: 'all', wallet: '', account: '', unit: '', from: '', to: '' });

/** How many of the Filter menu's choices are made (search and All / In / Out are not in the menu). */
export const activeCount = (f) => ['wallet', 'account', 'unit', 'from', 'to'].filter((k) => f[k]).length;

/** Every account an item touched: its own, both sides when they are yours, and each rewards line. */
export function accountsOf(item) {
  const list = [item.account, item.from?.account, item.to?.account, ...(item.rewards ?? [])].filter(Boolean);
  return { wallets: new Set(list.map((a) => a.walletId)), accounts: new Set(list.map((a) => a.rewardAddress)) };
}

/** Everything about an item a person might type to find it, lower case. */
export function haystack(item, assets = {}) {
  const parts = [titleOf(item, assets), item.from?.name, item.to?.name, item.from?.address, item.to?.address, item.note, item.person ? `@${item.person}` : null,
    whereOf(item), headOf(item)[0], headOf(item)[2], item.txHash, item.pool];
  if (item.receipt) parts.push(item.receipt, item.receipt.replace('-', ''), `no. ${item.receipt}`);
  for (const r of item.rewards ?? []) parts.push(accountName(r), r.pool);
  for (const u of Object.keys(item.amounts ?? {})) {
    parts.push(assetName(u, assets), amountText(u, item.amounts[u], assets), amountText(u, item.amounts[u], assets, { full: true }));
    // "1234.5" finds "1,234.50": numbers also without their commas.
    const plain = u === LOVELACE ? adaNumber(abs(big(item.amounts[u])), { full: true }) : qty(abs(big(item.amounts[u])), assets[u]?.decimals ?? 0);
    parts.push(plain, plain.replace(/,/g, ''));
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

/** A day typed into a date field ("2026-12-21") as the local start of that day, in ms. */
export function dayStart(text) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : null;
}

export function matches(item, f, assets = {}) {
  if (f.show === 'in' && item.direction !== 'in') return false;
  if (f.show === 'out' && item.direction !== 'out') return false;
  if (f.wallet || f.account) {
    const mine = accountsOf(item);
    if (f.wallet && !mine.wallets.has(f.wallet)) return false;
    if (f.account && !mine.accounts.has(f.account)) return false;
  }
  if (f.unit) {
    const units = Object.keys(item.amounts ?? {});
    const has = units.includes(f.unit) || (f.unit === LOVELACE && (big(item.fee) > 0n || big(item.carried) > 0n));
    if (!has) return false;
  }
  const from = dayStart(f.from);
  if (from !== null && item.at < from) return false;
  const to = dayStart(f.to);
  if (to !== null && item.at >= to + 86_400_000) return false;
  const q = (f.q ?? '').trim().toLowerCase().replace(/^₳\s*/, '');
  if (q) {
    const hay = haystack(item, assets);
    // Every word typed must be somewhere: "nadia taxi" finds the taxi she paid for.
    if (!q.split(/\s+/).every((word) => hay.includes(word) || hay.includes(word.replace(/,/g, '')))) return false;
  }
  return true;
}

/**
 * Staking rewards are paid as an epoch begins, hours before the day's first
 * payment; in the list they lead their day (newest first otherwise).
 */
export function rewardsFirst(items) {
  const day = (ms) => { const d = new Date(ms); return d.getFullYear() * 10_000 + d.getMonth() * 100 + d.getDate(); };
  const out = [];
  for (let i = 0; i < items.length;) {
    let j = i;
    while (j < items.length && day(items[j].at) === day(items[i].at)) j += 1;
    const sameDay = items.slice(i, j);
    out.push(...sameDay.filter((x) => x.kind === 'rewards'), ...sameDay.filter((x) => x.kind !== 'rewards'));
    i = j;
  }
  return out;
}

/**
 * Under a wallet or account filter, a rewards row is only what those
 * accounts earned: the other accounts' lines go, and the amount with them.
 */
export function narrowRewards(item, f) {
  if (item.kind !== 'rewards' || (!f.wallet && !f.account)) return item;
  const lines = (item.rewards ?? []).filter((r) => (!f.wallet || r.walletId === f.wallet) && (!f.account || r.rewardAddress === f.account));
  if (lines.length === (item.rewards ?? []).length || lines.length === 0) return item;
  const total = lines.reduce((sum, r) => sum + big(r.lovelace), 0n);
  const { rewardAddress, walletId, walletName, accountIndex } = lines[0];
  return { ...item, rewards: lines, amounts: { [LOVELACE]: total.toString() }, account: { rewardAddress, walletId, walletName, accountIndex, more: lines.length - 1 } };
}

export const filterItems = (items, f, assets = {}) => rewardsFirst(items.filter((i) => matches(i, f, assets)).map((i) => narrowRewards(i, f)));

/**
 * The line under the filters: how many, what came in, what went out, and
 * the network fees you paid (on payments, on moves between your accounts,
 * on staking: every row whose fee was yours). In, less Out, less Fees is
 * how much the ADA of these rows changed what you have.
 * Tokens count only where `tokenLovelace(unit, quantity)` knows a price;
 * `unpriced` says whether some were left out.
 */
export function totals(items, { tokenLovelace } = {}) {
  let inLovelace = 0n;
  let outLovelace = 0n;
  let unpriced = false;
  let feesLovelace = 0n;
  for (const item of items) {
    if (item.status === 'waiting') continue;
    // A step of a contract cardafin keeps itself: it is shown, and nothing left or reached a wallet.
    if (item.kind === 'contract') continue;
    feesLovelace += abs(big(item.fee));
    if (item.direction !== 'in' && item.direction !== 'out') continue;
    let worth = 0n;
    for (const [unit, quantity] of Object.entries(item.amounts ?? {})) {
      if (unit === LOVELACE) worth += abs(big(quantity));
      else {
        const price = tokenLovelace ? big(tokenLovelace(unit, abs(big(quantity)))) : 0n;
        if (price > 0n) worth += price; else unpriced = true;
      }
    }
    if (item.direction === 'in') inLovelace += worth; else outLovelace += worth;
  }
  return { count: items.length, inLovelace, outLovelace, feesLovelace, unpriced };
}

/** Is there anything to draw in a balance graph: did any of its days hold anything at all? (Wallets hides the graph until then.) */
export const hasHistory = (points) => (points ?? []).some((p) => Object.values(p?.assets ?? {}).some((q) => big(q) !== 0n));

// ---- the file ---------------------------------------------------------------------------

/** Lovelace as an exact ADA decimal: "1520.500000". (As the tracked-addresses export writes it.) */
export function exactAda(lovelace) {
  const n = big(lovelace);
  return `${n < 0n ? '-' : ''}${abs(n) / 1_000_000n}.${String(abs(n) % 1_000_000n).padStart(6, '0')}`;
}

/** One CSV cell: quoted when it must be, and never read as a formula by a spreadsheet. (From web/tracked.mjs.) */
export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const CSV_COLUMNS = ['date', 'receipt', 'what', 'status', 'name', 'their_address', 'wallet', 'account', 'ada', 'tokens', 'fee_ada', 'note', 'made_with', 'block', 'transaction'];

const two = (n) => String(n).padStart(2, '0');
/** "2026-12-21 18:06", local time: what a spreadsheet sorts and a person reads. */
export function stamp(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
}

/** The list as CSV: one line per row shown, amounts exact, in "-" out. */
export function toCsv(items, assets = {}) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const item of items) {
    const sign = mainAmount(item, assets).incoming ? 1n : item.direction === 'out' ? -1n : 0n;
    const lovelace = abs(big(item.amounts?.[LOVELACE]));
    const other = item.direction === 'in' ? item.from : item.to;
    const tokens = unitsOf(item).filter((u) => u !== LOVELACE)
      .map((u) => `${sign < 0n || big(item.amounts[u]) < 0n ? '-' : ''}${amountText(u, item.amounts[u], assets)}`);
    lines.push([
      stamp(item.at),
      item.receipt ?? '',
      titleOf(item, assets),
      headOf(item)[2],
      other && !other.you ? (other.name ?? '') : '',
      other && !other.you ? (other.address ?? '') : '',
      item.account?.walletName ?? '',
      item.account?.accountIndex ?? '',
      lovelace > 0n ? exactAda(sign < 0n ? -lovelace : lovelace) : '',
      tokens.join('; '),
      big(item.fee) > 0n ? exactAda(item.fee) : '',
      item.note ?? '',
      item.madeWith === 'cardafin' ? 'cardafin' : item.madeWith === 'another' ? 'another app' : '',
      item.block ?? '',
      item.txHash ?? '',
    ].map(csvCell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
