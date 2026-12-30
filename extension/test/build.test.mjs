// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Payments the wallet builds itself: the fee and the min-ADA are the
// ledger's own figures for the bytes that were built, nothing is made or
// lost between what goes in and what comes out, and the coins are chosen so
// a payment ties no addresses together that nothing tied before.

import assert from 'node:assert/strict';
import test from 'node:test';

import { MAX_RECIPIENTS, buildPayment, buildStaking, buildSweep, checkPayAddress, drepOf } from '../lib/build.js';
import { refOf } from '../lib/coins.js';
import { baseAddress, enterpriseAddress, rewardAddress } from '../lib/xpub.js';
import { CONWAY_DEFAULT_PARAMS, minFeeForBytes } from '../vendor/core/fees.js';
import { minAdaFor } from '../vendor/core/tx-build.js';
import { encodeTx, inspectTx, poolIdOf } from '../vendor/core/tx.js';
import { encode as encodeBech32 } from '../vendor/keys/bech32.js';
import { fromHex } from '../vendor/keys/bytes.js';

const PARAMS = { ...CONWAY_DEFAULT_PARAMS, keyDeposit: 2_000_000 };
const STAKE = 'c2'.repeat(28);
const pay = (n) => n.toString(16).padStart(2, '0').repeat(28);
const base = (n) => baseAddress(0, pay(n), STAKE);
const single = (n) => enterpriseAddress(0, pay(n));
const BEN = enterpriseAddress(0, '8e'.repeat(28));
const CAROL = baseAddress(0, '9a'.repeat(28), '9b'.repeat(28));
const DRIP = 'ab'.repeat(28) + '44524950';
const NFT = 'cd'.repeat(28) + '4e4654';
let serial = 0;
const coin = (address, lovelace, extra = {}) => ({ txHash: (serial += 1).toString(16).padStart(64, '0'), outputIndex: 0, address, assets: { lovelace: BigInt(lovelace), ...extra } });

/** The built transaction as the ledger would weigh it, and what it moves. */
function audit(built, { deposit = 0n, refund = 0n, withdrawn = 0n } = {}) {
  const bytes = fromHex(built.txHex);
  const read = inspectTx(bytes);
  assert.ok(read.ok, 'the wallet\'s own reader reads what it built');
  const tx = read.value;
  // The fee: exactly what the ledger asks for the transaction once every key that must sign has signed.
  const signed = encodeTx(tx.bodyBytes, tx.requiredSigners.map(() => ({ vkey: '00'.repeat(32), signature: '00'.repeat(64) })));
  assert.equal(BigInt(built.fee), minFeeForBytes(signed.length, PARAMS), 'the fee is the ledger\'s minimum for these bytes: not under, not over');
  assert.equal(tx.fee, BigInt(built.fee));
  // Every output carries at least the ADA the ledger requires of it.
  for (const o of tx.outputs) assert.ok(o.assets.lovelace >= minAdaFor(o, PARAMS), `min-ADA at ${o.address}`);
  // Nothing appears or vanishes: in + refund + rewards = out + fee + deposit, unit by unit.
  const sum = (list) => list.reduce((acc, x) => { for (const [u, q] of Object.entries(x.assets)) acc[u] = (acc[u] ?? 0n) + BigInt(q); return acc; }, {});
  const ins = sum(built.coins);
  const outs = sum(tx.outputs);
  assert.equal((ins.lovelace ?? 0n) + refund + withdrawn, (outs.lovelace ?? 0n) + tx.fee + deposit, 'ADA balances');
  for (const unit of new Set([...Object.keys(ins), ...Object.keys(outs)])) if (unit !== 'lovelace') assert.equal(ins[unit] ?? 0n, outs[unit] ?? 0n, `${unit} balances`);
  assert.deepEqual(tx.inputs.map((i) => `${i.txHash}#${i.outputIndex}`).sort(), built.inputs.slice().sort());
  return tx;
}

test('one recipient, ADA: exact fee, change back, and the coin\'s key is named as the signer', () => {
  const utxos = [coin(base(1), 10_000_000)];
  const built = buildPayment({ utxos, recipients: [{ address: BEN, lovelace: '2500000' }], changeAddress: base(50), params: PARAMS, networkId: 0, ttl: 1000 });
  const tx = audit(built);
  assert.deepEqual(tx.outputs.map((o) => [o.address, o.assets.lovelace]), [[BEN, 2_500_000n], [base(50), 10_000_000n - 2_500_000n - tx.fee]]);
  assert.deepEqual(tx.requiredSigners, [pay(1)]);
  assert.equal(tx.ttl, 1000);
  assert.equal(built.minAdaAdded, '0');
  assert.deepEqual(built.change.map((c) => c.address), [base(50)]);
  assert.match(built.hash, /^[0-9a-f]{64}$/);
});

test('several recipients and several kinds of coin in one payment; a token-only gift gets the ADA it must carry, and that is said', () => {
  const utxos = [coin(base(1), 30_000_000, { [DRIP]: 1000n, [NFT]: 1n }), coin(base(2), 5_000_000)];
  const built = buildPayment({
    utxos,
    recipients: [
      { address: BEN, lovelace: 3_000_000n, assets: [{ unit: DRIP, quantity: '250' }] },
      { address: CAROL, assets: [{ unit: NFT, quantity: 1 }] },
      { address: BEN, assets: [{ unit: 'lovelace', quantity: '1500000' }] },
    ],
    changeAddress: base(50), params: PARAMS, networkId: 0,
  });
  const tx = audit(built);
  assert.equal(tx.outputs.length, 4, 'three payments and the change');
  assert.deepEqual(tx.outputs[0].assets, { lovelace: 3_000_000n, [DRIP]: 250n });
  assert.equal(tx.outputs[1].assets[NFT], 1n);
  assert.equal(tx.outputs[1].assets.lovelace, minAdaFor(tx.outputs[1], PARAMS), 'exactly the minimum, for the output as encoded');
  assert.equal(BigInt(built.minAdaAdded), tx.outputs[1].assets.lovelace);
  assert.equal(tx.outputs[3].assets[DRIP], 750n, 'the rest of the token comes back');
  assert.deepEqual(built.links, [], 'both coins are of one account: nothing new is shown');
});

test('send everything: every spendable coin in, one output, the fee taken out of it', () => {
  const frozen = coin(base(3), 7_000_000);
  const utxos = [coin(base(1), 4_000_000, { [DRIP]: 5n }), coin(base(2), 6_000_000), frozen];
  const built = buildPayment({ utxos, recipients: [{ address: BEN }], sendAll: true, changeAddress: base(50), params: PARAMS, networkId: 0, frozen: [refOf(frozen)] });
  const tx = audit(built);
  assert.equal(tx.outputs.length, 1);
  assert.equal(tx.outputs[0].address, BEN);
  assert.deepEqual(tx.outputs[0].assets, { lovelace: 10_000_000n - tx.fee, [DRIP]: 5n });
  assert.equal(built.inputs.length, 2, 'the frozen coin stays');
  assert.deepEqual(built.change, []);
  assert.throws(() => buildPayment({ utxos, recipients: [{ address: BEN }, { address: CAROL }], sendAll: true, changeAddress: base(50), params: PARAMS, networkId: 0 }), { code: 'INVALID' });
  assert.throws(() => buildPayment({ utxos: [frozen], recipients: [{ address: BEN }], sendAll: true, changeAddress: base(50), params: PARAMS, networkId: 0, frozen: [refOf(frozen)] }), { code: 'INSUFFICIENT_FUNDS' });
});

test('coins: out of one cluster when one can pay; by hand exactly as chosen; a private coin\'s change goes where the caller says', () => {
  const ordinary = [coin(base(1), 3_000_000), coin(base(2), 3_000_000)];
  const hidden = coin(single(9), 20_000_000);
  const utxos = [...ordinary, hidden];
  const changeAddress = (coins) => (coins.every((u) => u.address === hidden.address) ? single(77) : base(50));
  const a = buildPayment({ utxos, recipients: [{ address: BEN, lovelace: 4_000_000n }], changeAddress, params: PARAMS, networkId: 0 });
  audit(a);
  assert.deepEqual(a.inputs, [refOf(hidden)], 'one private coin pays it alone');
  assert.deepEqual(a.change.map((c) => c.address), [single(77)], 'and its change does not go to an address that names the account');
  assert.deepEqual(a.links, []);
  const b = buildPayment({ utxos, recipients: [{ address: BEN, lovelace: 4_000_000n }], changeAddress, params: PARAMS, networkId: 0, coins: ordinary.map(refOf) });
  audit(b);
  assert.deepEqual(b.inputs.sort(), ordinary.map(refOf).sort());
  assert.deepEqual(b.change.map((c) => c.address), [base(50)]);
  // More than any one cluster holds: merged, and the note says so.
  const c = buildPayment({ utxos, recipients: [{ address: BEN, lovelace: 24_000_000n }], changeAddress, params: PARAMS, networkId: 0 });
  audit(c);
  assert.equal(c.merged, true);
  assert.match(c.links[0].text, /belong to one wallet/);
  assert.throws(() => buildPayment({ utxos, recipients: [{ address: BEN, lovelace: 4_000_000n }], changeAddress, params: PARAMS, networkId: 0, coins: [refOf(ordinary[0])] }), { code: 'INSUFFICIENT_FUNDS', message: 'The coins you chose do not cover that and its fee.' });
});

test('what is refused, and in which words', () => {
  const utxos = [coin(base(1), 10_000_000)];
  const send = (recipients, extra = {}) => buildPayment({ utxos, recipients, changeAddress: base(50), params: PARAMS, networkId: 0, ...extra });
  assert.throws(() => send([]), { code: 'INVALID', message: 'Say who to pay.' });
  assert.throws(() => send([{ address: 'nonsense', lovelace: 1n }]), { code: 'INVALID', message: 'That is not a Cardano address.' });
  assert.throws(() => send([{ address: rewardAddress(0, STAKE), lovelace: 1n }]), { code: 'INVALID', message: 'That is a stake address. Pay to a payment address (addr…).' });
  assert.throws(() => send([{ address: enterpriseAddress(1, pay(1)), lovelace: 1_000_000n }]), { code: 'INVALID', message: 'That address is for another network.' });
  assert.throws(() => send([{ address: BEN }]), { code: 'INVALID', message: 'Recipient 1: say how much.' });
  assert.throws(() => send([{ address: BEN, lovelace: '-5' }]), { code: 'INVALID' });
  assert.throws(() => send([{ address: BEN, lovelace: '1.5' }]), { code: 'INVALID' });
  assert.throws(() => send([{ address: BEN, assets: [{ unit: 'zz', quantity: 1 }] }]), { code: 'INVALID' });
  assert.throws(() => send([{ address: BEN, lovelace: 50_000_000n }]), { code: 'INSUFFICIENT_FUNDS' });
  assert.throws(() => send([{ address: BEN, assets: [{ unit: DRIP, quantity: 1 }] }]), { code: 'INSUFFICIENT_FUNDS' }, 'a token it does not hold');
  assert.throws(() => send(Array.from({ length: MAX_RECIPIENTS + 1 }, () => ({ address: BEN, lovelace: 1_000_000n }))), { code: 'INVALID' });
  assert.throws(() => send([{ address: BEN, lovelace: 1_000_000n }], { params: { minFeeA: 'x' } }), { code: 'NETWORK' });
  assert.equal(checkPayAddress(`  ${BEN}  `, 0), BEN);
});

const POOL = poolIdOf('77'.repeat(28));
const ACCOUNT = { stakeKeyHashHex: STAKE, stakeAddress: rewardAddress(0, STAKE), registered: false, rewards: 0n, poolId: null, drep: null, deposit: 0n };
const stake = (action, account, extra = {}) => buildStaking({ utxos: [coin(base(1), 10_000_000)], changeAddress: base(50), params: PARAMS, account: { ...ACCOUNT, ...account }, action, ...extra });

test('staking: start (the deposit leaves), change pool, collect, stop (the deposit and the rewards come back)', () => {
  const start = stake('delegate', {}, { poolId: POOL });
  let tx = audit(start, { deposit: 2_000_000n });
  assert.deepEqual(tx.certificates.map((c) => c.type), ['stakeRegistration', 'stakeDelegation']);
  assert.deepEqual(tx.requiredSigners.slice().sort(), [pay(1), STAKE].sort(), 'the stake key signs too');
  assert.equal(start.deposit, '2000000');

  const move = stake('delegate', { registered: true, poolId: poolIdOf('66'.repeat(28)) }, { poolId: POOL });
  tx = audit(move);
  assert.deepEqual(tx.certificates.map((c) => [c.type, c.poolKeyHash]), [['stakeDelegation', '77'.repeat(28)]]);
  assert.throws(() => stake('delegate', { registered: true, poolId: POOL }, { poolId: POOL }), { code: 'INVALID', message: 'This account already stakes with that pool.' });
  assert.throws(() => stake('delegate', {}, { poolId: 'pool1nonsense' }), { code: 'INVALID', message: 'That is not a pool id.' });

  const collect = stake('withdraw', { registered: true, rewards: 3_300_000n, drep: 'drep_always_abstain' });
  tx = audit(collect, { withdrawn: 3_300_000n });
  assert.deepEqual(tx.withdrawals, [{ rewardAddress: ACCOUNT.stakeAddress, amount: 3_300_000n }]);
  assert.equal(collect.governance, null);
  // An account that has not said how its vote is cast: the withdrawal also sets it to abstain, and says so.
  const first = stake('withdraw', { registered: true, rewards: 3_300_000n });
  tx = audit(first, { withdrawn: 3_300_000n });
  assert.deepEqual(tx.certificates.map((c) => [c.type, c.drep.kind]), [['voteDelegation', 'abstain']]);
  assert.equal(first.governance, 'abstain');
  assert.throws(() => stake('withdraw', { registered: true }), { code: 'INVALID', message: 'There are no rewards to collect.' });

  const stop = stake('stop', { registered: true, rewards: 1_000_000n, drep: 'x', deposit: 2_000_000n });
  tx = audit(stop, { refund: 2_000_000n, withdrawn: 1_000_000n });
  assert.deepEqual(tx.certificates.map((c) => [c.type, c.refund]), [['stakeDeregistration', 2_000_000n]]);
  assert.throws(() => stake('stop', {}), { code: 'INVALID', message: 'This account is not staking.' });
  assert.throws(() => stake('dance', {}), { code: 'INVALID' });
});

test('the vote: to a representative, to abstain, to no confidence — and a DRep id is read in each form it is written', () => {
  const key = 'd1'.repeat(28);
  const forms = {
    hex: key,
    cip105: encodeBech32('drep', fromHex(key)),
    cip129: encodeBech32('drep', fromHex(`22${key}`)),
    script129: encodeBech32('drep', fromHex(`23${key}`)),
    script: encodeBech32('drep_script', fromHex(key)),
  };
  assert.deepEqual(drepOf(forms.hex), { kind: 'key', hash: key });
  assert.deepEqual(drepOf(forms.cip105), { kind: 'key', hash: key });
  assert.deepEqual(drepOf(forms.cip129), { kind: 'key', hash: key });
  assert.deepEqual(drepOf(forms.script129), { kind: 'script', hash: key });
  assert.deepEqual(drepOf(forms.script), { kind: 'script', hash: key });
  assert.deepEqual(drepOf('abstain'), { kind: 'abstain' });
  assert.deepEqual(drepOf({ kind: 'noConfidence' }), { kind: 'noConfidence' });
  for (const bad of ['', 'drep1nonsense', POOL, encodeBech32('drep', fromHex(`24${key}`)), null]) assert.throws(() => drepOf(bad), { code: 'INVALID', message: 'That is not a representative (DRep) id.' });

  const voted = stake('vote', { registered: true }, { drep: forms.cip129 });
  const tx = audit(voted);
  assert.deepEqual(tx.certificates, [{ type: 'voteDelegation', credential: { kind: 'key', hash: STAKE }, drep: { kind: 'key', hash: key } }]);
  assert.equal(voted.governance, key);
  const fresh = stake('vote', {}, { drep: 'noConfidence' });
  assert.deepEqual(audit(fresh, { deposit: 2_000_000n }).certificates.map((c) => c.type), ['stakeRegistration', 'voteDelegation'], 'an account that was never registered is registered with it');
});

test('tidy up: small plain coins into one; coins with tokens, big coins and frozen coins are left; what it shows is said', () => {
  const frozen = coin(base(8), 1_500_000);
  const utxos = [coin(base(1), 1_200_000), coin(base(2), 1_400_000), coin(single(3), 2_000_000), coin(base(4), 80_000_000), coin(base(5), 2_000_000, { [DRIP]: 4n }), frozen];
  const built = buildSweep({ utxos, toAddress: base(50), params: PARAMS, frozen: [refOf(frozen)] });
  const tx = audit(built);
  assert.equal(built.inputs.length, 3);
  assert.deepEqual(tx.outputs.map((o) => o.address), [base(50)]);
  assert.equal(built.merged, true, 'a private coin was merged with the account\'s');
  assert.match(built.links[0].text, /belong to one wallet/);
  const sameCluster = buildSweep({ utxos: utxos.slice(0, 2), toAddress: base(50), params: PARAMS });
  assert.deepEqual(sameCluster.links, []);
  const byHand = buildSweep({ utxos, toAddress: (chosen) => (chosen.length === 2 ? base(51) : base(50)), params: PARAMS, coins: [refOf(utxos[0]), refOf(utxos[3])] });
  assert.deepEqual(audit(byHand).outputs.map((o) => o.address), [base(51)]);
  assert.throws(() => buildSweep({ utxos: [utxos[0]], toAddress: base(50), params: PARAMS }), { code: 'INVALID', message: 'There is nothing to tidy up: it takes at least two coins.' });
  assert.throws(() => buildSweep({ utxos, toAddress: base(50), params: PARAMS, coins: [refOf(utxos[0]), refOf(frozen)], frozen: [refOf(frozen)] }), { code: 'INVALID', message: 'One of those coins is frozen. Unfreeze it first.' });
  assert.throws(() => buildSweep({ utxos, toAddress: base(50), params: PARAMS, coins: [refOf(utxos[0]), 'ff'.repeat(32) + '#0'] }), { code: 'INVALID' });
});
