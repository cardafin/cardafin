// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer port over the recorded API shapes: each method, what it
// answers, what it says it does not know, and what a reader with fewer
// routes (a Dolos minibf) still gets.

import test from "node:test";
import assert from "node:assert/strict";

import { createBlockfrostChain } from "./index.ts";
import {
  BLOCK_100,
  BLOCK_98,
  BLOCK_99,
  BOB_1,
  BOB_2,
  BOB_3,
  BOB_STAKE,
  fakeBlockfrost,
  fixtureRoutes,
  NADIA_1,
  NADIA_STAKE,
  NOBODY,
  POLICY,
  POOL_ALFA,
  POOL_BETA,
  STAR,
  STAR_FINGERPRINT,
  T100,
  TX_MINT,
  TX_PAY,
  TX_STAKE,
} from "./fixtures.ts";

const BASE = "https://cardano-preprod.blockfrost.io/api/v0";

function setup(routes?: Record<string, unknown>) {
  const api = fakeBlockfrost(BASE, routes);
  let now = T100 * 1000 + 30_000;
  const chain = createBlockfrostChain({ network: "Preprod", baseUrl: BASE, fetch: api.fetch, now: () => now, sleep: async (ms) => void (now += ms) });
  return { api, explorer: chain.explorer!, chain, advance: (ms: number) => void (now += ms) };
}

test("the summary: what the API knows is real, what it cannot count is null — never a made-up number", async () => {
  const { explorer, api, chain, advance } = setup();
  // The pool list is long and slow: the first summary does not wait for it, and says it does not know yet.
  assert.equal((await explorer.chainSummary()).pools, null);
  await chain.stake.listPools();
  advance(11_000);
  const s = await explorer.chainSummary();
  assert.deepEqual(s, {
    network: "Preprod",
    epoch: 7,
    epochProgress: (216_000 + 41) / 432_000,
    epochLengthSeconds: 432_000,
    tip: { block: 100, slot: 2000, at: T100 * 1000 },
    txCount: null,
    txsLast24h: null,
    txsByHour: [],
    txsWaiting: null,
    utxos: null,
    addressesUsed: null,
    circulatingLovelace: 32_412_601_976_210_393n,
    stakeRegistered: null,
    stakeDelegated: null,
    stakedLovelace: 23_204_950_463_991_654n,
    pools: 2,
    assets: null,
    kind: "real",
  });
  // Every page asks for it: asked again at once, nothing goes out.
  const calls = api.calls.length;
  await Promise.all([explorer.chainSummary(), explorer.chainSummary(), explorer.chainSummary()]);
  assert.equal(api.calls.length, calls);
});

test("the summary on a reader with no /epochs/latest and no /network: the epoch from the newest block and the genesis", async () => {
  const routes = fixtureRoutes();
  delete routes["/epochs/latest"];
  delete routes["/network"];
  const s = await setup(routes).explorer.chainSummary();
  assert.equal(s.epoch, 7);
  assert.equal(s.epochLengthSeconds, 432_000);
  assert.equal(s.epochProgress, 400 / 432_000);
  assert.equal(s.circulatingLovelace, 0n);
  assert.equal(s.tip?.block, 100);
});

test("a payment: who paid whom, with reference and collateral inputs left out, and which output was spent since", async () => {
  const { explorer } = setup();
  const tx = (await explorer.txDetail(TX_PAY))!;
  assert.equal(tx.kind, "payment");
  assert.deepEqual([tx.hash, tx.block, tx.blockHash, tx.slot, tx.epoch, tx.at, tx.fee, tx.size, tx.deposit], [TX_PAY, 100, BLOCK_100, 2000, 7, T100 * 1000, 174_345n, 426, 0n]);
  assert.deepEqual(tx.inputList.map((i) => [i.address, i.assets]), [[NADIA_1, { lovelace: 100_000_000n }]]);
  assert.deepEqual(tx.outputList.map((o) => [o.outputIndex, o.address, o.assets, o.spentBy]), [
    [0, BOB_1, { lovelace: 42_440_000n }, null],
    [1, NADIA_1, { lovelace: 57_385_655n }, "5".repeat(64)],
  ]);
  assert.deepEqual(tx.movement, {
    from: [{ owner: NADIA_STAKE, label: null }],
    to: [{ owner: BOB_STAKE, label: null, assets: { lovelace: 42_440_000n } }],
    moved: { lovelace: 42_440_000n },
  });
  assert.deepEqual([tx.inputs, tx.outputs], [1, 2]);
  assert.deepEqual(tx.mint, {});
  assert.deepEqual(tx.certificates, []);
  assert.deepEqual(tx.withdrawals, []);
  assert.deepEqual(tx.metadata, [{ label: 674, value: { msg: ["for the bike"] } }]);
  assert.equal(tx.note, null);
});

test("a mint: what was made is what came out less what went in", async () => {
  const tx = (await setup().explorer.txDetail(TX_MINT))!;
  assert.equal(tx.kind, "mint");
  assert.deepEqual(tx.mint, { [STAR]: 1000n });
  assert.deepEqual(tx.movement.to, [], "it all went back to the one who minted");
});

test("a stake registration and delegation: the certificates in order, with the pool's ticker once the pools are known", async () => {
  const { explorer, chain } = setup();
  await chain.stake.listPools();
  const tx = (await explorer.txDetail(TX_STAKE))!;
  assert.equal(tx.kind, "delegation");
  assert.equal(tx.deposit, 2_000_000n);
  assert.deepEqual(tx.certificates, [
    { type: "registration", rewardAddress: BOB_STAKE, label: null, poolId: null, poolTicker: null },
    { type: "delegation", rewardAddress: BOB_STAKE, label: null, poolId: POOL_ALFA, poolTicker: "ALFA" },
  ]);
  assert.deepEqual(tx.withdrawals, [{ rewardAddress: BOB_STAKE, label: null, amount: 0n }]);
});

test("a registration is found even where the reader's certificate count says none (seen on Dolos)", async () => {
  const routes = fixtureRoutes();
  routes[`/txs/${TX_STAKE}`] = { ...(routes[`/txs/${TX_STAKE}`] as object), stake_cert_count: 0 };
  const tx = (await setup(routes).explorer.txDetail(TX_STAKE))!;
  assert.deepEqual(tx.certificates.map((c) => c.type), ["registration", "delegation"]);
});

test("a transaction that is not there is null, and so is anything that is not a transaction id", async () => {
  const { explorer, api } = setup();
  assert.equal(await explorer.txDetail("0".repeat(64)), null);
  assert.equal(await explorer.txDetail("not a hash"), null);
  assert.equal(api.calls.length, 1);
});

test("a transaction is read once: its facts for half an hour, which of its outputs are spent for two minutes", async () => {
  const { explorer, api, advance } = setup();
  await explorer.txDetail(TX_PAY);
  const first = api.calls.length;
  await explorer.txDetail(TX_PAY);
  assert.equal(api.calls.length, first);
  advance(3 * 60_000);
  await explorer.txDetail(TX_PAY);
  assert.deepEqual(api.calls.slice(first).map((c) => c.path), [`/txs/${TX_PAY}/utxos`]);
});

test("the newest transactions, walking back from the tip block by block; how many there have ever been is not known", async () => {
  const { explorer } = setup();
  const page = await explorer.latestTxs(2, 0);
  assert.equal(page.total, null);
  assert.deepEqual(page.txs.map((t) => [t.hash, t.block, t.kind]), [[TX_PAY, 100, "payment"], [TX_MINT, 99, "mint"]]);
  const next = await explorer.latestTxs(2, 2);
  assert.deepEqual(next.txs.map((t) => t.hash), [TX_STAKE]);
  assert.deepEqual((await explorer.latestTxs(20, 500)).txs, [], "past the window it serves");
});

test("the newest blocks, and one block by its number or its hash", async () => {
  const { explorer, chain } = setup();
  await chain.stake.listPools();
  const page = await explorer.latestBlocks(2, 0);
  assert.equal(page.total, 101);
  assert.deepEqual(page.blocks.map((b) => [b.number, b.hash, b.txCount, b.fees, b.madeBy]), [
    [100, BLOCK_100, 1, 174_345n, { poolId: POOL_ALFA, ticker: "ALFA" }],
    [99, BLOCK_99, 1, 190_000n, { poolId: POOL_BETA, ticker: "" }],
  ]);
  assert.deepEqual((await explorer.latestBlocks(5, 1)).blocks.map((b) => b.number), [99, 98]);
  const block = (await explorer.blockDetail("99"))!;
  assert.deepEqual([block.number, block.hash, block.epoch, block.slot, block.at, block.previous, block.next], [99, BLOCK_99, 7, 1980, (T100 - 20) * 1000, 98, 100]);
  assert.deepEqual(block.txs.map((t) => t.hash), [TX_MINT]);
  const tip = (await explorer.blockDetail(BLOCK_100))!;
  assert.deepEqual([tip.number, tip.next], [100, null]);
  assert.equal(await explorer.blockDetail("12345"), null);
  assert.equal(await explorer.blockDetail("latest"), null, "only a number or a hash is ever sent");
});

test("an address: what it is, what it holds, and what each transaction did to it", async () => {
  const { explorer } = setup();
  const a = (await explorer.addressDetail(BOB_2, 50))!;
  assert.deepEqual([a.address, a.kind, a.paymentCredential, a.paymentIsScript, a.stakeAddress, a.used, a.txCount], [BOB_2, "base", "b2".repeat(28), false, BOB_STAKE, true, 2]);
  assert.deepEqual(a.balance, { lovelace: 8_000_000n, [STAR]: 1000n });
  assert.deepEqual(a.utxos, [{ txHash: TX_MINT, outputIndex: 0, assets: { lovelace: 8_000_000n, [STAR]: 1000n } }]);
  assert.deepEqual(a.txs, [{ hash: TX_MINT, at: (T100 - 20) * 1000, epoch: 7, block: 99, kind: "mint", net: { lovelace: -190_000n, [STAR]: 1000n }, fee: 190_000n }]);
});

test("an address the chain has never seen is an address still: unused, empty; what is not an address of this network is null", async () => {
  const { explorer } = setup();
  const a = (await explorer.addressDetail(NOBODY, 50))!;
  assert.deepEqual([a.used, a.balance, a.utxos, a.txs, a.txCount], [false, {}, [], [], 0]);
  assert.equal(await explorer.addressDetail(BOB_STAKE, 50), null);
  assert.equal(await explorer.addressDetail("addr1qxy", 50), null);
  assert.equal(await explorer.addressDetail("hello", 50), null);
});

test("a stake account: its addresses and what each holds, its newest transactions across all of them, its certificates", async () => {
  const { explorer, chain } = setup();
  await chain.stake.listPools();
  const s = (await explorer.stakeDetail(BOB_STAKE, 50))!;
  assert.deepEqual([s.rewardAddress, s.stakeCredential, s.registered, s.poolId, s.poolTicker, s.delegatedSinceEpoch, s.rewards, s.txCount], [BOB_STAKE, "b0".repeat(28), true, POOL_ALFA, "ALFA", 9, 1_234_567n, 3]);
  assert.deepEqual(s.addresses, [
    { address: BOB_1, label: null, balance: { lovelace: 42_440_000n }, utxos: 1 },
    { address: BOB_2, label: null, balance: { lovelace: 8_000_000n, [STAR]: 1000n }, utxos: 1 },
    { address: BOB_3, label: null, balance: { lovelace: 5_820_000n }, utxos: 1 },
  ]);
  assert.deepEqual(s.total, { lovelace: 56_260_000n, [STAR]: 1000n });
  assert.deepEqual(s.txs.map((t) => [t.hash, t.net]), [
    [TX_PAY, { lovelace: 42_440_000n }],
    [TX_MINT, { lovelace: -190_000n, [STAR]: 1000n }],
    [TX_STAKE, { lovelace: -2_180_000n }],
  ]);
  assert.deepEqual(s.certificates.map((c) => [c.type, c.txHash, c.poolTicker, c.epoch]).sort(), [["delegation", TX_STAKE, "ALFA", 7], ["registration", TX_STAKE, null, 7]]);
  assert.equal(await explorer.stakeDetail(BOB_1, 50), null);
});

test("an asset: its details, supply, holders, mints and moves; by its fingerprint once it has been looked at", async () => {
  const { explorer } = setup();
  assert.equal(await explorer.assetDetail(STAR_FINGERPRINT, 50), null, "the API cannot search by fingerprint");
  const a = (await explorer.assetDetail(STAR, 50))!;
  assert.deepEqual([a.unit, a.policyId, a.assetNameHex, a.fingerprint, a.name, a.ticker, a.decimals, a.kind], [STAR, POLICY, "53544152", STAR_FINGERPRINT, "Star", "STAR", 2, "token"]);
  assert.equal(a.supply, 1000n);
  assert.deepEqual(a.holders, [{ address: BOB_2, label: null, quantity: 1000n }]);
  assert.equal(a.holderCount, 1);
  assert.deepEqual(a.mints, [{ txHash: TX_MINT, at: (T100 - 20) * 1000, quantity: 1000n }]);
  assert.deepEqual(a.txs, [{ hash: TX_MINT, at: (T100 - 20) * 1000, epoch: 7, kind: "mint", moved: 1000n }]);
  assert.equal(a.txCount, 1);
  assert.equal((await explorer.assetDetail(STAR_FINGERPRINT, 50))?.unit, STAR);
  assert.equal(await explorer.assetDetail(`${"e".repeat(56)}00`, 50), null);
  assert.equal(await explorer.assetDetail("../../etc", 50), null);
});

test("an asset with more holders than three pages: the count is null, not the number of rows read", async () => {
  const routes = fixtureRoutes();
  routes[`/assets/${STAR}/addresses`] = Array.from({ length: 450 }, (_, i) => ({ address: `addr_test1holder${i}`, quantity: String(i + 1) }));
  const a = (await setup(routes).explorer.assetDetail(STAR, 3))!;
  assert.equal(a.holderCount, null);
  assert.deepEqual(a.holders.map((h) => h.quantity), [300n, 299n, 298n], "the largest of those read");
});

test("an asset on a reader with no /assets/{unit}/history: no mints listed, everything else as it is", async () => {
  const routes = fixtureRoutes();
  delete routes[`/assets/${STAR}/history`];
  const a = (await setup(routes).explorer.assetDetail(STAR, 50))!;
  assert.deepEqual(a.mints, []);
  assert.equal(a.supply, 1000n);
});

test("the asset list is the newest hundred, with no holder counts; empty where the reader has no such list", async () => {
  const list = await setup().explorer.assetList();
  assert.equal(list.length, 1);
  assert.deepEqual([list[0]!.unit, list[0]!.name, list[0]!.supply, list[0]!.holderCount, list[0]!.kind], [STAR, "STAR", 1000n, null, "unknown"]);
  assert.match(list[0]!.fingerprint, /^asset1[0-9a-z]{38}$/);
  const routes = fixtureRoutes();
  delete routes["/assets"];
  assert.deepEqual(await setup(routes).explorer.assetList(), []);
});

test("the pools, with the blocks each has made — and their delegators marked as not listed, not as none", async () => {
  const pools = await setup().explorer.poolList();
  assert.deepEqual(pools.map((p) => [p.poolId, p.ticker, p.blocksMade, p.delegators, p.delegatorsListed, p.retiringEpoch]), [
    [POOL_ALFA, "ALFA", 69, [], false, null],
    [POOL_BETA, "", 3, [], false, 12],
  ]);
});

test("search: a transaction, a block, an address, a stake address, a policy, an asset, a pool by ticker — and nothing for nothing", async () => {
  const { explorer } = setup();
  assert.deepEqual(await explorer.search(TX_PAY), [{ kind: "tx", id: TX_PAY, label: null }]);
  assert.deepEqual(await explorer.search(BLOCK_98), [{ kind: "block", id: "98", label: null }]);
  assert.deepEqual(await explorer.search("99"), [{ kind: "block", id: "99", label: null }]);
  assert.deepEqual(await explorer.search(` ${BOB_1} `), [{ kind: "address", id: BOB_1, label: null }]);
  assert.deepEqual(await explorer.search(BOB_STAKE), [{ kind: "stake", id: BOB_STAKE, label: null }]);
  assert.deepEqual(await explorer.search(POLICY), [{ kind: "asset", id: STAR, label: "STAR" }]);
  assert.deepEqual(await explorer.search(STAR), [{ kind: "asset", id: STAR, label: "Star" }]);
  assert.deepEqual(await explorer.search("alfa"), [{ kind: "pool", id: POOL_ALFA, label: "ALFA · Alfa Pool" }]);
  assert.deepEqual(await explorer.search(POOL_BETA), [{ kind: "pool", id: POOL_BETA, label: null }]);
  for (const nothing of ["", " ", "x", "0".repeat(64), "addr1notanaddress", "stake_test1nope", "asset1unknown", "zzzzzz"]) assert.deepEqual(await explorer.search(nothing), [], nothing);
});

test("lists that cost requests a row are bounded: twenty rows get their amounts, the count beside them is still the real one", async () => {
  const routes = fixtureRoutes();
  const many = Array.from({ length: 60 }, (_, i) => ({ tx_hash: i % 2 ? TX_PAY : TX_MINT, tx_index: 0, block_height: 100 - (i % 2), block_time: T100 }));
  routes[`/addresses/${BOB_2}/transactions`] = many;
  routes[`/addresses/${BOB_2}/total`] = { address: BOB_2, received_sum: [], sent_sum: [], tx_count: 60 };
  const { explorer, api } = setup(routes);
  const a = (await explorer.addressDetail(BOB_2, 200))!;
  assert.equal(a.txCount, 60);
  assert.equal(a.txs.length, 20);
  assert.equal(api.calls.find((c) => c.path === `/addresses/${BOB_2}/transactions`)!.query["count"], "20");
  assert.equal(api.calls.find((c) => c.path === `/addresses/${BOB_2}/transactions`)!.query["order"], "desc");
});
