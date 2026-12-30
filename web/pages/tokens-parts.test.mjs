// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { gather, heldIn, kindWords, LOCK_NOW_MS, matches, mintBody, ruleWords, shareText, sortInto } from './tokens-parts.mjs';

const STAKE = 'stake_test1upexample';
const U1 = `${'ab'.repeat(28)}4452`;
const U2 = `${'cd'.repeat(28)}4e46`;

test('gather: one entry per token across wallets, with who holds how much', () => {
  const list = gather([
    { id: 'w1', name: 'Grace', portfolio: { tokens: [{ unit: U1, name: 'DRIP', ticker: 'DRIP', decimals: 6, kind: 'token', quantity: '800' }], nfts: [{ unit: U2, name: 'Art', kind: 'nft', quantity: '1' }] } },
    { id: 'w2', name: 'Ivan', portfolio: { tokens: [{ unit: U1, name: 'DRIP', ticker: 'DRIP', decimals: 6, kind: 'token', quantity: '200' }], nfts: [] } },
  ]);
  assert.equal(list.length, 2);
  const drip = list.find((t) => t.unit === U1);
  assert.equal(drip.quantity, 1000n);
  assert.deepEqual(drip.holders.map((x) => [x.walletName, x.quantity]), [['Grace', 800n], ['Ivan', 200n]]);
  assert.equal(heldIn(drip.holders), '2 wallets');
  assert.equal(heldIn(list.find((t) => t.unit === U2).holders), 'Grace');
  assert.deepEqual(gather(undefined), []);
});

test('sortInto: coins, tokens, and what came unasked unless you made it or kept it', () => {
  const list = [{ unit: 'a', name: 'Zed', ticker: 'ZED' }, { unit: 'b', name: 'Gift' }, { unit: 'c', name: 'Mine' }, { unit: 'd', name: 'Kept' }, { unit: 'e', name: 'Art' }];
  const out = sortInto(list, { unasked: new Set(['b', 'c', 'd']), mine: new Set(['c']), isCoin: (t) => Boolean(t.ticker), isKept: (u) => u === 'd' });
  assert.deepEqual([out.coins.map((t) => t.unit), out.tokens.map((t) => t.unit), out.apart.map((t) => t.unit)], [['a'], ['e', 'd', 'c'], ['b']]);
});

test('matches: by name, ticker, policy or fingerprint', () => {
  const t = { name: 'Grace Coin', ticker: 'GRC', unit: U1, policyId: 'ab'.repeat(28), fingerprint: 'asset1xyz' };
  for (const q of ['', 'grace', 'grc', 'abab', 'asset1x']) assert.equal(matches(t, q), true, q);
  assert.equal(matches(t, 'heidi'), false);
});

test('shareText', () => {
  assert.equal(shareText('1', '1'), 'The only one');
  assert.equal(shareText('500', '500'), 'All of it');
  assert.equal(shareText('125', '1000'), '12.5%');
  assert.equal(shareText('1', '100000000'), 'Less than 0.01%');
  assert.equal(shareText('0', '10'), 'None');
});

test('ruleWords: open, dated, locked, and not known', () => {
  const now = Date.UTC(2026, 11, 23, 12);
  assert.deepEqual([ruleWords({ rule: 'open', open: true, locked: false, lockedAfter: null }, now).short, ruleWords({ rule: 'open', open: true, locked: false, lockedAfter: null }, now).can], ['More can be made', true]);
  const dated = ruleWords({ rule: 'dated', open: true, locked: false, lockedAfter: now + 86_400_000 }, now);
  assert.match(dated.answer, /^Yes, until Dec 24, 2026.* After that, never\.$/);
  assert.equal(dated.can, true);
  const locked = ruleWords({ rule: 'dated', open: false, locked: true, lockedAfter: now - 1000 }, now);
  assert.deepEqual([locked.short, locked.can], ['No more can ever be made', false]);
  assert.match(locked.answer, /^No, never\. Fixed since Dec 23, 2026/);
  // The dev network can jump a day ahead of the clock: locked, with a date still to come. No "since".
  assert.equal(ruleWords({ rule: 'dated', open: false, locked: true, lockedAfter: now + 5000 }, now).answer, 'No, never.');
  assert.deepEqual([ruleWords(null).short, ruleWords(null).can], ['Not known here', false]);
});

test('kindWords', () => {
  assert.equal(kindWords({ kind: 'token', ticker: 'GRC' }), 'A coin');
  assert.equal(kindWords({ kind: 'token', decimals: 0 }), 'A token');
  assert.equal(kindWords({ kind: 'nft' }), 'A token, 1 only');
  assert.equal(kindWords({ kind: 'nft', collection: 'Harbour views' }), 'A token, 1 only, in Harbour views');
});

test('mintBody: a coin', () => {
  const now = Date.UTC(2026, 11, 23, 12);
  const ok = mintBody({ kind: 'coin', name: ' Grace Coin ', ticker: 'grc', decimals: '2', amount: '1,000.5', description: 'Points', url: 'https://example.com/grc', payFrom: STAKE, rule: 'open' }, now);
  assert.deepEqual(ok.body, { payFrom: STAKE, kind: 'token', name: 'Grace Coin', quantity: '100050', description: 'Points', decimals: 2, ticker: 'GRC', url: 'https://example.com/grc', policy: { open: true } });
  assert.equal(mintBody({ kind: 'coin', name: '', payFrom: STAKE }).field, 'name');
  assert.equal(mintBody({ kind: 'coin', name: 'Ünï', amount: '1', payFrom: STAKE }).field, 'name');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1' }).field, 'payFrom');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1.5', decimals: 0, payFrom: STAKE }).field, 'amount');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1', decimals: 13, payFrom: STAKE }).field, 'decimals');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1', ticker: 'TOO LONG TICKER', payFrom: STAKE }).field, 'ticker');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1', url: 'example.com', payFrom: STAKE }).field, 'url');
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1', image: 'ftp://x', payFrom: STAKE }).field, 'image');
  // A coin's logo is kept by cardafin, so it may be bigger than what fits on chain.
  const logo = `data:image/png;base64,${'A'.repeat(20000)}`;
  assert.equal(mintBody({ kind: 'coin', name: 'A', amount: '1', image: logo, payFrom: STAKE }).body.image, logo);
  assert.equal(mintBody({ kind: 'nft', name: 'A', image: logo, payFrom: STAKE }).field, 'image');
});

test('mintBody: the rule', () => {
  const now = Date.UTC(2026, 11, 23, 12);
  const base = { kind: 'coin', name: 'A', amount: '5', payFrom: STAKE };
  assert.deepEqual(mintBody({ ...base, rule: 'now' }, now).body.policy, { lockAfter: now + LOCK_NOW_MS });
  assert.deepEqual(mintBody({ ...base, rule: 'dated', lockAt: new Date(now + 3_600_000).toISOString() }, now).body.policy, { lockAfter: now + 3_600_000 });
  assert.equal(mintBody({ ...base, rule: 'dated', lockAt: '' }, now).field, 'lockAt');
  assert.equal(mintBody({ ...base, rule: 'dated', lockAt: new Date(now + 60_000).toISOString() }, now).field, 'lockAt');
  assert.deepEqual(mintBody({ ...base, rule: 'dated', policyId: 'ab'.repeat(28) }, now).body.policy, { id: 'ab'.repeat(28) });
});

test('mintBody: one NFT and a collection', () => {
  const one = mintBody({ kind: 'nft', name: 'Grace Art 01', image: 'ipfs://bafyexamplecid0001', payFrom: STAKE, rule: 'now' }, 0);
  assert.deepEqual(one.body, { payFrom: STAKE, kind: 'nft', name: 'Grace Art 01', quantity: '1', image: 'ipfs://bafyexamplecid0001', policy: { lockAfter: LOCK_NOW_MS } });
  const set = mintBody({ kind: 'collection', name: 'Harbour views', payFrom: STAKE, rule: 'open', items: [{ name: 'H 01', description: 'First' }, { name: '', description: '', image: '' }, { name: 'H 02', image: 'https://example.com/2.png' }] });
  assert.deepEqual(set.body, { payFrom: STAKE, kind: 'collection', name: 'Harbour views', quantity: '1', items: [{ name: 'H 01', description: 'First' }, { name: 'H 02', image: 'https://example.com/2.png' }], policy: { open: true } });
  assert.equal(mintBody({ kind: 'collection', name: 'S', payFrom: STAKE, items: [] }).field, 'items');
  assert.equal(mintBody({ kind: 'collection', name: 'S', payFrom: STAKE, items: [{ name: 'A' }, { name: 'A' }] }).field, 'items.1.name');
  assert.equal(mintBody({ kind: 'collection', name: 'S', payFrom: STAKE, items: Array.from({ length: 21 }, (_, i) => ({ name: `N${i}` })) }).field, 'items');
});
