// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Private payments to your @name": a site may be given ONE public key, of a
// receiving account kept for it alone, so that each payer gets a new address
// and nobody can add up what the person holds. It is on already for cardafin's
// own site and off for any other; it is not the keys of the person's other
// accounts; no other site is ever given that account; the wallet counts and
// signs for what lands there; and "Add account" never turns it into an
// account somebody else is handed.

import assert from 'node:assert/strict';
import test from 'node:test';

import { identifySecret, walletFrom } from '../lib/wallets.js';
import { ROLE, accountView, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { toHex } from '../vendor/keys/bytes.js';
import { PASSWORD, SITE, fakeProvider, harness } from './harness.mjs';
import { STRANGER, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
/** cardafin's own site on the Dev network: the server the wallet is pointed at (the harness leaves the default). */
const CARDAFIN = 'http://localhost:8787';
const OTHER = 'https://other.example';
const hexOf = (address) => toHex(addressBytes(address));
/** The accounts of the "abandon … art" phrase by index, as the wallet derives them. */
const { record: FIVE } = await walletFrom(await identifySecret(PHRASE), { name: 'v', accountsInUse: 5 });
const ACCOUNT = (i) => FIVE.accounts[i];
const slot = async (account, i) => enterpriseAddress(0, await accountView(ACCOUNT(account).xpubHex).hashAt(ROLE.external, i));
const OWN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 12_500_000n } };

async function wallet({ utxos = [OWN] } = {}) {
  const provider = fakeProvider({ addresses: [A0.first], utxos });
  // The fake answers "which addresses carry this stake key" with one list whatever the key: only account 0 has any.
  provider.accountAddresses = async (stake) => (stake === rewardAddress(0, ACCOUNT(0).stakeKeyHashHex) ? provider.addresses : []);
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  return Object.assign(h, { walletId });
}

/** `origin` asks to connect (with CIP-104 unless told not to); the window's answer is `answer`, or what the window had ticked. */
async function connect(h, origin, answer, { cip104 = true } = {}) {
  const call = h.from(origin)('enable', cip104 ? { extensions: [{ cip: 104 }] } : undefined);
  call.catch(() => {});
  const { id } = await h.nextWindow();
  const request = await h.ui('approval', { id });
  const ticked = { inbox: request.view.inbox?.checked === true, shareKeys: request.view.shareKeys?.checked === true, freshAccount: false };
  await h.ui('answer', { id, approve: true, ...ticked, ...answer });
  await call;
  return request.view;
}
const grantOf = async (h, origin) => (await h.ui('state')).sites.find((s) => s.origin === origin).grants[0];
const spares = async (h) => { const w = (await h.stored()).wallets[0]; return [w.next, ...(w.more ?? [])].map((a) => [a.index, a.inbox ?? null]); };

test('the connect window: on already for cardafin\'s own site, off and among the further choices for any other; every account\'s keys always off', async () => {
  const h = await wallet();
  const own = await connect(h, CARDAFIN);
  assert.deepEqual([own.inbox.label, own.inbox.checked, own.inbox.advanced], ['Private payments to your @name', true, false]);
  assert.equal(own.inbox.hint, 'Lets cardafin give each payer a new address, so they cannot see your balance. It cannot spend.');
  assert.deepEqual([own.shareKeys.checked, own.shareKeys.advanced], [false, true]);
  const other = await connect(h, OTHER);
  assert.deepEqual([other.inbox.checked, other.inbox.advanced], [false, true]);
  assert.match(other.inbox.hint, /^Lets other\.example give each payer a new address/);
  const plain = await connect(h, SITE, {}, { cip104: false });
  assert.deepEqual([plain.inbox, plain.shareKeys], [null, null], 'a site that asked for no account key is offered none');
  // A name that only looks like cardafin's is not cardafin.
  const fake = await connect(h, 'https://cardafin.com.pay.example');
  assert.equal(fake.inbox.checked, false);
  assert.equal((await connect(h, 'https://cardafin.com')).inbox.checked, true);
});

test('clicking through on cardafin\'s site: it gets one public key, of an account of its own, with no second window — and nothing of the other accounts', async () => {
  const h = await wallet();
  await h.ui('addAccount', { walletId: h.walletId });
  await h.ui('useAccount', { walletId: h.walletId, account: 0 });
  await connect(h, CARDAFIN);
  const site = h.from(CARDAFIN);
  assert.deepEqual(await site('getExtensions'), [{ cip: 95 }, { cip: 103 }, { cip: 104 }], 'the site is told a key was shared');
  const before = h.opened.length;
  const keys = await site('getAccountPubs');
  assert.equal(h.opened.length, before, 'no window');
  assert.deepEqual(keys, [{ index: 2, publicKeyHex: ACCOUNT(2).xpubHex, rewardAddress: null, receiving: true }]);
  const told = JSON.stringify(keys);
  assert.ok(!told.includes(ACCOUNT(0).xpubHex) && !told.includes(ACCOUNT(1).xpubHex), 'not the key of an account in use');
  assert.deepEqual(await site('getRewardAddresses'), [A0.rewardHex], 'its one account: not the other account in use, and not the receiving account\'s stake address');
  assert.deepEqual([(await grantOf(h, CARDAFIN)).inbox, (await grantOf(h, CARDAFIN)).keys], [2, false]);
  assert.deepEqual(await spares(h), [[2, CARDAFIN]]);
  assert.match((await h.ui('state')).activity[0].detail, /a receiving account of its own \(\/2\)/);
  // Asked again, any time later: the same one account.
  await h.ui('setSettings', { autoLockMinutes: 0 });
  h.advance(86_400_000);
  assert.deepEqual((await site('getAccountPubs')).map((k) => k.index), [2]);
});

test('every optional box left unticked: the site is told no key was shared; asking for keys anyway opens the wallet\'s own question, and a no is an answer', async () => {
  const h = await wallet();
  await connect(h, CARDAFIN, { inbox: false });
  const site = h.from(CARDAFIN);
  assert.deepEqual(await site('getExtensions'), [{ cip: 95 }, { cip: 103 }], 'no 104: a site that looks here first does not ask, and does not wait');
  assert.equal((await grantOf(h, CARDAFIN)).inbox, null);
  assert.deepEqual(await spares(h), [[1, null]], 'no account was set aside');
  const asked = site('getAccountPubs');
  asked.catch(() => {});
  const { id } = await h.nextWindow();
  assert.equal((await h.ui('approval', { id })).kind, 'accountKeys');
  await h.ui('answer', { id, approve: false });
  await assert.rejects(asked, (e) => e.code === -3 && e.info === 'the person declined to share the account public keys');
});

test('the receiving account is that site\'s alone: another site gets another, a site given "every account" is not shown it, and "Add account" passes over it', async () => {
  const h = await wallet();
  await connect(h, CARDAFIN);
  assert.deepEqual(await spares(h), [[1, CARDAFIN]]);
  // A new account — the person's own, or one made for a site — is never the one cardafin holds the key of.
  const grown = await h.ui('addAccount', { walletId: h.walletId });
  assert.deepEqual(grown.wallets[0].accounts.map((a) => a.index), [0, 2]);
  await h.ui('useAccount', { walletId: h.walletId, account: 0 });
  await connect(h, SITE, { freshAccount: true }, { cip104: false });
  assert.deepEqual((await h.ui('state')).wallets[0].accounts.map((a) => a.index), [0, 2, 3]);
  assert.equal((await grantOf(h, SITE)).account, 3);
  assert.deepEqual(await spares(h), [[1, CARDAFIN]]);

  await connect(h, OTHER, { inbox: true });
  assert.deepEqual(await spares(h), [[1, CARDAFIN], [4, OTHER]], 'the next index that is nobody\'s');
  assert.deepEqual((await h.from(OTHER)('getAccountPubs')).map((k) => [k.index, k.publicKeyHex]), [[4, ACCOUNT(4).xpubHex]]);
  assert.deepEqual((await h.from(CARDAFIN)('getAccountPubs')).map((k) => k.index), [1], 'cardafin keeps the one it was given');

  // A site the person gives every account's keys to: the accounts in use, and no receiving account of somebody else.
  const all = 'https://all.example';
  await connect(h, all, { shareKeys: true });
  const shared = await h.from(all)('getAccountPubs');
  assert.ok(shared.some((k) => k.index === 0) && shared.some((k) => k.index === 2) && shared.some((k) => k.index === 3));
  assert.ok(!shared.some((k) => k.index === 1 || k.index === 4), JSON.stringify(shared.map((k) => k.index)));
  const rewards = await h.from(all)('getRewardAddresses');
  for (const i of [1, 4]) assert.ok(!rewards.includes(hexOf(rewardAddress(0, ACCOUNT(i).stakeKeyHashHex))));
  // Disconnected and connected again, cardafin has the same account, not a second one.
  await h.ui('disconnectSite', { origin: CARDAFIN });
  await connect(h, CARDAFIN);
  assert.deepEqual((await h.from(CARDAFIN)('getAccountPubs')).map((k) => k.index), [1]);
});

test('what is paid there is counted in the wallet, and signed for in one window by the site that has only that one key', async () => {
  const paid = { txHash: 'aa'.repeat(32), outputIndex: 0, address: await slot(1, 0), assets: { lovelace: 80_000_000n } };
  const h = await wallet({ utxos: [OWN, paid] });
  await connect(h, CARDAFIN);
  assert.deepEqual(await h.ui('paid', { walletId: h.walletId }), { account: 1, lovelace: '80000000', tokens: 0, known: true });
  const site = h.from(CARDAFIN);
  const hex = tx({ inputs: [{ txHash: paid.txHash, outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 30_000_000n } }, { address: A0.change0, assets: { lovelace: 49_830_000n } }] }).hex;
  const before = h.opened.length;
  const signing = site('signTx', hex, true);
  const { id } = await h.nextWindow();
  const view = (await h.ui('approval', { id })).view;
  const rows = Object.fromEntries(view.rows.map((r) => [r.label, r.lines.map((l) => l.text).join(' ')]));
  assert.match(rows['Signs with'], /Vector \/1 \(where you were paid\)/);
  assert.equal(view.blocked, undefined);
  await h.ui('answer', { id, approve: true });
  assert.match(await signing, /^a1008182582[0-9a-f]+/, 'a witness set with one signature');
  assert.equal(h.opened.length, before + 1, 'one window');
  assert.equal((await h.ui('state')).wallets[0].accounts.length, 1, 'and no account was added by hand');
  // Paid, the account is known as such: a second site still gets one of its own, not this one.
  await connect(h, OTHER, { inbox: true });
  assert.notEqual((await grantOf(h, OTHER)).inbox, 1);
});

test('a backup carries the receiving account: brought back, the money there is still counted and the account is still nobody else\'s', async () => {
  const paid = { txHash: 'bb'.repeat(32), outputIndex: 0, address: await slot(1, 0), assets: { lovelace: 5_000_000n } };
  const h = await wallet({ utxos: [OWN, paid] });
  await connect(h, CARDAFIN);
  await h.ui('addAccount', { walletId: h.walletId });
  const { file } = await h.ui('exportBackup', { password: PASSWORD, backupPassword: 'a backup password' });
  const fresh = await harness({ provider: h.provider });
  await fresh.ui('importBackup', { file, backupPassword: 'a backup password', password: PASSWORD });
  const w = (await fresh.stored()).wallets[0];
  assert.deepEqual(w.accounts.map((a) => a.index), [0, 2]);
  assert.deepEqual([w.next.index, w.next.inbox, w.next.xpubHex], [1, CARDAFIN, ACCOUNT(1).xpubHex]);
  assert.equal((await fresh.ui('paid', { walletId: w.id })).lovelace, '5000000');
  assert.deepEqual((await fresh.ui('addAccount', { walletId: w.id })).wallets[0].accounts.map((a) => a.index), [0, 2, 3]);
});
