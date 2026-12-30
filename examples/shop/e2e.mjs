#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The example shop against a running dev console, in a real browser:
//
//   1. signed out, the shop's button leads to cardafin's sign-in page;
//   2. signed in, it leads to the consent page; "Sign in as @…" comes back
//      to the shop signed in;
//   3. the pay button opens cardafin's own window, the test wallet signs,
//      and the shop's server gets payment.received (signed) from cardafin.
//
//   npm run test:e2e                                  with the rest, on a server of its own
//   node examples/shop/e2e.mjs [--base http://localhost:8808] [--shop-port 8809] [--shots <folder>] [--payer you@example.com]
//
// Without --base it starts a fresh dev console for itself.
//
// It sets everything up through the public API: a shop owner with a test
// wallet, the website "localhost:<port>" with its keys and callback, and a
// payer with a test wallet. Development only (it needs the code 111111).

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';

import { devServer, freePort } from '../../e2e/server.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const cardafin = await devServer(arg('base'));
const base = cardafin.base;
const shots = arg('shots');
const shopPort = Number(arg('shop-port', await freePort()));
const shop = `http://localhost:${shopPort}`;
const payerEmail = arg('payer', 'shop-payer@example.com');
const ownerEmail = arg('owner', 'shop-owner@example.com');
const step = (text) => process.stdout.write(`- ${text}\n`);

/** One person's calls to cardafin, with their cookie. */
function client() {
  let cookie = '';
  const call = async (pathname, body) => {
    const res = await fetch(`${base}${pathname}`, { method: body === undefined ? 'GET' : 'POST', headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith('cardafin_session=')) cookie = c.split(';')[0];
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  return { call, cookie: () => cookie };
}

async function person(email, username, wallet) {
  const linked = spawnSync(process.execPath, ['scripts/link-test-wallets.mjs', '--email', email, '--wallets', wallet, '--base', base], { encoding: 'utf8' });
  if (linked.status !== 0 && !/CONFLICT|already/i.test(linked.stderr + linked.stdout)) throw new Error(`could not link ${wallet} to ${email}: ${linked.stderr || linked.stdout}`);
  const c = client();
  await c.call('/v1/sessions/email/start', { email });
  assert.equal((await c.call('/v1/sessions/email/verify', { email, code: '111111' })).status, 200, 'sign in with the dev code');
  await c.call('/v1/profiles/username', { username });
  const me = (await c.call('/v1/profiles/me')).body;
  assert.ok(me.username, `${email} has a username`);
  return { ...c, username: me.username };
}

// ---- set up --------------------------------------------------------------

step('a shop owner and a payer, each with a test wallet');
const owner = await person(ownerEmail, 'shop', 'ivan');
const payer = await person(payerEmail, 'shop_payer', 'judy');

step(`the website localhost:${shopPort}, its keys and its callback`);
const domain = `localhost:${shopPort}`;
let made = await owner.call('/v1/apps/yours', { address: domain });
let secret = made.body.secret;
if (made.status === 409) secret = (await owner.call('/v1/apps/yours/secret', { domain })).body.secret;
const site = (await owner.call(`/v1/apps/yours/site?domain=${domain}`)).body;
assert.match(site.id, /^cfw_/);
assert.match(secret, /^cfk_/);
const hook = await owner.call('/v1/apps/yours/callback', { domain, url: `${shop}/hooks/cardafin`, newSecret: true });
assert.match(hook.body.secret, /^cfh_/);

const server = spawn(process.execPath, [path.join('examples', 'shop', 'server.mjs')], {
  env: { ...process.env, SHOP_PORT: String(shopPort), CARDAFIN_URL: base, CARDAFIN_ID: site.id, CARDAFIN_SECRET: secret, CARDAFIN_CALLBACK_SECRET: hook.body.secret, SHOP_PAYEE: `@${owner.username}` },
  stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', () => reject(new Error('the shop did not start'))); });

const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch();
let failed = false;
try {
  const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }); };

  // ---- 1. signed out ------------------------------------------------------
  step('signed out: the shop sends you to cardafin, and cardafin to its sign-in page');
  const stranger = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  const lost = await stranger.newPage();
  await lost.goto(shop);
  await lost.locator('#signin').click();
  await lost.waitForURL(`${base}/signin?next=*`);
  const next = new URL(lost.url()).searchParams.get('next');
  assert.match(next, /^\/oauth\/authorize\?client_id=cfw_/);
  assert.ok(next.includes('code_challenge_method=S256'));
  await stranger.close();

  // ---- 2. sign in ---------------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1100, height: 800 } });
  await context.addCookies([{ name: 'cardafin_session', value: payer.cookie().split('=')[1], url: base, httpOnly: true, sameSite: 'Lax' }]);
  const page = await context.newPage();
  const problems = [];
  page.on('pageerror', (e) => problems.push(`shop page: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') problems.push(`shop console: ${m.text()}`); });
  await page.goto(shop);
  assert.equal(await page.locator('#who').textContent(), 'Not signed in');
  await shot(page, 'shop-1-signed-out');

  step('the sign-in widget is a frame from cardafin, and pressing it starts the same sign-in');
  const signinFrame = page.frameLocator('cardafin-signin >> iframe');
  await signinFrame.getByRole('button', { name: 'Sign in with Cardafin' }).click();
  await page.waitForURL(`${base}/oauth/authorize?*`);
  step('the consent page: which website, what it learns');
  await page.getByRole('heading', { name: `Sign in to ${domain}` }).waitFor();
  await page.getByText(`Your username, @${payer.username}`).waitFor();
  assert.equal(await page.getByText('Your email').count(), 0, 'email was not asked for, so it is not offered');
  await shot(page, 'shop-2-consent');
  await page.getByRole('button', { name: `Sign in as @${payer.username}` }).click();
  await page.waitForURL(`${shop}/`);
  assert.equal(await page.locator('#who').textContent(), `@${payer.username}`);
  assert.equal(await page.locator('#error').count(), 0);
  step(`back at the shop, signed in as @${payer.username}`);
  await shot(page, 'shop-3-signed-in');

  // "Not now" comes back signed out, with a reason.
  const other = await context.newPage();
  await other.goto(shop);
  await other.locator('form[action="/signout"] button').click();
  await other.locator('#signin').click();
  await other.getByRole('button', { name: 'Not now' }).click();
  await other.waitForURL(`${shop}/`);
  assert.equal(await other.locator('#error').textContent(), 'You said not now.');
  await other.locator('#signin').click();
  await other.getByRole('button', { name: `Sign in as @${payer.username}` }).click();
  await other.waitForURL(`${shop}/`);
  await other.close();
  step('"Not now" comes back with nothing shared');

  // The website is listed for the payer, and the owner's setup is finished.
  const used = (await payer.call('/v1/apps/used')).body.websites;
  assert.ok(used.some((w) => w.domain === domain), 'listed under Websites you use');
  assert.equal((await owner.call(`/v1/apps/yours/site?domain=${domain}`)).body.finished, true);

  // ---- 3. pay -------------------------------------------------------------
  step('the pay button: a frame that knows nothing about you');
  await page.reload();
  const payFrame = page.frameLocator('cardafin-pay >> iframe');
  await payFrame.getByText(`Pay @${owner.username}`).waitFor();
  const frameText = await payFrame.locator('body').innerText();
  assert.ok(!frameText.includes(payer.username) && !/₳\s?[0-9,]{3,}\.\d\d/.test(frameText.replace('₳12.5', '')), 'the frame shows no name and no balance');
  await shot(page, 'shop-4-pay-button');
  const [win] = await Promise.all([context.waitForEvent('page'), payFrame.getByRole('button', { name: 'Pay with Cardafin' }).click()]);
  win.on('pageerror', (e) => problems.push(`pay window: ${e.message}`));
  await win.waitForURL(`${base}/apps/pay?r=pr_*`);
  step('cardafin\'s own window: who, how much, what for');
  await win.getByRole('heading', { name: `Pay @${owner.username}` }).waitFor();
  await win.getByText('Order 1042').waitFor();
  await win.getByText(domain).waitFor();
  await win.getByRole('button', { name: /^Pay ₳12\.50?$/ }).click();
  await win.getByText('Network fee').waitFor();
  await shot(win, 'shop-5-pay-window');
  await win.getByRole('button', { name: 'Sign and pay' }).click();
  // The built-in test wallet asks on the page: first to connect, then to sign.
  for (let i = 0; i < 3; i += 1) {
    const approve = win.locator('dialog[open]').getByRole('button', { name: 'Approve' });
    const done = win.getByText('You can close this window');
    await Promise.race([approve.waitFor(), done.waitFor()]);
    if (await done.isVisible()) break;
    await approve.click();
    await win.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => {});
  }
  await win.getByText('You can close this window').waitFor();
  await shot(win, 'shop-6-paid');
  step('paid in cardafin\'s window');

  // The frame notices, the page hears the event, and the shop's server got the signed callback.
  await payFrame.getByRole('button', { name: 'Paid' }).waitFor({ timeout: 15_000 });
  await page.locator('#paid:not([hidden])').waitFor();
  let events = [];
  for (let i = 0; i < 40 && !events.some((e) => e.type === 'payment.received'); i += 1) {
    events = await (await fetch(`${shop}/events.json`)).json();
    if (!events.some((e) => e.type === 'payment.received')) await new Promise((r) => setTimeout(r, 250));
  }
  const received = events.find((e) => e.type === 'payment.received');
  assert.ok(received, 'the shop got payment.received');
  assert.equal(received.data.payment.amount, '12.5');
  assert.equal(received.data.payment.note, 'Order 1042');
  assert.equal(received.data.payment.to, `@${owner.username}`);
  assert.match(received.data.payment.txHash, /^[0-9a-f]{64}$/);
  assert.ok(events.some((e) => e.type === 'signin'), 'and signin, from before');
  step(`the shop's server got: ${events.map((e) => e.type).reverse().join(', ')}`);
  await page.getByText('payment.received').first().waitFor();
  await shot(page, 'shop-7-shop-told');

  // A callback nobody signed is refused by the shop.
  const forged = await fetch(`${shop}/hooks/cardafin`, { method: 'POST', headers: { 'content-type': 'application/json', 'cardafin-signature': `t=${Math.floor(Date.now() / 1000)},v1=${'0'.repeat(64)}` }, body: JSON.stringify({ id: 'evt_forged', type: 'payment.received' }) });
  assert.equal(forged.status, 401);

  // The owner's delivery log shows them delivered.
  const log = (await owner.call(`/v1/apps/yours/deliveries?domain=${domain}`)).body.deliveries;
  assert.ok(log.some((d) => d.event === 'payment.received' && d.status === 'delivered'));
  assert.deepEqual(problems, [], problems.join('\n'));
  process.stdout.write('all good\n');
} catch (error) {
  failed = true;
  process.stderr.write(`FAILED: ${error?.stack ?? error}\n`);
  if (shots) for (const [i, p] of browser.contexts().flatMap((c) => c.pages()).entries()) await p.screenshot({ path: path.join(shots, `failed-${i}.png`) }).catch(() => {});
} finally {
  await browser.close();
  server.kill();
  await cardafin.stop();
}
process.exit(failed ? 1 : 0);
