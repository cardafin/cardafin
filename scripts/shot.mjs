#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Take a picture of a page of the running dev console, signed in or not.
//   node scripts/shot.mjs /wallets out.png [--email you@example.com] [--base http://localhost:8787] [--width 1440] [--height 900] [--full] [--click "text"] [--wait 800]
// Needs Playwright (npm i --no-save playwright). Prints console errors from the page.

import process from 'node:process';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1]?.startsWith('--') || args[i + 1] === undefined ? true : args[i + 1]) : fallback; };
const [urlPath, out] = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1]?.startsWith('--') && !['--full'].includes(args[i - 1])));
const base = String(flag('base', 'http://localhost:8787')).replace(/\/$/, '');
const email = flag('email');

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: Number(flag('width', 1440)), height: Number(flag('height', 900)) }, deviceScaleFactor: 1 });
if (email) {
  const headers = { 'content-type': 'application/json', origin: base };
  await context.request.post(`${base}/v1/sessions/email/start`, { headers, data: { email } });
  const res = await context.request.post(`${base}/v1/sessions/email/verify`, { headers, data: { email, code: '111111' } });
  if (!res.ok()) { console.error('sign-in failed', res.status(), await res.text()); process.exit(1); }
}
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') console.error('console:', m.text()); });
page.on('pageerror', (e) => console.error('pageerror:', e.message));
page.on('requestfailed', (r) => console.error('failed:', r.url()));
page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/v1/accounts/notifications')) console.error(r.status(), r.url().replace(base, '')); });
await page.goto(base + urlPath, { waitUntil: 'networkidle' });
const click = flag('click');
if (click) await page.getByText(String(click), { exact: true }).first().click();
await page.waitForTimeout(Number(flag('wait', 500)));
await page.screenshot({ path: out, fullPage: Boolean(flag('full', false)) });
console.log(`${out}  ${page.url().replace(base, '')}  "${await page.title()}"`);
await browser.close();
