// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// History's search, filters, totals and the file it saves.

import assert from 'node:assert/strict';
import test from 'node:test';

import { NO_FILTER, activeCount, csvCell, dayStart, exactAda, filterItems, hasHistory, matches, narrowRewards, rewardsFirst, stamp, toCsv, totals, CSV_COLUMNS } from './history-logic.mjs';

const DRIP = `${'8d'.repeat(28)}44524950`;
const ASSETS = { [DRIP]: { name: 'DRIP', ticker: 'DRIP', decimals: 6, kind: 'token' } };
const acct = (walletId, walletName, accountIndex) => ({ rewardAddress: `stake_test1${walletId}${accountIndex}`, walletId, walletName, accountIndex });
const local = (y, m, d, hh = 12, mm = 0) => new Date(y, m - 1, d, hh, mm).getTime();
let n = 0;
const item = (over) => {
  n += 1;
  const hash = n.toString(16).padStart(8, '0').padEnd(64, 'c');
  const account = over.account ?? acct('w1', 'web wallet 2', 0);
  return {
    id: hash, kind: 'payment', direction: 'in', status: 'received', receipt: `${hash.slice(0, 4)}-${hash.slice(4, 8)}`.toUpperCase(), at: local(2026, 12, 21),
    from: { name: 'Timo Nair · Studio 4', address: 'stake_test1timo', you: false, account: null }, to: { name: '@abcc', address: null, you: true, account },
    others: 0, person: null, label: null, amounts: { lovelace: '42440000' }, carried: null, fee: null, deposit: null, note: null,
    txHash: hash, block: 65025, epoch: 500, madeWith: 'another', cameBy: null, paymentId: null, pool: null, rewards: null, ...over, account: { ...account, more: 0 },
  };
};
const out = (over) => item({ direction: 'out', status: 'sent', from: { name: '@abcc', address: null, you: true, account: null }, to: { name: '@nadia', address: null, you: false, account: null }, person: 'nadia', fee: '170000', madeWith: 'cardafin', ...over });

const timo = item({});
const taxi = item({ from: { name: '@nadia', address: null, you: false, account: null }, person: 'nadia', amounts: { lovelace: '18200000' }, note: 'Taxi', at: local(2026, 12, 12, 17, 30), account: acct('w2', 'Old shop (heavy)', 28), madeWith: 'cardafin' });
const coffee = out({ amounts: { lovelace: '4800000' }, note: 'Coffee', at: local(2026, 12, 12, 9), account: acct('w3', 'Household (medium)', 0) });
const drip = out({ amounts: { [DRIP]: '1000000' }, carried: '1155080', at: local(2026, 12, 12, 8), account: acct('w3', 'Household (medium)', 0) });
const big = out({ to: { name: '@ajay', address: null, you: false, account: null }, person: 'ajay', amounts: { lovelace: '3600000000' }, at: local(2026, 12, 14), account: acct('w2', 'Old shop (heavy)', 0) });
const rewards = item({ id: 'rewards-500', kind: 'rewards', status: 'earned', receipt: null, txHash: null, from: null, amounts: { lovelace: '270760000' }, at: local(2026, 12, 21, 0, 0),
  rewards: [{ ...acct('w2', 'Old shop (heavy)', 0), lovelace: '78876817', pool: 'GOLD', times: 9, sinceEpoch: 488 }, { ...acct('w1', 'web wallet 2', 1), lovelace: '35696006', pool: 'BLUE', times: 15, sinceEpoch: 480 }], account: acct('w2', 'Old shop (heavy)', 0) });
const ALL = [timo, rewards, big, taxi, coffee, drip];
const ids = (list) => list.map((i) => ALL.findIndex((x) => x.id === i.id));
const find = (f) => ids(filterItems(ALL, { ...NO_FILTER, ...f }, ASSETS));

test('search: a name, a note, an amount with or without its commas and sign, a receipt number with or without its dash', () => {
  assert.deepEqual(find({ q: 'timo' }), [1 - 1]);
  assert.deepEqual(find({ q: 'NADIA' }), [3, 4, 5]);
  assert.deepEqual(find({ q: '@nadia taxi' }), [3], 'every word must be there');
  assert.deepEqual(find({ q: 'coffee' }), [4]);
  assert.deepEqual(find({ q: '18.2' }), [3]);
  assert.deepEqual(find({ q: '₳18.20' }), [3]);
  assert.deepEqual(find({ q: '3,600' }), [2]);
  assert.deepEqual(find({ q: '3600' }), [2]);
  assert.deepEqual(find({ q: 'drip' }), [5]);
  assert.deepEqual(find({ q: timo.receipt }), [0]);
  assert.deepEqual(find({ q: timo.receipt.replace('-', '').toLowerCase() }), [0]);
  assert.deepEqual(find({ q: 'staking' }), [1]);
  assert.deepEqual(find({ q: 'gold' }), [1], 'a pool finds the rewards it paid');
  assert.deepEqual(find({ q: 'old shop' }), [1, 2, 3]);
  assert.deepEqual(find({ q: 'nothing like this' }), []);
  assert.deepEqual(find({ q: '   ' }), [1, 0, 2, 3, 4, 5], 'spaces are no search; rewards lead their day');
});

test('All / In / Out, and the Filter menu: wallet, account, coin or token, from and to (whole local days)', () => {
  assert.deepEqual(find({ show: 'in' }), [1, 0, 3]);
  assert.deepEqual(find({ show: 'out' }), [2, 4, 5]);
  assert.deepEqual(find({ wallet: 'w2' }), [1, 2, 3], 'rewards count for every wallet that earned some');
  assert.deepEqual(find({ wallet: 'w1' }), [1, 0]);
  const [narrowed] = filterItems(ALL, { ...NO_FILTER, wallet: 'w1' }, ASSETS);
  assert.deepEqual([narrowed.amounts, narrowed.rewards.length, narrowed.account.walletName, narrowed.account.more], [{ lovelace: '35696006' }, 1, 'web wallet 2', 0], 'and show only what that wallet earned');
  assert.equal(rewards.rewards.length, 2, 'the row itself is not changed');
  assert.equal(narrowRewards(rewards, NO_FILTER), rewards);
  assert.deepEqual(find({ account: 'stake_test1w228' }), [3]);
  assert.deepEqual(find({ wallet: 'w3', show: 'out', q: 'coffee' }), [4], 'together');
  assert.deepEqual(find({ unit: DRIP }), [5]);
  assert.deepEqual(find({ unit: 'lovelace' }), [1, 0, 2, 3, 4, 5], 'the token payment carried ADA and paid a fee');
  assert.deepEqual(find({ from: '2026-12-14' }), [1, 0, 2]);
  assert.deepEqual(find({ to: '2026-12-12' }), [3, 4, 5], 'the last day counts whole');
  assert.deepEqual(find({ from: '2026-12-13', to: '2026-12-14' }), [2]);
  assert.deepEqual(find({ from: 'not a date' }), [1, 0, 2, 3, 4, 5]);
  assert.equal(dayStart('2026-12-21'), local(2026, 12, 21, 0, 0));
  assert.equal(activeCount({ ...NO_FILTER, q: 'x', show: 'in' }), 0);
  assert.equal(activeCount({ ...NO_FILTER, wallet: 'w1', from: '2026-12-01' }), 2);
  assert.equal(matches(timo, NO_FILTER), true);
});

test('rewards lead their day; everything else stays newest first', () => {
  const late = item({ at: local(2026, 12, 21, 18, 6) });
  assert.deepEqual(rewardsFirst([late, timo, rewards, big]).map((i) => i.id), [rewards.id, late.id, timo.id, big.id]);
  assert.deepEqual(rewardsFirst([]), []);
});

test('the count line: what came in and went out; tokens count only with a price; a payment not sent yet does not', () => {
  assert.deepEqual(totals(ALL), { count: 6, inLovelace: 42_440_000n + 270_760_000n + 18_200_000n, outLovelace: 3_600_000_000n + 4_800_000n, feesLovelace: ALL.reduce((n, i) => n + BigInt(i.fee ?? 0), 0n), unpriced: true });
  assert.ok(totals(ALL).feesLovelace > 0n, 'the fees of what was sent are counted, apart from Out');
  const priced = totals(ALL, { tokenLovelace: (unit, quantity) => (unit === DRIP ? quantity * 2n : 0n) });
  assert.deepEqual([priced.outLovelace, priced.unpriced], [3_600_000_000n + 4_800_000n + 2_000_000n, false]);
  const waiting = out({ status: 'waiting', amounts: { lovelace: '9000000' } });
  const move = item({ kind: 'move', direction: 'self', status: 'moved', amounts: { lovelace: '100000000' } });
  assert.deepEqual(totals([waiting, move, timo]), { count: 3, inLovelace: 42_440_000n, outLovelace: 0n, feesLovelace: 0n, unpriced: false });
  // A move between your own accounts is neither in nor out, and its fee is still yours; a payment not sent yet has cost nothing.
  const paidMove = item({ kind: 'move', direction: 'self', status: 'moved', amounts: { lovelace: '100000000' }, fee: '180000' });
  assert.deepEqual(totals([waiting, paidMove, coffee]), { count: 3, inLovelace: 0n, outLovelace: 4_800_000n, feesLovelace: 180_000n + 170_000n, unpriced: false });
});

test('the file: a header, one line per row, exact amounts with a minus going out, and nothing a spreadsheet would run', () => {
  const csv = toCsv([timo, coffee, drip, rewards], ASSETS);
  const lines = csv.trimEnd().split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, 5);
  assert.ok(csv.endsWith('\r\n'));
  const cells = (line) => line.split(',');
  assert.deepEqual(cells(lines[1]), ['2026-12-21 12:00', timo.receipt, 'Timo Nair · Studio 4', 'Received', 'Timo Nair · Studio 4', 'stake_test1timo', 'web wallet 2', '0', '42.440000', '', '', '', 'another app', '65025', timo.txHash]);
  assert.deepEqual(cells(lines[2]).slice(2, 13), ["'@nadia", 'Sent', "'@nadia", '', 'Household (medium)', '0', '-4.800000', '', '0.170000', 'Coffee', 'cardafin'], 'a name starting with @ is kept from being a formula');
  assert.deepEqual(cells(lines[3]).slice(8, 11), ['', "'-DRIP 1", '0.170000']);
  assert.deepEqual(cells(lines[4]).slice(0, 9), ['2026-12-21 00:00', '', 'Staking rewards', 'Earned', '', '', 'Old shop (heavy)', '0', '270.760000']);

  const nasty = toCsv([item({ note: '=HYPERLINK("http://evil.example","pay, now")', from: { name: 'Bob "the builder"\nLtd', address: null, you: false, account: null } })]);
  assert.match(nasty, /"'=HYPERLINK\(""http:\/\/evil\.example"",""pay, now""\)"/);
  assert.match(nasty, /"Bob ""the builder""\nLtd"/);
});

test('csv cells and exact ADA, as the tracked-addresses export writes them', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('+1 555'), "'+1 555");
  assert.equal(csvCell('-4.800000'), '-4.800000', 'a negative number is a number');
  assert.equal(csvCell('\tcmd'), "'\tcmd");
  assert.equal(exactAda('1520500000'), '1520.500000');
  assert.equal(exactAda(-1n), '-0.000001');
  assert.equal(stamp(local(2026, 1, 5, 9, 7)), '2026-01-05 09:07');
});

test('a balance graph is worth drawing only once something was held on one of its days', () => {
  assert.equal(hasHistory([]), false);
  assert.equal(hasHistory(undefined), false);
  assert.equal(hasHistory([{ at: 1, assets: {} }, { at: 2, assets: { lovelace: '0' } }]), false, 'an empty wallet: every day nothing');
  assert.equal(hasHistory([{ at: 1, assets: { lovelace: '0' } }, { at: 2, assets: { lovelace: '5000000' } }]), true);
  assert.equal(hasHistory([{ at: 1, assets: { lovelace: '0', [DRIP]: '1' } }]), true, 'a token alone counts');
  assert.equal(hasHistory([{ at: 1, assets: { lovelace: '7' } }, { at: 2, assets: { lovelace: '0' } }]), true, 'held once and spent since: there is a line to draw');
});
