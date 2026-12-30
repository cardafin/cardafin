// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Pictures of every screen of the wallet, light and dark; where a screen
// differs with "Show details" on, both. The popup is the real extension
// clicked through against a dev server; the approval window is shown one
// request of every kind (extension/e2e/fixtures.mjs, put through the wallet's
// own lib/explain.js) by answering the page's `approval` call with it. A
// picture whose name ends in ".stubbed" shows a state the page was handed
// rather than one the wallet was brought to (the file says which).
//
//   CARDAFIN_HTTP_PORT=8799 CARDAFIN_DEV_DB=:memory: npm run console
//   node extension/e2e/shots.mjs                    [only <part of a name> …]
//
//   WALLET_E2E_BASE    the dev server (default http://localhost:8799)
//   WALLET_E2E_SHOTS   where pictures go (default e2e/artifacts/industrial-2026-12-24/extension-1.1)
//   WALLET_E2E_SHEETS  where contact sheets go, for looking at many at once (default: none)
//
// Only made-up money and throwaway phrases: nothing here touches a real network.

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { APPROVAL, POPUP, ROOT, fillSend, firstRun, launch, openPlace, press, showDetails, tryUnlock, uiCall, useDevServer } from './driver.mjs';
import { REQUESTS, approvalOf, lockedApproval } from './fixtures.mjs';

const BASE = (process.env.WALLET_E2E_BASE ?? 'http://localhost:8799').replace(/\/$/, '');
const OUT = process.env.WALLET_E2E_SHOTS ?? path.join(ROOT, 'e2e', 'artifacts', 'industrial-2026-12-24', 'extension-1.1');
const SHEETS = process.env.WALLET_E2E_SHEETS ?? null;
const ONLY = process.argv.slice(2);
const PASSWORD = 'correct horse battery staple';
const TAB = { width: 1100, height: 800 };

mkdirSync(OUT, { recursive: true });
const taken = { popup: [], approve: [], tab: [] };
const problems = [];
let n = 0;

async function shot(page, name, kind = name.startsWith('approve') ? 'approve' : 'popup') {
  for (const scheme of ['light', 'dark']) {
    // (No motion: a picture taken as the theme turns would catch a button halfway between its two colours.)
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const file = `${name}.${scheme}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    taken[kind].push(file);
  }
  await page.emulateMedia({ colorScheme: 'light' });
  // Nothing may be wider than its window.
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (wide) problems.push(`${name}: wider than its window`);
}
/** A picture of the popup, numbered in the order a person meets the screens. */
const pop = async (page, name) => { n += 1; await shot(page, `popup-${String(n).padStart(2, '0')}-${name}`); };
const top = (page) => page.locator('main.main').evaluate((el) => { el.scrollTop = 0; });
const bottom = (page) => page.locator('main.main').evaluate((el) => { el.scrollTop = el.scrollHeight; });
const to = (page, selector) => page.locator(selector).first().evaluate((el) => { const main = document.querySelector('main.main'); main.scrollTop = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop - 12; });
const settle = (page, ms = 250) => page.waitForTimeout(ms);

/** Answer some of a wallet page's calls to the background with what is given; the rest go through. `patch` is laid over `state`. */
function stub({ answers = {}, patch = null }) {
  return [({ answers: a, patch: p }) => {
    const real = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = async (message) => {
      if (message?.type === 'ui' && Object.hasOwn(a, message.method)) {
        const given = a[message.method];
        return given.error ? { ok: false, error: given.error } : { ok: true, value: given.value };
      }
      const out = await real(message);
      if (p && message?.type === 'ui' && message.method === 'state' && out?.ok) Object.assign(out.value, p);
      return out;
    };
    chrome.runtime.connect = () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} });
  }, { answers, patch }];
}

const wanted = (name) => ONLY.length === 0 || ONLY.some((part) => name.includes(part));

const wallet = await launch({ scale: 2 });
const { context } = wallet;
const errors = [];
context.on('page', (page) => page.on('pageerror', (e) => errors.push(`${page.url().split('/').pop()}: ${e.message}`)));

try {
  const res = await fetch(`${BASE}/dev/config`).catch(() => undefined);
  if (!res?.ok) throw new Error(`no cardafin dev server at ${BASE}`);

  // ---- the first run ---------------------------------------------------------------------------
  const p = await wallet.popup();
  p.on('pageerror', (e) => errors.push(`popup: ${e.message}`));
  await pop(p, 'first-run-password');
  await p.fill('#new-password', 'password');
  await p.locator('#strength', { hasText: /^Weak/ }).waitFor();
  await pop(p, 'first-run-password-weak');
  await p.fill('#new-password', PASSWORD);
  await p.fill('#confirm-password', `${PASSWORD}?`);
  await p.locator('#strength', { hasText: 'Strong.' }).waitFor();
  await p.click('#password-next');
  await p.locator('#error').waitFor();
  await pop(p, 'first-run-password-not-the-same');
  await firstRun(p, {
    password: PASSWORD,
    name: 'Everyday',
    onStep: async (step) => {
      if (step === 'words') await pop(p, 'first-run-recovery-phrase');
      if (step === 'check') await pop(p, 'first-run-check-three-words');
      if (step === 'name') {
        await pop(p, 'first-run-name');
        await p.click('#passphrase-fold summary');
        await p.fill('#passphrase', 'only I know');
        await p.fill('#passphrase2', 'only I know');
        await pop(p, 'first-run-name-passphrase');
        await p.fill('#passphrase', '');
        await p.fill('#passphrase2', '');
        await p.click('#passphrase-fold summary');
      }
    },
  });
  await p.locator('#balance-failed, #balance .bal').first().waitFor();
  await pop(p, 'home-new-wallet-no-server');
  await p.click('#tab-receive');
  await p.locator('#receive-offline').waitFor();
  await pop(p, 'receive-no-server');
  await useDevServer(p, BASE);
  await p.click('#tab-home');
  await p.locator('#balance .bal').first().waitFor();
  await pop(p, 'home-new-wallet');

  // ---- add a wallet ----------------------------------------------------------------------------
  await p.click('#tab-settings');
  await p.click('#add-wallet');
  await p.locator('main[data-screen="add-words"] ol.words li').nth(23).waitFor();
  await p.selectOption('#word-count', '12');
  await p.waitForFunction(() => document.querySelectorAll('ol.words li').length === 12);
  await pop(p, 'add-wallet-12-words');
  await p.click('#words-next');
  for (const input of await p.locator('.three input').all()) await input.fill('wrong');
  await p.click('#check-next');
  await p.locator('#error').waitFor();
  await pop(p, 'add-wallet-check-wrong');
  await p.click('#words-back');
  await p.click('#path-import');
  await pop(p, 'add-wallet-import-empty');
  await p.fill('#secret', 'not a phrase at all');
  await p.locator('#found.err').waitFor();
  await pop(p, 'add-wallet-import-not-usable');
  await p.fill('#secret', 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about');
  await p.locator('#found.pos').waitFor();
  await pop(p, 'add-wallet-import-recognised');
  await p.click('#secret-next');
  await p.fill('#name', 'Old savings');
  await p.click('#passphrase-fold summary');
  await pop(p, 'add-wallet-import-name-passphrase');
  await p.click('#name-back');
  await p.click('#path-backup');
  await pop(p, 'add-wallet-backup-file');
  await p.click('#path-test');
  await pop(p, 'add-wallet-test-wallets');
  await p.click('#add-test');
  await p.locator('#wallet-pick').waitFor();

  // ---- home, receive, activity: for everyone, then with details ----------------------------------
  const use = async (id) => {
    await p.selectOption('#wallet-pick', id);
    await p.waitForFunction((w) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === w), id);
    await p.click('#tab-home');
    await p.locator('#balance .bal').first().waitFor();
  };
  await use('alice');
  const state = (await uiCall(p, 'state')).value;
  const bob = state.wallets.find((w) => w.id === 'bob').accounts[0].paymentAddress;
  const carol = state.wallets.find((w) => w.id === 'carol').accounts[0].paymentAddress;
  await p.locator('#recent .hist').first().waitFor();
  await pop(p, 'home');
  await use('erin');
  await p.locator('#accounts').waitFor();
  await pop(p, 'home-several-accounts');
  await use('alice');
  await p.click('#tab-receive');
  await p.locator('#address-full').waitFor();
  await pop(p, 'receive');

  // An address book entry, so Send has someone to find.
  await openPlace(p, 'book');
  await pop(p, 'address-book-empty');
  await p.click('#contact-add');
  await p.fill('#contact-name', 'Ben');
  await p.fill('#contact-address', bob);
  await p.fill('#contact-note', 'Coffee');
  await pop(p, 'address-book-add');
  await p.click('#contact-save');
  await p.locator('.contact').waitFor();
  await pop(p, 'address-book');

  // ---- send --------------------------------------------------------------------------------------
  await p.click('#tab-send');
  await p.locator('#send-form').waitFor();
  await pop(p, 'send-empty');
  await p.fill('#to-0', 'addr_test1nonsense');
  await p.locator('#to-0-hint.err').waitFor();
  await pop(p, 'send-not-an-address');
  await p.locator('#book-0').selectOption({ label: 'Ben' });
  await p.locator('#to-0-hint .tag').waitFor();
  await p.fill('#amount-0-0', '25');
  await pop(p, 'send-to-someone-in-the-book');
  await p.click('#review');
  await p.locator('main[data-screen="confirm"]').waitFor();
  await pop(p, 'send-review');
  await p.locator('#confirm').click();
  await p.locator('#sent').waitFor();
  await pop(p, 'send-sent');
  await p.click('#done');
  await fillSend(p, [{ address: bob, amounts: [{ amount: '5' }, { amount: '10', asset: 'DRIP' }] }, { address: carol, amounts: [{ amount: '3.5' }] }]);
  await p.locator('main[data-screen="confirm"]').waitFor();
  await p.click('#confirm-back');
  await p.locator('#to-0-hint .warn-line').first().waitFor();
  await pop(p, 'send-several-people-paid-before');
  await bottom(p);
  await pop(p, 'send-several-people-scrolled');
  await p.click('#review');
  await p.locator('main[data-screen="confirm"]').waitFor();
  await pop(p, 'send-review-several-and-token');
  await bottom(p);
  await pop(p, 'send-review-several-scrolled');
  await p.click('#confirm-back');
  await p.click('#send-clear');
  await p.fill('#to-0', bob);
  await p.locator('#send-all').setChecked(true);
  await pop(p, 'send-everything');
  await p.locator('#send-all').setChecked(false);
  await p.fill('#amount-0-0', 'five');
  await p.click('#review');
  await p.locator('#error').waitFor();
  await pop(p, 'send-not-an-amount');
  await p.click('#send-clear');

  await p.click('#tab-activity');
  await p.locator('#history .hist').first().waitFor();
  await pop(p, 'activity');

  // ---- a site connects (the real windows), so the lists have something in them ------------------
  const site = await context.newPage();
  await site.goto(`${BASE}/inbox`);
  const connect = await wallet.approval(() => site.evaluate(() => { window.__api = window.cardano.cardafin.enable({ extensions: [{ cip: 104 }] }); }));
  await connect.waitForTimeout(100);
  await shot(connect, 'approve-00-real-connect-yes-not-ready-yet');
  await connect.locator('#approve:enabled').waitFor();
  await shot(connect, 'approve-00-real-connect');
  await connect.locator('main.body').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await shot(connect, 'approve-00-real-connect.scrolled');
  await connect.locator('#more-choices summary').click();
  await connect.locator('main.body').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  await shot(connect, 'approve-00-real-connect-more-choices.scrolled');
  await connect.locator('#more-choices summary').click();
  await connect.check('#level-balance');
  await connect.check('#fresh-account');
  await shot(connect, 'approve-00-real-connect-balance-only-new-account.scrolled');
  await connect.uncheck('#fresh-account');
  await connect.check('#level-sign');
  await press(connect);
  const said = await wallet.approval(() => site.evaluate(async () => {
    const api = await window.__api;
    window.__signed = api.signData((await api.getRewardAddresses())[0], '68656c6c6f').then(() => 'signed', (e) => e);
  }));
  await press(said, '#reject');
  await uiCall(p, 'setSiteAccess', { origin: BASE, dailyAda: 50 });
  await p.bringToFront();
  await p.reload();
  await p.locator('main.main').waitFor();
  await p.click('#tab-activity');
  await p.locator('#history .hist').first().waitFor();
  await bottom(p);
  await pop(p, 'activity-requests');

  // ---- More, and each place behind it --------------------------------------------------------------
  await p.click('#tab-more');
  await pop(p, 'more');
  await openPlace(p, 'tokens');
  await p.locator('.token').first().waitFor();
  await pop(p, 'tokens');
  await openPlace(p, 'sites');
  await pop(p, 'websites');
  await openPlace(p, 'chain');
  await p.locator('#chain-host').waitFor();
  await pop(p, 'chain-data');
  await p.locator('[data-network="preprod"] [data-act="change"]').click();
  await p.check('#provider-custom');
  await p.fill('#provider-url', 'https://node.example/api/v0');
  await to(p, '#provider-form');
  await pop(p, 'chain-data-change');
  await p.click('#form-cancel');
  await openPlace(p, 'backup');
  await pop(p, 'backup');
  await p.click('#backup-start');
  await p.fill('#backup-wallet-password', PASSWORD);
  await p.fill('#backup-new', 'a password for the backup file');
  await p.locator('#backup-strength', { hasText: /\./ }).waitFor();
  await pop(p, 'backup-make');
  await p.click('#form-cancel');

  // ---- settings ------------------------------------------------------------------------------------
  await p.click('#tab-settings');
  await pop(p, 'settings');
  await to(p, '#lock-box');
  await pop(p, 'settings-lock-password');
  await to(p, '#wallets');
  await pop(p, 'settings-wallets');
  await bottom(p);
  await pop(p, 'settings-privacy-about');
  await top(p);
  await p.click('#change-password');
  await p.fill('#pw0', 'not the password');
  await p.fill('#pw1', 'a new long password here');
  await p.fill('#pw2', 'a new long password here');
  await p.locator('#strength', { hasText: /\./ }).waitFor();
  await to(p, '#password-box');
  await pop(p, 'settings-change-password');
  await p.click('#password-save');
  await p.locator('#error').waitFor();
  await pop(p, 'settings-change-password-wrong');
  await p.click('#form-cancel');
  const everyday = p.locator('.wrow', { hasText: 'Everyday' });
  await everyday.locator('[data-act="rename"]').click();
  await p.locator('#rename').waitFor();
  await pop(p, 'settings-rename-wallet');
  await p.click('#form-cancel');
  await everyday.locator('[data-act="words"]').click();
  await p.locator('#reveal').waitFor();
  await pop(p, 'settings-recovery-phrase-password-again');
  await p.fill('#pw', PASSWORD);
  await p.click('#reveal');
  await p.locator('#words li').nth(23).waitFor();
  await to(p, '#words');
  await pop(p, 'settings-recovery-phrase-shown');
  await p.click('#form-cancel');
  await everyday.locator('[data-act="remove"]').click();
  await p.fill('#confirm-name', 'Every');
  await pop(p, 'settings-remove-wallet-name-not-typed');
  await p.fill('#confirm-name', 'Everyday');
  await pop(p, 'settings-remove-wallet-ready');
  await p.click('#form-cancel');
  await top(p);
  await p.check('input[name="network"][value="local"]');
  await p.locator('#local').waitFor();
  await p.fill('#local', 'http://node.example:18080/api/v1');
  await p.click('#local-save');
  await p.locator('#error').waitFor();
  await pop(p, 'settings-local-node-not-this-computer');
  await p.check('input[name="network"][value="dev"]');
  await p.locator('#dev').waitFor();

  // ---- the same places with "Show details" on ----------------------------------------------------
  await showDetails(p, true);
  await p.locator('#balance .bal small').first().waitFor();
  await pop(p, 'details-home');
  await p.click('#tab-receive');
  await p.locator('#receive-details').waitFor();
  await pop(p, 'details-receive');
  await bottom(p);
  await pop(p, 'details-receive-scrolled');
  await top(p);
  await p.locator('#private').setChecked(true);
  await p.locator('#is-private').waitFor();
  await pop(p, 'details-receive-private-address');
  await p.locator('#private').setChecked(false);
  await p.click('#tab-send');
  await p.locator('#coin-choice').waitFor();
  await pop(p, 'details-send');
  await p.click('#tab-activity');
  await p.locator('#history .hist').first().waitFor();
  await pop(p, 'details-activity');
  await p.click('#tab-settings');
  await p.locator('#lock-shortcut').waitFor();
  await pop(p, 'details-settings');
  await to(p, '#lock-box');
  await pop(p, 'details-settings-lock');
  await to(p, '#wallets');
  await pop(p, 'details-settings-wallets');
  await p.click('#tab-more');
  await pop(p, 'details-more');
  await bottom(p);
  await pop(p, 'details-more-scrolled');
  await openPlace(p, 'tokens');
  await p.locator('.token-detail').first().waitFor();
  await pop(p, 'details-tokens');
  await openPlace(p, 'book');
  await p.locator('.contact [data-act="verify"]').click();
  await p.locator('.contact [data-mark="checked"]').waitFor();
  await pop(p, 'details-address-book-checked');
  await p.locator('.contact [data-act="edit"]').click();
  await p.locator('#contact-form').waitFor();
  await pop(p, 'details-address-book-edit');
  await p.click('#form-cancel');
  await openPlace(p, 'sites');
  await p.locator('#sites .grant').first().waitFor();
  await pop(p, 'details-websites');
  await openPlace(p, 'coins');
  await p.locator('[data-coin]').first().waitFor();
  await pop(p, 'details-coins');
  const coins = (await uiCall(p, 'coins')).value.coins.slice().sort((a, b) => (BigInt(a.lovelace) < BigInt(b.lovelace) ? 1 : -1));
  const coin = (c) => p.locator(`[data-coin="${c.ref}"]`);
  await coin(coins[0]).locator('[data-act="freeze"]').click();
  await coin(coins[0]).locator('[data-mark="frozen"]').waitFor();
  await coin(coins[0]).locator('[data-act="label"]').click();
  await p.fill('#coin-label', 'Rent, do not touch');
  await pop(p, 'details-coins-label');
  await p.click('#coin-label-save');
  await coin(coins[0]).locator('[data-label]').waitFor();
  await coin(coins[2]).locator('[data-act="pick"]').check();
  await coin(coins[3]).locator('[data-act="pick"]').check();
  await pop(p, 'details-coins-frozen-and-chosen');
  await bottom(p);
  await pop(p, 'details-coins-scrolled');
  await p.click('#coins-pay');
  await p.locator('#coins-chosen').waitFor();
  await p.fill('#to-0', carol);
  await p.fill('#amount-0-0', '4');
  await pop(p, 'details-send-coins-chosen');
  await p.click('#review');
  await p.locator('#draft-detail').waitFor();
  await pop(p, 'details-send-review');
  await bottom(p);
  await pop(p, 'details-send-review-scrolled');
  // The same payment, to be signed on another computer; then brought in as if this were that computer.
  await p.click('#carry');
  await p.locator('#carry-qr svg').waitFor();
  await pop(p, 'details-sign-on-another-computer');
  await bottom(p);
  await pop(p, 'details-sign-on-another-computer-scrolled');
  const unsigned = (await uiCall(p, 'quoteSend', { recipients: [{ address: carol, lovelace: '4000000' }] })).value;
  const carried = (await uiCall(p, 'exportDraft', { draftId: unsigned.draftId })).value.frames.join('\n');
  await p.click('#confirm-back');
  await p.click('#confirm-back');
  await p.click('#send-clear');
  await openPlace(p, 'offline');
  await pop(p, 'details-sign-for-another-computer');
  await p.fill('#tx-text', carried);
  await p.click('#tx-read');
  await p.locator('#offline-sign').waitFor();
  await pop(p, 'details-sign-for-another-computer-what-it-does');
  await p.click('#offline-sign');
  await p.locator('#sig-qr svg').waitFor();
  await pop(p, 'details-sign-for-another-computer-signature');
  await p.click('#offline-again');
  await openPlace(p, 'addresses');
  await p.locator('.address').first().waitFor();
  await pop(p, 'details-addresses');
  await bottom(p);
  await pop(p, 'details-addresses-scrolled');
  await openPlace(p, 'staking');
  await p.locator('.pool').first().waitFor();
  await pop(p, 'details-staking');
  await to(p, '#vote');
  await pop(p, 'details-staking-vote');
  await top(p);
  await p.locator('.pool [data-act="delegate"]').first().click();
  await p.locator('main[data-screen="confirm"]').waitFor();
  await pop(p, 'details-staking-review');
  await p.click('#confirm-back');
  await p.check('#vote-abstain');
  await p.click('#vote-set');
  await p.locator('main[data-screen="confirm"]').waitFor();
  await pop(p, 'details-vote-review');
  await p.click('#confirm-back');
  await openPlace(p, 'tidy');
  await pop(p, 'details-tidy-up');
  await p.fill('#tidy-max', '100');
  await p.click('#tidy-review');
  await p.locator('main[data-screen="confirm"]').waitFor();
  await pop(p, 'details-tidy-up-review');
  await p.click('#confirm-back');
  await openPlace(p, 'watch');
  await pop(p, 'details-watch-a-wallet');
  const grace = (await uiCall(p, 'accountKey', { walletId: 'grace', account: 0 })).value.acctXvk;
  await uiCall(p, 'removeWallet', { walletId: 'grace' });
  await p.fill('#watch-text', grace);
  await p.locator('#watch-found.pos').waitFor();
  await p.fill('#watch-name', 'Grace, watched');
  await pop(p, 'details-watch-a-wallet-recognised');
  await p.click('#watch-add');
  await p.locator('#watch-only').waitFor();
  await p.locator('#balance .bal').first().waitFor();
  await pop(p, 'details-home-watch-only');
  await fillSend(p, [{ address: bob, amounts: [{ amount: '7' }] }]);
  await p.locator('main[data-screen="confirm"]').waitFor();
  await bottom(p);
  await pop(p, 'details-send-review-watch-only');
  await p.click('#carry');
  await p.locator('#carry-qr svg').waitFor();
  await bottom(p);
  await pop(p, 'details-watch-only-bring-the-signature-back');
  await p.click('#confirm-back');
  await p.click('#confirm-back');
  await p.click('#tab-settings');
  await to(p, '#wallets');
  await bottom(p);
  await pop(p, 'details-settings-wallet-badges');
  await showDetails(p, false);
  await use('alice');

  // ---- the wallet in a tab ---------------------------------------------------------------------------
  for (const [place, name] of [['send', 'send'], ['backup', 'backup-choose-a-file'], ['home', 'home']]) {
    const tab = await wallet.popup(`?tab=1&go=${place}`);
    await tab.setViewportSize(TAB);
    await settle(tab, 600);
    await shot(tab, `tab-${name}`, 'tab');
    await tab.close();
  }

  // ---- lock; wrong passwords until the wait; a request while locked -----------------------------------
  await p.click('#tab-settings');
  await to(p, '#lock-box');
  await p.click('#lock');
  await p.locator('main[data-screen="locked"]').waitFor();
  await pop(p, 'locked');
  for (let i = 0; i < 3; i += 1) {
    await tryUnlock(p, 'not the password');
    if (i === 0) await pop(p, 'locked-wrong-password');
  }
  await p.locator('#wait:not([hidden])').waitFor();
  await pop(p, 'locked-try-again-in');
  const lockedWin = await wallet.approval(() => site.evaluate(() => { window.__later = window.cardano.cardafin.enable().then(() => 'in', (e) => e); }));
  await shot(lockedWin, 'approve-00-real-locked');
  await press(lockedWin, '#reject');
  await p.bringToFront();
  await p.locator('#unlock-button:enabled').waitFor({ timeout: 20_000 });
  await tryUnlock(p, PASSWORD);
  await p.locator('main[data-screen="home"]').waitFor();

  // ---- states the wallet is not brought to here; the page is handed them --------------------------------
  const handed = async (name, patch, answers = {}, after = async () => {}) => {
    if (!wanted(name)) return;
    const page = await context.newPage();
    await page.setViewportSize(POPUP);
    await page.addInitScript(...stub({ answers, patch }));
    await page.goto(wallet.url('popup'));
    await page.locator('main.main').waitFor();
    await after(page);
    await settle(page);
    await shot(page, name);
    await page.close();
  };
  await handed('popup-90-home-paid-on-cardafin.stubbed', null, { paid: { value: { account: 4, lovelace: '80000000', tokens: 1, known: true } } }, (page) => page.locator('#paid').waitFor());
  await handed('popup-91-home-token-named-ada.stubbed', null, { assets: { value: { loadTokenPictures: false, assets: [
    { unit: 'lovelace', name: 'ADA', ticker: 'ADA', decimals: 6, quantity: '7079420000', text: '7,079.42', isNft: false, suspicious: false, policyId: null, picture: { kind: 'none' } },
    { unit: `${'ef'.repeat(28)}414441`, name: 'ADA', ticker: null, decimals: 0, quantity: '25000', text: '25,000', isNft: false, suspicious: true, policyId: 'ef'.repeat(28), assetName: 'ADA', description: null, picture: { kind: 'none' } },
  ] } } }, (page) => page.locator('#balance .sus').waitFor());
  await handed('popup-92-home-key-without-password.stubbed', { needsPassword: true });
  await handed('popup-93-settings-mainnet.stubbed', { network: 'mainnet', networkName: 'Mainnet', testNetwork: false }, {}, (page) => page.click('#tab-settings'));
  await handed('popup-94-send-mainnet-off.stubbed', { network: 'mainnet', networkName: 'Mainnet', testNetwork: false }, {}, (page) => page.click('#tab-send'));
  await handed('popup-95-could-not-start.stubbed', null, { state: { error: { code: 'INVALID', message: 'The wallet is restarting. Try again.' } } });
  await handed('popup-96-receive-addresses-run-out.stubbed', null, { receiveAddress: { value: { address: bob, index: 21, private: false, path: "m/1852'/1815'/0'/0/21", reused: true, gapLeft: 0, label: null, warnings: ['20 addresses have been handed out and none of them has been paid yet. This is one of those again: new ones come when one of them is used.'] } } }, async (page) => { await page.click('#tab-receive'); await page.locator('#receive-warnings').waitFor(); });
  await p.close();
  await site.close();

  // ---- the approval window, one request of every kind ---------------------------------------------------
  const asked = async (name, answers, after = async () => {}) => {
    if (!wanted(name)) return;
    const page = await context.newPage();
    await page.setViewportSize(APPROVAL);
    await page.addInitScript(...stub({ answers }));
    await page.goto(wallet.url('approve', `?id=${encodeURIComponent(name)}`));
    await page.locator('main.body').waitFor();
    await page.waitForTimeout(800);
    await after(page);
    await shot(page, name);
    const scrolls = await page.locator('main.body').evaluate((el) => el.scrollHeight > el.clientHeight + 4);
    if (scrolls) {
      await page.locator('main.body').evaluate((el) => { el.scrollTop = el.scrollHeight; });
      await shot(page, `${name}.scrolled`);
    }
    await page.close();
  };
  let k = 0;
  for (const name of Object.keys(REQUESTS)) {
    k += 1;
    if (name === 'unlock') continue;
    await asked(`approve-${String(k).padStart(2, '0')}-${name}`, { approval: { value: approvalOf(name) } });
  }
  await asked('approve-59-connect-other-site-more-choices', { approval: { value: approvalOf('connect-known-site') } }, async (page) => { await page.locator('#more-choices summary').click(); await page.locator('main.body').evaluate((el) => { el.scrollTop = el.scrollHeight; }); });
  await asked('approve-60-sign-several-one-open', { approval: { value: approvalOf('sign-several') } }, (page) => page.locator('details.tx summary').first().click());
  await asked('approve-61-queue-1-of-3', { approval: { value: approvalOf('pay', { queue: { position: 1, total: 3 } }) } });
  await asked('approve-62-mainnet-sending-turned-off', { approval: { value: approvalOf('pay', { testNetwork: false, networkName: 'Mainnet' }) } });
  await asked('approve-63-mainnet-sign-in', { approval: { value: approvalOf('sign-in', { testNetwork: false, networkName: 'Mainnet' }) } });
  await asked('approve-64-locked', { approval: { value: lockedApproval('pay') } });
  await asked('approve-65-locked-queue', { approval: { value: lockedApproval('pay', { queue: { position: 1, total: 2 } }) } });
  await asked('approve-66-locked-try-again-in', { approval: { value: lockedApproval('pay', { unlockNotBefore: Date.now() + 15_000 + 2000 }) } });
  await asked('approve-67-locked-wrong-password', { approval: { value: lockedApproval('pay') }, unlock: { error: { code: 'BAD_PASSWORD', message: 'That password is not right.' } } }, async (page) => {
    await page.fill('#pw', 'not the password');
    await page.click('#unlock-button');
    await page.locator('#error:not([hidden])').waitFor();
  });
  await asked('approve-68-request-is-over', { approval: { error: { code: 'NOT_FOUND', message: 'This request is no longer waiting.' } } });
  await asked('approve-69-too-quick', { approval: { value: approvalOf('pay') }, answer: { error: { code: 'TOO_SOON', message: 'That was too quick to have been read. Look at what is asked, then answer.' } } }, async (page) => {
    await page.click('#approve');
    await page.locator('#error:not([hidden])').waitFor();
    await page.waitForTimeout(800);
  });
  await asked('approve-70-failed-after-yes', { approval: { value: approvalOf('pay') }, answer: { error: { code: 'NETWORK', message: 'The wallet could not reach the network, so nothing was signed.' } } }, async (page) => {
    await page.click('#approve');
    await page.locator('#over').waitFor();
  });
  await asked('approve-71-nothing-to-connect-to', { approval: { value: { ...approvalOf('connect'), view: { title: 'Nothing to connect to', lead: 'cardafin.example asks to connect to your wallet.', rows: [], warnings: [], notes: [], action: 'Connect', risky: false, blocked: 'There is no wallet yet. Open the wallet from the toolbar and add one, then try again.', readyAfterMs: 600 } } } });

  if (wallet.requests.pages.length) problems.push(`a wallet page asked for something outside the package: ${wallet.requests.pages.join(', ')}`);

  // ---- contact sheets, for looking at many at once -------------------------------------------------------
  if (SHEETS) {
    mkdirSync(SHEETS, { recursive: true });
    const sheet = await context.newPage();
    for (const [kind, size, perSheet, cols, zoom] of [['popup', POPUP, 6, 3, 1], ['approve', APPROVAL, 8, 4, 1], ['tab', TAB, 2, 1, 1]]) {
      for (const scheme of ['light', 'dark']) {
        const files = taken[kind].filter((f) => f.endsWith(`.${scheme}.png`));
        for (let i = 0; i < files.length; i += perSheet) {
          const group = files.slice(i, i + perSheet);
          const w = size.width * zoom;
          const h = size.height * zoom;
          const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;background:#888;display:grid;grid-template-columns:repeat(${cols},${w}px);gap:6px;padding:6px;font:11px monospace;color:#fff">${group.map((f) => `<figure style="margin:0"><img src="file://${path.join(OUT, f)}" width="${w}" height="${h}"><figcaption>${f}</figcaption></figure>`).join('')}</body>`;
          const file = path.join(SHEETS, `sheet-${kind}-${scheme}-${String(i / perSheet + 1).padStart(2, '0')}.html`);
          writeFileSync(file, html);
          await sheet.setViewportSize({ width: cols * (w + 6) + 6, height: Math.ceil(group.length / cols) * (h + 22) + 12 });
          await sheet.goto(`file://${file}`);
          await sheet.screenshot({ path: file.replace(/\.html$/, '.png'), scale: 'css' });
        }
      }
    }
    await sheet.close();
  }
} finally {
  await wallet.close();
}

process.stdout.write(`${taken.popup.length + taken.approve.length + taken.tab.length} pictures in ${OUT}\n`);
for (const line of [...errors.map((e) => `page error: ${e}`), ...problems]) process.stdout.write(`${line}\n`);
if (errors.length || problems.length) process.exitCode = 1;
