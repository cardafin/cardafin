// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's own view of what happened: each transaction the chosen
// provider lists for the account's addresses, as what it meant for this
// account — what came in, what went out, the fee when this account paid it —
// and the same as a CSV file made here, on this computer. Nothing is sent
// anywhere to make it, and no prices are in it: what a coin was worth is the
// website's business, not the wallet's.

/**
 * One provider TxSummary -> a row.
 *   own   Set of this account's addresses
 * -> { hash, at, block, kind: 'received' | 'sent' | 'self' | 'staking' | 'other',
 *      lovelace: signed string (what the account gained, fees and deposits included), fee, feePaid: bool,
 *      tokens: [{ unit, quantity: signed string }], counterparties: [address…], certs, withdrawn }
 */
export function historyRow(tx, own, { stakeAddress } = {}) {
  const net = {};
  let ownIn = 0;
  for (const i of tx.inputs ?? []) {
    if (!own.has(i.address)) continue;
    ownIn += 1;
    for (const [unit, q] of Object.entries(i.assets ?? {})) net[unit] = (net[unit] ?? 0n) - BigInt(q);
  }
  let ownOut = 0;
  for (const o of tx.outputs ?? []) {
    if (!own.has(o.address)) continue;
    ownOut += 1;
    for (const [unit, q] of Object.entries(o.assets ?? {})) net[unit] = (net[unit] ?? 0n) + BigInt(q);
  }
  const allInOwn = (tx.inputs ?? []).length > 0 && ownIn === tx.inputs.length;
  const withdrawn = (tx.withdrawals ?? []).filter((w) => !stakeAddress || w.rewardAddress === stakeAddress).reduce((n, w) => n + BigInt(w.amount ?? 0), 0n);
  const certs = (tx.certs ?? []).filter((c) => !stakeAddress || c.stakeAddress === stakeAddress).map((c) => ({ type: c.type, poolId: c.poolId ?? null }));
  const lovelace = net.lovelace ?? 0n;
  const tokens = Object.entries(net).filter(([unit, q]) => unit !== 'lovelace' && q !== 0n).map(([unit, q]) => ({ unit, quantity: String(q) }));
  const others = (list) => [...new Set(list.filter((x) => x.address && !own.has(x.address)).map((x) => x.address))];
  const sent = ownIn > 0 && others(tx.outputs ?? []).length > 0;
  let kind = 'other';
  if (certs.length || withdrawn > 0n) kind = 'staking';
  else if (ownIn > 0 && !sent) kind = 'self';
  else if (sent) kind = 'sent';
  else if (ownOut > 0) kind = 'received';
  return {
    hash: tx.hash,
    at: tx.at ?? null,
    block: tx.block ?? null,
    kind,
    lovelace: String(lovelace),
    fee: String(tx.fee ?? 0n),
    // The fee is this account's when every coin spent was its own; in a shared transaction nobody can say whose coin paid it.
    feePaid: allInOwn,
    tokens,
    counterparties: sent ? others(tx.outputs ?? []) : ownIn === 0 ? others(tx.inputs ?? []) : [],
    certs,
    withdrawn: String(withdrawn),
  };
}

const adaText = (lovelace) => {
  const n = BigInt(lovelace);
  const abs = n < 0n ? -n : n;
  return `${n < 0n ? '-' : ''}${abs / 1_000_000n}.${String(abs % 1_000_000n).padStart(6, '0')}`;
};

/**
 * One CSV cell. Text is quoted; and a cell a spreadsheet would run as a
 * formula (it starts with = + - @ or a tab) is made plain text with a
 * leading apostrophe — a label or an address book name is somebody's words.
 * Numbers this file made itself (`raw`) are left alone.
 */
export function csvCell(value, { raw = false } = {}) {
  let s = String(value ?? '');
  if (!raw && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS = ['date (UTC)', 'kind', 'ada', 'fee paid (ada)', 'tokens', 'with', 'label', 'transaction'];

/** Rows -> a CSV text (RFC 4180, CRLF). `labelOf(address)` names an address from the address book or the person's labels. */
export function historyCsv(rows, { labelOf = () => '' } = {}) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of rows) {
    lines.push([
      csvCell(r.at ? new Date(r.at).toISOString().replace('T', ' ').slice(0, 19) : '', { raw: true }),
      csvCell(r.kind, { raw: true }),
      csvCell(adaText(r.lovelace), { raw: true }),
      csvCell(r.feePaid ? adaText(r.fee) : '', { raw: true }),
      csvCell(r.tokens.map((t) => `${t.quantity} ${t.unit}`).join('; ')),
      csvCell(r.counterparties.join('; ')),
      csvCell(r.counterparties.map(labelOf).filter(Boolean).join('; ')),
      csvCell(r.hash, { raw: true }),
    ].join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
