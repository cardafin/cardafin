// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Reads the chain for insight.ts: each account's transactions (the base
// addresses through its stake key, used enterprise addresses one by one),
// what it holds now, its pool; and the one-time addresses still waiting.

import type { Assets } from "../../core/assets.ts";
import { CardafinError, fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ChainExplorer, ExplorerTxRef } from "../../ports/explorer.ts";
import type { Session } from "../../ports/sessions.ts";
import type { ChainPorts } from "../types.ts";
import type { Change, LookAccount, LookItem, SeriesPoint } from "./insight.ts";
import { balanceSeries, mergeChanges, needsALook, unaskedUnits } from "./insight.ts";
import type { SqlPaymentStore } from "./payments-store.ts";
import type { Portfolio } from "./portfolio.ts";
import type { AccountsService, StakeAccountView, WalletView } from "./service.ts";

/** The most transactions read per account. Past this the history starts where they start, and says so. */
export const HISTORY_TXS = 2000;
export const HISTORY_DAYS_MAX = 366;
const DAY = 86_400_000;

export type BalanceHistory = {
  /** The moments asked for; `from` is later than asked when the chain reader gave fewer transactions than there are. */
  from: number;
  to: number;
  /** False when older transactions exist than were read: the line starts at the oldest one read. */
  complete: boolean;
  units: string[];
  /** Oldest first, one a day and one for now. Quantities in the smallest unit. */
  points: SeriesPoint[];
};

export type InsightDeps = { accounts: AccountsService; chain: ChainPorts; clock: Clock; payments?: SqlPaymentStore };

function assetsOf(p: Portfolio): Assets {
  const out: Assets = { lovelace: p.lovelace };
  for (const t of [...p.tokens, ...p.nfts]) out[t.unit] = t.quantity;
  return out;
}

const changeOf = (r: ExplorerTxRef): Change => ({ hash: r.hash, at: r.at, kind: r.kind, net: r.net });

export class InsightService {
  readonly #d: InsightDeps;

  constructor(deps: InsightDeps) {
    this.#d = deps;
  }

  get #explorer(): ChainExplorer {
    const e = this.#d.chain.explorer;
    if (!e) throw new CardafinError("NOT_CONFIGURED", "this server has no chain indexer, so it cannot say what an account held before");
    return e;
  }

  /** Every transaction that touched an account cardafin can see, newest first; `oldestKnown` is set when there are more than were read. */
  async #changes(a: StakeAccountView): Promise<{ changes: Change[]; oldestKnown: number | null }> {
    const explorer = this.#explorer;
    const lists: Change[][] = [];
    let oldestKnown: number | null = null;
    const take = (txs: ExplorerTxRef[], count: number) => {
      lists.push(txs.map(changeOf));
      if (count > txs.length && txs.length) oldestKnown = Math.max(oldestKnown ?? 0, txs.at(-1)!.at);
    };
    const stake = await explorer.stakeDetail(a.rewardAddress, HISTORY_TXS);
    if (stake) take(stake.txs, stake.txCount);
    const enterprise = [...a.addresses.enterprise, ...a.addresses.enterpriseInternal, ...a.elsewhere].filter((r) => r.kind === "enterprise" && r.used);
    for (const r of enterprise) {
      const detail = await explorer.addressDetail(r.address, HISTORY_TXS);
      if (detail) take(detail.txs, detail.txCount);
    }
    return { changes: mergeChanges(lists), oldestKnown };
  }

  /** The accounts a scope means: one wallet's (all it lists), or every account proven yours. */
  async #scope(session: Session, walletId: string | null): Promise<Result<{ wallet: WalletView; account: StakeAccountView }[]>> {
    const out: { wallet: WalletView; account: StakeAccountView }[] = [];
    if (walletId !== null) {
      const w = await this.#d.accounts.wallet(session, walletId);
      if (!w.ok) return w;
      for (const account of w.value.stakeAccounts) out.push({ wallet: w.value, account });
      return ok(out);
    }
    for (const group of await this.#d.accounts.groupsOf(session.accountId)) {
      const w = await this.#d.accounts.wallet(session, group.id);
      if (!w.ok) continue;
      for (const account of w.value.stakeAccounts) if (account.yours) out.push({ wallet: w.value, account });
    }
    return ok(out);
  }

  /** What a wallet (or, with null, everything proven yours) held each day of the last `days`. */
  async history(session: Session, input: { walletId: string | null; days: number; units: readonly string[] }): Promise<Result<BalanceHistory>> {
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > HISTORY_DAYS_MAX) return fail("INVALID_REQUEST", `days is a whole number 1 to ${HISTORY_DAYS_MAX}`, { field: "days" });
    const scope = await this.#scope(session, input.walletId);
    if (!scope.ok) return scope;
    const now: Assets = {};
    const lists: Change[][] = [];
    let oldestKnown: number | null = null;
    for (const { account } of scope.value) {
      for (const [unit, q] of Object.entries(assetsOf(account.portfolio))) now[unit] = (now[unit] ?? 0n) + q;
      const read = await this.#changes(account);
      lists.push(read.changes);
      if (read.oldestKnown !== null) oldestKnown = Math.max(oldestKnown ?? 0, read.oldestKnown);
    }
    const to = this.#d.clock.now();
    const asked = to - input.days * DAY;
    const from = oldestKnown !== null && oldestKnown > asked ? oldestKnown : asked;
    const units = [...new Set(["lovelace", ...input.units])];
    const points = Math.max(2, Math.ceil((to - from) / DAY) + 1);
    return ok({ from, to, complete: from === asked, units, points: balanceSeries(now, mergeChanges(lists), { from, to, points, units }) });
  }

  /** "Needs a look", and the tokens that came unasked. */
  async look(session: Session): Promise<{ items: LookItem[]; unasked: string[] }> {
    const me = session.accountId;
    const scope = await this.#scope(session, null);
    const mine = scope.ok ? scope.value : [];
    const accounts: LookAccount[] = mine.map(({ wallet, account }) => ({
      walletId: wallet.id,
      walletName: wallet.name,
      accountIndex: account.accountIndex,
      rewardAddress: account.rewardAddress,
      lovelace: account.portfolio.lovelace,
      pool: account.stake.pool ? { ticker: account.stake.pool.ticker, saturationPercent: account.stake.pool.saturationPercent, retiringEpoch: account.stake.pool.retiringEpoch } : null,
    }));

    const payments = this.#d.payments ? await this.#d.payments.forOwner(me, 500) : [];
    const shared = payments.filter((p) => p.kind === "receive" && p.status === "shared" && p.recipientId === me && p.toAddress !== null);
    const waiting: { note: string | null }[] = [];
    for (const p of shared) if (!(await this.#d.chain.accounts.isUsed(p.toAddress!))) waiting.push({ note: p.note });

    // Unasked tokens need the transactions; without an indexer there is simply nothing to say.
    let unasked: string[] = [];
    if (this.#d.chain.explorer) {
      const now: Assets = {};
      const lists: Change[][] = [];
      for (const { account } of mine) {
        for (const [unit, q] of Object.entries(assetsOf(account.portfolio))) now[unit] = (now[unit] ?? 0n) + q;
        lists.push((await this.#changes(account)).changes);
      }
      const paidToYou = new Set(payments.filter((p) => p.recipientId === me && p.status === "paid" && p.txHash !== null).map((p) => p.txHash!));
      unasked = unaskedUnits(now, mergeChanges(lists), paidToYou);
    }
    return { items: needsALook({ accounts, waiting, epoch: await this.#d.chain.stake.currentEpoch() }), unasked };
  }
}
