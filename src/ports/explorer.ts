// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Reading the chain the way a block explorer does: transactions with their
// inputs resolved, addresses, stake accounts, assets and pools — public
// chain data only, never anything a profile knows. The test network
// implements it in memory; a real-network adapter would answer the same
// questions from an indexer (db-sync, Blockfrost, Koios).
//
// `label` is a name the network itself gives a thing: the test network's
// fixtures ("Grace · receive 3"). A real network has none: null.
//
// A count that is `number | null` is null where the reader cannot count it:
// the test network counts everything, a hosted indexer (Blockfrost) has no
// "how many transactions ever" or "how many holders". Null means "not
// known" and is shown as a dash — never as 0, and never as a guess.

import type { Assets } from "../core/assets.ts";

export type ExplorerTxKind =
  /** Ada (and tokens) out of the test network's faucet: a harness command, no inputs. */
  | "faucet"
  /** Tokens minted (or burned), with or without ada moving. */
  | "mint"
  /** Coins spent and paid on. */
  | "payment"
  /** Coins handed back to the test network's faucet: a harness command. */
  | "return"
  /** Stake certificates: registration, delegation, deregistration. */
  | "delegation";

export type ExplorerCertificate = {
  type: "registration" | "delegation" | "deregistration";
  rewardAddress: string;
  label: string | null;
  /** For a delegation. */
  poolId: string | null;
  poolTicker: string | null;
};

export type ExplorerInput = { txHash: string; outputIndex: number; address: string; label: string | null; assets: Assets };

export type ExplorerOutput = { outputIndex: number; address: string; label: string | null; assets: Assets; spentBy: string | null };

/** Who paid whom, worked out the way a person reads a transaction. */
export type ExplorerMovement = {
  /** Input owners: a stake address where the coin's address has a stake part, else the address. */
  from: { owner: string; label: string | null }[];
  /** Output owners that are not input owners: the payees. Empty when everything went back to the senders. */
  to: { owner: string; label: string | null; assets: Assets }[];
  /** What went to the payees; for a faucet, mint or return, what moved in or out. */
  moved: Assets;
};

export type ExplorerTxSummary = {
  hash: string;
  at: number;
  epoch: number;
  slot: number;
  block: number;
  kind: ExplorerTxKind;
  fee: bigint;
  inputs: number;
  outputs: number;
  movement: ExplorerMovement;
  /** Tokens minted (positive) or burned (negative). */
  mint: Assets;
  note: string | null;
};

export type ExplorerTx = ExplorerTxSummary & {
  blockHash: string;
  size: number;
  /** Lovelace locked (positive) or refunded (negative) by stake certificates. */
  deposit: bigint;
  inputList: ExplorerInput[];
  outputList: ExplorerOutput[];
  certificates: ExplorerCertificate[];
  /** Staking rewards taken out by it. */
  withdrawals: { rewardAddress: string; label: string | null; amount: bigint }[];
  /** What it carries besides money, by label (674 a message, 721 what a token is called…). Values are JSON: whole numbers too big for one are text. */
  metadata: { label: number; value: unknown }[];
};

/** One block: a batch of transactions, made by a stake pool. */
export type ExplorerBlock = {
  number: number;
  hash: string;
  slot: number;
  epoch: number;
  at: number;
  /** The pool that made it; null where the network does not say. */
  madeBy: { poolId: string; ticker: string } | null;
  txCount: number;
  /** Bytes of the transactions in it. */
  size: number;
  /** Lovelace in fees of the transactions in it. */
  fees: bigint;
};

export type ExplorerBlockDetail = ExplorerBlock & {
  /** The block before and the block after, where there is one. */
  previous: number | null;
  next: number | null;
  /** Its transactions, in the order they are in it. */
  txs: ExplorerTxSummary[];
};

/** A transaction as it touched one address or stake account: what came in less what went out. */
export type ExplorerTxRef = { hash: string; at: number; epoch: number; block: number; kind: ExplorerTxKind; net: Assets; fee: bigint };

export type ExplorerUtxo = { txHash: string; outputIndex: number; assets: Assets };

export type ExplorerAddress = {
  address: string;
  label: string | null;
  /** "base", "enterprise", "pointer", "script-base", … */
  kind: string;
  /** The payment key hash (or script hash), hex. */
  paymentCredential: string | null;
  paymentIsScript: boolean;
  /** The stake address its stake part points at, if it has one. */
  stakeAddress: string | null;
  used: boolean;
  balance: Assets;
  utxos: ExplorerUtxo[];
  /** Newest first. */
  txs: ExplorerTxRef[];
  txCount: number;
};

export type ExplorerStake = {
  rewardAddress: string;
  label: string | null;
  stakeCredential: string;
  registered: boolean;
  poolId: string | null;
  poolTicker: string | null;
  delegatedSinceEpoch: number | null;
  rewards: bigint;
  /** Every address with this stake part that has been used, with what it holds now. */
  addresses: { address: string; label: string | null; balance: Assets; utxos: number }[];
  total: Assets;
  txs: ExplorerTxRef[];
  txCount: number;
  /** Certificates, newest first. */
  certificates: { txHash: string; at: number; epoch: number; type: ExplorerCertificate["type"]; poolId: string | null; poolTicker: string | null }[];
};

export type ExplorerAssetInfo = {
  unit: string;
  policyId: string;
  assetNameHex: string;
  /** CIP-14: asset1…, from the policy and the name. */
  fingerprint: string;
  name: string | null;
  ticker: string | null;
  decimals: number;
  kind: "token" | "nft" | "unknown";
  image: string | null;
  description: string | null;
};

export type ExplorerAsset = ExplorerAssetInfo & {
  supply: bigint;
  holders: { address: string; label: string | null; quantity: bigint }[];
  holderCount: number | null;
  mints: { txHash: string; at: number; quantity: bigint }[];
  /** `moved`: what changed hands (or was minted or burned); 0 when it only came back as change. */
  txs: { hash: string; at: number; epoch: number; kind: ExplorerTxKind; moved: bigint }[];
  txCount: number | null;
};

export type ExplorerPool = {
  poolId: string;
  ticker: string;
  name: string;
  marginPercent: number;
  fixedCostLovelace: bigint;
  pledgeLovelace: bigint;
  liveStakeLovelace: bigint;
  saturationPercent: number;
  retiringEpoch: number | null;
  /** Blocks it has made so far. */
  blocksMade: number;
  /** Stake accounts delegated to it on this network that an explorer can see. */
  delegators: { rewardAddress: string; label: string | null; since: number | null; stakeLovelace: bigint }[];
  /**
   * False where the reader does not list them (a real network's pool list:
   * thousands of pools, a request each). `delegators` is then empty because
   * it is not known, not because there are none. Absent means true.
   */
  delegatorsListed?: boolean;
};

export type ExplorerSummary = {
  network: string;
  epoch: number;
  /** 0 … 1 through the current epoch. */
  epochProgress: number;
  epochLengthSeconds: number;
  tip: { block: number; slot: number; at: number } | null;
  txCount: number | null;
  txsLast24h: number | null;
  /** The last 24 hours, one count an hour, oldest first; the last is the hour up to now. */
  txsByHour: number[];
  /** Sent, and not in a block yet. */
  txsWaiting: number | null;
  utxos: number | null;
  addressesUsed: number | null;
  /** Lovelace in unspent outputs. */
  circulatingLovelace: bigint;
  stakeRegistered: number | null;
  stakeDelegated: number | null;
  /** Lovelace in the accounts that are delegated to a pool. */
  stakedLovelace: bigint;
  pools: number | null;
  assets: number | null;
  /** "test network": the harness may make funds, mint and rewind. */
  kind: "test" | "real";
};

export type ExplorerHit = { kind: "tx" | "block" | "address" | "stake" | "asset" | "pool"; id: string; label: string | null };

export interface ChainExplorer {
  chainSummary(): Promise<ExplorerSummary>;
  /** Newest first, `offset` from the tip. */
  latestTxs(limit: number, offset: number): Promise<{ txs: ExplorerTxSummary[]; total: number | null }>;
  txDetail(hash: string): Promise<ExplorerTx | null>;
  /** Newest first, `offset` from the tip. */
  latestBlocks(limit: number, offset: number): Promise<{ blocks: ExplorerBlock[]; total: number }>;
  /** By its number or its hash. */
  blockDetail(numberOrHash: string): Promise<ExplorerBlockDetail | null>;
  /** Null for something that is not an address of this network. */
  addressDetail(address: string, limit: number): Promise<ExplorerAddress | null>;
  stakeDetail(rewardAddress: string, limit: number): Promise<ExplorerStake | null>;
  assetDetail(unitOrFingerprint: string, limit: number): Promise<ExplorerAsset | null>;
  assetList(): Promise<(ExplorerAssetInfo & { supply: bigint; holderCount: number | null })[]>;
  poolList(): Promise<ExplorerPool[]>;
  /** A tx hash, block number or hash, address, stake address, pool id, asset unit or fingerprint, policy id, ticker, name or label. Best hits first. */
  search(query: string): Promise<ExplorerHit[]>;
}
