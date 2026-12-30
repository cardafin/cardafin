// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payment watcher: a worker inside the server that looks at every
// address of every account of every wallet on every profile, and reports a
// payment when one arrives — in the app, by email if the person wants it,
// and to whoever subscribed (`onPayment`).
//
// How it looks, and what that costs on a real network:
//
//   * An account's base addresses all carry its stake key, so its coins come
//     back for one question about the stake address, whatever the address
//     index and however the wallet grows. One request an account a round
//     where the chain reader can (`getStakeUtxos`), two where it cannot.
//   * Enterprise addresses carry no stake key: each is a request of its own.
//     The ones a payment is expected on (one-time addresses handed out in
//     the last day) and the ones holding coins are looked at every round;
//     the rest of the tracked range a few at a time, in turn.
//   * A transaction not seen before costs one look at it (who paid, which
//     block). Nothing else is ever asked twice: what was there last time is
//     the cursor, kept in the database.
//   * Accounts are looked at one after another, never side by side, so the
//     watcher can never ask faster than the chain reader's own limit allows
//     and people using the site are served alongside it. An account where
//     nothing happens is looked at less and less often (up to `maxIdleMs`);
//     one that just received, or expects to, goes back to every round.
//
// What "a payment" is: a transaction that put coins on the account's
// addresses and spent none of the same profile's. Change from one's own
// payment, and money moved between one's own accounts, are not payments.
//
// Exactly once: the event row's key is (profile, transaction). The first
// time an account is seen, what it held before it came onto the profile is
// the baseline, not news. What arrived after that moment is news, even if
// the watcher's first look came later (it looks every so often, and a
// payment can land in between): each transaction with coins there is asked
// its time once, at that first look. Past `FIRST_LOOK_WINDOW_MS` since the
// account was added, or with more than `FIRST_LOOK_MAX` transactions to ask
// about, or with no explorer to ask, everything there is the baseline.
//
// A restart loses nothing: the cursor is in the database, so what was known
// stays known (nothing is told twice; the event row's key would refuse it
// anyway), and a coin that arrived while the server was down is new to the
// cursor and is told at the first round. What cannot be seen is money that
// arrived and was spent again while nobody looked: the watcher sees coins,
// not history.

import { encodeRewardAddress, parseAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { addAssets, LOVELACE, nativeAssetsOf } from "../../core/assets.ts";
import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Utxo } from "../../core/types.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ExplorerTx } from "../../ports/explorer.ts";
import type { Logger } from "../../ports/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { PaymentEvent, WalletWatchSource, WatchedAccount } from "../../ports/payment-events.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { AccountLinkStore } from "../../ports/sessions.ts";
import type { ChainPorts } from "../types.ts";
import type { PaymentHub } from "./hook.ts";
import { paymentEmail } from "./message.ts";
import type { Cursor, NotifySettings, SqlNotificationStore, StoredEvent } from "./store.ts";
import { toPaymentEvent } from "./store.ts";

export type WatcherOptions = {
  /** How often an account with something going on is looked at. */
  intervalMs: number;
  /** The slowest an account where nothing happens is looked at. */
  maxIdleMs: number;
  /** How often the loop wakes to see what is due. */
  tickMs: number;
  /** Enterprise addresses looked at per account per round, beyond the expected and the funded ones. */
  apartPerRound: number;
  /** Blocks on top of a payment before it is called confirmed. */
  confirmations: number;
  /** How often the list of accounts to watch is read again. */
  accountsRefreshMs: number;
  /** How long to wait on listeners before moving on. */
  listenerTimeoutMs: number;
};

/** For a real network through a metered chain reader. */
export const REAL_NETWORK_WATCH: WatcherOptions = {
  intervalMs: 20_000,
  maxIdleMs: 5 * 60_000,
  tickMs: 5_000,
  apartPerRound: 4,
  confirmations: 10,
  accountsRefreshMs: 30_000,
  listenerTimeoutMs: 10_000,
};

/** For the in-memory test network: everything, every second — it costs nothing, and a payment shows within a couple of seconds. */
export const DEV_NETWORK_WATCH: WatcherOptions = {
  intervalMs: 1_000,
  maxIdleMs: 1_000,
  tickMs: 1_000,
  apartPerRound: 1_000,
  confirmations: 1,
  accountsRefreshMs: 0,
  listenerTimeoutMs: 2_000,
};

export type WatcherDeps = {
  store: SqlNotificationStore;
  chain: ChainPorts;
  source: WalletWatchSource;
  /** For the profile's email address. */
  links: AccountLinkStore;
  people?: PeopleDirectory;
  mailer?: Mailer;
  hub: PaymentHub;
  clock: Clock;
  log: Logger;
  network: Network;
  /** This site's address, for the receipt link in emails. */
  siteUrl?: string;
  options?: Partial<WatcherOptions>;
};

export type WatcherStatus = {
  running: boolean;
  /** Stake accounts on the chain being watched (two profiles watching one count once). */
  accounts: number;
  rounds: number;
  lastRoundAt: number | null;
  lastRoundMs: number | null;
  events: number;
  confirmed: number;
  emails: number;
  errors: number;
  lastError: { at: number; message: string } | null;
};

export type RoundReport = { looked: number; events: number; confirmed: number; emails: number; errors: number };

type AccountState = {
  nextAt: number;
  intervalMs: number;
  /** Where the round-robin over enterprise addresses is. */
  offset: number;
  /** Enterprise addresses that held coins last time: looked at every round. */
  held: Set<string>;
};

const uniq = <T>(items: Iterable<T>): T[] => [...new Set(items)];
const hashesOf = (utxos: readonly Utxo[]): string[] => uniq(utxos.map((u) => u.txHash));
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** How long after an account is added its first look still tells what arrived since: a day covers any outage worth the name. */
export const FIRST_LOOK_WINDOW_MS = 24 * 60 * 60_000;
/** The most transactions asked their time at a first look. Each is a request on a real network. */
export const FIRST_LOOK_MAX = 60;

/** Does this person want to hear about this payment? */
export function isQuiet(settings: NotifySettings, walletId: string, assets: Assets): boolean {
  if (settings.wallets !== "all" && !settings.wallets.includes(walletId)) return true;
  const hasTokens = Object.keys(nativeAssetsOf(assets)).length > 0;
  return !hasTokens && (assets[LOVELACE] ?? 0n) < settings.minLovelace;
}

export class PaymentWatcher {
  readonly #d: WatcherDeps;
  readonly #o: WatcherOptions;
  readonly #netId: 0 | 1;
  readonly #states = new Map<string, AccountState>();
  readonly #cursors = new Map<string, Cursor | null>();
  readonly #misses = new Map<string, number>();
  #accounts: { at: number; list: WatchedAccount[] } | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #round: Promise<RoundReport> | undefined;
  #stopped = true;
  /** Set while stopping: the round in flight ends after the account it is on. */
  #halting = false;
  readonly #status: WatcherStatus = { running: false, accounts: 0, rounds: 0, lastRoundAt: null, lastRoundMs: null, events: 0, confirmed: 0, emails: 0, errors: 0, lastError: null };

  constructor(deps: WatcherDeps) {
    this.#d = deps;
    this.#o = { ...REAL_NETWORK_WATCH, ...deps.options };
    this.#netId = networkId(deps.network);
  }

  get options(): WatcherOptions {
    return { ...this.#o };
  }

  status(): WatcherStatus {
    return { ...this.#status, lastError: this.#status.lastError ? { ...this.#status.lastError } : null };
  }

  // --- the loop ----------------------------------------------------------------------------

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#status.running = true;
    const loop = (): void => {
      if (this.#stopped) return;
      void this.tick()
        .catch((error) => this.#failed(error))
        .finally(() => {
          if (!this.#stopped) {
            this.#timer = setTimeout(loop, this.#o.tickMs);
            this.#timer.unref?.();
          }
        });
    };
    // A beat after start, so the server is listening before the first round.
    this.#timer = setTimeout(loop, Math.min(this.#o.tickMs, 500));
    // Never keep the process alive on its own.
    this.#timer.unref?.();
  }

  /** Stop, and wait for the round in flight to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    this.#halting = true;
    this.#status.running = false;
    if (this.#timer) clearTimeout(this.#timer);
    this.#timer = undefined;
    await this.#round?.catch(() => {});
    this.#halting = false;
  }

  #failed(error: unknown): void {
    this.#status.errors += 1;
    const message = error instanceof Error ? error.message : String(error);
    this.#status.lastError = { at: this.#d.clock.now(), message };
    this.#d.log.warn("payment watcher: a look failed", { reason: message });
  }

  /** One round: every account that is due, then the confirmations. Rounds never overlap. */
  tick(): Promise<RoundReport> {
    this.#round ??= this.#runRound().finally(() => {
      this.#round = undefined;
    });
    return this.#round;
  }

  async #runRound(): Promise<RoundReport> {
    const started = this.#d.clock.now();
    const report: RoundReport = { looked: 0, events: 0, confirmed: 0, emails: 0, errors: 0 };
    const telling: Promise<void>[] = [];
    const accounts = await this.#watched(started);
    const byStake = new Map<string, WatchedAccount[]>();
    for (const a of accounts) byStake.set(a.rewardAddress, [...(byStake.get(a.rewardAddress) ?? []), a]);
    this.#status.accounts = byStake.size;
    for (const key of this.#states.keys()) if (!byStake.has(key)) this.#states.delete(key);

    for (const [rewardAddress, watchers] of byStake) {
      if (this.#halting) break;
      const state = this.#state(rewardAddress, started);
      if (state.nextAt > this.#d.clock.now()) continue;
      try {
        const found = await this.#look(rewardAddress, watchers, accounts, state, report, telling);
        report.looked += 1;
        const expecting = watchers.some((w) => w.expecting.length > 0);
        state.intervalMs = found > 0 || expecting ? this.#o.intervalMs : Math.min(this.#o.maxIdleMs, Math.ceil(state.intervalMs * 1.5));
      } catch (error) {
        report.errors += 1;
        this.#failed(error);
        // Something is wrong with this account or the reader: do not hammer it.
        state.intervalMs = Math.min(this.#o.maxIdleMs, Math.max(this.#o.intervalMs, state.intervalMs * 2));
      }
      state.nextAt = this.#d.clock.now() + state.intervalMs;
    }

    try {
      await this.#confirm(report, telling);
    } catch (error) {
      report.errors += 1;
      this.#failed(error);
    }

    if (telling.length > 0) {
      // Listeners are given a moment, never the watcher's whole day.
      await Promise.race([Promise.all(telling), new Promise<void>((resolve) => setTimeout(resolve, this.#o.listenerTimeoutMs).unref?.())]);
    }
    this.#status.rounds += 1;
    this.#status.lastRoundAt = started;
    this.#status.lastRoundMs = this.#d.clock.now() - started;
    this.#status.events += report.events;
    this.#status.confirmed += report.confirmed;
    this.#status.emails += report.emails;
    return report;
  }

  #state(rewardAddress: string, now: number): AccountState {
    let state = this.#states.get(rewardAddress);
    if (!state) {
      state = { nextAt: now, intervalMs: this.#o.intervalMs, offset: 0, held: new Set() };
      this.#states.set(rewardAddress, state);
    }
    return state;
  }

  /** The accounts to watch, read again every so often; cursors of accounts no longer watched are dropped, so re-adding one starts afresh. */
  async #watched(now: number): Promise<WatchedAccount[]> {
    if (this.#accounts && now - this.#accounts.at < this.#o.accountsRefreshMs) return this.#accounts.list;
    const list = await this.#d.source.watchedAccounts();
    const first = this.#accounts === undefined;
    const before = new Set((this.#accounts?.list ?? []).map((a) => `${a.ownerId}|${a.rewardAddress}`));
    const current = new Set(list.map((a) => `${a.ownerId}|${a.rewardAddress}`));
    const gone = first ? (await this.#d.store.cursorKeys()).map((k) => `${k.ownerId}|${k.rewardAddress}`).filter((k) => !current.has(k)) : [...before].filter((k) => !current.has(k));
    for (const key of gone) {
      const [ownerId, rewardAddress] = key.split("|") as [string, string];
      await this.#d.store.dropCursor(ownerId, rewardAddress);
      this.#cursors.delete(key);
    }
    this.#accounts = { at: now, list };
    return list;
  }

  async #cursor(ownerId: string, rewardAddress: string): Promise<Cursor | null> {
    const key = `${ownerId}|${rewardAddress}`;
    let cursor = this.#cursors.get(key);
    if (cursor === undefined) {
      cursor = (await this.#d.store.cursor(ownerId, rewardAddress)) ?? null;
      this.#cursors.set(key, cursor);
    }
    return cursor;
  }

  async #saveCursor(cursor: Cursor): Promise<void> {
    await this.#d.store.saveCursor(cursor);
    this.#cursors.set(`${cursor.ownerId}|${cursor.rewardAddress}`, cursor);
  }

  // --- looking at one account ------------------------------------------------------------------

  /** Is `address` a base address of this stake account? */
  #isBaseOf(rewardAddress: string, address: string): boolean {
    const parsed = parseAddress(address);
    if (!parsed.ok || parsed.value.kind !== "base" || !parsed.value.stakeCredentialHex) return false;
    const reward = encodeRewardAddress(this.#netId, parsed.value.stakeCredentialHex);
    return reward.ok && reward.value === rewardAddress;
  }

  #stakeOf(address: string): string | null {
    const parsed = parseAddress(address);
    if (!parsed.ok || parsed.value.kind !== "base" || !parsed.value.stakeCredentialHex) return null;
    const reward = encodeRewardAddress(this.#netId, parsed.value.stakeCredentialHex);
    return reward.ok ? reward.value : null;
  }

  async #look(rewardAddress: string, watchers: readonly WatchedAccount[], all: readonly WatchedAccount[], state: AccountState, report: RoundReport, telling: Promise<void>[]): Promise<number> {
    const reader = this.#d.chain.accounts;
    const now = this.#d.clock.now();
    const cursors = new Map<string, Cursor | null>();
    for (const w of watchers) cursors.set(w.ownerId, await this.#cursor(w.ownerId, rewardAddress));
    const someoneNew = [...cursors.values()].some((c) => c === null);

    // Every coin on an address with the stake key: one question.
    const baseUtxos = reader.getStakeUtxos ? await reader.getStakeUtxos(rewardAddress) : [...(await reader.getUtxosBatch(await reader.getAccountAddresses(rewardAddress))).values()].flat();

    // Addresses without it: the expected and the funded every round, the rest in turn — and all of them the first time.
    const apartAll = uniq(watchers.flatMap((w) => w.enterprise.map((e) => e.address)));
    const apartSet = new Set(apartAll);
    const lookAt = new Set<string>();
    if (someoneNew) for (const a of apartAll) lookAt.add(a);
    else {
      for (const a of watchers.flatMap((w) => w.expecting)) if (apartSet.has(a)) lookAt.add(a);
      for (const a of state.held) if (apartSet.has(a)) lookAt.add(a);
      const rest = apartAll.filter((a) => !lookAt.has(a));
      const take = Math.min(rest.length, this.#o.apartPerRound);
      for (let i = 0; i < take; i++) lookAt.add(rest[(state.offset + i) % rest.length]!);
      state.offset = rest.length > 0 ? (state.offset + take) % rest.length : 0;
    }
    const apartUtxos = lookAt.size > 0 ? await reader.getUtxosBatch([...lookAt]) : new Map<string, Utxo[]>();
    state.held = new Set([...apartUtxos].filter(([, utxos]) => utxos.length > 0).map(([address]) => address));

    const baseHashes = hashesOf(baseUtxos);
    let found = 0;

    for (const w of watchers) {
      let cursor = cursors.get(w.ownerId) ?? null;
      const mineApart = new Set(w.enterprise.map((e) => e.address));
      const lookedApart = [...lookAt].filter((a) => mineApart.has(a));
      if (cursor === null) {
        // First sight: what was there before the account came onto the profile is where we start, not news.
        const apartNow = Object.fromEntries(lookedApart.map((a) => [a, hashesOf(apartUtxos.get(a) ?? [])]));
        const arrived = await this.#arrivedSince(w, uniq([...baseHashes, ...Object.values(apartNow).flat()]), now);
        const start: Cursor = {
          ownerId: w.ownerId,
          rewardAddress,
          base: baseHashes.filter((h) => !arrived.has(h)),
          apart: Object.fromEntries(Object.entries(apartNow).map(([a, hashes]) => [a, hashes.filter((h) => !arrived.has(h))])),
          startedAt: now,
          lookedAt: now,
        };
        await this.#saveCursor(start);
        if (arrived.size === 0) continue;
        // The rest arrived since: told now, the same way as anything found later.
        cursor = start;
      }
      const known = new Set([...cursor.base, ...Object.values(cursor.apart).flat()]);
      // Transaction → the coins of it sitting on this account.
      const candidates = new Map<string, Utxo[]>();
      const consider = (utxos: readonly Utxo[]): void => {
        for (const u of utxos) if (!known.has(u.txHash)) candidates.set(u.txHash, [...(candidates.get(u.txHash) ?? []), u]);
      };
      consider(baseUtxos);
      // An address that is new to the list starts with what it has, like the account did.
      for (const a of lookedApart) if (cursor.apart[a] !== undefined) consider(apartUtxos.get(a) ?? []);

      const later = new Set<string>();
      for (const [txHash, coins] of candidates) {
        const outcome = await this.#consider(w, txHash, coins, all, report, telling);
        if (outcome === "later") later.add(txHash);
        if (outcome === "event") found += 1;
      }

      // What is known now: everything seen, except what must be looked at again.
      const next: Cursor = {
        ...cursor,
        base: baseHashes.filter((h) => !later.has(h)),
        apart: { ...cursor.apart, ...Object.fromEntries(lookedApart.map((a) => [a, hashesOf(apartUtxos.get(a) ?? []).filter((h) => !later.has(h))])) },
        lookedAt: now,
      };
      // Addresses no longer tracked are forgotten.
      for (const a of Object.keys(next.apart)) if (!mineApart.has(a)) delete next.apart[a];
      const changed = !sameList(next.base, cursor.base) || Object.keys(next.apart).length !== Object.keys(cursor.apart).length || Object.entries(next.apart).some(([a, h]) => !sameList(h, cursor.apart[a] ?? ["?"]));
      if (changed) await this.#saveCursor(next);
    }
    return found;
  }

  /**
   * At the first look at an account: which of the transactions with coins on
   * it happened after it came onto the profile. Empty when that cannot be
   * said (no time for the account, no explorer, too long ago, too many).
   * A transaction the explorer cannot show yet counts: it is that new.
   */
  async #arrivedSince(w: WatchedAccount, txHashes: readonly string[], now: number): Promise<Set<string>> {
    const explorer = this.#d.chain.explorer;
    const arrived = new Set<string>();
    if (!explorer || w.since === undefined || txHashes.length === 0) return arrived;
    if (now - w.since > FIRST_LOOK_WINDOW_MS) return arrived;
    if (txHashes.length > FIRST_LOOK_MAX) {
      this.#d.log.info("payment watcher: too many transactions to date at a first look, starting from what is there", { account: w.rewardAddress, transactions: txHashes.length });
      return arrived;
    }
    for (const txHash of txHashes) {
      const detail = await explorer.txDetail(txHash);
      if (detail === null || detail.at >= w.since) arrived.add(txHash);
    }
    return arrived;
  }

  /** One transaction not seen before, for one profile: a payment, their own doing, or not readable yet. */
  async #consider(w: WatchedAccount, txHash: string, coins: readonly Utxo[], all: readonly WatchedAccount[], report: RoundReport, telling: Promise<void>[]): Promise<"event" | "own" | "later"> {
    const explorer = this.#d.chain.explorer;
    let detail: ExplorerTx | null | undefined;
    if (explorer) {
      detail = await explorer.txDetail(txHash);
      // The coin is visible before the transaction is: the reader is a step behind itself. Next round.
      if (detail === null) return "later";
    }
    const mineApart = new Set(w.enterprise.map((e) => e.address));
    const mine = (address: string): boolean => mineApart.has(address) || this.#isBaseOf(w.rewardAddress, address);
    const theirs = all.filter((a) => a.ownerId === w.ownerId);
    const ownerHas = (address: string): boolean => theirs.some((a) => a.enterprise.some((e) => e.address === address) || this.#isBaseOf(a.rewardAddress, address));

    let outputs: PaymentEvent["outputs"];
    if (detail) {
      // Spent by the same profile: change, or a move between their own accounts.
      if (detail.inputList.some((i) => ownerHas(i.address))) return "own";
      outputs = detail.outputList.filter((o) => mine(o.address)).map((o) => ({ address: o.address, outputIndex: o.outputIndex, assets: o.assets }));
    } else {
      outputs = coins.map((u) => ({ address: u.address, outputIndex: u.outputIndex, assets: u.assets }));
    }
    if (outputs.length === 0) return "own";
    const assets = outputs.reduce<Assets>((sum, o) => addAssets(sum, o.assets), {});

    const now = this.#d.clock.now();
    const senders = detail ? uniq(detail.inputList.map((i) => this.#stakeOf(i.address)).filter((s): s is string => s !== null)) : [];
    const payer = detail ? await this.#d.source.payerOf(txHash, senders, w.ownerId) : null;
    const person = payer && this.#d.people ? await this.#d.people.get(payer.accountId) : undefined;
    const settings = await this.#d.store.settings(w.ownerId);
    const stored: Omit<StoredEvent, "status" | "confirmedAt" | "emailedAt"> = {
      accountId: w.ownerId,
      txHash,
      assets,
      outputs,
      wallet: { id: w.walletId, name: w.walletName },
      account: { rewardAddress: w.rewardAddress, index: w.accountIndex },
      from: { accountId: payer?.accountId ?? null, username: person?.username ?? null, address: detail?.inputList[0]?.address ?? null },
      note: payer?.note ?? null,
      block: detail?.block ?? null,
      at: detail?.at ?? now,
      seenAt: now,
      quiet: isQuiet(settings, w.walletId, assets),
    };
    if (!(await this.#d.store.record(stored))) {
      // Already recorded: by another account of this profile in the same transaction, or before a restart.
      await this.#d.store.addOutputs(w.ownerId, txHash, outputs);
      return "own";
    }
    report.events += 1;
    const event = toPaymentEvent({ ...stored, status: "seen", confirmedAt: null, emailedAt: null }, this.#d.network);
    this.#d.log.info("payment seen", { event: event.id, wallet: w.walletId, quiet: event.quiet });
    telling.push(this.#d.hub.emit(event));
    if (!event.quiet && settings.email) {
      if (await this.#email(event)) report.emails += 1;
    }
    return "event";
  }

  /** Email the profile, once: the right to send is taken in the database first. */
  async #email(event: PaymentEvent): Promise<boolean> {
    if (!this.#d.mailer) return false;
    const account = await this.#d.links.get(event.accountId);
    const to = account?.credentials.map((c) => c.ref).find((ref) => ref.kind === "email")?.email;
    if (!to) return false;
    if (!(await this.#d.store.claimEmail(event.accountId, event.txHash, this.#d.clock.now()))) return false;
    let info = new Map<string, AssetInfo>();
    try {
      info = await this.#d.chain.assets.describe(Object.keys(nativeAssetsOf(event.assets)));
    } catch {
      // The email still goes, with the token's id in place of its name.
    }
    try {
      await this.#d.mailer.send(paymentEmail({ to, event, info, network: this.#d.network, ...(this.#d.siteUrl ? { siteUrl: this.#d.siteUrl } : {}) }));
      return true;
    } catch (error) {
      // Not sent, and not tried again: a second email about the same money is worse than none. The app still shows it.
      this.#d.log.warn("payment email could not be sent", { event: event.id, reason: error instanceof Error ? error.message : String(error) });
      return false;
    }
  }

  // --- confirmations -----------------------------------------------------------------------------

  async #confirm(report: RoundReport, telling: Promise<void>[]): Promise<void> {
    const pending = await this.#d.store.unconfirmed();
    if (pending.length === 0) return;
    const explorer = this.#d.chain.explorer;
    const now = this.#d.clock.now();
    const tip = explorer ? ((await explorer.chainSummary()).tip?.block ?? null) : null;
    for (const e of pending) {
      const key = `${e.accountId}|${e.txHash}`;
      let block = e.block;
      if (!explorer) {
        // No way to count blocks: a block takes about 20 seconds.
        if (now - e.seenAt < this.#o.confirmations * 20_000) continue;
      } else {
        if (tip === null) continue;
        if (block !== null && tip - block < this.#o.confirmations) continue;
        // Deep enough by the block it was first seen in — but is it still there, and in which block now?
        const detail = await explorer.txDetail(e.txHash);
        if (detail === null) {
          const misses = (this.#misses.get(key) ?? 0) + 1;
          this.#misses.set(key, misses);
          // Three looks in a row without it: rolled back. It stops being shown; nobody is told it confirmed.
          if (misses >= 3 && (await this.#d.store.markGone(e.accountId, e.txHash))) {
            this.#misses.delete(key);
            this.#d.log.warn("payment is no longer on chain", { event: `${e.txHash}:${e.accountId}` });
          }
          continue;
        }
        this.#misses.delete(key);
        block = detail.block;
        if (tip - block < this.#o.confirmations) continue;
      }
      if (!(await this.#d.store.confirm(e.accountId, e.txHash, block, now))) continue;
      report.confirmed += 1;
      const event = toPaymentEvent({ ...e, block, status: "confirmed", confirmedAt: now }, this.#d.network, tip);
      this.#d.log.info("payment confirmed", { event: event.id, confirmations: event.confirmations });
      telling.push(this.#d.hub.emit(event));
    }
  }
}
