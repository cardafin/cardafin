// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The words and amounts a row and its receipt share.

import assert from 'node:assert/strict';
import test from 'node:test';

import { accountName, amountText, headOf, mainAmount, receiptParts, receiptText, signOf, titleOf, unitsOf, whereOf } from './receipt.mjs';

const DRIP = `${'8d'.repeat(28)}44524950`;
const ART = `${'08'.repeat(28)}417274`;
const ASSETS = { [DRIP]: { name: 'DRIP', ticker: 'DRIP', decimals: 6, kind: 'token' }, [ART]: { name: 'IvanArt01', ticker: null, decimals: 0, kind: 'nft' } };
const HEIDI = { rewardAddress: 'stake_test1heidi', walletId: 'w1', walletName: 'web wallet 2', accountIndex: 0 };
const you = (account = HEIDI) => ({ name: '@abcc', address: null, you: true, account });
const item = (over) => ({
  id: '9e08c610'.padEnd(64, 'a'), kind: 'payment', direction: 'in', status: 'received', receipt: '9E08-C610', at: Date.UTC(2026, 11, 21, 12, 6),
  from: { name: 'Timo Nair · Studio 4', address: 'stake_test1urd0d5xk7a0aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaahv7pg4', you: false, account: null }, to: you(),
  others: 0, person: null, label: null, account: { ...HEIDI, more: 0 }, amounts: { lovelace: '42440000' }, carried: null, fee: null, deposit: null, note: null,
  txHash: '9e08c610'.padEnd(64, 'a'), block: 65025, epoch: 500, madeWith: 'another', cameBy: null, paymentId: null, pool: null, rewards: null, ...over,
});

test('amounts: ADA with its sign in front of the ₳, tokens by ticker with their decimals, an NFT by name', () => {
  assert.equal(amountText('lovelace', '42440000'), '₳42.44');
  assert.equal(amountText('lovelace', '4800000', {}, { sign: '-' }), '-₳4.80');
  assert.equal(amountText('lovelace', '78876817', {}, { full: true }), '₳78.876817');
  assert.equal(amountText(DRIP, '1000000', ASSETS, { sign: '-' }), '-DRIP 1');
  assert.equal(amountText(DRIP, '1500000', ASSETS), 'DRIP 1.5');
  assert.equal(amountText(ART, '1', ASSETS, { sign: '+' }), '+IvanArt01');
  assert.match(amountText(DRIP, '7'), /^8d8d8d8d…\w{6} 7$/, 'a token nothing is known about: its unit, shortened');
  assert.equal(accountName(HEIDI), 'web wallet 2 /0');
  assert.equal(accountName({ walletName: 'Ledger', accountIndex: null }), 'Ledger');
});

test('a row: who, where, how much — in green with a plus, out with a minus, your own moves with neither', () => {
  const received = item({});
  assert.equal(titleOf(received), 'Timo Nair · Studio 4');
  assert.equal(whereOf(received), 'web wallet 2 /0');
  assert.deepEqual(mainAmount(received), { text: '+₳42.44', more: 0, lovelace: 42_440_000n, incoming: true, unit: 'lovelace' });

  const sent = item({ direction: 'out', status: 'sent', from: you(), to: { name: '@nadia', address: null, you: false, account: null }, amounts: { [DRIP]: '1000000' }, carried: '1155080', fee: '180417', madeWith: 'cardafin', person: 'nadia' });
  assert.equal(titleOf(sent, ASSETS), '@nadia');
  assert.deepEqual([mainAmount(sent, ASSETS).text, mainAmount(sent, ASSETS).incoming, signOf(sent)], ['-DRIP 1', false, '-']);

  const many = item({ direction: 'out', status: 'sent', from: you(), to: { name: null, address: 'addr_test1vqnr0aj4h972n8x4wfga749n3aa4cwwm3juf0mnyh67579sea7vj7', you: false, account: null }, others: 2, amounts: { lovelace: '3600000000', [DRIP]: '5', [ART]: '1' } });
  assert.equal(titleOf(many, ASSETS), 'addr_test1vqnr0a…ea7vj7 and 2 more');
  assert.deepEqual([mainAmount(many, ASSETS).text, mainAmount(many, ASSETS).more], ['-₳3,600.00', 2]);

  const token = item({ amounts: { lovelace: '1200000', [DRIP]: '5000000' } });
  assert.deepEqual(unitsOf(token), [DRIP, 'lovelace'], 'a little ADA only carried the token: the token leads');
  assert.deepEqual([mainAmount(token, ASSETS).text, mainAmount(token, ASSETS).more], ['+DRIP 5', 1]);

  const move = item({ kind: 'move', direction: 'self', status: 'moved', from: you(), to: you({ ...HEIDI, rewardAddress: 'stake_test1other', accountIndex: 1 }), amounts: { lovelace: '25000000' }, fee: '170000' });
  assert.deepEqual([titleOf(move), whereOf(move), mainAmount(move).text], ['Between your accounts', 'web wallet 2 /0 to web wallet 2 /1', '₳25.00']);

  const staking = item({ kind: 'staking', direction: 'self', status: 'done', amounts: {}, fee: '170000', deposit: '2000000', pool: 'GOLD', from: you(), to: you() });
  assert.deepEqual([titleOf(staking), mainAmount(staking).text], ['Staking with GOLD', '-₳2.17']);
  const minted = item({ kind: 'mint', direction: 'self', status: 'minted', amounts: { [DRIP]: '1000000000' }, fee: '200000', from: you(), to: you() });
  assert.deepEqual([titleOf(minted, ASSETS), mainAmount(minted, ASSETS).text, mainAmount(minted, ASSETS).incoming], ['Made DRIP', '+DRIP 1,000', true]);
  const collected = item({ kind: 'staking', direction: 'self', status: 'collected', amounts: { lovelace: '1840000' }, fee: '170000', from: you(), to: you() });
  assert.deepEqual([titleOf(collected), mainAmount(collected).text, headOf(collected)[2]], ['Rewards collected', '₳1.84', 'Collected']);
  assert.deepEqual([receiptParts(collected).lines, receiptParts(collected).total], [[['Staking rewards, into the account', '₳1.84'], ['Network fee', '₳0.17']], ['Paid', '₳0.17']]);
  assert.equal(whereOf(item({ status: 'waiting' })), 'Waiting for your signature');
  assert.deepEqual(headOf(item({ status: 'waiting' })), ['Not sent yet', 'warn', 'Waiting']);
});

test('the receipt of a payment received with another app (as screenshot 15)', () => {
  const p = receiptParts(item({}), { fiat: () => '~$15.11' });
  assert.deepEqual([p.title, p.no, p.status, p.dot], ['Received', '9E08-C610', 'Received', '']);
  assert.deepEqual(p.from, ['Timo Nair · Studio 4', 'stake_test1urd0d…hv7pg4']);
  assert.deepEqual(p.to, ['@abcc', 'web wallet 2 /0']);
  assert.deepEqual(p.lines, [['Payment', '₳42.44']]);
  assert.deepEqual(p.total, ['Received', '₳42.44']);
  assert.deepEqual(p.details.map(([label]) => label), ['Date', 'In block', 'Came to, that day', 'Made with']);
  assert.deepEqual(p.details.slice(1), [['In block', '65,025'], ['Came to, that day', '~$15.11'], ['Made with', 'Another app']]);
  assert.deepEqual(receiptParts(item({}), { fiat: () => '~$15.11', madeUpRates: false }).details[2], ['Worth now', '~$15.11'], 'a real rate is today\'s, and says so');
  assert.deepEqual(receiptParts(item({})).details.map(([label]) => label), ['Date', 'In block', 'Made with'], 'Convert off: no currency line');
});

test('the receipt of a payment through cardafin: the note is the line, the fee and what went with a token are said', () => {
  const taxi = receiptParts(item({ from: { name: '@nadia', address: null, you: false, account: null }, amounts: { lovelace: '18200000' }, note: 'Taxi', madeWith: 'cardafin', cameBy: 'username', person: 'nadia' }));
  assert.deepEqual([taxi.from, taxi.lines, taxi.total], [['@nadia', null], [['Taxi', '₳18.20']], ['Received', '₳18.20']]);
  assert.deepEqual(taxi.details.slice(2), [['Came by', 'Your username'], ['Made with', 'cardafin']]);

  const drip = receiptParts(item({ direction: 'out', status: 'sent', from: you(), to: { name: '@nadia', address: null, you: false, account: null }, amounts: { [DRIP]: '1000000' }, carried: '1155080', fee: '180417', madeWith: 'cardafin' }), { assets: ASSETS });
  assert.deepEqual(drip.lines, [['Payment', 'DRIP 1'], ['Plus ADA that travels with the token', '₳1.15508'], ['Network fee', '₳0.180417']]);
  assert.deepEqual(drip.total, ['Sent', '₳1.335497 + DRIP 1']);
  assert.deepEqual([drip.from, drip.to], [['@abcc', 'web wallet 2 /0'], ['@nadia', null]]);
});

test('the staking rewards slip (as screenshot 14): the month, each account with its pool, and their sum', () => {
  const rewards = item({
    id: 'rewards-500', kind: 'rewards', status: 'earned', receipt: null, from: null, txHash: null, block: null, madeWith: null, amounts: { lovelace: '144130760' },
    rewards: [
      { ...HEIDI, walletName: 'Old shop (heavy)', lovelace: '78876817', pool: 'GOLD', times: 9, sinceEpoch: 488 },
      { ...HEIDI, walletName: 'Household (medium)', accountIndex: 1, lovelace: '65253943', pool: 'GOLD', times: 1, sinceEpoch: 488 },
      { ...HEIDI, lovelace: '0', pool: null, times: null, sinceEpoch: 490 },
    ],
  });
  const p = receiptParts(rewards);
  assert.deepEqual([p.title, p.no, p.sub, p.status, p.from, p.to], ['Staking rewards', null, 'December 2026', 'Earned', null, null]);
  assert.deepEqual(p.lines, [['Old shop (heavy) /0', '₳78.876817', 'GOLD, 9 times'], ['Household (medium) /1', '₳65.253943', 'GOLD, 1 time'], ['web wallet 2 /0', '₳0.00', 'since epoch 490']]);
  assert.deepEqual(p.total, ['Earned', '₳144.13076']);
  assert.equal(titleOf(rewards), 'Staking rewards');
  assert.equal(mainAmount(rewards).text, '+₳144.13');
});

test('Save receipt writes the same thing as text, and says when the money is made up', () => {
  const text = receiptText(item({ note: 'Studio hire' }), { testNetwork: true });
  assert.match(text, /^cardafin receipt No\. 9E08-C610\nReceived\n/);
  assert.match(text, /From: Timo Nair · Studio 4, stake_test1urd0d…hv7pg4\nTo: @abcc, web wallet 2 \/0\n/);
  assert.match(text, /Studio hire: ₳42\.44\nReceived: ₳42\.44\n/);
  assert.match(text, /In block: 65,025\n/);
  assert.match(text, /Transaction: 9e08c610a+\n/);
  assert.match(text, /Test network: this money is made up\.\n$/);
  assert.doesNotMatch(receiptText(item({})), /made up/);
});
