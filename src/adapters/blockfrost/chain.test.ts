// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The chain ports wallet management reads — accounts, staking, asset
// details, submitting — over the recorded API shapes in fixtures.ts, with a
// fake `fetch`. Each port method, and what each costs in requests.

import test from "node:test";
import assert from "node:assert/strict";

import { CONWAY_DEFAULT_PARAMS } from "../../core/fees.ts";
import { createBlockfrostChain, NETWORK_MAGIC, protocolParamsOf, rulesMismatch } from "./index.ts";
import { assetInfoOf, poolOf } from "./chain.ts";
import {
  BOB_1,
  BOB_2,
  BOB_3,
  BOB_ENTERPRISE,
  BOB_STAKE,
  fakeBlockfrost,
  fixtureRoutes,
  NADIA_1,
  NADIA_STAKE,
  NOBODY,
  NOBODY_STAKE,
  POOL_ALFA,
  POOL_BETA,
  STAR,
  TX_MINT,
  TX_PAY,
  TX_STAKE,
} from "./fixtures.ts";

const BASE = "https://cardano-preprod.blockfrost.io/api/v0";

function setup(routes?: Record<string, unknown>, network: "Preprod" | "Preview" | "Mainnet" = "Preprod") {
  const api = fakeBlockfrost(BASE, routes);
  let now = 1_766_000_100_000;
  const chain = createBlockfrostChain({ network, baseUrl: BASE, projectId: "preprodObviouslyFakeProjectId0000", fetch: api.fetch, now: () => now, sleep: async (ms) => void (now += ms) });
  return { api, chain, advance: (ms: number) => void (now += ms) };
}

test("the ports are all there, and there is no way to apply a delegation directly on a real network", () => {
  const { chain } = setup();
  for (const port of ["accounts", "stake", "assets", "submitter", "explorer"] as const) assert.ok(chain[port], port);
  assert.equal(chain.delegator, undefined);
  assert.equal(chain.accounts.network, "Preprod");
});

test("accounts: every address the chain has seen for a stake key; none for one it has not", async () => {
  const { chain, api } = setup();
  assert.deepEqual(await chain.accounts.getAccountAddresses(BOB_STAKE), [BOB_1, BOB_2, BOB_3]);
  assert.deepEqual(await chain.accounts.getAccountAddresses(NOBODY_STAKE), []);
  assert.equal(api.count(`/accounts/${BOB_STAKE}/addresses`), 1);
});

test("accounts: a whole account's coins for one request", async () => {
  const { chain, api } = setup();
  const utxos = await chain.accounts.getStakeUtxos!(BOB_STAKE);
  assert.deepEqual(
    utxos.map((u) => [u.address, u.txHash, u.outputIndex, u.assets]),
    [
      [BOB_1, TX_PAY, 0, { lovelace: 42_440_000n }],
      [BOB_2, TX_MINT, 0, { lovelace: 8_000_000n, [STAR]: 1000n }],
      [BOB_3, TX_STAKE, 0, { lovelace: 5_820_000n }],
    ],
  );
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0]!.path, `/accounts/${BOB_STAKE}/utxos`);
  // A stake key the chain has never seen: nothing, for two cheap questions, and the route is not written off.
  assert.deepEqual(await chain.accounts.getStakeUtxos!(NOBODY_STAKE), []);
  assert.equal(api.calls.length, 3);
  await chain.accounts.getStakeUtxos!(NADIA_STAKE);
  assert.equal(api.calls.at(-1)!.path, `/accounts/${NADIA_STAKE}/utxos`);
});

test("accounts: a reader without /accounts/{stake}/utxos is noticed once, and asked address by address from then on", async () => {
  const routes = fixtureRoutes();
  delete routes[`/accounts/${BOB_STAKE}/utxos`];
  delete routes[`/accounts/${NADIA_STAKE}/utxos`];
  const { chain, api } = setup(routes);
  const utxos = await chain.accounts.getStakeUtxos!(BOB_STAKE);
  assert.equal(utxos.length, 3);
  const before = api.calls.length;
  assert.equal((await chain.accounts.getStakeUtxos!(NADIA_STAKE)).length, 1);
  assert.deepEqual(api.calls.slice(before).map((c) => c.path), [`/accounts/${NADIA_STAKE}/addresses`, `/addresses/${NADIA_1}/utxos`], "the missing route is not tried again");
});

test("accounts: many addresses at once — the base addresses of one account in one request, the rest one each; an empty address comes back empty, not missing", async () => {
  const { chain, api } = setup();
  const batch = await chain.accounts.getUtxosBatch([BOB_1, BOB_2, BOB_3, BOB_ENTERPRISE, NADIA_1, NOBODY]);
  assert.deepEqual([...batch.keys()], [BOB_1, BOB_2, BOB_3, BOB_ENTERPRISE, NADIA_1, NOBODY]);
  assert.deepEqual(batch.get(BOB_1)!.map((u) => u.assets), [{ lovelace: 42_440_000n }]);
  assert.deepEqual(batch.get(BOB_2)!.map((u) => u.assets), [{ lovelace: 8_000_000n, [STAR]: 1000n }]);
  assert.deepEqual(batch.get(BOB_ENTERPRISE)!.map((u) => u.assets), [{ lovelace: 15_000_000n }]);
  assert.deepEqual(batch.get(NADIA_1)!.map((u) => u.outputIndex), [1]);
  assert.deepEqual(batch.get(NOBODY), []);
  assert.deepEqual(api.calls.map((c) => c.path).sort(), [`/accounts/${BOB_STAKE}/utxos`, `/addresses/${BOB_ENTERPRISE}/utxos`, `/addresses/${NADIA_1}/utxos`, `/addresses/${NOBODY}/utxos`].sort());
  // Asked again a moment later: nothing goes out.
  await chain.accounts.getUtxosBatch([BOB_1, BOB_2, BOB_3, BOB_ENTERPRISE]);
  assert.equal(api.calls.length, 4);
});

test("accounts: used means ever used — and once used, never asked again", async () => {
  const { chain, api, advance } = setup();
  assert.equal(await chain.accounts.isUsed(BOB_ENTERPRISE), true);
  assert.equal(await chain.accounts.isUsed(NOBODY), false);
  advance(3_600_000);
  assert.equal(await chain.accounts.isUsed(BOB_ENTERPRISE), true);
  assert.equal(api.count(`/addresses/${BOB_ENTERPRISE}/total`), 1);
  // An unused address may be used later: it is asked about again.
  assert.equal(await chain.accounts.isUsed(NOBODY), false);
  assert.equal(api.count(`/addresses/${NOBODY}/total`), 2);
});

test("staking: a delegated account, one seen but never registered, and one the chain has never seen", async () => {
  const { chain } = setup();
  assert.deepEqual(await chain.stake.getStakeAccount(BOB_STAKE), { rewardAddress: BOB_STAKE, registered: true, poolId: POOL_ALFA, rewardsLovelace: 1_234_567n, delegatedSinceEpoch: 9 });
  assert.deepEqual(await chain.stake.getStakeAccount(NADIA_STAKE), { rewardAddress: NADIA_STAKE, registered: false, poolId: null, rewardsLovelace: 0n, delegatedSinceEpoch: null });
  assert.deepEqual(await chain.stake.getStakeAccount(NOBODY_STAKE), { rewardAddress: NOBODY_STAKE, registered: false, poolId: null, rewardsLovelace: 0n, delegatedSinceEpoch: null });
});

test("staking: the pools, read once an hour, with what each announced; yesterday's list if today's cannot be read", async () => {
  const { chain, api, advance } = setup();
  const pools = await chain.stake.listPools();
  assert.deepEqual(pools, [
    { poolId: POOL_ALFA, ticker: "ALFA", name: "Alfa Pool", marginPercent: 5, fixedCostLovelace: 340_000_000n, pledgeLovelace: 5_000_000_000n, liveStakeLovelace: 6_900_000_000n, saturationPercent: 93, retiringEpoch: null },
    { poolId: POOL_BETA, ticker: "", name: "", marginPercent: 1.25, fixedCostLovelace: 170_000_000n, pledgeLovelace: 1_000_000n, liveStakeLovelace: 200n, saturationPercent: 107, retiringEpoch: 12 },
  ]);
  await chain.stake.listPools();
  assert.equal(api.count("/pools/extended"), 1);
  advance(3_600_001);
  for (let i = 0; i < 6; i++) api.failNext("/pools/extended", 500, undefined);
  assert.equal((await chain.stake.listPools()).length, 2, "the list it already had");
});

test("staking: the epoch, from the epoch's record — or from the newest block where the API has no such record (a Dolos minibf)", async () => {
  assert.equal(await setup().chain.stake.currentEpoch(), 7);
  const routes = fixtureRoutes();
  delete routes["/epochs/latest"];
  assert.equal(await setup(routes).chain.stake.currentEpoch(), 7);
});

test("assets: the token registry first, then what the mint said; unknown units are simply absent", async () => {
  const { chain, api } = setup();
  const info = await chain.assets.describe([STAR, STAR, `${"e".repeat(56)}00`, "not-a-unit"]);
  assert.deepEqual([...info.keys()], [STAR]);
  assert.deepEqual(info.get(STAR), {
    unit: STAR,
    policyId: STAR.slice(0, 56),
    assetNameHex: "53544152",
    name: "Star",
    ticker: "STAR",
    decimals: 2,
    kind: "token",
    image: "ipfs://QmVGuPgXg2qXfv4YUdwY4QyK8eJhQzGVenV9p8feraqMH",
    description: "A test token.",
  });
  assert.equal(api.count(`/assets/${STAR}`), 1);
  assert.equal(api.calls.some((c) => c.path.includes("not-a-unit")), false, "what cannot be a unit is never sent");
});

test("assets: an NFT with only on-chain metadata, and a token nobody described", () => {
  const nft = assetInfoOf({ asset: `${"f".repeat(56)}4e4654`, policy_id: "f".repeat(56), asset_name: "4e4654", fingerprint: "asset1nft", quantity: "1", initial_mint_tx_hash: "0".repeat(64), mint_or_burn_count: 1, onchain_metadata: { name: "Deed #7", image: ["ipfs://Qm", "abc"], description: "One of a kind" }, onchain_metadata_standard: "CIP25v1", metadata: null });
  assert.deepEqual([nft.name, nft.kind, nft.image, nft.description, nft.ticker, nft.decimals], ["Deed #7", "nft", "ipfs://Qmabc", "One of a kind", null, 0]);
  const bare = assetInfoOf({ asset: `${"f".repeat(56)}544f4b`, policy_id: "f".repeat(56), asset_name: "544f4b", fingerprint: "asset1bare", quantity: "5000", initial_mint_tx_hash: "0".repeat(64), mint_or_burn_count: 1, onchain_metadata: null, metadata: null });
  assert.deepEqual([bare.name, bare.kind, bare.image, bare.description], ["TOK", "token", null, null]);
  const nameless = assetInfoOf({ asset: "f".repeat(56), policy_id: "f".repeat(56), asset_name: null, fingerprint: "asset1nameless", quantity: "5", initial_mint_tx_hash: "0".repeat(64), mint_or_burn_count: 1, onchain_metadata: null, metadata: null });
  assert.equal(nameless.name, "asset1nameless");
  // An image that is not a picture address is dropped rather than put in an <img>.
  const odd = assetInfoOf({ asset: "f".repeat(56), policy_id: "f".repeat(56), asset_name: null, fingerprint: "asset1odd", quantity: "5", initial_mint_tx_hash: "0".repeat(64), mint_or_burn_count: 1, onchain_metadata: { image: "javascript:alert(1)" }, metadata: null });
  assert.equal(odd.image, null);
});

test("pools: margin and saturation as percentages, exactly", () => {
  const pool = poolOf({ pool_id: "pool1x", hex: "00", active_stake: "1", live_stake: "2", live_saturation: 0.123456, blocks_minted: 1, declared_pledge: "3", margin_cost: 0.0299, fixed_cost: "4", metadata: null }, new Map());
  assert.equal(pool.marginPercent, 2.99);
  assert.equal(pool.saturationPercent, 12.35);
});

test("submitting: accepted with its id — and what the sender holds is asked afresh; refused with the node's reason", async () => {
  const { chain, api } = setup();
  await chain.accounts.getUtxosBatch([NADIA_1]);
  const sent = await chain.submitter!.submitTx(new Uint8Array([0x84, 0xa0, 0xa0, 0xf5, 0xf6]));
  assert.deepEqual(sent, { ok: true, value: { txHash: "6".repeat(64) } });
  const post = api.calls.find((c) => c.method === "POST")!;
  assert.equal(post.path, "/tx/submit");
  assert.equal(post.headers["content-type"], "application/cbor");
  await chain.accounts.getUtxosBatch([NADIA_1]);
  assert.equal(api.count(`/addresses/${NADIA_1}/utxos`), 2, "not answered from before the payment");

  const refused = await chain.submitter!.submitTx(new Uint8Array([0x00]));
  assert.equal(refused.ok, false);
  assert.equal(refused.ok ? "" : refused.error.code, "INVALID_REQUEST");
  assert.match(refused.ok ? "" : refused.error.message, /the network refused the transaction: .*transaction read error/);

  for (let i = 0; i < 6; i++) api.failNext("/tx/submit", 503, undefined);
  const down = await chain.submitter!.submitTx(new Uint8Array([0x84]));
  assert.equal(down.ok ? "" : down.error.code, "PROVIDER_ERROR");
});

test("submitting: the current slot is the newest block's", async () => {
  const { chain } = setup();
  assert.equal(await chain.submitter!.currentSlot(), 2000);
});

test("the network check: the right network passes, a key for another is refused, a local devnet may stand in for a test network only", async () => {
  assert.deepEqual(await setup().chain.reader.checkNetwork(), { ok: true, value: { magic: 1, local: false } });
  const wrong = await setup(undefined, "Mainnet").chain.reader.checkNetwork();
  assert.equal(wrong.ok, false);
  assert.match(wrong.ok ? "" : wrong.error.message, /the chain reader is on Preprod, but CARDAFIN_NETWORK is Mainnet/);
  assert.equal(wrong.ok ? "" : wrong.error.code, "WRONG_NETWORK");
  const preview = await setup(undefined, "Preview").chain.reader.checkNetwork();
  assert.match(preview.ok ? "" : preview.error.message, /is on Preprod, but CARDAFIN_NETWORK is Preview/);

  const devnet = { ...fixtureRoutes(), "/genesis": { ...(fixtureRoutes()["/genesis"] as object), network_magic: 42 } };
  assert.deepEqual(await setup(devnet, "Preview").chain.reader.checkNetwork(), { ok: true, value: { magic: 42, local: true } });
  const onMainnet = await setup(devnet, "Mainnet").chain.reader.checkNetwork();
  assert.match(onMainnet.ok ? "" : onMainnet.error.message, /magic 42, which is not Mainnet/);
  assert.deepEqual(NETWORK_MAGIC, { Mainnet: 764824073, Preprod: 1, Preview: 2 });
});

test("a named devnet: only that magic will do — not a public network, not another devnet, not a reader that will not say", async () => {
  const withMagic = (magic: number | undefined) => ({ ...fixtureRoutes(), "/genesis": { ...(fixtureRoutes()["/genesis"] as object), network_magic: magic } });
  const on = (routes: Record<string, unknown>, network: "Preprod" | "Preview" | "Mainnet", devnetMagic: number) =>
    createBlockfrostChain({ network, devnetMagic, baseUrl: BASE, projectId: "", fetch: fakeBlockfrost(BASE, routes).fetch }).reader.checkNetwork();

  assert.deepEqual(await on(withMagic(42), "Preview", 42), { ok: true, value: { magic: 42, local: true } });
  assert.deepEqual(await on(withMagic(42), "Preprod", 42), { ok: true, value: { magic: 42, local: true } });

  const preprod = await on(withMagic(1), "Preprod", 42);
  assert.equal(preprod.ok ? "" : preprod.error.code, "WRONG_NETWORK");
  assert.match(preprod.ok ? "" : preprod.error.message, /CARDAFIN_DEVNET_MAGIC is 42, but the chain reader is on Preprod/);
  const mainnet = await on(withMagic(764824073), "Preview", 42);
  assert.match(mainnet.ok ? "" : mainnet.error.message, /but the chain reader is on Mainnet/);
  const other = await on(withMagic(4242), "Preview", 42);
  assert.match(other.ok ? "" : other.error.message, /is on a network with magic 4242/);
  const silent = await on(withMagic(undefined), "Preview", 42);
  assert.match(silent.ok ? "" : silent.error.message, /does not say which network it is on/);
  const real = await on(withMagic(42), "Mainnet", 42);
  assert.match(real.ok ? "" : real.error.message, /cannot stand in for Mainnet/);
});

test("the network's own rules: read from the reader, compared with what the builder assumes, never filled in", async () => {
  const params = { min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, key_deposit: "2000000", protocol_major_ver: 10, max_val_size: "5000", coins_per_utxo_size: "4310" };
  const { chain } = setup({ ...fixtureRoutes(), "/epochs/latest/parameters": params });
  assert.deepEqual(await chain.reader.protocolParams(), CONWAY_DEFAULT_PARAMS);
  const rules = await chain.reader.rules();
  assert.deepEqual(rules, { params: CONWAY_DEFAULT_PARAMS, keyDeposit: 2_000_000n, protocolMajor: 10, slotLength: 1, systemStart: (fixtureRoutes()["/genesis"] as { system_start: number }).system_start });
  assert.deepEqual(rulesMismatch(rules), { differences: [], unknown: [] });

  // A devnet with a genesis of its own: each difference is said, in words.
  const odd = rulesMismatch({ params: { ...CONWAY_DEFAULT_PARAMS, minFeeA: 50, coinsPerUtxoByte: 1000 }, keyDeposit: 400_000n, protocolMajor: 8, slotLength: 0.2, systemStart: 0 });
  assert.deepEqual(odd.differences, [
    "minFeeA is 50 on this network; cardafin builds with 44",
    "coinsPerUtxoByte is 1000 on this network; cardafin builds with 4310",
    "the stake key deposit is 400000 lovelace on this network; cardafin builds with 2000000",
    "this network is at protocol version 8, before Conway (9); cardafin writes Conway transactions",
    "a slot lasts 0.2 s on this network; cardafin counts one slot a second",
  ]);

  // A reader with no parameters (or half of them) says nothing, and nothing is assumed for it.
  assert.equal(protocolParamsOf(undefined), null);
  assert.equal(protocolParamsOf({ ...params, coins_per_utxo_size: null }), null);
  assert.equal(protocolParamsOf({ ...params, min_fee_a: "44.5" }), null);
  assert.deepEqual(protocolParamsOf({ ...params, min_fee_a: "44", max_val_size: 5000 }), CONWAY_DEFAULT_PARAMS);
  const bare = setup(Object.fromEntries(Object.entries(fixtureRoutes()).filter(([k]) => k !== "/genesis")));
  assert.deepEqual(await bare.chain.reader.rules(), { params: null, keyDeposit: null, protocolMajor: null, slotLength: null, systemStart: null });
  assert.deepEqual(rulesMismatch(await bare.chain.reader.rules()), { differences: [], unknown: ["protocol parameters", "key deposit", "protocol version", "slot length"] });
});

test("a coin with an inline datum (a contract's pay-out is marked with one) is a coin like any other, and keeps its datum", async () => {
  const { utxoOf } = await import("./shapes.ts");
  const row = { address: "addr_test1x", tx_hash: "ab".repeat(32), output_index: 1, amount: [{ unit: "lovelace", quantity: "40000000" }], block: "b", data_hash: "cd".repeat(32), inline_datum: "d87980", reference_script_hash: null };
  assert.deepEqual(utxoOf(row), { txHash: "ab".repeat(32), outputIndex: 1, address: "addr_test1x", assets: { lovelace: 40_000_000n }, inlineDatum: "d87980" });
  assert.deepEqual(utxoOf({ ...row, inline_datum: null }), { txHash: "ab".repeat(32), outputIndex: 1, address: "addr_test1x", assets: { lovelace: 40_000_000n } });
});
