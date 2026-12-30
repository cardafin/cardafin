// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Coin control: which coins pay, and what spending them together shows.

import assert from 'node:assert/strict';
import test from 'node:test';

import { chooseCoins, clusterOf, coinRows, linksOf, refOf } from '../lib/coins.js';
import { baseAddress, enterpriseAddress } from '../lib/xpub.js';

const STAKE_A = 'a1'.repeat(28);
const STAKE_B = 'b2'.repeat(28);
const base = (n, stake = STAKE_A) => baseAddress(0, n.toString(16).padStart(2, '0').repeat(28), stake);
const single = (n) => enterpriseAddress(0, n.toString(16).padStart(2, '0').repeat(28));
let serial = 0;
const coin = (address, lovelace, extra = {}) => ({ txHash: (serial += 1).toString(16).padStart(64, '0'), outputIndex: 0, address, assets: { lovelace: BigInt(lovelace), ...extra } });
/** A builder that takes any coins worth at least `need` lovelace (and the token, if one is wanted). */
const needs = (need, unit) => (coins) => {
  const have = coins.reduce((n, u) => n + u.assets.lovelace, 0n);
  const tokens = unit ? coins.reduce((n, u) => n + (u.assets[unit] ?? 0n), 0n) : 1n;
  return have >= BigInt(need) && tokens > 0n ? { ok: true, inputs: coins.length } : null;
};

test('addresses with one stake key are one cluster; an address with no stake part is its own', () => {
  assert.deepEqual(clusterOf(base(1)), { key: `stake:${STAKE_A}`, kind: 'stake' });
  assert.equal(clusterOf(base(2)).key, clusterOf(base(1)).key);
  assert.notEqual(clusterOf(base(1, STAKE_B)).key, clusterOf(base(1)).key);
  assert.deepEqual(clusterOf(single(1)), { key: `addr:${single(1)}`, kind: 'single' });
  assert.notEqual(clusterOf(single(1)).key, clusterOf(single(2)).key);
  assert.equal(clusterOf('not an address').kind, 'other');
});

test('links: nothing new when coins share a cluster; otherwise the note names the addresses that are now tied together', () => {
  assert.deepEqual(linksOf([base(1), base(2), base(1)]), []);
  assert.deepEqual(linksOf([single(1)]), []);
  const [link] = linksOf([base(1), single(7), base(2)]);
  assert.equal(link.clusters, 2);
  assert.deepEqual(link.addresses, [base(1), single(7)]);
  assert.match(link.text, /^This payment shows that addresses addr_test1q\S+…\S+ and addr_test1v\S+…\S+ belong to one wallet\. Anyone can see that, for good\.$/);
  assert.match(linksOf([single(1), single(2), single(3), single(4)])[0].text, /and 2 more belong to one wallet/);
});

test('a payment is paid out of ONE cluster when one can pay, even if a bigger pile lies elsewhere', () => {
  const utxos = [coin(base(1), 4_000_000), coin(base(2), 3_000_000), coin(single(1), 50_000_000), coin(single(2), 6_000_000)];
  const picked = chooseCoins({ utxos, tryBuild: needs(6_500_000) });
  assert.equal(picked.merged, false);
  assert.deepEqual(picked.links, []);
  assert.equal(new Set(picked.coins.map((u) => clusterOf(u.address).key)).size, 1);
  assert.deepEqual(picked.coins.map((u) => u.address), [single(1)], 'the fewest coins of the clusters that can pay');
  // Two coins of the ordinary account pay 7: still one cluster, nothing new shown.
  const two = chooseCoins({ utxos: utxos.slice(0, 2), tryBuild: needs(6_500_000) });
  assert.equal(two.coins.length, 2);
  assert.equal(two.merged, false);
});

test('when no one cluster can pay, it merges — as few clusters as it takes — and says what that shows', () => {
  const utxos = [coin(base(1), 4_000_000), coin(single(1), 5_000_000), coin(single(2), 1_000_000)];
  const picked = chooseCoins({ utxos, tryBuild: needs(8_000_000) });
  assert.equal(picked.merged, true);
  assert.equal(picked.links.length, 1);
  assert.equal(picked.links[0].clusters, 2);
  assert.deepEqual(picked.coins.map((u) => u.address).sort(), [base(1), single(1)].sort(), 'the third address is left out of it');
  assert.equal(chooseCoins({ utxos, tryBuild: needs(80_000_000) }), null, 'not enough anywhere');
});

test('frozen coins are never chosen; a hand-picked set is used exactly, or not at all', () => {
  const big = coin(single(1), 50_000_000);
  const utxos = [coin(base(1), 4_000_000), big];
  const picked = chooseCoins({ utxos, frozen: [refOf(big)], tryBuild: needs(3_000_000) });
  assert.deepEqual(picked.coins, [utxos[0]]);
  assert.equal(chooseCoins({ utxos, frozen: [refOf(big)], tryBuild: needs(10_000_000) }), null, 'the frozen coin is not touched to make up the rest');
  const manual = chooseCoins({ utxos, manual: [refOf(big)], frozen: [], tryBuild: needs(3_000_000) });
  assert.deepEqual(manual.coins, [big]);
  assert.equal(chooseCoins({ utxos, manual: [refOf(utxos[0])], tryBuild: needs(10_000_000) }), null, 'the chosen coins do not cover it: nothing is added behind the person\'s back');
  assert.equal(chooseCoins({ utxos, manual: ['00'.repeat(32) + '#0'], tryBuild: needs(1) }), null, 'a coin that is not there');
});

test('a coin that carries a token nobody asked for is passed over while plain coins can pay; a wanted token\'s coin goes first', () => {
  const unit = 'ab'.repeat(28) + '44';
  const other = 'cd'.repeat(28) + '45';
  const withOther = coin(base(1), 9_000_000, { [other]: 5n });
  const plain = coin(base(2), 3_000_000);
  const withWanted = coin(base(3), 2_000_000, { [unit]: 10n });
  const a = chooseCoins({ utxos: [withOther, plain, withWanted], tryBuild: needs(2_500_000) });
  assert.deepEqual(a.coins, [plain]);
  const b = chooseCoins({ utxos: [withOther, plain, withWanted], units: [unit], tryBuild: needs(2_500_000, unit) });
  assert.deepEqual(b.coins.map(refOf), [refOf(withWanted), refOf(plain)]);
});

test('the coin list for the screen: labels, the frozen mark, and whether a coin sits at a private address', () => {
  const a = coin(base(1), 4_000_000);
  const b = coin(single(1), 9_000_000, { ['ab'.repeat(28)]: 3n });
  const rows = coinRows([a, b], { labels: { [refOf(b)]: 'from Ben' }, addressLabels: { [a.address]: 'salary' }, frozen: [refOf(b)] });
  assert.deepEqual(rows.map((r) => [r.ref, r.lovelace, r.label, r.addressLabel, r.frozen, r.private]), [
    [refOf(b), '9000000', 'from Ben', null, true, true],
    [refOf(a), '4000000', null, 'salary', false, false],
  ]);
  assert.deepEqual(rows[0].tokens, [{ unit: 'ab'.repeat(28), quantity: '3' }]);
});
