// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer, clicked through as a person would, over the seeded test
// network: the tabs, from a transaction to its block, the pool that made
// it, a stake address, an address, a token and its holders; "Older";
// search (an id, a block number, a ticker, a name, several matches,
// nothing); what is not there, said plainly; names on and off, remembered.
// Signed out (the top bar), signed in (the rail), and at phone width, where
// nothing may scroll sideways.
//
//   npm run test:e2e                              with the rest, on a server of its own
//   node e2e/explorer.e2e.mjs [--base http://localhost:8787] [--shots <folder for pictures>]
//
// Needs Playwright (npm i --no-save playwright).

import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { devServer, linkTestWallets } from './server.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const EMAIL = 'explorer-walk@example.com';
let failed = 0;

/** One walk through the explorer. `email`: signed in as that profile. */
async function walk({ email = '', width = 1196, height = 700, tag }) {
  const context = await browser.newContext({ viewport: { width, height } });
  if (email) {
    const headers = { 'content-type': 'application/json', origin: base };
    const signIn = async () => {
      await context.request.post(`${base}/v1/sessions/email/start`, { headers, data: { email } });
      const r = await context.request.post(`${base}/v1/sessions/email/verify`, { headers, data: { email, code: '111111' } });
      if (!r.ok()) throw new Error('sign-in failed');
    };
    await signIn();
    // The rail shows for a finished profile: an email, a wallet and a username.
    if (!(await (await context.request.get(`${base}/v1/accounts/wallets`)).json()).wallets?.length) {
      linkTestWallets(base, email, 'judy');
      await signIn();
      await context.request.post(`${base}/v1/profiles/username`, { headers, data: { username: 'explorer_walk' } });
    }
  }
  const page = await context.newPage();
  const problems = [];
  let expect4xx = false;
  page.on('console', (m) => { if (m.type() === 'error' && !expect4xx) problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400 && !expect4xx && !r.url().includes('/v1/accounts/notifications')) problems.push(`${r.status()} ${r.url().replace(base, '')}`); });

  let passed = 0;
  const check = (ok, what) => { if (ok) passed += 1; else problems.push(`FAILED: ${what}`); };
  const settle = async () => { await page.waitForLoadState('networkidle'); await page.waitForFunction(() => !document.querySelector('.ex-page[aria-busy]')); };
  const h1 = () => page.locator('.ex-page h1').first().innerText();
  const param = (k) => new URL(page.url()).searchParams.get(k);
  const snap = async (name, full = true) => { if (shots) await page.screenshot({ path: path.join(shots, `${tag}-${name}.png`), fullPage: full }); };
  const noSideScroll = async (name) => check(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), `${name}: the page scrolls sideways (${await page.evaluate(() => document.documentElement.scrollWidth)} > ${width})`);
  const see = async (name) => { await settle(); await noSideScroll(name); await snap(name); };
  const search = async (text) => { await page.fill('.ex-head input', text); await page.click('.ex-head button[type=submit]'); await settle(); };

  await page.goto(`${base}/explorer`); await see('overview');
  check(await h1() === 'Explorer', 'overview title');
  check(await page.locator('.ex-tiles .stat').count() === 8, 'eight tiles');
  check(await page.locator('.ex-hours > span').count() === 24, '24 hour columns');
  check(Boolean(await page.locator('.topbar').count()), 'the top bar, signed in or out');

  // the tabs
  for (const [label, view, title] of [['Blocks', 'blocks', 'Blocks'], ['Transactions', 'txs', 'Transactions'], ['Tokens', 'tokens', 'Tokens'], ['Pools', 'pools', 'Stake pools'], ['Overview', null, 'Explorer']]) {
    await page.click(`.ex-head nav a:text-is("${label}")`); await see(`tab-${label.toLowerCase()}`);
    check(param('view') === view && await h1() === title, `tab ${label} → ${page.url()} "${await h1()}"`);
    check(await page.locator('.ex-head nav a[aria-current=page]').innerText() === label, `tab ${label} is marked`);
  }
  // overview links
  await page.click('text=All transactions'); await settle(); check(param('view') === 'txs', 'All transactions');
  await page.goBack(); await settle(); check(await h1() === 'Explorer', 'back to the overview');
  await page.click('text=All blocks'); await settle(); check(param('view') === 'blocks', 'All blocks');
  await page.goBack(); await settle();
  await page.click('.ex-tiles >> text=All pools'); await settle(); check(param('view') === 'pools', 'All pools');
  await page.goBack(); await settle();
  await page.click('text=See them'); await see('tokens-other'); check(param('kind') === 'other' && (await page.locator('.seg a[aria-current=page]').last().innerText()).startsWith('Other tokens'), 'See them → other tokens');
  await page.fill('.ex-page input[type=search]', 'ivanart'); check(await page.locator('.ex-page tbody tr').count() >= 1, 'filter finds IvanArt');
  await page.fill('.ex-page input[type=search]', 'zzzz'); check((await page.locator('.ex-none').innerText()).includes('zzzz'), 'filter says when nothing matches');
  await page.fill('.ex-page input[type=search]', '');
  await page.click('.ex-page tbody tr:first-child td:first-child a'); await see('token-other'); check(Boolean(param('token')), 'another token → its view');

  // overview → transaction → block → pool → stake → address → token
  await page.goto(`${base}/explorer`); await settle();
  await page.click('.ex-cols > div:first-child tbody tr:first-child td.who a'); await see('tx');
  check(Boolean(param('tx')) && await h1() === 'Transaction', 'who → transaction');
  const hash = param('tx');
  check((await page.locator('.ex-page .addr').first().innerText()) === hash, 'the whole id is shown');
  await page.click('.receipt .line a[href*="block="]'); await see('block');
  check(Boolean(param('block')) && (await h1()).startsWith('Block '), 'transaction → block');
  const blockNo = param('block');
  check(await page.locator('.ex-page tbody tr').count() >= 1, 'the block lists its transaction');
  await page.click('.ex-nav a >> nth=0'); await settle(); check(param('block') === String(Number(blockNo) - 1), 'previous block');
  await page.click('.ex-nav a >> nth=1'); await settle(); check(param('block') === blockNo, 'next block');
  await page.click('.kv dd a >> nth=0'); await see('pool');
  check(Boolean(param('pool')) && (await h1()).includes(' · '), 'block → the pool that made it');
  const delegators = await page.locator('.ex-cols > div:first-child tbody tr').count();
  if (delegators) {
    await page.click('.ex-cols > div:first-child tbody tr:first-child a'); await see('stake');
    check(Boolean(param('stake')), 'delegator → stake address');
    await page.click('section:has(h2:text-is("Addresses")) tbody tr:first-child a'); await see('address');
    check(Boolean(param('address')), 'stake address → address');
    await page.click('.kv a.mono'); await settle(); check(Boolean(param('stake')), 'address → its stake address');
    await page.goBack(); await settle();
    await page.click('section:has(h2:text-is("Transactions")) tbody tr:first-child a'); await settle(); check(Boolean(param('tx')), 'address → transaction');
  }
  // a transaction: by address, in, out
  await page.goto(`${base}/explorer?tx=${hash}`); await settle();
  await page.click('section:has(h2:text-is("By address")) tbody tr:first-child a'); await settle(); check(Boolean(param('address')), 'by address → address');
  await page.goBack(); await settle();
  const cameFrom = page.locator('section:has(h2:text-is("What went in")) tbody tr:first-child td:last-child a');
  if (await cameFrom.count()) { await cameFrom.click(); await settle(); check(Boolean(param('tx')) && param('tx') !== hash, 'came from → the earlier transaction'); await page.goBack(); await settle(); }
  await page.click('.receipt .parties a >> nth=0'); await settle(); check(Boolean(param('stake') || param('address')), 'From → who it is');

  // tokens → a coin → holder; made and destroyed
  await page.goto(`${base}/explorer?view=tokens`); await settle();
  await page.click('.ex-page tbody tr:first-child td:first-child a'); await see('token');
  check(Boolean(param('token')), 'coin → token view');
  check(await page.locator('.ex-tiles .stat').count() === 4, 'token numbers');
  await page.click('section:has(h2:text-is("Holders")) tbody tr:first-child a'); await settle(); check(Boolean(param('address')), 'holder → address');
  await page.click('section:has(h2:text-is("What it holds")) tbody a >> nth=0'); await settle(); check(Boolean(param('token')), 'holding → token');
  await page.click('section:has(h2:text-is("Latest moves")) tbody tr:first-child a'); await settle(); check(Boolean(param('tx')), 'token move → transaction');

  // pools → pool
  await page.goto(`${base}/explorer?view=pools`); await settle();
  await page.click('.ex-page tbody tr:first-child td:first-child a'); await settle(); check(Boolean(param('pool')), 'pools → pool');
  const made = page.locator('section:has(h2:text-is("Blocks it made lately")) tbody tr:first-child a');
  if (await made.count()) { await made.click(); await settle(); check(Boolean(param('block')), 'pool → a block it made'); }

  // older
  await page.goto(`${base}/explorer?view=txs`); await settle();
  const before = await page.locator('.ex-page tbody tr').count();
  await page.click('button:text-is("Older")'); await settle(); await page.waitForTimeout(300);
  const after = await page.locator('.ex-page tbody tr').count();
  check(after > before, `Older transactions: ${before} → ${after}`);
  check(new Set(await page.locator('.ex-page tbody tr td:nth-child(3)').allInnerTexts()).size === after, 'no transaction twice');
  await page.goto(`${base}/explorer?view=blocks`); await settle();
  await page.click('button:text-is("Older")'); await settle(); await page.waitForTimeout(300);
  const nums = (await page.locator('.ex-page tbody tr td:first-child').allInnerTexts()).map((t) => Number(t.replace(/,/g, '')));
  check(nums.length === 100 && nums.every((n, i) => i === 0 || n === nums[i - 1] - 1), `Older blocks: ${nums.length} in a row`);

  // search
  await search(hash); check(param('tx') === hash, 'search: a transaction id');
  await search(Number(blockNo).toLocaleString('en-US')); check(param('block') === blockNo, 'search: a block number with commas');
  await search('DRIP'); check(Boolean(param('token')), 'search: a ticker');
  await search('gold'); check(Boolean(param('pool')), 'search: a pool ticker, though a token has the word in its name');
  await search('heidi'); await snap('search-several'); check(Boolean(param('stake')) || (await h1()).includes('matches'), `search: a name → ${page.url()}`);
  await search('art'); await see('search-many'); check((await h1()).includes('matches'), 'search: several matches listed');
  await page.click('.ex-page tbody tr:first-child a'); await settle(); check(Boolean(param('token') || param('stake') || param('address') || param('pool')), 'a match → its view');
  await search('zzzz-nothing'); await see('search-nothing'); check(await h1() === 'Nothing found', 'search: nothing found said plainly');
  expect4xx = true;
  await page.goto(`${base}/explorer?tx=${'ab'.repeat(32)}`); await see('missing-tx'); check(await h1() === 'No such transaction', 'a transaction that is not there');
  await page.goto(`${base}/explorer?block=999999999`); await settle(); check(await h1() === 'No such block', 'a block that is not there');
  await page.goto(`${base}/explorer?address=addr_test1nonsense`); await settle(); check(await h1() === 'No such address', 'an address that is not one');
  expect4xx = false;

  // show names: off, and remembered
  await page.goto(`${base}/explorer?view=txs`); await settle();
  const named = await page.locator('.ex-page td.who').first().innerText();
  await page.uncheck('.ex-foot input'); await settle(); await page.waitForTimeout(200);
  const raw = await page.locator('.ex-page td.who').first().innerText();
  check(named !== raw && /(addr|stake)_test1/.test(raw), `names off: "${named}" → "${raw}"`);
  await snap('names-off', false);
  await page.reload(); await settle();
  check(!(await page.isChecked('.ex-foot input')) && await page.locator('.ex-page td.who').first().innerText() === raw, 'the choice is remembered');
  await page.check('.ex-foot input'); await settle(); await page.waitForTimeout(300);
  check(await page.locator('.ex-page td.who').first().innerText() === named, 'names back on');

  process.stdout.write(`${tag} @${width}: ${passed} checks passed, ${problems.length} problems\n`);
  for (const p of problems) process.stdout.write(`   ${p}\n`);
  failed += problems.length;
  await context.close();
}

await walk({ tag: 'out' });
await walk({ tag: 'in', email: EMAIL });
await walk({ tag: 'phone', email: EMAIL, width: 390, height: 844 });
await browser.close();
await server.stop();
process.exit(failed ? 1 : 0);
