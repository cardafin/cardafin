// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet's pages decide before they draw (ui/logic.js). The approval
// requests are the ones in extension/e2e/fixtures.mjs, put through the
// wallet's own lib/explain.js.
//
//   node --test extension/ui/test/logic.test.mjs

import assert from 'node:assert/strict';
import test from 'node:test';

import { REQUESTS, approvalOf } from '../../e2e/fixtures.mjs';
import { MAINNET_OFF, STILL_WAITING, approvalModel, assetChoices, approveReady, balanceRows, dataSource, firstScreen, holdingText, hostOf, isLocalAddress, passwordStrength, pickPositions, queueLabel, voteWords, waitLeft, waitWords, wordsMatch } from '../logic.js';
import { encode, pathOf } from '../qr.js';

const model = (name, over) => approvalModel(approvalOf(name, over));
const texts = (rows) => rows.map((r) => [r.label, ...r.lines.map((l) => l.text)]);

test('password strength is a hint: too short is said, longer is stronger, and one letter repeated is weak', () => {
  assert.deepEqual(passwordStrength(''), { level: 0, label: '', ok: false });
  assert.equal(passwordStrength('short').ok, false);
  assert.match(passwordStrength('short').label, /Too short: at least 8/);
  assert.equal(passwordStrength('password').level, 1);
  assert.equal(passwordStrength('aaaaaaaaaaaaaaaaaaaaaaaa').level, 1);
  assert.equal(passwordStrength('correct horse').level, 2);
  assert.equal(passwordStrength('correct horse battery staple').level, 3);
});

test('after wrong passwords: "Try again in 15 s", counted down to nothing', () => {
  assert.equal(waitLeft(null, 1000), 0);
  assert.equal(waitLeft(16_000, 1000), 15);
  assert.equal(waitLeft(1001, 1000), 1);
  assert.equal(waitLeft(1000, 1000), 0);
  assert.equal(waitWords(15), 'Try again in 15 s');
  assert.equal(waitWords(0), '');
  assert.equal(waitWords(900), 'Try again in 15 min');
});

test('three words are asked back: distinct places, in order, different from one phrase to the next', () => {
  const seen = new Set();
  for (let seed = 0; seed < 50; seed += 1) {
    let n = seed;
    const picked = pickPositions(24, (max) => { n = (n * 7 + 3) % 97; return n % max; });
    assert.equal(picked.length, 3);
    assert.equal(new Set(picked).size, 3);
    assert.deepEqual(picked, [...picked].sort((a, b) => a - b));
    assert.ok(picked.every((p) => p >= 0 && p < 24));
    seen.add(picked.join());
  }
  assert.ok(seen.size > 10);
  const words = Array.from({ length: 24 }, (_, i) => `word${i}`);
  assert.equal(wordsMatch(words, [1, 5, 20], [' word1', 'WORD5 ', 'word20']), true);
  assert.equal(wordsMatch(words, [1, 5, 20], ['word1', 'word5', 'word21']), false);
  assert.equal(wordsMatch(words, [1, 5, 20], ['word1', 'word5']), false);
  assert.equal(wordsMatch(words, [], []), false);
});

test('the host the wallet talks to is named for every network, and a Local node is only ever on this computer', () => {
  const koios = { preprod: 'https://preprod.koios.rest/api/v1', mainnet: 'https://api.koios.rest/api/v1' };
  const settings = { devServer: 'http://localhost:8787', localNode: 'http://127.0.0.1:18080/api/v1' };
  assert.deepEqual(dataSource('dev', settings, koios), { host: 'localhost:8787', here: true });
  assert.deepEqual(dataSource('local', settings, koios), { host: '127.0.0.1:18080', here: true });
  assert.deepEqual(dataSource('preprod', settings, koios), { host: 'preprod.koios.rest', here: false });
  assert.deepEqual(dataSource('nowhere', settings, koios), { host: '', here: false });
  assert.equal(hostOf('not an address'), '');
  assert.equal(isLocalAddress('http://127.0.0.1:18080/api/v1'), true);
  assert.equal(isLocalAddress('http://localhost:18080'), true);
  assert.equal(isLocalAddress('https://localhost:18080'), false);
  assert.equal(isLocalAddress('http://localhost.attacker.example'), false);
  assert.equal(isLocalAddress('http://user@127.0.0.1'), false);
  assert.equal(isLocalAddress('http://192.168.1.4:18080'), false);
  assert.equal(isLocalAddress(''), false);
});

test('several requests waiting: "1 of 3"; one alone: nothing', () => {
  assert.equal(queueLabel({ position: 1, total: 3 }), '1 of 3');
  assert.equal(queueLabel({ total: 2 }), '1 of 2');
  assert.equal(queueLabel({ position: 9, total: 2 }), '1 of 2');
  assert.equal(queueLabel({ position: 1, total: 1 }), null);
  assert.equal(queueLabel(undefined), null);
  assert.equal(model('pay', { queue: { position: 2, total: 3 } }).queue, '2 of 3');
  assert.equal(model('pay').queue, null);
});

test('a payment: "You pay" leads, the fee sits with it, the rest is detail, and the name is said to be the site\'s word', () => {
  const m = model('pay');
  assert.equal(m.site, 'cardafin.example');
  assert.equal(m.title, 'Pay ₳25.00');
  assert.equal(m.lead, null, 'the sentence that only repeats "Request from" is left out');
  assert.deepEqual(texts(m.money), [['You pay', '₳25.17'], ['Network fee', '₳0.17']]);
  assert.deepEqual(m.money.map((r) => r.kind), ['pay', 'plain']);
  assert.deepEqual(m.details.map((r) => r.label), ['To @ben', 'Back to you', 'Signs with']);
  assert.ok(m.details[0].lines.every((l) => !l.said), 'the site\'s sentence is not a row line');
  assert.deepEqual(m.said, ['The name @ben comes from cardafin.example. Your wallet shows the address it pays; it cannot check the name.']);
  assert.equal(m.collateral, null);
  assert.deepEqual(m.danger, []);
  assert.equal(m.canApprove, true);
  assert.equal(m.risky, false);
  assert.equal(m.action, 'Sign');
  assert.equal(m.readyAfterMs, 600);
});

test('tokens are equals of ADA: each is a line of "You pay", and of what comes back', () => {
  const m = model('pay-tokens');
  assert.deepEqual(texts(m.money)[0], ['You pay', '₳1.37', '500 DRIP', '1 ATLAS']);
  assert.deepEqual(texts(m.details).find((r) => r[0] === 'Back to you'), ['Back to you', '₳7,078.05', '300 DRIP']);
});

test('"You get" is its own kind of row; several accounts are named under "Signs with"', () => {
  const rewards = model('stake-take-rewards');
  assert.deepEqual(rewards.money.map((r) => [r.label, r.kind]), [['You pay', 'pay'], ['Network fee', 'plain']]);
  const stop = model('stake-stop');
  assert.deepEqual(stop.money.map((r) => [r.label, r.kind]), [['You pay', 'pay'], ['You get', 'get'], ['Network fee', 'plain']]);
  const several = model('pay-several-accounts');
  assert.match(several.details.at(-1).lines[0].text, /Everyday \/0, Everyday \/1, Everyday \/2 \(where you were paid\)/);
});

test('collateral is drawn apart from "You pay", in the model\'s own words', () => {
  const m = model('contract-step');
  assert.deepEqual(texts(m.money)[0], ['You pay', '₳0.30'], 'the collateral is not part of it');
  assert.equal(m.collateral.label, 'Collateral at risk');
  assert.deepEqual(m.collateral.lines.map((l) => l.text), ['₳5.00']);
  assert.equal(m.collateral.wording, 'If the contract fails, you lose ₳5.00. If it works, you keep it.');
  assert.ok(!m.details.some((r) => r.label === 'Collateral at risk'));
  assert.ok(!m.money.some((r) => r.label === 'Collateral at risk'));
  const large = model('contract-step-large-collateral');
  assert.deepEqual(large.collateral.lines.map((l) => l.text), ['₳50.00', '300 DRIP']);
  assert.equal(large.risky, true);
  assert.ok(large.danger.some((d) => /larger than usual/.test(d)));
});

test('a token that calls itself ADA is marked on its line, and the window warns', () => {
  const m = model('token-named-ada');
  const line = m.details.find((r) => r.label === 'Back to you').lines.find((l) => l.suspicious);
  assert.match(line.text, /^25,000 token efefefef/);
  assert.match(line.detail, /Not ADA/);
  assert.ok(m.danger.some((d) => /calls itself ADA/.test(d)));
  const hidden = model('sign-message-hidden-characters');
  assert.equal(hidden.risky, true);
  assert.match(hidden.details.find((r) => r.label === 'Message').lines[0].text, /⟨U\+202E⟩/);
});

test('long things take the whole width; amounts and addresses stay at the right', () => {
  const pay = model('pay');
  assert.ok(pay.details.every((r) => !r.stack));
  assert.equal(model('sign-in').details.find((r) => r.label === 'Message').stack, true);
  assert.equal(model('stake-delegate').details.find((r) => r.label === 'Staking').stack, true);
  assert.equal(model('cannot-read').details.find((r) => r.label === 'The transaction').stack, true);
});

test('connect: sharing every account starts unticked; the origin is cut in the middle, never at the end', () => {
  assert.equal(model('connect').shareKeys, null);
  assert.equal(model('connect-share-keys').shareKeys.checked, false);
  const long = model('long-origin');
  assert.ok(long.site.length <= 40);
  assert.ok(long.site.endsWith('attacker.example'));
  assert.ok(long.site.includes('…'));
  assert.equal(approvalModel({ ...approvalOf('connect'), site: { shown: 'given.example' } }).site, 'given.example');
});

test('what cannot be shown cannot be approved: an unknown kind has no yes; an unread transaction is a danger', () => {
  const unknown = model('unknown-kind');
  assert.equal(unknown.canApprove, false);
  assert.deepEqual(unknown.danger, ['This wallet does not approve what it cannot show.', 'Do not approve it.']);
  const unread = model('cannot-read');
  assert.equal(unread.canApprove, true);
  assert.equal(unread.risky, true);
  assert.equal(unread.action, 'Sign without reading');
  assert.equal(unread.money.length, 0);
});

test('mainnet: a signing request says sending is turned off and offers no yes; signing in is still offered', () => {
  const pay = model('pay', { testNetwork: false, networkName: 'Mainnet' });
  assert.equal(pay.canApprove, false);
  assert.equal(pay.danger[0], MAINNET_OFF);
  assert.equal(model('sign-in', { testNetwork: false, networkName: 'Mainnet' }).canApprove, true);
  assert.equal(model('connect', { testNetwork: false, networkName: 'Mainnet' }).canApprove, true);
  assert.equal(model('pay', { testNetwork: false, mainnetSending: true }).canApprove, true, 'only when the wallet itself says sending is on');
});

test('the yes button: only with the focus, and only after the request has been in sight long enough', () => {
  assert.equal(approveReady({ focused: true, since: 1000, now: 1599, readyAfterMs: 600 }), false);
  assert.equal(approveReady({ focused: true, since: 1000, now: 1600, readyAfterMs: 600 }), true);
  assert.equal(approveReady({ focused: false, since: 1000, now: 9000, readyAfterMs: 600 }), false);
  assert.equal(approveReady({ focused: true, since: null, now: 9000, readyAfterMs: 600 }), false);
  for (const code of ['LOCKED', 'BAD_PASSWORD', 'TOO_SOON']) assert.ok(STILL_WAITING.has(code), `${code} leaves the request waiting`);
  assert.ok(!STILL_WAITING.has('NOT_FOUND'));
});

test('every kind of request lays out without losing a row', () => {
  for (const name of Object.keys(REQUESTS)) {
    const request = approvalOf(name);
    const m = approvalModel(request);
    assert.ok(m.title.length > 0, name);
    const shown = m.money.length + m.details.length + (m.collateral ? 1 : 0);
    assert.equal(shown, request.view.rows.length, `${name}: every row of the model is drawn once`);
  }
});

test('the first screen: a password before any wallet; then a wallet; then home; locked hides it all', () => {
  assert.equal(firstScreen({ status: 'open', wallets: [], passwordRequired: true }), 'password');
  assert.equal(firstScreen({ status: 'unlocked', wallets: [], passwordRequired: false }), 'add');
  assert.equal(firstScreen({ status: 'unlocked', wallets: [{}], passwordRequired: false }), 'home');
  assert.equal(firstScreen({ status: 'open', wallets: [{}], passwordRequired: true }), 'home', 'an old wallet without a password: home, with the banner');
  assert.equal(firstScreen({ status: 'locked', wallets: [], passwordRequired: false }), 'locked');
});

test('balance rows: ADA and each token alike', () => {
  assert.deepEqual(balanceRows(null), []);
  const rows = balanceRows({ lovelace: '7079420000', tokens: [{ unit: `${'ab'.repeat(28)}44524950`, quantity: '80000', name: 'DRIP', decimals: 2 }, { unit: `${'cd'.repeat(28)}00`, quantity: '1' }] });
  assert.deepEqual(rows.map((r) => [r.name, r.amount]), [['ADA', '₳7,079.42'], ['DRIP', '800'], ['token cdcdcdcd…', '1']]);
  assert.equal(rows[1].sub, 'policy abababab…ababab');
});

test('the QR code of an address: a square with a quiet zone, the same every time', () => {
  const address = 'addr_test1qzz2qa4ujvwt2kxetkvvslxuz762mh2j9azjg2j249yt0jcree97pgauag6elgy5lx4mt7t97jy0sa2gnglhgg7ukcuqr4lhmy';
  const code = encode(address, { ecl: 'M' });
  assert.equal(code.size, code.version * 4 + 17);
  assert.equal(code.modules.length, code.size);
  const { d, size } = pathOf(code);
  assert.equal(size, code.size + 8);
  assert.match(d, /^(M\d+ \d+h1v1h-1z)+$/);
  assert.equal(pathOf(encode(address, { ecl: 'M' })).d, d);
  // The three finder patterns: a dark 7 by 7 ring at three corners.
  for (const [x, y] of [[0, 0], [code.size - 7, 0], [0, code.size - 7]]) {
    for (let i = 0; i < 7; i += 1) assert.ok(code.modules[y][x + i] && code.modules[y + 6][x + i] && code.modules[y + i][x] && code.modules[y + i][x + 6]);
  }
});

test('a holding as its row shows it: ADA always with two decimals, a token as it is counted', () => {
  // Seen on the devnet: a faucet's whole 757 ADA stood on Home as "757", beside "₳757.00" everywhere else.
  assert.equal(holdingText({ unit: 'lovelace', text: '757' }), '757.00');
  assert.equal(holdingText({ unit: 'lovelace', text: '0' }), '0.00');
  assert.equal(holdingText({ unit: 'lovelace', text: '33.5' }), '33.50');
  assert.equal(holdingText({ unit: 'lovelace', text: '1,234.567891' }), '1,234.567891');
  assert.equal(holdingText({ unit: `${'ab'.repeat(28)}44524950`, text: '10' }), '10');
  assert.equal(holdingText({ unit: `${'ab'.repeat(28)}44524950`, text: '2.5' }), '2.5');
});

test('assets to choose from: two tokens that share a name are told apart by their policy', () => {
  // Seen on the devnet: two mints of "DevnetProof" under two policies stood in Send's list as the same word twice.
  const one = `${'cb3e6a53'.padEnd(56, '0')}4465766e657450726f6f66`;
  const two = `${'9f01aa77'.padEnd(56, '0')}4465766e657450726f6f66`;
  const drip = `${'ab'.repeat(28)}44524950`;
  assert.deepEqual(assetChoices([{ unit: 'lovelace', name: 'ADA' }, { unit: one, name: 'DevnetProof' }, { unit: drip, name: 'DRIP' }, { unit: two, name: 'DevnetProof' }]), [
    { unit: 'lovelace', label: 'ADA' },
    { unit: one, label: 'DevnetProof (cb3e6a…)' },
    { unit: drip, label: 'DRIP' },
    { unit: two, label: 'DevnetProof (9f01aa…)' },
  ]);
  assert.deepEqual(assetChoices([{ unit: 'lovelace', name: 'ADA' }, { unit: drip, name: 'DRIP' }]), [{ unit: 'lovelace', label: 'ADA' }, { unit: drip, label: 'DRIP' }]);
  assert.deepEqual(assetChoices(undefined), []);
});

test('how the vote is cast, in a word: nothing while the network has not said, never "Not set" as a guess', () => {
  // Seen on the devnet: while Staking was still reading the chain the row said "Not set" for an account whose vote was set.
  assert.equal(voteWords(undefined), null);
  assert.equal(voteWords({ known: false, drep: null }), null);
  assert.equal(voteWords({ known: true, drep: null }), 'Not set');
  assert.equal(voteWords({ known: true, drep: 'abstain' }), 'Abstain');
  assert.equal(voteWords({ known: true, drep: 'noConfidence' }), 'No confidence');
  // As Blockfrost and Koios name the two that are not a person.
  assert.equal(voteWords({ known: true, drep: 'drep_always_abstain' }), 'Abstain');
  assert.equal(voteWords({ known: true, drep: 'drep_always_no_confidence' }), 'No confidence');
  assert.equal(voteWords({ known: true, drep: 'drep1ytr5qn6mlq7vmqh257gk4ra47uvavn7z6nxscdwtn9zxudq09rr23' }, (id) => `${id.slice(0, 12)}…${id.slice(-6)}`), 'drep1ytr5qn6…09rr23');
});

test('words that depend on the browser: where the lock shortcut is set, and what is said where the screen lock is not heard', async () => {
  const { SCREEN_LOCK_WORDS, KEEP_KEY_LABEL, shortcutPlace } = await import('../logic.js');
  assert.equal(shortcutPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36'), 'chrome://extensions/shortcuts');
  assert.equal(shortcutPlace('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'), 'edge://extensions/shortcuts');
  assert.match(shortcutPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0'), /^about:addons/);
  assert.equal(shortcutPlace('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'), 'the browser’s settings for extensions');
  assert.equal(shortcutPlace(undefined), 'the browser’s settings for extensions');
  // Never a promise the browser cannot keep, and always what still locks the wallet.
  for (const words of Object.values(SCREEN_LOCK_WORDS)) assert.match(words, /timer above/);
  for (const label of Object.values(KEEP_KEY_LABEL)) assert.doesNotMatch(label, /Chrome/, 'the wallet runs in other browsers too');
});
