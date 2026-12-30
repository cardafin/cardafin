// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The password through the service: setting it encrypts every key, locking
// hides everything and stops every signature, the lock comes back by itself,
// and what is on disk cannot be read or swapped.

import assert from 'node:assert/strict';
import test from 'node:test';

import { mnemonicToEntropy } from '../vendor/keys/bip39.js';
import { toHex } from '../vendor/keys/bytes.js';
import { OWN_PHRASE, PASSWORD, harness, phraseOf, plainStored } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';

test('setting a password encrypts every key already here; nothing readable is left in storage', async () => {
  // Keys in clear, as a version before the password rule stored them.
  const h = await harness({ stored: await plainStored(['alice', 'bob', 'judy'].map((id) => ({ text: phraseOf(id), id }))) });
  assert.ok(JSON.stringify(await h.stored()).includes('"plain"'));
  const s = await h.ui('setPassword', { password: PASSWORD });
  assert.deepEqual([s.status, s.hasPassword], ['unlocked', true]);
  const text = JSON.stringify(await h.stored());
  for (const id of ['alice', 'bob', 'judy']) assert.ok(!text.includes(toHex(await mnemonicToEntropy(phraseOf(id)))), `${id}'s entropy is not in storage`);
  assert.ok(!text.includes('"plain"') && !text.includes(PASSWORD));
  assert.ok(!JSON.stringify(await h.session.get(null)).includes(PASSWORD), 'the session holds key bytes, never the password');
  await assert.rejects(h.ui('setPassword', { password: 'another password' }), { code: 'INVALID' });
  await assert.rejects((await harness({ password: null })).ui('setPassword', { password: 'short' }), { code: 'INVALID' });
});

test('a wallet added after the password is encrypted from the start and is not test-only', async () => {
  const h = await harness();
  await h.ui('importWallet', { text: OWN_PHRASE });
  const [w] = (await h.stored()).wallets;
  assert.ok(w.secret.ct && !w.secret.plain);
  assert.equal(w.testOnly, undefined);
  assert.equal((await h.ui('state')).wallets[0].testOnly, false);
});

test('locked: the popup learns nothing, websites are refused, and only unlock, lock and answering are left', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const s = await h.ui('lock');
  assert.deepEqual([s.status, s.wallets, s.sites, s.activity, s.activeWalletId], ['locked', [], [], [], null]);
  for (const [method, params] of [['newPhrase'], ['importWallet', { text: OWN_PHRASE }], ['addTestWallets'], ['addAccount', { walletId: 'erin' }], ['removeWallet', { walletId: 'erin' }], ['renameWallet', { walletId: 'erin', name: 'x' }], ['accountKey', { walletId: 'erin', account: 0 }], ['setNetwork', { network: 'preprod' }], ['disconnectSite', { origin: 'https://dapp.example' }], ['changePassword', { oldPassword: PASSWORD, password: 'something else' }], ['revealWords', { walletId: 'erin', password: PASSWORD }]]) {
    await assert.rejects(h.ui(method, params), { code: 'LOCKED' }, method);
  }
  assert.equal(await h.page('isEnabled'), false);
  for (const method of ['getNetworkId', 'getRewardAddresses', 'getUsedAddresses', 'getBalance', 'getAccountPubs']) await assert.rejects(h.page(method), { code: -3 }, method);
  await assert.rejects(h.page('signData', 'e0' + '00'.repeat(28), '00'), { code: -3 });
});

test('unlock: a wrong password changes nothing; the right one brings everything back', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  await h.ui('lock');
  await assert.rejects(h.ui('unlock', { password: 'correct horse battery!' }), { code: 'BAD_PASSWORD', message: 'That password is not right.' });
  await assert.rejects(h.ui('unlock', {}), { code: 'BAD_PASSWORD' });
  assert.equal((await h.ui('state')).status, 'locked');
  const s = await h.ui('unlock', { password: PASSWORD });
  assert.deepEqual([s.status, s.wallets.length, s.activeWalletId], ['unlocked', 10, 'erin']);
  assert.equal(await h.page('isEnabled'), true);
});

test('it locks by itself after the time chosen; using the wallet starts the clock again', async () => {
  const h = await (await harness()).withWallet('erin');
  assert.equal(h.locks.at(-1), h.now() + 15 * 60e3);
  h.advance(14 * 60e3);
  assert.equal((await h.ui('state')).status, 'unlocked');
  h.advance(14 * 60e3);
  assert.equal((await h.ui('state')).status, 'unlocked', 'opening the popup counted as being there');
  h.advance(15 * 60e3 + 1);
  await h.service.alarm();
  assert.deepEqual(await h.session.get('session'), {}, 'the key bytes are gone');
  assert.equal((await h.ui('state')).status, 'locked');

  await h.ui('unlock', { password: PASSWORD });
  await h.ui('setSettings', { autoLockMinutes: 5 });
  h.advance(5 * 60e3 + 1);
  assert.equal((await h.ui('state')).status, 'locked');
  await h.ui('unlock', { password: PASSWORD });
  await h.ui('setSettings', { autoLockMinutes: 0 });
  assert.equal(h.locks.at(-1), null);
  h.advance(48 * 3600e3);
  assert.equal((await h.ui('state')).status, 'unlocked', '0: only when the browser closes (the session store is emptied then)');
});

test('change the password: the old one stops working, every wallet still signs', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  await assert.rejects(h.ui('changePassword', { oldPassword: 'wrong wrong wrong', password: 'a new long password' }), { code: 'BAD_PASSWORD' });
  await assert.rejects(h.ui('changePassword', { oldPassword: PASSWORD, password: 'short' }), { code: 'INVALID' });
  const before = (await h.stored()).vault.kdf.salt;
  await h.ui('changePassword', { oldPassword: PASSWORD, password: 'a new long password' });
  assert.notEqual((await h.stored()).vault.kdf.salt, before);
  await h.ui('lock');
  await assert.rejects(h.ui('unlock', { password: PASSWORD }), { code: 'BAD_PASSWORD' });
  await h.ui('unlock', { password: 'a new long password' });
  const [reward] = await h.page('getRewardAddresses');
  assert.ok((await h.approve('signData', reward, '00')).signature);
});

test('tampering with storage: a swapped or edited key record fails to open instead of signing with something else', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const stored = await h.stored();
  const erin = stored.wallets.find((w) => w.id === 'erin');
  erin.secret = stored.wallets.find((w) => w.id === 'alice').secret;
  await h.storage.set({ wallet: stored });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, '00');
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'INVALID' });
  await assert.rejects(a.answer, (e) => e.code === -1 || e.code === -2, 'the site gets an error, not a signature');
  await assert.rejects(h.ui('addAccount', { walletId: 'erin' }), { code: 'INVALID' });

  // Fewer rounds written into the vault: the password no longer opens it at all.
  stored.vault.kdf.iterations = 10;
  await h.storage.set({ wallet: stored });
  await h.ui('lock');
  await assert.rejects(h.ui('unlock', { password: PASSWORD }), { code: 'INVALID' });
});

test('an approval asked for while locked waits for the unlock, then goes through', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, Buffer.from('hello').toString('hex'));
  await h.ui('lock');
  const hidden = await h.ui('approval', { id: a.id });
  assert.deepEqual([hidden.locked, hidden.view, hidden.origin], [true, undefined, 'https://dapp.example']);
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'LOCKED' });
  await h.ui('unlock', { password: PASSWORD });
  assert.equal((await h.ui('approval', { id: a.id })).view.title, 'Sign a message');
  await h.ui('answer', { id: a.id, approve: true });
  assert.ok((await a.answer).signature);
});

test('enable on a connected but locked wallet opens an unlock window, and nothing else', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  await h.ui('lock');
  const a = await h.asking('enable');
  assert.deepEqual([a.request.kind, a.request.locked], ['unlock', true]);
  await h.ui('unlock', { password: PASSWORD });
  await h.ui('answer', { id: a.id, approve: true });
  assert.equal(await a.answer, true);
  await h.ui('lock');
  const b = await h.asking('enable');
  await h.ui('answer', { id: b.id, approve: false });
  await assert.rejects(b.answer, { code: -3 });
});

// --- a password comes before any wallet, on every network ------------------------------------------

const NEEDS = { code: 'PASSWORD_REQUIRED', message: 'Set a password first. A wallet\'s keys are kept only encrypted under it.' };
const KEY_HEX = '5a'.repeat(32);

/** Is anything of this secret readable in what the wallet keeps (storage and the session store)? */
async function nothingInClear(h, { phrase, hex = [] }) {
  const kept = JSON.stringify(await h.storage.get(null)) + JSON.stringify(await h.session.get(null));
  assert.ok(!kept.includes('"plain"'), 'no plain secret');
  for (const x of hex) assert.ok(!kept.toLowerCase().includes(x.toLowerCase()), 'no key bytes in clear');
  if (phrase) {
    const words = phrase.split(' ');
    assert.ok(!kept.includes(phrase), 'the phrase is not kept');
    assert.ok(!kept.toLowerCase().includes(toHex(await mnemonicToEntropy(phrase))), 'nor what it stands for');
    for (let i = 0; i + 1 < words.length; i += 1) assert.ok(!kept.includes(`${words[i]} ${words[i + 1]}`) && !kept.includes(`"${words[i]}","${words[i + 1]}"`), `words ${i + 1} and ${i + 2} are not kept side by side`);
  }
}

test('without a password no wallet is created or imported, on any network, and nothing is stored', async () => {
  for (const network of ['dev', 'local', 'preprod', 'preview', 'mainnet']) {
    const h = await harness({ password: null });
    if (network === 'mainnet') {
      await assert.rejects(h.ui('setNetwork', { network }), { code: 'MAINNET' });
      // Even with storage edited to say mainnet.
      await h.storage.set({ wallet: { v: 2, network: 'mainnet' } });
    } else {
      await h.ui('setNetwork', { network });
    }
    const s = await h.ui('state');
    assert.deepEqual([s.network, s.status, s.hasPassword, s.passwordRequired], [network, 'open', false, true]);
    await assert.rejects(h.ui('createWallet', { name: 'New', words: OWN_PHRASE.split(' ') }), NEEDS, network);
    await assert.rejects(h.ui('createWallet', { name: 'New', words: OWN_PHRASE.split(' '), password: '' }), NEEDS, network);
    for (const text of [OWN_PHRASE, phraseOf('alice'), KEY_HEX, 'not a key at all']) await assert.rejects(h.ui('importWallet', { text }), NEEDS, `${network}: ${text.slice(0, 12)}`);
    if (network !== 'mainnet') await assert.rejects(h.ui('addTestWallets'), NEEDS, network);
    // A password too short to be one is no password.
    await assert.rejects(h.ui('importWallet', { text: OWN_PHRASE, password: 'short' }), { code: 'INVALID' }, network);
    const stored = await h.stored();
    assert.deepEqual([stored?.wallets ?? [], stored?.vault ?? null], [[], null], `${network}: nothing was stored`);
    await nothingInClear(h, { phrase: OWN_PHRASE, hex: [KEY_HEX] });
    assert.deepEqual(await h.session.get('session'), {});
  }
});

test('with a password, nothing secret is in storage in clear: a new wallet, an imported phrase, an imported key', async () => {
  const h = await harness();
  const { words } = await h.ui('newPhrase');
  await h.ui('createWallet', { name: 'New', words });
  await h.ui('importWallet', { text: phraseOf('alice'), name: 'Phrase' });
  await h.ui('importWallet', { text: KEY_HEX, name: 'Key' });
  await h.ui('addAccount', { walletId: (await h.ui('state')).wallets[0].id });
  const stored = await h.stored();
  assert.equal(stored.wallets.length, 3);
  for (const w of stored.wallets) {
    assert.deepEqual(Object.keys(w.secret).sort(), ['ct', 'iv'], `${w.name}: encrypted, and nothing else`);
    assert.equal(w.testOnly, undefined);
  }
  await nothingInClear(h, { phrase: words.join(' '), hex: [KEY_HEX] });
  await nothingInClear(h, { phrase: phraseOf('alice') });
  assert.ok(!JSON.stringify(await h.storage.get(null)).includes(PASSWORD));
  // Locked, the session store holds nothing either.
  await h.ui('lock');
  assert.deepEqual(await h.session.get('session'), {});
  await nothingInClear(h, { phrase: words.join(' '), hex: [KEY_HEX] });
});

test('the first wallet may bring the password with it: both are stored in one write, encrypted', async () => {
  for (const [method, params] of [['createWallet', { name: 'First', words: OWN_PHRASE.split(' ') }], ['importWallet', { text: OWN_PHRASE, name: 'First' }], ['importWallet', { text: KEY_HEX }], ['addTestWallets', {}]]) {
    const h = await harness({ password: null });
    const writes = [];
    const set = h.storage.set.bind(h.storage);
    h.storage.set = async (items) => { writes.push(JSON.stringify(items)); return set(items); };
    const out = await h.ui(method, { ...params, password: PASSWORD });
    const s = out.state;
    assert.deepEqual([s.status, s.hasPassword, s.passwordRequired, s.needsPassword], ['unlocked', true, false, false], method);
    assert.ok(s.wallets.length >= 1 && s.wallets.every((w) => !w.needsPassword));
    for (const w of writes) assert.ok(!w.includes('"plain"') && !w.includes(PASSWORD) && !w.includes('00'.repeat(32)) && !w.toLowerCase().includes(KEY_HEX), `${method}: no write ever held the key in clear`);
    assert.ok((await h.stored()).wallets.every((w) => w.secret.ct && w.testOnly === undefined));
    // It is the password from then on.
    await h.ui('lock');
    await assert.rejects(h.ui('unlock', { password: 'some other password' }), { code: 'BAD_PASSWORD' });
    assert.equal((await h.ui('unlock', { password: PASSWORD })).status, 'unlocked');
    // Once there is a password, one sent along with a wallet changes nothing.
    await h.ui('importWallet', { text: '6b'.repeat(32), password: 'some other password' });
    await h.ui('lock');
    await assert.rejects(h.ui('unlock', { password: 'some other password' }), { code: 'BAD_PASSWORD' });
  }
});

test('a wallet left in clear by an earlier version: shown as needing a password, read but never signed with, and encrypted when one is set', async () => {
  const h = await harness({ stored: await plainStored([{ text: OWN_PHRASE, name: 'Old' }, { text: KEY_HEX, name: 'Old key' }], { connected: true }) });
  const s = await h.ui('state');
  assert.deepEqual([s.status, s.hasPassword, s.passwordRequired, s.needsPassword], ['open', false, true, true]);
  assert.deepEqual(s.wallets.map((w) => w.needsPassword), [true, true]);
  const old = s.wallets[0].id;

  // Reading goes on; signing does not, and no window opens for it.
  assert.equal(await h.page('isEnabled'), true);
  const [reward] = await h.page('getRewardAddresses');
  const pay = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [reward.slice(2)] }).hex;
  await assert.rejects(h.page('signData', reward, '00'), { code: 1, info: 'this wallet has no password yet: open the wallet and set one, then try again' });
  await assert.rejects(h.page('signTx', pay), { code: 1, info: 'this wallet has no password yet: open the wallet and set one, then try again' });
  assert.deepEqual(h.opened, [], 'no window');
  // Nothing else uses the key either, and no more wallets are added beside it.
  await assert.rejects(h.ui('addAccount', { walletId: old }), { code: 'PASSWORD_REQUIRED', message: 'This wallet\'s key was stored without a password. Set a password to keep using it.' });
  await assert.rejects(h.ui('revealWords', { walletId: old, password: PASSWORD }), { code: 'NEEDS_PASSWORD' });
  await assert.rejects(h.ui('importWallet', { text: phraseOf('bob') }), NEEDS);

  // Setting a password encrypts what was in clear and removes the clear copy.
  const after = await h.ui('setPassword', { password: PASSWORD });
  assert.deepEqual([after.status, after.needsPassword, after.wallets.map((w) => w.needsPassword)], ['unlocked', false, [false, false]]);
  await nothingInClear(h, { phrase: OWN_PHRASE, hex: [KEY_HEX] });
  assert.ok((await h.stored()).wallets.every((w) => w.secret.ct && w.testOnly === true), 'encrypted, and still marked: its key was on disk in clear once');
  const a = await h.asking('signData', reward, '00');
  await h.ui('answer', { id: a.id, approve: true });
  assert.ok((await a.answer).signature, 'and now it signs');
  assert.equal((await h.ui('revealWords', { walletId: old, password: PASSWORD })).words.join(' '), OWN_PHRASE);
});

test('a key in clear beside a password (edited storage): not signed with; unlocking encrypts it; a request already open is refused at approval', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, '00');
  const plain = (await plainStored([{ text: phraseOf('erin'), id: 'erin' }])).wallets[0];
  const stored = await h.stored();
  stored.wallets = stored.wallets.map((w) => (w.id === 'erin' ? { ...w, secret: plain.secret } : w));
  await h.storage.set({ wallet: stored });
  assert.equal((await h.ui('state')).needsPassword, true);
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), { code: 'PASSWORD_REQUIRED' });
  await assert.rejects(a.answer, { code: 1 });
  await assert.rejects(h.page('signData', reward, '00'), { code: 1 });
  await h.ui('lock');
  const s = await h.ui('unlock', { password: PASSWORD });
  assert.equal(s.needsPassword, false);
  await nothingInClear(h, { phrase: phraseOf('erin') });
  assert.equal((await h.stored()).wallets.find((w) => w.id === 'erin').testOnly, true);
});
