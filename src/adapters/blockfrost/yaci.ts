// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Yaci Store (the indexer of Yaci DevKit, a local devnet) answers under
// Blockfrost's paths, but it is not Blockfrost: some routes are missing
// (the client can tell: see `lacksRoute`), and some answer in a shape of
// their own. Everything this adapter knows about those differences is in
// this file, as pure functions from what Yaci says to what Blockfrost
// would have said — so chain.ts and explorer.ts keep one shape to think in.
//
// Read from a running Yaci Store (DevKit 0.12.0), not from its
// documentation: scripts/devnet-proof.mjs asks every route. docs/DEVNET.md
// lists what is missing and what that costs.
//
// The rule, as everywhere in this adapter: what Yaci does not say is not
// made up. A count that is missing is worked out from the transaction's own
// bytes when Yaci kept them, and left out when it did not.

import { encodeRewardAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { hexToAssetName, hexToBytes, nativeAssetsOf } from "../../core/assets.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { InspectedTx } from "../../core/tx.ts";
import { depositsOf, inspectTx, poolIdOf } from "../../core/tx.ts";
import type { ExplorerCertificate } from "../../ports/explorer.ts";
import type { BfAccount, BfAsset, BfAssetHistory, BfBlock, BfPoolExtended, BfTx, BfTxMetadata } from "./shapes.ts";
import { big } from "./shapes.ts";

// --- shapes ------------------------------------------------------------------------------------

/** GET /txs/{hash} on Yaci Store: the body's fields, without the block's hash and time, the size, or any of Blockfrost's counts. */
export type YaciTx = {
  hash: string;
  block_height: number;
  slot: number;
  fees: number | string;
  /** The slot from which it is no longer valid; 0 for none. */
  ttl?: number;
  validity_interval_start?: number;
  invalid?: boolean;
  block?: undefined;
  size?: undefined;
};

/** GET /blocks/{hash_or_number}/txs on Yaci Store: a row a transaction, where Blockfrost lists bare hashes. */
export type YaciBlockTx = { tx_hash: string };

/** GET /assets/{unit}/history on Yaci Store. */
export type YaciAssetHistory = { tx_hash: string; quantity: number | string; mint_type: "MINT" | "BURN"; slot?: number; block_time?: number };

/** GET /assets/{unit}/supply */
export type YaciAssetSupply = { unit: string; supply: number | string };

/** GET /pools/registrations: every pool registration certificate, newest first. */
export type YaciPoolRegistration = { pool_id: string; pool_id_bech32?: string; pledge: number | string; cost: number | string; margin: number; slot: number; epoch: number };

/** GET /pools/retirements */
export type YaciPoolRetirement = { pool_id: string; pool_id_bech32?: string; retirement_epoch?: number; slot: number };

/** GET /epochs/{epoch}/pools/{pool_hash}/stake */
export type YaciPoolStake = { pool_id: string; active_stake: number | string };

/** GET /stake/registrations and /stake/deregistrations: every such certificate on the chain, newest first. */
export type YaciStakeCert = { address: string; slot: number; cert_index?: number; tx_hash: string; deposit?: number | string | null };

/** GET /stake/delegations: every delegation certificate on the chain, newest first. The pool is its key hash, in hex. */
export type YaciDelegation = { address: string; pool_id: string; slot: number; cert_index?: number; tx_hash: string };

// --- transactions ------------------------------------------------------------------------------

/** Is this /txs/{hash} answer Yaci's (no block hash, no size), not Blockfrost's? */
export function isYaciTx(tx: BfTx | YaciTx): tx is YaciTx {
  return typeof (tx as BfTx).block !== "string" || typeof (tx as BfTx).size !== "number";
}

/** GET /txs/{hash}/cbor/hex answers `{ "cbor_hex": "84…" }` (or, on some versions, the bare text). */
export function txBytesOf(answer: unknown): Uint8Array | undefined {
  const hex = typeof answer === "string" ? answer : typeof (answer as { cbor_hex?: unknown })?.cbor_hex === "string" ? (answer as { cbor_hex: string }).cbor_hex : typeof (answer as { cbor?: unknown })?.cbor === "string" ? (answer as { cbor: string }).cbor : undefined;
  if (!hex || !/^([0-9a-f]{2})+$/i.test(hex)) return undefined;
  return hexToBytes(hex.toLowerCase());
}

/** A transaction's own bytes, read; undefined when they are not a transaction. */
export function inspected(bytes: Uint8Array | undefined): InspectedTx | undefined {
  if (!bytes) return undefined;
  const r = inspectTx(bytes);
  return r.ok ? r.value : undefined;
}

/** What Yaci's /txs/{hash} does not say about a transaction, found another way. */
export type YaciTxFacts = {
  /** Bytes of the whole transaction; 0 when Yaci did not keep them (nothing else says). */
  size: number;
  mintedTokens: number;
  stakeCerts: number;
  delegations: number;
  withdrawals: number;
  /** Locked by registrations less handed back by deregistrations. */
  deposit: bigint;
  valid: boolean;
  /** Its stake certificates, in the order the ledger applies them. */
  certificates: ExplorerCertificate[];
};

/** The facts from the transaction's own bytes (when Yaci kept them: `store.transaction.save-cbor`). Undefined when they do not read. */
export function factsFromBytes(bytes: Uint8Array | undefined, opts: { keyDeposit: bigint; networkId: 0 | 1 }): YaciTxFacts | undefined {
  const read = inspected(bytes);
  if (!read || !bytes) return undefined;
  const known = read.certificates.filter((c): c is Exclude<typeof c, { type: "other" }> => c.type !== "other");
  const { deposit, refund } = depositsOf(known, opts.keyDeposit);
  return {
    size: bytes.length,
    mintedTokens: Object.keys(read.mint).length,
    stakeCerts: read.certificates.filter((c) => c.type === "stakeRegistration" || c.type === "stakeDeregistration").length,
    delegations: read.certificates.filter((c) => c.type === "stakeDelegation").length,
    withdrawals: read.withdrawals.length,
    deposit: deposit - refund,
    valid: read.isValid,
    certificates: certificatesOf(read, opts.networkId),
  };
}

/**
 * The same facts without the bytes: the certificates from Yaci's lists of
 * every stake certificate on the chain (those of this transaction), the
 * mint from what came out less what went in. The size is not known.
 */
export function factsFromLists(
  tx: YaciTx,
  lists: { registrations: readonly YaciStakeCert[]; deregistrations: readonly YaciStakeCert[]; delegations: readonly YaciDelegation[]; withdrawals: number },
  opts: { keyDeposit: bigint; mintedTokens: number },
): YaciTxFacts {
  const mine = <T extends { tx_hash: string }>(rows: readonly T[]): T[] => rows.filter((r) => r.tx_hash === tx.hash);
  const registrations = mine(lists.registrations);
  const deregistrations = mine(lists.deregistrations);
  const delegations = mine(lists.delegations);
  const amount = (r: YaciStakeCert): bigint => (r.deposit === null || r.deposit === undefined ? opts.keyDeposit : big(r.deposit));
  const ordered: (ExplorerCertificate & { order: number })[] = [
    ...registrations.map((r) => ({ order: r.cert_index ?? 0, type: "registration" as const, rewardAddress: r.address, label: null, poolId: null, poolTicker: null })),
    ...deregistrations.map((r) => ({ order: r.cert_index ?? 0, type: "deregistration" as const, rewardAddress: r.address, label: null, poolId: null, poolTicker: null })),
    ...delegations.map((d) => ({ order: d.cert_index ?? 0, type: "delegation" as const, rewardAddress: d.address, label: null, poolId: poolIdOfYaci(d.pool_id), poolTicker: null })),
  ].sort((a, b) => a.order - b.order);
  return {
    size: 0,
    mintedTokens: opts.mintedTokens,
    stakeCerts: registrations.length + deregistrations.length,
    delegations: delegations.length,
    withdrawals: lists.withdrawals,
    deposit: registrations.reduce((n, r) => n + amount(r), 0n) - deregistrations.reduce((n, r) => n + amount(r), 0n),
    valid: tx.invalid !== true,
    certificates: ordered.map(({ order: _order, ...c }) => c),
  };
}

/** Yaci's /txs/{hash} as Blockfrost's: the block's hash and time from the block, the rest from `facts`. */
export function txOfYaci(tx: YaciTx, block: BfBlock, facts: YaciTxFacts): BfTx {
  const slotOrNull = (v: unknown): string | null => (typeof v === "number" && v > 0 ? String(v) : null);
  return {
    hash: tx.hash,
    block: block.hash,
    block_height: tx.block_height,
    block_time: block.time,
    slot: tx.slot,
    index: 0,
    output_amount: [],
    fees: String(big(tx.fees)),
    deposit: String(facts.deposit),
    size: facts.size,
    invalid_before: slotOrNull(tx.validity_interval_start),
    invalid_hereafter: slotOrNull(tx.ttl),
    utxo_count: 0,
    withdrawal_count: facts.withdrawals,
    mir_cert_count: 0,
    delegation_count: facts.delegations,
    stake_cert_count: facts.stakeCerts,
    pool_update_count: 0,
    pool_retire_count: 0,
    asset_mint_or_burn_count: facts.mintedTokens,
    redeemer_count: 0,
    valid_contract: facts.valid,
  };
}

/** The stake certificates of a transaction, from its own bytes, in the order the ledger applies them. */
export function certificatesOf(tx: InspectedTx, networkId: 0 | 1): ExplorerCertificate[] {
  const out: ExplorerCertificate[] = [];
  for (const c of tx.certificates) {
    if (c.type !== "stakeRegistration" && c.type !== "stakeDeregistration" && c.type !== "stakeDelegation") continue;
    // A script's stake credential has a reward address of its own kind; this explorer names key accounts only.
    if (c.credential.kind !== "key") continue;
    const reward = encodeRewardAddress(networkId, c.credential.hash);
    if (!reward.ok) continue;
    out.push({
      type: c.type === "stakeRegistration" ? "registration" : c.type === "stakeDeregistration" ? "deregistration" : "delegation",
      rewardAddress: reward.value,
      label: null,
      poolId: c.type === "stakeDelegation" ? poolIdOf(c.poolKeyHash) : null,
      poolTicker: null,
    });
  }
  return out;
}

/** How many tokens a transaction minted or burned, seen from outside: those whose total out differs from the total in. */
export function tokensChanged(inputs: Assets, outputs: Assets): number {
  const a = nativeAssetsOf(inputs);
  const b = nativeAssetsOf(outputs);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((unit) => (a[unit] ?? 0n) !== (b[unit] ?? 0n)).length;
}

// --- blocks ------------------------------------------------------------------------------------

/** /blocks/{b}/txs: bare hashes (Blockfrost) or rows with a `tx_hash` (Yaci). */
export function blockTxHashes(rows: readonly (string | YaciBlockTx)[] | undefined): string[] {
  return (rows ?? []).map((r) => (typeof r === "string" ? r : r.tx_hash)).filter((h): h is string => typeof h === "string");
}

/** A block's maker as a pool id: Blockfrost says "pool1…", Yaci the pool's key hash in hex. */
export function poolIdOfLeader(slotLeader: string | null | undefined): string | null {
  if (typeof slotLeader !== "string") return null;
  if (slotLeader.startsWith("pool1")) return slotLeader;
  if (/^[0-9a-f]{56}$/.test(slotLeader)) return poolIdOf(slotLeader);
  return null;
}

// --- assets ------------------------------------------------------------------------------------

/** /assets/{unit}/history rows, either shape, as Blockfrost's. */
export function assetHistoryOf(rows: readonly (BfAssetHistory | YaciAssetHistory)[] | undefined): BfAssetHistory[] {
  return (rows ?? []).map((r) => {
    if ("action" in r) return r;
    const q = big(r.quantity);
    return { tx_hash: r.tx_hash, action: r.mint_type === "BURN" || q < 0n ? "burned" : "minted", amount: String(q < 0n ? -q : q) };
  });
}

/**
 * What a token says about itself in the metadata of the transaction that
 * minted it (CIP-25, label 721): `{ <policy>: { <name>: { … } } }`, the
 * name as text or as hex.
 */
export function cip25Of(metadata: readonly BfTxMetadata[] | undefined, policyId: string, assetNameHex: string): Record<string, unknown> | null {
  const entry = (metadata ?? []).find((m) => String(m.label) === "721")?.json_metadata;
  if (!entry || typeof entry !== "object") return null;
  const policy = (entry as Record<string, unknown>)[policyId];
  if (!policy || typeof policy !== "object") return null;
  const names = policy as Record<string, unknown>;
  const text = hexToAssetName(assetNameHex);
  const found = (text ? names[text] : undefined) ?? names[assetNameHex];
  return found && typeof found === "object" && !Array.isArray(found) ? (found as Record<string, unknown>) : null;
}

/**
 * Blockfrost's /assets/{unit}, put together from what Yaci has: the supply,
 * the mint history (newest first), and the newest mint's metadata. No token
 * registry: `metadata` is null.
 */
export function assetOfYaci(unit: string, supply: YaciAssetSupply, history: readonly BfAssetHistory[], onchain: Record<string, unknown> | null): BfAsset {
  return {
    asset: unit,
    policy_id: unit.slice(0, 56),
    asset_name: unit.length > 56 ? unit.slice(56) : null,
    fingerprint: unitFingerprint(unit),
    quantity: String(big(supply.supply)),
    initial_mint_tx_hash: history[history.length - 1]?.tx_hash ?? "",
    mint_or_burn_count: history.length,
    onchain_metadata: onchain,
    metadata: null,
  };
}

// --- staking -----------------------------------------------------------------------------------

/** Is this /accounts/{stake} answer Yaci's (it does not say whether the key is registered)? */
export function isYaciAccount(a: BfAccount): boolean {
  return typeof (a as { active?: unknown }).active !== "boolean";
}

/**
 * Whether a stake key is registered, from every registration and
 * deregistration certificate Yaci lists for the chain: the later of the two
 * decides.
 */
export function registeredFrom(rewardAddress: string, registrations: readonly YaciStakeCert[], deregistrations: readonly YaciStakeCert[]): boolean {
  const newest = (rows: readonly YaciStakeCert[]): number | null => {
    const slots = rows.filter((r) => r.address === rewardAddress).map((r) => r.slot);
    return slots.length ? Math.max(...slots) : null;
  };
  const on = newest(registrations);
  const off = newest(deregistrations);
  if (on === null) return false;
  return off === null || on >= off;
}

/** Yaci's pool id is the key hash in hex; Blockfrost's is bech32. */
export function poolIdOfYaci(poolId: string | null | undefined): string | null {
  if (typeof poolId !== "string" || poolId === "") return null;
  return /^[0-9a-f]{56}$/.test(poolId) ? poolIdOf(poolId) : poolId;
}

/**
 * Blockfrost's /pools/extended rows from Yaci's pool registrations: each
 * pool's newest registration, less the pools that have since retired.
 * `stake` is each pool's active stake this epoch, where Yaci had it;
 * `saturationAt` the stake at which a pool is full ((supply − reserves) ÷ the
 * number of pools the protocol aims for), where that could be worked out.
 * Blocks made are not known: `blocks_minted` is left out by the caller.
 */
export function poolsOfYaci(registrations: readonly YaciPoolRegistration[], retired: ReadonlySet<string>, stake: ReadonlyMap<string, bigint>, saturationAt: bigint | null): BfPoolExtended[] {
  const newest = new Map<string, YaciPoolRegistration>();
  for (const r of registrations) {
    const seen = newest.get(r.pool_id);
    if (!seen || r.slot > seen.slot) newest.set(r.pool_id, r);
  }
  return [...newest.values()]
    .filter((r) => !retired.has(r.pool_id))
    .map((r) => {
      const live = stake.get(r.pool_id) ?? 0n;
      return {
        pool_id: r.pool_id_bech32 ?? poolIdOf(r.pool_id),
        hex: r.pool_id,
        active_stake: String(live),
        live_stake: String(live),
        live_saturation: saturationAt && saturationAt > 0n ? Number((live * 1_000_000n) / saturationAt) / 1_000_000 : 0,
        blocks_minted: 0,
        declared_pledge: String(big(r.pledge)),
        margin_cost: r.margin,
        fixed_cost: String(big(r.cost)),
        metadata: null,
      };
    });
}

/** Pools whose newest retirement is later than their newest registration, and already due at `epoch`. */
export function retiredPools(registrations: readonly YaciPoolRegistration[], retirements: readonly YaciPoolRetirement[], epoch: number): Set<string> {
  const out = new Set<string>();
  for (const r of retirements) {
    const again = registrations.some((g) => g.pool_id === r.pool_id && g.slot > r.slot);
    if (!again && typeof r.retirement_epoch === "number" && r.retirement_epoch <= epoch) out.add(r.pool_id);
  }
  return out;
}

// --- submitting --------------------------------------------------------------------------------

/**
 * Why the node refused a transaction, out of cardano-submit-api's nested
 * answer (`{"contents":{"contents":{"contents":{"error":["…"],…`), which
 * Yaci passes on as text: the ledger's own words, not the wrapping.
 */
export function ledgerErrorOf(body: unknown): string | undefined {
  let value: unknown = body;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  for (let depth = 0; depth < 8 && value && typeof value === "object"; depth++) {
    const here = value as { error?: unknown; contents?: unknown; message?: unknown };
    // A list of the ledger's own messages. (Blockfrost's `"error": "Bad Request"` is a status, not a reason.)
    if (Array.isArray(here.error) && here.error.length > 0 && here.error.every((e) => typeof e === "string")) return (here.error as string[]).join("; ");
    // Yaci Store wraps the submit API's answer once more: { status_code, error: "400 BAD_REQUEST", message: "<that answer, as text>" }.
    if (here.contents === undefined && typeof here.message === "string" && here.message.startsWith("{")) {
      try {
        value = JSON.parse(here.message);
        continue;
      } catch {
        return undefined;
      }
    }
    value = here.contents;
  }
  return undefined;
}

/** The ledger saying the coins this transaction spends are gone: it, or another, already spent them. */
export function saysAlreadySpent(reason: string): boolean {
  return /All inputs are spent|already been included|BadInputsUTxO/i.test(reason);
}
