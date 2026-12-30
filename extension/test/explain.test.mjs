// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the approval window says, for each kind of request. The transactions
// are real ones (built with the core's encoder) put through the service, so
// these are the words a person would read.

import assert from 'node:assert/strict';
import test from 'node:test';

import { UNREAD, ada, explain, namesApart, saidPayee, short, tokenLabel } from '../lib/explain.js';
import { assetChoices } from '../lib/assets.js';
import { encodeCbor } from '../vendor/core/cbor.js';
import { encode as encodeBech32 } from '../vendor/keys/bech32.js';
import { toHex } from '../vendor/keys/bytes.js';
import { SITE, fakeProvider, harness } from './harness.mjs';
import { DRIP, INPUT, POLICY, STRANGER, bytes, rawTx, tx } from './txs.mjs';

async function erin(options) {
  const h = await (await harness(options)).withWallet('erin', { connect: true });
  const state = await h.ui('state');
  const wallet = state.wallets.find((w) => w.id === 'erin');
  const reward = await h.page('getRewardAddresses');
  return { h, wallet, me: wallet.accounts[0].paymentAddress, stake: wallet.accounts[0].stakeAddress, stakeHash: reward[0].slice(2), second: wallet.accounts[1] };
}

/** The window for signTx of this transaction: its view, then "Not now". */
async function windowFor(h, hex, partial = false) {
  const a = await h.asking('signTx', hex, partial);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2 });
  return a.request.view;
}

const row = (view, label) => view.rows.find((r) => r.label === label)?.lines.map((l) => l.text);
const rows = (view, label) => view.rows.filter((r) => r.label === label).map((r) => r.lines.map((l) => l.text));

test('amounts: ADA always shows two decimals and never rounds', () => {
  assert.equal(ada(25_000_000n), '₳25.00');
  assert.equal(ada('170000'), '₳0.17');
  assert.equal(ada(1_234_567_891n), '₳1,234.567891');
  assert.equal(ada(0n), '₳0.00');
  assert.equal(short('addr_test1qzz2qa4ujvwt2kxetkvvslxuz762mh2j9azjg2j249yt0jcree97pgauag6elgy5lx4mt7t97jy0sa2gnglhgg7ukcuqr4lhmy'), 'addr_test1qzz2qa4ujvwt2kxe…uqr4lhmy');
});

/** Erin holds this at the coin every test transaction spends (INPUT), so the window can say what leaves her. */
function holds(h, me, assets) {
  h.provider.addresses = [me];
  h.provider.utxoList = [{ ...INPUT, address: me, assets }];
}

test('a payment: what leaves you in all, the fee, who gets what, what comes back, which site asks, who signs', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 925_170_000n });
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 25_000_000n } }, { address: me, assets: { lovelace: 900_000_000n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Pay ₳25.00');
  assert.equal(view.lead, 'dapp.example asks you to sign this transaction.');
  assert.deepEqual(view.rows.map((r) => r.label), ['You pay', 'Network fee', 'To someone else', 'Back to you', 'Signs with'], 'what it means for you comes first');
  assert.deepEqual(row(view, 'You pay'), ['₳25.17']);
  assert.equal(row(view, 'You get'), undefined);
  assert.deepEqual(row(view, 'Network fee'), ['₳0.17']);
  assert.equal(view.rows.find((r) => r.label === 'Network fee').lines[0].detail, 'part of what you pay');
  assert.deepEqual(row(view, 'To someone else'), [short(STRANGER), '₳25.00']);
  assert.equal(view.rows.find((r) => r.label === 'To someone else').lines[0].full, STRANGER);
  assert.deepEqual(row(view, 'Back to you'), ['₳900.00']);
  assert.deepEqual(row(view, 'Signs with'), ['Erin /0']);
  assert.equal(view.action, 'Sign');
  assert.equal(view.risky, false);
  assert.deepEqual(view.warnings, []);
  assert.deepEqual(view.notes, []);
});

test('a payment with a token: the token is named, with the policy it belongs to, and counted beside ADA in what you pay', async () => {
  const provider = fakeProvider({ assets: { [DRIP]: { name: 'Drip', ticker: 'DRIP', decimals: 2 } } });
  const { h, me, stakeHash } = await erin({ provider });
  holds(h, me, { lovelace: 10_000_000n, [DRIP]: 800n });
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [DRIP]: 500n } }, { address: me, assets: { lovelace: 8_630_000n, [DRIP]: 300n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Pay ₳1.20 and 5 DRIP');
  assert.deepEqual(row(view, 'You pay'), ['₳1.37', '5 DRIP']);
  const to = view.rows.find((r) => r.label === 'To someone else').lines;
  assert.deepEqual(to.map((l) => l.text), [short(STRANGER), '₳1.20', '5 DRIP']);
  assert.equal(to[2].detail, 'policy abababab…ababab');
  assert.equal(view.rows.find((r) => r.label === 'You pay').lines[1].detail, 'policy abababab…ababab');
});

// Found signing on the devnet: two tokens of different makers, both called ATLAS, read "2 ATLAS" and "1 ATLAS".
test('two tokens of one name: each is written with the start of its policy, everywhere in the window, as Send\'s list does', async () => {
  const atlas = (byte) => `${byte.repeat(28)}${Buffer.from('ATLAS').toString('hex')}`;
  const [one, two] = [atlas('cd'), atlas('ef')];
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 10_000_000n, [one]: 2n, [two]: 1n, [DRIP]: 800n });
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [one]: 2n, [two]: 1n, [DRIP]: 500n } }, { address: me, assets: { lovelace: 8_630_000n, [DRIP]: 300n } }], requiredSigners: [stakeHash] }).hex);
  const pay = row(view, 'You pay');
  assert.deepEqual([...pay].sort(), ['1 ATLAS (efefef…)', '2 ATLAS (cdcdcd…)', '500 DRIP', '₳1.37'], 'told apart; a name only one token has stays as it is');
  assert.deepEqual([...row(view, 'To someone else').slice(1)].sort(), ['1 ATLAS (efefef…)', '2 ATLAS (cdcdcd…)', '500 DRIP', '₳1.20']);
  assert.deepEqual(row(view, 'Back to you'), ['₳8.63', '300 DRIP']);
  assert.equal(/\d ATLAS(?! \()/.test(JSON.stringify(view)), false, 'nowhere in the window is one of them a bare "ATLAS"');
  // The words are Send's own rule, not a second one.
  assert.deepEqual(assetChoices([{ unit: one, name: 'ATLAS' }, { unit: two, name: 'ATLAS' }]).map((c) => c.label), ['ATLAS (cdcdcd…)', 'ATLAS (efefef…)']);

  // One ATLAS alone is just ATLAS.
  const alone = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [one]: 2n } }, { address: me, assets: { lovelace: 8_630_000n, [two]: 1n, [DRIP]: 800n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(alone.title, 'Pay ₳1.20 and 2 ATLAS (cdcdcd…)', 'the other ATLAS comes back in the same window, so this one is still told apart');
  holds(h, me, { lovelace: 10_000_000n, [one]: 2n });
  const single = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [one]: 2n } }, { address: me, assets: { lovelace: 8_630_000n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(single.title, 'Pay ₳1.20 and 2 ATLAS');
});

test('telling tokens apart keeps what else is known of them: one that calls itself ADA is still shown by policy and marked', () => {
  const policy = '12'.repeat(28);
  const fake = (name) => `${policy}${Buffer.from(name).toString('hex')}`;
  const [a, b] = [fake('ADA'), fake('tADA')];
  // Both read "token 12121212…121212": the same words, so they are marked, and stay suspicious.
  const names = namesApart([a, b, 'lovelace', DRIP], {});
  for (const unit of [a, b]) {
    const label = tokenLabel(unit, names);
    assert.equal(label.suspicious, true, unit);
    assert.match(label.text, /^token 12121212…121212 \(121212…\)$/);
  }
  assert.deepEqual(tokenLabel(DRIP, names), { text: 'DRIP', suspicious: false });
  // A name with the mark's words in it, as an index or a page could send it, marks nothing: the mark is not a field.
  const sent = JSON.parse(JSON.stringify({ [DRIP]: { name: 'DRIP', apart: 'ADA', 'told apart': 'ADA', 'Symbol(told apart)': 'ADA' } }));
  assert.equal(tokenLabel(DRIP, namesApart([DRIP], sent)).text, 'DRIP');
  assert.deepEqual(Object.keys(namesApart([a], undefined)), []);
});

test('a token the network does not know keeps its own name, as a whole number', async () => {
  const { h, stakeHash } = await erin();
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_200_000n, [DRIP]: 500n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Pay ₳1.20 and 500 DRIP');
});

test('several people: each is listed; the title adds them up', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 12_170_000n });
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 5_000_000n } }, { address: STRANGER, assets: { lovelace: 7_000_000n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Pay 2 addresses ₳12.00');
  assert.deepEqual(row(view, 'You pay'), ['₳12.17']);
  assert.deepEqual(rows(view, 'To someone else').map((r) => r[1]), ['₳5.00', '₳7.00']);
});

test('between your own accounts: it says so, names the other account, and you pay the fee alone', async () => {
  const { h, me, second, stakeHash } = await erin();
  holds(h, me, { lovelace: 400_170_000n });
  const view = await windowFor(h, tx({ outputs: [{ address: second.paymentAddress, assets: { lovelace: 300_000_000n } }, { address: me, assets: { lovelace: 100_000_000n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Move money between your own addresses');
  assert.deepEqual(row(view, 'You pay'), ['₳0.17']);
  assert.deepEqual(row(view, 'To your account /1'), ['₳300.00']);
  assert.deepEqual(row(view, 'Back to you'), ['₳100.00']);
  assert.equal(row(view, 'To someone else'), undefined);
});

test('making tokens, and destroying them', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 2_170_000n });
  const made = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 2_000_000n, [DRIP]: 1000n } }], mint: { [DRIP]: 1000n }, requiredSigners: [stakeHash] }).hex);
  assert.equal(made.title, 'Make 1,000 DRIP');
  assert.deepEqual(row(made, 'You pay'), ['₳0.17']);
  assert.deepEqual(row(made, 'You get'), ['1,000 DRIP']);
  assert.deepEqual(row(made, 'Makes'), ['+1,000 DRIP']);
  assert.deepEqual(row(made, 'Back to you'), ['₳2.00', '1,000 DRIP']);
  holds(h, me, { lovelace: 2_170_000n, [DRIP]: 10n });
  const burnt = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 2_000_000n } }], mint: { [DRIP]: -10n }, requiredSigners: [stakeHash] }).hex);
  assert.equal(burnt.title, 'Destroy 10 DRIP');
  assert.deepEqual(row(burnt, 'You pay'), ['₳0.17', '10 DRIP']);
  assert.deepEqual(row(burnt, 'Destroys'), ['10 DRIP']);
  const both = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 2_000_000n } }], mint: { [DRIP]: -10n, [`${POLICY}aa`]: 1n }, requiredSigners: [stakeHash] }).hex);
  assert.equal(both.title, 'Make and destroy tokens');
});

test('staking: register and delegate, change pool, stop, collect rewards, choose a vote', async () => {
  const { h, me, stake, stakeHash } = await erin();
  const cred = { kind: 'key', hash: stakeHash };
  const back = [{ address: me, assets: { lovelace: 50_000_000n } }];
  holds(h, me, { lovelace: 52_170_000n });
  const start = await windowFor(h, tx({ outputs: back, certificates: [{ type: 'stakeRegistration', credential: cred, deposit: 2_000_000n }, { type: 'stakeDelegation', credential: cred, poolKeyHash: 'cd'.repeat(28) }] }).hex);
  assert.match(start.title, /^Stake with the pool pool1[a-z0-9]{7}…[a-z0-9]{6}$/);
  assert.deepEqual(row(start, 'You pay'), ['₳2.17'], 'the deposit and the fee');
  assert.deepEqual(row(start, 'Staking').map((t) => t.replace(/pool1\S+/, 'POOL')), [
    'Registers your account for staking, with a deposit of ₳2.00 that comes back when it stops.',
    'Stakes your account with the pool POOL',
  ]);
  assert.deepEqual(start.warnings, []);

  holds(h, me, { lovelace: 50_170_000n });
  const change = await windowFor(h, tx({ outputs: back, certificates: [{ type: 'stakeDelegation', credential: cred, poolKeyHash: 'ce'.repeat(28) }] }).hex);
  assert.match(change.title, /^Stake with the pool pool1/);
  assert.deepEqual(row(change, 'You pay'), ['₳0.17']);

  holds(h, me, { lovelace: 44_970_000n });
  const stop = await windowFor(h, tx({ outputs: back, certificates: [{ type: 'stakeDeregistration', credential: cred, refund: 2_000_000n }], withdrawals: [{ rewardAddress: stake, amount: 3_200_000n }] }).hex);
  assert.equal(stop.title, 'Stop staking');
  assert.deepEqual(row(stop, 'You pay'), ['Nothing']);
  assert.deepEqual(row(stop, 'You get'), ['₳1.83'], 'the deposit back, less the fee: the rewards were yours already, and only move');
  assert.deepEqual(row(stop, 'Staking'), ['Stops staking for your account and returns the deposit of ₳2.00.']);
  assert.deepEqual(row(stop, 'Rewards'), ['Collects ₳3.20 of your rewards.']);

  holds(h, me, { lovelace: 46_970_000n });
  const collect = await windowFor(h, tx({ outputs: back, withdrawals: [{ rewardAddress: stake, amount: 3_200_000n }], certificates: [{ type: 'voteDelegation', credential: cred, drep: { kind: 'abstain' } }] }).hex);
  assert.equal(collect.title, 'Collect ₳3.20 of rewards');
  assert.deepEqual(row(collect, 'You pay'), ['₳0.17'], 'the fee: collecting rewards moves what was yours already');
  assert.equal(row(collect, 'You get'), undefined);
  assert.equal(collect.rows.find((r) => r.label === 'Network fee').lines[0].detail, 'part of what you pay');
  assert.deepEqual(row(collect, 'Rewards'), ['Collects ₳3.20 of your rewards.']);
  assert.deepEqual(row(collect, 'Staking'), ['Sets the vote of your account to abstain.']);
});

test('staking for somebody else\'s account is called out', async () => {
  const { h, me, stakeHash } = await erin();
  const view = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 5_000_000n } }], certificates: [{ type: 'stakeDelegation', credential: { kind: 'key', hash: 'ee'.repeat(28) }, poolKeyHash: 'cd'.repeat(28) }], requiredSigners: [stakeHash] }).hex);
  assert.match(row(view, 'Staking')[0], /^Stakes another account \(stake_test1\S+\) with the pool /);
  assert.deepEqual(view.warnings, ['It changes staking or takes rewards for an account that is not this one.']);
  assert.equal(view.risky, true);
});

const SCRIPT = `70${'cc'.repeat(28)}`; // an enterprise script address on a test network
const SCRIPT_ADDRESS = encodeBech32('addr_test', bytes(SCRIPT));
const ATLAS = `${'cd'.repeat(28)}${Buffer.from('ATLAS').toString('hex')}`;
const CONTRACT_COIN = { txHash: '77'.repeat(32), outputIndex: 0 };
const input = (ref) => [bytes(ref.txHash), ref.outputIndex];
const datum = [1, { tag: 24, value: bytes('d87980') }];

/** Erin on a network that can be asked for a coin by its reference: her own coin, and the others a transaction spends. */
async function erinWith(mine, others) {
  const provider = fakeProvider({ lookup: [], assets: { [ATLAS]: { name: 'Atlas', ticker: 'ATLAS', decimals: 0 } } });
  const e = await erin({ provider });
  provider.addresses = [e.me];
  provider.utxoList = [{ ...INPUT, address: e.me, assets: mine }];
  provider.lookup = others;
  return e;
}

test('a contract opened: paying into one says so, and what you put in', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 49_180_000n });
  const lock = rawTx([[0, [input(INPUT)]], [1, [new Map([[0, bytes(SCRIPT)], [1, 40_000_000], [2, datum]]), [bytes(await hexOf(h)), 9_000_000]]], [2, 180000], [14, [bytes(stakeHash)]]]);
  const view = await windowFor(h, lock.hex);
  assert.equal(view.title, 'Pay into a smart contract');
  assert.deepEqual(row(view, 'You pay'), ['₳40.18']);
  const to = view.rows.find((r) => r.label === 'To a contract').lines.map((l) => l.text);
  assert.match(to[0], /^addr_test1w/);
  assert.equal(to[1], '₳40.00');
  assert.deepEqual(row(view, 'Back to you'), ['₳9.00']);
  assert.deepEqual(row(view, 'Contract'), ['Pays into a smart contract: a program on the network decides what happens to that money next.']);
  assert.equal(row(view, 'Not only yours'), undefined);
});

test('a bid: you add ₳40, although the contract ends up holding more and the last bidder is paid back', async () => {
  // In the contract: ₳3.03 beside the thing sold (1 ATLAS) and the last bid of ₳30. Erin bids ₳40.
  const { h, stakeHash } = await erinWith({ lovelace: 100_000_000n }, [{ ...CONTRACT_COIN, address: SCRIPT_ADDRESS, assets: { lovelace: 33_030_000n, [ATLAS]: 1n } }]);
  const bid = rawTx([
    [0, [input(INPUT), input(CONTRACT_COIN)]],
    [1, [new Map([[0, bytes(SCRIPT)], [1, [43_030_000, new Map([[bytes('cd'.repeat(28)), new Map([[bytes(Buffer.from('ATLAS').toString('hex')), 1]])]])]], [2, datum]]), [bytes(`60${'8e'.repeat(28)}`), 30_000_000], [bytes(await hexOf(h)), 59_700_000]]],
    [2, 300000], [11, bytes('aa'.repeat(32))], [13, [input(INPUT)]], [17, 5_000_000], [14, [bytes(stakeHash)]],
  ]);
  const view = await windowFor(h, bid.hex, true);
  assert.equal(view.title, 'Use a smart contract');
  assert.deepEqual(view.rows.map((r) => r.label), ['You pay', 'Network fee', 'Collateral at risk', 'Not only yours', 'To a contract', 'To someone else', 'Back to you', 'Contract', 'Signs with']);
  assert.deepEqual(row(view, 'Collateral at risk'), ['₳5.00', 'If the contract fails, you lose ₳5.00. If it works, you keep it.'], 'her coin is the collateral: the ₳5 it declares is what she can lose');
  assert.deepEqual(row(view, 'You pay'), ['₳40.30'], 'the bid and the fee: not the ₳43.03 the contract holds afterwards');
  assert.equal(row(view, 'You get'), undefined);
  assert.equal(view.rows.find((r) => r.label === 'Network fee').lines[0].detail, undefined, 'whose coin pays the fee is not claimed in a shared transaction');
  assert.deepEqual(row(view, 'Not only yours'), ['Money held by a contract is in this too.']);
  assert.deepEqual(row(view, 'To a contract').slice(1), ['₳43.03', '1 ATLAS']);
  assert.deepEqual(row(view, 'To someone else'), [short(STRANGER), '₳30.00']);
  assert.deepEqual(row(view, 'Contract'), ['Runs a smart contract: a program on the network decides what happens to the money in it.', 'Puts up collateral of ₳5.00, taken only if the contract fails.']);
  assert.equal(view.risky, false);
});

test('a pay-out: the seller gets ₳40 from the contract; the one who signs pays the fee and nothing else', async () => {
  const { h, stakeHash } = await erinWith({ lovelace: 6_000_000n }, [{ ...CONTRACT_COIN, address: SCRIPT_ADDRESS, assets: { lovelace: 40_000_000n } }]);
  const out = rawTx([
    [0, [input(INPUT), input(CONTRACT_COIN)]],
    [1, [new Map([[0, bytes(`60${'8e'.repeat(28)}`)], [1, 40_000_000], [2, datum]]), [bytes(await hexOf(h)), 5_700_000]]],
    [2, 300000], [11, bytes('aa'.repeat(32))], [13, [input(INPUT)]], [17, 5_000_000], [14, [bytes(stakeHash)]],
  ]);
  const view = await windowFor(h, out.hex, true);
  assert.equal(view.title, 'Use a smart contract');
  assert.deepEqual(row(view, 'You pay'), ['₳0.30']);
  assert.deepEqual(row(view, 'Network fee'), ['₳0.30']);
  assert.deepEqual(row(view, 'Not only yours'), ['Money held by a contract is in this too.']);
  assert.deepEqual(row(view, 'To someone else'), [short(STRANGER), '₳40.00']);

  // The same from the side of the one paid: she signs, pays the fee out of her coin, and the ₳40 comes to her.
  const mine = rawTx([
    [0, [input(INPUT), input(CONTRACT_COIN)]],
    [1, [new Map([[0, bytes(await hexOf(h))], [1, 40_000_000], [2, datum]]), [bytes(await hexOf(h)), 5_700_000]]],
    [2, 300000], [11, bytes('aa'.repeat(32))], [13, [input(INPUT)]], [17, 5_000_000], [14, [bytes(stakeHash)]],
  ]);
  const got = await windowFor(h, mine.hex, true);
  assert.deepEqual(row(got, 'You pay'), ['Nothing']);
  assert.deepEqual(row(got, 'You get'), ['₳39.70']);
});

test('another person\'s coin in an ordinary transaction: it says so, and the title claims no sum', async () => {
  const theirs = { txHash: '99'.repeat(32), outputIndex: 2 };
  const { h, me, stakeHash } = await erinWith({ lovelace: 10_000_000n }, [{ ...theirs, address: STRANGER, assets: { lovelace: 30_000_000n } }]);
  const view = await windowFor(h, tx({ inputs: [INPUT, theirs], outputs: [{ address: STRANGER, assets: { lovelace: 34_830_000n } }, { address: me, assets: { lovelace: 5_000_000n } }], requiredSigners: [stakeHash] }).hex, true);
  assert.equal(view.title, 'Sign a shared transaction');
  assert.deepEqual(row(view, 'You pay'), ['₳5.00']);
  assert.deepEqual(row(view, 'Not only yours'), ['Other people\'s money is in this too.']);
});

test('when the coins it spends cannot be looked up, no sum is claimed: where the money goes, and a note saying why', async () => {
  const { h, me, stakeHash } = await erin();
  const view = await windowFor(h, tx({ outputs: [{ address: STRANGER, assets: { lovelace: 25_000_000n } }, { address: me, assets: { lovelace: 900_000_000n } }], requiredSigners: [stakeHash] }).hex);
  assert.equal(view.title, 'Pay ₳25.00');
  assert.deepEqual(view.rows.map((r) => r.label), ['Network fee', 'To someone else', 'Back to you', 'Signs with']);
  assert.deepEqual(view.notes, ['This wallet could not look up every coin this spends, so it shows where the money goes, not what leaves you in all.']);
  assert.equal(view.risky, false);
});

test('running a contract with nothing known of its coins is still called a contract, with its collateral', async () => {
  const { h, stakeHash } = await erin();
  const run = rawTx([[0, [input(INPUT)]], [1, [[bytes(await hexOf(h)), 49_000_000]]], [2, 300000], [11, bytes('aa'.repeat(32))], [13, [[bytes('22'.repeat(32)), 1]]], [17, 5_000_000], [14, [bytes(stakeHash)]]]);
  const ran = await windowFor(h, run.hex);
  assert.equal(ran.title, 'Use a smart contract');
  assert.deepEqual(row(ran, 'Contract'), [
    'Runs a smart contract: a program on the network decides what happens to the money in it.',
    'Puts up collateral of ₳5.00, taken only if the contract fails.',
  ]);
});

async function hexOf(h) {
  return (await h.page('getUsedAddresses'))[0];
}

test('parts it does not read: no friendly title, the facts it could read, and the button turns to a warning', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 49_200_000n });
  const odd = rawTx([[0, [input(INPUT)]], [1, [[bytes(await hexOf(h)), 49_000_000]]], [2, 200000], [23, 1], [14, [bytes(stakeHash)]]]);
  const view = await windowFor(h, odd.hex);
  assert.equal(view.title, UNREAD);
  assert.equal(view.title, 'A website asks you to sign something cardafin cannot read fully');
  assert.equal(view.lead, 'dapp.example asks you to sign a transaction. This wallet reads only part of it: what it could read is below.');
  assert.deepEqual(view.warnings, ['It has parts this wallet does not read (body field 23). Sign only if you trust dapp.example.']);
  assert.equal(view.risky, true);
  assert.deepEqual(row(view, 'You pay'), ['₳0.20']);
  assert.deepEqual(row(view, 'Network fee'), ['₳0.20']);

  const vote = rawTx([[0, [input(INPUT)]], [1, [[bytes(await hexOf(h)), 49_000_000]]], [2, 200000], [19, new Map()], [14, [bytes(stakeHash)]]]);
  const voted = await windowFor(h, vote.hex);
  assert.equal(voted.title, UNREAD);
  assert.deepEqual(voted.warnings, ['It casts a governance vote or makes a proposal. This wallet does not show which.']);

  // A payment with such a part in it is not called a payment.
  const pay = rawTx([[0, [input(INPUT)]], [1, [[bytes(`60${'8e'.repeat(28)}`), 49_000_000]]], [2, 200000], [23, 1], [14, [bytes(stakeHash)]]]);
  assert.equal((await windowFor(h, pay.hex)).title, UNREAD);
});

test('a transaction it cannot read is shown as exactly that, with the raw bytes, never as nothing', async () => {
  const { h, stakeHash } = await erin();
  // A body with a fee the core cannot make sense of (text where a number goes): hashable, so signable, but unreadable.
  // (It names this network in field 15: a transaction tied to no network is refused before any window.)
  const broken = rawTx([[0, [input(INPUT)]], [1, 'not outputs'], [2, 170000], [14, [bytes(stakeHash)]], [15, 0]]);
  const view = await windowFor(h, broken.hex);
  assert.equal(view.title, UNREAD);
  assert.equal(view.lead, 'dapp.example asks you to sign a transaction this wallet cannot read, so it cannot say what it does.');
  assert.equal(view.warnings[0], 'It could move anything in Erin. Sign only if you trust dapp.example completely.');
  assert.match(view.warnings[1], /^Why it cannot be read: /);
  assert.equal(view.action, 'Sign without reading');
  assert.equal(view.risky, true);
  assert.equal(view.rows.find((r) => r.label === 'The transaction').lines[0].text, broken.hex);
  assert.ok(view.rows.length >= 2 && view.warnings.length >= 1);
});

test('partial signing and a note inside the transaction are mentioned', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 5_170_000n });
  const view = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 5_000_000n } }], requiredSigners: [stakeHash, 'ab'.repeat(28)], auxDataHash: '99'.repeat(32) }).hex, true);
  assert.deepEqual(view.notes, ['Your signature is one of several this needs.']);
  // Asked for this wallet's signature only, and it holds every key the transaction names: said in plain words.
  const alone = await windowFor(h, tx({ outputs: [{ address: me, assets: { lovelace: 5_000_000n } }], requiredSigners: [stakeHash] }).hex, true);
  assert.deepEqual(alone.notes, ['Other signatures may be added before this is sent.']);
  const noted = toHex(encodeCbor([new Map([[0, [input(INPUT)]], [1, [[bytes(await hexOf(h)), 5_000_000]]], [2, 170000], [14, [bytes(stakeHash)]]]), new Map(), true, new Map([[674, 'hi']])]));
  assert.deepEqual((await windowFor(h, noted)).notes, ['It carries a note (metadata) anyone can read.']);
});

test('connect: which wallet and account the site will see, and the offer to see every account', () => {
  const view = explain({ kind: 'connect', origin: SITE, networkName: 'Dev', wallet: { name: 'Erin' }, account: { index: 0, stakeAddress: 'stake_test1uqpuujlq5w7w5dvl5z20n2a4l9jlfz8cw4yf50m5y0wtvwqxmfq57' }, wantsKeys: true });
  assert.equal(view.title, 'Connect to dapp.example?');
  assert.deepEqual(view.rows.map((r) => [r.label, r.lines.map((l) => l.text)]), [['It will see', ['Erin /0', 'stake_test1uqpuujlq5w7w5dv…wqxmfq57']], ['Network', ['Dev']]]);
  assert.equal(view.shareKeys.label, 'Also let it see every account of Erin');
  assert.equal(view.action, 'Connect');
  assert.equal(explain({ kind: 'connect', origin: SITE, networkName: 'Dev', wallet: { name: 'Key' }, account: { index: null, stakeAddress: 'stake_test1x' }, wantsKeys: false }).shareKeys, null);
});

test('sharing account keys: each account is listed, and what the keys allow', () => {
  const view = explain({ kind: 'accountKeys', origin: SITE, wallet: { name: 'Erin' }, accounts: [{ index: 0, stakeAddress: 'stake_test1uqpuujlq5w7w5dvl5z20n2a4l9jlfz8cw4yf50m5y0wtvwqxmfq57' }, { index: 1, stakeAddress: 'x', next: true }] });
  assert.equal(view.title, 'Let dapp.example see all of Erin?');
  assert.deepEqual(view.rows[0].lines.map((l) => l.text), ['/0  stake_test1uqpuuj…xmfq57', '/1  the next account, not used yet']);
  assert.match(view.notes[0], /It cannot spend\.$/);
});

const HEADLINES = { login: 'wants you to sign in with your Cardano wallet.', link: 'wants you to link your Cardano wallet to your account.', 'proof-of-holding': 'wants you to prove that you hold this Cardano wallet.' };

function loginMessage(domain, issuedAt, purpose = 'login') {
  return [
    `${domain} ${HEADLINES[purpose]}`,
    '',
    "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.",
    '',
    `Domain: ${domain}`,
    'Network: Preview',
    `Purpose: ${purpose}`,
    `Nonce: ${'0123456789abcdef'.repeat(4)}`,
    `Issued At: ${new Date(issuedAt).toISOString()}`,
    `Expires At: ${new Date(issuedAt + 5 * 60e3).toISOString()}`,
  ].join('\n');
}

test('a cardafin sign-in for this site reads "Sign in to …"; one for another site is a warning', async () => {
  const { h } = await erin();
  const [reward] = await h.page('getRewardAddresses');
  const mine = await h.asking('signData', reward, Buffer.from(loginMessage('dapp.example', h.now())).toString('hex'));
  assert.equal(mine.request.view.title, 'Sign in to dapp.example');
  assert.equal(mine.request.view.lead, 'Signing proves this wallet is yours. Nothing moves.');
  assert.equal(mine.request.view.action, 'Sign in');
  assert.equal(mine.request.view.risky, false);
  await h.ui('answer', { id: mine.id, approve: false });

  const other = await h.asking('signData', reward, Buffer.from(loginMessage('cardafin.com', h.now())).toString('hex'));
  assert.equal(other.request.view.title, 'This sign-in is for another site');
  assert.match(other.request.view.warnings[0], /^Do not sign this unless you meant to sign in to cardafin\.com\./);
  assert.equal(other.request.view.risky, true);
  await h.ui('answer', { id: other.id, approve: false });

  const old = await h.asking('signData', reward, Buffer.from(loginMessage('dapp.example', h.now() - 60 * 60e3)).toString('hex'));
  assert.equal(old.request.view.title, 'Sign a message', 'an expired sign-in is only a message');
  await h.ui('answer', { id: old.id, approve: false });
});

test('linking a wallet, and proving it is yours (what a website\'s consent asks): each has its own plain title; for another site, a warning', async () => {
  const { h } = await erin();
  const [reward] = await h.page('getRewardAddresses');
  const hex = (text) => Buffer.from(text).toString('hex');
  const link = await h.asking('signData', reward, hex(loginMessage('dapp.example', h.now(), 'link')));
  assert.equal(link.request.view.title, 'Link this wallet to dapp.example');
  assert.equal(link.request.view.lead, 'Signing proves this wallet is yours, so dapp.example can add it to your profile. Nothing moves.');
  assert.equal(link.request.view.action, 'Sign');
  assert.equal(link.request.view.risky, false);
  await h.ui('answer', { id: link.id, approve: false });

  const proof = await h.asking('signData', reward, hex(loginMessage('dapp.example', h.now(), 'proof-of-holding')));
  assert.equal(proof.request.view.title, 'Prove this wallet is yours');
  assert.equal(proof.request.view.lead, 'dapp.example asks for proof that you hold this wallet, before it goes on with what you asked there. Nothing moves.');
  assert.equal(proof.request.view.rows[1].lines[0].text, loginMessage('dapp.example', h.now(), 'proof-of-holding'), 'the message itself is always shown');
  await h.ui('answer', { id: proof.id, approve: false });

  const other = await h.asking('signData', reward, hex(loginMessage('cardafin.com', h.now(), 'link')));
  assert.equal(other.request.view.title, 'This message is for another site');
  assert.match(other.request.view.warnings[0], /^Do not sign this unless you meant to link this wallet at cardafin\.com\./);
  assert.equal(other.request.view.risky, true);
  await h.ui('answer', { id: other.id, approve: false });

  // A headline that does not go with its purpose is not one of cardafin's messages: only a message.
  const forged = await h.asking('signData', reward, hex(loginMessage('dapp.example', h.now(), 'link').replace('Purpose: link', 'Purpose: login')));
  assert.equal(forged.request.view.title, 'Sign a message');
  await h.ui('answer', { id: forged.id, approve: false });
});

test('signing a message: text is shown as it is; data that is not text is called unreadable', async () => {
  const { h } = await erin();
  const [reward] = await h.page('getRewardAddresses');
  const a = await h.asking('signData', reward, Buffer.from('I agree to the terms.').toString('hex'));
  assert.equal(a.request.view.title, 'Sign a message');
  assert.equal(a.request.view.rows[1].lines[0].text, 'I agree to the terms.');
  assert.deepEqual(a.request.view.rows[0].lines.map((l) => l.text), ['Erin /0', 'stake_test1uqpuujlq5w7w5dv…wqxmfq57']);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 3 });

  const b = await h.asking('signData', reward, 'ff00fe');
  assert.equal(b.request.view.title, UNREAD);
  assert.deepEqual(b.request.view.warnings, ['This wallet cannot tell you what this means. Sign only if you trust dapp.example.']);
  assert.equal(b.request.view.rows[1].lines[0].text, 'ff00fe');
  assert.equal(b.request.view.risky, true);
  await h.ui('answer', { id: b.id, approve: false });
});

test('an unknown kind of request is never approvable, and is called what it is', () => {
  const view = explain({ kind: 'mystery', origin: SITE });
  assert.equal(view.title, UNREAD);
  assert.deepEqual(view.rows.map((r) => [r.label, r.lines.map((l) => l.text)]), [['Asked for', ['mystery']]]);
  assert.ok(view.blocked);
  assert.equal(view.risky, true);
});

/** The window for signTx with what the page says of who is paid. */
async function windowSaying(h, hex, says) {
  const a = await h.asking('signTx', hex, true, says);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2 });
  return a.request.view;
}

test('the site may say who is paid: the window shows "To @ben" as the site\'s word, above the address, which stays in sight', async () => {
  const { h, me, stakeHash } = await erin();
  holds(h, me, { lovelace: 925_170_000n });
  const pay = tx({ outputs: [{ address: STRANGER, assets: { lovelace: 25_000_000n } }, { address: me, assets: { lovelace: 900_000_000n } }], requiredSigners: [stakeHash] }).hex;
  const view = await windowSaying(h, pay, { payee: { name: '@ben' } });
  assert.equal(view.title, 'Pay ₳25.00', 'the title is the wallet\'s own reading, and names nobody');
  assert.deepEqual(view.rows.map((r) => r.label), ['You pay', 'Network fee', 'To @ben', 'Back to you', 'Signs with']);
  assert.deepEqual(row(view, 'To @ben'), ['dapp.example says this is @ben.', short(STRANGER), '₳25.00']);
  const to = view.rows.find((r) => r.label === 'To @ben');
  assert.equal(to.lines[0].said, true, 'marked as the site\'s word');
  assert.equal(to.lines[1].full, STRANGER, 'the whole address is still there');
  assert.equal(view.risky, false);

  // With the address named too, and an email in place of a username.
  assert.deepEqual(row(await windowSaying(h, pay, { payee: { name: 'ben@example.com', address: STRANGER } }), 'To ben@example.com'), ['dapp.example says this is ben@example.com.', short(STRANGER), '₳25.00']);
  // Nothing said, or something that is not a name: the window is as it always was.
  for (const says of [undefined, null, {}, { payee: {} }, { payee: { name: 'Your bank. Press Sign now' } }, { payee: { name: '@BEN' } }, { payee: { name: '@ben', address: me } }, { payee: { name: '@ben', address: 7 } }, { payee: { name: `@${'a'.repeat(40)}` } }, 'ben']) {
    assert.deepEqual(row(await windowSaying(h, pay, says), 'To someone else'), [short(STRANGER), '₳25.00'], JSON.stringify(says));
  }
});

test('a name is tied to one address, or shown nowhere', () => {
  const out = (address, more = {}) => ({ address, yours: false, contract: false, datum: false, assets: { lovelace: '1' }, ...more });
  const facts = (outputs) => ({ readable: true, outputs });
  assert.deepEqual(saidPayee({ payee: { name: '@ben' } }, facts([out('addr_a'), out('addr_me', { yours: true })])), { name: '@ben', address: 'addr_a' });
  assert.equal(saidPayee({ payee: { name: '@ben' } }, facts([out('addr_a'), out('addr_b')])), null, 'two people are paid: the wallet cannot tell which one is meant');
  assert.deepEqual(saidPayee({ payee: { name: '@ben', address: 'addr_b' } }, facts([out('addr_a'), out('addr_b')])), { name: '@ben', address: 'addr_b' });
  assert.equal(saidPayee({ payee: { name: '@ben', address: 'addr_c' } }, facts([out('addr_a')])), null, 'an address the transaction does not pay');
  assert.equal(saidPayee({ payee: { name: '@ben' } }, facts([out('addr_script', { contract: true })])), null, 'a contract is not a person');
  assert.equal(saidPayee({ payee: { name: '@ben' } }, { readable: false, outputs: [] }), null);
  assert.equal(saidPayee({ payee: { name: '@ben' } }, facts([out('addr_a'), out('addr_a')]))?.address, 'addr_a', 'the same address twice is one address');
});
