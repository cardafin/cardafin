// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The JSON this adapter reads, as Blockfrost's OpenAPI documents it
// (https://docs.blockfrost.io). Only the fields used are listed; every one
// here is in the documented schema — nothing is invented. Amounts are
// decimal strings; times are seconds.

import type { Assets } from "../../core/assets.ts";
import type { Utxo } from "../../core/types.ts";

export type BfAmount = { unit: string; quantity: string };

/** GET /addresses/{address} */
export type BfAddress = { address: string; amount: BfAmount[]; stake_address: string | null; type: "byron" | "shelley"; script: boolean };

/** GET /addresses/{address}/total */
export type BfAddressTotal = { address: string; received_sum: BfAmount[]; sent_sum: BfAmount[]; tx_count: number };

/** GET /addresses/{address}/utxos and /accounts/{stake_address}/utxos */
export type BfUtxo = { address: string; tx_hash: string; output_index: number; amount: BfAmount[]; block: string; data_hash: string | null; inline_datum: string | null; reference_script_hash: string | null };

/** GET /addresses/{address}/transactions and /assets/{asset}/transactions */
export type BfTxRef = { tx_hash: string; tx_index: number; block_height: number; block_time: number };

/** GET /accounts/{stake_address} */
export type BfAccount = {
  stake_address: string;
  active: boolean;
  active_epoch: number | null;
  controlled_amount: string;
  rewards_sum: string;
  withdrawals_sum: string;
  reserves_sum: string;
  treasury_sum: string;
  withdrawable_amount: string;
  pool_id: string | null;
  /** Conway: who votes for the account ("drep1…", "drep_always_abstain", "drep_always_no_confidence"), or null. Older answers leave it out. */
  drep_id?: string | null;
};

/** GET /accounts/{stake_address}/addresses */
export type BfAccountAddress = { address: string };

/** GET /accounts/{stake_address}/delegations */
export type BfAccountDelegation = { active_epoch: number; tx_hash: string; amount: string; pool_id: string };

/** GET /accounts/{stake_address}/registrations */
export type BfAccountRegistration = { tx_hash: string; action: "registered" | "deregistered" };

/** GET /pools/extended */
export type BfPoolExtended = {
  pool_id: string;
  hex: string;
  active_stake: string;
  live_stake: string;
  live_saturation: number;
  blocks_minted: number;
  declared_pledge: string;
  margin_cost: number;
  fixed_cost: string;
  metadata?: { hash: string | null; url: string | null; ticker: string | null; name: string | null; description: string | null; homepage: string | null } | null;
};

/** GET /pools/retiring */
export type BfPoolRetiring = { pool_id: string; epoch: number };

/** GET /pools/{pool_id}/delegators */
export type BfPoolDelegator = { address: string; live_stake: string };

/** GET /assets/{asset} */
export type BfAsset = {
  asset: string;
  policy_id: string;
  asset_name: string | null;
  fingerprint: string;
  quantity: string;
  initial_mint_tx_hash: string;
  mint_or_burn_count: number;
  onchain_metadata: Record<string, unknown> | null;
  onchain_metadata_standard?: string | null;
  metadata: { name: string; description: string; ticker: string | null; url: string | null; logo: string | null; decimals: number | null } | null;
};

/** GET /assets and /assets/policy/{policy_id} */
export type BfAssetRow = { asset: string; quantity: string };

/** GET /assets/{asset}/addresses */
export type BfAssetAddress = { address: string; quantity: string };

/** GET /assets/{asset}/history */
export type BfAssetHistory = { tx_hash: string; action: "minted" | "burned"; amount: string };

/** GET /blocks/latest, /blocks/{hash_or_number}, /blocks/{hash_or_number}/previous */
export type BfBlock = {
  time: number;
  height: number | null;
  hash: string;
  slot: number | null;
  epoch: number | null;
  epoch_slot: number | null;
  slot_leader: string;
  size: number;
  tx_count: number;
  output: string | null;
  fees: string | null;
  previous_block: string | null;
  next_block: string | null;
  confirmations: number;
};

/** GET /epochs/latest */
export type BfEpoch = { epoch: number; start_time: number; end_time: number; first_block_time: number; last_block_time: number; block_count: number; tx_count: number; output: string; fees: string; active_stake: string | null };

/** GET /genesis */
export type BfGenesis = { active_slots_coefficient: number; update_quorum: number; max_lovelace_supply: string; network_magic: number; epoch_length: number; system_start: number; slots_per_kes_period: number; slot_length: number; max_kes_evolutions: number; security_param: number };

/** GET /epochs/latest/parameters. Numbers come as numbers from some readers and as decimal strings from others. */
export type BfParameters = {
  epoch?: number;
  min_fee_a: number | string;
  min_fee_b: number | string;
  max_tx_size: number | string;
  key_deposit: string | number;
  protocol_major_ver: number | string;
  max_val_size: string | number | null;
  coins_per_utxo_size: string | number | null;
};

/** GET /network */
export type BfNetwork = { supply: { max: string; total: string; circulating: string; locked: string; treasury: string; reserves: string }; stake: { live: string; active: string } };

/** GET /txs/{hash} */
export type BfTx = {
  hash: string;
  block: string;
  block_height: number;
  block_time: number;
  slot: number;
  index: number;
  output_amount: BfAmount[];
  fees: string;
  deposit: string;
  size: number;
  invalid_before: string | null;
  invalid_hereafter: string | null;
  utxo_count: number;
  withdrawal_count: number;
  mir_cert_count: number;
  delegation_count: number;
  stake_cert_count: number;
  pool_update_count: number;
  pool_retire_count: number;
  asset_mint_or_burn_count: number;
  redeemer_count: number;
  valid_contract: boolean;
};

/** GET /txs/{hash}/utxos */
export type BfTxUtxos = {
  hash: string;
  inputs: { address: string; amount: BfAmount[]; tx_hash: string; output_index: number; collateral: boolean; reference?: boolean; data_hash: string | null }[];
  outputs: { address: string; amount: BfAmount[]; output_index: number; collateral: boolean; data_hash: string | null; consumed_by_tx?: string | null }[];
};

/** GET /txs/{hash}/stakes */
export type BfTxStake = { cert_index: number; address: string; registration: boolean };

/** GET /txs/{hash}/delegations */
export type BfTxDelegation = { cert_index: number; address: string; pool_id: string; active_epoch: number };

/** GET /txs/{hash}/withdrawals */
export type BfTxWithdrawal = { address: string; amount: string };

/** GET /txs/{hash}/metadata */
export type BfTxMetadata = { label: string; json_metadata: unknown };

// --- mapping ---------------------------------------------------------------------------

export function assetsOf(amount: readonly BfAmount[] | undefined): Assets {
  const out: Assets = {};
  for (const a of amount ?? []) {
    const q = BigInt(a.quantity);
    if (q !== 0n) out[a.unit] = (out[a.unit] ?? 0n) + q;
  }
  return out;
}

export function utxoOf(u: Pick<BfUtxo, "address" | "tx_hash" | "output_index" | "amount"> & { inline_datum?: string | null }): Utxo {
  // A coin with an inline datum (a contract's pay-out is marked with one) is a coin like any other, and keeps its datum.
  return { txHash: u.tx_hash, outputIndex: u.output_index, address: u.address, assets: assetsOf(u.amount), ...(typeof u.inline_datum === "string" && u.inline_datum !== "" ? { inlineDatum: u.inline_datum } : {}) };
}

/** A decimal string, or anything else, as lovelace; 0 for what is not a number. */
export function big(value: unknown): bigint {
  try {
    return typeof value === "string" && /^-?\d+$/.test(value) ? BigInt(value) : typeof value === "number" && Number.isInteger(value) ? BigInt(value) : 0n;
  } catch {
    return 0n;
  }
}
