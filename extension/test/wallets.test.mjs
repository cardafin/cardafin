// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Wallets through the door the popup uses: create, import (every kind of
// secret), the ten test wallets, accounts, rename, remove, the account key.

import assert from 'node:assert/strict';
import test from 'node:test';

import { encode as encodeBech32 } from '../vendor/keys/bech32.js';
import { mnemonicToEntropy } from '../vendor/keys/bip39.js';
import { derivePath, HARDENED, masterKeyFromEntropy } from '../vendor/keys/bip32.js';
import { concat } from '../vendor/keys/bytes.js';
import { OWN_PHRASE, PASSWORD, harness, phraseOf, plainStored } from './harness.mjs';

const ABANDON_STAKE = 'stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg';

test('a new wallet starts with nothing: no wallets, Dev, no password', async () => {
  const h = await harness({ password: null });
  const s = await h.ui('state');
  assert.deepEqual([s.status, s.hasPassword, s.network, s.networkName, s.wallets.length, s.activeWalletId, s.version], ['open', false, 'dev', 'Dev', 0, null, '1.0.0']);
  assert.deepEqual([s.passwordRequired, s.needsPassword, s.unlockNotBefore], [true, false, null], 'a password comes before any wallet; nothing lies in clear');
  assert.equal(s.testWallets.length, 10);
});

test('create: 24 new words, shown before anything is stored; the wallet exists once they are given back', async () => {
  const h = await harness();
  const { words } = await h.ui('newPhrase');
  assert.equal(words.length, 24);
  assert.notDeepEqual((await h.ui('newPhrase')).words, words);
  assert.equal((await h.stored())?.wallets?.length ?? 0, 0, 'nothing stored yet');
  const { walletId, state } = await h.ui('createWallet', { name: '  Savings  ', words });
  const w = state.wallets[0];
  assert.deepEqual([w.id, w.name, w.kind, w.sourceLabel, w.accounts.length, w.activeAccount, w.hasWords, w.canAddAccount, w.testOnly], [walletId, 'Savings', 'hd', 'recovery phrase', 1, 0, true, true, false]);
  assert.equal(state.activeWalletId, walletId);
  assert.match(w.accounts[0].stakeAddress, /^stake_test1u/);
  assert.match(w.accounts[0].paymentAddress, /^addr_test1q/);
  // No name: "My wallet", then "My wallet 2".
  assert.equal((await h.ui('createWallet', { words: (await h.ui('newPhrase')).words })).state.wallets[1].name, 'My wallet');
  // Eleven words is never a phrase. (Twelve of the 24 pass the checksum by chance one time in 16, and would make a wallet.)
  await assert.rejects(h.ui('createWallet', { name: 'x', words: words.slice(0, 11) }), { code: 'INVALID' });
  await assert.rejects(h.ui('createWallet', { name: 'x', words }), { code: 'INVALID', message: 'This wallet is already here, as “Savings”.' });
});

test('no call but newPhrase and revealWords ever returns a secret', async () => {
  const h = await harness();
  const { words } = await h.ui('newPhrase');
  const out = await h.ui('createWallet', { name: 'A', words });
  const state = JSON.stringify([out, await h.ui('state'), await h.ui('accountKey', { walletId: out.walletId, account: 0 })]);
  // Single words can turn up by chance ("name", "open", "key" are BIP-39 words): look for the phrase and for the secret's fields.
  for (let i = 0; i < 23; i += 1) assert.ok(!state.includes(`${words[i]} ${words[i + 1]}`) && !state.includes(`"${words[i]}","${words[i + 1]}"`));
  for (const field of ['entropyHex', 'rootHex', 'accountXprvHex', 'secretHex', '"secret"', '"plain"']) assert.ok(!state.includes(field), field);
});

test('import: a phrase, however it was copied; it says what it found first', async () => {
  const h = await harness();
  const numbered = OWN_PHRASE.split(' ').map((w, i) => `${i + 1}. ${w}`).join('\n');
  assert.deepEqual(await h.ui('identify', { text: numbered }), { type: 'phrase', label: '24-word recovery phrase' });
  const { state } = await h.ui('importWallet', { text: numbered, name: '' });
  assert.equal(state.wallets[0].name, 'Restored wallet');
  assert.equal(state.wallets[0].accounts[0].stakeAddress, ABANDON_STAKE, 'the address CML derives for this phrase');
  await assert.rejects(h.ui('identify', { text: `${'abandon '.repeat(23)}zoo` }), { code: 'INVALID', message: /checksum/ });
  await assert.rejects(h.ui('identify', { text: '' }), { code: 'INVALID' });
  await assert.rejects(h.ui('importWallet', { text: 'acct_xvk1qqqqqq' }), { code: 'INVALID' });
});

test('import: a root key is the same wallet as its phrase; an account key is one account; a single key has none', async () => {
  const entropy = await mnemonicToEntropy(OWN_PHRASE);
  const master = await masterKeyFromEntropy(entropy);
  const root = encodeBech32('root_xsk', concat(master.kL, master.kR, master.chainCode));
  const acct = await derivePath(master, [1852 + HARDENED, 1815 + HARDENED, HARDENED]);
  const acctKey = encodeBech32('acct_xsk', concat(acct.kL, acct.kR, acct.chainCode));

  const a = await harness();
  assert.equal((await a.ui('identify', { text: root })).type, 'root');
  const fromRoot = (await a.ui('importWallet', { text: root })).state.wallets[0];
  assert.deepEqual([fromRoot.name, fromRoot.sourceLabel, fromRoot.canAddAccount, fromRoot.hasWords], ['Imported root key', 'root key', true, false]);
  assert.equal(fromRoot.accounts[0].stakeAddress, ABANDON_STAKE);
  await assert.rejects(a.ui('importWallet', { text: OWN_PHRASE }), { message: 'This wallet is already here, as “Imported root key”.' });
  assert.equal((await a.ui('addAccount', { walletId: fromRoot.id })).wallets[0].accounts.length, 2);

  const b = await harness();
  const fromAcct = (await b.ui('importWallet', { text: acctKey, name: 'One account' })).state.wallets[0];
  assert.deepEqual([fromAcct.sourceLabel, fromAcct.canAddAccount, fromAcct.accounts.length], ['account key', false, 1]);
  assert.equal(fromAcct.accounts[0].stakeAddress, ABANDON_STAKE);
  await assert.rejects(b.ui('addAccount', { walletId: fromAcct.id }), { code: 'REFUSED' });

  const c = await harness();
  const single = (await c.ui('importWallet', { text: '11'.repeat(32) })).state.wallets[0];
  assert.deepEqual([single.kind, single.name, single.accounts.length, single.accounts[0].index, single.canAddAccount, single.hasWords], ['key', 'Imported key', 1, null, false, false]);
  assert.match(single.sourceLabel, /^single key \(/);
  await assert.rejects(c.ui('accountKey', { walletId: single.id, account: 0 }), { code: 'REFUSED' });
  await assert.rejects(c.ui('importWallet', { text: '11'.repeat(32) }), { message: /already here/ });
});

test('the ten test wallets: added once each, with the accounts they use; the wallet in use stays', async () => {
  const h = await harness();
  const mine = (await h.ui('importWallet', { text: OWN_PHRASE, name: 'Mine' })).walletId;
  const { added, state } = await h.ui('addTestWallets');
  assert.equal(added, 10);
  assert.deepEqual(state.wallets.slice(1).map((w) => [w.name, w.accounts.length]), [['Alice', 2], ['Bob', 1], ['Carol', 1], ['Dave', 1], ['Erin', 4], ['Frank', 1], ['Grace', 2], ['Heidi', 1], ['Ivan', 1], ['Judy', 2]]);
  assert.ok(state.wallets.slice(1).every((w) => w.builtin && w.testOnly));
  assert.equal(state.activeWalletId, mine);
  assert.ok(state.testWallets.every((t) => t.here));
  assert.equal((await h.ui('addTestWallets')).added, 0);
  await h.ui('removeWallet', { walletId: 'bob' });
  const again = await h.ui('addTestWallets');
  assert.equal(again.added, 1);
  // Pasting a test wallet's words is the test wallet, not a wallet of your own.
  await h.ui('removeWallet', { walletId: 'carol' });
  const pasted = (await h.ui('importWallet', { text: phraseOf('carol') })).state.wallets.find((w) => w.id === 'carol');
  assert.deepEqual([pasted.name, pasted.builtin], ['Carol', true]);
});

test('accounts: use one, add the next (it is put in use), each with its own addresses', async () => {
  const h = await (await harness()).withWallet('erin');
  let s = await h.ui('useAccount', { walletId: 'erin', account: 2 });
  let erin = s.wallets.find((w) => w.id === 'erin');
  assert.deepEqual([s.activeWalletId, erin.activeAccount, erin.accounts.length], ['erin', 2, 4]);
  assert.deepEqual(erin.accounts.map((a) => a.stakeAddress.slice(0, 17) + '…' + a.stakeAddress.slice(-6)), ['stake_test1uqpuuj…xmfq57', 'stake_test1urxy3u…wqdv4r', 'stake_test1uqa2z7…3989ug', 'stake_test1urpgxt…0wf876'], 'as in screenshot 43');
  s = await h.ui('addAccount', { walletId: 'erin' });
  erin = s.wallets.find((w) => w.id === 'erin');
  assert.deepEqual([erin.accounts.length, erin.activeAccount], [5, 4]);
  assert.match(erin.accounts[4].stakeAddress, /^stake_test1uq6wp6.*7f8hxt$/, 'as in screenshot 44');
  assert.match(erin.accounts[4].paymentAddress, /^addr_test1qqt6mlmparqtjyq3.*cq3pu80v$/);
  await assert.rejects(h.ui('useAccount', { walletId: 'erin', account: 9 }), { code: 'NOT_FOUND' });
  await assert.rejects(h.ui('useAccount', { walletId: 'nobody' }), { code: 'NOT_FOUND' });
});

test('the account key: acct_xvk, the one CML derives, and never a private key', async () => {
  const h = await harness();
  const { walletId } = await h.ui('importWallet', { text: OWN_PHRASE });
  const key = await h.ui('accountKey', { walletId, account: 0 });
  assert.equal(key.hex, 'b3f8aad750c8f498d2882d1ecd74bf550e81870e89acaed82e8e10ef5871887091286d601ecfe0aafc2121154db787bf489ccf35c6b5db5d60096052c8b34c2f');
  assert.match(key.acctXvk, /^acct_xvk1/);
  assert.equal(key.path, "m/1852'/1815'/0'");
  await assert.rejects(h.ui('accountKey', { walletId, account: 3 }), { code: 'NOT_FOUND' });
});

test('rename and remove; removing a wallet takes its websites with it and moves "in use" on', async () => {
  const h = await (await harness()).withWallet('erin', { connect: true });
  assert.equal((await h.ui('renameWallet', { walletId: 'erin', name: ' Erin the second ' })).wallets.find((w) => w.id === 'erin').name, 'Erin the second');
  await assert.rejects(h.ui('renameWallet', { walletId: 'erin', name: '   ' }), { code: 'INVALID' });
  assert.equal((await h.ui('state')).sites.length, 1);
  const s = await h.ui('removeWallet', { walletId: 'erin' });
  assert.equal(s.wallets.length, 9);
  assert.equal(s.activeWalletId, 'alice');
  assert.deepEqual(s.sites, []);
  assert.equal(await h.page('isEnabled'), false);
  await assert.rejects(h.ui('removeWallet', { walletId: 'erin' }), { code: 'NOT_FOUND' });
});

test('its 24 words: only after the password, every time; never without one', async () => {
  // A wallet from before the password rule, its key in clear: still no words without a password.
  const h = await harness({ stored: await plainStored([{ text: OWN_PHRASE }]) });
  const walletId = (await h.ui('state')).wallets[0].id;
  await assert.rejects(h.ui('revealWords', { walletId }), { code: 'NEEDS_PASSWORD' });
  await assert.rejects(h.ui('revealWords', { walletId, password: 'anything at all' }), { code: 'NEEDS_PASSWORD' });
  await h.ui('setPassword', { password: PASSWORD });
  await assert.rejects(h.ui('revealWords', { walletId }), { code: 'BAD_PASSWORD' });
  await assert.rejects(h.ui('revealWords', { walletId, password: 'not the password' }), { code: 'BAD_PASSWORD' });
  assert.equal((await h.ui('revealWords', { walletId, password: PASSWORD })).words.join(' '), OWN_PHRASE);
  const key = (await h.ui('importWallet', { text: '22'.repeat(32) })).walletId;
  await assert.rejects(h.ui('revealWords', { walletId: key, password: PASSWORD }), { code: 'REFUSED' });
});

test('unknown methods and settings are refused', async () => {
  const h = await harness();
  await assert.rejects(h.ui('exportEverything'), { code: 'NOT_FOUND' });
  await assert.rejects(h.ui('setSettings', { autoLockMinutes: 7 }), { code: 'INVALID' });
  await assert.rejects(h.ui('setSettings', { devServer: 'ftp://x' }), { code: 'INVALID' });
  await assert.rejects(h.ui('setSettings', { theme: 'dark' }), { code: 'INVALID' });
  assert.equal((await h.ui('setSettings', { devServer: 'http://localhost:8809/wallets' })).settings.devServer, 'http://localhost:8809');
});

test('Local: a network of its own, and its node is only ever on this computer', async () => {
  const h = await harness();
  const state = await h.ui('setNetwork', { network: 'local' });
  assert.equal(state.network, 'local');
  assert.equal(state.networkName, 'Local');
  assert.equal(state.networkId, 0);
  assert.equal(state.settings.localNode, 'http://127.0.0.1:18080/api/v1');
  // Its API's path is kept (Yaci Store's is under /api/v1); a trailing slash is not.
  assert.equal((await h.ui('setSettings', { localNode: 'http://localhost:18081/api/v1/' })).settings.localNode, 'http://localhost:18081/api/v1');
  for (const bad of ['https://example.com/api/v1', 'http://192.168.1.20:18080/api/v1', 'http://user:pw@127.0.0.1:18080/api/v1', 'http://127.0.0.1:18080/api/v1?x=1', 'node']) {
    await assert.rejects(h.ui('setSettings', { localNode: bad }), { code: 'INVALID' }, bad);
  }
});
