// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from 'node:test';
import assert from 'node:assert/strict';

import { adaText, amountText, lovelaceOf, valueText } from './money.mjs';
import { check, requestLink } from './pay.mjs';

test('lovelace is shown as ADA with at least two decimals', () => {
  assert.equal(adaText('4500000'), '4.50');
  assert.equal(adaText('5000000'), '5.00');
  assert.equal(adaText('123456'), '0.123456');
  assert.equal(adaText('1204500000'), '1,204.50');
  assert.equal(adaText('0'), '0.00');
  assert.equal(amountText('lovelace', '250'), '0.00025 ₳');
  assert.equal(amountText('DRIP', '1250'), '1,250 DRIP');
  assert.equal(valueText({ DRIP: '400', lovelace: '3200000' }), '3.20 ₳ · 400 DRIP');
  assert.equal(valueText({}), 'nothing');
});

test('typed ADA becomes lovelace, and what is not an amount is refused', () => {
  assert.equal(lovelaceOf('4.5'), '4500000');
  assert.equal(lovelaceOf(' 1,204.50 '), '1204500000');
  assert.equal(lovelaceOf('0.000001'), '1');
  for (const bad of ['', '0', '0.00', '-1', '1.0000001', 'abc', '1e6', '.5']) assert.equal(lovelaceOf(bad), undefined, bad);
});

test('the pay form knows what would be left, and says why it cannot pay', () => {
  assert.deepEqual(check('5000000', '4.50', 'alice', 'bob'), { ok: true, amount: '4500000', left: '500000', error: '' });
  assert.equal(check('5000000', '', 'alice', 'bob').ok, false);
  assert.equal(check('5000000', '', 'alice', 'bob').error, '');
  assert.match(check('5000000', '5.01', 'alice', 'bob').error, /You have 5\.00 ₳/);
  assert.match(check('5000000', '1', 'alice', 'alice').error, /yourself/);
  assert.match(check('5000000', 'lots', 'alice', 'bob').error, /amount of ADA/);
});

test('a payment request is a link with a name and an amount', () => {
  assert.equal(requestLink('https://example.com', 'carol', '4.5'), 'https://example.com/pay?to=carol&amount=4.50');
  assert.equal(requestLink('https://example.com', 'carol', '1,000'), 'https://example.com/pay?to=carol&amount=1000.00');
  assert.equal(requestLink('https://example.com', 'carol', ''), undefined);
});
