// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Copying: only public things, and off the clipboard again after a minute if
// they are still what is there.

import assert from 'node:assert/strict';
import test from 'node:test';

import { CLEAR_AFTER_MS, copyThenClear } from '../lib/clipboard.js';
import { OWN_PHRASE } from './harness.mjs';

function clipboardOf({ readable = true } = {}) {
  const c = { text: 'something from before', writes: [], async writeText(t) { c.text = t; c.writes.push(t); } };
  if (readable === true) c.readText = async () => c.text;
  if (readable === 'refuses') c.readText = async () => { throw new Error('document is not focused'); };
  return c;
}

function timers() {
  const queue = [];
  return { queue, setTimer: (fn, ms) => { queue.push({ fn, ms }); return queue.length; }, clearTimer: (id) => { queue[id - 1].cleared = true; } };
}

const ADDRESS = 'addr_test1vz8gar5w36w3rk8garuw36w3rk8garuw36w3rk8garucq6l4x7';

test('an address is copied, and taken off the clipboard after a minute if it is still there', async () => {
  const clipboard = clipboardOf();
  const t = timers();
  const copied = await copyThenClear(ADDRESS, { clipboard, ...t });
  assert.equal(clipboard.text, ADDRESS);
  assert.equal(CLEAR_AFTER_MS, 60_000);
  assert.equal(t.queue[0].ms, 60_000);
  await t.queue[0].fn();
  assert.deepEqual(await copied.clear, { cleared: true });
  assert.equal(clipboard.text, '');
});

test('if the person copied something else meanwhile, that is left alone', async () => {
  const clipboard = clipboardOf();
  const t = timers();
  const copied = await copyThenClear(ADDRESS, { clipboard, ...t });
  clipboard.text = 'a shopping list';
  await t.queue[0].fn();
  assert.deepEqual(await copied.clear, { cleared: false, reason: 'changed' });
  assert.equal(clipboard.text, 'a shopping list');
});

test('where the browser will not let the page read the clipboard back, nothing is cleared, and that is said', async () => {
  for (const [readable, reason] of [['refuses', 'refused'], [false, 'cannot-read']]) {
    const clipboard = clipboardOf({ readable });
    const t = timers();
    const copied = await copyThenClear(ADDRESS, { clipboard, ...t });
    await t.queue[0].fn();
    assert.deepEqual(await copied.clear, { cleared: false, reason });
    assert.equal(clipboard.text, ADDRESS);
  }
  const clipboard = clipboardOf();
  const t = timers();
  const copied = await copyThenClear(ADDRESS, { clipboard, ...t });
  copied.cancel();
  assert.deepEqual(await copied.clear, { cleared: false, reason: 'cancelled' });
  assert.equal(t.queue[0].cleared, true);
});

test('a recovery phrase or a private key is never put on the clipboard, whoever asks', async () => {
  const clipboard = clipboardOf();
  for (const secret of [OWN_PHRASE, OWN_PHRASE.split(' ').slice(0, 12).join('\n'), `  ${OWN_PHRASE.toUpperCase()} `, 'root_xsk1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', 'here it is: acct_xsk1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', 'ed25519_sk1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq']) {
    await assert.rejects(copyThenClear(secret, { clipboard, ...timers() }), /never put on the clipboard/);
  }
  assert.deepEqual(clipboard.writes, []);
  await assert.rejects(copyThenClear('', { clipboard }), /nothing to copy/);
  await assert.rejects(copyThenClear(ADDRESS, { clipboard: {} }), /cannot copy/);
  // Public keys are public.
  await copyThenClear('acct_xvk1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq', { clipboard, ...timers() });
});
