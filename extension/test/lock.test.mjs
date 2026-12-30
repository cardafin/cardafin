// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The lock: what a locked wallet knows (nothing), where the key waits while
// it is unlocked, and everything that locks it.

import assert from 'node:assert/strict';
import test from 'node:test';

import { OWN_PHRASE, PASSWORD, SITE, harness } from './harness.mjs';
import { ACCOUNTS } from './vectors.mjs';

const XPUB = ACCOUNTS[0].accountPublicKeyHex;

test('on disk, a wallet with a password says only that it exists: no name, no public key, no address, no site', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE, name: 'Rainy day' });
  await h.approve('enable');
  const disk = await h.raw();
  assert.deepEqual(Object.keys(disk).sort(), ['box', 'network', 'settings', 'v', 'vault']);
  const text = JSON.stringify(await h.storage.get(null));
  for (const leaked of ['Rainy day', XPUB, XPUB.slice(0, 64), ACCOUNTS[0].networks[0].rewardHex.slice(2), 'dapp.example']) assert.ok(!text.includes(leaked), leaked);
  // The wallet itself, unlocked, reads all of it.
  const s = await h.ui('state');
  assert.deepEqual([s.wallets[0].name, s.sites[0].origin], ['Rainy day', SITE]);
});

test('locked, the wallet knows nothing: its own pages get no wallets, and a site learns only that it must ask', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE, name: 'Rainy day' });
  await h.approve('enable');
  await h.ui('lock');
  const s = await h.ui('state');
  assert.deepEqual([s.status, s.wallets, s.sites, s.activity, s.activeWalletId], ['locked', [], [], [], null]);
  assert.equal(await h.page('isEnabled'), false);
  for (const method of ['getBalance', 'getRewardAddresses', 'getUsedAddresses', 'getNetworkId', 'signTx', 'signData', 'getPubDRepKey']) {
    await assert.rejects(h.page(method), { code: -3, info: 'the wallet is locked; call enable() to ask the person to unlock it' }, method);
  }
  // A site that was never let in is told exactly the same: whether it is connected is part of what is locked.
  await assert.rejects(h.from('https://stranger.example')('getBalance'), { code: -3, info: 'the wallet is locked; call enable() to ask the person to unlock it' });
  for (const method of ['coins', 'contacts', 'history', 'exportBackup', 'quoteSend', 'receiveAddress', 'providerInfo']) await assert.rejects(h.ui(method, {}), { code: 'LOCKED' }, method);
});

test('enable() on a locked wallet: the wallet\'s own unlock window first; then a site already let in carries on, and a new one asks to connect', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE, name: 'Rainy day' });
  await h.approve('enable');
  await h.ui('lock');

  const known = await h.asking('enable');
  assert.equal(known.request.kind, 'unlock');
  assert.equal(known.request.locked, true);
  assert.equal(known.request.view, undefined, 'nothing to read, and nothing of the wallet, while it is locked');
  await h.ui('unlock', { password: PASSWORD });
  const shown = await h.ui('approval', { id: known.id });
  assert.equal(shown.view.title, 'Unlock your wallet');
  assert.doesNotMatch(shown.view.lead, /is connected/, 'the window cannot say whether the site is connected: it was locked when it was asked');
  await h.ui('answer', { id: known.id, approve: true });
  assert.equal(await known.answer, true);
  assert.equal(h.opened.length, 2, 'the first connection, and the unlock: no second connect window');

  await h.ui('lock');
  const stranger = h.from('https://stranger.example')('enable');
  stranger.catch(() => {});
  const first = await h.nextWindow();
  assert.equal((await h.ui('approval', { id: first.id })).kind, 'unlock');
  await h.ui('unlock', { password: PASSWORD });
  await h.ui('answer', { id: first.id, approve: true });
  const second = await h.nextWindow();
  const connect = await h.ui('approval', { id: second.id });
  assert.equal(connect.kind, 'connect');
  assert.equal(connect.view.site.firstTime, true);
  await h.ui('answer', { id: second.id, approve: false });
  await assert.rejects(stranger, { code: -3 });
});

test('while unlocked the key waits in the session store (memory only) by default; chosen so, in the worker\'s memory alone — and then a stopped worker is a locked wallet', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE });
  assert.match((await h.session.get('session')).session.key, /^[0-9a-f]{64}$/);
  h.restart();
  assert.equal((await h.ui('state')).status, 'unlocked', 'the worker was put to sleep and woken: still unlocked');

  const s = await h.ui('setSettings', { keepKey: 'memory' });
  assert.equal(s.settings.keepKey, 'memory');
  assert.deepEqual(await h.session.get('session'), {}, 'the key is no longer in the session store');
  assert.equal((await h.ui('state')).status, 'unlocked');
  assert.equal((await h.ui('state')).wallets.length, 1);
  h.restart();
  const after = await h.ui('state');
  assert.deepEqual([after.status, after.wallets], ['locked', []], 'the key went with the worker');
  await h.ui('unlock', { password: PASSWORD });
  assert.deepEqual(await h.session.get('session'), {});
  assert.equal((await h.ui('state')).wallets.length, 1);
  await assert.rejects(h.ui('setSettings', { keepKey: 'disk' }), { code: 'INVALID' });
  await h.ui('setSettings', { keepKey: 'session' });
  assert.match((await h.session.get('session')).session.key, /^[0-9a-f]{64}$/);
});

test('what locks it: the timer, "lock now", the browser starting, the computer\'s screen locking (unless that is turned off)', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE });
  await h.ui('setSettings', { autoLockMinutes: 5 });
  h.advance(5 * 60_000 + 1);
  assert.equal((await h.ui('state')).status, 'locked');
  assert.deepEqual(await h.session.get('session'), {});

  await h.ui('unlock', { password: PASSWORD });
  await h.service.lockNow();
  assert.equal((await h.ui('state')).status, 'locked');

  await h.ui('unlock', { password: PASSWORD });
  await h.service.systemState('idle');
  await h.service.systemState('active');
  assert.equal((await h.ui('state')).status, 'unlocked', 'idle and active change nothing: the timer looks after those');
  await h.service.systemState('locked');
  assert.equal((await h.ui('state')).status, 'locked');

  await h.ui('unlock', { password: PASSWORD });
  await h.ui('setSettings', { lockOnSystemLock: false });
  await h.service.systemState('locked');
  assert.equal((await h.ui('state')).status, 'unlocked');
  await assert.rejects(h.ui('setSettings', { lockOnSystemLock: 'yes' }), { code: 'INVALID' });
});

test('a browser that does not say when the screen locks: the wallet says so, and the timer still locks it', async () => {
  // Chromium reports the screen locking; Safari has no such event; Firefox has the event and does not promise it (background.js).
  assert.equal((await (await harness()).ui('state')).screenLock, 'yes');
  assert.equal((await (await harness({ screenLock: 'unsure' })).ui('state')).screenLock, 'unsure');
  assert.equal((await (await harness({ screenLock: 'sometimes' })).ui('state')).screenLock, 'no', 'anything unknown is the careful answer');
  const h = await harness({ screenLock: 'no' });
  await h.ui('importWallet', { text: OWN_PHRASE });
  assert.equal((await h.ui('state')).screenLock, 'no', 'what Settings shows in place of the switch');
  await h.ui('setSettings', { autoLockMinutes: 5 });
  h.advance(5 * 60_000 + 1);
  assert.equal((await h.ui('state')).status, 'locked', 'the timer does not depend on the browser saying anything');
  assert.equal((await h.ui('state')).screenLock, 'no', 'said locked or not: it is about the browser, not the person');
});

test('locking drops what was waiting for an answer and what was half made; nothing decrypted is kept', async () => {
  const h = await (await harness()).withWallet('alice', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const waiting = h.page('signData', reward, '00');
  waiting.catch(() => {});
  await h.nextWindow();
  await h.service.lockNow();
  await assert.rejects(waiting, { code: 3 });
  assert.deepEqual(h.service.approvals.pending(), []);
  assert.deepEqual((await h.ui('state')).wallets, []);
});

test('the form that sets a password can ask how strong one is, locked or not; nothing of it is kept', async () => {
  const h = await harness();
  assert.deepEqual(await h.ui('passwordStrength', { password: 'short' }), { score: 0, words: 'At least 8 characters.' });
  assert.ok((await h.ui('passwordStrength', { password: 'violet-otter-93-lamp-sings' })).score >= 3);
  await h.ui('lock');
  assert.equal((await h.ui('passwordStrength', { password: 'aaaaaaaa' })).score, 1);
  assert.ok(!JSON.stringify(await h.storage.get(null)).includes('violet-otter') && !JSON.stringify(await h.session.get(null)).includes('violet-otter'));
});
