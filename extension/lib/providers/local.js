// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Local": a private Cardano network on this computer with a real node — a
// Yaci DevKit devnet (cardafin's `npm run devnet -- up`). The wallet reads it
// through Yaci Store's Blockfrost-style API (default
// http://127.0.0.1:18080/api/v1) and sends transactions to the node through
// it. The money is made up; the ledger rules are the real ones.
//
// Yaci Store answers under Blockfrost's paths but is not Blockfrost. What
// this file knows about that (read from a running Yaci Store, DevKit 0.12.0):
//
//   * a stake key's coins are at /addresses/{stake address}/utxos (there is
//     no /accounts/{stake}/addresses): the addresses of an account are the
//     ones holding a coin now, so one that was used and emptied looks new;
//   * /accounts/{stake} does not say whether the key is registered: its
//     pool, or the chain's lists of stake certificates, say; nor how its
//     vote is cast: /governance/delegation-votes says;
//   * /txs/{hash} carries its inputs and outputs, and names no certificates:
//     those come from the same lists;
//   * there is no /assets/{unit}: its supply, its mints and the metadata of
//     the transaction that minted it are asked one by one;
//   * a refused transaction comes back as the submit API's answer, as text,
//     inside Yaci's own error.

import { assetInfoFrom, readCip25, splitUnit } from '../assets.js';
import { hexBytes, httpClient, networkError, ProviderError } from './http.js';

export const DEFAULT_LOCAL_NODE = 'http://127.0.0.1:18080/api/v1';

const PAGE = 100;
const MAX_PAGES = 20;

const big = (v) => (v === null || v === undefined || v === '' ? 0n : BigInt(v));

/** Blockfrost's amount list as core Assets. */
export function assetsFromAmount(amount) {
  const assets = { lovelace: 0n };
  for (const a of amount ?? []) assets[a.unit] = (assets[a.unit] ?? 0n) + big(a.quantity);
  return assets;
}

/**
 * Why the node refused a transaction: the ledger's own words, out of
 * `{ status_code, error, message: "<cardano-submit-api's answer, as text>" }`.
 */
export function ledgerWords(body) {
  let value = body;
  for (let depth = 0; depth < 10; depth++) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        return depth === 0 ? null : value;
      }
      continue;
    }
    if (!value || typeof value !== 'object') return null;
    if (Array.isArray(value.error) && value.error.length > 0 && value.error.every((e) => typeof e === 'string')) return value.error.join('; ');
    value = value.contents ?? value.message;
  }
  return null;
}

/** A /txs/{hash} answer (with the block's time) as the provider's TxSummary. */
export function txSummaryFromYaci(t, at, certs = [], withdrawals = []) {
  const io = (x) => ({ address: x.address ?? null, assets: assetsFromAmount(x.amount) });
  const inputs = (t.inputs ?? []).map(io);
  const outputs = (t.outputs ?? []).map(io);
  // Yaci does not say what was minted: it is what came out less what went in.
  const net = {};
  for (const o of outputs) for (const [unit, q] of Object.entries(o.assets)) if (unit !== 'lovelace') net[unit] = (net[unit] ?? 0n) + q;
  for (const i of inputs) for (const [unit, q] of Object.entries(i.assets)) if (unit !== 'lovelace') net[unit] = (net[unit] ?? 0n) - q;
  const mint = Object.fromEntries(Object.entries(net).filter(([, q]) => q !== 0n));
  return { hash: t.hash, at, block: t.block_height ?? null, inputs, outputs, fee: big(t.fees), certs, withdrawals, mint };
}

export function createLocalProvider({ base = DEFAULT_LOCAL_NODE, fetch, timeoutMs, retryDelayMs, sleep } = {}) {
  const request = httpClient({ base, fetch, timeoutMs, retryDelayMs, sleep, name: 'the local node' });

  /** Every row of a list, page by page. A 404 is "nothing here". */
  async function paged(path, { maxPages = MAX_PAGES, order } = {}) {
    const out = [];
    for (let page = 1; page <= maxPages; page++) {
      const res = await request(`${path}${path.includes('?') ? '&' : '?'}count=${PAGE}&page=${page}${order ? `&order=${order}` : ''}`, { raw: true });
      if (res.status === 404) return out;
      if (!res.ok) throw networkError(`the local node answered ${res.status}`, { status: res.status, url: path });
      let rows;
      try {
        rows = await res.json();
      } catch {
        throw networkError('the local node sent something that is not JSON', { url: path });
      }
      if (!Array.isArray(rows)) throw networkError('the local node sent an unexpected answer', { url: path });
      out.push(...rows);
      if (rows.length < PAGE) return out;
    }
    return out;
  }

  /** One thing, or null when the chain has no such thing (404). */
  async function one(path) {
    const res = await request(path, { raw: true });
    if (res.status === 404) return null;
    if (!res.ok) throw networkError(`the local node answered ${res.status}`, { status: res.status, url: path });
    try {
      return await res.json();
    } catch {
      throw networkError('the local node sent something that is not JSON', { url: path });
    }
  }

  // A coin that carries an inline datum (a contract's pay-out is marked with one) keeps it: a site that is handed the coin gets it whole.
  const utxoOf = (u) => ({
    txHash: u.tx_hash,
    outputIndex: Number(u.output_index),
    address: u.address,
    assets: assetsFromAmount(u.amount),
    ...(typeof u.inline_datum === 'string' && /^([0-9a-f]{2})+$/i.test(u.inline_datum) ? { inlineDatum: u.inline_datum.toLowerCase() } : typeof u.data_hash === 'string' && /^[0-9a-f]{64}$/i.test(u.data_hash) ? { datumHash: u.data_hash.toLowerCase() } : {}),
  });

  /** The chain's stake certificates, newest first: a devnet has few. */
  async function stakeCerts() {
    const [registrations, deregistrations, delegations] = await Promise.all([
      paged('/stake/registrations', { maxPages: 5 }),
      paged('/stake/deregistrations', { maxPages: 5 }),
      paged('/stake/delegations', { maxPages: 5 }),
    ]);
    return { registrations, deregistrations, delegations };
  }

  /**
   * How a registered account's vote is cast now: 'abstain', 'noConfidence', a DRep's id, or null when it never
   * said. /accounts/{stake} does not tell; the chain's list of vote delegations does (newest first). One made
   * before the key was last deregistered went with that registration.
   */
  async function voteOf(stakeAddress) {
    const newest = (rows) => rows.filter((r) => r.address === stakeAddress).reduce((best, r) => (best === null || Number(r.slot) > Number(best.slot) || (Number(r.slot) === Number(best.slot) && Number(r.cert_index ?? 0) > Number(best.cert_index ?? 0)) ? r : best), null);
    const vote = newest(await paged('/governance/delegation-votes', { maxPages: 5, order: 'desc' }));
    if (!vote) return null;
    const gone = newest(await paged('/stake/deregistrations', { maxPages: 5 }));
    if (gone && Number(gone.slot) > Number(vote.slot)) return null;
    const type = String(vote.drep_type ?? '').replace(/[^a-z]/gi, '').toLowerCase();
    if (type.includes('abstain')) return 'abstain';
    if (type.includes('noconfidence')) return 'noConfidence';
    return (typeof vote.drep_id === 'string' && vote.drep_id) || (typeof vote.drep_hash === 'string' && vote.drep_hash) || null;
  }

  let paramsCache = null;

  return {
    network: 'local',
    networkId: 0,
    base,
    /** `accountAddresses` names only the addresses that hold a coin now: the wallet's history asks about the others itself. */
    listsFundedOnly: true,

    async tip() {
      const t = await one('/blocks/latest');
      if (!t || typeof t.slot !== 'number') throw networkError('the local node has no latest block');
      return { slot: Number(t.slot), epoch: Number(t.epoch), time: Number(t.time) * 1000, block: Number(t.height ?? t.number) };
    },

    async params() {
      const { epoch } = await this.tip();
      if (paramsCache?.epoch === epoch) return { ...paramsCache.params };
      const p = await one('/epochs/latest/parameters');
      if (!p || p.min_fee_a === undefined) throw networkError('the local node has no protocol parameters');
      const params = {
        minFeeA: Number(p.min_fee_a),
        minFeeB: Number(p.min_fee_b),
        coinsPerUtxoByte: Number(p.coins_per_utxo_size ?? p.min_utxo),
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
      for (const address of new Set(addresses)) out.push(...(await paged(`/addresses/${address}/utxos`)).map(utxoOf));
      return out;
    },

    /**
     * Outputs by reference ({ txHash, outputIndex }), spent or not: where each
     * lies and what is in it. /txs/{hash} lists a transaction's outputs with
     * their index; one whose row does not say its own index is left out
     * rather than guessed at.
     */
    async outputs(refs) {
      const out = [];
      const byTx = new Map();
      for (const r of refs) byTx.set(r.txHash, [...(byTx.get(r.txHash) ?? []), Number(r.outputIndex)]);
      for (const [hash, indexes] of byTx) {
        const t = await one(`/txs/${hash}`);
        for (const o of t?.outputs ?? []) {
          if (typeof o?.address !== 'string' || !Number.isInteger(o.output_index) || !indexes.includes(o.output_index)) continue;
          out.push(utxoOf({ ...o, tx_hash: hash }));
        }
      }
      return out;
    },

    /** The addresses of this stake key that hold a coin now (Yaci cannot list the ones that were emptied). */
    async accountAddresses(stakeAddress) {
      return [...new Set((await paged(`/addresses/${stakeAddress}/utxos`)).map((u) => u.address))];
    },

    async account(stakeAddress) {
      const a = await one(`/accounts/${stakeAddress}`);
      const poolId = a?.pool_id ?? null;
      let registered = poolId !== null;
      if (!registered) {
        // Registered but not delegated: the later of its registration and its deregistration decides.
        const newest = (rows) => rows.filter((r) => r.address === stakeAddress).reduce((n, r) => Math.max(n, Number(r.slot)), -Infinity);
        const { registrations, deregistrations } = await stakeCerts();
        const on = newest(registrations);
        registered = on !== -Infinity && on >= newest(deregistrations);
      }
      return { registered, poolId, rewards: big(a?.withdrawable_amount), controlled: big(a?.controlled_amount), drep: registered ? await voteOf(stakeAddress) : null, deposit: registered ? BigInt((await this.params()).keyDeposit) : 0n };
    },

    /** Newest first; `before` is a time in ms (the `at` of the oldest one already shown). */
    async txs(addresses, { before, limit = 20 } = {}) {
      const n = Math.max(1, Math.min(Number(limit) || 20, 100));
      const beforeSeconds = before === undefined || before === null ? Infinity : Math.floor(Number(before) / 1000);
      const seen = new Map();
      for (const address of new Set(addresses)) {
        for (const r of await paged(`/addresses/${address}/transactions`, { order: 'desc', maxPages: 3 })) {
          if (Number(r.block_time) < beforeSeconds && !seen.has(r.tx_hash)) seen.set(r.tx_hash, { height: Number(r.block_height ?? r.block_number), time: Number(r.block_time) });
        }
      }
      const newest = [...seen].sort((a, b) => b[1].height - a[1].height).slice(0, n);
      if (newest.length === 0) return [];
      const lists = await stakeCerts();
      const out = [];
      for (const [hash, { time }] of newest) {
        const t = await one(`/txs/${hash}`);
        if (!t) continue;
        const mine = (rows) => rows.filter((r) => r.tx_hash === hash);
        const certs = [
          ...mine(lists.registrations).map((r) => ({ order: r.cert_index ?? 0, type: 'registration', stakeAddress: r.address ?? null, poolId: null })),
          ...mine(lists.deregistrations).map((r) => ({ order: r.cert_index ?? 0, type: 'deregistration', stakeAddress: r.address ?? null, poolId: null })),
          ...mine(lists.delegations).map((r) => ({ order: r.cert_index ?? 0, type: 'delegation', stakeAddress: r.address ?? null, poolId: r.pool_id ?? null })),
        ].sort((a, b) => a.order - b.order).map(({ order: _order, ...c }) => c);
        const withdrawals = ((await one(`/txs/${hash}/withdrawals`)) ?? []).map((w) => ({ rewardAddress: w.address, amount: big(w.amount) }));
        out.push(txSummaryFromYaci(t, time * 1000, certs, withdrawals));
      }
      return out;
    },

    async assets(units) {
      const out = {};
      for (const unit of new Set(units.filter((u) => u !== 'lovelace'))) {
        const { policyId, assetNameHex } = splitUnit(unit);
        const supply = await one(`/assets/${unit}/supply`);
        // Its mints, newest first: what the newest one's metadata says about it (CIP-25) is what it is called.
        const history = await paged(`/assets/${unit}/history`, { order: 'desc', maxPages: 1 });
        const minted = history.find((h) => h.mint_type !== 'BURN' && big(h.quantity) > 0n);
        const metadata = minted ? await one(`/txs/${minted.tx_hash}/metadata`) : null;
        const label721 = Array.isArray(metadata) ? metadata.find((m) => String(m.label) === '721')?.json_metadata : null;
        out[unit] = assetInfoFrom({ unit, cip25: label721 ? readCip25({ 721: label721 }, policyId, assetNameHex) : null, supply: supply?.supply ?? null });
      }
      return out;
    },

    async pools({ query } = {}) {
      const rows = await paged('/pools/registrations', { maxPages: 5 });
      const newest = new Map();
      for (const r of rows) if (!newest.has(r.pool_id) || Number(r.slot) > Number(newest.get(r.pool_id).slot)) newest.set(r.pool_id, r);
      const q = String(query ?? '').trim().toLowerCase();
      return [...newest.values()]
        .filter((r) => typeof r.pool_id_bech32 === 'string' && (!q || r.pool_id_bech32 === q))
        .map((r) => ({
          id: r.pool_id_bech32,
          ticker: null,
          name: r.pool_id_bech32,
          saturation: null,
          margin: Number(r.margin ?? 0),
          fixedCost: String(r.cost ?? '0'),
          pledge: String(r.pledge ?? '0'),
          liveStake: '0',
          delegators: null,
          retiringEpoch: null,
          current: false,
        }));
    },

    async submit(cborHex) {
      const res = await request('/tx/submit', { method: 'POST', body: hexBytes(cborHex), headers: { 'content-type': 'application/cbor' }, raw: true });
      const text = (await res.text()).trim();
      if (res.ok) {
        const hash = text.replace(/^"|"$/g, '');
        if (!/^[0-9a-f]{64}$/.test(hash)) throw networkError('the local node took the transaction but did not say its id');
        return hash;
      }
      const words = ledgerWords(text) ?? (text.slice(0, 300) || `status ${res.status}`);
      if (res.status === 400) throw new ProviderError('INVALID', `the network refused the transaction: ${words.slice(0, 600)}`, { status: 400 });
      throw networkError(`the local node answered ${res.status}: ${words.slice(0, 300)}`, { status: res.status });
    },
  };
}
