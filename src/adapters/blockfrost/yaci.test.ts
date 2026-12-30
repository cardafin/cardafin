// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The adapter against Yaci Store, the indexer of a local devnet (Yaci
// DevKit 0.12.0): the answers below were recorded from a running one
// (scripts/devnet-proof.mjs), cut down to the fields that matter. What Yaci
// lacks answers 404 with Spring's "No endpoint" document, as it does there.

import test from "node:test";
import assert from "node:assert/strict";

import { encodeBaseAddress, encodeRewardAddress } from "../../core/address.ts";
import { bytesToHex, LOVELACE } from "../../core/assets.ts";
import { sigAndBeforePolicy } from "../../core/native-script.ts";
import { buildTx } from "../../core/tx-build.ts";
import { encodeTx, inspectTx, poolIdOf, policyIdOf } from "../../core/tx.ts";
import { createBlockfrostChain } from "./index.ts";
import { assetHistoryOf, blockTxHashes, certificatesOf, cip25Of, factsFromBytes, factsFromLists, ledgerErrorOf, poolIdOfLeader, poolsOfYaci, registeredFrom, retiredPools, saysAlreadySpent, tokensChanged, txBytesOf, txOfYaci } from "./yaci.ts";

const BASE = "http://127.0.0.1:18080/api/v1";
const hex28 = (b: string): string => b.repeat(28);
const must = <T>(r: { ok: true; value: T } | { ok: false; error: Error }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

const STAKE = must(encodeRewardAddress(0, hex28("b0")));
const ADDR_1 = must(encodeBaseAddress(0, hex28("b1"), hex28("b0")));
const ADDR_2 = must(encodeBaseAddress(0, hex28("b2"), hex28("b0")));
const ADDR_3 = must(encodeBaseAddress(0, hex28("b3"), hex28("b0")));
const OTHER_STAKE = must(encodeRewardAddress(0, hex28("c0")));
const OTHER_1 = must(encodeBaseAddress(0, hex28("c1"), hex28("c0")));
const POOL_HEX = "7301761068762f5900bde9eb7c1c15b09840285130f5b0f53606cc57";
const POOL = "pool1wvqhvyrgwch4jq9aa84hc8q4kzvyq2z3xr6mpafkqmx9wce39zy";
const TX_FUND = "af0b27fc2ba29eec87cbcfb42f2ab3446e8eaa5ae036e207dac1ee439a7310bb";
const BLOCK_356 = "761388853c65b34ef5f4c36282a13acd4c0f1f0b3878e06c859f116e8e0ad8bb";
const BLOCK_355 = "ee7fb4aa6f38b8332111223239c2dd0491671596b96490a48f68c6afe03f66da";
const BLOCK_354 = "5ca27e5bb1fcd99ca6757b08b843ec002a06de16580934b76d9d093d3895ac24";
const POLICY = "475a39657cd1645f8a4635373624b41363f3b8fe630ef0d385ea5673";
const UNIT = `${POLICY}4465766e657450726f6f66`; // "DevnetProof"
const TX_MINT = "ce3f2fbc6d27f3983e663d07cbb234011ba99896508310a82e999fc31a9c8a62";
const TX_BURN = "717af99c9b2a2c7c5def84c04d53d1258bd4a463b9b8b2f8b4e1c4d9b6a8b3de";

const block = (height: number, hash: string, previous: string | null, txCount = 0) => ({
  time: 1798051303 + height,
  height,
  number: height,
  hash,
  slot: 1997 + height,
  epoch: 3,
  era: 7,
  epoch_slot: 197 + height,
  slot_leader: POOL_HEX,
  size: txCount ? 324 : 4,
  tx_count: txCount,
  output: "0",
  fees: txCount ? "169505" : "0",
  previous_block: previous,
  next_block: null,
  confirmations: 3,
});

const utxo = (address: string, txHash: string, lovelace: string) => ({ tx_hash: txHash, output_index: 0, address, amount: [{ unit: "lovelace", quantity: lovelace }], data_hash: null, inline_datum: null, reference_script_hash: null, block: BLOCK_356 });

function yaciRoutes(): Record<string, unknown> {
  const fundUtxos = {
    hash: TX_FUND,
    inputs: [{ tx_hash: "2".repeat(64), output_index: 0, address: OTHER_1, amount: [{ unit: "lovelace", policy_id: null, asset_name: "lovelace", quantity: "2999998497307107" }], data_hash: null }],
    outputs: [
      { tx_hash: TX_FUND, output_index: 0, address: ADDR_1, amount: [{ unit: "lovelace", quantity: "1000000000" }], data_hash: null },
      { tx_hash: TX_FUND, output_index: 1, address: OTHER_1, amount: [{ unit: "lovelace", quantity: "2999997497137602" }], data_hash: null },
    ],
  };
  return {
    "/genesis": { active_slots_coefficient: 1.0, update_quorum: 1, max_lovelace_supply: "45000000000000000", network_magic: 42, epoch_length: 600, system_start: 1798049306, slots_per_kes_period: 10000000, slot_length: 1, max_kes_evolutions: 62, security_param: 100 },
    "/epochs/latest/parameters": { min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, key_deposit: "2000000", protocol_major_ver: 11, protocol_minor_ver: 0, max_val_size: "5000", coins_per_utxo_size: "4310", n_opt: 100 },
    "/epochs/latest": { epoch: 3, start_time: 1798051106, end_time: 1798051706, first_block_time: 0, last_block_time: 0, block_count: 0, tx_count: 0, output: "0", fees: "0", active_stake: "0" },
    "/network": { supply: { max: 45000000000000000, circulating: 9001043331895585, treasury: 647989458482, reserves: 35998848671234411 }, stake: { active: 300000000000 } },
    "/blocks/latest": block(356, BLOCK_356, BLOCK_355, 1),
    "/blocks/356": block(356, BLOCK_356, BLOCK_355, 1),
    [`/blocks/${BLOCK_356}`]: block(356, BLOCK_356, BLOCK_355, 1),
    "/blocks/355": block(355, BLOCK_355, BLOCK_354),
    "/blocks/354": block(354, BLOCK_354, null),
    [`/blocks/${BLOCK_356}/txs`]: [{ tx_hash: TX_FUND, block_number: 356, slot: 2353, output_addresses: [ADDR_1, OTHER_1], total_output: 2999998497137602, fee: 169505 }],
    [`/txs/${TX_FUND}`]: { hash: TX_FUND, block_height: 356, slot: 2353, inputs: fundUtxos.inputs, outputs: fundUtxos.outputs, utxo_count: 1, total_output: 2999998497137602, fees: 169505, ttl: 0, invalid: false },
    [`/txs/${TX_FUND}/utxos`]: fundUtxos,
    [`/txs/${TX_FUND}/metadata`]: [{ label: "674", json_metadata: { msg: ["Topup Fund"] } }],
    [`/txs/${TX_FUND}/withdrawals`]: [],
    // Yaci takes a stake address where Blockfrost takes a payment address.
    [`/addresses/${STAKE}/utxos`]: [utxo(ADDR_1, TX_FUND, "1000000000"), utxo(ADDR_2, "3".repeat(64), "5000000")],
    [`/addresses/${ADDR_1}/utxos`]: [utxo(ADDR_1, TX_FUND, "1000000000")],
    [`/addresses/${ADDR_2}/utxos`]: [utxo(ADDR_2, "3".repeat(64), "5000000")],
    [`/addresses/${ADDR_3}/utxos`]: [],
    [`/addresses/${OTHER_STAKE}/utxos`]: [],
    [`/addresses/${OTHER_1}/utxos`]: [],
    [`/addresses/${ADDR_1}/transactions`]: [{ tx_hash: TX_FUND, block_height: 356, block_number: 356, block_time: 1798051659 }],
    [`/addresses/${ADDR_3}/transactions`]: [],
    [`/accounts/${STAKE}`]: { stake_address: STAKE, controlled_amount: 1005000000, withdrawable_amount: 0, pool_id: null },
    [`/accounts/${OTHER_STAKE}`]: { stake_address: OTHER_STAKE, controlled_amount: 0, withdrawable_amount: 1234, pool_id: POOL_HEX },
    "/stake/registrations": [{ address: OTHER_STAKE, slot: 10, tx_hash: "5".repeat(64), cert_index: 0 }],
    "/stake/deregistrations": [],
    "/pools/registrations": [{ block_number: -1, tx_hash: "Genesis", pool_id: POOL_HEX, pledge: 0, cost: 340000000, margin: 0.0, epoch: 0, slot: -1, pool_id_bech32: POOL }],
    "/pools/retirements": [],
    [`/epochs/3/pools/${POOL_HEX}/stake`]: { epoch: 3, pool_hash: POOL_HEX, pool_id: POOL, active_stake: 300000000000 },
    [`/assets/${UNIT}/supply`]: { unit: UNIT, supply: 400 },
    // Newest first, whatever the order asked for.
    [`/assets/${UNIT}/history`]: [
      { tx_hash: TX_BURN, policy: POLICY, asset_name: "DevnetProof", unit: UNIT, quantity: -600, mint_type: "BURN", slot: 2694 },
      { tx_hash: TX_MINT, policy: POLICY, asset_name: "DevnetProof", unit: UNIT, quantity: 1000, mint_type: "MINT", slot: 2610 },
    ],
    [`/txs/${TX_MINT}/metadata`]: [{ label: "721", json_metadata: { [POLICY]: { DevnetProof: { name: "Devnet Proof", ticker: "DVP", decimals: 2 } } } }],
  };
}

type Call = { method: string; path: string; query: Record<string, string> };

/** A `fetch` over recorded Yaci answers: a path it does not have is "No endpoint", as Spring says it. */
function fakeYaci(routes: Record<string, unknown> = yaciRoutes()) {
  const calls: Call[] = [];
  const submits: ((bytes: Uint8Array) => Response | Promise<Response>)[] = [];
  const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fake = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const path = url.pathname.slice(new URL(BASE).pathname.length);
    const query = Object.fromEntries(url.searchParams);
    const method = init?.method ?? "GET";
    calls.push({ method, path, query });
    if (method === "POST" && path === "/tx/submit") {
      const next = submits.shift();
      if (next) return next(init?.body as Uint8Array);
      return json(200, bytesToHex(new Uint8Array(32)));
    }
    if (!(path in routes)) return json(404, { type: "about:blank", title: "Not Found", status: 404, detail: `No endpoint GET /api/v1${path}.`, instance: `/api/v1${path}` });
    const answer = routes[path];
    if (answer === undefined) return json(404, { type: "about:blank", title: "Not Found", status: 404, detail: "Transaction CBOR data not found. Make sure store.transaction.save-cbor=true is enabled." });
    if (Array.isArray(answer)) {
      const count = Math.min(100, Number(query["count"] ?? 100));
      const page = Math.max(1, Number(query["page"] ?? 1));
      return json(200, answer.slice((page - 1) * count, page * count));
    }
    return json(200, answer);
  };
  return { fetch: fake as typeof fetch, calls, submits, routes, count: (path: string) => calls.filter((c) => c.path === path).length };
}

function setup(routes?: Record<string, unknown>) {
  const api = fakeYaci(routes);
  let now = 1_798_051_700_000;
  const chain = createBlockfrostChain({ network: "Preview", devnetMagic: 42, baseUrl: BASE, projectId: "", fetch: api.fetch, now: () => now, sleep: async (ms) => void (now += ms) });
  return { api, chain };
}

// --- the client: a missing route is not a missing thing -----------------------------------------

test("a 404 that says the route is missing is told apart from one that says the chain has no such thing", async () => {
  const { chain, api } = setup();
  assert.equal(await chain.client.get(`/accounts/${STAKE}/utxos`), undefined);
  assert.equal(chain.client.lacksRoute(`/accounts/${STAKE}/utxos`), true);
  // Asked again, it is not asked again: a route does not appear.
  await chain.client.get(`/accounts/${STAKE}/utxos`, { ttl: 1000 });
  await chain.client.get(`/accounts/${STAKE}/utxos`, { ttl: 1000 });
  assert.equal(api.count(`/accounts/${STAKE}/utxos`), 1);

  // Yaci's own "not found" for a thing (a transaction's bytes it did not keep) is the ordinary kind.
  api.routes[`/txs/${TX_FUND}/cbor/hex`] = undefined;
  assert.equal(await chain.client.get(`/txs/${TX_FUND}/cbor/hex`), undefined);
  assert.equal(chain.client.lacksRoute(`/txs/${TX_FUND}/cbor/hex`), false);
});

// --- the network and its rules ----------------------------------------------------------------

test("the devnet is the one the server was told: its magic, its parameters, its slot length", async () => {
  const { chain } = setup();
  assert.deepEqual(await chain.reader.checkNetwork(), { ok: true, value: { magic: 42, local: true } });
  assert.deepEqual(await chain.reader.rules(), {
    params: { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000 },
    keyDeposit: 2_000_000n,
    protocolMajor: 11,
    slotLength: 1,
    systemStart: 1798049306,
  });
  assert.equal(await chain.reader.currentSlot(), 2353);
  assert.equal(await chain.reader.currentEpoch(), 3);
});

// --- accounts ---------------------------------------------------------------------------------

test("a wallet's coins: by stake address through Yaci's own route, never an empty answer taken for an empty wallet", async () => {
  const { chain, api } = setup();
  // Three addresses of one stake key: the batch asks for the whole account at once.
  const held = await chain.accounts.getUtxosBatch([ADDR_1, ADDR_2, ADDR_3]);
  assert.deepEqual([...held].map(([a, u]) => [a, u.map((x) => x.assets[LOVELACE])]), [[ADDR_1, [1_000_000_000n]], [ADDR_2, [5_000_000n]], [ADDR_3, []]]);
  assert.equal(api.count(`/accounts/${STAKE}/utxos`), 1, "asked Blockfrost's way once");
  assert.equal(api.count(`/addresses/${STAKE}/utxos`), 1, "then Yaci's way");

  // From then on Yaci's way straight off, for any stake key.
  assert.deepEqual(await chain.accounts.getStakeUtxos!(OTHER_STAKE), []);
  assert.equal(api.count(`/accounts/${OTHER_STAKE}/utxos`), 0);
});

test("a stake key's addresses: the ones holding a coin now, which is all Yaci can say", async () => {
  const { chain } = setup();
  assert.deepEqual(await chain.accounts.getAccountAddresses(STAKE), [ADDR_1, ADDR_2]);
  assert.deepEqual(await chain.accounts.getAccountAddresses(OTHER_STAKE), []);
});

test("isUsed without /addresses/{a}/total: one transaction is enough", async () => {
  const { chain, api } = setup();
  assert.equal(await chain.accounts.isUsed(ADDR_1), true);
  assert.equal(await chain.accounts.isUsed(ADDR_3), false);
  assert.equal(api.calls.find((c) => c.path === `/addresses/${ADDR_3}/transactions`)?.query["count"], "1");
});

// --- staking ----------------------------------------------------------------------------------

test("a stake account: registered is read from the chain's certificates, the pool id is made bech32", async () => {
  const { chain } = setup();
  assert.deepEqual(await chain.stake.getStakeAccount(STAKE), { rewardAddress: STAKE, registered: false, poolId: null, rewardsLovelace: 0n, delegatedSinceEpoch: null });
  assert.deepEqual(await chain.stake.getStakeAccount(OTHER_STAKE), { rewardAddress: OTHER_STAKE, registered: true, poolId: POOL, rewardsLovelace: 1234n, delegatedSinceEpoch: null });
});

test("registered: the later of a key's registration and deregistration decides", () => {
  const at = (slot: number) => ({ address: STAKE, slot, tx_hash: "0".repeat(64) });
  assert.equal(registeredFrom(STAKE, [], []), false);
  assert.equal(registeredFrom(STAKE, [at(10)], []), true);
  assert.equal(registeredFrom(STAKE, [at(10)], [at(20)]), false);
  assert.equal(registeredFrom(STAKE, [at(30), at(10)], [at(20)]), true);
  assert.equal(registeredFrom(STAKE, [{ ...at(10), address: OTHER_STAKE }], []), false);
});

test("the pool list, from Yaci's pool certificates: no blocks-made count is claimed", async () => {
  const { chain } = setup();
  const pools = await chain.stake.listPools();
  assert.deepEqual(pools, [
    { poolId: POOL, ticker: "", name: "", marginPercent: 0, fixedCostLovelace: 340_000_000n, pledgeLovelace: 0n, liveStakeLovelace: 300_000_000_000n, saturationPercent: 0.33, retiringEpoch: null },
  ]);
  assert.equal(chain.reader.poolBlocks().size, 0);
  assert.equal(poolIdOf(POOL_HEX), POOL);
});

test("pools: the newest registration wins, a retired pool is gone, one that registered again is back", () => {
  const reg = (slot: number, cost: number) => ({ pool_id: POOL_HEX, pledge: 0, cost, margin: 0.05, slot, epoch: 0 });
  assert.equal(poolsOfYaci([reg(5, 1), reg(50, 2)], new Set(), new Map(), null)[0]!.fixed_cost, "2");
  assert.deepEqual([...retiredPools([reg(5, 1)], [{ pool_id: POOL_HEX, retirement_epoch: 2, slot: 9 }], 3)], [POOL_HEX]);
  assert.deepEqual([...retiredPools([reg(5, 1)], [{ pool_id: POOL_HEX, retirement_epoch: 9, slot: 9 }], 3)], [], "not due yet");
  assert.deepEqual([...retiredPools([reg(5, 1), reg(20, 1)], [{ pool_id: POOL_HEX, retirement_epoch: 2, slot: 9 }], 3)], [], "registered again since");
  assert.deepEqual(poolsOfYaci([reg(5, 1)], new Set([POOL_HEX]), new Map(), null), []);
});

// --- assets -----------------------------------------------------------------------------------

test("a token, with no /assets/{unit}: its supply, its mints, and what its mint said about it", async () => {
  const { chain } = setup();
  const info = await chain.assets.describe([UNIT]);
  assert.deepEqual(info.get(UNIT), { unit: UNIT, policyId: POLICY, assetNameHex: UNIT.slice(56), name: "Devnet Proof", ticker: "DVP", decimals: 2, kind: "token", image: null, description: null });
  const asset = await chain.reader.asset(UNIT);
  assert.equal(asset?.quantity, "400");
  assert.equal(asset?.initial_mint_tx_hash, TX_MINT);
  assert.equal(asset?.mint_or_burn_count, 2);
  assert.match(asset?.fingerprint ?? "", /^asset1[0-9a-z]{38}$/);
  // A token nobody minted is not there.
  assert.equal(await chain.reader.asset(`${"ab".repeat(28)}00`), undefined);
  assert.equal((await chain.assets.describe([`${"ab".repeat(28)}00`])).size, 0);
});

test("mint history in either shape; CIP-25 by the token's name or its hex", () => {
  assert.deepEqual(assetHistoryOf([{ tx_hash: "a", quantity: -600, mint_type: "BURN" }, { tx_hash: "b", quantity: "1000", mint_type: "MINT" }, { tx_hash: "c", action: "minted", amount: "7" }]), [
    { tx_hash: "a", action: "burned", amount: "600" },
    { tx_hash: "b", action: "minted", amount: "1000" },
    { tx_hash: "c", action: "minted", amount: "7" },
  ]);
  assert.deepEqual(cip25Of([{ label: "721", json_metadata: { [POLICY]: { "4465766e657450726f6f66": { name: "x" } } } }], POLICY, "4465766e657450726f6f66"), { name: "x" });
  assert.equal(cip25Of([{ label: "674", json_metadata: { msg: ["hi"] } }], POLICY, "00"), null);
  assert.equal(cip25Of(undefined, POLICY, "00"), null);
});

// --- the explorer -----------------------------------------------------------------------------

test("a transaction, from Yaci's shape: the time and epoch from its block, nothing invented", async () => {
  const { chain } = setup();
  const tx = await chain.explorer!.txDetail(TX_FUND);
  assert.ok(tx);
  assert.equal(tx.at, (1798051303 + 356) * 1000);
  assert.equal(tx.epoch, 3);
  assert.equal(tx.block, 356);
  assert.equal(tx.blockHash, BLOCK_356);
  assert.equal(tx.fee, 169_505n);
  assert.equal(tx.kind, "payment");
  assert.deepEqual(tx.mint, {});
  assert.deepEqual(tx.metadata, [{ label: 674, value: { msg: ["Topup Fund"] } }]);
  assert.deepEqual(tx.movement.to, [{ owner: STAKE, label: null, assets: { [LOVELACE]: 1_000_000_000n } }]);
});

test("a transaction's size, kind, deposit and certificates come from its own bytes when Yaci kept them", async () => {
  // A real transaction of ours: register and delegate, built by the project's own builder.
  const credential = { kind: "key" as const, hash: hex28("b0") };
  const built = must(
    buildTx({
      utxos: [{ txHash: TX_FUND, outputIndex: 0, address: ADDR_1, assets: { [LOVELACE]: 1_000_000_000n } }],
      outputs: [],
      changeAddress: ADDR_1,
      certificates: [{ type: "stakeRegistration", credential, deposit: 2_000_000n }, { type: "stakeDelegation", credential, poolKeyHash: POOL_HEX }],
    }),
  );
  const bytes = encodeTx(built.bodyBytes, built.body.requiredSigners.map(() => ({ vkey: "11".repeat(32), signature: "22".repeat(64) })));
  const routes = yaciRoutes();
  const hash = built.hash;
  routes[`/txs/${hash}`] = { hash, block_height: 356, slot: 2353, fees: Number(built.fee), invalid: false };
  routes[`/txs/${hash}/utxos`] = { hash, inputs: [{ tx_hash: TX_FUND, output_index: 0, address: ADDR_1, amount: [{ unit: "lovelace", quantity: "1000000000" }], data_hash: null }], outputs: [{ output_index: 0, address: ADDR_1, amount: [{ unit: "lovelace", quantity: String(1_000_000_000n - 2_000_000n - built.fee) }], data_hash: null }] };
  routes[`/txs/${hash}/cbor/hex`] = { cbor_hex: bytesToHex(bytes) };
  const { chain } = setup(routes);
  const tx = await chain.explorer!.txDetail(hash);
  assert.ok(tx);
  assert.equal(tx.kind, "delegation");
  assert.equal(tx.size, bytes.length);
  assert.equal(tx.size, built.size, "and it is the size the fee was paid for");
  assert.equal(tx.deposit, 2_000_000n);
  assert.deepEqual(tx.certificates, [
    { type: "registration", rewardAddress: STAKE, label: null, poolId: null, poolTicker: null },
    { type: "delegation", rewardAddress: STAKE, label: null, poolId: POOL, poolTicker: null },
  ]);

  // Without the bytes (Yaci's usual case): the certificates are found in its lists of every stake
  // certificate on the chain; the size is not known, and is not claimed.
  delete routes[`/txs/${hash}/cbor/hex`];
  routes["/stake/registrations"] = [{ address: STAKE, slot: 2353, tx_hash: hash, cert_index: 0, deposit: 2000000, type: "STAKE_REGISTRATION" }, ...(routes["/stake/registrations"] as object[])];
  routes["/stake/delegations"] = [{ address: STAKE, pool_id: POOL_HEX, slot: 2353, tx_hash: hash, cert_index: 1 }, { address: OTHER_STAKE, pool_id: POOL_HEX, slot: 10, tx_hash: "5".repeat(64), cert_index: 1 }];
  const bare = await setup(routes).chain.explorer!.txDetail(hash);
  assert.equal(bare?.size, 0);
  assert.equal(bare?.kind, "delegation");
  assert.equal(bare?.deposit, 2_000_000n);
  assert.deepEqual(bare?.certificates, tx.certificates);
  // And a plain payment has none.
  const plain = await setup(routes).chain.explorer!.txDetail(TX_FUND);
  assert.deepEqual(plain?.certificates, []);
  assert.equal(plain?.deposit, 0n);
  // Lists read (and kept a while) before the transaction's block was made cannot have its certificates: they are
  // read again, so a delegation asked about in the second it lands is not called a plain payment.
  const early = { ...routes, "/stake/registrations": (routes["/stake/registrations"] as object[]).slice(1), "/stake/delegations": (routes["/stake/delegations"] as object[]).slice(1) };
  const live = setup(early);
  assert.deepEqual((await live.chain.explorer!.txDetail(TX_FUND))?.certificates, []);
  Object.assign(live.api.routes, { "/stake/registrations": routes["/stake/registrations"], "/stake/delegations": routes["/stake/delegations"], [`/txs/${hash}`]: { ...(routes[`/txs/${hash}`] as object), block_height: 357 }, "/blocks/357": routes["/blocks/356"] });
  assert.ok(routes["/blocks/356"]);
  assert.equal((await live.chain.explorer!.txDetail(hash))?.kind, "delegation");
});

test("a mint is seen without the bytes too: what came out less what went in", () => {
  assert.equal(tokensChanged({ [LOVELACE]: 5n }, { [LOVELACE]: 3n }), 0);
  assert.equal(tokensChanged({ [LOVELACE]: 5n }, { [LOVELACE]: 3n, [UNIT]: 1000n }), 1);
  assert.equal(tokensChanged({ [UNIT]: 600n }, {}), 1);
  assert.equal(tokensChanged({ [UNIT]: 600n }, { [UNIT]: 600n }), 0);
  const raw = { hash: TX_MINT, block_height: 523, slot: 2610, fees: 177645, ttl: 6210, validity_interval_start: 0 };
  const facts = factsFromLists(raw, { registrations: [], deregistrations: [], delegations: [], withdrawals: 0 }, { keyDeposit: 2_000_000n, mintedTokens: 1 });
  const tx = txOfYaci(raw, block(523, "b".repeat(64), null, 1) as never, facts);
  assert.equal(tx.asset_mint_or_burn_count, 1);
  assert.equal(tx.size, 0, "not known without the bytes");
  assert.equal(tx.invalid_hereafter, "6210");
  assert.equal(tx.invalid_before, null);
  assert.equal(tx.fees, "177645");
  assert.equal(tx.block, "b".repeat(64));
  assert.equal(tx.valid_contract, true);
});

test("a mint's own bytes: the policy script's transaction reads back as one token minted", () => {
  const keyHash = hex28("b1");
  const policy = sigAndBeforePolicy(keyHash, 9000);
  const unit = policyIdOf(policy) + "4465766e657450726f6f66";
  const built = must(buildTx({ utxos: [{ txHash: TX_FUND, outputIndex: 0, address: ADDR_1, assets: { [LOVELACE]: 1_000_000_000n } }], outputs: [], changeAddress: ADDR_1, mint: { [unit]: 1000n }, nativeScripts: [policy], extraSigners: [keyHash], ttl: 5000 }));
  const bytes = encodeTx(built.bodyBytes, [{ vkey: "11".repeat(32), signature: "22".repeat(64) }], { nativeScripts: [policy] });
  const facts = factsFromBytes(bytes, { keyDeposit: 2_000_000n, networkId: 0 });
  assert.ok(facts);
  const tx = txOfYaci({ hash: built.hash, block_height: 1, slot: 1, fees: Number(built.fee), ttl: 5000 }, block(1, "b".repeat(64), null, 1) as never, facts);
  assert.equal(tx.asset_mint_or_burn_count, 1);
  assert.equal(tx.size, built.size);
  assert.equal(tx.invalid_hereafter, "5000");
  assert.deepEqual(certificatesOf(must(inspectTx(bytes)), 0), []);
  assert.equal(factsFromBytes(undefined, { keyDeposit: 2_000_000n, networkId: 0 }), undefined);
  assert.equal(factsFromBytes(new Uint8Array([1, 2, 3]), { keyDeposit: 2_000_000n, networkId: 0 }), undefined);
});

test("blocks: the ones before, by number, where there is no /previous; a block's maker from its key hash; its transactions from rows", async () => {
  const { chain, api } = setup();
  const latest = await chain.explorer!.latestBlocks(3, 0);
  assert.deepEqual(latest.blocks.map((b) => [b.number, b.hash]), [[356, BLOCK_356], [355, BLOCK_355], [354, BLOCK_354]]);
  assert.equal(latest.total, 357);
  assert.deepEqual(latest.blocks[0]!.madeBy, { poolId: POOL, ticker: "" });
  assert.equal(api.count(`/blocks/${BLOCK_356}/previous`), 1);

  const detail = await chain.explorer!.blockDetail("356");
  assert.deepEqual(detail?.txs.map((t) => t.hash), [TX_FUND]);
  assert.deepEqual((await chain.explorer!.latestTxs(5, 0)).txs.map((t) => t.hash), [TX_FUND]);

  assert.deepEqual(blockTxHashes(["a", { tx_hash: "b" }]), ["a", "b"]);
  assert.deepEqual(blockTxHashes(undefined), []);
  assert.equal(poolIdOfLeader(POOL_HEX), POOL);
  assert.equal(poolIdOfLeader(POOL), POOL);
  assert.equal(poolIdOfLeader("ShelleyGenesis-1a2b"), null);
  assert.equal(poolIdOfLeader(null), null);
});

test("an address and the chain as a whole: counted where Yaci has no total; the stake it does report, not a zero", async () => {
  const { chain } = setup();
  const address = await chain.explorer!.addressDetail(ADDR_1, 5);
  assert.equal(address?.txCount, 1);
  assert.equal(address?.used, true);
  assert.deepEqual(address?.balance, { [LOVELACE]: 1_000_000_000n });
  const summary = await chain.explorer!.chainSummary();
  assert.equal(summary.stakedLovelace, 300_000_000_000n);
  assert.equal(summary.circulatingLovelace, 9_001_043_331_895_585n);
  assert.equal(summary.epochLengthSeconds, 600);
  assert.deepEqual(summary.tip, { block: 356, slot: 2353, at: 1798051659000 });
  // What Yaci has no route for is empty, not an error.
  assert.deepEqual(await chain.explorer!.assetList(), []);
  assert.deepEqual(await chain.explorer!.search(POLICY), []);
});

// --- submitting -------------------------------------------------------------------------------

/** A payment of ours, signed with a made-up key: the bytes are a real transaction, which is all the adapter reads. */
function ourTx(): { bytes: Uint8Array; hash: string } {
  const built = must(buildTx({ utxos: [{ txHash: TX_FUND, outputIndex: 0, address: ADDR_1, assets: { [LOVELACE]: 1_000_000_000n } }], outputs: [{ address: ADDR_2, assets: { [LOVELACE]: 5_000_000n } }], changeAddress: ADDR_1 }));
  return { bytes: encodeTx(built.bodyBytes, [{ vkey: "11".repeat(32), signature: "22".repeat(64) }]), hash: built.hash };
}

const ALREADY = JSON.stringify({ contents: { contents: { contents: { era: "ShelleyBasedEraConway", error: ['ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"'], kind: "ShelleyTxValidationError" }, tag: "TxValidationErrorInCardanoMode" }, tag: "TxCmdTxSubmitValidationError" }, tag: "TxSubmitFail" });
const text = (status: number, body: string): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("submitting: a first try that got no answer and a second that says \"already spent\" is our own transaction, if the chain has it", async () => {
  const { chain, api } = setup();
  const { bytes, hash } = ourTx();
  api.routes[`/txs/${hash}`] = { hash, block_height: 356, slot: 2353, fees: 169285 };
  api.submits.push(() => new Response("", { status: 504 }), () => text(400, ALREADY));
  assert.deepEqual(await chain.submitter!.submitTx(bytes), { ok: true, value: { txHash: hash } });
});

test("submitting: the same answer when the chain does not have it is \"may have been sent\", never \"refused\"", async () => {
  const { chain, api } = setup();
  const { bytes, hash } = ourTx();
  api.submits.push(() => new Response("", { status: 504 }), () => text(400, ALREADY));
  const sent = await chain.submitter!.submitTx(bytes);
  assert.equal(sent.ok, false);
  assert.equal(sent.ok ? "" : sent.error.code, "PROVIDER_ERROR");
  assert.match(sent.ok ? "" : sent.error.message, /may have been sent/);
  assert.equal(sent.ok ? "" : (sent.error.details as { txHash?: string }).txHash, hash);
});

test("submitting: refused on the first try is refused, in the ledger's own words", async () => {
  const { chain, api } = setup();
  const { bytes } = ourTx();
  api.submits.push(() => text(400, ALREADY));
  const spent = await chain.submitter!.submitTx(bytes);
  assert.equal(spent.ok ? "" : spent.error.code, "INVALID_REQUEST");
  assert.equal(spent.ok ? "" : spent.error.message, 'the network refused the transaction: ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"');

  const fee = JSON.stringify({ contents: { contents: { contents: { era: "ShelleyBasedEraConway", error: ["ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO (Mismatch {mismatchSupplied = Coin 1, mismatchExpected = Coin 169285})))"], kind: "ShelleyTxValidationError" } } } });
  api.submits.push(() => text(400, fee));
  const low = await chain.submitter!.submitTx(bytes);
  assert.match(low.ok ? "" : low.error.message, /^the network refused the transaction: ConwayUtxowFailure \(UtxoFailure \(FeeTooSmallUTxO/);
});

test("the ledger's words are dug out of the submit API's wrapping, and only they", () => {
  assert.equal(ledgerErrorOf(ALREADY), 'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"');
  assert.equal(ledgerErrorOf({ error: "Bad Request", message: "x" }), undefined, "Blockfrost's status word is not a reason");
  // As Yaci Store 0.12.0 really answers POST /tx/submit (captured from a devnet): the submit API's answer, as text, inside its own.
  const captured = { status_code: 400, error: "400 BAD_REQUEST", message: '{"contents":{"contents":{"contents":{"era":"ShelleyBasedEraConway","error":["ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO Mismatch (RelGTEQ) {supplied: Coin 169240, expected: Coin 169241}))"],"kind":"ShelleyTxValidationError"},"tag":"TxValidationErrorInCardanoMode"},"tag":"TxCmdTxSubmitValidationError"},"tag":"TxSubmitFail"}' };
  assert.equal(ledgerErrorOf(captured), "ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO Mismatch (RelGTEQ) {supplied: Coin 169240, expected: Coin 169241}))");
  assert.equal(ledgerErrorOf(JSON.stringify(captured)), ledgerErrorOf(captured));
  assert.equal(ledgerErrorOf({ status_code: 400, error: "400 BAD_REQUEST", message: "{not json" }), undefined);
  assert.equal(ledgerErrorOf("not json"), undefined);
  assert.equal(ledgerErrorOf({ message: "x" }), undefined);
  assert.equal(saysAlreadySpent("All inputs are spent."), true);
  assert.equal(saysAlreadySpent("FeeTooSmallUTxO"), false);
  assert.deepEqual(txBytesOf({ cbor_hex: "84a0" }), new Uint8Array([0x84, 0xa0]));
  assert.deepEqual(txBytesOf("84A0"), new Uint8Array([0x84, 0xa0]));
  assert.equal(txBytesOf({ detail: "not found" }), undefined);
  assert.equal(txBytesOf("xyz"), undefined);
});
