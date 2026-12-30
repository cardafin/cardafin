// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// contracts/lib/ledger.ak, again, in TypeScript: what a contract sees of a
// transaction, and the few questions the contracts ask of it. Function for
// function the same, so that a rule here refuses exactly what the validator
// on the network refuses. `vectors.ts` writes Aiken tests out of the cases
// this file is tested with, and `aiken check` runs them against the real
// thing.
//
// Where the Aiken has `expect` and the validator would stop, this throws
// `Crash`; `verdict` turns that into a refusal, as the network does.

import type { Data } from "./data.ts";
import { bool, bytes, constr, int, list, map, NONE, sameData, some } from "./data.ts";

export type Credential = { readonly kind: "key" | "script"; readonly hash: string };
export type Address = { readonly payment: Credential; readonly stake: Credential | null };

/** One kind of token. ADA is the one without a policy and without a name. */
export type Token = { readonly policy: string; readonly name: string };
export const ADA: Token = { policy: "", name: "" };

/** In the order the network keeps: ADA first, then by policy, then by name. */
export type Value = readonly (readonly [string, readonly (readonly [string, bigint])[]])[];

export type Datum = { readonly kind: "none" } | { readonly kind: "hash"; readonly hash: string } | { readonly kind: "inline"; readonly data: Data };
export type Output = { readonly address: Address; readonly value: Value; readonly datum: Datum; readonly referenceScript: string | null };
export type OutRef = { readonly txId: string; readonly index: number };
export type Input = { readonly ref: OutRef; readonly output: Output };

/** `from` and `to` are milliseconds; null is "no limit on that side". */
export type Tx = {
  readonly inputs: readonly Input[];
  readonly outputs: readonly Output[];
  readonly from: number | null;
  readonly to: number | null;
  readonly signatories: readonly string[];
};

export class Crash extends Error {}

function expect(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Crash(what);
}

export type Verdict = "yes" | "no" | "crash";

/** What the validator would say: yes, no, or it stops (which the network also reads as no). */
export function verdict(check: () => boolean): Verdict {
  try {
    return check() ? "yes" : "no";
  } catch (error) {
    if (error instanceof Crash) return "crash";
    throw error;
  }
}

// --- the questions ---------------------------------------------------------------------------

export function quantity(value: Value, policy: string, name: string): bigint {
  for (const [p, tokens] of value) {
    if (p !== policy) continue;
    for (const [n, q] of tokens) if (n === name) return q;
    return 0n;
  }
  return 0n;
}

export const has = <T>(items: readonly T[], x: T): boolean => items.includes(x);

/** All of it happens before `day`. */
export const before = (self: Tx, day: bigint): boolean => self.to !== null && BigInt(self.to) <= day;

/** All of it happens on `day` or later. */
export const after = (self: Tx, day: bigint): boolean => self.from !== null && BigInt(self.from) >= day;

const sameCredential = (a: Credential | null, b: Credential | null): boolean => (a === null || b === null ? a === b : a.kind === b.kind && a.hash === b.hash);
export const sameAddress = (a: Address, b: Address): boolean => sameCredential(a.payment, b.payment) && sameCredential(a.stake, b.stake);
export const sameToken = (a: Token, b: Token): boolean => a.policy === b.policy && a.name === b.name;

export function sameValue(a: Value, b: Value): boolean {
  return a.length === b.length && a.every(([p, names], i) => p === b[i]![0] && names.length === b[i]![1].length && names.every(([n, q], j) => n === b[i]![1][j]![0] && q === b[i]![1][j]![1]));
}

const marked = (o: Output, own: OutRef): boolean => o.datum.kind === "inline" && sameData(o.datum.data, outRefData(own));

/** Somebody gets so much of it, in an output that says for which contract it is, with nothing tied to it. */
export function gets(self: Tx, who: Address, token: Token, amount: bigint, own: OutRef): boolean {
  return self.outputs.some((o) => sameAddress(o.address, who) && marked(o, own) && o.referenceScript === null && onlyOf(o.value, token) && ofToken(o.value, token) >= amount);
}

/** This token and ADA, which no output is without, and no other. */
function onlyOf(value: Value, token: Token): boolean {
  expect(value.length > 0 && value[0]![0] === "", "a value starts with its ADA");
  const tokens = value.slice(1);
  if (tokens.length === 0) return true;
  if (tokens.length === 1 && tokens[0]![1].length === 1) return tokens[0]![0] === token.policy && tokens[0]![1][0]![0] === token.name;
  return false;
}

export const ofToken = (value: Value, token: Token): bigint => quantity(value, token.policy, token.name);

/** The same with everything there is: every token, however many, and all of the ADA. */
export function getsAll(self: Tx, who: Address, all: Value, own: OutRef): boolean {
  return self.outputs.some((o) => sameAddress(o.address, who) && marked(o, own) && o.referenceScript === null && holds(o.value, all));
}

function adaFirst(value: Value): bigint {
  const first = value[0];
  expect(first !== undefined && first[0] === "" && first[1].length === 1 && first[1][0]![0] === "", "a value starts with its ADA");
  return first[1][0]![1];
}

/** Exactly these tokens, and at least this much ADA. */
export function holds(value: Value, wanted: Value): boolean {
  const hasAda = adaFirst(value);
  const wantsAda = adaFirst(wanted);
  return hasAda >= wantsAda && sameValue(value.slice(1), wanted.slice(1));
}

const isHash = (c: Credential): boolean => c.hash.length === 56;

/** An address the network can pay, and not the contract's own. */
export function payable(who: Address, now: Output): boolean {
  return isHash(who.payment) && !sameCredential(who.payment, now.address.payment) && (who.stake === null || isHash(who.stake));
}

/** From a moment to ten years. */
export const aStep = (step: bigint): boolean => step > 0n && step <= 315_360_000_000n;

/** `day` is no further away than anybody lives. */
export const inSight = (self: Tx, day: bigint): boolean => after(self, day - 1_576_800_000_000n);

/** As long as a key is. */
export const aKey = (key: string): boolean => key.length === 56;

/** Nothing in it but ADA and these two. */
export function nothingElse(value: Value, a: Token, b: Token): boolean {
  return value.every(([policy, names]) => policy === "" || names.every(([name]) => (policy === a.policy && name === a.name) || (policy === b.policy && name === b.name)));
}

/** The contract as it is now. */
export function here(inputs: readonly Input[], own: OutRef): Output {
  const found = inputs.find((i) => i.ref.txId === own.txId && i.ref.index === own.index);
  expect(found !== undefined, "the contract is one of the inputs");
  return found.output;
}

const at = (outputs: readonly Output[], address: Address): Output[] => outputs.filter((o) => sameAddress(o.address, address));

/** It goes on in one output, with these tokens in it and no other. And it is the only one of its kind in the transaction. */
export function goesOn(self: Tx, now: Output, state: Data, value: Value): boolean {
  const next = at(self.outputs, now.address);
  expect(next.length === 1, "it goes on in one output");
  return (
    self.inputs.filter((i) => sameAddress(i.output.address, now.address)).length === 1 &&
    next[0]!.datum.kind === "inline" &&
    sameData(next[0]!.datum.data, state) &&
    holds(next[0]!.value, value) &&
    next[0]!.referenceScript === null
  );
}

/** And not more ADA than that. */
export function sameAda(self: Tx, now: Output, value: Value): boolean {
  const next = at(self.outputs, now.address);
  expect(next.length === 1, "it goes on in one output");
  return quantity(next[0]!.value, "", "") === quantity(value, "", "");
}

/** The same, with so much more of one token in it, or less. Nothing of which there is none. */
export function add(value: Value, token: Token, more: bigint): Value {
  if (value.length === 0) return [[token.policy, [[token.name, more]]]];
  const [[policy, names], ...rest] = value as [Value[number], ...Value[number][]];
  if (policy === token.policy) {
    const left = addName(names, token.name, more);
    return left.length === 0 ? rest : [[policy, left], ...rest];
  }
  if (token.policy < policy) return [[token.policy, [[token.name, more]]], ...value];
  return [[policy, names], ...add(rest, token, more)];
}

function addName(names: readonly (readonly [string, bigint])[], name: string, more: bigint): (readonly [string, bigint])[] {
  if (names.length === 0) return [[name, more]];
  const [[n, q], ...rest] = names as [readonly [string, bigint], ...(readonly [string, bigint])[]];
  if (n === name) return q + more === 0n ? rest : [[n, q + more], ...rest];
  if (name < n) return [[name, more], ...names];
  return [[n, q], ...addName(rest, name, more)];
}

// --- values, as the rest of cardafin writes them ----------------------------------------------

/** { lovelace, "<policy><name>" } → a Value. There is always an ADA entry, as in every output. */
export function valueOf(assets: Readonly<Record<string, bigint>>): Value {
  let value: Value = [["", [["", assets.lovelace ?? 0n]]]];
  for (const unit of Object.keys(assets).sort()) {
    if (unit === "lovelace" || assets[unit] === 0n) continue;
    value = add(value, tokenOf(unit), assets[unit]!);
  }
  return value;
}

export function assetsOf(value: Value): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const [policy, names] of value) for (const [name, q] of names) out[unitOf({ policy, name })] = (out[unitOf({ policy, name })] ?? 0n) + q;
  return out;
}

export const tokenOf = (unit: string): Token => (unit === "lovelace" ? ADA : { policy: unit.slice(0, 56), name: unit.slice(56) });
export const unitOf = (token: Token): string => (token.policy === "" ? "lovelace" : token.policy + token.name);

/** a + b, token by token. */
export function plus(a: Value, b: Value): Value {
  const out = assetsOf(a);
  for (const [unit, q] of Object.entries(assetsOf(b))) out[unit] = (out[unit] ?? 0n) + q;
  return valueOf(out);
}

/** a − b. Entries may go below nothing: that is how a debt is read. */
export function minus(a: Value, b: Value): Value {
  const out = assetsOf(a);
  for (const [unit, q] of Object.entries(assetsOf(b))) out[unit] = (out[unit] ?? 0n) - q;
  return valueOf(out);
}

// --- as Plutus Data, field for field as ledger.ak declares them --------------------------------

const credentialData = (c: Credential): Data => constr(c.kind === "key" ? 0 : 1, bytes(c.hash));
export const addressData = (a: Address): Data => constr(0, credentialData(a.payment), a.stake === null ? NONE : some(constr(0, credentialData(a.stake))));
export const tokenData = (t: Token): Data => constr(0, bytes(t.policy), bytes(t.name));
export const valueData = (v: Value): Data => map(v.map(([p, names]) => [bytes(p), map(names.map(([n, q]) => [bytes(n), int(q)] as const))] as const));
export const outRefData = (r: OutRef): Data => constr(0, bytes(r.txId), int(r.index));
const datumData = (d: Datum): Data => (d.kind === "none" ? constr(0) : d.kind === "hash" ? constr(1, bytes(d.hash)) : constr(2, d.data));
const outputData = (o: Output): Data => constr(0, addressData(o.address), valueData(o.value), datumData(o.datum), o.referenceScript === null ? NONE : some(bytes(o.referenceScript)));
const inputData = (i: Input): Data => constr(0, outRefData(i.ref), outputData(i.output));

/** The sixteen fields of a Plutus V3 transaction; those no contract here looks at are empty. */
export function txData(tx: Tx): Data {
  const edge = (t: number | null, open: number, inclusive: boolean): Data => constr(0, t === null ? constr(open) : constr(1, int(t)), bool(inclusive));
  return constr(
    0,
    list(tx.inputs.map(inputData)),
    list([]),
    list(tx.outputs.map(outputData)),
    int(0),
    map([]),
    list([]),
    map([]),
    constr(0, edge(tx.from, 0, true), edge(tx.to, 2, tx.to === null)),
    list(tx.signatories.map(bytes)),
    map([]),
    map([]),
    bytes("00".repeat(32)),
    map([]),
    list([]),
    NONE,
    NONE,
  );
}

// --- and back, for what an action carries. Anything not written as the type says stops the validator. ---

export function fieldsOf(d: Data | undefined, index: number, count: number): readonly Data[] {
  expect(d !== undefined && "constr" in d && d.constr === index && d.fields.length === count, "not written as its type says");
  return d.fields;
}

export function readInt(d: Data | undefined): bigint {
  expect(d !== undefined && "int" in d, "a number");
  return d.int;
}

export function readBytes(d: Data | undefined): string {
  expect(d !== undefined && "bytes" in d, "bytes");
  return d.bytes;
}

function readCredential(d: Data | undefined): Credential {
  expect(d !== undefined && "constr" in d && d.constr <= 1 && d.fields.length === 1, "a credential");
  return { kind: d.constr === 0 ? "key" : "script", hash: readBytes(d.fields[0]) };
}

/** Pointers, which nobody uses and no contract here pays, are read as an address nobody can be paid at. */
export function readAddress(d: Data | undefined): Address {
  const [payment, stake] = fieldsOf(d, 0, 2);
  expect(stake !== undefined && "constr" in stake && stake.constr <= 1, "an optional stake part");
  if (stake.constr === 1) return { payment: readCredential(payment), stake: null };
  const inline = fieldsOf(stake, 0, 1)[0];
  return { payment: readCredential(payment), stake: readCredential(fieldsOf(inline, 0, 1)[0]) };
}
