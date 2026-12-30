// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sending money to a person: by username, by email, or to an address.
// In short —
//
//   * Payments to a profile land in its INBOX: an account used for nothing
//     else, one fresh enterprise address per payment (no stake part, a new
//     payment key every time), so no payer can see the recipient's other
//     money or link two payments. 100 per inbox account, then the next.
//   * An address is revealed only inside the transaction a signed-in payer,
//     whose wallet holds the funds, is about to sign; one per payment, and
//     never used again if they walk away (expired after 15 minutes).
//   * Limits: a payer has at most 5 payments open, and one at a time to any
//     one person; a person can have at most 20 unfinished payments to them
//     at once from people they do not know.
//   * Starting a payment costs the person paid nothing. A payer who starts
//     again (or walks away and comes back) gets the one-time address they
//     were shown before, not another: one payer can never hold more than one
//     of a person's unused addresses, however often they ask.
//   * A person can block a sender: no payment, no address, no invitation.
//   * Paying an EMAIL never tells the payer whether it belongs to a member.
//     Unless the email is someone the payer already knows (they invited that
//     address and the person accepted), nothing is looked up: an invitation
//     goes out by the address book's rules and the payer is told "We will
//     emailed them an invitation. Nothing has been sent. You can pay them
//     once they accept." — the same words, the same work, member or not.
//     Nothing is held for them. When the person accepts, the payer is told
//     (with what they had wanted to send), and pays them by name.
//   * The payer's wallet signs (CIP-30 signTx); cardafin submits. Notes stay
//     off chain.
//
// The same machinery moves money between one's own accounts: the inbox
// drain and the tidy-up.

import { validateAddress } from "../../core/address.ts";
import type { Assets } from "../../core/assets.ts";
import { addAssets, LOVELACE, lovelaceOf, nativeAssetsOf, sumUtxoAssets, validateUnit } from "../../core/assets.ts";
import type { Utxo } from "../../core/types.ts";
import { fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { encodeTx, poolKeyHashOf, stakeCredentialOf, unsignedKeysOf, witnessesFrom } from "../../core/tx.ts";
import { badSignaturesOf } from "../../services/witnesses.ts";
import type { Certificate, VkeyWitness, Withdrawal } from "../../core/tx.ts";
import type { BuiltTx } from "../../core/tx-build.ts";
import { buildTx, DEFAULT_KEY_DEPOSIT, minAdaFor, SWEEP_BATCH } from "../../core/tx-build.ts";
import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import type { Clock } from "../../ports/clock.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { RateLimiter } from "../../ports/limits.ts";
import type { PaymentEventLog } from "../../ports/payment-events.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";
import type { SqlBookStore } from "./book-store.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import type { AccountLinkStore, Session } from "../../ports/sessions.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { AccountLender } from "../../ports/funds.ts";
import type { Offer } from "../../services/lending.ts";
import { changeOf, coinsOf, offers, payerOf, returnsOf } from "../../services/lending.ts";
import { plainRefusal, shortWhileHeld } from "../../services/pending-spends.ts";
import type { ChainPorts } from "../types.ts";
import type { ContractTies, TiedContract } from "../../ports/ties.ts";
import { adaText, amountText, sentOf } from "../../services/money-text.ts";
import type { PaymentRecord, ReceiveSettings, SqlPaymentStore } from "./payments-store.ts";
import type { SqlRequestStore } from "./requests-store.ts";
import { notTaking, visibleTo } from "./visibility.ts";
import type { AccountsService } from "./service.ts";
import { INBOX_SIZE } from "./service.ts";
import type { StakeAccountRecord } from "./store.ts";

export const OPEN_FOR_MS = 15 * 60 * 1000;
export const MAX_OPEN_PER_PAYER = 5;
export const MAX_OPEN_PER_RECIPIENT = 20;
/** Staking and move transactions of one's own that may wait for a signature at once (each runs out in 15 minutes). */
export const MAX_OPEN_OWN = 20;
/** Payments one payer may start to one person in an hour (each replaces the last; none of them costs that person anything). */
export const PAIR_QUOTES_PER_HOUR = 60;
/** A payment claimed for submitting and never settled (the process died) can be claimed again after this. */
export const SUBMIT_CLAIM_MS = 2 * 60 * 1000;
/** What a payer is told when they pay an email cardafin will not say anything about. */
export const EMAILED_MESSAGE = "We emailed them an invitation. Nothing has been sent. You can pay them once they accept.";
/** People a payer knows, offered for what they typed. */
export const SEARCH_KNOWN_MAX = 8;
/** Strangers offered for the start of a username: few, and only from three letters. */
export const SEARCH_OTHERS_MAX = 5;
export const SEARCH_OTHERS_MIN_LETTERS = 3;
/** Looks among strangers one profile may make: a minute's typing, not a walk through the directory. */
export const SEARCH_OTHERS_PER_MINUTE = 30;
export const SEARCH_OTHERS_PER_HOUR = 300;
/** How many usernames are read to find those few (the hidden and the blocked are passed over, not counted). */
const SEARCH_SCAN_MAX = 200;
export const SEARCH_LIMITED_MESSAGE = "You are searching very fast. Wait a minute, then try again.";
/** When an inbox has handed out this many, it is time to line up the next account. */
export const INBOX_NUDGE_AT = 80;
/** What the window of a payment that has since been started again is told. */
export const REPLACED_MESSAGE = "This payment was replaced by a newer one. Use the newest window.";

export type PaymentsDeps = {
  payments: SqlPaymentStore;
  accounts: AccountsService;
  links: AccountLinkStore;
  people?: PeopleDirectory;
  chain: ChainPorts;
  mailer?: Mailer;
  /**
   * What the payment watcher has recorded (the notifications module). With
   * it, payments from anywhere show in `notifications`, and the watcher —
   * not `submit` — emails the recipient, once, by their own settings.
   */
  events?: PaymentEventLog;
  /** The address book's rows: who a payer knows, by an invitation that was accepted. */
  book?: SqlBookStore;
  /**
   * Invite an email on the payer's behalf (the address book's `invite`, with its limits). Without it, nobody is
   * emailed. `want` is what the payer had wanted to send: kept with the invitation, for the payer only.
   */
  invite?: (session: Session, email: string, want?: { assets: Assets; note: string | null }) => Promise<Result<unknown>>;
  /** Payment requests: a payment can answer one. */
  requests?: SqlRequestStore;
  /** The contracts a wallet is part of, for saying what hangs on it before it is taken off the profile. */
  ties?: ContractTies;
  /** Where starts of payments are counted. The servers pass the database's. */
  limits?: RateLimiter;
  network: Network;
  clock: Clock;
};

export type Recipient = { username: string } | { email: string } | { address: string } | { account: string };

export type QuoteSummary = {
  /**
   * Set when less ADA was asked for than the network carries to that address: `sends` goes, not `asked`.
   * Show it before anything else — the person is about to pay more than they typed.
   */
  raisedToMinimum: { asked: string; sends: string; message: string } | null;
  /** The payment request this answers, if any. */
  request: string | null;
  to: { label: string; displayName: string | null; via: PaymentRecord["recipientVia"]; oneTime: boolean };
  /** Exactly what the recipient gets, min-ada included. */
  sends: Record<string, string>;
  minAdaAdded: string;
  /** Part of the fee: a leftover too small to come back as change. "0" when there is none. */
  feeLeftover: string;
  fee: string;
  /** What the pay-from account keeps. */
  change: Record<string, string>;
  payFrom: { rewardAddress: string; accountIndex: number | null; lovelace: string };
  /** Exactly what leaves each account it comes out of (the change already taken off), the fee included. */
  from: { rewardAddress: string; accountIndex: number | null; walletId: string; walletName: string; leaves: Record<string, string> }[];
  warning: string | null;
  assets: { unit: string; name: string; ticker: string | null; decimals: number; kind: "token" | "nft" }[];
};

export type QuoteInput = {
  to: Recipient;
  amounts: Record<string, unknown>;
  payFrom?: string | readonly string[];
  note?: string;
  changeAddress?: string;
  coins?: string[];
  all?: boolean;
  /** The payment request this answers: it goes to whoever asked, for what they asked. */
  request?: string;
};

/**
 * `version`: which start of this payment it is. Starting another payment to the same person replaces
 * this one (often under the same `id`): hand the version back with the signature, or ask `status` first,
 * and a payment that was replaced says so instead of failing on its signature.
 */
export type Quote = { id: string; version: number; status: "open"; txHex: string; expiresAt: number; summary: QuoteSummary };

/** What became of a payment that was started, for the window that is about to sign it. */
export type PaymentStatusView = {
  id: string;
  /** `replaced`: the payer started a newer one to the same person; this window is out of date. */
  status: "open" | "sending" | "paid" | "replaced" | "expired" | "cancelled";
  version: number;
  message: string | null;
  txHash: string | null;
  expiresAt: number | null;
};

/** One person a payer may be looking for. */
export type Payee = {
  username: string;
  displayName: string | null;
  /** The payer's own name for them, from their People. */
  name: string | null;
  /** Can they be paid by this payer right now? If not, `why` says so in plain words. */
  canPay: boolean;
  why: string | null;
};

export type PayeeSearch = {
  kind: "address" | "email" | "username" | "none";
  /** People the payer knows — in their People, paid by them or paying them — matched on any part of a name. */
  known: Payee[];
  /** Anybody else, by the start of their username. */
  others: Payee[];
  /** `known` then `others`: one list, for a caller that draws one. */
  people: Payee[];
  /** Set when what was typed is the payer's own name: they are never offered as a payee. */
  you: { username: string; message: string } | null;
  /** Set when the look among strangers was skipped because there were too many: `known` is still complete. */
  limited: string | null;
  address?: { valid: boolean; reason?: string };
};

/** Whether payments by name reach a person privately, said to that person. Never told to a payer. */
export type ReceivingPrivacy = {
  /** True when every payment by name lands at an address of its own that shows nothing else of theirs. */
  private: boolean;
  why: string;
  /** What the person can do about it; null when there is nothing to fix. */
  fix: string | null;
};

/** Where payments by name land. */
export type Landing = { walletId: string; walletName: string; accountIndex: number | null; rewardAddress: string; receiving: ReceivingPrivacy };

/** What stopping payments to a wallet will do: shown before the person confirms, and again as the result. */
export type StopPreview = {
  wallet: { id: string; name: string };
  /** False when this is the only wallet that signs in: it cannot be taken off, and pausing is offered instead. */
  canStop: boolean;
  cannotWhy: string | null;
  /** "Pause payments to my @name": always possible, undone any time. */
  pause: { paused: boolean; offered: boolean; says: string };
  /** Does this wallet sign you in today? After stopping, it does not. */
  signsIn: boolean;
  /** Where payments to your name go now, and where they will go afterwards. Null: nowhere (nobody can pay your name). */
  now: Landing | null;
  after: Landing | null;
  /** True when stopping changes where payments to your name go. */
  changes: boolean;
  /** What the wallet holds now. It stays there. */
  holds: { lovelace: string; tokens: number };
  /** Addresses of this wallet you gave to someone in particular, still waiting to be paid. */
  requests: { id: string; label: string; address: string }[];
  /** Open contracts this wallet is part of. */
  contracts: TiedContract[];
  /** The same, in sentences, in the order to show them. */
  says: string[];
};

/**
 * The answer to paying an email the payer does not already know: nothing was built, nothing is open,
 * and nothing in it depends on whether the address belongs to anyone.
 */
export type Emailed = { status: "emailed"; to: { label: string; via: "email" }; message: string };

/**
 * What a person can do with an account's staking:
 *   delegate — choose a pool, or change it (the first time the account is registered too: a deposit)
 *   withdraw — take the rewards out, into the account
 *   stop     — stop staking: the deposit comes back, and any rewards with it
 */
export type StakeAction = "delegate" | "withdraw" | "stop";

export type StakeQuote = {
  id: string;
  status: "open";
  /** The unsigned transaction: the wallet signs it (the stake key and the keys of the coins that pay the fee). */
  txHex: string;
  expiresAt: number;
  summary: {
    action: StakeAction;
    rewardAddress: string;
    accountIndex: number | null;
    walletId: string;
    walletName: string;
    /** The pool chosen (delegate), else null. */
    poolId: string | null;
    /** The account is registered by this transaction (its first pool). */
    registers: boolean;
    /** Set aside by the network while the account is registered. It comes back when staking stops. */
    deposit: string;
    /** The deposit coming back (stop). */
    refund: string;
    /** Rewards taken out into the account. */
    withdrawn: string;
    fee: string;
    /** The transaction also says the account abstains from votes (needed before rewards can be taken out). */
    abstains: boolean;
    /** The stake address of another account of the same wallet whose ada pays, when this one is short of it. Null: it pays for itself. */
    feeFrom: string | null;
  };
};

/** An address you gave someone in particular, with the label only you see, and what has come to it. */
export type GivenAddress = {
  id: string;
  label: string;
  address: string;
  oneTime: boolean;
  rewardAddress: string | null;
  /** Its wallet was taken off your profile since. Money sent to it still reaches that wallet; cardafin no longer counts it. */
  fromRemovedWallet: boolean;
  createdAt: number;
  status: "waiting" | "received";
  /** What came to it (everything, added up), and when the first of it came. */
  received: Record<string, string>;
  receivedAt: number | null;
  txHash: string | null;
};

export type AccountChoice = { rewardAddress: string; accountIndex: number | null; walletId: string; walletName: string; walletLabel: string | null; hasKey: boolean; linked: boolean };

/** The account payments to a person's name go into, and the wallet it is in. */
export type ReceivingWallet = { walletId: string; walletName: string; rewardAddress: string; accountIndex: number | null };

/**
 * Where payments by name go after something that may have moved them (a wallet was added).
 * `moved`: they went somewhere else before, and `was` says where.
 */
export type ReceivingAfter = ReceivingWallet & { moved: boolean; was: ReceivingWallet | null };

export type ReceivingView = {
  settings: ReceiveSettings;
  /** Where payments to you go now, and whether they arrive privately (one-time addresses). */
  receiveInto: { rewardAddress: string; accountIndex: number | null; walletName: string; private: boolean; hasKey: boolean } | null;
  /** Whether people who pay your name can see your balance, why, and what to do about it. For you only. */
  receiving: ReceivingPrivacy;
  /** True while payments to your name are paused (`whoCanPay: "nobody"`). */
  paused: boolean;
  /** The account you pay from unless you pick another: the last one used. */
  payFrom: { rewardAddress: string; accountIndex: number | null } | null;
  /** Your accounts, as choices. */
  accounts: AccountChoice[];
  inbox: { rewardAddress: string; accountIndex: number | null; handedOut: number; size: number; linked: boolean } | null;
  canReceive: boolean;
  attemptsToday: number;
};

export type ActivityItem = {
  id: string;
  kind: PaymentRecord["kind"];
  direction: "sent" | "received" | "self";
  status: PaymentRecord["status"];
  /** The other side, as this person may see it. */
  counterpart: string;
  assets: Record<string, string>;
  note: string | null;
  txHash: string | null;
  fee: string | null;
  createdAt: number;
  paidAt: number | null;
};

/**
 * One line of news: a payment received, a payment request (somebody asks you; yours was paid or declined),
 * or a notice about your own setup (payments to your name stopped being private). One line per payment:
 * money that arrived at a one-time address is simply received — it can be spent where it lies, so there
 * is nothing for the person to do and nothing more to say.
 */
export type NotificationItem = {
  id: string;
  kind: "received" | "request" | "request-paid" | "request-declined" | "notice";
  at: number;
  /** "@username", or null when cardafin does not know who. */
  from: string | null;
  assets: Record<string, string>;
  note: string | null;
  txHash: string | null;
  text: string;
  /** A page of the site, relative to it. */
  href: string;
};

const stringify = (a: Assets): Record<string, string> => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()]));

function parseAmounts(input: Record<string, unknown>): Result<Assets> {
  const out: Assets = {};
  for (const [unit, raw] of Object.entries(input)) {
    if (unit !== LOVELACE) {
      const v = validateUnit(unit);
      if (!v.ok) return v;
    }
    if (typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw)) return fail("INVALID_AMOUNT", `${unit}: an amount is a whole number of the smallest unit, as a string`, { field: unit });
    const q = BigInt(raw);
    if (q > 0n) out[unit] = q;
  }
  if (Object.keys(out).length === 0) return fail("INVALID_AMOUNT", "send something: some ada, or a token");
  return ok(out);
}

/**
 * "Not enough ADA", in words that are true of what the person holds. `need`: what the payment asks for; `here`:
 * what the account(s) tried hold; `all`: what all their accounts hold; `could`: what the builder found it could
 * send out of them, where it said.
 *
 * The accounts tried may hold MORE than the payment asks for and still be short: the fee comes on top, ada has to
 * stay beside tokens, and an account that holds about one ada cannot send it by itself. Then "needs ₳55.00 and
 * these accounts have ₳58.47" reads like a mistake (seen on a devnet, with a wallet paid in eight accounts): it
 * says how much of it can go, and why the rest cannot.
 */
export function shortOfAdaWords(v: { need: bigint; here: bigint; all: bigint; several: boolean; could?: bigint }): { message: string; reason: "other-accounts-have-it" | "not-enough" } {
  const have = v.several ? "these accounts have" : "this account has";
  if (v.all > v.here && v.all >= v.need) {
    return { reason: "other-accounts-have-it", message: `This account has ${adaText(v.here)} and this payment needs about ${adaText(v.need)}. All your accounts together have ${adaText(v.all)}: choose another account to pay from, or several.` };
  }
  if (v.here >= v.need) {
    const can = v.could !== undefined && v.could < v.need ? `Only about ${adaText(v.could)} of it can be sent: the rest` : "Not all of it can be sent: some";
    return { reason: "not-enough", message: `Not enough ADA to send this: it needs about ${adaText(v.need)} and the network fee, and ${have} ${adaText(v.here)}. ${can} pays the fee, has to stay beside tokens, or is too little in one account to be sent from it. Send less.` };
  }
  return { reason: "not-enough", message: `Not enough ADA: this payment needs about ${adaText(v.need)} and ${have} ${adaText(v.here)}${v.all > v.here ? ` (all your accounts together: ${adaText(v.all)})` : ""}.` };
}

/** One account's part in a payment that comes out of several. */
export type PaymentPart = { account: number; inputs: Utxo[]; gives: Assets; back: Assets | null; changeAddress: string };

/** Room in the first account's coins for the fee of the whole transaction, which is bigger than its part alone. */
const FEE_ROOM = 300_000n;
/** Ada too little to be an output of its own. */
const CRUMB = 1_000_000n;

/**
 * Split `needed` (what must arrive, the ada its tokens need included) over
 * accounts, in the order given: each gives what it can of what is still
 * missing, from coins chosen as if it paid alone — so it keeps enough ada
 * beside the tokens that stay. The first account that gives also pays the
 * fee. `back` is what returns to an account from its own coins; a crumb of
 * ada too small for an output goes with the payer's change instead.
 *
 * An account that holds a token asked for and too little ada to send it by
 * itself (a token paid to a username lies in a side account with hardly any)
 * gives the token all the same: `lean`. Its coins that hold the token go in
 * whole, the tokens not sent go back to it, and the ada that is short — the
 * fee, what travels with the token, what must lie beside what goes back —
 * comes from the first account that has it, which is then the payer. Lean
 * parts come after the others, so the payer is always first.
 *
 * An account marked `adaOnly` is there to lend ada and nothing else: it
 * gives no token, though its coins may hold some. A coin of its that goes in
 * with tokens in it takes them back with its own change (`back`).
 */
export function partsOf(accounts: readonly { utxos: readonly Utxo[]; changeAddress: string; adaOnly?: boolean }[], needed: Assets, to: string, lean: ReadonlySet<number> = new Set()): Result<PaymentPart[]> {
  const missing: Assets = { ...needed };
  const took = (gives: Assets): void => {
    for (const [unit, q] of Object.entries(gives)) {
      if (missing[unit]! - q > 0n) missing[unit] = missing[unit]! - q;
      else delete missing[unit];
    }
  };
  // The lean accounts first: what they give is known without asking what it costs them.
  const carried: PaymentPart[] = [];
  /** Ada the payer adds so that what goes back to a lean account may lie there. */
  let owed = 0n;
  for (const index of [...lean].sort((a, b) => a - b)) {
    const account = accounts[index]!;
    const has = sumUtxoAssets(account.utxos);
    const gives: Assets = {};
    for (const [unit, q] of Object.entries(nativeAssetsOf(missing))) {
      const some = q < (has[unit] ?? 0n) ? q : (has[unit] ?? 0n);
      if (some > 0n) gives[unit] = some;
    }
    if (Object.keys(gives).length === 0) continue;
    // The coins that hold them, the largest holding first.
    const pool = [...account.utxos];
    const inputs: Utxo[] = [];
    for (const [unit, q] of Object.entries(gives)) {
      while ((sumUtxoAssets(inputs)[unit] ?? 0n) < q) {
        const next = pool.filter((u) => (u.assets[unit] ?? 0n) > 0n).sort((a, b) => ((b.assets[unit] ?? 0n) > (a.assets[unit] ?? 0n) ? 1 : -1))[0]!;
        inputs.push(next);
        pool.splice(pool.indexOf(next), 1);
      }
    }
    const left = Object.fromEntries(Object.entries(addAssets(sumUtxoAssets(inputs), Object.fromEntries(Object.entries(gives).map(([k, v]) => [k, -v])))).filter(([, v]) => v !== 0n));
    const leftTokens = nativeAssetsOf(left);
    const leftAda = left[LOVELACE] ?? 0n;
    let back: Assets | null;
    if (Object.keys(leftTokens).length > 0) {
      // Tokens stay behind: they go back with the ada they came with, or the least they may lie with.
      const least = minAdaFor({ address: account.changeAddress, assets: leftTokens });
      back = { ...leftTokens, [LOVELACE]: leftAda > least ? leftAda : least };
      if (least > leftAda) owed += least - leftAda;
    } else {
      // Nothing stays: the little ada that lay beside the token travels on with it.
      const some = leftAda < (missing[LOVELACE] ?? 0n) ? leftAda : (missing[LOVELACE] ?? 0n);
      if (some > 0n) gives[LOVELACE] = some;
      back = leftAda - some >= CRUMB ? { [LOVELACE]: leftAda - some } : null;
    }
    carried.push({ account: index, inputs, gives: { ...gives }, back, changeAddress: account.changeAddress });
    took(gives);
  }
  const parts: PaymentPart[] = [];
  let starved: number | undefined;
  for (const [index, account] of accounts.entries()) {
    // Lean accounts gave everything and none of them can pay the fee: the first account with ada pays it, and gives nothing else.
    const paysOnly = parts.length === 0 && carried.length > 0 && Object.keys(missing).length === 0;
    if (lean.has(index) || account.utxos.length === 0 || (Object.keys(missing).length === 0 && !paysOnly)) continue;
    const has = sumUtxoAssets(account.utxos);
    const gives: Assets = {};
    for (const [unit, q] of Object.entries(missing)) {
      // An account that only lends ada: a token it happens to hold as well is not what was asked for.
      if (account.adaOnly && unit !== LOVELACE) continue;
      const some = q < (has[unit] ?? 0n) ? q : (has[unit] ?? 0n);
      if (some > 0n) gives[unit] = some;
    }
    const givesTokens = Object.keys(nativeAssetsOf(gives)).length > 0;
    const room = parts.length === 0 ? FEE_ROOM + owed : 0n;
    let gave = false;
    for (let attempt = 0; attempt < 8 && (Object.keys(gives).length > 0 || paysOnly); attempt++) {
      const alone = buildTx({ utxos: account.utxos, outputs: [{ address: to, assets: { ...gives, [LOVELACE]: (gives[LOVELACE] ?? 0n) + room } }], changeAddress: account.changeAddress });
      if (alone.ok) {
        const left = Object.fromEntries(Object.entries(addAssets(sumUtxoAssets(alone.value.inputs), Object.fromEntries(Object.entries(gives).map(([k, v]) => [k, -v])))).filter(([, v]) => v !== 0n));
        const crumb = Object.keys(left).length === 0 || (Object.keys(left).length === 1 && (left[LOVELACE] ?? 0n) < CRUMB && left[LOVELACE] !== undefined);
        parts.push({ account: index, inputs: alone.value.inputs, gives: { ...gives }, back: crumb ? null : left, changeAddress: account.changeAddress });
        took(gives);
        gave = true;
        break;
      }
      // Short of ada once its fee and what must stay beside its tokens are counted: it gives that much less.
      const d = (alone.error.details ?? {}) as { needLovelace?: string; haveLovelace?: string };
      // (A little more than it says: a smaller change output can make the fee a shade different.)
      const short = d.needLovelace === undefined ? 0n : BigInt(d.needLovelace) - BigInt(d.haveLovelace ?? 0) + 20_000n;
      if (alone.error.code !== "INSUFFICIENT_FUNDS" || d.needLovelace === undefined) break;
      if ((gives[LOVELACE] ?? 0n) > short) gives[LOVELACE] = gives[LOVELACE]! - short;
      else if (gives[LOVELACE] !== undefined) delete gives[LOVELACE];
      else break;
    }
    // It holds a token that is asked for and cannot pay its own way: it gives the token, and another account the ada.
    if (!gave && givesTokens && starved === undefined) starved = index;
  }
  if (starved !== undefined && Object.keys(missing).length > 0) {
    const again = partsOf(accounts, needed, to, new Set([...lean, starved]));
    // Refused all the same: with the token given, what is short is what that try says (ada, as a rule), not the token.
    return again;
  }
  const unit = Object.keys(nativeAssetsOf(missing))[0];
  if (unit) return fail("INSUFFICIENT_FUNDS", "not enough of a token to send", { unit });
  if (missing[LOVELACE]) return fail("INSUFFICIENT_FUNDS", "not enough ada for this payment and its fee", { needLovelace: String(lovelaceOf(needed)), haveLovelace: String(lovelaceOf(needed) - missing[LOVELACE]) });
  // With lean parts the payer's coins were chosen for its own part: they must also cover what the lean ones are owed.
  if (carried.length > 0 && parts.length === 0) return fail("INSUFFICIENT_FUNDS", "not enough ada for this payment and its fee", { needLovelace: String(lovelaceOf(needed) + FEE_ROOM), haveLovelace: String(lovelaceOf(needed)) });
  return ok([...parts, ...carried]);
}
/**
 * The one transaction of a payment that comes out of several accounts: every
 * part's coins go in, the payment goes out, each other account's change goes
 * back to it, and what is left goes back to the payer (the first part).
 *
 * When the payer's own leftover is too little to be an output, the builder
 * would hand it to the network as fee (seen on a devnet: 0.49 ada paid where
 * 0.18 was due). It is the person's money, and another account of theirs is
 * getting change anyway: the crumb goes back with that.
 */
export function buildFromParts(parts: readonly PaymentPart[], to: string, assets: Assets): Result<BuiltTx> {
  const [payer, ...others] = parts;
  const returning = others.filter((part) => part.back).map((part) => ({ address: part.changeAddress, assets: part.back! }));
  const utxos = parts.flatMap((part) => part.inputs);
  const build = (back: readonly { address: string; assets: Assets }[]): Result<BuiltTx> => buildTx({ utxos, spendAll: true, outputs: [{ address: to, assets }, ...back], changeAddress: payer!.changeAddress });
  const built = build(returning);
  if (!built.ok || built.value.dust === 0n || returning.length === 0) return built;
  // A bigger amount can take a few more bytes, and so a few more lovelace of fee: leave that much behind if it must.
  for (const kept of [0n, 2_000n]) {
    if (built.value.dust <= kept) break;
    const moved = built.value.dust - kept;
    const last = returning.length - 1;
    const again = build(returning.map((r, i) => (i === last ? { address: r.address, assets: { ...r.assets, [LOVELACE]: (r.assets[LOVELACE] ?? 0n) + moved } } : r)));
    if (again.ok && again.value.dust <= kept) return again;
  }
  return built;
}


/**
 * "Send everything": every coin of these accounts goes in, and all the ada
 * goes to `to` — what is left after the fee, to the lovelace, with nothing
 * rounded off into the fee. `tokens` are the tokens to send along; every
 * other token goes back to the account it came from, with the least ada the
 * network lets it travel with. Returns what `to` gets (`sends`) and the
 * parts in the shape `partsOf` gives them: the first account takes its
 * tokens back as the change, the others as outputs of their own.
 */
export function sweepParts(accounts: readonly { utxos: readonly Utxo[]; changeAddress: string }[], tokens: Assets, to: string): Result<{ sends: Assets; parts: PaymentPart[] }> {
  const rows = accounts.map((a, index) => ({ index, utxos: a.utxos, changeAddress: a.changeAddress })).filter((a) => a.utxos.length > 0);
  if (rows.length === 0) return fail("INSUFFICIENT_FUNDS", "there is nothing in these accounts to send", { reason: "nothing-left" });
  const missing: Assets = { ...nativeAssetsOf(tokens) };
  const backs = rows.map((a) => {
    const back: Assets = {};
    for (const [unit, q] of Object.entries(nativeAssetsOf(sumUtxoAssets(a.utxos)))) {
      const want = missing[unit] ?? 0n;
      const give = want < q ? want : q;
      if (want - give > 0n) missing[unit] = want - give;
      else delete missing[unit];
      if (q - give > 0n) back[unit] = q - give;
    }
    return back;
  });
  const unit = Object.keys(missing)[0];
  if (unit) return fail("INSUFFICIENT_FUNDS", "not enough of a token to send", { unit });
  const returning = rows.map((a, i) => ({ account: a, back: backs[i]! })).filter((r) => Object.keys(r.back).length > 0);
  const swept = buildTx({ utxos: rows.flatMap((a) => a.utxos), spendAll: true, outputs: returning.map((r) => ({ address: r.account.changeAddress, assets: r.back })), changeAddress: to });
  if (!swept.ok) return swept;
  const sends = swept.value.change.length === 1 ? swept.value.change[0]!.assets : undefined;
  if (!sends) return fail("INSUFFICIENT_FUNDS", "after the network fee there is nothing left to send", { reason: "nothing-left" });
  // What goes back, with the ada the builder put beside it.
  const backOf = new Map(returning.map((r, n) => [r.account.index, swept.value.outputs[n]!.assets]));
  return ok({ sends, parts: rows.map((a) => ({ account: a.index, inputs: [...a.utxos], gives: {}, back: backOf.get(a.index) ?? null, changeAddress: a.changeAddress })) });
}

/** Where a payment to a person lands: a one-time address of their inbox account, or an address of the account itself. */
type Destination = { kind: "one-time"; target: StakeAccountRecord; inbox: StakeAccountRecord } | { kind: "account"; target: StakeAccountRecord; address: string };

export class PaymentsService {
  readonly #d: PaymentsDeps;
  readonly #limits: RateLimiter;

  constructor(deps: PaymentsDeps) {
    this.#d = deps;
    this.#limits = deps.limits ?? new MemoryRateLimiter();
  }

  #now(): number {
    return this.#d.clock.now();
  }

  // --- finding people ---------------------------------------------------------------------------

  /**
   * What the payer typed, understood: an address (checked), an email (never
   * looked up here — that would tell anyone who is a member), or people.
   *
   *   known   people the payer already deals with (in their People, paid by
   *           them or paying them): matched on any part of the username, the
   *           name they show, or the payer's own name and note for them, in
   *           any case, spaces and all ("Ben Okafor").
   *   others  anybody else: only by how their username begins, from three
   *           letters, five at most — the hidden and the blocked passed over
   *           before the five are counted, never after. The whole username,
   *           typed exactly, always finds its owner if they can be found.
   *
   * Each says whether this payer can pay them now, and if not why. The payer
   * is never offered themselves; their own name gets "that is you".
   */
  async search(session: Session, q: string): Promise<Result<PayeeSearch>> {
    const text = q.trim();
    const none = (kind: PayeeSearch["kind"]): PayeeSearch => ({ kind, known: [], others: [], people: [], you: null, limited: null });
    if (/^(addr|addr_test)1/.test(text)) {
      const v = validateAddress(text, this.#d.network);
      return ok({ ...none("address"), address: v.ok ? { valid: true } : { valid: false, reason: v.error.message } });
    }
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text)) return ok(none("email"));
    const typed = text.replace(/^@/, "").toLowerCase().replace(/\s+/g, " ").trim();
    if (!this.#d.people || typed === "") return ok(none(typed ? "username" : "none"));
    const me = session.accountId;
    const mine = await this.#d.people.get(me);
    const you = mine && typed === mine.username ? { username: mine.username, message: "That is you. To move money between your own accounts, use Move." } : null;
    const isName = /^[a-z0-9_]{1,30}$/.test(typed);

    // People the payer knows.
    const known: (Payee & { accountId: string; rank: number })[] = [];
    if (typed.length >= 2) {
      const ids = new Map<string, { name: string | null; note: string | null; last: number }>();
      for (const c of (await this.#d.book?.contacts(me)) ?? []) if (c.status === "saved") ids.set(c.contactId, { name: c.name, note: c.note, last: c.createdAt });
      for (const p of await this.#d.payments.forOwner(me, 2000)) {
        if (p.kind !== "payment" || p.status !== "paid" || p.recipientId === null) continue;
        const other = p.payerId === me ? p.recipientId : p.payerId;
        if (other === me) continue;
        const seen = ids.get(other);
        ids.set(other, { name: seen?.name ?? null, note: seen?.note ?? null, last: Math.max(seen?.last ?? 0, p.paidAt ?? p.createdAt) });
      }
      for (const [accountId, mineOf] of ids) {
        // Somebody the payer blocked is not offered again.
        if (await this.#d.payments.isBlocked(me, accountId)) continue;
        const person = await this.#d.people.get(accountId);
        if (!person) continue;
        const fields = [person.username, person.displayName, mineOf.name, mineOf.note].filter((f): f is string => typeof f === "string").map((f) => f.toLowerCase().replace(/\s+/g, " "));
        if (!fields.some((f) => f.includes(typed))) continue;
        const rank = person.username === typed ? 0 : person.username.startsWith(typed) ? 1 : 2;
        known.push({ accountId, rank, username: person.username, displayName: person.displayName, name: mineOf.name, ...(await this.#payable(me, person)) });
        // (sorted below: an exact name first, then names that begin so, then whoever was paid last)
        (known.at(-1) as { last?: number }).last = mineOf.last;
      }
      known.sort((a, b) => a.rank - b.rank || ((b as { last?: number }).last ?? 0) - ((a as { last?: number }).last ?? 0) || a.username.localeCompare(b.username));
      known.splice(SEARCH_KNOWN_MAX);
    }
    const knownIds = new Set(known.map((k) => k.accountId));

    // Anybody else: the start of a username, or the whole of one.
    const others: Payee[] = [];
    let limited: string | null = null;
    if (isName && !you) {
      const now = this.#now();
      const allowed =
        (await this.#limits.take(`accounts:search:others:minute:${me}`, SEARCH_OTHERS_PER_MINUTE, 60_000, now)) &&
        (await this.#limits.take(`accounts:search:others:hour:${me}`, SEARCH_OTHERS_PER_HOUR, 60 * 60_000, now));
      if (!allowed) {
        // Typing the name of somebody they know still works; only the look among strangers is refused.
        if (known.length === 0) return fail("RATE_LIMITED", SEARCH_LIMITED_MESSAGE, { reason: "search-rate" });
        limited = SEARCH_LIMITED_MESSAGE;
      } else {
        const offered = new Set<string>();
        const offer = async (person: Person): Promise<void> => {
          if (person.accountId === me || knownIds.has(person.accountId) || offered.has(person.accountId)) return;
          // Never the hidden, never anyone the payer blocked or who blocked the payer: passed over, and not counted.
          if (!(await visibleTo({ payments: this.#d.payments, book: this.#d.book }, me, person.accountId))) return;
          if ((await this.#d.payments.isBlocked(me, person.accountId)) || (await this.#d.payments.isBlocked(person.accountId, me))) return;
          offered.add(person.accountId);
          others.push({ username: person.username, displayName: person.displayName, name: null, ...(await this.#payable(me, person)) });
        };
        const exact = await this.#d.people.byUsername(typed);
        if (exact) await offer(exact);
        if (typed.length >= SEARCH_OTHERS_MIN_LETTERS) {
          for (let offset = 0; offset < SEARCH_SCAN_MAX && others.length < SEARCH_OTHERS_MAX; offset += 20) {
            const page = await this.#d.people.searchUsernames(typed, 20, offset);
            for (const person of page) {
              if (others.length >= SEARCH_OTHERS_MAX) break;
              await offer(person);
            }
            if (page.length < 20) break;
          }
        }
      }
    }
    const strip = ({ username, displayName, name, canPay, why }: Payee): Payee => ({ username, displayName, name, canPay, why });
    const knownOut = known.map(strip);
    return ok({ kind: "username", known: knownOut, others, people: [...knownOut, ...others], you, limited });
  }

  /** Can this payer pay this person now? The checks `quote` makes, without starting anything. */
  async #payable(payer: string, person: Person): Promise<{ canPay: boolean; why: string | null }> {
    const label = `@${person.username}`;
    const settings = await this.#d.payments.settings(person.accountId);
    if (settings.whoCanPay === "nobody" || (await this.#d.payments.isBlocked(person.accountId, payer))) return { canPay: false, why: notTaking(label) };
    if (settings.whoCanPay === "paid-before" && !(await this.#d.payments.hasPaid(person.accountId, payer))) return { canPay: false, why: `${label} only takes payments from people they have paid` };
    const cannot = await this.#cannotReceive(person.accountId, label);
    return cannot ? { canPay: false, why: cannot } : { canPay: true, why: null };
  }

  /**
   * Why a person cannot be paid by name right now, or null if they can. Cheap: no address is worked out.
   * A person with a wallet cardafin knows no address of yet is told apart from one with no wallet at all:
   * "they have not added a wallet" would be untrue of the first.
   */
  async #cannotReceive(ownerId: string, label: string): Promise<string | null> {
    const target = await this.#receiveInto(ownerId);
    if (!target) return `${label} cannot be paid yet: they have not added a wallet`;
    if (target.accountKeyHex) return null;
    const settings = await this.#d.payments.settings(ownerId);
    // The wallet shared a receiving account and nothing else (the Web Wallet's "private payments to your @name"):
    // payments land at that account's one-time addresses, whatever is known of the account that signs in.
    if (settings.mode === "inbox" && (await this.#inboxFor(ownerId, target, settings))) return null;
    if (settings.receiveAddress && this.#d.accounts.belongsTo(target.rewardAddress, settings.receiveAddress)) return null;
    if ((await this.#d.chain.accounts.getAccountAddresses(target.rewardAddress)).length > 0) return null;
    return `${label} cannot be paid yet: their wallet has not given cardafin an address. They can fix it by opening Receive.`;
  }

  // --- receiving ----------------------------------------------------------------------------------
  //
  // Nothing to set up. Payments to a person go to the account they chose
  // last ("receive into"), or their main account. If that wallet shared a
  // spare, unused account, the payment arrives privately — a one-time
  // enterprise address in that spare (the inbox). If not, it arrives at the
  // account's next address, or, for an account cardafin has no key for, at
  // an address its wallet gave or one it already uses. It never fails for
  // want of configuration.

  async #records(ownerId: string): Promise<StakeAccountRecord[]> {
    // By account number, and among wallets the one added first: adding a wallet must not change where a person is paid.
    return (await this.#d.accounts.records(ownerId)).sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9) || a.createdAt - b.createdAt);
  }

  /** The same, of the accounts that are the person's own: the only ones they are paid into. A watched account may be somebody else's. */
  async #yours(ownerId: string, without: ReadonlySet<string> = new Set()): Promise<StakeAccountRecord[]> {
    return (await this.#d.accounts.yoursRecords(ownerId)).filter((r) => !without.has(r.rewardAddress)).sort((a, b) => (a.accountIndex ?? 1e9) - (b.accountIndex ?? 1e9) || a.createdAt - b.createdAt);
  }

  /** The first that signs you in, else the first with a key, else the first. */
  async #mainOf(ownerId: string, records: readonly StakeAccountRecord[], exclude: ReadonlySet<string>): Promise<StakeAccountRecord | undefined> {
    const active = records.filter((r) => r.status === "active" && !exclude.has(r.rewardAddress));
    for (const r of active) if (await this.#d.accounts.isLinked(ownerId, r.rewardAddress)) return r;
    return active.find((r) => r.accountKeyHex) ?? active[0];
  }

  /** The account paid from when none is chosen: the first that signs you in, else the first with a key, else the first. */
  async #mainAccount(ownerId: string, exclude: ReadonlySet<string> = new Set()): Promise<StakeAccountRecord | undefined> {
    return this.#mainOf(ownerId, await this.#records(ownerId), exclude);
  }

  /**
   * Where payments to this person go: their choice, else their main account (never the inbox itself).
   * `without`: as if these accounts were not on the profile (what "stop payments to this wallet" would leave).
   */
  async #receiveInto(ownerId: string, without: ReadonlySet<string> = new Set()): Promise<StakeAccountRecord | undefined> {
    const settings = await this.#d.payments.settings(ownerId);
    const records = await this.#yours(ownerId, without);
    const chosen = records.find((r) => r.rewardAddress === settings.receiveRewardAddress && r.status === "active");
    return chosen ?? (await this.#mainOf(ownerId, records, new Set(settings.inboxRewardAddress ? [settings.inboxRewardAddress] : [])));
  }

  /** The account payments to this person's name go into now, and its wallet. Null while they have no wallet. Changes nothing. */
  async receivingWallet(session: Session): Promise<ReceivingWallet | null> {
    const target = await this.#receiveInto(session.accountId);
    if (!target) return null;
    const group = (await this.#d.accounts.groupsOf(session.accountId)).find((g) => g.id === target.groupId);
    return { walletId: target.groupId, walletName: group?.name ?? "Wallet", rewardAddress: target.rewardAddress, accountIndex: target.accountIndex };
  }

  /**
   * Do `work` (add a wallet), and say where payments by name go afterwards and whether that moved.
   * With no choice made on Receive, the account with the lowest number that signs in is paid, so a
   * second wallet that shares its keys takes over from a first one that shared none. Nobody is to
   * find that out from a payment landing somewhere else: the answer says it.
   */
  async tellingReceiving<T>(session: Session, work: () => Promise<T>): Promise<{ result: T; receiving: ReceivingAfter | null }> {
    const was = await this.receivingWallet(session);
    const result = await work();
    const now = await this.receivingWallet(session);
    if (!now) return { result, receiving: null };
    const moved = was !== null && was.rewardAddress !== now.rewardAddress;
    return { result, receiving: { ...now, moved, was: moved ? was : null } };
  }

  /**
   * The private inbox for payments into `target`: a spare account of the
   * same wallet — with a key, never used, not one that signs in — with
   * slots left. The current one while it lasts, then the next spare.
   */
  async #inboxFor(ownerId: string, target: StakeAccountRecord, settings: ReceiveSettings): Promise<StakeAccountRecord | undefined> {
    const records = await this.#records(ownerId);
    const sameWallet = records.filter((r) => r.groupId === target.groupId && r.rewardAddress !== target.rewardAddress && r.accountKeyHex);
    const current = sameWallet.find((r) => r.rewardAddress === settings.inboxRewardAddress);
    if (current && (await this.#d.payments.allocated(current.rewardAddress)).length < INBOX_SIZE) return current;
    for (const r of sameWallet) {
      if ((await this.#d.payments.allocated(r.rewardAddress)).length > 0) continue;
      if (await this.#d.accounts.isLinked(ownerId, r.rewardAddress)) continue;
      if (await this.#d.accounts.isUnused(r.rewardAddress, r)) return r;
    }
    return undefined;
  }

  /**
   * Where a payment to this person would land now. Nothing is handed out here.
   *
   * `payer`: who it is for. An account's own address that another payer holds right now — in a payment
   * waiting for a signature, or handed to their wallet a moment ago — is passed over, so two people
   * paying at once never get the same address; and a payer who starts again gets the one they were
   * shown before, while nothing has come to it.
   */
  async #destination(ownerId: string, opts: { payer?: string; without?: ReadonlySet<string> } = {}): Promise<Destination | undefined> {
    const settings = await this.#d.payments.settings(ownerId);
    const target = await this.#receiveInto(ownerId, opts.without);
    if (!target) return undefined;
    if (settings.mode === "inbox") {
      const inbox = await this.#inboxFor(ownerId, target, settings);
      if (inbox) return { kind: "one-time", target, inbox };
    }
    if (target.accountKeyHex) {
      // The account's next address, passing over any that was given to someone in particular, or that somebody else holds.
      const taken = new Set((await this.#shared(ownerId)).filter((p) => p.note !== null).map((p) => p.toAddress!));
      const payer = opts.payer ?? ownerId;
      for (const held of await this.#d.payments.addressesHeldFor(ownerId, payer, this.#now() - OPEN_FOR_MS)) taken.add(held);
      if (payer !== ownerId) {
        const before = await this.#d.payments.lastUnpaidAddress(payer, ownerId);
        if (before && !taken.has(before) && this.#d.accounts.belongsTo(target.rewardAddress, before) && !(await this.#d.chain.accounts.isUsed(before))) {
          return { kind: "account", target, address: before };
        }
      }
      const own = await this.#d.accounts.freshReceiveAddress(ownerId, target.rewardAddress, taken);
      if (own) return { kind: "account", target, address: own.address };
    }
    if (settings.receiveAddress && this.#d.accounts.belongsTo(target.rewardAddress, settings.receiveAddress)) {
      return { kind: "account", target, address: settings.receiveAddress };
    }
    const [known] = await this.#d.chain.accounts.getAccountAddresses(target.rewardAddress);
    return known ? { kind: "account", target, address: known } : undefined;
  }

  async #canReceive(ownerId: string): Promise<boolean> {
    return (await this.#destination(ownerId)) !== undefined;
  }

  /**
   * Whether payments by name reach the person privately, in words for that person. Private means a
   * one-time address for every payment: no stake key in it, nothing else of theirs to be seen from it.
   */
  #privacy(dest: Destination | undefined, settings: ReceiveSettings, hasWallet: boolean): ReceivingPrivacy {
    const fix = "Connect the Cardafin Web Wallet and allow private receiving to hide it.";
    if (!dest) {
      return hasWallet
        ? { private: false, why: "cardafin does not know an address of your wallet yet, so nobody can pay your name.", fix: "Open Receive and connect your wallet." }
        : { private: false, why: "You have no wallet on your profile, so nobody can pay your name.", fix: "Add a wallet." };
    }
    if (dest.kind === "one-time") return { private: true, why: "Every payment to your name goes to a new address. People who pay you cannot see your other payments or your balance.", fix: null };
    if (settings.mode !== "inbox") return { private: false, why: "People who pay you can see this wallet's balance. You turned private receiving off.", fix: "Turn private receiving on in Receive." };
    if (dest.target.accountKeyHex) return { private: false, why: "People who pay you can see this wallet's balance. The wallet has no spare account for private payments.", fix };
    return { private: false, why: "People who pay you get the same address every time and can see this wallet's balance.", fix };
  }

  /**
   * Note whether payments by name are private now, and tell the person once when they stop being so
   * (a wallet was removed, the spare account ran out, another wallet was chosen to receive into).
   */
  async #watchPrivacy(ownerId: string, receiving: ReceivingPrivacy): Promise<void> {
    const { was, changed } = await this.#d.payments.markPrivate(ownerId, receiving.private, this.#now());
    if (changed && was === true && !receiving.private) {
      await this.#d.payments.addNotice({ ownerId, kind: "privacy", text: `Payments to your name are no longer private. ${receiving.why}`, href: "/receive", now: this.#now() });
    }
  }

  /** Take the next one-time slot in an inbox (and make that inbox the current one). */
  async #takeSlot(ownerId: string, inbox: StakeAccountRecord, record: Omit<PaymentRecord, "inboxIndex">): Promise<{ record: PaymentRecord; address: string }> {
    const settings = await this.#d.payments.settings(ownerId);
    if (settings.inboxRewardAddress !== inbox.rewardAddress) {
      await this.#d.payments.saveSettings({ ...settings, inboxRewardAddress: inbox.rewardAddress }, this.#now());
      await this.#d.accounts.markActive(ownerId, inbox.rewardAddress);
    }
    const stored = await this.#d.payments.insert({ ...record, inboxRewardAddress: inbox.rewardAddress });
    return { record: stored, address: this.#d.accounts.inboxAddress(inbox, stored.inboxIndex!) };
  }

  /** Your accounts, as choices: which to pay with, which to receive into. */
  async #choices(ownerId: string, inbox: string | null): Promise<AccountChoice[]> {
    const wallets = new Map((await this.#d.accounts.groupsOf(ownerId)).map((g) => [g.id, g]));
    const out = [];
    for (const r of await this.#records(ownerId)) {
      if (r.status !== "active" || r.rewardAddress === inbox) continue;
      const g = wallets.get(r.groupId);
      out.push({ rewardAddress: r.rewardAddress, accountIndex: r.accountIndex, walletId: r.groupId, walletName: g?.name ?? "Wallet", walletLabel: r.sourceWallet, hasKey: r.accountKeyHex !== null, linked: await this.#d.accounts.isLinked(ownerId, r.rewardAddress) });
    }
    return out;
  }

  async settings(session: Session): Promise<ReceivingView> {
    const owner = session.accountId;
    const settings = await this.#d.payments.settings(owner);
    const dest = await this.#destination(owner);
    const target = dest?.target ?? (await this.#receiveInto(owner));
    const accounts = await this.#choices(owner, settings.inboxRewardAddress);
    const records = await this.#records(owner);
    const inboxRecord = dest?.kind === "one-time" ? dest.inbox : records.find((r) => r.rewardAddress === settings.inboxRewardAddress);
    const payFromRecord = records.find((r) => r.rewardAddress === settings.payFromRewardAddress && r.status === "active") ?? (await this.#mainAccount(owner, new Set(settings.inboxRewardAddress ? [settings.inboxRewardAddress] : [])));
    const targetChoice = accounts.find((a) => a.rewardAddress === target?.rewardAddress);
    const receiving = this.#privacy(dest, settings, records.length > 0);
    await this.#watchPrivacy(owner, receiving);
    return {
      settings,
      receiving,
      paused: settings.whoCanPay === "nobody",
      receiveInto: target && targetChoice ? { rewardAddress: target.rewardAddress, accountIndex: target.accountIndex, walletName: targetChoice.walletName, private: dest?.kind === "one-time", hasKey: target.accountKeyHex !== null } : null,
      payFrom: payFromRecord ? { rewardAddress: payFromRecord.rewardAddress, accountIndex: payFromRecord.accountIndex } : null,
      accounts,
      inbox: inboxRecord
        ? { rewardAddress: inboxRecord.rewardAddress, accountIndex: inboxRecord.accountIndex, handedOut: (await this.#d.payments.allocated(inboxRecord.rewardAddress)).length, size: INBOX_SIZE, linked: await this.#d.accounts.isLinked(owner, inboxRecord.rewardAddress) }
        : null,
      canReceive: dest !== undefined,
      attemptsToday: await this.#d.payments.abandonedTo(owner, this.#now() - 24 * 3600 * 1000),
    };
  }

  async saveSettings(session: Session, patch: Partial<Omit<ReceiveSettings, "ownerId">>): Promise<Result<ReceiveSettings>> {
    const owner = session.accountId;
    const current = await this.#d.payments.settings(owner);
    const records = await this.#records(owner);
    const mine = (reward: string | null | undefined) => records.find((x) => x.rewardAddress === reward);
    if (patch.inboxRewardAddress !== undefined && patch.inboxRewardAddress !== null && patch.inboxRewardAddress !== current.inboxRewardAddress) {
      const r = mine(patch.inboxRewardAddress);
      if (!r?.accountKeyHex) return fail("INVALID_REQUEST", "an inbox must be an account of yours whose key cardafin has", { field: "inboxRewardAddress" });
      if (!(await this.#d.accounts.isUnused(r.rewardAddress, r)) && (await this.#d.payments.allocated(r.rewardAddress)).length === 0) {
        return fail("INVALID_REQUEST", "an inbox must be an account used for nothing else: this one has been used", { field: "inboxRewardAddress", reason: "used" });
      }
    }
    for (const k of ["payFromRewardAddress", "receiveRewardAddress"] as const) {
      if (patch[k] && !mine(patch[k])) return fail("INVALID_REQUEST", "that account is not on your profile", { field: k });
    }
    const next: ReceiveSettings = { ...current, ...patch, ownerId: owner };
    if (patch.receiveAddress) {
      const into = next.receiveRewardAddress ?? (await this.#receiveInto(owner))?.rewardAddress;
      if (!into || !this.#d.accounts.belongsTo(into, patch.receiveAddress)) {
        return fail("INVALID_REQUEST", "your wallet gave an address of a different account: switch it to the account you want to receive into, then try again", { field: "receiveAddress", reason: "other-account" });
      }
    }
    if (next.mode !== "inbox" && next.mode !== "open") return fail("INVALID_REQUEST", "mode is inbox or open", { field: "mode" });
    if (next.whoCanPay !== "anyone" && next.whoCanPay !== "paid-before" && next.whoCanPay !== "nobody") return fail("INVALID_REQUEST", "whoCanPay is anyone, paid-before or nobody", { field: "whoCanPay" });
    const saved = await this.#d.payments.saveSettings(next, this.#now());
    if (saved.inboxRewardAddress && patch.inboxRewardAddress) await this.#d.accounts.markActive(owner, saved.inboxRewardAddress);
    return ok(saved);
  }

  /**
   * An address to give someone, for money into `rewardAddress` (remembered
   * as your choice), or into your usual account: a one-time address when
   * that wallet has a spare account, else the account's own next address.
   * For an account cardafin has no key for and has never seen used, the
   * page asks the wallet for one (reason "need-wallet-address").
   */
  async receiveAddress(
    session: Session,
    input: { rewardAddress?: string; walletAddress?: string; label?: string; reuse?: boolean } = {},
  ): Promise<Result<{ address: string; oneTime: boolean; rewardAddress: string; accountIndex: number | null; index: number | null; id: string | null; label: string | null }>> {
    const owner = session.accountId;
    const label = input.label?.trim().replace(/\s+/g, " ").slice(0, 80) || null;
    if (input.label !== undefined && !label) return fail("INVALID_REQUEST", "give the address a label, so you know who paid", { field: "label" });
    if (input.rewardAddress || input.walletAddress) {
      const saved = await this.saveSettings(session, {
        ...(input.rewardAddress ? { receiveRewardAddress: input.rewardAddress } : {}),
        ...(input.walletAddress ? { receiveAddress: input.walletAddress } : {}),
      });
      if (!saved.ok) return saved;
    }
    const dest = await this.#destination(owner);
    if (!dest) {
      const target = await this.#receiveInto(owner);
      if (!target) return fail("INVALID_REQUEST", "add a wallet to receive into", { reason: "no-wallet" });
      return fail("INVALID_REQUEST", "cardafin does not know an address of this account yet: your wallet can give one", { reason: "need-wallet-address", rewardAddress: target.rewardAddress });
    }
    const shared = { ...this.#blank(owner), kind: "receive" as const, payFrom: dest.target.rewardAddress, recipientId: owner, recipientVia: "self" as const, recipientLabel: "shared by you", note: label, status: "shared" as const };
    if (dest.kind === "account") {
      if (!label) return ok({ address: dest.address, oneTime: false, rewardAddress: dest.target.rewardAddress, accountIndex: dest.target.accountIndex, index: null, id: null, label: null });
      // An address for someone in particular, without a spare account: a receive address of the
      // account that nobody else was given — not the one everybody gets — so who pays to it is known.
      const own = await this.#d.accounts.freshReceiveAddress(owner, dest.target.rewardAddress, new Set([dest.address, ...(await this.#shared(owner)).map((p) => p.toAddress!)]));
      if (!own) return fail("INVALID_REQUEST", "this wallet did not share its key with cardafin, so it has one address here: connect the wallet again to give out more", { reason: "need-account-key" });
      const record = await this.#d.payments.insert({ ...shared, toAddress: own.address });
      return ok({ address: own.address, oneTime: false, rewardAddress: dest.target.rewardAddress, accountIndex: dest.target.accountIndex, index: own.index, id: record.id, label });
    }
    if (input.reuse && !label) {
      // The address the Receive page shows: the same one until something comes to it, not a new slot on every visit.
      for (const p of await this.#shared(owner)) {
        if (p.note !== null || p.inboxRewardAddress !== dest.inbox.rewardAddress || p.payFrom !== dest.target.rewardAddress) continue;
        if (await this.#d.chain.accounts.isUsed(p.toAddress!)) continue;
        return ok({ address: p.toAddress!, oneTime: true, rewardAddress: dest.target.rewardAddress, accountIndex: dest.inbox.accountIndex, index: p.inboxIndex, id: p.id, label: null });
      }
    }
    const taken = await this.#takeSlot(owner, dest.inbox, shared);
    await this.#d.payments.update(taken.record.id, { toAddress: taken.address });
    return ok({ address: taken.address, oneTime: true, rewardAddress: dest.target.rewardAddress, accountIndex: dest.inbox.accountIndex, index: taken.record.inboxIndex, id: taken.record.id, label });
  }

  /** Addresses you took to share yourself, newest first. */
  async #shared(ownerId: string): Promise<PaymentRecord[]> {
    return (await this.#d.payments.forOwner(ownerId, 500)).filter((p) => p.kind === "receive" && p.status === "shared" && p.recipientId === ownerId && p.toAddress !== null);
  }

  /**
   * The addresses you gave to someone in particular (the ones with a label),
   * newest first: still waiting, or what came. With an explorer to read, the
   * amount and the day are the chain's; without one, what sits there now.
   */
  async givenAddresses(session: Session): Promise<{ addresses: GivenAddress[] }> {
    const labelled = (await this.#shared(session.accountId)).filter((p) => p.note !== null);
    const removed = new Set((await this.#d.accounts.removedWallets(session.accountId)).flatMap((w) => w.accounts.map((a) => a.rewardAddress)));
    const held = labelled.length ? await this.#d.chain.accounts.getUtxosBatch([...new Set(labelled.map((p) => p.toAddress!))]) : new Map<string, { assets: Assets }[]>();
    const out: GivenAddress[] = [];
    for (const p of labelled) {
      const address = p.toAddress!;
      let received: Assets = {};
      let receivedAt: number | null = null;
      let txHash: string | null = null;
      const seen = this.#d.chain.explorer ? await this.#d.chain.explorer.addressDetail(address, 50) : null;
      if (seen) {
        for (const t of seen.txs) {
          // Only what came in: moving it on later does not undo having been paid.
          if (!Object.values(t.net).some((q) => q > 0n)) continue;
          for (const [unit, q] of Object.entries(t.net)) if (q > 0n) received[unit] = (received[unit] ?? 0n) + q;
          if (receivedAt === null || t.at < receivedAt) { receivedAt = t.at; txHash = t.hash; }
        }
      } else {
        received = (held.get(address) ?? []).reduce<Assets>((acc, u) => {
          for (const [k, v] of Object.entries(u.assets)) acc[k] = (acc[k] ?? 0n) + v;
          return acc;
        }, {});
      }
      const got = Object.keys(received).length > 0 || (!seen && (await this.#d.chain.accounts.isUsed(address)));
      out.push({ id: p.id, label: p.note!, address, oneTime: p.inboxRewardAddress !== null, rewardAddress: p.payFrom, fromRemovedWallet: removed.has(p.payFrom ?? "") || removed.has(p.inboxRewardAddress ?? ""), createdAt: p.createdAt, status: got ? "received" : "waiting", received: stringify(received), receivedAt, txHash });
    }
    return { addresses: out };
  }

  /** The coins an account can spend, for choosing them by hand. */
  async coins(session: Session, rewardAddress: string, changeAddress?: string): Promise<Result<{ coins: { ref: string; address: string; lovelace: string; assets: Record<string, string> }[] }>> {
    const spend = await this.#d.accounts.spendable(session.accountId, rewardAddress, changeAddress ? { changeAddress } : {});
    if (!spend.ok) return spend;
    return ok({
      coins: spend.value.utxos
        .map((u) => ({ ref: `${u.txHash}#${u.outputIndex}`, address: u.address, lovelace: (u.assets[LOVELACE] ?? 0n).toString(), assets: stringify(nativeAssetsOf(u.assets)) }))
        .sort((a, b) => (BigInt(b.lovelace) > BigInt(a.lovelace) ? 1 : -1)),
    });
  }

  #blank(payerId: string): Omit<PaymentRecord, "inboxIndex"> {
    return {
      id: this.#d.payments.newId(),
      kind: "payment",
      payerId,
      payFrom: null,
      recipientId: null,
      recipientVia: "address",
      recipientLabel: "",
      recipientEmail: null,
      toAddress: null,
      inboxRewardAddress: null,
      assets: {},
      note: null,
      status: "open",
      bodyHex: null,
      fee: null,
      txHash: null,
      createdAt: this.#now(),
      expiresAt: null,
      paidAt: null,
    };
  }

  // --- paying -------------------------------------------------------------------------------------

  async #emailOf(accountId: string): Promise<string | undefined> {
    const account = await this.#d.links.get(accountId);
    const ref = account?.credentials.find((c) => c.ref.kind === "email")?.ref;
    return ref?.kind === "email" ? ref.email : undefined;
  }

  async #personByEmail(email: string): Promise<Person | undefined> {
    const account = await this.#d.links.findByCredential({ kind: "email", email: email.toLowerCase() });
    if (!account || !this.#d.people) return undefined;
    return this.#d.people.get(account.accountId);
  }

  /**
   * The person behind an email, if this payer already knows whose it is: they invited that very
   * address, the person accepted (which is when the payer was shown who they are), they are still
   * in the payer's address book, the address is still theirs, and they still let themselves be
   * found by email. Anything else is undefined — and for an address the payer never invited,
   * no profile is looked up at all.
   */
  async #knownByEmail(payer: string, email: string): Promise<Person | undefined> {
    const joined = await this.#d.book?.joinedInvitation(payer, email);
    if (!joined?.joinedId || !this.#d.book) return undefined;
    const holder = await this.#d.links.findByCredential({ kind: "email", email });
    if (!holder || holder.accountId !== joined.joinedId) return undefined;
    if ((await this.#d.book.contact(payer, holder.accountId))?.status !== "saved") return undefined;
    if (!(await this.#d.payments.settings(holder.accountId)).findByEmail) return undefined;
    return this.#d.people?.get(holder.accountId);
  }

  /** Is the person paid someone who knows the payer: they paid them before, or keep them in their address book? */
  async #knows(recipientId: string, payer: string): Promise<boolean> {
    if (await this.#d.payments.hasPaid(recipientId, payer)) return true;
    return (await this.#d.book?.contact(recipientId, payer))?.status === "saved";
  }

  /** Too many unfinished payments to this person from strangers? Never counts the payer's own, and never stops someone they know. */
  async #queueFull(recipientId: string, payer: string): Promise<boolean> {
    const open = (await this.#d.payments.countOpenToRecipientFromOthers(recipientId, payer)) + (await this.#d.payments.countGivenToFromOthers(recipientId, payer, this.#now() - OPEN_FOR_MS));
    return open >= MAX_OPEN_PER_RECIPIENT && !(await this.#knows(recipientId, payer));
  }

  // --- stopping payments to a wallet, and pausing --------------------------------------------------
  //
  // The owner's promise, kept exactly: if a wallet is lost, all cardafin can do is stop sending
  // payments to it — and it says so. Money already in the wallet is not lost and not cardafin's to
  // move: whoever holds the wallet's recovery phrase can reach it, and nobody else can. Before the
  // person confirms they are shown where payments to their name will go instead, whether that is
  // private, and what still hangs on the wallet (addresses given to someone, open contracts): those
  // stay visible afterwards, marked as from a wallet they removed. Adding the wallet again undoes it.
  // With one wallet, which must stay, they pause payments to their name instead.

  async #landing(ownerId: string, dest: Destination | undefined, settings: ReceiveSettings, hasWallet: boolean): Promise<Landing | null> {
    if (!dest) return null;
    const group = (await this.#d.accounts.groupsOf(ownerId)).find((g) => g.id === dest.target.groupId);
    return { walletId: dest.target.groupId, walletName: group?.name ?? "Wallet", accountIndex: dest.target.accountIndex, rewardAddress: dest.target.rewardAddress, receiving: this.#privacy(dest, settings, hasWallet) };
  }

  /** What stopping payments to this wallet will do. Changes nothing. */
  async stopPreview(session: Session, walletId: string): Promise<Result<StopPreview>> {
    const owner = session.accountId;
    const found = await this.#d.accounts.walletRecords(owner, walletId);
    if (!found) return fail("INVALID_REQUEST", "no such wallet on this profile", { field: "id" });
    const settings = await this.#d.payments.settings(owner);
    const own = new Set(found.accounts.map((a) => a.rewardAddress));
    const yours = await this.#yours(owner);
    const signsIn = found.linked.length > 0;
    const only = signsIn && found.linked.length >= (await this.#d.accounts.linkedCount(owner));
    const now = await this.#landing(owner, await this.#destination(owner), settings, yours.length > 0);
    const after = only ? now : await this.#landing(owner, await this.#destination(owner, { without: own }), settings, yours.some((r) => !own.has(r.rewardAddress)));
    const changes = !only && now !== null && own.has(now.rewardAddress);
    const view = await this.#d.accounts.wallet(session, walletId);
    const holds = view.ok ? { lovelace: view.value.portfolio.lovelace.toString(), tokens: view.value.portfolio.tokens.length + view.value.portfolio.nfts.length } : { lovelace: "0", tokens: 0 };
    const requests = (await this.givenAddresses(session)).addresses.filter((a) => a.status === "waiting" && own.has(a.rewardAddress ?? "")).map((a) => ({ id: a.id, label: a.label, address: a.address }));
    const contracts = this.#d.ties ? await this.#d.ties.openFor(owner, [...own]).catch(() => []) : [];
    const me = this.#d.people ? await this.#d.people.get(owner) : undefined;
    const name = me ? `@${me.username}` : "your name";
    const paused = settings.whoCanPay === "nobody";
    const says: string[] = [];
    if (only) {
      says.push(`${found.group.name} is the only wallet that signs you in, so it stays on your profile.`);
      says.push(paused ? `Payments to ${name} are paused. Nobody can pay you by name until you turn them back on.` : `You can pause payments to ${name}. People who try to pay you are told you are not taking payments right now. You can turn it back on any time.`);
    } else {
      says.push(`cardafin will stop sending payments to ${found.group.name}. That is all it can do: it holds no key of the wallet.`);
      if (signsIn) says.push("This wallet will no longer sign you in.");
      if (changes) {
        if (!after) says.push(`After this nobody can pay ${name} until you add a wallet.`);
        else {
          says.push(`Payments to ${name} will go to ${after.walletName}${after.accountIndex === null ? "" : `, account ${after.accountIndex}`}.`);
          says.push(after.receiving.private ? "They stay private: a new address for every payment." : `They will not be private. ${after.receiving.why}${after.receiving.fix ? ` ${after.receiving.fix}` : ""}`);
        }
      } else if (now) says.push(`Payments to ${name} keep going to ${now.walletName}. Nothing changes there.`);
      says.push(`What is in ${found.group.name} is not lost and does not move${BigInt(holds.lovelace) > 0n ? ` (${adaText(BigInt(holds.lovelace))}${holds.tokens > 0 ? " and tokens" : ""})` : ""}. Whoever holds its recovery phrase can reach it. cardafin cannot recover it.`);
      says.push("cardafin will stop counting this wallet in your totals.");
      if (requests.length > 0) says.push(`${requests.length === 1 ? "One address" : `${requests.length} addresses`} you gave out from this wallet ${requests.length === 1 ? "is" : "are"} still waiting. Money sent there still reaches the wallet.`);
      if (contracts.length > 0) says.push(`${contracts.length === 1 ? "One open contract uses" : `${contracts.length} open contracts use`} this wallet. ${contracts.length === 1 ? "It stays" : "They stay"} in Contracts, marked as from a wallet you removed. Only this wallet can act in ${contracts.length === 1 ? "it" : "them"}.`);
      says.push("You can add the wallet again at any time. Its history and contracts come back with it.");
    }
    return ok({
      wallet: { id: found.group.id, name: found.group.name },
      canStop: !only,
      cannotWhy: only ? "This is the only wallet that signs you in, so it stays on your profile. You can pause payments to your name instead." : null,
      pause: { paused, offered: true, says: `Pause payments to my ${me ? `@${me.username}` : "name"}` },
      signsIn,
      now,
      after,
      changes,
      holds,
      requests,
      contracts,
      says,
    });
  }

  /** Do it: the wallet leaves the profile (kept, so it can come back). Answers what was shown, now as what happened. */
  async stopPayments(session: Session, walletId: string): Promise<Result<StopPreview & { stopped: true }>> {
    const owner = session.accountId;
    const preview = await this.stopPreview(session, walletId);
    if (!preview.ok) return preview;
    if (!preview.value.canStop) return fail("CONFLICT", preview.value.cannotWhy!, { reason: "last-wallet" });
    const removed = await this.#d.accounts.removeWallet(session, walletId);
    if (!removed.ok) return removed;
    // What was the person's choice of account in that wallet is no choice any more.
    const settings = await this.#d.payments.settings(owner);
    const gone = new Set(removed.value.rewardAddresses);
    const drop = (v: string | null) => (v !== null && gone.has(v) ? null : v);
    await this.#d.payments.saveSettings(
      { ...settings, receiveRewardAddress: drop(settings.receiveRewardAddress), payFromRewardAddress: drop(settings.payFromRewardAddress), inboxRewardAddress: drop(settings.inboxRewardAddress), receiveAddress: settings.receiveAddress && [...gone].some((r) => this.#d.accounts.belongsTo(r, settings.receiveAddress!)) ? null : settings.receiveAddress },
      this.#now(),
    );
    // Open payments on their way to that wallet are over: nobody is left signing a payment to it.
    for (const p of await this.#d.payments.forOwner(owner, 500)) {
      if (p.recipientId === owner && p.payerId !== owner && p.kind === "payment" && p.status === "open" && (gone.has(p.inboxRewardAddress ?? "") || (p.toAddress !== null && [...gone].some((r) => this.#d.accounts.belongsTo(r, p.toAddress!))))) {
        await this.#d.payments.update(p.id, { status: "cancelled" });
      }
    }
    const dest = await this.#destination(owner);
    await this.#watchPrivacy(owner, this.#privacy(dest, await this.#d.payments.settings(owner), (await this.#yours(owner)).length > 0));
    return ok({ ...preview.value, stopped: true });
  }

  /** Pause, or take up again, payments to your name. Nothing else changes; undone any time. */
  async pause(session: Session, paused: boolean): Promise<Result<{ paused: boolean; says: string }>> {
    const settings = await this.#d.payments.settings(session.accountId);
    if (paused !== (settings.whoCanPay === "nobody")) await this.#d.payments.saveSettings({ ...settings, whoCanPay: paused ? "nobody" : "anyone" }, this.#now());
    return ok({ paused, says: paused ? "Payments to your name are paused. People who try are told you are not taking payments right now." : "Payments to your name are on again." });
  }

  /** The wallets taken off the profile: shown so that what hangs on them can be understood, and so they can be added again. */
  async removedWallets(session: Session): Promise<{ wallets: { id: string; name: string; removedAt: number | null; rewardAddresses: string[] }[] }> {
    return { wallets: (await this.#d.accounts.removedWallets(session.accountId)).map((w) => ({ id: w.group.id, name: w.group.name, removedAt: w.group.removedAt ?? null, rewardAddresses: w.accounts.map((a) => a.rewardAddress) })) };
  }

  // --- blocking a sender ----------------------------------------------------------------------------

  /** No payments, addresses or invitations from this person from now on. Their open payments to you are cancelled. */
  async block(session: Session, username: unknown): Promise<Result<{ blocked: string }>> {
    const person = await this.#blockable(session, username);
    if (!person.ok) return person;
    await this.#d.payments.block(session.accountId, person.value.accountId, this.#now());
    await this.#d.payments.cancelAllOpenBetween(person.value.accountId, session.accountId);
    return ok({ blocked: `@${person.value.username}` });
  }

  async unblock(session: Session, username: unknown): Promise<Result<{ unblocked: string }>> {
    const person = await this.#blockable(session, username);
    if (!person.ok) return person;
    if (!(await this.#d.payments.unblock(session.accountId, person.value.accountId))) return fail("INVALID_REQUEST", "they are not blocked", { field: "username", reason: "not-blocked" });
    return ok({ unblocked: `@${person.value.username}` });
  }

  async blocked(session: Session): Promise<{ blocked: { username: string; displayName: string | null; blockedAt: number }[] }> {
    const out = [];
    for (const b of await this.#d.payments.blocked(session.accountId)) {
      const person = await this.#d.people?.get(b.blockedId);
      if (person) out.push({ username: person.username, displayName: person.displayName, blockedAt: b.createdAt });
    }
    return { blocked: out };
  }

  async #blockable(session: Session, username: unknown): Promise<Result<Person>> {
    if (typeof username !== "string" || !/^@?[A-Za-z0-9_]{1,30}$/.test(username.trim())) return fail("INVALID_REQUEST", "username is a cardafin username", { field: "username" });
    const name = username.trim().replace(/^@/, "").toLowerCase();
    const person = this.#d.people ? await this.#d.people.byUsername(name) : undefined;
    // Somebody who cannot be found by name is, to a stranger, a name nobody has: the same answer, whatever is asked.
    // (Someone already blocked can always be unblocked, whatever they have set since.)
    const seen = person ? (await visibleTo({ payments: this.#d.payments, book: this.#d.book }, session.accountId, person.accountId)) || (await this.#d.payments.isBlocked(session.accountId, person.accountId)) : false;
    if (!person || !seen) return fail("INVALID_REQUEST", `no one is @${name}`, { field: "username", reason: "not-found" });
    if (person.accountId === session.accountId) return fail("INVALID_REQUEST", "that is you", { field: "username", reason: "self" });
    return ok(person);
  }

  async #describe(assets: Assets): Promise<QuoteSummary["assets"]> {
    const units = Object.keys(nativeAssetsOf(assets));
    const info: Map<string, AssetInfo> = units.length ? await this.#d.chain.assets.describe(units) : new Map();
    return units.map((unit) => {
      const i = info.get(unit);
      return { unit, name: i?.name ?? unit.slice(56), ticker: i?.ticker ?? null, decimals: i?.decimals ?? 0, kind: i?.kind ?? (assets[unit] === 1n ? "nft" : "token") };
    });
  }

  /**
   * Start a payment. Resolves the recipient, checks the rules, hands out a
   * one-time address (for a person) and builds the transaction for the
   * payer's wallet to sign. Someone who is not on cardafin, or cannot
   * receive yet, is refused: nothing waits.
   */
  async quote(session: Session, input: QuoteInput & { to: Exclude<Recipient, { email: string }> }): Promise<Result<Quote>>;
  async quote(session: Session, input: QuoteInput): Promise<Result<Quote | Emailed>>;
  async quote(session: Session, input: QuoteInput): Promise<Result<Quote | Emailed>> {
    // One account, or several: their coins are pooled, and the change goes back to one of them.
    const chosen = [...new Set(typeof input.payFrom === "string" ? [input.payFrom] : (input.payFrom ?? []))];
    const payer = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    // Answering a payment request: it goes to whoever asked, for exactly what they asked.
    let asked: { id: string; askerId: string } | undefined;
    if (input.request !== undefined) {
      await this.#d.requests?.expireStale(this.#now());
      const request = await this.#d.requests?.get(input.request);
      const gone = (reason: string, message: string) => fail("INVALID_REQUEST", message, { field: "request", reason });
      if (!request || request.hidden) return gone("not-found", "there is no such payment request");
      if (request.status !== "open") return gone(`request-${request.status}`, request.status === "paid" ? "This request has been paid already." : `This request is ${request.status}. Nothing needs to be paid.`);
      if (request.askerId === payer) return gone("self", "That is your own request: somebody else pays it.");
      if (request.toKind === "username" && request.toId !== payer) return gone("not-found", "there is no such payment request");
      if (request.toKind === "email" && !((await this.#d.links.get(payer))?.credentials ?? []).some((c) => c.ref.kind === "email" && c.ref.email.toLowerCase() === request.toEmail)) {
        return gone("not-found", "there is no such payment request");
      }
      asked = { id: request.id, askerId: request.askerId };
      input = { ...input, amounts: Object.fromEntries(Object.entries(request.assets).map(([k, v]) => [k, v.toString()])) };
    }
    const amounts = parseAmounts(input.amounts);
    if (!amounts.ok) return amounts;
    const note = input.note?.trim().slice(0, 280) || null;
    if ((await this.#d.payments.countOpenByPayer(payer)) >= MAX_OPEN_PER_PAYER) {
      return fail("RATE_LIMITED", "you have several payments waiting for your signature: finish or cancel one first", { reason: "payer-open" });
    }
    if ("account" in input.to && (await this.#d.payments.countOpenOwn(payer)) >= MAX_OPEN_OWN) {
      return fail("RATE_LIMITED", "you have many transactions waiting for your signature: finish one, or wait a few minutes", { reason: "own-open" });
    }

    // Who, and where it lands.
    let recipient: Person | undefined;
    let via: PaymentRecord["recipientVia"];
    let label: string;
    let email: string | null = null;
    /** A transfer between the payer's own accounts: where it lands. */
    let ownTarget: { rewardAddress: string; address: string | null } | undefined;
    if ("account" in input.to) {
      via = "self";
      const target = input.to.account;
      const records = await this.#d.accounts.records(payer);
      const record = records.find((r) => r.rewardAddress === target);
      if (!record) return fail("INVALID_REQUEST", "that account is not on your profile", { field: "to" });
      if (chosen.includes(target)) return fail("INVALID_REQUEST", "choose a different account to move it to", { field: "to" });
      const group = (await this.#d.accounts.groupsOf(payer)).find((g) => g.id === record.groupId);
      label = record.accountIndex === null || record.accountIndex === undefined ? (group?.name ?? "Wallet") : `${group?.name ?? "Wallet"} · Account ${record.accountIndex}`;
      const to = await this.#d.accounts.spendable(payer, target);
      if (!to.ok) return to;
      ownTarget = { rewardAddress: target, address: to.value.nextReceive ?? to.value.changeAddress };
      if (!ownTarget.address) return fail("INVALID_REQUEST", "cardafin knows no address of that account yet: receive something into it first, or connect its wallet again", { reason: "need-wallet-address" });
    } else if ("address" in input.to) {
      const v = validateAddress(input.to.address.trim(), this.#d.network);
      if (!v.ok) return v;
      via = "address";
      label = v.value.bech32;
    } else if (asked) {
      // Whoever asked is paid, whatever name the window sent along.
      via = "username";
      recipient = this.#d.people ? await this.#d.people.get(asked.askerId) : undefined;
      if (!recipient) return fail("INVALID_REQUEST", "whoever asked for this cannot be paid by name any more", { reason: "not-found" });
      label = `@${recipient.username}`;
    } else if ("username" in input.to) {
      via = "username";
      const name = input.to.username.replace(/^@/, "").toLowerCase();
      recipient = this.#d.people ? await this.#d.people.byUsername(name) : undefined;
      // Somebody who turned "find me by username" off is, to a stranger, a name nobody has. People they already
      // deal with (a payment either way, or kept in their People) can still pay them by name.
      if (!recipient || !(await visibleTo({ payments: this.#d.payments, book: this.#d.book }, payer, recipient.accountId))) return fail("INVALID_REQUEST", `no one can be paid as @${name}`, { reason: "not-found" });
      label = `@${recipient.username}`;
    } else {
      via = "email";
      email = input.to.email.trim().toLowerCase();
      // The length first: the pattern below is slow on a very long string that is nearly an address.
      if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail("INVALID_REQUEST", "that is not an email address", { field: "email" });
      // The payer's own address is the one email they may be told about.
      if ((await this.#d.links.get(payer))?.credentials.some((c) => c.ref.kind === "email" && c.ref.email.toLowerCase() === email)) {
        return fail("INVALID_REQUEST", "that is you: to move money between your own accounts, use Move", { reason: "self" });
      }
      recipient = await this.#knownByEmail(payer, email);
      if (!recipient) {
        // Not someone this payer already knows by that address: nothing is looked up, built or held. They are
        // invited (by the address book's rules, which never say whether an email left), and the payer is told so —
        // the same answer and the same work whether or not the address belongs to a member.
        const invited = this.#d.invite ? await this.#d.invite(session, email, { assets: amounts.value, note }) : ok(true);
        // Only what the payer themselves did can refuse: too many invitations today. "Already invited" is as good as invited.
        if (!invited.ok && !(invited.error.code === "RATE_LIMITED" && ["invitation-just-sent", "invitation-sent-today"].includes((invited.error.details as { reason?: string } | undefined)?.reason ?? ""))) return invited;
        return ok({ status: "emailed", to: { label: email, via: "email" }, message: EMAILED_MESSAGE });
      }
      label = email;
    }
    if (recipient?.accountId === payer) return fail("INVALID_REQUEST", "that is you: to move money between your own accounts, use Move", { reason: "self" });
    // Blocked, or paused: one answer, so being blocked cannot be told from the person having paused payments.
    if (recipient && ((await this.#d.payments.isBlocked(recipient.accountId, payer)) || (!asked && (await this.#d.payments.settings(recipient.accountId)).whoCanPay === "nobody"))) {
      return fail("INVALID_REQUEST", notTaking(label), { reason: "not-taking-payments" });
    }
    if (recipient && !(await this.#limits.take(`accounts:quotes:pair:${payer}:${recipient.accountId}`, PAIR_QUOTES_PER_HOUR, 60 * 60 * 1000, this.#now()))) {
      return fail("RATE_LIMITED", "you have started many payments to this person: finish one, or try again in an hour", { reason: "pair-quotes" });
    }

    const payerPerson = this.#d.people ? await this.#d.people.get(payer) : undefined;
    if (recipient && !asked) {
      const settings = await this.#d.payments.settings(recipient.accountId);
      if (settings.whoCanPay === "paid-before" && !(await this.#d.payments.hasPaid(recipient.accountId, payer))) {
        return fail("INVALID_REQUEST", "this person only accepts payments from people they have paid", { reason: "not-accepted" });
      }
    }

    if (recipient) {
      const cannot = await this.#cannotReceive(recipient.accountId, label);
      if (cannot) return fail("INVALID_REQUEST", cannot, { reason: "cannot-receive" });
    }
    if (recipient && (await this.#queueFull(recipient.accountId, payer))) {
      return fail("RATE_LIMITED", "too many unfinished payments to this person right now: try again in a few minutes", { reason: "recipient-open" });
    }

    // The payer's side: the account (the one chosen, else the last used, else the main one),
    // its coins (or just the ones picked), its change — and the funds, before any address is handed out.
    const payerSettings = await this.#d.payments.settings(payer);
    const payFrom = chosen[0] ?? (await this.#d.accounts.records(payer)).find((r) => r.rewardAddress === payerSettings.payFromRewardAddress && r.status === "active")?.rewardAddress ?? (await this.#mainAccount(payer))?.rewardAddress;
    if (!payFrom) return fail("INVALID_REQUEST", "add a wallet to pay with", { reason: "no-account-to-pay-with" });
    const sources = chosen.length > 0 ? chosen : [payFrom];
    if (ownTarget && sources.includes(ownTarget.rewardAddress)) return fail("INVALID_REQUEST", "choose a different account to move it to", { field: "to" });
    const spends: Extract<Awaited<ReturnType<AccountsService["spendable"]>>, { ok: true }>["value"][] = [];
    for (const source of sources) {
      const one = await this.#d.accounts.spendable(payer, source, input.changeAddress ? { changeAddress: input.changeAddress } : {});
      if (!one.ok) return one;
      spends.push(one.value);
    }
    // The accounts asked for hold what is sent and too little ada to send it (a token paid to a username lies in a
    // side account with hardly any): the other accounts of the same wallet give the ada, when that wallet signs for
    // all of its accounts at once. Only if the first try comes up short of ada; their plain ada first, and only when
    // that is not enough their coins that hold tokens too, as few as it takes (src/services/lending.ts). Such a coin's
    // tokens go back to the account it came out of with that account's own change (`partsOf`).
    let askedFor = sources.length;
    /** What the other accounts can lend, the least first. Worked out once. */
    let lendings: Offer[] | undefined;
    const lendingOffers = async (): Promise<Offer[]> => {
      if (lendings) return lendings;
      // Never for ADA that was asked for: an account ticked by hand that is short of the amount is still short.
      if (input.coins?.length || input.all || amounts.value[LOVELACE] !== undefined) return (lendings = []);
      const lenders: AccountLender[] = [];
      for (const source of sources.slice(0, askedFor)) {
        for (const lender of await this.#d.accounts.lenders(payer, source)) {
          if (sources.slice(0, askedFor).includes(lender.rewardAddress) || lender.rewardAddress === ownTarget?.rewardAddress || lenders.some((l) => l.rewardAddress === lender.rewardAddress)) continue;
          lenders.push(lender);
        }
      }
      return (lendings = offers(lenders));
    };
    /** The accounts asked for, and what one offer lends beside them. */
    const lend = async (offer: Offer): Promise<void> => {
      sources.length = askedFor;
      spends.length = askedFor;
      for (const lender of offer.lenders) {
        const one = await this.#d.accounts.spendable(payer, lender.rewardAddress);
        if (!one.ok) continue;
        const lent = new Set(lender.utxos.map((u) => `${u.txHash}#${u.outputIndex}`));
        sources.push(lender.rewardAddress);
        spends.push({ ...one.value, utxos: one.value.utxos.filter((u) => lent.has(`${u.txHash}#${u.outputIndex}`)), changeAddress: lender.changeAddress });
      }
    };
    const shortOfAda = (r: Result<unknown>): boolean => !r.ok && r.error.code === "INSUFFICIENT_FUNDS" && (r.error.details as { unit?: string } | undefined)?.unit === undefined;
    const spend = { ok: true as const, value: spends[0]! };
    if (!spend.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    const refOf = (u: { txHash: string; outputIndex: number }) => `${u.txHash}#${u.outputIndex}`;
    const changeAddress = spend.value.changeAddress;
    // Before any address is handed out, the fee is worked out against an address of the kind it
    // will land at: a one-time address is shorter than an account's, and the fee goes by size.
    const shape = recipient ? await this.#destination(recipient.accountId, { payer }) : undefined;
    const standIn = via === "address" ? label : (ownTarget?.address ?? (shape?.kind === "one-time" ? this.#d.accounts.inboxAddress(shape.inbox, 0) : shape?.address) ?? changeAddress);
    type Funded = { accountOf: Map<string, number>; all: Utxo[]; utxos: Utxo[]; assets: Assets; parts: PaymentPart[] | undefined };
    /** The coins and the parts, from the accounts as they stand in `spends`. */
    const fund = (): Result<Funded> => {
      /** Which account each coin is in. */
      const accountOf = new Map<string, number>();
      spends.forEach((sp, i) => { for (const u of sp.utxos) if (!accountOf.has(refOf(u))) accountOf.set(refOf(u), i); });
      const all = spends.flatMap((sp, i) => sp.utxos.filter((u) => accountOf.get(refOf(u)) === i));
      // Coins left out because the last transaction is still spending them: short of funds then means "wait", not "you have too little".
      const onTheirWay = spends.reduce((n, sp) => n + sp.held, 0);
      let utxos = all;
      if (input.coins && input.coins.length > 0) {
        const byRef = new Map(utxos.map((u) => [refOf(u), u]));
        const picked = [];
        for (const ref of input.coins) {
          const u = byRef.get(ref);
          if (!u) return fail("INVALID_REQUEST", "a coin you picked is not in this account (or was spent)", { field: "coins", coin: ref });
          picked.push(u);
        }
        utxos = picked;
      }
      const perAccount = spends.map((sp, i) => ({ utxos: utxos.filter((u) => accountOf.get(refOf(u)) === i), changeAddress: sp.changeAddress ?? changeAddress, adaOnly: i >= askedFor }));
      /** What arrives. With `all`, the ada is whatever the accounts hold less the fee, exactly. */
      let assets = amounts.value;
      let parts: Result<PaymentPart[]> | undefined;
      if (input.all) {
        const swept = sweepParts(perAccount, amounts.value, standIn);
        if (!swept.ok) return shortWhileHeld(swept, onTheirWay);
        assets = swept.value.sends;
        parts = ok(swept.value.parts);
      } else {
        const probe = buildTx({ utxos, outputs: [{ address: standIn, assets }], changeAddress });
        if (!probe.ok) return probe.error.code === "INSUFFICIENT_FUNDS" && input.coins?.length ? fail("INSUFFICIENT_FUNDS", "the coins you picked do not cover this payment and its fee", { reason: "picked-coins" }) : shortWhileHeld(probe, onTheirWay);
        // Less ADA than the network carries to that address: what is sent is the least it carries, and the
        // payment is recorded as that — the quote says so loudly (`raisedToMinimum`).
        if (Object.keys(nativeAssetsOf(assets)).length === 0) assets = { [LOVELACE]: lovelaceOf(probe.value.outputs[0]!.assets) };
        // Out of several accounts: each gives its part and takes its own change back, so nothing
        // but the payment moves between them (no token of one account ends up in another).
        parts = spends.length > 1 ? partsOf(perAccount, probe.value.outputs[0]!.assets, standIn) : undefined;
      }
      if (parts && !parts.ok) return shortWhileHeld(parts, onTheirWay);
      if (parts) {
        const whole = buildFromParts(parts.value, standIn, assets);
        if (!whole.ok) return whole;
      }
      return ok({ accountOf, all, utxos, assets, parts: parts?.value });
    };
    let funded = fund();
    if (shortOfAda(funded)) {
      for (const offer of await lendingOffers()) {
        await lend(offer);
        const again = fund();
        if (again.ok) {
          funded = again;
          break;
        }
      }
      // Nothing lent was enough: the answer is the one the accounts asked for gave.
      if (!funded.ok) {
        sources.length = askedFor;
        spends.length = askedFor;
      }
    }
    // Short of ADA in the account that pays by default, and the person did not pick accounts by hand: the other
    // accounts of the same wallet are drawn on too, one after another, when that wallet signs for all of its
    // accounts in one window. Each gives its part and takes its own change back (`partsOf`).
    if (shortOfAda(funded) && chosen.length === 0 && !input.coins?.length && !input.all && !ownTarget) {
      for (const sibling of await this.#d.accounts.lenders(payer, payFrom)) {
        if (sources.includes(sibling.rewardAddress)) continue;
        const one = await this.#d.accounts.spendable(payer, sibling.rewardAddress);
        if (!one.ok) continue;
        sources.push(sibling.rewardAddress);
        spends.push(one.value);
        askedFor = sources.length;
        const again = fund();
        if (again.ok || !shortOfAda(again)) {
          funded = again;
          break;
        }
      }
      if (!funded.ok) {
        sources.length = 1;
        spends.length = 1;
        askedFor = 1;
      }
    }
    if (!funded.ok) return this.#explainShort(payer, funded, spends.map((sp) => sp.record.rewardAddress), amounts.value);
    const { accountOf, all, utxos, assets, parts } = funded.value;
    const build = (to: string): Result<BuiltTx> => (parts ? buildFromParts(parts, to, assets) : buildTx({ utxos, outputs: [{ address: to, assets }], changeAddress }));

    // Only now: where it lands.
    let toAddress = via === "address" ? label : (ownTarget?.address ?? "");
    let oneTime = false;
    let slot: PaymentRecord | undefined;
    const base = {
      ...this.#blank(payer),
      ...(ownTarget ? { kind: "move" as const } : {}),
      payFrom,
      recipientId: ownTarget ? payer : (recipient?.accountId ?? null),
      recipientVia: via,
      recipientLabel: label,
      recipientEmail: email,
      assets,
      note,
      status: "open" as const,
      expiresAt: this.#now() + OPEN_FOR_MS,
      requestId: asked?.id ?? null,
    };
    if (recipient) {
      const dest = await this.#destination(recipient.accountId, { payer });
      if (!dest) return fail("INVALID_REQUEST", "this person cannot receive right now", { reason: "cannot-receive" });
      if (dest.kind === "one-time") {
        // The address this payer was shown last time and never paid to, if there is one: starting again must not
        // take another of the person's addresses. (Taken back in one statement: paid or claimed meanwhile, a new one.)
        // Not one that money has come to since (the payer sent that transaction some other way): that one is used.
        const before = await this.#d.payments.unfinishedBetween(payer, recipient.accountId, dest.inbox.rewardAddress);
        const unused = before && before.inboxIndex !== null && !(await this.#d.chain.accounts.isUsed(this.#d.accounts.inboxAddress(dest.inbox, before.inboxIndex)));
        const again = before && unused ? await this.#d.payments.reopen(before.id, payer, base) : undefined;
        if (again) {
          slot = again;
          toAddress = this.#d.accounts.inboxAddress(dest.inbox, again.inboxIndex!);
        } else {
          const taken = await this.#takeSlot(recipient.accountId, dest.inbox, base);
          slot = taken.record;
          toAddress = taken.address;
        }
        oneTime = true;
      } else toAddress = dest.address;
    }
    const record = slot ?? (await this.#d.payments.insert(base));
    // One unfinished payment between a payer and a person at a time: the new one replaces any other.
    if (recipient) await this.#d.payments.cancelOpenBetween(payer, recipient.accountId, record.id);
    const built = build(toAddress);
    if (!built.ok) {
      await this.#d.payments.update(record.id, { status: "cancelled" });
      return built;
    }
    await this.#d.payments.update(record.id, { toAddress, bodyHex: bytesToHex(built.value.bodyBytes), fee: built.value.fee });
    const wanted = amounts.value[LOVELACE] ?? 0n;
    const going = lovelaceOf(built.value.outputs[0]!.assets);
    const raised =
      !input.all && Object.keys(nativeAssetsOf(amounts.value)).length === 0 && going > wanted
        ? { asked: wanted.toString(), sends: going.toString(), message: `The network does not carry less than ${adaText(going)} to this address. ${adaText(going)} will be sent, not ${adaText(wanted)}.` }
        : null;
    const held = lovelaceOf(all.reduce<Assets>((acc, u) => ({ ...acc, lovelace: (acc[LOVELACE] ?? 0n) + (u.assets[LOVELACE] ?? 0n) }), {}));
    // What leaves each account: its coins that go in, less what comes back to it.
    const leaves = spends.map((): Assets => ({}));
    const moved = (account: number, assets: Assets, sign: 1n | -1n) => {
      const into = leaves[account]!;
      for (const [k, v] of Object.entries(assets)) into[k] = (into[k] ?? 0n) + sign * v;
    };
    for (const u of built.value.inputs) moved(accountOf.get(refOf(u))!, u.assets, 1n);
    const payerAccount = parts ? parts[0]!.account : 0;
    for (const o of built.value.change) moved(payerAccount, o.assets, -1n);
    if (parts) parts.slice(1).filter((part) => part.back).forEach((part, n) => moved(part.account, built.value.outputs[1 + n]!.assets, -1n));
    // An account whose tokens went back with a little more ada than it brought: that ada came from the payer, and
    // stayed with the person. It is not something that left either account.
    leaves.forEach((l, i) => {
      if (i === payerAccount || (l[LOVELACE] ?? 0n) >= 0n) return;
      leaves[payerAccount]![LOVELACE] = (leaves[payerAccount]![LOVELACE] ?? 0n) + l[LOVELACE]!;
      delete l[LOVELACE];
    });
    const groups = new Map((await this.#d.accounts.groupsOf(payer)).map((g) => [g.id, g]));
    const from = spends
      .map((sp, i) => ({
        rewardAddress: sp.record.rewardAddress,
        accountIndex: sp.record.accountIndex,
        walletId: sp.record.groupId,
        walletName: groups.get(sp.record.groupId)?.name ?? "Wallet",
        leaves: stringify(Object.fromEntries(Object.entries(leaves[i]!).filter(([, q]) => q !== 0n))),
      }))
      .filter((f) => Object.keys(f.leaves).length > 0);
    const paying = lovelaceOf(built.value.outputs[0]!.assets);
    const warning =
      !ownTarget && held > 10n * paying && held - paying > 1_000_000_000n
        ? `You are paying from an account holding ${(Number(held) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 2 })} ₳: whoever you pay can see it. Paying from an everyday account keeps your savings private.`
        : null;
    return ok({
      id: record.id,
      version: record.version ?? 1,
      status: "open",
      txHex: bytesToHex(encodeTx(built.value.bodyBytes, [])),
      expiresAt: record.expiresAt!,
      summary: {
        raisedToMinimum: raised,
        request: asked?.id ?? null,
        to: { label, displayName: recipient?.displayName ?? null, via, oneTime },
        sends: stringify(built.value.outputs[0]!.assets),
        minAdaAdded: built.value.minAdaAdded.toString(),
        feeLeftover: built.value.dust.toString(),
        fee: built.value.fee.toString(),
        change: stringify(built.value.change.reduce<Assets>((acc, o) => {
          for (const [k, v] of Object.entries(o.assets)) acc[k] = (acc[k] ?? 0n) + v;
          return acc;
        }, {})),
        payFrom: { rewardAddress: payFrom, accountIndex: spend.value.record.accountIndex, lovelace: held.toString() },
        from,
        warning,
        assets: await this.#describe(built.value.outputs[0]!.assets),
      },
    });
  }

  /**
   * "Not enough ADA", said so that it is true of the person and not only of one account: how much the
   * account(s) tried hold, how much this needs, and how much all their accounts hold together — so
   * somebody with plenty elsewhere is told to pay from there, not that they are short.
   */
  async #explainShort<T>(payer: string, short: Result<T>, tried: readonly string[], wanted: Assets): Promise<Result<T>> {
    if (short.ok || short.error.code !== "INSUFFICIENT_FUNDS") return short;
    const details = (short.error.details ?? {}) as { unit?: string; reason?: string; needLovelace?: string };
    if (details.unit !== undefined || details.reason !== undefined) return short;
    let here = 0n;
    let all = 0n;
    for (const r of await this.#d.accounts.yoursRecords(payer)) {
      if (r.status !== "active") continue;
      const one = await this.#d.accounts.spendable(payer, r.rewardAddress);
      if (!one.ok) continue;
      const holds = lovelaceOf(sumUtxoAssets(one.value.utxos));
      all += holds;
      if (tried.includes(r.rewardAddress)) here += holds;
    }
    const need = details.needLovelace !== undefined ? BigInt(details.needLovelace) : (wanted[LOVELACE] ?? 0n);
    const could = (short.error.details as { haveLovelace?: string } | undefined)?.haveLovelace;
    const said = shortOfAdaWords({ need, here, all, several: tried.length > 1, ...(could !== undefined ? { could: BigInt(could) } : {}) });
    return fail("INSUFFICIENT_FUNDS", said.message, { ...details, needLovelace: need.toString(), haveLovelace: here.toString(), allLovelace: all.toString(), reason: said.reason });
  }

  /**
   * What became of a payment that was started: for the window that is about to ask the wallet to sign it.
   * A payment the payer has since started again (in another tab, or by going back) is `replaced` — said
   * here, before anything is signed, rather than as a signature that does not fit.
   */
  async status(session: Session, id: string, version?: number): Promise<Result<PaymentStatusView>> {
    await this.#d.payments.expireStale(this.#now());
    const p = await this.#d.payments.get(id);
    if (!p || p.payerId !== session.accountId) return fail("INVALID_REQUEST", "no such payment", { field: "id" });
    const replaced = (p.status === "cancelled" && Boolean(p.replacedBy)) || (version !== undefined && version !== (p.version ?? 1) && p.status !== "paid");
    const status: PaymentStatusView["status"] = replaced ? "replaced" : p.status === "submitting" ? "sending" : p.status === "paid" || p.status === "expired" || p.status === "open" ? p.status : "cancelled";
    const message =
      status === "replaced" ? REPLACED_MESSAGE : status === "expired" ? "This payment ran out of time. Start it again." : status === "cancelled" ? "This payment was cancelled." : status === "paid" ? "This payment has been sent." : null;
    return ok({ id: p.id, status, version: p.version ?? 1, message, txHash: p.txHash, expiresAt: p.expiresAt });
  }

  // --- a wallet paying by name ----------------------------------------------------------------------
  //
  // The browser wallet builds and signs its own transactions, so it asks only
  // for where a payment to a person lands: made exactly as `quote` makes it
  // (their inbox's next one-time address, else their account's address),
  // recorded as `given`. Every refusal reads the same — unknown, hidden,
  // cannot receive, does not accept from you — so the answer never tells who
  // is on cardafin. Limited per session, and per recipient as quotes are.

  /** How many addresses one session may ask for within PAY_ADDRESS_WINDOW_MS (requests, refused ones included). */
  static readonly PAY_ADDRESS_PER_SESSION = 10;
  static readonly PAY_ADDRESS_WINDOW_MS = 10 * 60 * 1000;
  readonly #asked = new Map<string, number[]>();

  #allowAsk(sessionId: string): boolean {
    const now = this.#now();
    const recent = (this.#asked.get(sessionId) ?? []).filter((t) => t > now - PaymentsService.PAY_ADDRESS_WINDOW_MS);
    if (recent.length >= PaymentsService.PAY_ADDRESS_PER_SESSION) {
      this.#asked.set(sessionId, recent);
      return false;
    }
    recent.push(now);
    this.#asked.set(sessionId, recent);
    if (this.#asked.size > 10_000) {
      for (const [k, v] of this.#asked) if (!v.some((t) => t > now - PaymentsService.PAY_ADDRESS_WINDOW_MS)) this.#asked.delete(k);
    }
    return true;
  }

  async payAddress(session: Session, to: string): Promise<Result<{ display: string; displayName: string | null; address: string; oneTime: boolean; expiresAt: number }>> {
    const payer = session.accountId;
    const typed = to.trim();
    const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(typed);
    if (!isEmail && !/^@?[A-Za-z0-9_]{1,40}$/.test(typed)) return fail("INVALID_REQUEST", "to is @username or an email address", { field: "to" });
    const allowed = this.#d.limits
      ? await this.#d.limits.take(`accounts:pay-address:profile:${payer}`, PaymentsService.PAY_ADDRESS_PER_SESSION, PaymentsService.PAY_ADDRESS_WINDOW_MS, this.#now())
      : this.#allowAsk(session.id);
    if (!allowed) return fail("RATE_LIMITED", "too many people looked up from this wallet: try again in a few minutes", { reason: "pay-address-rate" });
    const display = isEmail ? typed.toLowerCase() : `@${typed.replace(/^@/, "").toLowerCase()}`;
    const refused = () => fail("INVALID_REQUEST", `${display} cannot be paid through cardafin yet`, { reason: "cannot-pay" });

    let recipient: Person | undefined;
    if (isEmail) {
      // Only an email of someone this payer already knows (see `quote`). For any other, nothing is looked up
      // and the answer below is the same: a wallet cannot be used to learn who is a member.
      recipient = await this.#knownByEmail(payer, display);
      if (!recipient) return fail("INVALID_REQUEST", `${display} cannot be paid from a wallet yet. Pay them from cardafin: we email them an invitation, and you can pay them once they accept. Nothing is sent until then.`, { reason: "cannot-pay" });
    } else {
      const found = this.#d.people ? await this.#d.people.byUsername(display.slice(1)) : undefined;
      recipient = found && (await visibleTo({ payments: this.#d.payments, book: this.#d.book }, payer, found.accountId)) ? found : undefined;
    }
    if (!recipient) return refused();
    if (recipient.accountId === payer) return fail("INVALID_REQUEST", "that is you: pick one of your own accounts instead", { reason: "self" });
    const settings = await this.#d.payments.settings(recipient.accountId);
    if (settings.whoCanPay === "nobody") return refused();
    if (settings.whoCanPay === "paid-before" && !(await this.#d.payments.hasPaid(recipient.accountId, payer))) return refused();
    if (await this.#d.payments.isBlocked(recipient.accountId, payer)) return refused();
    if (await this.#queueFull(recipient.accountId, payer)) {
      return isEmail ? refused() : fail("RATE_LIMITED", "too many unfinished payments to this person right now: try again in a few minutes", { reason: "recipient-open" });
    }
    const dest = await this.#destination(recipient.accountId, { payer });
    if (!dest) return refused();

    const base = {
      ...this.#blank(payer),
      recipientId: recipient.accountId,
      recipientVia: isEmail ? ("email" as const) : ("username" as const),
      recipientLabel: isEmail ? display : `@${recipient.username}`,
      recipientEmail: isEmail ? display : null,
      status: "given" as const,
      expiresAt: this.#now() + OPEN_FOR_MS,
    };
    let address: string;
    let record: PaymentRecord;
    if (dest.kind === "one-time") {
      // The address this payer's wallet was given last time, while nothing has come to it: asking again is not
      // a way to use up a person's one-time addresses. Once it has been paid to, the next payment gets a new one.
      const before = await this.#d.payments.givenBetween(payer, recipient.accountId, dest.inbox.rewardAddress);
      if (before && !(await this.#d.chain.accounts.isUsed(before.toAddress!))) {
        await this.#d.payments.regive(before.id, this.#now(), base.expiresAt);
        return ok({ display: base.recipientLabel, displayName: recipient.displayName, address: before.toAddress!, oneTime: true, expiresAt: base.expiresAt });
      }
      const taken = await this.#takeSlot(recipient.accountId, dest.inbox, base);
      record = taken.record;
      address = taken.address;
    } else {
      record = await this.#d.payments.insert(base);
      address = dest.address;
    }
    await this.#d.payments.update(record.id, { toAddress: address });
    return ok({ display: base.recipientLabel, displayName: recipient.displayName, address, oneTime: dest.kind === "one-time", expiresAt: record.expiresAt! });
  }

  /**
   * What a person is shown as news since `since` (a cursor from an earlier answer): payments to them —
   * one line each, whichever way it was made and wherever it landed — payment requests (somebody asks
   * them; one of theirs was paid or declined), and notices about their own setup.
   *
   * Nothing here says money is "waiting to be moved". A payment to a one-time address is simply
   * received: the wallet that shared that account holds its keys and spends from it like from any
   * other, so there is never anything the person must do first.
   */
  async notifications(session: Session, since = 0): Promise<{ items: NotificationItem[]; cursor: number }> {
    const me = session.accountId;
    const mine = (await this.#d.payments.forOwner(me)).filter((p) => p.recipientId === me);
    const nameOf = async (accountId: string | null): Promise<string | null> => {
      const from = accountId && this.#d.people ? await this.#d.people.get(accountId) : undefined;
      return from ? `@${from.username}` : null;
    };
    const items: NotificationItem[] = [];
    let cursor = since;
    for (const p of mine) {
      if (p.kind !== "payment" || p.status !== "paid" || p.payerId === me || p.paidAt === null || p.paidAt <= since) continue;
      const from = await nameOf(p.payerId);
      // A payment that answers a request of yours is still one payment, and one line: it says what it paid.
      const text = p.requestId ? `${from ?? "Someone"} paid what you asked for: ${await this.#amountText(p.assets)}` : `${from ?? "Someone"} sent you ${await this.#amountText(p.assets)}`;
      items.push({ id: `received:${p.id}`, kind: p.requestId ? "request-paid" : "received", at: p.paidAt, from, assets: stringify(p.assets), note: p.note, txHash: p.txHash, text, href: p.txHash ? `/history?tx=${p.txHash}` : "/history" });
      cursor = Math.max(cursor, p.paidAt);
    }
    if (this.#d.events) {
      // Payments the watcher found on any address of any wallet, sent from anywhere. One made on cardafin is listed above already.
      const madeHere = new Set(mine.filter((p) => p.kind === "payment" && p.txHash !== null).map((p) => p.txHash));
      for (const e of await this.#d.events.recent(me, since)) {
        cursor = Math.max(cursor, e.seenAt);
        if (madeHere.has(e.txHash)) continue;
        const from = e.from.username ? `@${e.from.username}` : null;
        // The ADA that only travels with a token was not sent by anybody: it is not in the line.
        const sent = e.outputs.length > 0 ? sentOf(e.outputs).sent : e.assets;
        const amount = await this.#amountText(sent);
        const where = e.account.index === null ? e.wallet.name : `${e.wallet.name} /${e.account.index}`;
        items.push({ id: `chain:${e.txHash}`, kind: "received", at: e.seenAt, from, assets: stringify(e.assets), note: e.note, txHash: e.txHash, text: from ? `${from} sent you ${amount}` : `${amount} arrived in ${where}`, href: e.href });
      }
    }
    if (this.#d.requests) {
      await this.#d.requests.expireStale(this.#now());
      const emails = ((await this.#d.links.get(me))?.credentials ?? []).flatMap((c) => (c.ref.kind === "email" ? [c.ref.email.toLowerCase()] : []));
      for (const r of await this.#d.requests.askedOf(me, emails)) {
        if (r.status !== "open" || r.createdAt <= since || (await this.#d.payments.isBlocked(me, r.askerId))) continue;
        const from = await nameOf(r.askerId);
        items.push({ id: `request:${r.id}`, kind: "request", at: r.createdAt, from, assets: stringify(r.assets), note: r.note, txHash: null, text: `${from ?? "Someone"} asks you for ${await this.#amountText(r.assets)}${r.note ? ` — ${r.note}` : ""}`, href: `/pay?r=${r.id}` });
        cursor = Math.max(cursor, r.createdAt);
      }
      for (const r of await this.#d.requests.askedBy(me)) {
        // (One that was paid is told by its payment, above: one line per payment.)
        if (r.status !== "declined" || r.closedAt === null || r.closedAt <= since) continue;
        const who = await nameOf(r.toId);
        items.push({ id: `request-declined:${r.id}`, kind: "request-declined", at: r.closedAt, from: who, assets: stringify(r.assets), note: r.note, txHash: null, text: `${who ?? "They"} declined your request for ${await this.#amountText(r.assets)}`, href: "/receive" });
        cursor = Math.max(cursor, r.closedAt);
      }
    }
    // Has receiving stopped being private since it was last looked at? Told once, here.
    const dest = await this.#destination(me);
    await this.#watchPrivacy(me, this.#privacy(dest, await this.#d.payments.settings(me), (await this.#yours(me)).length > 0));
    for (const n of await this.#d.payments.notices(me, since)) {
      items.push({ id: `notice:${n.id}`, kind: "notice", at: n.createdAt, from: null, assets: {}, note: null, txHash: null, text: n.text, href: n.href });
      cursor = Math.max(cursor, n.createdAt);
    }
    items.sort((a, b) => b.at - a.at);
    return { items, cursor };
  }

  /** "₳12.00", "250 STALL", "1 Stall Poster No 7": the one way an amount is written (services/money-text.ts). */
  async #amountText(assets: Assets): Promise<string> {
    const units = Object.keys(nativeAssetsOf(assets));
    return amountText(assets, units.length ? await this.#d.chain.assets.describe(units) : new Map());
  }

  /** The payer's wallet signed: put the witnesses on the transaction and submit it. */
  async submit(session: Session, input: { id: string; witnessSetHex: string | readonly string[]; version?: number }): Promise<Result<{ txHash: string }>> {
    await this.#d.payments.expireStale(this.#now());
    const p = await this.#d.payments.get(input.id);
    if (!p || p.payerId !== session.accountId || (p.kind !== "payment" && p.kind !== "move" && p.kind !== "stake")) return fail("INVALID_REQUEST", "no such payment", { field: "id" });
    // The payer started another payment to the same person since this window was drawn: say exactly that. (It used
    // to surface as a signature that does not fit, which reads like being signed out.)
    const replaced = () => fail("CONFLICT", REPLACED_MESSAGE, { reason: "replaced", version: p.version ?? 1, replacedBy: p.replacedBy ?? p.id });
    if (p.status === "cancelled" && p.replacedBy) return replaced();
    if (input.version !== undefined && input.version !== (p.version ?? 1) && p.status !== "paid") return replaced();
    if (p.status === "expired") return fail("INVALID_REQUEST", "this payment ran out of time: start it again", { reason: "expired" });
    // Sent already (a double click, a retry after a lost answer, a second tab): the same answer as the first time, and nothing is sent twice.
    if (p.status === "paid" && p.txHash) return ok({ txHash: p.txHash });
    if (p.status === "submitting" && (p.submitAt ?? 0) > this.#now() - SUBMIT_CLAIM_MS) return this.#awaitSubmit(p.id);
    if ((p.status !== "open" && p.status !== "submitting") || !p.bodyHex) return fail("INVALID_REQUEST", `this payment is ${p.status}`, { reason: p.status });
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    // Accounts of several wallets: each wallet signs for its own, and the signatures are put together.
    const signed = new Map<string, VkeyWitness>();
    for (const hex of typeof input.witnessSetHex === "string" ? [input.witnessSetHex] : input.witnessSetHex) {
      let witnessBytes: Uint8Array;
      try {
        witnessBytes = hexToBytes(hex);
      } catch {
        return fail("INVALID_REQUEST", "witnessSetHex must be hex", { field: "witnessSetHex" });
      }
      const witnesses = witnessesFrom(witnessBytes);
      if (!witnesses.ok) return witnesses;
      for (const w of witnesses.value) signed.set(w.vkey, w);
    }
    // Signed, correctly and completely, over the transaction this payment was before it was started again: replaced.
    if (p.replacedBodyHex && p.replacedBodyHex !== p.bodyHex) {
      const old = hexToBytes(p.replacedBodyHex);
      const missing = unsignedKeysOf(old, [...signed.values()]);
      if (missing.ok && missing.value.length === 0 && signed.size > 0 && badSignaturesOf(old, [...signed.values()]) === 0) return replaced();
    }
    // A wallet asked to sign what it can may have left a key out: say so here, rather than let the network refuse it.
    const unsigned = unsignedKeysOf(hexToBytes(p.bodyHex), [...signed.values()]);
    if (!unsigned.ok) return unsigned;
    if (unsigned.value.length > 0) {
      return fail("INVALID_REQUEST", "the wallet did not sign for every address this comes out of, so nothing was sent", { reason: "missing-signatures", missing: unsigned.value.length });
    }
    // Every signature must be over the very transaction this server built and showed: one made over anything else is refused here.
    if (badSignaturesOf(hexToBytes(p.bodyHex), [...signed.values()]) > 0) {
      return fail("INVALID_SIGNATURE", "The wallet signed something other than this payment, so nothing was sent. Start the payment again.", { reason: "wrong-signature" });
    }
    // Claimed in one statement: of two submits of this payment arriving together, one goes on from here. The other
    // waits for it and gives the same answer.
    const claimed = await this.#d.payments.claimForSubmit(p.id, session.accountId, this.#now(), this.#now() - SUBMIT_CLAIM_MS);
    if (!claimed) return this.#awaitSubmit(p.id);
    let submitted: Awaited<ReturnType<NonNullable<ChainPorts["submitter"]>["submitTx"]>>;
    try {
      submitted = await this.#d.chain.submitter.submitTx(encodeTx(hexToBytes(p.bodyHex), [...signed.values()]));
    } catch (e) {
      await this.#d.payments.releaseClaim(p.id);
      throw e;
    }
    // "Inputs are spent" is the person's own last payment still on its way, and is said so.
    if (!submitted.ok) {
      await this.#d.payments.releaseClaim(p.id);
      return plainRefusal(submitted);
    }
    // Its coins are on their way out: nothing is built on them until the reader shows them gone.
    this.#d.accounts.pending.noteTx({ body: hexToBytes(p.bodyHex) }, this.#now());
    await this.#d.payments.settlePaid(p.id, submitted.value.txHash, this.#now());
    // It answered a payment request: that request is paid, and each points at the other.
    if (p.kind === "payment" && p.requestId) await this.#d.requests?.markPaid(p.requestId, { paidById: p.payerId, paymentId: p.id, txHash: submitted.value.txHash }, this.#now());
    if (p.kind === "payment" && p.payFrom) {
      // The account just paid from is the one offered next time.
      const mine = await this.#d.payments.settings(p.payerId);
      if (mine.payFromRewardAddress !== p.payFrom) await this.#d.payments.saveSettings({ ...mine, payFromRewardAddress: p.payFrom }, this.#now());
    }
    if (p.kind === "payment" && p.recipientId) {
      const to = await this.#emailOf(p.recipientId);
      const from = this.#d.people ? await this.#d.people.get(p.payerId) : undefined;
      // With the payment watcher wired, it is the one that emails: once, and by the recipient's settings.
      if (to && this.#d.mailer && !this.#d.events) {
        await this.#d.mailer.send({
          to,
          subject: `You received ${await this.#amountText(p.assets)}`,
          text: `${from ? `@${from.username}` : "Someone"} sent you ${await this.#amountText(p.assets)} on cardafin.${p.note ? `\n\nTheir note: “${p.note}”` : ""}\n\nIt is in your wallet now. Open cardafin to see it.`,
        }).catch(() => {});
      }
    }
    return ok(submitted.value);
  }

  /** Another submit of this payment is in flight: wait for it (a few seconds at most) and answer as it did. */
  async #awaitSubmit(id: string): Promise<Result<{ txHash: string }>> {
    for (let i = 0; i < 40; i++) {
      const p = await this.#d.payments.get(id);
      if (p?.status === "paid" && p.txHash) return ok({ txHash: p.txHash });
      if (p?.status !== "submitting") break;
      await new Promise((resolve) => setTimeout(resolve, 50 + i * 10));
    }
    const p = await this.#d.payments.get(id);
    if (p?.status === "paid" && p.txHash) return ok({ txHash: p.txHash });
    if (p?.status === "open") return fail("CONFLICT", "this payment was being sent and the network refused it: try once more", { reason: "retry" });
    if (p?.status === "submitting") return fail("CONFLICT", "this payment is being sent: look at it again in a moment", { reason: "submitting" });
    return fail("INVALID_REQUEST", `this payment is ${p?.status ?? "gone"}`, { reason: p?.status ?? "gone" });
  }

  async cancel(session: Session, id: string): Promise<Result<true>> {
    const p = await this.#d.payments.get(id);
    if (!p || p.payerId !== session.accountId) return fail("INVALID_REQUEST", "no such payment", { field: "id" });
    if (p.status !== "open") return fail("INVALID_REQUEST", `this payment is ${p.status}`);
    await this.#d.payments.update(id, { status: "cancelled" });
    return ok(true);
  }

  async activity(session: Session): Promise<{ items: ActivityItem[]; attemptsToday: number }> {
    const me = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    const items: ActivityItem[] = [];
    for (const p of await this.#d.payments.forOwner(me)) {
      // A staking transaction pays nobody: History shows it, read from the chain.
      if (p.kind === "receive" || p.kind === "stake") continue;
      const sent = p.payerId === me;
      // Someone paying me sees my username; I see theirs. An email payer's email is never shown to me.
      let counterpart: string;
      if (p.kind === "move") counterpart = p.recipientLabel;
      else if (sent) counterpart = p.recipientLabel;
      else {
        const from = this.#d.people ? await this.#d.people.get(p.payerId) : undefined;
        counterpart = from ? `@${from.username}` : "someone";
      }
      // Payments that never went anywhere (and any left waiting from before waiting was removed) are not activity.
      if (p.status === "waiting" || p.status === "finished") continue;
      // An address given to a payer's wallet: cardafin never saw a transaction, so it is not activity
      // (money that arrives on it shows in History and in notifications, read from the chain).
      if (p.status === "given") continue;
      if (!sent && (p.status === "open" || p.status === "expired" || p.status === "cancelled")) continue;
      items.push({
        id: p.id,
        kind: p.kind,
        direction: p.kind === "move" ? "self" : sent ? "sent" : "received",
        // Being handed to the network this second: still "open" to whoever is looking.
        status: p.status === "submitting" ? "open" : p.status,
        counterpart,
        assets: stringify(p.assets),
        note: p.note,
        txHash: p.txHash,
        fee: sent && p.fee !== null ? p.fee.toString() : null,
        createdAt: p.createdAt,
        paidAt: p.paidAt,
      });
    }
    return { items, attemptsToday: await this.#d.payments.abandonedTo(me, this.#now() - 24 * 3600 * 1000) };
  }

  // --- staking ----------------------------------------------------------------------------------------
  //
  // On a real network a pool is chosen, rewards are taken and staking is
  // stopped by a transaction with certificates (and a withdrawal), which the
  // stake key signs along with the keys of the coins that pay for it. It is
  // built here, unsigned, from the account's own coins; the wallet signs it
  // and `submit` sends it, exactly as for a payment. The same transaction
  // works on the Dev network, which applies certificates the way a node does.

  /**
   * Build a staking transaction for one of your accounts.
   *
   *   delegate  not registered yet: register (deposit) + delegate + abstain from votes;
   *             registered: delegate only.
   *   withdraw  the whole reward balance, as the ledger requires.
   *   stop      deregister (the deposit comes back); rewards still there are taken out in
   *             the same transaction, because the ledger refuses to deregister with any left.
   *
   * Voting: since the Conway rules came fully into force, rewards can only be
   * taken out of an account that has said who votes for it. A new account is
   * therefore set to abstain when it is registered. One registered elsewhere
   * is set to abstain when rewards are taken only if the chain reader says it
   * has chosen nobody (`drepId: null`), or when asked to (`vote: "abstain"`);
   * a choice already made is never changed.
   */
  async stake(
    session: Session,
    input: { rewardAddress: string; action: StakeAction; poolId?: string; changeAddress?: string; vote?: "abstain" },
  ): Promise<Result<StakeQuote>> {
    const owner = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    if ((await this.#d.payments.countOpenOwn(owner)) >= MAX_OPEN_OWN) return fail("RATE_LIMITED", "you have many transactions waiting for your signature: finish one, or wait a few minutes", { reason: "own-open" });
    if ((await this.#d.payments.countOpenByPayer(owner)) >= MAX_OPEN_PER_PAYER) {
      return fail("RATE_LIMITED", "you have several transactions waiting for your signature: finish or cancel one first", { reason: "payer-open" });
    }
    const spend = await this.#d.accounts.spendable(owner, input.rewardAddress, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!spend.ok) return spend;
    let credential;
    try {
      credential = stakeCredentialOf(input.rewardAddress);
    } catch {
      return fail("INVALID_REQUEST", "that is not a stake address", { field: "rewardAddress" });
    }
    if (credential.kind !== "key") return fail("INVALID_REQUEST", "a script's stake address cannot be staked from here", { field: "rewardAddress" });
    const state = await this.#d.chain.stake.getStakeAccount(input.rewardAddress);
    const rewards = state.rewardsLovelace;
    const certificates: Certificate[] = [];
    const withdrawals: Withdrawal[] = [];
    const abstain: Certificate = { type: "voteDelegation", credential, drep: { kind: "abstain" } };
    // Rewards leave only an account that has said who votes for it: say "abstain" for one that has said nothing.
    const needsVote = input.vote === "abstain" || state.drepId === null;
    let abstains = false;
    let poolId: string | null = null;
    if (input.action === "delegate") {
      if (!input.poolId) return fail("INVALID_REQUEST", "choose a pool", { field: "poolId" });
      let poolKeyHash: string;
      try {
        poolKeyHash = poolKeyHashOf(input.poolId);
      } catch {
        return fail("INVALID_REQUEST", "that is not a pool id", { field: "poolId" });
      }
      if (state.registered && state.poolId === input.poolId) return fail("INVALID_REQUEST", "this account is already staked with that pool", { reason: "same-pool" });
      const pool = (await this.#d.chain.stake.listPools()).find((x) => x.poolId === input.poolId);
      if (!pool) return fail("INVALID_REQUEST", "there is no such pool on this network", { reason: "no-such-pool", field: "poolId" });
      if (pool.retiringEpoch !== null && pool.retiringEpoch <= (await this.#d.chain.stake.currentEpoch())) return fail("INVALID_REQUEST", "that pool has closed: choose another", { reason: "pool-retired", field: "poolId" });
      poolId = input.poolId;
      if (!state.registered) {
        certificates.push({ type: "stakeRegistration", credential, deposit: DEFAULT_KEY_DEPOSIT });
        certificates.push({ type: "stakeDelegation", credential, poolKeyHash });
        certificates.push(abstain);
        abstains = true;
      } else {
        certificates.push({ type: "stakeDelegation", credential, poolKeyHash });
        if (input.vote === "abstain") {
          certificates.push(abstain);
          abstains = true;
        }
      }
    } else if (input.action === "withdraw") {
      if (!state.registered || rewards <= 0n) return fail("INVALID_REQUEST", "there are no rewards to take yet", { reason: "no-rewards" });
      if (needsVote) {
        certificates.push(abstain);
        abstains = true;
      }
      withdrawals.push({ rewardAddress: input.rewardAddress, amount: rewards });
    } else if (input.action === "stop") {
      if (!state.registered) return fail("INVALID_REQUEST", "this account is not staked", { reason: "not-staked" });
      if (rewards > 0n) {
        if (needsVote) {
          certificates.push(abstain);
          abstains = true;
        }
        withdrawals.push({ rewardAddress: input.rewardAddress, amount: rewards });
      }
      certificates.push({ type: "stakeDeregistration", credential, refund: DEFAULT_KEY_DEPOSIT });
    } else {
      return fail("INVALID_REQUEST", "action is delegate, withdraw or stop", { field: "action" });
    }
    if (!spend.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    let built: Result<BuiltTx> =
      spend.value.utxos.length === 0
        ? fail("INSUFFICIENT_FUNDS", "this account holds no ada to pay the network fee with: put some in first", { reason: "nothing-to-pay-with" })
        : buildTx({ utxos: spend.value.utxos, outputs: [], changeAddress: spend.value.changeAddress, certificates, withdrawals });
    /** Another account of the same wallet whose ada pays, when this one is short of it. */
    let feeFrom: string | null = null;
    // Choosing a pool for an account with too little ada for the fee and the deposit: another account of the same wallet
    // pays, when that wallet signs for all of its accounts at once. Only for choosing a pool: rewards and a deposit that
    // come back belong to the account they come out of, and would land with whoever paid.
    if (!built.ok && built.error.code === "INSUFFICIENT_FUNDS" && input.action === "delegate") {
      // Their plain ada first; then, as few as it takes, coins that hold tokens too, whose tokens go straight back.
      for (const offer of offers(await this.#d.accounts.lenders(owner, input.rewardAddress))) {
        const again = buildTx({ utxos: coinsOf(offer), outputs: returnsOf(offer), changeAddress: changeOf(offer), certificates, withdrawals });
        if (again.ok) {
          built = again;
          feeFrom = payerOf(offer, again.value.inputs);
          break;
        }
        if (again.error.code !== "INSUFFICIENT_FUNDS") break;
      }
    }
    if (!built.ok) return shortWhileHeld(built, spend.value.held);
    const group = (await this.#d.accounts.groupsOf(owner)).find((g) => g.id === spend.value.record.groupId);
    const record = await this.#d.payments.insert({
      ...this.#blank(owner),
      kind: "stake",
      payFrom: input.rewardAddress,
      recipientId: owner,
      recipientVia: "self",
      recipientLabel: input.action === "delegate" ? "Stake pool chosen" : input.action === "withdraw" ? "Rewards taken" : "Staking stopped",
      assets: {},
      status: "open",
      bodyHex: bytesToHex(built.value.bodyBytes),
      fee: built.value.fee,
      expiresAt: this.#now() + OPEN_FOR_MS,
    });
    return ok({
      id: record.id,
      status: "open",
      txHex: bytesToHex(encodeTx(built.value.bodyBytes, [])),
      expiresAt: record.expiresAt!,
      summary: {
        action: input.action,
        rewardAddress: input.rewardAddress,
        accountIndex: spend.value.record.accountIndex,
        walletId: spend.value.record.groupId,
        walletName: group?.name ?? "Wallet",
        poolId,
        registers: input.action === "delegate" && !state.registered,
        deposit: built.value.deposit.toString(),
        refund: built.value.refund.toString(),
        withdrawn: built.value.withdrawn.toString(),
        fee: built.value.fee.toString(),
        abstains,
        feeFrom,
      },
    });
  }

  // --- moving between one's own accounts -----------------------------------------------------------

  /**
   * Everything in one account to another account of yours: the inbox drain,
   * the tidy-up. At most SWEEP_BATCH coins at a time; `remaining` says how
   * many more moves it takes.
   */
  async move(session: Session, input: { from: string; to: string }): Promise<Result<{ id: string; txHex: string; expiresAt: number; summary: { coins: number; remaining: number; moves: Record<string, string>; fee: string; toAddress: string } }>> {
    const owner = session.accountId;
    await this.#d.payments.expireStale(this.#now());
    if ((await this.#d.payments.countOpenOwn(owner)) >= MAX_OPEN_OWN) return fail("RATE_LIMITED", "you have many transactions waiting for your signature: finish one, or wait a few minutes", { reason: "own-open" });
    if (input.from === input.to) return fail("INVALID_REQUEST", "move to a different account", { field: "to" });
    const from = await this.#d.accounts.spendable(owner, input.from);
    if (!from.ok) return from;
    const to = await this.#d.accounts.spendable(owner, input.to);
    if (!to.ok) return to;
    const settings = await this.#d.payments.settings(owner);
    if (input.to === settings.inboxRewardAddress) return fail("INVALID_REQUEST", "the inbox only receives payments: move money out of it, not into it", { field: "to" });
    const coins = [...from.value.utxos].sort((a, b) => (lovelaceOf(b.assets) > lovelaceOf(a.assets) ? 1 : -1));
    if (coins.length === 0) return shortWhileHeld(fail("INSUFFICIENT_FUNDS", "there is nothing in that account to move"), from.value.held);
    const batch = coins.slice(0, SWEEP_BATCH);
    const toAddress = to.value.nextReceive;
    if (!toAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of the account to move to", { reason: "need-wallet-address" });
    const built: Result<BuiltTx> = buildTx({ utxos: batch, outputs: [], changeAddress: toAddress, spendAll: true });
    if (!built.ok) return built;
    const record = await this.#d.payments.insert({
      ...this.#blank(owner),
      kind: "move",
      payFrom: input.from,
      recipientId: owner,
      recipientVia: "self",
      recipientLabel: to.value.record.accountIndex === null || to.value.record.accountIndex === undefined ? "Another account" : `Account ${to.value.record.accountIndex}`,
      toAddress,
      assets: built.value.change.reduce<Assets>((acc, o) => {
        for (const [k, v] of Object.entries(o.assets)) acc[k] = (acc[k] ?? 0n) + v;
        return acc;
      }, {}),
      status: "open",
      bodyHex: bytesToHex(built.value.bodyBytes),
      fee: built.value.fee,
      expiresAt: this.#now() + OPEN_FOR_MS,
    });
    return ok({
      id: record.id,
      txHex: bytesToHex(encodeTx(built.value.bodyBytes, [])),
      expiresAt: record.expiresAt!,
      summary: { coins: batch.length, remaining: coins.length - batch.length, moves: stringify(record.assets), fee: built.value.fee.toString(), toAddress },
    });
  }
}
