// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet does by itself, in the real extension in Chromium against a
// cardafin dev server (the in-memory Dev network): a wallet with a passphrase;
// its own Send to a second wallet (one person, several, a token, everything);
// the address book and what Send says of an address; coins (freeze, label,
// choose which pay); a watch-only wallet, which signs nothing; signing for
// another computer and back, between two separate installs of the wallet; a
// backup saved as a file, the wallet wiped, the backup brought back; choosing
// who is asked about the chain (and asking Chrome for that one host); staking
// and the vote; the history as a CSV file; tidy up; tokens; the wallet in a tab.
//
//   node --test --test-concurrency=1 extension/e2e/features.e2e.mjs
//
//   WALLET_E2E_BASE   a dev console that is already running (default: it starts a fresh one for itself)
//   WALLET_E2E_SHOTS  where pictures go (default: none are taken)
//
// "Two installs": the wallet loaded twice into one browser, from two folders.
// Each has its own id, its own storage and its own background worker, as two
// browser profiles would; one browser is open at a time.
//
// Playwright is not a dependency of this repo: npm i --no-save playwright.
// Only test wallets and made-up money: nothing here touches a real network.

import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { devServer } from '../../e2e/server.mjs';
import { EXTENSION, confirmSend, fillSend, firstRun, launch, openPlace, showDetails, uiCall, useDevServer, walletState } from './driver.mjs';

const server = await devServer(process.env.WALLET_E2E_BASE);
const BASE = server.base;
const HOST = BASE.replace(/^https?:\/\//, '');
const SHOTS = process.env.WALLET_E2E_SHOTS ?? null;
const PASSWORD = 'correct horse battery staple';
const BACKUP_PASSWORD = 'a password for the backup file';
const PASSPHRASE = 'only I know this one';
const scratch = mkdtempSync(path.join(tmpdir(), 'cardafin-wallet-e2e-'));
const COPY = path.join(scratch, 'second-install');

let wallet;
let popup;      // the first install: online
let cold;       // the second install: never reaches a server; it holds Grace's keys
let shot = 0;
const made = {}; // what is remembered from one test to the next

const picture = async (page, name) => {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: path.join(SHOTS, `f${String(shot).padStart(2, '0')}-${name}.png`) });
};
const ui = (method, params) => uiCall(popup, method, params);
const screen = (name, page = popup) => page.locator(`main[data-screen="${name}"]`);
const reload = async (page = popup) => { await page.reload(); await page.locator('main.main').waitFor(); };
const useWallet = async (id) => {
  await popup.selectOption('#wallet-pick', id);
  await popup.waitForFunction((w) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === w), id);
  await popup.click('#tab-home');
  await popup.locator('#balance .bal').first().waitFor();
};
const idOf = async (name) => (await walletState(popup)).wallets.find((w) => w.name === name).id;
const addressOf = async (name) => (await walletState(popup)).wallets.find((w) => w.name === name).accounts[0].paymentAddress;
const balanceOf = async (walletId) => Object.fromEntries((await ui('assets', { walletId })).value.assets.map((a) => [a.name, a.text]));
/** Save what a button downloads, and give back its text and its name. */
async function saved(page, click) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  const file = path.join(scratch, download.suggestedFilename());
  await download.saveAs(file);
  return { name: download.suggestedFilename(), file, text: readFileSync(file, 'utf8') };
}

before(async () => {
  const res = await fetch(`${BASE}/dev/config`).catch(() => undefined);
  if (!res?.ok) throw new Error(`no cardafin dev server at ${BASE}`);
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  cpSync(EXTENSION, COPY, { recursive: true, filter: (src) => !/\/(e2e|test)(\/|$)/.test(src.slice(EXTENSION.length)) });
  wallet = await launch({ scale: 2, extensions: [EXTENSION, COPY] });
  assert.equal(wallet.installs.length, 2);
  assert.notEqual(wallet.installs[0].extensionId, wallet.installs[1].extensionId, 'two installs, two ids');
  popup = await wallet.installs[0].popup();
  popup.on('pageerror', (e) => process.stderr.write(`popup error: ${e.message}\n`));
  await firstRun(popup, { password: PASSWORD, name: 'Everyday' });
  await useDevServer(popup, BASE);
  assert.equal((await ui('addTestWallets')).ok, true);
  await reload();
  await useWallet('alice');
});

after(async () => {
  await wallet?.close();
  await server.stop();
  rmSync(scratch, { recursive: true, force: true });
  if (SHOTS) process.stdout.write(`pictures: ${SHOTS}\n`);
});

test('home: ADA and tokens as equal rows, Receive and Send, what happened lately, and who supplies chain data', async () => {
  const rows = await popup.locator('#balance .bal').evaluateAll((els) => els.map((e) => [e.firstElementChild.textContent, e.querySelector('.amt .mono').textContent]));
  assert.deepEqual(rows.map((r) => r[0]), ['ADA', 'DRIP', 'PLOT']);
  assert.match(rows[0][1], /^[\d,]+\.\d{2}$/);
  assert.equal(await popup.locator('#balance .bal small').count(), 0, 'no policy ids for someone who did not ask');
  assert.match(await popup.locator('#recent').innerText(), /Received[\s\S]*\+₳[\d,]+\.\d{2}/);
  assert.equal(await popup.locator('#source').textContent(), HOST);
  assert.deepEqual(await popup.locator('#more-list .place .strong').count(), 0, 'More is not open on Home');
  await popup.click('#tab-more');
  assert.deepEqual(await popup.locator('#more-list .place .strong').allTextContents(), ['Tokens', 'Address book', 'Websites', 'Chain data', 'Backup']);
  await picture(popup, 'more-simple');
  await showDetails(popup, true);
  await popup.click('#tab-more');
  assert.deepEqual(await popup.locator('#more-list .place .strong').allTextContents(), ['Tokens', 'Address book', 'Websites', 'Chain data', 'Backup', 'Staking and vote', 'Coins', 'Addresses', 'Tidy up', 'Sign for another computer', 'Watch a wallet']);
  await popup.click('#tab-home');
  assert.equal(await popup.locator('#balance .bal small').count(), 2, 'with details on, each token says its policy');
  await showDetails(popup, false);
  // A place that is a detail, asked for with details off, is the More list.
  const direct = await wallet.installs[0].popup('?go=coins');
  await direct.locator('main[data-screen="more"]').waitFor();
  await direct.close();
});

test('create a wallet with 12 words and a passphrase: explained, typed twice, shown again only after the password', async () => {
  await popup.click('#tab-settings');
  await popup.click('#add-wallet');
  await screen('add-words').locator('ol.words li').nth(23).waitFor();
  await popup.selectOption('#word-count', '12');
  await popup.waitForFunction(() => document.querySelectorAll('ol.words li').length === 12);
  const words = await popup.locator('ol.words li').allTextContents();
  assert.match(await popup.locator('.note.warn').innerText(), /These 12 words are the wallet/);
  await popup.click('#words-next');
  for (const label of await popup.locator('.three label').allTextContents()) {
    const n = Number(label.replace('Word ', ''));
    await popup.fill(`#w${n - 1}`, words[n - 1]);
  }
  await popup.click('#check-next');
  await screen('add-name').waitFor();
  await popup.fill('#name', 'Vault');
  assert.equal(await popup.locator('#passphrase').isVisible(), false, 'folded away until asked for');
  await popup.click('#passphrase-fold summary');
  assert.match(await popup.locator('#passphrase-fold .note').innerText(), /An extra word that makes a different wallet\. Forget it and the money is gone/);
  await popup.fill('#passphrase', PASSPHRASE);
  await popup.fill('#passphrase2', `${PASSPHRASE}?`);
  await picture(popup, 'create-passphrase');
  await popup.click('#finish');
  assert.equal(await popup.locator('#error').textContent(), 'The two passphrases are not the same.');
  assert.equal(await popup.locator('#name').inputValue(), 'Vault', 'what was typed is still there');
  await popup.fill('#passphrase2', PASSPHRASE);
  await popup.click('#finish');
  await screen('home').waitFor();
  const vault = (await walletState(popup)).wallets.find((w) => w.name === 'Vault');
  assert.equal(vault.passphrase, true);
  made.vault = { words, address: vault.accounts[0].paymentAddress, stake: vault.accounts[0].stakeAddress };

  // The same 12 words without the passphrase are another wallet.
  await popup.click('#tab-settings');
  await popup.click('#add-wallet');
  await popup.click('#path-import');
  await popup.fill('#secret', words.join(' '));
  await popup.locator('#found.pos', { hasText: 'This is a 12-word recovery phrase.' }).waitFor();
  await popup.click('#secret-next');
  await popup.fill('#name', 'Plain');
  assert.equal(await popup.locator('#passphrase-fold summary').textContent(), 'This phrase has a passphrase');
  await popup.click('#finish');
  await screen('home').waitFor();
  const plain = (await walletState(popup)).wallets.find((w) => w.name === 'Plain');
  assert.equal(plain.passphrase, false);
  assert.notEqual(plain.accounts[0].stakeAddress, made.vault.stake, 'the passphrase makes a different wallet');

  await popup.click('#tab-settings');
  const row = popup.locator('.wrow', { hasText: 'Vault' });
  assert.equal(await row.locator('[data-badge="passphrase"]').count(), 1, 'a wallet with a passphrase says so in the list');
  await row.locator('[data-act="words"]').click();
  await popup.fill('#pw', PASSWORD);
  await popup.click('#reveal');
  await popup.locator('#words li').nth(11).waitFor();
  assert.deepEqual(await popup.locator('#words li').allTextContents(), words);
  assert.equal(await popup.locator('#shown-passphrase').textContent(), '••••••••');
  await popup.click('#see-passphrase');
  assert.equal(await popup.locator('#shown-passphrase').textContent(), PASSPHRASE);
  await picture(popup, 'settings-words-and-passphrase');
  await popup.click('#form-cancel');
});

test('the address book, and what Send says of an address: in the book, not checked, paid before', async () => {
  await useWallet('alice');
  made.everyday = await addressOf('Everyday');
  made.bob = await addressOf('Bob');
  await openPlace(popup, 'book');
  await popup.click('#contact-add');
  await popup.fill('#contact-name', 'Ben');
  await popup.fill('#contact-address', 'not an address');
  await popup.click('#contact-save');
  await popup.locator('#error').waitFor();
  assert.equal(await popup.locator('#contact-name').inputValue(), 'Ben');
  await popup.fill('#contact-address', made.bob);
  await popup.fill('#contact-note', 'Coffee');
  await popup.click('#contact-save');
  await popup.locator('#said', { hasText: 'Ben is in your address book.' }).waitFor();
  assert.match(await popup.locator('.contact').innerText(), /Ben\s+Not checked\s+addr_test1\S+…\S+ · Coffee/);
  assert.equal(await popup.locator('.contact [data-mark="unchecked"]').count(), 1);
  await picture(popup, 'address-book');

  await popup.click('#tab-send');
  await popup.locator('#book-0').selectOption({ label: 'Ben' });
  assert.equal(await popup.locator('#to-0').inputValue(), made.bob);
  await popup.locator('#to-0-hint .tag', { hasText: 'Ben' }).waitFor();
  assert.match(await popup.locator('#to-0-hint').innerText(), /“Ben” is in your address book, but you have not checked this address with them\./);
  await popup.fill('#to-0', 'addr_test1nonsense');
  await popup.locator('#to-0-hint.err').waitFor();

  // "I checked it" is there for everyone: Send's warning must be something a person can act on.
  await openPlace(popup, 'book');
  await popup.locator('.contact [data-act="verify"]').click();
  await popup.locator('.contact [data-mark="checked"]').waitFor();
  await popup.click('#tab-send');
  await popup.fill('#to-0', made.bob);
  await popup.locator('#to-0-hint .tag', { hasText: 'Ben' }).waitFor();
  assert.doesNotMatch(await popup.locator('#to-0-hint').innerText(), /not checked/);
});

test('send to one person: "You pay" in the dark row, the fee, where it goes; then Sent, and the money is in the second wallet', async () => {
  const beforeAda = (await balanceOf('alice')).ADA;
  await fillSend(popup, [{ address: made.everyday, amounts: [{ amount: '25' }] }]);
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#title').textContent(), 'Pay ₳25.00');
  assert.equal(await popup.locator('#money .pay-row > :first-child').textContent(), 'You pay');
  assert.match(await popup.locator('#money .pay-row > :last-child').innerText(), /^₳25\.\d{2,6}$/);
  assert.match(await popup.locator('#money').innerText(), /Network fee\s+₳0\.\d{2,6}/);
  assert.match(await popup.locator('#details').innerText(), /To someone else\s+addr_test1\S+…\S+\s+₳25\.00[\s\S]*Back to you/);
  assert.equal(await popup.locator('#confirm').textContent(), 'Send');
  assert.equal(await popup.locator('#carry').count(), 0, '"Sign on another computer" is a detail for a wallet that can sign');
  assert.equal(await popup.locator('#draft-detail').count(), 0);
  await picture(popup, 'send-review');
  const txHash = await confirmSend(popup);
  assert.match(txHash, /^[0-9a-f]{64}$/);
  await screen('home').waitFor();
  await popup.waitForFunction((b) => document.querySelector('#balance .bal .amt .mono')?.textContent !== b, beforeAda);
  assert.deepEqual(await balanceOf(await idOf('Everyday')), { ADA: '25' });
  assert.match(await popup.locator('#recent .hist').first().innerText(), /Sent[\s\S]*−₳25\.\d+/);
  made.firstTx = txHash;
});

test('send to several people, with a token: one transaction; the form refuses what is not an amount', async () => {
  await popup.click('#tab-send');
  await popup.click('#send-clear');
  await popup.fill('#to-0', made.everyday);
  await popup.locator('#to-0-hint', { hasText: /You have paid this address once before\. Paying an address again lets anyone see the payments go to the same person\./ }).waitFor();
  await popup.fill('#amount-0-0', 'five');
  await popup.click('#review');
  assert.equal(await popup.locator('#error').textContent(), 'Five is not an amount of ADA.');
  assert.equal(await popup.locator('#to-0').inputValue(), made.everyday, 'nothing typed was lost');

  await fillSend(popup, [
    { address: made.everyday, amounts: [{ amount: '5' }, { amount: '10', asset: 'DRIP' }] },
    { address: made.bob, amounts: [{ amount: '3.5' }] },
  ]);
  await screen('confirm').waitFor();
  const details = await popup.locator('#details').innerText();
  assert.match(details, /To someone else\s+addr_test1\S+…\S+\s+₳5\.00\s+10 DRIP/);
  assert.match(details, /To Ben\s+In your address book\. You checked this address\.\s+addr_test1\S+…\S+\s+₳3\.50/);
  assert.match(await popup.locator('#money .pay-row > :last-child').innerText(), /^₳8\.\d{2,6}\s+10 DRIP/);
  assert.match(await popup.locator('#warnings').innerText(), /You have paid this address once before/);
  await picture(popup, 'send-review-several-and-token');
  await confirmSend(popup);
  await screen('home').waitFor();
  assert.deepEqual(await balanceOf(await idOf('Everyday')), { ADA: '30', DRIP: '10' });
});

test('send everything, from the wallet that was made here: it signs with its own key and ends empty', async () => {
  await useWallet(await idOf('Everyday'));
  assert.deepEqual(await popup.locator('#balance .bal > :first-child').allTextContents(), ['ADA', 'DRIP']);
  const alice = await addressOf('Alice');
  await fillSend(popup, [{ address: alice, amounts: [] }], { sendAll: true });
  await screen('confirm').waitFor();
  assert.match(await popup.locator('#money .pay-row > :last-child').innerText(), /^₳30\.00\s+10 DRIP/);
  assert.equal(await popup.locator('#details .pairs > *', { hasText: 'Back to you' }).count(), 0, 'nothing comes back');
  await confirmSend(popup);
  await popup.waitForFunction(() => document.querySelectorAll('#balance .bal').length === 1);
  assert.deepEqual(await balanceOf(await idOf('Everyday')), { ADA: '0' });
  await useWallet('alice');
});

test('coins: a frozen coin is not spent; a label stays; coins chosen by hand are the ones that pay', async () => {
  await showDetails(popup, true);
  await openPlace(popup, 'coins');
  await popup.locator('[data-coin]').first().waitFor();
  const coins = (await ui('coins')).value.coins.map((c) => ({ ref: c.ref, lovelace: BigInt(c.lovelace) })).sort((a, b) => (a.lovelace < b.lovelace ? 1 : -1));
  const total = coins.reduce((n, c) => n + c.lovelace, 0n);
  const big = coins[0];
  const row = (ref) => popup.locator(`[data-coin="${ref}"]`);
  await row(big.ref).locator('[data-act="freeze"]').click();
  await row(big.ref).locator('[data-mark="frozen"]').waitFor();
  assert.equal(await row(big.ref).locator('[data-act="pick"]').isDisabled(), true, 'a frozen coin cannot be chosen');
  assert.match(await popup.locator('#coins-total').innerText(), /of it frozen/);
  await row(big.ref).locator('[data-act="label"]').click();
  await popup.fill('#coin-label', 'Rent, do not touch');
  await popup.click('#coin-label-save');
  await row(big.ref).locator('[data-label]', { hasText: 'Rent, do not touch' }).waitFor();
  await picture(popup, 'coins-frozen-labelled');

  // More than everything that is not frozen: refused, though the account holds enough.
  const over = (total - big.lovelace) / 1_000_000n + 50n;
  assert.ok(over * 1_000_000n < total);
  await fillSend(popup, [{ address: made.bob, amounts: [{ amount: String(over) }] }]);
  await popup.locator('#error').waitFor();
  assert.equal(await screen('confirm').count(), 0);
  made.frozenRefusal = await popup.locator('#error').textContent();
  // A site is not shown it, and a transaction that spends it is not signed (lib tests); here: the wallet's own payments.

  // Chosen by hand: one small coin pays, and only that one.
  const small = coins.find((c) => c.lovelace >= 10_000_000n && c.ref !== big.ref && c.lovelace < 400_000_000n) ?? coins[1];
  await openPlace(popup, 'coins');
  await row(small.ref).locator('[data-act="pick"]').check();
  await popup.click('#coins-pay');
  await screen('send').waitFor();
  assert.equal(await popup.locator('#coins-chosen').textContent(), '1 chosen');
  await popup.fill('#to-0', made.bob);
  await popup.fill('#amount-0-0', '2');
  await popup.click('#review');
  await screen('confirm').waitFor();
  assert.match(await popup.locator('#draft-detail').innerText(), /Coins spent\s+1/);
  await picture(popup, 'send-review-details-chosen-coin');
  await confirmSend(popup);
  const left = (await ui('coins')).value.coins.map((c) => c.ref);
  assert.ok(!left.includes(small.ref), 'the chosen coin was spent');
  assert.ok(left.includes(big.ref), 'the frozen coin is still there');

  await openPlace(popup, 'coins');
  await row(big.ref).locator('[data-act="freeze"]').click();
  await popup.waitForFunction((ref) => !document.querySelector(`[data-coin="${ref}"] [data-mark="frozen"]`), big.ref);
  await fillSend(popup, [{ address: made.bob, amounts: [{ amount: String(over) }] }]);
  await screen('confirm').waitFor();
  await popup.click('#confirm-back');
  await screen('send').waitFor();
  assert.equal(await popup.locator('#amount-0-0').inputValue(), String(over), 'back from the review, the form is as it was');
  await popup.click('#send-clear');
});

test('addresses: each one of the account, with its path; a label of your own', async () => {
  await openPlace(popup, 'addresses');
  const first = popup.locator('.address').first();
  await first.waitFor();
  await first.locator('[data-act="label"]').click();
  await popup.fill('#address-label', 'Salary');
  await popup.click('#address-label-save');
  await popup.locator('.address [data-label]', { hasText: 'Salary' }).waitFor();
  await picture(popup, 'addresses');
});

test('staking on the Dev network: move to another pool, and it is so; the vote is set to abstain; rewards and stopping are offered', async () => {
  await openPlace(popup, 'staking');
  await popup.locator('#staked-with').waitFor();
  const was = await popup.locator('#staked-with').textContent();
  assert.match(await popup.locator('#rewards').textContent(), /^₳\d+\.\d{2}$/);
  await popup.locator('.pool').first().waitFor();
  await picture(popup, 'staking');
  const target = popup.locator('.pool', { has: popup.locator('[data-act="delegate"]') }).first();
  const targetName = (await target.locator('.clip').innerText()).trim();
  await target.locator('[data-act="delegate"]').click();
  await screen('confirm').waitFor();
  made.stakeTitle = await popup.locator('#title').textContent();
  assert.match(await popup.locator('main.main').innerText(), /pool1/);
  assert.equal(await popup.locator('#confirm').textContent(), 'Stake');
  await picture(popup, 'staking-review');
  await confirmSend(popup);
  await screen('staking').waitFor();
  await popup.waitForFunction((w) => document.querySelector('#staked-with') && document.querySelector('#staked-with').textContent !== w, was);
  assert.ok(targetName.includes((await popup.locator('#staked-with').textContent()).split(' ')[0]), 'now staked with the pool that was chosen');

  for (const id of ['drep', 'abstain', 'noConfidence']) assert.ok((await popup.locator(`label:has(#vote-${id}) .small`).textContent()).length > 20, 'each choice is explained in a sentence');
  await popup.check('#vote-abstain');
  await popup.click('#vote-set');
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').textContent(), 'Set my vote');
  made.voteReview = await popup.locator('main.main').innerText();
  await confirmSend(popup);
  await screen('staking').waitFor();
  await popup.locator('#vote-now', { hasText: 'Abstain' }).waitFor();

  await popup.click('#collect');
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').textContent(), 'Collect');
  await popup.click('#confirm-back');
  await popup.click('#stop-staking');
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').textContent(), 'Stop staking');
  await popup.click('#confirm-back');
  await screen('staking').waitFor();
});

test('tidy up: says first that it ties addresses together, and shows the one coin it would make', async () => {
  await openPlace(popup, 'tidy');
  assert.match(await popup.locator('#tidy-warning').innerText(), /show everyone that their addresses belong to one wallet/);
  await popup.fill('#tidy-max', '100');
  await popup.click('#tidy-review');
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').textContent(), 'Tidy up');
  assert.match(await popup.locator('main.main').innerText(), /Back to you/);
  await picture(popup, 'tidy-review');
  await popup.click('#confirm-back');
  await screen('tidy').waitFor();
});

test('tokens: names and amounts; policy and fingerprint are details; pictures are off, and the switch says who would learn what', async () => {
  await showDetails(popup, false);
  await openPlace(popup, 'tokens');
  assert.deepEqual(await popup.locator('#tokens .token .strong').allTextContents(), ['ADA', 'DRIP', 'PLOT']);
  assert.equal(await popup.locator('.token-detail').count(), 0);
  assert.equal(await popup.locator('#tokens img').count(), 0, 'no picture is drawn while pictures are off');
  assert.equal(await popup.locator('#token-pictures').isChecked(), false);
  assert.match(await popup.locator('#pictures-box').innerText(), /Off: no picture is fetched\. On, one server learns which tokens you hold\./);
  await popup.locator('#token-pictures').setChecked(true);
  await popup.locator('#pictures-box', { hasText: 'On: ipfs.io is asked for each picture' }).waitFor();
  await popup.locator('#token-pictures').setChecked(false);
  await popup.waitForFunction(() => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.settings.loadTokenPictures === false));
  await showDetails(popup, true);
  await openPlace(popup, 'tokens');
  assert.equal(await popup.locator('.token-detail').count(), 2);
  assert.match(await popup.locator('.token-detail').first().innerText(), /Policy\s+[0-9a-f]{12}…[0-9a-f]{8}[\s\S]*Fingerprint\s+asset1/);
  await picture(popup, 'tokens-details');
});

test('history: every payment made here is listed, and "Save as CSV" saves a real file', async () => {
  await popup.click('#tab-activity');
  await popup.locator('#history .hist').first().waitFor();
  assert.ok(await popup.locator('#history .hist').count() >= 4);
  assert.equal(await popup.locator(`#history .hist[data-tx="${made.firstTx}"]`).count(), 1);
  assert.match(await popup.locator('#activity').innerText(), /Payment from the wallet/);
  const csv = await saved(popup, () => popup.click('#save-csv'));
  assert.match(csv.name, /^cardafin-Alice-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(csv.text.split('\n')[0], /^date \(UTC\),kind,ada,/);
  assert.ok(csv.text.includes(made.firstTx));
  await popup.locator('#said', { hasText: /Saved \d+ rows as cardafin-Alice/ }).waitFor();
  await picture(popup, 'activity-history');
});

test('who is asked about the chain: said for every network; choosing another asks Chrome for that one host', async () => {
  await openPlace(popup, 'chain');
  assert.equal(await popup.locator('#chain-host').textContent(), HOST);
  assert.match(await popup.locator('#chain-learns').textContent(), new RegExp(`Only ${HOST.replace('.', '\\.')} is asked`));
  assert.equal(await popup.locator('[data-network="dev"] [data-act="change"]').count(), 0);
  await popup.selectOption('#network', 'preprod');
  await popup.locator('#source', { hasText: 'preprod.koios.rest' }).waitFor();
  await openPlace(popup, 'chain');
  assert.match(await popup.locator('#chain-learns').textContent(), /preprod\.koios\.rest is asked about your addresses, so it can tell they belong to one wallet and see where you connect from/);
  assert.equal(await popup.evaluate(() => chrome.permissions.contains({ origins: ['https://node.example/*'] })), false, 'no host is allowed until it is chosen');
  // A headless browser cannot press Chrome's own "Allow": its question is answered here, and what was asked is kept.
  await popup.evaluate(() => { chrome.permissions.request = (what) => { window.__asked = what; return Promise.resolve(true); }; });
  await popup.locator('[data-network="preprod"] [data-act="change"]').click();
  assert.deepEqual(await popup.locator('#provider-form input[name="provider"]').evaluateAll((els) => els.map((e) => [e.value, e.checked])), [['koios', true], ['blockfrost', false], ['custom', false]]);
  await popup.check('#provider-custom');
  await popup.fill('#provider-url', 'http://node.example/api/v0');
  await picture(popup, 'chain-data-change');
  await popup.click('#provider-save');
  assert.match(await popup.locator('#error').textContent(), /https address/);
  assert.equal(await popup.evaluate(() => window.__asked), undefined, 'nothing is asked of Chrome for a server that was refused');
  await popup.fill('#provider-url', 'https://node.example/api/v0');
  await popup.click('#provider-save');
  await popup.locator('#said', { hasText: 'Saved. node.example is now asked about your addresses on Preprod.' }).waitFor();
  assert.deepEqual(await popup.evaluate(() => window.__asked), { origins: ['https://node.example/*'] });
  assert.equal(await popup.locator('#chain-host').textContent(), 'node.example');
  assert.equal(await popup.locator('#source').textContent(), 'node.example');
  await picture(popup, 'chain-data-own-server');
  // Back to Koios, and to Dev.
  await popup.locator('[data-network="preprod"] [data-act="change"]').click();
  await popup.check('#provider-koios');
  await popup.click('#provider-save');
  await popup.locator('#said', { hasText: 'Saved. preprod.koios.rest is now asked' }).waitFor();
  assert.deepEqual(await popup.evaluate(() => window.__asked), { origins: ['https://preprod.koios.rest/*'] });
  await popup.selectOption('#network', 'dev');
  await popup.locator('#source', { hasText: HOST }).waitFor();
  await reload();
});

test('a watch-only wallet: it shows everything, says what it is, and signs nothing', async () => {
  const key = (await ui('accountKey', { walletId: 'grace', account: 0 })).value.acctXvk;
  made.graceStake = (await walletState(popup)).wallets.find((w) => w.id === 'grace').accounts[0].stakeAddress;
  // Grace's keys leave this install: from here on they are only in the second one.
  await popup.click('#tab-settings');
  await popup.locator('.wrow', { hasText: 'Grace' }).locator('[data-act="remove"]').click();
  await popup.fill('#confirm-name', 'Grace');
  await popup.click('#remove');
  await popup.locator('#said', { hasText: 'Grace was removed' }).waitFor();

  await showDetails(popup, true);
  await openPlace(popup, 'watch');
  assert.equal(await popup.locator('#watch-add').isDisabled(), true);
  await popup.fill('#watch-text', 'acct_xvk1nonsense');
  await popup.locator('#watch-found.err').waitFor();
  await popup.fill('#watch-text', key);
  await popup.locator('#watch-found.pos').waitFor();
  await popup.fill('#watch-name', 'Grace, watched');
  await picture(popup, 'watch-a-wallet');
  await popup.click('#watch-add');
  await screen('home').waitFor();
  const w = (await walletState(popup)).wallets.find((x) => x.name === 'Grace, watched');
  assert.equal(w.watch, true);
  assert.equal(w.accounts[0].stakeAddress, made.graceStake, 'the same account, from its public key alone');
  made.watchId = w.id;
  await popup.locator('#watch-only').waitFor();
  assert.equal(await popup.locator('.who [data-badge="watch"]').count(), 1);
  await popup.locator('#balance .bal').first().waitFor();
  assert.match(await popup.locator("#balance .bal .amt .mono").first().textContent(), /^[\d,]+\.\d{2,6}$/);
  await popup.click('#tab-settings');
  const row = popup.locator('.wrow', { hasText: 'Grace, watched' });
  assert.equal(await row.locator('[data-badge="watch"]').count(), 1);
  assert.equal(await row.locator('[data-act="words"]').count(), 0, 'no recovery phrase to show');
  assert.equal((await ui('revealWords', { walletId: w.id, password: PASSWORD })).ok, false);

  await fillSend(popup, [{ address: made.bob, amounts: [{ amount: '7' }] }]);
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').count(), 0, 'no Send button: there is no key');
  assert.match(await popup.locator('#watch-say').innerText(), /watch-only: it holds no key/);
  await picture(popup, 'send-review-watch-only');
  // Asked directly, the background refuses too.
  const quote = (await ui('quoteSend', { recipients: [{ address: made.bob, lovelace: '7000000' }] })).value;
  assert.equal(quote.canSign, false);
  assert.equal((await ui('confirmDraft', { draftId: quote.draftId })).error.code, 'WATCH_ONLY');
  assert.equal((await ui('submitDraft', { draftId: quote.draftId })).ok, false, 'and nothing unsigned is sent');
  await ui('discardDraft', { draftId: quote.draftId });
});

test('sign on another computer, and back: the payment as a file, signed by the install that holds the keys and reaches no server, the signature brought back and sent', async () => {
  // Still on the review of the watch-only payment.
  await popup.click('#carry');
  await popup.locator('#carry-qr svg').waitFor();
  const frame = await popup.locator('#carry-qr svg').getAttribute('data-frame');
  assert.match(frame, /^cardafin:tx:\d+\/\d+:/);
  await picture(popup, 'sign-on-another-computer');
  const carriedOut = await saved(popup, () => popup.click('#carry-qr-save'));
  assert.match(carriedOut.name, /^cardafin-unsigned-[0-9a-f]{8}\.txt$/);
  assert.ok(carriedOut.text.split('\n').filter(Boolean).every((line) => line.startsWith('cardafin:tx:')));

  // The other install: its own password, Grace's keys, and a Dev server address nothing answers on.
  cold = await wallet.installs[1].popup('?tab=1');
  cold.on('pageerror', (e) => process.stderr.write(`cold error: ${e.message}\n`));
  assert.equal((await uiCall(cold, 'setPassword', { password: `${PASSWORD} cold` })).ok, true);
  assert.equal((await uiCall(cold, 'setSettings', { devServer: 'http://localhost:9' })).ok, true);
  assert.equal((await uiCall(cold, 'addTestWallets')).ok, true);
  assert.equal((await uiCall(cold, 'useAccount', { walletId: 'grace' })).ok, true);
  await cold.evaluate(() => localStorage.setItem('details', '1'));
  await cold.goto(wallet.installs[1].url('popup', '?tab=1&go=offline'));
  await screen('offline', cold).waitFor();
  assert.equal(await cold.evaluate(() => document.documentElement.classList.contains('tab')), true);
  await cold.locator('#tx-file-input').setInputFiles(carriedOut.file);
  await cold.locator('#offline-sign').waitFor();
  assert.equal(await cold.locator('#title').textContent(), 'Pay ₳7.00');
  assert.match(await cold.locator('#imported-say').innerText(), /brought in from another computer\. Check what it does before you sign/);
  assert.match(await cold.locator('#details').innerText(), /To someone else\s+addr_test1\S+…\S+\s+₳7\.00/);
  assert.match(await cold.locator('main.main').innerText(), /could not look up the coins it spends/);
  await picture(cold, 'sign-for-another-computer');
  await cold.click('#offline-sign');
  await cold.locator('#sig-qr svg').waitFor();
  assert.match(await cold.locator('#sig-qr svg').getAttribute('data-frame'), /^cardafin:sig:1\/1:/);
  assert.match(await cold.locator('h1').textContent(), /Nothing was sent/);
  await picture(cold, 'sign-for-another-computer-signature');
  const carriedBack = await saved(cold, () => cold.click('#sig-qr-save'));
  await cold.close();

  await popup.bringToFront();
  // A signature of something else is refused: here, the transaction itself pasted where the signature goes.
  await popup.fill('#sig-text', carriedOut.text);
  await popup.click('#sig-read');
  await popup.locator('#error').waitFor();
  await popup.fill('#sig-text', carriedBack.text);
  await popup.click('#sig-read');
  await popup.locator('#sig-ok').waitFor();
  await popup.click('#submit-draft');
  await popup.locator('#sent').waitFor();
  const txHash = await popup.locator('#txid').getAttribute('title');
  assert.match(txHash, /^[0-9a-f]{64}$/);
  await popup.click('#done');
  await screen('home').waitFor();
  const history = (await ui('history', { limit: 5 })).value.rows;
  assert.equal(history[0].hash, txHash, 'the payment is in the watched wallet\'s history');
  assert.equal(history[0].kind, 'sent');
  // Everything either install's background asked for, all through this file: the Dev server (where a new install
  // looks for it, localhost:8787, and this run's), and the address nothing answers on.
  assert.deepEqual([...new Set(wallet.requests.worker)].filter((h) => h !== HOST && h !== 'localhost:9' && h !== 'localhost:8787'), [], 'no other host was asked anything: no picture server, no public network, no cardafin server');
});

test('backup: saved as an encrypted file; the wallet wiped; the backup brought back with the same wallets and addresses', async () => {
  await useWallet('alice');
  await openPlace(popup, 'backup');
  await popup.click('#backup-start');
  await popup.fill('#backup-wallet-password', 'not the password');
  await popup.fill('#backup-new', BACKUP_PASSWORD);
  await popup.fill('#backup-new2', BACKUP_PASSWORD);
  await popup.click('#backup-save');
  await popup.locator('#error', { hasText: 'That password is not right.' }).waitFor();
  await popup.fill('#backup-wallet-password', PASSWORD);
  await picture(popup, 'backup-make');
  const backup = await saved(popup, () => popup.click('#backup-save'));
  assert.match(backup.name, /^cardafin-wallet-backup-\d{4}-\d{2}-\d{2}\.json$/);
  const state = await walletState(popup);
  const mine = state.wallets.filter((w) => !w.builtin);
  assert.deepEqual(mine.map((w) => w.name).sort(), ['Everyday', 'Grace, watched', 'Plain', 'Vault']);
  for (const text of [...mine.map((w) => w.name), ...mine.flatMap((w) => w.accounts.flatMap((a) => [a.stakeAddress, a.paymentAddress])), 'Ben', 'Salary', 'Rent, do not touch', made.vault.words[0], PASSPHRASE, PASSWORD, BACKUP_PASSWORD]) {
    assert.ok(!backup.text.includes(text), `the backup file does not show "${String(text).slice(0, 20)}"`);
  }
  const before = Object.fromEntries(mine.map((w) => [w.name, { accounts: w.accounts.map((a) => [a.stakeAddress, a.paymentAddress]), watch: w.watch, passphrase: w.passphrase }]));
  const handedOut = (await ui('addresses', { walletId: await idOf('Everyday'), account: 0 })).value.addresses.map((a) => a.address).sort();

  assert.deepEqual(wallet.requests.pages, [], 'no wallet page asked anything of anywhere outside the package');
  // Wiped: this browser is closed and its profile deleted. A new one, a new install.
  await wallet.close();
  wallet = await launch({ scale: 2 });
  popup = await wallet.popup();
  await screen('password').waitFor();
  await popup.fill('#new-password', `${PASSWORD} again`);
  await popup.fill('#confirm-password', `${PASSWORD} again`);
  await popup.click('#password-next');
  await screen('add-words').waitFor();
  await popup.click('#path-backup');
  await screen('add-backup').waitFor();
  await picture(popup, 'first-run-backup');
  const [tab] = await Promise.all([wallet.context.waitForEvent('page'), popup.click('#backup-open-tab')]);
  await tab.locator('main[data-screen="add-backup"]').waitFor();
  assert.match(tab.url(), /popup\.html\?tab=1/);
  writeFileSync(path.join(scratch, 'not-a-backup.json'), '{"hello":"there"}');
  await tab.locator('#backup-file-input').setInputFiles(path.join(scratch, 'not-a-backup.json'));
  await tab.locator('#backup-bad').waitFor();
  await tab.locator('#backup-file-input').setInputFiles(backup.file);
  await tab.locator('#backup-info').waitFor();
  assert.match(await tab.locator('#restore').innerText(), /A cardafin backup, format \d+[\s\S]*[\d,]{7,} rounds/);
  await tab.fill('#backup-password', 'not the backup password');
  await tab.click('#restore-go');
  await tab.locator('#error').waitFor();
  assert.equal((await walletState(tab)).wallets.length, 0, 'a wrong password brings nothing in');
  await tab.fill('#backup-password', BACKUP_PASSWORD);
  if (SHOTS) await tab.screenshot({ path: path.join(SHOTS, 'f-restore-in-a-tab.png') });
  await tab.click('#restore-go');
  await tab.locator('main[data-screen="home"]').waitFor();
  assert.match(await tab.locator('#said').textContent(), /^Restored: 4 added\.$/);
  const now = await walletState(tab);
  const after = Object.fromEntries(now.wallets.map((w) => [w.name, { accounts: w.accounts.map((a) => [a.stakeAddress, a.paymentAddress]), watch: w.watch, passphrase: w.passphrase }]));
  assert.deepEqual(after, before, 'the same wallets, the same addresses, the same marks');
  assert.equal(after.Vault.accounts[0][0], made.vault.stake);
  assert.deepEqual((await uiCall(tab, 'contacts')).value.contacts.map((c) => [c.name, c.verified, c.note]), [['Ben', true, 'Coffee']]);
  assert.equal((await uiCall(tab, 'setSettings', { devServer: BASE })).ok, true);
  const id = now.wallets.find((w) => w.name === 'Everyday').id;
  assert.deepEqual((await uiCall(tab, 'addresses', { walletId: id, account: 0 })).value.addresses.map((a) => a.address).sort(), handedOut, 'the addresses handed out came back too');
  // And the wallet with a passphrase still signs as itself: its words come back with the passphrase.
  const vault = await uiCall(tab, 'revealWords', { walletId: now.wallets.find((w) => w.name === 'Vault').id, password: `${PASSWORD} again` });
  assert.deepEqual([vault.value.words, vault.value.passphrase], [made.vault.words, PASSPHRASE]);
  await tab.close();
  assert.deepEqual(wallet.requests.pages, [], 'no wallet page asked anything of anywhere outside the package');
});
