#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Being paid by name, privately, and what goes with it, on a real ledger: the
// website (`npm run serve`) reading the local devnet (`npm run devnet -- up`),
// and two people, each in a browser of their own with the Cardafin Web Wallet
// set to "Local". Their wallets are made here, in the wallet's own first
// screens (a password first, then the words): nothing on the chain knows them.
//
//   1. Ana and Ben each make a wallet and sign up. The connect window offers
//      "Private payments to your @name" (and, folded away, "Also let it see
//      every account"); they take the first and not the second;
//   2. Ana pays @ben: the window says "You pay", "To @ben"; the site waits for
//      the block; the node holds it at a one-time address that is not any
//      address of the account Ben's wallet is on;
//   3. Ben's wallet says what he was paid; he pays part of it on, by name, in
//      one wallet window that says the account that signs is the one he was
//      paid in;
//   4. Ben asks Ana for an amount; Ana pays it from the request's page through
//      Send; the request is "Paid", and it and the payment name each other;
//   5. the Send review's "leftover too small to keep": Ben sends all but a
//      crumb, and the fee the block carries is the fee the review showed;
//   6. Ben adds a second wallet and stops payments to the first: the next
//      payment to @ben lands in the second wallet (which says so itself);
//   7. Ben pauses: Ana is told "@ben is not taking payments right now"; he
//      takes payments again, and she can pay.
//
// After every transaction the node itself is asked (the devnet's own
// cardano-cli).
//
//   node --experimental-strip-types e2e/devnet-payments-journey.mjs [--base http://localhost:8840] [--mail <the server's mail.jsonl>] [--hosted] [--shots <folder for pictures>]
//
// Not part of `npm run e2e`: it needs the devnet. Without --base it starts a
// server of its own. It runs on a devnet anything else has run on (its wallets
// are new each time). Needs Playwright. See docs/DEVNET.md.
//
// Against a server started as it is hosted (`npm run serve` with a database in
// a file, CARDAFIN_DEV_MAIL=inbox and no CARDAFIN_DEV_TOOLS): --mail names the
// file that server keeps its emails in (mail.jsonl in its data folder), where
// the sign-in codes are read; --hosted stops after step 4 and then walks every
// page of the site as Ana (each must load with nothing refused by the
// Content-Security-Policy the server itself sends), signs her out and in again
// with her wallet alone, and asks the server for a sign-in message that names
// another site (refused: WRONG_DOMAIN).

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import process from 'node:process';

import { connectChoices } from '../extension/e2e/driver.mjs';
import { ADMIN_URL, STORE_URL, nodeQuery, startCardafin } from '../scripts/devnet.mjs';
import { WALLET_PASSWORD, startPerson } from './people.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const shots = arg('shots', '');
const mailFile = arg('mail', '');
const hosted = process.argv.includes('--hosted');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (text) => process.stdout.write(`ok  ${text}\n`);
const run = Date.now().toString(36).slice(-5);
const ADA = 1_000_000n;

// --- the node, asked directly ---------------------------------------------------------------------

const node = nodeQuery;
const coinsAt = (address) => Object.entries(node(['query', 'utxo', '--address', address])).map(([ref, u]) => ({ ref, lovelace: BigInt(u.value.lovelace) }));
const nodeHasCoin = (ref) => Object.keys(node(['query', 'utxo', '--tx-in', ref])).length > 0;
async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    const got = await check();
    if (got) return got;
    await sleep(500);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}
/** The transaction as the node's indexer has it, once it is in a block: where each output lies, and the fee. */
const onChain = (hash) => until(`${hash} in a block`, async () => {
  const t = await fetch(`${STORE_URL}/txs/${hash}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return t && Number.isInteger(t.block_height) ? { block: t.block_height, fee: BigInt(t.fees), outputs: t.outputs.map((o) => ({ index: o.output_index, address: o.address, lovelace: BigInt(o.amount.find((a) => a.unit === 'lovelace')?.quantity ?? 0) })) } : null;
});
async function faucet(address, ada) {
  const res = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, adaAmount: ada }) });
  assert.ok(res.ok, `the faucet: ${res.status}`);
}

const tip = await fetch(`${STORE_URL}/blocks/latest`).then((r) => r.json()).catch(() => null);
if (!tip?.height) {
  process.stderr.write('the devnet is not running: npm run devnet -- up\n');
  process.exit(2);
}
const server = await startCardafin(arg('base', ''));
const base = server.base;
const site = base.replace(/^https?:\/\//, '');
const people = [];
const problems = [];
let failed = false;

/** A person: a browser with the wallet, a wallet made in it, set to Local. */
async function person(name) {
  // What the site answers when a payment cannot be made is part of the journey (paused; not enough): said on the page.
  const p = await startPerson(base, { name, ...(shots ? { shots } : {}) });
  people.push(p);
  p.username = `${name}_${run}`;
  p.email = `${name}-${run}@example.com`;
  p.ui = (method, params) => p.popup.evaluate(([m, q]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: q }).then((a) => { if (a.error) throw new Error(a.error.message ?? JSON.stringify(a.error)); return a.value; }), [method, params]);
  await p.createWallet(`${name[0].toUpperCase()}${name.slice(1)} main`);
  await toLocal(p);
  await p.ui('setSettings', { autoLockMinutes: 0, lockOnSystemLock: false });
  const state = await p.walletState();
  p.main = state.wallets.find((w) => w.id === state.activeWalletId);
  p.address = p.main.accounts[0].paymentAddress;
  p.stake = p.main.accounts[0].stakeAddress;
  await p.page.bringToFront();
  return p;
}
async function toLocal(p) {
  await p.popup.bringToFront();
  await p.popup.click('#tab-settings');
  await p.popup.check('input[name="network"][value="local"]');
  await p.popup.locator('#local').waitFor();
  assert.equal(await p.popup.locator('#local').inputValue(), STORE_URL);
  await p.popup.locator('#source', { hasText: new URL(STORE_URL).host }).waitFor();
  await p.popup.click('#tab-home');
}
/** A wallet window, with a devnet's patience (a quote may be asked for several times before the wallet is). */
async function approval(p, action) {
  const [win] = await Promise.all([p.context.waitForEvent('page', { predicate: (x) => x.url().includes('/ui/approve.html'), timeout: 60_000 }), action()]);
  await win.waitForLoadState();
  await win.setViewportSize({ width: 440, height: 652 });
  await win.locator('#title, #pw').first().waitFor();
  await win.bringToFront();
  if (await win.locator('#pw').count()) {
    await win.fill('#pw', WALLET_PASSWORD);
    await win.locator('#unlock-button').click();
    await win.locator('#title').waitFor();
  }
  return win;
}
const press = async (p, win) => { await win.bringToFront(); await win.locator('#approve:not([disabled])').waitFor({ timeout: 15_000 }); await p.press(win, 'Sign'); };
/** Every email the server made: its test inbox, or (--mail) the file a hosted server keeps them in, one JSON object a line. */
async function emails() {
  if (!mailFile) return (await fetch(`${base}/dev/inbox`).then((r) => r.json())).messages ?? [];
  try {
    return readFileSync(mailFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
const codeFor = (email) => until(`the sign-in code for ${email}`, async () => {
  const mail = (await emails()).filter((m) => String(m.to).toLowerCase() === email).pop();
  return mail && String(mail.text ?? mail.subject).match(/(\d{3}) ?(\d{3})/)?.slice(1).join('');
}, 20);

/**
 * The connect window, as the wallet offers it to this site: what is ticked before anything is touched. Then the
 * choices of the journey: private payments to the @name, and not every account.
 */
async function connectPrivately(p, connect, walletName) {
  assert.equal(await connect.locator('#title').textContent(), `Connect to ${site}?`);
  assert.match(await connect.locator('.body').innerText(), new RegExp(`It will see\\s+${walletName} /0\\s+stake_test1`));
  const offered = {
    privatePayments: await connect.locator('#inbox').count() ? { ticked: await connect.locator('#inbox').isChecked(), shown: await connect.locator('#inbox').isVisible() } : null,
    everyAccount: await connect.locator('#share-keys').count() ? { ticked: await connect.locator('#share-keys').isChecked(), shown: await connect.locator('#share-keys').isVisible() } : null,
  };
  assert.ok(offered.privatePayments, 'the window offers "Private payments to your @name"');
  assert.deepEqual(offered.everyAccount, { ticked: false, shown: false }, '"Also let it see every account" is off, and folded away under "More choices"');
  assert.equal(await connect.locator('details#more-choices').count(), 1);
  await connectChoices(connect, { privatePayments: true });
  assert.equal(await connect.locator('#inbox').isChecked(), true);
  assert.equal(await connect.locator('#share-keys').isChecked(), false);
  return offered;
}

async function signUp(p) {
  const { page } = p;
  await page.bringToFront();
  await page.goto(`${base}/signin`);
  await page.locator('#email').fill(p.email);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('heading', { name: 'Check your email' }).waitFor();
  await page.locator('#code').fill(await codeFor(p.email));
  await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
  const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
  await pick.waitFor();
  const connect = await approval(p, () => pick.click());
  p.offered = await connectPrivately(p, connect, p.main.name);
  await p.shot('connect', connect);
  await connect.locator('#approve:not([disabled])').waitFor({ timeout: 15_000 });
  const sign = await approval(p, () => connect.locator('#approve').click());
  assert.match(await sign.locator('#title').textContent(), new RegExp(`^(Sign in to|Link this wallet to) ${site.replace('.', '\\.')}$`));
  await press(p, sign);
  await page.getByRole('heading', { name: 'One last thing' }).waitFor({ timeout: 30_000 });
  await page.locator('#username').fill(p.username);
  await page.getByText(`@${p.username} is free.`).waitFor();
  await page.getByRole('button', { name: 'Take this username' }).click();
  await page.waitForURL(`${base}/`);
  const me = await p.get('/v1/profiles/me');
  assert.deepEqual([me.needs, me.username, me.wallets.length], [null, p.username, 1]);
}

/** On /send: name who is paid (a whole username is taken as it is typed), the amount, a note. */
async function fillSend(p, to, amount, note) {
  const { page } = p;
  await page.locator('#to').waitFor();
  await page.locator('#to').fill(`@${to.username}`);
  await page.locator('#to-who', { hasText: 'On cardafin' }).waitFor({ timeout: 30_000 });
  await page.locator('.sr-amount').fill(String(amount));
  if (note) await page.locator('#note').fill(note);
}
/**
 * From the form on /send: review, sign in the wallet's one window (after `check` has read the review and the
 * window), wait for the receipt. Returns { hash, review, window, chain }: the node has it, in a block, and the
 * block's fee is the fee the review showed.
 */
async function reviewAndSign(p, what, check = async () => {}) {
  const { page } = p;
  await page.locator('#review').click();
  await until(`${what}: the review`, async () => {
    if (await page.locator('#review-step').isVisible().catch(() => false)) return true;
    const said = (await page.locator('#form-error').textContent().catch(() => '')) ?? '';
    // What cardafin says a person holds is a block or two behind the node: asked again for a while.
    if (/still on its way|more ADA than|Not enough/i.test(said)) { await sleep(3000); await page.locator('#review').click().catch(() => {}); return false; }
    if (said.trim()) throw new Error(`${what}: the page would not review it: ${said}`);
    return false;
  }, 90);
  await page.waitForFunction(() => { const s = document.querySelector('#sign'); return Boolean(s) && !s.disabled && (document.querySelector('#sign-status')?.textContent ?? '').trim().length > 0; }, null, { timeout: 20_000 });
  const review = await page.locator('#review-step').innerText();
  const fee = review.match(/Network fee\s+₳([\d.]+)/)?.[1];
  assert.ok(fee, `${what}: the review shows the fee: ${review}`);
  const win = await approval(p, () => page.locator('#sign').click());
  const text = await win.locator('.body').innerText();
  assert.equal(await win.locator('#origin').textContent(), site, 'the window says which site asks');
  assert.equal(await win.locator('.notice.bad').count(), 0, `${what}: nothing in it the wallet could not read: ${text}`);
  assert.equal(p.context.pages().filter((x) => x.url().includes('/ui/approve.html')).length, 1, 'one signing window');
  await check({ review, win, text });
  await p.shot(`approve-${what.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}`, win);
  await press(p, win);
  // The receipt comes by itself once the server has handed the transaction to the node; or the page says why not.
  await until(`${what}: the receipt`, async () => {
    if (await page.locator('#done').isVisible().catch(() => false)) return true;
    const wrong = ((await page.locator('#sign-error').textContent().catch(() => '')) ?? '').trim();
    if (wrong) throw new Error(`${what}: signed, and the page then said: ${wrong}`);
    return false;
  }, 90);
  const hash = (await page.locator('#receipt-link').getAttribute('href')).match(/[0-9a-f]{64}/)[0];
  const chain = await onChain(hash);
  assert.ok(nodeHasCoin(`${hash}#0`) || nodeHasCoin(`${hash}#1`), `${what}: the node's ledger has ${hash}`);
  const [whole, frac = ''] = fee.split('.');
  assert.equal(chain.fee, BigInt(whole) * ADA + BigInt(frac.padEnd(6, '0')), `${what}: the fee in the block is the fee the review showed`);
  return { hash, review, text, chain };
}

/**
 * The server as it is hosted: every page of the site, the headers it sends, signing in with the wallet alone, and
 * the rule that a wallet signs in here only with a message that names this site.
 */
async function asHosted(ana, ben) {
  const { page } = ana;
  await page.bringToFront();
  const health = await fetch(`${base}/v1/health`).then((r) => r.json());
  const config = await fetch(`${base}/dev/inbox`).then((r) => r.status);
  assert.equal(config, 404, 'no test inbox on a hosted server (CARDAFIN_DEV_TOOLS is off)');
  // The headers the server itself sends with a page (e2e/people.mjs adds its own only where a server sends none).
  const front = await fetch(`${base}/send`, { redirect: 'manual' });
  const csp = front.headers.get('content-security-policy') ?? '';
  assert.match(csp, /default-src 'self'|script-src 'self'/, `the server sends a Content-Security-Policy: ${csp}`);
  assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, `nothing inline is allowed to run: ${csp}`);
  for (const name of ['x-content-type-options', 'referrer-policy']) assert.ok(front.headers.get(name), `the server sends ${name}`);
  const walletId = (await ana.get('/v1/accounts/wallets')).wallets[0].id;
  const visited = [];
  const before = ana.problems.length;
  // What the browser itself refuses under the page's Content-Security-Policy, noted by the page as it happens.
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', (e) => {
      const list = JSON.parse(sessionStorage.getItem('journey-csp') ?? '[]');
      list.push(`${location.pathname}: ${e.violatedDirective} ${e.blockedURI}`);
      sessionStorage.setItem('journey-csp', JSON.stringify(list));
    });
  });
  // Every place in the rail, as the page itself links them, and the pages that are reached from those.
  await page.goto(`${base}/`, { waitUntil: 'load' });
  await page.locator('.rail a[href^="/"]').first().waitFor({ timeout: 20_000 });
  const rail = await page.locator('.rail a[href^="/"]').evaluateAll((links) => [...new Set(links.map((a) => a.getAttribute('href')))]);
  assert.ok(rail.length >= 8, `the rail's places: ${rail}`);
  const paths = [...new Set([...rail, '/receive?tab=ask', '/pay', '/wallets', `/wallet?id=${encodeURIComponent(walletId)}`, '/history', '/profile', '/help', `/@${ben.username}`, `/explorer?tx=${(await ana.get('/v1/accounts/activity')).items.find((i) => i.txHash)?.txHash}`, '/signin'])];
  for (const path of paths) {
    // (Not "until the network is idle": Home and the rail ask again every few seconds.)
    const res = await page.goto(`${base}${path}`, { waitUntil: 'load' });
    assert.ok(res && res.status() < 400, `${path}: ${res?.status()}`);
    assert.ok(res.headers()['content-security-policy'], `${path}: sent with the server's Content-Security-Policy`);
    await page.locator('.rail, #main, main').first().waitFor({ timeout: 20_000 });
    await page.waitForTimeout(2500);
    visited.push(path);
    await ana.shot(`hosted${path.replace(/[^a-z]+/gi, '-') || '-home'}`);
  }
  const refused = await page.evaluate(() => JSON.parse(sessionStorage.getItem('journey-csp') ?? '[]'));
  assert.deepEqual(refused, [], `nothing was refused by the Content-Security-Policy on any page: ${JSON.stringify(refused)}`);
  // Every page asks whether this is a dev console (web/dev-config.mjs asks /dev-tools.json, which a hosted server
  // answers with {"dev":false}). No page asks /dev/config any more; a 404 there is still let by, and counted, so
  // an older page would show. No error in the console, no failed request, no answer of 400 or more.
  const all = ana.problems.slice(before);
  const asked = all.filter((x) => / 404: GET \/dev\/config$/.test(x)).length;
  const said = all.filter((x) => !/ 404: GET \/dev\/config$/.test(x));
  assert.deepEqual(said, [], `nothing failed or in error on any page: ${JSON.stringify(said)}`);
  step(`hosted: ${visited.length} pages loaded as Ana with the server's own headers (${csp.split(';').slice(0, 3).join(';').trim()}…): nothing refused by the Content-Security-Policy, no error in the console, no failed request, no answer of 400 or more but /dev/config (404, asked ${asked} times: the pages' question "is this a dev console?"): ${visited.join(' ')}`);

  // Out, and in again with the wallet alone: the message names this site, and the server takes it.
  await ana.call('/v1/sessions/signout', {});
  await page.goto(`${base}/signin`);
  const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
  await pick.waitFor();
  const sign = await approval(ana, () => pick.click());
  assert.equal(await sign.locator('#title').textContent(), `Sign in to ${site}`);
  const message = await sign.locator('.body').innerText();
  await ana.shot('hosted-sign-in', sign);
  await press(ana, sign);
  await page.waitForURL((url) => !url.pathname.startsWith('/signin'), { timeout: 30_000 });
  const me = await ana.get('/v1/profiles/me');
  assert.equal(me.username, ana.username);
  step(`hosted: Ana signed out and in again with her wallet alone ("Sign in to ${site}"; the window said: ${JSON.stringify(message.replace(/\s+/g, ' ').slice(0, 160))}); she is @${me.username}`);

  // The rule: a message that names another site is not a sign-in here, and the server will not even make one.
  const other = await ana.call('/v1/identity/challenge', { domain: 'cardafin.example.net', purpose: 'login' });
  assert.deepEqual([other.status >= 400, other.body?.error?.code], [true, 'WRONG_DOMAIN'], `a sign-in message for another site: ${JSON.stringify(other)}`);
  const own = await ana.call('/v1/identity/challenge', { domain: site, purpose: 'login' });
  assert.equal(own.status, 200, `a sign-in message for this site: ${JSON.stringify(own.body).slice(0, 200)}`);
  assert.ok(String(own.body.message).includes(`Domain: ${site}`));
  step(`hosted: the server makes a sign-in message for ${site} and refuses one for cardafin.example.net (${other.status} ${other.body.error.code}: "${other.body.error.message}"); health: ${JSON.stringify({ watcher: health.watcher?.running, network: health.network ?? null })}`);
}

try {
  // --- 1. two people, two wallets made here, the default connect -----------------------------------
  const ana = await person('ana');
  const ben = await person('ben');
  await signUp(ana);
  await signUp(ben);
  step(`Ana and Ben each made a wallet (password first, then the words) and signed up; the connect window offered ${JSON.stringify(ana.offered)}; they connected with private payments and without every account`);
  if (!ana.offered.privatePayments.ticked) step('    NOTE on Local the wallet does not tick "Private payments to your @name" by itself: it does that for https://cardafin.com and for the Dev server on the Dev network only (extension/lib/service.js, isOwnSite). The journey ticked it');
  for (const p of [ana, ben]) {
    const receiving = await p.get('/v1/accounts/receiving');
    assert.equal(receiving.receiving?.private, true, `${p.name}: payments to the name are private: ${JSON.stringify(receiving.receiving)}`);
    assert.ok(receiving.inbox, `${p.name}: a receiving account is kept for cardafin: ${JSON.stringify(receiving)}`);
    const wallets = (await p.get('/v1/accounts/wallets')).wallets;
    assert.equal(wallets.length, 1);
    // Nothing of any other account: the one the wallet is on, and the receiving account's key.
    assert.deepEqual(wallets[0].stakeAccounts.filter((a) => a.linked).map((a) => a.rewardAddress), [p.stake]);
  }
  step('cardafin says of each: payments to the name are private, on one-time addresses of a receiving account; it knows no other account');

  await faucet(ana.address, 300);
  await until('the faucet\'s coin in the node\'s ledger', () => coinsAt(ana.address).length > 0);
  await ana.page.goto(`${base}/`);
  await until('Ana\'s ₳300 on the site', async () => BigInt((await ana.get('/v1/accounts/wallets')).wallets[0].portfolio?.lovelace ?? 0) === 300n * ADA, 90);
  step('Ana has ₳300 of test ada from the faucet, and the site shows it');

  // --- 2. Ana pays @ben ₳20 ---------------------------------------------------------------------
  await ana.page.goto(`${base}/send`);
  await fillSend(ana, ben, 20, 'Lunch');
  await ana.shot('send-filled');
  const paid = await reviewAndSign(ana, 'Ana pays ben', async ({ win, text, review }) => {
    assert.equal(await win.locator('#title').textContent(), 'Pay ₳20.00');
    assert.match(text, /You pay\s+₳20\.\d{2,6}/, `"You pay", with the fee in it: ${text}`);
    assert.match(text, new RegExp(`To @${ben.username}\\s+addr_test1\\S+\\s+₳20\\.00`), `who is paid: ${text}`);
    assert.ok(text.includes(`The name @${ben.username} comes from ${site}.`), `whose word the name is: ${text}`);
    assert.match(text, /Network fee\s+₳0\.\d{2,6}/);
    assert.match(review, new RegExp(`@${ben.username}`));
    await ana.shot('send-review');
  });
  assert.match(await ana.page.locator('#done .receipt').innerText(), /^Sent\s+No\. [0-9A-F]{4}-[0-9A-F]{4}/);
  const landed = paid.chain.outputs.find((o) => o.lovelace === 20n * ADA);
  assert.ok(landed, `an output of ₳20: ${JSON.stringify(paid.chain.outputs, (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`);
  assert.match(landed.address, /^addr_test1v/, 'a one-time address has no stake part');
  assert.notEqual(landed.address, ben.address);
  assert.deepEqual(coinsAt(landed.address).map((c) => c.lovelace), [20n * ADA], 'the node holds ₳20 there');
  assert.deepEqual(coinsAt(ben.address), [], 'and nothing at the address of the account Ben\'s wallet is on');
  step(`Ana paid @${ben.username} ₳20.00 ("You pay", "To @${ben.username}"); block ${paid.chain.block}, fee ${paid.chain.fee}, ${paid.hash}; the node holds it at the one-time address ${landed.address.slice(0, 24)}…`);

  // --- 3. Ben's wallet knows; he pays part of it on, in one window ------------------------------------
  // (The wallet keeps what the network said for half a minute.)
  const paidView = await until('the wallet saying what Ben was paid', async () => { const v = await ben.ui('paid', { walletId: ben.main.id }).catch(() => null); return v?.lovelace === String(20n * ADA) ? v : null; }, 90);
  await ben.popup.bringToFront();
  await ben.popup.reload();
  await ben.popup.locator('#paid').waitFor({ timeout: 60_000 });
  assert.match(await ben.popup.locator('#paid').innerText(), /Paid to you on cardafin[\s\S]*₳20\.00/);
  await ben.shot('popup-paid', ben.popup);
  assert.equal((await ben.walletState()).wallets.find((w) => w.id === ben.main.id).accounts.length, 1, 'one account in the wallet: nothing was added by hand');
  await ben.page.bringToFront();
  await ben.page.goto(`${base}/send`);
  await until('Ben\'s ₳20 on the site', async () => BigInt((await ben.get('/v1/accounts/wallets')).wallets[0].portfolio?.lovelace ?? 0) === 20n * ADA, 90);
  await ben.page.reload();
  await fillSend(ben, ana, 8);
  const on = await reviewAndSign(ben, 'Ben pays ana out of what he was paid', async ({ win, text }) => {
    assert.equal(await win.locator('#title').textContent(), 'Pay ₳8.00');
    assert.match(text, new RegExp(`Signs with\\s+${ben.main.name} /\\d+ \\(where you were paid\\)`), `who signs: ${text}`);
    assert.match(text, new RegExp(`To @${ana.username}`));
  });
  assert.equal(nodeHasCoin(`${paid.hash}#${landed.index}`), false, 'the coin he was paid is spent');
  assert.equal((await ben.walletState()).wallets.find((w) => w.id === ben.main.id).accounts.length, 1, 'still one account in the wallet');
  step(`Ben's wallet said "Paid to you on cardafin ₳20.00" (${JSON.stringify(paidView)}); he paid @${ana.username} ₳8.00 out of it in one window ("Signs with ${ben.main.name} /… (where you were paid)"); block ${on.chain.block}, fee ${on.chain.fee}, ${on.hash}`);

  // --- 4. a payment request, paid through Send ------------------------------------------------------
  await ben.page.goto(`${base}/pay`);
  await ben.page.locator('#ask-who').fill(`@${ana.username}`);
  await ben.page.locator('#ask-amount').fill('4.5');
  await ben.page.locator('#ask-note').fill('Tickets');
  await ben.page.locator('#ask-go').click();
  await ben.page.locator('#ask-link').waitFor();
  const link = (await ben.page.locator('#ask-link').innerText()).trim();
  const requestId = link.match(/r=(req_[A-Za-z0-9_-]+)/)[1];
  await ben.page.locator('#ask-list [data-request="open"]').first().waitFor();
  await ben.shot('asked');
  await ana.page.bringToFront();
  await ana.page.goto(link);
  assert.match(await ana.page.locator('#pay').innerText(), /Asks you for\s+₳4\.50[\s\S]*For\s+Tickets/);
  await ana.shot('request');
  await ana.page.locator('#pay-go').click();
  await ana.page.locator('#to').waitFor();
  assert.deepEqual([await ana.page.locator('#to').inputValue(), await ana.page.locator('.sr-amount').inputValue(), await ana.page.locator('#note').inputValue()], [`@${ben.username}`, '4.5', 'Tickets']);
  // Ana's last payment is in a block, and cardafin has read what came back to her.
  await until('what Ana was paid on the site', async () => BigInt((await ana.get('/v1/accounts/wallets')).wallets.reduce((n, w) => n + BigInt(w.portfolio?.lovelace ?? 0), 0n)) === 300n * ADA - 20n * ADA - paid.chain.fee + 8n * ADA, 90);
  const answered = await reviewAndSign(ana, 'Ana pays the request', async ({ win, review }) => {
    assert.equal(await win.locator('#title').textContent(), 'Pay ₳4.50');
    assert.match(review, /Tickets\s+₳4\.50/);
  });
  const request = await until('the request marked paid', async () => { const r = (await ben.get(`/v1/accounts/requests/one?id=${requestId}`)).request; return r.status === 'paid' ? r : null; }, 60);
  assert.equal(request.txHash, answered.hash, 'the request names the transaction that paid it');
  // Linked both ways. The request names the payment (its id in Ana's activity) and who paid; and the payment names
  // the request: that is why Ben is told "paid what you asked for", not "sent you".
  const anaSent = (await ana.get('/v1/accounts/activity')).items.find((i) => i.txHash === answered.hash);
  assert.ok(anaSent, 'the payment is in Ana\'s activity');
  const asked = (await ben.get('/v1/accounts/requests')).asked.find((r) => r.id === requestId);
  assert.deepEqual([asked.status, asked.txHash, asked.paymentId, asked.paidBy], ['paid', answered.hash, anaSent.id, `@${ana.username}`], 'the request names the payment and who paid');
  await ben.page.bringToFront();
  await ben.page.goto(link);
  await ben.page.locator('#request-state', { hasText: 'Paid.' }).waitFor({ timeout: 30_000 });
  assert.match(await ben.page.locator('#pay').innerText(), /See the payment/);
  await ben.shot('request-paid');
  await ben.page.goto(`${base}/pay`);
  await ben.page.locator(`#ask-list [data-request="paid"][href*="${requestId}"]`).waitFor({ timeout: 30_000 });
  const told = await until('Ben told that his request was paid', async () => ((await ben.get('/v1/accounts/notifications')).items ?? []).find((i) => i.kind === 'request-paid' && i.txHash === answered.hash), 60);
  step(`Ben asked @${ana.username} for ₳4.50 ("Tickets"); Ana paid it from the request's page through Send; block ${answered.chain.block}, fee ${answered.chain.fee}, ${answered.hash}; the request is "Paid", names that payment and who paid, and the payment names the request: Ben was told "${told.text}"`);

  if (hosted) {
    await asHosted(ana, ben);
    throw Object.assign(new Error('--hosted: the journey stops here'), { stop: true });
  }

  // --- 5. "a leftover too small to keep" --------------------------------------------------------------
  // Ben holds ₳12 less a fee, and ₳4.50, at one-time addresses. He sends all but about ₳0.4: less than an address
  // may hold, so it cannot come back as change. The review says where it goes, and the block's fee is that fee.
  const benHolds = await until('what Ben holds on the site', async () => { const n = (await ben.get('/v1/accounts/wallets')).wallets.reduce((s, w) => s + BigInt(w.portfolio?.lovelace ?? 0), 0n); return n === 20n * ADA - 8n * ADA - on.chain.fee + 4_500_000n ? n : null; }, 90);
  await ben.page.goto(`${base}/send`);
  const crumbSend = Number(benHolds - 600_000n) / 1e6;
  await fillSend(ben, ana, crumbSend.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''));
  const crumb = await reviewAndSign(ben, 'Ben sends all but a crumb', async ({ review }) => {
    assert.match(review, /Of that, a leftover too small to keep\s+₳0\.\d+/, `the review says where the crumb goes: ${review}`);
    await ben.shot('send-review-leftover');
  });
  const leftover = crumb.review.match(/Of that, a leftover too small to keep\s+₳([\d.]+)/)[1];
  assert.equal(crumb.chain.outputs.length, 1, 'one output: nothing came back');
  step(`Ben sent @${ana.username} ₳${crumbSend} of his ₳${Number(benHolds) / 1e6}: the review said "Network fee ₳${Number(crumb.chain.fee) / 1e6}", "Of that, a leftover too small to keep ₳${leftover}"; block ${crumb.chain.block}, fee ${crumb.chain.fee} (what the review showed), ${crumb.hash}`);

  // --- 6. a second wallet; stop payments to the first ------------------------------------------------
  await ben.addWallet('Ben spare');
  const spare = (await ben.walletState()).wallets.find((w) => w.name === 'Ben spare');
  assert.equal((await ben.walletState()).activeWalletId, spare.id);
  await ben.page.goto(`${base}/profile`);
  await ben.page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
  const pick = ben.page.getByRole('dialog').locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
  await pick.waitFor();
  const connect = await approval(ben, () => pick.click());
  await connectPrivately(ben, connect, 'Ben spare');
  await connect.locator('#approve:not([disabled])').waitFor({ timeout: 15_000 });
  const link2 = await approval(ben, () => connect.locator('#approve').click());
  await press(ben, link2);
  await ben.page.locator('#wallets .m-row', { hasText: 'Ben spare' }).waitFor({ timeout: 30_000 });
  assert.equal((await ben.get('/v1/profiles/me')).wallets.length, 2);
  await ben.page.locator('#wallets .m-row', { hasText: 'Ben main' }).getByRole('button', { name: 'Disconnect' }).click();
  const stopping = ben.page.getByRole('dialog', { name: 'Stop payments to Ben main?' });
  await stopping.locator('#stop-confirm').waitFor({ timeout: 30_000 });
  const saysFirst = (await stopping.innerText()).replace(/\s+/g, ' ');
  assert.match(saysFirst, /cardafin cannot recover it/);
  await ben.shot('stop-payments');
  await stopping.locator('#stop-confirm').click();
  await ben.page.getByText('Payments to Ben main are stopped', { exact: false }).first().waitFor({ timeout: 30_000 });
  const after = await ben.get('/v1/accounts/receiving');
  assert.equal((await ben.get('/v1/profiles/me')).wallets.length, 1);
  await ana.page.bringToFront();
  await ana.page.goto(`${base}/send`);
  await fillSend(ana, ben, 6);
  const toSpare = await reviewAndSign(ana, 'Ana pays ben after the stop', async ({ win }) => { assert.equal(await win.locator('#title').textContent(), 'Pay ₳6.00'); });
  const landed2 = toSpare.chain.outputs.find((o) => o.lovelace === 6n * ADA);
  assert.ok(landed2 && landed2.address !== landed.address && landed2.address !== ben.address);
  // Whose it is, said by the wallets themselves (each reads the node): the spare wallet was paid ₳6, the first nothing new.
  const spareSays = await until('the spare wallet saying it was paid', async () => { const v = await ben.ui('paid', { walletId: spare.id }).catch(() => null); return v?.lovelace === String(6n * ADA) ? v : null; }, 120)
    .catch(async () => { throw new Error(`the ₳6 is at ${landed2.address}; the spare wallet says it was paid ${JSON.stringify(await ben.ui('paid', { walletId: spare.id }).catch((e) => e.message))}, and holds ${JSON.stringify(coinsAt(spare.accounts[0].paymentAddress).map((c) => String(c.lovelace)))} at its own address; receiving is ${JSON.stringify(after)}`); });
  const mainSays = await ben.ui('paid', { walletId: ben.main.id });
  assert.equal(BigInt(mainSays.lovelace), 0n, `the first wallet was paid nothing more (it sent everything on): ${JSON.stringify(mainSays)}`);
  step(`Ben added a second wallet and stopped payments to the first (the window said first: "${saysFirst.slice(0, 160)}…"); Ana paid @${ben.username} ₳6.00; block ${toSpare.chain.block}, fee ${toSpare.chain.fee}, ${toSpare.hash}; the node holds it at ${landed2.address.slice(0, 24)}… and the second wallet says it was paid ${JSON.stringify(spareSays)}`);

  // --- 7. pause ----------------------------------------------------------------------------------------
  await ben.page.bringToFront();
  await ben.page.goto(`${base}/receive`);
  await ben.page.locator('#pause').click();
  await ben.page.locator('#paused-note').waitFor({ timeout: 30_000 });
  await ben.shot('paused');
  await ana.page.bringToFront();
  await ana.page.goto(`${base}/send`);
  await ana.page.locator('#to').waitFor();
  await ana.page.locator('#to').fill(`@${ben.username}`);
  await ana.page.locator('.sr-amount').fill('3');
  await ana.page.locator('#review').click().catch(() => {});
  const NOT_TAKING = `@${ben.username} is not taking payments right now.`;
  await until('Ana told that Ben is not taking payments', async () => (await ana.page.locator('#main').innerText()).includes(NOT_TAKING), 30)
    .catch(async () => { throw new Error(`the page did not say "${NOT_TAKING}". It said: ${(await ana.page.locator('#main').innerText()).replace(/\s+/g, ' ').slice(0, 600)}`); });
  assert.equal(await ana.page.locator('#review-step').isVisible().catch(() => false), false, 'nothing to review');
  await ana.shot('send-paused');
  const refused = await ana.call('/v1/accounts/send/quote', { to: { username: ben.username }, amounts: { lovelace: String(3n * ADA) } });
  assert.deepEqual([refused.status, refused.body?.error?.details?.reason], [400, 'not-taking-payments']);
  await ben.page.bringToFront();
  await ben.page.locator('#pause').click();
  await until('payments taken again', async () => (await ben.get('/v1/accounts/receiving')).paused !== true && !(await ben.page.locator('#paused-note').count()), 30);
  await ana.page.bringToFront();
  await ana.page.goto(`${base}/send`);
  await fillSend(ana, ben, 3);
  const again = await reviewAndSign(ana, 'Ana pays ben after the pause');
  step(`Ben paused payments to his name: Ana was told "${NOT_TAKING}" and the server answered 400 not-taking-payments; he took payments again and she paid ₳3.00; block ${again.chain.block}, fee ${again.chain.fee}, ${again.hash}`);

  for (const p of people) for (const x of p.problems) problems.push(x);
} catch (error) {
  if (error?.stop) {
    for (const p of people) for (const x of p.problems) problems.push(x);
  } else {
  failed = true;
  process.stdout.write(`FAILED  ${error?.stack ?? error}\n`);
  for (const p of people) { await p.shot('FAILED'); await p.shot('FAILED-popup', p.popup); for (const x of p.problems) problems.push(x); }
  }
  const log = server.log().split('\n').filter((l) => /"level":"(warn|error)"/.test(l)).slice(-8).join('\n');
  if (log) process.stdout.write(`the server's last warnings:\n${log}\n`);
} finally {
  for (const p of people) await p.close();
  await server.stop();
}
// What the site answers when a payment cannot be made yet is part of this journey, and said on the page. And a new
// wallet starts on the Dev network, whose reader asks this server for a dev console's addresses (/testnet/api/…,
// /dev/config) until the journey sets it to Local: a hosted server has none of them, and answers 404.
const real = [...new Set(problems)].filter((x) => !/ (400|402|409): POST \/v1\/accounts\/send\/quote$/.test(x) && !/ 4\d\d: POST \/v1\/identity\/challenge$/.test(x) && !/ 404: (GET|POST) \/(testnet\/api\/|dev\/config)/.test(x));
if (real.length) process.stdout.write(`PROBLEMS\n${real.join('\n')}\n`);
if (failed || real.length) process.exit(1);
process.stdout.write('all good\n');
