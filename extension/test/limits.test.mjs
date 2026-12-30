// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The ends that were missing: how many requests may wait, how often a site
// may ask, how long a transaction or a message may be, how many wrong
// passwords before the next try has to wait, and what becomes of a waiting
// request when its site is disconnected.

import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_WAITING, MAX_WAITING_PER_ORIGIN, TooMany, createApprovals } from '../lib/approvals.js';
import { ASK_COOL_DOWN_MS, ASK_LIMIT, ASK_WINDOW_MS, FREE_TRIES, MAX_SIGN_DATA_BYTES, MAX_TX_BYTES, TRY_DELAY_MAX_MS, TRY_DELAY_MS, tryDelayMs } from '../lib/service.js';
import { PASSWORD, SITE, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';

const tick = () => new Promise((r) => setImmediate(r));

// --- the queue ----------------------------------------------------------------------------------

test('the numbers: 3 waiting from one site, 10 in all; 10 requests a minute, then a minute refused', () => {
  assert.deepEqual([MAX_WAITING_PER_ORIGIN, MAX_WAITING, ASK_LIMIT, ASK_WINDOW_MS, ASK_COOL_DOWN_MS], [3, 10, 10, 60_000, 60_000]);
  assert.deepEqual([MAX_TX_BYTES, MAX_SIGN_DATA_BYTES], [64 * 1024, 16 * 1024]);
});

test('the queue: a fourth request from one site is refused at once, with no window; so is an eleventh in all', async () => {
  const opened = [];
  const approvals = createApprovals({ openWindow: async (id) => { opened.push(id); return opened.length; } });
  const waiting = [];
  const ask = (origin) => {
    const p = approvals.request({ kind: 'signData', origin }, async () => 'ok');
    p.catch(() => {});
    return p;
  };
  for (let i = 0; i < MAX_WAITING_PER_ORIGIN; i += 1) waiting.push(ask('https://a.example'));
  await assert.rejects(ask('https://a.example'), TooMany);
  assert.equal(approvals.pending().length, 3);
  assert.equal(approvals.room('https://a.example'), false);
  assert.equal(approvals.room('https://b.example'), true);
  // Other sites still get in, up to ten in all.
  for (const site of ['b', 'c']) for (let i = 0; i < 3; i += 1) waiting.push(ask(`https://${site}.example`));
  waiting.push(ask('https://d.example'));
  assert.equal(approvals.pending().length, MAX_WAITING);
  await assert.rejects(ask('https://e.example'), TooMany);
  await tick();
  assert.equal(opened.length, 1, 'one window at a time, and none for what was refused');
  // An answer makes room again.
  await approvals.resolve(approvals.pending()[0].id, { approve: false });
  assert.equal(approvals.room('https://a.example'), true);
  await assert.rejects(waiting[0], { declined: true });
  // Everything one site has waiting can be dropped at once.
  approvals.rejectOrigin('https://b.example');
  assert.deepEqual(approvals.pending().filter((r) => r.origin === 'https://b.example'), []);
});

test('a site with three requests waiting gets a CIP-30 refusal for the fourth, before anything is looked up', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const first = await h.asking('signData', reward, '00');
  const others = [h.page('signData', reward, '01'), h.page('signData', reward, '02')];
  for (const p of others) p.catch(() => {});
  while (h.service.approvals.pending().length < 3) await tick();
  assert.equal(h.service.approvals.pending().length, 3);
  const calls = h.provider.calls.length;
  await assert.rejects(h.page('signData', reward, '03'), { code: -3, info: 'too many requests are already waiting for an answer in the wallet' });
  await assert.rejects(h.page('signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] }).hex), { code: -3 });
  assert.equal(h.provider.calls.length, calls, 'the network was not asked anything for the refused ones');
  assert.equal(h.opened.length, 2, 'connect, and the first of the three: no window for the rest yet');
  // Another site is not held up by this one's queue.
  const other = h.from('https://other.example')('enable');
  other.catch(() => {});
  for (let i = 0; i < 200 && h.service.approvals.pending().length < 4; i += 1) await tick();
  assert.equal(h.service.approvals.pending().length, 4);
  await h.ui('answer', { id: first.id, approve: false });
  await assert.rejects(first.answer, { code: 3 });
});

test('a site that asks more than ten times in a minute is refused for a minute, its waiting requests are dropped, and a restarted worker still refuses it', async () => {
  const h = await (await harness({ askLimit: ASK_LIMIT })).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  // The connect above was the first. Nine more, each answered "no".
  for (let i = 0; i < ASK_LIMIT - 1; i += 1) {
    const a = await h.asking('signData', reward, '00');
    await h.ui('answer', { id: a.id, approve: false });
    await assert.rejects(a.answer, { code: 3 });
  }
  const windows = h.opened.length;
  assert.equal(windows, ASK_LIMIT);
  await assert.rejects(h.page('signData', reward, '00'), { code: -3, info: 'this site asked the wallet too many times; it is refused for a minute' });
  await assert.rejects(h.page('signTx', tx({ outputs: [], requiredSigners: [reward.slice(2)] }).hex), { code: -3 }, 'refused while it cools down');
  assert.equal(h.opened.length, windows, 'no window');
  assert.equal(await h.page('getNetworkId'), 0, 'what needs no window still answers');
  // The record is in the session store, so a worker that was stopped and started again knows it.
  assert.ok((await h.session.get('asks')).asks[SITE].until > h.now());
  h.restart();
  h.advance(ASK_COOL_DOWN_MS - 1);
  await assert.rejects(h.page('signData', reward, '00'), { code: -3, info: 'this site asked the wallet too many times; it is refused for a minute' });
  // Another site was never held up.
  const other = h.from('https://other.example')('enable');
  other.catch(() => {});
  const w = await h.nextWindow();
  await h.ui('answer', { id: w.id, approve: false });
  // And after the minute the first site may ask again.
  h.advance(2);
  const again = await h.asking('signData', reward, '00');
  await h.ui('answer', { id: again.id, approve: true });
  assert.ok((await again.answer).signature);
});

test('a flood made all at once: three wait, the rest are refused, and nothing more opens', async () => {
  const h = await (await harness({ askLimit: ASK_LIMIT })).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const results = await Promise.allSettled(Array.from({ length: 50 }, () => {
    const p = h.page('signData', reward, '00');
    return Promise.race([p.then(() => 'signed', (e) => e.code), tick().then(tick).then(tick).then(() => 'waiting')]);
  }));
  const said = results.map((r) => r.value);
  assert.equal(said.filter((x) => x === 'signed').length, 0);
  assert.ok(said.filter((x) => x === -3).length >= 47, 'all but (at most) three were refused');
  assert.ok(h.service.approvals.pending().length <= MAX_WAITING_PER_ORIGIN);
  assert.ok(h.opened.length <= 2, 'the connect window, and at most one more');
});

// --- disconnecting ------------------------------------------------------------------------------

test('disconnecting a site drops what it had waiting', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, '00');
  const b = h.page('signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] }).hex);
  b.catch(() => {});
  while (h.service.approvals.pending().length < 2) await tick();
  // A third is still being worked out (its coins looked up) when the site is disconnected: it never gets as far as the queue.
  const c = h.page('signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 2_000_000n } }], requiredSigners: [reward.slice(2)] }).hex);
  c.catch(() => {});
  await h.ui('disconnectSite', { origin: SITE });
  await assert.rejects(a.answer, { code: 3 });
  await assert.rejects(b, { code: 2 });
  // (Refused as not connected if it was still being worked out; as declined if it had just joined the queue.)
  await assert.rejects(c, (e) => e.code === -3 || e.code === 2);
  assert.deepEqual(h.service.approvals.pending(), []);
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'NOT_FOUND' });
  assert.ok(h.closed.includes(a.windowId), 'its window is closed');
});

test('the permission is checked again at the moment of approval: a grant taken away while the window was open signs nothing', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  for (const [method, ...args] of [['signData', reward, '00'], ['signTx', tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] }).hex]]) {
    if (!(await h.page('isEnabled'))) await h.approve('enable');
    const a = await h.asking(method, ...args);
    // The grant goes without the queue being told (as if storage were changed under it).
    const stored = await h.stored();
    delete stored.sites[SITE];
    await h.storage.set({ wallet: stored });
    await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'REFUSED', message: 'this site is no longer connected to the wallet' });
    await assert.rejects(a.answer, { code: -3 }, method);
  }
  // The same for a grant that is for another network than the one in use now.
  await h.approve('enable');
  const a = await h.asking('signData', reward, '00');
  const stored = await h.stored();
  stored.sites[SITE].wallets.erin.networks = ['preprod'];
  await h.storage.set({ wallet: stored });
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'REFUSED' });
  await assert.rejects(a.answer, { code: -3 });
});

// --- sizes --------------------------------------------------------------------------------------

test('a transaction or a message that is too long is refused before any window, and before the network is asked', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const windows = h.opened.length;
  const calls = h.provider.calls.length;
  await assert.rejects(h.page('signData', reward, '00'.repeat(MAX_SIGN_DATA_BYTES + 1)), { code: -1, info: 'the payload is too long: this wallet signs messages of up to 16384 bytes' });
  await assert.rejects(h.page('signTx', '00'.repeat(MAX_TX_BYTES + 1)), { code: -1, info: 'the transaction is too long: this wallet signs transactions of up to 65536 bytes' });
  await assert.rejects(h.page('submitTx', '00'.repeat(MAX_TX_BYTES + 1)), { code: 1 });
  await assert.rejects(h.page('signData', 'a'.repeat(300), '00'), { code: -1 });
  await assert.rejects(h.page('getUtxos', '00'.repeat(MAX_TX_BYTES + 1)), { code: -1, info: 'an argument is too long' });
  await assert.rejects(h.service.page(SITE, 'getBalance', Array.from({ length: 9 }, () => 1)), { code: -1 });
  assert.equal(h.opened.length, windows, 'no window');
  assert.equal(h.provider.calls.length, calls, 'nothing asked of the network');
  assert.deepEqual(h.provider.submitted, []);
  // At the limit it is still looked at: a message of exactly 16 KB gets its window.
  const a = await h.asking('signData', reward, '41'.repeat(MAX_SIGN_DATA_BYTES));
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 3 });
});

// --- wrong passwords ----------------------------------------------------------------------------

test('the delay: nothing for the first three wrong passwords, then 5 s doubling to 15 minutes', () => {
  assert.deepEqual([FREE_TRIES, TRY_DELAY_MS, TRY_DELAY_MAX_MS], [3, 5_000, 900_000]);
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 10, 11, 12, 500].map(tryDelayMs), [0, 0, 0, 5_000, 10_000, 20_000, 40_000, 640_000, 900_000, 900_000, 900_000]);
});

test('wrong passwords: the third makes the next try wait, longer each time; the wait outlives a restart; the right password clears it', async () => {
  const h = await (await harness()).withWallet('erin');
  await h.ui('lock');
  const wrong = () => h.ui('unlock', { password: 'not the password' });
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right.' });
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right.' });
  assert.equal((await h.ui('state')).unlockNotBefore, null);
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right. Wait 5 seconds before the next try.' });
  assert.deepEqual((await h.stored()).tries, { failed: 3, notBefore: h.now() + 5_000 }, 'kept in storage');
  assert.equal((await h.ui('state')).unlockNotBefore, h.now() + 5_000);

  // Even the right password is not looked at while waiting, and waiting is not a try.
  await assert.rejects(h.ui('unlock', { password: PASSWORD }), { code: 'TOO_MANY_TRIES', message: 'Too many wrong passwords. Try again in 5 seconds.' });
  h.advance(4_999);
  await assert.rejects(h.ui('unlock', { password: PASSWORD }), { code: 'TOO_MANY_TRIES', message: 'Too many wrong passwords. Try again in 1 second.' });
  assert.equal((await h.stored()).tries.failed, 3);
  assert.equal((await h.ui('state')).status, 'locked');

  // The worker stops and starts again: the count and the time are still there.
  h.restart();
  await assert.rejects(h.ui('unlock', { password: PASSWORD }), { code: 'TOO_MANY_TRIES' });
  h.advance(1);
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right. Wait 10 seconds before the next try.' });
  h.advance(10_000);
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right. Wait 20 seconds before the next try.' });
  await assert.rejects(wrong(), { code: 'TOO_MANY_TRIES' });
  h.advance(20_000);

  // An empty password is not a try.
  await assert.rejects(h.ui('unlock', { password: '' }), { code: 'BAD_PASSWORD', message: 'Enter your password.' });
  assert.equal((await h.stored()).tries.failed, 5);

  const s = await h.ui('unlock', { password: PASSWORD });
  assert.deepEqual([s.status, s.unlockNotBefore], ['unlocked', null]);
  assert.equal((await h.stored()).tries, undefined, 'the right password clears the count');
  await h.ui('lock');
  await assert.rejects(wrong(), { code: 'BAD_PASSWORD', message: 'That password is not right.' });
});

test('wrong passwords tried side by side are counted one by one; showing the words and changing the password count too', async () => {
  const h = await (await harness()).withWallet('erin');
  await h.ui('lock');
  const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => h.ui('unlock', { password: `guess number ${i}` })));
  const codes = results.map((r) => r.reason?.code);
  assert.deepEqual(codes.filter((c) => c === 'BAD_PASSWORD').length, 3, 'three were looked at');
  assert.deepEqual(codes.filter((c) => c === 'TOO_MANY_TRIES').length, 5, 'the rest were not');
  assert.equal((await h.stored()).tries.failed, 3);
  h.advance(5_000);
  await h.ui('unlock', { password: PASSWORD });

  // Unlocked, the password is still asked for the words and for changing it: the same count.
  for (let i = 0; i < 2; i += 1) await assert.rejects(h.ui('revealWords', { walletId: 'erin', password: 'not the password' }), { code: 'BAD_PASSWORD' });
  await assert.rejects(h.ui('changePassword', { oldPassword: 'not the password', password: 'a new long password' }), { code: 'BAD_PASSWORD', message: 'That password is not right. Wait 5 seconds before the next try.' });
  await assert.rejects(h.ui('revealWords', { walletId: 'erin', password: PASSWORD }), { code: 'TOO_MANY_TRIES' });
  await assert.rejects(h.ui('changePassword', { oldPassword: PASSWORD, password: 'a new long password' }), { code: 'TOO_MANY_TRIES' });
  h.advance(5_000);
  assert.equal((await h.ui('revealWords', { walletId: 'erin', password: PASSWORD })).words.length, 24);
  assert.equal((await h.stored()).tries, undefined);
});

test('the approval window says how long to wait, too', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  await h.ui('lock');
  const a = await h.asking('enable');
  assert.deepEqual([a.request.locked, a.request.unlockNotBefore], [true, null]);
  for (let i = 0; i < 3; i += 1) await assert.rejects(h.ui('unlock', { password: 'not the password' }), { code: 'BAD_PASSWORD' });
  assert.equal((await h.ui('approval', { id: a.id })).unlockNotBefore, h.now() + 5_000);
  await h.ui('answer', { id: a.id, approve: false });
});

// --- a yes that came too soon to have been read (docs/SECURITY-REVIEW.md: the approve button is live at first paint) ---

test('a yes counts only after the window has had the request for 600 ms: a click already on its way is not an answer', async () => {
  const h = await harness();
  await h.withWallet('alice');
  const a = await h.asking('enable');
  assert.equal(a.request.readyAfterMs, 600);
  // Straight away (a double click that began on the page): refused, and the request still waits.
  await assert.rejects(h.service.ui('answer', { id: a.id, approve: true }), (e) => e.code === 'TOO_SOON');
  h.advance(599);
  await assert.rejects(h.service.ui('answer', { id: a.id, approve: true }), (e) => e.code === 'TOO_SOON');
  // Asking for the view again does not restart the wait, nor shorten it.
  await h.ui('approval', { id: a.id });
  h.advance(1);
  await h.service.ui('answer', { id: a.id, approve: true });
  await a.answer;
});

test('a yes to a request the window never drew is refused; a no is taken at once', async () => {
  const h = await harness();
  await h.withWallet('alice');
  const call = h.page('enable');
  call.catch(() => {});
  const { id } = await h.nextWindow();
  h.advance(60_000);
  await assert.rejects(h.service.ui('answer', { id, approve: true }), (e) => e.code === 'TOO_SOON', 'nothing was shown, so nothing was agreed to');
  await h.service.ui('answer', { id, approve: false });
  await assert.rejects(call, (e) => e.code === -3);
});

test('after an unlock inside the window the yes button is new, and waits again', async () => {
  // The wallet locks while a request is waiting (the timer ran out, the screen locked): its window shows only the
  // site until the password is given there, and then the request is drawn afresh.
  const h = await (await harness()).withWallet('alice', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const call = h.page('signData', reward, '00');
  call.catch(() => {});
  const { id } = await h.nextWindow();
  await h.ui('lock');
  assert.equal((await h.ui('approval', { id })).locked, true);
  h.advance(60_000);
  await assert.rejects(h.service.ui('answer', { id, approve: true }), (e) => e.code === 'TOO_SOON' || e.code === 'LOCKED');
  await h.ui('unlock', { password: PASSWORD });
  assert.equal((await h.ui('approval', { id })).locked, false);
  await assert.rejects(h.service.ui('answer', { id, approve: true }), (e) => e.code === 'TOO_SOON', 'the unlock click is not the yes');
  h.advance(600);
  await h.service.ui('answer', { id, approve: true });
  assert.ok((await call).signature);
});
