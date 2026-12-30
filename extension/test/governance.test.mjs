// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Governance (CIP-95): the account's representative (DRep) key, what a vote
// or a representative's certificate says in the window, the key that signs
// it — and several transactions signed with one yes (CIP-103).

import assert from 'node:assert/strict';
import test from 'node:test';

import { analyseTx } from '../lib/cip30.js';
import { GOVERNANCE_CERTS, readGovernance } from '../lib/governance.js';
import { UNREAD } from '../lib/explain.js';
import { verifyEd25519 } from '../lib/verify.js';
import { ROLE, accountView } from '../lib/xpub.js';
import { decodeWitnessSet, keyHashOf, poolIdOf } from '../vendor/core/tx.js';
import { addressBytes } from '../vendor/keys/cip30.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { fakeProvider, harness } from './harness.mjs';
import { STRANGER, rawTx, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const VIEW = accountView(ACCOUNTS[0].accountPublicKeyHex);
const DREP = await VIEW.drepHash();
const STAKE = A0.rewardHex.slice(2);
const b = fromHex;
const COIN = { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 600_000_000n } };
const ACTION = 'ac'.repeat(32);
const input = [b(COIN.txHash), 0];
const back = (lovelace) => [addressBytes(A0.change0), lovelace];

/** A transaction body from raw entries, spending COIN, on this network. */
const gov = (entries, change = 599_000_000) => rawTx([[0, [input]], [1, [back(change)]], [2, 200000], ...entries]);

async function wallet({ registered = false } = {}) {
  const provider = fakeProvider({ addresses: [A0.first], utxos: [COIN], lookup: [], chain: true, account: { registered } });
  const h = await harness({ provider });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  await h.approve('enable');
  return Object.assign(h, { walletId });
}

test('reading the governance parts: votes, a representative\'s certificates, the combined delegations — and anything else is "not all read"', () => {
  const vote = gov([[19, new Map([[[2, b(DREP)], new Map([[[b(ACTION), 3], [1, ['https://example.org/why.json', b('ee'.repeat(32))]]]])]])]]);
  assert.deepEqual(readGovernance(vote.hex), {
    complete: true,
    proposals: 0,
    certs: [],
    votes: [{ voter: { role: 'drep', kind: 'key', hash: DREP }, action: { txHash: ACTION, index: 3 }, vote: 'yes', anchorUrl: 'https://example.org/why.json' }],
  });
  const certs = gov([[4, [
    [16, [0, b(DREP)], 500_000_000, null],
    [18, [0, b(DREP)], ['https://example.org/me.json', b('ee'.repeat(32))]],
    [17, [0, b(DREP)], 500_000_000],
    [10, [0, b(STAKE)], b('77'.repeat(28)), [2]],
    [11, [0, b(STAKE)], b('77'.repeat(28)), 2_000_000],
    [12, [0, b(STAKE)], [0, b('d1'.repeat(28))], 2_000_000],
    [13, [0, b(STAKE)], b('77'.repeat(28)), [3], 2_000_000],
    [2, [0, b(STAKE)], b('77'.repeat(28))],
  ]]]);
  const read = readGovernance(certs.hex);
  assert.equal(read.complete, true);
  assert.deepEqual(read.certs.map((c) => [c.at, c.code, c.type]), [[0, 16, 'drepRegistration'], [1, 18, 'drepUpdate'], [2, 17, 'drepRetirement'], [3, 10, 'stakeVoteDelegation'], [4, 11, 'stakeRegistrationDelegation'], [5, 12, 'voteRegistrationDelegation'], [6, 13, 'stakeVoteRegistrationDelegation']]);
  assert.deepEqual(read.certs[0], { at: 0, code: 16, type: 'drepRegistration', credential: { kind: 'key', hash: DREP }, deposit: '500000000', anchorUrl: null });
  assert.deepEqual(read.certs[5].drep, { kind: 'key', hash: 'd1'.repeat(28) });
  assert.deepEqual(GOVERNANCE_CERTS, [10, 11, 12, 13, 16, 17, 18]);

  // Not all read: a proposal; a vote that is none of no / yes / abstain; a voter of no known kind; a certificate with a part too many.
  for (const [why, entries] of [
    ['a proposal', [[20, [[1_000_000, b(A0.rewardHex), [6], ['https://x.example', b('ee'.repeat(32))]]]]]],
    ['an unknown vote', [[19, new Map([[[2, b(DREP)], new Map([[[b(ACTION), 0], [7, null]]])]])]]],
    ['an unknown voter', [[19, new Map([[[9, b(DREP)], new Map([[[b(ACTION), 0], [1, null]]])]])]]],
    ['a short action id', [[19, new Map([[[2, b(DREP)], new Map([[[b('ac'.repeat(31)), 0], [1, null]]])]])]]],
    ['votes that are not a map', [[19, [1, 2, 3]]]],
    ['a malformed certificate', [[4, [[16, [0, b(DREP)], 500_000_000, null, 'extra']]]]],
    ['a malformed anchor', [[4, [[18, [0, b(DREP)], ['https://x.example', b('ee')]]]]]],
  ]) assert.equal(readGovernance(gov(entries).hex).complete, false, why);
  for (const garbage of ['', 'zz', '00', '84', 'ff'.repeat(40), '8301a0f6']) assert.equal(readGovernance(garbage).complete, false, garbage);
  assert.deepEqual(readGovernance(tx({ outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }] }).hex), { complete: true, proposals: 0, votes: [], certs: [] }, 'no governance in it: nothing to read, nothing missed');
});

test('which keys a governance transaction needs: the DRep key of its certificates and of its votes', () => {
  const vote = gov([[19, new Map([[[2, b(DREP)], new Map([[[b(ACTION), 0], [0, null]]])], [[3, b('5c'.repeat(28))], new Map([[[b(ACTION), 0], [0, null]]])]])]]);
  assert.deepEqual(analyseTx(vote.hex).drepHashes, [DREP], 'a script voter needs no key');
  const reg = gov([[4, [[16, [0, b(DREP)], 500_000_000, null], [16, [1, b('5c'.repeat(28))], 500_000_000, null]]]]);
  assert.deepEqual(analyseTx(reg.hex).drepHashes, [DREP]);
  assert.deepEqual(analyseTx(tx({}).hex).drepHashes, []);
});

test('CIP-95: the account\'s DRep key and its stake key, as public keys, to a connected site', async () => {
  const h = await wallet();
  const drepKey = await h.page('getPubDRepKey');
  assert.equal(drepKey, await VIEW.publicKeyAt(ROLE.drep, 0));
  assert.equal(keyHashOf(drepKey), DREP, 'm/1852\'/1815\'/0\'/3/0 (CIP-105)');
  const stakeKey = await VIEW.publicKeyAt(ROLE.stake, 0);
  assert.equal(keyHashOf(stakeKey), STAKE);
  assert.deepEqual(await h.page('getRegisteredPubStakeKeys'), []);
  assert.deepEqual(await h.page('getUnregisteredPubStakeKeys'), [stakeKey]);
  h.provider.account_.registered = true;
  assert.deepEqual(await h.page('getRegisteredPubStakeKeys'), [stakeKey]);
  assert.deepEqual(await h.page('getUnregisteredPubStakeKeys'), []);
  h.provider.down = true;
  await assert.rejects(h.page('getRegisteredPubStakeKeys'), { code: -2 }, 'it does not guess when the network cannot be asked');
  assert.deepEqual(await h.page('getExtensions'), [{ cip: 95 }, { cip: 103 }]);
  assert.equal(h.opened.length, 1, 'public keys of its own account: no second window');
});

test('a vote: the window says which way, on which action, as whom — and the DRep key signs it', async () => {
  const h = await wallet();
  const vote = gov([[19, new Map([[[2, b(DREP)], new Map([[[b(ACTION), 3], [1, null]]])]])]], 599_800_000);
  const a = await h.asking('signTx', vote.hex);
  const v = a.request.view;
  assert.equal(v.title, 'Vote yes on a governance action');
  assert.deepEqual(v.rows.find((r) => r.label === 'Vote').lines, [{ text: `Yes on the governance action ${ACTION.slice(0, 10)}…${ACTION.slice(-6)}#3, as your representative key.` }]);
  assert.deepEqual(v.warnings, []);
  assert.equal(v.risky, false);
  assert.equal(v.rows.find((r) => r.label === 'You pay').lines[0].text, '₳0.20', 'the fee, and nothing else');
  await h.ui('answer', { id: a.id, approve: true });
  const witnesses = decodeWitnessSet(fromHex(await a.answer)).value;
  assert.deepEqual(witnesses.map((w) => keyHashOf(w.vkey)).sort(), [DREP, A0.firstHex.slice(2, 58)].sort(), 'the coin\'s key and the DRep key');
  for (const w of witnesses) assert.equal(await verifyEd25519(fromHex(w.vkey), fromHex(vote.hash), fromHex(w.signature)), true);
});

test('a vote cast as somebody else, or parts not read, never gets the friendly title', async () => {
  const h = await wallet();
  const asOther = gov([[19, new Map([[[2, b('5c'.repeat(28))], new Map([[[b(ACTION), 0], [0, null]]])]])]], 599_800_000);
  const a = await h.asking('signTx', asOther.hex, true);
  assert.match(a.request.view.rows.find((r) => r.label === 'Vote').lines[0].text, /^No on the governance action .* as a representative \(DRep\) that is not this wallet's/);
  assert.deepEqual(a.request.view.warnings, ['It casts a vote as a voter that is not this wallet\'s.']);
  assert.equal(a.request.view.risky, true);
  await h.ui('answer', { id: a.id, approve: false });
  await a.answer.catch(() => {});

  const proposal = gov([[20, [[1_000_000, b(A0.rewardHex), [6], ['https://x.example', b('ee'.repeat(32))]]]]], 598_800_000);
  const p = await h.asking('signTx', proposal.hex);
  assert.equal(p.request.view.title, UNREAD);
  assert.deepEqual(p.request.view.warnings, ['It makes a governance proposal. This wallet does not show what it proposes.']);
  await h.ui('answer', { id: p.id, approve: false });
  await p.answer.catch(() => {});
});

test('becoming a representative, and stopping: the deposit is in "You pay", the certificate is in words, the DRep key signs', async () => {
  const h = await wallet();
  const reg = gov([[4, [[16, [0, b(DREP)], 500_000_000, ['https://example.org/me.json', b('ee'.repeat(32))]]]]], 99_800_000);
  const a = await h.asking('signTx', reg.hex);
  const v = a.request.view;
  assert.equal(v.title, 'Register as a representative (DRep)');
  assert.equal(v.rows.find((r) => r.label === 'You pay').lines[0].text, '₳500.20');
  assert.deepEqual(v.rows.find((r) => r.label === 'Representative').lines, [{ text: 'Registers your account as a representative (DRep), with a deposit of ₳500.00 that comes back when it stops. It points to https://example.org/me.json.' }]);
  assert.deepEqual(v.warnings, []);
  await h.ui('answer', { id: a.id, approve: true });
  assert.ok(decodeWitnessSet(fromHex(await a.answer)).value.some((w) => keyHashOf(w.vkey) === DREP));

  const stop = gov([[4, [[17, [0, b(DREP)], 500_000_000]]]], 1_099_800_000);
  const s = await h.asking('signTx', stop.hex);
  assert.equal(s.request.view.title, 'Stop being a representative (DRep)');
  assert.match(s.request.view.rows.find((r) => r.label === 'Representative').lines[0].text, /returns the deposit of ₳500\.00\.$/);
  await h.ui('answer', { id: s.id, approve: false });
  await s.answer.catch(() => {});

  // The combined certificate: staking and the vote in one, each said.
  const both = gov([[4, [[13, [0, b(STAKE)], b('77'.repeat(28)), [2], 2_000_000]]]], 597_800_000);
  const c = await h.asking('signTx', both.hex);
  const pool = poolIdOf('77'.repeat(28));
  assert.equal(c.request.view.title, `Stake with the pool ${pool.slice(0, 12)}…${pool.slice(-6)}`);
  assert.match(c.request.view.rows.find((r) => r.label === 'Staking').lines[0].text, /^Registers your account for staking, with a deposit of ₳2\.00 that comes back when it stops, and stakes it with the pool .*\. Sets the vote of your account to abstain\.$/);
  await h.ui('answer', { id: c.id, approve: false });
  await c.answer.catch(() => {});
});

const SECOND = { txHash: '22'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 9_000_000n } };
const payFrom = (coin, lovelace) => tx({ inputs: [{ txHash: coin.txHash, outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace } }, { address: A0.change0, assets: { lovelace: coin.assets.lovelace - lovelace - 170000n } }] });

test('CIP-103: several transactions, one window that shows every one of them, one yes — or none', async () => {
  const h = await wallet();
  h.provider.utxoList.push(SECOND);
  const one = payFrom(COIN, 2_000_000n);
  const two = payFrom(SECOND, 3_000_000n);
  const a = await h.asking('signTxs', [{ cbor: one.hex }, { cbor: two.hex, partialSign: true }]);
  const v = a.request.view;
  assert.equal(a.request.kind, 'signTxs');
  assert.equal(v.title, 'Sign 2 transactions');
  assert.equal(v.action, 'Sign all 2');
  assert.deepEqual(v.items.map((i) => i.title), ['Pay ₳2.00', 'Pay ₳3.00']);
  assert.equal(v.rows.find((r) => r.label === 'You pay in all').lines[0].text, '₳5.34');
  assert.ok(v.items.every((i) => i.rows.some((r) => r.label === 'To someone else')));
  await h.ui('answer', { id: a.id, approve: true });
  const sets = await a.answer;
  assert.equal(sets.length, 2);
  for (const [i, t] of [one, two].entries()) {
    const [w] = decodeWitnessSet(fromHex(sets[i])).value;
    assert.equal(await verifyEd25519(fromHex(w.vkey), fromHex(t.hash), fromHex(w.signature)), true, `transaction ${i + 1}`);
  }
  assert.equal(h.opened.length, 2, 'one window for both');
  assert.equal((await h.ui('state')).activity[0].detail, '2 transactions');
});

test('CIP-103: one that could not be signed alone stops them all, before any window, and says which', async () => {
  const h = await wallet();
  const good = payFrom(COIN, 2_000_000n);
  const foreign = tx({ inputs: [{ txHash: '99'.repeat(32), outputIndex: 0 }], outputs: [{ address: STRANGER, assets: { lovelace: 1_000_000n } }] });
  await assert.rejects(h.page('signTxs', [{ cbor: good.hex }, { cbor: foreign.hex }]), { code: 1, info: /^transaction 2 of 2: / });
  await assert.rejects(h.page('signTxs', []), { code: -1 });
  await assert.rejects(h.page('signTxs', 'not a list'), { code: -1 });
  await assert.rejects(h.page('signTxs', Array.from({ length: 21 }, () => ({ cbor: good.hex }))), { code: -1, info: /at most 20/ });
  await assert.rejects(h.page('signTxs', [{ cbor: 'zz' }]), { code: -1 });
  assert.equal(h.opened.length, 1);
  // Declined: none is signed.
  const a = await h.asking('signTxs', [{ cbor: good.hex }]);
  await h.ui('answer', { id: a.id, approve: false });
  await assert.rejects(a.answer, { code: 2 });
  // An unreadable one among them takes the friendly title from the whole window.
  const odd = rawTx([[0, [input]], [1, [back(599_000_000)]], [2, 200000], [99, 1]]);
  const b2 = await h.asking('signTxs', [{ cbor: good.hex }, { cbor: odd.hex }]);
  assert.equal(b2.request.view.title, UNREAD);
  assert.equal(b2.request.view.risky, true);
  await h.ui('answer', { id: b2.id, approve: false });
  await b2.answer.catch(() => {});
});

test('CIP-103 and a site\'s daily limit: what leaves in all of them is counted together', async () => {
  const h = await wallet();
  h.provider.utxoList.push(SECOND);
  await h.ui('setSiteAccess', { origin: 'https://dapp.example', dailyAda: 4 });
  const a = await h.asking('signTxs', [{ cbor: payFrom(COIN, 2_000_000n).hex }, { cbor: payFrom(SECOND, 3_000_000n).hex }]);
  assert.match(a.request.view.blocked, /^Over the daily limit you set for this site/);
  await assert.rejects(h.ui('answer', { id: a.id, approve: true }), /daily limit/);
  await assert.rejects(a.answer, { code: 1 });
  const ok = await h.asking('signTxs', [{ cbor: payFrom(COIN, 2_000_000n).hex }]);
  assert.equal(ok.request.view.blocked, undefined);
  await h.ui('answer', { id: ok.id, approve: true });
  assert.equal((await ok.answer).length, 1);
  assert.equal((await h.ui('state')).sites[0].grants[0].spentToday, '2170000');
});
