// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The explorer port over a Blockfrost-style API.
//
// The test network keeps every transaction in memory and can count
// anything. A hosted indexer answers questions one request at a time and
// meters them, so this adapter is honest about three things:
//
//   * What cannot be counted is `null`, never a guess: how many transactions
//     ever, how many addresses were ever used, how many holders a token with
//     thousands of them has. The port says so; pages show a dash.
//   * Lists that would cost a request (or three) a row are bounded:
//     `detailRows` rows of an address's, an account's, a token's or a block's
//     transactions come with their amounts; the count beside them is still
//     the real one where the API has it.
//   * A pool's delegators are not listed (`delegatorsListed: false`).
//
// Everything a transaction is made of is cached: a transaction does not
// change once it is in a block, only whether its outputs have been spent.

import { parseAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { addAssets, hexToAssetName, nativeAssetsOf } from "../../core/assets.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type {
  ChainExplorer,
  ExplorerAddress,
  ExplorerAsset,
  ExplorerAssetInfo,
  ExplorerBlock,
  ExplorerBlockDetail,
  ExplorerCertificate,
  ExplorerHit,
  ExplorerMovement,
  ExplorerPool,
  ExplorerStake,
  ExplorerSummary,
  ExplorerTx,
  ExplorerTxKind,
  ExplorerTxRef,
  ExplorerTxSummary,
} from "../../ports/explorer.ts";
import type { BlockfrostChain } from "./chain.ts";
import { assetInfoOf } from "./chain.ts";
import type {
  BfAccountDelegation,
  BfAccountRegistration,
  BfAddressTotal,
  BfAssetAddress,
  BfAssetHistory,
  BfAssetRow,
  BfBlock,
  BfNetwork,
  BfTx,
  BfTxDelegation,
  BfTxMetadata,
  BfTxRef,
  BfTxStake,
  BfTxUtxos,
  BfTxWithdrawal,
} from "./shapes.ts";
import { assetsOf, big } from "./shapes.ts";
import type { YaciBlockTx, YaciDelegation, YaciStakeCert, YaciTx } from "./yaci.ts";
import { blockTxHashes, factsFromBytes, factsFromLists, isYaciTx, poolIdOfLeader, tokensChanged, txBytesOf, txOfYaci } from "./yaci.ts";
import { DEFAULT_KEY_DEPOSIT } from "../../core/tx-build.ts";

const SECOND = 1000;
const MINUTE = 60 * SECOND;

const TTL = {
  /** A transaction's own facts never change. */
  tx: 30 * MINUTE,
  /** …but which of its outputs are spent does. */
  txUtxos: 2 * MINUTE,
  block: 10 * MINUTE,
  list: 15 * SECOND,
  summary: 10 * SECOND,
  network: 5 * MINUTE,
  holders: MINUTE,
} as const;

/** The furthest back "latest transactions" goes: this many, newest first. */
export const LATEST_TX_WINDOW = 200;
/** Blocks walked back at most to fill a page of latest transactions. */
const MAX_BLOCK_WALK = 300;
const BLOCK_CHUNK = 30;

const neg = (assets: Assets): Assets => Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, -v]));
const cleaned = (assets: Assets): Assets => Object.fromEntries(Object.entries(assets).filter(([, v]) => v !== 0n));
const uniq = <T>(items: Iterable<T>): T[] => [...new Set(items)];

type TxParts = {
  tx: BfTx;
  inputs: BfTxUtxos["inputs"];
  outputs: BfTxUtxos["outputs"];
  epoch: number;
  /** Its stake certificates, when they were read from the transaction's own bytes (a reader without /txs/{hash}/stakes). */
  certificates?: ExplorerCertificate[];
};

export class BlockfrostExplorer implements ChainExplorer {
  readonly #network: Network;
  readonly #chain: BlockfrostChain;
  readonly #now: () => number;
  /** How many rows of a list get their amounts worked out (two or three requests a row, the first time). */
  readonly #detailRows: number;
  /** asset1… → unit, for every asset this process has looked at: the API cannot search by fingerprint. */
  readonly #byFingerprint = new Map<string, string>();
  #summary: { at: number; value: Promise<ExplorerSummary> } | undefined;

  constructor(opts: { network: Network; chain: BlockfrostChain; now?: () => number; detailRows?: number }) {
    this.#network = opts.network;
    this.#chain = opts.chain;
    this.#now = opts.now ?? Date.now;
    this.#detailRows = opts.detailRows ?? 20;
  }

  get #client() {
    return this.#chain.client;
  }

  // --- pieces ----------------------------------------------------------------------------------

  /** Whose coin this is, as a person would say: the stake account for a base address, else the address. */
  /** The newest block the cached lists of stake certificates (Yaci Store) are known to reach. */
  #certListsCover = -1;

  #owner(address: string): string {
    return this.#chain.stakeAddressOf(address) ?? address;
  }

  #block(hashOrNumber: string | number): Promise<BfBlock | undefined> {
    return this.#client.get<BfBlock>(`/blocks/${hashOrNumber}`, { ttl: TTL.block });
  }

  async #parts(hash: string): Promise<TxParts | null> {
    const raw = await this.#client.get<BfTx | YaciTx>(`/txs/${hash}`, { ttl: TTL.tx });
    if (!raw) return null;
    const [utxos, block] = await Promise.all([this.#client.get<BfTxUtxos>(`/txs/${hash}/utxos`, { ttl: TTL.txUtxos }), this.#block(typeof raw.block === "string" ? raw.block : raw.block_height)]);
    if (!utxos) return null;
    let tx: BfTx;
    let certificates: ExplorerCertificate[] | undefined;
    if (isYaciTx(raw)) {
      // Yaci Store's /txs/{hash} has no block hash, time, size or counts: the block and the transaction's own bytes say them.
      if (!block) return null;
      const rules = await this.#chain.rules().catch(() => undefined);
      const keyDeposit = rules?.keyDeposit ?? DEFAULT_KEY_DEPOSIT;
      const bytes = await this.#client.get<unknown>(`/txs/${hash}/cbor/hex`, { ttl: TTL.tx }).then(txBytesOf, () => undefined);
      let facts = factsFromBytes(bytes, { keyDeposit, networkId: networkId(this.#network) });
      if (!facts) {
        // Yaci did not keep the bytes (the usual case): its lists of every stake certificate on the chain say which are this transaction's.
        const sum = (rows: readonly { amount: BfTxUtxos["inputs"][number]["amount"] }[]): Assets => rows.reduce<Assets>((s, r) => addAssets(s, assetsOf(r.amount)), {});
        // Lists read before this transaction's block was made cannot have its certificates: read them again
        // (seen on a devnet: a delegation, asked about in the second it landed, was called a plain payment).
        if (raw.block_height > this.#certListsCover) {
          this.#client.forget("/stake/");
          this.#certListsCover = raw.block_height;
        }
        const list = <T>(path: string): Promise<T[]> => this.#client.all<T>(path, { ttl: TTL.list, maxPages: 5 }).catch(() => [] as T[]);
        const [registrations, deregistrations, delegations, withdrawals] = await Promise.all([
          list<YaciStakeCert>("/stake/registrations"),
          list<YaciStakeCert>("/stake/deregistrations"),
          list<YaciDelegation>("/stake/delegations"),
          this.#client.get<BfTxWithdrawal[]>(`/txs/${hash}/withdrawals`, { ttl: TTL.tx }).catch(() => undefined),
        ]);
        facts = factsFromLists(raw, { registrations, deregistrations, delegations, withdrawals: withdrawals?.length ?? 0 }, { keyDeposit, mintedTokens: tokensChanged(sum(utxos.inputs), sum(utxos.outputs)) });
      }
      tx = txOfYaci(raw, block, facts);
      certificates = facts.certificates;
    } else {
      tx = raw;
    }
    // Collateral is spent only by a failed script; reference inputs are read, not spent.
    const failed = tx.valid_contract === false;
    return {
      tx,
      inputs: utxos.inputs.filter((i) => i.reference !== true && (i.collateral === true) === failed),
      outputs: utxos.outputs.filter((o) => (o.collateral === true) === failed),
      epoch: block?.epoch ?? 0,
      ...(certificates ? { certificates } : {}),
    };
  }

  #kind(tx: BfTx): ExplorerTxKind {
    if (tx.stake_cert_count + tx.delegation_count > 0) return "delegation";
    if (tx.asset_mint_or_burn_count > 0) return "mint";
    return "payment";
  }

  /** What was minted (positive) or burned (negative): what came out less what went in, token by token. */
  #mint(p: TxParts): Assets {
    if (p.tx.asset_mint_or_burn_count === 0) return {};
    const out = nativeAssetsOf(p.outputs.reduce<Assets>((s, o) => addAssets(s, assetsOf(o.amount)), {}));
    const inn = nativeAssetsOf(p.inputs.reduce<Assets>((s, i) => addAssets(s, assetsOf(i.amount)), {}));
    return cleaned(addAssets(out, neg(inn)));
  }

  #movement(p: TxParts): ExplorerMovement {
    const fromOwners = uniq(p.inputs.map((i) => this.#owner(i.address)));
    const fromSet = new Set(fromOwners);
    const to = new Map<string, Assets>();
    for (const o of p.outputs) {
      const owner = this.#owner(o.address);
      if (fromSet.has(owner)) continue;
      to.set(owner, addAssets(to.get(owner) ?? {}, assetsOf(o.amount)));
    }
    return {
      from: fromOwners.map((owner) => ({ owner, label: null })),
      to: [...to].map(([owner, assets]) => ({ owner, label: null, assets })),
      moved: [...to.values()].reduce<Assets>((s, a) => addAssets(s, a), {}),
    };
  }

  #summaryOf(p: TxParts): ExplorerTxSummary {
    return {
      hash: p.tx.hash,
      at: p.tx.block_time * 1000,
      epoch: p.epoch,
      slot: p.tx.slot,
      block: p.tx.block_height,
      kind: this.#kind(p.tx),
      fee: big(p.tx.fees),
      inputs: p.inputs.length,
      outputs: p.outputs.length,
      movement: this.#movement(p),
      mint: this.#mint(p),
      note: null,
    };
  }

  /** What a transaction did to a set of addresses: in less out. */
  #ref(p: TxParts, touches: (address: string) => boolean): ExplorerTxRef {
    let net: Assets = {};
    for (const i of p.inputs) if (touches(i.address)) net = addAssets(net, neg(assetsOf(i.amount)));
    for (const o of p.outputs) if (touches(o.address)) net = addAssets(net, assetsOf(o.amount));
    return { hash: p.tx.hash, at: p.tx.block_time * 1000, epoch: p.epoch, block: p.tx.block_height, kind: this.#kind(p.tx), net: cleaned(net), fee: big(p.tx.fees) };
  }

  async #refs(hashes: readonly string[], touches: (address: string) => boolean): Promise<ExplorerTxRef[]> {
    const parts = await Promise.all(hashes.map((h) => this.#parts(h)));
    return parts.filter((p): p is TxParts => p !== null).map((p) => this.#ref(p, touches));
  }

  #poolTicker(poolId: string | null): string | null {
    return poolId ? (this.#chain.knownPools().get(poolId)?.ticker ?? null) : null;
  }

  #blockOf(b: BfBlock): ExplorerBlock {
    const poolId = poolIdOfLeader(b.slot_leader);
    return {
      number: b.height ?? 0,
      hash: b.hash,
      slot: b.slot ?? 0,
      epoch: b.epoch ?? 0,
      at: b.time * 1000,
      madeBy: poolId ? { poolId, ticker: this.#poolTicker(poolId) ?? "" } : null,
      txCount: b.tx_count,
      size: b.size,
      fees: big(b.fees),
    };
  }

  // --- the chain as a whole ----------------------------------------------------------------------

  chainSummary(): Promise<ExplorerSummary> {
    const now = this.#now();
    // Every page asks for this (the rail shows the newest block): one answer serves them all for a few seconds.
    if (this.#summary && now - this.#summary.at < TTL.summary) return this.#summary.value;
    const value = this.#readSummary().catch((error) => {
      this.#summary = undefined;
      throw error;
    });
    this.#summary = { at: now, value };
    return value;
  }

  async #readSummary(): Promise<ExplorerSummary> {
    const [tip, epoch, genesis, network] = await Promise.all([
      this.#chain.tip(),
      this.#chain.epoch().catch(() => undefined),
      this.#chain.genesis().catch(() => undefined),
      this.#client.get<BfNetwork>("/network", { ttl: TTL.network }).catch(() => undefined),
    ]);
    // The pool list is thousands of rows (half a minute on a small reader): every page waits on this
    // summary, so it never waits on that. Until the list has been read once, how many pools is not known.
    const pools = this.#chain.knownPools().size;
    if (pools === 0) void this.#chain.listPools().catch(() => {});
    const nowSeconds = this.#now() / 1000;
    // The epoch's own record where the API has one; else the genesis says how long an epoch is, and the tip how far in it is.
    const length = epoch ? Math.max(1, epoch.end_time - epoch.start_time) : Math.max(1, (genesis?.epoch_length ?? 432_000) * (genesis?.slot_length ?? 1));
    const progress = epoch ? (nowSeconds - epoch.start_time) / length : ((tip?.epoch_slot ?? 0) * (genesis?.slot_length ?? 1)) / length;
    return {
      network: this.#network,
      epoch: epoch?.epoch ?? tip?.epoch ?? 0,
      epochProgress: Math.min(1, Math.max(0, progress)),
      epochLengthSeconds: length,
      tip: tip && tip.height !== null && tip.slot !== null ? { block: tip.height, slot: tip.slot, at: tip.time * 1000 } : null,
      txCount: null,
      txsLast24h: null,
      txsByHour: [],
      txsWaiting: null,
      utxos: null,
      addressesUsed: null,
      circulatingLovelace: big(network?.supply.circulating),
      stakeRegistered: null,
      stakeDelegated: null,
      // Yaci Store says the stake that counts this epoch ("active"), not the stake as of now ("live").
      stakedLovelace: big(network?.stake.live ?? network?.stake.active),
      pools: pools > 0 ? pools : null,
      assets: null,
      kind: "real",
    };
  }

  /** The newest `count` blocks ending at `from` (a hash), newest first, `from` included. */
  async #blocksBack(from: BfBlock, count: number): Promise<BfBlock[]> {
    if (count <= 1) return [from];
    const path = `/blocks/${from.hash}/previous`;
    const previous = await this.#client.get<BfBlock[]>(path, { ttl: TTL.block, query: { count: Math.min(100, count - 1) } });
    if (previous === undefined && this.#client.lacksRoute(path) && from.height !== null) {
      // No such route (Yaci Store): the blocks before it, one by one, by number.
      const numbers: number[] = [];
      for (let n = from.height - 1; n >= 0 && numbers.length < Math.min(100, count - 1); n--) numbers.push(n);
      const blocks = await Promise.all(numbers.map((n) => this.#block(n).catch(() => undefined)));
      const found: BfBlock[] = [];
      // Stop at the first gap: a list of blocks with one missing is not a chain.
      for (const b of blocks) {
        if (!b) break;
        found.push(b);
      }
      return [from, ...found];
    }
    // The API answers oldest first.
    return [from, ...[...(previous ?? [])].reverse()];
  }

  async latestBlocks(limit: number, offset: number): Promise<{ blocks: ExplorerBlock[]; total: number }> {
    const tip = await this.#chain.tip();
    if (!tip || tip.height === null) return { blocks: [], total: 0 };
    const start = offset === 0 ? tip : tip.height - offset >= 0 ? await this.#block(tip.height - offset) : undefined;
    if (!start) return { blocks: [], total: tip.height + 1 };
    const blocks = await this.#blocksBack(start, limit);
    return { blocks: blocks.slice(0, limit).map((b) => this.#blockOf(b)), total: tip.height + 1 };
  }

  async #blockTxs(hash: string, max: number): Promise<string[]> {
    return blockTxHashes(await this.#client.get<(string | YaciBlockTx)[]>(`/blocks/${hash}/txs`, { ttl: TTL.block, query: { count: Math.min(100, max), order: "asc" } }));
  }

  async blockDetail(numberOrHash: string): Promise<ExplorerBlockDetail | null> {
    const q = numberOrHash.trim().toLowerCase();
    if (!/^\d{1,12}$/.test(q) && !/^[0-9a-f]{64}$/.test(q)) return null;
    const block = await this.#block(q);
    if (!block || block.height === null) return null;
    const hashes = block.tx_count > 0 ? await this.#blockTxs(block.hash, this.#detailRows) : [];
    const parts = await Promise.all(hashes.slice(0, this.#detailRows).map((h) => this.#parts(h)));
    return {
      ...this.#blockOf(block),
      previous: block.previous_block ? block.height - 1 : null,
      next: block.next_block ? block.height + 1 : null,
      txs: parts.filter((p): p is TxParts => p !== null).map((p) => this.#summaryOf(p)),
    };
  }

  async latestTxs(limit: number, offset: number): Promise<{ txs: ExplorerTxSummary[]; total: number | null }> {
    if (offset + limit > LATEST_TX_WINDOW) limit = Math.max(0, LATEST_TX_WINDOW - offset);
    const tip = await this.#chain.tip();
    if (!tip || limit === 0) return { txs: [], total: null };
    // Walk back from the tip, block by block, until there are enough.
    const hashes: string[] = [];
    let from: BfBlock | undefined = tip;
    let walked = 0;
    while (from && hashes.length < offset + limit && walked < MAX_BLOCK_WALK) {
      const blocks: BfBlock[] = await this.#blocksBack(from, BLOCK_CHUNK);
      for (const b of blocks) {
        walked += 1;
        if (b.tx_count > 0) hashes.push(...[...(await this.#blockTxs(b.hash, 100))].reverse());
        if (hashes.length >= offset + limit) break;
      }
      const oldest: BfBlock = blocks[blocks.length - 1]!;
      from = blocks.length > 1 && oldest.previous_block ? await this.#block(oldest.previous_block) : undefined;
    }
    const parts = await Promise.all(hashes.slice(offset, offset + limit).map((h) => this.#parts(h)));
    return { txs: parts.filter((p): p is TxParts => p !== null).map((p) => this.#summaryOf(p)), total: null };
  }

  async txDetail(hash: string): Promise<ExplorerTx | null> {
    const h = hash.toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(h)) return null;
    const p = await this.#parts(h);
    if (!p) return null;
    const [stakes, delegations, withdrawals, metadata] = await Promise.all([
      // Asked for with a delegation too: a registration nearly always comes with one, and some readers undercount the certificates.
      p.tx.stake_cert_count + p.tx.delegation_count > 0 ? this.#client.get<BfTxStake[]>(`/txs/${h}/stakes`, { ttl: TTL.tx }) : undefined,
      p.tx.delegation_count > 0 ? this.#client.get<BfTxDelegation[]>(`/txs/${h}/delegations`, { ttl: TTL.tx }) : undefined,
      p.tx.withdrawal_count > 0 ? this.#client.get<BfTxWithdrawal[]>(`/txs/${h}/withdrawals`, { ttl: TTL.tx }) : undefined,
      this.#client.get<BfTxMetadata[]>(`/txs/${h}/metadata`, { ttl: TTL.tx }).catch(() => undefined),
    ]);
    const certificates: (ExplorerCertificate & { order: number })[] = p.certificates ? p.certificates.map((c, order) => ({ ...c, poolTicker: this.#poolTicker(c.poolId), order })) : [
      ...(stakes ?? []).map((s) => ({ order: s.cert_index, type: s.registration ? ("registration" as const) : ("deregistration" as const), rewardAddress: s.address, label: null, poolId: null, poolTicker: null })),
      ...(delegations ?? []).map((d) => ({ order: d.cert_index, type: "delegation" as const, rewardAddress: d.address, label: null, poolId: d.pool_id, poolTicker: this.#poolTicker(d.pool_id) })),
    ].sort((a, b) => a.order - b.order);
    return {
      ...this.#summaryOf(p),
      blockHash: p.tx.block,
      size: p.tx.size,
      deposit: big(p.tx.deposit),
      inputList: p.inputs.map((i) => ({ txHash: i.tx_hash, outputIndex: i.output_index, address: i.address, label: null, assets: assetsOf(i.amount) })),
      outputList: p.outputs.map((o) => ({ outputIndex: o.output_index, address: o.address, label: null, assets: assetsOf(o.amount), spentBy: o.consumed_by_tx ?? null })),
      certificates: certificates.map(({ order: _order, ...c }) => c),
      withdrawals: (withdrawals ?? []).map((w) => ({ rewardAddress: w.address, label: null, amount: big(w.amount) })),
      metadata: (Array.isArray(metadata) ? metadata : []).map((m) => ({ label: Number(m.label), value: m.json_metadata })).filter((m) => Number.isFinite(m.label)),
    };
  }

  // --- addresses and stake accounts ---------------------------------------------------------------

  async addressDetail(address: string, limit: number): Promise<ExplorerAddress | null> {
    const parsed = parseAddress(address.trim());
    if (!parsed.ok || parsed.value.kind === "reward" || parsed.value.networkId !== networkId(this.#network)) return null;
    const a = parsed.value;
    const rows = Math.max(1, Math.min(limit, this.#detailRows));
    const [held, total, latest] = await Promise.all([
      this.#chain.getUtxosBatch([a.bech32]),
      this.#client.get<BfAddressTotal>(`/addresses/${a.bech32}/total`, { ttl: TTL.list }),
      this.#client.get<BfTxRef[]>(`/addresses/${a.bech32}/transactions`, { ttl: TTL.list, query: { count: rows, order: "desc" } }),
    ]);
    const utxos = (held.get(a.bech32) ?? []).map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, assets: u.assets }));
    const txs = await this.#refs((latest ?? []).map((t) => t.tx_hash), (x) => x === a.bech32);
    return {
      address: a.bech32,
      label: null,
      kind: a.kind,
      paymentCredential: a.paymentCredentialHex ?? null,
      paymentIsScript: a.headerType <= 7 && a.headerType % 2 === 1,
      stakeAddress: this.#chain.stakeAddressOf(a.bech32),
      used: (total?.tx_count ?? 0) > 0 || utxos.length > 0,
      balance: utxos.reduce<Assets>((s, u) => addAssets(s, u.assets), {}),
      utxos,
      txs,
      txCount: total?.tx_count ?? (await this.#countTxs(a.bech32, txs.length)),
    };
  }

  /** How many transactions an address has, on a reader with no /addresses/{a}/total: counted, a page at a time, up to a thousand. */
  async #countTxs(address: string, atLeast: number): Promise<number> {
    if (!this.#client.lacksRoute(`/addresses/${address}/total`)) return atLeast;
    const all = await this.#client.all<BfTxRef>(`/addresses/${address}/transactions`, { ttl: TTL.list, maxPages: 10 }).catch(() => [] as BfTxRef[]);
    return Math.max(atLeast, all.length);
  }

  async stakeDetail(rewardAddress: string, limit: number): Promise<ExplorerStake | null> {
    const parsed = parseAddress(rewardAddress.trim());
    if (!parsed.ok || parsed.value.kind !== "reward" || !parsed.value.stakeCredentialHex || parsed.value.networkId !== networkId(this.#network)) return null;
    const reward = parsed.value.bech32;
    const rows = Math.max(1, Math.min(limit, this.#detailRows));
    const [state, addresses, utxos, total, registrations, delegations] = await Promise.all([
      this.#chain.getStakeAccount(reward),
      this.#chain.getAccountAddresses(reward),
      this.#chain.getStakeUtxos(reward),
      this.#client.get<BfAddressTotal>(`/accounts/${reward}/addresses/total`, { ttl: MINUTE }).catch(() => undefined),
      this.#client.get<BfAccountRegistration[]>(`/accounts/${reward}/registrations`, { ttl: MINUTE, query: { count: 5, order: "desc" } }),
      this.#client.get<BfAccountDelegation[]>(`/accounts/${reward}/delegations`, { ttl: MINUTE, query: { count: 5, order: "desc" } }),
    ]);
    const mine = new Set(addresses);
    // The newest transactions of the account: the newest of each of its addresses, merged. (The first twenty addresses: an account with more is rare.)
    const lists = await Promise.all(addresses.slice(0, 20).map((a) => this.#client.get<BfTxRef[]>(`/addresses/${a}/transactions`, { ttl: TTL.list, query: { count: rows, order: "desc" } })));
    const newest = new Map<string, BfTxRef>();
    for (const t of lists.flatMap((l) => l ?? [])) newest.set(t.tx_hash, t);
    const ordered = [...newest.values()].sort((x, y) => y.block_height - x.block_height || (y.tx_index ?? 0) - (x.tx_index ?? 0)).slice(0, rows);
    const txs = await this.#refs(ordered.map((t) => t.tx_hash), (x) => mine.has(x));

    const certRows = [
      ...(registrations ?? []).map((r) => ({ txHash: r.tx_hash, type: r.action === "registered" ? ("registration" as const) : ("deregistration" as const), poolId: null as string | null })),
      ...(delegations ?? []).map((d) => ({ txHash: d.tx_hash, type: "delegation" as const, poolId: d.pool_id as string | null })),
    ];
    const certTxs = await Promise.all(certRows.map((c) => this.#parts(c.txHash)));
    const certificates = certRows
      .map((c, i) => ({ txHash: c.txHash, at: (certTxs[i]?.tx.block_time ?? 0) * 1000, epoch: certTxs[i]?.epoch ?? 0, type: c.type, poolId: c.poolId, poolTicker: this.#poolTicker(c.poolId) }))
      .sort((x, y) => y.at - x.at);

    const byAddress = new Map<string, { balance: Assets; utxos: number }>(addresses.map((a) => [a, { balance: {}, utxos: 0 }]));
    for (const u of utxos) {
      const entry = byAddress.get(u.address) ?? { balance: {}, utxos: 0 };
      byAddress.set(u.address, { balance: addAssets(entry.balance, u.assets), utxos: entry.utxos + 1 });
    }
    const list = [...byAddress].map(([address, v]) => ({ address, label: null, balance: v.balance, utxos: v.utxos }));
    return {
      rewardAddress: reward,
      label: null,
      stakeCredential: parsed.value.stakeCredentialHex,
      registered: state.registered,
      poolId: state.poolId,
      poolTicker: this.#poolTicker(state.poolId),
      delegatedSinceEpoch: state.delegatedSinceEpoch,
      rewards: state.rewardsLovelace,
      addresses: list,
      total: list.reduce<Assets>((s, a) => addAssets(s, a.balance), {}),
      txs,
      txCount: total?.tx_count ?? newest.size,
      certificates,
    };
  }

  // --- assets ------------------------------------------------------------------------------------

  #assetShell(unit: string): ExplorerAssetInfo {
    const assetNameHex = unit.slice(56);
    const fingerprint = unitFingerprint(unit);
    this.#byFingerprint.set(fingerprint, unit);
    return { unit, policyId: unit.slice(0, 56), assetNameHex, fingerprint, name: assetNameHex ? hexToAssetName(assetNameHex) || null : null, ticker: null, decimals: 0, kind: "unknown", image: null, description: null };
  }

  async assetDetail(unitOrFingerprint: string, limit: number): Promise<ExplorerAsset | null> {
    const q = unitOrFingerprint.trim().toLowerCase();
    const unit = q.startsWith("asset1") ? this.#byFingerprint.get(q) : /^[0-9a-f]{56,120}$/.test(q) ? q : undefined;
    if (!unit) return null;
    const asset = await this.#chain.asset(unit);
    if (!asset) return null;
    const info = assetInfoOf(asset);
    const rows = Math.max(1, Math.min(limit, this.#detailRows));
    const [holders, history, latest] = await Promise.all([
      this.#client.all<BfAssetAddress>(`/assets/${unit}/addresses`, { ttl: TTL.holders, maxPages: 3 }),
      this.#chain.assetHistory(unit, 10),
      this.#client.get<BfTxRef[]>(`/assets/${unit}/transactions`, { ttl: TTL.list, query: { count: 100, order: "desc" } }),
    ]);
    const ranked = [...holders].sort((a, b) => (big(b.quantity) > big(a.quantity) ? 1 : big(b.quantity) < big(a.quantity) ? -1 : 0));
    const [mintParts, txParts] = await Promise.all([
      Promise.all((history ?? []).map((m) => this.#parts(m.tx_hash))),
      Promise.all((latest ?? []).slice(0, rows).map((t) => this.#parts(t.tx_hash))),
    ]);
    const txs = txParts
      .filter((p): p is TxParts => p !== null)
      .map((p) => {
        const minted = this.#mint(p)[unit] ?? 0n;
        const senders = new Set(p.inputs.map((i) => this.#owner(i.address)));
        const handedOver = p.outputs.filter((o) => !senders.has(this.#owner(o.address))).reduce((n, o) => n + (assetsOf(o.amount)[unit] ?? 0n), 0n);
        return { hash: p.tx.hash, at: p.tx.block_time * 1000, epoch: p.epoch, kind: this.#kind(p.tx), moved: handedOver > 0n ? handedOver : minted < 0n ? -minted : minted };
      });
    const fingerprint = asset.fingerprint || unitFingerprint(unit);
    this.#byFingerprint.set(fingerprint, unit);
    return {
      unit,
      policyId: info.policyId,
      assetNameHex: info.assetNameHex,
      fingerprint,
      name: info.name,
      ticker: info.ticker,
      decimals: info.decimals,
      kind: info.kind,
      image: info.image,
      description: info.description,
      supply: big(asset.quantity),
      holders: ranked.slice(0, limit).map((h) => ({ address: h.address, label: null, quantity: big(h.quantity) })),
      // Three pages were read: fewer rows than that is every holder; more, and the number is not known.
      holderCount: holders.truncated ? null : holders.length,
      mints: (history ?? []).map((m, i) => ({ txHash: m.tx_hash, at: (mintParts[i]?.tx.block_time ?? 0) * 1000, quantity: m.action === "burned" ? -big(m.amount) : big(m.amount) })),
      txs,
      txCount: latest && latest.length < 100 ? latest.length : null,
    };
  }

  /** The newest hundred assets on the chain: a real network has millions, and no page lists them all. */
  async assetList(): Promise<(ExplorerAssetInfo & { supply: bigint; holderCount: number | null })[]> {
    const rows = (await this.#client.get<BfAssetRow[]>("/assets", { ttl: MINUTE, query: { count: 100, order: "desc" } })) ?? [];
    return rows.map((r) => ({ ...this.#assetShell(r.asset), supply: big(r.quantity), holderCount: null }));
  }

  // --- pools -------------------------------------------------------------------------------------

  async poolList(): Promise<ExplorerPool[]> {
    const pools = await this.#chain.listPools();
    const made = this.#chain.poolBlocks();
    return pools.map((p) => ({ ...p, blocksMade: made.get(p.poolId) ?? 0, delegators: [], delegatorsListed: false }));
  }

  // --- search ------------------------------------------------------------------------------------

  async search(query: string): Promise<ExplorerHit[]> {
    const q = query.trim();
    const lower = q.toLowerCase();
    if (q === "") return [];
    const hits: ExplorerHit[] = [];
    const netId = networkId(this.#network);
    if (/^[0-9a-f]{64}$/.test(lower)) {
      // A transaction, a block, or an asset with a four-byte name: all are 64 hex characters.
      const [tx, block, asset] = await Promise.all([
        this.#client.get<BfTx>(`/txs/${lower}`, { ttl: TTL.tx }).catch(() => undefined),
        this.#block(lower).catch(() => undefined),
        this.#chain.asset(lower).catch(() => undefined),
      ]);
      if (tx) hits.push({ kind: "tx", id: lower, label: null });
      if (block && block.height !== null) hits.push({ kind: "block", id: String(block.height), label: null });
      if (asset) hits.push({ kind: "asset", id: asset.asset, label: assetInfoOf(asset).name });
      return hits;
    }
    if (/^\d{1,12}$/.test(lower)) {
      const block = await this.#block(Number(lower)).catch(() => undefined);
      return block && block.height !== null ? [{ kind: "block", id: String(block.height), label: null }] : [];
    }
    if (/^(addr|addr_test)1/.test(lower)) {
      const a = parseAddress(lower);
      return a.ok && a.value.kind !== "reward" && a.value.networkId === netId ? [{ kind: "address", id: a.value.bech32, label: null }] : [];
    }
    if (/^(stake|stake_test)1/.test(lower)) {
      const a = parseAddress(lower);
      return a.ok && a.value.kind === "reward" && a.value.networkId === netId ? [{ kind: "stake", id: a.value.bech32, label: null }] : [];
    }
    if (lower.startsWith("asset1")) {
      const unit = this.#byFingerprint.get(lower);
      return unit ? [{ kind: "asset", id: unit, label: null }] : [];
    }
    if (/^[0-9a-f]{56}$/.test(lower)) {
      // A policy: its assets (the first twenty).
      const rows = (await this.#client.get<BfAssetRow[]>(`/assets/policy/${lower}`, { ttl: MINUTE, query: { count: 20 } })) ?? [];
      return rows.map((r) => ({ kind: "asset" as const, id: r.asset, label: this.#assetShell(r.asset).name }));
    }
    if (/^[0-9a-f]{58,120}$/.test(lower)) {
      const asset = await this.#chain.asset(lower);
      return asset ? [{ kind: "asset", id: asset.asset, label: assetInfoOf(asset).name }] : [];
    }
    if (q.length < 2) return [];
    // Words: a pool by its id, ticker or name. (Tokens cannot be searched by name on a hosted indexer.)
    const pools = await this.#chain.listPools().catch(() => []);
    for (const p of pools) {
      if (p.poolId === lower || p.ticker.toLowerCase() === lower || (lower.length >= 3 && p.name.toLowerCase().includes(lower))) hits.push({ kind: "pool", id: p.poolId, label: p.ticker ? `${p.ticker} · ${p.name}` : p.name || null });
    }
    // An exact ticker first, then names.
    return hits.sort((a, b) => Number(!(a.label ?? "").toLowerCase().startsWith(`${lower} ·`)) - Number(!(b.label ?? "").toLowerCase().startsWith(`${lower} ·`))).slice(0, 40);
  }
}
