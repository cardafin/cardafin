// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A site and the ONE account it was given: what it may ask for, what it
// cannot find out, how long its permission lasts, and the limit a person can
// put on it.

import assert from 'node:assert/strict';
import test from 'node:test';

import { decodeValue } from '../lib/cip30.js';
import { ROLE, accountView, rewardAddress } from '../lib/xpub.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { toHex } from '../vendor/keys/bytes.js';
import { PASSWORD, SITE, fakeProvider, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const A1 = ACCOUNTS[1].networks[0];
const hexOf = (address) => toHex(addressBytes(address));
const COIN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 50_000_000n } };
const SECOND = { txHash: '22'.repeat(32), outputIndex: 1, address: A0.first, assets: { lovelace: 7_000_000n } };

async function wallet({ utxos = [COIN, SECOND], accounts = 2 } = {}) {
  const provider = fakeProvider({ addresses: [A0.first], utxos, lookup: [] });
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  for (let i = 1; i < accounts; i += 1) await h.ui('addAccount', { walletId });
  await h.ui('useAccount', { walletId, account: 0 });
  // These tests move the clock by days: the lock timer is not what they are about.
  await h.ui('setSettings', { autoLockMinutes: 0 });
  return Object.assign(h, { walletId });
}

/** Connect SITE with what the window collected. */
async function connect(h, answer = {}, site = SITE) {
  const call = h.from(site)('enable');
  call.catch(() => {});
  const { id } = await h.nextWindow();
  const request = await h.ui('approval', { id });
  await h.ui('answer', { id, approve: true, ...answer });
  await call;
  return request;
}

const pay = (lovelace, input = COIN) => tx({ inputs: [{ txHash: input.txHash, outputIndex: input.outputIndex }], outputs: [{ address: STRANGER, assets: { lovelace } }, { address: A0.change0, assets: { lovelace: input.assets.lovelace - lovelace - 170000n } }] }).hex;

test('the connect window offers three kinds of access, the fullest by default, and a new account for this site alone', async () => {
  const h = await wallet();
  const request = await connect(h);
  const v = request.view;
  assert.deepEqual(v.access.choices.map((c) => c.id), ['addresses', 'balance', 'sign']);
  assert.equal(v.access.default, 'sign');
  assert.match(v.access.choices[2].hint, /Nothing is ever signed by itself/);
  assert.deepEqual([v.freshAccount.checked, v.shareKeys], [false, null]);
  assert.deepEqual([v.site.firstTime, v.site.suspicious], [true, false]);
  assert.match(v.notes.join(' '), /It sees this one account, not your others/);
  const [site] = (await h.ui('state')).sites;
  assert.deepEqual(site.grants.map((g) => [g.account, g.level, g.keys, g.fresh, g.dailyLimit]), [[0, 'sign', false, false, null]]);
  assert.equal(site.grants[0].expiresAt, h.now() + 30 * 24 * 3600e3);
});

test('addresses only: it sees where to pay, and nothing of what is there; it cannot ask for a signature', async () => {
  const h = await wallet();
  await connect(h, { level: 'addresses' });
  assert.equal(await h.page('getNetworkId'), 0);
  assert.equal((await h.page('getUsedAddresses'))[0], A0.firstHex);
  assert.deepEqual(await h.page('getRewardAddresses'), [A0.rewardHex]);
  assert.equal(typeof (await h.page('getChangeAddress')), 'string');
  for (const method of ['getBalance', 'getUtxos', 'getCollateral']) await assert.rejects(h.page(method), { code: -3, info: /addresses only/ }, method);
  for (const [method, ...args] of [['signTx', pay(1_000_000n)], ['signData', A0.rewardHex, '00'], ['submitTx', '84a0'], ['getAccountPubs'], ['signTxs', [{ cbor: pay(1_000_000n) }]]]) {
    await assert.rejects(h.page(method, ...args), { code: -3, info: /may read only/ }, method);
  }
  assert.equal(h.opened.length, 1, 'no window was opened for any of it');
  assert.match((await h.ui('state')).sites[0].sees, /^Sees the addresses of account \/0 of Vector$/);
});

test('addresses and balance: it reads, and still cannot ask for a signature; the person can raise or lower it in the wallet', async () => {
  const h = await wallet();
  await connect(h, { level: 'balance' });
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 57_000_000n);
  assert.equal((await h.page('getUtxos')).length, 2);
  await assert.rejects(h.page('signTx', pay(1_000_000n)), { code: -3, info: /may read only/ });
  await h.ui('setSiteAccess', { origin: SITE, level: 'sign' });
  const a = await h.asking('signTx', pay(1_000_000n));
  await h.ui('answer', { id: a.id, approve: true });
  assert.match(await a.answer, /^a100/);
  await h.ui('setSiteAccess', { origin: SITE, level: 'addresses' });
  await assert.rejects(h.page('getBalance'), { code: -3 });
  await assert.rejects(h.ui('setSiteAccess', { origin: SITE, level: 'everything' }), { code: 'INVALID' });
  await assert.rejects(h.ui('setSiteAccess', { origin: 'https://nobody.example', level: 'sign' }), { code: 'NOT_FOUND' });
});

test('a site cannot learn of the person\'s other accounts: not from the stake addresses, not by asking for a signature with another account\'s address', async () => {
  const h = await wallet();
  await connect(h);
  assert.deepEqual(await h.page('getRewardAddresses'), [A0.rewardHex], 'one account, one stake address');
  assert.equal(await h.page('getAccountIndex'), 0);
  // The wallet holds the key of account 1 too. To this site, that address is simply not this wallet's.
  await assert.rejects(h.page('signData', A1.rewardHex, '00'), { code: 1, info: 'this wallet holds no key for that address' });
  await assert.rejects(h.page('signData', hexOf(A1.first), '00'), { code: 1, info: 'this wallet holds no key for that address' });
  // …exactly what it is told of a stranger's.
  await assert.rejects(h.page('signData', hexOf(STRANGER), '00'), { code: 1, info: 'this wallet holds no key for that address' });
  assert.equal(h.opened.length, 1);
  // Switching the account in the popup changes nothing for the site.
  await h.ui('useAccount', { walletId: h.walletId, account: 1 });
  assert.deepEqual(await h.page('getRewardAddresses'), [A0.rewardHex]);
});

test('"a new account for this site": two sites, two accounts, nothing in common — and the popup stays where it was', async () => {
  const h = await wallet({ accounts: 1 });
  await connect(h, { freshAccount: true }, 'https://one.example');
  await connect(h, { freshAccount: true }, 'https://two.example');
  await connect(h, {}, 'https://three.example');
  const one = await h.from('https://one.example')('getRewardAddresses');
  const two = await h.from('https://two.example')('getRewardAddresses');
  const three = await h.from('https://three.example')('getRewardAddresses');
  assert.deepEqual([one.length, two.length, three.length], [1, 1, 1]);
  assert.equal(new Set([one[0], two[0], three[0]]).size, 3, 'three stake keys, none shared');
  assert.deepEqual([await h.from('https://one.example')('getAccountIndex'), await h.from('https://two.example')('getAccountIndex'), await h.from('https://three.example')('getAccountIndex')], [1, 2, 0]);
  const s = await h.ui('state');
  assert.equal(s.wallets[0].activeAccount, 0, 'the account in use in the popup did not move');
  assert.equal(s.wallets[0].accounts.length, 3);
  assert.deepEqual(s.sites.map((x) => x.grants[0].fresh), [true, true, false]);
  assert.match(s.activity.find((a) => a.origin === 'https://one.example').detail, /a new account for this site/);
  // The account keys are never handed out beside a fresh account: that would undo it.
  const h2 = await wallet({ accounts: 1 });
  const call = h2.page('enable', { extensions: [{ cip: 104 }] });
  const { id } = await h2.nextWindow();
  await h2.ui('approval', { id });
  await h2.ui('answer', { id, approve: true, freshAccount: true, shareKeys: true });
  await call;
  assert.deepEqual(await h2.page('getExtensions'), [{ cip: 95 }, { cip: 103 }]);
});

test('a permission not used for thirty days has run out; using it keeps it; the person chooses how long', async () => {
  const h = await wallet();
  await connect(h);
  h.advance(29 * 24 * 3600e3);
  assert.equal(await h.page('isEnabled'), true);
  await h.page('getNetworkId');
  h.advance(29 * 24 * 3600e3);
  assert.equal(await h.page('isEnabled'), true, 'it was used yesterday, so to speak');
  h.advance(31 * 24 * 3600e3);
  await h.ui('unlock', { password: PASSWORD });
  assert.equal(await h.page('isEnabled'), false);
  await assert.rejects(h.page('getBalance'), { code: -3, info: 'this site is not connected; call enable() first' });
  assert.deepEqual((await h.ui('state')).sites, [], 'and it is off the list');
  // Never, if the person says so.
  await h.ui('setSettings', { siteIdleDays: 0 });
  await connect(h);
  h.advance(400 * 24 * 3600e3);
  await h.ui('unlock', { password: PASSWORD });
  assert.equal(await h.page('isEnabled'), true);
  assert.equal((await h.ui('state')).sites[0].grants[0].expiresAt, null);
  await assert.rejects(h.ui('setSettings', { siteIdleDays: 3 }), { code: 'INVALID' });
});

test('a daily limit: under it the window says how much of it is used; over it the wallet does not sign, whatever is clicked', async () => {
  const h = await wallet();
  await connect(h);
  await h.ui('setSiteAccess', { origin: SITE, dailyAda: 10 });
  assert.equal((await h.ui('state')).sites[0].grants[0].dailyLimit, '10000000');

  const first = await h.asking('signTx', pay(6_000_000n));
  const row = first.request.view.rows.find((r) => r.label === 'Daily limit for this site');
  assert.equal(row.lines[0].text, '₳0.00 of ₳10.00 used today; with this, ₳6.17');
  assert.equal(first.request.view.blocked, undefined);
  await h.ui('answer', { id: first.id, approve: true });
  await first.answer;
  assert.equal((await h.ui('state')).sites[0].grants[0].spentToday, '6170000');

  const second = await h.asking('signTx', pay(5_000_000n, SECOND));
  assert.match(second.request.view.blocked, /^Over the daily limit you set for this site/);
  assert.match(second.request.view.warnings.join(' '), /more than the daily limit you set for this site \(₳10\.00\)\. It is not signed\./);
  await assert.rejects(h.ui('answer', { id: second.id, approve: true }), (e) => /daily limit/.test(e.message));
  await assert.rejects(second.answer, { code: 1 });

  // The next day the count starts again.
  h.advance(24 * 3600e3);
  const third = await h.asking('signTx', pay(5_000_000n, SECOND));
  assert.equal(third.request.view.blocked, undefined);
  await h.ui('answer', { id: third.id, approve: true });
  await third.answer;
  // No limit again.
  await h.ui('setSiteAccess', { origin: SITE, dailyAda: null });
  assert.equal((await h.ui('state')).sites[0].grants[0].dailyLimit, null);
  for (const bad of [0, -1, 'lots', 1e12]) await assert.rejects(h.ui('setSiteAccess', { origin: SITE, dailyAda: bad }), { code: 'INVALID' });
});

test('with a limit set, a transaction the wallet cannot put a figure on is not signed', async () => {
  // The network cannot say what the coin it spends is: what leaves cannot be worked out.
  const h = await wallet();
  await connect(h);
  await h.ui('setSiteAccess', { origin: SITE, dailyAda: 10 });
  const unknown = tx({ inputs: [{ txHash: '99'.repeat(32), outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }], requiredSigners: [A0.rewardHex.slice(2)] }).hex;
  const a = await h.asking('signTx', unknown, true);
  assert.match(a.request.view.blocked, /^Over the daily limit/);
  assert.match(a.request.view.warnings.join(' '), /cannot work out how much this takes/);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2 });
});

test('a look-alike of a site the person uses, or of cardafin, is said in the connect window, which then asks twice as plainly', async () => {
  const h = await wallet();
  await connect(h, {}, 'https://minswap.example');
  const call = h.from('https://minswapp.example')('enable');
  call.catch(() => {});
  const { id } = await h.nextWindow();
  const { view } = await h.ui('approval', { id });
  assert.equal(view.risky, true);
  assert.equal(view.action, 'Connect anyway');
  assert.deepEqual(view.site.lookalike, { of: 'minswap.example', distance: 1, why: 'edit' });
  assert.match(view.warnings[0], /one letter away from minswap\.example, a site you use/);
  await h.ui('answer', { id, approve: false });
  await assert.rejects(call, { code: -3 });
  // Asked again: no longer "the first time", still a look-alike.
  const again = h.from('https://minswapp.example')('enable');
  again.catch(() => {});
  const next = await h.nextWindow();
  const second = (await h.ui('approval', { id: next.id })).view;
  assert.deepEqual([second.site.firstTime, second.site.suspicious], [false, true]);
  await h.ui('answer', { id: next.id, approve: false });
  // Plain http from anywhere but this computer never reaches the rules at all.
  await assert.rejects(h.from('http://minswap.example')('enable'), { code: -3, info: 'requests must come from a web page' });
});

test('coins the person froze are not shown to a site, not counted for it, and not signed away', async () => {
  const h = await wallet();
  await connect(h);
  await h.ui('freezeCoin', { ref: `${COIN.txHash}#0` });
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 7_000_000n);
  assert.equal((await h.page('getUtxos')).length, 1);
  await assert.rejects(h.page('signTx', pay(1_000_000n)), { code: 1, info: 'this transaction spends a coin you froze in the wallet; unfreeze it there first' });
  await h.ui('freezeCoin', { ref: `${COIN.txHash}#0`, frozen: false });
  assert.equal((await h.page('getUtxos')).length, 2);
});

test('the account public key a site is given under CIP-95 is a key, never the account key that lists every address', async () => {
  const h = await wallet();
  await connect(h);
  const drep = await h.page('getPubDRepKey');
  assert.match(drep, /^[0-9a-f]{64}$/);
  assert.equal(drep, await accountView(ACCOUNTS[0].accountPublicKeyHex).publicKeyAt(ROLE.drep, 0));
  assert.ok(!ACCOUNTS[0].accountPublicKeyHex.includes(drep));
  assert.equal(rewardAddress(0, await accountView(ACCOUNTS[0].accountPublicKeyHex).stakeHash()), A0.reward);
});
