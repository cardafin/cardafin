// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What a person is shown is what a person trusts. So the reader of
// transactions is tried with thousands of things that are not quite
// transactions, and with made-up ones whose effect is known:
//
//   * whatever the bytes, nothing crashes: a site gets a CIP-30 error or the
//     person gets a window, never "the wallet could not answer";
//   * bytes the wallet cannot read are never given a friendly title: the
//     window says it cannot read them, in those words, and warns;
//   * for a transaction it can read, what it says leaves the wallet is what
//     really leaves it, counted again here by other means.
//
// The generator has a seed: a failure prints it, and can be run again.

import assert from 'node:assert/strict';
import test from 'node:test';

import { Cip30Error, analyseTx, readCbor } from '../lib/cip30.js';
import { UNREAD } from '../lib/explain.js';
import { readGovernance } from '../lib/governance.js';
import { inspectTx } from '../vendor/core/tx.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { fakeProvider, harness } from './harness.mjs';
import { DRIP, STRANGER, rawTx, tx } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r, n) => Math.floor(r() * n);

const A0 = ACCOUNTS[0].networks[0];
const OWN = [
  { txHash: '11'.repeat(32), outputIndex: 0, address: A0.first, assets: { lovelace: 50_000_000n } },
  { txHash: '22'.repeat(32), outputIndex: 1, address: A0.external3, assets: { lovelace: 8_000_000n, [DRIP]: 500n } },
  { txHash: '33'.repeat(32), outputIndex: 0, address: A0.change0, assets: { lovelace: 3_000_000n } },
];
const THEIRS = { txHash: '44'.repeat(32), outputIndex: 0, address: STRANGER, assets: { lovelace: 20_000_000n } };
const NOWHERE = { txHash: '99'.repeat(32), outputIndex: 0 };

/** A valid transaction, one whose bytes were damaged, or plain noise. */
function candidate(r) {
  const base = fromHex(tx({ inputs: [OWN[0]].map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex })), outputs: [{ address: STRANGER, assets: { lovelace: 2_000_000n } }, { address: A0.change0, assets: { lovelace: 47_800_000n, [DRIP]: 1n } }], ttl: 5000 }).hex);
  const kind = int(r, 10);
  if (kind === 0) return Uint8Array.from({ length: int(r, 200) }, () => int(r, 256));
  if (kind === 1) return base.subarray(0, int(r, base.length));
  const out = Array.from(base);
  const edits = 1 + int(r, 4);
  for (let e = 0; e < edits; e += 1) {
    const at = int(r, out.length);
    const what = int(r, 4);
    if (what === 0) out[at] = int(r, 256);
    else if (what === 1) out.splice(at, 1 + int(r, 3));
    else if (what === 2) out.splice(at, 0, ...Array.from({ length: 1 + int(r, 4) }, () => int(r, 256)));
    else out[at] ^= 1 << int(r, 8);
  }
  return Uint8Array.from(out);
}

test('the readers never crash: any bytes are read, or refused in the reader\'s own way', () => {
  const r = rng(424242);
  let read = 0;
  for (let i = 0; i < 4000; i += 1) {
    const bytes = candidate(r);
    const hex = toHex(bytes);
    // The vendored reader answers with a result, never a throw.
    const inspected = inspectTx(bytes);
    assert.equal(typeof inspected.ok, 'boolean', `case ${i}`);
    // The signer's reader hands back a shape or a CIP-30 InvalidRequest.
    try {
      const shape = analyseTx(hex);
      assert.match(shape.hash, /^[0-9a-f]{64}$/);
      assert.ok(Array.isArray(shape.inputs) && Array.isArray(shape.requiredSigners) && Array.isArray(shape.drepHashes));
      read += 1;
    } catch (error) {
      assert.ok(error instanceof Cip30Error && error.code === -1, `case ${i}: ${error?.constructor?.name}: ${error?.message} — ${hex}`);
    }
    const gov = readGovernance(hex);
    assert.equal(typeof gov.complete, 'boolean');
    try {
      readCbor(bytes);
    } catch (error) {
      assert.ok(error instanceof Error && !(error instanceof TypeError) && !(error instanceof ReferenceError), `case ${i}: readCbor threw ${error?.constructor?.name}: ${error?.message} — ${hex}`);
    }
  }
  assert.ok(read > 100, `${read} of the damaged ones still parsed: both sides were tried`);
});

async function wallet() {
  const provider = fakeProvider({ addresses: [A0.first, A0.external3, A0.change0], utxos: OWN, lookup: [THEIRS] });
  const h = await harness({ provider });
  await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  await h.approve('enable');
  return h;
}

/** Ask for a signature; the answer is { refused: error } or { view } (and the window is answered no). */
async function shown(h, hex, partial = true) {
  const before = h.opened.length;
  const call = h.page('signTx', hex, partial);
  let outcome;
  call.then((v) => { outcome = { value: v }; }, (e) => { outcome = { refused: e }; });
  for (let i = 0; i < 2000 && !outcome && h.opened.length === before; i += 1) await new Promise((res) => setImmediate(res));
  if (outcome) return outcome;
  assert.equal(h.opened.length, before + 1, 'neither an answer nor a window');
  const { id } = h.opened.at(-1);
  h.seen = h.opened.length;
  const request = await h.ui('approval', { id });
  await h.ui('answer', { id, approve: false });
  await call.catch(() => {});
  return { view: request.view };
}

test('damaged transactions through the whole wallet: a CIP-30 error or a window, never a crash — and never a friendly title on something it could not read', async () => {
  const h = await wallet();
  const r = rng(20261224);
  let windows = 0;
  let unread = 0;
  let refused = 0;
  for (let i = 0; i < 700; i += 1) {
    const bytes = candidate(r);
    const hex = toHex(bytes);
    const out = await shown(h, hex);
    if (out.refused) {
      refused += 1;
      const e = out.refused;
      assert.ok(typeof e.code === 'number' && typeof e.info === 'string', `case ${i}: ${String(e)}`);
      assert.notEqual(e.code, -2, `case ${i}: the wallet could not answer — ${hex}`);
      continue;
    }
    assert.ok(out.view, `case ${i}: it was signed without a window`);
    windows += 1;
    const view = out.view;
    const independent = inspectTx(bytes);
    const fullyRead = independent.ok && independent.value.otherFields.length === 0 && !independent.value.governance && independent.value.certificates.every((c) => c.type !== 'other');
    if (!fullyRead) {
      unread += 1;
      assert.equal(view.title, UNREAD, `case ${i}: a friendly title ("${view.title}") on a transaction not fully read — ${hex}`);
      assert.equal(view.risky, true, `case ${i}`);
      assert.ok(view.warnings.length > 0, `case ${i}`);
    }
    if (!independent.ok) assert.equal(view.action, 'Sign without reading', `case ${i}`);
    assert.equal(typeof view.title, 'string');
    assert.ok(Array.isArray(view.rows) && view.rows.every((row) => typeof row.label === 'string' && Array.isArray(row.lines)));
  }
  assert.ok(windows > 30 && refused > 100, `${windows} windows (${unread} of them "cannot read"), ${refused} refusals`);
});

test('made-up transactions whose effect is known: "You pay" and "You get" are what really leaves and comes, counted again here', async () => {
  const h = await wallet();
  const r = rng(77);
  const mine = new Set([A0.first, A0.external3, A0.change0]);
  const places = [STRANGER, STRANGER, A0.change0, A0.first, A0.external3];
  let claimed = 0;
  let unclaimed = 0;
  for (let i = 0; i < 150; i += 1) {
    const spent = OWN.filter(() => r() < 0.6);
    const foreign = r() < 0.2 ? [THEIRS] : [];
    const unknown = r() < 0.15 ? [NOWHERE] : [];
    if (spent.length + foreign.length + unknown.length === 0) spent.push(OWN[0]);
    const outputs = Array.from({ length: 1 + int(r, 4) }, () => ({ address: places[int(r, places.length)], assets: { lovelace: BigInt(1_000_000 + int(r, 9_000_000)), ...(r() < 0.25 ? { [DRIP]: BigInt(1 + int(r, 50)) } : {}) } }));
    const fee = BigInt(160_000 + int(r, 200_000));
    const inputs = [...spent, ...foreign, ...unknown].map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex }));
    const made = tx({ inputs, outputs, fee, requiredSigners: [A0.rewardHex.slice(2)] });
    const out = await shown(h, made.hex);
    assert.ok(out.view, `case ${i}: ${out.refused?.info}`);
    const view = out.view;
    assert.notEqual(view.title, UNREAD, `case ${i}: a plain payment is read`);
    const pay = view.rows.find((row) => row.label === 'You pay');
    const get = view.rows.find((row) => row.label === 'You get');
    if (unknown.length) {
      unclaimed += 1;
      assert.equal(pay, undefined, `case ${i}: nothing is claimed when a coin it spends could not be looked up`);
      assert.match(view.notes.join(' '), /could not look up every coin this spends/);
      continue;
    }
    claimed += 1;
    // Counted again: this wallet's coins in, less what comes back to its addresses.
    const net = {};
    for (const u of spent) for (const [unit, q] of Object.entries(u.assets)) net[unit] = (net[unit] ?? 0n) - q;
    for (const o of outputs) if (mine.has(o.address)) for (const [unit, q] of Object.entries(o.assets)) net[unit] = (net[unit] ?? 0n) + q;
    const adaOut = net.lovelace < 0n ? -net.lovelace : 0n;
    const adaIn = net.lovelace > 0n ? net.lovelace : 0n;
    const dripOut = (net[DRIP] ?? 0n) < 0n ? -net[DRIP] : 0n;
    const lovelaceOf = (line) => BigInt(Math.round(Number(line.replace(/[₳,]/g, '')) * 1e6));
    const payLines = pay.lines.map((l) => l.text);
    if (adaOut === 0n && dripOut === 0n) assert.deepEqual(payLines, ['Nothing'], `case ${i}`);
    else {
      if (adaOut > 0n) assert.equal(lovelaceOf(payLines[0]), adaOut, `case ${i}: says ${payLines[0]}, really ${adaOut}`);
      if (dripOut > 0n) assert.ok(payLines.some((l) => l.startsWith(`${dripOut} `)), `case ${i}: ${payLines.join(' | ')} should say ${dripOut} of the token`);
    }
    if (adaIn > 0n) assert.equal(lovelaceOf(get.lines[0].text), adaIn, `case ${i}`);
    else if ((net[DRIP] ?? 0n) <= 0n) assert.equal(get, undefined, `case ${i}`);
    // Other people's money in it is said, and the fee is not called ours then.
    if (foreign.length) assert.ok(view.rows.some((row) => row.label === 'Not only yours'), `case ${i}`);
  }
  assert.ok(claimed > 80 && unclaimed > 5, `${claimed} with a figure, ${unclaimed} without`);
});

test('body fields and certificates the wallet does not know keep the plain "cannot read fully" title, whatever else is in it', async () => {
  const h = await wallet();
  const { addressBytes } = await import('../vendor/keys/cip30.js');
  const input = [fromHex(OWN[0].txHash), 0];
  const output = [addressBytes(STRANGER), 2_000_000];
  for (const extra of [[[23, 1]], [[30, [1, 2, 3]]], [[4, [[14, [0, fromHex('ab'.repeat(28))], [0, fromHex('cd'.repeat(28))]]]]], [[4, [[3, fromHex('ab'.repeat(28))]]]], [[20, [[1, fromHex(A0.rewardHex), [6], ['https://x.example', fromHex('ee'.repeat(32))]]]]], [[19, new Map([[[7, fromHex('ab'.repeat(28))], new Map()]])]]]) {
    const out = await shown(h, rawTx([[0, [input]], [1, [output]], [2, 200000], ...extra]).hex);
    assert.equal(out.view?.title, UNREAD, JSON.stringify(extra, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 80));
    assert.equal(out.view.risky, true);
  }
});
