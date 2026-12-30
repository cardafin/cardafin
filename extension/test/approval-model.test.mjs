// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the approval window is told beyond the rows: the collateral this
// wallet stands to lose, how long the yes button stays inert, that the
// account-keys box starts unticked — and that nothing a token's maker or a
// page wrote is shown as it came (hidden and direction-changing characters,
// a token that calls itself ADA, an origin too long for its line).

import assert from 'node:assert/strict';
import test from 'node:test';

import { APPROVE_READY_MS, MESSAGE_SHOWN_MAX, TOKEN_NAME_MAX, cleanText, clipOrigin, collateralAtRisk, explain, looksLikeAda, tokenLabel, visibleText } from '../lib/explain.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { toHex } from '../vendor/keys/bytes.js';
import { SITE, fakeProvider, harness } from './harness.mjs';
import { INPUT, POLICY, STRANGER, bytes, rawTx, tx } from './txs.mjs';

const SCRIPT = `70${'cc'.repeat(28)}`;
const CONTRACT_COIN = { txHash: '77'.repeat(32), outputIndex: 0 };
const COLLATERAL = { txHash: '55'.repeat(32), outputIndex: 1 };
const THEIRS = { txHash: '66'.repeat(32), outputIndex: 0 };
const input = (ref) => [bytes(ref.txHash), ref.outputIndex];
const datum = [1, { tag: 24, value: bytes('d87980') }];
const strangerBytes = bytes(`60${'8e'.repeat(28)}`);
const row = (view, label) => view.rows.find((r) => r.label === label)?.lines.map((l) => l.text);

/** Erin, connected, holding ₳50 at INPUT and `collateral` at COLLATERAL; the network answers for a contract's coin and a stranger's. */
async function erin({ collateral = { lovelace: 5_000_000n }, assets = {} } = {}) {
  const provider = fakeProvider({ lookup: [], assets });
  const h = await (await harness({ provider })).withWallet('erin', { connect: true });
  const wallet = (await h.ui('state')).wallets.find((w) => w.id === 'erin');
  const me = wallet.accounts[0].paymentAddress;
  const [reward] = await h.page('getRewardAddresses');
  const [meHex] = await h.page('getUsedAddresses');
  provider.addresses = [me];
  provider.utxoList = [{ ...INPUT, address: me, assets: { lovelace: 50_000_000n } }, ...(collateral ? [{ ...COLLATERAL, address: me, assets: collateral }] : [])];
  provider.lookup = [{ ...CONTRACT_COIN, address: 'addr_test1wrxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvcnsetqy', assets: { lovelace: 40_000_000n } }, { ...THEIRS, address: STRANGER, assets: { lovelace: 9_000_000n } }];
  return { h, me, meHex, stakeHash: reward.slice(2), reward };
}

/** A contract spend: Erin's ₳50 coin and the contract's ₳40 go in; ₳40 to a stranger, ₳49.70 back to her, fee ₳0.30. `extra`: the collateral fields. */
function spend(e, extra, { valid = true } = {}) {
  const body = new Map([
    [0, [input(INPUT), input(CONTRACT_COIN)]],
    [1, [[strangerBytes, 40_000_000], [bytes(e.meHex), 49_700_000]]],
    [2, 300000], [11, bytes('aa'.repeat(32))], [14, [bytes(e.stakeHash)]],
    ...extra,
  ]);
  return toHex(encodeCbor([body, new Map(), valid, null]));
}

async function windowFor(h, hex, partial = true) {
  const a = await h.asking('signTx', hex, partial);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2 });
  return a.request;
}

// --- collateral ---------------------------------------------------------------------------------

test('no collateral: the model says so with null, and there is no row for it', async () => {
  const e = await erin();
  const { view } = await windowFor(e.h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 25_000_000n } }, { address: e.me, assets: { lovelace: 24_830_000n } }], requiredSigners: [e.stakeHash] }).hex);
  assert.equal(view.title, 'Pay ₳25.00');
  assert.equal(view.collateralAtRisk, null);
  assert.equal(row(view, 'Collateral at risk'), undefined);
  // A contract paid into (no script run, no collateral) has none either.
  const lock = rawTx([[0, [input(INPUT)]], [1, [new Map([[0, bytes(SCRIPT)], [1, 40_000_000], [2, datum]]), [bytes(e.meHex), 9_820_000]]], [2, 180000], [14, [bytes(e.stakeHash)]]]);
  assert.equal((await windowFor(e.h, lock.hex)).view.collateralAtRisk, null);
});

test('collateral with no return: the whole of your collateral coin is what you lose if the contract fails, and it is not part of "You pay"', async () => {
  const e = await erin();
  const { view } = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]]]));
  assert.equal(view.title, 'Use a smart contract');
  assert.deepEqual(view.collateralAtRisk, { known: true, lovelace: '5000000', text: '₳5.00', tokens: [], wording: 'If the contract fails, you lose ₳5.00. If it works, you keep it.' });
  assert.deepEqual(view.rows.map((r) => r.label).slice(0, 3), ['You pay', 'Network fee', 'Collateral at risk'], 'said straight after what you pay and the fee');
  assert.deepEqual(row(view, 'Collateral at risk'), ['₳5.00', 'If the contract fails, you lose ₳5.00. If it works, you keep it.']);
  assert.deepEqual(row(view, 'You pay'), ['₳0.30'], 'the collateral is not counted as paid');
  assert.equal(view.risky, false, 'ordinary collateral is no warning');
  assert.equal(view.rows.find((r) => r.label === 'Collateral at risk').collateral, true);
});

test('collateral with a return to you: what is at risk is the coin less what comes back', async () => {
  const e = await erin({ collateral: { lovelace: 20_000_000n } });
  const { view } = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]], [16, [bytes(e.meHex), 17_000_000]], [17, 3_000_000]]));
  assert.deepEqual([view.collateralAtRisk.known, view.collateralAtRisk.lovelace, view.collateralAtRisk.text], [true, '3000000', '₳3.00']);
  assert.deepEqual(row(view, 'Collateral at risk'), ['₳3.00', 'If the contract fails, you lose ₳3.00. If it works, you keep it.']);
  assert.equal(view.risky, false);
  // All of it comes back: nothing at risk, and no row.
  const all = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]], [16, [bytes(e.meHex), 20_000_000]]]));
  assert.deepEqual([all.view.collateralAtRisk.lovelace, all.view.collateralAtRisk.wording], ['0', 'Your coin is put up as collateral, and all of it comes back to you even if the contract fails.']);
  assert.equal(row(all.view, 'Collateral at risk'), undefined);
});

test('a collateral return that goes to somebody else: the whole coin is at risk, whatever total the transaction declares, and the window warns', async () => {
  const e = await erin({ collateral: { lovelace: 20_000_000n } });
  const { view } = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]], [16, [strangerBytes, 17_000_000]], [17, 3_000_000]]));
  assert.equal(view.collateralAtRisk.lovelace, '20000000', 'not the ₳3 it declares: the other ₳17 goes to a stranger');
  assert.deepEqual(row(view, 'Collateral at risk'), ['₳20.00', 'If the contract fails, you lose ₳20.00. If it works, you keep it.']);
  assert.ok(view.warnings.includes('The collateral is larger than usual: ₳20.00 of yours is taken if the contract fails.'));
  assert.ok(view.warnings.includes('What is left of your collateral coin goes to an address that is not yours if the contract fails.'));
  assert.equal(view.risky, true);
});

test('a large coin as collateral with a declared total and no return: the total is what can be taken', async () => {
  const e = await erin();
  // The ₳50 coin itself is the collateral; the transaction declares ₳5.
  const { view } = await windowFor(e.h, spend(e, [[13, [input(INPUT)]], [17, 5_000_000]]));
  assert.equal(view.collateralAtRisk.lovelace, '5000000');
  // With no total declared, all of it is.
  const bare = await windowFor(e.h, spend(e, [[13, [input(INPUT)]]]));
  assert.equal(bare.view.collateralAtRisk.lovelace, '50000000');
  assert.ok(bare.view.warnings.includes('The collateral is larger than usual: ₳50.00 of yours is taken if the contract fails.'));
});

test('marked as failing on purpose with your coin as collateral: the window says what you would lose', async () => {
  const e = await erin();
  const { view } = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]]], { valid: false }));
  assert.ok(view.warnings.includes('It is marked as failing on purpose: only its collateral would be taken.'));
  assert.ok(view.warnings.includes('That collateral is yours: signing this means losing ₳5.00.'));
  assert.equal(view.risky, true);
});

test('somebody else\'s collateral: none of yours is at risk; collateral the network cannot say anything about: up to the total, or a warning', async () => {
  const e = await erin();
  const theirs = await windowFor(e.h, spend(e, [[13, [input(THEIRS)]], [17, 4_000_000]]));
  assert.deepEqual(theirs.view.collateralAtRisk, { known: true, lovelace: '0', text: '₳0.00', tokens: [], wording: 'The collateral is somebody else\'s. None of yours is at risk.' });
  assert.equal(row(theirs.view, 'Collateral at risk'), undefined);

  const unknown = { txHash: '99'.repeat(32), outputIndex: 0 };
  const bounded = await windowFor(e.h, spend(e, [[13, [input(unknown)]], [17, 4_000_000]]));
  assert.deepEqual([bounded.view.collateralAtRisk.known, bounded.view.collateralAtRisk.lovelace], [false, '4000000']);
  assert.deepEqual(row(bounded.view, 'Collateral at risk'), ['Up to ₳4.00', 'It puts up collateral, and this wallet could not look up whose coins those are. If they are yours and the contract fails, you lose up to ₳4.00.']);
  const open = await windowFor(e.h, spend(e, [[13, [input(unknown)]]]));
  assert.deepEqual([open.view.collateralAtRisk.known, open.view.collateralAtRisk.lovelace], [false, null]);
  assert.ok(open.view.warnings.includes('This wallet could not look up the collateral, so it cannot say how much you would lose if the contract fails.'));
  assert.equal(open.view.risky, true);
});

test('tokens in your collateral coin that do not come back are at risk too', async () => {
  const unit = `${POLICY}${Buffer.from('DRIP').toString('hex')}`;
  const e = await erin({ collateral: { lovelace: 6_000_000n, [unit]: 7n } });
  const { view } = await windowFor(e.h, spend(e, [[13, [input(COLLATERAL)]], [16, [strangerBytes, [3_000_000, new Map([[bytes(POLICY), new Map([[bytes(Buffer.from('DRIP').toString('hex')), 7]])]])]]], [17, 3_000_000]]));
  assert.deepEqual(view.collateralAtRisk.tokens, [{ unit, quantity: '7', text: '7 DRIP' }]);
  assert.deepEqual(row(view, 'Collateral at risk').slice(0, 2), ['₳6.00', '7 DRIP']);
  assert.ok(view.warnings.includes('Tokens of yours are part of the collateral and do not come back to you if the contract fails.'));
});

test('collateralAtRisk on facts alone: nothing for a transaction it cannot read or with no collateral', () => {
  assert.equal(collateralAtRisk({ readable: false }), null);
  assert.equal(collateralAtRisk({ readable: true, collateral: 0 }), null);
  assert.deepEqual(collateralAtRisk({ readable: true, collateral: 1, totalCollateral: null, collateralRisk: { yours: 1, others: 0, unknown: 0, assets: { lovelace: '2500000' }, returnYours: null } }).lovelace, '2500000');
});

// --- every model --------------------------------------------------------------------------------

test('every approval model says how long the yes button stays inert: 600 ms', async () => {
  assert.equal(APPROVE_READY_MS, 600);
  const wallet = { id: 'w', name: 'Erin' };
  const account = { index: 0, stakeAddress: 'stake_test1x' };
  for (const request of [
    { kind: 'connect', origin: SITE, networkName: 'Dev', wallet, account, wantsKeys: true },
    { kind: 'unlock', origin: SITE },
    { kind: 'accountKeys', origin: SITE, wallet, accounts: [{ index: 0, stakeAddress: 'stake_test1x', next: false }] },
    { kind: 'signData', origin: SITE, wallet, account, address: 'stake_test1x', payload: { kind: 'text', text: 'hello' } },
    { kind: 'signData', origin: SITE, wallet, account, address: 'stake_test1x', payload: { kind: 'hex', text: '00ff' } },
    { kind: 'signTx', origin: SITE, wallet, account, facts: { readable: false, raw: '00', signing: { accounts: [0] } } },
    { kind: 'something else', origin: SITE },
  ]) assert.equal(explain(request, 0).readyAfterMs, 600, request.kind);

  // And as the window gets it from the service: locked, shown, and blocked.
  const h = await (await harness()).withWallet('erin', { connect: true });
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, '00');
  assert.deepEqual([a.request.readyAfterMs, a.request.view.readyAfterMs], [600, 600]);
  await h.ui('lock');
  const locked = await h.ui('approval', { id: a.id });
  assert.deepEqual([locked.locked, locked.readyAfterMs, locked.view], [true, 600, undefined]);
  await h.ui('answer', { id: a.id, approve: false });
  const none = await harness();
  const b = await none.asking('enable');
  assert.deepEqual([Boolean(b.request.view.blocked), b.request.readyAfterMs, b.request.view.readyAfterMs], [true, 600, 600]);
});

test('sharing every account\'s keys starts unticked, and is given only when the answer says so', async () => {
  const h = await (await harness()).withWallet('erin');
  const a = await h.asking('enable', { extensions: [{ cip: 104 }] });
  assert.equal(a.request.view.shareKeys.checked, false);
  // An answer that does not say: connected, without the keys.
  await h.ui('answer', { id: a.id, approve: true });
  assert.equal(await a.answer, true);
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }], 'governance and bulk signing come with the connection; the account keys (104) do not');
  assert.equal((await h.stored()).sites[SITE].wallets.erin.keys, false);
});

// --- names and text from elsewhere --------------------------------------------------------------

const unitOf = (name) => `${POLICY}${Buffer.from(name).toString('hex')}`;

test('a token cannot be shown as ADA: by its metadata name, by its on-chain name, or by look-alike letters', () => {
  const unit = unitOf('DRIP');
  for (const name of ['ADA', 'ada', ' A D A ', 'A.D.A', 'tADA', 'TADA', 'lovelace', 'Lovelace', '₳', '5 ₳', '\uff21\uff24\uff21', 'A\u200bDA', '\u202eADA', '\u0410D\u0410', '\u0430d\u0430', 'Cardano', 'Test ADA']) {
    assert.equal(looksLikeAda(cleanText(name)), true, JSON.stringify(name));
    const label = tokenLabel(unit, { [unit]: { name } });
    assert.deepEqual([label.text, label.suspicious], ['token abababab…ababab', true], JSON.stringify(name));
  }
  // Its on-chain name says ADA, whatever (or nothing) the metadata says.
  assert.equal(tokenLabel(unitOf('ADA'), {}).suspicious, true);
  assert.equal(tokenLabel(unitOf('ADA'), { [unitOf('ADA')]: { name: 'Totally fine' } }).suspicious, true);
  assert.equal(tokenLabel(unitOf('lovelace'), {}).text, 'token abababab…ababab');
  // Names that only contain the letters are left alone.
  for (const name of ['DRIP', 'ADA Handle', 'Cardano Summit 2026', 'NADA', 'Wrapped ADA', 'Atlas']) assert.deepEqual(tokenLabel(unit, { [unit]: { name } }), { text: name, suspicious: false }, name);
});

test('token names: nothing invisible, nothing that turns the line round, and not long', () => {
  const unit = unitOf('X');
  const name = (n) => tokenLabel(unit, { [unit]: { name: n } }).text;
  assert.equal(name('USD\u202egnp.exe'), 'USDgnp.exe', 'a direction override is dropped');
  assert.equal(name('\u2066Good\u2069\u200f \u200bToken\ufeff\u00ad'), 'Good Token');
  assert.equal(name('Line\nbreak\ttab\u2028sep'), 'Linebreaktabsep');
  assert.equal(name('x'.repeat(200)), `${'x'.repeat(TOKEN_NAME_MAX - 1)}…`);
  assert.equal([...name('é'.repeat(200))].length, TOKEN_NAME_MAX);
  assert.equal(name('Z\u0301\u0302\u0303\u0304\u0305algo'), 'Z\u0301\u0302\u0303algo'.normalize('NFC'), 'a pile of accents is cut to two, after the one that is part of the letter');
  assert.equal(name('\u202e\u200b'), 'X', 'a name with nothing visible in it falls back to the on-chain one');
  // An on-chain name of nothing but hidden characters: the policy.
  assert.equal(tokenLabel(`${POLICY}${Buffer.from('\u200b\u200b').toString('hex')}`, {}).text, 'token abababab…ababab');
});

test('in the window: a token named ADA by its metadata is shown by policy, marked, and the window warns', async () => {
  const unit = unitOf('DRIP');
  const e = await erin({ assets: { [unit]: { name: 'ADA', ticker: 'ADA', decimals: 6 } } });
  e.h.provider.utxoList[0].assets = { lovelace: 50_000_000n, [unit]: 25_000_000n };
  const { view } = await windowFor(e.h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [unit]: 25_000_000n } }, { address: e.me, assets: { lovelace: 48_630_000n } }], requiredSigners: [e.stakeHash] }).hex, false);
  assert.equal(view.title, 'Pay ₳1.20 and 25 token abababab…ababab');
  const paid = view.rows.find((r) => r.label === 'You pay').lines;
  assert.deepEqual(paid.map((l) => [l.text, l.suspicious ?? false]), [['₳1.37', false], ['25 token abababab…ababab', true]]);
  assert.equal(paid[1].detail, 'Not ADA. This token calls itself “ADA”. Policy abababab…ababab');
  assert.ok(!JSON.stringify(view.rows.map((r) => r.lines.map((l) => l.text))).includes('25 ADA'));
  assert.deepEqual(view.suspiciousTokens, [unit]);
  assert.ok(view.warnings.includes('A token in this calls itself ADA. It is not ADA, and is shown here by policy instead of by name.'));
  assert.equal(view.risky, true);
});

test('a message to sign: hidden and direction-changing characters are written out, and the window warns', async () => {
  assert.deepEqual(visibleText('plain text\nsecond line\ttab'), { text: 'plain text\nsecond line\ttab', hidden: 0, cut: 0 });
  assert.deepEqual(visibleText('pay \u202e001\u202c ada\u200b'), { text: 'pay ⟨U+202E⟩001⟨U+202C⟩ ada⟨U+200B⟩', hidden: 3, cut: 0 });
  assert.deepEqual(visibleText('a\u{e0041}b'), { text: 'a⟨U+E0041⟩b', hidden: 1, cut: 0 });
  const long = visibleText('x'.repeat(MESSAGE_SHOWN_MAX + 5));
  assert.deepEqual([long.text.length, long.cut], [MESSAGE_SHOWN_MAX + 1, 5]);

  const { h, reward } = await erin();
  const ask = async (text) => {
    const a = await h.asking('signData', reward, Buffer.from(text).toString('hex'));
    await h.ui('answer', { id: a.id, approve: false });
    return a.request.view;
  };
  const plain = await ask('I agree to the terms.');
  assert.deepEqual([plain.title, plain.risky, plain.warnings], ['Sign a message', false, []]);
  const turned = await ask('I agree to pay \u202e000,1\u202c ada');
  assert.equal(turned.rows.find((r) => r.label === 'Message').lines[0].text, 'I agree to pay ⟨U+202E⟩000,1⟨U+202C⟩ ada');
  assert.deepEqual([turned.title, turned.risky, turned.action], ['Sign a message', true, 'Sign anyway']);
  assert.match(turned.warnings[0], /^This message has 2 hidden characters in it, written out here as ⟨U\+…⟩\./);

  // A sign-in message for this very site with something hidden in it is not given the friendly title.
  const login = (domain) => [`${domain} wants you to sign in with your Cardano wallet.`, '', "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.", '', `Domain: ${domain}`, 'Network: Preview', 'Purpose: login', `Nonce: ${'0123456789abcdef'.repeat(4)}`, `Issued At: ${new Date(h.now()).toISOString()}`, `Expires At: ${new Date(h.now() + 5 * 60e3).toISOString()}`].join('\n');
  assert.equal((await ask(login('dapp.example'))).title, 'Sign in to dapp.example');
  const hidden = await ask(`${login('dapp.example')}\u200b`);
  assert.deepEqual([hidden.title, hidden.risky], ['Sign a message', true]);

  // Too long to show whole: said, and a warning.
  const big = await ask('y'.repeat(MESSAGE_SHOWN_MAX + 100));
  assert.equal(big.risky, true);
  assert.match(big.warnings[0], /^This message is too long to show whole: 100 more characters are not shown\./);
  // Data that is not text, and long: the start, and how long it is in all.
  const a = await h.asking('signData', reward, 'ff'.repeat(5000));
  await h.ui('answer', { id: a.id, approve: false });
  assert.match(a.request.view.rows.find((r) => r.label === 'Data').lines[0].text, /^(ff){1024}… \(5000 bytes in all; the rest is not shown\)$/);
});

test('a long origin is cut in the middle, so the end of the host stays in sight; the popup\'s lists get it ready-made', async () => {
  assert.equal(clipOrigin('https://cardafin.io'), 'cardafin.io');
  assert.equal(clipOrigin('http://localhost:8787'), 'localhost:8787');
  const long = 'https://cardafin.io.signin.account.verify.attacker-owned-domain.example';
  const cut = clipOrigin(long);
  assert.equal(cut, 'cardafin…y.attacker-owned-domain.example');
  assert.equal(cut.length, 40);
  assert.ok(cut.endsWith('attacker-owned-domain.example'), 'who it really is stays in sight');
  assert.ok(clipOrigin(`https://a.example:8443`, 40).endsWith(':8443'));

  const h = await (await harness()).withWallet('erin');
  const from = h.from(long);
  const answer = from('enable');
  const w = await h.nextWindow();
  await h.ui('approval', { id: w.id });
  await h.ui('answer', { id: w.id, approve: true });
  await answer;
  const s = await h.ui('state');
  assert.deepEqual(s.sites.map((x) => [x.origin, x.shown]), [[long, cut]]);
  assert.deepEqual(s.activity.map((x) => [x.origin, x.shown]), [[long, cut]]);
});

test('a wallet\'s name loses hidden characters too', async () => {
  const h = await harness();
  const { state } = await h.ui('importWallet', { text: '5a'.repeat(32), name: '  Sav\u202eings\u200b   one ' });
  assert.equal(state.wallets[0].name, 'Savings one');
});
