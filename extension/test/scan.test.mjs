// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Looking for addresses on the network while naming as few of them as can
// settle the question.

import assert from 'node:assert/strict';
import test from 'node:test';

import { GAP, gapScan } from '../lib/scan.js';

function chain(usedIndexes) {
  const used = new Set(usedIndexes.map((i) => `a${i}`));
  const asked = [];
  return {
    asked,
    addressAt: async (i) => `a${i}`,
    isUsed: async (list) => {
      asked.push(...list);
      return list.filter((a) => used.has(a));
    },
  };
}

test('an unused chain: the first twenty are asked about, and not one more', async () => {
  const c = chain([]);
  assert.deepEqual(await gapScan(c), { used: [], next: 0, asked: GAP });
  assert.deepEqual(c.asked, Array.from({ length: 20 }, (_, i) => `a${i}`));
});

test('no address further along than (the last used one + the gap) is ever named to the network', async () => {
  for (const used of [[0], [3, 7], [19], [0, 19, 38, 57], [5, 6, 7, 30], [25]]) {
    const c = chain(used);
    const found = await gapScan(c);
    // Only what lies within reach of what was found before it can be found: 25 alone is past the first gap.
    const reachable = [];
    let last = -1;
    for (const i of used) if (i <= last + GAP) { reachable.push(i); last = i; }
    assert.deepEqual(found.used, reachable, String(used));
    assert.equal(found.next, (reachable.at(-1) ?? -1) + 1);
    const furthest = Math.max(...c.asked.map((a) => Number(a.slice(1))));
    assert.equal(furthest, (reachable.at(-1) ?? -1) + GAP, `asked up to a${furthest}`);
    assert.equal(new Set(c.asked).size, c.asked.length, 'and no address is asked about twice');
    assert.equal(found.asked, c.asked.length);
  }
});

test('the gap can be chosen; the scan has an end even if every address answers "used"', async () => {
  const c = chain([0, 1, 2]);
  assert.deepEqual((await gapScan({ ...c, gap: 5 })).asked, 8);
  const all = { addressAt: async (i) => `a${i}`, isUsed: async (list) => list };
  const found = await gapScan({ ...all, gap: 5, max: 50 });
  assert.equal(found.used.length, 50);
  await assert.rejects(gapScan({ ...c, gap: 0 }), RangeError);
});
