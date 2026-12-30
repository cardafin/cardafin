// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What someone is told when the wallet in the browser cannot sign for the
// account a payment comes out of.

import test from 'node:test';
import assert from 'node:assert/strict';

import { otherAccountText } from './signer.mjs';

const STAKE = 'stake_test1upxkrtz096lxj6lqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqcgvmrl8g';

test('another wallet of ours is open: open the right one', () => {
  assert.equal(otherAccountText([{ name: 'Cardafin Web Wallet', walletName: 'Heidi' }], 'Ivan', [STAKE]), 'The wallet in this browser is on Heidi. Open Ivan in it, then sign again.');
});

test('the right wallet on another of its accounts: say which account, and how to get to it', () => {
  // Seen on the local devnet: money paid to @ivan lands in Ivan /1, the wallet was on Ivan /0, and the page
  // said "The wallet in this browser is on Ivan. Open Ivan in it, then sign."
  const text = otherAccountText([{ name: 'Cardafin Web Wallet', walletName: 'Ivan' }], 'Ivan', [STAKE], { again: false });
  assert.equal(text, 'The wallet in this browser is on another account of Ivan. In the wallet, use the account this comes out of (stake address stake_test1upx…vmrl8g); if it is not listed there yet, add it with "+ Account". Then sign.');
  assert.doesNotMatch(text, /is on Ivan\. Open Ivan/);
});

test('a wallet that only gives its stake address: the account is named by that', () => {
  assert.match(otherAccountText([{ name: 'Lace' }], 'Savings', [STAKE]), /^Lace is on another account\. Switch to the account this comes out of \(stake address stake_test1upx…vmrl8g\), then sign again\.$/);
});
