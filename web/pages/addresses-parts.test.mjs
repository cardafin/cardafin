// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { FILTERS, cell, counts, filterRows, toCsv } from './addresses-parts.mjs';

const rows = [
  { walletId: 'w1', walletName: 'Everyday', accountIndex: 0, kind: 'receive', path: 'm/1852h/1815h/0h/0/0', address: 'addr_test1qa', status: 'used', where: 'listed', lovelace: '4500000', rewardsLovelace: '0', tokens: 1, nfts: 0, rewardAddress: 'stake_test1ua' },
  { walletId: 'w1', walletName: 'Everyday', accountIndex: 0, kind: 'change', path: 'm/1852h/1815h/0h/1/0', address: 'addr_test1qb', status: 'used-empty', where: 'listed', lovelace: '0', rewardsLovelace: '0', tokens: 0, nfts: 0, rewardAddress: 'stake_test1ua' },
  { walletId: 'w1', walletName: 'Everyday', accountIndex: 0, kind: 'stake', address: 'stake_test1ua', status: 'registered', where: 'listed', lovelace: '0', rewardsLovelace: '2050000', tokens: 0, nfts: 0, rewardAddress: 'stake_test1ua' },
  { walletId: 'w2', walletName: '=Savings', accountIndex: 1, kind: 'enterprise', path: 'm/1852h/1815h/1h/0/31', address: 'addr_test1vc', status: 'used', where: 'found', lovelace: '1000000', rewardsLovelace: '0', tokens: 0, nfts: 0, rewardAddress: 'stake_test1ub' },
  { walletId: 'w2', walletName: '=Savings', accountIndex: 1, kind: 'receive', path: 'm/1852h/1815h/1h/0/1', address: 'addr_test1qd', status: 'unused', where: 'listed', lovelace: '0', rewardsLovelace: '0', tokens: 0, nfts: 0, rewardAddress: 'stake_test1ub' },
];

test('each filter keeps the rows it says, for all wallets or one', () => {
  assert.deepEqual(counts(rows), { all: 5, funded: 3, used: 3, change: 1, enterprise: 1, stake: 1, found: 1 });
  assert.deepEqual(counts(rows, 'w2'), { all: 2, funded: 1, used: 1, change: 0, enterprise: 1, stake: 0, found: 1 });
  assert.deepEqual(filterRows(rows, { filter: 'funded' }).map((r) => r.address), ['addr_test1qa', 'stake_test1ua', 'addr_test1vc'], 'money, a token or rewards');
  assert.equal(filterRows(rows, { filter: 'no-such' }).length, 5, 'an unknown filter keeps everything');
  assert.equal(Object.keys(FILTERS)[0], 'all');
});

test('the file: exact amounts, every row, and nothing a spreadsheet would run', () => {
  const lines = toCsv(rows).split('\r\n');
  assert.equal(lines.length, 7, 'a head, five rows and the last line break');
  assert.equal(lines[0], 'wallet,account,kind,path,address,status,where,ada,rewards_ada,tokens,stake_address');
  assert.equal(lines[1], 'Everyday,0,receive,m/1852h/1815h/0h/0/0,addr_test1qa,used,listed,4.500000,0.000000,1,stake_test1ua');
  assert.ok(lines[4].startsWith("'=Savings,1,enterprise"), 'a name that starts like a formula is made plain text');
  assert.equal(cell('a,"b"'), '"a,""b"""');
  assert.equal(cell('-12.5'), '-12.5', 'a negative number stays a number');
  assert.equal(cell(null), '');
});
