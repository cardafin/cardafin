// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { Declined, createApprovals } from '../lib/approvals.js';

function make() {
  const opened = [];
  const closed = [];
  let n = 0;
  const approvals = createApprovals({
    openWindow: async (id) => { opened.push(id); return opened.length; },
    closeWindow: async (w) => { closed.push(w); },
    newId: () => `r${(n += 1)}`,
  });
  return { approvals, opened, closed };
}
const tick = () => new Promise((r) => setImmediate(r));

test('approve: the callback gets the answer, its result resolves the request, the window closes', async () => {
  const { approvals, opened, closed } = make();
  const p = approvals.request({ kind: 'connect', origin: 'https://a.example' }, async (answer) => ({ got: answer }));
  await tick();
  assert.deepEqual(opened, ['r1']);
  assert.deepEqual(approvals.current('r1'), { id: 'r1', kind: 'connect', origin: 'https://a.example' });
  await approvals.resolve('r1', { approve: true, shareKeys: true });
  assert.deepEqual(await p, { got: { shareKeys: true } });
  assert.deepEqual(closed, [1]);
  assert.throws(() => approvals.current('r1'), { code: 'NOT_FOUND' });
});

test('reject is Declined; so is closing the window', async () => {
  const { approvals } = make();
  const a = approvals.request({ kind: 'signTx' }, async () => 'signed');
  await tick();
  await approvals.resolve('r1', { approve: false });
  await assert.rejects(a, Declined);
  const b = approvals.request({ kind: 'signTx' }, async () => 'signed');
  await tick();
  approvals.windowClosed(2);
  await assert.rejects(b, (e) => e.declined === true);
});

test('a locked wallet keeps the request open for another try; any other failure ends it', async () => {
  const { approvals } = make();
  let locked = true;
  const p = approvals.request({ kind: 'signData' }, async () => {
    if (locked) throw Object.assign(new Error('locked'), { code: 'LOCKED' });
    return 'ok';
  });
  await tick();
  await assert.rejects(approvals.resolve('r1', { approve: true }), { code: 'LOCKED' });
  assert.equal(approvals.pending().length, 1);
  locked = false;
  await approvals.resolve('r1', { approve: true });
  assert.equal(await p, 'ok');

  const q = approvals.request({ kind: 'signTx' }, async () => { throw Object.assign(new Error('no key'), { code: 1 }); });
  await tick();
  await assert.rejects(approvals.resolve('r2', { approve: true }), { code: 1 });
  await assert.rejects(q, { code: 1 });
  assert.equal(approvals.pending().length, 0);
});

test('a queue: one window at a time, the next opens when the first is settled', async () => {
  const { approvals, opened } = make();
  const a = approvals.request({ kind: 'connect' }, async () => 1);
  const b = approvals.request({ kind: 'signData' }, async () => 2);
  await tick();
  assert.deepEqual(opened, ['r1']);
  await approvals.resolve('r1', { approve: true });
  await tick();
  assert.deepEqual(opened, ['r1', 'r2']);
  await approvals.resolve('r2', { approve: true });
  assert.deepEqual([await a, await b], [1, 2]);
});

test('what is shown is a copy of what was asked, never the callback; rejectAll declines everything', async () => {
  const { approvals } = make();
  const fields = { kind: 'signTx', facts: { fee: '1' } };
  const p = approvals.request(fields, async () => 'x');
  await tick();
  fields.facts.fee = '999';
  const shown = approvals.current('r1');
  assert.equal(shown.facts.fee, '1');
  assert.equal(JSON.stringify(shown).includes('onApprove'), false);
  approvals.rejectAll('the network changed');
  await assert.rejects(p, /the network changed/);
});

test('place: where a request stands among those waiting, for the window\'s "1 of 3"', async () => {
  const { approvals } = make();
  const a = approvals.request({ kind: 'signTx', origin: 'https://a.example' }, async () => 1);
  const b = approvals.request({ kind: 'signTx', origin: 'https://b.example' }, async () => 2);
  const c = approvals.request({ kind: 'signTx', origin: 'https://c.example' }, async () => 3);
  await tick();
  assert.deepEqual(approvals.place('r1'), { position: 1, total: 3 });
  assert.deepEqual(approvals.place('r3'), { position: 3, total: 3 });
  await approvals.resolve('r1', { approve: true });
  await tick();
  assert.deepEqual(approvals.place('r2'), { position: 1, total: 2 });
  assert.throws(() => approvals.place('r1'), /no longer waiting/);
  await approvals.resolve('r2', { approve: true });
  await approvals.resolve('r3', { approve: true });
  assert.deepEqual([await a, await b, await c], [1, 2, 3]);
});
