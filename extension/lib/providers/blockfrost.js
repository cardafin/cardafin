// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Chain data through a Blockfrost-style API the person chose themselves:
//
//   * Blockfrost, with their OWN project key (sent as the `project_id`
//     header to cardano-<network>.blockfrost.io and nowhere else); or
//   * any server that speaks the same paths — their own node behind
//     blockfrost-backend-ryo or Dolos, say — at a URL they typed.
//
// With their own node, nobody but them learns which addresses this wallet
// asks about. With Blockfrost, Blockfrost does (as Koios does when Koios is
// used): the wallet says which host that is (lib/features.js providerInfo).
//
// The shape is the one every provider has (./index.js).

import { assetInfoFrom, readCip25, splitUnit } from '../assets.js';
import { hexBytes, httpClient, networkError, ProviderError } from './http.js';

export const BLOCKFROST_URLS = {
  preview: 'https://cardano-preview.blockfrost.io/api/v0',
  preprod: 'https://cardano-preprod.blockfrost.io/api/v0',
  mainnet: 'https://cardano-mainnet.blockfrost.io/api/v0',
};

const PAGE = 100;
const MAX_PAGES = 20;

const big = (v) => (v === null || v === undefined || v === '' ? 0n : BigInt(v));

export function assetsFromAmount(amount) {
  const assets = { lovelace: 0n };
  for (const a of amount ?? []) assets[a.unit] = (assets[a.unit] ?? 0n) + big(a.quantity);
  return assets;
}

const utxoOf = (u, txHash = u.tx_hash) => ({
  txHash,
  outputIndex: Number(u.output_index ?? u.tx_index),
  address: u.address,
  assets: assetsFromAmount(u.amount),
  ...(typeof u.inline_datum === 'string' && /^([0-9a-f]{2})+$/i.test(u.inline_datum) ? { inlineDatum: u.inline_datum.toLowerCase() } : typeof u.data_hash === 'string' && /^[0-9a-f]{64}$/i.test(u.data_hash) ? { datumHash: u.data_hash.toLowerCase() } : {}),
});

/**
 * @param {{ network: string, base?: string, projectId?: string, fetch?: typeof fetch }} opts
 * `base`: the API's address, path and all; left out, Blockfrost's own for the network (which needs `projectId`).
 */
export function createBlockfrostProvider({ network, base = BLOCKFROST_URLS[network], projectId, fetch, timeoutMs, retryDelayMs, sleep } = {}) {
  if (!base) throw new Error(`no Blockfrost for ${network}`);
  const client = httpClient({ base, fetch, timeoutMs, retryDelayMs, sleep, name: 'the chain data source' });
  const headers = projectId ? { project_id: String(projectId) } : {};
  const request = (path, options = {}) => client(path, { ...options, headers: { ...headers, ...(options.headers ?? {}) } });

  async function one(path) {
    const res = await request(path, { raw: true });
    if (res.status === 404) return null;
    if (res.status === 403 || res.status === 401) throw networkError('the chain data source refused the key');
    if (!res.ok) throw networkError(`the chain data source answered ${res.status}`, { status: res.status, url: path });
    try {
      return await res.json();
    } catch {
      throw networkError('the chain data source sent something that is not JSON', { url: path });
    }
  }

  async function paged(path, { maxPages = MAX_PAGES, order } = {}) {
    const out = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const rows = await one(`${path}${path.includes('?') ? '&' : '?'}count=${PAGE}&page=${page}${order ? `&order=${order}` : ''}`);
      if (rows === null) return out;
      if (!Array.isArray(rows)) throw networkError('the chain data source sent an unexpected answer', { url: path });
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
    return out;
  }

  let paramsCache = null;

  return {
    network,
    networkId: network === 'mainnet' ? 1 : 0,
    base,

    async tip() {
      const t = await one('/blocks/latest');
      if (!t || typeof t.slot !== 'number') throw networkError('the chain data source has no latest block');
      return { slot: Number(t.slot), epoch: Number(t.epoch), time: Number(t.time) * 1000, block: Number(t.height) };
    },

    async params() {
      const { epoch } = await this.tip();
      if (paramsCache?.epoch === epoch) return { ...paramsCache.params };
      const p = await one('/epochs/latest/parameters');
      if (!p || p.min_fee_a === undefined) throw networkError('the chain data source has no protocol parameters');
      const params = {
        minFeeA: Number(p.min_fee_a),
        minFeeB: Number(p.min_fee_b),
        coinsPerUtxoByte: Number(p.coins_per_utxo_size ?? p.coins_per_utxo_word),
        maxTxSize: Number(p.max_tx_size),
        maxValSize: Number(p.max_val_size),
        keyDeposit: Number(p.key_deposit),
        poolDeposit: Number(p.pool_deposit),
      };
      paramsCache = { epoch, params };
      return { ...params };
    },

    async utxos(addresses) {
      const out = [];
      for (const address of new Set(addresses)) out.push(...(await paged(`/addresses/${address}/utxos`)).map((u) => utxoOf(u)));
      return out;
    },

    /** Outputs by reference, spent or not: /txs/{hash}/utxos lists a transaction's outputs with their index. */
    async outputs(refs) {
      const out = [];
      const byTx = new Map();
      for (const r of refs) byTx.set(r.txHash, [...(byTx.get(r.txHash) ?? []), Number(r.outputIndex)]);
      for (const [hash, indexes] of byTx) {
        const t = await one(`/txs/${hash}/utxos`);
        for (const o of t?.outputs ?? []) {
          if (typeof o?.address !== 'string' || !Number.isInteger(o.output_index) || !indexes.includes(o.output_index)) continue;
          out.push(utxoOf(o, hash));
        }
      }
      return out;
    },

    async accountAddresses(stakeAddress) {
      return [...new Set((await paged(`/accounts/${stakeAddress}/addresses`)).map((r) => r.address).filter((a) => typeof a === 'string'))];
    },

    async account(stakeAddress) {
      const a = await one(`/accounts/${stakeAddress}`);
      if (!a) return { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n };
      const registered = a.active === true || a.registered === true;
      return { registered, poolId: a.pool_id ?? null, rewards: big(a.withdrawable_amount), controlled: big(a.controlled_amount), drep: a.drep_id ?? null, deposit: registered ? BigInt((await this.params()).keyDeposit) : 0n };
    },

    /** Newest first; `before` is a time in ms. */
    async txs(addresses, { before, limit = 20 } = {}) {
      const n = Math.max(1, Math.min(Number(limit) || 20, 100));
      const beforeSeconds = before === undefined || before === null ? Infinity : Math.floor(Number(before) / 1000);
      const seen = new Map();
      for (const address of new Set(addresses)) {
        for (const r of await paged(`/addresses/${address}/transactions`, { order: 'desc', maxPages: 2 })) {
          if (Number(r.block_time) < beforeSeconds && !seen.has(r.tx_hash)) seen.set(r.tx_hash, { height: Number(r.block_height), time: Number(r.block_time) });
        }
      }
      const newest = [...seen].sort((a, b) => b[1].height - a[1].height).slice(0, n);
      const out = [];
      for (const [hash, { height, time }] of newest) {
        const [t, io] = [await one(`/txs/${hash}`), await one(`/txs/${hash}/utxos`)];
        if (!t || !io) continue;
        const side = (x) => ({ address: x.address ?? null, assets: assetsFromAmount(x.amount) });
        const inputs = (io.inputs ?? []).filter((x) => !x.collateral && !x.reference).map(side);
        const outputs = (io.outputs ?? []).filter((x) => !x.collateral).map(side);
        const certs = [];
        if (Number(t.stake_cert_count) > 0) for (const c of (await one(`/txs/${hash}/stakes`)) ?? []) certs.push({ type: c.registration ? 'registration' : 'deregistration', stakeAddress: c.address ?? null, poolId: null });
        if (Number(t.delegation_count) > 0) for (const c of (await one(`/txs/${hash}/delegations`)) ?? []) certs.push({ type: 'delegation', stakeAddress: c.address ?? null, poolId: c.pool_id ?? null });
        const withdrawals = Number(t.withdrawal_count) > 0 ? ((await one(`/txs/${hash}/withdrawals`)) ?? []).map((w) => ({ rewardAddress: w.address, amount: big(w.amount) })) : [];
        const net = {};
        for (const o of outputs) for (const [unit, q] of Object.entries(o.assets)) if (unit !== 'lovelace') net[unit] = (net[unit] ?? 0n) + q;
        for (const i of inputs) for (const [unit, q] of Object.entries(i.assets)) if (unit !== 'lovelace') net[unit] = (net[unit] ?? 0n) - q;
        out.push({ hash, at: time * 1000, block: height, inputs, outputs, fee: big(t.fees), certs, withdrawals, mint: Object.fromEntries(Object.entries(net).filter(([, q]) => q !== 0n)) });
      }
      return out;
    },

    async assets(units) {
      const out = {};
      for (const unit of new Set(units.filter((u) => u !== 'lovelace'))) {
        const { policyId, assetNameHex } = splitUnit(unit);
        const a = await one(`/assets/${unit}`);
        if (!a) continue;
        const onchain = a.onchain_metadata && typeof a.onchain_metadata === 'object' ? a.onchain_metadata : null;
        out[unit] = assetInfoFrom({
          unit,
          registry: a.metadata ? { name: a.metadata.name, ticker: a.metadata.ticker, decimals: a.metadata.decimals, description: a.metadata.description, logo: a.metadata.logo } : null,
          cip25: onchain ? readCip25({ 721: { [policyId]: { [assetNameHex]: onchain } } }, policyId, assetNameHex) : null,
          supply: a.quantity ?? null,
        });
      }
      return out;
    },

    async pools({ query } = {}) {
      const q = String(query ?? '').trim();
      const ids = /^pool1[0-9a-z]+$/.test(q) ? [q] : (await paged('/pools', { maxPages: 1 })).slice(0, 20);
      const out = [];
      for (const id of ids) {
        const p = await one(`/pools/${id}`);
        if (!p) continue;
        const meta = await one(`/pools/${id}/metadata`).catch(() => null);
        if (q && !/^pool1/.test(q) && !String(meta?.ticker ?? '').toLowerCase().includes(q.toLowerCase())) continue;
        out.push({ id: p.pool_id, ticker: meta?.ticker ?? null, name: meta?.name ?? p.pool_id, saturation: p.live_saturation ?? null, margin: Number(p.margin_cost ?? 0), fixedCost: String(p.fixed_cost ?? '0'), pledge: String(p.declared_pledge ?? '0'), liveStake: String(p.live_stake ?? '0'), delegators: p.live_delegators ?? null, retiringEpoch: p.retirement?.[0] ?? null, current: false });
      }
      return out;
    },

    async submit(cborHex) {
      const res = await request('/tx/submit', { method: 'POST', body: hexBytes(cborHex), headers: { 'content-type': 'application/cbor' }, raw: true });
      const text = (await res.text()).trim();
      if (res.ok) {
        const hash = text.replace(/^"|"$/g, '');
        if (!/^[0-9a-f]{64}$/.test(hash)) throw networkError('the chain data source took the transaction but did not say its id');
        return hash;
      }
      let words = text.slice(0, 600);
      try {
        const j = JSON.parse(text);
        words = String(j?.message ?? j?.error ?? words).slice(0, 600);
      } catch {
        /* text as it is */
      }
      if (res.status === 400) throw new ProviderError('INVALID', `the network refused the transaction: ${words}`, { status: 400 });
      throw networkError(`the chain data source answered ${res.status}: ${words.slice(0, 300)}`, { status: res.status });
    },
  };
}
