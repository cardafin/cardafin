// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The real extension, loaded into Chromium and clicked through, against a
// running cardafin dev server: a new install (the password first, then the
// recovery phrase shown once and checked, then a name), what is on disk (one
// encrypted record: no name, address, key or site in clear), lock and unlock
// and the wait after wrong passwords, what locks it (Chrome stopping the
// worker, the screen locking, the lock command), the recovery phrase again
// only after the password, the test wallets, the network and where the wallet
// reads from, a site connecting (what it may do, an account of its own),
// signing in, a payment, several transactions in one window, a daily limit, a
// yes that comes too quickly, a no, requests while locked, the queue,
// disconnecting, removing a wallet by typing its name — and that no page of
// the wallet asks anything of anywhere outside its own package.
//
// What the wallet does by itself (Send, coins, staking, backup, watch-only,
// signing for another computer) is in features.e2e.mjs.
//
// The site here is a bare page of the dev server driven through its public
// API (/v1): the test does not depend on the website's own pages.
//
//   node --test --test-concurrency=1 extension/e2e/wallet.e2e.mjs
//
//   WALLET_E2E_BASE       a dev console that is already running (default: it starts a fresh one for itself)
//   WALLET_E2E_SHOTS      where pictures go (default: none are taken)
//   WALLET_E2E_EMAIL      the profile's email (default wallet-builder@example.com)
//   WALLET_E2E_EXTENSION  another copy of the extension to load (default: extension/)
//   E2E_HEADED=1          show the browser
//
// Playwright is not a dependency of this repo: npm i --no-save playwright.
// Only test wallets and made-up money: nothing here touches a real network.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { devServer } from '../../e2e/server.mjs';
import { addressBytes } from '../vendor/keys/cip30.js';
import { EXTENSION, ROOT, firstRun, launch, openPlace, press, showDetails, tryUnlock, useDevServer, walletState } from './driver.mjs';

const server = await devServer(process.env.WALLET_E2E_BASE);
const BASE = server.base;
const SITE = BASE.replace(/^https?:\/\//, '');
const EMAIL = process.env.WALLET_E2E_EMAIL ?? 'wallet-builder@example.com';
const SHOTS = process.env.WALLET_E2E_SHOTS ?? null;
const PASSWORD = 'correct horse battery staple';
const VERSION = JSON.parse(readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version;

let wallet;
let popup;
let site;
let words;
let shot = 0;

const picture = async (page, name) => {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: path.join(SHOTS, `${String(shot).padStart(2, '0')}-${name}.png`) });
};
const ui = (page, method, params = {}) => page.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: p }), [method, params]);
const screen = (name) => popup.locator(`main[data-screen="${name}"]`);
const reloadPopup = async () => { await popup.reload(); await popup.locator('main.main').waitFor(); };

/**
 * What is on disk says that a wallet exists and no more: the vault's parameters, the network, a few settings and one
 * encrypted record. Nothing that names the person: no wallet name, address, stake address, public key or site.
 * `known`: everything the test knows the wallet holds at this moment.
 */
const known = { names: ['Savings'], addresses: [], keys: [], origins: [] };
async function onDisk(whenSaid) {
  const raw = await popup.evaluate(() => chrome.storage.local.get(null));
  const stored = JSON.stringify(raw);
  assert.deepEqual(Object.keys(raw), ['wallet'], 'one key in storage');
  assert.deepEqual(Object.keys(raw.wallet).filter((k) => k !== 'tries').sort(), ['box', 'network', 'settings', 'v', 'vault'], `what is in clear, ${whenSaid}`);
  assert.deepEqual(Object.keys(raw.wallet.tries ?? {}).filter((k) => !['failed', 'notBefore'].includes(k)), [], 'wrong passwords are counted, and nothing else');
  assert.deepEqual(Object.keys(raw.wallet.box).sort(), ['ct', 'iv'], 'the private part is one encrypted record');
  assert.ok(Number(raw.wallet.vault.kdf.iterations) >= 600_000, 'the password is stretched: PBKDF2, 600,000 rounds or more');
  assert.ok(!stored.includes('"plain"') && !stored.includes(PASSWORD), 'no plain key and no password on disk');
  if (words) assert.ok(!stored.includes(words.slice(0, 4).join(' ')) && !words.slice(0, 6).every((w) => stored.includes(`"${w}"`)), 'the phrase is not on disk');
  // The settings are in clear and say where the Dev server is: everything else is looked through.
  const outside = stored.replace(JSON.stringify(raw.wallet.settings), '');
  for (const text of [...known.names, ...known.addresses, ...known.keys, ...known.origins]) assert.ok(!outside.includes(text), `"${text.slice(0, 24)}…" is not on disk in clear, ${whenSaid}`);
  for (const marker of ['addr_test1', 'stake_test1', 'acct_xvk', 'xpubHex', 'stakeKeyHashHex', '"wallets"', '"sites"', '"activity"', '"book"', 'localhost', 'https://']) assert.ok(!outside.includes(marker), `nothing like ${marker} on disk outside the settings, ${whenSaid}`);
}

before(async () => {
  const res = await fetch(`${BASE}/dev/config`).catch(() => undefined);
  if (!res?.ok) throw new Error(`no cardafin dev server at ${BASE}: start one with CARDAFIN_HTTP_PORT=${new URL(BASE).port} CARDAFIN_DEV_DB=:memory: npm run console`);
  // A profile with an email and Alice's wallet on it, made through the public API as a person would.
  try {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'link-test-wallets.mjs'), '--email', EMAIL, '--wallets', 'alice', '--base', BASE], { stdio: 'pipe' });
  } catch {
    // Already linked on this server, from an earlier run: fine.
  }
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  wallet = await launch({ scale: 2 });
  popup = await wallet.popup();
});

after(async () => {
  await wallet?.close();
  await server.stop();
  if (SHOTS) process.stdout.write(`pictures: ${SHOTS}\n`);
});

test('a new install asks for a password first: no wallet can be made without one', async () => {
  await screen('password').waitFor();
  assert.equal(await popup.locator('h1').textContent(), 'Choose a password');
  assert.deepEqual(await popup.locator('ol.stepper li').allTextContents(), ['Password', 'Recovery phrase', 'Name']);
  assert.equal(await popup.locator('ol.stepper li[aria-current="step"]').textContent(), 'Password');
  assert.equal(await popup.locator('#ver').textContent(), VERSION, 'the version in the manifest');
  assert.equal(await popup.locator('#network').inputValue(), 'dev');
  assert.match(await popup.locator('#source').textContent(), /^localhost:\d+$/, 'the host the wallet reads from is always in sight');
  assert.equal(await popup.getByText('For test money only').count(), 0);
  const state = await walletState(popup);
  assert.equal(state.passwordRequired, true);
  const made = await ui(popup, 'createWallet', { name: 'No password', words: [...Array(23).fill('abandon'), 'art'] });
  assert.equal(made.ok, false);
  assert.equal(made.error.code, 'PASSWORD_REQUIRED');
  await picture(popup, 'first-run-password');
});

test('the password: too short and not-the-same are said; then the 24 words, checked; then a name; the wallet is there, encrypted', async () => {
  await popup.fill('#new-password', 'short');
  await popup.locator('#strength', { hasText: 'At least 8 characters.' }).waitFor();
  await popup.fill('#confirm-password', 'short');
  await popup.click('#password-next');
  assert.equal(await popup.locator('#error').textContent(), 'Use a password of at least 8 characters.');
  await popup.fill('#new-password', 'password');
  await popup.locator('#strength', { hasText: /^Weak/ }).waitFor();
  assert.equal(await popup.locator('.meter i[data-on]').count(), 1, 'the wallet\'s own score, as bars');
  await popup.fill('#new-password', PASSWORD);
  await popup.locator('#strength', { hasText: 'Strong.' }).waitFor();
  assert.equal(await popup.locator('.meter i[data-on]').count(), 4);
  await popup.fill('#confirm-password', `${PASSWORD}?`);
  await popup.click('#password-next');
  assert.equal(await popup.locator('#error').textContent(), 'The two passwords are not the same.');
  assert.equal((await walletState(popup)).hasPassword, false);

  await popup.fill('#new-password', PASSWORD);
  await popup.fill('#confirm-password', PASSWORD);
  await popup.click('#password-next');
  await screen('add-words').locator('ol.words li').nth(23).waitFor();
  assert.equal(await popup.locator('ol.stepper li[aria-current="step"]').textContent(), 'Recovery phrase');
  words = await popup.locator('ol.words li').allTextContents();
  assert.equal(words.length, 24);
  const before = await walletState(popup);
  assert.equal(before.hasPassword, true);
  assert.equal(before.wallets.length, 0, 'nothing is stored until the words are confirmed and the wallet is named');
  await picture(popup, 'first-run-recovery-phrase');

  await popup.click('#words-next');
  await screen('add-check').waitFor();
  const asked = await popup.locator('.three label').allTextContents();
  assert.equal(asked.length, 3);
  assert.equal(new Set(asked).size, 3);
  for (const input of await popup.locator('.three input').all()) await input.fill('wrong');
  await popup.click('#check-next');
  await popup.getByText('Those are not the words at those places.').waitFor();
  await screen('add-check').waitFor();
  for (const label of asked) {
    const n = Number(label.replace('Word ', ''));
    await popup.fill(`#w${n - 1}`, words[n - 1]);
  }
  await popup.click('#check-next');
  await screen('add-name').waitFor();
  assert.equal(await popup.locator('ol.stepper li[aria-current="step"]').textContent(), 'Name');
  await popup.fill('#name', 'Savings');
  await popup.click('#finish');
  await screen('home').waitFor();
  assert.equal(await popup.locator('#said').textContent(), 'Wallet created.');
  assert.equal(await popup.locator('#wallet-name').textContent(), 'Savings');
  assert.equal(await popup.locator('#accounts').count(), 0, 'one account: the list of accounts is not shown');
  assert.equal(await popup.locator('#balance #go-receive').count(), 1);
  assert.equal(await popup.locator('#balance #go-send').count(), 1);
  assert.deepEqual(await popup.locator('.tabs [role="tab"]').allTextContents(), ['Home', 'Receive', 'Send', 'Activity', 'Settings', 'More']);

  await onDisk('with the wallet unlocked');
  const session = JSON.stringify(await popup.evaluate(() => chrome.storage.session.get(null)));
  assert.ok(!session.includes(words.slice(0, 4).join(' ')) && !session.includes(PASSWORD));
  await picture(popup, 'home-new-wallet');
});

test('receive: a new address each time, whole, with a QR code of it; the details are there only when asked for', async () => {
  const state = await walletState(popup);
  known.addresses.push(state.wallets[0].accounts[0].paymentAddress, state.wallets[0].accounts[0].stakeAddress);
  known.keys.push((await ui(popup, 'accountKey', { walletId: state.wallets[0].id, account: 0 })).value.acctXvk);
  // Nothing answers where the Dev network is looked for: the first address is shown, and said to be that.
  assert.equal((await ui(popup, 'setSettings', { devServer: 'http://localhost:9' })).ok, true);
  await reloadPopup();
  await popup.click('#go-receive');
  await screen('receive').waitFor();
  await popup.locator('#receive-offline').waitFor();
  assert.equal(await popup.locator('#address-full').textContent(), state.wallets[0].accounts[0].paymentAddress);
  assert.match(await popup.locator('#receive-offline').innerText(), /^Could not reach localhost:9, so this is the account’s first address, not a new one\./);
  await popup.click('#tab-home');
  assert.match(await popup.locator('#balance-failed').innerText(), /^Could not reach localhost:9\. Nothing is shown rather than a wrong number\.$/);
  await useDevServer(popup, BASE);
  await popup.click('#tab-receive');
  await popup.locator('#receive-say').waitFor();
  const first = await popup.locator('#address-full').textContent();
  assert.match(first, /^addr_test1q[0-9a-z]{90,}$/);
  assert.ok(await popup.locator('svg#qr path').getAttribute('d'));
  assert.equal(await popup.locator('#receive-details').count(), 0, 'no path, no private switch, no label for someone who did not ask');
  await popup.click('#new-address');
  await popup.waitForFunction((a) => document.querySelector('#address-full')?.textContent && document.querySelector('#address-full').textContent !== a, first);
  const second = await popup.locator('#address-full').textContent();
  known.addresses.push(first, second);
  const listed = (await ui(popup, 'addresses')).value.addresses.map((a) => a.address);
  assert.ok(listed.includes(first) && listed.includes(second), 'both are addresses of this account');
  await picture(popup, 'receive');

  await showDetails(popup, true);
  await popup.click('#tab-receive');
  await popup.locator('#receive-details').waitFor();
  assert.match(await popup.locator('#receive-path').textContent(), /^m\/1852'\/1815'\/0'\/0\/\d+$/);
  await popup.locator('#private').setChecked(true);
  await popup.locator('#is-private').waitFor();
  const hidden = await popup.locator('#address-full').textContent();
  assert.match(hidden, /^addr_test1v[0-9a-z]{50,}$/, 'an address with no stake part');
  assert.match(await popup.locator('#receive-warnings').textContent(), /nothing ties it to your other addresses/);
  known.addresses.push(hidden);
  await popup.fill('#receive-label', 'From the market');
  await popup.click('#receive-label-save');
  await popup.locator('#said', { hasText: 'Label saved.' }).waitFor();
  known.names.push('From the market');
  await picture(popup, 'receive-details');
  await showDetails(popup, false);
  await onDisk('after addresses were handed out and one was labelled');
});

test('lock; a wrong password stays locked; after three, "Try again in … s"; the right one unlocks', async () => {
  await popup.click('#tab-settings');
  await popup.click('#lock');
  await screen('locked').waitFor();
  assert.deepEqual((await walletState(popup)).wallets, [], 'a locked wallet tells its own popup nothing');
  assert.equal(await popup.locator('.tabs').count(), 0);
  await onDisk('locked');
  assert.deepEqual(await popup.evaluate(() => chrome.storage.session.get(null).then((s) => Object.keys(s).filter((k) => k !== 'asks'))), [], 'no key in memory storage while locked');
  for (const method of ['assets', 'coins', 'addresses', 'history', 'contacts', 'providerInfo', 'receiveAddress']) assert.equal((await ui(popup, method)).error?.code, 'LOCKED', `${method} is refused while locked`);
  await picture(popup, 'locked');
  for (let i = 0; i < 3; i += 1) {
    await tryUnlock(popup, 'not the password');
    assert.match(await popup.locator('#error').textContent(), /^That password is not right\./);
  }
  await popup.locator('#wait:not([hidden])').waitFor();
  assert.match(await popup.locator('#wait').textContent(), /^Try again in \d+ s$/);
  assert.equal(await popup.locator('#unlock-button').isDisabled(), true);
  await picture(popup, 'locked-try-again-in');
  await popup.locator('#unlock-button:enabled').waitFor({ timeout: 20_000 });
  assert.equal(await popup.locator('#wait').isHidden(), true);
  await tryUnlock(popup, PASSWORD);
  await screen('home').waitFor();
  assert.equal(await popup.locator('#wallet-name').textContent(), 'Savings');
});

test('what locks it: Chrome stopping the worker does not (unless you chose so); the screen locking and the lock command do', async () => {
  const stopWorker = async () => {
    const cdp = await wallet.context.newCDPSession(popup);
    await cdp.send('ServiceWorker.enable');
    await cdp.send('ServiceWorker.stopAllWorkers');
    await cdp.detach();
    await popup.waitForTimeout(500);
  };
  await stopWorker();
  assert.equal((await walletState(popup)).status, 'unlocked', 'the key waits in memory-only storage while Chrome sleeps the worker');
  assert.equal((await ui(popup, 'setSettings', { keepKey: 'memory' })).ok, true);
  await ui(popup, 'lock');
  assert.equal((await ui(popup, 'unlock', { password: PASSWORD })).value.status, 'unlocked');
  await stopWorker();
  assert.equal((await walletState(popup)).status, 'locked', '"forget the key when it does": a stopped worker is a locked wallet');
  await ui(popup, 'unlock', { password: PASSWORD });
  await ui(popup, 'setSettings', { keepKey: 'session' });
  await ui(popup, 'lock');
  await ui(popup, 'unlock', { password: PASSWORD });

  // The browser's own events, sent to the listeners background.js registered (a headless browser has no screen to lock and no keyboard shortcut to press).
  const fire = (event, arg) => wallet.worker().evaluate(([e, a]) => { const [api, name] = e.split('.'); chrome[api][name].dispatch(a); }, [event, arg]);
  assert.deepEqual(await wallet.worker().evaluate(() => [chrome.idle.onStateChanged.hasListeners(), chrome.commands.onCommand.hasListeners(), chrome.runtime.onStartup.hasListeners(), chrome.alarms.onAlarm.hasListeners()]), [true, true, true, true]);
  await fire('idle.onStateChanged', 'idle');
  assert.equal((await walletState(popup)).status, 'unlocked', 'an idle computer is not a locked screen');
  await fire('idle.onStateChanged', 'locked');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.status === 'locked'));
  await ui(popup, 'unlock', { password: PASSWORD });
  await fire('commands.onCommand', 'lock-now');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.status === 'locked'));
  await ui(popup, 'unlock', { password: PASSWORD });
  await fire('runtime.onStartup');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.status === 'locked'));
  assert.deepEqual((await popup.evaluate(() => chrome.commands.getAll())).map((c) => c.name).sort(), ['_execute_action', 'lock-now']);
  await ui(popup, 'unlock', { password: PASSWORD });
  // From here on the journey must not hang on the computer it runs on. A headless Chromium is told when this
  // computer's own screen locks, and the wallet then locks as it should: seen on 24 Dec 2026, when the display
  // turned off in the middle of a run and every test after that moment met a locked wallet.
  assert.equal((await ui(popup, 'setSettings', { lockOnSystemLock: false })).ok, true);
  await reloadPopup();
  await screen('home').waitFor();
});

test('the recovery phrase again: only after the password, with a warning; the same 24 words', async () => {
  await popup.click('#tab-settings');
  const row = popup.locator('.wrow', { hasText: 'Savings' });
  await row.locator('[data-act="words"]').click();
  await popup.locator('#reveal').waitFor();
  assert.equal(await popup.locator('#words').count(), 0);
  assert.match(await popup.locator('.sub .note.bad').textContent(), /Anyone who sees the recovery phrase can take everything/);
  await popup.fill('#pw', 'not the password');
  await popup.click('#reveal');
  assert.equal(await popup.locator('#error').textContent(), 'That password is not right.');
  assert.equal(await popup.locator('#words').count(), 0);
  await popup.fill('#pw', PASSWORD);
  await popup.click('#reveal');
  await popup.locator('#words li').nth(23).waitFor();
  assert.deepEqual(await popup.locator('#words li').allTextContents(), words);
  assert.equal(await popup.locator('.sub button', { hasText: /copy/i }).count(), 0, 'no copy button for the words');
  assert.equal(await popup.locator('#shown-passphrase').count(), 0, 'this wallet has no passphrase');
  await picture(popup, 'settings-recovery-phrase');
  await popup.click('#form-cancel');
  assert.equal(await popup.locator('#words').count(), 0);
});

test('settings: the lock time, a changed password, and a Local node that is only ever on this computer', async () => {
  await popup.selectOption('#autolock', '60');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.settings.autoLockMinutes === 60));
  await popup.click('#change-password');
  await popup.fill('#pw0', 'not the password');
  await popup.fill('#pw1', `${PASSWORD} two`);
  await popup.fill('#pw2', `${PASSWORD} two`);
  await popup.click('#password-save');
  assert.equal(await popup.locator('#error').textContent(), 'That password is not right.');
  await popup.fill('#pw0', PASSWORD);
  await popup.fill('#pw1', `${PASSWORD} two`);
  await popup.fill('#pw2', `${PASSWORD} two`);
  await popup.click('#password-save');
  await popup.locator('#said', { hasText: 'Password changed.' }).waitFor();
  // And back, so the rest of the file has one password.
  await popup.click('#change-password');
  await popup.fill('#pw0', `${PASSWORD} two`);
  await popup.fill('#pw1', PASSWORD);
  await popup.fill('#pw2', PASSWORD);
  await popup.click('#password-save');
  await popup.locator('#said', { hasText: 'Password changed.' }).waitFor();

  await popup.check('input[name="network"][value="local"]');
  await popup.locator('#local').waitFor();
  assert.equal(await popup.locator('#network').inputValue(), 'local');
  assert.match(await popup.locator('#source').textContent(), /^(127\.0\.0\.1|localhost):\d+$/);
  await popup.fill('#local', 'http://node.example:18080/api/v1');
  await popup.click('#local-save');
  assert.match(await popup.locator('#error').textContent(), /127\.0\.0\.1 or localhost/);
  assert.notEqual((await walletState(popup)).settings.localNode, 'http://node.example:18080/api/v1');
  await popup.selectOption('#network', 'dev');
  await popup.locator('#dev').waitFor();
  assert.equal((await walletState(popup)).network, 'dev');
  await picture(popup, 'settings');
});

test('add a wallet: an import says what it found; the ten test wallets; choose one, and its accounts', async () => {
  await popup.click('#add-wallet');
  await screen('add-words').waitFor();
  assert.deepEqual(await popup.locator('ol.stepper li').allTextContents(), ['Recovery phrase', 'Name'], 'the password is already set');
  await popup.click('#path-import');
  await screen('add-secret').waitFor();
  assert.equal(await popup.locator('#secret-next').isDisabled(), true);
  await popup.fill('#secret', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  await popup.locator('#found.pos').waitFor();
  assert.equal(await popup.locator('#found').textContent(), 'This is a 12-word recovery phrase.');
  await picture(popup, 'add-wallet-import');
  await popup.click('#path-test');
  await screen('add-test').waitFor();
  await popup.click('#add-test');
  await screen('home').waitFor();
  assert.equal(await popup.locator('#wallet-pick option').count(), 11);
  await useDevServer(popup, BASE);
  assert.equal(await popup.locator('#source').textContent(), SITE);
  await popup.click('#tab-home');
  await popup.selectOption('#wallet-pick', 'erin');
  await popup.locator('#accounts .acct').nth(3).waitFor();
  assert.equal(await popup.locator('#accounts .acct').count(), 4);
  assert.equal(await popup.locator('#accounts .acct[aria-current="true"] > :first-child').textContent(), '/0');
  await popup.click('#add-account');
  await popup.locator('#accounts .acct').nth(4).waitFor();
  assert.equal(await popup.locator('#accounts .acct[aria-current="true"] > :first-child').textContent(), '/4');
  await picture(popup, 'home-accounts');
  await popup.selectOption('#wallet-pick', 'alice');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === 'alice'));
  const alice = (await walletState(popup)).wallets.find((w) => w.id === 'alice');
  if (alice.activeAccount !== 0) await popup.locator('#accounts .acct').first().getByRole('button', { name: 'Use' }).click();
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.wallets.find((w) => w.id === 'alice').activeAccount === 0));
});

test('a site finds the wallet once, as window.cardano.cardafin, with the earlier name still working', async () => {
  site = await wallet.context.newPage();
  site.on('pageerror', (e) => process.stderr.write(`site error: ${e.message}\n`));
  // A page of the dev server that may call its API (an API answer itself is served with a policy that lets a page do nothing).
  await site.goto(`${BASE}/inbox`);
  const found = await site.evaluate(() => ({
    keys: Object.keys(window.cardano ?? {}),
    name: window.cardano?.cardafin?.name,
    same: window.cardano?.cardafin === window.cardano?.cardafinweb,
    api: window.cardano?.cardafin?.apiVersion,
  }));
  assert.deepEqual(found, { keys: ['cardafin'], name: 'Cardafin Web Wallet', same: true, api: found.api });
  assert.match(found.api, /^\d+\.\d+\.\d+$/);
  assert.equal(await site.evaluate(() => window.cardano.cardafin.isEnabled()), false);
});

test('connect: the window names the site and the account; sharing every account starts unticked; the yes button waits', async () => {
  const connect = await wallet.approval(() => site.evaluate(() => { window.__api = window.cardano.cardafin.enable({ extensions: [{ cip: 104 }] }); window.__api.catch(() => {}); }));
  assert.equal(await connect.locator('#approve').isDisabled(), true, 'the yes button is made switched off');
  assert.equal(await connect.locator('#origin').textContent(), SITE);
  assert.equal(await connect.locator('#origin').getAttribute('title'), BASE);
  assert.equal(await connect.locator('#net').textContent(), 'Dev');
  assert.equal(await connect.locator('#title').textContent(), `Connect to ${SITE}?`);
  const text = await connect.locator('main.body').innerText();
  assert.match(text, /It will see\s+Alice \/0\s+stake_test1/);
  assert.equal(await connect.locator('#share-keys').isChecked(), false);
  await connect.locator('#approve:enabled').waitFor();
  await picture(connect, 'approve-connect');
  assert.deepEqual(await connect.locator('#site-marks .tag').allTextContents(), ['First time here', 'This computer']);
  assert.deepEqual(await connect.locator('#access input[name="level"]').evaluateAll((els) => els.map((e) => [e.value, e.checked])), [['addresses', false], ['balance', false], ['sign', true]]);
  assert.match(await connect.locator('#access-hint').textContent(), /Every signature opens a window/);
  assert.equal(await connect.locator('#fresh-account').isChecked(), false);
  // This is cardafin's own site (the Dev server the wallet is pointed at): "Private payments" is on, in plain sight;
  // every account's keys is under "More choices".
  assert.equal(await connect.locator('#inbox').isChecked(), true);
  assert.equal(await connect.locator('#inbox').isVisible(), true);
  assert.equal(await connect.locator('#share-keys').isVisible(), false);
  await connect.locator('#more-choices summary').click();
  assert.equal(await connect.locator('#share-keys').isVisible(), true);
  assert.match(await connect.locator('#more-choices').innerText(), /Also let it see every account of Alice/);
  // Every account's keys go only with the fullest access, and never beside an account made for the site.
  await connect.check('#level-balance');
  assert.equal(await connect.locator('#inbox').isVisible(), false, 'and a receiving account only where the site may ask for signatures');
  assert.equal(await connect.locator('#share-keys').isVisible(), false);
  await connect.check('#level-sign');
  await connect.check('#fresh-account');
  assert.equal(await connect.locator('#share-keys').isVisible(), false);
  await connect.uncheck('#fresh-account');
  await connect.check('#share-keys');
  await press(connect);
  await site.evaluate(() => window.__api);
  assert.equal(await site.evaluate(() => window.cardano.cardafin.isEnabled()), true);
  await reloadPopup();
  await openPlace(popup, 'sites');
  const row = await popup.locator('#sites .site').innerText();
  assert.ok(row.includes(SITE) && /Sees everything in Alice/.test(row), row);
  assert.equal(await popup.locator('#sites .grant').count(), 0, 'levels and limits are details');
  await picture(popup, 'websites-site-connected');
  known.origins.push(SITE);
  await onDisk('with a site connected');
});

test('sign in with the wallet: the sign-in message in its window, and the server takes the signature', async () => {
  const sign = await wallet.approval(() => site.evaluate(async () => {
    const post = (url, body) => fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
    window.__signin = (async () => {
      const api = await window.__api;
      const challenge = (await post('/v1/identity/challenge', { domain: location.host, purpose: 'login' })).body;
      const hex = Array.from(new TextEncoder().encode(challenge.message), (b) => b.toString(16).padStart(2, '0')).join('');
      const signed = await api.signData((await api.getRewardAddresses())[0], hex);
      return post('/v1/sessions/wallet', { nonce: challenge.nonce, domain: location.host, signature: { signature: signed.signature, key: signed.key }, label: 'Cardafin Web Wallet' });
    })().then((ok) => ({ ok }), (e) => ({ error: e?.info ?? e?.message ?? String(e) }));
  }));
  assert.equal(await sign.locator('#title').textContent(), `Sign in to ${SITE}`);
  const message = await sign.locator('pre.msg').textContent();
  assert.match(message, new RegExp(`^${SITE.replace('.', '\\.')} wants you to sign in with your Cardano wallet\\.`));
  assert.match(message, /Nonce: [0-9a-f]{64}/);
  assert.equal(await sign.locator('#money').count(), 0, 'no money in a sign-in');
  await picture(sign, 'approve-sign-in');
  await press(sign);
  const result = await site.evaluate(() => window.__signin);
  assert.equal(result.ok?.status, 200, JSON.stringify(result));
  // Alice is on a profile already (the email this file linked her to, or an earlier run's): the session is that profile's.
  const me = await site.evaluate(() => fetch('/v1/profiles/me').then(async (r) => ({ status: r.status, body: await r.json() })));
  assert.equal(me.status, 200, 'signed in to the profile Alice is on');
  assert.match(JSON.stringify(me.body), /@example\.com/);
});

test('the wallet answers the site from the chain: its balance and coins, through the Dev server', async () => {
  const read = await site.evaluate(async () => {
    const api = await window.cardano.cardafin.enable();
    return { network: await api.getNetworkId(), balance: await api.getBalance(), utxos: (await api.getUtxos()).length, name: await api.experimental.getWalletName() };
  });
  assert.equal(read.network, 0);
  assert.match(read.balance, /^(1[ab]|82)/, 'a CBOR value: coin, or [coin, tokens]');
  assert.ok(read.utxos > 0, 'Alice has coins on the test network');
  assert.equal(read.name, 'Alice');
});

let paymentHex;
const hexOf = (bech32) => Buffer.from(addressBytes(bech32)).toString('hex');
/** A payment of Alice's first account to another test wallet, built by the dev server: { id, txHex }. (The server keeps one open quote for each pair of people.) */
async function quoteToBob(lovelace, to = 'bob') {
  const state = await walletState(popup);
  const alice = state.wallets.find((w) => w.id === 'alice');
  const bob = state.wallets.find((w) => w.id === to).accounts[0].paymentAddress;
  const quote = await site.evaluate(([to, payFrom, amount]) => fetch('/v1/accounts/send/quote', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: { address: to }, amounts: { lovelace: amount }, payFrom: [payFrom] }) }).then((r) => r.json()), [bob, alice.accounts[0].stakeAddress, String(lovelace)]);
  assert.match(quote.txHex ?? JSON.stringify(quote), /^[0-9a-f]+$/);
  return quote;
}

test('a payment: "You pay" leads in the dark row, then the fee, where it goes, what comes back and who signs; the site sends it', async () => {
  const state = await walletState(popup);
  const alice = state.wallets.find((w) => w.id === 'alice');
  const bob = state.wallets.find((w) => w.id === 'bob').accounts[0].paymentAddress;
  const quote = await site.evaluate(([to, payFrom]) => fetch('/v1/accounts/send/quote', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: { address: to }, amounts: { lovelace: '2500000' }, payFrom: [payFrom] }) }).then((r) => r.json()), [bob, alice.accounts[0].stakeAddress]);
  assert.match(quote.txHex ?? JSON.stringify(quote), /^[0-9a-f]+$/);
  paymentHex = quote.txHex;
  const win = await wallet.approval(() => site.evaluate((q) => {
    window.__paid = window.cardano.cardafin.enable()
      .then((api) => api.signTx(q.txHex, true))
      .then((witnessSetHex) => fetch('/v1/accounts/send/submit', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: q.id, witnessSetHex }) }).then((r) => r.json()))
      .then((ok) => ({ ok }), (e) => ({ error: e?.info ?? e?.message ?? String(e) }));
  }, quote));
  assert.equal(await win.locator('#title').textContent(), 'Pay ₳2.50');
  assert.equal(await win.locator('#lead').count(), 0, 'the sentence that only repeats the site is left out');
  const ink = win.locator('#money .pay-row');
  assert.equal(await ink.count(), 1, 'one dark row');
  assert.equal(await ink.locator(':scope > :first-child').textContent(), 'You pay');
  assert.match(await ink.locator(':scope > :last-child').innerText(), /^₳2\.\d{2,6}$/);
  assert.match(await win.locator('#money').innerText(), /Network fee\s+₳0\.\d{2,6}/);
  const details = await win.locator('#details').innerText();
  assert.match(details, /To someone else\s+addr_test1\S+…\S+\s+₳2\.50/);
  assert.equal(await win.locator('#details .addr').first().getAttribute('title'), bob, 'the whole address is behind the short one');
  assert.match(details, /Back to you\s+₳[\d,]+\.\d{2,6}/);
  assert.match(details, /Signs with\s+Alice \/0/);
  assert.equal(await win.locator('.note.bad').count(), 0, 'nothing unreadable in it');
  assert.equal(await win.locator('#collateral').count(), 0);
  await picture(win, 'approve-payment');
  await press(win);
  const paid = await site.evaluate(() => window.__paid);
  assert.match(paid.ok?.txHash ?? JSON.stringify(paid), /^[0-9a-f]{64}$/);
});

test('a yes that comes too quickly is not taken, and the request stays; a no is always taken', async () => {
  const win = await wallet.approval(() => site.evaluate((hex) => { window.__no = window.cardano.cardafin.enable().then((api) => api.signTx(hex, true)).then(() => 'signed', (e) => e); }, paymentHex));
  // Straight to the background, the way a click that beat the window would arrive.
  const early = await win.evaluate(() => chrome.runtime.sendMessage({ type: 'ui', method: 'answer', params: { id: new URLSearchParams(location.search).get('id'), approve: true } }));
  assert.equal(early.ok, false);
  assert.equal(early.error.code, 'TOO_SOON');
  assert.equal(await win.locator('#title').count(), 1, 'never "This request is over"');
  assert.equal(await win.getByText('This request is over').count(), 0);
  await press(win, '#reject');
  assert.deepEqual(await site.evaluate(() => window.__no), { code: 2, info: 'the person declined to sign the transaction' });
});

test('a daily limit for a site: a payment over it cannot be approved; under it, it can, and what was signed away is counted', async () => {
  await showDetails(popup, true);
  await openPlace(popup, 'sites');
  const grant = popup.locator('#sites .grant').first();
  assert.match(await grant.innerText(), /Sees\s+Alice \/0/);
  assert.match(await grant.locator('[data-row="expires"]').innerText(), /Runs out .+ if not used/);
  assert.equal(await grant.locator('[data-act="level"]').inputValue(), 'sign');
  await grant.locator('[data-act="limit"]').fill('nonsense');
  await grant.locator('[data-act="limit-save"]').click();
  assert.match(await popup.locator('#error').textContent(), /A daily limit is a number of ADA/);
  await popup.locator('#sites .grant').first().locator('[data-act="limit"]').fill('1');
  await popup.locator('#sites .grant').first().locator('[data-act="limit-save"]').click();
  await popup.locator('#said', { hasText: 'Saved.' }).waitFor();
  assert.equal((await walletState(popup)).sites[0].grants[0].dailyLimit, '1000000');

  const quote = await quoteToBob(2_500_000);
  const blocked = await wallet.approval(() => site.evaluate((hex) => { window.__over = window.cardano.cardafin.enable().then((api) => api.signTx(hex, true)).then(() => 'signed', (e) => e); }, quote.txHex));
  assert.match(await blocked.locator('#blocked').innerText(), /Over the daily limit you set for this site/);
  assert.equal(await blocked.locator('#approve').count(), 0, 'no yes button at all');
  assert.match(await blocked.locator('#details').innerText(), /Daily limit for this site\s+₳0\.00 of ₳1\.00 used today/);
  assert.equal(await blocked.locator('#reject').textContent(), 'Close');
  await picture(blocked, 'approve-over-daily-limit');
  // Even asked directly, the background does not sign it.
  await blocked.waitForTimeout(700);
  const forced = await ui(popup, 'answer', { id: new URL(blocked.url()).searchParams.get('id'), approve: true });
  assert.equal(forced.ok, false, JSON.stringify(forced));
  if (!blocked.isClosed()) await blocked.waitForEvent('close', { timeout: 5000 }).catch(() => {});
  assert.notEqual(await site.evaluate(() => window.__over), 'signed');

  await popup.bringToFront();
  await popup.locator('#sites .grant').first().locator('[data-act="limit"]').fill('100');
  await popup.locator('#sites .grant').first().locator('[data-act="limit-save"]').click();
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.sites[0].grants[0].dailyLimit === '100000000'));
  const under = await wallet.approval(() => site.evaluate((hex) => { window.__under = window.cardano.cardafin.enable().then((api) => api.signTx(hex, true)).then(() => 'signed', (e) => e); }, quote.txHex));
  assert.equal(await under.locator('#blocked').count(), 0);
  assert.match(await under.locator('#details').innerText(), /Daily limit for this site\s+₳0\.00 of ₳100\.00 used today; with this, ₳2\.\d+/);
  await press(under);
  assert.equal(await site.evaluate(() => window.__under), 'signed');
  await reloadPopup();
  await openPlace(popup, 'sites');
  assert.match(await popup.locator('#sites .grant').first().innerText(), /Signed away today\s+₳2\.\d+ of ₳100\.00/);
  await picture(popup, 'websites-details-limit');
  // The limit is lifted again, and access is changed to "addresses only" and back: the site is told no in between.
  await popup.locator('#sites .grant').first().locator('[data-act="limit"]').fill('');
  await popup.locator('#sites .grant').first().locator('[data-act="limit-save"]').click();
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.sites[0].grants[0].dailyLimit === null));
  await popup.locator('#sites .grant').first().locator('[data-act="level"]').selectOption('addresses');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.sites[0].grants[0].level === 'addresses'));
  const refused = await site.evaluate(() => window.cardano.cardafin.enable().then((api) => api.getBalance()).then(() => 'answered', (e) => e));
  assert.equal(refused.code, -3, JSON.stringify(refused));
  assert.equal((await site.evaluate(() => window.cardano.cardafin.enable().then((api) => api.getUsedAddresses()))).length > 0, true, 'addresses still answer');
  await popup.locator('#sites .grant').first().locator('[data-act="level"]').selectOption('sign');
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.sites[0].grants[0].level === 'sign'));
  await showDetails(popup, false);
});

test('several transactions at once (CIP-103): one window lists each with what it takes; one yes signs them all', async () => {
  const [a, b] = [await quoteToBob(1_500_000, 'carol'), await quoteToBob(3_000_000, 'dave')];
  const win = await wallet.approval(() => site.evaluate((txs) => {
    window.__many = window.cardano.cardafin.enable().then((api) => api.cip103.signTxs(txs.map((cbor) => ({ cbor, partialSign: true })))).then((ok) => ({ ok }), (e) => ({ error: e }));
  }, [a.txHex, b.txHex]));
  assert.equal(await win.locator('#title').textContent(), 'Sign 2 transactions');
  assert.equal(await win.locator('#money .pay-row > :first-child').textContent(), 'You pay in all');
  assert.match(await win.locator('#money .pay-row > :last-child').innerText(), /^₳4\.\d{2,6}$/);
  const items = win.locator('#items details.tx');
  assert.equal(await items.count(), 2);
  assert.match(await items.nth(0).locator('summary').innerText(), /1\s+Pay ₳1\.50\s+₳1\.\d+/);
  assert.match(await items.nth(1).locator('summary').innerText(), /2\s+Pay ₳3\.00\s+₳3\.\d+/);
  assert.equal(await items.nth(0).locator('.tx-body').isVisible(), false, 'folded until opened');
  await items.nth(0).locator('summary').click();
  assert.match(await items.nth(0).locator('.tx-body').innerText(), /You pay\s+₳1\.\d+[\s\S]*Network fee[\s\S]*To someone else[\s\S]*Back to you/);
  assert.equal(await win.locator('#approve').textContent(), 'Sign all 2');
  await picture(win, 'approve-sign-several');
  await press(win);
  const many = await site.evaluate(() => window.__many);
  assert.equal(many.ok?.length, 2, JSON.stringify(many));
  assert.ok(many.ok.every((w) => /^a1/.test(w)), 'a witness set for each');
});

test('three requests at once: the window says "1 of 3", and each answer brings the next', async () => {
  const first = await wallet.approval(() => site.evaluate(() => {
    window.__three = window.cardano.cardafin.enable().then(async (api) => {
      const address = (await api.getRewardAddresses())[0];
      return Promise.allSettled(['6f6e65', '74776f', '7468726565'].map((hex) => api.signData(address, hex)));
    });
  }));
  await first.locator('#queue', { hasText: '1 of 3' }).waitFor();
  assert.equal(await first.locator('pre.msg').textContent(), 'one');
  await picture(first, 'approve-queue-1-of-3');
  const second = await wallet.approval(() => press(first, '#reject'));
  await second.locator('#queue', { hasText: '1 of 2' }).waitFor();
  assert.equal(await second.locator('pre.msg').textContent(), 'two');
  const third = await wallet.approval(() => press(second));
  assert.equal(await third.locator('#queue').count(), 0, 'the last one waits alone');
  assert.equal(await third.locator('pre.msg').textContent(), 'three');
  await press(third, '#reject');
  assert.deepEqual((await site.evaluate(() => window.__three)).map((r) => r.status), ['rejected', 'fulfilled', 'rejected']);
});

test('a site that asks more than ten times in a minute is refused for a minute, with no window', async () => {
  // The tests above asked for about ten windows inside a minute. It asks on, each one declined, until the wallet has had enough.
  const TOO_OFTEN = { code: -3, info: 'this site asked the wallet too many times; it is refused for a minute' };
  let refused = null;
  for (let i = 0; i < 12 && !refused; i += 1) {
    const opened = wallet.context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html'), timeout: 20_000 }).catch(() => null);
    await site.evaluate(() => { window.__flood = window.cardano.cardafin.enable().then(async (api) => api.signData((await api.getRewardAddresses())[0], '6f6e65')).then(() => 'signed', (e) => e); });
    const first = await Promise.race([opened, site.waitForFunction(() => window.__flood.then((x) => x)).then((h) => h.jsonValue())]);
    if (first && typeof first.url === 'function') {
      await first.locator('#reject').waitFor();
      await press(first, '#reject');
      assert.equal((await site.evaluate(() => window.__flood)).code, 3, 'declined, as asked');
    } else refused = first;
  }
  assert.deepEqual(refused, TOO_OFTEN);
  assert.equal(wallet.context.pages().filter((p) => p.url().includes('/ui/approve.html')).length, 0, 'no window was opened for the one too many');
  // What needs no window is still answered; what would open one is refused until the minute is over.
  assert.match(await site.evaluate(() => window.cardano.cardafin.enable().then((api) => api.getBalance())), /^(1[ab]|82)/);
  const again = () => site.evaluate(() => window.cardano.cardafin.enable().then(async (api) => api.signData((await api.getRewardAddresses())[0], '6f6e65')).then(() => 'signed', (e) => e));
  assert.deepEqual(await again(), TOO_OFTEN);
  await popup.waitForTimeout(61_000);
  const win = await wallet.approval(() => { void again(); });
  assert.equal(await win.locator('pre.msg').textContent(), 'one', 'a minute later it may ask again');
  await press(win, '#reject');
});

test('locked: the approval window asks for the password first and shows nothing of the request until then', async () => {
  await ui(popup, 'lock');
  assert.equal(await site.evaluate(() => window.cardano.cardafin.isEnabled()), false);
  const win = await wallet.approval(() => site.evaluate(() => {
    window.__signed = window.cardano.cardafin.enable()
      .then(async (api) => api.signData((await api.getRewardAddresses())[0], '68656c6c6f'))
      .then((r) => ({ ok: r }), (e) => ({ error: e }));
  }));
  assert.equal(await win.getByRole('heading', { name: 'Unlock your wallet' }).count(), 1);
  assert.equal(await win.locator('#title').count(), 0);
  assert.equal(await win.locator('#approve').count(), 0);
  assert.equal(await win.locator('#origin').textContent(), SITE);
  await picture(win, 'approve-locked');
  await win.fill('#pw', 'not the password');
  await win.click('#unlock-button');
  await win.locator('#error:not([hidden])').waitFor();
  assert.equal(await win.locator('#error').textContent(), 'That password is not right.');
  await win.fill('#pw', PASSWORD);
  // Unlocking answers the "unlock" request; the message to sign then gets its own window.
  const sign = await wallet.approval(() => win.click('#unlock-button'));
  assert.equal(await sign.locator('#title').textContent(), 'Sign a message');
  assert.equal(await sign.locator('pre.msg').textContent(), 'hello');
  await picture(sign, 'approve-sign-message');
  await press(sign);
  const signed = await site.evaluate(() => window.__signed);
  assert.match(signed.ok?.signature ?? JSON.stringify(signed), /^84/);
});

test('locked, and a site that was never connected: it gets the unlock window too, learns nothing from it, then has to ask to connect', async () => {
  await ui(popup, 'lock');
  const stranger = await wallet.context.newPage();
  await stranger.goto(`${BASE.replace('localhost', '127.0.0.1')}/inbox`);
  const other = BASE.replace('localhost', '127.0.0.1').replace(/^https?:\/\//, '');
  assert.equal(await stranger.evaluate(() => window.cardano.cardafin.isEnabled()), false);
  const unlock = await wallet.approval(() => stranger.evaluate(() => { window.__in = window.cardano.cardafin.enable().then(() => 'in', (e) => e); }));
  assert.equal(await unlock.getByRole('heading', { name: 'Unlock your wallet' }).count(), 1);
  assert.equal(await unlock.locator('#origin').textContent(), other);
  assert.match(await unlock.locator('#locked-say').innerText(), /Unlocking approves nothing, and tells the site nothing/);
  assert.equal(await unlock.locator('#approve').count(), 0);
  await unlock.fill('#pw', PASSWORD);
  const connect = await wallet.approval(() => unlock.click('#unlock-button'));
  assert.equal(await connect.locator('#title').textContent(), `Connect to ${other}?`);
  assert.equal(await stranger.evaluate(() => window.cardano.cardafin.isEnabled()), false, 'unlocked is not connected');
  await press(connect, '#reject');
  assert.deepEqual(await stranger.evaluate(() => window.__in), { code: -3, info: 'the connection was declined' });
  await stranger.close();
});

test('activity lists what was asked and what was answered', async () => {
  await reloadPopup();
  await popup.click('#tab-activity');
  const log = await popup.locator('#activity .log').allInnerTexts();
  assert.ok(log.length >= 5, `${log.length} entries`);
  assert.ok(log.some((l) => /^Yes\s+Sign a transaction/.test(l)) && log.some((l) => /^No\s+Sign a transaction/.test(l)) && log.some((l) => /^Yes\s+Connect/.test(l)), log.join(' | '));
  assert.ok(log.every((l) => l.includes(SITE) || l.includes(SITE.replace('localhost', '127.0.0.1'))));
  await picture(popup, 'activity');
});

test('disconnect in the popup: the site is out, and has to ask again', async () => {
  await openPlace(popup, 'sites');
  await popup.locator('#sites .site').getByRole('button', { name: 'Disconnect' }).click();
  await popup.getByText('No site is connected. A site asks before it sees anything.').waitFor();
  assert.equal(await site.evaluate(() => window.cardano.cardafin.isEnabled()), false);
  const again = await wallet.approval(() => site.evaluate(() => { window.__again = window.cardano.cardafinweb.enable().then(() => 'connected', (e) => e); }));
  assert.equal(await again.locator('#title').textContent(), `Connect to ${SITE}?`);
  await press(again, '#reject');
  assert.deepEqual(await site.evaluate(() => window.__again), { code: -3, info: 'the connection was declined' });
});

test('an account of its own for a site: it sees that account and none of the addresses of the one in use', async () => {
  const before = (await walletState(popup)).wallets.find((w) => w.id === 'alice');
  const mine = (await ui(popup, 'addresses', { walletId: 'alice', account: 0 })).value;
  const connect = await wallet.approval(() => site.evaluate(() => { window.__fresh = window.cardano.cardafin.enable(); window.__fresh.catch(() => {}); }));
  assert.match(await connect.locator('main.body').innerText(), /Use a new account for this site/);
  await connect.check('#fresh-account');
  await connect.check('#level-balance');
  await picture(connect, 'approve-connect-new-account');
  await press(connect);
  const seen = await site.evaluate(async () => {
    const api = await window.__fresh;
    return { index: await api.experimental.getAccountIndex(), used: await api.getUsedAddresses(), unused: await api.getUnusedAddresses(), change: await api.getChangeAddress(), reward: await api.getRewardAddresses(), utxos: (await api.getUtxos()) ?? [], sign: await api.signData((await api.getRewardAddresses())[0], '6869').then(() => 'asked', (e) => e) };
  });
  const after = (await walletState(popup)).wallets.find((w) => w.id === 'alice');
  assert.equal(after.accounts.length, before.accounts.length + 1, 'a new account was made');
  assert.equal(after.activeAccount, before.activeAccount, 'the account in use in the popup did not change');
  const given = after.accounts.find((a) => !before.accounts.some((b) => b.index === a.index));
  assert.equal(seen.index, given.index);
  assert.deepEqual(seen.reward, [hexOf(given.stakeAddress)], 'its one stake address is the new account\'s');
  const told = JSON.stringify(seen);
  for (const a of before.accounts) {
    assert.ok(!told.includes(hexOf(a.stakeAddress)), `the site is not told the stake address of /${a.index}`);
    assert.ok(!told.includes(hexOf(a.stakeAddress).slice(2)), `nor any address that carries the stake key of /${a.index}`);
  }
  for (const a of mine.addresses) assert.ok(!told.includes(hexOf(a.address)), 'nor any address of the account in use');
  assert.equal(seen.utxos.length, 0, 'the new account is empty');
  assert.equal(seen.sign.code, -3, 'addresses and balance only: it cannot ask for a signature');
  await reloadPopup();
  await showDetails(popup, true);
  await openPlace(popup, 'sites');
  const grant = popup.locator('#sites .grant').first();
  assert.match(await grant.innerText(), new RegExp(`Sees\\s+Alice /${given.index}\\s+Its own account`));
  assert.equal(await grant.locator('[data-act="level"]').inputValue(), 'balance');
  await picture(popup, 'websites-own-account');
  await showDetails(popup, false);
});

test('no page of the wallet asked anything of anywhere outside its package; the background asked only the Dev server on this computer', async () => {
  assert.deepEqual(wallet.requests.pages, [], 'a wallet page loaded something from outside');
  // The Dev server: where a new install looks for it (localhost:8787), the address nothing answers on that the
  // receive test set, and this run's server. All on this computer, and nothing else.
  assert.deepEqual([...new Set(wallet.requests.worker)].filter((host) => !['localhost:8787', 'localhost:9', SITE].includes(host)), [], 'the background talked to no other host');
  assert.ok(wallet.requests.worker.includes(SITE));
});

test('remove a wallet: only once its name is typed', async () => {
  await popup.click('#tab-settings');
  const row = popup.locator('.wrow', { hasText: 'Savings' });
  await row.locator('[data-act="remove"]').click();
  await popup.locator('#confirm-name').waitFor();
  assert.equal(await popup.locator('#remove').isDisabled(), true);
  await popup.fill('#confirm-name', 'Saving');
  assert.equal(await popup.locator('#remove').isDisabled(), true);
  await picture(popup, 'settings-remove-wallet');
  await popup.fill('#confirm-name', 'Savings');
  await popup.click('#remove');
  await popup.locator('#said', { hasText: 'Savings was removed from this browser.' }).waitFor();
  assert.ok(!(await walletState(popup)).wallets.some((w) => w.name === 'Savings'));
  assert.equal(await popup.locator('.wrow', { hasText: 'Savings' }).count(), 0);
});

// Kept last: `firstRun` is what another journey calls to make a wallet with a password; here it runs on a second, fresh install.
test('the whole first run in one call (driver.mjs firstRun), on a fresh install', async () => {
  // One browser at a time: the first is done with.
  await wallet.close();
  wallet = null;
  const second = await launch({ scale: 1 });
  try {
    const page = await second.popup();
    const made = await firstRun(page, { password: PASSWORD, name: 'Everyday' });
    assert.equal(made.length, 24);
    const state = await walletState(page);
    assert.deepEqual(state.wallets.map((w) => w.name), ['Everyday']);
    assert.equal(state.hasPassword, true);
    assert.equal(state.status, 'unlocked');
  } finally {
    await second.close();
  }
});
