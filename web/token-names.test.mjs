// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { listName, policyPiece, tellApart } from './token-names.mjs';

const hex = (s) => Buffer.from(s).toString('hex');
const token = (policyByte, name, extra = {}) => ({ unit: `${policyByte.repeat(28)}${hex(name)}`, name, ...extra });

test('a name that is alone in a list gets nothing after it', () => {
  const list = [token('aa', 'Atlas', { ticker: 'ATLAS' }), token('bb', 'Drip', { ticker: 'DRIP' }), token('cc', 'Badge')];
  assert.deepEqual([...tellApart(list).values()], ['', '', '']);
  assert.deepEqual(list.map(listName), ['ATLAS', 'DRIP', 'Badge']);
});

test('three tokens with one ticker and one name: a piece of each policy id tells them apart', () => {
  const list = [token('aa', 'Atlas', { ticker: 'ATLAS' }), token('bb', 'Atlas', { ticker: 'ATLAS' }), token('cc', 'Atlas', { ticker: 'ATLAS' }), token('dd', 'Drip', { ticker: 'DRIP' })];
  const hint = tellApart(list);
  assert.deepEqual(list.map((t) => hint.get(t.unit)), ['aaaaaaaa…', 'bbbbbbbb…', 'cccccccc…', '']);
  assert.equal(policyPiece(list[0]), 'aaaaaaaa…');
  assert.equal(policyPiece({ unit: 'x', policyId: 'ef'.repeat(28) }), 'efefefef…');
});

test('one ticker, different full names: the names tell them apart', () => {
  const list = [token('aa', 'Atlas of the Sea', { ticker: 'ATLAS' }), token('bb', 'Atlas Shrugged', { ticker: 'ATLAS' })];
  assert.deepEqual([...tellApart(list).values()], ['Atlas of the Sea', 'Atlas Shrugged']);
  // One of them named exactly as the ticker: the name says nothing more, so the policy does.
  const bare = [token('aa', 'ATLAS', { ticker: 'ATLAS' }), token('bb', 'Atlas Shrugged', { ticker: 'ATLAS' })];
  assert.deepEqual([...tellApart(bare).values()], ['aaaaaaaa…', 'bbbbbbbb…']);
});

test('tokens with no ticker are listed by name, and told apart the same way; case does not hide a clash', () => {
  const list = [token('aa', 'Badge'), token('bb', 'badge')];
  assert.deepEqual([...tellApart(list).values()], ['aaaaaaaa…', 'bbbbbbbb…']);
});

test('the same policy and the same ticker: the end of the unit is added', () => {
  const list = [token('aa', 'Ticket 1', { ticker: 'TKT', name: 'Ticket' }), token('aa', 'Ticket 2', { ticker: 'TKT', name: 'Ticket' })];
  const [a, b] = [...tellApart(list).values()];
  assert.notEqual(a, b);
  assert.match(a, /^aaaaaaaa…[0-9a-f]{6}$/);
});

test('ADA and things that are not tokens are left alone', () => {
  assert.equal(tellApart([{ unit: 'lovelace' }, null]).size, 0);
  assert.equal(tellApart(undefined).size, 0);
});
