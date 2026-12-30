// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What earlier versions left in chrome.storage.local, as they wrote it
// (test/fixtures/*.json: made by the old code itself and kept, never made
// again), carried over by this one: at the first unlock the vault is made
// again in the current format, every key is encrypted again under it, and
// everything that was readable on disk — names, public keys, the sites let
// in — goes into the encrypted record. Nothing is lost on the way.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createService } from '../lib/service.js';
import { memoryArea } from '../lib/storage.js';
import { ITERATIONS, isCurrent } from '../lib/vault.js';
import { OWN_PHRASE, PASSWORD, SITE } from './harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => JSON.parse(readFileSync(path.join(HERE, 'fixtures', name), 'utf8'));

function serviceOver(stored, { kdfIterations = ITERATIONS } = {}) {
  const storage = memoryArea({ wallet: stored });
  const session = memoryArea();
  let now = Date.UTC(2026, 11, 24, 12);
  const opened = [];
  const provider = { async accountAddresses() { return []; }, async utxos() { return []; }, async assets() { return {}; } };
  const make = () => createService({ storage, session, clock: () => now, version: '1.1.0', kdfIterations, providerFor: () => provider, async openWindow(id) { opened.push(id); return opened.length; }, async closeWindow() {} });
  return { storage, session, opened, make, service: make(), advance: (ms) => { now += ms; }, disk: async () => (await storage.get('wallet')).wallet };
}

test('1.0.0 (schema 2): before any unlock the old state is read as it is; a wrong password changes nothing', async () => {
  const f = fixture('state-v2-1.0.0.json');
  const h = serviceOver(f.wallet);
  const s = await h.service.ui('state');
  assert.deepEqual([s.status, s.hasPassword, s.wallets], ['locked', true, []]);
  await assert.rejects(h.service.ui('unlock', { password: 'not the password' }), { code: 'BAD_PASSWORD' });
  const disk = await h.disk();
  assert.equal(disk.vault.id, undefined, 'still the old vault');
  assert.equal(disk.wallets.length, 11);
  assert.equal(disk.box, undefined);
});

test('1.0.0 (schema 2): the first unlock brings everything over — the vault in the current format, every key under it, and nothing about the person left readable', async () => {
  const f = fixture('state-v2-1.0.0.json');
  const before = JSON.stringify(f.wallet);
  assert.ok(before.includes(f.savingsXpubHex) && before.includes('Savings') && before.includes('dapp.example'), 'the old format kept these in clear');
  const h = serviceOver(f.wallet);
  const s = await h.service.ui('unlock', { password: PASSWORD });
  assert.equal(s.status, 'unlocked');
  assert.deepEqual(s.wallets.map((w) => w.name).slice(0, 2), ['Savings', 'Alice']);
  assert.equal(s.wallets.length, 11);
  assert.equal(s.activeWalletId, 'alice');

  const disk = await h.disk();
  assert.equal(disk.v, 3);
  assert.equal(isCurrent(disk.vault), true);
  assert.notEqual(disk.vault.kdf.salt, f.wallet.vault.kdf.salt, 'a new salt');
  assert.equal(disk.vault.kdf.norm, 'NFKC');
  assert.ok(disk.vault.kdf.iterations >= f.wallet.vault.kdf.iterations, 'never fewer rounds than before');
  assert.deepEqual(Object.keys(disk).sort(), ['box', 'network', 'settings', 'v', 'vault']);
  const text = JSON.stringify(disk);
  for (const leaked of [f.savingsXpubHex, 'Savings', 'Alice', 'dapp.example', f.wallet.wallets[0].secret.ct]) assert.ok(!text.includes(leaked), `${leaked.slice(0, 20)} is not on disk any more`);

  // The keys are the same keys: the words come back, the site is still connected to the account it had, and it signs.
  const savings = s.wallets.find((w) => w.name === 'Savings');
  assert.equal((await h.service.ui('revealWords', { walletId: savings.id, password: PASSWORD })).words.join(' '), OWN_PHRASE);
  assert.equal(await h.service.page(SITE, 'isEnabled', []), true);
  assert.equal(await h.service.page(SITE, 'getAccountIndex', []), 0);
  assert.deepEqual(await h.service.page(SITE, 'getExtensions', []), [{ cip: 95 }, { cip: 103 }, { cip: 104 }], 'the keys grant came along');
  const [reward] = await h.service.page(SITE, 'getRewardAddresses', []);
  const signing = h.service.page(SITE, 'signData', [reward, '00']);
  while (h.opened.length === 0) await new Promise((r) => setImmediate(r));
  await h.service.ui('approval', { id: h.opened[0] });
  h.advance(700);
  await h.service.ui('answer', { id: h.opened[0], approve: true });
  assert.match((await signing).signature, /^84/);

  // A restarted worker, and a second unlock: the same wallet, and nothing is rewritten a second time.
  await h.service.ui('lock');
  const again = h.make();
  assert.deepEqual((await again.ui('state')).wallets, []);
  const vaultBefore = (await h.disk()).vault;
  const t = await again.ui('unlock', { password: PASSWORD });
  assert.equal(t.wallets.length, 11);
  assert.deepEqual((await h.disk()).vault, vaultBefore, 'already in the current format: the vault is left as it is');
  await assert.rejects(again.ui('unlock', { password: 'not the password' }), { code: 'BAD_PASSWORD' });
});

test('a vault with fewer rounds than this computer now gives is made again at unlock, with the rounds of today', async () => {
  const f = fixture('state-v2-1.0.0.json');
  const h = serviceOver(f.wallet, { kdfIterations: 700_000 });
  await h.service.ui('unlock', { password: PASSWORD });
  assert.equal((await h.disk()).vault.kdf.iterations, 700_000);
  await h.service.ui('lock');
  assert.equal((await h.service.ui('unlock', { password: PASSWORD })).wallets.length, 11);
});

test('0.1 (schema 1): its wallet, its password and its site come over, through schema 2 and 3, into the current vault', async () => {
  const f = fixture('state-v1-0.1.json');
  const h = serviceOver(f.wallet);
  assert.equal((await h.service.ui('state')).status, 'locked');
  const s = await h.service.ui('unlock', { password: PASSWORD });
  assert.deepEqual(s.wallets.map((w) => [w.name, w.source, w.accounts.length]), [['Mine', 'phrase', 1]]);
  assert.equal(s.network, 'preview');
  assert.equal(s.settings.autoLockMinutes, 30);
  assert.equal((await h.service.ui('revealWords', { walletId: 'w-1', password: PASSWORD })).words.join(' '), OWN_PHRASE);
  assert.equal(await h.service.page('https://a.example', 'isEnabled', []), true);
  const disk = await h.disk();
  assert.equal(isCurrent(disk.vault), true);
  assert.equal(disk.vault.check.form, undefined);
  assert.ok(disk.box && disk.wallets === undefined && !JSON.stringify(disk).includes(f.savingsXpubHex) && !JSON.stringify(disk).includes('entropy-v1'));
  await h.service.ui('lock');
  assert.equal((await h.service.ui('unlock', { password: PASSWORD })).wallets[0].accounts[0].stakeAddress.startsWith('stake_test1'), true);
});
