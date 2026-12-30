// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the Wallets page shows beside the balances, worked out from what the
// chain already says — nothing stored, nothing guessed:
//
//   * a balance history, for the graph: what an account holds now, less what
//     each of its transactions did to it, walked back in time;
//   * "Needs a look": pools that are too full or closing, money that is not
//     staked, one-time addresses still waiting to be paid;
//   * which tokens "came unasked": they arrived in transactions you put
//     nothing into, and not as a payment made to you through cardafin.
//
// Pure functions. `insight-service.ts` reads the chain for them.

import type { Assets } from "../../core/assets.ts";
import { LOVELACE } from "../../core/assets.ts";

/** What one transaction did to a set of addresses: in less out (the fee is inside it). */
export type Change = { hash: string; at: number; kind: string; net: Assets };

/** Several accounts' changes as one list, newest first; a transaction that touched two of them counts once, its nets added. */
export function mergeChanges(lists: readonly (readonly Change[])[]): Change[] {
  const byHash = new Map<string, Change>();
  for (const list of lists) {
    for (const c of list) {
      const prev = byHash.get(c.hash);
      if (!prev) {
        byHash.set(c.hash, { ...c, net: { ...c.net } });
        continue;
      }
      for (const [unit, q] of Object.entries(c.net)) prev.net[unit] = (prev.net[unit] ?? 0n) + q;
    }
  }
  return [...byHash.values()].sort((a, b) => b.at - a.at);
}

export type SeriesPoint = { at: number; assets: Assets };

/**
 * The balance of `units` at `points` evenly spaced moments from `from` to
 * `to` (both included), oldest first. `now` is what is held at `to`;
 * `changes` is everything that happened, in any order. A change at exactly a
 * point's moment is already in that point.
 */
export function balanceSeries(now: Assets, changes: readonly Change[], opts: { from: number; to: number; points: number; units: readonly string[] }): SeriesPoint[] {
  const points = Math.max(2, Math.floor(opts.points));
  const sorted = [...changes].sort((a, b) => b.at - a.at);
  const running: Assets = {};
  for (const unit of opts.units) running[unit] = now[unit] ?? 0n;
  const out: SeriesPoint[] = [];
  let next = 0;
  // Anything after `to` is not part of "now as of `to`": undo it first.
  for (let k = points - 1; k >= 0; k--) {
    const at = k === points - 1 ? opts.to : Math.round(opts.from + ((opts.to - opts.from) * k) / (points - 1));
    while (next < sorted.length && sorted[next]!.at > at) {
      const net = sorted[next]!.net;
      for (const unit of opts.units) if (net[unit] !== undefined) running[unit] = running[unit]! - net[unit]!;
      next += 1;
    }
    out.push({ at, assets: { ...running } });
  }
  return out.reverse();
}

/**
 * Tokens held now that nobody asked for: every transaction that brought one
 * in took nothing from you (you did not sign it), was not the test
 * network's own faucet, and was not a payment to you through cardafin
 * (`paidToYou`: those transactions' hashes). A token you minted, bought or
 * were paid by name is never here.
 */
export function unaskedUnits(now: Assets, changes: readonly Change[], paidToYou: ReadonlySet<string> = new Set()): string[] {
  const asked = new Set<string>();
  const arrived = new Set<string>();
  for (const c of changes) {
    const yours = (c.net[LOVELACE] ?? 0n) < 0n || c.kind === "faucet" || paidToYou.has(c.hash);
    for (const [unit, q] of Object.entries(c.net)) {
      if (unit === LOVELACE || q <= 0n) continue;
      arrived.add(unit);
      if (yours) asked.add(unit);
    }
  }
  return Object.keys(now).filter((unit) => unit !== LOVELACE && (now[unit] ?? 0n) > 0n && arrived.has(unit) && !asked.has(unit)).sort();
}

// --- needs a look ------------------------------------------------------------------------

export type LookAccount = {
  walletId: string;
  walletName: string;
  accountIndex: number | null;
  rewardAddress: string;
  lovelace: bigint;
  pool: { ticker: string; saturationPercent: number; retiringEpoch: number | null } | null;
};

type Where = { walletId: string; walletName: string; accountIndex: number | null; rewardAddress: string };

export type LookItem =
  /** Staked with a pool that holds too much: everyone in it earns less. */
  | { kind: "saturated"; tone: "amber"; count: number; first: Where; pool: string }
  /** Staked with a pool that has said it will close. */
  | { kind: "retiring"; tone: "amber"; count: number; first: Where; pool: string; epoch: number }
  /** One-time addresses you took to share that nothing has reached yet. */
  | { kind: "waiting"; tone: "grey"; count: number; note: string | null }
  /** ADA in accounts that are not staked. `lovelace` is the biggest such account's. */
  | { kind: "unstaked"; tone: "grey"; count: number; first: Where; lovelace: bigint };

/** Under this, staking is not worth mentioning: registering a stake key takes a 2 ADA deposit. */
export const UNSTAKED_WORTH_SAYING = 100_000_000n;

const whereOf = (a: LookAccount): Where => ({ walletId: a.walletId, walletName: a.walletName, accountIndex: a.accountIndex, rewardAddress: a.rewardAddress });

/** The list under "Needs a look", most pressing first. Accounts are taken in the order given. */
export function needsALook(input: { accounts: readonly LookAccount[]; waiting: readonly { note: string | null }[]; epoch: number }): LookItem[] {
  const items: LookItem[] = [];
  const retiring = input.accounts.filter((a) => a.pool?.retiringEpoch !== null && a.pool?.retiringEpoch !== undefined);
  if (retiring.length) {
    const soonest = [...retiring].sort((a, b) => a.pool!.retiringEpoch! - b.pool!.retiringEpoch!)[0]!;
    items.push({ kind: "retiring", tone: "amber", count: retiring.length, first: whereOf(soonest), pool: soonest.pool!.ticker, epoch: soonest.pool!.retiringEpoch! });
  }
  const full = input.accounts.filter((a) => a.pool && a.pool.saturationPercent > 100 && !retiring.includes(a));
  if (full.length) items.push({ kind: "saturated", tone: "amber", count: full.length, first: whereOf(full[0]!), pool: full[0]!.pool!.ticker });
  if (input.waiting.length) items.push({ kind: "waiting", tone: "grey", count: input.waiting.length, note: input.waiting.find((w) => w.note)?.note ?? null });
  const idle = input.accounts.filter((a) => !a.pool && a.lovelace >= UNSTAKED_WORTH_SAYING).sort((a, b) => (a.lovelace === b.lovelace ? 0 : a.lovelace > b.lovelace ? -1 : 1));
  if (idle.length) items.push({ kind: "unstaked", tone: "grey", count: idle.length, first: whereOf(idle[0]!), lovelace: idle[0]!.lovelace });
  return items;
}
