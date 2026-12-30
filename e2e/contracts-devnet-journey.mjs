#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Contracts through the product, on a real ledger: the website (`npm run
// serve`) reading the local devnet (`npm run devnet -- up`), the Cardafin Web
// Wallet extension in one headless browser set to "Local", and three people
// (public test wallets): Heidi, Ivan, Judy and Frank.
//
//   1. the wallet is given its password (a new install asks for one before
//      any wallet exists) and the test wallets; each person signs up on the
//      site and is given test ada by the devnet's faucet; Heidi makes a token;
//   2. a whole Sell: Heidi puts one token up for ₳25 on the Contracts page,
//      Ivan buys it. Every step is approved in the extension's own window;
//   3. a whole Auction: Ivan puts the token up, Heidi bids, Judy bids more
//      (Heidi has her bid back in that same transaction), and after the end it
//      is paid out: the token to Judy, her bid to Ivan;
//   4. Frank, who has little ada, is paid one token by username (on a new
//      devnet it lies in his next account, with about one ada): he sells it
//      with "Sell for a price" from there, in one window signed with both
//      his accounts. What a contract pays out is money like any other: the
//      price he is paid is what his bid in the auction is made of, and the
//      bid he has back is spent in an ordinary payment.
//
// What is looked at on the way: what the extension's window says of a
// contract transaction (what leaves the wallet, the fee, the collateral), and
// that the page says plainly that it is waiting for the network after each
// step and moves on by itself, with nobody reloading it. After every step the
// node itself is asked (the devnet's own cardano-cli).
//
//   node --experimental-strip-types e2e/contracts-devnet-journey.mjs [--base http://localhost:8840] [--shots <folder for pictures>]
//
// Not part of `npm run test:e2e`: it needs the devnet and
// Playwright. Without --base it starts a server of its own.
// The browser, the wallet's popup and its password are e2e/people.mjs's (as in
// the other journeys); the wallet's first screens are extension/e2e/driver.mjs's.

import { connectChoices } from '../extension/e2e/driver.mjs';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';

import { tryUnlock } from '../extension/e2e/driver.mjs';
import { ADMIN_URL, STORE_URL, nodeQuery, startCardafin } from '../scripts/devnet.mjs';
import { WALLET_PASSWORD, pacer, startPerson } from './people.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const shots = arg('shots', '');
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const step = (text) => process.stdout.write(`ok  ${text}\n`);
const run = Date.now().toString(36).slice(-5);
const ADA = 1_000_000n;

// cardano-cli against the devnet's own node (the native devnet's, or the container's): scripts/devnet.mjs.
const node = nodeQuery;
/** What the node's ledger holds at these addresses: { lovelace, <unit>: … } as whole numbers. */
function nodeHoldsAt(addresses) {
  const total = { lovelace: 0n };
  for (const u of Object.values(node(['query', 'utxo', ...addresses.flatMap((a) => ['--address', a])]))) {
    for (const [policy, v] of Object.entries(u.value)) {
      if (policy === 'lovelace') total.lovelace += BigInt(v);
      else for (const [name, q] of Object.entries(v)) total[policy + name] = (total[policy + name] ?? 0n) + BigInt(q);
    }
  }
  return total;
}
const nodeHasTx = (hash) => Object.keys(node(['query', 'utxo', '--tx-in', `${hash}#0`, '--tx-in', `${hash}#1`])).length > 0;
async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i++) {
    const got = await check();
    if (got) return got;
    await sleep(500);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}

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
const browser = await startPerson(base, { name: 'contracts-journey' }).catch(async (error) => { await server.stop(); throw error; });
const { context, popup, page } = browser;
const problems = [];
const seen = { windows: [], waits: [] };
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

  /**
   * Run `action`; return the extension's approval window it opens, once it has drawn the request. As
   * e2e/people.mjs's `approval` (the window in front, the password first if the wallet locked itself
   * meanwhile, the yes button live), with a devnet's patience: a quote may be asked for several times
   * before the wallet is.
   */
  // Four people share this one wallet: together they ask it faster than it lets one site ask (ten times a minute).
  const pace = pacer();
  async function approval(action) {
    await pace();
    const [win] = await Promise.all([
      context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html'), timeout: 60_000 }).catch(async (error) => {
        // No window: say what the page's own request answered, if it was one of the journey's (sendTo).
        const said = await page.evaluate(() => window.__sent).catch(() => null);
        throw new Error(said?.error ? `the wallet was never asked: ${said.error}` : error.message);
      }),
      action(),
    ]);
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

  // The wallet: its password first, then the ten test wallets, on Local. A new install asks for a password before any
  // wallet exists, and then makes a wallet (people.mjs's createWallet, over extension/e2e/driver.mjs's firstRun). That
  // first wallet is not used here: the people are the test wallets.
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
  await popup.check('input[name="network"][value="local"]');
  await popup.locator('#local').waitFor();
  assert.equal(await popup.locator('#local').inputValue(), STORE_URL);
  assert.equal(await popup.locator('#network').inputValue(), 'local');
  // The journey is longer than the quarter of an hour after which the wallet locks by itself: it stays open until the browser closes.
  await ui('setSettings', { autoLockMinutes: 0, lockOnSystemLock: false }).catch((error) => process.stdout.write(`note  the wallet's auto-lock was left as it is: ${error.message}\n`));
  step(`the wallet has its password and the ten test wallets, and is on Local, reading ${STORE_URL}`);

  const state = await ui('state');
  const person = (id, name) => {
    const wallet = state.wallets.find((w) => w.id === id);
    return { id, name, email: `${id}-c${run}@example.com`, username: `${id}_c${run}`, stake: wallet.accounts[0].stakeAddress, address: wallet.accounts[0].paymentAddress };
  };
  const heidi = person('heidi', 'Heidi');
  const ivan = person('ivan', 'Ivan');
  const judy = person('judy', 'Judy');

  // Test ada from the faucet: a large coin each, and a small one of plain ada that can stand as collateral.
  const frank = person('frank', 'Frank');
  const topUp = async (who, adaAmount) => {
    const faucet = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address: who.address, adaAmount }) });
    assert.ok(faucet.ok, `the faucet: ${faucet.status}`);
  };
  for (const who of [heidi, ivan, judy]) {
    who.had = nodeHoldsAt([who.address]).lovelace;
    for (const adaAmount of [300, 20]) await topUp(who, adaAmount);
  }
  for (const who of [heidi, ivan, judy]) await until(`the faucet's coins for ${who.name} in the node's ledger`, () => nodeHoldsAt([who.address]).lovelace >= who.had + 320n * ADA);
  step('Heidi, Ivan and Judy each have ₳320 more of test ada from the faucet');

  /** Make `who` the wallet in use, as a person does in the popup: the wallet in the bar's list, and its first account under "Accounts". */
  async function use(who) {
    await popup.bringToFront();
    await popup.goto(popupUrl);
    await popup.locator('main[data-screen="home"], main[data-screen="locked"]').first().waitFor();
    if (await popup.locator('main[data-screen="locked"]').count()) await tryUnlock(popup, WALLET_PASSWORD);
    await popup.selectOption('#wallet-pick', who.id);
    await popup.waitForFunction((id) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === id), who.id);
    const inUse = (await ui('state')).wallets.find((w) => w.id === who.id).activeAccount;
    // The accounts are listed only for a wallet that has several; one that has a single account is on it.
    if (inUse !== 0) await popup.locator('#accounts .acct').first().getByRole('button', { name: 'Use' }).click();
    await popup.waitForFunction((id) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.wallets.find((w) => w.id === id)?.activeAccount === 0), who.id);
  }

  page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  // What a contract's page says while a step is on its way ("Waiting for the network…", the element marked
  // data-waiting): noted by the page itself the moment it is drawn, and the moment it goes. It may be there for
  // less than a second, which is less than a look from outside takes.
  await page.addInitScript(() => {
    // Kept for the tab, not for the document: a page that goes to another address after a step keeps its list.
    let waits = [];
    try { waits = JSON.parse(sessionStorage.getItem('journey-waits') ?? '[]'); } catch { /* a page with no storage: the list is the document's */ }
    window.__waits = waits;
    const keep = () => { try { sessionStorage.setItem('journey-waits', JSON.stringify(waits.slice(-40))); } catch { /* as above */ } };
    const look = () => {
      const el = document.querySelector('[data-waiting]');
      const last = waits.at(-1);
      if (el && (!last || last.gone || last.txHash !== el.getAttribute('data-waiting'))) {
        if (last && !last.gone) last.gone = Date.now();
        waits.push({ txHash: el.getAttribute('data-waiting'), said: (el.innerText ?? '').replace(/\s+/g, ' ').trim(), status: (document.querySelector('.ct-head .status')?.innerText ?? '').trim(), offered: document.querySelectorAll('.ct-act button:not([disabled])').length, at: Date.now(), gone: null });
        keep();
      } else if (!el && last && !last.gone && document.readyState === 'complete' && document.querySelector('.ct-head, .ct-form, .view')) {
        last.gone = Date.now();
        keep();
      }
    };
    const start = () => { new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true }); look(); };
    if (document.documentElement) start(); else document.addEventListener('readystatechange', start, { once: true });
  });
  const waitsSeen = () => page.evaluate(() => window.__waits ?? []).catch(() => []);
  // What the server answered when a contract step was refused, in full: the node's own words are in it.
  page.on('response', async (r) => {
    if (r.status() >= 400 && /\/v1\/contracts\/(open|act|submit)$/.test(new URL(r.url()).pathname)) problems.push(`${new URL(r.url()).pathname} answered ${r.status()}: ${(await r.text().catch(() => '')).slice(0, 900)}`);
  });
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

  /**
   * What the node's ledger holds for a person, at every address cardafin tracks for them (change and what they are
   * paid may lie at other addresses of the account than its first). The list is read while they are signed in.
   */
  async function nodeHolds(who) {
    if (current === who) {
      const rows = (await api('/v1/accounts/tracked')).body?.rows ?? [];
      who.addresses = [...new Set([who.address, ...(who.addresses ?? []), ...rows.filter((r) => r.kind !== 'stake' && /^addr_test1/.test(r.address)).map((r) => r.address)])];
    }
    return nodeHoldsAt(who.addresses ?? [who.address]);
  }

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
    // The wallet no longer ticks "Also let it see every account" by itself. The journey needs it: with the account keys
    // cardafin lists every account of the wallet as the person's own (a token paid by username lies in the next one).
    await connectChoices(connect, { everyAccount: true });
    const sign = await approval(() => connect.locator('#approve').click());
    assert.equal(await sign.locator('#title').textContent(), `Link this wallet to ${site}`);
    await press(sign, 'Sign');
    await page.getByRole('heading', { name: 'One last thing' }).waitFor({ timeout: 30_000 });
    await page.locator('#username').fill(who.username);
    await page.getByText(`@${who.username} is free.`).waitFor();
    await page.getByRole('button', { name: 'Take this username' }).click();
    await page.waitForURL(`${base}/`);
    step(`${who.name} signed up as @${who.username}`);
  }
  for (const who of [heidi, ivan, judy, frank]) await signUp(who);

  // Frank has ₳14 in all and no more (whatever he holds on this devnet from an earlier run, made up to that), so
  // that what a contract pays him has to be what he pays with next.
  const FRANK_HAS = 14n;
  const frankHad = (await nodeHolds(frank)).lovelace;
  if (frankHad < FRANK_HAS * ADA) {
    const missing = Number(FRANK_HAS * ADA - frankHad) / 1e6;
    // Two coins where there is room for two: the smaller can stand as collateral.
    for (const adaAmount of missing > 12 ? [missing - 5, 5] : [Math.max(2, missing)]) await topUp(frank, adaAmount);
    await until('the faucet\'s coins for Frank in the node\'s ledger', async () => (await nodeHolds(frank)).lovelace >= FRANK_HAS * ADA);
  }
  step(`Frank has ₳${Number((await nodeHolds(frank)).lovelace) / 1e6} in all (he had ₳${Number(frankHad) / 1e6} on this devnet before)`);

  // --- Heidi makes a token: the site builds it, the extension signs it ---------------------------------
  await as(heidi);
  await page.goto(`${base}/wallets`);
  const mintWin = await approval(() => page.evaluate(async ([payFrom, name]) => {
    const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw new Error(j.error?.message ?? r.status); return j; };
    const asked = async (u, x) => { for (let i = 0; ; i++) { try { return await post(u, x); } catch (e) { if (!/still on its way/.test(e.message) || i >= 20) throw e; await new Promise((resolve) => setTimeout(resolve, 2000)); } } };
    window.__mint = (async () => {
      const quote = await asked('/v1/assets/mint', { payFrom, kind: 'token', name, ticker: 'ATLAS', quantity: '3', decimals: 0, description: 'Made for the contracts journey', policy: { open: true } });
      const wallet = await window.cardano.cardafin.enable();
      const witnessSetHex = await wallet.signTx(quote.txHex, true);
      return { ...(await post('/v1/assets/submit', { id: quote.id, witnessSetHex })), unit: quote.summary.unit };
    })().then((ok) => ({ ok }), (e) => ({ error: e.message ?? String(e) }));
  }, [heidi.stake, `Sea atlas ${run}`]));
  await press(mintWin, 'Sign');
  const minted = await until('the mint', () => page.evaluate(() => window.__mint), 60);
  assert.ok(minted.ok, `the mint: ${minted.error}`);
  const unit = minted.ok.unit;
  await until('the token in the node\'s ledger', async () => (await nodeHolds(heidi))[unit] === 3n);
  step(`Heidi made 3 of a token (${unit.slice(0, 12)}…); the node has it`);

  /** The coins of a person that carry an inline datum (what a contract paid out to them), as the node lists them: "hash#index". */
  async function datumCoins(who) {
    await nodeHolds(who);
    return Object.entries(node(['query', 'utxo', ...who.addresses.flatMap((a) => ['--address', a])])).filter(([, u]) => u.inlineDatum != null || u.inlineDatumRaw != null).map(([ref]) => ref);
  }
  const unspent = (ref) => Object.keys(node(['query', 'utxo', '--tx-in', ref])).length > 0;

  /**
   * An ordinary payment to a person, out of whichever of the payer's accounts hold it (as /send chooses them), signed
   * in the extension's one window. Returns the transaction's hash.
   */
  async function sendTo(who, to, amounts, expects = {}) {
    await as(who);
    await page.goto(`${base}/wallets`);
    await page.locator('.rail').waitFor();
    // What cardafin says a person holds is a block or two behind the node (it waits for confirmations): the quote is
    // asked again for a while when it answers that there is not enough.
    const payFrom = [...new Set(((await api('/v1/accounts/tracked')).body?.rows ?? []).filter((r) => r.kind === 'stake' && r.yours).map((r) => r.rewardAddress))];
    const win = await approval(() => page.evaluate(([username, a, payFrom]) => {
      const post = async (u, b) => { const r = await fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }); const j = await r.json(); if (!r.ok) throw Object.assign(new Error(j.error?.message ?? r.status), { code: j.error?.code }); return j; };
      window.__sent = (async () => {
        let quote;
        for (let i = 0; ; i++) {
          try {
            quote = await post('/v1/accounts/send/quote', { to: { username }, amounts: a, payFrom });
            break;
          } catch (e) {
            // …or, a moment after the mint, that the last payment is still on its way: a person tries again, as it says.
            if ((e.code !== 'INSUFFICIENT_FUNDS' && !/still on its way/.test(e.message)) || i >= 20) throw e;
            await new Promise((resolve) => setTimeout(resolve, 2000));
          }
        }
        const wallet = await window.cardano.cardafin.enable();
        const witnessSetHex = await wallet.signTx(quote.txHex, true);
        return post('/v1/accounts/send/submit', { id: quote.id, witnessSetHex });
      })().then((ok) => ({ ok }), (e) => ({ error: e.message ?? String(e) }));
    }, [to.username, amounts, payFrom]));
    const text = await win.locator('.body').innerText();
    for (const [what, pattern] of Object.entries(expects)) if (!pattern.test(text)) problems.push(`the extension's window for the payment to @${to.username} does not show ${what}. It said: ${text.replace(/\s+/g, ' ').slice(0, 400)}`);
    await press(win, 'Sign');
    const sent = await until('the payment', () => page.evaluate(() => window.__sent), 60);
    assert.ok(sent.ok, `the payment to @${to.username}: ${sent.error}`);
    await until(`${sent.ok.txHash} in the node's ledger`, () => nodeHasTx(sent.ok.txHash));
    return sent.ok.txHash;
  }

  // One of the three goes to Frank by username. On a devnet where his wallet is new it lands in his next account
  // (/1), with about one ada beside it; where that account was used before, in the one his wallet is on.
  const toFrank = await sendTo(heidi, frank, { [unit]: '1' });
  await as(frank);
  await page.goto(`${base}/wallets`);
  const lies = await until('Frank\'s token, at an address cardafin tracks for him', async () => {
    const rows = ((await api('/v1/accounts/tracked')).body?.rows ?? []).filter((r) => r.kind !== 'stake' && /^addr_test1/.test(r.address));
    // The account payments to his name land in: /1 where his wallet is new; the first account after it that nothing
    // has used, on a devnet this has run on before (the wallet looks past the used ones). Looked for from the last.
    for (const index of [...new Set(rows.map((r) => r.accountIndex).filter((i) => Number.isInteger(i)))].sort((a, b) => b - a)) {
      const mine = rows.filter((r) => r.accountIndex === index);
      if (mine.length === 0) continue;
      const held = nodeHoldsAt(mine.map((r) => r.address));
      if ((held[unit] ?? 0n) === 1n) return { accountIndex: index, rewardAddress: mine[0].rewardAddress, lovelace: held.lovelace };
    }
    return null;
  }, 60);
  const sideAccount = lies.accountIndex !== 0;
  const side = `Frank /${lies.accountIndex}`;
  step(`Heidi sent @${frank.username} one token (${toFrank}): it lies in ${side}, which holds ₳${Number(lies.lovelace) / 1e6}${lies.accountIndex > 1 ? ' (his accounts before it were used on this devnet already, so the wallet gave cardafin the first one that was not)' : sideAccount ? '' : ' (nothing is paid into another account of his here)'}`);

  // --- what every contract step has in common -------------------------------------------------------

  /**
   * `action` makes the page ask the wallet. The extension's window is read
   * and pictured, signed; then the page must say it is waiting, and stop
   * saying so by itself. Returns what the window said.
   */
  async function signInWindow(who, name, action, expects) {
    let title;
    let text;
    let wait;
    let sent = null;
    for (let attempt = 1; ; attempt++) {
      const since = Date.now();
      const shown = (await page.locator('.ct-body').innerText().catch(() => '')).replace(/\s+/g, ' ');
      // What the server answers when the signed step is handed in: the transaction it sent.
      const handedIn = page.waitForResponse((r) => new URL(r.url()).pathname === '/v1/contracts/submit' && r.request().method() === 'POST', { timeout: 120_000 }).then(async (r) => (r.ok() ? (await r.json()).txHash : null)).catch(() => null);
      const win = await approval(action);
      title = await win.locator('#title').textContent();
      text = await win.locator('.body').innerText();
      if (attempt === 1) {
        seen.windows.push({ step: name, title, text });
        await picture(win, `approve-${name}`);
        // Who asks: the window's first line, "Request from <site>".
        assert.equal(await win.locator('#origin').textContent(), site, `${name}: the window says who asks`);
        // (The account the wallet is on, /0, where its ada pays. On a devnet this has run on before, Frank's ada may
        // lie in an account he was paid in then: the window names whichever accounts sign.)
        assert.match(text, new RegExp(`Signs with\\s+${who.name} /${who === frank ? '\\d+' : '0'}`), `${name}: the window says which wallet signs: ${text}`);
        assert.match(text, /Network fee\s+₳0\.\d{2,6}/, `${name}: the window shows the fee`);
        for (const [what, pattern] of Object.entries(expects ?? {})) {
          if (!pattern.test(`${title}\n${text}`)) problems.push(`the extension's window for "${name}" does not show ${what}. It said: ${title} / ${text.replace(/\s+/g, ' ').slice(0, 400)}`);
        }
        if (await win.locator('.notice.bad').count()) problems.push(`the extension's window for "${name}" has a red note: ${await win.locator('.notice.bad').first().innerText()}`);
      }
      await press(win, 'Sign');
      // Either the page goes on to the contract and waits, or it says what went wrong where the person is. (The wait
      // may be over within a second: what the page said while it waited is kept by the page's own watcher, above.)
      const wrong = page.locator('.ct-form p.neg:not(:empty), .toast.bad');
      let handed = false;
      void handedIn.then((hash) => { sent = hash; handed = true; });
      wait = await until(`${name}: the page waiting for the network, or saying why not`, async () => {
        const mine = (await waitsSeen()).filter((w) => w.at >= since).at(-1);
        if (mine) return mine;
        if (await wrong.first().isVisible().catch(() => false)) return 'wrong';
        // Sent, in the node's ledger, and the page shows the contract with nothing on its way: it never had to wait.
        // (And the page is no longer what it was before the step: it has drawn what came of it.)
        if (handed && sent && nodeHasTx(sent) && (await page.locator('.ct-head .status').innerText().catch(() => '')).trim().match(/^(Open|Over)$/) && !(await page.locator('.modal form.ct-form, form.ct-form.sheet, [data-waiting]').count())
          && (await page.locator('.ct-body').innerText().catch(() => shown)).replace(/\s+/g, ' ') !== shown) return 'at once';
        return null;
      }, 60).catch(() => 'wrong');
      if (wait !== 'wrong') break;
      const said = (await wrong.first().innerText().catch(() => 'nothing')).replace(/\s+/g, ' ');
      problems.push(`"${name}", try ${attempt}: signed in the extension's window, and the page then said: ${said}`);
      await picture(page, `page-refused-${name}-${attempt}`, true);
      if (attempt >= 3) throw new Error(`${name}: not sent after ${attempt} tries; the page said: ${said}`);
      // The wallet keeps what it knows of an account's addresses for half a minute: a coin that came since, at an
      // address it had not seen, is one it cannot sign for until then. A person would try again a little later.
      await sleep(/did not sign for every key/.test(said) ? 35_000 : 4000);
    }
    if (wait === 'at once') {
      // The step was in a block before the page had drawn anything else: it shows what came of it, and waited for nothing.
      seen.waits.push({ step: name, said: null, status: (await page.locator('.ct-head .status').innerText()).trim(), offeredWhileWaiting: null, seconds: 0, txHash: sent });
      await picture(page, `page-after-${name}`, true);
      return { title, text, txHash: sent, took: 0 };
    }
    // Sent. The page is on the contract and says it waits; nobody reloads it.
    await picture(page, `page-waiting-${name}`, true);
    const over = await until(`${name}: the page no longer waiting`, async () => { const w = (await waitsSeen()).find((x) => x.at === wait.at); return w?.gone ? w : null; }, 90);
    const { said, status, offered, txHash } = over;
    const took = Math.round((over.gone - over.at) / 100) / 10;
    seen.waits.push({ step: name, said, status, offeredWhileWaiting: offered, seconds: took, txHash });
    assert.match(said, /Waiting for the network/, `${name}: the page says it is waiting`);
    assert.equal(status, 'On its way', `${name}: the contract's status while waiting`);
    assert.equal(offered, 0, `${name}: nothing is offered while it waits`);
    assert.ok(nodeHasTx(txHash), `${name}: the node has ${txHash}`);
    await picture(page, `page-after-${name}`, true);
    return { title, text, txHash, took };
  }

  /**
   * Open the form of a kind (the button at the top of its page: "Sell something", "Start an auction") and fill it.
   * `fields`: [selector, value] pairs; a select is chosen, an input filled. The form itself finds the account that
   * holds the token ("From …"); `account` is only where the journey looks for it first.
   */
  async function make(who, kindId, button, fields, account = who.stake) {
    await as(who);
    await page.goto(`${base}/contracts?c=${kindId}`);
    // What cardafin says the wallet holds is a block or two behind the node (it waits for confirmations).
    await until(`the token among what cardafin says ${who.name} holds`, async () => BigInt((await api(`/v1/contracts/holds?wallet=${account}`)).body?.holds?.[unit] ?? 0) > 0n, 60);
    await page.locator('.top-actions button.btn.primary', { hasText: button }).click();
    const form = page.locator('form.ct-form.box');
    await form.locator('#ct-f-thing').waitFor({ timeout: 30_000 });
    for (const [selector, value] of fields) {
      const el = form.locator(selector);
      if ((await el.evaluate((e) => e.tagName)) === 'SELECT') await el.selectOption(value);
      else await el.fill(value);
    }
    return form;
  }
  const contractId = () => new URL(page.url()).searchParams.get('id');
  const statusNow = async () => (await page.locator('.ct-head .status').innerText()).trim();

  // --- 2. a whole Sell -----------------------------------------------------------------------------
  let form = await make(heidi, 'sell', 'Sell', [['#ct-f-thing', unit], ['#ct-f-price', '25'], ['#ct-f-lasts', '30'], ['.field:has(#ct-f-lasts) select', '60000']]);
  await picture(page, 'sell-form');
  const heidiBefore = await nodeHolds(heidi);
  const opened = await signInWindow(heidi, 'sell-open', () => form.locator('button[type=submit]').click(), { 'the token that goes into the contract': /Sea atlas|ATLAS/, 'that it goes to a contract': /contract|script/i });
  const sellId = contractId();
  assert.ok(sellId, 'the page is on the contract that was made');
  assert.equal(await statusNow(), 'Open');
  // The one she keeps came back at a new change address, which cardafin lists a block or two later.
  await until('one token left with Heidi, in the node\'s ledger', async () => (await nodeHolds(heidi))[unit] === 1n, 30);
  step(`Sell: Heidi put one token up for ₳25 on the Contracts page (${opened.txHash}); the page waited ${opened.took} s and moved on by itself`);

  await as(ivan);
  await page.goto(`${base}/contracts?id=${sellId}`);
  await page.locator('button[data-action="buy"]').waitFor({ timeout: 30_000 });
  await picture(page, 'sell-as-buyer', true);
  const bought = await signInWindow(ivan, 'sell-buy', () => page.locator('button[data-action="buy"]').click(), { 'the ₳25 that is paid': /₳25\.00/, 'the collateral': /collateral/i, 'the token that comes back': /Sea atlas|ATLAS/ });
  assert.equal(await statusNow(), 'Over');
  await until('the token with Ivan, in the node\'s ledger', async () => (await nodeHolds(ivan))[unit] === 1n, 30);
  // Heidi put about ₳2.8 beside the token and paid a fee; the price came in.
  assert.ok((await nodeHolds(heidi)).lovelace - heidiBefore.lovelace >= 25n * ADA - 4n * ADA, 'Heidi has the price');
  // What happened, in plain words, for each of the two: read from the chain, not from what the page remembers.
  const outcomeOf = async () => (await page.locator('p.ct-outcome').first().innerText({ timeout: 30_000 })).replace(/\s+/g, ' ').trim();
  await page.goto(`${base}/contracts?id=${sellId}`);
  const ivanReads = await outcomeOf();
  assert.match(ivanReads, /^You bought .+ for ₳25(\.00)?\.$/, `the buyer's outcome: ${ivanReads}`);
  await picture(page, 'sell-over-as-buyer', true);
  await as(heidi);
  await page.goto(`${base}/contracts?id=${sellId}`);
  const heidiReads = await outcomeOf();
  assert.match(heidiReads, new RegExp(`@${ivan.username} bought .+ for ₳25`), `the seller's outcome: ${heidiReads}`);
  step(`Sell: Ivan bought it (${bought.txHash}); the node says the token is Ivan's and the price is Heidi's. The page reads, to Ivan: "${ivanReads}"; to Heidi: "${heidiReads}"`);

  // --- 4a. Frank sells the token he was paid, out of the account it lies in -----------------------------
  form = await make(frank, 'sell', 'Sell', [['#ct-f-thing', unit], ['#ct-f-price', '25'], ['#ct-f-lasts', '30'], ['.field:has(#ct-f-lasts) select', '60000']], lies.rewardAddress);
  await picture(page, 'frank-sell-form');
  const frankOpened = await signInWindow(frank, 'frank-sell-open', () => form.locator('button[type=submit]').click(), {
    'the token that goes into the contract': /Sea atlas|ATLAS/,
    ...(sideAccount ? { 'that both his accounts sign (the token\'s, and the one whose ada pays)': new RegExp(`Signs with\\s+(?:Frank /\\d+(?: \\([^)]*\\))?, )+${side}`) } : {}),
  });
  const frankSellId = contractId();
  await as(heidi);
  await page.goto(`${base}/contracts?id=${frankSellId}`);
  await page.locator('button[data-action="buy"]').waitFor({ timeout: 30_000 });
  const frankBought = await signInWindow(heidi, 'frank-sell-buy', () => page.locator('button[data-action="buy"]').click(), { 'the ₳25 that is paid': /₳25\.00/, 'what it costs her in all ("You pay", less than the price: the ada that lay with the token comes to her)': /You pay\s+₳2[0-4]\.\d\d/, 'the token she gets': /You get\s+1 (ATLAS|Sea atlas)/ });
  await until('Frank\'s token with Heidi, in the node\'s ledger', async () => (await nodeHolds(heidi))[unit] === 2n, 30);
  await as(frank);
  await page.goto(`${base}/contracts?id=${frankSellId}`);
  const frankReads = await outcomeOf();
  step(`Sell${sideAccount ? ' from the account a token was paid into' : ''}: Frank put it up for ₳25${sideAccount ? ` out of ${side} with ada of another account of his, in one window ("${frankOpened.text.replace(/\s+/g, ' ').match(/Signs with(?: \S+ \/\d+(?: \([^)]*\))?,?)+/)?.[0] ?? ''}")` : ''} (${frankOpened.txHash}); Heidi bought it (${frankBought.txHash}). The page reads, to Frank: "${frankReads}"`);
  // The price lies with Frank as a coin with a datum on it (the contract's receipt).
  const priceCoins = await datumCoins(frank);
  if (priceCoins.length === 0) problems.push('after his Sell, the node lists no coin with an inline datum at Frank\'s addresses: the price was not paid the way the journey expects');

  // --- 3. a whole Auction ----------------------------------------------------------------------------
  form = await make(ivan, 'auction', 'auction', [['#ct-f-thing', unit], ['#ct-f-start', '30'], ['#ct-f-raise', '5'], ['#ct-f-lasts', '4'], ['.field:has(#ct-f-lasts) select', '60000']]);
  await picture(page, 'auction-form');
  const auctionOpenedAt = Date.now();
  const put = await signInWindow(ivan, 'auction-open', () => form.locator('button[type=submit]').click(), { 'the token that goes into the contract': /Sea atlas|ATLAS/ });
  const auctionId = contractId();
  await until('the token gone from Ivan, in the node\'s ledger', async () => ((await nodeHolds(ivan))[unit] ?? 0n) === 0n, 30);
  step(`Auction: Ivan put the token up, from ₳30, for four minutes (${put.txHash})`);

  async function bid(who, amount, name, expects) {
    await as(who);
    await page.goto(`${base}/contracts?id=${auctionId}`);
    await page.locator('button[data-action="bid"]').waitFor({ timeout: 30_000 });
    await page.locator('button[data-action="bid"]').click();
    const bidForm = page.locator('.modal form.ct-form');
    await bidForm.locator('#ct-f-amount').fill(String(amount));
    if (name === 'auction-bid') await picture(page, 'auction-bid-form');
    return signInWindow(who, name, () => bidForm.locator('button[type=submit]').click(), expects);
  }
  // Frank's plain ada is far under ₳30: the bid cannot be made without the coin the Sell paid him.
  const frankPlain = (await nodeHolds(frank)).lovelace - priceCoins.reduce((sum, ref) => sum + BigInt(node(['query', 'utxo', '--tx-in', ref])[ref]?.value?.lovelace ?? 0), 0n);
  const first = await bid(frank, 30, 'auction-bid', { 'the ₳30 that goes into the contract': /₳30\.00|₳3\d\.\d\d/, 'the collateral': /collateral/i, 'what he pays as "You pay ₳30.xx" (the bid and the fee)': /You pay\s+₳30\.\d\d/ });
  const priceSpent = priceCoins.filter((ref) => !unspent(ref));
  if (frankPlain >= 30n * ADA) problems.push(`Frank had ₳${Number(frankPlain) / 1e6} of plain ada before his bid: it did not have to be made of the Sell's price`);
  else if (priceSpent.length === 0) problems.push('Frank\'s bid went through, but the coin the Sell paid him is still unspent: the bid was not made of it');
  step(`Auction: Frank bid ₳30 (${first.txHash}); he had ₳${Number(frankPlain) / 1e6} of plain ada, and the bid spent the coin the Sell paid him (${priceSpent.join(', ') || 'NOT SPENT'}), datum and all`);
  const frankAfterBid = (await nodeHolds(frank)).lovelace;
  const second = await bid(judy, 40, 'auction-outbid', { 'the collateral': /collateral/i, 'what she pays as "You pay ₳40.xx" (her bid and the fee, not the contract\'s whole coin)': /You pay\s+₳40\.\d\d/ });
  await until('Frank\'s bid back with him, in the node\'s ledger', async () => (await nodeHolds(frank)).lovelace - frankAfterBid === 30n * ADA, 30);
  await picture(page, 'auction-after-outbid', true);
  step(`Auction: Judy bid ₳40 (${second.txHash}); in that same transaction Frank had his ₳30 back (the node's ledger says so)`);

  // --- 4b. the bid Frank has back is a coin with a datum too, and is spent in an ordinary payment --------
  const backCoins = (await datumCoins(frank)).filter((ref) => ref.startsWith(second.txHash));
  if (backCoins.length === 0) problems.push('Frank\'s bid came back, but not as a coin with an inline datum: the journey expected the contract\'s receipt on it');
  // All he can send but ₳3: no payment of that size can be made without the coin that came back. (What he can
  // send: on a devnet this has run on before he holds about one ada in each account he was paid a token in then,
  // which is too little to be sent from an account by itself. That is left out; it stays where it is.)
  const frankAll = (await nodeHolds(frank)).lovelace;
  const perAccount = new Map();
  for (const r of ((await api('/v1/accounts/tracked')).body?.rows ?? []).filter((x) => x.kind !== 'stake' && /^addr_test1/.test(x.address))) perAccount.set(r.accountIndex, [...(perAccount.get(r.accountIndex) ?? []), r.address]);
  let tooLittle = 0n;
  for (const addresses of perAccount.values()) { const held = nodeHoldsAt(addresses).lovelace; if (held < 2n * ADA) tooLittle += held; }
  const pays = (frankAll - tooLittle) / ADA - 3n;
  const ordinary = await sendTo(frank, ivan, { lovelace: String(pays * ADA) }, { 'what he pays': new RegExp(`You pay\\s+₳${pays}\\.\\d\\d`) });
  const backSpent = backCoins.filter((ref) => !unspent(ref));
  if (backCoins.length > 0 && backSpent.length === 0) problems.push(`Frank paid ₳${pays} of the ₳${Number(frankAll) / 1e6} he held, and the coin he had back from the auction is still unspent`);
  step(`Frank paid @${ivan.username} ₳${pays} of the ₳${Number(frankAll) / 1e6} he held, in an ordinary payment (${ordinary}): it spent the coin he had back from the auction (${backSpent.join(', ') || 'NOT SPENT'}), datum and all`);
  await as(judy);
  await page.goto(`${base}/contracts?id=${auctionId}`);
  await page.locator('.ct-one').waitFor();

  // The end. Nothing can be paid out before it, and the page says so.
  assert.equal(await page.locator('button[data-action="pay-out"]').count(), 0, 'paying out is not offered before the end');
  const whyNot = ((await page.locator('#main').innerText()).match(/Your bid of [^\n]+/)?.[0] ?? 'nothing about it').replace(/\s+/g, ' ');
  const left = auctionOpenedAt + 4 * 60_000 + 8000 - Date.now();
  step(`Auction: before the end paying out is not offered, and the page says: "${whyNot}"; waiting ${Math.max(0, Math.round(left / 1000))} s for the end`);
  if (left > 0) await sleep(left);
  const ivanBefore = (await nodeHolds(ivan)).lovelace;
  await until('paying out offered on the page', async () => {
    await page.goto(`${base}/contracts?id=${auctionId}`);
    await page.locator('.ct-one').waitFor();
    return (await page.locator('button[data-action="pay-out"]').count()) > 0;
  }, 60);
  await picture(page, 'auction-ended', true);
  const paidOut = await signInWindow(judy, 'auction-pay-out', () => page.locator('button[data-action="pay-out"]').click(), { 'the collateral': /collateral/i, 'the token that comes out': /Sea atlas|ATLAS/, 'that paying out costs her the fee and nothing else ("You pay ₳0.xx" or "Nothing"), not her ₳40 again': /You pay\s+(₳0\.\d\d|Nothing)/ });
  assert.equal(await statusNow(), 'Over');
  await until('the token with Judy, in the node\'s ledger', async () => (await nodeHolds(judy))[unit] === 1n, 30);
  assert.equal((await nodeHolds(ivan)).lovelace - ivanBefore >= 40n * ADA, true, 'Ivan has the highest bid');
  step(`Auction: paid out (${paidOut.txHash}); the node says the token is Judy's and Ivan has ₳40 more`);

  // "Yours": both are listed, over.
  await as(ivan);
  await page.goto(`${base}/contracts?list=yours`);
  await page.locator('.ct-rows tbody tr').first().waitFor();
  assert.ok((await page.locator('.ct-rows tbody tr').count()) >= 2, 'the Sell and the Auction are both listed');
  await picture(page, 'yours', true);

  process.stdout.write(`\nWhat the extension's window said, step by step:\n${seen.windows.map((w) => `--- ${w.step}: ${w.title}\n${w.text}`).join('\n')}\n`);
  process.stdout.write(`\nWaiting for the network, step by step:\n${seen.waits.map((w) => (w.said === null ? `  ${w.step}: in a block before the page drew that it was waiting; it showed "${w.status}" at once; ${w.txHash}` : `  ${w.step}: "${w.said}" (status "${w.status}", ${w.offeredWhileWaiting} buttons offered) for ${w.seconds} s; ${w.txHash}`)).join('\n')}\n`);
  if (seen.waits.length > 0 && seen.waits.every((w) => w.said === null)) problems.push('no step of the journey ever showed "Waiting for the network": the page\'s wait was not seen once');
} catch (error) {
  failed = true;
  process.stdout.write(`FAILED  ${error?.stack ?? error}\n`);
  if (seen.windows.length) process.stdout.write(`\nWhat the extension's window said so far:\n${seen.windows.map((w) => `--- ${w.step}: ${w.title}\n${w.text}`).join('\n')}\n`);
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
