// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Staking as transactions, the way a real network needs it: cardafin builds
// the transaction unsigned (certificates, a withdrawal), the wallet signs it
// with the stake key and the keys of the coins that pay the fee, and the
// test network checks it as a node would and applies it. Each built
// transaction is taken apart here: its certificates, the deposit or refund,
// who must sign, and the fee.

import assert from 'node:assert/strict';
import test from 'node:test';

import { seededTestnet, testWalletAccount } from '../../src/adapters/testnet/scenario.ts';
import { TEST_WALLETS as PUBLIC_WALLETS } from '../../src/adapters/testnet/test-wallets.ts';
import { SqliteDatabase } from '../../src/adapters/sqlite/database.ts';
import { hexToBytes } from '../../src/core/assets.ts';
import { minFeeForBytes } from '../../src/core/fees.ts';
import { ok } from '../../src/core/result.ts';
import { decodeTx, encodeTx, paymentKeyHashOf, poolKeyHashOf, stakeCredentialOf } from '../../src/core/tx.ts';
import { migrate } from '../../src/services/migrations.ts';
import { ACCOUNTS_MIGRATIONS } from '../../src/capabilities/accounts/migrations.ts';
import { PaymentsService } from '../../src/capabilities/accounts/payments.ts';
import { SqlPaymentStore } from '../../src/capabilities/accounts/payments-store.ts';
import { AccountsService } from '../../src/capabilities/accounts/service.ts';
import { SqlWalletStore } from '../../src/capabilities/accounts/store.ts';
// The keys: the Cardafin Web Wallet's own key code (extension/), which signs certificates and withdrawals.
import { identifySecret, walletFrom, withKeys } from '../../extension/lib/wallets.js';
import { ROLE, accountView } from '../../extension/lib/xpub.js';
import { TEST_WALLETS as SECRET_WALLETS } from '../../extension/vendor/keys/test-wallets.js';
import { encodeWitnessSet } from '../../src/core/tx.ts';
import { bytesToHex } from '../../src/core/assets.ts';

const DEPOSIT = 2_000_000n;
const stake = (w, a = 0) => testWalletAccount(w, a).rewardAddress;
const keyOf = (w, a) => PUBLIC_WALLETS.find((x) => x.id === w).accounts[a].accountPublicKeyHex;

/** One profile per test wallet, each with its first account connected (key shared). `noKey`: linked by stake address alone, like Lace. */
async function setup({ noKey = [] } = {}) {
  const db = new SqliteDatabase(':memory:');
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const ids = PUBLIC_WALLETS.map((w) => w.id);
  const accounts = new Map(ids.map((w) => [`acct_${w}`, { accountId: `acct_${w}`, createdAt: 0, credentials: [{ ref: { kind: 'email', email: `${w}@example.com` }, linkedAt: 0 }, { ref: { kind: 'wallet', rewardAddress: stake(w) }, linkedAt: 1, label: 'Cardafin Web Wallet' }] }]));
  const links = {
    get: async (id) => accounts.get(id),
    findByCredential: async (ref) => [...accounts.values()].find((a) => a.credentials.some((c) => JSON.stringify(c.ref) === JSON.stringify(ref))),
    create: async () => ok(null), link: async () => ok(null), unlink: async () => ok(null), touch: async () => {},
  };
  const clock = { now: () => Date.now() };
  const store = new SqlPaymentStore(db);
  // No `delegator`: as on a real network, where nothing but a signed transaction changes a delegation.
  const chain = { accounts: net, stake: net, assets: net, submitter: net };
  const acc = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: 'Preview', clock, payments: store });
  const pay = new PaymentsService({ payments: store, accounts: acc, links, chain, network: 'Preview', clock });
  const session = (w) => ({ id: `s-${w}`, accountId: `acct_${w}`, client: 'web', credential: { kind: 'email', email: 'x' }, issuedAt: 0, expiresAt: 1e15 });
  for (const w of ids) {
    const r = await acc.connect(session(w), { rewardAddress: stake(w), accounts: noKey.includes(w) ? [] : [{ index: 0, publicKeyHex: keyOf(w, 0) }], walletName: w });
    assert.ok(r.ok, r.ok ? '' : r.error.message);
  }
  /** Sign as the wallet does: one witness for every key the body names that this wallet holds (account 0). */
  const sign = async (w, txHex) => {
    const tx = decodeTx(hexToBytes(txHex));
    assert.ok(tx.ok);
    const { record, payload } = await walletFrom(await identifySecret(SECRET_WALLETS.find((t) => t.id === w).mnemonic), { name: w });
    const view = accountView(record.accounts[0].xpubHex);
    const where = [];
    for (const hash of tx.value.body.requiredSigners) {
      const at = hash === record.accounts[0].stakeKeyHashHex ? { role: ROLE.stake, index: 0 } : await view.locate(hash);
      assert.ok(at, `the wallet holds the key ${hash}`);
      where.push({ account: 0, ...at });
    }
    const witnesses = await withKeys(record, payload, (keys) => keys.witness(hexToBytes(tx.value.hash), where));
    return bytesToHex(encodeWitnessSet(witnesses.map(([vkey, signature]) => ({ vkey: bytesToHex(vkey), signature: bytesToHex(signature) }))));
  };
  /** Which test wallets are in which staking state, read from the network itself. */
  const states = new Map();
  for (const w of ids) states.set(w, { ...(await net.getStakeAccount(stake(w))), coins: (await acc.spendable(`acct_${w}`, stake(w))).value?.utxos.length ?? 0 });
  const find = (pick, what) => {
    const hit = [...states].find(([, s]) => s.coins > 0 && pick(s));
    assert.ok(hit, `the seeded network has ${what}`);
    return hit[0];
  };
  return { net, store, pay, acc, session, sign, find, pools: await net.listPools(), epoch: await net.currentEpoch() };
}

/** Take a quote's transaction apart and check what every staking transaction must satisfy. Returns the decoded body. */
async function checked(world, who, quote) {
  const tx = decodeTx(hexToBytes(quote.txHex));
  assert.ok(tx.ok, tx.ok ? '' : tx.error.message);
  const body = tx.value.body;
  const stakeKey = stakeCredentialOf(stake(who)).hash;
  assert.ok(body.requiredSigners.includes(stakeKey), 'the stake key must sign');
  // The coins that pay: each one's payment key must sign too, and nothing else.
  const spendable = (await world.acc.spendable(`acct_${who}`, stake(who))).value.utxos;
  const spent = body.inputs.map((i) => spendable.find((u) => u.txHash === i.txHash && u.outputIndex === i.outputIndex));
  assert.ok(spent.every(Boolean) && spent.length > 0, 'it is paid for with coins of the same account');
  const expected = [...new Set([stakeKey, ...spent.map((u) => paymentKeyHashOf(u.address))])].sort();
  assert.deepEqual([...body.requiredSigners].sort(), expected, 'required signers: the stake key and the keys of the coins spent');
  // The fee: the ledger's minimum for the signed transaction, one witness per signer.
  const witnesses = expected.map(() => ({ vkey: '00'.repeat(32), signature: '00'.repeat(64) }));
  assert.equal(body.fee, minFeeForBytes(encodeTx(tx.value.bodyBytes, witnesses).length), 'the fee is the minimum for its size, to the lovelace');
  assert.equal(String(body.fee), quote.summary.fee);
  // Value: coins in + rewards + refund = change out + fee + deposit.
  const ins = spent.reduce((n, u) => n + (u.assets.lovelace ?? 0n), 0n);
  const outs = body.outputs.reduce((n, o) => n + (o.assets.lovelace ?? 0n), 0n);
  assert.equal(ins + BigInt(quote.summary.withdrawn) + BigInt(quote.summary.refund), outs + body.fee + BigInt(quote.summary.deposit), 'value is conserved');
  for (const o of body.outputs) assert.ok(spendable.length && world.acc.belongsTo(stake(who), o.address), 'the change goes back to the same account');
  return body;
}

async function send(world, who, quote) {
  const done = await world.pay.submit(world.session(who), { id: quote.id, witnessSetHex: await world.sign(who, quote.txHex) });
  assert.ok(done.ok, done.ok ? '' : `${done.error.message} ${JSON.stringify(done.error.details ?? {})}`);
  return done.value.txHash;
}

test('choosing a pool for an account that never staked: registration with its deposit, delegation, and abstaining, in one transaction', async () => {
  const w = await setup();
  const who = w.find((s) => !s.registered, 'a funded account that is not registered');
  const pool = w.pools.find((p) => p.retiringEpoch === null);
  const q = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'delegate', poolId: pool.poolId });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.deepEqual([q.value.summary.action, q.value.summary.registers, q.value.summary.deposit, q.value.summary.refund, q.value.summary.withdrawn, q.value.summary.abstains, q.value.summary.poolId], ['delegate', true, '2000000', '0', '0', true, pool.poolId]);
  const body = await checked(w, who, q.value);
  const credential = stakeCredentialOf(stake(who));
  assert.deepEqual(body.certificates, [
    { type: 'stakeRegistration', credential, deposit: DEPOSIT },
    { type: 'stakeDelegation', credential, poolKeyHash: poolKeyHashOf(pool.poolId) },
    { type: 'voteDelegation', credential, drep: { kind: 'abstain' } },
  ], 'register first, then delegate; the deposit is stated (Conway reg_cert)');
  assert.equal(body.withdrawals ?? undefined, undefined);

  await send(w, who, q.value);
  const after = await w.net.getStakeAccount(stake(who));
  assert.deepEqual([after.registered, after.poolId, after.drepId], [true, pool.poolId, 'abstain']);

  // It does not show among payments sent: nobody was paid.
  assert.deepEqual((await w.pay.activity(w.session(who))).items, []);

  // The same pool again is refused; another pool is one certificate, no deposit.
  const same = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'delegate', poolId: pool.poolId });
  assert.equal(same.ok ? '' : same.error.details?.reason, 'same-pool');
  const other = w.pools.find((p) => p.retiringEpoch === null && p.poolId !== pool.poolId);
  const change = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'delegate', poolId: other.poolId });
  assert.ok(change.ok, change.ok ? '' : change.error.message);
  assert.deepEqual([change.value.summary.registers, change.value.summary.deposit, change.value.summary.abstains], [false, '0', false]);
  const changed = await checked(w, who, change.value);
  assert.deepEqual(changed.certificates, [{ type: 'stakeDelegation', credential, poolKeyHash: poolKeyHashOf(other.poolId) }], 'a change of pool: delegation only, and the voting choice is left alone');
  await send(w, who, change.value);
  assert.equal((await w.net.getStakeAccount(stake(who))).poolId, other.poolId);
});

test('taking rewards: the whole balance, into the account; an account that never said who votes for it abstains first', async () => {
  const w = await setup();
  const who = w.find((s) => s.registered && s.rewardsLovelace > 0n, 'a staked account with rewards');
  const before = await w.net.getStakeAccount(stake(who));
  assert.equal(before.drepId, null, 'seeded accounts have chosen nobody to vote for them');
  const q = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'withdraw' });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.deepEqual([q.value.summary.withdrawn, q.value.summary.deposit, q.value.summary.refund, q.value.summary.abstains], [String(before.rewardsLovelace), '0', '0', true]);
  const body = await checked(w, who, q.value);
  const credential = stakeCredentialOf(stake(who));
  assert.deepEqual(body.withdrawals, [{ rewardAddress: stake(who), amount: before.rewardsLovelace }]);
  assert.deepEqual(body.certificates, [{ type: 'voteDelegation', credential, drep: { kind: 'abstain' } }]);
  await send(w, who, q.value);
  const after = await w.net.getStakeAccount(stake(who));
  assert.deepEqual([after.rewardsLovelace, after.poolId, after.drepId], [0n, before.poolId, 'abstain'], 'the rewards are in the account; the pool is as it was');

  // Nothing left to take.
  const none = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'withdraw' });
  assert.equal(none.ok ? '' : none.error.details?.reason, 'no-rewards');
});

test('stopping: the deposit comes back, and rewards still there come out in the same transaction', async () => {
  const w = await setup();
  const who = w.find((s) => s.registered && s.rewardsLovelace > 0n, 'a staked account with rewards');
  const before = await w.net.getStakeAccount(stake(who));
  const q = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'stop' });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.deepEqual([q.value.summary.refund, q.value.summary.withdrawn, q.value.summary.deposit], ['2000000', String(before.rewardsLovelace), '0']);
  const body = await checked(w, who, q.value);
  const credential = stakeCredentialOf(stake(who));
  assert.deepEqual(body.certificates, [
    { type: 'voteDelegation', credential, drep: { kind: 'abstain' } },
    { type: 'stakeDeregistration', credential, refund: DEPOSIT },
  ]);
  assert.deepEqual(body.withdrawals, [{ rewardAddress: stake(who), amount: before.rewardsLovelace }]);
  await send(w, who, q.value);
  const after = await w.net.getStakeAccount(stake(who));
  assert.deepEqual([after.registered, after.poolId, after.rewardsLovelace], [false, null, 0n]);

  // Not staked any more: stopping again is refused, and so is taking rewards.
  assert.equal((await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'stop' })).error?.details?.reason, 'not-staked');
  assert.equal((await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'withdraw' })).error?.details?.reason, 'no-rewards');
});

test('stopping with no rewards left: the deregistration alone', async () => {
  const w = await setup();
  const who = w.find((s) => s.registered && s.rewardsLovelace > 0n, 'a staked account with rewards');
  const take = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'withdraw' });
  await send(w, who, take.value);
  const q = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'stop' });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  const body = await checked(w, who, q.value);
  assert.deepEqual(body.certificates, [{ type: 'stakeDeregistration', credential: stakeCredentialOf(stake(who)), refund: DEPOSIT }]);
  assert.equal(body.withdrawals ?? undefined, undefined);
  await send(w, who, q.value);
  assert.equal((await w.net.getStakeAccount(stake(who))).registered, false);
});

test('what is refused before anything is built: an unknown or closed pool, an account that is not yours, an account with nothing to pay the fee', async () => {
  const w = await setup();
  const who = w.find((s) => !s.registered, 'a funded account that is not registered');
  const unknown = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'delegate', poolId: 'pool1' + 'q'.repeat(51) });
  assert.equal(unknown.ok, false);
  const retired = w.pools.find((p) => p.retiringEpoch !== null && p.retiringEpoch <= w.epoch);
  if (retired) assert.equal((await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'delegate', poolId: retired.poolId })).error?.details?.reason, 'pool-retired');
  const notMine = await w.pay.stake(w.session(who), { rewardAddress: stake(who === 'alice' ? 'bob' : 'alice'), action: 'withdraw' });
  assert.equal(notMine.ok, false);
  assert.match(notMine.error.message, /not on your profile/);
  // Dave: brand new, nothing on chain.
  const empty = await w.pay.stake(w.session('dave'), { rewardAddress: stake('dave'), action: 'delegate', poolId: w.pools.find((p) => p.retiringEpoch === null).poolId });
  assert.equal(empty.ok ? '' : empty.error.code, 'INSUFFICIENT_FUNDS');
  assert.equal(empty.error.details?.reason, 'nothing-to-pay-with');
});

test('a wallet cardafin has no key for (known by its stake address, like Lace): the same transactions, change to the address its wallet gives', async () => {
  const probe = await setup();
  const who = probe.find((s) => s.registered && s.rewardsLovelace > 0n, 'a staked account with rewards');
  const w = await setup({ noKey: [who] });
  const mine = (await w.acc.spendable(`acct_${who}`, stake(who))).value;
  assert.ok(mine.utxos.length > 0, 'its coins are found through the stake key');
  const changeAddress = testWalletAccount(who, 0).address('base', 'internal', 0).address;
  const q = await w.pay.stake(w.session(who), { rewardAddress: stake(who), action: 'withdraw', changeAddress });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  const body = await checked(w, who, q.value);
  assert.ok(body.outputs.every((o) => o.address === changeAddress));
  await send(w, who, q.value);
  assert.equal((await w.net.getStakeAccount(stake(who))).rewardsLovelace, 0n);
});
