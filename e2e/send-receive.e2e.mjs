#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Send and Receive, end to end, in a real browser against the dev console:
// fill the form, review, sign with the built-in test wallet, see it in
// "Sent", see it arrive for the other profile on /receive; a labelled
// address; your own accounts; tokens; every refusal; two wallets; a phone.
//
//   npm run test:e2e                                  with the rest, on a server of its own
//   node e2e/send-receive.e2e.mjs [--base http://localhost:8802] [--shots <folder for pictures>]
//
// Without --base it starts a fresh console for itself. It puts test wallets
// on two profiles itself (send-builder@ with Grace, Heidi and Ivan as
// @sendbuilder; send-friend@ with Judy as @nadia), so a console given with
// --base must not have those wallets on another profile. Needs Playwright.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { devServer } from './server.mjs';

/** The list under "To" is a first guess, then the server's answer: wait for it to say this, and say what it said if it never does. */
async function listSays(page, pattern) {
  const list = page.locator('#to-list');
  await page.waitForFunction((p) => new RegExp(p).test(document.querySelector('#to-list')?.innerText ?? ''), pattern, { timeout: 10_000 })
    .catch(async () => { throw new Error(`the list never said /${pattern}/; it says: ${JSON.stringify(await list.innerText())}`); });
}

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });
const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const { chromium } = createRequire(import.meta.url)('playwright');

const browser = await chromium.launch();
const problems = [];
const step = (name) => console.log(`ok  ${name}`);

/** A signed-in browser for `email`. The first time, its test wallets are linked and it gets a username. */
async function person(email, { wallets, username, displayName } = {}, viewport = { width: 1107, height: 640 }) {
  const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  const headers = { 'content-type': 'application/json', origin: base };
  const post = (url, data) => context.request.post(`${base}${url}`, { headers, data });
  const signIn = async () => {
    await post('/v1/sessions/email/start', { email });
    assert.ok((await post('/v1/sessions/email/verify', { email, code: '111111' })).ok(), `sign in as ${email}`);
  };
  await signIn();
  if (wallets && !(await (await context.request.get(`${base}/v1/accounts/wallets`)).json()).wallets?.length) {
    execFileSync(process.execPath, [path.join(root, 'scripts/link-test-wallets.mjs'), '--email', email, '--wallets', wallets, '--base', base], { stdio: 'ignore' });
    await signIn();
    await post('/v1/profiles/username', { username });
    if (displayName) await post('/v1/profiles/me', { displayName });
  }
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`${email} console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`${email} pageerror: ${e.message}`));
  // Refusals are part of the test: a refused quote answers 400 on purpose.
  page.on('response', (r) => { if (r.status() >= 400 && !/notifications|send\/quote|profiles\/public/.test(r.url())) problems.push(`${email} ${r.status()} ${r.url().replace(base, '')}`); });
  return { context, page };
}
const shot = async (page, name, fullPage = false) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage }); };
/** Answer every question the built-in test wallet asks, until `until` shows. */
async function wallet(page, until, answer = 'Approve') {
  for (let i = 0; i < 80; i++) {
    if (await page.locator(until).count()) return;
    const b = page.locator(`dialog.modal button:text-is("${answer}")`);
    if (await b.count()) await b.first().click().catch(() => {});
    await page.waitForTimeout(150);
  }
  throw new Error(`never saw ${until}`);
}

const a = await person('send-builder@example.com', { wallets: 'grace,heidi,ivan', username: 'sendbuilder' });
const b = await person('send-friend@example.com', { wallets: 'judy', username: 'nadia', displayName: 'Nadia Osei' });

// --- 1. the form, as the screenshot shows it
await a.page.goto(`${base}/send`, { waitUntil: 'networkidle' });
await shot(a.page, '00-send-empty');
await a.page.locator('#to').click();
await a.page.locator('#to').fill('nad'); // somebody you do not know yet is found from three letters of their @name
await a.page.locator('#to-list button').first().waitFor();
await shot(a.page, '01-send-suggestion');
await listSays(a.page, '@nadia\\s+Nadia Osei');
await a.page.locator('#to-list button').first().click();
assert.equal(await a.page.locator('#to').inputValue(), '@nadia');
await a.page.locator('.sr-amount').fill('12.5');
await a.page.locator('#note').fill('Coffee');
await shot(a.page, '02-send-filled', true);
step('form: suggestion picked, amount and note in');

// --- 2. review, sign with the built-in test wallet, the receipt
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.waitForTimeout(400);
await shot(a.page, '03-send-review', true);
const review = await a.page.locator('#review-step .receipt').innerText();
assert.match(review, /Not sent yet/);
assert.match(review, /@nadia\s+Nadia Osei/);
assert.match(review, /Coffee\s+₳12\.50/);
assert.match(review, /Network fee\s+₳0\.\d+/);
assert.match(review, /Comes out of\s+\S+ \/\d\s+₳12\.\d+/);
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
await a.page.waitForTimeout(600);
await shot(a.page, '04-send-done', true);
assert.match(await a.page.locator('#done .receipt').innerText(), /^Sent\s+No\. [0-9A-F]{4}-[0-9A-F]{4}/);
assert.match(await a.page.locator('#receipt-link').getAttribute('href'), /^\/explorer\?tx=[0-9a-f]{64}$/);
await a.page.locator('#sent .sr-row').first().waitFor();
assert.match(await a.page.locator('#sent .sr-row').first().innerText(), /@nadia\s+-₳12\.50\s+\w+ \d+, Coffee/);
step('review → signed by the test wallet → receipt → in "Sent"');

// --- 3. it arrives for the other profile
await b.page.goto(`${base}/receive`, { waitUntil: 'networkidle' });
await b.page.locator('#received .sr-row').first().waitFor();
assert.match(await b.page.locator('#received .sr-row').first().innerText(), /@sendbuilder\s+\+₳12\.50\s+\w+ \d+, Coffee/);
await shot(b.page, '05-receive-arrived', true);
await b.page.locator('#received .sr-row').first().click();
await b.page.locator('.rc-modal').waitFor();
assert.match(await b.page.locator('.rc-modal').innerText(), /Received[\s\S]*From\s+@sendbuilder[\s\S]*Coffee\s+₳12\.50/);
await shot(b.page, '06-receive-receipt');
await b.page.keyboard.press('Escape');
step('@nadia sees it on /receive, with its receipt');

// --- 4. an address for someone in particular: waiting, then received
await b.page.locator('#tab-ask').click(); // "Ask to be paid" is a tab of Receive now
await b.page.locator('#new-address').click();
await b.page.locator('#label').fill('Old bike, second hand');
await b.page.locator('#particular button[type=submit]').click();
await b.page.locator('.modal .addr').waitFor();
const given = (await b.page.locator('.modal .addr').innerText()).trim();
await shot(b.page, '07-receive-new-address');
await b.page.keyboard.press('Escape');
assert.match(await b.page.locator('#waiting').innerText(), /Old bike, second hand\s+Waiting\s+Given out/);
await shot(b.page, '08-receive-waiting', true);
await a.page.goto(`${base}/send`, { waitUntil: 'networkidle' });
await a.page.locator('#to').fill(given);
// A whole address is taken as it is pasted: nothing to click.
await a.page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
await a.page.locator('.sr-amount').fill('120');
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
await b.page.locator('#received .sr-row:has-text("Old bike")').waitFor({ timeout: 20000 });
assert.match(await b.page.locator('#received .sr-row:has-text("Old bike")').innerText(), /Old bike, second hand\s+\+₳120\.00\s+\w+ \d+, at an address/);
assert.equal(await b.page.locator('#waiting').count(), 0);
await shot(b.page, '09-receive-at-address', true);
step('a labelled address: Waiting, then Received "at an address" (the page saw it by itself)');

// --- 5. between my own accounts, and out of two accounts at once
await a.page.goto(`${base}/send`, { waitUntil: 'networkidle' });
await a.page.locator('#mode button:text-is("My own account")').click();
await a.page.locator('#to-own').selectOption({ label: await a.page.locator('#to-own option:has-text("Heidi /0")').innerText() });
await a.page.locator('.sr-amount').fill('5000');
await a.page.locator('#note').fill('Savings');
await a.page.locator('#accounts').waitFor();
const picked = await a.page.locator('#accounts').innerText();
assert.match(picked, /Grace \/0[\s\S]*Grace \/1/, `cardafin ticks two accounts of one wallet: ${picked}`);
await shot(a.page, '10-send-own-two-accounts', true);
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.waitForTimeout(300);
const move = await a.page.locator('#review-step .receipt').innerText();
assert.match(move, /Heidi \/0\s+Your own account/);
assert.match(move, /Comes out of\s+Grace \/0\s+₳[\d,.]+\s+Grace \/1\s+₳[\d,.]+/);
await shot(a.page, '11-send-own-review', true);
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
assert.match(await a.page.locator('#done .receipt').innerText(), /^Moved/);
await a.page.locator('#sent .sr-row').first().waitFor();
assert.match(await a.page.locator('#sent .sr-row').first().innerText(), /Heidi \/0\s+-₳5,000\.00\s+\w+ \d+, Savings/);
step('to my own account, out of two accounts of one wallet, one signature');

// --- 6. a token and ADA together, and "Choose from all N accounts"
await a.page.locator('#again').click();
await a.page.locator('#mode button:text-is("Someone")').click();
await a.page.locator('#to').fill('@nad');
await a.page.locator('#to-list button').first().waitFor();
await listSays(a.page, '@nadia\\s+Nadia Osei'); // someone you paid before: who they are
await shot(a.page, '12a-send-known-person');
// The list is part of the form: it never lies over the amount.
{
  const list = await a.page.locator('#to-list').boundingBox();
  const amount = await a.page.locator('.sr-amount-row').first().boundingBox();
  assert.ok(list.y + list.height <= amount.y + 1, 'the list of people ends above the amount');
}
// Her whole name, typed: taken as it stands, and the amount is next. Nothing to click.
await a.page.locator('#to').fill('@nadia');
await a.page.locator('#to-who', { hasText: /on cardafin|\S/i }).waitFor(); // said in the box itself
assert.equal(await a.page.locator('#to-list').isHidden(), true);
assert.equal(await a.page.evaluate(() => document.activeElement?.classList.contains('sr-amount')), true, 'the amount has the keyboard');
await a.page.locator('.sr-unit').click();
await shot(a.page, '12-send-unit-picker');
await a.page.locator('.sr-pop button:has-text("DRIP")').click();
await a.page.locator('.sr-amount').fill('1');
await a.page.locator('#add-token').click();
await a.page.locator('.sr-amount').nth(1).fill('2');
await a.page.locator('#choose-accounts').click();
await shot(a.page, '13-send-token-accounts', true);
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.waitForTimeout(300);
await shot(a.page, '14-send-token-review', true);
assert.match(await a.page.locator('#review-step .receipt').innerText(), /DRIP 1/);
await a.page.locator('#back').click();
await a.page.locator('#review').waitFor();
assert.equal(await a.page.locator('.sr-amount').first().inputValue(), '1', 'Back keeps what was typed');
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
await a.page.locator('#sent .sr-row').first().waitFor();
assert.match(await a.page.locator('#sent .sr-row').first().innerText(), /@nadia\s+-₳[\d.]+\s+\w+ \d+, and 1 more/);
await b.page.locator('#received .sr-row:has-text("and 1 more")', { hasText: '@sendbuilder' }).first().waitFor({ timeout: 20000 });
step('a token and ADA together; Back keeps the form; "and 1 more" on both sides');

// --- 7. refusals, in plain words
const says = async (re, what) => {
  await a.page.waitForFunction((s) => new RegExp(s).test(document.querySelector('#form-error')?.textContent ?? ''), re.source, { timeout: 8000 })
    .catch(async () => { throw new Error(`${what}: got "${await a.page.locator('#form-error').innerText()}"`); });
  step(`refusal, ${what}: "${await a.page.locator('#form-error').innerText()}"`);
};
await a.page.goto(`${base}/send`, { waitUntil: 'networkidle' });
await a.page.locator('#review').click();
await says(/Say who it goes to/, 'nobody chosen');
await a.page.locator('#to').fill('@nadia');
await a.page.locator('#review').click();
await says(/Put in an amount/, 'no amount');
await a.page.locator('.sr-amount').fill('99999999');
await a.page.locator('#review').click();
await says(/more ADA than you can send/, 'more than there is');
await a.page.locator('.sr-amount').fill('1');
await a.page.locator('#to').fill('addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x');
await a.page.locator('#to-hint.err').waitFor();
assert.match(await a.page.locator('#to-hint').innerText(), /This address is on another network/);
assert.equal(await a.page.locator('#to-list').isHidden(), true, 'said under the field, not in a list over the form');
await shot(a.page, '15-send-wrong-network');
await a.page.locator('#review').click();
await says(/on Mainnet, and this is/, 'an address on another network');
await a.page.locator('#to').fill('@nobody_here');
await a.page.locator('#review').click();
await says(/Nobody on cardafin can be paid as @nobody_here/, 'unknown username');
await a.page.locator('#to').fill('@sendbuilder');
await a.page.locator('#review').click();
await says(/That is you/, 'yourself');

// the wallet says no; then the wrong wallet is open
await a.page.locator('#to').fill('@nadia');
await a.page.locator('.sr-amount').fill('3');
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.locator('#sign').click();
await wallet(a.page, '#sign-error:not(:empty)', 'Decline');
assert.match(await a.page.locator('#sign-error').innerText(), /You said no in the wallet, so nothing was sent/);
step(`refusal, wallet declined: "${await a.page.locator('#sign-error').innerText()}"`);
const from = (await a.page.locator('#review-step .receipt').innerText()).match(/Comes out of\s+(\S+) \/\d/)[1];
const other = from === 'Ivan' ? 'Heidi' : 'Ivan';
await a.page.locator('#dev-signer').selectOption({ label: other });
await a.page.waitForFunction((n) => document.querySelector('#sign-status')?.textContent.includes(`is on ${n}`), other, { timeout: 8000 });
await shot(a.page, '16-send-wrong-wallet', true);
await a.page.locator('#sign').click();
await wallet(a.page, '#sign-error:not(:empty)');
const wrong = await a.page.locator('#sign-error').innerText();
assert.match(wrong, new RegExp(`Open ${from} in`), wrong);
step(`refusal, the wallet for that account is not open: "${wrong}"`);
await a.page.locator('#dev-signer').selectOption({ label: from });
await a.page.waitForFunction(() => /signs this/.test(document.querySelector('#sign-status')?.textContent ?? ''), null, { timeout: 8000 });
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
step('…and with the right wallet open it goes through');

// --- 8. accounts of two wallets: each wallet signs in turn
await a.page.locator('#again').click();
await a.page.locator('#to').fill('@nadia');
await a.page.keyboard.press('Escape');
await a.page.locator('.sr-amount').fill('2');
await a.page.locator('#choose-accounts').click();
while (await a.page.locator('#accounts input:checked').count()) await a.page.locator('#accounts input:checked').first().click();
await a.page.locator('#accounts label:has-text("Ivan /0") input').click();
await a.page.locator('#accounts label:has-text("Heidi /0") input').click();
assert.equal(await a.page.locator('#accounts input:checked').count(), 2);
await a.page.locator('.sr-amount').fill('6000');
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
await a.page.waitForFunction(() => /Signature 1 of 2/.test(document.querySelector('#sign-status')?.textContent ?? ''), null, { timeout: 8000 });
assert.match(await a.page.locator('#sign').innerText(), /Sign with (Ivan|Heidi)/);
await shot(a.page, '17-send-two-wallets-review', true);
await a.page.locator('#sign').click();
await wallet(a.page, '#sign-status:has-text("Signature 2 of 2")');
await a.page.waitForFunction(() => /signs this/.test(document.querySelector('#sign-status')?.textContent ?? ''), null, { timeout: 8000 });
await shot(a.page, '18-send-two-wallets-second', true);
await a.page.locator('#sign').click();
await wallet(a.page, '#done');
assert.match(await a.page.locator('#done .receipt').innerText(), /Comes out of\s+(Ivan|Heidi) \/0[\s\S]*(Ivan|Heidi) \/0/);
await shot(a.page, '19-send-two-wallets-done', true);
step('out of accounts of two wallets: two signatures, one payment');

// --- 9. the public page "Copy link" points at, and /pay
await a.page.goto(`${base}/@nadia`, { waitUntil: 'networkidle' });
assert.match(await a.page.locator('#person').innerText(), /Nadia Osei\s+@nadia\s+On cardafin since \w+ \d{4}/);
await shot(a.page, '23-person-signed-in');
await a.page.locator('#pay').click();
await a.page.locator('#to').waitFor();
assert.equal(await a.page.locator('#to').inputValue(), '@nadia');
const out = await browser.newContext({ viewport: { width: 1107, height: 640 } });
const anyone = await out.newPage();
await anyone.goto(`${base}/@nadia`, { waitUntil: 'networkidle' });
assert.match(await anyone.locator('#pay').innerText(), /Sign in to pay/);
await shot(anyone, '24-person-signed-out');
await anyone.goto(`${base}/@nobody_here`, { waitUntil: 'networkidle' });
assert.match(await anyone.locator('#person').innerText(), /No one is @nobody_here/);
// /pay: make a link to ask with; whoever opens it is taken to Send with it all filled in
await b.page.goto(`${base}/pay`, { waitUntil: 'networkidle' });
// A request is kept by cardafin now: "Ask" makes it, and its link is its own page.
await b.page.locator('#ask-amount').fill('4.5');
await b.page.locator('#ask-note').fill('Tickets');
await b.page.locator('#ask-go').click();
await b.page.locator('#ask-link').waitFor();
const kept = (await b.page.locator('#ask-link').innerText()).trim();
assert.match(kept, new RegExp(`^${base}/pay\\?r=req_[A-Za-z0-9_-]{20}$`));
await b.page.locator('#ask-list [data-request="open"]').first().waitFor();
await shot(b.page, '25-pay-ask', true);
await anyone.goto(kept, { waitUntil: 'networkidle' });
assert.match(await anyone.locator('#pay').innerText(), /Nadia Osei\s+@nadia\s+Asks for\s+₳4\.50[\s\S]*For\s+Tickets[\s\S]*Sign in to pay/);
await shot(anyone, '25b-pay-request-signed-out');
// The older kind of link (only a link, nothing kept) still opens.
const link = `${base}/pay?to=nadia&amount=4.50&note=Tickets`;
await anyone.goto(link, { waitUntil: 'networkidle' });
assert.match(await anyone.locator('#pay').innerText(), /Nadia Osei\s+@nadia\s+Asks you for\s+₳4\.50[\s\S]*For\s+Tickets[\s\S]*Sign in to pay/);
await shot(anyone, '26-pay-asked-signed-out');
await a.page.goto(link, { waitUntil: 'networkidle' });
await shot(a.page, '27-pay-asked');
await a.page.locator('#pay-go').click();
await a.page.locator('#to').waitFor();
assert.deepEqual([await a.page.locator('#to').inputValue(), await a.page.locator('.sr-amount').inputValue(), await a.page.locator('#note').inputValue()], ['@nadia', '4.50', 'Tickets']);
await a.page.locator('#review').click();
await a.page.locator('#review-step').waitFor();
assert.match(await a.page.locator('#review-step .receipt').innerText(), /Tickets\s+₳4\.50/);
await a.page.locator('#back').click();
step('/@username (signed in, signed out, nobody) and /pay: a link to ask with, opened by anyone, lands in Send filled in');

// --- 10. phone width
const phoneA = await person('send-builder@example.com', {}, { width: 390, height: 844 });
await phoneA.page.goto(`${base}/send`, { waitUntil: 'networkidle' });
await shot(phoneA.page, '20-phone-send', true);
await phoneA.page.locator('#to').fill('@nadia');
await phoneA.page.locator('.sr-amount').fill('4.8');
await phoneA.page.locator('#review').click();
await phoneA.page.locator('#review-step').waitFor();
await phoneA.page.waitForTimeout(300);
await shot(phoneA.page, '21-phone-review', true);
assert.equal(await phoneA.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll on a phone (send)');
await phoneA.page.locator('#back').click();
const phoneB = await person('send-friend@example.com', {}, { width: 390, height: 844 });
await phoneB.page.goto(`${base}/receive`, { waitUntil: 'networkidle' });
await shot(phoneB.page, '22-phone-receive', true);
assert.equal(await phoneB.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no sideways scroll on a phone (receive)');
step('phone width: no sideways scroll');

await browser.close();
await server.stop();
if (problems.length) {
  console.log(`PROBLEMS\n${[...new Set(problems)].join('\n')}`);
  process.exit(1);
}
console.log('all good');
