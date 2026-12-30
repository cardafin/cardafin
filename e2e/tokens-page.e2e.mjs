#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /tokens from start to finish in a real browser, against a running dev
// console (`npm run console`), signed by its built-in test wallet:
//
//   a coin with an end date → make more → destroy some → edit its details →
//   an NFT → a collection of two → the end date passes (the dev network's
//   "next epoch") and the coin is locked for good — then the same things
//   seen in "What you hold", in the rail's totals, on the public page and
//   in the explorer.
//
//   npm run test:e2e                                        with the rest, on a server of its own
//   node e2e/tokens-page.e2e.mjs [--base http://localhost:8787] [--email you@example.com] [--shots dir]
//
// Without --base it starts a fresh dev console for itself. With --base, that
// console must not have Grace on another profile. Needs Playwright.

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { devServer, linkTestWallets } from './server.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const email = arg('email', 'tokens-e2e@example.com');
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const headers = { 'content-type': 'application/json', origin: base };
const signIn = async () => {
  await context.request.post(`${base}/v1/sessions/email/start`, { headers, data: { email } });
  assert.ok((await context.request.post(`${base}/v1/sessions/email/verify`, { headers, data: { email, code: '111111' } })).ok(), 'signed in');
};
await signIn();
// A profile opens the app pages only with an email, a wallet and a username.
if (!(await (await context.request.get(`${base}/v1/accounts/wallets`)).json()).wallets?.length) {
  linkTestWallets(base, email, 'grace');
  await signIn();
  await context.request.post(`${base}/v1/profiles/username`, { headers, data: { username: `tokens_${Date.now().toString(36).slice(-5)}` } });
}
const page = await context.newPage();
const problems = [];
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });

const shot = async (name, target = page, opts = {}) => { if (shots) await target.screenshot({ path: path.join(shots, `${name}.png`), ...opts }); };
const step = (text) => process.stdout.write(`  ${text}\n`);
const json = async (url) => (await context.request.get(`${base}${url}`)).json();
const tag = Date.now().toString(36).slice(-4).toUpperCase();

/** Click what asks the wallet, then say yes to each thing the built-in test wallet asks, until `done` shows. */
async function signWith(click, done) {
  await click();
  for (let i = 0; i < 6; i++) {
    const approve = page.locator('dialog.modal[open]').getByRole('button', { name: 'Approve' });
    const which = await Promise.race([approve.waitFor({ timeout: 20_000 }).then(() => 'ask'), done.waitFor({ timeout: 20_000 }).then(() => 'done')]);
    if (which === 'done') return;
    await approve.click();
    await page.waitForTimeout(150);
  }
  await done.waitFor({ timeout: 20_000 });
}
const field = (label) => page.getByLabel(label, { exact: true });
const row = (text) => page.locator('.tk-row', { hasText: text }).first();

// ---- a coin, fixed for good after an end date --------------------------------------------
await page.goto(`${base}/tokens`);
await page.getByRole('heading', { name: 'Tokens', exact: true }).waitFor();
await page.locator('.tk-row', { hasText: 'ADA' }).first().waitFor();
await shot('01-hold');
await page.getByRole('button', { name: 'Make a token' }).click();
await page.getByRole('heading', { name: 'Make a token' }).waitFor();
const coinName = `Harbour Coin ${tag}`;
await field('Name').fill(coinName);
await field('Ticker').fill('hrb');
await field('Decimals').fill('2');
await field('How many to make').fill('1,000');
await field('Description, if you like').fill('Points at the harbour café.');
await field('Link, if you like').fill('https://example.com/harbour');
await page.getByText('Fixed for good after…').click();
const lockAt = new Date(Date.now() + 20 * 60 * 1000);
await field('No more after').fill(new Date(lockAt.getTime() - lockAt.getTimezoneOffset() * 60000).toISOString().slice(0, 16));
await shot('02-make-form', page, { fullPage: true });
await page.getByRole('button', { name: 'Review', exact: true }).click();
await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
const review = await page.locator('.receipt').textContent();
assert.match(review, /What will exist[\s\S]*HRB[\s\S]*\+1,000/);
assert.match(review, /Yes, until [\s\S]*After that, never\./);
assert.match(review, /Policy id, new[\s\S]*Fingerprint[\s\S]*asset1/);
assert.match(review, /Network fee\s*₳0\.\d+[\s\S]*ADA that travels with them\s*₳1\.\d+/);
await shot('03-review', page, { fullPage: true });
await signWith(() => page.getByRole('button', { name: 'Sign in your wallet' }).click(), page.getByRole('heading', { name: 'It exists' }));
await shot('04-made', page, { fullPage: true });
step('made a coin: 1,000 HRB, fixed for good after 20 minutes');

await page.getByRole('link', { name: 'See it here' }).click();
await row(coinName).waitFor();
const unit = new URL(page.url()).searchParams.get('token');
assert.match(unit, /^[0-9a-f]{56,}$/);
assert.match(await row(coinName).textContent(), /1,000[\s\S]*More can be made until/);
await page.locator('.tk-mine').waitFor();
await shot('05-made-list');

// ---- make more ---------------------------------------------------------------------------
await page.getByRole('button', { name: 'Make more', exact: true }).click();
await field('How many more to make').fill('250');
await page.getByRole('dialog').getByRole('button', { name: 'Review', exact: true }).click();
await page.getByRole('dialog').locator('.receipt', { hasText: '+250' }).waitFor();
await shot('06-make-more');
await signWith(() => page.getByRole('dialog').getByRole('button', { name: 'Sign in your wallet' }).click(), page.locator('.tk-row', { hasText: coinName }).filter({ hasText: '1,250' }));
step('made more: 1,250');

// ---- destroy some ------------------------------------------------------------------------
await page.getByRole('button', { name: 'Destroy some', exact: true }).click();
await field('How many to destroy').fill('50.5');
await page.getByRole('dialog').getByRole('button', { name: 'Review', exact: true }).click();
await page.getByRole('dialog').locator('.receipt', { hasText: '-50.5' }).waitFor();
await shot('07-destroy');
await signWith(() => page.getByRole('dialog').getByRole('button', { name: 'Sign in your wallet' }).click(), page.locator('.tk-row', { hasText: coinName }).filter({ hasText: '1,199.5' }));
step('destroyed some: 1,199.5');
assert.equal((await json(`/v1/explorer/asset?id=${unit}`)).supply, '119950');

// ---- edit its details: kept by cardafin, served by the explorer ---------------------------
await page.getByRole('button', { name: 'Edit details', exact: true }).click();
await field('Ticker').fill('harb');
await field('Description').fill('Points at the harbour café and the ferry.');
await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click();
await page.locator('.tk-row', { hasText: coinName }).filter({ hasText: 'HARB' }).waitFor();
const edited = await json(`/v1/explorer/asset?id=${unit}`);
assert.deepEqual([edited.ticker, edited.description, edited.decimals], ['HARB', 'Points at the harbour café and the ferry.', 2]);
step('edited its details, no transaction: the explorer says HARB');

// ---- "Lock for good" says what is true ----------------------------------------------------
await page.getByRole('button', { name: 'Lock for good', exact: true }).click();
await page.getByRole('dialog').getByText('It locks itself on').waitFor();
await shot('08-lock-window');
await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click();

// ---- an NFT ------------------------------------------------------------------------------
await page.goto(`${base}/tokens?new=1`);
await page.locator('.seg').getByRole('button', { name: 'One token, 1 only' }).click();
const nftName = `Harbour Deed ${tag}`;
await field('Name').fill(nftName);
await page.getByText('No more can ever be made', { exact: true }).click();
await page.getByRole('button', { name: 'Review', exact: true }).click();
await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
assert.match(await page.locator('.receipt').textContent(), /One token, 1 only/);
await shot('09-nft-review', page, { fullPage: true });
await signWith(() => page.getByRole('button', { name: 'Sign in your wallet' }).click(), page.getByRole('heading', { name: 'It exists' }));
step('made an NFT');

// ---- a collection of two, in one transaction ----------------------------------------------
await page.goto(`${base}/tokens?new=1`);
await page.locator('.seg').getByRole('button', { name: 'A collection', exact: true }).click();
await field('Name of the collection').fill(`Harbour views ${tag}`);
await page.locator('#tk-it-0').fill(`View ${tag} 01`);
await page.locator('#tk-itd-0').fill('First light');
await page.locator('#tk-it-1').fill(`View ${tag} 02`);
await shot('10-collection-form', page, { fullPage: true });
await page.getByRole('button', { name: 'Review', exact: true }).click();
await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
assert.match(await page.locator('.receipt').textContent(), new RegExp(`2 tokens in Harbour views ${tag}`));
await shot('11-collection-review', page, { fullPage: true });
await signWith(() => page.getByRole('button', { name: 'Sign in your wallet' }).click(), page.getByRole('heading', { name: 'It exists' }));
step('made a collection of two NFTs in one transaction');

// ---- the end date passes: locked for good -------------------------------------------------
const epoch = await context.request.post(`${base}/testnet/api/epoch`, { headers, data: {} });
assert.ok(epoch.ok(), `the dev network moved on a day (${epoch.status()})`);
await page.goto(`${base}/tokens?view=made&token=${unit}`);
await row(coinName).waitFor();
assert.match(await row(coinName).textContent(), /No more can ever be made/);
await page.locator('.tk-detail', { hasText: 'No, never.' }).waitFor();
assert.equal(await page.getByRole('button', { name: 'Make more', exact: true }).count(), 0, 'no "Make more" on a locked token');
assert.equal(await page.getByRole('button', { name: 'Destroy some', exact: true }).count(), 0);
const refused = await context.request.post(`${base}/v1/assets/mint`, { headers, data: { payFrom: (await json('/v1/assets/mine')).tokens.find((t) => t.unit === unit).payFrom, kind: 'token', name: coinName, quantity: '1', policy: { id: unit.slice(0, 56) } } });
assert.equal((await refused.json()).error.details.reason, 'locked');
await shot('12-locked');
step('its end date passed: no more can ever be made, and the server refuses');

// ---- seen everywhere ---------------------------------------------------------------------
await page.goto(`${base}/tokens`);
await page.getByRole('searchbox', { name: 'Find a token' }).fill(coinName);
await row('HARB').waitFor();
// The fingerprint is in the row, shown only with "Show details" on.
await page.locator('.tk-row .tk-fp', { hasText: 'asset1' }).first().waitFor({ state: 'attached' });
assert.match(await row('HARB').textContent(), /1,199\.5[\s\S]*asset1/);
// (The totals that used to stand in the rail are on Home now: tokens are rows there, beside ADA.)
await row('HARB').click();
await page.locator('.tk-detail', { hasText: 'In existence' }).waitFor();
const detail = await page.locator('.tk-detail').textContent();
assert.match(detail, /You have\s*1,199\.5[\s\S]*In existence\s*1,199\.5[\s\S]*Your share\s*All of it[\s\S]*No, never\./);
await shot('13-hold-detail');
await page.getByRole('searchbox', { name: 'Find a token' }).fill('');
// Coins on top, the other tokens under the plain heading "Tokens": no tab to press, and no "NFT" on the page.
await page.locator('#tk-coins').waitFor();
await page.locator('#tk-tokens').waitFor();
assert.doesNotMatch(await page.locator('#main').innerText(), /NFT|One of a kind/, 'the page does not say NFT');
await page.locator('.tk-card', { hasText: nftName }).waitFor();
await page.locator('.tk-card', { hasText: `View ${tag} 02` }).waitFor();
await page.locator('.tk-card', { hasText: nftName }).click();
await page.locator('.tk-detail', { hasText: 'The only one' }).waitFor();
await shot('14-nfts');
assert.ok((await page.locator('#tk-coins').evaluate((el) => el.compareDocumentPosition(document.querySelector('#tk-tokens')))) & 4, 'Coins come before Tokens');
await shot('15-unasked');
step('in "What you hold", with the NFTs, and in the rail');

const assets = (await json('/v1/explorer/assets')).assets;
assert.ok(assets.some((a) => a.unit === unit && a.ticker === 'HARB' && a.supply === '119950'), 'in the explorer\'s token list');
assert.ok(assets.some((a) => a.name === nftName && a.kind === 'nft' && a.supply === '1'));
assert.equal(assets.filter((a) => a.name?.startsWith(`View ${tag}`) && a.kind === 'nft').length, 2);
await page.goto(`${base}/explorer?token=${unit}`);
await page.getByText(coinName).first().waitFor();
await shot('16-explorer');
step('in the explorer');

// ---- the public page, signed out -----------------------------------------------------------
const anon = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const pub = await anon.newPage();
await pub.goto(`${base}/tokens?token=${unit}`);
await pub.locator('.tk-detail', { hasText: 'In existence' }).waitFor();
const seen = await pub.locator('.tk-detail').textContent();
assert.match(seen, new RegExp(`${coinName}[\\s\\S]*In existence\\s*1,199\\.5[\\s\\S]*No, never\\.[\\s\\S]*Made by`));
assert.doesNotMatch(seen, /You have/);
await shot('17-public', pub);
await anon.close();
step('its public page, signed out');

// ---- a phone ---------------------------------------------------------------------------------
await page.setViewportSize({ width: 390, height: 844 });
await page.goto(`${base}/tokens`);
await row('HARB').waitFor();
await shot('18-phone-hold', page, { fullPage: true });
await page.goto(`${base}/tokens?view=made`);
await row(coinName).waitFor();
await shot('19-phone-made', page, { fullPage: true });
await page.goto(`${base}/tokens?new=1`);
await page.getByRole('heading', { name: 'Make a token' }).waitFor();
await shot('20-phone-make', page, { fullPage: true });
for (const p of [page]) assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), true, 'no sideways scroll on a phone');

await browser.close();
await server.stop();
if (problems.length) { process.stderr.write(`${problems.join('\n')}\n`); process.exit(1); }
process.stdout.write('tokens page: all of it works\n');
