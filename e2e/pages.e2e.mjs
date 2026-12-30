// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every page, looked at the way a careful person would before a release:
//
//   - signed in, at 1440, 1024 and 390 px wide: nothing scrolls sideways, the
//     places can be reached (the rail, also at phone width), nothing in the
//     console, no request that failed, nothing the hosted server's
//     Content-Security-Policy would refuse;
//   - signed out: the pages anyone may see draw the same way; every other
//     page goes to sign-in and comes back to the same page afterwards;
//   - a profile that is not finished (no wallet yet) is led to finish it;
//   - an address that is no page shows the not-found page, with status 404;
//   - the API answers mistakes with clean JSON.
//
//   node e2e/pages.e2e.mjs [--base http://localhost:8787] [--shots <folder>]
//
// Needs Playwright (npm i --no-save playwright). Test wallets and made-up money only.

import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { watch } from './people.mjs';
import { devServer, linkTestWallets } from './server.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();

const EMAIL = 'pages-walk@example.com';
const USERNAME = 'pages_walk';
const CODE = '111111';
const WIDTHS = [[1440, 900], [1024, 768], [390, 844]];
const headers = { 'content-type': 'application/json', origin: base };

const problems = [];
let passed = 0;
const check = (ok, what) => { if (ok) passed += 1; else problems.push(`FAILED: ${what}`); };

async function signIn(context, email) {
  await context.request.post(`${base}/v1/sessions/email/start`, { headers, data: { email } });
  const r = await context.request.post(`${base}/v1/sessions/email/verify`, { headers, data: { email, code: CODE } });
  if (!r.ok()) throw new Error(`sign-in failed: ${r.status()}`);
}

// A finished profile: an email, two test wallets with history, a username.
{
  const context = await browser.newContext();
  await signIn(context, EMAIL);
  linkTestWallets(base, EMAIL, 'grace,heidi');
  await signIn(context, EMAIL);
  await context.request.post(`${base}/v1/profiles/username`, { headers, data: { username: USERNAME } });
  await context.close();
}

const summary = await (await fetch(`${base}/v1/explorer/summary`)).json();
const block = summary.tip.block;

/** Pages only a signed-in person sees. */
const PRIVATE = ['/wallets', '/send', '/receive', '/history', '/address-book', '/tokens', '/tokens?new=1', '/apps', '/apps/yours', '/profile'];
/** Pages anyone may see. */
const OPEN = ['/', '/signin', '/help', '/contracts', '/contracts?c=sell', '/contracts?c=auction', '/explorer', '/explorer?view=blocks', '/explorer?view=txs', '/explorer?view=tokens', '/explorer?view=pools', `/explorer?block=${block}`, `/@${USERNAME}`, '/no-such-page'];

const nameOf = (url) => (url === '/' ? 'home' : url.replace(/^\//, '').replace(/[^a-z0-9@_-]+/gi, '-'));

async function look(page, url, width, tag) {
  const label = `${tag} ${url} at ${width}`;
  const res = await page.goto(base + url, { waitUntil: 'networkidle' });
  await page.waitForTimeout(250);
  check(res.status() === (url === '/no-such-page' ? 404 : 200), `${label}: status ${res.status()}`);
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  check(wide <= width + 1, `${label}: the page scrolls sideways (${wide} > ${width})`);
  check((await page.locator('main').innerText()).trim().length > 0, `${label}: the page drew something`);
  check(await page.locator('[aria-busy="true"]').count() === 0, `${label}: nothing is still loading`);
  if (shots) await page.screenshot({ path: path.join(shots, `${tag}-${width}-${nameOf(url)}.png`), fullPage: true });
}

// ---- signed in, three widths ------------------------------------------------
for (const [width, height] of WIDTHS) {
  const context = await browser.newContext({ viewport: { width, height } });
  await watch(context, base, `signed in, ${width}`, problems, { expect: [/\/no-such-page$/] });
  await signIn(context, EMAIL);
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} (${page.url().replace(base, '')})`));
  const wallets = (await (await context.request.get(`${base}/v1/accounts/wallets`)).json()).wallets;
  for (const url of [...PRIVATE, `/wallet?id=${encodeURIComponent(wallets[0].id)}`, ...OPEN.filter((u) => u !== '/signin')]) await look(page, url, width, 'in');

  // The places can be reached from where you are, at every width.
  await page.goto(`${base}/wallets`, { waitUntil: 'networkidle' });
  // On a narrow window the rail is a strip across the top: its places open with "Menu".
  const openRail = async () => { if (await page.locator('.rail-menu').isVisible()) await page.locator('.rail-menu').click(); };
  await openRail();
  const activity = page.locator('.rail nav a', { hasText: 'Activity' });
  await activity.click();
  await page.waitForURL(`${base}/activity`);
  await openRail();
  check(await page.locator('.rail nav a[aria-current="page"]').innerText() === 'Activity', `at ${width}: the rail leads to Activity and marks it`);
  await context.close();
}

// ---- signed out -------------------------------------------------------------
for (const [width, height] of WIDTHS) {
  const context = await browser.newContext({ viewport: { width, height } });
  await watch(context, base, `signed out, ${width}`, problems, { expect: [/\/no-such-page$/] });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message} (${page.url().replace(base, '')})`));
  for (const url of OPEN) await look(page, url, width, 'out');
  await context.close();
}

// Every private page goes to sign-in, and comes back to the same page.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await watch(context, base, 'signed out, then in', problems);
  const page = await context.newPage();
  for (const url of PRIVATE) {
    await context.clearCookies();
    await page.goto(base + url);
    await page.waitForURL((u) => u.pathname === '/signin');
    check(new URL(page.url()).searchParams.get('next') === url, `${url} signed out: sign-in remembers it (${page.url().replace(base, '')})`);
    await page.locator('#email').fill(EMAIL);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.locator('#code').fill(CODE);
    await page.waitForURL(base + url, { timeout: 15_000 }).catch(() => {});
    check(page.url() === base + url, `${url}: after signing in you are back there (${page.url().replace(base, '')})`);
    await page.waitForLoadState('networkidle');
  }
  await context.close();
}

// A profile with an email and nothing else is led to finish, from any page.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  await watch(context, base, 'unfinished', problems);
  await signIn(context, 'pages-unfinished@example.com');
  const page = await context.newPage();
  await page.goto(`${base}/send`);
  await page.waitForURL((u) => u.pathname === '/signin');
  await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
  check(new URL(page.url()).searchParams.get('next') === '/send', 'an unfinished profile on /send is asked to finish, and /send is remembered');
  if (shots) await page.screenshot({ path: path.join(shots, 'unfinished-profile.png'), fullPage: true });
  await context.close();
}

// The not-found page, in the site's look.
{
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const page = await context.newPage();
  const res = await page.goto(`${base}/no-such-page`, { waitUntil: 'networkidle' });
  check(res.status() === 404, 'an unknown address answers 404');
  check(await page.getByRole('heading', { name: 'Nothing here' }).count() === 1, 'and shows the not-found page');
  check(await page.locator('.slimbar .brand, .rail .brand').count() === 1, 'with the site\'s bar');
  await context.close();
}

// The API says what is wrong, as JSON.
{
  const errorOf = async (res) => { const body = await res.json().catch(() => null); return `${res.status} ${body?.error?.code ?? 'not JSON'}${typeof body?.error?.message === 'string' ? '' : ' (no message)'}`; };
  const post = (url, body, type = 'application/json') => fetch(base + url, { method: 'POST', headers: { 'content-type': type }, body });
  check((await errorOf(await fetch(`${base}/v1/no-such-thing`))) === '404 NOT_FOUND', `an unknown API path: ${await errorOf(await fetch(`${base}/v1/no-such-thing`))}`);
  check((await errorOf(await fetch(`${base}/v1/accounts/wallets`))) === '401 NOT_SIGNED_IN', `a private route, signed out: ${await errorOf(await fetch(`${base}/v1/accounts/wallets`))}`);
  check((await errorOf(await post('/v1/sessions/email/start', '{not json'))).startsWith('400 '), `a body that is not JSON: ${await errorOf(await post('/v1/sessions/email/start', '{not json'))}`);
  check((await errorOf(await post('/v1/sessions/email/start', 'email=a', 'application/x-www-form-urlencoded'))) === '415 UNSUPPORTED_MEDIA_TYPE', 'a form instead of JSON is refused');
  const crossSite = await fetch(`${base}/v1/sessions/email/start`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://elsewhere.example' }, body: '{}' });
  check((await errorOf(crossSite)) === '403 FORBIDDEN_ORIGIN', `a POST from another website is refused: ${crossSite.status}`);
  check((await errorOf(await fetch(`${base}/v1/explorer/tx?hash=zz`))).startsWith('4'), 'a transaction id that is not one is a 4xx, not a crash');
}

await browser.close();
await server.stop();
for (const p of problems) process.stdout.write(`${p}\n`);
process.stdout.write(`pages: ${passed} checks passed, ${problems.length} problems\n`);
process.exit(problems.length ? 1 : 0);
