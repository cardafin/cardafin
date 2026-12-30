// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What every kind of contract has to say about itself: the words the page
// shows, the rule (the validator, again, in TypeScript), how each
// transaction that uses it is put together, and the endings the page plays.

import { CardafinError } from "../../core/errors.ts";
import type { Data } from "./data.ts";
import type { Address, Datum, Input, OutRef, Output, Token, Tx, Value } from "./ledger.ts";
import { outRefData, valueOf } from "./ledger.ts";

/** Who acts: a key that signs, and where they are paid. */
export type Me = { readonly key: string; readonly address: Address };

/** One contract as it lies on the network: where, on what terms, holding what. */
export type Instance<D> = { readonly own: OutRef; readonly script: Address; readonly datum: D; readonly value: Value };

/** One use of a contract: what is asked of it, the transaction, and how it goes on (null: it ends). */
export type Move<D> = {
  readonly action: Data;
  readonly tx: Tx;
  readonly next: { readonly datum: D; readonly value: Value } | null;
  /** When it ends: who has what was left in it. */
  readonly rest?: Address;
};

/** Part of a sentence; `b` parts are set bold. */
export type Rich = readonly (string | { readonly b: string })[];

export type FieldKind = "thing" | "money" | "amount" | "count" | "span" | "person";
export type Field = {
  readonly name: string;
  readonly label: string;
  readonly kind: FieldKind;
  readonly optional?: boolean;
  readonly hint?: string;
  /** What the form starts with: days for a span, a number for a count. */
  readonly eg?: number;
  /** For "amount": the field whose token this is an amount of. */
  readonly of?: string;
};

export type Fact = { readonly label: string; readonly amount?: { readonly unit: string; readonly quantity: bigint }; readonly at?: number; readonly span?: number; readonly text?: string };

export type Role = { readonly role: string; readonly key: string | null; readonly address: Address | null };

export type ActionDef<D> = {
  readonly name: string;
  readonly label: string;
  readonly fields?: readonly Field[];
  /** Why this person cannot do it now, in plain words; null when they can. The contract has the last word. */
  readonly cannot: (inst: Instance<D>, me: Me, now: number) => string | null;
  readonly move: (inst: Instance<D>, me: Me, now: number, input: Record<string, unknown>) => Move<D>;
};

export type StepSpec = {
  /** The name of the stop on the line. */
  readonly stop: string;
  readonly by: string;
  /** Milliseconds after the start. */
  readonly at: number;
  /** "open", or the name of an action. */
  readonly act: string;
  readonly input?: Record<string, unknown>;
  /** What is said while it waits for a block, and once it is in one. `{block}` is its block. */
  readonly says: string;
  readonly then: string;
  /** The contract is expected to refuse this. */
  readonly refused?: boolean;
  /** Made against the contract as it was one step earlier: the network refuses it, the contract is never asked. */
  readonly stale?: boolean;
  /** The day this step is measured against, if not the ending's own. */
  readonly ref?: { readonly at: number; readonly name: string };
};

export type EndingSpec = {
  readonly id: string;
  readonly label: string;
  /** The amber mark on the line. */
  readonly tick?: { readonly at: number; readonly label: string; readonly name: string };
  readonly steps: readonly StepSpec[];
};

/** A line said to whoever looks: text, and moments the page writes in the reader's own time. */
export type Say = readonly (string | { readonly at: number })[];

/**
 * What a kind needs to speak to the one who looks at a contract: whether a
 * key or an address is theirs, what to call somebody else ("@ben" when that
 * is known, else a short address), and how an amount is written ("₳5",
 * "1 BBK").
 */
export type Teller = {
  readonly me: (key: string | null, address?: Address | null) => boolean;
  readonly name: (key: string | null, address?: Address | null) => string;
  readonly amount: (token: Token, quantity: bigint) => string;
  /** What lies in a value beside the ADA the network wants there: "1 BBK", "1 Sea atlas and ₳500". */
  readonly things: (value: Value) => string;
};

/** How a contract ended: the step that emptied it, who made it, and the contract as it was just before. */
export type Ended<D> = { readonly action: string; readonly by: Me; readonly datum: D; readonly value: Value };

export type Party = { readonly role: string; readonly initial: string; readonly name: string; readonly short: string; readonly side: "left" | "right" };

export type WhoRow = { readonly what: string; readonly who: string; readonly only?: boolean; readonly checks: string; readonly goes: string };

export type Kind<D = unknown> = {
  /** The `c` in /contracts?c=… */
  readonly id: string;
  /** The Aiken module: contracts/validators/<module>.ak, validator of the same name. */
  readonly module: string;
  /** The name of the type its terms are written in, in that module. */
  readonly terms: string;
  /** How many actions its `Action` type has. */
  readonly cases: number;
  readonly title: string;
  readonly summary: string;
  readonly tags: readonly string[];
  readonly button: string;
  readonly example: Rich;
  readonly other: string;
  /** Which small picture the card shows. */
  readonly picture: string;
  readonly codeNote: string;
  readonly who: { readonly rows: readonly WhoRow[]; readonly notes: readonly { readonly title: string; readonly text: string }[] };
  readonly parties: readonly Party[];
  readonly fields: readonly Field[];
  readonly datumData: (datum: D) => Data;
  /** The validator, again. Throws `Crash` where it would stop. */
  readonly check: (datum: D, action: Data, own: OutRef, tx: Tx) => boolean;
  /** Terms as a person gave them → the terms and the value that go to the contract's address. */
  readonly open: (terms: Record<string, unknown>, me: Me, now: number) => { readonly datum: D; readonly value: Value };
  readonly actions: readonly ActionDef<D>[];
  readonly roles: (datum: D) => readonly Role[];
  readonly facts: (inst: Instance<D>) => readonly Fact[];
  /**
   * Once it is over: what happened, in one plain line, for the one who
   * looks ("You bought 1 BBK for ₳5." / "@ben bought it for ₳5. You were
   * paid ₳5."). One for every way the contract can end.
   */
  readonly outcome: (end: Ended<D>, tell: Teller) => string;
  /** While it is open: where it stands for the one who looks, and what it waits for, in one plain line. */
  readonly standing: (inst: Instance<D>, tell: Teller, now: number) => Say;
  /** For the preview: the terms of the example, and what each role starts with. */
  readonly example_terms: (cast: Record<string, Me>, start: number) => Record<string, unknown>;
  readonly starts: Readonly<Record<string, Readonly<Record<string, bigint>>>>;
  readonly endings: readonly EndingSpec[];
};

// --- what the builders share -----------------------------------------------------------------

/** What lies beside a token: the network wants about this much ADA in every output. */
export const BESIDE = 2_000_000n;

/** How long a transaction stays good once made. */
export const GOOD_FOR = 10 * 60_000;

export const SECOND = 1000;
export const MINUTE = 60 * SECOND;
export const HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

export const refuse = (message: string, field?: string): never => {
  throw new CardafinError("INVALID_REQUEST", message, field ? { field } : undefined);
};

const NO_DATUM: Datum = { kind: "none" };

/** An output that says for which contract it is, so one payment never counts for two. */
export const paid = (to: Address, value: Value, own: OutRef): Output => ({ address: to, value, datum: { kind: "inline", data: outRefData(own) }, referenceScript: null });

/** An output of the sender's own: what they take out, where they say. */
export const kept = (to: Address, value: Value): Output => ({ address: to, value, datum: NO_DATUM, referenceScript: null });

/** The contract, going on. */
export const stays = <D>(inst: Instance<D>, data: Data, value: Value): Output => ({ address: inst.script, value, datum: { kind: "inline", data }, referenceScript: null });

/** So much of one token, with ADA beside it when it is not ADA itself. */
export const amountOf = (token: Token, quantity: bigint): Value => (token.policy === "" ? valueOf({ lovelace: quantity }) : valueOf({ lovelace: BESIDE, [token.policy + token.name]: quantity }));

/**
 * The transaction around a move: the contract as one input, the sender's own
 * coins as another, a signature, and the time it counts. `until` cuts the
 * time short so a rule that says "before" can be met; `late` leaves the
 * far side open, as it must be for nothing but "after".
 */
export function around<D>(inst: Instance<D>, me: Me, now: number, outputs: readonly Output[], opts: { before?: bigint } = {}): Tx {
  const self: Input = { ref: inst.own, output: { address: inst.script, value: inst.value, datum: NO_DATUM, referenceScript: null } };
  const mine: Input = { ref: { txId: "ee".repeat(32), index: 0 }, output: kept(me.address, valueOf({ lovelace: 5_000_000n })) };
  const end = now + GOOD_FOR;
  const to = opts.before !== undefined && BigInt(now) < opts.before && BigInt(end) > opts.before ? Number(opts.before) : end;
  return { inputs: [self, mine], outputs, from: now, to, signatories: [me.key] };
}

// --- reading what a person typed -------------------------------------------------------------

export function wholeOf(raw: unknown, field: string, { min = 1n, max = 10n ** 18n }: { min?: bigint; max?: bigint } = {}): bigint {
  const text = typeof raw === "number" && Number.isSafeInteger(raw) ? String(raw) : raw;
  if (typeof text === "string" && /^[0-9]{1,19}$/.test(text)) {
    const n = BigInt(text);
    if (n >= min && n <= max) return n;
  }
  return refuse(`${field} is a whole number, ${min} or more`, field);
}

export function unitIn(raw: unknown, field: string): string {
  if (raw === "lovelace") return raw;
  if (typeof raw === "string" && /^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/.test(raw)) return raw;
  return refuse(`${field} names ADA ("lovelace") or a token (its policy and name, in hex)`, field);
}

/** { unit, quantity } */
export function amountIn(raw: unknown, field: string): { unit: string; quantity: bigint } {
  if (typeof raw !== "object" || raw === null) return refuse(`${field} is { unit, quantity }`, field);
  const r = raw as Record<string, unknown>;
  return { unit: unitIn(r.unit, `${field}.unit`), quantity: wholeOf(r.quantity, `${field}.quantity`) };
}

/** A length of time, in milliseconds: a minute to ten years. */
export function spanIn(raw: unknown, field: string): number {
  return Number(wholeOf(raw, field, { min: BigInt(MINUTE), max: 315_360_000_000n }));
}

/** An address somebody else is paid at, already read into its two halves by the caller. */
export function addressIn(raw: unknown, field: string): Address {
  const a = raw as Partial<Address> | null;
  const hash = (c: unknown): boolean => typeof c === "object" && c !== null && ((c as { kind?: unknown }).kind === "key" || (c as { kind?: unknown }).kind === "script") && /^[0-9a-f]{56}$/.test(String((c as { hash?: unknown }).hash));
  if (a && hash(a.payment) && (a.stake === null || hash(a.stake))) return { payment: a.payment!, stake: a.stake ?? null };
  return refuse(`${field} is an address`, field);
}

export function keyOf(address: Address, field: string): string {
  if (address.payment.kind !== "key") return refuse(`${field} is a person's address, not a contract's`, field);
  return address.payment.hash;
}

/** What is put in: the thing, and the ADA the network wants beside it. */
export function putIn(thing: { unit: string; quantity: bigint }): Value {
  return thing.unit === "lovelace" ? valueOf({ lovelace: thing.quantity + BESIDE }) : valueOf({ lovelace: BESIDE, [thing.unit]: thing.quantity });
}
