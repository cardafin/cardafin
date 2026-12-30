// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer page's pure parts: reading the address bar, naming who was
// in a transaction, saying what moved, and the small formatting rules.

import test from 'node:test';
import assert from 'node:assert/strict';

import { amountText, bestHit, byHolders, filterTokens, hrefOf, isSwap, movedOf, ownerName, perAddress, personOf, roundAda, routeOf, searchText, shareText, sizeText, slicesOf, timeLeft, valueText, whoLine } from './explorer.mjs';

const STAKE = 'stake_test1upxkrtz096lxj6lmpmztk8sj3wlt5c5z2um5n60jqr9hgcgvmrl8g';
const ADDR = 'addr_test1vrhlg682gn7wkj8269endrn7vlkfzlm5xeekddge5e7djkczr7tta';
const DRIP = `${'8d'.repeat(28)}44524950`;
const ART = `${'cb'.repeat(28)}417274`;
const INFO = new Map([[DRIP, { kind: 'token', name: 'DRIP', ticker: 'DRIP', decimals: 6 }], [ART, { kind: 'nft', name: 'IvanArt01', ticker: null, decimals: 0 }]]);
const infoOf = (unit) => INFO.get(unit);
const tx = (over = {}) => ({ kind: 'payment', inputs: 1, fee: '170000', mint: {}, ...over, movement: { from: [{ owner: STAKE, label: 'Grace · account 0' }], to: [{ owner: ADDR, label: 'Judy · account 0 · enterprise receive 5', assets: { lovelace: '100000000' } }], moved: { lovelace: '100000000' }, ...over.movement } });

test('the address bar says which view: tabs, one thing, a search', () => {
  assert.deepEqual(routeOf(''), { view: 'overview', id: null, tab: 'overview' });
  assert.equal(routeOf('?view=blocks').view, 'blocks');
  assert.equal(routeOf('?view=tokens&kind=other').other, true);
  assert.equal(routeOf('?view=nonsense').view, 'overview');
  assert.deepEqual(routeOf('?tx=abc'), { view: 'tx', id: 'abc', tab: 'txs' });
  assert.deepEqual(routeOf('?block=12'), { view: 'block', id: '12', tab: 'blocks' });
  assert.deepEqual(routeOf(`?stake=${STAKE}`), { view: 'stake', id: STAKE, tab: null });
  assert.equal(routeOf('?asset=ff').view, 'token', 'the old name of ?token=');
  assert.deepEqual(routeOf('?q=%20heidi%20'), { view: 'search', id: 'heidi', tab: null });
  assert.equal(routeOf('?q=x&pool=GOLD').view, 'pool', 'a thing wins over a search');
  assert.equal(hrefOf('asset', 'ff'), '/explorer?token=ff');
  assert.equal(hrefOf('address', 'a b'), '/explorer?address=a%20b');
});

test('search: a block number as a person writes it; straight to the one exact hit', () => {
  assert.equal(searchText(' 2,162,735 '), '2162735');
  assert.equal(searchText('1,2'), '1,2');
  assert.equal(searchText('Bean, Co'), 'Bean, Co');
  const pool = { kind: 'pool', id: 'pool1x', label: 'GOLD · Golden Hour' };
  const badge = { kind: 'asset', id: 'ff', label: 'CardafinBadgeGold' };
  assert.equal(bestHit('gold', [pool, badge]), pool, 'the ticker, not the token with the word in it');
  assert.equal(bestHit('gold', [pool]), pool);
  assert.equal(bestHit('o', [pool, badge]), null, 'several, none exact: show the list');
  assert.equal(bestHit('zzz', []), null);
});

test('who was in it: names when on, short addresses when off', () => {
  assert.equal(personOf('Judy · account 0 · enterprise receive 5'), 'Judy · account 0');
  assert.equal(personOf('Heidi · receive 45'), 'Heidi');
  assert.equal(ownerName(STAKE, 'Grace', true), 'Grace');
  assert.match(ownerName(STAKE, 'Grace', false), /^stake_test1upx…/);
  assert.equal(whoLine(tx()), 'Grace · account 0 → Judy · account 0');
  assert.match(whoLine(tx(), false), /^stake_test1upx…vmrl8g → addr_test1vrh…zr7tta$/);
  assert.equal(whoLine(tx({ kind: 'faucet', inputs: 0, movement: { from: [] } })), 'Faucet → Judy · account 0');
  assert.equal(whoLine(tx({ kind: 'return', movement: { to: [] } })), 'Grace · account 0 → Faucet');
  const swap = tx({ movement: { from: [{ owner: STAKE, label: 'Timo' }, { owner: ADDR, label: 'Dina' }], to: [], moved: {} } });
  assert.equal(isSwap(swap), true);
  assert.equal(whoLine(swap), 'Timo ↔ Dina');
  assert.equal(whoLine(tx({ kind: 'mint', movement: { to: [] } })), 'Grace · account 0');
});

test('what moved: ADA, tokens beside it, a mint, a burn, a swap, nothing', () => {
  assert.equal(amountText(DRIP, '1250000000', infoOf(DRIP)), '1,250 DRIP');
  assert.equal(amountText(ART, '1', infoOf(ART)), 'IvanArt01');
  assert.equal(amountText(ART, '3', infoOf(ART)), '3 × IvanArt01');
  assert.equal(amountText('abcdef0123456789', '5', undefined), '5 abcdef01…');
  assert.equal(valueText({ lovelace: '12500000' }), '₳12.50');
  assert.equal(valueText({ lovelace: '1200000', [DRIP]: '50000000' }, infoOf), '₳1.20 + 50 DRIP');
  assert.equal(valueText({ lovelace: '1200000', [DRIP]: '1', [ART]: '1' }, infoOf), '₳1.20 + 2 tokens');
  assert.deepEqual(movedOf(tx()), { text: '₳100.00', tone: '' });
  assert.deepEqual(movedOf(tx({ kind: 'mint', mint: { [ART]: '1' }, movement: { to: [], moved: {} } }), infoOf), { text: '+IvanArt01', tone: 'up' });
  assert.deepEqual(movedOf(tx({ kind: 'mint', mint: { [DRIP]: '-5000000' }, movement: { to: [], moved: {} } }), infoOf), { text: '-5 DRIP', tone: 'bad' });
  assert.deepEqual(movedOf(tx({ movement: { from: [{ owner: STAKE, label: null }, { owner: ADDR, label: null }], to: [], moved: {} } })), { text: 'a swap', tone: 'muted' });
  assert.deepEqual(movedOf(tx({ kind: 'delegation', movement: { to: [], moved: {} } })), { text: 'staking', tone: 'muted' });
  assert.deepEqual(movedOf(tx({ movement: { to: [], moved: {} } })), { text: 'to itself', tone: 'muted' });
  assert.equal(movedOf(tx({ kind: 'mint', inputs: 0, mint: { [DRIP]: '5000000' }, movement: { moved: { lovelace: '5000000', [DRIP]: '5000000' } } }), infoOf).text, '₳5.00 + 5 DRIP', 'the faucet handing out tokens is a payment to read');
});

test('a transaction by address: what went in, what came out, the change', () => {
  const rows = perAddress({
    inputList: [{ address: 'a', label: 'A', assets: { lovelace: '10000000', [DRIP]: '5' } }],
    outputList: [{ address: 'b', label: 'B', assets: { lovelace: '3000000', [DRIP]: '5' } }, { address: 'a', label: 'A', assets: { lovelace: '6800000' } }],
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], { address: 'a', label: 'A', went: { lovelace: 10000000n, [DRIP]: 5n }, came: { lovelace: 6800000n }, change: { lovelace: -3200000n, [DRIP]: -5n } });
  assert.deepEqual(rows[1].change, { lovelace: 3000000n, [DRIP]: 5n });
  const same = perAddress({ inputList: [{ address: 'a', label: null, assets: { lovelace: '5' } }], outputList: [{ address: 'a', label: null, assets: { lovelace: '5' } }] });
  assert.deepEqual(same[0].change, {}, 'nothing changed there');
});

test('small formats: round ADA, time left, sizes, shares, the hour columns', () => {
  assert.equal(roundAda('64200000000000'), '64.2M');
  assert.equal(roundAda('45000000000000000'), '45B');
  assert.equal(roundAda('48288004855'), '48,288');
  assert.equal(roundAda('123400000000000'), '123M');
  assert.equal(timeLeft(22 * 3600), '22 h');
  assert.equal(timeLeft(35 * 60), '35 min');
  assert.equal(timeLeft(5), '1 min');
  assert.equal(sizeText(322), '322 B');
  assert.equal(sizeText(1432), '1.4 kB');
  assert.equal(shareText('31', '100'), '31%');
  assert.equal(shareText('1', '3', 2), '33.33%');
  assert.equal(shareText('1', '0'), '–');
  assert.deepEqual(slicesOf([0, 1, 3]), [0, 1, 3], 'one slice a transaction while they fit');
  assert.deepEqual(slicesOf([0, 1, 13, 26]), [0, 1, 7, 13], 'scaled past that, and one is never nothing');
  assert.deepEqual(slicesOf([]), []);
});

test('tokens: filtered by name, ticker or policy, most holders first', () => {
  const list = [{ unit: 'aa01', policyId: 'aa', fingerprint: 'asset1x', name: 'Beta', ticker: 'BTA', holderCount: 2 }, { unit: 'bb02', policyId: 'bb', fingerprint: 'asset1y', name: 'Alpha', ticker: null, holderCount: 2 }, { unit: 'cc03', policyId: 'cc', fingerprint: 'asset1z', name: null, ticker: null, holderCount: 9 }];
  assert.deepEqual(byHolders(list).map((a) => a.unit), ['cc03', 'bb02', 'aa01']);
  assert.deepEqual(filterTokens(list, 'bta').map((a) => a.unit), ['aa01']);
  assert.deepEqual(filterTokens(list, ' BB ').map((a) => a.unit), ['bb02']);
  assert.deepEqual(filterTokens(list, 'asset1z').map((a) => a.unit), ['cc03']);
  assert.equal(filterTokens(list, '').length, 3);
  assert.equal(filterTokens(list, 'nothing').length, 0);
});
