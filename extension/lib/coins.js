// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Coin control: which coins pay for a payment, and what spending them
// together tells the world.
//
// On Cardano every transaction is public, and coins spent in one
// transaction were plainly held by one wallet. So the question a private
// wallet asks before it picks coins is: which of my addresses does the
// world already know belong together, and which not?
//
//   * Addresses with the same stake key (ordinary "base" addresses of one
//     account) are tied together already: the stake key is written in each
//     of them. Spending two of them together tells nobody anything new.
//     They are one CLUSTER.
//   * An address with no stake key (an "enterprise" address: what this
//     wallet hands out as a private receive address) is a cluster of its
//     own. Spending it together with anything else ties the two for good.
//
// `chooseCoins` therefore pays out of ONE cluster whenever one cluster can
// pay, and only merges when it must — and when it merges, `linksOf` says
// exactly which addresses the payment shows to belong to one wallet. That
// note travels in the explain model (`links`) to the screen that asks.
//
// Frozen coins are never chosen. A manual choice is used exactly as given.

import { addressBytes } from '../vendor/keys/cip30.js';
import { toHex } from '../vendor/keys/bytes.js';

export const refOf = (u) => `${u.txHash}#${Number(u.outputIndex)}`;

/**
 * What an address is tied to, as the chain shows it:
 *   { key: 'stake:<hash>', kind: 'stake' }    a base address: tied to every other address with this stake key
 *   { key: 'addr:<address>', kind: 'single' } an address with no stake part: tied to nothing
 *   { key: 'addr:<address>', kind: 'script' } a contract's address
 */
export function clusterOf(address) {
  let b;
  try {
    b = addressBytes(address);
  } catch {
    return { key: `addr:${address}`, kind: 'other' };
  }
  const type = b[0] >> 4;
  if ((type === 0 || type === 1) && b.length >= 57) return { key: `stake:${toHex(b.subarray(29, 57))}`, kind: type === 0 ? 'stake' : 'script' };
  if (type === 6) return { key: `addr:${address}`, kind: 'single' };
  return { key: `addr:${address}`, kind: type === 7 || type === 3 || type === 5 || type === 2 ? 'script' : 'other' };
}

const shortAddress = (a) => (String(a).length <= 24 ? String(a) : `${String(a).slice(0, 14)}…${String(a).slice(-6)}`);

/**
 * What spending coins at these addresses in one transaction shows:
 * [] when they are all in one cluster, else one note
 *   { clusters, addresses: [one address per cluster], text }
 * "This payment shows that addresses A and B belong to one wallet."
 */
export function linksOf(addresses) {
  const byCluster = new Map();
  for (const address of addresses) {
    if (typeof address !== 'string') continue;
    const { key } = clusterOf(address);
    if (!byCluster.has(key)) byCluster.set(key, address);
  }
  if (byCluster.size <= 1) return [];
  const list = [...byCluster.values()];
  const names = list.map(shortAddress);
  const words = names.length === 2 ? `${names[0]} and ${names[1]}` : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  return [{ clusters: byCluster.size, addresses: list, text: `This payment shows that addresses ${words} belong to one wallet. Anyone can see that, for good.` }];
}

const lovelaceOf = (u) => BigInt(u.assets?.lovelace ?? 0);
const holds = (u, units) => units.some((unit) => BigInt(u.assets?.[unit] ?? 0) > 0n);

/**
 * Choose the coins for a payment.
 *
 *   utxos      the account's coins (core shape: { txHash, outputIndex, address, assets })
 *   units      the token units the payment needs (not lovelace): coins holding them go first
 *   frozen     refs ('<tx>#<index>') never to spend
 *   manual     refs the person picked by hand: exactly these, or nothing
 *   tryBuild   (coins) -> a built transaction, or null when these coins do not cover it.
 *              Called with growing sets until one works (the builder knows the exact fee and min-ADA; this file does not guess them).
 *
 * -> { built, coins, links, merged } or null when nothing covers it.
 * `merged` is true when coins of more than one cluster had to be spent together.
 */
export function chooseCoins({ utxos, units = [], frozen = [], manual = null, tryBuild }) {
  const frozenSet = new Set(frozen);
  if (Array.isArray(manual)) {
    const wanted = new Set(manual);
    const coins = utxos.filter((u) => wanted.has(refOf(u)));
    if (coins.length !== wanted.size) return null;
    const built = coins.length ? tryBuild(coins) : null;
    return built ? done(built, coins) : null;
  }
  const spendable = utxos.filter((u) => !frozenSet.has(refOf(u)));
  // Coins that hold a wanted token first, then the largest: few inputs, small fee.
  const order = (list) => [...list].sort((a, b) => Number(holds(b, units)) - Number(holds(a, units)) || (lovelaceOf(b) > lovelaceOf(a) ? 1 : lovelaceOf(b) < lovelaceOf(a) ? -1 : 0) || refOf(a).localeCompare(refOf(b)));
  const clusters = new Map();
  for (const u of spendable) {
    const { key } = clusterOf(u.address);
    clusters.set(key, [...(clusters.get(key) ?? []), u]);
  }
  // The smallest set out of one cluster that pays. A coin with tokens the payment does not need is passed over
  // while plain coins can pay: it would only drag its tokens through the transaction.
  const within = (list) => {
    const plainFirst = [...order(list.filter((u) => holds(u, units) || Object.keys(u.assets ?? {}).length <= 1)), ...order(list.filter((u) => !holds(u, units) && Object.keys(u.assets ?? {}).length > 1))];
    for (let n = 1; n <= plainFirst.length; n += 1) {
      const coins = plainFirst.slice(0, n);
      const built = tryBuild(coins);
      if (built) return { built, coins };
    }
    return null;
  };
  let best = null;
  for (const list of clusters.values()) {
    const found = within(list);
    if (found && (!best || found.coins.length < best.coins.length)) best = found;
  }
  if (best) return done(best.built, best.coins);
  // No one cluster pays: merge, largest cluster first, as few clusters as it takes.
  const total = (list) => list.reduce((n, u) => n + lovelaceOf(u), 0n);
  const ranked = [...clusters.values()].sort((a, b) => Number(b.some((u) => holds(u, units))) - Number(a.some((u) => holds(u, units))) || (total(b) > total(a) ? 1 : -1));
  let pool = [];
  for (const list of ranked) {
    pool = [...pool, ...list];
    const found = within(pool);
    if (found) return done(found.built, found.coins);
  }
  return null;
}

function done(built, coins) {
  const links = linksOf(coins.map((u) => u.address));
  return { built, coins, links, merged: links.length > 0 };
}

/** The coins of an account as the coin-control screen lists them. `labels` and `frozen` come from the wallet's private data. */
export function coinRows(utxos, { labels = {}, addressLabels = {}, frozen = [] } = {}) {
  const frozenSet = new Set(frozen);
  return utxos
    .map((u) => {
      const ref = refOf(u);
      const cluster = clusterOf(u.address);
      const tokens = Object.entries(u.assets ?? {}).filter(([unit, q]) => unit !== 'lovelace' && BigInt(q) > 0n).map(([unit, q]) => ({ unit, quantity: String(q) }));
      return {
        ref,
        txHash: u.txHash,
        outputIndex: Number(u.outputIndex),
        address: u.address,
        lovelace: String(lovelaceOf(u)),
        tokens,
        label: labels[ref] ?? null,
        addressLabel: addressLabels[u.address] ?? null,
        frozen: frozenSet.has(ref),
        // 'stake': at an ordinary address (tied to the account's stake key). 'single': at a private receive address (tied to nothing).
        cluster: cluster.key,
        private: cluster.kind === 'single',
        datum: Boolean(u.inlineDatum || u.datumHash),
      };
    })
    .sort((a, b) => (BigInt(b.lovelace) > BigInt(a.lovelace) ? 1 : BigInt(b.lovelace) < BigInt(a.lovelace) ? -1 : a.ref.localeCompare(b.ref)));
}
