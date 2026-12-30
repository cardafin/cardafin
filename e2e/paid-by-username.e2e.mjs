#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Money you were paid is money you can spend, with the real Cardafin Web
// Wallet (extension/) in a real browser:
//
//   * somebody pays @bea; it lands on a one-time address of her wallet's
//     next account, which she never added in the wallet;
//   * the wallet's popup says what she was paid;
//   * she sends some of it on: one click, one wallet window (which says the
//     account that signs is the one she was paid in), no "+ Account";
//   * then staking as transactions the wallet signs: the first pool
//     (registration, deposit, delegation, abstain), rewards taken, stopped;
//   * and a second person, whose phrase was used before (its account /1 holds
//     money): the wallet shares /1 as his and /2 as the next account, what he
//     is paid lands on a one-time address of /2, and he spends out of both.
//
//   node --experimental-strip-types e2e/paid-by-username.e2e.mjs [--base http://localhost:8802] [--shots <folder>]
//
// Without --base it starts a dev console of its own. One browser (hers); the
// payer is a profile driven through the API (e2e/wallets/payer.mjs).
// Needs Playwright (not a dependency of this repo): npm i --no-save playwright

import assert from 'node:assert/strict';
import process from 'node:process';

import { enterpriseAddress } from '../extension/lib/xpub.js';
import { generateMnemonic, mnemonicToEntropy } from '../extension/vendor/keys/bip39.js';
import { toHex } from '../extension/vendor/keys/bytes.js';
import { createHdWallet } from '../extension/vendor/keys/cip30.js';
import { ROLE, hdAccount } from '../extension/vendor/keys/hd.js';
import { TEST_WALLETS } from '../extension/vendor/keys/test-wallets.js';
import { WALLET_PASSWORD, startPerson } from './people.mjs';
import { devServer } from './server.mjs';
import { createPayer } from './wallets/payer.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const shots = arg('shots', '');
const stamp = Date.now().toString(36).slice(-5);
const say = (...a) => console.log(...a);
const DAVE = (await createHdWallet(await mnemonicToEntropy(TEST_WALLETS.find((t) => t.id === 'dave').mnemonic), 0, 0)).paymentAddress;
const utxosAt = async (address) => (await (await fetch(`${base}/testnet/api/utxos`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ addresses: [address] }) })).json()).utxos;
const sumAt = async (address) => (await utxosAt(address)).reduce((n, u) => n + BigInt(u.assets.lovelace ?? 0), 0n);

const bea = await startPerson(base, { name: 'bea', ...(shots ? { shots } : {}) });
try {
  await bea.createWallet('Bea main');
  await bea.signUp(`bea-${stamp}@example.com`, `bea_${stamp}`);
  const state0 = await bea.walletState();
  const walletId = state0.activeWalletId;
  assert.equal(state0.wallets.find((w) => w.id === walletId).accounts.length, 1, 'one account in the wallet');
  say('ok  Bea signed up with the extension; the wallet lists 1 account');

  const payer = await createPayer(base, { walletId: 'heidi', email: `payer-${stamp}@example.com`, username: `payer_${stamp}` });
  const paid = await payer.pay({ username: `bea_${stamp}` }, 80);
  say(`ok  payer paid @bea_${stamp} 80 ADA; oneTime=${paid.oneTime}; landed at ${paid.address.slice(0, 24)}…`);
  assert.equal(paid.oneTime, true, 'our wallet shared its next account: the payment lands privately there');
  assert.equal(await sumAt(paid.address), 80_000_000n);

  // The wallet knows, without anything pressed.
  const ui = (method, params) => bea.popup.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: p }).then((a) => a.value ?? a.error), [method, params]);
  // The wallet caches chain answers for 30 s, and its Home screen has asked already (it shows what was paid to you):
  // so ask once that answer is stale.
  await bea.page.waitForTimeout(31_000);
  const paidView = await ui('paid', { walletId });
  say('    wallet.paid →', JSON.stringify(paidView));
  assert.equal(paidView.lovelace, '80000000');
  await bea.popup.reload();
  await bea.popup.locator('#paid').waitFor();
  const popupSays = await bea.popup.locator('#paid').innerText();
  say('ok  popup says:', JSON.stringify(popupSays));
  assert.match(popupSays, /Paid to you on cardafin[\s\S]*₳80\.00/);
  await bea.shot('popup-paid', bea.popup);
  assert.equal((await bea.walletState()).wallets.find((w) => w.id === walletId).accounts.length, 1, 'still one account: nothing was added by hand');

  // What the site says Bea has, and the wallet's CIP-30 balance.
  await bea.page.bringToFront();
  await bea.page.goto(`${base}/send`);
  await bea.page.locator('#to').waitFor();
  await bea.page.locator('#to').fill(DAVE);
  // A whole address is taken as it is pasted: nothing to click.
  await bea.page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
  say('    Send page, can send:', await bea.page.locator('.sr-can').first().innerText());
  await bea.page.locator('.sr-amount').fill('30');
  await bea.page.locator('#review').click();
  await bea.page.locator('#review-step').waitFor();
  await bea.page.waitForFunction(() => document.querySelector('#sign-status')?.textContent.trim().length > 0);
  const status = (await bea.page.locator('#sign-status').innerText()).trim();
  say('    review says:', JSON.stringify(status));
  assert.match(status, /signs this\. Nothing leaves until it does\./, 'the site knows this wallet signs for the account the money is in');
  await bea.shot('send-review-paid-money');
  const said = await bea.sign(() => bea.page.locator('#sign').click(), { picture: 'approve-spend-paid' });
  say('    wallet window:', JSON.stringify(said.title), '|', said.text.replace(/\s+/g, ' ').slice(0, 400));
  assert.match(said.text, /Signs with\s+Bea main \/1 \(where you were paid\)/);
  await bea.page.locator('#done').waitFor();
  assert.equal(await sumAt(DAVE), 30_000_000n, 'Dave got it');
  assert.equal((await bea.walletState()).wallets.find((w) => w.id === walletId).accounts.length, 1, 'and still no account was added by hand');
  say('ok  Bea spent 30 of the 80 ADA she was paid: one click, one wallet window, no "+ Account"');
  await bea.shot('send-done');

  // ---- staking, as transactions the extension signs (Dev network) ------------------------------
  const account0 = (await bea.walletState()).wallets.find((w) => w.id === walletId).accounts[0];
  const fund = await fetch(`${base}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ address: account0.paymentAddress, ada: 50 }) });
  assert.equal(fund.status, 200);
  const wallets = (await bea.get('/v1/accounts/wallets')).wallets;
  await bea.page.goto(`${base}/wallet?id=${encodeURIComponent(wallets[0].id)}&show=${account0.stakeAddress}`);
  await bea.page.getByRole('heading', { name: 'Staking' }).waitFor();
  await bea.page.getByRole('button', { name: 'Choose a pool' }).click();
  const dialog = bea.page.getByRole('dialog');
  await dialog.waitFor();
  say('    pool window says:', JSON.stringify((await dialog.locator('p').allInnerTexts()).slice(0, 2)));
  await bea.shot('choose-pool');
  const chosen = await bea.sign(() => dialog.getByRole('button', { name: 'Choose', exact: true }).first().click(), { picture: 'approve-first-pool' });
  say('    wallet window:', JSON.stringify(chosen.title), '|', chosen.text.replace(/\s+/g, ' ').slice(0, 600));
  await bea.page.locator('.toast, [role=status]').first().waitFor().catch(() => {});
  await bea.page.getByRole('button', { name: 'Change pool' }).waitFor();
  const acct = async () => (await (await fetch(`${base}/testnet/api/account?stake=${account0.stakeAddress}`)).json());
  let a = await acct();
  say('ok  first pool chosen through the extension:', JSON.stringify({ registered: a.registered, poolId: a.poolId?.slice(0, 16), drep: a.drep }));
  assert.equal(a.registered, true);
  assert.ok(a.poolId);
  await bea.shot('staked');

  // Rewards: the test network pays them at an epoch change.
  for (let i = 0; i < 4; i += 1) await fetch(`${base}/testnet/api/epoch`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: '{}' });
  a = await acct();
  say('    rewards after four epochs:', a.rewards);
  if (BigInt(a.rewards) > 0n) {
    await bea.page.reload();
    await bea.page.locator('#take-rewards').waitFor();
    const took = await bea.sign(() => bea.page.locator('#take-rewards').click(), { picture: 'approve-take-rewards' });
    say('    wallet window:', JSON.stringify(took.title), '|', took.text.replace(/\s+/g, ' ').slice(0, 400));
    await bea.page.waitForFunction(() => !document.querySelector('#take-rewards'));
    a = await acct();
    assert.equal(BigInt(a.rewards), 0n);
    say('ok  rewards taken through the extension');
  } else say('--  no rewards on the test network for this account: Take rewards not exercised in the browser');

  await bea.page.getByRole('button', { name: 'Change pool' }).click();
  await dialog.waitFor();
  const stopped = await bea.sign(() => dialog.getByRole('button', { name: 'Stop staking' }).click(), { picture: 'approve-stop' });
  say('    wallet window:', JSON.stringify(stopped.title), '|', stopped.text.replace(/\s+/g, ' ').slice(0, 400));
  await bea.page.getByRole('button', { name: 'Choose a pool' }).waitFor();
  a = await acct();
  assert.equal(a.registered, false);
  say('ok  staking stopped through the extension; deposit back');
  say('problems:', JSON.stringify(bea.problems));
} catch (error) {
  await bea.shot('FAILED');
  await bea.shot('FAILED-popup', bea.popup);
  console.error('FAILED', error);
  process.exitCode = 1;
} finally {
  await bea.close();
}

// ---- a phrase that was used before: the wallet's next account is not new ---------------------------
//
// Cy's recovery phrase was used in another wallet: its account /1 holds ₳40. In this wallet one account is in
// use, so /1 is "the next account", and it is not unused. The wallet looks on, shares /1 as Cy's own and /2 as
// the next one; cardafin lists /1 with its money and has payments to @cy land on one-time addresses of /2; and
// the wallet signs for both without "+ Account".
const cy = process.exitCode ? null : await startPerson(base, { name: 'cy', ...(shots ? { shots } : {}) });
try {
  if (cy) {
    const phrase = await generateMnemonic(24);
    const entropy = await mnemonicToEntropy(phrase);
    const old = await createHdWallet(entropy, 1, 0);
    const fundOld = await fetch(`${base}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ address: old.paymentAddress, ada: 40 }) });
    assert.equal(fundOld.status, 200);
    const cyUi = (method, params) => cy.popup.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: p }).then((a) => a.value ?? a.error), [method, params]);
    // A new install keeps no key without a password: set it first, as the popup's first screen does.
    await cyUi('setPassword', { password: WALLET_PASSWORD });
    const imported = await cyUi('importWallet', { text: phrase, name: 'Cy old' });
    assert.ok(imported.walletId, JSON.stringify(imported));
    await cyUi('setSettings', { devServer: base });
    await cy.popup.reload();
    await cy.signUp(`cy-${stamp}@example.com`, `cy_${stamp}`);
    assert.equal((await cy.walletState()).wallets.find((w) => w.id === imported.walletId).accounts.length, 1, 'one account in use in the wallet');

    const mine = (await cy.get('/v1/accounts/wallets')).wallets[0];
    say('    cardafin lists:', JSON.stringify(mine.stakeAccounts.map((a) => ({ account: a.accountIndex, yours: a.yours, lovelace: a.lovelace }))), 'available:', JSON.stringify(mine.available.map((a) => a.accountIndex)));
    assert.deepEqual(mine.stakeAccounts.map((a) => [a.accountIndex, a.yours, String(a.lovelace)]), [[0, true, '0'], [1, true, '40000000']], 'the account used before is listed as Cy\'s, with its money');
    assert.deepEqual(mine.available.map((a) => a.accountIndex), [2], 'and the first unused account after it is the spare');
    say('ok  Cy signed up with a phrase whose account /1 was used: cardafin lists /0 and /1 as his, and /2 is the next');

    const payer2 = await createPayer(base, { walletId: 'ivan', email: `payer2-${stamp}@example.com`, username: `payer2_${stamp}` });
    const paidCy = await payer2.pay({ username: `cy_${stamp}` }, 25);
    const slot0 = enterpriseAddress(0, toHex((await (await hdAccount(entropy, 2)).key(ROLE.external, 0)).keyHash));
    say(`ok  payer paid @cy_${stamp} 25 ADA; oneTime=${paidCy.oneTime}; landed at ${paidCy.address.slice(0, 24)}…`);
    assert.equal(paidCy.oneTime, true, 'privately, though the next account was used');
    assert.equal(paidCy.address, slot0, 'on one-time address #0 of account /2: an address this wallet holds the key of');
    assert.equal(await sumAt(slot0), 25_000_000n);

    // He sends ₳60 on: more than either account holds, so both give, and the wallet signs for both.
    const daveBefore = await sumAt(DAVE);
    await cy.page.bringToFront();
    await cy.page.goto(`${base}/send`);
    await cy.page.locator('#to').waitFor();
    await cy.page.locator('#to').fill(DAVE);
    await cy.page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
    say('    Send page, can send:', await cy.page.locator('.sr-can').first().innerText());
    await cy.page.locator('.sr-amount').fill('60');
    await cy.page.locator('#review').click();
    await cy.page.locator('#review-step').waitFor();
    await cy.page.waitForFunction(() => document.querySelector('#sign-status')?.textContent.trim().length > 0);
    const cyStatus = (await cy.page.locator('#sign-status').innerText()).trim();
    say('    review says:', JSON.stringify(cyStatus));
    assert.match(cyStatus, /signs this\. Nothing leaves until it does\./, 'the site knows this wallet signs for both accounts');
    await cy.shot('send-review-used-and-paid');
    const cySaid = await cy.sign(() => cy.page.locator('#sign').click(), { picture: 'approve-spend-used-and-paid' });
    say('    wallet window:', JSON.stringify(cySaid.title), '|', cySaid.text.replace(/\s+/g, ' ').slice(0, 400));
    assert.match(cySaid.text, /Signs with\s+Cy old \/1 \(used before\), Cy old \/2 \(where you were paid\)/);
    await cy.page.locator('#done').waitFor();
    assert.equal(await sumAt(DAVE), daveBefore + 60_000_000n, 'Dave got it');
    assert.equal(await sumAt(slot0), 0n, 'what he was paid was spent');
    assert.equal((await cy.walletState()).wallets.find((w) => w.id === imported.walletId).accounts.length, 1, 'and no account was added by hand');
    say('ok  Cy spent ₳60 out of the account used before and the one he was paid in: one wallet window, no "+ Account"');
    say('problems:', JSON.stringify(cy.problems));
  }
} catch (error) {
  await cy.shot('FAILED');
  await cy.shot('FAILED-popup', cy.popup);
  console.error('FAILED', error);
  process.exitCode = 1;
} finally {
  await cy?.close();
  await server.stop();
}
