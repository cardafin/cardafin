// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The backup: everything that brings the wallet back, in one encrypted
// text. There is no other way anything secret leaves.

import assert from 'node:assert/strict';
import test from 'node:test';

import { enterpriseAddress } from '../lib/xpub.js';
import { OWN_PHRASE, PASSWORD, fakeProvider, harness } from './harness.mjs';
import { ACCOUNTS } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const BEN = enterpriseAddress(0, '5a'.repeat(28));
const BACKUP_PASSWORD = 'another long password';
const COIN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 50_000_000n } };

async function filled() {
  const h = await harness({ provider: fakeProvider({ addresses: [A0.first], utxos: [COIN], chain: true }) });
  const { walletId } = await h.ui('importWallet', { text: OWN_PHRASE, name: 'Savings', passphrase: 'and a 25th' });
  await h.ui('watchWallet', { text: ACCOUNTS[0].accountPublicKeyHex, name: 'Watched' });
  await h.ui('addTestWallets');
  await h.ui('saveContact', { name: 'Ben', address: BEN });
  await h.ui('labelCoin', { ref: `${COIN.txHash}#0`, label: 'salary' });
  await h.ui('freezeCoin', { ref: `${COIN.txHash}#0` });
  await h.ui('useAccount', { walletId: `watch-${ACCOUNTS[0].accountPublicKeyHex.slice(0, 16)}`, account: 0 });
  await h.ui('receiveAddress', { private: true, label: 'private one' });
  return Object.assign(h, { walletId });
}

test('a backup is one encrypted text: the wallet\'s password is asked again, the file gets a password of its own, and nothing in it can be read', async () => {
  const h = await filled();
  await assert.rejects(h.ui('exportBackup', { password: 'wrong password', backupPassword: BACKUP_PASSWORD }), { code: 'BAD_PASSWORD' });
  await assert.rejects(h.ui('exportBackup', { password: PASSWORD, backupPassword: 'short' }), { code: 'INVALID' });
  const { filename, file } = await h.ui('exportBackup', { password: PASSWORD, backupPassword: BACKUP_PASSWORD });
  assert.match(filename, /^cardafin-wallet-backup-2026-12-23\.json$/);
  assert.deepEqual(Object.keys(JSON.parse(file)).sort(), ['ct', 'format', 'iv', 'kdf', 'v']);
  for (const secret of ['abandon', 'Savings', 'Ben', BEN, 'salary', 'and a 25th', ACCOUNTS[0].accountPublicKeyHex, PASSWORD, BACKUP_PASSWORD]) assert.ok(!file.includes(secret), secret);
  assert.deepEqual(await h.ui('backupInfo', { file }), { version: 1, iterations: 1000 });
  await assert.rejects(h.ui('backupInfo', { file: '{"hello":1}' }), { code: 'INVALID', message: 'That is not a Cardafin Web Wallet backup.' });
  // The service has no call that hands out a key or a phrase in clear, other than showing the words after the password.
  const { readFileSync } = await import('node:fs');
  const source = readFileSync(new URL('../lib/features.js', import.meta.url), 'utf8') + readFileSync(new URL('../lib/service.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /async (export(?!Backup|Draft)\w*|dump\w*|copyPhrase|copyWords|exportKey|exportPhrase)\(/);
});

test('brought back on a new computer: the wallets with their keys, the watch-only one, the passphrase, the address book, labels, frozen coins, private addresses', async () => {
  const h = await filled();
  const { file } = await h.ui('exportBackup', { password: PASSWORD, backupPassword: BACKUP_PASSWORD });

  const fresh = await harness({ password: null, provider: fakeProvider({ addresses: [A0.first], utxos: [COIN], chain: true }) });
  await assert.rejects(fresh.ui('importBackup', { file, backupPassword: BACKUP_PASSWORD }), { code: 'PASSWORD_REQUIRED' }, 'a password for this computer comes first');
  await assert.rejects(fresh.ui('importBackup', { file, backupPassword: 'not the backup password', password: 'a new password here' }), { code: 'BAD_PASSWORD' });
  assert.equal((await fresh.raw())?.vault ?? null, null, 'a wrong backup password leaves nothing behind');
  const r = await fresh.ui('importBackup', { file, backupPassword: BACKUP_PASSWORD, password: 'a new password here' });
  assert.deepEqual([r.added, r.skipped], [2, 0], 'the two wallets that are the person\'s own; the public test wallets are not carried');
  assert.equal(r.state.status, 'unlocked');
  assert.deepEqual(r.state.wallets.map((w) => [w.name, w.watch, w.passphrase]), [['Savings', false, true], ['Watched', true, false]]);
  const savings = r.state.wallets[0];
  assert.deepEqual(await fresh.ui('revealWords', { walletId: savings.id, password: 'a new password here' }), { words: OWN_PHRASE.split(' '), passphrase: 'and a 25th' });
  assert.deepEqual((await fresh.ui('contacts', {})).contacts.map((c) => [c.name, c.address]), [['Ben', BEN]]);
  const watched = r.state.wallets[1];
  const coins = await fresh.ui('coins', { walletId: watched.id });
  assert.deepEqual(coins.coins.map((c) => [c.label, c.frozen]), [['salary', true]]);
  assert.deepEqual((await fresh.ui('addresses', { walletId: watched.id })).addresses.filter((a) => a.kind === 'private').map((a) => [a.index, a.label]), [[1, 'private one']]);
  // On disk, on the new computer: encrypted under the new password, as everything else.
  const disk = await fresh.raw();
  assert.deepEqual(Object.keys(disk).sort(), ['box', 'network', 'settings', 'v', 'vault']);
  // A second time: nothing is added twice.
  const again = await fresh.ui('importBackup', { file, backupPassword: BACKUP_PASSWORD });
  assert.deepEqual([again.added, again.skipped], [0, 2]);
  assert.equal((await fresh.ui('contacts', {})).contacts.length, 1);
});

test('a backup made with the wallet\'s own password as its password opens with it; a changed file opens with nothing', async () => {
  const h = await filled();
  const { file } = await h.ui('exportBackup', { password: PASSWORD });
  const other = await harness();
  assert.equal((await other.ui('importBackup', { file, backupPassword: PASSWORD })).added, 2);
  const parsed = JSON.parse(file);
  const changed = JSON.stringify({ ...parsed, ct: parsed.ct.slice(0, 40) + (parsed.ct[40] === 'a' ? 'b' : 'a') + parsed.ct.slice(41) });
  await assert.rejects(other.ui('importBackup', { file: changed, backupPassword: PASSWORD }), { code: 'BAD_PASSWORD', message: 'That password does not open this backup (or the file was changed).' });
  await assert.rejects(other.ui('importBackup', { file: 'x'.repeat(100), backupPassword: PASSWORD }), { code: 'INVALID' });
});

test('a backup is taken on its key\'s word, not on its own: public records are derived again; a record that does not hold together is left out', async () => {
  const { sealBackup } = await import('../lib/vault.js');
  const { identifySecret, walletFrom } = await import('../lib/wallets.js');
  const real = await walletFrom(await identifySecret(OWN_PHRASE), { name: 'Real' });
  // The file claims other public keys (an attacker's addresses) beside the person's own key, a script in the name, and odd fields.
  const lying = { ...real.record, name: 'Mine‮<b>', accounts: [{ index: 0, xpubHex: 'ee'.repeat(64), stakeKeyHashHex: 'ee'.repeat(28), paymentKeyHashHex: 'ee'.repeat(28) }], builtin: 'alice', unusable: null, extra: { anything: true } };
  const file = await sealBackup(BACKUP_PASSWORD, { wallets: [{ record: lying, payload: real.payload }, { record: { id: '../x', kind: 'hd' }, payload: real.payload }, { record: { id: 'w-2', kind: 'hd', accounts: [{ index: 0 }] }, payload: { rootHex: 'zz' } }, { record: { id: 'w-3', kind: 'castle' } }, null], data: { book: 'nonsense', frozen: [1, 2, 'ok'], labels: null } }, { iterations: 1000 });
  const h = await harness();
  const r = await h.ui('importBackup', { file, backupPassword: BACKUP_PASSWORD });
  assert.deepEqual([r.added, r.skipped], [1, 0]);
  const [w] = (await h.stored()).wallets;
  assert.equal(w.accounts[0].xpubHex, real.record.accounts[0].xpubHex, 'the public key of the key it holds, whatever the file said');
  assert.deepEqual([w.name, w.builtin, w.extra, w.unusable], ['Mine<b>', undefined, undefined, undefined]);
  assert.equal(w.next.index, 1);
  assert.deepEqual((await h.stored()).data.frozen, ['ok']);
  assert.equal((await h.ui('revealWords', { walletId: w.id, password: PASSWORD })).words.join(' '), OWN_PHRASE);
});
