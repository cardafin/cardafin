// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /contracts in a real browser: the six kinds as cards, each with its picture; every ending of
// every contract walked on the diagram, step by step, against what the
// server played; the two other tabs; and one contract made by one person
// (on the form's own page) and bought by another on the Dev stand-in.
//
//   npm run test:e2e                              starts its own server (e2e/harness.mjs)
//   E2E_BASE=http://localhost:8807 node --experimental-strip-types --test e2e/contracts.e2e.mjs
//                                                 against a dev console that is already running

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { promisify } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..');
const SELLER = 'contracts-builder@example.com';
const BUYER = 'contracts-builder-b@example.com';

let base;
let context;
let close;

async function signIn(email) {
  const headers = { 'content-type': 'application/json', origin: base };
  await context.request.post(`${base}/v1/sessions/email/start`, { headers, data: { email } });
  const res = await context.request.post(`${base}/v1/sessions/email/verify`, { headers, data: { email, code: '111111' } });
  assert.ok(res.ok(), `sign-in as ${email}: ${res.status()}`);
  return headers;
}

/** A profile with a test wallet and a username, made the way a person would (scripts/link-test-wallets.mjs). */
async function person(email, wallet, username) {
  // Not spawnSync: with the harness the server is in this process, and it has to answer the script.
  await promisify(execFile)(process.execPath, ['scripts/link-test-wallets.mjs', '--email', email, '--wallets', wallet, '--base', base], { cwd: ROOT });
  const headers = await signIn(email);
  await context.request.post(`${base}/v1/profiles/username`, { headers, data: { username } });
}

const watch = (page) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/notifications|favicon/.test(m.text())) errors.push(m.text()); });
  return errors;
};

before(async () => {
  if (process.env.E2E_BASE) {
    base = process.env.E2E_BASE.replace(/\/$/, '');
    const { chromium } = createRequire(import.meta.url)('playwright');
    const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== '1' });
    context = await browser.newContext({ viewport: { width: 1520, height: 886 } });
    close = () => browser.close();
  } else {
    const { startHarness } = await import('./harness.mjs');
    const h = await startHarness();
    base = h.baseUrl;
    context = h.context;
    close = () => h.close();
  }
  await person(BUYER, 'erin', 'contractsbuyer');
  await person(SELLER, 'grace', 'contractsb');
});
after(async () => { await close?.(); });

test('the six kinds, each with one line and “Make one”, and the three lists', async () => {
  await signIn(SELLER);
  const page = await context.newPage();
  const errors = watch(page);
  await page.goto(`${base}/contracts`);
  await page.locator('.ct-card').first().waitFor();
  assert.deepEqual(await page.locator('.ct-card h3 a').allInnerTexts(), ['Sell for a price', 'Pay in parts', 'Paid over time', 'Borrow on a token', 'Dead man’s switch', 'Highest bid wins']);
  // Each card has its picture: an image that says what it shows, and that plays.
  assert.equal(await page.locator('.ct-card .lv.lv-play[role=img][aria-label]').count(), 6);
  assert.match(await page.locator('.ct-card[data-kind=sell] .lv').getAttribute('aria-label'), /^Sell for a price: /);
  assert.equal(await page.locator('.ct-card [style], .ct-card style').count(), 0, 'nothing in a picture is styled inline');
  assert.deepEqual(await page.locator('.ct-card').first().locator('.tag').allInnerTexts(), ['Escrow', 'Swap', 'Trade']);
  assert.equal(await page.locator('.ct-card .ct-card-for').first().innerText(), 'Sell a token for a price');
  assert.equal(await page.locator('.ct-card a.btn', { hasText: 'Make one' }).count(), 6);
  assert.deepEqual(await page.locator('.ct-head .seg > button[aria-pressed]').allInnerTexts(), ['All', 'Yours', 'Seen recently']);
  assert.match(await page.locator('.ct-intro').innerText(), /^Agreements that keep themselves\./);
  // A phone: the cards are one column, and nothing sticks out sideways.
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth), 'the list fits a phone');
  await page.goto(`${base}/contracts?c=auction`);
  await page.locator('.ct-stage').waitFor();
  assert.ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth), 'a contract fits a phone');
  // A kind's own page: its picture, playing, with its three steps beside it.
  assert.equal(await page.locator('.px-stage[data-kind=auction] .lv.lv-play').count(), 1);
  assert.deepEqual(await page.locator('.px-stage .px-steps li > span:last-child').allInnerTexts(), ['Token goes in', 'Bids come in', 'Highest bid gets it']);
  await page.goto(`${base}/contracts?c=sell&tab=who`);
  await page.locator('.ct-who-table').waitFor();
  assert.ok(await page.evaluate(() => document.scrollingElement.scrollWidth <= window.innerWidth), 'the table fits a phone');
  assert.deepEqual(errors, []);
  await page.close();
});

test('every ending of every contract, step by step, shows what the server played', async () => {
  await signIn(SELLER);
  const page = await context.newPage();
  const errors = watch(page);
  // Less motion: the stage does not run by itself, each stop is clicked.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { kinds } = await (await context.request.get(`${base}/v1/contracts/kinds`)).json();
  let walked = 0;
  for (const { id } of kinds) {
    const kind = await (await context.request.get(`${base}/v1/contracts/kind?c=${id}`)).json();
    await page.goto(`${base}/contracts?c=${id}`);
    const stage = page.locator('.ct-stage');
    await stage.waitFor();
    assert.deepEqual(await stage.locator('.ct-endings button').allInnerTexts(), kind.endings.map((e) => e.label), id);
    assert.deepEqual(await stage.locator('.ct-party b').allInnerTexts(), kind.parties.map((p) => p.name), id);
    for (const ending of kind.endings) {
      await stage.locator('.ct-endings button', { hasText: ending.label }).click();
      assert.equal(await stage.getAttribute('data-ending'), ending.id);
      assert.deepEqual(await stage.locator('.ct-stop-name').allInnerTexts(), ending.steps.map((s) => s.stop), `${id}/${ending.id}`);
      for (const [n, step] of ending.steps.entries()) {
        const where = `${id}/${ending.id}/${n} ${step.stop}`;
        await stage.locator('.ct-stop-name').nth(n).click();
        assert.equal(await stage.getAttribute('data-step'), String(n), where);
        assert.equal(await stage.getAttribute('data-phase'), 'block', where);
        assert.equal(await stage.getAttribute('data-refused'), String(step.refused), where);
        assert.equal(await stage.locator('.ct-caption').innerText(), step.then.replace(/^It is in block [\d,]+\. /, ''), where);
        // In simple mode a step that is done says its day and time; the block number shows only with "Show details" on.
        if (step.refused) assert.equal(await stage.locator('.ct-status').innerText(), step.verdict === 'stale' ? 'Refused by the network' : 'Refused by the contract', where);
        else assert.match(await stage.locator('.ct-status').innerText(), /^Done on \d{1,2} [A-Z][a-z]{2}, \d\d:\d\d$/, where);
        assert.doesNotMatch(await stage.locator('.ct-line').innerText(), /block/i, `${where}: no block number in simple mode`);
        for (const p of kind.parties) {
          const units = await stage.locator(`.ct-party[data-role="${p.role}"] .chip`).evaluateAll((chips) => chips.map((c) => c.dataset.unit));
          assert.deepEqual(units, step.holdings[p.role].map((c) => c.unit), `${where}: what the ${p.role} holds`);
          if (units.length === 0) assert.equal(await stage.locator(`.ct-party[data-role="${p.role}"] .ct-nothing`).innerText(), 'Nothing', where);
        }
        const inside = await stage.locator('.ct-ring .chip').evaluateAll((chips) => chips.map((c) => c.dataset.unit));
        assert.deepEqual(inside, (step.contract ?? []).map((c) => c.unit), `${where}: what the contract holds`);
        assert.match(await stage.locator('.ct-stop').nth(n).locator('.ct-when').innerText(), /^\d{1,2} [A-Z][a-z]{2}, \d\d:\d\d · /, `${where}: the day and the time, no block number`);
        assert.equal(step.asExpected, true, where);
        walked += 1;
      }
      assert.equal(await stage.getAttribute('data-done'), 'true', `${id}/${ending.id}`);
    }
  }
  assert.equal(kinds.length, 6);
  assert.ok(walked >= 75, `${walked} steps walked`);
  assert.deepEqual(errors, []);
  await page.close();
});

test('with motion, an ending plays by itself to its end; the address bar keeps tab and ending', async () => {
  await signIn(SELLER);
  const page = await context.newPage();
  const errors = watch(page);
  await page.goto(`${base}/contracts?c=sell&end=back`);
  const stage = page.locator('.ct-stage');
  await stage.waitFor();
  assert.equal(await stage.getAttribute('data-phase'), 'mempool');
  assert.equal(await stage.locator('.ct-caption').innerText(), 'The seller puts Sea atlas into the contract. That is where it stays now, with nobody.');
  assert.equal(await stage.locator('.ct-status').innerText(), 'Sent. Waiting for the network');
  assert.equal(await stage.locator('.ct-party[data-role="seller"] .ct-nothing').count(), 1, 'the token has left the seller');
  assert.equal(await stage.locator('.ct-ring .chip').count(), 0, 'and is not in the contract yet');
  await stage.locator('.ct-tile').first().waitFor();
  await page.waitForFunction(() => document.querySelector('.ct-stage')?.dataset.done === 'true', null, { timeout: 30_000 });
  assert.match(await stage.locator('.ct-caption').innerText(), /The seller has the Sea atlas again/);
  await stage.locator('.ct-endings button', { hasText: 'Nobody buys it' }).click();
  assert.match(page.url(), /end=nobody/);
  await page.locator('.ct-tabs > button[aria-pressed]', { hasText: 'Who can do what' }).click();
  assert.match(page.url(), /tab=who/);
  await page.locator('.ct-who-table').waitFor();
  assert.equal(await page.locator('.ct-who-table tbody tr').count(), 3);
  assert.deepEqual(await page.locator('.ct-who-table th').allInnerTexts(), ['What', 'Who', 'The contract checks', 'Where it goes']);
  assert.deepEqual(await page.locator('.ct-notes h3').allInnerTexts(), ['Nobody holds it', 'Nothing is stuck', 'What lies beside it', 'What a contract cannot know']);
  await page.locator('.ct-tabs > button[aria-pressed]', { hasText: 'Code' }).click();
  assert.match(page.url(), /tab=code/);
  await page.locator('.ct-file').first().waitFor();
  assert.equal(await page.locator('[data-fact=hash]').innerText(), '3463b3bf6a9052125d954938a82656fc7ac8633b6f49f1bfe27c1fd1');
  assert.equal(await page.locator('[data-fact=address]').innerText(), 'addr_test1wq6x8vald2g9yyjaj4yn32px2m784jrr8dh5nudluf7pl5gw8n0vw');
  assert.equal(await page.locator('[data-fact=compiled]').innerText(), 'Plutus V3, 1,619 bytes');
  assert.deepEqual(await page.locator('.ct-file-head span').allInnerTexts(), ['sell.ak The contract, in Aiken', 'ledger.ak The questions it asks of a transaction']);
  assert.match(await page.locator('[data-file="sell.ak"] pre').innerText(), /^use ledger\.\{\n {2}Address, OutputReference, Token, Transaction, after, before, gets, gets_all,\n {2}has, here, payable,\n\}/);
  assert.match(await page.locator('[data-file="ledger.ak"] pre').innerText(), /pub fn add\(value: Value, token: Token, more: Int\) -> Value \{/);
  assert.match(await page.locator('.ct-say').innerText(), /Aiken 1\.1\.24 makes the hash out of the code below\./);
  assert.deepEqual(errors, []);
  await page.close();
});

test('on Dev: one person sells, another buys with the link; both find it under Yours', async () => {
  await signIn(SELLER);
  const page = await context.newPage();
  const errors = watch(page);
  await page.goto(`${base}/contracts?c=sell`);
  await page.getByRole('button', { name: 'Sell something' }).click();
  const form = page.locator('form.ct-form');
  await form.locator('#ct-f-price').waitFor();
  // Beside the form, the picture as it stands before anything is made: step 1 is next.
  assert.equal(await page.locator('.ct-how .px-stage').getAttribute('data-at'), '0');
  assert.deepEqual(await page.locator('.ct-how .px-steps li').evaluateAll((all) => all.map((li) => li.className)), ['now', 'todo', 'todo']);
  assert.match(await form.locator('.note.warn').innerText(), /stand-in/);
  assert.ok((await form.locator('#ct-f-thing option').count()) >= 1, 'she has a token to sell');
  // The form asks what, not from where: where it comes from is a line of text.
  assert.equal(await form.locator('select#ct-from').count(), 0);
  assert.match(await form.locator('#ct-from').innerText(), /^From Grace(, account \d)?\.( Change)?$/);
  await form.locator('#ct-f-price').fill('5');
  await form.locator('#ct-f-lasts').fill('30');
  await form.locator('select[aria-label="Minutes, hours or days"]').selectOption({ label: 'minutes' });
  await form.getByRole('button', { name: 'Sell something' }).click();
  await page.waitForURL(/[?&]id=/);
  await page.locator('.ct-one').waitFor();
  const link = page.url();
  assert.equal(await page.locator('.ct-head .status').innerText(), 'Open');
  // Its picture stands where the contract is: the token is in, a buyer is waited for.
  assert.equal(await page.locator('.ct-one .px-stage .lv.lv-still[role=img]').count(), 1);
  assert.deepEqual(await page.locator('.ct-one .px-steps li').evaluateAll((all) => all.map((li) => li.className)), ['done', 'now', 'todo']);
  assert.match(await page.locator('.ct-body .note.warn').innerText(), /nothing leaves your wallet/);
  assert.ok((await page.locator('.ct-one .chip').count()) >= 2, 'the token and what lies beside it');
  assert.match(await page.locator('.ct-people').innerText(), /Seller\s+you/);
  assert.equal(await page.locator('[data-action]').count(), 1, 'the seller is offered one thing');
  assert.equal(await page.locator('[data-action="take-back"]').innerText(), 'Take it back');
  // Only what can be done now is a button; where it stands is one line.
  assert.equal(await page.locator('.ct-acts button.btn').count(), 1);
  assert.equal(await page.locator('.ct-acts button[disabled]').count(), 0);
  assert.match(await page.locator('.ct-standing').innerText(), /^Waiting for a buyer, until .+\. You can take it back\.$/);
  assert.match(await page.locator('[data-step="open"]').innerText(), /Put in\s+You put in .+\./);
  await page.goto(`${base}/contracts?list=yours`);
  await page.locator('.ct-rows tbody tr').first().waitFor();
  assert.match(await page.locator('.ct-rows tbody tr').first().innerText(), /Sell for a price · you are the seller/);

  await signIn(BUYER);
  await page.goto(link);
  await page.locator('[data-action="buy"]').waitFor();
  assert.match(await page.locator('.ct-people').innerText(), /Seller\s+@contractsb/);
  assert.equal(await page.locator('.ct-acts button.btn').count(), 1, 'the buyer is offered one thing: to buy it');
  assert.match(await page.locator('.ct-standing').innerText(), /^For sale for ₳5 until .+\.$/);
  await page.locator('[data-action="buy"]').click();
  await page.locator('.ct-head .status', { hasText: 'Over' }).waitFor();
  // Over: what happened, in one line for the one who looks, and each step with who and how much.
  assert.match(await page.locator('[data-outcome]').innerText(), /^You bought .+ for ₳5\.$/);
  assert.deepEqual(await page.locator('.ct-one .px-steps li').evaluateAll((all) => all.map((li) => li.className)), ['done', 'done', 'done']);
  assert.match(await page.locator('[data-step="open"]').innerText(), /@contractsb put in .+\./);
  assert.match(await page.locator('[data-step="buy"]').innerText(), /You paid ₳5 to @contractsb and took out .+\./);
  assert.equal(await page.locator('[data-action]').count(), 0);
  assert.deepEqual(await page.locator('.ct-one .timeline li[data-step] b').allInnerTexts(), ['Put in', 'Buy it']);
  await page.goto(`${base}/contracts?list=yours`);
  await page.locator('.ct-rows tbody tr').first().waitFor();
  assert.match(await page.locator('.ct-rows tbody tr').first().innerText(), /You bought .+ for ₳5\.[\s\S]*Over/);
  // The seller reads the same ending from her side.
  await signIn(SELLER);
  await page.goto(link);
  await page.locator('[data-outcome]').waitFor();
  assert.equal(await page.locator('[data-outcome]').innerText(), '@contractsbuyer bought it for ₳5. You were paid ₳5.');
  assert.match(await page.locator('[data-step="buy"]').innerText(), /@contractsbuyer paid ₳5 to you and took out .+\./);
  await signIn(BUYER);
  await page.goto(`${base}/contracts?list=seen`);
  await page.locator('.ct-rows tbody tr').first().waitFor();
  assert.match(await page.locator('.ct-rows tbody tr').first().innerText(), /Sell for a price/);
  assert.deepEqual(errors, []);
  await page.close();
});
