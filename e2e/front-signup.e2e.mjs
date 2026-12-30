#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Signing up and signing in, as a person does it in a browser, against a
// dev console. It uses the test wallet that the dev console builds into the
// page, and approves in its on-page windows.
//
//   npm run test:e2e                                  with the rest, on a server of its own
//   node e2e/front-signup.e2e.mjs [--base http://localhost:8787] [--out <folder for pictures>]
//
// What it proves:
//   1. email first, then a wallet, then a username; the app pages stay shut until then
//   2. wallet first, then an email, then a username
//   3. coming back with each method: email code, password, wallet, and the
//      authenticator app's second step (a code, and a recovery code)
//   4. the last email and the last wallet are refused, on the page and by the server
//   5. an email that already has a profile, met in the wallet-first walk
//   6. ?next= goes only to a path on this site
//
// Needs Playwright (npm i --no-save playwright). Without --base it starts a
// fresh console for itself. Each run uses fresh emails and usernames; the
// wallets (Heidi, Ivan, Judy, Frank) must not be on a profile yet, so a
// console given with --base has to be freshly started.

import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { devServer } from './server.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 && args[i + 1] ? args[i + 1] : fallback; };
const server = await devServer(flag('base', null));
const base = server.base;
const out = flag('out', null);
if (out) mkdirSync(out, { recursive: true });

const run = Date.now().toString(36).slice(-5);
const EMAIL_A = `front-a-${run}@example.com`;
const EMAIL_B = `front-b-${run}@example.com`;
const NAME_A = `front_a_${run}`;
const NAME_B = `front_b_${run}`;
const PASSWORD = `correct horse ${run}`;
const CODE = '111111';

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const problems = [];

async function person(viewport = { width: 1105, height: 700 }, { blocked = false } = {}) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text()) && !(blocked && /ERR_FAILED/.test(m.text()))) problems.push(`console: ${m.text()}`); });
  return { context, page };
}

const shot = async (page, name) => { if (out) await page.screenshot({ path: path.join(out, `${name}.png`), fullPage: true }); };
const call = (page, url, body) => page.evaluate(async ([u, b]) => {
  const res = await fetch(u, b === null ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
  return { status: res.status, body: await res.json().catch(() => null) };
}, [url, body ?? null]);
const me = async (page) => (await call(page, '/v1/profiles/me')).body;

/** Press Approve in the test wallet's windows for as long as they keep coming, until `done()` is true. */
async function approveUntil(page, done, what) {
  const approve = page.locator('dialog.modal[open] button', { hasText: 'Approve' });
  for (let i = 0; i < 150; i += 1) {
    if (await done()) return;
    if (await approve.count()) await approve.first().click().catch(() => {});
    await page.waitForTimeout(100);
  }
  throw new Error(`timed out: ${what}`);
}

async function pickWallet(page, who, scope = page) {
  await scope.locator('.wallet-pick').first().waitFor();
  await scope.locator('select[aria-label="Test wallet"]').selectOption({ label: who });
  await page.waitForTimeout(150);
  await scope.locator('.wallet-pick').first().click();
}

async function typeCode(page, id, code = CODE) {
  await page.locator(`#${id}`).waitFor();
  await page.locator(`#${id}`).fill(code); // the sixth digit sends the form
}

async function chooseUsername(page, name) {
  await page.locator('#username').fill(name);
  await page.getByText(`@${name} is free.`).waitFor();
  await page.getByRole('button', { name: 'Take this username' }).click();
}

// RFC 6238, as an authenticator app does it.
function totp(secretBase32, at = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of secretBase32.replace(/[\s=]/g, '').toUpperCase()) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 30_000)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const o = mac[mac.length - 1] & 15;
  return String(((mac.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}

const step = (text) => process.stdout.write(`  ok  ${text}\n`);
const at = (page) => page.url().replace(base, '');

try {
  // ---- 1. email first, then wallet, then username --------------------------------------
  const a = await person();
  await a.page.goto(`${base}/send`);
  await a.page.waitForURL(/\/signin\?next=%2Fsend/);
  step('a private page, signed out, sends you to /signin?next=…');
  await a.page.locator('#email').fill(EMAIL_A);
  await a.page.locator('.wallet-pick').first().waitFor();
  await shot(a.page, 'signin-1-choose');
  await a.page.getByRole('button', { name: 'Continue' }).click();
  await a.page.getByRole('heading', { name: 'Check your email' }).waitFor();
  await shot(a.page, 'signin-2-code');
  await typeCode(a.page, 'code');
  await a.page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
  assert.equal((await me(a.page)).needs, 'wallet');
  await a.page.locator('.wallet-pick').first().waitFor();
  await shot(a.page, 'signin-3-needs-wallet');
  step('email + code makes the profile, and it needs a wallet next');

  // The app pages stay shut until the profile is complete.
  await a.page.goto(`${base}/wallets`);
  await a.page.waitForURL(/\/signin\?next=%2Fwallets/);
  await a.page.goto(`${base}/signin?next=%2Fsend`);
  step('an app page with an unfinished profile comes back to /signin');

  await pickWallet(a.page, 'Heidi');
  await approveUntil(a.page, async () => (await a.page.getByRole('heading', { name: 'One last thing' }).count()) > 0, 'Heidi linked');
  assert.equal((await me(a.page)).needs, 'username');
  await shot(a.page, 'signin-4-needs-username');
  await chooseUsername(a.page, NAME_A);
  await a.page.waitForURL(`${base}/send`);
  const doneA = await me(a.page);
  assert.deepEqual([doneA.needs, doneA.username, doneA.emails.length, doneA.wallets.length], [null, NAME_A, 1, 1]);
  const walletsA = (await call(a.page, '/v1/accounts/wallets')).body.wallets;
  assert.equal(walletsA.length, 1);
  assert.ok(walletsA[0].stakeAccounts.some((s) => s.linked && s.hasAccountKey), 'the wallet shared its accounts');
  step(`email first: wallet linked (${walletsA[0].name}, accounts: ${walletsA[0].stakeAccounts.length}), @${NAME_A} claimed, needs null, landed on ?next= (${at(a.page)})`);

  // ---- 2. wallet first, then email, then username -----------------------------------------
  const b = await person();
  await b.page.goto(`${base}/signin`);
  await pickWallet(b.page, 'Ivan');
  await approveUntil(b.page, async () => (await b.page.getByRole('heading', { name: 'Finish your profile' }).count()) > 0, 'Ivan signed in');
  const startB = await me(b.page);
  assert.deepEqual([startB.needs, startB.emails.length, startB.wallets.length], ['email', 0, 1]);
  await shot(b.page, 'signin-5-wallet-first-needs-email');
  step('wallet first: the wallet starts the profile, and it needs an email next');

  // 5 (here, while Ivan's profile is unfinished): an email that already has a profile.
  await b.page.locator('#new-email').fill(EMAIL_A);
  await b.page.getByRole('button', { name: 'Send me a code' }).click();
  await typeCode(b.page, 'new-email-code');
  await b.page.getByText('That email already has a profile.').waitFor();
  await shot(b.page, 'signin-6-email-has-a-profile');
  assert.equal((await me(b.page)).needs, 'email', 'nothing was merged or moved');
  await b.page.getByRole('button', { name: 'Use another email' }).first().click();
  step('wallet first: an email that already has a profile is refused, with a way on');

  await b.page.locator('#new-email').fill(EMAIL_B);
  await b.page.getByRole('button', { name: 'Send me a code' }).click();
  await typeCode(b.page, 'new-email-code', '000000');
  await b.page.getByText(/That code is not right/).waitFor();
  await b.page.locator('#new-email-code').fill(CODE);
  await b.page.getByRole('heading', { name: 'One last thing' }).waitFor();
  await chooseUsername(b.page, NAME_B);
  await b.page.waitForURL(`${base}/`);
  const doneB = await me(b.page);
  assert.deepEqual([doneB.needs, doneB.username, doneB.emails[0].email, doneB.wallets.length], [null, NAME_B, EMAIL_B, 1]);
  assert.equal((await call(b.page, '/v1/accounts/wallets')).body.wallets.length, 1, 'the wallet shows on the wallets page');
  step(`wallet first: a wrong code is refused, the right one adds the email, @${NAME_B} claimed, needs null, landed on ${at(b.page)}`);

  // ---- 4. the last email and the last wallet ------------------------------------------------
  await a.page.goto(`${base}/profile`);
  await a.page.getByRole('heading', { name: 'Emails', exact: true }).waitFor();
  await a.page.getByText('any of its', { exact: false }).or(a.page.getByText('its account signs you in', { exact: false })).first().waitFor();
  await shot(a.page, 'profile-1');
  await a.page.locator('#emails').getByRole('button', { name: 'Remove' }).first().click();
  await a.page.getByRole('dialog', { name: 'This email stays' }).waitFor();
  await shot(a.page, 'profile-2-last-email');
  await a.page.getByRole('button', { name: 'Close' }).first().click();
  await a.page.getByRole('button', { name: 'Disconnect' }).last().click();
  // The only wallet stays; what is offered instead is pausing payments to the name (or nothing, with no name yet).
  const stays = a.page.getByRole('dialog', { name: /^Stop payments to .+\?$/ });
  await stays.getByText('is the only wallet that signs you in, so it stays on your profile.', { exact: false }).waitFor();
  assert.equal(await stays.locator('#stop-confirm').count(), 0, 'the only wallet cannot be stopped');
  await shot(a.page, 'profile-3-last-wallet');
  await stays.getByRole('button', { name: 'Cancel' }).click();
  const heidi = (await me(a.page)).wallets[0].rewardAddress;
  const lastEmail = await call(a.page, '/v1/sessions/unlink', { kind: 'email', email: EMAIL_A });
  const lastWallet = await call(a.page, '/v1/sessions/unlink', { kind: 'wallet', rewardAddress: heidi });
  assert.deepEqual([lastEmail.status, lastEmail.body.error.details.reason], [409, 'last-email']);
  assert.deepEqual([lastWallet.status, lastWallet.body.error.details.reason], [409, 'last-wallet']);
  step('the last email and the last wallet are refused: on the page ("This email stays"; the only wallet "stays on your profile", with pausing offered instead) and by the server (409 last-email, 409 last-wallet)');

  // With a second wallet the first can go; then the second is the last.
  await a.page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
  const adding = a.page.getByRole('dialog', { name: 'Add a wallet' });
  await pickWallet(a.page, 'Judy', adding);
  await approveUntil(a.page, async () => (await a.page.locator('#wallets .m-row b', { hasText: 'Judy' }).count()) > 0, 'Judy added');
  assert.equal((await me(a.page)).wallets.length, 2);
  await a.page.locator('#wallets .m-row', { hasText: 'Heidi' }).getByRole('button', { name: 'Disconnect' }).click();
  // "Stop payments to this wallet": what will happen is said first, then confirmed.
  const stopping = a.page.getByRole('dialog', { name: 'Stop payments to Heidi?' });
  await stopping.getByText('cardafin cannot recover it.', { exact: false }).waitFor();
  await shot(a.page, 'profile-4-stop-payments');
  await stopping.locator('#stop-confirm').click();
  await a.page.getByText('Payments to Heidi are stopped', { exact: false }).first().waitFor();
  const left = (await me(a.page)).wallets;
  assert.equal(left.length, 1);
  const again = await call(a.page, '/v1/sessions/unlink', { kind: 'wallet', rewardAddress: left[0].rewardAddress });
  assert.equal(again.body.error.details.reason, 'last-wallet');
  step('with a second wallet (Judy) the first (Heidi) can be disconnected; then Judy is the last and stays');

  // ---- 3. coming back, with each method ---------------------------------------------------------
  // A password, set on the profile page.
  await a.page.getByRole('button', { name: 'Set password' }).click();
  await a.page.locator('#new-password').fill(PASSWORD);
  await a.page.getByRole('dialog').getByRole('button', { name: 'Set password' }).click();
  // The toast says it twice: once on the screen, once in a hidden line a screen reader hears. Wait for the one you see.
  await a.page.locator('.toast', { hasText: 'Password set' }).waitFor();

  const r1 = await person();
  await r1.page.goto(`${base}/signin?next=%2Fhelp%23change`);
  await r1.page.locator('#email').fill(EMAIL_A);
  await r1.page.getByRole('button', { name: 'Continue' }).click();
  await typeCode(r1.page, 'code');
  await r1.page.waitForURL(`${base}/help#change`);
  step(`coming back with the email code: straight to ?next= (${at(r1.page)})`);
  await r1.context.close();

  const r2 = await person();
  await r2.page.goto(`${base}/signin`);
  await r2.page.getByRole('button', { name: 'Use a password instead' }).click();
  await r2.page.locator('#email').fill(EMAIL_A);
  await r2.page.locator('#password').fill('not the password');
  await r2.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await r2.page.getByText('That email and password do not match.').waitFor();
  await r2.page.locator('#password').fill(PASSWORD);
  await r2.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await r2.page.waitForURL(`${base}/`);
  step('coming back with the password: a wrong one is refused, the right one signs in');
  await r2.context.close();

  const r3 = await person();
  await r3.page.goto(`${base}/signin?next=%2Fprofile`);
  await pickWallet(r3.page, 'Judy');
  await approveUntil(r3.page, async () => r3.page.url() === `${base}/profile`, 'Judy signed in');
  await r3.page.getByRole('heading', { name: 'Security' }).waitFor();
  assert.equal((await me(r3.page)).username, NAME_A);
  assert.equal((await me(r3.page)).session.signedInWith.kind, 'wallet');
  await r3.page.getByText('Signed in with Judy', { exact: false }).first().waitFor();
  step('coming back with the wallet: one signature, signed in to the same profile');

  // A wallet that was disconnected no longer signs in to that profile: it would start a new one.
  // (Not done here: it would use up Heidi for the next run.)

  // The authenticator app: set up on the profile page, then asked for after the password and the email code.
  await a.page.getByRole('button', { name: 'Set up' }).click();
  await a.page.locator('.totp-key').waitFor();
  assert.ok(await a.page.locator('.qr-box svg').count(), 'the QR code is drawn');
  const secret = (await a.page.locator('.totp-key').textContent()).replace(/\s/g, '');
  await shot(a.page, 'profile-4-authenticator-setup');
  await a.page.locator('#totp-code').fill(totp(secret));
  await a.page.getByRole('button', { name: 'Turn on' }).click();
  await a.page.getByRole('dialog', { name: 'Save your recovery codes' }).waitFor();
  const recovery = await a.page.locator('.recovery code').allTextContents();
  assert.equal(recovery.length, 10);
  await shot(a.page, 'profile-5-recovery-codes');
  await a.page.getByRole('button', { name: 'I saved them' }).click();
  await a.page.getByText('On. 10 recovery codes left').waitFor();

  const r4 = await person();
  await r4.page.goto(`${base}/signin`);
  await r4.page.getByRole('button', { name: 'Use a password instead' }).click();
  await r4.page.locator('#email').fill(EMAIL_A);
  await r4.page.locator('#password').fill(PASSWORD);
  await r4.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await r4.page.getByRole('heading', { name: 'One more step' }).waitFor();
  assert.equal((await call(r4.page, '/v1/sessions/current')).body.signedIn, false, 'the password alone does not sign in');
  await shot(r4.page, 'signin-7-authenticator');
  await r4.page.getByRole('button', { name: 'Use a recovery code' }).click();
  await r4.page.locator('#recovery').fill(recovery[0]);
  await r4.page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await r4.page.waitForURL(`${base}/`);
  step('authenticator app on: the password is only the first step; a recovery code finishes it');
  await r4.context.close();

  const r5 = await person();
  await r5.page.goto(`${base}/signin`);
  await r5.page.locator('#email').fill(EMAIL_A);
  await r5.page.getByRole('button', { name: 'Continue' }).click();
  await typeCode(r5.page, 'code');
  await r5.page.getByRole('heading', { name: 'One more step' }).waitFor();
  // A code works once: the one that turned the app on is spent, so wait for the next 30 seconds.
  const usedStep = Math.floor(Date.now() / 30_000);
  await r5.page.locator('#totp').fill('000000');
  await r5.page.getByText('That code is not right.').waitFor();
  while (Math.floor(Date.now() / 30_000) === usedStep) await r5.page.waitForTimeout(500);
  await r5.page.locator('#totp').fill(totp(secret));
  await r5.page.waitForURL(`${base}/`);
  step('authenticator app on: the email code is only the first step; a wrong code is refused, the app\'s code finishes it');
  await r5.context.close();

  // The wallet stays one step even with the app on (it is already something you hold).
  await r3.page.goto(`${base}/profile`);
  await r3.page.getByRole('button', { name: 'Sign out' }).last().click();
  await r3.page.waitForURL(`${base}/`);
  await r3.page.goto(`${base}/signin`);
  await pickWallet(r3.page, 'Judy');
  await approveUntil(r3.page, async () => r3.page.url() === `${base}/`, 'Judy signed in again');
  step('authenticator app on: the wallet still signs in in one step');

  // ---- 6. ?next= ------------------------------------------------------------------------------------
  for (const bad of ['//evil.example/x', 'https://evil.example/', '/\\evil.example', 'javascript:alert(1)']) {
    await r3.page.goto(`${base}/signin?next=${encodeURIComponent(bad)}`);
    await r3.page.waitForURL(`${base}/`);
  }
  await r3.page.goto(`${base}/signin?next=${encodeURIComponent('/wallet?id=x#top')}`);
  await r3.page.waitForURL(`${base}/wallet?id=x#top`);
  step('?next= goes to a path on this site, and to the wallets page for anything else');

  // ---- pictures: no wallet in the browser, and a phone -----------------------------------------------
  const n = await person(undefined, { blocked: true }); // the built-in test wallet is kept from loading
  await n.context.route('**/dev/wallet/**', (route) => route.abort());
  await n.page.goto(`${base}/signin`);
  await n.page.getByText('No wallet found in this browser.').waitFor();
  await shot(n.page, 'signin-8-no-wallet');
  step('no wallet in the browser: the page says how to get the Cardafin Web Wallet');
  await n.context.close();

  if (out) {
    const phone = await person({ width: 390, height: 844 });
    await phone.page.goto(`${base}/`);
    await phone.page.waitForLoadState('networkidle');
    await shot(phone.page, 'phone-home');
    await phone.page.goto(`${base}/help`);
    await phone.page.waitForLoadState('networkidle');
    await shot(phone.page, 'phone-help');
    await phone.page.goto(`${base}/signin`);
    await phone.page.locator('.wallet-pick').first().waitFor();
    await shot(phone.page, 'phone-signin');
    await pickWallet(phone.page, 'Judy');
    await approveUntil(phone.page, async () => phone.page.url() === `${base}/`, 'Judy on the phone');
    await phone.page.goto(`${base}/profile`);
    await phone.page.getByRole('heading', { name: 'Security' }).waitFor();
    await phone.page.waitForLoadState('networkidle');
    await shot(phone.page, 'phone-profile');
    const wide = await phone.page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.equal(wide, false, 'the profile page does not scroll sideways on a phone');
    await phone.context.close();
  }

  assert.deepEqual(problems, [], 'no page errors');
  process.stdout.write('all sign-up and sign-in paths passed\n');
} catch (error) {
  process.stderr.write(`FAILED: ${error.stack ?? error}\n`);
  if (problems.length) process.stderr.write(`page problems:\n  ${problems.join('\n  ')}\n`);
  process.exitCode = 1;
} finally {
  await browser.close();
  await server.stop();
}
