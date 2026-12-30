#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The real Eternl extension against this site, driven as a person would.
//
// Not part of `npm test`: it needs the Eternl extension unpacked at
// .tools/wallets/eternl (the Chrome Web Store package, unzipped), a
// throwaway TEST-ONLY recovery phrase in .tools/wallets/test-phrase.txt
// (random, never funded, never a real one), Playwright, and the internet
// (Eternl talks to its own servers). It keeps a browser profile at
// .tools/wallets/profiles/eternl so Eternl is set up only once.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning e2e/wallets/real-eternl.mjs
//       [--mainnet]   also restore the same unfunded phrase on Mainnet and check the wrong-network message (connect only)
//       [--out dir]   pictures of each step
//   E2E_HEADED=1 shows the browser.
//
// What it does, on Eternl's Pre-Production testnet and this site's Dev network:
//   1. sets Eternl up (network, terms, restore from the phrase, spending password) if the profile is new
//   2. reads the CIP-30 surface (from this server under its other name, 127.0.0.1) and checks it against
//      what the site assumes
//   3. the site as a person (real-journey.mjs, shared with the Lace driver): the wallet list; a declined
//      connection, twice, and the connect window left unanswered; the wrong network (the page is told
//      the site runs on Mainnet; Eternl is not moved); a declined signature; sign up email first and
//      wallet first; Home; stop payments and pause; a second wallet; paid by @name; Activity; Receive
//      and its privacy line; Send (the Dev network's money, which Eternl's own servers do not know:
//      the page must say so in words); a payment request; another profile; out and in again
//   4. (only with --mainnet) moves Eternl to Mainnet for the wrong-network message
// Each check is said and kept (eternl-run.json); a failed one does not stop the run. Written against
// Eternl 2.3.5; its screens change, so a failure in step 1 usually means a button was renamed there,
// not that the site broke.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import { mnemonicToEntropy } from '../../extension/vendor/keys/bip39.js';
import { createHdWallet } from '../../extension/vendor/keys/cip30.js';
import { decodeDataSignature } from '../../src/capabilities/identity/cose.ts';
import { verifyEd25519 } from '../../src/capabilities/identity/ed25519.ts';
import { createDevHandler } from '../../src/http/dev-server.ts';
import { tx } from '../../extension/test/txs.mjs';
import { realJourney } from './real-journey.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXTENSION = path.join(ROOT, '.tools', 'wallets', 'eternl');
// ETERNL_PROFILE: another browser profile (a copy of the one above, say, to walk an origin Eternl has let in before as new).
const PROFILE = process.env.ETERNL_PROFILE ? path.resolve(process.env.ETERNL_PROFILE) : path.join(ROOT, '.tools', 'wallets', 'profiles', 'eternl');
const PHRASE_FILE = path.join(ROOT, '.tools', 'wallets', 'test-phrase.txt');
const CAPTURE = path.join(ROOT, '.tools', 'wallets', 'captures', 'eternl-run.json');
/** A spending password for the test wallet. It guards nothing: the phrase is a throwaway. */
const PASSWORD = 'Test-only-Passw0rd!';

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? (args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : true) : null; };
const out = flag('out');
if (typeof out === 'string') mkdirSync(out, { recursive: true });

for (const [what, file] of [['the Eternl extension', path.join(EXTENSION, 'manifest.json')], ['the test-only phrase', PHRASE_FILE]]) {
  if (!existsSync(file)) {
    console.error(`Missing ${what}: ${file}\nSee the top of this file.`);
    process.exit(2);
  }
}
const words = readFileSync(PHRASE_FILE, 'utf8').trim().split(/\s+/);
const expected = await createHdWallet(await mnemonicToEntropy(words.join(' ')), 0, 0);

const step = (text) => process.stdout.write(`  ok  ${text}\n`);
/** Something seen, right or wrong: said, kept, and the run goes on. */
const checks = [];
const check = (what, ok, detail = '') => { checks.push({ what, ok, detail }); process.stdout.write(`  ${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}\n`); };
const note = (text) => process.stdout.write(`      ${text}\n`);
const capture = { eternl: JSON.parse(readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version };
const save = () => { mkdirSync(path.dirname(CAPTURE), { recursive: true }); writeFileSync(CAPTURE, JSON.stringify({ at: new Date().toISOString(), ...capture, checks, problems }, null, 1)); };

// --- the site, in this process, on a port of its own -----------------------------------------

process.chdir(ROOT);
let handler = createDevHandler('Preview', { logSink: () => {} });
const server = createServer((req, res) => { void handler(req, res); });
// ETERNL_PORT fixes the port (and so the origin Eternl remembers); otherwise a free one, new to Eternl.
await new Promise((resolve) => server.listen(Number(process.env.ETERNL_PORT ?? 0), '127.0.0.1', resolve));
const base = `http://localhost:${server.address().port}`;

// --- the browser, with Eternl in it -----------------------------------------------------------

const { chromium } = createRequire(import.meta.url)('playwright');
mkdirSync(PROFILE, { recursive: true });
const context = await chromium.launchPersistentContext(PROFILE, {
  ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
  headless: process.env.E2E_HEADED !== '1',
  viewport: { width: 1280, height: 900 },
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`],
});
const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker', { timeout: 90_000 }));
const extensionId = new URL(worker.url()).host;
const appUrl = (network) => `chrome-extension://${extensionId}/index.html#/${network}/wallet/home`;

let shots = 0;
const shot = async (page, name) => {
  if (typeof out !== 'string' || page.isClosed()) return;
  shots += 1;
  await page.screenshot({ path: path.join(out, `${String(shots).padStart(2, '0')}-${name}.png`) }).catch(() => {});
};
const bodyText = (page) => page.evaluate(() => document.body.innerText);

/** Run `action` and return the Eternl window it opens (connect, sign data, sign transaction). */
async function eternlWindow(action, kind) {
  const [popup] = await Promise.all([
    context.waitForEvent('page', { predicate: (p) => p.url().includes(`/app/${kind}.html`), timeout: 30_000 }),
    action(),
  ]);
  await popup.waitForLoadState();
  return popup;
}

async function approveSignature(popup) {
  await popup.locator('input[type=password]').waitFor({ timeout: 30_000 });
  // The window is still working out who signs when the box first shows; a press then is lost or refuses.
  await popup.getByText('Currently signing').waitFor({ timeout: 30_000 });
  await popup.waitForTimeout(1500);
  await popup.locator('input[type=password]').fill(PASSWORD);
  await popup.waitForTimeout(400);
  await popup.getByRole('button', { name: /^sign$/i }).click({ force: true });
}

// --- 1. Eternl's own setup ---------------------------------------------------------------------

/** Restore the test phrase as a wallet on the network the app page is on. */
async function restoreWallet(app, name) {
  await app.getByText('Enter a Seed-phrase').click();
  await app.getByRole('button', { name: /24-word phrase/ }).click();
  await app.locator('input[type=text]:visible').first().waitFor();
  await app.waitForTimeout(800);
  const inputs = await app.locator('input[type=text]:visible').all();
  assert.ok(inputs.length >= words.length, 'the phrase form has a box per word');
  // Eternl completes and moves on as words match, so a box can be skipped: go round until all hold.
  for (let pass = 0; pass < 3; pass += 1) {
    for (let i = 0; i < words.length; i += 1) {
      if ((await inputs[i].inputValue()) === words[i]) continue;
      await inputs[i].fill('');
      await inputs[i].pressSequentially(words[i], { delay: 30 });
      await app.waitForTimeout(150);
    }
  }
  await app.locator('#modelRestoreWalletBtnNext').click();
  await app.getByText('Number of accounts').waitFor();
  await app.getByRole('button', { name: 'next' }).click();
  await app.getByText('Give your wallet a name').waitFor();
  await app.locator('input[type=text]:visible').first().fill(name);
  await app.waitForTimeout(400);
  await app.getByRole('button', { name: 'next' }).click();
  await app.locator('input[type=password]:visible').first().waitFor();
  for (const box of await app.locator('input[type=password]:visible').all()) {
    await box.click();
    await box.pressSequentially(PASSWORD, { delay: 15 });
  }
  await app.waitForTimeout(400);
  // The password-strength hint covers the button; press it directly.
  await app.getByRole('button', { name: /^next$/i }).last().evaluate((b) => b.click());
  await app.getByText('Account Stake Key').waitFor({ timeout: 90_000 });
}

/** Eternl open on `network` ("preprod" / "mainnet") with the test wallet there; returns its stake address. */
async function eternlOn(app, network) {
  await app.goto(`chrome-extension://${extensionId}/index.html`);
  await app.waitForTimeout(4000);
  if (await app.getByText('Start setup').isVisible().catch(() => false)) {
    await app.getByText('Start setup').click();
    await app.getByRole('button', { name: /Cardano mainnet/ }).click();
    await app.getByRole('button', { name: /network logo Pre-Production/ }).click();
    await app.getByRole('button', { name: 'Next' }).click();
    await app.getByRole('button', { name: 'Skip' }).click(); // no PIN
    await app.getByRole('button', { name: 'Confirm' }).waitFor();
    for (const box of await app.locator('input[type=checkbox]:visible').all()) await box.check({ force: true });
    await app.getByRole('button', { name: 'Confirm' }).click();
    step('Eternl: first-run setup done (Pre-Production testnet, no PIN, terms accepted)');
  }
  await app.goto(appUrl(network));
  await app.reload();
  const home = app.getByText('Account Stake Key');
  const empty = app.getByText('Select wallet type');
  await home.or(empty).first().waitFor({ timeout: 90_000 });
  if (await empty.isVisible().catch(() => false)) {
    await restoreWallet(app, network === 'mainnet' ? 'Test only mainnet' : 'Test only');
    step(`Eternl: test wallet restored on ${network}`);
  }
  await app.waitForTimeout(1500);
  const text = await bodyText(app);
  return /stake(_test)?1[0-9a-z]{50,}/.exec(text)?.[0] ?? null;
}

const problems = [];
let failed = null;
try {
  const app = await context.newPage();
  const stake = await eternlOn(app, 'preprod');
  assert.equal(stake, expected.rewardAddress, 'Eternl derives the same stake address as our key code');
  step(`Eternl is on Pre-Production with the test wallet (${stake.slice(0, 18)}…)`);
  await shot(app, 'eternl-home');

  // --- 2. the CIP-30 surface, from a page of this site ----------------------------------------

  const site = await context.newPage();
  site.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
  // Under the server's other name: the origin the journey uses must still be new to Eternl when it starts.
  await site.goto(`${base.replace('localhost', '127.0.0.1')}/help`, { waitUntil: 'networkidle' });
  const provider = await site.evaluate(() => {
    const w = window.cardano?.eternl;
    return w ? { keys: Object.keys(window.cardano), name: w.name, apiVersion: w.apiVersion, supportedExtensions: w.supportedExtensions, icon: String(w.icon).slice(0, 22) } : null;
  });
  assert.ok(provider, 'Eternl injects window.cardano.eternl into this site (its strict Content-Security-Policy does not stop it)');
  assert.equal(provider.name, 'eternl');
  assert.match(provider.icon, /^data:image\/png;base64,/);
  assert.ok(provider.supportedExtensions.some((e) => e.cip === 104), 'Eternl lists CIP-104');
  capture.provider = provider;
  step(`window.cardano.eternl: name "${provider.name}", apiVersion ${provider.apiVersion}, extensions ${provider.supportedExtensions.map((e) => e.cip).join(', ')}`);

  assert.equal(await site.evaluate(() => window.cardano.eternl.isEnabled()), false, 'a new origin is not enabled');
  // An extension Eternl does not know: refused at once, with no window, and the options are changed in place.
  const unknown = await site.evaluate(async () => {
    const options = { extensions: [{ cip: 9999 }] };
    try { await window.cardano.eternl.enable(options); return { ok: true }; } catch (e) { return { code: e?.code, info: e?.info, isError: e instanceof Error, options }; }
  });
  assert.equal(unknown.code, -1);
  assert.match(unknown.info, /unsupported extensions/);
  capture.unknownExtension = unknown;
  step(`enable({extensions:[{cip:9999}]}) → APIError ${unknown.code} "${unknown.info}" (an Error subclass; no window)`);

  // Connected plainly first (no extension asked for), then with CIP-104: does the second ask open a window, and
  // what does getExtensions() say in between? (The site always asks for 104 when it first connects; this is what
  // happens to somebody whose first connection did not.)
  const plain = await eternlWindow(() => site.evaluate(() => { window.pending = window.cardano.eternl.enable().then(async (api) => ({ keys: Object.keys(api), extensions: await api.getExtensions() }), (e) => ({ code: e?.code, info: e?.info })); }), 'enable');
  await plain.getByRole('button', { name: 'Grant access' }).waitFor();
  const plainAsked = (await bodyText(plain)).replace(/\s+/g, ' ');
  await shot(plain, 'eternl-connect-plain');
  await plain.getByRole('button', { name: 'Grant access' }).click();
  capture.plainFirst = { windowAsksForCip104: /CIP104/.test(plainAsked), ...(await site.evaluate(() => window.pending)) };
  assert.ok(Array.isArray(capture.plainFirst.keys) && capture.plainFirst.keys.includes('signData'), `enable() gave an api (${JSON.stringify(capture.plainFirst)})`);
  step(`enable() plainly: the window ${capture.plainFirst.windowAsksForCip104 ? 'asks' : 'does not ask'} for CIP-104; api.cip104 ${capture.plainFirst.keys.includes('cip104') ? 'is there' : 'is not there'}; getExtensions() → ${JSON.stringify(capture.plainFirst.extensions)}`);

  let again = null;
  const sawWindow = (p) => { if (p.url().includes('/app/enable.html')) again = p; };
  context.on('page', sawWindow);
  await site.evaluate(() => { window.pending = window.cardano.eternl.enable({ extensions: [{ cip: 104 }] }).then(async (api) => { window.api = api; return { keys: Object.keys(api), extensions: await api.getExtensions() }; }, (e) => ({ code: e?.code, info: e?.info })); });
  let withKeys = null;
  for (let i = 0; i < 40 && withKeys === null; i += 1) {
    if (again && !again.isClosed()) {
      await again.getByRole('button', { name: 'Grant access' }).waitFor();
      const asked = await bodyText(again);
      assert.match(asked, /Account Public Key \(CIP104\)/);
      await shot(again, 'eternl-connect');
      await again.getByRole('button', { name: 'Grant access' }).click();
      capture.cip104AfterPlain = { openedAWindow: true };
      again = null;
    }
    withKeys = await site.evaluate(() => Promise.race([window.pending, new Promise((resolve) => { setTimeout(() => resolve(null), 500); })]));
  }
  context.off('page', sawWindow);
  capture.cip104AfterPlain = { openedAWindow: false, ...capture.cip104AfterPlain, ...withKeys };
  const apiKeys = withKeys?.keys;
  assert.ok(Array.isArray(apiKeys) && apiKeys.includes('cip104') && apiKeys.includes('signData'), `enable({extensions:[{cip:104}]}) gave an api with cip104 (${JSON.stringify(withKeys)})`);
  step(`enable({extensions:[{cip:104}]}) on a site connected plainly before: ${capture.cip104AfterPlain.openedAWindow ? 'Eternl opens its window again and asks for CIP-104' : 'no window'}; the api has cip104.getAccountPub; getExtensions() → ${JSON.stringify(withKeys.extensions)}`);

  const read = await site.evaluate(async () => {
    const api = window.api;
    const safe = async (f) => { try { const v = await f(); return v === undefined ? '<<undefined>>' : v; } catch (e) { return { thrown: { code: e?.code, info: e?.info, message: e?.message } }; } };
    return {
      networkId: await safe(() => api.getNetworkId()),
      reward: await safe(() => api.getRewardAddresses()),
      used: await safe(() => api.getUsedAddresses()),
      unused: await safe(() => api.getUnusedAddresses()),
      change: await safe(() => api.getChangeAddress()),
      balance: await safe(() => api.getBalance()),
      utxos: await safe(() => api.getUtxos()),
      utxosTooMuch: await safe(() => api.getUtxos('1a3b9aca00')),
      collateral: await safe(() => api.getCollateral()),
      experimentalCollateral: await safe(() => api.experimental.getCollateral()),
      accountPub: await safe(() => api.cip104.getAccountPub()),
      hasExperimentalAccountPub: typeof api.experimental?.getAccountPub === 'function',
      extensions: await safe(() => api.getExtensions()),
    };
  });
  capture.read = read;
  assert.equal(read.networkId, 0);
  assert.deepEqual(read.reward, [expected.rewardAddressHex], 'getRewardAddresses: one stake address, hex');
  assert.equal(read.change, expected.paymentAddressHex, 'getChangeAddress: the first payment address, hex');
  assert.equal(read.accountPub, expected.accountPublicKeyHex, 'cip104.getAccountPub: the account public key, 64 bytes as plain hex');
  assert.equal(read.hasExperimentalAccountPub, false, 'Eternl has no experimental.getAccountPub');
  step(`reads: network ${read.networkId}; reward, change and account key equal what our key code derives; used addresses ${JSON.stringify(read.used)}; utxos ${JSON.stringify(read.utxos)}; getUtxos(more than it has) → ${JSON.stringify(read.utxosTooMuch)}; collateral ${JSON.stringify(read.collateral)}`);

  await site.reload({ waitUntil: 'networkidle' });
  assert.equal(await site.evaluate(() => window.cardano.eternl.isEnabled()), true, 'isEnabled is remembered across page loads');
  step('isEnabled() stays true after a reload, and enable() then opens no window');

  // signData: the raw shape, checked with the server's own decoder.
  const messageHex = Buffer.from('cardafin test message: nothing moves').toString('hex');
  const signWindow = await eternlWindow(() => site.evaluate(([address, payload]) => { window.pending = window.cardano.eternl.enable().then((api) => api.signData(address, payload)).then((v) => v, (e) => ({ code: e?.code, info: e?.info })); }, [expected.rewardAddressHex, messageHex]), 'signData');
  await approveSignature(signWindow);
  const signed = await site.evaluate(() => window.pending);
  assert.equal(typeof signed.signature, 'string', `signData answered (${JSON.stringify(signed).slice(0, 120)})`);
  const decoded = decodeDataSignature(signed);
  assert.ok(decoded.ok, 'our decoder reads Eternl\'s COSE_Sign1 and COSE_Key');
  assert.equal(Buffer.from(decoded.value.address).toString('hex'), expected.rewardAddressHex);
  assert.equal(Buffer.from(decoded.value.publicKey).toString('hex'), expected.publicKeyHex);
  assert.ok(verifyEd25519(decoded.value.publicKey, decoded.value.signedBytes, decoded.value.signature), 'the signature verifies');
  assert.match(signed.signature, /^84/, 'COSE_Sign1 is a bare four-item array (no tag 18)');
  assert.match(signed.signature, /a166686173686564f4/, 'unprotected header is { "hashed": false }');
  assert.match(signed.key, /^a4010103272006215820/, 'COSE_Key is { 1: 1, 3: -8, -1: 6, -2: key }');
  capture.signData = signed;
  step('signData(stake address): untagged COSE_Sign1, protected { 1: -8, "address": … }, { "hashed": false }, payload inline; COSE_Key { 1: 1, 3: -8, -1: 6, -2 }; verifies with the server\'s code');

  // signTx: a transaction whose input Eternl's servers have never heard of, asked both ways. Nothing can be signed.
  capture.signTx = {};
  {
    const stranger = tx({ outputs: [{ address: expected.paymentAddress, assets: { lovelace: 2_000_000n } }] });
    for (const [name, partial] of [['partialSignTrue', true], ['partialSignFalse', false]]) {
      const t = Date.now();
      const seen = [];
      const watch = (p) => { const kind = /\/app\/(\w+)\.html/.exec(p.url())?.[1]; if (kind) seen.push({ kind, page: p }); };
      context.on('page', watch);
      const answer = await Promise.race([
        site.evaluate(([h, p]) => window.cardano.eternl.enable().then((api) => api.signTx(h, p)).then((v) => ({ ok: v }), (e) => ({ code: e?.code, info: e?.info, isError: e instanceof Error, name: e?.name, ctor: e?.constructor?.name })), [stranger.hex, partial]),
        new Promise((resolve) => { setTimeout(() => resolve({ pending: 'no answer after 60 s' }), 60_000); }),
      ]);
      context.off('page', watch);
      for (const w of seen) if (!w.page.isClosed()) await w.page.close().catch(() => {});
      capture.signTx[name] = { ...answer, afterMs: Date.now() - t, windows: seen.map((w) => w.kind) };
      note(`signTx(tx with an input it cannot look up, ${partial}) → ${JSON.stringify(capture.signTx[name])}`);
    }
    check('signTx(tx, true) and signTx(tx, false) on coins Eternl cannot look up: both end by themselves in TxSignError "Could not resolve transaction input UTxOs"', ['partialSignTrue', 'partialSignFalse'].every((k) => /Could not resolve transaction input/.test(String(capture.signTx[k].info))), JSON.stringify(capture.signTx));
  }
  save();

  // --- 3. the site as it is now, as a person with Eternl (real-journey.mjs, shared with the Lace driver) ---

  const eternlAdapter = {
    sharesAccountKey: true,
    // Eternl looks every input up on its own servers, which have never heard of the dev console's coins.
    signsOnDevNetwork: false,
    // Its connect window gives up after about 30 seconds.
    unansweredWaitMs: 100_000,
    classify(url) {
      const kind = /\/app\/(\w+)\.html/.exec(url)?.[1];
      return kind === 'enable' ? 'connect' : kind === 'signData' || kind === 'signTx' ? kind : null;
    },
    async answer(popup, kind, how) {
      await popup.waitForLoadState().catch(() => {});
      if (kind === 'connect') {
        const button = popup.getByRole('button', { name: how === 'approve' ? 'Grant access' : 'Cancel' });
        await button.waitFor();
        const text = (await bodyText(popup)).replace(/\s+/g, ' ').slice(0, 400);
        await shot(popup, `eternl-connect-${how}`);
        await button.click();
        return { text };
      }
      // A signing window asks for the spending password; one for coins Eternl cannot find closes by itself first.
      const password = popup.locator('input[type=password]');
      for (let i = 0; i < 120; i += 1) {
        if (popup.isClosed()) return { closedByItself: true, afterMs: i * 500 };
        if (await password.isVisible().catch(() => false)) break;
        await new Promise((resolve) => { setTimeout(resolve, 500); });
      }
      if (popup.isClosed()) return { closedByItself: true };
      const text = (await bodyText(popup).catch(() => '')).replace(/\s+/g, ' ').slice(0, 700);
      await shot(popup, `eternl-${kind}-${how}`);
      if (how !== 'approve') {
        await popup.getByRole('button', { name: 'Cancel' }).click();
        return { text };
      }
      await approveSignature(popup);
      return { text };
    },
    /** How fast Eternl itself answers a no: never at once, so the site does not take it for a wallet that will not ask. */
    async afterFirstDecline({ page }) {
      const connect = await eternlWindow(() => page.evaluate(() => { const t = performance.now(); window.pending = window.cardano.eternl.enable().then(() => ({ ok: true }), (e) => ({ code: e?.code, info: e?.info, ms: Math.round(performance.now() - t) })); }), 'enable');
      await connect.getByRole('button', { name: 'Cancel' }).click();
      const raw = await page.evaluate(() => window.pending);
      note(`a declined enable() came back after ${raw.ms} ms: ${JSON.stringify(raw)}`);
      return raw;
    },
  };
  await site.close();
  await realJourney({
    context,
    base: () => base,
    label: 'Eternl',
    key: 'eternl',
    expected,
    adapter: eternlAdapter,
    check,
    log: (...a) => process.stdout.write(`${a.join(' ')}\n`),
    shot: (page, name) => shot(page, `site-${name}`),
    save: (J) => { capture.journey = J; save(); },
    restartServer: async () => { handler = createDevHandler('Preview', { logSink: () => {} }); },
  });

  if (flag('mainnet')) {
    const mainStake = await eternlOn(app, 'mainnet');
    note(`Eternl on Mainnet with the same unfunded phrase (${String(mainStake).slice(0, 14)}…): connect only, nothing is signed`);
    const site = await context.newPage();
    const row = site.locator('button.wallet-pick', { hasText: /eternl/i });
    await site.goto(`${base}/signin`, { waitUntil: 'networkidle' });
    await row.waitFor();
    let opened = null;
    const watch = (p) => { if (p.url().includes('/app/signData.html')) opened = p; };
    context.on('page', watch);
    await row.click();
    await site.locator('.wallet-error').filter({ hasText: /\S/ }).waitFor({ timeout: 20_000 });
    context.off('page', watch);
    capture.wrongNetwork = await site.locator('.wallet-error').innerText();
    assert.match(capture.wrongNetwork, /Mainnet/);
    assert.equal(opened, null, 'nothing was offered for signing on the wrong network');
    await shot(site, 'site-wrong-network');
    step(`wrong network → the site says: "${capture.wrongNetwork}", and Eternl is never asked to sign`);
    await eternlOn(app, 'preprod'); // leave the profile on the test network
  }
} catch (error) {
  failed = error;
} finally {
  if (failed) checks.push({ what: 'the driver ran to the end', ok: false, detail: String(failed.message).slice(0, 400) });
  save();
  await context.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
}

if (failed) {
  console.error(`\nFAILED: ${failed.stack ?? failed}`);
  process.exit(1);
}
for (const p of problems) console.log(`  note  ${p}`);
const wrong = checks.filter((c) => !c.ok);
console.log(`\nReal Eternl ${capture.eternl}: ran to the end; ${checks.length - wrong.length} checks ok, ${wrong.length} failed. Capture: ${path.relative(ROOT, CAPTURE)}`);
if (wrong.length) process.exit(1);
