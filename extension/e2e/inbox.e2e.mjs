// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Private payments to your @name", with the real extension and the real
// cardafin site (its own sign-up page, on a dev server):
//
//   * a person signs up and clicks through the wallet's connect window as it
//     comes. The site gets ONE public key — of a receiving account the wallet
//     keeps for it — and no window more;
//   * somebody pays their @name: it lands on a one-time address of that
//     account, which the person never added in the wallet;
//   * the wallet's Home says what was paid, and the person spends some of it:
//     one wallet window, which says which account signs;
//   * and a second person, who unticks every optional box: the site's page
//     does not wait for anything, and what the wallet answers then is written
//     down here.
//
//   node --test --test-concurrency=1 extension/e2e/inbox.e2e.mjs
//
// The payer is a profile driven through the API (e2e/wallets/payer.mjs). The
// site's pages are used as they are; their selectors are the ones e2e/people.mjs uses.
// One browser at a time. Only made-up money.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';

import { devServer } from '../../e2e/server.mjs';
import { createPayer } from '../../e2e/wallets/payer.mjs';
import { ROLE, accountView, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { createHdWallet } from '../vendor/keys/cip30.js';
import { mnemonicToEntropy } from '../vendor/keys/bip39.js';
import { TEST_WALLETS } from '../vendor/keys/test-wallets.js';
import { firstRun, launch, press, uiCall, useDevServer, walletState } from './driver.mjs';

const server = await devServer(process.env.WALLET_E2E_BASE);
const BASE = server.base;
const HOST = BASE.replace(/^https?:\/\//, '');
const SHOTS = process.env.WALLET_E2E_SHOTS ?? null;
const PASSWORD = 'correct horse battery staple';
const stamp = Date.now().toString(36).slice(-5);
const DAVE = (await createHdWallet(await mnemonicToEntropy(TEST_WALLETS.find((t) => t.id === 'dave').mnemonic), 0, 0)).paymentAddress;
const sumAt = async (address) => (await (await fetch(`${BASE}/testnet/api/utxos`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ addresses: [address] }) })).json()).utxos.reduce((n, u) => n + BigInt(u.assets.lovelace ?? 0), 0n);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const picture = async (page, name) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `inbox-${name}.png`) }); };

let wallet;
after(async () => {
  await wallet?.close();
  await server.stop();
});

/** A new person in a new browser: a wallet made in the popup, then the site's sign-up as far as the wallet's connect window. */
async function arrive(name, email) {
  // One browser at a time: one left open by a test that failed is closed first.
  await wallet?.close().catch(() => {});
  wallet = await launch({ scale: 2 });
  const popup = await wallet.popup();
  await firstRun(popup, { password: PASSWORD, name });
  await useDevServer(popup, BASE);
  await popup.click('#tab-home');
  const page = await wallet.context.newPage();
  page.on('pageerror', (e) => process.stderr.write(`site error: ${e.message}\n`));
  await page.goto(`${BASE}/signin`);
  await page.locator('#email').fill(email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#code').fill('111111');
  await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
  const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
  await pick.waitFor();
  const connect = await wallet.approval(() => pick.click());
  return { popup, page, connect };
}

/** From the connect window to a profile with a username: yes, then the sign-in message, then the name. */
async function finish({ page, connect }, username) {
  await connect.locator('#approve:enabled').waitFor();
  const message = await wallet.approval(() => connect.locator('#approve').click());
  await press(message);
  await page.getByRole('heading', { name: 'One last thing' }).waitFor({ timeout: 20_000 });
  await page.locator('#username').fill(username);
  await page.getByText(`@${username} is free.`).waitFor();
  await page.getByRole('button', { name: 'Take this username' }).click();
  await page.waitForURL(`${BASE}/`);
}
const windowsOpen = () => wallet.context.pages().filter((p) => p.url().includes('/ui/approve.html')).length;
const fromSite = (page, fn) => page.evaluate(fn);

test('clicking through: the site is given one receiving account\'s key; a payment to the @name lands on a one-time address of it; the wallet shows it and spends it in one window', async () => {
  const person = await arrive('Bea main', `bea-${stamp}@example.com`);
  const { popup, page, connect } = person;
  assert.equal(await connect.locator('#title').textContent(), `Connect to ${HOST}?`);
  assert.equal(await connect.locator('#inbox').isChecked(), true, 'on already, for cardafin\'s own site');
  assert.equal(await connect.locator('#inbox').isVisible(), true);
  assert.match(await connect.locator('label:has(#inbox)').innerText(), /Private payments to your @name\s+Lets cardafin give each payer a new address, so they cannot see your balance\. It cannot spend\./);
  assert.equal(await connect.locator('#share-keys').isVisible(), false, 'every account\'s keys: folded away');
  assert.equal(await connect.locator('#share-keys').isChecked(), false);
  await picture(connect, 'connect-defaults');
  await finish(person, `bea_${stamp}`);
  assert.equal(windowsOpen(), 0, 'no window was left waiting');

  const told = await fromSite(page, async () => {
    const api = await window.cardano.cardafin.enable();
    return { extensions: await api.getExtensions(), keys: await api.experimental.getAccountPubs(), rewards: await api.getRewardAddresses() };
  });
  assert.equal(windowsOpen(), 0, 'asking for the keys it was given opens nothing');
  assert.deepEqual(told.extensions, [{ cip: 95 }, { cip: 103 }, { cip: 104 }]);
  assert.equal(told.keys.length, 1);
  assert.deepEqual([told.keys[0].index, told.keys[0].rewardAddress, told.keys[0].receiving], [1, null, true]);
  assert.equal(told.rewards.length, 1, 'one stake address: the account it signed in with');
  const state0 = await walletState(popup);
  const mine = state0.wallets[0];
  assert.equal(mine.accounts.length, 1, 'one account in the wallet');
  assert.notEqual(told.keys[0].publicKeyHex, (await uiCall(popup, 'accountKey', { walletId: mine.id, account: 0 })).value.hex, 'not the key of the account in use');
  assert.deepEqual(state0.sites[0].grants.map((g) => [g.account, g.inbox, g.keys]), [[0, 1, false]]);

  // The server has the receiving account ("available"), and says payments by name are private.
  const server0 = await page.evaluate(async () => ({ wallets: (await fetch('/v1/accounts/wallets').then((r) => r.json())).wallets, receiving: (await fetch('/v1/accounts/receiving').then((r) => r.json())).receiving }));
  assert.deepEqual(server0.wallets[0].available.map((a) => a.accountIndex), [1]);
  assert.deepEqual(server0.wallets[0].stakeAccounts.map((a) => [a.hasAccountKey, a.linked]), [[false, true]], 'the account in use is known by its stake address alone: its key was not shared');
  assert.equal(server0.receiving.private, true);

  const payer = await createPayer(BASE, { walletId: 'heidi', email: `payer-${stamp}@example.com`, username: `payer_${stamp}` });
  // As the server stands on the day of this test, it refuses a payment by name ("cannot be paid yet") while it holds
  // neither the key nor an address of the account in use — although the receiving account is there and the payment
  // would land in it. The site's Receive page mends that by handing over one address of the wallet; so does this.
  // (Reported to the server's builders: with a receiving account available nothing more should be needed.)
  let handed = false;
  const paid = await payer.pay({ username: `bea_${stamp}` }, 80).catch(async (error) => {
    if (error?.details?.reason !== 'cannot-receive') throw error;
    handed = true;
    const given = await page.evaluate((receiveAddress) => fetch('/v1/accounts/receiving', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ receiveAddress }) }).then((r) => r.status), mine.accounts[0].paymentAddress);
    assert.equal(given, 200);
    return payer.pay({ username: `bea_${stamp}` }, 80);
  });
  process.stdout.write(`# clicking through: the server ${handed ? 'needed an address of the account in use before it took a payment by name' : 'took a payment by name at once'}\n`);
  assert.equal(paid.oneTime, true, 'the payer was given an address for this one payment');
  const view = accountView(told.keys[0].publicKeyHex);
  const slots = [];
  for (let i = 0; i < 5; i += 1) slots.push(enterpriseAddress(0, await view.hashAt(ROLE.external, i)));
  assert.ok(slots.includes(paid.address), 'and it is an address of the receiving account, with no stake key in it');
  assert.notEqual(paid.address, mine.accounts[0].paymentAddress);
  assert.equal(await sumAt(paid.address), 80_000_000n);
  // The payer sees an address that holds this payment and nothing else: not what the account in use holds.
  assert.equal(await sumAt(mine.accounts[0].paymentAddress), 0n);

  // The wallet keeps what it read from the chain for 30 seconds, and its Home has asked already.
  await popup.waitForTimeout(31_000);
  await popup.bringToFront();
  await popup.reload();
  await popup.locator('#paid').waitFor();
  assert.match(await popup.locator('#paid').innerText(), /Paid to you on cardafin[\s\S]*₳80\.00/);
  await picture(popup, 'home-paid');
  await popup.click('#tab-more');
  await popup.click('#more-sites');
  assert.match(await popup.locator('#sites [data-mark="inbox"]').innerText(), /Private payments/);

  // Spending it: the site builds the payment out of what was paid (it knows that account by the key it was given), the wallet signs in one window.
  // (The site knows the account in use by its stake address alone, so, as its Send page does, it is handed an address of the wallet's for the change.)
  const quote = await page.evaluate(([to, changeAddress, from]) => fetch('/v1/accounts/send/quote', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: { address: to }, amounts: { lovelace: '30000000' }, changeAddress, payFrom: [from] }) }).then((r) => r.json()), [DAVE, mine.accounts[0].paymentAddress, rewardAddress(0, await view.stakeHash())]);
  assert.match(quote.txHex ?? JSON.stringify(quote), /^[0-9a-f]+$/);
  const before = await sumAt(DAVE);
  const win = await wallet.approval(() => page.evaluate((q) => {
    window.__spent = window.cardano.cardafin.enable()
      .then((api) => api.signTx(q.txHex, true))
      .then((witnessSetHex) => fetch('/v1/accounts/send/submit', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: q.id, witnessSetHex }) }).then((r) => r.json()))
      .then((ok) => ({ ok }), (e) => ({ error: e?.info ?? e?.message ?? String(e) }));
  }, quote));
  assert.equal(await win.locator('#title').textContent(), 'Pay ₳30.00');
  assert.match(await win.locator('#details').innerText(), /Signs with\s+Bea main \/1 \(where you were paid\)/);
  assert.equal(await win.locator('#blocked').count(), 0);
  await picture(win, 'approve-spend-paid');
  await press(win);
  const spent = await page.evaluate(() => window.__spent);
  assert.match(spent.ok?.txHash ?? JSON.stringify(spent), /^[0-9a-f]{64}$/);
  assert.equal(windowsOpen(), 0, 'one window, and it is gone');
  assert.equal((await sumAt(DAVE)) - before, 30_000_000n, 'the payment arrived');
  assert.equal((await walletState(popup)).wallets[0].accounts.length, 1, 'and still no account was added by hand');
  assert.deepEqual(wallet.requests.pages, []);
  await wallet.close();
  wallet = null;
});

test('every optional box unticked: the site\'s page does not wait; the wallet says no key was shared, and payments then land on an ordinary address', async () => {
  const person = await arrive('Cal main', `cal-${stamp}@example.com`);
  const { popup, page, connect } = person;
  await connect.uncheck('#inbox');
  await connect.locator('#more-choices summary').click();
  assert.equal(await connect.locator('#share-keys').isChecked(), false);
  assert.equal(await connect.locator('#fresh-account').isChecked(), false);
  await picture(connect, 'connect-nothing-ticked');
  await finish(person, `cal_${stamp}`);
  assert.equal(windowsOpen(), 0, 'no second window, and the page went on to the profile');
  assert.equal(new URL(page.url()).pathname, '/');

  const told = await fromSite(page, async () => {
    const api = await window.cardano.cardafin.enable();
    return { extensions: await api.getExtensions(), rewards: (await api.getRewardAddresses()).length };
  });
  assert.deepEqual(told, { extensions: [{ cip: 95 }, { cip: 103 }], rewards: 1 }, 'what the wallet answers: no 104, one stake address');
  const state = await walletState(popup);
  assert.deepEqual(state.sites[0].grants.map((g) => [g.account, g.inbox, g.keys]), [[0, null, false]]);
  // A site that asks for the keys all the same gets the wallet's own question, and a no is an answer, not a wait.
  const ask = await wallet.approval(() => page.evaluate(() => { window.__keys = window.cardano.cardafin.enable().then((api) => api.experimental.getAccountPubs()).then((k) => ({ keys: k }), (e) => ({ error: e })); }));
  assert.match(await ask.locator('#title').textContent(), /^Let .+ see all of Cal main\?$/);
  await press(ask, '#reject');
  assert.deepEqual(await page.evaluate(() => window.__keys), { error: { code: -3, info: 'the person declined to share the account public keys' } });

  const payer = await createPayer(BASE, { walletId: 'grace', email: `payer2-${stamp}@example.com`, username: `payer2_${stamp}` });
  const paid = await payer.pay({ username: `cal_${stamp}` }, 12);
  const account = state.wallets[0].accounts[0];
  process.stdout.write(`# with nothing ticked, a payment to the @name: oneTime=${JSON.stringify(paid.oneTime)}, to the account's own first address=${paid.address === account.paymentAddress}\n`);
  assert.notEqual(paid.oneTime, true, 'not a one-time address: the site has no key to make one from');
  assert.equal(await sumAt(paid.address), 12_000_000n);
});
