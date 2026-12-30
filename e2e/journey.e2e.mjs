// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One long journey, two people, the real Cardafin Web Wallet (extension/) in
// each of their browsers, a fresh dev console between them:
//
//   Ana installs the wallet, creates one, signs up (email + wallet +
//   username), adds test money and sees it on Wallets. Ben does the same in
//   his own browser. Ana pays @ben with a note, approving in her wallet's
//   window. Ben sees it on Receive and in History, gets the email, opens
//   the receipt from it. Ben names Ana in his Address book, makes a token
//   (with decimals) on Tokens and pays her back with it. Ana offers that
//   token in a "Sell for a price" contract and Ben buys it. Ben sends
//   everything he has. Both sign out and sign in again with the wallet.
//
// After every step that moves money, every number a page shows is checked
// against the chain, to the lovelace: the rail, Wallets, the wallet's page,
// History and its totals, the receipt, the explorer; with Convert off and on.
//
//   npm run test:e2e                                  with the rest
//   node --test e2e/journey.e2e.mjs
//   JOURNEY_SHOTS=<folder>   pictures of each step, and a video of each window
//   E2E_BASE=http://…        a dev console that is already running (a fresh one)
//   E2E_HEADED=1             watch it
//
// Test wallets and made-up money only. Needs Playwright (npm i --no-save playwright).

import { connectChoices } from '../extension/e2e/driver.mjs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { ada, fiatText, qty } from '../web/kit.mjs';
import { CODE, startPerson } from './people.mjs';
import { devServer, freePort, ROOT } from './server.mjs';

const SHOTS = process.env.JOURNEY_SHOTS || undefined;
const ADA = 1_000_000n;

let server;
let base;
let ana;
let ben;
/** What each person must hold, worked out from what the pages and the wallet's windows said. */
const expected = { ana: 0n, ben: 0n };
const tx = {};
const txLunch = () => tx.lunch;

/** "₳12.345678" or "₳1,000.00" → lovelace. */
function lovelaceIn(text) {
  const m = /₳([\d,]+)\.(\d{2,6})/.exec(text);
  assert.ok(m, `an ADA amount in "${text}"`);
  return BigInt(m[1].replace(/,/g, '')) * ADA + BigInt(m[2].padEnd(6, '0'));
}
/** The amount on the line of a receipt that starts with `label`. */
function line(receipt, label) {
  const at = receipt.split('\n').map((l) => l.trim());
  const i = label instanceof RegExp ? at.findIndex((l) => label.test(l)) : at.indexOf(label);
  assert.ok(i >= 0, `a line "${label}" in:\n${receipt}`);
  return at[i + 1];
}

before(async () => {
  server = await devServer(process.env.E2E_BASE);
  base = server.base;
  const options = (name) => ({ name, shots: SHOTS, ...(SHOTS ? { video: path.join(SHOTS, 'video', name) } : {}) });
  [ana, ben] = await Promise.all([startPerson(base, options('ana')), startPerson(base, options('ben'))]);
});

let shopServer;
after(async () => {
  shopServer?.kill();
  await ana?.close();
  await ben?.close();
  await server?.stop();
  if (SHOTS) process.stdout.write(`pictures and video: ${SHOTS}\n`);
});

/** Everything a person's pages say they hold, against the chain. */
async function reconcile(person, want, label) {
  const page = person.page;
  const overview = await person.get('/v1/accounts/wallets');
  const lovelace = BigInt(overview.portfolio.lovelace);
  assert.equal(lovelace, want, `${person.name}, ${label}: holds ${lovelace}, and the pages so far add up to ${want}`);

  // The chain itself, address by address, through the explorer.
  let onChain = 0n;
  for (const w of overview.wallets) {
    const view = await person.get(`/v1/accounts/wallet?id=${encodeURIComponent(w.id)}`);
    for (const a of view.stakeAccounts) {
      const rows = [...Object.values(a.addresses).flat(), ...a.elsewhere].filter((r) => r.used);
      for (const r of rows) onChain += BigInt((await person.get(`/v1/explorer/address?address=${r.address}`)).balance.lovelace ?? 0);
    }
  }
  assert.equal(onChain, want, `${person.name}, ${label}: the explorer's addresses add up to the same`);

  // History: everything in, less everything out and every fee, is what is held.
  const history = await person.get('/v1/accounts/history');
  let sum = 0n;
  for (const i of history.items) {
    // A step of a contract cardafin keeps itself (Dev) is a row in Activity, and moved nothing in or out of a wallet.
    if (i.kind === 'contract') continue;
    const moved = BigInt(i.amounts?.lovelace ?? 0) + BigInt(i.carried ?? 0);
    if (i.direction === 'in') sum += moved;
    else if (i.direction === 'out') sum -= moved + BigInt(i.fee ?? 0);
    else sum -= BigInt(i.fee ?? 0);
  }
  assert.equal(sum, want, `${person.name}, ${label}: History adds up to what is held`);

  for (const convert of [false, true]) {
    // Home (the old /wallets address still shows it). "Lead with your currency" is in the menu under your initial.
    await page.goto(`${base}/wallets`);
    await setConvert(page, convert);
    const rate = (await person.get('/v1/rates')).ada.USD;
    const fiat = fiatText((Number(lovelace) / 1e6) * rate, 'USD');
    // The big number: everything you hold; under it, the same in the other of ADA and your currency.
    await page.locator('#total').waitFor();
    await page.waitForLoadState('networkidle');
    const total = (await page.locator('#total').innerText()).trim();
    const under = (await page.locator('#total-under').innerText()).trim();
    assert.equal(total, convert ? fiat.replace(/^[~≈]\s*/, '') : ada(lovelace), `${person.name}, ${label}: Home leads with ${convert ? fiat : ada(lovelace)} (it says: ${total})`);
    assert.equal(under, convert ? ada(lovelace) : fiat, `${person.name}, ${label}: and says ${convert ? ada(lovelace) : fiat} under it (it says: ${under})`);
    for (const w of overview.wallets) {
      const mine = BigInt(w.portfolio.lovelace);
      const shown = convert ? fiatText((Number(mine) / 1e6) * rate, 'USD') : ada(mine);
      const tile = (await page.locator('#wallets .home-wallet', { hasText: w.name }).first().innerText()).replace(/\s+/g, ' ');
      assert.ok(tile.startsWith(w.name) && tile.includes(shown), `${person.name}, ${label}: Home lists ${w.name} ${shown} (it says: ${tile})`);
    }
    assert.equal(overview.wallets.reduce((n, w) => n + BigInt(w.portfolio.lovelace), 0n), lovelace, `${person.name}, ${label}: the wallets add up to All wallets`);
    await person.shot(`reconcile-${label}-wallets-${convert ? 'convert' : 'ada'}`, page, { fullPage: true });

    // The wallet's own page.
    await page.goto(`${base}/wallet?id=${encodeURIComponent(overview.wallets[0].id)}`);
    await page.locator('.wp-side .items').waitFor();
    const wallet = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    const walletShown = convert ? fiatText((Number(BigInt(overview.wallets[0].portfolio.lovelace)) / 1e6) * rate, 'USD') : ada(overview.wallets[0].portfolio.lovelace);
    assert.ok(wallet.includes(walletShown), `${person.name}, ${label}: the wallet's page says ${walletShown} (it says: ${wallet.slice(0, 300)})`);

    // History: the line of totals.
    await page.goto(`${base}/history`);
    await page.locator('.hx-sum b').first().waitFor();
    const totals = (await page.locator('.hx-sum').innerText()).replace(/\s+/g, ' ');
    // The line of totals is the payments: what was paid in and what was paid out, and the fees as a figure
    // of their own. The ADA that only travels with a token is on each receipt (and in the sum above), not in "Out".
    let [cameIn, wentOut, fees] = [0n, 0n, 0n];
    for (const i of history.items) {
      if (i.kind === 'contract') continue; // a stand-in contract's step: shown, and not money in or out
      if (i.status !== 'waiting') fees += BigInt(i.fee ?? 0);
      const paid = BigInt(i.amounts?.lovelace ?? 0);
      if (i.direction === 'in') cameIn += paid < 0n ? -paid : paid;
      else if (i.direction === 'out') wentOut += paid < 0n ? -paid : paid;
    }
    const money = (n) => (convert ? fiatText((Number(n) / 1e6) * rate, 'USD') : ada(n));
    assert.ok(totals.includes(`In ${money(cameIn)}`) && totals.includes(`Out ${money(wentOut)}`), `${person.name}, ${label}: History says In ${money(cameIn)} Out ${money(wentOut)} (it says: ${totals})`);
    assert.ok(totals.includes(`Fees ${money(fees)}`), `${person.name}, ${label}: History says Fees ${money(fees)} (it says: ${totals})`);
    await person.shot(`reconcile-${label}-history-${convert ? 'convert' : 'ada'}`, page, { fullPage: true });
  }
  await setConvert(page, false); // ADA first again
}

/** Home, "What you hold": the row of `ticker` says `amount`. (Tokens are rows there, the equals of ADA.) */
async function holdsOnHome(page, ticker, amount) {
  await page.goto(`${base}/`);
  await page.locator('#hold tbody tr', { hasText: ticker }).filter({ hasText: amount }).waitFor();
}

/** "Lead with your currency" (the old Convert), in the menu under your initial: set it, and close the menu. */
async function setConvert(page, on) {
  await page.locator('#me').click();
  const toggle = page.locator('#convert');
  await toggle.waitFor();
  if ((await toggle.isChecked()) !== on) await toggle.click();
  await page.keyboard.press('Escape');
  await page.locator('#profile-menu').waitFor({ state: 'hidden' });
}

test('Ana and Ben each install the wallet, create one, and sign up with an email, the wallet and a username', async () => {
  await Promise.all([
    ana.createWallet('Everyday').then(() => ana.signUp('ana@example.com', 'ana')),
    ben.createWallet('Ben main').then(() => ben.signUp('ben@example.com', 'ben')),
  ]);
  for (const p of [ana, ben]) {
    const me = await p.get('/v1/profiles/me');
    assert.deepEqual([me.needs, me.username, me.emails.length, me.wallets.length], [null, p.name, 1, 1]);
    assert.equal(await p.page.evaluate(() => window.cardano.cardafin.isEnabled()), true);
  }
});

test('a new profile with no money says what to do next, and "Add test money" shows on Wallets at once', async () => {
  for (const p of [ana, ben]) {
    await p.page.goto(`${base}/wallets`);
    await p.page.locator('.home-first').waitFor();
    assert.match(await p.page.locator('.home-first').innerText(), /Your wallets are empty/);
    await p.shot('wallets-empty', p.page, { fullPage: true });
    await p.page.locator('.wl-fund input').fill('1000');
    await p.page.locator('.wl-fund button').click();
    await p.page.locator('.toast', { hasText: 'Added ₳1,000.00 of test money' }).waitFor();
    expected[p.name] += 1000n * ADA;
    await p.page.locator('#total', { hasText: '₳1,000.00' }).waitFor();
    await p.page.locator('.home-first').waitFor({ state: 'detached', timeout: 5_000 }).catch(() => {});
    assert.equal(await p.page.locator('.home-first').count(), 0, 'with money, the first-time line is gone');
    await p.shot('wallets-funded', p.page, { fullPage: true });
  }
  await reconcile(ana, expected.ana, 'funded');
  await reconcile(ben, expected.ben, 'funded');
});

test('Ana pays @ben ₳12.345678 with a note; her wallet\'s window says the same as the page, to the lovelace', async () => {
  const page = ana.page;
  await page.goto(`${base}/send`);
  // Somebody she does not know yet: found from three letters of their @name. The whole name, typed, is taken as it is.
  await page.locator('#to').pressSequentially('@be');
  await Promise.all([page.waitForResponse((r) => r.url().includes('/v1/accounts/payees?q=%40ben') && r.ok()), page.locator('#to').pressSequentially('n')]);
  await page.locator('#to-list button', { hasText: '@ben' }).click({ timeout: 2000 }).catch(() => {});
  await page.locator('.sr-amount').fill('12.345678');
  await page.locator('#note').fill('Lunch');
  await ana.shot('send-form');
  await page.locator('#review').click();
  await page.locator('#review-step').waitFor();
  const review = await page.locator('#review-step .receipt').innerText();
  assert.match(review, /Not sent yet[\s\S]*To\s+@ben[\s\S]*Lunch\s+₳12\.345678/);
  const fee = lovelaceIn(line(review, 'Network fee'));
  const leaves = lovelaceIn(line(review, 'Leaves your account'));
  assert.equal(leaves, 12_345_678n + fee, 'what leaves is the payment and its fee');
  await ana.shot('send-review', page, { fullPage: true });

  const said = await ana.sign(() => page.locator('#sign').click(), { picture: 'wallet-pay' });
  assert.equal(said.title, 'Pay ₳12.345678');
  // Who is paid, as the site told the wallet: shown as the site's word, above the address, which stays in sight.
  assert.match(said.text, /To @ben\s+addr_test1/);
  assert.match(said.text, /The name @ben comes from localhost:\d+\. Your wallet shows the address it pays; it cannot check the name\./);
  assert.equal(lovelaceIn(line(said.text, 'Network fee')), fee, 'the wallet reads the same fee out of the transaction');
  assert.equal(lovelaceIn(line(said.text, 'Back to you')), expected.ana - leaves, 'and the same change');
  assert.match(said.text, /Signs with\s+Everyday \/0/);

  await page.locator('#done').waitFor();
  const done = await page.locator('#done .receipt').innerText();
  assert.match(done, /^Sent\s+No\. [0-9A-F]{4}-[0-9A-F]{4}/);
  assert.equal(lovelaceIn(line(done, 'Leaves your account')), leaves);
  tx.lunch = (await page.locator('#receipt-link').getAttribute('href')).split('tx=')[1];
  await ana.shot('send-done', page, { fullPage: true });
  expected.ana -= leaves;
  expected.ben += 12_345_678n;

  // The explorer agrees: the fee, and what went to whom.
  const onChain = await ana.get(`/v1/explorer/tx?hash=${tx.lunch}`);
  assert.equal(BigInt(onChain.fee), fee);
  assert.equal(BigInt(onChain.movement.to[0].assets.lovelace), 12_345_678n);
  await page.locator('#receipt-link').click();
  await page.getByRole('heading', { name: 'Transaction' }).waitFor();
  const explorer = await page.locator('main').innerText();
  assert.ok(explorer.includes(tx.lunch), 'the explorer shows the whole transaction id');
  assert.match(explorer.replace(/\s+/g, ' '), /₳12\.345678/);
  await ana.shot('explorer-tx', page, { fullPage: true });
  await reconcile(ana, expected.ana, 'paid-ben');
});

test('Ben sees it on Receive and in History, gets the email, and the email\'s link opens the receipt', async () => {
  const page = ben.page;
  await page.goto(`${base}/receive`);
  const row = page.locator('#received .sr-row').first();
  await row.waitFor();
  assert.match(await row.innerText(), /@ana\s+\+₳12\.345678\s+\w+ \d+, Lunch/);
  await ben.shot('receive', page, { fullPage: true });
  await row.click();
  await page.locator('.rc-modal').waitFor();
  assert.match(await page.locator('.rc-modal').innerText(), /Received[\s\S]*From\s+@ana[\s\S]*Lunch\s+₳12\.345678/);
  await ben.shot('receive-receipt');
  await page.keyboard.press('Escape');

  await page.goto(`${base}/history`);
  await page.locator('.hx-list .hx-item').first().waitFor();
  assert.match(await page.locator('.hx-list .hx-item').first().innerText(), /@ana[\s\S]*\+₳12\.34/);
  await page.locator('.hx-list .hx-item').first().click();
  const receipt = await page.locator('.hx-detail .receipt').innerText();
  assert.match(receipt, /Received\s+No\. [0-9A-F]{4}-[0-9A-F]{4}[\s\S]*From\s+@ana[\s\S]*Lunch\s+₳12\.345678[\s\S]*Came by\s+Your username/);
  assert.equal((await page.locator('.hx-detail .rc-no').innerText()).replace('No. ', ''), `${tx.lunch.slice(0, 4)}-${tx.lunch.slice(4, 8)}`.toUpperCase(), 'the same receipt number Ana has');
  await ben.shot('history', page, { fullPage: true });

  // The email, in the dev inbox.
  const mail = (await (await fetch(`${base}/dev/inbox`)).json()).messages.find((m) => m.to === 'ben@example.com' && /from @ana/.test(m.subject));
  assert.ok(mail, 'an email to Ben about the payment');
  assert.match(mail.subject, /^You received ₳12\.345678 from @ana/);
  assert.match(mail.text, /Their note: “Lunch”/);
  assert.doesNotMatch(mail.text, /inbox account|UTxO|lovelace/i, 'the email is in plain words');
  await page.goto(`${base}/inbox`);
  await page.getByText(mail.subject).first().waitFor();
  await ben.shot('inbox', page, { fullPage: true });
  const link = /http:\/\/\S+\/history\?open=[0-9a-f]{64}/.exec(mail.text)[0];
  assert.ok(link.endsWith(tx.lunch));
  await page.goto(link.replace(/^http:\/\/[^/]+/, base));
  await page.locator('.hx-detail .receipt').waitFor();
  assert.match(await page.locator('.hx-detail .receipt').innerText(), /From\s+@ana[\s\S]*Lunch\s+₳12\.345678/);
  assert.equal(await page.locator('.hx-list .hx-item[aria-current="true"]').count(), 1, 'the row the email is about is the one picked');
  await ben.shot('receipt-from-email', page, { fullPage: true });
  await reconcile(ben, expected.ben, 'was-paid');
});

test('Ben names Ana in his Address book, makes a token with two decimals, and pays her back with it', async () => {
  const page = ben.page;
  await page.goto(`${base}/address-book`);
  await page.locator('.ab-row', { hasText: '@ana' }).first().click();
  await page.getByRole('button', { name: 'Name and note' }).click();
  await page.locator('#ab-name').fill('Ana from work');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await page.locator('.toast', { hasText: 'Saved' }).waitFor();
  assert.equal(await page.locator('.ab-name').innerText(), 'Ana from work');
  await ben.shot('address-book', page, { fullPage: true });

  // The token.
  await page.goto(`${base}/tokens?new=1`);
  await page.getByRole('heading', { name: 'Make a token' }).waitFor();
  await page.getByLabel('Name', { exact: true }).fill('Ben Bucks');
  await page.getByLabel('Ticker', { exact: true }).fill('bbk');
  await page.getByLabel('Decimals', { exact: true }).fill('2');
  await page.getByLabel('How many to make', { exact: true }).fill('1,000');
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
  const made = await page.locator('.receipt').innerText();
  assert.match(made, /BBK[\s\S]*\+1,000/);
  const mintFee = lovelaceIn(line(made, 'Network fee'));
  await ben.shot('token-review', page, { fullPage: true });
  const mint = await ben.sign(() => page.getByRole('button', { name: 'Sign in your wallet' }).click(), { picture: 'wallet-mint' });
  assert.match(`${mint.title}\n${mint.text}`, /Ben Bucks|BBK/, 'the wallet names the token it is asked to make');
  assert.equal(lovelaceIn(line(mint.text, 'Network fee')), mintFee);
  await page.getByRole('heading', { name: 'It exists' }).waitFor();
  await ben.shot('token-made', page, { fullPage: true });
  expected.ben -= mintFee;
  await holdsOnHome(page, 'BBK', '1,000');
  await reconcile(ben, expected.ben, 'made-token');

  // Pay her back with it, from the Address book.
  await page.goto(`${base}/address-book`);
  await page.locator('.ab-row', { hasText: 'Ana from work' }).first().click();
  await page.getByRole('link', { name: 'Pay', exact: true }).or(page.getByRole('button', { name: 'Pay', exact: true })).first().click();
  await page.locator('#to').waitFor();
  assert.equal(await page.locator('#to').inputValue(), '@ana');
  await page.locator('.sr-unit').click();
  await page.locator('.sr-pop button', { hasText: 'BBK' }).click();
  await page.locator('.sr-amount').fill('25.5');
  await page.locator('#note').fill('Thanks for lunch');
  await page.locator('#review').click();
  await page.locator('#review-step').waitFor();
  const review = await page.locator('#review-step .receipt').innerText();
  assert.match(review, /Thanks for lunch\s+BBK 25\.5/);
  const travels = lovelaceIn(line(review, 'ADA that travels with the tokens'));
  const fee = lovelaceIn(line(review, 'Network fee'));
  assert.match(line(review, 'Leaves your account'), /BBK 25\.5/);
  assert.equal(lovelaceIn(line(review, 'Leaves your account')), travels + fee, 'the ADA that leaves is what travels with the token, and the fee');
  await ben.shot('token-send-review', page, { fullPage: true });
  const said = await ben.sign(() => page.locator('#sign').click(), { picture: 'wallet-pay-token' });
  assert.match(said.text, /25\.5/);
  assert.equal(lovelaceIn(line(said.text, 'Network fee')), fee);
  await page.locator('#done').waitFor();
  tx.thanks = (await page.locator('#receipt-link').getAttribute('href')).split('tx=')[1];
  await ben.shot('token-send-done', page, { fullPage: true });
  expected.ben -= travels + fee;
  expected.ana += travels;
  await holdsOnHome(page, 'BBK', '974.5');
  await reconcile(ben, expected.ben, 'paid-ana-token');

  // Ana: the token is hers, with its decimals, and the ADA that came with it.
  await ana.page.goto(`${base}/receive`);
  await ana.page.locator('#received .sr-row', { hasText: 'Thanks for lunch' }).waitFor({ timeout: 20_000 });
  assert.match(await ana.page.locator('#received .sr-row', { hasText: 'Thanks for lunch' }).innerText(), /@ben\s+\+BBK 25\.5/);
  await ana.page.goto(`${base}/tokens`);
  await ana.page.locator('.tk-row', { hasText: 'Ben Bucks' }).first().waitFor();
  assert.match(await ana.page.locator('.tk-row', { hasText: 'Ben Bucks' }).first().innerText(), /25\.5/);
  assert.equal(qty((await ana.get('/v1/accounts/wallets')).portfolio.tokens.find((t) => t.ticker === 'BBK').quantity, 2), '25.5');
  await ana.shot('tokens-received', ana.page, { fullPage: true });
  await reconcile(ana, expected.ana, 'got-token');
});

test('Ana offers the token in a "Sell for a price" contract; Ben buys it with the link; the page says truthfully that on Dev nothing leaves a wallet', async () => {
  const page = ana.page;
  await page.goto(`${base}/contracts?c=sell`);
  await page.getByRole('button', { name: 'Sell something' }).click();
  let form = page.locator('form.ct-form');
  await form.locator('#ct-f-price').waitFor();
  assert.match(await form.locator('.note.warn').innerText(), /nothing leaves your wallet/);
  // She says what she sells, and the form finds the account that holds it: the one her username is paid into.
  // It is said as a line of text; there is nothing to choose, as only one account holds the token.
  assert.match(await form.locator('#ct-f-thing').innerText(), /Ben Bucks|BBK/);
  assert.equal(await form.locator('select#ct-from').count(), 0, 'no "From which wallet" to pick');
  assert.equal(await form.locator('#ct-from').innerText(), 'From Everyday, account 1.');
  await form.locator('#ct-f-price').fill('5');
  await form.locator('#ct-f-lasts').fill('30');
  await form.locator('select[aria-label="Minutes, hours or days"]').selectOption({ label: 'minutes' });
  await ana.shot('contract-form');
  await form.getByRole('button', { name: 'Sell something' }).click();

  // That account holds only the little ADA that came with the token. It used to be refused there, with a link
  // to move ADA in first. Now her main account stands in for the ADA, and it is made in this one step.
  await page.waitForURL(/[?&]id=/);
  await page.locator('.ct-one').waitFor();
  assert.deepEqual(ana.problems.splice(0), [], 'nothing was refused on the way');
  assert.equal(await page.locator('.ct-head .status').innerText(), 'Open');
  assert.match(await page.locator('.ct-people').innerText(), /Seller\s+you/);
  // Only what she can do now is a button; where it stands is one plain line.
  assert.deepEqual(await page.locator('.ct-acts button.btn').allInnerTexts(), ['Take it back']);
  assert.match(await page.locator('.ct-standing').innerText(), /^Waiting for a buyer, until .+\. You can take it back\.$/);
  assert.equal(await page.locator('[data-step="open"] .ct-said').innerText(), 'You put in 1 BBK.');
  await ana.shot('contract-open', page, { fullPage: true });
  const link = page.url();

  await ben.page.goto(link);
  await ben.page.locator('[data-action="buy"]').waitFor();
  assert.match(await ben.page.locator('.ct-people').innerText(), /Seller\s+@ana/);
  assert.deepEqual(await ben.page.locator('.ct-acts button.btn').allInnerTexts(), ['Buy it'], 'what he cannot do is not shown as a dead button');
  assert.match(await ben.page.locator('.ct-standing').innerText(), /^For sale for ₳5 until .+\.$/);
  await ben.shot('contract-buyer', ben.page, { fullPage: true });
  await ben.page.locator('[data-action="buy"]').click();
  await ben.page.locator('.ct-head .status', { hasText: 'Over' }).waitFor();
  // Over: one plain line for the one who looks, and each step says who and how much.
  assert.equal(await ben.page.locator('[data-outcome]').innerText(), 'You bought 1 BBK for ₳5.');
  assert.match(await ben.page.locator('[data-step="buy"]').innerText(), /Buy it\s+You paid ₳5 to @ana and took out 1 BBK\./);
  await ben.shot('contract-bought', ben.page, { fullPage: true });
  await page.reload();
  await page.locator('.ct-head .status', { hasText: 'Over' }).waitFor();
  assert.equal(await page.locator('[data-outcome]').innerText(), '@ben bought it for ₳5. You were paid ₳5.');
  assert.match(await page.locator('[data-step="buy"]').innerText(), /Buy it\s+@ben paid ₳5 to you and took out 1 BBK\./);
  await ana.shot('contract-over-seller', page, { fullPage: true });
  await page.goto(`${base}/contracts?list=yours`);
  assert.match(await page.locator('.ct-rows tbody tr').first().innerText(), /Sell for a price · you are the seller[\s\S]*@ben bought it for ₳5\. You were paid ₳5\.[\s\S]*Over/);

  // It said nothing leaves a wallet, and nothing did.
  await reconcile(ana, expected.ana, 'after-contract');
  await reconcile(ben, expected.ben, 'after-contract');
});

/** An address of the seeded test network that belongs to neither of them (Carol's first). */
const OUTSIDE = 'addr_test1qqrh6zchdu67wr5scnmyau5yehxmpv7mvn5tpqf6ss0znf3zy2g26wxdpv528hg0gs3xx9l6v3avmqgk62u48n2uuv4saeaf98';

test('Ana sends on some of the token she was paid: it lies in an account with hardly any ADA, and it still goes in one step, with one window', async () => {
  const page = ana.page;
  await page.goto(`${base}/send`);
  // To somebody outside (one of the test network's own people), so that what Ben holds stays as the next test expects.
  await page.locator('#to').fill(OUTSIDE);
  await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
  await page.locator('.sr-unit').click();
  await page.locator('.sr-pop button', { hasText: 'BBK' }).click();
  await page.locator('.sr-amount').fill('3');
  await page.locator('#review').click();
  await page.locator('#review-step').waitFor();
  const review = await page.locator('#review-step .receipt').innerText();
  const travels = lovelaceIn(line(review, 'ADA that travels with the tokens'));
  const fee = lovelaceIn(line(review, 'Network fee'));
  // Both accounts of her one wallet are on the receipt: the token out of the account she is paid into, the ADA out of her main one.
  assert.match(review.replace(/\s+/g, ' '), /Comes out of .*Everyday \/1 BBK 3/, 'the token comes out of account 1');
  assert.match(review.replace(/\s+/g, ' '), /Comes out of .*Everyday \/0 ₳/, 'the ADA comes out of account 0');
  assert.equal(lovelaceIn(line(review, 'Leaves your accounts')), travels + fee, 'what leaves her is what travels with the token, and the fee');
  await ana.shot('token-from-side-account-review', page, { fullPage: true });
  assert.deepEqual(ana.problems.splice(0), [], 'nothing was refused: no ADA had to be moved in first');
  // One window, and the wallet signs for both accounts in it.
  const said = await ana.sign(() => page.locator('#sign').click(), { picture: 'wallet-token-from-side-account' });
  assert.match(said.text, /Signs with\s+Everyday \/0, Everyday \/1/);
  assert.equal(lovelaceIn(line(said.text, 'Network fee')), fee);
  await page.locator('#done').waitFor();
  await ana.shot('token-from-side-account-done', page, { fullPage: true });
  expected.ana -= travels + fee;
  await holdsOnHome(page, 'BBK', '22.5');
  // The 22.5 she kept are still in the account they were in.
  const wallet = await ana.get(`/v1/accounts/wallet?id=${encodeURIComponent((await ana.get('/v1/accounts/wallets')).wallets[0].id)}`);
  const holds = (index) => wallet.stakeAccounts.find((a) => a.accountIndex === index).portfolio.tokens.find((t) => t.ticker === 'BBK')?.quantity ?? '0';
  assert.deepEqual([holds(0), holds(1)], ['0', '2250'], 'no token changed account');
  await reconcile(ana, expected.ana, 'sent-token-from-side-account');
});

test('Ben sends everything he has: the ADA to the lovelace, out of both his accounts, and his tokens stay', async () => {
  const page = ben.page;
  await page.goto(`${base}/send`);
  await page.locator('#to').fill('@an');
  await page.locator('#to-list button', { hasText: '@ana' }).click();
  await page.locator('.sr-max').click();
  await page.getByText('All of it goes, less the network fee.').waitFor();
  await page.locator('#review').click();
  await page.locator('#review-step').waitFor();
  const review = await page.locator('#review-step .receipt').innerText();
  const payment = lovelaceIn(line(review, 'Payment'));
  const fee = lovelaceIn(line(review, 'Network fee'));
  const leaves = lovelaceIn(line(review, 'Leaves your accounts'));
  assert.equal(leaves, payment + fee);
  assert.ok(fee < 300_000n, `the fee is the network's own (${fee}), nothing is rounded into it`);
  // Everything goes except the little ADA the network wants beside his tokens (worked out for the
  // coin this payment leaves them in, so it can differ by a few bytes' worth from what they lay in before).
  const stays = expected.ben - leaves;
  assert.ok(stays > 900_000n && stays < 2_000_000n, `about ₳1 stays beside the tokens, not more (${stays})`);
  await ben.shot('max-review', page, { fullPage: true });
  const said = await ben.sign(() => page.locator('#sign').click(), { picture: 'wallet-max' });
  assert.match(said.text, /Signs with\s+Ben main \/0, Ben main \/1/, 'one wallet signs for both accounts');
  await page.locator('#done').waitFor();
  await ben.shot('max-done', page, { fullPage: true });
  expected.ben -= leaves;
  expected.ana += payment;
  assert.equal(expected.ben, stays);
  await reconcile(ben, expected.ben, 'sent-everything');
  const after = await ben.get('/v1/accounts/wallets');
  assert.equal(BigInt(after.portfolio.lockedLovelace), stays, 'all the ADA he has left is what must stay beside the tokens');
  assert.equal(qty(after.portfolio.tokens.find((t) => t.ticker === 'BBK').quantity, 2), '974.5', 'the tokens did not move');
  await ana.page.goto(`${base}/receive`);
  await ana.page.locator('#received .sr-row', { hasText: ada(payment, { full: payment % 10_000n !== 0n }).slice(1) }).first().waitFor({ timeout: 20_000 });
  await reconcile(ana, expected.ana, 'got-everything');
});

test('Ana pays Ben at a Cardano address, he labels where it came from in his Address book, and pays that label back', async () => {
  // Ben's address, as he would hand it over: from Receive.
  await ben.page.goto(`${base}/receive`);
  const address = (await ben.page.locator('#address').innerText()).replace(/\s+/g, '');
  assert.match(address, /^addr_test1[0-9a-z]{50,}$/);

  const page = ana.page;
  await page.goto(`${base}/send`);
  await page.locator('#to').fill(address);
  // A whole address is taken as it is pasted: nothing to click.
  await page.locator('#to-hint', { hasText: 'A Cardano address.' }).waitFor();
  await page.getByText('A Cardano address. Check its first and last letters with who gave it to you.').waitFor();
  await page.locator('.sr-amount').fill('40');
  await page.locator('#review').click();
  await page.locator('#review-step').waitFor();
  const review = await page.locator('#review-step .receipt').innerText();
  const fee = lovelaceIn(line(review, 'Network fee'));
  const leaves = lovelaceIn(line(review, 'Leaves your account'));
  assert.equal(leaves, 40_000_000n + fee);
  await ana.shot('send-to-address-review', page, { fullPage: true });
  await ana.sign(() => page.locator('#sign').click());
  await page.locator('#done').waitFor();
  expected.ana -= leaves;
  expected.ben += 40_000_000n;
  await reconcile(ana, expected.ana, 'paid-an-address');

  // Ben: it shows as received at an address; he gives the sender's address a name, and pays it.
  await ben.page.goto(`${base}/receive`);
  const came = ben.page.locator('#received .sr-row', { hasText: '+₳40.00' }).first();
  await came.waitFor({ timeout: 20_000 });
  assert.match(await came.innerText(), /to your address/, 'a payment from outside cardafin is listed under Received too');
  await ben.shot('receive-at-address', ben.page, { fullPage: true });
  await reconcile(ben, expected.ben, 'paid-at-address');
  await ana.page.goto(`${base}/receive`);
  const anaAddress = (await ana.page.locator('#address').innerText()).replace(/\s+/g, '');
  await ben.page.goto(`${base}/address-book`);
  await ben.page.locator('.seg').getByRole('button', { name: 'Labels' }).click();
  await ben.page.getByRole('button', { name: 'Label an address' }).click();
  await ben.page.locator('#ab-address').fill(anaAddress);
  await ben.page.locator('#ab-name').fill('Ana, her address');
  await ben.shot('address-book-label');
  await ben.page.getByRole('button', { name: 'Save', exact: true }).click();
  await ben.page.locator('.ab-row', { hasText: 'Ana, her address' }).first().click();
  await ben.shot('address-book-labels', ben.page, { fullPage: true });
  await ben.page.getByRole('link', { name: 'Pay', exact: true }).first().click();
  await ben.page.locator('#to').waitFor();
  assert.equal(await ben.page.locator('#to').inputValue(), anaAddress, 'Pay opens Send with the labelled address filled in');
  await ben.page.locator('.sr-amount').fill('1.5');
  await ben.page.locator('#review').click();
  await ben.page.locator('#review-step').waitFor();
  const back = await ben.page.locator('#review-step .receipt').innerText();
  assert.match(back, /In People\s+Ana, her address/, 'the review names the label');
  const backLeaves = lovelaceIn(line(back, /^Leaves your accounts?$/));
  await ben.sign(() => ben.page.locator('#sign').click());
  await ben.page.locator('#done').waitFor();
  expected.ben -= backLeaves;
  expected.ana += 1_500_000n;
  await reconcile(ben, expected.ben, 'paid-a-label');
});

test('Ben makes a collection of two NFTs, and starts an auction of one; Ana bids', async () => {
  const page = ben.page;
  await page.goto(`${base}/tokens?new=1`);
  await page.locator('.seg').getByRole('button', { name: 'A collection', exact: true }).click();
  await page.getByLabel('Name of the collection', { exact: true }).fill('Ben views');
  await page.locator('#tk-it-0').fill('View 01');
  await page.locator('#tk-it-1').fill('View 02');
  await ben.shot('collection-form', page, { fullPage: true });
  await page.getByRole('button', { name: 'Review', exact: true }).click();
  await page.getByRole('heading', { name: 'Check it, then sign' }).waitFor();
  const made = await page.locator('.receipt').innerText();
  assert.match(made, /2 tokens in Ben views/);
  const mintFee = lovelaceIn(line(made, 'Network fee'));
  await ben.shot('collection-review', page, { fullPage: true });
  await ben.sign(() => page.getByRole('button', { name: 'Sign in your wallet' }).click(), { picture: 'wallet-collection' });
  await page.getByRole('heading', { name: 'It exists' }).waitFor();
  expected.ben -= mintFee;
  await page.goto(`${base}/tokens`);
  await page.locator('#tk-tokens').waitFor();
  await page.getByText('View 01').first().waitFor();
  await page.getByText('View 02').first().waitFor();
  await ben.shot('tokens-with-collection', page, { fullPage: true });
  await reconcile(ben, expected.ben, 'made-collection');

  // An auction of one of them.
  await page.goto(`${base}/contracts?c=auction`);
  await ben.shot('auction-how-it-goes', page, { fullPage: true });
  await page.getByRole('button', { name: 'Start an auction' }).click();
  const form = page.locator('form.ct-form');
  await form.locator('#ct-f-start').waitFor();
  // He picks what he auctions, among everything he holds in any account; the form finds the account it is in
  // (the NFTs were made in the account his ADA was in).
  await form.locator('#ct-f-thing option', { hasText: 'View 01' }).waitFor({ state: 'attached' });
  await form.locator('#ct-f-thing').selectOption({ label: 'View 01' });
  assert.equal(await form.locator('#ct-from').innerText(), 'From Ben main, account 1.');
  await form.locator('#ct-f-start').fill('4');
  await form.locator('#ct-f-raise').fill('1');
  await form.locator('#ct-f-lasts').fill('30');
  await form.locator('select[aria-label="Minutes, hours or days"]').selectOption({ label: 'minutes' });
  await ben.shot('auction-form');
  await form.getByRole('button', { name: 'Start an auction' }).click();
  await page.waitForURL(/[?&]id=/);
  await page.locator('.ct-one').waitFor();
  assert.equal(await page.locator('.ct-head .status').innerText(), 'Open');
  assert.match(await page.locator('.ct-people').innerText(), /Seller\s+you/);
  await ben.shot('auction-open', page, { fullPage: true });

  await ana.page.goto(page.url());
  await ana.page.locator('[data-action="bid"]').click();
  const bid = ana.page.locator('.modal form');
  await bid.locator('#ct-f-amount').fill('4');
  await ana.shot('auction-bid');
  await bid.getByRole('button', { name: 'Bid', exact: true }).click();
  await ana.page.locator('.ct-facts', { hasText: 'The highest bid' }).waitFor();
  assert.match(await ana.page.locator('.ct-facts').innerText(), /The highest bid\s+₳4/);
  await ana.shot('auction-after-bid', ana.page, { fullPage: true });
  // A stand-in on Dev: nothing left either wallet.
  await reconcile(ana, expected.ana, 'after-bid');
  await reconcile(ben, expected.ben, 'after-auction');
});

test('Ben puts "Sign in with Cardafin" and a pay button on his own website; Ana signs in there and pays', async () => {
  const shopPort = await freePort();
  const shop = `http://localhost:${shopPort}`;
  const domain = `localhost:${shopPort}`;
  const page = ben.page;
  await page.goto(`${base}/apps`);
  await ben.shot('websites', page, { fullPage: true });
  await page.goto(`${base}/apps/yours`);
  await page.getByLabel('Your website’s address').fill(domain);
  await page.getByRole('button', { name: 'Get the keys' }).click();
  await page.waitForURL(`${base}/apps/yours/${domain}`);
  const secret = await page.locator('.ap-once code').first().innerText();
  assert.match(secret, /^cfk_/);
  const id = /cfw_[A-Za-z0-9_-]+/.exec(await page.locator('main').innerText())[0];
  await page.getByLabel('Callback address').fill(`${shop}/hooks/cardafin`);
  await page.locator('form.ap-form', { has: page.getByLabel('Callback address') }).getByRole('button', { name: 'Save' }).click();
  const hookSecret = page.locator('.ap-once code', { hasText: 'cfh_' });
  await hookSecret.waitFor();
  await ben.shot('website-setup', page, { fullPage: true });

  shopServer = spawn(process.execPath, [path.join(ROOT, 'examples', 'shop', 'server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, SHOP_PORT: String(shopPort), CARDAFIN_URL: base, CARDAFIN_ID: id, CARDAFIN_SECRET: secret, CARDAFIN_CALLBACK_SECRET: await hookSecret.innerText(), SHOP_PAYEE: '@ben' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve, reject) => { shopServer.stdout.once('data', resolve); shopServer.once('exit', () => reject(new Error('the shop did not start'))); });

  // Ana, at the shop.
  const there = await ana.context.newPage();
  await there.goto(shop);
  await there.locator('#signin').click();
  await there.getByRole('heading', { name: `Sign in to ${domain}` }).waitFor();
  await there.getByText('Your username, @ana').waitFor();
  await ana.shot('shop-consent', there);
  await there.getByRole('button', { name: 'Sign in as @ana' }).click();
  await there.waitForURL(`${shop}/`);
  assert.equal(await there.locator('#who').textContent(), '@ana');
  await ana.shot('shop-signed-in', there);

  const payFrame = there.frameLocator('cardafin-pay >> iframe');
  await payFrame.getByText('Pay @ben').waitFor();
  const [win] = await Promise.all([ana.context.waitForEvent('page'), payFrame.getByRole('button', { name: 'Pay with Cardafin' }).click()]);
  await win.getByRole('heading', { name: 'Pay @ben' }).waitFor();
  await win.getByText('Order 1042').waitFor();
  await win.getByRole('button', { name: /^Pay ₳12\.50?$/ }).click();
  await win.getByText('Network fee').waitFor();
  const payText = await win.locator('main').innerText();
  const payFee = lovelaceIn(line(payText, 'Network fee'));
  await ana.shot('shop-pay-window', win);
  const said = await ana.sign(() => win.getByRole('button', { name: 'Sign and pay' }).click(), { picture: 'wallet-shop-pay' });
  assert.equal(lovelaceIn(line(said.text, 'Network fee')), payFee, 'the wallet reads the same fee');
  await win.getByText('You can close this window').waitFor();
  await ana.shot('shop-paid', win);
  await payFrame.getByRole('button', { name: 'Paid' }).waitFor({ timeout: 15_000 });
  await there.getByText('payment.received').first().waitFor({ timeout: 15_000 });
  await ana.shot('shop-told', there);
  expected.ana -= 12_500_000n + payFee;
  expected.ben += 12_500_000n;
  await win.close();
  await there.close();

  // Ana sees the website under Websites; Ben's setup page says it is finished and shows the callbacks.
  await ana.page.goto(`${base}/apps`);
  await ana.page.getByText(domain).first().waitFor();
  await ana.shot('websites-you-use', ana.page, { fullPage: true });
  await page.reload();
  await page.getByText('payment.received').first().waitFor();
  await ben.shot('website-after', page, { fullPage: true });
  await reconcile(ana, expected.ana, 'paid-the-shop');
  await reconcile(ben, expected.ben, 'shop-was-paid');
});

test('Profile: Ben adds a second wallet and a second email, and turns payment emails off and on', async () => {
  const page = ben.page;
  await ben.addWallet('Ben savings');
  await page.goto(`${base}/profile`);
  await page.getByRole('heading', { name: 'Security' }).waitFor();
  await ben.shot('profile', page, { fullPage: true });
  await page.locator('#wallets').getByRole('button', { name: 'Add a wallet' }).click();
  const pick = page.getByRole('dialog').locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
  await pick.waitFor();
  await ben.shot('profile-add-wallet');
  // The wallet asks to connect the new wallet to the site, then to sign the message that shows it is his.
  const connect = await ben.approval(() => pick.click());
  assert.match(await connect.locator('.body').innerText(), /It will see\s+Ben savings \/0/);
  await ben.shot('wallet-connect-second', connect);
  // He shares its account keys with the site, so cardafin shows every account of it (the wallet does not tick this for him).
  await connectChoices(connect, { everyAccount: true });
  const message = await ben.approval(() => connect.locator('#approve').click());
  await ben.shot('wallet-sign-second', message);
  await ben.press(message, /^Sign( in)?$/);
  await page.locator('#wallets .m-row', { hasText: 'Ben savings' }).waitFor();
  assert.equal((await ben.get('/v1/profiles/me')).wallets.length, 2);

  // A second email, with its code.
  await page.locator('#emails').getByRole('button', { name: 'Add an email' }).click();
  await page.locator('#new-email').fill('ben.second@example.com');
  await page.getByRole('dialog').getByRole('button', { name: 'Send a code' }).click();
  await page.locator('#new-email-code').fill(CODE);
  await page.getByRole('dialog').getByRole('button', { name: 'Verify and add' }).click();
  await page.locator('.toast', { hasText: 'Email added' }).waitFor();
  assert.deepEqual((await ben.get('/v1/profiles/me')).emails.map((e) => e.email).sort(), ['ben.second@example.com', 'ben@example.com']);

  // Payment emails.
  const card = page.locator('#notifications');
  await card.getByText('cardafin watches every address of your wallets').waitFor();
  await card.locator('.seg').getByRole('button', { name: 'Off', exact: true }).click();
  await card.getByText('Saved').waitFor();
  assert.equal((await ben.get('/v1/notifications/settings')).settings.email, false);
  await card.locator('.seg').getByRole('button', { name: 'On', exact: true }).click();
  await page.waitForFunction(() => fetch('/v1/notifications/settings').then((r) => r.json()).then((a) => a.settings.email === true));
  await ben.shot('profile-payment-emails', page, { fullPage: true });
  await reconcile(ben, expected.ben, 'second-wallet');
});

test('Help, the explorer (a block, a transaction, an address, a token, a pool) and the network indicator', async () => {
  const page = ana.page;
  await page.goto(`${base}/help`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  assert.ok((await page.locator('main').innerText()).length > 400, 'Help has something to read');
  await ana.shot('help', page, { fullPage: true });

  // The network indicator: which network, its newest block, and that the money is made up.
  assert.equal(await page.locator('#me').getAttribute('aria-label'), 'Your profile, @ana');
  await page.locator('#network').click();
  const foot = (await page.locator('#network-menu').innerText()).replace(/\s+/g, ' ');
  assert.match(foot, /^Dev test network Everything on it is made up: the money, the tokens and the prices\. Test network Test inbox Design system Drafts Newest block [\d,]+$/);
  const tip = (await ana.get('/v1/explorer/summary')).tip.block;
  assert.ok(Math.abs(Number(/Newest block ([\d,]+)/.exec(foot)[1].replace(/,/g, '')) - tip) <= 2, 'the block in the network menu is the newest one');
  await page.locator('#network-menu a[href="/explorer"]').click();
  await page.waitForURL(`${base}/explorer`);
  await page.getByRole('heading', { name: 'Explorer' }).waitFor();
  await ana.shot('explorer', page, { fullPage: true });

  const tx = await ana.get(`/v1/explorer/tx?hash=${txLunch()}`);
  const see = async (query, heading, mustSay, name) => {
    await page.goto(`${base}/explorer?${query}`);
    await page.getByRole('heading', { name: heading }).first().waitFor();
    await page.waitForLoadState('networkidle');
    const text = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    for (const piece of mustSay) assert.ok(text.includes(piece), `/explorer?${query} says "${piece}" (it says: ${text.slice(0, 300)})`);
    await ana.shot(`explorer-${name}`, page, { fullPage: true });
  };
  await see(`block=${tx.block}`, /^Block /, [tx.block.toLocaleString('en-US'), '₳12.34'], 'block');
  await see(`tx=${tx.hash}`, 'Transaction', [tx.hash, '₳12.345678', `₳${(Number(tx.fee) / 1e6).toFixed(6)}`], 'tx');
  const to = tx.outputList[0].address;
  await see(`address=${to}`, /Address/, [to.slice(0, 14)], 'address');
  const bbk = (await ana.get('/v1/accounts/wallets')).portfolio.tokens.find((t) => t.ticker === 'BBK');
  await see(`token=${bbk.unit}`, /Ben Bucks/, ['BBK', '1,000'], 'token');
  const pool = (await ana.get('/v1/explorer/pools')).pools[0];
  await see(`pool=${pool.poolId}`, new RegExp(pool.ticker), [pool.ticker], 'pool');

  // Searching a transaction id finds it.
  await page.goto(`${base}/explorer`);
  await page.fill('.ex-head input', tx.hash);
  await page.click('.ex-head button[type=submit]');
  await page.getByRole('heading', { name: 'Transaction', exact: true }).waitFor();
});

test('both sign out, and sign in again with the wallet: the same profile, the same money', async () => {
  for (const p of [ana, ben]) {
    const page = p.page;
    await page.goto(`${base}/profile`);
    await page.getByRole('heading', { name: 'Security' }).waitFor();
    await page.getByRole('button', { name: 'Sign out', exact: true }).last().click();
    await page.waitForURL(`${base}/`);
    assert.equal((await p.call('/v1/sessions/current')).body.signedIn, false);
    await page.goto(`${base}/wallets`);
    await page.waitForURL(/\/signin\?next=%2Fwallets/);
    const pick = page.locator('button.wallet-pick', { hasText: 'Cardafin Web Wallet' });
    await pick.waitFor();
    const said = await p.sign(() => pick.click(), { button: 'Sign in', picture: 'wallet-sign-in-again' });
    assert.match(said.title, /^Sign in to /);
    await page.waitForURL(`${base}/wallets`);
    assert.equal((await p.get('/v1/profiles/me')).username, p.name);
    await p.shot('signed-in-again', page, { fullPage: true });
    await reconcile(p, expected[p.name], 'signed-in-again');
  }
  // And by email: Ben, with the address he added on Profile, from a page he was sent back from.
  const page = ben.page;
  await page.goto(`${base}/profile`);
  await page.getByRole('heading', { name: 'Security' }).waitFor();
  await page.getByRole('button', { name: 'Sign out', exact: true }).last().click();
  await page.waitForURL(`${base}/`);
  await page.goto(`${base}/history`);
  await page.waitForURL(/\/signin\?next=%2Fhistory/);
  await page.locator('#email').fill('ben.second@example.com');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('#code').fill(CODE);
  await page.waitForURL(`${base}/history`);
  assert.equal((await ben.get('/v1/profiles/me')).username, 'ben');
  await ben.shot('signed-in-by-email', page, { fullPage: true });
  await reconcile(ben, expected.ben, 'signed-in-by-email');
  assert.deepEqual([...ana.problems, ...ben.problems], [], 'nothing in the console, no failed request, nothing the site\'s security policy refuses, on the whole way');
});
