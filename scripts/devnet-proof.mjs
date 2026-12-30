#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// cardafin's own chain code against a real ledger: the devnet of
// scripts/devnet.mjs. Nothing here is faked and nothing is borrowed: the
// reader is src/adapters/blockfrost, the transactions are built by
// src/core/tx-build.ts, signed with a public test wallet's keys
// (test-wallet/lib), and handed to the node through the adapter's submitter.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/devnet-proof.mjs [read] [pay] [mint] [stake] [refuse]
//
// With no argument it does all five. `refuse` is the other half of the proof:
// transactions the ledger must turn down (a lovelace too little fee, an
// output a lovelace under its minimum, a missing signature, coins already
// spent), with the node's own words for each. (The same through cardafin's
// API, as two people: scripts/devnet-api-proof.mjs.) It prints one JSON line per step and
// exits 1 if a step that must work did not. See docs/DEVNET.md.

import process from "node:process";

import { createBlockfrostChain } from "../src/adapters/blockfrost/index.ts";
import { LOVELACE, bytesToHex, hexToBytes } from "../src/core/assets.ts";
import { sigAndBeforePolicy } from "../src/core/native-script.ts";
import { buildTx, minAdaFor } from "../src/core/tx-build.ts";
import { encodeTx, encodeTxBody, policyIdOf, stakeCredentialOf, txHash } from "../src/core/tx.ts";
import { TEST_WALLETS } from "../test-wallet/fixtures/test-wallets.js";
import { mnemonicToEntropy } from "../test-wallet/lib/bip39.js";
import { addressOf, bech32Address } from "../test-wallet/lib/cip30.js";
import { signExtended } from "../test-wallet/lib/ed25519.js";
import { ROLE, hdAccount } from "../test-wallet/lib/hd.js";
import { ADMIN_URL, NETWORK_MAGIC, STORE_URL } from "./devnet.mjs";

const steps = new Set(process.argv.slice(2).length ? process.argv.slice(2) : ["read", "pay", "mint", "stake", "refuse"]);
const json = (value) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}` : v instanceof Map ? Object.fromEntries(v) : v));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;

function say(step, result) {
  process.stdout.write(`${json({ step, ...result })}\n`);
}

/** Run one call; report what it answered, cut short, or how it failed. */
async function probe(step, fn, show = (v) => v) {
  try {
    const value = await fn();
    say(step, { ok: true, answer: show(value) });
    return value;
  } catch (error) {
    failed += 1;
    say(step, { ok: false, error: error instanceof Error ? error.message : String(error), details: error?.details });
    return undefined;
  }
}

// --- a test wallet's keys --------------------------------------------------------------------

async function walletOf(id) {
  const fixture = TEST_WALLETS.find((w) => w.id === id);
  const account = await hdAccount(await mnemonicToEntropy(fixture.mnemonic), 0);
  const stake = await account.stakeKey();
  const address = async (index, role = ROLE.external) => {
    const key = await account.key(role, index);
    return { key, address: bech32Address(addressOf.base(0, key.keyHash, stake.keyHash)) };
  };
  const first = await address(0);
  return { id, account, stake, address, first: first.address, firstKey: first.key, reward: bech32Address(addressOf.reward(0, stake.keyHash)) };
}

async function witness(key, hashHex) {
  return { vkey: bytesToHex(key.publicKey), signature: bytesToHex(await signExtended(key.extended, hexToBytes(hashHex))) };
}

// --- the devnet --------------------------------------------------------------------------------

const chain = createBlockfrostChain({ network: "Preview", devnetMagic: NETWORK_MAGIC, baseUrl: STORE_URL, projectId: "", requestsPerSecond: 50 });
const { reader, explorer } = chain;

async function faucet(address, ada) {
  const res = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, adaAmount: ada }) });
  if (!res.ok) throw new Error(`the faucet refused (${res.status}): ${await res.text()}`);
}

async function utxosOf(address) {
  reader.client.forget("/addresses/");
  return (await reader.getUtxosBatch([address])).get(address) ?? [];
}

async function waitFor(what, check, seconds = 60) {
  for (let i = 0; i < seconds; i++) {
    const got = await check();
    if (got) return got;
    await sleep(1000);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}

/** Wait until the indexer knows a transaction (it is then in a block of the node's). */
async function confirmed(hash) {
  return waitFor(`transaction ${hash}`, async () => {
    reader.client.forget("/txs/");
    return explorer.txDetail(hash).catch(() => null);
  });
}

async function fundIfEmpty(wallet, ada) {
  let utxos = await utxosOf(wallet.first);
  if (utxos.reduce((n, u) => n + (u.assets[LOVELACE] ?? 0n), 0n) >= BigInt(ada) * 500_000n) return utxos;
  await faucet(wallet.first, ada);
  const before = new Set(utxos.map((u) => `${u.txHash}#${u.outputIndex}`));
  utxos = await waitFor("the faucet's coin", async () => {
    const now = await utxosOf(wallet.first);
    return now.some((u) => !before.has(`${u.txHash}#${u.outputIndex}`)) ? now : undefined;
  });
  return utxos;
}

/** Sign with every key the body asks for, send it through the adapter, and wait for it in a block. */
async function signAndSubmit(step, built, keys, extras = {}) {
  const byHash = new Map(keys.map((k) => [bytesToHex(k.keyHash), k]));
  const witnesses = [];
  for (const hash of built.body.requiredSigners) {
    const key = byHash.get(hash);
    if (!key) throw new Error(`no key for required signer ${hash}`);
    witnesses.push(await witness(key, built.hash));
  }
  const tx = encodeTx(built.bodyBytes, witnesses, extras);
  const sent = await chain.submitter.submitTx(tx);
  if (!sent.ok) {
    failed += 1;
    say(step, { ok: false, refused: sent.error.message, txCbor: bytesToHex(tx) });
    return undefined;
  }
  const detail = await confirmed(sent.value.txHash);
  say(step, { ok: true, txHash: sent.value.txHash, sameAsBuilt: sent.value.txHash === built.hash, feeBuilt: built.fee, feeOnChain: detail.fee, sizeBuilt: built.size, sizeSent: tx.length, sizeOnChain: detail.size, block: detail.block, slot: detail.slot });
  return { hash: sent.value.txHash, detail };
}

// --- the steps ---------------------------------------------------------------------------------

const dave = await walletOf("dave");
const grace = await walletOf("grace");

async function read() {
  await probe("checkNetwork", () => reader.checkNetwork());
  await probe("genesis", () => reader.genesis());
  const rules = await probe("rules", () => reader.rules());
  await probe("protocolParams", () => reader.protocolParams());
  await probe("tip", () => reader.tip(), (t) => t && { height: t.height, slot: t.slot, epoch: t.epoch, time: t.time, hash: t.hash });
  await probe("currentSlot", () => reader.currentSlot());
  await probe("currentEpoch", () => reader.currentEpoch());
  await probe("epoch", () => reader.epoch());
  // Slot to time, from the devnet's own genesis: the tip's time must be system start + slot × slot length.
  await probe("slot and time agree", async () => {
    const tip = await reader.tip();
    const expected = rules.systemStart + tip.slot * rules.slotLength;
    if (expected !== tip.time) throw new Error(`tip slot ${tip.slot} is at ${tip.time}, but the genesis says ${expected}`);
    return { slot: tip.slot, time: tip.time, systemStart: rules.systemStart, slotLength: rules.slotLength };
  });

  const utxos = await probe("fund and getUtxosBatch", () => fundIfEmpty(dave, 1000));
  const fundingTx = utxos?.[0]?.txHash;
  await probe("isUsed (funded)", () => reader.isUsed(dave.first));
  await probe("isUsed (never used)", async () => reader.isUsed((await dave.address(900)).address));
  await probe("getAccountAddresses", () => reader.getAccountAddresses(dave.reward));
  await probe("getStakeUtxos", () => reader.getStakeUtxos(dave.reward));
  await probe("getUtxosBatch (3 addresses of one stake key)", async () => reader.getUtxosBatch([dave.first, (await dave.address(1)).address, (await dave.address(2)).address]), (m) => [...m].map(([a, u]) => [a.slice(0, 20), u.length]));
  await probe("getStakeAccount", () => reader.getStakeAccount(dave.reward));
  const pools = await probe("listPools", () => reader.listPools());
  await probe("describe (unknown asset)", () => reader.describe(["ab".repeat(28) + "00"]));

  await probe("explorer.chainSummary", () => explorer.chainSummary());
  const blocks = await probe("explorer.latestBlocks", () => explorer.latestBlocks(3, 0));
  await probe("explorer.latestBlocks (offset)", () => explorer.latestBlocks(2, 5), (b) => b.blocks.map((x) => x.number));
  await probe("explorer.latestTxs", () => explorer.latestTxs(3, 0), (t) => ({ total: t.total, txs: t.txs.map((x) => ({ hash: x.hash, kind: x.kind, fee: x.fee, block: x.block })) }));
  if (fundingTx) {
    const tx = await probe("explorer.txDetail (the faucet's payment)", () => explorer.txDetail(fundingTx));
    if (tx) await probe("explorer.blockDetail (its block)", () => explorer.blockDetail(String(tx.block)), (b) => b && { number: b.number, hash: b.hash, txCount: b.txCount, txs: b.txs.map((t) => t.hash), previous: b.previous, next: b.next, madeBy: b.madeBy });
    if (tx) await probe("explorer.blockDetail (by hash)", () => explorer.blockDetail(tx.blockHash), (b) => b && b.number);
    await probe("explorer.search (tx hash)", () => explorer.search(fundingTx));
  }
  if (blocks?.blocks[0]) await probe("explorer.search (block number)", () => explorer.search(String(blocks.blocks[0].number)));
  await probe("explorer.addressDetail", () => explorer.addressDetail(dave.first, 5));
  await probe("explorer.stakeDetail", () => explorer.stakeDetail(dave.reward, 5));
  await probe("explorer.search (address)", () => explorer.search(dave.first));
  await probe("explorer.search (stake address)", () => explorer.search(dave.reward));
  await probe("explorer.poolList", () => explorer.poolList());
  if (pools?.[0]) await probe("explorer.search (pool id)", () => explorer.search(pools[0].poolId));
  await probe("explorer.assetList", () => explorer.assetList());
}

async function pay() {
  const utxos = await fundIfEmpty(dave, 1000);
  const built = buildTx({ utxos, outputs: [{ address: grace.first, assets: { [LOVELACE]: 5_000_000n } }], changeAddress: dave.first });
  if (!built.ok) throw new Error(`buildTx: ${built.error.message}`);
  const sent = await signAndSubmit("pay 5 ada, dave to grace", built.value, [dave.firstKey]);
  if (!sent) return;
  await probe("explorer.txDetail (our payment)", () => explorer.txDetail(sent.hash), (t) => ({ hash: t.hash, kind: t.kind, fee: t.fee, size: t.size, block: t.block, movement: t.movement, outputs: t.outputList }));
  await probe("grace's coins", () => utxosOf(grace.first));
}

async function mint() {
  const utxos = await fundIfEmpty(dave, 1000);
  const slot = await reader.currentSlot();
  const policy = sigAndBeforePolicy(bytesToHex(dave.firstKey.keyHash), slot + 7200);
  const policyId = policyIdOf(policy);
  const unit = policyId + bytesToHex(new TextEncoder().encode("DevnetProof"));
  const built = buildTx({
    utxos,
    outputs: [{ address: grace.first, assets: { [unit]: 400n } }],
    changeAddress: dave.first,
    mint: { [unit]: 1000n },
    nativeScripts: [policy],
    extraSigners: [bytesToHex(dave.firstKey.keyHash)],
    ttl: slot + 3600,
  });
  if (!built.ok) throw new Error(`buildTx: ${built.error.message}`);
  const sent = await signAndSubmit("mint 1000 DevnetProof, 400 to grace", built.value, [dave.firstKey], { nativeScripts: [policy] });
  if (!sent) return;
  say("minted", { policyId, unit, minAdaAddedForGrace: built.value.minAdaAdded });
  await probe("explorer.txDetail (our mint)", () => explorer.txDetail(sent.hash), (t) => ({ hash: t.hash, kind: t.kind, mint: t.mint, fee: t.fee, outputs: t.outputList }));
  await probe("describe (our token)", () => waitFor("the token", async () => ((await reader.describe([unit])).size ? reader.describe([unit]) : undefined)));
  await probe("explorer.assetDetail", () => explorer.assetDetail(unit, 5));
  await probe("explorer.assetList", () => explorer.assetList());
  await probe("explorer.search (policy id)", () => explorer.search(policyId));
  await probe("explorer.search (unit)", () => explorer.search(unit));
  // And back out again: burn what dave kept, which needs the token as an input and a negative mint.
  const again = await waitFor("dave's tokens", async () => {
    const now = await utxosOf(dave.first);
    return now.some((u) => (u.assets[unit] ?? 0n) > 0n) ? now : undefined;
  });
  const burn = buildTx({ utxos: again, outputs: [], changeAddress: dave.first, mint: { [unit]: -600n }, nativeScripts: [policy], extraSigners: [bytesToHex(dave.firstKey.keyHash)], ttl: slot + 3600 });
  if (!burn.ok) throw new Error(`buildTx (burn): ${burn.error.message}`);
  await signAndSubmit("burn the 600 dave kept", burn.value, [dave.firstKey], { nativeScripts: [policy] });
}

async function stake() {
  const utxos = await fundIfEmpty(dave, 1000);
  const pools = await reader.listPools();
  if (pools.length === 0) {
    say("stake", { ok: false, skipped: "the reader lists no pool to delegate to" });
    return;
  }
  const { poolKeyHashOf } = await import("../src/core/tx.ts");
  const credential = stakeCredentialOf(dave.reward);
  const state = await reader.getStakeAccount(dave.reward);
  const rules = await reader.rules();
  const certificates = [
    ...(state.registered ? [] : [{ type: "stakeRegistration", credential, deposit: rules.keyDeposit }]),
    { type: "stakeDelegation", credential, poolKeyHash: poolKeyHashOf(pools[0].poolId) },
  ];
  const built = buildTx({ utxos, outputs: [], changeAddress: dave.first, certificates, keyDeposit: rules.keyDeposit });
  if (!built.ok) throw new Error(`buildTx: ${built.error.message}`);
  const sent = await signAndSubmit(`${state.registered ? "" : "register and "}delegate dave to ${pools[0].poolId}`, built.value, [dave.firstKey, dave.stake]);
  if (!sent) return;
  await probe("explorer.txDetail (our delegation)", () => explorer.txDetail(sent.hash), (t) => ({ kind: t.kind, deposit: t.deposit, certificates: t.certificates }));
  await probe("getStakeAccount (after)", async () => {
    reader.client.forget("/accounts/");
    return reader.getStakeAccount(dave.reward);
  });
  await probe("explorer.stakeDetail (after)", () => explorer.stakeDetail(dave.reward, 5), (s) => s && { registered: s.registered, poolId: s.poolId, delegatedSinceEpoch: s.delegatedSinceEpoch, certificates: s.certificates, txCount: s.txCount });
}

/** Hand the node a transaction it must refuse, through the adapter, and say what the adapter made of the node's words. */
async function mustRefuse(step, body, keys, expected) {
  const bodyBytes = encodeTxBody(body);
  const hash = txHash(bodyBytes);
  const witnesses = [];
  for (const key of keys) witnesses.push(await witness(key, hash));
  const sent = await chain.submitter.submitTx(encodeTx(bodyBytes, witnesses));
  if (sent.ok) {
    failed += 1;
    say(step, { ok: false, error: "the node took it", txHash: sent.value.txHash });
    return;
  }
  const ok = expected.test(sent.error.message);
  if (!ok) failed += 1;
  say(step, { ok, refused: true, code: sent.error.code, message: sent.error.message });
}

async function refuse() {
  const utxos = await fundIfEmpty(dave, 1000);
  const built = buildTx({ utxos, outputs: [{ address: grace.first, assets: { [LOVELACE]: 5_000_000n } }], changeAddress: dave.first });
  if (!built.ok) throw new Error(`buildTx: ${built.error.message}`);
  const body = built.value.body;
  const change = body.outputs.length - 1;
  const moved = (by) => body.outputs.map((o, i) => (i === change ? { ...o, assets: { ...o.assets, [LOVELACE]: o.assets[LOVELACE] + by } } : o));
  // The builder's fee is the ledger's least plus one byte's worth: the ledger weighs a transaction one byte lighter
  // than it is sent (it does not count the "is valid" flag), so 44 lovelace under ours is still enough and 45 is not.
  await mustRefuse("a fee 45 lovelace under the builder's", { ...body, fee: body.fee - 45n, outputs: moved(45n) }, [dave.firstKey], /FeeTooSmall/);
  // The least ada an output may hold, as the builder works it out, is the ledger's: one lovelace under is refused…
  const least = minAdaFor({ address: grace.first, assets: { [LOVELACE]: 0n } });
  const small = (ada) => ({ ...body, outputs: body.outputs.map((o, i) => (i === 0 ? { ...o, assets: { [LOVELACE]: ada } } : i === change ? { ...o, assets: { ...o.assets, [LOVELACE]: o.assets[LOVELACE] + 5_000_000n - ada } } : o)) });
  await mustRefuse(`an output of ${least - 1n} lovelace, one under the least (${least})`, small(least - 1n), [dave.firstKey], /OutputTooSmall/);
  // No signature for the coin's key (grace signs dave's coin).
  await mustRefuse("signed by a key that is not the coin's", { ...body, requiredSigners: [] }, [grace.firstKey], /MissingVKeyWitnesses/);
  // …and exactly the least is taken. Then the same transaction a second time: its coins are spent.
  const exact = small(least);
  const exactBytes = encodeTxBody(exact);
  const sent = await signAndSubmit(`an output of exactly ${least} lovelace`, { body: exact, bodyBytes: exactBytes, hash: txHash(exactBytes), fee: exact.fee, size: built.value.size }, [dave.firstKey]);
  if (sent) await mustRefuse("the same transaction a second time", exact, [dave.firstKey], /spent|BadInputs/i);
}

say("wallets", { dave: { address: dave.first, reward: dave.reward }, grace: { address: grace.first } });
for (const [name, fn] of [["read", read], ["pay", pay], ["mint", mint], ["stake", stake], ["refuse", refuse]]) {
  if (!steps.has(name)) continue;
  try {
    await fn();
  } catch (error) {
    failed += 1;
    say(name, { ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
say("done", { failed });
process.exitCode = failed > 0 ? 1 : 0;
