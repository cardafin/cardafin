// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The settings block's own logic: what a typed amount means, and which
// wallets a choice starts from. (The block itself is looked at in a browser.)

import test from 'node:test';
import assert from 'node:assert/strict';

import { chosenWallets, minimumOf, minimumText } from './notify-settings.mjs';

test('"Only above": empty and zero mean no minimum; an amount of ADA is lovelace; anything else is refused', () => {
  assert.equal(minimumOf(''), '0');
  assert.equal(minimumOf('  '), '0');
  assert.equal(minimumOf('0'), '0');
  assert.equal(minimumOf('0.00'), '0');
  assert.equal(minimumOf('5'), '5000000');
  assert.equal(minimumOf(' 2.50 '), '2500000');
  assert.equal(minimumOf('1,000'), '1000000000');
  assert.equal(minimumOf('0.000001'), '1');
  for (const bad of ['-1', 'five', '1.0000001', '1e6', '₳5']) assert.equal(minimumOf(bad), undefined, bad);
});

test('what the field shows for a saved minimum', () => {
  assert.equal(minimumText('0'), '');
  assert.equal(minimumText('5000000'), '5');
  assert.equal(minimumText('2500000'), '2.5');
  assert.equal(minimumText('1000000000'), '1000');
  assert.equal(minimumText('1'), '0.000001');
  assert.equal(minimumText(undefined), '');
  // What it shows is what it reads back.
  for (const lovelace of ['5000000', '2500000', '1', '123456789']) assert.equal(minimumOf(minimumText(lovelace)), lovelace);
});

test('"Only these" starts from the saved wallets that still exist, or from all of them', () => {
  const wallets = [{ id: 'wal_a', name: 'A' }, { id: 'wal_b', name: 'B' }];
  assert.deepEqual(chosenWallets('all', wallets), ['wal_a', 'wal_b']);
  assert.deepEqual(chosenWallets(['wal_b', 'wal_gone'], wallets), ['wal_b']);
  assert.deepEqual(chosenWallets([], wallets), []);
});
