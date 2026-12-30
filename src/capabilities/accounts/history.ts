// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// History: everything that happened to a profile's accounts, as a person
// reads it — who paid whom, how much, when, with which account — and the
// receipt for each.
//
// Three sources, joined:
//
//   * the chain, through the explorer port: every transaction that touched
//     one of the profile's accounts (base addresses through the stake key,
//     enterprise addresses one by one), so payments made with any app show;
//   * cardafin's own payment records: who the other side is on cardafin,
//     the note (notes stay off chain), and payments still waiting for a
//     signature;
//   * the address book: your own names for people and addresses.
//
// Staking rewards are not transactions, and the chain ports only tell what
// an account's rewards stand at now. So each time History is read, what
// every account's rewards stand at is marked for the current epoch
// (`reward_marks`); the difference between two marks is what was earned in
// between. The first mark is everything earned before cardafin started
// looking: one row, with no count of payouts claimed.
//
// Nothing here is estimated: an amount is either read from the chain or
// from a payment record, or it is not shown.

import { createHash } from "node:crypto";

import type { Assets } from "../../core/assets.ts";
import { LOVELACE, addAssets, nativeAssetsOf } from "../../core/assets.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ExplorerTx } from "../../ports/explorer.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { ContractTies } from "../../ports/ties.ts";
import type { Session } from "../../ports/sessions.ts";
import type { ChainPorts } from "../types.ts";
import type { BookNames, BookService } from "./book.ts";
import type { RewardMark, SqlBookStore } from "./book-store.ts";
import type { PaymentRecord, SqlPaymentStore } from "./payments-store.ts";
import type { AccountsService } from "./service.ts";

/** The most transactions one answer describes, newest first. */
export const HISTORY_MAX = 1000;
/** How far back one account, or one enterprise address, is asked for. */
export const HISTORY_PER_ACCOUNT = 500;

export type HistoryAccount = { rewardAddress: string; walletId: string; walletName: string; accountIndex: number | null };

/** One side of a receipt. `name` is a person, a label or the network's own name for it; `address` is where on chain. */
export type HistoryParty = {
  name: string | null;
  address: string | null;
  you: boolean;
  /** For your own side: which account. */
  account: HistoryAccount | null;
};

export type HistoryKind =
  /** Money to or from someone else. */
  | "payment"
  /** Between your own accounts. */
  | "move"
  /** Tokens made or burned by you. */
  | "mint"
  /** A stake certificate (choosing a pool, stopping), or rewards collected into the account. */
  | "staking"
  /** Staking rewards earned. */
  | "rewards"
  /** The test network's faucet, in or out. */
  | "test-money"
  /** A step of a contract that cardafin keeps and the network never sees (the Dev network's stand-ins). */
  | "contract";

export type HistoryStatus = "received" | "sent" | "moved" | "waiting" | "minted" | "burned" | "done" | "collected" | "earned";

export type RewardLine = {
  rewardAddress: string;
  walletId: string;
  walletName: string;
  accountIndex: number | null;
  lovelace: string;
  pool: string | null;
  /** How many epochs this amount covers, when two marks say so; null for everything earned before the first mark. */
  times: number | null;
  /** The epoch the account began staking with its pool, when the chain says. */
  sinceEpoch: number | null;
};

export type HistoryItem = {
  /** The transaction hash; a payment id for one not on chain yet; "rewards-<epoch>". */
  id: string;
  kind: HistoryKind;
  /** in and out are what All / In / Out filter by; self is neither. */
  direction: "in" | "out" | "self";
  status: HistoryStatus;
  /** "9E08-C610". Null for rewards: they are not a payment. */
  receipt: string | null;
  at: number;
  from: HistoryParty | null;
  to: HistoryParty | null;
  /** How many more senders (in) or payees (out) there were than the one named. */
  others: number;
  /** The other side's username on cardafin, when they are on it. */
  person: string | null;
  /** The address-book label that named the other side. */
  label: string | null;
  /** Your account it came into or went out of. */
  account: (HistoryAccount & { more: number }) | null;
  /** What moved, never negative (direction says which way). For a mint: what was made, negative when burned. */
  amounts: Record<string, string>;
  /** Lovelace that had to go along with tokens, beyond what was asked for. */
  carried: string | null;
  /** The network fee, when you paid it. */
  fee: string | null;
  /** Lovelace locked (positive) or returned (negative) by a stake certificate. */
  deposit: string | null;
  note: string | null;
  txHash: string | null;
  block: number | null;
  epoch: number | null;
  /** Made through cardafin, or with another app. Null where that says nothing (rewards, test money). */
  madeWith: "cardafin" | "another" | null;
  /** How the payer found you, for a payment through cardafin. */
  cameBy: "username" | "email" | "address" | null;
  /** The cardafin payment behind it, if any. */
  paymentId: string | null;
  /** For staking: what the certificate did. */
  pool: string | null;
  rewards: RewardLine[] | null;
  /** The label of the address of yours it came to, when you made that address for someone in particular ("Sam: bike repair"). */
  addressLabel: string | null;
  /** The payment request it answered, if any. */
  requestId: string | null;
  /** For a contract step: the contract. */
  contractId: string | null;
};

export type HistoryAsset = { name: string; ticker: string | null; decimals: number; kind: "token" | "nft" };

export type HistoryView = {
  items: HistoryItem[];
  assets: Record<string, HistoryAsset>;
  accounts: HistoryAccount[];
  /** "@username", as receipts name you. */
  you: string | null;
  /** True when there is more than `HISTORY_MAX`, or more for one account than was asked for. */
  more: boolean;
};

export type HistoryDeps = {
  accounts: AccountsService;
  payments: SqlPaymentStore;
  book: BookService;
  marks: SqlBookStore;
  chain: ChainPorts;
  people?: PeopleDirectory;
  /** The steps of contracts the network never sees, so they show in History like everything else. */
  ties?: ContractTies;
  clock: Clock;
};

const stringify = (a: Assets): Record<string, string> => Object.fromEntries(Object.entries(a).filter(([, v]) => v !== 0n).map(([k, v]) => [k, v.toString()]));
const sum = (list: readonly Assets[]): Assets => list.reduce<Assets>((s, a) => addAssets(s, a), {});

/** A receipt number: eight characters anyone can read out, the same for both sides of a payment. */
export function receiptNumber(seed: string): string {
  const hex = /^[0-9a-f]{64}$/i.test(seed) ? seed : createHash("sha256").update(seed).digest("hex");
  const eight = hex.slice(0, 8).toUpperCase();
  return `${eight.slice(0, 4)}-${eight.slice(4)}`;
}

/** What a transaction was, from one profile's side. Null when it did nothing to them. */
export type TxReading = Pick<HistoryItem, "kind" | "direction" | "status" | "amounts" | "fee" | "deposit" | "others" | "pool"> & {
  /** The owner (stake address or address) on the other side, with the network's name for it. */
  counterpart: { owner: string; label: string | null } | null;
  /** The owners of yours involved, the main one first. */
  mine: string[];
};

/**
 * Read a transaction the way its owner would. `isMine` answers for an owner
 * as the explorer names them: a stake address, or a plain address with no
 * stake part.
 */
export function readTx(tx: ExplorerTx, isMine: (owner: string) => boolean): TxReading | null {
  const fromMine = tx.movement.from.filter((f) => isMine(f.owner));
  const fromOthers = tx.movement.from.filter((f) => !isMine(f.owner));
  const toMine = tx.movement.to.filter((t) => isMine(t.owner));
  const toOthers = tx.movement.to.filter((t) => !isMine(t.owner));
  const mine = [...new Set([...fromMine.map((f) => f.owner), ...toMine.map((t) => t.owner)])];
  const base = { fee: fromMine.length > 0 ? tx.fee.toString() : null, deposit: null, others: 0, pool: null, counterpart: null, mine };

  if (tx.kind === "faucet") {
    if (toMine.length === 0) return null;
    return { ...base, kind: "test-money", direction: "in", status: "received", amounts: stringify(sum(toMine.map((t) => t.assets))), fee: null };
  }
  if (tx.kind === "return") {
    if (fromMine.length === 0) return null;
    return { ...base, kind: "test-money", direction: "out", status: "sent", amounts: stringify(tx.movement.moved), fee: null };
  }
  if (fromMine.length > 0) {
    if (tx.kind === "delegation") {
      const cert = tx.certificates.find((c) => c.type === "delegation") ?? tx.certificates[0];
      return {
        ...base,
        kind: "staking",
        direction: "self",
        status: "done",
        amounts: {},
        deposit: tx.deposit !== 0n ? tx.deposit.toString() : null,
        pool: cert?.type === "delegation" ? (cert.poolTicker ?? cert.poolId) : null,
      };
    }
    if (tx.kind === "mint" && toOthers.length === 0) {
      const burned = Object.values(tx.mint).every((q) => q < 0n);
      return { ...base, kind: "mint", direction: "self", status: burned ? "burned" : "minted", amounts: stringify(tx.mint) };
    }
    if (toOthers.length > 0) {
      const first = toOthers[0]!;
      return {
        ...base,
        kind: "payment",
        direction: "out",
        status: "sent",
        amounts: stringify(sum(toOthers.map((t) => t.assets))),
        others: toOthers.length - 1,
        counterpart: { owner: first.owner, label: first.label },
      };
    }
    // Rewards taken out of the stake account into the wallet: yours before and after, now spendable.
    const collected = (tx.withdrawals ?? []).filter((w) => isMine(w.rewardAddress)).reduce((n, w) => n + w.amount, 0n);
    if (collected > 0n) return { ...base, kind: "staking", direction: "self", status: "collected", amounts: { [LOVELACE]: collected.toString() } };
    // Everything came back to you: between two of your accounts, or tidying one.
    const second = toMine.find((t) => !fromMine.some((f) => f.owner === t.owner));
    return { ...base, kind: "move", direction: "self", status: "moved", amounts: stringify(sum(toMine.map((t) => t.assets))), mine: [fromMine[0]!.owner, ...(second ? [second.owner] : [])] };
  }
  if (toMine.length === 0) return null;
  const first = fromOthers[0];
  return {
    ...base,
    kind: "payment",
    direction: "in",
    status: "received",
    amounts: stringify(sum(toMine.map((t) => t.assets))),
    others: Math.max(0, fromOthers.length - 1),
    counterpart: first ? { owner: first.owner, label: first.label } : null,
    mine: toMine.map((t) => t.owner),
  };
}

/** One epoch's rewards (or everything up to the first mark), per account. */
export type RewardRow = { epoch: number; at: number; first: boolean; lines: { rewardAddress: string; lovelace: bigint; poolId: string | null; times: number | null }[] };

/**
 * Turn marks ("this account's rewards stood at R in epoch E") into rows of
 * what was earned. Between two marks the difference was earned; a balance
 * that went down was withdrawn (the ledger takes all of it at once), so
 * what is there afterwards was earned since.
 */
export function rewardRows(marks: readonly RewardMark[]): RewardRow[] {
  const byAccount = new Map<string, RewardMark[]>();
  for (const m of marks) byAccount.set(m.rewardAddress, [...(byAccount.get(m.rewardAddress) ?? []), m]);
  const rows = new Map<number, RewardRow>();
  for (const [rewardAddress, list] of byAccount) {
    list.sort((a, b) => a.epoch - b.epoch);
    list.forEach((m, i) => {
      const before = list[i - 1];
      const earned = !before ? m.rewards : m.rewards >= before.rewards ? m.rewards - before.rewards : m.rewards;
      if (earned <= 0n) return;
      const row = rows.get(m.epoch) ?? { epoch: m.epoch, at: m.seenAt, first: true, lines: [] };
      row.at = Math.max(row.at, m.seenAt);
      if (before) row.first = false;
      row.lines.push({ rewardAddress, lovelace: earned, poolId: m.poolId, times: before ? m.epoch - before.epoch : null });
      rows.set(m.epoch, row);
    });
  }
  for (const row of rows.values()) row.lines.sort((a, b) => (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : a.rewardAddress.localeCompare(b.rewardAddress)));
  // A later epoch's rows never show before an earlier one's: the times are worked out from the
  // chain's clock and can land a hair apart the wrong way round.
  const inOrder = [...rows.values()].sort((a, b) => a.epoch - b.epoch);
  inOrder.forEach((row, i) => { const before = inOrder[i - 1]; if (before && row.at <= before.at) row.at = before.at + 1; });
  return inOrder.reverse();
}

export class HistoryService {
  readonly #d: HistoryDeps;
  /** The last answer per profile, kept a few seconds: opening a receipt right after the list does not read the chain twice. */
  readonly #recent = new Map<string, { at: number; view: HistoryView }>();

  constructor(deps: HistoryDeps) {
    this.#d = deps;
  }

  async #markRewards(accounts: readonly HistoryAccount[]): Promise<{ rows: RewardRow[]; since: Map<string, number | null>; tickers: Map<string, string> }> {
    const { chain, marks, clock } = this.#d;
    const epoch = await chain.stake.currentEpoch();
    // When the epoch began, if the chain says: that is when its rewards were paid.
    let began = clock.now();
    const summary = chain.explorer ? await chain.explorer.chainSummary().catch(() => null) : null;
    if (summary?.tip && summary.epoch === epoch) began = Math.round(summary.tip.at - summary.epochProgress * summary.epochLengthSeconds * 1000);
    const since = new Map<string, number | null>();
    const addresses = accounts.map((a) => a.rewardAddress);
    const known = new Set((await marks.rewardMarks(addresses)).map((m) => m.rewardAddress));
    for (const rewardAddress of addresses) {
      const state = await chain.stake.getStakeAccount(rewardAddress);
      since.set(rewardAddress, state.delegatedSinceEpoch);
      if (state.rewardsLovelace > 0n || known.has(rewardAddress)) {
        await marks.markRewards({ rewardAddress, epoch, rewards: state.rewardsLovelace, poolId: state.poolId, seenAt: began });
      }
    }
    const tickers = new Map((await chain.stake.listPools()).map((p) => [p.poolId, p.ticker]));
    return { rows: rewardRows(await marks.rewardMarks(addresses)), since, tickers };
  }

  async view(session: Session): Promise<HistoryView> {
    const me = session.accountId;
    const { chain, payments } = this.#d;
    const tracked = await this.#d.accounts.tracked(session);
    const accounts: HistoryAccount[] = [];
    /** Owner, as the explorer names it → the account it belongs to. */
    const accountOf = new Map<string, HistoryAccount>();
    const plain: string[] = [];
    // Your history is what happened to your money: accounts that are only watched are not read. What one of them
    // sent you is a payment that came in, like anybody's.
    for (const r of tracked.rows.filter((row) => row.yours)) {
      const account = { rewardAddress: r.rewardAddress, walletId: r.walletId, walletName: r.walletName, accountIndex: r.accountIndex };
      if (r.kind === "stake") {
        accounts.push(account);
        accountOf.set(r.address, account);
      } else if ((r.kind === "enterprise" || r.kind === "enterprise-change") && r.status !== "unused") {
        accountOf.set(r.address, account);
        plain.push(r.address);
      }
    }
    const isMine = (owner: string) => accountOf.has(owner);
    /** Is this payment address one of the profile's own: an enterprise address it tracks, or a base address of one of its stake keys? */
    const ownAddress = new Map<string, boolean>();
    const mineAddress = (address: string): boolean => {
      let own = ownAddress.get(address);
      if (own === undefined) {
        own = accountOf.has(address) || accounts.some((a) => this.#d.accounts.belongsTo(a.rewardAddress, address));
        ownAddress.set(address, own);
      }
      return own;
    };
    const mePerson = this.#d.people ? await this.#d.people.get(me) : undefined;
    const you = mePerson ? `@${mePerson.username}` : null;
    const names: BookNames = await this.#d.book.names(me);
    // (A staking transaction is read from the chain like any other; its record adds nothing here.)
    const everything = await payments.forOwner(me, 2000);
    const records = everything.filter((p) => p.kind !== "receive" && p.kind !== "stake");
    /** The addresses made for someone in particular, with the label only their owner sees. */
    const givenLabels = new Map(everything.filter((p) => p.kind === "receive" && p.status === "shared" && p.recipientId === me && p.note !== null && p.toAddress !== null).map((p) => [p.toAddress!, p.note!]));
    const byTx = new Map(records.filter((p) => p.txHash && p.status === "paid").map((p) => [p.txHash!, p]));

    // Which transactions touched these accounts.
    const seen = new Map<string, number>();
    let more = false;
    if (chain.explorer) {
      const explorer = chain.explorer;
      const lists = await Promise.all([
        ...accounts.map((a) => explorer.stakeDetail(a.rewardAddress, HISTORY_PER_ACCOUNT)),
        ...plain.map((a) => explorer.addressDetail(a, HISTORY_PER_ACCOUNT)),
      ]);
      for (const d of lists) {
        if (!d) continue;
        if (d.txCount > d.txs.length) more = true;
        for (const t of d.txs) seen.set(t.hash, t.at);
      }
    }
    let hashes = [...seen].sort((a, b) => b[1] - a[1]).map(([hash]) => hash);
    if (hashes.length > HISTORY_MAX) {
      hashes = hashes.slice(0, HISTORY_MAX);
      more = true;
    }
    const details = chain.explorer ? await Promise.all(hashes.map((h) => chain.explorer!.txDetail(h))) : [];
    // Made with cardafin: a payment, a move, a staking transaction, a mint, a contract step — whoever made it.
    const madeHere = await payments.madeHere(hashes);
    // Payments somebody made through cardafin to a plain address that is one of yours (an address you gave them):
    // cardafin knows who paid and what they wrote, and it was written for you. The record is theirs, so it is
    // used only when the address it was paid to is yours.
    const toMyAddress = new Map<string, PaymentRecord>();
    for (const p of await payments.paidByTx(hashes.filter((h) => !byTx.has(h)))) {
      if (p.payerId !== me && p.recipientId === null && p.recipientVia === "address" && p.txHash && p.toAddress && mineAddress(p.toAddress)) toMyAddress.set(p.txHash, p);
    }

    const personOf = async (accountId: string): Promise<{ username: string; name: string } | null> => {
      const p = this.#d.people ? await this.#d.people.get(accountId) : undefined;
      return p ? { username: p.username, name: names.people.get(accountId) ?? `@${p.username}` } : null;
    };
    const strip = (a: HistoryAccount): HistoryAccount => ({ rewardAddress: a.rewardAddress, walletId: a.walletId, walletName: a.walletName, accountIndex: a.accountIndex });
    const mineParty = (account: HistoryAccount | null): HistoryParty => ({ name: you, address: null, you: true, account: account ? strip(account) : null });
    const withMore = (owners: readonly string[]): HistoryItem["account"] => {
      const list = [...new Map(owners.map((o) => accountOf.get(o)).filter((a): a is HistoryAccount => a !== undefined).map((a) => [a.rewardAddress, a])).values()];
      return list[0] ? { ...list[0], more: list.length - 1 } : null;
    };

    const items: HistoryItem[] = [];
    const onChain = new Set<string>();
    for (const tx of details) {
      if (!tx) continue;
      const read = readTx(tx, isMine);
      if (!read) continue;
      onChain.add(tx.hash);
      const record = byTx.get(tx.hash);
      const account = withMore(read.mine);
      let other: HistoryParty | null = read.counterpart ? { name: read.counterpart.label, address: read.counterpart.owner, you: false, account: null } : null;
      let person: string | null = null;
      let label: string | null = null;
      let amounts = read.amounts;
      let carried: string | null = null;
      let cameBy: HistoryItem["cameBy"] = null;
      let kind = read.kind;
      let status = read.status;

      // Your own name for an address on the other side wins over the network's: the
      // addresses that paid you, or the ones you paid — never one of your own.
      if (read.kind === "payment" && names.labels.size > 0) {
        const theirs = (read.direction === "in" ? tx.inputList : tx.outputList).map((x) => x.address).filter((a) => !mineAddress(a));
        const named = [...(read.counterpart ? [read.counterpart.owner] : []), ...theirs].map((a) => names.labels.get(a)).find((l) => l !== undefined);
        if (named && other) {
          other = { ...other, name: named.name };
          label = named.id;
        }
      }
      if (read.kind === "test-money") other = { name: "Test network", address: null, you: false, account: null };

      if (record && record.kind === "payment" && read.kind === "payment") {
        const sent = record.payerId === me;
        const otherId = sent ? record.recipientId : record.payerId;
        const who = otherId && otherId !== me ? await personOf(otherId) : null;
        if (who) {
          // A person is named, never the address the payment happened to use.
          other = { name: who.name, address: null, you: false, account: null };
          person = who.username;
          label = null;
        } else if (sent && record.recipientVia === "email" && record.recipientEmail) {
          other = { name: record.recipientEmail, address: null, you: false, account: null };
        }
        if (!sent) cameBy = record.recipientVia === "self" ? null : record.recipientVia;
        // What was asked for; the ADA that had to go along with a token is said apart.
        const asked = stringify(record.assets);
        const moved = BigInt(read.amounts[LOVELACE] ?? "0");
        const wanted = record.assets[LOVELACE] ?? 0n;
        if (Object.keys(asked).length > 0) {
          amounts = asked;
          if (moved > wanted) carried = (moved - wanted).toString();
        }
      } else if (record && record.kind === "move") {
        kind = "move";
        status = "moved";
      }
      // Paid to an address you gave out, through cardafin: the payer is named, and their note is yours to read.
      const paidToMe = !record && read.kind === "payment" && read.direction === "in" ? toMyAddress.get(tx.hash) : undefined;
      let theirNote: string | null = null;
      if (paidToMe) {
        const who = await personOf(paidToMe.payerId);
        if (who) {
          other = { name: who.name, address: null, you: false, account: null };
          person = who.username;
          label = null;
        }
        cameBy = "address";
        theirNote = paidToMe.note;
        const wanted = paidToMe.assets[LOVELACE] ?? 0n;
        const moved = BigInt(read.amounts[LOVELACE] ?? "0");
        if (Object.keys(paidToMe.assets).length > 0) {
          amounts = stringify(paidToMe.assets);
          if (moved > wanted) carried = (moved - wanted).toString();
        }
      }
      const addressLabel = read.kind === "payment" && read.direction === "in" ? (tx.outputList.map((o) => givenLabels.get(o.address)).find((l) => l !== undefined) ?? null) : null;

      const from = read.direction === "in" ? other : mineParty(account);
      let to: HistoryParty | null = read.direction === "out" ? other : mineParty(account);
      if (kind === "move") {
        const second = read.mine[1] ? accountOf.get(read.mine[1]) : undefined;
        to = mineParty(second ?? account);
      }
      items.push({
        id: tx.hash,
        kind,
        direction: read.direction,
        status,
        receipt: receiptNumber(tx.hash),
        at: tx.at,
        from,
        to,
        others: read.others,
        person,
        label,
        account,
        amounts,
        carried,
        fee: read.fee,
        deposit: read.deposit,
        note: record?.note ?? theirNote ?? tx.note,
        txHash: tx.hash,
        block: tx.block,
        epoch: tx.epoch,
        madeWith: kind === "test-money" ? null : record || paidToMe || madeHere.has(tx.hash) ? "cardafin" : "another",
        cameBy,
        paymentId: record?.id ?? null,
        pool: read.pool,
        rewards: null,
        addressLabel,
        requestId: record?.requestId ?? null,
        contractId: null,
      });
    }

    // Payments cardafin knows of that the chain list did not show: waiting for a signature, or older than was read.
    await payments.expireStale(this.#d.clock.now());
    for (const p of records) {
      const sent = p.payerId === me;
      const waiting = p.status === "open" && sent;
      const paidUnseen = p.status === "paid" && (!p.txHash || !onChain.has(p.txHash));
      if (!waiting && !paidUnseen) continue;
      if (p.status === "open" && p.expiresAt !== null && p.expiresAt < this.#d.clock.now()) continue;
      const otherId = sent ? p.recipientId : p.payerId;
      const who = otherId && otherId !== me ? await personOf(otherId) : null;
      const mineAccount = accounts.find((a) => a.rewardAddress === (sent ? p.payFrom : null)) ?? null;
      const other: HistoryParty = who
        ? { name: who.name, address: null, you: false, account: null }
        : p.recipientVia === "address"
          ? { name: names.labels.get(p.recipientLabel)?.name ?? null, address: p.recipientLabel, you: false, account: null }
          : { name: p.kind === "move" ? you : p.recipientLabel, address: null, you: p.kind === "move", account: null };
      const direction = p.kind === "move" ? "self" : sent ? "out" : "in";
      items.push({
        id: p.txHash ?? p.id,
        kind: p.kind === "move" ? "move" : "payment",
        direction,
        status: waiting ? "waiting" : p.kind === "move" ? "moved" : sent ? "sent" : "received",
        receipt: receiptNumber(p.txHash ?? p.id),
        at: p.paidAt ?? p.createdAt,
        from: direction === "in" ? other : mineParty(mineAccount),
        to: direction === "in" ? mineParty(null) : other,
        others: 0,
        person: who?.username ?? null,
        label: p.recipientVia === "address" ? (names.labels.get(p.recipientLabel)?.id ?? null) : null,
        account: mineAccount ? { ...mineAccount, more: 0 } : null,
        amounts: stringify(p.assets),
        carried: null,
        fee: sent && p.fee !== null ? p.fee.toString() : null,
        deposit: null,
        note: p.note,
        txHash: p.txHash,
        block: null,
        epoch: null,
        madeWith: "cardafin",
        cameBy: !sent && p.recipientVia !== "self" ? p.recipientVia : null,
        paymentId: p.id,
        pool: null,
        rewards: null,
        addressLabel: null,
        requestId: p.requestId ?? null,
        contractId: null,
      });
    }

    // Staking rewards: one row per epoch cardafin saw them change in.
    const rewards = await this.#markRewards(accounts);
    for (const row of rewards.rows) {
      const lines: RewardLine[] = row.lines.flatMap((l) => {
        const a = accounts.find((x) => x.rewardAddress === l.rewardAddress);
        if (!a) return [];
        return [{ ...a, lovelace: l.lovelace.toString(), pool: l.poolId ? (rewards.tickers.get(l.poolId) ?? null) : null, times: l.times, sinceEpoch: rewards.since.get(l.rewardAddress) ?? null }];
      });
      if (lines.length === 0) continue;
      const total = lines.reduce((n, l) => n + BigInt(l.lovelace), 0n);
      items.push({
        id: `rewards-${row.epoch}`,
        kind: "rewards",
        direction: "in",
        status: "earned",
        receipt: null,
        at: row.at,
        from: null,
        to: mineParty(null),
        others: 0,
        person: null,
        label: null,
        account: { rewardAddress: lines[0]!.rewardAddress, walletId: lines[0]!.walletId, walletName: lines[0]!.walletName, accountIndex: lines[0]!.accountIndex, more: lines.length - 1 },
        amounts: { [LOVELACE]: total.toString() },
        carried: null,
        fee: null,
        deposit: null,
        note: null,
        txHash: null,
        block: null,
        epoch: row.epoch,
        madeWith: null,
        cameBy: null,
        paymentId: null,
        pool: null,
        rewards: lines,
        addressLabel: null,
        requestId: null,
        contractId: null,
      });
    }

    // Contracts cardafin keeps itself (the Dev network's stand-ins) never touch the chain, so the chain shows
    // nothing of them: each step that moved something of yours is a row here, saying so in its own words.
    if (this.#d.ties) {
      const steps = await this.#d.ties.standInSteps(me, accounts.map((a) => a.rewardAddress), 200).catch(() => []);
      for (const step of steps) {
        const gave = Object.keys(step.gave).length > 0;
        const got = Object.keys(step.got).length > 0;
        const direction = gave ? "out" : got ? "in" : "self";
        const account = accounts.find((a) => a.rewardAddress === step.wallet) ?? null;
        const contract: HistoryParty = { name: step.title, address: null, you: false, account: null };
        items.push({
          id: `contract-${step.contractId}-${step.step}`,
          kind: "contract",
          direction,
          status: "done",
          receipt: null,
          at: step.at,
          from: direction === "in" ? contract : mineParty(account),
          to: direction === "in" ? mineParty(account) : contract,
          others: 0,
          person: null,
          label: null,
          account: account ? { ...account, more: 0 } : null,
          amounts: { ...(gave ? step.gave : step.got) },
          carried: null,
          fee: null,
          deposit: null,
          note: [step.label, step.said].filter(Boolean).join(": "),
          txHash: null,
          block: null,
          epoch: null,
          madeWith: "cardafin",
          cameBy: null,
          paymentId: null,
          pool: null,
          rewards: null,
          addressLabel: null,
          requestId: null,
          contractId: step.contractId,
        });
      }
    }

    // Two reward rows marked in the same millisecond: the later epoch first.
    items.sort((a, b) => b.at - a.at
      || (a.kind === "rewards" && b.kind === "rewards" ? (b.epoch ?? 0) - (a.epoch ?? 0) : 0)
      || (a.kind === "rewards" ? -1 : b.kind === "rewards" ? 1 : a.id.localeCompare(b.id)));

    const units = [...new Set(items.flatMap((i) => Object.keys(nativeAssetsOf(Object.fromEntries(Object.keys(i.amounts).map((k) => [k, 1n]))))))];
    const described = units.length ? await chain.assets.describe(units) : new Map();
    const assets: Record<string, HistoryAsset> = {};
    for (const unit of units) {
      const d = described.get(unit);
      assets[unit] = { name: d?.name ?? unit.slice(56), ticker: d?.ticker ?? null, decimals: d?.decimals ?? 0, kind: d?.kind === "nft" ? "nft" : "token" };
    }
    const view = { items, assets, accounts, you, more };
    this.#recent.set(me, { at: this.#d.clock.now(), view });
    if (this.#recent.size > 200) this.#recent.delete(this.#recent.keys().next().value!);
    return view;
  }

  /** One item, by its id, its transaction hash or its payment id — with what is needed to draw its receipt. */
  async item(session: Session, id: string): Promise<{ item: HistoryItem; assets: Record<string, HistoryAsset>; you: string | null } | null> {
    const find = (v: HistoryView) => v.items.find((i) => i.id === id || i.txHash === id || i.paymentId === id);
    const recent = this.#recent.get(session.accountId);
    let view = recent && this.#d.clock.now() - recent.at < 5000 ? recent.view : undefined;
    let item = view ? find(view) : undefined;
    if (!item) {
      view = await this.view(session);
      item = find(view);
    }
    if (!item || !view) return null;
    const assets = Object.fromEntries(Object.keys(item.amounts).filter((u) => view.assets[u]).map((u) => [u, view.assets[u]!]));
    return { item, assets, you: view.you };
  }
}
