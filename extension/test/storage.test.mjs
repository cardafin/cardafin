// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { NETWORKS, PRIVATE_KEYS, SCHEMA_VERSION, createStore, defaults, isSealed, memoryArea, migrate } from '../lib/storage.js';
import { createVault } from '../lib/vault.js';

test('nothing stored is an empty wallet on Dev, with no password', () => {
  assert.deepEqual(migrate(undefined), defaults());
  assert.equal(defaults().network, 'dev');
  assert.equal(defaults().vault, null);
  assert.deepEqual(Object.keys(NETWORKS), ['dev', 'local', 'preprod', 'preview', 'mainnet']);
  assert.deepEqual(Object.values(NETWORKS).map((n) => n.id), [0, 0, 0, 0, 1]);
  assert.deepEqual(NETWORKS.local, { id: 0, name: 'Local', test: true }, 'a devnet on this computer is a test network of its own, not Preview or Preprod');
  assert.equal(defaults().settings.localNode, 'http://127.0.0.1:18080/api/v1');
});

test('a newer schema, or something that is not an object, is refused rather than guessed at', () => {
  assert.throws(() => migrate({ v: SCHEMA_VERSION + 1 }), { code: 'INVALID' });
  assert.throws(() => migrate('wallet'), { code: 'INVALID' });
  assert.throws(() => migrate([]), { code: 'INVALID' });
});

test('an unknown network falls back to Dev; missing parts are filled in', () => {
  const s = migrate({ v: 3, network: 'moon', wallets: [{ id: 'a' }] });
  assert.deepEqual(Object.keys(s.data).sort(), ['book', 'frozen', 'labels', 'paidTo', 'providers', 'receive', 'seen', 'shared']);
  assert.deepEqual([s.settings.lockOnSystemLock, s.settings.keepKey, s.settings.siteIdleDays, s.settings.loadTokenPictures], [true, 'session', 30, false], 'the safe side is the default');
  assert.equal(s.network, 'dev');
  assert.deepEqual(s.sites, {});
  assert.equal(s.settings.autoLockMinutes, 15);
});

test('version 1 (Cardafin Wallet 0.1) is carried over: wallets, the password, sites', () => {
  const v1 = {
    v: 1,
    vault: {
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: 'aa'.repeat(16) },
      check: { iv: 'bb'.repeat(12), ct: 'cc'.repeat(40) },
      wallets: [
        { id: 'w-1', name: 'Mine', kind: 'hd', secret: { iv: 'dd'.repeat(12), ct: 'ee'.repeat(48) }, accounts: [{ index: 0, name: 'Account 0', xvk: 'acct_xvk1x' }, { index: 1, name: 'Account 1', xvk: 'acct_xvk1y' }] },
        { id: 'w-2', name: 'Watching', kind: 'watch', stakeAddress: 'stake_test1x' },
      ],
    },
    active: { walletId: 'w-1', account: 1 },
    network: 'mainnet',
    settings: { autoLockMinutes: 30, mainnetEnabled: false, currency: 'USD', devServer: 'http://localhost:9999' },
    sites: { 'https://a.example': { networks: ['preview'], walletId: 'w-1', account: 0, connectedAt: 5 }, 'https://b.example': { networks: ['preview'], walletId: 'w-2', account: 0, connectedAt: 6 } },
    addressBook: [{ id: 'b', name: 'x', address: '@x' }],
  };
  const s = migrate(v1);
  assert.equal(s.v, 3);
  assert.equal(s.vault.check.form, 'v1');
  assert.deepEqual(s.wallets.map((w) => [w.id, w.source, w.activeAccount, w.secret.form]), [['w-1', 'phrase', 1, 'entropy-v1']]);
  assert.deepEqual(s.wallets[0].accounts, [{ index: 0, xvk: 'acct_xvk1x' }, { index: 1, xvk: 'acct_xvk1y' }]);
  assert.equal(s.activeWalletId, 'w-1');
  assert.equal(s.network, 'preview', 'mainnet was never turned on there: not carried');
  assert.deepEqual([s.settings.autoLockMinutes, s.settings.devServer, s.settings.localNode], [30, 'http://localhost:9999', 'http://127.0.0.1:18080/api/v1']);
  assert.deepEqual(s.sites, { 'https://a.example': { wallets: { 'w-1': { at: 5, keys: false, networks: ['preview'], account: 1, level: 'sign', limit: null } } } }, 'the site keeps the account that was in use');
  assert.equal(s.addressBook, undefined);
});

test('the store serialises writes, and a throw inside an update writes nothing', async () => {
  const area = memoryArea();
  const store = createStore(area);
  await Promise.all([1, 2, 3].map((n) => store.update((s) => { s.activity.push(n); })));
  assert.deepEqual((await store.read()).activity, [1, 2, 3]);
  await assert.rejects(store.update((s) => { s.activity.push(4); throw new Error('no'); }));
  assert.deepEqual((await store.read()).activity, [1, 2, 3]);
});

test('schema 2 (1.0.0) -> 3: each site is given the account that was in use, full access as before, and no time of last use yet', () => {
  const v2 = {
    v: 2, vault: null, network: 'dev', settings: {}, activity: [], activeWalletId: 'a',
    wallets: [{ id: 'a', name: 'A', kind: 'hd', accounts: [{ index: 0 }, { index: 3 }], activeAccount: 3 }, { id: 'k', name: 'K', kind: 'key' }],
    sites: { 'https://a.example': { wallets: { a: { at: 7, networks: ['dev'], keys: true }, k: { at: 8, networks: ['dev'], keys: false } } } },
  };
  const s = migrate(v2);
  assert.equal(s.v, 3);
  assert.deepEqual(s.sites['https://a.example'].wallets, {
    a: { at: 7, networks: ['dev'], keys: true, account: 3, level: 'sign', limit: null },
    k: { at: 8, networks: ['dev'], keys: false, account: null, level: 'sign', limit: null },
  });
  assert.equal(s.wallets.length, 2, 'the wallets come along as they are: encrypted at the next unlock');
});

// --- the private part ---------------------------------------------------------------------------

const PRIVATE = { wallets: [{ id: 'w', name: 'Savings', kind: 'hd', accounts: [{ index: 0, xpubHex: 'ab'.repeat(64) }] }], activeWalletId: 'w', sites: { 'https://a.example': { wallets: {} } }, activity: [{ origin: 'https://a.example' }] };

async function sealedStore() {
  const { vault, raw } = await createVault('correct horse battery', { iterations: 1000 });
  const area = memoryArea();
  let key = raw;
  const store = createStore(area, { keyFor: async () => key });
  await store.update((s) => {
    Object.assign(s, PRIVATE, { vault });
    s.data.book.push({ name: 'Ben', address: 'addr_test1ben' });
    store.rekey(s, raw);
  });
  return { area, store, raw, vault, lock: () => { key = null; store.forget(); }, unlock: () => { key = raw; } };
}

test('with a password, everything that says something about the person is one encrypted record: no name, no public key, no site, no contact is readable on disk', async () => {
  const { area } = await sealedStore();
  const disk = (await area.get('wallet')).wallet;
  assert.deepEqual(Object.keys(disk).sort(), ['box', 'network', 'settings', 'v', 'vault']);
  for (const k of PRIVATE_KEYS) assert.equal(disk[k], undefined, k);
  const text = JSON.stringify(disk);
  for (const secret of ['Savings', 'ab'.repeat(64), 'a.example', 'Ben', 'addr_test1ben']) assert.ok(!text.includes(secret), secret);
  assert.match(disk.box.iv, /^[0-9a-f]{24}$/);
});

test('unlocked, the store reads it all back; every write is a new record under a new nonce', async () => {
  const { area, store } = await sealedStore();
  const s = await store.read();
  assert.equal(isSealed(s), false);
  assert.deepEqual([s.wallets[0].name, s.activeWalletId, Object.keys(s.sites), s.data.book[0].name], ['Savings', 'w', ['https://a.example'], 'Ben']);
  const before = (await area.get('wallet')).wallet.box;
  await store.update((x) => { x.activity.push({ n: 1 }); });
  const after = (await area.get('wallet')).wallet.box;
  assert.notEqual(after.iv, before.iv);
  assert.notEqual(after.ct, before.ct);
  assert.equal((await store.read()).activity.length, 2);
});

test('locked, the store knows nothing — and nothing done while locked can lose or replace what is encrypted', async () => {
  const { area, store, lock, unlock } = await sealedStore();
  const box = (await area.get('wallet')).wallet.box;
  lock();
  const s = await store.read();
  assert.equal(isSealed(s), true);
  assert.deepEqual([s.wallets, s.activeWalletId, s.sites, s.activity, s.data.book], [[], null, {}, [], []]);
  // A wrong password is counted (clear), a careless write tries to add a wallet: the record on disk does not move.
  await store.update((x) => { x.tries = { failed: 1, notBefore: 0 }; x.wallets.push({ id: 'intruder' }); x.sites = {}; });
  const disk = (await area.get('wallet')).wallet;
  assert.deepEqual(disk.box, box);
  assert.deepEqual(disk.tries, { failed: 1, notBefore: 0 });
  assert.equal(disk.wallets, undefined);
  unlock();
  const back = await store.read();
  assert.deepEqual(back.wallets.map((w) => w.id), ['w']);
  assert.equal(back.tries.failed, 1);
});

test('a record that was changed, or belongs to another vault, is refused whole: INVALID, never half a state', async () => {
  const { area, store, vault } = await sealedStore();
  const disk = (await area.get('wallet')).wallet;
  const flipped = disk.box.ct.slice(0, -1) + (disk.box.ct.endsWith('0') ? '1' : '0');
  await area.set({ wallet: { ...disk, box: { ...disk.box, ct: flipped } } });
  store.forget();
  await assert.rejects(store.read(), { code: 'INVALID' });
  await area.set({ wallet: { ...disk, vault: { ...vault, id: '00'.repeat(16) } } });
  await assert.rejects(store.read(), { code: 'INVALID' });
  await area.set({ wallet: { ...disk, vault: null } });
  await assert.rejects(store.read(), { code: 'INVALID' }, 'a record with no vault to open it');
});

test('a private part still in clear beside a password (a version before this one) is taken as it is, and encrypted by the next write with the key', async () => {
  const { vault, raw } = await createVault('correct horse battery', { iterations: 1000 });
  const area = memoryArea({ wallet: { v: 3, vault, network: 'dev', settings: {}, ...PRIVATE } });
  let key = null;
  const store = createStore(area, { keyFor: async () => key });
  assert.equal((await store.read()).wallets[0].name, 'Savings', 'read as before while nothing has unlocked it');
  key = raw;
  await store.update(() => {});
  const disk = (await area.get('wallet')).wallet;
  assert.ok(disk.box && disk.wallets === undefined && !JSON.stringify(disk).includes('Savings'));
  assert.equal((await store.read()).wallets[0].name, 'Savings');
});
