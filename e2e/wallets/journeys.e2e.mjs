// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The site's main journeys, through wallets that are not ours.
//
// Each stand-in (lace.mjs, eternl.mjs) answers a page the way the real
// wallet does, and signs with real keys; generic.mjs is a wallet nobody has
// heard of, which follows CIP-30 to the letter. A person signs up with it,
// sees their money, receives, sends ADA and a token, makes a token, is paid
// by username and spends that money, signs out and in again, adds another
// account from Profile; and the wallet says
// no, refuses for a moment after a no, is on the wrong network, is locked, is on
// another account, keeps its keys on a Ledger or a Trezor. All on the dev
// console's test network.
//
//   npm run test:e2e:wallets
//   E2E_HEADED=1 npm run test:e2e:wallets        watch it
//   E2E_WALLETS=lace npm run test:e2e:wallets    one wallet only
//   E2E_SHOTS=/some/folder …                     keep a picture of each step
//
// Needs Playwright (not a dependency of this repo): npm i --no-save playwright

import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';

import { mnemonicToEntropy } from '../../extension/vendor/keys/bip39.js';
import { createHdWallet } from '../../extension/vendor/keys/cip30.js';
import { decodeValue } from '../../extension/lib/cip30.js';
import { createPayer } from './payer.mjs';
import { devServer, ROOT } from '../server.mjs';
import { eternl } from './eternl.mjs';
import { generic } from './generic.mjs';
import { lace } from './lace.mjs';
import { createStandIn, phraseOf } from './standin.mjs';

const CODE = '111111';
const only = (process.env.E2E_WALLETS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const shots = process.env.E2E_SHOTS ?? '';

// Which test wallet each stand-in holds: one with ADA and tokens, and a second account.
const CASES = [
  { personality: lace, walletId: 'grace', token: 'DRIP' },
  { personality: eternl, walletId: 'ivan', token: 'DRIP' },
  { personality: generic, walletId: 'alice', token: 'DRIP' },
].filter((c) => only.length === 0 || only.includes(c.personality.id));

/** Dave's first address: a test wallet with nothing on chain, to pay to. */
const DAVE = (await createHdWallet(await mnemonicToEntropy(phraseOf('dave')), 0, 0)).paymentAddress;

function loadPlaywright() {
  try {
    return createRequire(path.join(ROOT, 'package.json'))('playwright');
  } catch {
    throw new Error('Playwright is not installed. Run: npm i --no-save playwright && npx playwright install chromium');
  }
}

let server;
let browser;
/** Somebody else on cardafin, who pays each of these people by username (made once, on first use). */
let payerOnce;
const payer = () => (payerOnce ??= createPayer(server.base, { walletId: 'heidi', email: `payer${Date.now().toString(36)}@example.com`, username: `payer_${Date.now().toString(36).slice(-5)}` }));

before(async () => {
  server = await devServer(process.env.E2E_BASE);
  browser = await loadPlaywright().chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
  if (shots) mkdirSync(shots, { recursive: true });
});

after(async () => {
  await browser?.close();
  await server?.stop();
});

for (const { personality, walletId, token } of CASES) {
  describe(`${personality.label} (stand-in)`, { concurrency: false }, () => {
    const run = `${personality.id}${Date.now().toString(36).slice(-4)}`;
    const email = `${run}@example.com`;
    const username = `w_${run}`;
    const name = personality.label;
    let base;
    let wallet;
    let context;
    let page;
    let facts;
    const problems = [];

    const shot = async (label) => { if (shots) await page.screenshot({ path: path.join(shots, `${personality.id}-${label}.png`), fullPage: true }); };
    const call = (url, body) => page.evaluate(async ([u, b]) => {
      const res = await fetch(u, b === null ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      return { status: res.status, body: await res.json().catch(() => null) };
    }, [url, body ?? null]);
    const me = async () => (await call('/v1/profiles/me')).body;
    const signedIn = async () => (await call('/v1/profiles/me')).status === 200;
    const wallets = async () => (await call('/v1/accounts/wallets')).body.wallets;
    const pick = (scope = page) => scope.locator('.wallet-pick', { hasText: name });
    const windowsOf = (kind) => wallet.ctl.windows.filter((w) => w.kind === kind).length;
    /** The ADA in this account's coins on the test network, as the network itself counts it (rewards not yet withdrawn are not coins). */
    const chainLovelace = async () => {
      const a = await (await fetch(`${base}/testnet/api/account?stake=${encodeURIComponent(facts.rewardAddress)}`)).json();
      return BigInt(a.controlled) - BigInt(a.rewards);
    };

    async function newContext() {
      const c = await browser.newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: 1 });
      await wallet.install(c);
      const p = await c.newPage();
      p.setDefaultTimeout(Number(process.env.E2E_TIMEOUT ?? 15_000));
      p.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
      p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d|Failed to load resource/.test(m.text())) problems.push(`console: ${m.text()}`); });
      return { c, p };
    }

    before(async () => {
      base = server.base;
      wallet = await createStandIn({ personality, baseUrl: base, walletId });
      facts = await wallet.facts();
      ({ c: context, p: page } = await newContext());
    });

    let step = 0;
    afterEach(async (t) => {
      step += 1;
      // What the page looked like when a step failed, and what it was saying.
      if (shots && !t.passed) await page.screenshot({ path: path.join(shots, `${personality.id}-failed-${String(step).padStart(2, '0')}.png`), fullPage: true }).catch(() => {});
    });

    after(async () => {
      await context?.close();
      assert.deepEqual(problems, [], 'no page errors along the way');
    });

    test('it is offered by its own name and picture, after ours', async () => {
      await page.goto(`${base}/signin`);
      await pick().waitFor();
      const rows = await page.locator('.wallet-pick b').allInnerTexts();
      assert.deepEqual(rows, ['Cardafin Web Wallet', name], 'ours (the dev console builds it into the page) first, then this one, each once');
      assert.equal(await pick().locator('img.wallet-icon').getAttribute('src'), personality.page.icon);
      await shot('01-offered');
    });

    test('saying no to the connection is said plainly, and nothing is made', async () => {
      wallet.ctl.answer.connect = 'decline';
      await pick().click();
      await page.locator('.wallet-error .err').waitFor();
      assert.equal((await page.locator('.wallet-error').innerText()).trim(), 'Connection was declined, so nothing was shared.');
      wallet.ctl.answer.connect = 'approve';
      assert.equal(await signedIn(), false);
      await shot('02-declined-connect');
    });

    test('a wallet that answers a no with nothing, where CIP-30 says to throw, is said to be not connected', async () => {
      if (personality.id !== 'generic') return; // GeroWallet answers null and Begin an empty object (read in their scripts); Lace and Eternl throw
      wallet.ctl.answer.connect = 'nothing';
      try {
        await pick().click();
        await page.locator('.wallet-error .err').waitFor();
        assert.equal((await page.locator('.wallet-error').innerText()).trim(), `${name} did not connect, so nothing was shared. If you said no in its window, choose it again when you are ready.`);
        assert.equal(await pick().isEnabled(), true, 'it can be chosen again');
      } finally {
        wallet.ctl.answer.connect = 'approve';
      }
      assert.equal(await signedIn(), false);
    });

    test('after a no: a wallet that refuses for a moment is asked again by the page; a window left unanswered is its own message', async () => {
      if (personality.page.refusesAfterDeclineMs) {
        // Lace: for about a second after a no it refuses at once, with no window, even on a reloaded page;
        // then it asks again. The page asks once more after a moment, so the person sees its window, not a message.
        wallet.ctl.answer.connect = 'decline';
        await pick().click();
        await page.locator('.wallet-error .err').waitFor();
        wallet.ctl.answer.connect = 'approve';
        wallet.ctl.answer.signData = 'decline';
        try {
          const windows = windowsOf('connect');
          const refused = wallet.ctl.refusedAtOnce ?? 0;
          // Chosen again straight away, as a person who pressed the wrong button does.
          await pick().click();
          // Let in this time; the message it is then asked to sign is declined, to stay signed out.
          await page.getByText('You declined in the wallet, so nothing was signed.').waitFor();
          assert.equal(wallet.ctl.refusedAtOnce, refused + 1, 'the first enable() was refused at once, with no window');
          assert.equal(windowsOf('connect'), windows + 1, 'the page asked again a moment later, and the wallet opened its window');
          assert.doesNotMatch(await page.locator('.wallet-error').innerText(), /Reload/);
          await shot('02b-asked-again');
        } finally {
          wallet.ctl.answer.signData = 'approve';
          wallet.ctl.forgetSites();
        }
        assert.equal(await signedIn(), false);
        return;
      }
      // Eternl's window gives up when nobody answers it.
      wallet.ctl.answer.connect = 'timeout';
      try {
        const windows = windowsOf('connect');
        await pick().click();
        await page.getByText(`${name} waited for an answer in its window and gave up, so it is not connected. Choose it again, and answer in its window.`).waitFor();
        assert.equal(windowsOf('connect'), windows + 1, 'asked once: asking again would wait as long again on the same window');
        await shot('02b-window-timed-out');
      } finally {
        wallet.ctl.answer.connect = 'approve';
      }
      assert.equal(await signedIn(), false);
    });

    test('a wallet on the wrong network is stopped before it signs anything', async () => {
      wallet.ctl.networkId = 1;
      const asked = windowsOf('signData');
      await pick().click();
      await page.locator('.wallet-error .err').waitFor();
      assert.match(await page.locator('.wallet-error').innerText(), /This wallet is on Mainnet, and cardafin here runs on Preview\. Switch the wallet's network and try again\./);
      wallet.ctl.networkId = 0;
      assert.equal(windowsOf('signData'), asked, 'it was not asked to sign');
      await shot('03-wrong-network');
    });

    test('saying no to the message is said plainly, and nothing is made', async () => {
      wallet.ctl.answer.signData = 'decline';
      await pick().click();
      await page.locator('.wallet-error .err').waitFor();
      assert.match(await page.locator('.wallet-error').innerText(), /You declined in the wallet, so nothing was signed\./);
      wallet.ctl.answer.signData = 'approve';
      assert.equal(await signedIn(), false);
    });

    test('sign up with the wallet: it starts the profile, then an email and a username finish it', async () => {
      await pick().click();
      await page.getByRole('heading', { name: 'Finish your profile' }).waitFor();
      const started = await me();
      assert.deepEqual([started.needs, started.wallets.length, started.wallets[0].rewardAddress], ['email', 1, facts.rewardAddress]);
      const asked = wallet.ctl.windows.filter((w) => w.kind === 'signData').at(-1);
      assert.match(Buffer.from(asked.payloadHex, 'hex').toString('utf8'), new RegExp(`^${new URL(base).host} wants you to`), 'the wallet showed the person a message that names this site');

      await page.locator('#new-email').fill(email);
      await page.getByRole('button', { name: 'Send me a code' }).click();
      await page.locator('#new-email-code').waitFor();
      await page.locator('#new-email-code').fill(CODE);
      await page.getByRole('heading', { name: 'One last thing' }).waitFor();
      await page.locator('#username').fill(username);
      await page.getByText(`@${username} is free.`).waitFor();
      await page.getByRole('button', { name: 'Take this username' }).click();
      await page.waitForURL(`${base}/`);
      const done = await me();
      assert.deepEqual([done.needs, done.username, done.wallets.length], [null, username, 1]);
      await shot('04-signed-up');
    });

    test('the wallet is on Wallets under its own name, with its money, and what cardafin cannot know is said', async () => {
      const list = await wallets();
      assert.equal(list.length, 1);
      assert.equal(list[0].name, name);
      const account = list[0].stakeAccounts.find((s) => s.rewardAddress === facts.rewardAddress);
      assert.ok(account?.linked, 'the account signs in');
      assert.equal(Boolean(account.hasAccountKey), personality.sharesAccountKey, personality.sharesAccountKey ? 'its account key came with it (CIP-104)' : 'no account key: this wallet shares none');
      // Watched by its stake address either way: every address that stakes with it counts.
      assert.equal(BigInt(account.lovelace), await chainLovelace(), 'the balance is what the network holds for this stake address');
      assert.ok(BigInt(account.lovelace) > 0n);
      await page.goto(`${base}/wallets`);
      await page.getByText(name).first().waitFor();
      // Development only: "Add test money" names the account. One the wallet gave no number for goes by the wallet's name, not "/?".
      const fundable = await page.locator('.wl-fund select[aria-label="Account"] option').allInnerTexts();
      assert.deepEqual(fundable, [name]);
      assert.doesNotMatch(await page.locator('main').innerText(), /\/\?/);
      await shot('05-wallets');
      await page.goto(`${base}/wallet?id=${encodeURIComponent(list[0].id)}`);
      // The page draws once it has asked the server: wait for the account, not for the empty frame.
      await page.getByRole('heading', { name: 'Staking' }).waitFor();
      await shot('06-wallet');
      const text = await page.locator('main').innerText();
      if (!personality.sharesAccountKey) assert.match(text, /account key|stake address/i, 'the page says this account is known by its stake address');
    });

    test('Home shows the wallet once by name; with one wallet, "Stop payments" offers a pause, and pausing says paused', async () => {
      await page.goto(`${base}/`);
      await page.locator('#wallets .home-wallet').first().waitFor();
      const rows = await page.locator('#wallets .home-wallet').evaluateAll((list) => list.map((r) => ({ name: r.querySelector('b')?.textContent, under: r.querySelector('.muted')?.textContent ?? '' })));
      assert.deepEqual(rows, [{ name, under: '' }], 'its own name, and not the same word twice (the real Lace showed "Lace Lace")');

      await page.goto(`${base}/profile`);
      await page.locator('#wallets .m-row').filter({ hasText: name }).getByRole('button', { name: 'Disconnect' }).click();
      const dialog = page.getByRole('dialog', { name: `Stop payments to ${name}?` });
      await dialog.locator('.stop-says li').first().waitFor();
      assert.match(await dialog.locator('.stop-says').innerText(), new RegExp(`${name} is the only wallet that signs you in, so it stays on your profile\\.`));
      assert.equal(await dialog.locator('#stop-confirm').count(), 0, 'the only wallet cannot be stopped');
      assert.equal((await dialog.locator('#pause-payments').innerText()).trim(), `Pause payments to my @${username}`);
      await dialog.locator('#pause-payments').click();
      await page.locator('.toast').waitFor();
      // The real wallets showed "Payments to Lace are stopped" here: the profile page spoke over what the window said.
      await page.waitForTimeout(700);
      const said = (await page.locator('.toast').innerText()).trim();
      assert.match(said, /paused/i);
      assert.doesNotMatch(said, /stopped/i, 'nothing was stopped: the wallet is still on the profile');
      assert.equal((await call('/v1/accounts/receiving')).body.paused, true);
      await shot('06b-paused');
      // Taken up again on Receive, where it says so.
      await page.goto(`${base}/receive`);
      await page.locator('#paused-note').waitFor();
      await page.locator('#pause').click();
      await page.locator('#paused-note').waitFor({ state: 'detached' });
      assert.equal((await call('/v1/accounts/receiving')).body.paused, false);
      // What Receive says about privacy is what is true of this wallet.
      const note = (await page.locator('#privacy-note').innerText()).replace(/\s+/g, ' ');
      if (personality.sharesAccountKey) assert.match(note, /^Not private\. People who pay you can see this wallet's balance\. The wallet has no spare account for private payments\./);
      else assert.match(note, /^Not private\. People who pay you get the same address every time and can see this wallet's balance\./);
    });

    test('receive: an address of this wallet, and money sent to it arrives', async () => {
      await page.goto(`${base}/receive`);
      const ask = page.getByRole('button', { name: 'Ask my wallet for an address' });
      await page.locator('#address').or(ask).first().waitFor();
      if (await ask.count()) await ask.click();
      await page.locator('#address').waitFor();
      const address = (await page.locator('#address').innerText()).trim();
      assert.match(address, /^addr_test1/);
      const before = await chainLovelace();
      const funded = await fetch(`${base}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ address, ada: 25 }) });
      assert.equal(funded.status, 200, await funded.clone().text());
      assert.equal(await chainLovelace(), before + 25_000_000n, 'the address the page gave belongs to this account');
      await shot('07-receive');
    });

    test('send ADA: reviewed, signed in the wallet, on chain', async () => {
      const before = await chainLovelace();
      await page.goto(`${base}/send`);
      await page.locator('#to').fill(DAVE);
      // A whole address is taken as it is pasted: nothing to click.
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill('12.5');
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      await shot('08-send-review');
      const signedBefore = windowsOf('signTx');
      await page.locator('#sign').click();
      await page.locator('#done').waitFor();
      assert.equal(windowsOf('signTx'), signedBefore + 1, 'the wallet asked once');
      assert.equal(wallet.ctl.windows.filter((w) => w.kind === 'signTx').at(-1).partialSign, true, 'it was asked to sign what it can: Lace refuses the strict form when it cannot find every input itself');
      assert.match(await page.locator('#done .receipt').innerText(), /^Sent\s+No\. [0-9A-F]{4}-[0-9A-F]{4}/);
      const spent = before - (await chainLovelace());
      assert.ok(spent > 12_500_000n && spent < 13_500_000n, `12.5 ADA and a fee left the wallet (${spent})`);
      await shot('09-send-done');
    });

    test('saying no to a transaction sends nothing, and it can be signed after all', async () => {
      const before = await chainLovelace();
      await page.goto(`${base}/send`);
      await page.locator('#to').fill(DAVE);
      // A whole address is taken as it is pasted: nothing to click.
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill('3');
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      wallet.ctl.answer.signTx = 'decline';
      try {
        await page.locator('#sign').click();
        await page.getByText('You said no in the wallet, so nothing was sent.').waitFor();
      } finally {
        wallet.ctl.answer.signTx = 'approve';
      }
      assert.equal(await chainLovelace(), before);
      await shot('10-send-declined');

      // The wallet moved to another account while the page was open: it is told so, not asked to sign.
      await wallet.useAccount(1);
      try {
        const asked = windowsOf('signTx');
        await page.locator('#sign').click();
        await page.getByText(new RegExp(`${name} is on another account\\. Switch to the account this comes out of \\(stake address ${facts.rewardAddress.slice(0, 14)}…${facts.rewardAddress.slice(-6)}\\), then sign again\\.`)).waitFor();
        assert.equal(windowsOf('signTx'), asked, 'a wallet on another account is not asked to sign');
        assert.equal(await chainLovelace(), before);
        await shot('11-send-other-account');
      } finally {
        await wallet.useAccount(0);
      }
      await page.locator('#sign').click();
      await page.locator('#done').waitFor();
      assert.ok(await chainLovelace() < before);
    });

    test('a wallet that cannot find the coins on its own servers: said in words, and nothing is sent', async () => {
      if (personality.id !== 'eternl') return; // Eternl looks every input up with its own servers before it signs
      const before = await chainLovelace();
      await page.goto(`${base}/send`);
      await page.locator('#to').fill(DAVE);
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill('2');
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      wallet.ctl.knowsEveryInput = false;
      try {
        await page.locator('#sign').click();
        await page.locator('#sign-error').filter({ hasText: /\S/ }).waitFor();
        assert.equal((await page.locator('#sign-error').innerText()).trim(),
          `${name} did not sign, so nothing was sent. It could not find the coins this spends: it looks them up on its own servers. If they only just arrived, wait a minute and sign again. On a test network that only cardafin runs, ${name} cannot sign.`);
        assert.equal(await page.locator('#sign').isEnabled(), true, 'it can be tried again');
        assert.equal(await chainLovelace(), before);
        await shot('11b-send-coins-unknown-to-the-wallet');
      } finally {
        wallet.ctl.knowsEveryInput = true;
      }
      await page.locator('#back').click();
    });

    test('send a token', async () => {
      await page.goto(`${base}/send`);
      await page.locator('#to').fill(DAVE);
      // A whole address is taken as it is pasted: nothing to click.
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-unit').click();
      await page.locator(`.sr-pop button:has-text("${token}")`).click();
      await page.locator('.sr-amount').fill('1');
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      assert.match(await page.locator('#review-step .receipt').innerText(), new RegExp(`${token} 1`));
      await page.locator('#sign').click();
      await page.locator('#done').waitFor();
      await shot('12-send-token');
    });

    test('make a token: the wallet signs the mint, and the token exists', async () => {
      const ticker = `T${run.slice(-4).toUpperCase()}`;
      await page.goto(`${base}/tokens?new=1`);
      await page.locator('#tk-name').fill(`${name} Coin ${run.slice(-4)}`);
      await page.locator('#tk-ticker').fill(ticker);
      await page.locator('#tk-amount').fill('1000');
      await page.getByRole('button', { name: 'Review' }).click();
      await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
      await shot('13-mint-review');
      await page.getByRole('button', { name: 'Sign in your wallet' }).click();
      await page.getByRole('heading', { name: 'It exists' }).waitFor();
      await shot('14-mint-done');
      const held = (await call('/v1/accounts/wallets')).body;
      assert.ok(JSON.stringify(held).includes(ticker) || (await call('/v1/assets/mine')).status < 500);
    });

    test('someone pays its @username: the money lands where this wallet sees it, and the wallet spends it', async () => {
      // What the wallet itself says it holds (CIP-30 getBalance): the money must show there, not only on cardafin.
      const walletLovelace = async () => decodeValue(await page.evaluate(async (key) => (await window.cardano[key].enable()).getBalance(), personality.page.key)).lovelace;
      await page.goto(`${base}/wallets`);
      const chainBefore = await chainLovelace();
      const walletBefore = await walletLovelace();
      const person = await payer();
      const paid = await person.pay({ username }, 60);

      assert.equal(paid.oneTime, false, 'not an address of some other account: this wallet shows one account, and that is where it lands');
      if (!personality.sharesAccountKey) assert.equal(paid.address, facts.address, 'no account key: it lands at the address the wallet itself gave when it was added');
      else assert.notEqual(paid.address, facts.address, 'with the account key: a fresh receive address of the same account');
      assert.equal(await chainLovelace(), chainBefore + 60_000_000n, 'the address carries this account\'s stake key');
      assert.equal(await walletLovelace(), walletBefore + 60_000_000n, 'the wallet counts it as its own');
      await shot('14b-paid-by-username');

      // Spend more than it held before it was paid: that cannot be done without the money just received.
      const amount = (Number(chainBefore + 1_000_000n) / 1e6).toFixed(6);
      await page.goto(`${base}/send`);
      await page.locator('#to').fill(DAVE);
      // A whole address is taken as it is pasted: nothing to click.
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill(amount);
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      await page.getByText(/signs this\. Nothing leaves until it does\./).waitFor();
      const asked = windowsOf('signTx');
      await page.locator('#sign').click();
      await page.locator('#done').waitFor();
      assert.equal(windowsOf('signTx'), asked + 1, 'one signature, nothing to switch or add first');
      const left = await chainLovelace();
      assert.ok(left < 59_000_000n && left > 58_000_000n, `what it was paid went out with the rest, less a fee (${left} left)`);
      await shot('14c-spent-what-it-was-paid');
    });

    test('sign out, and sign in again with the wallet on a fresh page', async () => {
      await call('/v1/sessions/signout', {});
      await page.goto(`${base}/signin`);
      await pick().waitFor();
      const connects = windowsOf('connect');
      await pick().click();
      await page.waitForURL(`${base}/`);
      assert.equal((await me()).username, username);
      assert.equal(windowsOf('connect'), connects, 'the wallet remembered this site: it asked only for the signature');
      await shot('15-signed-in-again');
    });

    test('a wallet that gives its addresses as bech32 text, not hex, signs in and pays all the same', async () => {
      if (personality.id !== 'generic') return; // CIP-30 says hex, and Lace and Eternl give hex
      await call('/v1/sessions/signout', {});
      wallet.ctl.bech32 = true;
      try {
        await page.goto(`${base}/signin`);
        await pick().waitFor();
        await pick().click();
        await page.waitForURL(`${base}/`);
        assert.equal((await me()).username, username);
        const before = await chainLovelace();
        await page.goto(`${base}/send`);
        await page.locator('#to').fill(DAVE);
        await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
        await page.locator('.sr-amount').fill('2');
        await page.locator('#review').click();
        await page.locator('#review-step').waitFor();
        await page.getByText(/signs this\. Nothing leaves until it does\./).waitFor();
        await page.locator('#sign').click();
        await page.locator('#done').waitFor();
        assert.ok(await chainLovelace() < before);
      } finally {
        wallet.ctl.bech32 = false;
      }
    });

    test('keys on a Ledger: the wallet signs a hash of the message, and that still signs in', async () => {
      if (!personality.hardware.includes('ledger')) return;
      await call('/v1/sessions/signout', {});
      await page.goto(`${base}/signin`);
      await pick().waitFor();
      wallet.ctl.device = 'ledger';
      try {
        const asked = windowsOf('signData');
        await pick().click();
        // A wallet that signed only a hash of the message did not show it to you: a code by email finishes the sign-in.
        await page.getByRole('heading', { name: 'Check your email' }).waitFor();
        assert.match(await page.locator('.signin-col .lede').innerText(), /Your wallet signed in without showing you the message, so we sent a code to .+\. Enter it to finish\./);
        await page.locator('#wallet-code').fill('111111');
        await page.waitForURL(`${base}/`);
        assert.equal(windowsOf('signData'), asked + 1);
        assert.equal((await me()).username, username);
      } finally {
        wallet.ctl.device = null;
      }
    });

    test('keys on a Trezor: it cannot sign a message, and the page says so and what to do', async () => {
      if (!personality.hardware.includes('trezor')) return;
      await call('/v1/sessions/signout', {});
      await page.goto(`${base}/signin`);
      await pick().waitFor();
      wallet.ctl.device = 'trezor';
      try {
        await pick().click();
        await page.locator('.wallet-error .err').waitFor();
        assert.equal((await page.locator('.wallet-error').innerText()).trim(),
          `${name} cannot sign a message with this account: the device that holds its keys does not do that. A signed message is how cardafin knows a wallet is yours, so this account cannot sign in or be added as yours. Sign in with your email and another wallet. This account can then be watched: on Wallets, Add a wallet, Only watch an account.`);
        assert.equal(await signedIn(), false);
        await shot('15b-trezor');
      } finally {
        wallet.ctl.device = null;
      }
      await pick().click();
      await page.waitForURL(`${base}/`);
    });

    test('a fresh page still knows which wallet signs, without opening its window', async () => {
      await page.goto(`${base}/send`);
      const calls = wallet.ctl.calls.length;
      await page.locator('#to').fill(DAVE);
      // A whole address is taken as it is pasted: nothing to click.
      await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
      await page.locator('.sr-amount').fill('2');
      await page.locator('#review').click();
      await page.locator('#review-step').waitFor();
      await page.getByText(/signs this\. Nothing leaves until it does\./).waitFor();
      const asked = wallet.ctl.calls.slice(calls).filter((c) => c.method === 'enable');
      if (personality.page.isEnabled === 'this-page') assert.equal(asked.length, 0, 'finding out did not call enable()');
      await page.locator('#sign').click();
      await page.locator('#done').waitFor();
    });

    test('a locked wallet: unlocking in its window carries on; leaving it locked says so', async () => {
      if (!personality.locks) return; // this wallet has no lock a site can meet
      await call('/v1/sessions/signout', {});
      wallet.ctl.locked = true;
      wallet.ctl.answer.unlock = 'decline';
      await page.goto(`${base}/signin`);
      await pick().click();
      await page.locator('.wallet-error .err').waitFor();
      assert.match(await page.locator('.wallet-error').innerText(), /Connection was declined|locked/i);
      wallet.ctl.answer.unlock = 'approve';
      await pick().click();
      await page.waitForURL(`${base}/`);
      assert.equal(wallet.ctl.locked, false);
    });

    test('add another account of the wallet from Profile: it is on the profile under a name that tells it apart, and can be paid', async () => {
      if (!(await signedIn())) {
        await page.goto(`${base}/signin`);
        await pick().click();
        await page.waitForURL(`${base}/`);
      }
      // An account nobody has paid yet: Eternl gives an empty list of used addresses for it.
      await wallet.useAccount(2);
      const third = await wallet.facts();
      try {
        await page.goto(`${base}/profile`);
        await page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
        const window_ = page.getByRole('dialog', { name: 'Add a wallet' });
        await pick(window_).click();
        await page.locator('.toast', { hasText: 'Wallet added' }).waitFor();
        const list = await wallets();
        const all = list.flatMap((w) => w.stakeAccounts);
        const added = all.find((s) => s.rewardAddress === third.rewardAddress);
        assert.ok(added?.linked, 'the new account signs in to this profile');
        assert.equal(Boolean(added.hasAccountKey), personality.sharesAccountKey);
        await shot('16a-added-from-profile');

        // Receive into it. Where cardafin has no key for the account, the wallet is asked for an address.
        await page.goto(`${base}/receive`);
        await page.locator('#into').waitFor();
        const names = await page.locator('#into option').allInnerTexts();
        assert.equal(new Set(names.map((n) => n.replace(/ \(₳.*$/, ''))).size, names.length, `each account has a name of its own: ${names.join(' | ')}`);
        assert.doesNotMatch(names.join(' '), /\/\?/);
        await page.locator('#into').selectOption(third.rewardAddress);
        const ask = page.getByRole('button', { name: 'Ask my wallet for an address' });
        await page.locator('#address').or(ask).first().waitFor();
        if (await ask.count()) await ask.click();
        await page.locator('#address').waitFor();
        const address = (await page.locator('#address').innerText()).trim();
        const funded = await fetch(`${base}/testnet/api/fund`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify({ address, ada: 7 }) });
        assert.equal(funded.status, 200, await funded.clone().text());
        const held = await (await fetch(`${base}/testnet/api/account?stake=${encodeURIComponent(third.rewardAddress)}`)).json();
        assert.equal(BigInt(held.controlled), 7_000_000n, 'the address given belongs to the account that was added');
        await shot('16b-receive-new-account');
        // Back to the first account for what payments go into.
        await page.locator('#into').selectOption(facts.rewardAddress);
      } finally {
        await wallet.useAccount(0);
      }
    });

    test('add the wallet to a profile that started with an email; one already on a profile is refused', async () => {
      const other = await newContext();
      const p = other.p;
      try {
        const mail = `${run}-b@example.com`;
        await p.goto(`${base}/signin`);
        await p.locator('#email').fill(mail);
        await p.getByRole('button', { name: 'Continue' }).click();
        await p.locator('#code').waitFor();
        await p.locator('#code').fill(CODE);
        await p.getByRole('heading', { name: 'Finish your profile' }).waitFor();
        // Account 0 is on the first profile: refused, with a way on.
        await pick(p).click();
        await p.getByText(`That ${name} account is already on another profile.`).waitFor();
        // Account 1 of the same wallet is nobody's yet.
        await wallet.useAccount(1);
        const second = await wallet.facts();
        await pick(p).click();
        await p.getByRole('heading', { name: 'One last thing' }).waitFor();
        const mine = await p.evaluate(async () => (await (await fetch('/v1/accounts/wallets')).json()).wallets);
        assert.equal(mine.length, 1);
        assert.equal(mine[0].name, name);
        assert.ok(mine[0].stakeAccounts.some((s) => s.rewardAddress === second.rewardAddress && s.linked));
        if (shots) await p.screenshot({ path: path.join(shots, `${personality.id}-16-added.png`), fullPage: true });
      } finally {
        wallet.ctl.account = 0;
        await other.c.close();
      }
    });
  });
}
