// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A person for a journey: their own Chromium with the real Cardafin Web
// Wallet (extension/) loaded, the wallet's popup open as a page, and the
// helpers to do what a person does: create a wallet, sign up, answer the
// wallet's windows. Two people are two browsers; they share nothing.
//
// Playwright is not a dependency of this repo: npm i --no-save playwright.
// E2E_HEADED=1 shows the browsers; E2E_CHROME picks a browser build.

import { connectChoices } from '../extension/e2e/driver.mjs';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { SECURITY_HEADERS } from '../src/http/site.ts';
import { ROOT } from './server.mjs';
import { firstRun, newWallet, useDevServer } from '../extension/e2e/driver.mjs';

export const CODE = '111111';
/** The password every journey gives the Web Wallet (a new install asks for one before any wallet exists). */
export const WALLET_PASSWORD = 'journey-password-24';

function loadPlaywright() {
  try {
    return createRequire(path.join(ROOT, 'package.json'))('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  }
}

/**
 * The Web Wallet stops answering a site that asks it more than ten times in a minute (extension/lib/service.js,
 * ASK_LIMIT), for a minute. A journey in which several people share one browser, and so one wallet, asks faster
 * than people do: `await pace()` before each thing that opens a wallet window waits, when nine were opened in the
 * last minute, until the oldest of them is a minute old.
 */
export function pacer({ limit = 9, windowMs = 62_000 } = {}) {
  const asked = [];
  return async function pace() {
    const now = Date.now();
    while (asked.length && asked[0] <= now - windowMs) asked.shift();
    if (asked.length >= limit) await new Promise((resolve) => setTimeout(resolve, asked[0] + windowMs - now));
    asked.push(Date.now());
    while (asked.length > limit) asked.shift();
  };
}

/** Answers that are part of how a page asks, not something going wrong: "is anyone signed in", "is this name free". */
const EXPECTED = [/\/v1\/profiles\/username\?/, /\/v1\/profiles\/public\?/];

/**
 * Watch every site page of a browser for what a person would never see but
 * must not be there: an error in the console, a request that failed, an
 * answer of 400 or more, and anything the hosted server's Content-Security-
 * Policy would refuse (the dev console sends no such header, so it is added
 * here to every page, and a violation shows up as a console error).
 * `expect`: more addresses whose 4xx answer is meant.
 */
export async function watch(context, base, name, problems, { expect = [] } = {}) {
  const expected = [...EXPECTED, ...expect];
  const at = (url) => url.replace(base, '');
  await context.route(`${base}/**`, async (route) => {
    if (route.request().resourceType() !== 'document' || route.request().method() !== 'GET') return route.fallback();
    try {
      const response = await route.fetch({ maxRedirects: 0 });
      const headers = response.headers();
      await route.fulfill({ response, headers: headers['content-security-policy'] ? headers : { ...headers, ...SECURITY_HEADERS } });
    } catch {
      await route.fallback().catch(() => {});
    }
  });
  context.on('console', (m) => {
    const where = m.page()?.url() ?? '';
    if (m.type() === 'error' && where.startsWith(base) && !/Failed to load resource/.test(m.text())) problems.push(`${name} console: ${m.text()} (${at(where)})`);
  });
  context.on('requestfailed', (r) => {
    if (r.url().startsWith(base) && !/ERR_ABORTED/.test(r.failure()?.errorText ?? '')) problems.push(`${name} request failed: ${at(r.url())} ${r.failure()?.errorText}`);
  });
  context.on('response', (r) => {
    if (r.url().startsWith(base) && r.status() >= 400 && !expected.some((e) => e.test(r.url()))) problems.push(`${name} ${r.status()}: ${r.request().method()} ${at(r.url())}`);
  });
}

/**
 * @param {string} base the cardafin server
 * @param {{ name: string, shots?: string, video?: string, viewport?: { width: number, height: number } }} options
 *   shots: a folder for numbered pictures; video: a folder for a recording of every window
 */
export async function startPerson(base, { name, shots, video, viewport = { width: 1280, height: 860 } }) {
  const { chromium } = loadPlaywright();
  const extension = path.join(ROOT, 'extension');
  const profile = mkdtempSync(path.join(tmpdir(), `cardafin-${name}-`));
  if (shots) mkdirSync(shots, { recursive: true });
  const context = await chromium.launchPersistentContext(profile, {
    ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
    headless: process.env.E2E_HEADED !== '1',
    viewport,
    ...(video ? { recordVideo: { dir: video, size: viewport } } : {}),
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker', { timeout: 90_000 });
  const extensionId = new URL(worker.url()).host;
  const popup = await context.newPage();
  await popup.setViewportSize({ width: 600, height: 600 });
  await popup.goto(`chrome-extension://${extensionId}/ui/popup.html`);
  await popup.locator('main.main').waitFor();
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  const problems = [];
  page.on('pageerror', (e) => problems.push(`${name} pageerror: ${e.message} (${page.url().replace(base, '')})`));
  await watch(context, base, name, problems);

  let n = 0;
  const person = {
    name,
    base,
    context,
    popup,
    page,
    problems,
    /** A numbered picture of the site page (or of `target`), if pictures are wanted. */
    async shot(label, target = page, options = {}) {
      if (!shots) return;
      n += 1;
      await target.screenshot({ path: path.join(shots, `${name}-${String(n).padStart(2, '0')}-${label}.png`), ...options }).catch(() => {});
    },
    /** Run `action` and return the wallet window it opens. */
    async approval(action) {
      const [win] = await Promise.all([
        context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html'), timeout: 30_000 }),
        action(),
      ]);
      await win.waitForLoadState();
      await win.setViewportSize({ width: 440, height: 652 });
      await win.locator('#title, #pw').first().waitFor();
      // The wallet's yes is live only once the window is in front and has been read for a moment (600 ms).
      await win.bringToFront();
      if (await win.locator('#pw').count()) {
        await win.fill('#pw', WALLET_PASSWORD);
        await win.locator('#unlock-button').click();
        await win.locator('#title').waitFor();
      }
      await win.locator('#approve:not([disabled])').waitFor({ timeout: 10_000 }).catch(() => {});
      return win;
    },
    /**
     * Answer a wallet window and wait for it to go. The yes button is `#approve` whatever it says
     * ("Approve", "Connect", "Sign in"); a `button` that reads like a no presses `#reject` ("Not now").
     */
    async press(win, button) {
      const no = typeof button === 'string' && /^(not now|no|cancel|close|reject)$/i.test(button);
      await Promise.all([win.waitForEvent('close'), win.locator(no ? '#reject' : '#approve').click()]);
    },
    /** Click what asks the wallet to sign, read its window, and say yes. Returns the window's words. */
    async sign(action, { button = 'Sign', picture } = {}) {
      const win = await person.approval(action);
      const text = await win.locator('.body').innerText();
      const title = await win.locator('#title').textContent();
      if (picture) await person.shot(picture, win);
      await person.press(win, button);
      return { title, text };
    },
    walletState: () => popup.evaluate(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value)),
    /**
     * Create a wallet in the popup the way a new person does: choose the password every key is kept
     * under (a new install asks for it first), write the words, prove three of them, name the wallet.
     * (The steps are the Web Wallet's own: extension/e2e/driver.mjs.)
     */
    async createWallet(walletName) {
      await popup.bringToFront();
      const onStep = async (step) => { if (step === 'words') await person.shot('wallet-words', popup); };
      await firstRun(popup, { password: WALLET_PASSWORD, name: walletName, onStep });
      // Development: the wallet reads the chain from this dev server.
      await useDevServer(popup, base);
      await popup.click('#tab-home');
      await person.shot('wallet-created', popup);
      await page.bringToFront();
    },
    /** A second wallet, made in the popup the same way, and chosen as the one in use. */
    async addWallet(walletName) {
      await popup.bringToFront();
      await popup.click('#tab-settings');
      await popup.click('#add-wallet');
      await newWallet(popup, { name: walletName });
      await popup.waitForFunction((n) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => (a.value.wallets ?? []).some((w) => w.name === n)), walletName);
      await person.shot('wallet-second', popup);
      await page.bringToFront();
    },
    /**
     * Sign up: email and its code, then the wallet (connect, sign the message), then a username.
     * `shareKeys: false` leaves the wallet's "share account keys" box as it comes, unticked: cardafin
     * then knows the one account by its stake address, as it does with any other wallet.
     */
    async signUp(email, username, { shareKeys = true, privatePayments } = {}) {
      await page.goto(`${base}/signin`);
      await page.locator('#email').fill(email);
      await page.getByRole('button', { name: 'Continue' }).click();
      await page.locator('#code').fill(CODE);
      await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
      const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
      await pick.waitFor();
      await person.shot('signup-needs-wallet');
      const connect = await person.approval(() => pick.click());
      await person.shot('wallet-connect', connect);
      // The wallet no longer ticks "share my account keys" for you: a person who wants to be paid by name, each
      // payment at an address of its own, ticks it here (cardafin can then work out the next address).
      // (`shareKeys`: every account's keys, under "More choices". Left alone, the window already offers private
      // payments to the @name on cardafin's own site, and that is all a person needs to be paid privately.)
      if (shareKeys) await connectChoices(connect, { everyAccount: true });
      if (privatePayments !== undefined) await connectChoices(connect, { privatePayments });
      const message = await person.approval(() => connect.locator('#approve').click());
      await person.shot('wallet-sign-in', message);
      // "Sign in" for a wallet that starts the profile, "Sign" for one that is added to it.
      await person.press(message, /^Sign( in)?$/);
      await page.getByRole('heading', { name: 'One last thing' }).waitFor();
      await page.locator('#username').fill(username);
      await page.getByText(`@${username} is free.`).waitFor();
      await person.shot('signup-username');
      await page.getByRole('button', { name: 'Take this username' }).click();
      await page.waitForURL(`${base}/`);
    },
    /** Call the API as this person, from their page. */
    async call(url, body) {
      return page.evaluate(async ([u, b]) => {
        const res = await fetch(u, b === null ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
        return { status: res.status, body: await res.json().catch(() => null) };
      }, [url, body ?? null]);
    },
    async get(url) {
      const res = await person.call(url);
      assert.equal(res.status, 200, `${url}: ${res.status} ${JSON.stringify(res.body)}`);
      return res.body;
    },
    async close() {
      await context.close().catch(() => {});
      rmSync(profile, { recursive: true, force: true });
    },
  };
  return person;
}
