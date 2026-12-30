// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A small, consistent chain in the JSON shapes Blockfrost's API documents
// (https://docs.blockfrost.io — the OpenAPI schemas `tx_content`,
// `tx_content_utxo`, `account_content`, `address_utxo_content`,
// `pool_list_extended`, `asset`, `block_content`, `epoch_content`, …), and a
// `fetch` that serves it: paged with ?count&page, reversed by ?order=desc,
// 404 with the API's error body for what is not there.
//
// Written by hand from the documented shapes; no field here is invented, and
// none of it is a real person's data: the keys are made-up bytes, and the
// addresses are derived from them on the test network (network id 0).
//
// The story: Nadia pays Bob 42.44 ADA (TX_PAY, block 100); Bob mints 1000
// STAR (TX_MINT, block 99); Bob registers his stake key and delegates to the
// ALFA pool (TX_STAKE, block 98).

import { encodeBaseAddress, encodeEnterpriseAddress, encodeRewardAddress } from "../../core/address.ts";

const hex28 = (byte: string): string => byte.repeat(28);
const must = <T>(r: { ok: true; value: T } | { ok: false; error: Error }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

export const BOB_STAKE = must(encodeRewardAddress(0, hex28("b0")));
export const BOB_1 = must(encodeBaseAddress(0, hex28("b1"), hex28("b0")));
export const BOB_2 = must(encodeBaseAddress(0, hex28("b2"), hex28("b0")));
export const BOB_3 = must(encodeBaseAddress(0, hex28("b3"), hex28("b0")));
/** An enterprise address of Bob's: no stake part, so no stake query finds it. */
export const BOB_ENTERPRISE = must(encodeEnterpriseAddress(0, hex28("b4")));
export const NADIA_STAKE = must(encodeRewardAddress(0, hex28("a0")));
export const NADIA_1 = must(encodeBaseAddress(0, hex28("a1"), hex28("a0")));
/** An address the chain has never seen. */
export const NOBODY = must(encodeBaseAddress(0, hex28("c1"), hex28("c0")));
export const NOBODY_STAKE = must(encodeRewardAddress(0, hex28("c0")));

export const POLICY = "d".repeat(56);
export const STAR = `${POLICY}53544152`; // "STAR"
export const STAR_FINGERPRINT = "asset1star00000000000000000000000000000000000";
export const POOL_ALFA = "pool1alfa00000000000000000000000000000000000000000000000";
export const POOL_BETA = "pool1beta00000000000000000000000000000000000000000000000";

export const TX_PAY = "1".repeat(64);
export const TX_MINT = "2".repeat(64);
export const TX_STAKE = "3".repeat(64);
export const TX_OLD = "4".repeat(64);
export const BLOCK_100 = "a".repeat(63) + "0";
export const BLOCK_99 = "9".repeat(64);
export const BLOCK_98 = "8".repeat(64);

/** Block 100's time, in seconds. */
export const T100 = 1_766_000_000;

const ada = (lovelace: number | string) => ({ unit: "lovelace", quantity: String(lovelace) });

const block = (height: number, hash: string, txCount: number, previous: string | null, next: string | null, fees: string | null) => ({
  time: T100 - (100 - height) * 20,
  height,
  hash,
  slot: 2000 + (height - 100) * 20,
  epoch: 7,
  epoch_slot: 400 + (height - 100) * 20,
  slot_leader: height % 2 === 0 ? POOL_ALFA : POOL_BETA,
  size: txCount === 0 ? 4 : 426 * txCount,
  tx_count: txCount,
  output: txCount === 0 ? null : "1664454750",
  fees,
  block_vrf: "vrf_vk1hpnf7ytfvtq7h5ns5zcqg6yxrjg34kkfj5njmgs8hjxtfle6qrnsash3xy",
  op_cert: "6e965ee09632519948258f8ba7a2e8fbd84db91ede232ef85046ccf61988bd58",
  op_cert_counter: "9",
  previous_block: previous,
  next_block: next,
  confirmations: 100 - height,
});

const tx = (hash: string, blockHash: string, height: number, over: Record<string, unknown> = {}) => ({
  hash,
  block: blockHash,
  block_height: height,
  block_time: T100 - (100 - height) * 20,
  slot: 2000 + (height - 100) * 20,
  index: 0,
  output_amount: [ada("1664454750")],
  fees: "174345",
  deposit: "0",
  size: 426,
  invalid_before: null,
  invalid_hereafter: "56051594",
  utxo_count: 3,
  withdrawal_count: 0,
  mir_cert_count: 0,
  delegation_count: 0,
  stake_cert_count: 0,
  pool_update_count: 0,
  pool_retire_count: 0,
  asset_mint_or_burn_count: 0,
  redeemer_count: 0,
  valid_contract: true,
  ...over,
});

const BLOCKS = [block(98, BLOCK_98, 1, "7".repeat(64), BLOCK_99, "180000"), block(99, BLOCK_99, 1, BLOCK_98, BLOCK_100, "190000"), block(100, BLOCK_100, 1, BLOCK_99, null, "174345")];

const utxo = (address: string, txHash: string, index: number, amount: unknown[], blockHash: string) => ({
  address,
  tx_hash: txHash,
  tx_index: index,
  output_index: index,
  amount,
  block: blockHash,
  data_hash: null,
  inline_datum: null,
  reference_script_hash: null,
});

const BOB_UTXOS = [
  utxo(BOB_1, TX_PAY, 0, [ada(42_440_000)], BLOCK_100),
  utxo(BOB_2, TX_MINT, 0, [ada(8_000_000), { unit: STAR, quantity: "1000" }], BLOCK_99),
  utxo(BOB_3, TX_STAKE, 0, [ada(5_820_000)], BLOCK_98),
];

const NOT_FOUND = { status_code: 404, error: "Not Found", message: "The requested component has not been found." };

/** path → the JSON a GET answers with. Lists are oldest first, as the API's default order is. */
export function fixtureRoutes(): Record<string, unknown> {
  const routes: Record<string, unknown> = {
    "/health": { is_healthy: true },
    "/genesis": {
      active_slots_coefficient: 0.05,
      update_quorum: 5,
      max_lovelace_supply: "45000000000000000",
      network_magic: 1,
      epoch_length: 432000,
      system_start: 1654041600,
      slots_per_kes_period: 129600,
      slot_length: 1,
      max_kes_evolutions: 62,
      security_param: 2160,
    },
    "/network": {
      supply: { max: "45000000000000000", total: "32890715183299160", circulating: "32412601976210393", locked: "125006953355", treasury: "98635632000000", reserves: "12109284816700840" },
      stake: { live: "23204950463991654", active: "22210233523456321" },
    },
    "/epochs/latest": {
      epoch: 7,
      start_time: T100 - 216_000,
      end_time: T100 + 216_000,
      first_block_time: T100 - 215_990,
      last_block_time: T100,
      block_count: 10_800,
      tx_count: 2_041,
      output: "7849943934049314",
      fees: "4203312194",
      active_stake: "784953934049314",
    },
    "/blocks/latest": BLOCKS[2],
    [`/blocks/${BLOCK_100}/previous`]: [BLOCKS[0], BLOCKS[1]],
    [`/blocks/${BLOCK_99}/previous`]: [BLOCKS[0]],
    [`/blocks/${BLOCK_100}/txs`]: [TX_PAY],
    [`/blocks/${BLOCK_99}/txs`]: [TX_MINT],
    [`/blocks/${BLOCK_98}/txs`]: [TX_STAKE],

    [`/txs/${TX_PAY}`]: tx(TX_PAY, BLOCK_100, 100),
    [`/txs/${TX_PAY}/utxos`]: {
      hash: TX_PAY,
      inputs: [
        { address: NADIA_1, amount: [ada(100_000_000)], tx_hash: TX_OLD, output_index: 1, collateral: false, reference: false, data_hash: null, inline_datum: null, reference_script_hash: null },
        // A reference input and a collateral input: read and pledged, not spent.
        { address: NOBODY, amount: [ada(9_000_000)], tx_hash: TX_OLD, output_index: 5, collateral: false, reference: true, data_hash: null, inline_datum: null, reference_script_hash: null },
        { address: NADIA_1, amount: [ada(5_000_000)], tx_hash: TX_OLD, output_index: 6, collateral: true, reference: false, data_hash: null, inline_datum: null, reference_script_hash: null },
      ],
      outputs: [
        { address: BOB_1, amount: [ada(42_440_000)], output_index: 0, collateral: false, data_hash: null, inline_datum: null, reference_script_hash: null, consumed_by_tx: null },
        { address: NADIA_1, amount: [ada(57_385_655)], output_index: 1, collateral: false, data_hash: null, inline_datum: null, reference_script_hash: null, consumed_by_tx: "5".repeat(64) },
      ],
    },
    [`/txs/${TX_PAY}/metadata`]: [{ label: "674", json_metadata: { msg: ["for the bike"] } }],

    [`/txs/${TX_MINT}`]: tx(TX_MINT, BLOCK_99, 99, { fees: "190000", asset_mint_or_burn_count: 1, output_amount: [ada(8_000_000), { unit: STAR, quantity: "1000" }] }),
    [`/txs/${TX_MINT}/utxos`]: {
      hash: TX_MINT,
      inputs: [{ address: BOB_2, amount: [ada(8_190_000)], tx_hash: TX_OLD, output_index: 2, collateral: false, reference: false, data_hash: null, inline_datum: null, reference_script_hash: null }],
      outputs: [{ address: BOB_2, amount: [ada(8_000_000), { unit: STAR, quantity: "1000" }], output_index: 0, collateral: false, data_hash: null, inline_datum: null, reference_script_hash: null, consumed_by_tx: null }],
    },
    [`/txs/${TX_MINT}/metadata`]: [],

    [`/txs/${TX_STAKE}`]: tx(TX_STAKE, BLOCK_98, 98, { fees: "180000", deposit: "2000000", stake_cert_count: 1, delegation_count: 1, withdrawal_count: 1 }),
    [`/txs/${TX_STAKE}/utxos`]: {
      hash: TX_STAKE,
      inputs: [{ address: BOB_3, amount: [ada(8_000_000)], tx_hash: TX_OLD, output_index: 3, collateral: false, reference: false, data_hash: null, inline_datum: null, reference_script_hash: null }],
      outputs: [{ address: BOB_3, amount: [ada(5_820_000)], output_index: 0, collateral: false, data_hash: null, inline_datum: null, reference_script_hash: null, consumed_by_tx: null }],
    },
    [`/txs/${TX_STAKE}/stakes`]: [{ cert_index: 0, address: BOB_STAKE, registration: true }],
    [`/txs/${TX_STAKE}/delegations`]: [{ index: 1, cert_index: 1, address: BOB_STAKE, pool_id: POOL_ALFA, active_epoch: 9 }],
    [`/txs/${TX_STAKE}/withdrawals`]: [{ address: BOB_STAKE, amount: "0" }],
    [`/txs/${TX_STAKE}/metadata`]: [],

    [`/accounts/${BOB_STAKE}`]: {
      stake_address: BOB_STAKE,
      active: true,
      active_epoch: 7,
      controlled_amount: "56260000",
      rewards_sum: "319154618165",
      withdrawals_sum: "12125369253",
      reserves_sum: "0",
      treasury_sum: "0",
      withdrawable_amount: "1234567",
      pool_id: POOL_ALFA,
    },
    [`/accounts/${BOB_STAKE}/addresses`]: [{ address: BOB_1 }, { address: BOB_2 }, { address: BOB_3 }],
    [`/accounts/${BOB_STAKE}/utxos`]: BOB_UTXOS,
    [`/accounts/${BOB_STAKE}/delegations`]: [{ active_epoch: 9, tx_hash: TX_STAKE, amount: "8000000", pool_id: POOL_ALFA }],
    [`/accounts/${BOB_STAKE}/registrations`]: [{ tx_hash: TX_STAKE, action: "registered" }],
    [`/accounts/${BOB_STAKE}/addresses/total`]: { stake_address: BOB_STAKE, received_sum: [ada(64_630_000)], sent_sum: [ada(16_190_000)], tx_count: 3 },
    // Nadia: seen on chain, never registered a stake key.
    [`/accounts/${NADIA_STAKE}`]: {
      stake_address: NADIA_STAKE,
      active: false,
      active_epoch: null,
      controlled_amount: "57385655",
      rewards_sum: "0",
      withdrawals_sum: "0",
      reserves_sum: "0",
      treasury_sum: "0",
      withdrawable_amount: "0",
      pool_id: null,
    },
    [`/accounts/${NADIA_STAKE}/addresses`]: [{ address: NADIA_1 }],
    [`/accounts/${NADIA_STAKE}/utxos`]: [utxo(NADIA_1, TX_PAY, 1, [ada(57_385_655)], BLOCK_100)],

    [`/addresses/${BOB_1}/utxos`]: [BOB_UTXOS[0]],
    [`/addresses/${BOB_2}/utxos`]: [BOB_UTXOS[1]],
    [`/addresses/${BOB_3}/utxos`]: [BOB_UTXOS[2]],
    [`/addresses/${BOB_ENTERPRISE}/utxos`]: [utxo(BOB_ENTERPRISE, TX_OLD, 4, [ada(15_000_000)], "7".repeat(64))],
    [`/addresses/${NADIA_1}/utxos`]: [utxo(NADIA_1, TX_PAY, 1, [ada(57_385_655)], BLOCK_100)],
    [`/addresses/${BOB_1}/total`]: { address: BOB_1, received_sum: [ada(42_440_000)], sent_sum: [], tx_count: 1 },
    [`/addresses/${BOB_2}/total`]: { address: BOB_2, received_sum: [ada(16_190_000)], sent_sum: [ada(8_190_000)], tx_count: 2 },
    [`/addresses/${BOB_ENTERPRISE}/total`]: { address: BOB_ENTERPRISE, received_sum: [ada(15_000_000)], sent_sum: [], tx_count: 1 },
    [`/addresses/${BOB_1}/transactions`]: [{ tx_hash: TX_PAY, tx_index: 0, block_height: 100, block_time: T100 }],
    [`/addresses/${BOB_2}/transactions`]: [{ tx_hash: TX_MINT, tx_index: 0, block_height: 99, block_time: T100 - 20 }],
    [`/addresses/${BOB_3}/transactions`]: [{ tx_hash: TX_STAKE, tx_index: 0, block_height: 98, block_time: T100 - 40 }],

    "/pools/extended": [
      {
        pool_id: POOL_ALFA,
        hex: "0f292fcaa02b8b2f9b3c8f9fd8e0bb21abedb692a6d5058df3ef2735",
        active_stake: "4200000000",
        live_stake: "6900000000",
        live_saturation: 0.93,
        blocks_minted: 69,
        declared_pledge: "5000000000",
        margin_cost: 0.05,
        fixed_cost: "340000000",
        metadata: { hash: "47c0c68cb57f4a5b4a87bad896fc274678e7aea98e200fa14a1cb40c0cab1d8c", url: "https://alfa.example/poolmeta.json", ticker: "ALFA", name: "Alfa Pool", description: "The best pool ever", homepage: "https://alfa.example/" },
      },
      // A pool that published no metadata.
      { pool_id: POOL_BETA, hex: "b1".repeat(28), active_stake: "100", live_stake: "200", live_saturation: 1.07, blocks_minted: 3, declared_pledge: "1000000", margin_cost: 0.0125, fixed_cost: "170000000", metadata: null },
    ],
    "/pools/retiring": [{ pool_id: POOL_BETA, epoch: 12 }],

    [`/assets/${STAR}`]: {
      asset: STAR,
      policy_id: POLICY,
      asset_name: "53544152",
      fingerprint: STAR_FINGERPRINT,
      quantity: "1000",
      initial_mint_tx_hash: TX_MINT,
      mint_or_burn_count: 1,
      onchain_metadata: { name: "Star (on chain)", image: "ipfs://QmVGuPgXg2qXfv4YUdwY4QyK8eJhQzGVenV9p8feraqMH", description: ["A test ", "token."] },
      onchain_metadata_standard: "CIP25v1",
      onchain_metadata_extra: null,
      metadata: { name: "Star", description: "A test token.", ticker: "STAR", url: "https://star.example/", logo: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk", decimals: 2 },
    },
    [`/assets/${STAR}/addresses`]: [{ address: BOB_2, quantity: "1000" }],
    [`/assets/${STAR}/history`]: [{ tx_hash: TX_MINT, action: "minted", amount: "1000" }],
    [`/assets/${STAR}/transactions`]: [{ tx_hash: TX_MINT, tx_index: 0, block_height: 99, block_time: T100 - 20 }],
    "/assets": [{ asset: STAR, quantity: "1000" }],
    [`/assets/policy/${POLICY}`]: [{ asset: STAR, quantity: "1000" }],
  };
  for (const b of BLOCKS) {
    routes[`/blocks/${b.hash}`] = b;
    routes[`/blocks/${b.height}`] = b;
  }
  return routes;
}

export type FakeCall = { method: string; path: string; query: Record<string, string>; headers: Record<string, string>; body: Uint8Array | null };

export type FakeApi = {
  fetch: typeof fetch;
  calls: FakeCall[];
  /** Paths asked for, with repeats: `count("/blocks/latest")`. */
  count(path: string): number;
  /** Answer the next request to `path` with this instead (a status and a body), once. */
  failNext(path: string, status: number, body?: unknown, headers?: Record<string, string>): void;
  routes: Record<string, unknown>;
};

/** A `fetch` over the fixture: GETs by path, lists paged and ordered as the API does. */
export function fakeBlockfrost(base = "https://cardano-preprod.blockfrost.io/api/v0", routes: Record<string, unknown> = fixtureRoutes()): FakeApi {
  const calls: FakeCall[] = [];
  const failures = new Map<string, { status: number; body: unknown; headers: Record<string, string> }[]>();
  const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
    new Response(body === undefined ? "" : JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

  const fake = async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const root = new URL(base);
    if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return json(404, NOT_FOUND);
    const path = url.pathname.slice(root.pathname.replace(/\/+$/, "").length);
    const query = Object.fromEntries(url.searchParams);
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v]));
    const method = init?.method ?? "GET";
    const body = init?.body instanceof Uint8Array ? init.body : null;
    calls.push({ method, path, query, headers, body });

    const failure = failures.get(path)?.shift();
    if (failure) return json(failure.status, failure.body, failure.headers);

    if (method === "POST" && path === "/tx/submit") {
      if (headers["content-type"] !== "application/cbor") return json(400, { status_code: 400, error: "Bad Request", message: "Invalid Content-Type" });
      // A transaction whose first byte is not a CBOR array of four is refused, as a node would refuse it.
      if (!body || body[0] !== 0x84) return json(400, { status_code: 400, error: "Bad Request", message: '"transaction read error RawCborDecodeError [DecoderErrorDeserialiseFailure \\"Byron Tx\\" (DeserialiseFailure 0 \\"Size mismatch when decoding Object / Array.\\")]"' });
      return json(200, "6".repeat(64));
    }
    if (!(path in routes)) return json(404, NOT_FOUND);
    let answer = routes[path];
    if (Array.isArray(answer)) {
      let rows = [...answer];
      if (query["order"] === "desc") rows.reverse();
      const count = Math.min(100, Number(query["count"] ?? 100));
      const page = Number(query["page"] ?? 1);
      // "The blocks before this one" are the nearest ones, oldest first.
      rows = path.endsWith("/previous") ? rows.slice(-count) : rows.slice((page - 1) * count, page * count);
      answer = rows;
    }
    return json(200, answer);
  };
  return {
    fetch: fake as typeof fetch,
    calls,
    count: (path) => calls.filter((c) => c.path === path).length,
    failNext: (path, status, body, headers = {}) => failures.set(path, [...(failures.get(path) ?? []), { status, body, headers }]),
    routes,
  };
}
