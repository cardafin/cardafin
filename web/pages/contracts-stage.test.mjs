// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Making a contract: the person says what goes in, and the form finds the
// account that holds it.

import assert from 'node:assert/strict';
import test from 'node:test';

import { amountText, sourcesFor } from './contracts-stage.mjs';

const BBK = `${'ab'.repeat(28)}42424b`;
const main = { wallet: 'stake_test1main', name: 'Everyday', holds: { lovelace: '900000000' } };
const side = { wallet: 'stake_test1side', name: 'Everyday, account 1', holds: { lovelace: '1200000', [BBK]: '2550' } };
const other = { wallet: 'stake_test1other', name: 'Savings', holds: { lovelace: '40000000', [BBK]: '100' } };

test('a token comes out of an account that holds it, the one with the most first; ADA out of any, the richest first', () => {
  assert.deepEqual(sourcesFor([main, side, other], BBK).map((a) => a.name), ['Everyday, account 1', 'Savings']);
  assert.deepEqual(sourcesFor([main, side], BBK).map((a) => a.name), ['Everyday, account 1'], 'one possibility: nothing to change');
  assert.deepEqual(sourcesFor([side, other, main], 'lovelace').map((a) => a.name), ['Everyday', 'Savings', 'Everyday, account 1']);
  assert.deepEqual(sourcesFor([main], BBK), [], 'nobody holds it');
  assert.deepEqual(sourcesFor([main, side], undefined), [], 'nothing is chosen yet');
  assert.deepEqual(sourcesFor([{ wallet: 'w', name: 'New' }], 'lovelace').map((a) => a.name), ['New'], 'an account not looked at yet holds nothing, and can still pay ADA');
});

test('amounts on the page', () => {
  assert.equal(amountText('lovelace', '5000000'), '₳5');
  assert.equal(amountText(BBK, '2550', { [BBK]: { name: 'Ben Bucks', ticker: 'BBK', decimals: 2 } }), '25.5 BBK');
});
