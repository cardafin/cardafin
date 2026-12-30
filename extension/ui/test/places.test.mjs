// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the popup decides before it draws, for everything version 1.1.0 added
// (ui/logic.js): which places are shown to whom, amounts as they are typed,
// a Send form turned into a request, history in words, what was carried from
// another computer, and the new parts of the approval window.
//
//   node --test extension/ui/test/places.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';

import { approvalOf } from '../../e2e/fixtures.mjs';
import { MORE, TABS, accessOf, approvalModel, carried, expiryWords, historyWords, limitTyped, mayHaveInbox, mayShareKeys, moreList, partsWords, placeOf, poolWords, sendRequest, siteMarks, strengthMeter, tabOf, toUnits } from '../logic.js';

const model = (name, over) => approvalModel(approvalOf(name, over));

test('five places in the tab row; the rest behind More; the advanced ones only with "Show details" on', () => {
  assert.deepEqual(TABS.map(([id]) => id), ['home', 'receive', 'send', 'activity', 'settings']);
  assert.deepEqual(moreList(false).map((p) => p.id), ['tokens', 'book', 'sites', 'chain', 'backup']);
  assert.deepEqual(moreList(true).map((p) => p.id), ['tokens', 'book', 'sites', 'chain', 'backup', 'staking', 'coins', 'addresses', 'tidy', 'offline', 'watch']);
  assert.equal(moreList(true).length, MORE.length, 'nothing is lost: details on shows every place');
  for (const p of MORE) assert.ok(p.name && p.say && !/[.!]$/.test(p.say), `${p.id} says what it is in a few words`);
});

test('a place: tabs and More as they are; an advanced place with details off is the More list; nonsense is Home', () => {
  assert.equal(placeOf('send', false), 'send');
  assert.equal(placeOf('more', false), 'more');
  assert.equal(placeOf('backup', false), 'backup');
  assert.equal(placeOf('coins', false), 'more');
  assert.equal(placeOf('coins', true), 'coins');
  assert.equal(placeOf('offline', true), 'offline');
  assert.equal(placeOf('constructor', true), 'home');
  assert.equal(placeOf(undefined, true), 'home');
  assert.equal(tabOf('home'), 'home');
  assert.equal(tabOf('coins'), 'more');
  assert.equal(tabOf('more'), 'more');
});

test('an amount as typed, in whole base units: never a rounded one, never zero', () => {
  assert.equal(toUnits('12.5', 6), '12500000');
  assert.equal(toUnits('1,000', 6), '1000000000');
  assert.equal(toUnits('.25', 6), '250000');
  assert.equal(toUnits('3.', 6), '3000000');
  assert.equal(toUnits('0.000001', 6), '1');
  assert.equal(toUnits('0.0000001', 6), null, 'smaller than the smallest unit');
  assert.equal(toUnits('1.5000000', 6), '1500000', 'zeros past the last decimal change nothing');
  assert.equal(toUnits('40', 0), '40');
  assert.equal(toUnits('1.5', 0), null, 'a token with no decimals is not cut in half');
  assert.equal(toUnits('18446744073709551616', 0), '18446744073709551616', 'larger than a JavaScript number holds');
  for (const bad of ['', ' ', '0', '0.0', '-1', '1e6', 'five', '1.2.3', '0x10', '१२']) assert.equal(toUnits(bad, 6), null, JSON.stringify(bad));
});

const ASSETS = [{ unit: 'lovelace', name: 'ADA', decimals: 6 }, { unit: 'ab'.repeat(28) + '44524950', name: 'DRIP', decimals: 6 }, { unit: 'cd'.repeat(28) + '504c4f54', name: 'PLOT', decimals: 0 }];
const DRIP = ASSETS[1].unit;

test('a Send form as quoteSend takes it: ADA and tokens of each person, or the first thing that is wrong', () => {
  assert.deepEqual(sendRequest([{ address: ' addr_test1abc ', amounts: [{ unit: 'lovelace', typed: '2.5' }] }], ASSETS), { recipients: [{ address: 'addr_test1abc', lovelace: '2500000' }] });
  assert.deepEqual(sendRequest([
    { address: 'addr_a', amounts: [{ unit: 'lovelace', typed: '5' }, { unit: DRIP, typed: '10' }] },
    { address: 'addr_b', amounts: [{ unit: DRIP, typed: '0.5' }, { unit: 'lovelace', typed: '' }] },
  ], ASSETS), { recipients: [{ address: 'addr_a', lovelace: '5000000', assets: [{ unit: DRIP, quantity: '10000000' }] }, { address: 'addr_b', assets: [{ unit: DRIP, quantity: '500000' }] }] });
  assert.deepEqual(sendRequest([{ address: 'addr_a', amounts: [{ unit: 'lovelace', typed: 'ignored' }] }, { address: 'never read', amounts: [] }], ASSETS, { sendAll: true }), { recipients: [{ address: 'addr_a' }] }, 'everything goes to one person, and needs no amount');
  assert.equal(sendRequest([{ address: '', amounts: [{ unit: 'lovelace', typed: '1' }] }], ASSETS).error, 'paste an address.');
  assert.equal(sendRequest([{ address: 'addr_a', amounts: [{ unit: 'lovelace', typed: '' }] }], ASSETS).error, 'type an amount.');
  assert.equal(sendRequest([{ address: 'addr_a', amounts: [{ unit: 'lovelace', typed: 'five' }] }], ASSETS).error, 'five is not an amount of ADA.');
  assert.equal(sendRequest([{ address: 'addr_a', amounts: [{ unit: ASSETS[2].unit, typed: '1.5' }] }], ASSETS).error, '1.5 is not an amount of PLOT.');
  assert.equal(sendRequest([{ address: 'addr_a', amounts: [{ unit: DRIP, typed: '1' }, { unit: DRIP, typed: '2' }] }], ASSETS).error, 'DRIP is there twice.');
  assert.equal(sendRequest([{ address: 'addr_a', amounts: [{ unit: 'lovelace', typed: '1' }] }, { address: 'addr_b', amounts: [{ unit: 'lovelace', typed: '0' }] }], ASSETS).error, 'Recipient 2: 0 is not an amount of ADA.');
  assert.equal(sendRequest([], ASSETS).error, 'Add someone to pay.');
});

test('history in words: what came in is +, what went out is −, tokens by their name, a label before an address', () => {
  const names = { [DRIP]: { name: 'DRIP', decimals: 6 } };
  const received = historyWords({ kind: 'received', lovelace: '2180750000', fee: '0', feePaid: false, tokens: [{ unit: DRIP, quantity: '1550000000' }, { unit: 'ef'.repeat(30), quantity: '40' }], counterparties: [], labels: [] }, names);
  assert.deepEqual([received.title, received.amount, received.tone, received.withWhom, received.fee], ['Received', '+₳2,180.75', 'in', null, null]);
  assert.deepEqual(received.tokens.map((t) => t.text), ['+1,550 DRIP', '+40 token efefefef…']);
  const sent = historyWords({ kind: 'sent', lovelace: '-25170000', fee: '170000', feePaid: true, tokens: [{ unit: DRIP, quantity: '-10000000' }], counterparties: ['addr_test1qben', 'addr_test1qcat'], labels: ['Ben', null] }, names);
  assert.deepEqual([sent.title, sent.amount, sent.tone, sent.withWhom, sent.labelled, sent.fee], ['Sent', '−₳25.17', 'out', 'Ben and 1 more', true, '₳0.17']);
  assert.deepEqual(sent.tokens.map((t) => t.text), ['−10 DRIP']);
  const staking = historyWords({ kind: 'staking', lovelace: '0', fee: '0', tokens: [], counterparties: [], labels: [] });
  assert.deepEqual([staking.title, staking.amount, staking.tone], ['Staking', null, 'none']);
  assert.equal(historyWords({ kind: 'something new', lovelace: '0' }).title, 'Other');
});

test('what was carried from another computer: frames however they were pasted, or plain hex as it is', () => {
  assert.deepEqual(carried('cardafin:tx:1/2:ab:AAAA\ncardafin:tx:2/2:cd:BBBB\n'), { frames: ['cardafin:tx:1/2:ab:AAAA', 'cardafin:tx:2/2:cd:BBBB'] });
  assert.deepEqual(carried('  cardafin:sig:1/1:ab:AAAA   '), { frames: ['cardafin:sig:1/1:ab:AAAA'] });
  assert.deepEqual(carried('cardafin:tx:1/2:ab:AAAA cardafin:tx:2/2:cd:BBBB'), { frames: ['cardafin:tx:1/2:ab:AAAA', 'cardafin:tx:2/2:cd:BBBB'] });
  assert.deepEqual(carried(' 84a400 '), { text: '84a400' });
  assert.deepEqual(carried(null), { text: '' });
  assert.equal(partsWords({ done: false, have: [1, 3], parts: 5 }), '2 of 5 parts read');
  assert.equal(partsWords({ done: true }), '');
});

test('small words: the strength bars, a site\'s expiry, a daily limit as typed, a pool\'s figures', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 9, undefined].map((n) => strengthMeter(n)), [{ bars: 0, tone: 'bad' }, { bars: 1, tone: 'bad' }, { bars: 2, tone: 'mid' }, { bars: 3, tone: 'good' }, { bars: 4, tone: 'good' }, { bars: 4, tone: 'good' }, { bars: 0, tone: 'bad' }]);
  const date = (ms) => `day ${ms}`;
  assert.equal(expiryWords(null, 5, date), 'Does not run out');
  assert.equal(expiryWords(10, 5, date), 'Runs out day 10 if not used');
  assert.equal(expiryWords(5, 5, date), 'Has run out');
  assert.deepEqual(limitTyped(''), { ok: true, value: null });
  assert.deepEqual(limitTyped(' 25 '), { ok: true, value: 25 });
  assert.deepEqual(limitTyped('1,000.5'), { ok: true, value: 1000.5 });
  for (const bad of ['0', '-5', 'lots', '1e3', '0.0000001', '99999999999999']) assert.equal(limitTyped(bad).ok, false, bad);
  assert.equal(poolWords({ margin: 0.01, fixedCost: '340000000', saturation: 0.58, retiringEpoch: null }), '1% of rewards + ₳340.00 an epoch · 58% full');
  assert.equal(poolWords({ margin: 0, fixedCost: null, saturation: 1.02, retiringEpoch: 512 }), '0% of rewards · 102% full · closing in epoch 512');
});

test('connect: what is known of the site\'s name is marked beside it, and said once', () => {
  assert.deepEqual(siteMarks(null), []);
  const first = model('connect-first-time');
  assert.deepEqual(first.siteMarks, [{ tone: 'plain', text: 'First time here' }]);
  assert.ok(!first.notes.some((n) => /first time/.test(n)), 'the mark says it; the sentence is not repeated');
  assert.equal(first.risky, false);
  assert.equal(first.action, 'Connect');
  assert.deepEqual(model('connect-known-site').siteMarks, []);
  const fake = model('connect-lookalike');
  assert.deepEqual(fake.siteMarks.map((m) => [m.tone, m.text]), [['warn', 'Looks like cardafin.com'], ['plain', 'First time here']]);
  assert.match(fake.danger[0], /one letter away from cardafin\.com/);
  assert.equal(fake.risky, true);
  assert.equal(fake.action, 'Connect anyway');
  assert.equal(fake.canApprove, true, 'the person may still go on: it is said, not forbidden');
  const other = model('connect-other-alphabet');
  assert.deepEqual(other.siteMarks.map((m) => m.text), ['Looks like minswap.org', 'Really xn--mnswap-9va.org', 'First time here']);
  assert.ok(other.notes.some((n) => n.includes('îmnswap.org')));
  assert.deepEqual(siteMarks({ local: true, firstTime: false }), [{ tone: 'plain', text: 'This computer' }]);
});

test('connect: three kinds of access, the fullest chosen; an account of its own; every account\'s keys only with the fullest and never beside it', () => {
  const m = model('connect-known-site');
  assert.deepEqual(m.access.choices.map((c) => c.id), ['addresses', 'balance', 'sign']);
  assert.equal(m.access.chosen, 'sign');
  assert.ok(m.access.choices.every((c) => c.label && c.hint));
  assert.equal(m.freshAccount.checked, false);
  assert.match(m.freshAccount.label, /new account for this site/);
  assert.equal(m.shareKeys.checked, false);
  assert.equal(mayShareKeys({ level: 'sign', fresh: false }), true);
  assert.equal(mayShareKeys({ level: 'sign', fresh: true }), false);
  assert.equal(mayShareKeys({ level: 'balance', fresh: false }), false);
  assert.equal(mayShareKeys({ level: 'addresses', fresh: false }), false);
  assert.equal(model('connect-watch-only').freshAccount, null, 'a watch-only wallet cannot make an account');
  assert.ok(model('connect-watch-only').notes.some((n) => /watch-only/.test(n)));
  assert.equal(model('connect').access.chosen, 'sign');
  assert.equal(accessOf(undefined), null);
  assert.equal(accessOf({ choices: [{ id: 'addresses' }, { id: 'balance' }], default: 'nonsense' }).chosen, 'balance', 'a default that is not a choice falls to the last one');
  assert.equal(model('pay').access, null, 'only a connect chooses access');
});

test('connect, "Private payments": on and in plain sight for cardafin\'s own site; off and among the further choices for another; every account\'s keys always folded away', () => {
  const own = model('connect-cardafin-private-payments');
  assert.deepEqual([own.inbox.label, own.inbox.checked, own.inbox.advanced], ['Private payments to your @name', true, false]);
  assert.equal(own.inbox.hint, 'Lets cardafin give each payer a new address, so they cannot see your balance. It cannot spend.');
  assert.deepEqual([own.shareKeys.checked, own.shareKeys.advanced], [false, true]);
  const other = model('connect-known-site');
  assert.deepEqual([other.inbox.checked, other.inbox.advanced], [false, true]);
  assert.match(other.inbox.hint, /^Lets cardafin\.example give each payer a new address/);
  assert.equal(model('connect-first-time').inbox, null, 'a site that asked for no key is offered none');
  assert.equal(model('connect-watch-only').inbox, null);
  assert.equal(model('pay').inbox, null);
  assert.deepEqual(['sign', 'balance', 'addresses'].map((level) => mayHaveInbox({ level })), [true, false, false]);
});

test('a daily limit: under it the row says how much of it is used; over it there is nothing to approve', () => {
  const under = model('pay-under-daily-limit');
  assert.equal(under.canApprove, true);
  assert.deepEqual(under.details.at(-1).lines.map((l) => l.text), ['₳40.00 of ₳100.00 used today; with this, ₳65.17']);
  const over = model('pay-over-daily-limit');
  assert.equal(over.canApprove, false);
  assert.match(over.danger[0], /Over the daily limit you set for this site/);
  assert.match(over.danger[1], /more than the daily limit you set for this site \(₳50\.00\)\. It is not signed/);
});

test('a payment that ties addresses together says so in a notice of its own, once', () => {
  const m = model('pay-links-addresses');
  assert.equal(m.links.length, 1);
  assert.match(m.links[0], /belong to one wallet\. Anyone can see that, for good\./);
  assert.ok(!m.notes.some((n) => m.links.includes(n)), 'not repeated among the notes');
  assert.deepEqual(model('pay').links, []);
});

test('several transactions: the total leads, each one is laid out like a request of its own, and one that cannot be read stops them all', () => {
  const m = model('sign-several');
  assert.equal(m.title, 'Sign 3 transactions');
  assert.equal(m.action, 'Sign all 3');
  assert.deepEqual(m.money.map((r) => [r.label, r.kind]), [['You pay in all', 'pay']]);
  assert.equal(m.items.length, 3);
  assert.deepEqual(m.items.map((i) => i.n), [1, 2, 3]);
  assert.deepEqual(m.items.map((i) => i.title), ['Pay ₳25.00', 'Pay ₳1.20 and 500 DRIP', 'Stake with the pool pool1pu5jlj4…q3lkdy']);
  for (const i of m.items) {
    assert.equal(i.queue, null);
    assert.ok(i.money.some((r) => r.label === 'Network fee'));
    assert.deepEqual(i.items, []);
  }
  assert.equal(m.items[0].money[0].kind, 'pay');
  assert.equal(model('pay').items.length, 0);
  // One that cannot be read: on a test network the person may still sign, and is told plainly; the yes is drawn as a warning.
  const bad = model('sign-several-one-unreadable');
  assert.match(bad.title, /cannot read fully/);
  assert.equal(bad.risky, true);
  assert.ok(bad.danger.length > 0 && bad.items[1].danger.length > 0);
  assert.equal(bad.money.length, 0, 'no total is claimed when one of them cannot be read');
  assert.equal(model('sign-several', { testNetwork: false }).canApprove, false, 'on Mainnet, with sending off, nothing is offered to sign');
  assert.equal(model('sign-several', { testNetwork: false, mainnetSending: true }).canApprove, true);
});

test('the unlock window: nothing of the request, only the site and the queue', () => {
  const m = model('unlock', { queue: { position: 1, total: 2 } });
  assert.equal(m.queue, '1 of 2');
  assert.equal(m.title, 'Unlock your wallet');
  assert.deepEqual([m.money, m.details, m.items], [[], [], []]);
});
