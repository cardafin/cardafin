// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The cases the TypeScript rules are held to, written out as Aiken tests, so
// that `aiken check` puts the very same transactions to the real validators.
//
// Every step of every ending is a case. Around each step the contract
// accepts, the same transaction is bent in the ways somebody might try (no
// signature, a payment left out or made smaller or not marked for this
// contract, the wrong time, another action) and whatever the rule here says
// to that — yes, no, or it stops — the validator has to say too.

import type { Data } from "./data.ts";
import { aikenData, constr } from "./data.ts";
import type { Kind } from "./kind.ts";
import { DAY } from "./kind.ts";
import type { OutRef, Tx, Verdict } from "./ledger.ts";
import { outRefData, txData, verdict } from "./ledger.ts";
import { play } from "./preview.ts";

export type Vector = { readonly name: string; readonly datum: Data; readonly action: Data; readonly own: OutRef; readonly tx: Tx; readonly says: Verdict };

const halve = (tx: Tx, i: number): Tx => ({
  ...tx,
  outputs: tx.outputs.map((o, j) => (j !== i ? o : { ...o, value: o.value.map(([p, names], k) => [p, names.map(([n, q]) => [n, k === o.value.length - 1 ? q / 2n : q] as const)] as const).filter(([, names]) => names.every(([, q]) => q > 0n)) })),
});

/** The ways a transaction is bent. Each returns null where it would change nothing. */
export function bent(tx: Tx, action: Data, actions: number): { how: string; tx: Tx; action: Data }[] {
  const out: { how: string; tx: Tx; action: Data }[] = [];
  out.push({ how: "unsigned", tx: { ...tx, signatories: [] }, action });
  out.push({ how: "a_year_late", tx: { ...tx, from: tx.from! + 365 * DAY, to: tx.to! + 365 * DAY }, action });
  out.push({ how: "a_year_early", tx: { ...tx, from: tx.from! - 365 * DAY, to: tx.to! - 365 * DAY }, action });
  out.push({ how: "any_time", tx: { ...tx, from: null, to: null }, action });
  tx.outputs.forEach((o, i) => {
    out.push({ how: `without_output_${i}`, tx: { ...tx, outputs: tx.outputs.filter((_, j) => j !== i) }, action });
    out.push({ how: `half_in_output_${i}`, tx: halve(tx, i), action });
    if (o.datum.kind === "inline") out.push({ how: `output_${i}_not_marked`, tx: { ...tx, outputs: tx.outputs.map((x, j) => (j === i ? { ...x, datum: { kind: "none" as const } } : x)) }, action });
  });
  if ("constr" in action && action.fields.length === 0) {
    for (let i = 0; i < actions; i++) if (i !== action.constr) out.push({ how: `as_action_${i}`, tx, action: constr(i) });
  }
  return out;
}

const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

export function vectorsOf(kind: Kind): Vector[] {
  const vectors: Vector[] = [];
  for (const ending of kind.endings) {
    play(kind, ending).steps.forEach((step, n) => {
      if (!step.asked) return;
      const { datum, terms, action, own, tx } = step.asked;
      const name = `${slug(ending.id)}_${n}_${slug(step.stop)}`;
      vectors.push({ name, datum, action, own, tx, says: step.verdict as Verdict });
      if (step.verdict !== "yes") return;
      for (const b of bent(tx, action, kind.cases)) {
        vectors.push({ name: `${name}_${b.how}`, datum, action: b.action, own, tx: b.tx, says: verdict(() => kind.check(terms, b.action, own, b.tx)) });
      }
    });
  }
  return vectors;
}

/** contracts/validators/<module>_test.ak */
export function aikenTests(kind: Kind): string {
  const lines = [
    `//// Written by src/capabilities/contracts/vectors.ts out of the endings in kinds/${kind.id}.ts. Not by hand:`,
    "//// change the endings or the rules there, then `npm run contracts:vectors`. Each case is one transaction and",
    "//// what the same rule in TypeScript says to it; the validator has to say the same.",
    "",
    "use aiken/builtin",
    "use ledger.{OutputReference, Transaction}",
    `use ${kind.module}.{Action, ${kind.terms}}`,
    "",
    "fn ask(datum: Data, action: Data, own: Data, tx: Data) -> Bool {",
    `  expect datum: Option<${kind.terms}> = datum`,
    "  expect action: Action = action",
    "  expect own: OutputReference = own",
    "  expect tx: Transaction = tx",
    `  ${kind.module}.${kind.module}.spend(datum, action, own, tx)`,
    "}",
  ];
  for (const v of vectorsOf(kind)) {
    const call = `ask(\n    ${aikenData(v.datum)},\n    ${aikenData(v.action)},\n    ${aikenData(outRefData(v.own))},\n    ${aikenData(txData(v.tx))},\n  )`;
    lines.push("", v.says === "crash" ? `test ${v.name}() fail {\n  ${call}\n}` : `test ${v.name}() {\n  ${v.says === "yes" ? "" : "!"}${call}\n}`);
  }
  return `${lines.join("\n")}\n`;
}
