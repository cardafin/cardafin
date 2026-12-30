// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The real Lace extension against this site, in Playwright's Chromium.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning e2e/wallets/real-lace.mjs [phase …]
//
// Phases (journey, then capture, when none is named):
//   (locked   runs by itself, first, whenever Lace starts locked)
//   journey   the site as a person with Lace (real-journey.mjs, shared with the Eternl driver): the
//             wallet list, a declined connection and the next try, its window left unanswered, the
//             wrong network, sign up email first and wallet first, Home, stop payments and pause,
//             a second wallet, paid by @name, Activity, Receive and its privacy line, Send, a payment
//             request, another profile, out and in again.
//             Written to .tools/wallets/captures/lace-journey.json
//   capture   raw CIP-30 behaviour, written to .tools/wallets/captures/lace.json
//   declines  only when named: how long Lace refuses without a window after a no, and when it asks
//             again. Written to .tools/wallets/captures/lace-declines.json
//   mainnet   only when named: moves Lace to Mainnet to see the site's wrong-network message
//             (connect only), then back to Preprod. The journey checks the same message without
//             moving the wallet.
//
// What it needs, none of it in git:
//   .tools/wallets/lace/              the unpacked extension (Chrome Web Store id gafhhkghbfjjkeiendhlofajokpaflmk)
//   .tools/wallets/test-phrase.txt    a throwaway recovery phrase: random, never funded, test only
//   .tools/wallets/profiles/lace/     the browser profile; made on the first run and kept, so Lace is set up once
//
// Lace is restored from the phrase on the first run. Every later start finds it
// locked (Lace locks when the browser closes), so the first connection of a run
// is also the "locked wallet" case. Lace is only ever connected to this site on
// Preprod, except in the `mainnet` phase, which connects and reads the network
// and nothing else. LACE_PORT fixes the port (and so the origin Lace remembers);
// E2E_HEADED=1 shows the browser.
//
// Two things a fresh Chromium needs before Lace behaves as it does for a person:
//   * developer mode in chrome://extensions, or the unpacked extension stays off;
//   * an ordinary Chrome user agent: Lace's feature-flag service answers a
//     "HeadlessChrome" browser with no flags, and without the dApp-connector
//     flag every enable() fails with "Cardano wallet API is not available".

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TestInbox } from '../../src/adapters/memory/inbox.ts';
import { decodeDataSignature } from '../../src/capabilities/identity/cose.ts';
import { verifyEd25519 } from '../../src/capabilities/identity/ed25519.ts';
import { decodeCbor } from '../../src/core/cbor.ts';
import { createDevHandler } from '../../src/http/dev-server.ts';
import { tx } from '../../extension/test/txs.mjs';
import { realJourney } from './real-journey.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOLS = path.join(ROOT, '.tools', 'wallets');
const EXTENSION = path.join(TOOLS, 'lace');
// LACE_PROFILE: another browser profile (a copy of the one above, say, to walk an origin Lace has let in before as new).
const PROFILE = process.env.LACE_PROFILE ? path.resolve(process.env.LACE_PROFILE) : path.join(TOOLS, 'profiles', 'lace');
const CAPTURES = path.join(TOOLS, 'captures');
const SHOTS = path.join(CAPTURES, 'lace-shots');
const EXT = 'chrome-extension://gafhhkghbfjjkeiendhlofajokpaflmk';
const UI = `${EXT}/expo/index.html`;
/** The password of the throwaway wallet in the test profile. Not a secret: it guards nothing. */
const PASSWORD = 'Test-only-Lace-2026!';
const CODE = '111111';
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

// `mainnet` moves the wallet to Mainnet (connect only), so it runs only when it is named.
const phases = process.argv.slice(2).length ? process.argv.slice(2) : ['journey', 'capture'];
const log = (...a) => console.log(...a);
const seen = [];
const note = (what, ok, detail = '') => { seen.push({ what, ok, detail }); log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`); };
const hex = (text) => Buffer.from(text, 'utf8').toString('hex');

for (const need of [EXTENSION, path.join(TOOLS, 'test-phrase.txt')]) {
  if (!existsSync(need)) throw new Error(`missing ${path.relative(ROOT, need)} (see the head of this file)`);
}
const PHRASE = readFileSync(path.join(TOOLS, 'test-phrase.txt'), 'utf8').trim();
const EXPECTED = JSON.parse(readFileSync(path.join(TOOLS, 'test-phrase.expected.json'), 'utf8'));
mkdirSync(SHOTS, { recursive: true });

// --- the site and the browser ----------------------------------------------------------------

process.chdir(ROOT);
const inbox = new TestInbox();
let handler = createDevHandler('Preview', { logSink: () => {}, inbox });
const server = createServer((req, res) => { void handler(req, res); });
/** A new, empty site on the same origin: every profile and the test network start again. */
const restartServer = async () => { handler = createDevHandler('Preview', { logSink: () => {}, inbox: new TestInbox() }); };
await new Promise((resolve) => server.listen(Number(process.env.LACE_PORT ?? 0), '127.0.0.1', resolve));
const baseUrl = `http://localhost:${server.address().port}`;

const { chromium } = createRequire(import.meta.url)('playwright');
const context = await chromium.launchPersistentContext(PROFILE, {
  ...(process.env.E2E_CHROME ? { executablePath: process.env.E2E_CHROME } : { channel: 'chromium' }),
  headless: process.env.E2E_HEADED !== '1',
  viewport: { width: 1280, height: 900 },
  args: [`--disable-extensions-except=${EXTENSION}`, `--load-extension=${EXTENSION}`, `--user-agent=${USER_AGENT}`],
});
const shot = (page, name) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {});
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function finish(code) {
  await context.close().catch(() => {});
  await new Promise((resolve) => server.close(resolve));
  process.exit(code);
}

/** Unpacked extensions stay disabled until developer mode is on in this profile. */
async function developerMode() {
  const page = await context.newPage();
  await page.goto('chrome://extensions/');
  await page.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  for (let i = 0; i < 60 && !context.serviceWorkers().length; i += 1) await sleep(500);
  await page.close();
  if (!context.serviceWorkers().length) throw new Error('Lace did not start (no service worker)');
}

// --- Lace's own pages ------------------------------------------------------------------------

let lace;
const bodyText = (page) => page.locator('body').innerText().catch(() => '');

async function unlockIfAsked(page) {
  const password = page.getByTestId('authentication-prompt-input-value');
  if (!(await password.count())) return false;
  await password.fill(PASSWORD);
  await page.getByTestId('authentication-prompt-button-confirm').click();
  await page.waitForTimeout(2500);
  return true;
}

/** Open Lace in a tab; restore the wallet from the test phrase if this profile has none. Returns what it found. */
async function openLace() {
  lace = await context.newPage();
  await lace.goto(UI);
  await lace.waitForTimeout(8000);
  const text = await bodyText(lace);
  if (/Restore Wallet/.test(text) && /Create Wallet/.test(text)) {
    await lace.getByText('Restore Wallet').click();
    await lace.getByTestId('restore-passphrase-input-value').fill(PHRASE);
    await lace.waitForTimeout(800);
    await lace.getByText('Next', { exact: true }).click();
    await lace.getByTestId('new-password-input-value').fill(PASSWORD);
    await lace.getByTestId('confirm-password-input-value').fill(PASSWORD);
    await lace.waitForTimeout(800);
    await lace.getByText('Next', { exact: true }).last().click();
    await lace.getByText('Finish Setup').click(); // Cardano is on by default; Bitcoin and Midnight stay off
    await lace.getByTestId('portfolio-card').waitFor({ timeout: 60_000 });
    await shot(lace, 'lace-onboarded');
    return 'restored';
  }
  // The lock prompt comes some seconds after the page: give it time before calling the wallet unlocked.
  for (let i = 0; i < 24; i += 1) {
    if (await lace.getByTestId('authentication-prompt-input-value').count()) return 'locked';
    await lace.waitForTimeout(500);
  }
  return 'unlocked';
}

/** Settings → Network. `testnet` true: Testnet with Cardano on Preprod. */
async function setNetwork(testnet) {
  await unlockIfAsked(lace);
  await lace.getByTestId('settings-tab-btn').click();
  await lace.getByTestId('option-list-item-network').click();
  await lace.getByTestId(testnet ? 'radio-button-testnet' : 'radio-button-mainnet').click();
  await lace.waitForTimeout(1500);
  if (testnet) await lace.getByTestId('radio-button-cardano-1').click(); // cardano-1 is Preprod, cardano-2 Preview
  await lace.getByTestId('network-selection-sheet-confirm-button').click();
  await lace.waitForTimeout(8000);
  await lace.getByTestId('portfolio-tab-btn').click().catch(() => {});
}

/** Run `action` and return the Lace window it opens (connect, sign data, sign tx), or null if none comes. */
async function laceWindow(action, timeout = 12_000) {
  const waiting = context.waitForEvent('page', { predicate: (p) => p.url().includes('#/cardano-dapp-'), timeout }).catch(() => null);
  await action();
  const popup = await waiting;
  if (popup) await popup.waitForTimeout(3500);
  return popup;
}

/** The connect window: unlock if it asks, choose the account, Authorize (or Cancel). */
async function answerConnect(popup, approve = true) {
  const state = { url: popup.url(), askedPassword: await unlockIfAsked(popup), text: (await bodyText(popup)).slice(0, 400) };
  if (!approve) {
    await popup.getByTestId('dapp-connector-secondary-button').click();
    return state;
  }
  if (/Select Account/.test(await bodyText(popup))) {
    // A react-native-web dropdown: it opens on the keyboard, not on a synthetic click.
    await popup.getByTestId('dropdown-button').focus();
    await popup.keyboard.press('Enter');
    await popup.waitForTimeout(800);
    await popup.getByText('Cardano #0').last().click();
    await popup.waitForTimeout(800);
  }
  await popup.getByTestId('dapp-connector-primary-button').click();
  return state;
}

/** A sign window (data or transaction): Confirm, then the password; or Cancel at either step. */
async function answerSign(popup, how = 'approve') {
  const state = { url: popup.url(), text: (await bodyText(popup)).slice(0, 700) };
  if (how === 'cancel') {
    await popup.getByTestId('dapp-connector-secondary-button').click();
    return state;
  }
  await popup.getByTestId('dapp-connector-primary-button').click();
  await popup.getByTestId('authentication-prompt-input-value').waitFor({ timeout: 10_000 });
  if (how === 'cancel-at-password') {
    await popup.getByTestId('authentication-prompt-button-cancel').click();
    await popup.waitForTimeout(800);
    if (!popup.isClosed()) await popup.getByTestId('dapp-connector-secondary-button').click().catch(() => {});
    return state;
  }
  await popup.getByTestId('authentication-prompt-input-value').fill(PASSWORD);
  await popup.getByTestId('authentication-prompt-button-confirm').click();
  return state;
}

// --- calling the wallet from the page --------------------------------------------------------

/** In the page: run `fn(api, arg)`; `{ ok }` or `{ err }` with everything a thrown thing shows. */
const RUNNER = `async (fn, arg) => {
  const shape = (e) => ({ ctor: e?.constructor?.name, isError: e instanceof Error, name: e?.name, keys: e && typeof e === 'object' ? Object.keys(e) : [], code: e?.code, info: e?.info, message: e?.message, maxSize: e?.maxSize, json: (() => { try { return JSON.stringify(e); } catch { return 'unserialisable'; } })(), string: String(e) });
  try { const v = await fn(window.__api, arg); return { ok: v === undefined ? '(undefined)' : v === null ? '(null)' : v }; } catch (e) { return { err: shape(e) }; }
}`;
const rawCall = (page, fn, arg) => page.evaluate(`(${RUNNER})(${fn.toString()}, ${JSON.stringify(arg ?? null)})`);
/** A call that should answer by itself. A wallet that never answers is recorded, not waited for. */
const call = (page, fn, arg) => Promise.race([rawCall(page, fn, arg), sleep(20_000).then(() => ({ pending: 'no answer after 20 s' }))]);
const describeApi = (api) => ({
  keys: Object.keys(api),
  experimental: api.experimental ? Object.keys(api.experimental) : null,
  cip104: api.cip104 ? Object.keys(api.cip104) : null,
  cip95: api.cip95 ? Object.keys(api.cip95) : null,
  cip142: api.cip142 ? Object.keys(api.cip142) : null,
});

/** A call that may open a Lace window: `answer(popup)` deals with it. Returns `{ result, window }`. */
async function interactive(page, fn, arg, answer) {
  let pending;
  const popup = await laceWindow(async () => { pending = rawCall(page, fn, arg); }, 7000);
  const window = popup ? await answer(popup).catch((e) => ({ driverError: e.message })) : null;
  const result = await Promise.race([pending, sleep(25_000).then(() => ({ pending: 'no answer after 25 s' }))]);
  if (popup && !popup.isClosed()) await popup.close().catch(() => {});
  log(`   ${String(fn).replace(/\s+/g, ' ').slice(0, 70)} → window ${popup ? popup.url().split('#/')[1] : 'none'}; ${JSON.stringify(result).slice(0, 200)}`);
  return { result, window: window ? { opened: true, ...window } : { opened: false } };
}

/** What a DataSignature is made of, and whether this server's verifier takes it. */
function inspectSignature(sig, addressHex) {
  if (!sig || typeof sig.signature !== 'string') return null;
  const out = { signatureHex: sig.signature, keyHex: sig.key };
  const sign1 = decodeCbor(Buffer.from(sig.signature, 'hex'));
  const key = decodeCbor(Buffer.from(sig.key, 'hex'));
  const show = (v) => (v instanceof Uint8Array ? `h'${Buffer.from(v).toString('hex')}'` : v instanceof Map ? Object.fromEntries([...v].map(([k, x]) => [String(k), show(x)])) : Array.isArray(v) ? v.map(show) : typeof v === 'bigint' ? Number(v) : v);
  if (sign1.ok) {
    const value = sign1.value;
    const tagged = !Array.isArray(value) && value?.tag !== undefined;
    const items = tagged ? value.value : value;
    out.sign1 = { tagged, tag: tagged ? value.tag : null, firstByte: sig.signature.slice(0, 2) };
    if (Array.isArray(items)) {
      const header = items[0] instanceof Uint8Array ? decodeCbor(items[0]) : null;
      out.sign1.protectedHex = items[0] instanceof Uint8Array ? Buffer.from(items[0]).toString('hex') : null;
      out.sign1.protected = header?.ok ? show(header.value) : null;
      out.sign1.protectedKeyOrder = header?.ok && header.value instanceof Map ? [...header.value.keys()].map(String) : null;
      out.sign1.unprotected = show(items[1]);
      out.sign1.payload = items[2] instanceof Uint8Array ? Buffer.from(items[2]).toString('utf8') : items[2];
      out.sign1.signatureBytes = items[3] instanceof Uint8Array ? items[3].length : null;
    }
  } else out.sign1 = { error: sign1.error.message };
  out.coseKey = key.ok ? { fields: show(key.value), keyOrder: key.value instanceof Map ? [...key.value.keys()].map(String) : null } : { error: key.error.message };
  const decoded = decodeDataSignature(sig);
  out.ourDecoder = decoded.ok ? 'accepted' : `refused: ${decoded.error.message}`;
  if (decoded.ok) {
    out.ed25519Verifies = verifyEd25519(decoded.value.publicKey, decoded.value.signedBytes, decoded.value.signature);
    out.headerAddressHex = Buffer.from(decoded.value.address).toString('hex');
    out.headerAddressIsTheOneAsked = addressHex ? out.headerAddressHex === addressHex : null;
    out.publicKeyHex = Buffer.from(decoded.value.publicKey).toString('hex');
    out.publicKeyIsStakeKey = out.publicKeyHex === EXPECTED.stakePublicKeyHex;
  }
  return out;
}

// --- the phases ------------------------------------------------------------------------------

async function sitePage(urlPath = '/signin') {
  const page = await context.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) log('   page console:', m.text().slice(0, 200)); });
  await page.goto(baseUrl + urlPath, { waitUntil: 'networkidle' });
  return page;
}
const laceButton = (page) => page.locator('button.wallet-pick', { hasText: /lace/i }).first();
const pageError = (page) => page.locator('.wallet-error').innerText().catch(() => '');
/** Click Lace in the site's wallet list and answer what Lace opens: the connect window (if any), then sign windows. */
async function pickLace(page, { sign = 'approve', connect = true, states = [] } = {}) {
  const trail = [];
  let popup = await laceWindow(() => laceButton(page).click());
  for (let i = 0; popup && i < 4; i += 1) {
    const kind = popup.url().split('#/')[1];
    trail.push(kind);
    await shot(popup, `lace-${kind}-${Date.now() % 100000}`);
    const next = context.waitForEvent('page', { predicate: (p) => p.url().includes('#/cardano-dapp-'), timeout: 9000 }).catch(() => null);
    if (kind === 'cardano-dapp-connect') states.push(await answerConnect(popup, connect));
    else states.push(await answerSign(popup, sign));
    popup = await next;
    if (popup) await popup.waitForTimeout(3500);
  }
  await page.waitForTimeout(2500);
  return trail;
}

/** Lace locks when the browser closes: the first connection of a later run meets it locked. */
async function phaseLocked() {
  log('\n== locked: Lace has not been unlocked since the browser started');
  const page = await sitePage();
  const states = [];
  const trail = await pickLace(page, { connect: false, states });
  const message = await pageError(page);
  await shot(page, 'site-locked-then-cancelled');
  note('locked Lace: its window asks for the password, and cancelling there is reported as declined', states[0]?.askedPassword === true && /declined/i.test(message), `asked for the password: ${states[0]?.askedPassword}; page: ${JSON.stringify(message)}; Lace windows: ${trail.join(', ')}`);
  await page.close();
}

async function phaseMainnet(startedAs) {
  log('\n== mainnet: Lace on Mainnet, the site on a test network');
  await setNetwork(false);
  const page = await sitePage();
  const trail = await pickLace(page);
  const message = await pageError(page);
  await shot(page, 'site-wrong-network');
  note('wrong network is said before anything is signed', /Mainnet/.test(message) && !trail.includes('cardano-dapp-sign-data'), `${JSON.stringify(message)} (Lace windows: ${trail.join(', ') || 'none'}; Lace started ${startedAs})`);
  await page.close();
}

async function phaseCapture(startedAs) {
  log('\n== capture: raw CIP-30 behaviour');
  const out = { wallet: 'Lace', version: JSON.parse(readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version, capturedAt: new Date().toISOString(), network: 'Preprod', laceStartedAs: startedAs, origin: baseUrl, expected: EXPECTED };
  const page = await sitePage('/help');

  out.provider = await page.evaluate(() => Object.fromEntries(Object.entries(window.cardano ?? {}).map(([k, w]) => [k, { name: w?.name, apiVersion: w?.apiVersion, supportedExtensions: w?.supportedExtensions, iconPrefix: String(w?.icon).slice(0, 48), iconLength: String(w?.icon).length, keys: Object.keys(w ?? {}), frozen: Object.isFrozen(w) }])));
  out.isEnabledBeforeEnable = await call(page, () => window.cardano.lace.isEnabled());

  // A declined connection, from an origin Lace has not met (the same server by its other name): Lace
  // remembers a site by origin, on every network, so this origin may already be let in.
  const fresh = await context.newPage();
  await fresh.goto(`${baseUrl.replace('localhost', '127.0.0.1')}/help`, { waitUntil: 'networkidle' });
  out.freshOrigin = { origin: new URL(fresh.url()).origin };
  out.freshOrigin.enableDeclined = await interactive(fresh, () => window.cardano.lace.enable(), null, (p) => answerConnect(p, false));
  out.freshOrigin.isEnabledAfterDecline = await call(fresh, () => window.cardano.lace.isEnabled());
  out.freshOrigin.enableAgainAfterDecline = await interactive(fresh, () => window.cardano.lace.enable().then(() => 'resolved'), null, (p) => answerConnect(p, false));
  // By now (seconds after the no) Lace asks again on the same page: the refusal without a window lasts about
  // a second. The `declines` phase measures that; here, only that a window does come, with no reload.
  out.freshOrigin.enableSecondsLater = await interactive(fresh, () => window.cardano.lace.enable().then(() => 'resolved'), null, (p) => answerConnect(p, false));
  await sleep(3000);
  await fresh.reload({ waitUntil: 'networkidle' });
  out.freshOrigin.enableAfterReload = await interactive(fresh, () => window.cardano.lace.enable().then(() => 'resolved'), null, (p) => answerConnect(p, false));
  await fresh.close();

  // The connection the site asks for (with the CIP-104 extension), then the variants.
  out.enableFirst = await interactive(page, () => window.cardano.lace.enable().then(() => 'resolved'), null, (p) => answerConnect(p, true));
  const enable104 = `async () => { const api = await window.cardano.lace.enable({ extensions: [{ cip: 104 }] }); window.__api = api; return (${describeApi.toString()})(api); }`;
  out.enableWithCip104 = await interactive(page, enable104, null, (p) => answerConnect(p, true));
  out.isEnabledAfterEnable = await call(page, () => window.cardano.lace.isEnabled());
  out.enableUnknownExtension = await interactive(page, `async () => (${describeApi.toString()})(await window.cardano.lace.enable({ extensions: [{ cip: 9999 }] }))`, null, (p) => answerConnect(p, true));
  out.enablePlain = await interactive(page, `async () => (${describeApi.toString()})(await window.cardano.lace.enable())`, null, (p) => answerConnect(p, true));
  out.enableReturnsSameObject = await call(page, async (a) => (await window.cardano.lace.enable()) === a);

  const reads = {
    getExtensions: (a) => a.getExtensions(),
    getNetworkId: (a) => a.getNetworkId(),
    getNetworkMagic: (a) => a.cip142?.getNetworkMagic?.(),
    getRewardAddresses: (a) => a.getRewardAddresses(),
    getUsedAddresses: (a) => a.getUsedAddresses(),
    getUsedAddressesPage0: (a) => a.getUsedAddresses({ page: 0, limit: 5 }),
    getUsedAddressesPage9: (a) => a.getUsedAddresses({ page: 9, limit: 5 }),
    getUnusedAddresses: (a) => a.getUnusedAddresses(),
    getChangeAddress: (a) => a.getChangeAddress(),
    getBalance: (a) => a.getBalance(),
    getUtxos: (a) => a.getUtxos(),
    getUtxosPage5: (a) => a.getUtxos(undefined, { page: 5, limit: 10 }),
    getUtxosAmountItCannotCover: (a) => a.getUtxos('1a3b9aca00'),
    getCollateral: (a) => a.getCollateral(),
    getCollateralAmount: (a) => a.getCollateral({ amount: '1a004c4b40' }),
    experimentalGetCollateral: (a) => a.experimental.getCollateral(),
    experimentalGetAccountPub: (a) => a.experimental.getAccountPub(),
    cip104GetAccountPub: (a) => a.cip104.getAccountPub(),
    cip95GetPubDRepKey: (a) => a.cip95.getPubDRepKey(),
    cip95GetRegisteredPubStakeKeys: (a) => a.cip95.getRegisteredPubStakeKeys(),
    cip95GetUnregisteredPubStakeKeys: (a) => a.cip95.getUnregisteredPubStakeKeys(),
  };
  out.reads = {};
  for (const [name, fn] of Object.entries(reads)) {
    out.reads[name] = await call(page, fn);
    log(`   ${name}: ${JSON.stringify(out.reads[name]).slice(0, 160)}`);
  }
  const reward = out.reads.getRewardAddresses.ok?.[0];
  const change = out.reads.getChangeAddress.ok;
  out.addressesMatchOurKeyCode = { reward: reward === EXPECTED.rewardAddressHex, payment: change === EXPECTED.paymentAddressHex };
  note('Lace derives the addresses our own key code derives', out.addressesMatchOurKeyCode.reward && out.addressesMatchOurKeyCode.payment, `${reward} / ${change}`);

  // signData: the four ways to name an address, then the refusals.
  out.signData = {};
  const sign = (address, how = 'approve') => interactive(page, (a, [addr, payload]) => a.signData(addr, payload), [address, hex('hello')], (p) => answerSign(p, how));
  for (const [name, address, addressHex] of [['rewardHex', reward, reward], ['paymentHex', change, change], ['rewardBech32', EXPECTED.rewardAddress, reward], ['paymentBech32', EXPECTED.paymentAddress, change]]) {
    const r = await sign(address);
    out.signData[name] = { ...r, inspected: inspectSignature(r.result.ok, addressHex) };
    note(`signData(${name})`, Boolean(r.result.ok?.signature), r.result.ok ? `our decoder: ${out.signData[name].inspected.ourDecoder}; verifies: ${out.signData[name].inspected.ed25519Verifies}` : JSON.stringify(r.result.err ?? r.result));
  }
  out.signData.declined = await sign(reward, 'cancel');
  out.signData.declinedAtPassword = await sign(reward, 'cancel-at-password');
  out.signData.addressNotOurs = await sign(`e0${'8e'.repeat(28)}`, 'cancel');
  out.signData.emptyPayload = await interactive(page, (a, addr) => a.signData(addr, ''), reward, (p) => answerSign(p, 'cancel'));
  out.signData.payloadNotHex = await interactive(page, (a, addr) => a.signData(addr, 'hello'), reward, (p) => answerSign(p, 'cancel'));

  // signTx: an input Lace does not own; with and without one of its keys named as a required signer.
  const paymentKeyHash = EXPECTED.paymentAddressHex.slice(2, 58);
  const stranger = tx({ outputs: [{ address: EXPECTED.paymentAddress, assets: { lovelace: 2_000_000n } }] });
  const named = tx({ outputs: [{ address: EXPECTED.paymentAddress, assets: { lovelace: 2_000_000n } }], requiredSigners: [paymentKeyHash] });
  out.signTx = { txs: { notOurs: stranger, requiredSigner: named } };
  const signTx = (t, partial, how = 'approve') => interactive(page, (a, [h, p]) => a.signTx(h, p), [t.hex, partial], (p) => answerSign(p, how));
  out.signTx.notOursFull = await signTx(stranger, false);
  out.signTx.notOursPartial = await signTx(stranger, true);
  out.signTx.requiredSignerFull = await signTx(named, false);
  out.signTx.requiredSignerPartial = await signTx(named, true);
  out.signTx.declined = await signTx(named, true, 'cancel');
  out.signTx.notATransaction = await interactive(page, (a) => a.signTx('00', false), null, (p) => answerSign(p, 'cancel'));
  for (const k of ['notOursFull', 'notOursPartial', 'requiredSignerFull', 'requiredSignerPartial']) {
    const w = out.signTx[k].result.ok;
    if (typeof w === 'string') out.signTx[k].witnessSet = { hex: w, startsWith: w.slice(0, 12), vkeysUnderTag258: /^a100d90102/.test(w), definiteArray: /^a1008[1-9]/.test(w) };
  }
  out.submitTxUnsigned = await call(page, (a, h) => a.submitTx(h), stranger.hex);

  // A reload: is the permission remembered, and does isEnabled say so?
  await page.reload({ waitUntil: 'networkidle' });
  out.afterReload = { isEnabled: await call(page, () => window.cardano.lace.isEnabled()) };
  out.afterReload.enable = await interactive(page, `async () => { const api = await window.cardano.lace.enable(); window.__api = api; return 'resolved'; }`, null, (p) => answerConnect(p, true));
  out.afterReload.isEnabledAfterEnable = await call(page, () => window.cardano.lace.isEnabled());
  out.afterReload.getNetworkId = await call(page, (a) => a.getNetworkId());

  mkdirSync(CAPTURES, { recursive: true });
  writeFileSync(path.join(CAPTURES, 'lace.json'), `${JSON.stringify(out, (k, v) => (typeof v === 'bigint' ? v.toString() : v), 2)}\n`);
  note('capture written', true, path.relative(ROOT, path.join(CAPTURES, 'lace.json')));
  await page.close();
}

/** How Lace's own windows are told apart and answered, for the walk both real wallets share (real-journey.mjs). */
const laceAdapter = {
  sharesAccountKey: false,
  signsOnDevNetwork: true,
  // Lace's connect window does not give up by itself: it is left for this long, then closed.
  unansweredWaitMs: 40_000,
  classify(url) {
    if (url.includes('#/cardano-dapp-connect')) return 'connect';
    if (url.includes('#/cardano-dapp-sign-data')) return 'signData';
    if (url.includes('#/cardano-dapp-sign-tx')) return 'signTx';
    return null;
  },
  async answer(popup, kind, how) {
    await popup.waitForTimeout(3500);
    await shot(popup, `lace-${kind}-${how}`);
    if (kind === 'connect') return answerConnect(popup, how === 'approve');
    return answerSign(popup, how === 'approve' ? 'approve' : 'cancel');
  },
  /**
   * How long Lace takes to refuse without asking, measured in the page as wallet.mjs measures it. Three
   * tries only: it refuses like this for about a second, and after that enable() opens its window again.
   */
  async afterFirstDecline({ page, windowsSince, check }) {
    const t0 = Date.now();
    const stray = context.waitForEvent('page', { predicate: (p) => p.url().includes('#/cardano-dapp-'), timeout: 4000 }).catch(() => null);
    const refusals = await page.evaluate(async () => {
      const out = [];
      for (let i = 0; i < 3; i += 1) {
        const precise = performance.now();
        const answer = await Promise.race([
          window.cardano.lace.enable().then(() => ({ ok: true }), (e) => ({ preciseMs: Math.round((performance.now() - precise) * 10) / 10, code: e?.code, info: e?.info })),
          new Promise((resolve) => { setTimeout(() => resolve({ pending: true }), 400); }),
        ]);
        out.push(answer);
        if (answer.pending) break;
      }
      return out;
    });
    if (refusals.some((r) => r.pending)) { const w = await stray; if (w) { await w.waitForTimeout(3000); await answerConnect(w, false).catch(() => {}); } }
    const windows = windowsSince(t0);
    const times = refusals.map((r) => r.preciseMs).filter((n) => typeof n === 'number');
    check('A2. for a moment after the no, Lace refuses at once, with no window: measured', times.length >= 1 && Math.max(...times) < 300,
      `refusals took ${times.join(', ')} ms (the site calls anything under 300 ms "not a person"); answers ${JSON.stringify(refusals)}; windows opened meanwhile: ${windows.join(', ') || 'none'}`);
    await sleep(1500);
    return { refusals, windows };
  },
};

async function phaseJourney(startedAs) {
  log('\n== journey: the site as it is now, as a person with Lace');
  const version = JSON.parse(readFileSync(path.join(EXTENSION, 'manifest.json'), 'utf8')).version;
  await realJourney({
    context,
    base: () => baseUrl,
    label: 'Lace',
    key: 'lace',
    expected: EXPECTED,
    adapter: laceAdapter,
    check: note,
    log,
    shot: (page, name) => shot(page, `now-${name}`),
    save: (J) => writeFileSync(path.join(CAPTURES, 'lace-journey.json'), `${JSON.stringify({ version, laceStartedAs: startedAs, ...J, checks: seen }, null, 2)}\n`),
    restartServer,
  });
}

/**
 * What Lace does after a no, step by step: on the same page, after a reload, after a wait, in a new
 * tab. Written to .tools/wallets/captures/lace-declines.json. Each try: how long enable() took, whether
 * a window came (cancelled here each time), and what it answered.
 */
async function phaseDeclines() {
  log('\n== declines: what Lace does after its connect window is declined');
  const out = { wallet: 'Lace', at: new Date().toISOString(), runs: [] };
  const timed = () => { const t = performance.now(); return window.cardano.lace.enable().then(() => ({ resolved: true, ms: Math.round(performance.now() - t) }), (e) => ({ code: e?.code, info: e?.info, ms: Math.round(performance.now() - t) })); };
  const tryEnable = async (page, label, steps) => {
    let pending;
    const popup = await laceWindow(async () => { pending = page.evaluate(`(${timed.toString()})()`); }, 6000);
    if (popup) await answerConnect(popup, false).catch(() => {});
    const result = await Promise.race([pending, sleep(15_000).then(() => ({ pending: 'no answer after 15 s' }))]);
    if (popup && !popup.isClosed()) await popup.close().catch(() => {});
    steps.push({ step: label, window: Boolean(popup), ...result });
    log(`   ${label}: window ${Boolean(popup)}; ${JSON.stringify(result)}`);
  };
  /** After a no: ask again every `gap` ms until Lace opens its window again. How long was it refusing? */
  const untilItAsks = async (page, steps, gap) => {
    let pending;
    let popup = await laceWindow(async () => { pending = page.evaluate(`(${timed.toString()})()`); }, 6000);
    const closed = popup.waitForEvent('close').then(() => Date.now());
    await answerConnect(popup, false);
    await pending;
    const declinedAt = Date.now();
    const refused = [];
    const opened = context.waitForEvent('page', { predicate: (p) => p.url().includes('#/cardano-dapp-'), timeout: 30_000 }).catch(() => null);
    for (;;) {
      const askedAt = Date.now() - declinedAt;
      pending = page.evaluate(`(${timed.toString()})()`);
      const answer = await Promise.race([pending, sleep(1500).then(() => null)]);
      if (!answer) { // no quick answer: its window is coming
        popup = await opened;
        if (popup) { await popup.waitForTimeout(2500); await answerConnect(popup, false).catch(() => {}); }
        await Promise.race([pending, sleep(10_000)]);
        steps.push({ gapMs: gap, refusedWithoutWindowAtMs: refused, askedAgainAtMs: askedAt, windowClosedAtMs: (await Promise.race([closed, sleep(100).then(() => null)])) - declinedAt });
        log(`   every ${gap} ms: refused without a window at ${refused.join(', ') || '-'} ms after the no; asked again at ${askedAt} ms`);
        return;
      }
      refused.push(askedAt);
      await sleep(gap);
    }
  };
  for (const [name, origin, plan] of [
    ['how long it refuses, asked every 400 ms', baseUrl, async (page, steps) => {
      for (let i = 0; i < 3; i += 1) { await untilItAsks(page, steps, 400); await sleep(8000); }
    }],
    ['how long it refuses, asked once after a set wait', baseUrl.replace('localhost', '127.0.0.1'), async (page, steps) => {
      for (const wait of [1000, 2000, 3000, 5000]) {
        let pending;
        const popup = await laceWindow(async () => { pending = page.evaluate(`(${timed.toString()})()`); }, 6000);
        await answerConnect(popup, false);
        await pending;
        await sleep(wait);
        const again = context.waitForEvent('page', { predicate: (p) => p.url().includes('#/cardano-dapp-'), timeout: 5000 }).catch(() => null);
        pending = page.evaluate(`(${timed.toString()})()`);
        const answer = await Promise.race([pending, sleep(1500).then(() => null)]);
        const next = answer ? null : await again;
        if (next) { await next.waitForTimeout(2500); await answerConnect(next, false).catch(() => {}); await Promise.race([pending, sleep(10_000)]); }
        steps.push({ waitedMs: wait, window: Boolean(next), answer });
        log(`   one try ${wait} ms after the no: window ${Boolean(next)}; ${JSON.stringify(answer)}`);
        await sleep(8000);
      }
    }],
  ]) {
    const page = await context.newPage();
    await page.goto(`${origin}/help`, { waitUntil: 'networkidle' });
    const steps = [];
    await plan(page, steps).catch((e) => steps.push({ driverError: e.message }));
    out.runs.push({ name, origin, steps });
    await page.close();
  }
  writeFileSync(path.join(CAPTURES, 'lace-declines.json'), `${JSON.stringify(out, null, 2)}\n`);
  note('declines written', true, path.relative(ROOT, path.join(CAPTURES, 'lace-declines.json')));
}

// --- run -------------------------------------------------------------------------------------

try {
  await developerMode();
  const startedAs = await openLace();
  log(`Lace ${startedAs}; site at ${baseUrl}; phases: ${phases.join(', ')}`);
  if (startedAs === 'locked') await phaseLocked();
  if (phases.includes('mainnet')) {
    await phaseMainnet(startedAs);
    await setNetwork(true);
  }
  // Before anything lets this origin in.
  if (phases.includes('declines')) await phaseDeclines();
  // The journey first: it needs an origin Lace has not let in yet, and the capture lets this one in.
  if (phases.includes('journey')) await phaseJourney(startedAs);
  if (phases.includes('capture')) await phaseCapture(startedAs);
} catch (error) {
  note('the driver ran to the end', false, error.stack?.split('\n').slice(0, 4).join(' | '));
  for (const [i, p] of context.pages().entries()) await shot(p, `failure-${i}`);
}
const failed = seen.filter((s) => !s.ok);
log(`\n${seen.length - failed.length} ok, ${failed.length} failed. Screenshots: ${path.relative(ROOT, SHOTS)}`);
await finish(failed.length ? 1 : 0);
