// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's own history: what each transaction meant for the account, and
// the CSV made of it on this computer.

import assert from 'node:assert/strict';
import test from 'node:test';

import { CSV_COLUMNS, csvCell, historyCsv, historyRow } from '../lib/history.js';

const MINE = new Set(['addr_mine_1', 'addr_mine_2']);
const STAKE = 'stake_mine';
const DRIP = 'ab'.repeat(28) + '44';
const side = (address, lovelace, extra = {}) => ({ address, assets: { lovelace: BigInt(lovelace), ...extra } });

test('received: what came in, from whom, and no fee of ours', () => {
  const row = historyRow({ hash: 'h1', at: 1_000, block: 5, fee: 170_000n, inputs: [side('addr_ben', 9_000_000)], outputs: [side('addr_mine_1', 4_000_000, { [DRIP]: 7n }), side('addr_ben', 4_830_000)] }, MINE, { stakeAddress: STAKE });
  assert.deepEqual(row, { hash: 'h1', at: 1_000, block: 5, kind: 'received', lovelace: '4000000', fee: '170000', feePaid: false, tokens: [{ unit: DRIP, quantity: '7' }], counterparties: ['addr_ben'], certs: [], withdrawn: '0' });
});

test('sent: what left in all (the fee is in it, and marked as ours), and to whom', () => {
  const row = historyRow({ hash: 'h2', at: 2_000, fee: 180_000n, inputs: [side('addr_mine_1', 10_000_000, { [DRIP]: 9n })], outputs: [side('addr_carol', 3_000_000, { [DRIP]: 2n }), side('addr_mine_2', 6_820_000, { [DRIP]: 7n })] }, MINE);
  assert.deepEqual([row.kind, row.lovelace, row.feePaid, row.tokens, row.counterparties], ['sent', '-3180000', true, [{ unit: DRIP, quantity: '-2' }], ['addr_carol']]);
});

test('between the account\'s own addresses, staking, and a shared transaction', () => {
  const self = historyRow({ hash: 'h3', fee: 170_000n, inputs: [side('addr_mine_1', 5_000_000)], outputs: [side('addr_mine_2', 4_830_000)] }, MINE);
  assert.deepEqual([self.kind, self.lovelace, self.counterparties], ['self', '-170000', []]);
  const staking = historyRow({ hash: 'h4', fee: 170_000n, inputs: [side('addr_mine_1', 5_000_000)], outputs: [side('addr_mine_1', 6_830_000)], withdrawals: [{ rewardAddress: STAKE, amount: 2_000_000n }, { rewardAddress: 'stake_other', amount: 9n }], certs: [{ type: 'delegation', stakeAddress: STAKE, poolId: 'pool1x' }, { type: 'delegation', stakeAddress: 'stake_other', poolId: 'pool1y' }] }, MINE, { stakeAddress: STAKE });
  assert.deepEqual([staking.kind, staking.withdrawn, staking.certs], ['staking', '2000000', [{ type: 'delegation', poolId: 'pool1x' }]]);
  const shared = historyRow({ hash: 'h5', fee: 300_000n, inputs: [side('addr_mine_1', 5_000_000), side('addr_other', 5_000_000)], outputs: [side('addr_shop', 9_700_000)] }, MINE);
  assert.equal(shared.feePaid, false, 'nobody can say whose coin paid the fee');
});

test('a CSV cell: quoted when it must be, and never something a spreadsheet would run', () => {
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('two\nlines'), '"two\nlines"');
  for (const evil of ['=HYPERLINK("http://x","y")', '+1+1', '-2+3', '@SUM(A1)', '\tx']) assert.ok(csvCell(evil).replace(/^"/, '').startsWith('\''), evil);
  assert.equal(csvCell('-3.180000', { raw: true }), '-3.180000', 'a number this file made is a number');
  assert.equal(csvCell(null), '');
});

test('the CSV: a header, one line a row, ADA to six places, a label where the person gave one — and no price anywhere', () => {
  const rows = [
    historyRow({ hash: 'aa', at: Date.UTC(2026, 11, 24, 9, 30, 5), fee: 180_000n, inputs: [side('addr_mine_1', 10_000_000)], outputs: [side('addr_carol', 3_000_000), side('addr_mine_2', 6_820_000)] }, MINE),
    historyRow({ hash: 'bb', at: Date.UTC(2026, 11, 23, 8, 0, 0), fee: 170_000n, inputs: [side('addr_ben', 9_000_000)], outputs: [side('addr_mine_1', 1_500_000, { [DRIP]: 7n })] }, MINE),
  ];
  const csv = historyCsv(rows, { labelOf: (a) => (a === 'addr_carol' ? '=Carol, the baker' : '') });
  const lines = csv.split('\r\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines[1], '2026-12-24 09:30:05,sent,-3.180000,0.180000,,addr_carol,"\'=Carol, the baker",aa');
  assert.equal(lines[2], `2026-12-23 08:00:00,received,1.500000,,7 ${DRIP},addr_ben,,bb`);
  assert.equal(lines[3], '');
  assert.equal(lines.length, 4);
  assert.doesNotMatch(csv, /usd|eur|price|rate/i);
});
