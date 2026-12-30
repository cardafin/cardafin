// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Driving the real extension in Chromium: load it, open its popup as a page,
// catch the approval window a request opens, and walk the first-run flow
// (password first, then the recovery phrase, then a name) the way a person
// does. Used by wallet.e2e.mjs and shots.mjs here; the selectors are the
// ones another journey needs to make a wallet with a password.
//
// Playwright is not a dependency of this repo: npm i --no-save playwright.

import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** The unpacked extension to load. WALLET_E2E_EXTENSION: another copy of it (a snapshot, say). */
export const EXTENSION = process.env.WALLET_E2E_EXTENSION ?? path.join(ROOT, 'extension');
/** The popup's size, and the approval window's page area as it is drawn. */
export const POPUP = { width: 600, height: 600 };
export const APPROVAL = { width: 380, height: 600 };

/**
 * Chromium with the extension loaded. `scale`: device pixels per pixel, for pictures.
 *   viewport    null leaves windows at their real size (to measure the approval window); default 1280 by 860
 *   extensions  the unpacked folders to load (default: the wallet once). Two copies of the wallet in two folders
 *               are two installs with separate ids and storage: `installs[1]` is the second.
 *   args        more switches for Chromium
 * Every request any page or worker of the wallet makes is recorded in `requests`:
 *   requests.pages   what a wallet page asked for that is not a file of the package (must stay empty)
 *   requests.worker  the hosts the background asked (the chain-data host, and nothing else)
 */
export async function launch({ scale = 2, viewport = { width: 1280, height: 860 }, extensions = [EXTENSION], args = [] } = {}) {
  let playwright;
  try {
    playwright = createRequire(path.join(ROOT, 'package.json'))('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  }
  const profile = mkdtempSync(path.join(tmpdir(), 'cardafin-wallet-profile-'));
  const context = await playwright.chromium.launchPersistentContext(profile, {
    ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
    headless: process.env.E2E_HEADED !== '1',
    viewport,
    ...(viewport ? { deviceScaleFactor: scale } : {}),
    acceptDownloads: true,
    args: [`--disable-extensions-except=${extensions.join(',')}`, `--load-extension=${extensions.join(',')}`, ...args],
  });
  const requests = { pages: [], worker: [] };
  context.on('request', (request) => {
    const url = request.url();
    if (request.serviceWorker()) {
      if (!url.startsWith('chrome-extension://')) requests.worker.push(new URL(url).host);
      return;
    }
    let from = '';
    try { from = request.frame().url(); } catch { /* a request with no frame */ }
    // (An extension's address has no "origin" as Node reads it: the package is everything under chrome-extension://<id>/.)
    if (from.startsWith('chrome-extension://') && !url.startsWith(`chrome-extension://${new URL(from).host}/`) && !url.startsWith('data:') && !url.startsWith('blob:')) requests.pages.push(url);
  });
  try {
    for (let i = 0; i < 360 && context.serviceWorkers().length < extensions.length; i += 1) await new Promise((resolve) => setTimeout(resolve, 250));
    if (context.serviceWorkers().length < extensions.length) throw new Error('the wallet did not start its background worker');
  } catch (error) {
    await context.close().catch(() => {});
    rmSync(profile, { recursive: true, force: true });
    throw error;
  }

  const install = (extensionId) => {
    const url = (page, query = '') => `chrome-extension://${extensionId}/ui/${page}.html${query}`;
    return {
      extensionId,
      url,
      /** The popup, opened as a page at its real size. Waits for the first screen. `query`: '?tab=1&go=backup' opens it as a full tab. */
      async popup(query = '') {
        const page = await context.newPage();
        if (viewport) await page.setViewportSize(query.includes('tab=1') ? { width: 1100, height: 800 } : POPUP);
        await page.goto(url('popup', query));
        await page.locator('main.main').waitFor();
        return page;
      },
    };
  };
  const installs = context.serviceWorkers().map((worker) => install(new URL(worker.url()).host));

  return {
    context,
    requests,
    installs,
    ...installs[0],
    /** The background worker (it is started again if Chrome stopped it). */
    worker: () => context.serviceWorkers().find((w) => w.url().includes(installs[0].extensionId)),
    /** Run `action` and return the approval window it opens, once it has drawn a request or the unlock form. */
    async approval(action) {
      const [win] = await Promise.all([
        context.waitForEvent('page', { predicate: (p) => p.url().includes('/ui/approve.html'), timeout: 30_000 }),
        action(),
      ]);
      await win.waitForLoadState();
      if (viewport) await win.setViewportSize(APPROVAL);
      await win.locator('#title, #pw').first().waitFor();
      return win;
    },
    async close() {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

/** Press a button of an approval window by its id (#approve, #reject) and wait for the window to go. The yes button is switched off for its first moments: the click waits for it. */
export async function press(win, selector = '#approve') {
  await Promise.all([win.waitForEvent('close'), win.locator(selector).click()]);
}

/** The wallet's state, as its own pages get it. */
export const walletState = (popup) => popup.evaluate(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value));

/**
 * A new install, the way a person does it. Step 1, the password; step 2, the
 * 24 words (read off the screen, then three of them typed back); step 3, the
 * name. Returns the words. `onStep(name)` is called with each screen up, for pictures.
 */
export async function firstRun(popup, { password, name, onStep = async () => {} } = {}) {
  await popup.locator('main[data-screen="password"]').waitFor();
  await onStep('password');
  await popup.fill('#new-password', password);
  await popup.fill('#confirm-password', password);
  await popup.click('#password-next');
  return newWallet(popup, { name, onStep });
}

/** Steps 2 and 3, from the "Write down your recovery phrase" screen (where a new install lands after the password, and where "Add a wallet" starts). */
export async function newWallet(popup, { name, onStep = async () => {} } = {}) {
  await popup.locator('main[data-screen="add-words"] ol.words li').nth(23).waitFor();
  const words = await popup.locator('ol.words li').allTextContents();
  await onStep('words');
  await popup.click('#words-next');
  await popup.locator('main[data-screen="add-check"]').waitFor();
  const asked = await popup.locator('.three label').allTextContents();
  for (const label of asked) {
    const n = Number(label.replace('Word ', ''));
    await popup.fill(`#w${n - 1}`, words[n - 1]);
  }
  await onStep('check');
  await popup.click('#check-next');
  await popup.locator('main[data-screen="add-name"]').waitFor();
  await popup.fill('#name', name);
  await onStep('name');
  await popup.click('#finish');
  await popup.locator('main[data-screen="home"]').waitFor();
  return words;
}

/** Point the wallet's Dev network at a cardafin server (Settings, Network, Dev server). */
export async function useDevServer(popup, base) {
  await popup.click('#tab-settings');
  await popup.fill('#dev', base);
  await popup.click('#dev-save');
  await popup.waitForFunction((b) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.settings.devServer === b), base);
}

/** Type a password into the unlock form of the popup and press Unlock; resolves once the popup has drawn the answer. */
export async function tryUnlock(popup, password) {
  await popup.locator('#pw').evaluate((el) => { el.dataset.asked = '1'; });
  await popup.fill('#pw', password);
  await popup.locator('#unlock-button:enabled').click();
  await popup.locator('#pw:not([data-asked]), main[data-screen="home"]').first().waitFor();
}

/** Ask the wallet's background something, as its own pages do: -> { ok, value } | { ok: false, error }. */
export const uiCall = (page, method, params = {}) => page.evaluate(([m, p]) => chrome.runtime.sendMessage({ type: 'ui', method: m, params: p }), [method, params]);

/** Turn "Show details" on or off (Settings), and come back to Home. */
export async function showDetails(popup, on = true) {
  await popup.click('#tab-settings');
  await popup.locator('#show-details').setChecked(on);
  await popup.click('#tab-home');
}

/** Go to a place behind "More" by its id ('coins', 'staking', 'backup', …). */
export async function openPlace(popup, id) {
  await popup.click('#tab-more');
  await popup.click(`#more-${id}`);
  await popup.locator(`main[data-screen="${id}"]`).waitFor();
}

/**
 * Pay from the wallet's own Send: fill the form, press Review, and stop on the confirm screen.
 * `to`: [{ address, amounts: [{ amount, asset?, unit? }] }] (asset: the name in the list, ADA by default; unit: the token itself, where two share a name).
 */
export async function fillSend(popup, to, { sendAll = false } = {}) {
  await popup.click('#tab-send');
  await popup.locator('#send-form').waitFor();
  await popup.click('#send-clear');
  for (const [i, r] of to.entries()) {
    if (i > 0) await popup.click('#add-recipient');
    await popup.fill(`#to-${i}`, r.address);
    for (const [k, a] of (sendAll ? [] : r.amounts).entries()) {
      if (k > 0) await popup.click(`#add-asset-${i}`);
      if (a.unit) await popup.selectOption(`#asset-${i}-${k}`, a.unit);
      else if (a.asset) await popup.selectOption(`#asset-${i}-${k}`, { label: a.asset });
      await popup.fill(`#amount-${i}-${k}`, String(a.amount));
    }
  }
  if (sendAll) await popup.locator('#send-all').setChecked(true);
  await popup.locator('#review:enabled').click();
}

/** The yes on the confirm screen; waits for "Sent" and returns the transaction id. */
export async function confirmSend(popup) {
  await popup.locator('main[data-screen="confirm"] #confirm').click();
  await popup.locator('#sent').waitFor();
  const txHash = await popup.locator('#txid').getAttribute('title');
  await popup.click('#done');
  return txHash;
}

/**
 * Set the choices of a connect window, then leave the yes to the caller. Everything left out stays as the window had it:
 *   privatePayments  `#inbox` — on already for cardafin's own site; for another site it is under "More choices"
 *   everyAccount     `#share-keys` — always off, and under "More choices" (`#more-choices summary` opens it)
 *   level            'addresses' | 'balance' | 'sign' (`#level-<id>`)
 *   freshAccount     `#fresh-account`
 * A journey that only wants to be paid privately by name needs none of this: it presses `#approve`.
 */
export async function connectChoices(win, { privatePayments, everyAccount, level, freshAccount } = {}) {
  if (level) await win.check(`#level-${level}`);
  if (freshAccount !== undefined && await win.locator('#fresh-account').count()) await win.locator('#fresh-account').setChecked(freshAccount);
  for (const [id, want] of [['#inbox', privatePayments], ['#share-keys', everyAccount]]) {
    if (want === undefined || !(await win.locator(id).count())) continue;
    if (!(await win.locator(id).isVisible()) && await win.locator('#more-choices').count()) {
      if (!(await win.locator('#more-choices').evaluate((el) => el.open))) await win.locator('#more-choices summary').click();
    }
    await win.locator(id).setChecked(want);
  }
}
