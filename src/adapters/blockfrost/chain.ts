// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The chain ports wallet management needs, answered by a Blockfrost-style
// API: accounts (addresses and coins), staking (accounts and pools), asset
// details, and submitting a signed transaction. The explorer is in
// explorer.ts; both share one client, so one rate limit and one cache.
//
// How long an answer is kept is chosen for what it is: a coin list a few
// seconds (a payment should show up), a pool list an hour (thousands of
// rows that barely move), "this address has been used" for good (it cannot
// become unused).

import { encodeRewardAddress, parseAddress } from "../../core/address.ts";
import { hexToAssetName } from "../../core/assets.ts";
import { CardafinError, fail } from "../../core/errors.ts";
import type { ProtocolParams } from "../../core/fees.ts";
import { CONWAY_DEFAULT_PARAMS } from "../../core/fees.ts";
import { DEFAULT_KEY_DEPOSIT } from "../../core/tx-build.ts";
import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Utxo } from "../../core/types.ts";
import type { AccountReader } from "../../ports/accounts.ts";
import type { AssetInfo, AssetInfoReader } from "../../ports/asset-info.ts";
import type { StakeAccountState, StakePool, StakeReader } from "../../ports/stake.ts";
import type { TxSubmitter } from "../../ports/submit.ts";
import type { BlockfrostClient } from "./client.ts";
import { inspectTx } from "../../core/tx.ts";
import type { BfAccount, BfAccountAddress, BfAccountDelegation, BfAddressTotal, BfAsset, BfAssetHistory, BfBlock, BfEpoch, BfGenesis, BfNetwork, BfParameters, BfPoolExtended, BfPoolRetiring, BfTx, BfTxMetadata, BfTxRef, BfUtxo } from "./shapes.ts";
import { big, utxoOf } from "./shapes.ts";
import type { YaciAssetHistory, YaciAssetSupply, YaciPoolRegistration, YaciPoolRetirement, YaciPoolStake, YaciStakeCert } from "./yaci.ts";
import { assetHistoryOf, assetOfYaci, cip25Of, isYaciAccount, ledgerErrorOf, poolIdOfYaci, poolsOfYaci, registeredFrom, retiredPools, saysAlreadySpent } from "./yaci.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** How long each kind of answer is kept. */
export const TTL = {
  utxos: 8 * SECOND,
  accountAddresses: 20 * SECOND,
  unused: 15 * SECOND,
  stakeAccount: 30 * SECOND,
  delegation: 5 * MINUTE,
  pools: HOUR,
  epoch: MINUTE,
  tip: 5 * SECOND,
  asset: HOUR,
  genesis: 24 * HOUR,
  parameters: 5 * MINUTE,
} as const;

/** The network's own rules, as the reader reports them. `null`: the reader did not say (never a default). */
export type NetworkRules = {
  /** What a fee and an output's least ada are worked out from. */
  params: ProtocolParams | null;
  /** The deposit a stake key registration locks. */
  keyDeposit: bigint | null;
  /** 9 and up is Conway. */
  protocolMajor: number | null;
  /** Seconds a slot lasts. */
  slotLength: number | null;
  /** When slot 0 was, in seconds since 1970. */
  systemStart: number | null;
};

const wholeOf = (value: unknown): number | null => {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
};

/** The first protocol version of the Conway era, whose transaction format core/tx.ts writes. */
export const CONWAY_PROTOCOL_MAJOR = 9;

/**
 * Where the network's own rules differ from what cardafin's transaction
 * builder assumes (core/fees.ts, core/tx-build.ts, and one slot a second
 * everywhere a slot is turned into a time). One plain sentence each; empty
 * when they agree. `unknown` lists what the reader did not say.
 */
export function rulesMismatch(rules: NetworkRules): { differences: string[]; unknown: string[] } {
  const differences: string[] = [];
  const unknown: string[] = [];
  if (rules.params === null) unknown.push("protocol parameters");
  else {
    for (const key of Object.keys(CONWAY_DEFAULT_PARAMS) as (keyof ProtocolParams)[]) {
      if (rules.params[key] !== CONWAY_DEFAULT_PARAMS[key]) differences.push(`${key} is ${rules.params[key]} on this network; cardafin builds with ${CONWAY_DEFAULT_PARAMS[key]}`);
    }
  }
  if (rules.keyDeposit === null) unknown.push("key deposit");
  else if (rules.keyDeposit !== DEFAULT_KEY_DEPOSIT) differences.push(`the stake key deposit is ${rules.keyDeposit} lovelace on this network; cardafin builds with ${DEFAULT_KEY_DEPOSIT}`);
  if (rules.protocolMajor === null) unknown.push("protocol version");
  else if (rules.protocolMajor < CONWAY_PROTOCOL_MAJOR) differences.push(`this network is at protocol version ${rules.protocolMajor}, before Conway (${CONWAY_PROTOCOL_MAJOR}); cardafin writes Conway transactions`);
  if (rules.slotLength === null) unknown.push("slot length");
  else if (rules.slotLength !== 1) differences.push(`a slot lasts ${rules.slotLength} s on this network; cardafin counts one slot a second`);
  return { differences, unknown };
}

/** /epochs/latest/parameters as the transaction builder's numbers; null when any of them is missing. */
export function protocolParamsOf(p: BfParameters | undefined): ProtocolParams | null {
  if (!p) return null;
  const minFeeA = wholeOf(p.min_fee_a);
  const minFeeB = wholeOf(p.min_fee_b);
  const coinsPerUtxoByte = wholeOf(p.coins_per_utxo_size);
  const maxTxSize = wholeOf(p.max_tx_size);
  const maxValSize = wholeOf(p.max_val_size);
  if (minFeeA === null || minFeeB === null || coinsPerUtxoByte === null || maxTxSize === null || maxValSize === null) return null;
  return { minFeeA, minFeeB, coinsPerUtxoByte, maxTxSize, maxValSize };
}

/** The network magic each named network has. A local devnet has its own. */
export const NETWORK_MAGIC: Record<Network, number> = { Mainnet: 764824073, Preprod: 1, Preview: 2 };

/** From this many addresses of one stake key, ask for the whole account's coins at once instead. */
const STAKE_BATCH_FROM = 3;

function text(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string")) return value.join("");
  return null;
}

/** An asset as a person should see it, from /assets/{asset}: the token registry first, then what its mint said (CIP-25/68). */
export function assetInfoOf(a: BfAsset): AssetInfo {
  const assetNameHex = a.asset_name ?? "";
  const on = a.onchain_metadata ?? {};
  const reg = a.metadata;
  const decimals = reg?.decimals ?? (typeof on["decimals"] === "number" && Number.isInteger(on["decimals"]) ? (on["decimals"] as number) : 0);
  const ticker = reg?.ticker ?? text(on["ticker"]);
  const onImage = text(on["image"]);
  const image = onImage && /^(data:image\/|https:\/\/|ipfs:\/\/)/.test(onImage) ? onImage : reg?.logo ? `data:image/png;base64,${reg.logo}` : null;
  return {
    unit: a.asset,
    policyId: a.policy_id,
    assetNameHex,
    name: reg?.name || text(on["name"]) || hexToAssetName(assetNameHex) || a.fingerprint,
    ticker: ticker || null,
    decimals,
    kind: a.quantity === "1" && decimals === 0 && !ticker ? "nft" : "token",
    image,
    description: reg?.description || text(on["description"]) || null,
  };
}

export function poolOf(p: BfPoolExtended, retiring: ReadonlyMap<string, number>): StakePool {
  return {
    poolId: p.pool_id,
    ticker: p.metadata?.ticker ?? "",
    name: p.metadata?.name ?? "",
    marginPercent: Math.round(p.margin_cost * 100 * 1e6) / 1e6,
    fixedCostLovelace: big(p.fixed_cost),
    pledgeLovelace: big(p.declared_pledge),
    liveStakeLovelace: big(p.live_stake),
    saturationPercent: Math.round(p.live_saturation * 100 * 100) / 100,
    retiringEpoch: retiring.get(p.pool_id) ?? null,
  };
}

export class BlockfrostChain implements AccountReader, StakeReader, AssetInfoReader, TxSubmitter {
  readonly network: Network;
  readonly client: BlockfrostClient;
  /** Addresses known to have been used: that never stops being true. */
  readonly #used = new Set<string>();
  /** Set when the API turns out not to have /accounts/{stake}/utxos (some self-run readers). */
  #noStakeUtxos = false;
  /** Set when the API has no /accounts/{stake}/utxos but answers /addresses/{stake}/utxos instead (Yaci Store). */
  #stakeUtxosByAddress = false;
  #pools: { at: number; pools: StakePool[] } | undefined;
  #poolsLoading: Promise<StakePool[]> | undefined;
  #poolBlocks = new Map<string, number>();
  readonly #now: () => number;
  readonly #pause: (ms: number) => Promise<void>;
  /** The magic of the private devnet this reader must be on, when the server was told it is on one. */
  readonly devnetMagic: number | undefined;

  constructor(opts: { network: Network; client: BlockfrostClient; now?: () => number; devnetMagic?: number; sleep?: (ms: number) => Promise<void> }) {
    this.network = opts.network;
    this.client = opts.client;
    this.devnetMagic = opts.devnetMagic;
    this.#pause = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#now = opts.now ?? Date.now;
  }

  // --- the network itself --------------------------------------------------------------------

  genesis(): Promise<BfGenesis | undefined> {
    return this.client.get<BfGenesis>("/genesis", { ttl: TTL.genesis });
  }

  /**
   * Is the API on the network this server says it is on? A key for the wrong
   * network is the one mistake that must stop the server: real money shown
   * as test money, or the reverse. A magic that belongs to no public network
   * is a local devnet, which may stand in for a test network only. When the
   * server was told which devnet (`devnetMagic`), nothing else will do: not a
   * public network, not another devnet, not a reader that will not say.
   */
  async checkNetwork(): Promise<Result<{ magic: number | null; local: boolean }>> {
    const genesis = await this.genesis();
    const told = genesis && typeof genesis.network_magic === "number" ? genesis.network_magic : null;
    if (this.devnetMagic !== undefined) {
      if (this.network === "Mainnet") return fail("WRONG_NETWORK", "a private devnet cannot stand in for Mainnet");
      if (told === this.devnetMagic) return ok({ magic: told, local: true });
      const named = (Object.keys(NETWORK_MAGIC) as Network[]).find((n) => NETWORK_MAGIC[n] === told);
      return fail("WRONG_NETWORK", `CARDAFIN_DEVNET_MAGIC is ${this.devnetMagic}, but the chain reader ${told === null ? "does not say which network it is on" : named ? `is on ${named}` : `is on a network with magic ${told}`}`, { magic: told, expected: this.devnetMagic });
    }
    if (!genesis || typeof genesis.network_magic !== "number") return ok({ magic: null, local: false });
    const magic = genesis.network_magic;
    if (magic === NETWORK_MAGIC[this.network]) return ok({ magic, local: false });
    const other = (Object.keys(NETWORK_MAGIC) as Network[]).find((n) => NETWORK_MAGIC[n] === magic);
    if (other) return fail("WRONG_NETWORK", `the chain reader is on ${other}, but CARDAFIN_NETWORK is ${this.network}: use a key and URL for ${this.network}`, { magic, expected: NETWORK_MAGIC[this.network] });
    if (this.network === "Mainnet") return fail("WRONG_NETWORK", `the chain reader is on a network with magic ${magic}, which is not Mainnet`, { magic });
    return ok({ magic, local: true });
  }

  tip(): Promise<BfBlock | undefined> {
    return this.client.get<BfBlock>("/blocks/latest", { ttl: TTL.tip });
  }

  /** The current protocol parameters, or null where the reader has none (never a default). */
  async protocolParams(): Promise<ProtocolParams | null> {
    return protocolParamsOf(await this.client.get<BfParameters>("/epochs/latest/parameters", { ttl: TTL.parameters }));
  }

  /** What the network itself says its rules are: for checking them against what the transaction builder assumes. */
  async rules(): Promise<NetworkRules> {
    const [p, genesis] = await Promise.all([this.client.get<BfParameters>("/epochs/latest/parameters", { ttl: TTL.parameters }), this.genesis()]);
    const deposit = wholeOf(p?.key_deposit);
    return {
      params: protocolParamsOf(p),
      keyDeposit: deposit === null ? null : BigInt(deposit),
      protocolMajor: wholeOf(p?.protocol_major_ver),
      slotLength: typeof genesis?.slot_length === "number" && genesis.slot_length > 0 ? genesis.slot_length : null,
      systemStart: wholeOf(genesis?.system_start),
    };
  }

  // --- AccountReader -------------------------------------------------------------------------

  async getAccountAddresses(rewardAddress: string): Promise<string[]> {
    const path = `/accounts/${rewardAddress}/addresses`;
    const rows = await this.client.all<BfAccountAddress>(path, { ttl: TTL.accountAddresses });
    if (rows.length === 0 && this.client.lacksRoute(path)) {
      // Yaci Store cannot list a stake key's addresses. What it can say is which of them hold a coin
      // now: an address that was used and then emptied is not among them.
      const holding = [...new Set((await this.#stakeUtxosByAddressRoute(rewardAddress)).map((u) => u.address))];
      for (const a of holding) this.#used.add(a);
      return holding;
    }
    for (const r of rows) this.#used.add(r.address);
    return rows.map((r) => r.address);
  }

  /** Yaci Store's way to every coin of a stake key: the stake address where a payment address goes. */
  async #stakeUtxosByAddressRoute(rewardAddress: string): Promise<Utxo[]> {
    const rows = await this.client.all<BfUtxo>(`/addresses/${rewardAddress}/utxos`, { ttl: TTL.utxos });
    for (const r of rows) this.#used.add(r.address);
    return rows.map(utxoOf);
  }

  async getStakeUtxos(rewardAddress: string): Promise<Utxo[]> {
    if (this.#stakeUtxosByAddress) return this.#stakeUtxosByAddressRoute(rewardAddress);
    if (!this.#noStakeUtxos) {
      const path = `/accounts/${rewardAddress}/utxos`;
      try {
        const rows: BfUtxo[] = [];
        let answered = false;
        for (let page = 1; page <= 100; page++) {
          const more = await this.client.get<BfUtxo[]>(path, { ttl: TTL.utxos, query: { count: 100, page } });
          if (more === undefined) break;
          answered = true;
          rows.push(...more);
          if (more.length < 100) break;
        }
        if (answered) {
          for (const r of rows) this.#used.add(r.address);
          return rows.map(utxoOf);
        }
      } catch (error) {
        // A 400 or 405 here is "no such route", not "bad request": the stake address came from us.
        const status = (error as { details?: { status?: number } }).details?.status;
        if (status !== 400 && status !== 405 && status !== 501) throw error;
        this.#noStakeUtxos = true;
      }
      if (!this.#noStakeUtxos && this.client.lacksRoute(path)) {
        // The API said the route itself is missing (not that the stake key is unknown): ask Yaci's way.
        const utxos = await this.#stakeUtxosByAddressRoute(rewardAddress);
        this.#stakeUtxosByAddress = true;
        return utxos;
      }
      if (!this.#noStakeUtxos) {
        // 404: the chain has never seen this stake key (then it has no
        // addresses either, and the slow way costs one request), or this API
        // has no such route (then the slow way finds coins, and says so).
        const slow = await this.#utxosByAddress(await this.getAccountAddresses(rewardAddress));
        if (slow.length > 0) this.#noStakeUtxos = true;
        return slow;
      }
    }
    return this.#utxosByAddress(await this.getAccountAddresses(rewardAddress));
  }

  async #utxosByAddress(addresses: readonly string[]): Promise<Utxo[]> {
    const lists = await Promise.all(addresses.map((a) => this.#addressUtxos(a)));
    return lists.flat();
  }

  async #addressUtxos(address: string): Promise<Utxo[]> {
    const rows = await this.client.all<BfUtxo>(`/addresses/${address}/utxos`, { ttl: TTL.utxos });
    if (rows.length > 0) this.#used.add(address);
    return rows.map((r) => utxoOf({ ...r, address }));
  }

  /** The stake address a base address belongs to, when its stake part is a key. */
  stakeAddressOf(address: string): string | null {
    const parsed = parseAddress(address);
    if (!parsed.ok || parsed.value.kind !== "base" || !parsed.value.stakeCredentialHex) return null;
    const reward = encodeRewardAddress(networkId(this.network), parsed.value.stakeCredentialHex);
    return reward.ok ? reward.value : null;
  }

  async getUtxosBatch(addresses: readonly string[]): Promise<Map<string, Utxo[]>> {
    const out = new Map<string, Utxo[]>(addresses.map((a) => [a, []]));
    const byStake = new Map<string, string[]>();
    const alone: string[] = [];
    for (const address of out.keys()) {
      const stake = this.#noStakeUtxos ? null : this.stakeAddressOf(address);
      if (stake) byStake.set(stake, [...(byStake.get(stake) ?? []), address]);
      else alone.push(address);
    }
    const jobs: Promise<void>[] = [];
    for (const [stake, members] of byStake) {
      if (members.length < STAKE_BATCH_FROM) {
        alone.push(...members);
        continue;
      }
      // One request for the whole account instead of one per address.
      jobs.push(
        this.getStakeUtxos(stake).then((utxos) => {
          for (const u of utxos) out.get(u.address)?.push(u);
        }),
      );
    }
    for (const address of alone) {
      jobs.push(
        this.#addressUtxos(address).then((utxos) => {
          out.set(address, utxos);
        }),
      );
    }
    await Promise.all(jobs);
    return out;
  }

  async isUsed(address: string): Promise<boolean> {
    if (this.#used.has(address)) return true;
    const path = `/addresses/${address}/total`;
    const total = await this.client.get<BfAddressTotal>(path, { ttl: TTL.unused });
    let used = total !== undefined && total.tx_count > 0;
    if (total === undefined && this.client.lacksRoute(path)) {
      // No totals on this API (Yaci Store): one transaction is enough to call it used.
      const txs = await this.client.get<BfTxRef[]>(`/addresses/${address}/transactions`, { ttl: TTL.unused, query: { count: 1, page: 1 } });
      used = (txs?.length ?? 0) > 0;
    }
    if (used) this.#used.add(address);
    return used;
  }

  // --- StakeReader ---------------------------------------------------------------------------

  async getStakeAccount(rewardAddress: string): Promise<StakeAccountState> {
    const account = await this.client.get<BfAccount>(`/accounts/${rewardAddress}`, { ttl: TTL.stakeAccount });
    if (!account) return { rewardAddress, registered: false, poolId: null, rewardsLovelace: 0n, delegatedSinceEpoch: null };
    if (isYaciAccount(account)) {
      // Yaci Store's account says what it holds and where it is delegated, not whether its key is
      // registered: that is read from the chain's stake certificates.
      const pool = poolIdOfYaci(account.pool_id);
      const registered = pool !== null || (await this.#registeredOnYaci(rewardAddress));
      return { rewardAddress, registered, poolId: registered ? pool : null, rewardsLovelace: big(account.withdrawable_amount), delegatedSinceEpoch: null };
    }
    const poolId = account.active ? account.pool_id : null;
    let since: number | null = null;
    if (poolId) {
      // `active_epoch` on the account is its registration; when the delegation took effect is the newest delegation's.
      const latest = await this.client.get<BfAccountDelegation[]>(`/accounts/${rewardAddress}/delegations`, { ttl: TTL.delegation, query: { count: 1, order: "desc" } });
      since = latest?.[0]?.active_epoch ?? account.active_epoch ?? null;
    }
    // Who votes for it, where the reader says (it decides whether rewards can be taken out).
    const drep = account.drep_id === undefined ? {} : { drepId: account.active ? account.drep_id : null };
    return { rewardAddress, registered: account.active, poolId, rewardsLovelace: big(account.withdrawable_amount), delegatedSinceEpoch: since, ...drep };
  }

  async #registeredOnYaci(rewardAddress: string): Promise<boolean> {
    // Every such certificate on the chain, newest first; twenty pages is two thousand of each, plenty for a devnet.
    const [registrations, deregistrations] = await Promise.all([
      this.client.all<YaciStakeCert>("/stake/registrations", { ttl: TTL.stakeAccount, maxPages: 20 }),
      this.client.all<YaciStakeCert>("/stake/deregistrations", { ttl: TTL.stakeAccount, maxPages: 20 }),
    ]);
    return registeredFrom(rewardAddress, registrations, deregistrations);
  }

  /** The pool list of a reader without /pools/extended (Yaci Store), from its pool certificates. */
  async #poolsOnYaci(): Promise<BfPoolExtended[]> {
    const registrations = await this.client.all<YaciPoolRegistration>("/pools/registrations", { maxPages: 20 });
    if (registrations.length === 0) return [];
    const [retirements, epoch, network, params] = await Promise.all([
      this.client.all<YaciPoolRetirement>("/pools/retirements", { maxPages: 20 }).catch(() => [] as YaciPoolRetirement[]),
      this.currentEpoch(),
      this.client.get<BfNetwork>("/network").catch(() => undefined),
      this.client.get<{ n_opt?: number }>("/epochs/latest/parameters", { ttl: TTL.parameters }).catch(() => undefined),
    ]);
    const hashes = [...new Set(registrations.map((r) => r.pool_id))];
    const stake = new Map<string, bigint>();
    await Promise.all(
      hashes.map(async (hash) => {
        const s = await this.client.get<YaciPoolStake>(`/epochs/${epoch}/pools/${hash}/stake`).catch(() => undefined);
        if (s) stake.set(hash, big(s.active_stake));
      }),
    );
    const supply = network?.supply as { max?: unknown; reserves?: unknown } | undefined;
    const pools = typeof params?.n_opt === "number" && params.n_opt > 0 ? BigInt(params.n_opt) : null;
    const saturationAt = supply && pools && big(supply.max) > big(supply.reserves) ? (big(supply.max) - big(supply.reserves)) / pools : null;
    return poolsOfYaci(registrations, retiredPools(registrations, retirements, epoch), stake, saturationAt);
  }

  async listPools(): Promise<StakePool[]> {
    const now = this.#now();
    if (this.#pools && now - this.#pools.at < TTL.pools) return this.#pools.pools.map((p) => ({ ...p }));
    this.#poolsLoading ??= (async () => {
      try {
        let [rows, retiring] = await Promise.all([this.client.all<BfPoolExtended>("/pools/extended"), this.client.all<BfPoolRetiring>("/pools/retiring").catch(() => [] as BfPoolRetiring[])]);
        const yaci = rows.length === 0 && this.client.lacksRoute("/pools/extended");
        if (yaci) rows = await this.#poolsOnYaci();
        const retiringAt = new Map(retiring.map((r) => [r.pool_id, r.epoch]));
        const pools = rows.map((p) => poolOf(p, retiringAt));
        // Yaci Store does not count the blocks a pool has made: none is recorded, so none is claimed.
        this.#poolBlocks = yaci ? new Map() : new Map(rows.map((p) => [p.pool_id, p.blocks_minted]));
        this.#pools = { at: this.#now(), pools };
        return pools;
      } catch (error) {
        // Thousands of rows that barely move: yesterday's list beats none.
        if (this.#pools) return this.#pools.pools;
        throw error;
      } finally {
        this.#poolsLoading = undefined;
      }
    })();
    return (await this.#poolsLoading).map((p) => ({ ...p }));
  }

  /** The pool list as last read, without reading it: for a ticker next to a pool id. */
  knownPools(): ReadonlyMap<string, StakePool> {
    return new Map((this.#pools?.pools ?? []).map((p) => [p.poolId, p]));
  }

  /** Blocks each pool has made, from the same reading. */
  poolBlocks(): ReadonlyMap<string, number> {
    return this.#poolBlocks;
  }

  /** The current epoch's own record, where the API has one (a Dolos minibf has no /epochs/latest). */
  epoch(): Promise<BfEpoch | undefined> {
    return this.client.get<BfEpoch>("/epochs/latest", { ttl: TTL.epoch });
  }

  async currentEpoch(): Promise<number> {
    const epoch = await this.epoch();
    if (epoch) return epoch.epoch;
    // Every block says which epoch it is in.
    const tip = await this.tip();
    if (!tip || tip.epoch === null) throw new CardafinError("PROVIDER_ERROR", "the chain reader has no latest block to tell the epoch from");
    return tip.epoch;
  }

  // --- AssetInfoReader -----------------------------------------------------------------------

  async asset(unit: string): Promise<BfAsset | undefined> {
    const path = `/assets/${unit}`;
    const asset = await this.client.get<BfAsset>(path, { ttl: TTL.asset });
    if (asset !== undefined || !this.client.lacksRoute(path)) return asset;
    // Yaci Store has no page for a token; it has its supply, its mints, and the metadata of the transaction that minted it.
    const supply = await this.client.get<YaciAssetSupply>(`/assets/${unit}/supply`, { ttl: TTL.utxos });
    const history = await this.assetHistory(unit, 100);
    if (supply === undefined || history.length === 0) return undefined;
    const minted = history.find((h) => h.action === "minted");
    const metadata = minted ? await this.client.get<BfTxMetadata[]>(`/txs/${minted.tx_hash}/metadata`, { ttl: TTL.asset }).catch(() => undefined) : undefined;
    return assetOfYaci(unit, supply, history, cip25Of(Array.isArray(metadata) ? metadata : undefined, unit.slice(0, 56), unit.slice(56)));
  }

  /** A token's mints and burns, newest first, in Blockfrost's shape whichever way the API says them. */
  async assetHistory(unit: string, count: number): Promise<BfAssetHistory[]> {
    const rows = await this.client.get<(BfAssetHistory | YaciAssetHistory)[]>(`/assets/${unit}/history`, { ttl: MINUTE, query: { count, order: "desc" } });
    return assetHistoryOf(Array.isArray(rows) ? rows : undefined);
  }

  async describe(units: readonly string[]): Promise<Map<string, AssetInfo>> {
    const out = new Map<string, AssetInfo>();
    await Promise.all(
      [...new Set(units)].map(async (unit) => {
        if (!/^[0-9a-f]{56,120}$/.test(unit)) return;
        const a = await this.asset(unit);
        if (a) out.set(unit, assetInfoOf(a));
      }),
    );
    return out;
  }

  // --- TxSubmitter ---------------------------------------------------------------------------

  async submitTx(tx: Uint8Array): Promise<Result<{ txHash: string }>> {
    let res: Awaited<ReturnType<BlockfrostClient["postBytes"]>>;
    const attempts = { sent: 0 };
    const accepted = (txHash: string): Result<{ txHash: string }> => {
      // What the sender and the payee hold has just changed.
      this.client.forget("/addresses/");
      this.client.forget("/accounts/");
      return ok({ txHash });
    };
    // Its id is the hash of its body: known before anyone answers.
    const read = inspectTx(tx);
    const ownHash = read.ok ? read.value.hash : undefined;
    try {
      res = await this.client.postBytes("/tx/submit", tx, "application/cbor", attempts);
    } catch (error) {
      // Unreachable after every retry — but a try that got no answer may still have got through.
      if (ownHash && (await this.#isOnChain(ownHash))) return accepted(ownHash);
      // Whether the transaction went out is not known: the wallet's history will say.
      return fail("PROVIDER_ERROR", `the chain reader could not be reached to send the transaction: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (res.ok && typeof res.body === "string" && /^[0-9a-f]{64}$/.test(res.body)) return accepted(res.body);
    const ledger = ledgerErrorOf(res.body);
    const said = ledger ?? (typeof res.body === "string" ? res.body : typeof (res.body as { message?: unknown })?.message === "string" ? (res.body as { message: string }).message : "no reason given");
    // "Its coins are already spent" after a first try that got no answer (a timeout, a 5xx) is most
    // often that first try having got through: the node is refusing our own transaction the second time.
    // The chain decides — if the transaction is there, it was accepted.
    if (ownHash && attempts.sent > 1 && saysAlreadySpent(said)) {
      if (await this.#isOnChain(ownHash)) return accepted(ownHash);
      return fail("PROVIDER_ERROR", "the transaction may have been sent: the first try got no answer, and the network now says its coins are spent. Look at the wallet's history before sending again", { status: res.status, txHash: ownHash });
    }
    if (res.status === 400) return fail("INVALID_REQUEST", `the network refused the transaction: ${said.slice(0, 600)}`, { status: res.status });
    return fail("PROVIDER_ERROR", `the chain reader could not take the transaction (${res.status}): ${said.slice(0, 300)}`, { status: res.status });
  }

  /** Is this transaction in a block the reader knows? Asked a few times: an indexer is a block or two behind its node. */
  async #isOnChain(txHash: string): Promise<boolean> {
    for (let i = 0; i < 6; i++) {
      try {
        if ((await this.client.get<BfTx>(`/txs/${txHash}`)) !== undefined) return true;
      } catch {
        return false;
      }
      if (i < 5) await this.#pause(2000);
    }
    return false;
  }

  async currentSlot(): Promise<number> {
    const tip = await this.tip();
    if (!tip || tip.slot === null) throw new CardafinError("PROVIDER_ERROR", "the chain reader has no latest block");
    return tip.slot;
  }
}
