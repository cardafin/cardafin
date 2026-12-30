// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Every address": which rows a filter keeps, the words for a row, and the
// file it is saved as. No page in here, so it can be tested.

export const funded = (r) => BigInt(r.lovelace ?? 0) > 0n || (r.tokens ?? 0) + (r.nfts ?? 0) > 0 || BigInt(r.rewardsLovelace ?? 0) > 0n;

/** The filters, in the order they are offered: [label, keeps(row)]. */
export const FILTERS = {
  all: ['All', () => true],
  funded: ['With money', funded],
  used: ['Used', (r) => r.status === 'used' || r.status === 'used-empty'],
  change: ['Change', (r) => r.kind === 'change' || r.kind === 'enterprise-change'],
  enterprise: ['No stake part', (r) => r.kind.startsWith('enterprise')],
  stake: ['Stake', (r) => r.kind === 'stake'],
  found: ['Found further down', (r) => r.where === 'found'],
};

export const KIND = { stake: 'Stake', receive: 'Receive', change: 'Change', enterprise: 'No stake part', 'enterprise-change': 'No stake part, change', base: 'Receive or change' };
export const STATUS = { registered: 'Staking', 'not-registered': 'Not staking', used: 'Holds money', 'used-empty': 'Used, empty now', unused: 'Not used yet' };

export const filterRows = (rows, { filter = 'all', wallet = '' } = {}) => rows.filter((r) => (FILTERS[filter] ?? FILTERS.all)[1](r) && (!wallet || r.walletId === wallet));

/** How many rows each filter keeps, for the numbers on the buttons. */
export const counts = (rows, wallet = '') => Object.fromEntries(Object.keys(FILTERS).map((f) => [f, filterRows(rows, { filter: f, wallet }).length]));

const exact = (lovelace) => { const n = BigInt(lovelace ?? 0); return `${n / 1_000_000n}.${String(n % 1_000_000n).padStart(6, '0')}`; };

/** One cell of the file: quoted when it must be, and never read as a formula by a spreadsheet. */
export function cell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const toCsv = (rows) => [['wallet', 'account', 'kind', 'path', 'address', 'status', 'where', 'ada', 'rewards_ada', 'tokens', 'stake_address'],
  ...rows.map((r) => [r.walletName, r.accountIndex ?? '', r.kind, r.path ?? '', r.address, r.status, r.where, exact(r.lovelace), exact(r.rewardsLovelace), (r.tokens ?? 0) + (r.nfts ?? 0), r.rewardAddress])]
  .map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';
