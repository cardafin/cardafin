#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sending and receiving through the product, on a real ledger: the website
// (`npm run serve`) reading the local devnet (`npm run devnet -- up`), the
// Cardafin Web Wallet extension loaded in one headless browser and set to
// "Local", and two people, Heidi and Ivan (public test wallets):
//
//   1. the wallet is given its password (a new install asks for one before
//      any wallet exists) and the test wallets; each person signs up on the
//      site: email, the code, the wallet (approved in the extension's own
//      windows), a username;
//   2. Heidi sends Ivan ada from /send, approving in the extension window;
//   3. Ivan sees it on Wallets, History and Receive, and the payment
//      watcher tells him (the bell's list, and an email in the test inbox);
//   4. Heidi makes a token (the site builds it, the extension signs it) and
//      sends Ivan some; Ivan sends some back;
//   5. Ivan gives out an address on /receive; Heidi pays it; it shows there;
//   6. two payments back to back by one person: the second is built on
//      other coins, or the page says the last one is still on its way;
//   7. a third person, Judy, is paid a token by username: it lies in her
//      next account with about one ada. She sends part of it on, makes a
//      token there and burns some of it, each in one wallet window that
//      signs with both accounts (the first one's ada pays). Heidi burns
//      some in her next account with ada of her first, which by then all
//      lies in coins that hold tokens too;
//   8. a fourth person, Frank, whose wallet's next account was used before
//      he signed up: cardafin lists it as his, pays him at one-time
//      addresses of the first unused account after it, and he spends out
//      of both in one wallet window.
//
// After every transaction the node itself is asked (the devnet's own
// cardano-cli) whether it has it, and at the end what cardafin says
// each holds is compared with the node's own ledger.
//
//   node --experimental-strip-types e2e/devnet-journey.mjs [--base http://localhost:8840] [--shots <folder for pictures>]
//
// Not part of `npm run test:e2e`: it needs the devnet. Without
// --base it starts a server of its own. Heidi and Ivan must not be on a
// profile of that server yet. Needs Playwright. See docs/DEVNET.md.
// The browser, the wallet's popup and its password are e2e/people.mjs's (as in
// the other journeys); the wallet's first screens are extension/e2e/driver.mjs's.

import { connectChoices } from '../extension/e2e/driver.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { tryUnlock } from '../extension/e2e/driver.mjs';
import { baseAddress, enterpriseAddress } from '../extension/lib/xpub.js';
import { mnemonicToEntropy } from '../extension/vendor/keys/bip39.js';
import { toHex } from '../extension/vendor/keys/bytes.js';
import { ROLE, hdAccount } from '../extension/vendor/keys/hd.js';
import { TEST_WALLETS } from '../extension/vendor/keys/test-wallets.js';
import { ADMIN_URL, STORE_URL, nodeQuery, startCardafin } from '../scripts/devnet.mjs';
import { WALLET_PASSWORD, pacer, startPerson } from './people.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (text) => process.stdout.write(`ok  ${text}\n`);
const run = Date.now().toString(36).slice(-5);

// --- the node, asked directly ---------------------------------------------------------------------

// cardano-cli against the devnet's own node (the native devnet's, or the container's): scripts/devnet.mjs.
const node = nodeQuery;
const nodeHasTx = (hash) => Object.keys(node(['query', 'utxo', '--tx-in', `${hash}#0`])).length > 0;
/** What the node's ledger holds at these addresses: { lovelace, <unit>: … } as strings. */
function nodeHoldings(addresses) {
  const total = { lovelace: 0n };
  for (let i = 0; i < addresses.length; i += 40) {
    for (const u of Object.values(node(['query', 'utxo', ...addresses.slice(i, i + 40).flatMap((a) => ['--address', a])]))) {
      for (const [policy, v] of Object.entries(u.value)) {
        if (policy === 'lovelace') total.lovelace += BigInt(v);
        else for (const [name, q] of Object.entries(v)) total[policy + name] = (total[policy + name] ?? 0n) + BigInt(q);
      }
    }
  }
  return Object.fromEntries(Object.entries(total).map(([k, v]) => [k, String(v)]));
}
async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    const got = await check();
    if (got) return got;
    await sleep(500);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}

// --- the devnet, the server, the browser with the extension ----------------------------------------

const tip = await fetch(`${STORE_URL}/blocks/latest`).then((r) => r.json()).catch(() => null);
if (!tip?.height) {
  process.stderr.write('the devnet is not running: npm run devnet -- up\n');
  process.exit(2);
}
const server = await startCardafin(arg('base', ''));
const base = server.base;
const site = base.replace(/^https?:\/\//, '');
// One browser with the real Web Wallet loaded, its popup open as a page, and a page for the site (e2e/people.mjs).
// The four people take turns in it: the wallet holds a wallet for each, and each has a cookie jar.
const browser = await startPerson(base, { name: 'devnet-journey' }).catch(async (error) => { await server.stop(); throw error; });
const { context, popup, page } = browser;
const problems = [];
let shot = 0;
const picture = async (page, name, fullPage = false) => {
  if (!shots) return;
  shot += 1;
  await page.screenshot({ path: path.join(shots, `${String(shot).padStart(2, '0')}-${name}.png`), fullPage }).catch(() => {});
};

let failed = false;
try {
  const popupUrl = popup.url();
  const ui = (method, params) => popup.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: p }).then((a) => { if (a.error) throw new Error(a.error.message ?? JSON.stringify(a.error)); return a.value; }), [method, params]);
  const walletState = () => ui('state');

  /**
   * Run `action`; return the extension's approval window it opens, once it has drawn the request. As
   * e2e/people.mjs's `approval` (the window in front, the password first if the wallet locked itself
   * meanwhile, the yes button live), with a devnet's patience: a quote may be asked for several times
   * before the wallet is.
   */
  // Four people share this one wallet: together they may ask it faster than it lets one site ask (ten times a minute).
  const pace = pacer();
  async function approval(action) {
    await pace();
    const [win] = await Promise.all([context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html'), timeout: 60_000 }), action()]);
    await win.waitForLoadState();
    await win.setViewportSize({ width: 440, height: 652 });
    await win.locator('#title, #pw').first().waitFor();
    await win.bringToFront();
    if (await win.locator('#pw').count()) {
      await win.fill('#pw', WALLET_PASSWORD);
      await win.locator('#unlock-button').click();
      await win.locator('#title').waitFor();
    }
    // The yes button (#approve, whatever it says) is switched off for the window's first moments.
    await win.locator('#approve:not([disabled])').waitFor({ timeout: 10_000 }).catch(() => {});
    return win;
  }
  /** Answer a wallet window and wait for it to go: `name` is what its yes button says ("Sign", "Connect"). */
  const press = async (win, name) => { await win.bringToFront(); await browser.press(win, name); };

  // --- the wallet: its password first, then the ten test wallets, on Local --------------------------
  // A new install asks for a password before any wallet exists, and then makes a wallet (people.mjs's createWallet,
  // over extension/e2e/driver.mjs's firstRun). That first wallet is not used here: the people are the test wallets.
  await browser.createWallet('Journey');
  await popup.bringToFront();
  await popup.click('#tab-settings');
  await popup.click('#add-wallet');
  await popup.locator('main[data-screen="add-words"]').waitFor();
  await popup.click('#path-test');
  await popup.locator('main[data-screen="add-test"]').waitFor();
  assert.equal(await popup.locator('#add-test').textContent(), 'Add the ten test wallets');
  await popup.click('#add-test');
  await popup.locator('main[data-screen="home"]').waitFor();
  await popup.locator('#wallet-pick option[value="judy"]').waitFor({ state: 'attached' });
  await popup.click('#tab-settings');
  assert.deepEqual(await popup.locator('#network option').allTextContents(), ['Dev', 'Local', 'Preprod', 'Preview', 'Mainnet']);
  await popup.check('input[name="network"][value="local"]');
  await popup.locator('#local').waitFor();
  assert.equal(await popup.locator('#local').inputValue(), STORE_URL);
  assert.equal(await popup.locator('#network').inputValue(), 'local');
  assert.equal(await popup.locator('#source').textContent(), new URL(STORE_URL).host, 'the bar at the bottom names the host the wallet reads the chain from');
  await picture(popup, 'wallet-settings-local');
  // The journey is longer than the quarter of an hour after which the wallet locks by itself: it stays open until the browser closes.
  await ui('setSettings', { autoLockMinutes: 0, lockOnSystemLock: false }).catch((error) => process.stdout.write(`note  the wallet's auto-lock was left as it is: ${error.message}\n`));
  step(`the wallet has its password and the ten test wallets, and is on Local, reading ${STORE_URL}`);

  const state = await walletState();
  const walletOf = (id) => state.wallets.find((w) => w.id === id);
  const heidi = { id: 'heidi', name: 'Heidi', email: `heidi-${run}@example.com`, username: `heidi_${run}`, wallet: walletOf('heidi') };
  const ivan = { id: 'ivan', name: 'Ivan', email: `ivan-${run}@example.com`, username: `ivan_${run}`, wallet: walletOf('ivan') };
  const judy = { id: 'judy', name: 'Judy', email: `judy-${run}@example.com`, username: `judy_${run}`, wallet: walletOf('judy') };
  for (const p of [heidi, ivan, judy]) {
    p.stake = p.wallet.accounts[0].stakeAddress;
    p.address = p.wallet.accounts[0].paymentAddress;
  }

  // Heidi gets test ada from the devnet's faucet.
  const faucet = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: heidi.address, adaAmount: 400 }) });
  assert.ok(faucet.ok, `the faucet: ${faucet.status}`);
  await until('the faucet\'s coin in the node\'s ledger', () => BigInt(nodeHoldings([heidi.address]).lovelace) >= 400_000_000n);
  // Judy too, at an address of her first account: what she is paid by username later lands in her next one.
  const judyHad = BigInt(nodeHoldings([judy.address]).lovelace);
  const faucetJudy = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: judy.address, adaAmount: 100 }) });
  assert.ok(faucetJudy.ok, `the faucet: ${faucetJudy.status}`);
  await until('the faucet\'s coin for Judy in the node\'s ledger', () => BigInt(nodeHoldings([judy.address]).lovelace) >= judyHad + 100_000_000n);

  /** Make `who` the wallet in use, as a person does in the popup: the wallet in the bar's list, then its account under "Accounts". */
  async function use(who) {
    await popup.bringToFront();
    await popup.goto(popupUrl);
    await popup.locator('main[data-screen="home"], main[data-screen="locked"]').first().waitFor();
    if (await popup.locator('main[data-screen="locked"]').count()) await tryUnlock(popup, WALLET_PASSWORD);
    await popup.selectOption('#wallet-pick', who.id);
    await popup.waitForFunction((id) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === id), who.id);
    const account = who.account ?? 0;
    const inUse = (await walletState()).wallets.find((w) => w.id === who.id).activeAccount;
    // The accounts are listed only for a wallet that has several; one that has a single account is on it.
    if (inUse !== account) await popup.locator('#accounts .acct').nth(account).getByRole('button', { name: 'Use' }).click();
    await popup.waitForFunction(([id, n]) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.wallets.find((w) => w.id === id)?.activeAccount === n), [who.id, account]);
  }
  await use(heidi);
  await picture(popup, 'wallet-heidi-on-local');

  // --- two people in one browser: each has a cookie jar, and they take turns ------------------------
  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|status of 4\d\d/.test(m.text())) problems.push(`console: ${m.text()}`); });
  const jars = new Map();
  let current = null;
  async function as(who) {
    if (current === who) return;
    if (current) jars.set(current, await context.cookies(base));
    await context.clearCookies();
    if (jars.has(who)) await context.addCookies(jars.get(who));
    current = who;
    await use(who);
    await page.bringToFront();
  }
  const api = (url, body) => page.evaluate(async ([u, b]) => {
    const res = await fetch(u, b === null ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    return { status: res.status, body: await res.json().catch(() => null) };
  }, [url, body ?? null]);
  const codeFor = async (email) => until(`the sign-in code for ${email}`, async () => {
    const mail = ((await fetch(`${base}/dev/inbox`).then((r) => r.json())).messages ?? []).filter((m) => String(m.to).toLowerCase() === email).pop();
    return mail && String(mail.text ?? mail.subject).match(/(\d{3}) ?(\d{3})/)?.slice(1).join('');
  }, 20);

  /** Email, the code, the wallet (two windows of the extension: connect, then the message that links it), a username. */
  async function signUp(who) {
    await as(who);
    await page.goto(`${base}/signin`);
    await page.locator('#email').fill(who.email);
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByRole('heading', { name: 'Check your email' }).waitFor();
    await page.locator('#code').fill(await codeFor(who.email));
    await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
    const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
    await pick.waitFor();
    const connect = await approval(() => pick.click());
    assert.equal(await connect.locator('#title').textContent(), `Connect to ${site}?`);
    assert.match(await connect.locator('.body').innerText(), new RegExp(`It will see\\s+${who.name} /0\\s+stake_test1`));
    // The wallet no longer ticks "Also let it see every account" by itself. The journey needs it: with the account keys
    // cardafin lists every account of the wallet as the person's own, and pays them at one-time addresses of the next one.
    // It is folded away under "More choices", unticked.
    assert.match(await connect.locator('details#more-choices').textContent(), new RegExp(`Also let it see every account of ${who.name}`));
    assert.deepEqual([await connect.locator('#share-keys').isVisible(), await connect.locator('#share-keys').isChecked()], [false, false]);
    await connectChoices(connect, { everyAccount: true });
    assert.equal(await connect.locator('#share-keys').isChecked(), true);
    if (who === heidi) await picture(connect, 'approve-connect');
    assert.match(await connect.locator('#approve').textContent(), /^Connect/);
    const sign = await approval(() => connect.locator('#approve').click());
    // The message that links the wallet to the profile: "Link this wallet to <site>", and its yes says "Sign".
    assert.equal(await sign.locator('#title').textContent(), `Link this wallet to ${site}`);
    if (who === heidi) await picture(sign, 'approve-link');
    await press(sign, 'Sign');
    await page.getByRole('heading', { name: 'One last thing' }).waitFor({ timeout: 30_000 });
    await page.locator('#username').fill(who.username);
    await page.getByText(`@${who.username} is free.`).waitFor();
    await page.getByRole('button', { name: 'Take this username' }).click();
    await page.waitForURL(`${base}/`);
    const me = (await api('/v1/profiles/me')).body;
    assert.deepEqual([me.needs, me.username, me.wallets.length], [null, who.username, 1]);
    assert.equal(me.wallets[0].rewardAddress, who.stake);
  }

  await signUp(heidi);
  await page.locator('.rail').waitFor();
  await page.waitForTimeout(1500);
  assert.match(await page.locator('.rail').innerText(), /Local/, 'the rail names the network: Local');
  assert.doesNotMatch(await page.locator('.rail').innerText(), /Preview|Preprod/);
  await picture(page, 'heidi-wallets', true);
  step(`Heidi signed up as @${heidi.username} (email, code, wallet approved in the extension, username); the site says "Local"`);
  await signUp(ivan);
  step(`Ivan signed up as @${ivan.username}`);
  await signUp(judy);
  step(`Judy signed up as @${judy.username}`);

  /** What cardafin says a person holds, in all: { lovelace, <unit>: … } as strings. */
  async function holdings() {
    const total = { lovelace: 0n };
    for (const w of (await api('/v1/accounts/wallets')).body.wallets ?? []) {
      total.lovelace += BigInt(w.portfolio?.lovelace ?? 0);
      for (const t of w.portfolio?.tokens ?? []) total[t.unit] = (total[t.unit] ?? 0n) + BigInt(t.quantity ?? 0);
    }
    return Object.fromEntries(Object.entries(total).map(([k, v]) => [k, String(v)]));
  }
  /** Every address cardafin tracks for the person signed in (every account, one-time addresses too), for asking the node. */
  const addressesOf = async (who) => [...new Set([who.address, ...((await api('/v1/accounts/tracked')).body.rows ?? []).filter((r) => r.kind !== 'stake' && /^addr_test1/.test(r.address)).map((r) => r.address)])];
  async function agrees(who) {
    await as(who);
    await page.goto(`${base}/wallets`);
    let ours;
    let theirs;
    await until(`${who.name}: cardafin's balance and the node's`, async () => {
      theirs = nodeHoldings(await addressesOf(who));
      ours = await holdings();
      return JSON.stringify(Object.entries(ours).sort()) === JSON.stringify(Object.entries(theirs).sort());
    }, 60).catch(() => { throw new Error(`${who.name}: cardafin says ${JSON.stringify(ours)}, the node says ${JSON.stringify(theirs)}`); });
    return ours;
  }

  /** On /send: name who is paid. A whole username is taken as it is typed: the box itself then says so, in green ("On cardafin"). */
  async function toPerson(who) {
    await page.locator('#to').fill(`@${who.username}`);
    await page.locator('#to-who', { hasText: 'On cardafin' }).waitFor({ timeout: 30_000 });
  }
  /** On /send, at "Check it": the button that asks the wallet is live, and the line under it says which wallet signs. */
  const readyToSign = () => page.waitForFunction(() => {
    const sign = document.querySelector('#sign');
    return Boolean(sign) && !sign.disabled && (document.querySelector('#sign-status')?.textContent ?? '').trim().length > 0;
  }, null, { timeout: 20_000 });

  /** On /send: review, sign in the extension's window (after `check` has read it), and wait for the receipt. Returns the tx hash. */
  async function reviewAndSign(who, check, signsWith = `${who.name} /${who.account ?? 0}(?![,(]| \\()`) {
    await page.locator('#review').click();
    await page.locator('#review-step').waitFor();
    await readyToSign();
    const win = await approval(() => page.locator('#sign').click());
    const text = await win.locator('.body').innerText();
    // Who asks: the window's first line, "Request from <site>".
    assert.equal(await win.locator('#origin').textContent(), site, 'the window says which site asks');
    assert.match(text, new RegExp(`Signs with\\s+${signsWith}`), `who signs: ${text}`);
    assert.match(text, /Network fee\s+₳0\.\d{2,6}/);
    assert.equal(await win.locator('.notice.bad').count(), 0, 'nothing in it the wallet could not read');
    assert.equal(context.pages().filter((p) => p.url().includes('/ui/approve.html')).length, 1, 'one signing window');
    await check(win, text);
    await press(win, 'Sign');
    await page.locator('#done').waitFor({ timeout: 60_000 });
    const hash = (await page.locator('#receipt-link').getAttribute('href')).match(/[0-9a-f]{64}/)[0];
    await until(`${hash} in the node's ledger`, () => nodeHasTx(hash));
    return hash;
  }

  // The payment watcher reads the list of accounts again every half a minute, and what an account holds when it
  // is first looked at is its baseline, not news. So: wait until it watches both before anything is sent.
  const watching = await until('the payment watcher watching both accounts', async () => {
    const w = (await fetch(`${base}/v1/health`).then((r) => r.json())).watcher;
    return w?.running && w.accounts >= 2 ? w : null;
  }, 90);
  await sleep(8000);
  step(`the payment watcher is running and watches ${watching.accounts} accounts`);

  // --- 2. Heidi sends Ivan 25 ada from /send ---------------------------------------------------------
  await as(heidi);
  await page.goto(`${base}/send`);
  await toPerson(ivan);
  await page.locator('.sr-amount').fill('25');
  await page.locator('#note').fill('Lunch');
  await picture(page, 'send-filled', true);
  const paid = await reviewAndSign(heidi, async (win, text) => {
    assert.equal(await win.locator('#title').textContent(), 'Pay ₳25.00');
    // Who is paid: the name is the site's word for the address (the wallet cannot check it, and says so in a notice of
    // its own), and the address itself is in the row.
    assert.match(text, new RegExp(`To @${ivan.username}\\s+addr_test1\\S+\\s+₳25\\.00`), `who is paid: ${text}`);
    assert.ok(text.includes(`The name @${ivan.username} comes from ${site}. Your wallet shows the address it pays; it cannot check the name.`), `whose word the name is: ${text}`);
    assert.match(text, /Back to you\s+₳[\d,]+\.\d{2,6}/);
    await picture(page, 'send-review', true);
    await picture(win, 'approve-payment');
  });
  await picture(page, 'send-done', true);
  assert.match(await page.locator('#done .receipt').innerText(), /^Sent\s+No\. [0-9A-F]{4}-[0-9A-F]{4}/);
  step(`Heidi sent @${ivan.username} ₳25.00 from /send, signed in the extension's window ("To @${ivan.username}", "The name @${ivan.username} comes from ${site}."); the node has ${paid}`);

  // --- 3. Ivan sees it: Wallets, History, Receive, and the payment watcher ---------------------------
  await as(ivan);
  await page.goto(`${base}/wallets`);
  await until('₳25.00 on Ivan\'s Wallets page', async () => { if (/25\.00/.test(await page.locator('#main').innerText())) return true; await page.reload(); await page.waitForTimeout(1500); return false; }, 60);
  await picture(page, 'ivan-wallets', true);
  await page.goto(`${base}/history`);
  await until('the payment in Ivan\'s History', async () => { if (new RegExp(`@${heidi.username}[\\s\\S]*25\\.00|25\\.00[\\s\\S]*@${heidi.username}`).test(await page.locator('#main').innerText())) return true; await page.reload(); await page.waitForTimeout(1500); return false; }, 60);
  await picture(page, 'ivan-history', true);
  await page.goto(`${base}/receive`);
  await page.locator('#received .sr-row').first().waitFor({ timeout: 30_000 });
  assert.match(await page.locator('#received .sr-row').first().innerText(), new RegExp(`@${heidi.username}\\s+\\+₳25\\.00\\s+\\w+ \\d+, Lunch`));
  await picture(page, 'ivan-receive', true);
  step('Ivan sees ₳25.00 on Wallets, in History (from Heidi) and on Receive ("Lunch")');

  const noticed = await until('the payment watcher noticing Ivan\'s payment', async () => {
    const events = (await api('/v1/notifications/events')).body;
    return (events?.items ?? []).find((e) => e.txHash === paid);
  }, 120);
  const mail = await until('the watcher\'s email to Ivan', async () => ((await fetch(`${base}/dev/inbox`).then((r) => r.json())).messages ?? []).find((m) => String(m.to).toLowerCase() === ivan.email && /25/.test(`${m.subject} ${m.text}`) && !/sign-in code/i.test(m.subject)), 90).catch(() => null);
  step(`the payment watcher noticed it: ${JSON.stringify({ phase: noticed.phase, lovelace: noticed.lovelace, from: noticed.from, text: noticed.text })}${mail ? `; email to Ivan: "${mail.subject}"` : '; NO email to Ivan in the test inbox'}`);
  if (!mail) problems.push('the payment watcher recorded the payment but no email to Ivan was found in the test inbox');

  // --- 4. a token: Heidi makes it (the site builds, the extension signs), sends Ivan 40; Ivan sends 15 back ------
  await as(heidi);
  await page.goto(`${base}/wallets`);
  const ticker = `J${run.toUpperCase().replace(/[^A-Z0-9]/g, 'X')}`.slice(0, 5);
  const mintWin = await approval(() => page.evaluate(async ([payFrom, name, tk]) => {
    const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error?.message ?? r.status); return j; };
    // (Asked a moment after her payment: "Your last payment is still on its way. Try again in a few seconds." is a
    // true answer then, and a person tries again as it says.)
    const asked = async (u, x) => { for (let i = 0; ; i++) { try { return await post(u, x); } catch (e) { if (!/still on its way/.test(e.message) || i >= 20) throw e; await new Promise((resolve) => setTimeout(resolve, 2000)); } } };
    window.__mint = (async () => {
      const quote = await asked('/v1/assets/mint', { payFrom, kind: 'token', name, ticker: tk, quantity: '1000', decimals: 0, description: 'Made in the devnet journey', policy: { open: true } });
      const wallet = await window.cardano.cardafin.enable();
      const witnessSetHex = await wallet.signTx(quote.txHex, true);
      return { ...(await post('/v1/assets/submit', { id: quote.id, witnessSetHex })), unit: quote.summary.unit };
    })().then((ok) => ({ ok }), (e) => ({ error: e.message ?? String(e) }));
  }, [heidi.stake, `Journey ${run}`, ticker])).catch(async (error) => {
    // No window: the site refused to build it. Say what it answered.
    const said = await page.evaluate(() => window.__mint).catch(() => null);
    throw new Error(said?.error ? `the mint: the wallet was never asked: ${said.error}` : error.message);
  });
  const mintText = await mintWin.locator('.body').innerText();
  await picture(mintWin, 'approve-mint');
  await press(mintWin, 'Sign');
  const minted = await until('the mint', () => page.evaluate(() => window.__mint), 60);
  assert.ok(minted.ok, `the mint: ${minted.error}`);
  const unit = minted.ok.unit;
  await until(`the mint ${minted.ok.txHash} in the node's ledger`, () => nodeHasTx(minted.ok.txHash));
  step(`Heidi made 1,000 ${ticker} (the extension's window said: "${await mintWin.title().catch(() => '')}${mintText.split('\n').slice(0, 3).join(' / ')}"); the node has ${minted.ok.txHash}`);
  await agrees(heidi);

  async function sendToken(from, to, amount, signsWith) {
    await as(from);
    await page.goto(`${base}/send`);
    await toPerson(to);
    await until(`${ticker} in ${from.name}'s unit picker`, async () => {
      await page.locator('.sr-unit').first().click();
      if (await page.locator(`.sr-row-amount .sr-pop button:has-text("${ticker}")`).count()) return true;
      await page.keyboard.press('Escape');
      await page.reload(); await page.waitForTimeout(1500);
      await toPerson(to);
      return false;
    }, 60);
    await page.locator(`.sr-row-amount .sr-pop button:has-text("${ticker}")`).click();
    await page.locator('.sr-amount').first().fill(String(amount));
    return reviewAndSign(from, async (win, text) => {
      assert.match(text, new RegExp(`${ticker}|Journey ${run}`), `the window names the token: ${text}`);
      await picture(page, `send-token-review-${from.id}`, true);
      await picture(win, `approve-token-${from.id}`);
    }, signsWith);
  }
  const tokenOut = await sendToken(heidi, ivan, 40);
  step(`Heidi sent @${ivan.username} 40 ${ticker} from /send; the node has ${tokenOut}`);
  // What Heidi paid @ivan did not land in the account Ivan's wallet is on: cardafin gave each payment an address of
  // Ivan's next account (/1), so that nobody can tie them together. His wallet never added that account, and signs
  // for it all the same: one window, which says that the account that signs is the one he was paid in.
  const tokenBack = await sendToken(ivan, heidi, 15, 'Ivan /1 \\(where you were paid\\)');
  assert.equal((await walletState()).wallets.find((w) => w.id === 'ivan').accounts.length, 1, 'Ivan\'s wallet still lists one account: nothing was added');
  step(`Ivan sent @${heidi.username} 15 ${ticker} back from /send out of the account he was paid in ("Signs with Ivan /1 (where you were paid)"), in one window, with no "+ Account"; the node has ${tokenBack}`);

  // --- 5. an address given out on /receive, paid, and seen there -------------------------------------
  await as(ivan);
  await page.goto(`${base}/receive`);
  await page.locator('#tab-ask').click(); // an address for one person is under "Request a payment", a tab of Receive
  await page.locator('#new-address').click();
  await page.locator('#label').fill('Old bike');
  await page.locator('#particular button[type=submit]').click();
  await page.locator('.modal .addr').waitFor();
  const given = (await page.locator('.modal .addr').innerText()).trim();
  assert.match(given, /^addr_test1[0-9a-z]+$/);
  await picture(page, 'receive-new-address');
  await page.keyboard.press('Escape');
  assert.match(await page.locator('#waiting').innerText(), /Old bike\s+Waiting/);
  await as(heidi);
  await page.goto(`${base}/send`);
  await page.locator('#to').fill(given);
  // A whole address is taken as it is pasted: nothing to click.
  await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
  await page.locator('.sr-amount').fill('12');
  const bike = await reviewAndSign(heidi, async (win, text) => {
    assert.equal(await win.locator('#title').textContent(), 'Pay ₳12.00');
    // Cut to fit the row (its first 16 and last 10 characters), with the whole of it in the row's title.
    assert.ok(text.includes(`${given.slice(0, 16)}…${given.slice(-10)}`), `the window shows the address that is paid: ${text}`);
    assert.ok((await win.locator(`.body [title="${given}"]`).count()) > 0, 'and holds the whole address');
  });
  assert.ok(Object.values(node(['query', 'utxo', '--address', given])).some((u) => u.value.lovelace === 12_000_000), 'the node holds 12 ada at the address Ivan gave out');
  await as(ivan);
  await page.goto(`${base}/receive`);
  await page.locator('#received .sr-row:has-text("Old bike")').waitFor({ timeout: 60_000 });
  assert.match(await page.locator('#received .sr-row:has-text("Old bike")').innerText(), /Old bike\s+\+₳12\.00\s+\w+ \d+, at an address/);
  await picture(page, 'receive-at-address', true);
  step(`Ivan gave out ${given.slice(0, 20)}… on /receive ("Old bike"), Heidi paid it ₳12.00 (${bike}), and /receive shows it "at an address"`);

  // --- 6. two payments back to back ------------------------------------------------------------------
  // The second is asked for while the first is still on its way to a block. It is built on other coins, or the page
  // says in plain words to try again in a few seconds; what it never shows is the node's own refusal.
  async function payIvan(amount) {
    await page.goto(`${base}/send`);
    await toPerson(ivan);
    await page.locator('.sr-amount').fill(String(amount));
  }
  const ON_ITS_WAY = 'Your last payment is still on its way. Try again in a few seconds.';
  const noNodeError = (text) => assert.doesNotMatch(text, /Conway|UTxO|BadInputs|ValueNotConserved|refused the transaction/i, `no raw node error on the page: ${text}`);
  /** Pay Ivan from /send without waiting for anything but the page: the receipt's transaction, and what the page said meanwhile. */
  async function payAtOnce(amount) {
    const said = [];
    for (let attempt = 1; attempt <= 12; attempt++) {
      await payIvan(amount);
      await page.locator('#review').click();
      const outcome = await until('the review, or why not', async () => {
        if ((await page.locator('#main').innerText()).includes(ON_ITS_WAY)) return 'wait';
        return (await page.locator('#review-step').isVisible().catch(() => false)) ? 'review' : null;
      }, 30);
      noNodeError(await page.locator('#main').innerText());
      if (outcome === 'review') {
        await readyToSign();
        const win = await approval(() => page.locator('#sign').click());
        await press(win, 'Sign');
        const sent = await until('the receipt, or why not', async () => {
          if (await page.locator('#done').isVisible().catch(() => false)) return 'done';
          return (await page.locator('#main').innerText()).includes(ON_ITS_WAY) ? 'wait' : null;
        }, 60);
        noNodeError(await page.locator('#main').innerText());
        if (sent === 'done') return { hash: (await page.locator('#receipt-link').getAttribute('href')).match(/[0-9a-f]{64}/)[0], said };
        said.push('after signing');
      } else {
        said.push('at the review');
      }
      await picture(page, 'send-still-on-its-way', true);
      await sleep(3000);
    }
    throw new Error(`the payment of ₳${amount} did not go through in 12 tries; the page kept saying: ${ON_ITS_WAY}`);
  }
  await as(heidi);
  const firstOfTwo = await payAtOnce(2);
  const secondOfTwo = await payAtOnce(3);
  const one = firstOfTwo.hash;
  const two = secondOfTwo.hash;
  const saidMeanwhile = [...firstOfTwo.said, ...secondOfTwo.said];
  await until(`${one} in the node's ledger`, () => nodeHasTx(one));
  assert.ok(two, 'the second payment went through');
  await until(`${two} in the node's ledger`, () => nodeHasTx(two));
  step(`Heidi paid @${ivan.username} twice back to back (${one}, ${two}): ${saidMeanwhile.length ? `the page said "${ON_ITS_WAY}" ${saidMeanwhile.length} time(s) (${saidMeanwhile.join(', ')}) and then sent it` : 'the second was built on other coins at once'}; no node error was shown`);

  // --- 7. a token paid to a username lies in the next account, with about one ada -----------------------
  const sideRows = async () => ((await api('/v1/accounts/tracked')).body?.rows ?? []).filter((r) => r.accountIndex === 1 && r.kind !== 'stake' && /^addr_test1/.test(r.address));
  await as(judy);
  await page.goto(`${base}/wallets`);
  // On a devnet this journey has run on before, Judy /1 holds what she was paid then.
  const sideHad = BigInt(nodeHoldings((await sideRows()).map((r) => r.address)).lovelace);
  // Heidi's two payments are in blocks, and cardafin has read them: what follows is not "back to back" again.
  await agrees(heidi);
  const toJudy = await sendToken(heidi, judy, 30);
  await as(judy);
  await page.goto(`${base}/wallets`);
  // Asked of the node: the addresses cardafin tracks for her account /1 hold the 30, and about one ada.
  const side = await until('Judy\'s account /1 with the token', async () => {
    const rows = await sideRows();
    if (rows.length === 0) return null;
    const held = nodeHoldings(rows.map((r) => r.address));
    return BigInt(held[unit] ?? 0) === 30n ? { rewardAddress: rows[0].rewardAddress, lovelace: BigInt(held.lovelace) } : null;
  }, 60);
  const sideAda = side.lovelace - sideHad;
  assert.ok(sideAda > 0n && sideAda < 2_000_000n, `about one ada came with the token into Judy's account /1: ${sideAda}`);
  // Too little there to send a token on (what goes with it, what stays with the rest, the fee): the ada must be Judy /0's.
  assert.ok(side.lovelace < 3_000_000n, `Judy /1 holds ₳${Number(side.lovelace) / 1e6} on this devnet, from earlier runs: enough to pay for itself, so this step proves nothing here. Run it on a new devnet (npm run devnet -- reset).`);
  step(`Heidi sent @${judy.username} 30 ${ticker} (${toJudy}): it lies in Judy /1 with ₳${Number(sideAda) / 1e6} (the account holds ₳${Number(side.lovelace) / 1e6} in all); her ada is in Judy /0`);

  // She sends part of it on: the token comes out of /1, the ada for the fee and for what travels with the token out of /0.
  const both = 'Judy /0, Judy /1';
  const onward = await sendToken(judy, ivan, 10, both);
  step(`Judy sent @${ivan.username} 10 ${ticker} out of Judy /1 with ada of Judy /0, in one window ("Signs with Judy /0, Judy /1"); the node has ${onward}`);

  /** A transaction the site builds for the account in `body.payFrom` and the extension signs: quote, one window, submit. */
  async function builtAndSigned(name, quotePath, body, who = judy, borrows = true) {
    const win = await approval(() => page.evaluate(([path, b]) => {
      const post = async (u, x) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(x) }); const j = await r.json(); if (!r.ok) throw new Error(j.error?.message ?? r.status); return j; };
      const asked = async (u, x) => { for (let i = 0; ; i++) { try { return await post(u, x); } catch (e) { if (!/still on its way/.test(e.message) || i >= 20) throw e; await new Promise((resolve) => setTimeout(resolve, 2000)); } } };
      window.__built = (async () => {
        const quote = await asked(path, b);
        const wallet = await window.cardano.cardafin.enable();
        const witnessSetHex = await wallet.signTx(quote.txHex, true);
        return { ...(await post('/v1/assets/submit', { id: quote.id, witnessSetHex })), summary: quote.summary };
      })().then((ok) => ({ ok }), (e) => ({ error: e.message ?? String(e) }));
    }, [quotePath, body])).catch(async (error) => {
      // No window: the site refused to build it. Say what it answered.
      const said = await page.evaluate(() => window.__built).catch(() => null);
      throw new Error(said?.error ? `${name}: the wallet was never asked: ${said.error}` : error.message);
    });
    const text = await win.locator('.body').innerText();
    await picture(win, `approve-${name}`);
    // With ada of the first account: both sign. Where the account can pay for itself, it signs alone.
    assert.match(text, new RegExp(`Signs with\\s+${borrows ? `${who.name} /0, ${who.name} /1` : `${who.name} /1(?!,)`}`), `${name}: who signs, in one window: ${text}`);
    assert.equal(await win.locator('.notice.bad').count(), 0, `${name}: nothing the wallet could not read`);
    await press(win, 'Sign');
    const built = await until(name, () => page.evaluate(() => window.__built), 60);
    assert.ok(built.ok, `${name}: ${built.error}`);
    await until(`${name}: ${built.ok.txHash} in the node's ledger`, () => nodeHasTx(built.ok.txHash));
    assert.equal(built.ok.summary.feeFrom, borrows ? who.stake : null, `${name}: whose ada pays`);
    return built.ok;
  }
  // She makes a token in that account, and burns some of it: the fee and the ada that goes with the token are Judy /0's.
  // (Once cardafin has read what she just sent: this is not "back to back" again.)
  await agrees(judy);
  const made = await builtAndSigned('mint-in-side-account', '/v1/assets/mint', { payFrom: side.rewardAddress, kind: 'token', name: `Side ${run}`, ticker: `S${ticker}`.slice(0, 5), quantity: '500', decimals: 0, description: 'Made in the account Judy was paid in', policy: { open: true } });
  const madeUnit = made.summary.unit;
  await until('the new token among what cardafin says Judy holds', async () => (await holdings())[madeUnit] === '500', 60);
  await agrees(judy);
  // Making the token left its ada in Judy /1 (what must lie with a token): burning some of it frees enough of that
  // for the fee, so this one the account pays itself, and signs alone.
  const burnt = await builtAndSigned('burn-in-side-account', '/v1/assets/burn', { unit: madeUnit, quantity: '200', payFrom: side.rewardAddress }, judy, false);
  step(`Judy made 500 of a token in Judy /1 (${made.txHash}; fee ₳${Number(made.summary.fee) / 1e6} and the ada that lies with the token from Judy /0, one window signed with both accounts) and burnt 200 of them (${burnt.txHash}; fee ₳${Number(burnt.summary.fee) / 1e6} out of Judy /1 itself, which by then held enough: "Signs with Judy /1")`);
  // A burn the account cannot pay for: the 15 Ivan sent back lie in Heidi /1 with one ada, and she made that token.
  // By now all of Heidi /0's ada lies in coins that hold her tokens too (the change of what she sent). Another
  // account used to lend only coins of ada and nothing else, and the site answered "not enough ada to send your
  // remaining tokens back to you" (seen here, 24 Dec 2026) until she was given a coin of plain ada. Now such a coin
  // is lent whole, and its tokens go straight back to Heidi /0. The node is asked what /0 holds, before and after.
  await as(heidi);
  await page.goto(`${base}/wallets`);
  await agrees(heidi);
  const heidiSide = (await sideRows())[0]?.rewardAddress;
  assert.ok(heidiSide, 'Heidi\'s account /1 is listed');
  const firstAccount = async () => [...new Set([heidi.address, ...((await api('/v1/accounts/tracked')).body.rows ?? []).filter((r) => r.accountIndex === 0 && r.kind !== 'stake' && /^addr_test1/.test(r.address)).map((r) => r.address)])];
  const coinsOf = (addresses) => Object.values(node(['query', 'utxo', ...addresses.flatMap((a) => ['--address', a])])).map((u) => ({ lovelace: BigInt(u.value.lovelace), tokens: Object.keys(u.value).filter((k) => k !== 'lovelace').length }));
  const heidiFirst = await firstAccount();
  const coinsBefore = coinsOf(heidiFirst);
  const plainBefore = coinsBefore.filter((c) => c.tokens === 0);
  const tokensBefore = nodeHoldings(heidiFirst);
  const heidiBurnt = await builtAndSigned('burn-with-first-account-ada', '/v1/assets/burn', { unit, quantity: '5', payFrom: heidiSide }, heidi, true);
  const tokensAfter = await until('Heidi /0 after the burn, in the node\'s ledger', () => { const now = nodeHoldings(heidiFirst); return now.lovelace !== tokensBefore.lovelace ? now : null; });
  for (const [u, q] of Object.entries(tokensBefore)) if (u !== 'lovelace') assert.equal(tokensAfter[u], q, `Heidi /0 still holds every one of its tokens (${u})`);
  step(`Heidi burnt 5 of the 15 ${ticker} that lie in Heidi /1 with one ada (${heidiBurnt.txHash}): the fee ₳${Number(heidiBurnt.summary.fee) / 1e6} came out of Heidi /0, in one window ("Signs with Heidi /0, Heidi /1"). Heidi /0 held ${coinsBefore.length} coin(s) before, ${plainBefore.length} of ada alone${plainBefore.length === 0 ? ': the ada came out of a coin that holds tokens too, and /0 holds every one of its tokens still' : ` (₳${plainBefore.map((c) => Number(c.lovelace) / 1e6).join(', ₳')}): so this run does not show a coin with tokens being lent`}`);
  const judyHas = await agrees(judy);
  assert.equal(judyHas[unit], '20', `Judy holds 20 ${ticker}`);
  assert.equal(judyHas[madeUnit], '300', 'Judy holds 300 of her own token');
  step(`cardafin and the node agree on Judy: ${JSON.stringify(judyHas)}`);

  // --- 8. a phrase that was used before: the wallet's next account is not new ---------------------------
  // Frank's wallet has one account in use, so /1 is its "next account". It is given ada before he signs up: as if
  // the phrase had been used in another wallet. Payments to a username are meant for an account nothing has used.
  // The wallet looks on (asking this node), shares /1 as his own and the first unused account after it as the
  // next; cardafin lists /1 with its money and has what @frank is paid land on a one-time address of that next
  // account; and the wallet signs for both in one window, with no "+ Account".
  const frank = { id: 'frank', name: 'Frank', email: `frank-${run}@example.com`, username: `frank_${run}`, wallet: walletOf('frank') };
  frank.stake = frank.wallet.accounts[0].stakeAddress;
  frank.address = frank.wallet.accounts[0].paymentAddress;
  const frankEntropy = await mnemonicToEntropy(TEST_WALLETS.find((t) => t.id === 'frank').mnemonic);
  const frankAccount = async (index) => {
    const account = await hdAccount(frankEntropy, index);
    const stakeHash = toHex((await account.stakeKey()).keyHash);
    const out = { index, ordinary: [], oneTime: [] };
    for (let i = 0; i < 20; i += 1) {
      for (const role of [ROLE.external, ROLE.internal]) out.ordinary.push(baseAddress(0, toHex((await account.key(role, i)).keyHash), stakeHash));
      out.oneTime.push(enterpriseAddress(0, toHex((await account.key(ROLE.external, i)).keyHash)));
    }
    return out;
  };
  const frankOld = await frankAccount(1);
  const oldHad = BigInt(nodeHoldings(frankOld.ordinary).lovelace);
  const faucetFrank = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: frankOld.ordinary[0], adaAmount: 30 }) });
  assert.ok(faucetFrank.ok, `the faucet: ${faucetFrank.status}`);
  await until('the faucet\'s coin in Frank /1', () => BigInt(nodeHoldings(frankOld.ordinary).lovelace) >= oldHad + 30_000_000n);
  // The wallet keeps what the network said of an address for half a minute; nothing was asked of Frank's yet.
  await signUp(frank);
  assert.equal((await walletState()).wallets.find((w) => w.id === 'frank').accounts.length, 1, 'Frank\'s wallet lists one account');
  const frankWallet = (await api('/v1/accounts/wallets')).body.wallets[0];
  const frankReceiving = (await api('/v1/accounts/receiving')).body;
  const paidInto = frankReceiving.inbox?.accountIndex;
  const frankListed = frankWallet.stakeAccounts.map((a) => ({ account: a.accountIndex, yours: a.yours, lovelace: String(a.lovelace) }));
  assert.ok(frankListed.some((a) => a.account === 1 && a.yours && BigInt(a.lovelace) >= 30_000_000n), `cardafin lists Frank /1 as his, with its ada: ${JSON.stringify(frankListed)}`);
  assert.ok(Number.isInteger(paidInto) && paidInto >= 2, `payments to @frank land in an account after the used one: ${JSON.stringify(frankReceiving.inbox)} (listed ${JSON.stringify(frankListed)}, offered ${JSON.stringify(frankWallet.available)})`);
  assert.equal(frankReceiving.receiveInto?.private, true, 'on one-time addresses');
  const frankNew = await frankAccount(paidInto);
  assert.equal(Object.keys(node(['query', 'utxo', ...[...frankNew.ordinary, ...frankNew.oneTime].flatMap((a) => ['--address', a])])).length, 0, `the node holds nothing in Frank /${paidInto}: it is unused`);
  step(`Frank signed up with a wallet whose next account /1 was used (₳${Number(BigInt(nodeHoldings(frankOld.ordinary).lovelace)) / 1e6} in it): cardafin lists ${JSON.stringify(frankListed)} and has payments to @${frank.username} land in /${paidInto}`);

  await as(heidi);
  await page.goto(`${base}/send`);
  await toPerson(frank);
  await page.locator('.sr-amount').fill('6');
  const toFrank = await reviewAndSign(heidi, async (win) => { assert.equal(await win.locator('#title').textContent(), 'Pay ₳6.00'); });
  const landedAt = await until('the ₳6.00 at a one-time address of Frank\'s unused account, in the node\'s ledger', () => frankNew.oneTime.find((a) => Object.values(node(['query', 'utxo', '--address', a])).some((u) => u.value.lovelace === 6_000_000)) ?? null, 60);
  step(`Heidi paid @${frank.username} ₳6.00 (${toFrank}): the node holds it at ${landedAt.slice(0, 24)}…, one-time address #${frankNew.oneTime.indexOf(landedAt)} of Frank /${paidInto}`);

  // He sends on more than /1 holds: the rest is what he was just paid, so both accounts give and both sign.
  await as(frank);
  await page.goto(`${base}/wallets`);
  await agrees(frank);
  const oldHolds = BigInt(nodeHoldings(frankOld.ordinary).lovelace);
  const sendOn = Number(oldHolds / 1_000_000n) + 3;
  await page.goto(`${base}/send`);
  await page.locator('#to').fill(heidi.address);
  await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
  await page.locator('.sr-amount').fill(String(sendOn));
  const onFromFrank = await reviewAndSign(frank, async (win, text) => {
    assert.equal(await win.locator('#title').textContent(), `Pay ₳${sendOn}.00`);
    await picture(win, 'approve-used-and-paid');
    step(`    the wallet's window: ${text.replace(/\s+/g, ' ').match(/Signs with(?: \S+ \/\d+(?: \([^)]*\))?,?)+/)?.[0]}`);
  }, `Frank /1 \\(used before\\), Frank /${paidInto} \\(where you were paid\\)`);
  assert.equal((await walletState()).wallets.find((w) => w.id === 'frank').accounts.length, 1, 'Frank\'s wallet still lists one account: nothing was added');
  assert.equal(Object.keys(node(['query', 'utxo', '--address', landedAt])).length, 0, 'what he was paid is spent');
  const frankHas = await agrees(frank);
  step(`Frank sent ₳${sendOn}.00 on out of the account used before and the one he was paid in ("Signs with Frank /1 (used before), Frank /${paidInto} (where you were paid)"), in one window, with no "+ Account"; the node has ${onFromFrank}; cardafin and the node agree on Frank: ${JSON.stringify(frankHas)}`);

  // --- at the end: what cardafin says each holds is what the node's ledger holds ------------------------
  const ivanHas = await agrees(ivan);
  ivan.addresses = await addressesOf(ivan);
  assert.ok(ivan.addresses.includes(given) || BigInt(ivanHas.lovelace) > 0n);
  assert.equal(ivanHas[unit], '35', `Ivan holds 35 ${ticker}`);
  const heidiHas = await agrees(heidi);
  assert.equal(heidiHas[unit], '940', `Heidi holds 940 ${ticker}`);
  step(`cardafin and the node agree: Heidi ${JSON.stringify(heidiHas)}; Ivan ${JSON.stringify(ivanHas)}`);

  // The wallet's own view, read from the node's indexer by the extension itself.
  const balance = await page.evaluate(async () => { const w = await window.cardano.cardafin.enable(); return { network: await w.getNetworkId(), utxos: (await w.getUtxos()).length, balance: await w.getBalance() }; });
  assert.equal(balance.network, 0);
  assert.ok(balance.utxos > 0, 'the extension reads Heidi\'s coins from the devnet');
  step(`the extension reads the devnet itself: ${balance.utxos} coins of Heidi's through CIP-30`);
} catch (error) {
  failed = true;
  process.stdout.write(`FAILED  ${error?.stack ?? error}\n`);
  if (shots) for (const [i, p] of context.pages().entries()) await p.screenshot({ path: path.join(shots, `failed-${i}.png`), fullPage: true }).catch(() => {});
  const log = server.log().split('\n').filter((l) => /"level":"(warn|error)"/.test(l)).slice(-8).join('\n');
  if (log) process.stdout.write(`the server's last warnings:\n${log}\n`);
} finally {
  await browser.close();
  await server.stop();
}
if (problems.length) process.stdout.write(`PROBLEMS\n${[...new Set(problems)].join('\n')}\n`);
if (failed || problems.length) process.exit(1);
process.stdout.write('all good\n');
