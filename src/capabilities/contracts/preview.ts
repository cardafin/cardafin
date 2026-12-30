// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The endings the page plays, and the one place a move is settled: who paid
// what, who has what afterwards. Nothing here is on a network. The people
// are made up, the clock is the one written into the example, and every step
// is put to the contract's own rule before anything changes hands.

import type { Data } from "./data.ts";
import { some } from "./data.ts";
import type { EndingSpec, Instance, Kind, Me, Move } from "./kind.ts";
import { BESIDE, DAY, HOUR, MINUTE, SECOND } from "./kind.ts";
import type { Address, OutRef, Tx, Value, Verdict } from "./ledger.ts";
import { assetsOf, minus, plus, sameAddress, valueOf, verdict } from "./ledger.ts";

/** When every example begins, and the block that is then. A block comes about every 20 seconds. */
export const START = Date.UTC(2026, 11, 22, 18, 0, 0);
export const FIRST_BLOCK = 41_200;
export const BLOCK_MS = 20 * SECOND;

/** A stand-in for the contract's address: the examples and the test cases do not change when the code does. */
export const EXAMPLE_SCRIPT: Address = { payment: { kind: "script", hash: "5c".repeat(28) }, stake: null };

const NOTHING: Value = valueOf({});

export const blockAt = (at: number): number => FIRST_BLOCK + Math.floor((at - START) / BLOCK_MS);

/** The made-up people of a kind's examples: its parties, and somebody who is none of them. */
export function castOf(kind: Kind): Record<string, Me> {
  const cast: Record<string, Me> = {};
  [...kind.parties.map((p) => p.role), "anybody"].forEach((role, i) => {
    const byte = (0xa1 + i).toString(16);
    cast[role] = { key: byte.repeat(28), address: { payment: { kind: "key", hash: byte.repeat(28) }, stake: { kind: "key", hash: (0xb1 + i).toString(16).repeat(28) } } };
  });
  return cast;
}

const ownOf = (n: number): OutRef => ({ txId: (0x10 + n).toString(16).padStart(2, "0").repeat(32), index: 0 });

/**
 * What a move does to everybody's pocket. Every output that is not the
 * contract's is somebody's gain; whoever sends the transaction brings what is
 * missing, or keeps what is over.
 */
export function settle<D>(inst: Instance<D>, move: Move<D>): { gains: { address: Address; value: Value }[]; sender: Value } {
  const gains: { address: Address; value: Value }[] = [];
  let out = move.next ? move.next.value : NOTHING;
  for (const o of move.tx.outputs) {
    if (sameAddress(o.address, inst.script)) continue;
    out = plus(out, o.value);
    const known = gains.find((g) => sameAddress(g.address, o.address));
    if (known) known.value = plus(known.value, o.value);
    else gains.push({ address: o.address, value: o.value });
  }
  return { gains, sender: minus(out, inst.value) };
}

export function span(ms: number): string {
  const say = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (ms >= DAY) return say(Math.round(ms / DAY), "day");
  if (ms >= HOUR) return say(Math.round(ms / HOUR), "hour");
  if (ms >= MINUTE) return say(Math.round(ms / MINUTE), "minute");
  return say(Math.round(ms / SECOND), "second");
}

export type Chip = { readonly unit: string; readonly quantity: string };

export type Played = {
  readonly stop: string;
  readonly by: string;
  readonly act: string;
  readonly at: number;
  readonly block: number;
  /** "7 days left", "9 seconds after the end". */
  readonly clock: string | null;
  readonly verdict: Verdict | "stale";
  /** The contract, or the network, said no. Nothing moved. */
  readonly refused: boolean;
  /** The step went as the ending says it should. */
  readonly asExpected: boolean;
  readonly says: string;
  readonly then: string;
  readonly holdings: Readonly<Record<string, readonly Chip[]>>;
  /** What lies in the contract after the step; null when there is no contract (any more). */
  readonly contract: readonly Chip[] | null;
  readonly moved: readonly { readonly unit: string; readonly quantity: string; readonly from: string; readonly to: string }[];
  /** What the validator is asked, for the Aiken test of this step. Absent where it is never asked. */
  readonly asked?: { readonly datum: Data; readonly terms: unknown; readonly action: Data; readonly own: OutRef; readonly tx: Tx };
};

export type PlayedEnding = { readonly id: string; readonly label: string; readonly start: number; readonly tick: { at: number; block: number; label: string } | null; readonly steps: readonly Played[] };

/** One step somebody asks for outside the written endings: the same people, their own order. */
export type AskedStep = { readonly by: string; readonly at: number; readonly act: string; readonly input?: Record<string, unknown>; readonly stale?: boolean };

export function play<D>(kind: Kind<D>, ending: EndingSpec): PlayedEnding {
  const cast = castOf(kind as Kind);
  const opener = ending.steps[0]!.by;
  const pockets = new Map<string, Value>();
  for (const role of Object.keys(cast)) pockets.set(role, valueOf({ ...(kind.starts[role] ?? {}), lovelace: (kind.starts[role]?.lovelace ?? 0n) + (role === opener ? BESIDE : 0n) }));
  // The ADA that lies beside what was put in travels with it and is not part of the story: it is left out of what is shown.
  let beside: string = opener;
  let inst: Instance<D> | null = null;
  let earlier: Instance<D> | null = null;
  const roleAt = (address: Address): string => Object.keys(cast).find((r) => sameAddress(cast[r]!.address, address)) ?? "anybody";
  const shown = (holder: string, value: Value): Chip[] => {
    const assets = assetsOf(value);
    if (beside === holder) assets.lovelace = (assets.lovelace ?? 0n) - BESIDE;
    return Object.entries(assets).filter(([, q]) => q > 0n).map(([unit, q]) => ({ unit, quantity: q.toString() }));
  };
  const picture = (): { holdings: Record<string, Chip[]>; contract: Chip[] | null } => ({
    holdings: Object.fromEntries(kind.parties.map((p) => [p.role, shown(p.role, pockets.get(p.role)!)])),
    contract: inst ? shown("contract", inst.value) : null,
  });

  const steps: Played[] = [];
  ending.steps.forEach((step, n) => {
    const at = START + step.at;
    const me = cast[step.by]!;
    const was = picture();
    let said: Verdict | "stale" = "yes";
    let asked: Played["asked"];
    if (step.act === "open") {
      const { datum, value } = kind.open(kind.example_terms(cast, START), me, at);
      pockets.set(step.by, minus(pockets.get(step.by)!, value));
      inst = { own: ownOf(n), script: EXAMPLE_SCRIPT, datum, value };
      beside = "contract";
    } else {
      const on: Instance<D> | null = step.stale ? earlier : inst;
      if (!on) throw new Error(`${kind.id}/${ending.id}: step ${n} has no contract to act on`);
      const action = kind.actions.find((a) => a.name === step.act);
      if (!action) throw new Error(`${kind.id}/${ending.id}: no action "${step.act}"`);
      const move = action.move(on, me, at, step.input ?? {});
      if (step.stale) said = "stale";
      else {
        asked = { datum: some(kind.datumData(on.datum)), terms: on.datum, action: move.action, own: on.own, tx: move.tx };
        said = verdict(() => kind.check(on.datum, move.action, on.own, move.tx));
      }
      if (said === "yes") {
        const { gains, sender } = settle(on, move);
        for (const g of gains) pockets.set(roleAt(g.address), plus(pockets.get(roleAt(g.address))!, g.value));
        pockets.set(step.by, minus(pockets.get(step.by)!, sender));
        earlier = on;
        if (move.next) inst = { own: ownOf(n), script: on.script, datum: move.next.datum, value: move.next.value };
        else {
          inst = null;
          beside = move.rest ? roleAt(move.rest) : step.by;
        }
      }
    }
    const now = picture();
    const ref = step.ref ?? (ending.tick ? { at: ending.tick.at, name: ending.tick.name } : null);
    steps.push({
      stop: step.stop,
      by: step.by,
      act: step.act,
      at,
      block: blockAt(at),
      clock: ref === null ? null : ref.at >= step.at ? `${span(ref.at - step.at)} left` : `${span(step.at - ref.at)} after ${ref.name}`,
      verdict: said,
      refused: said !== "yes",
      asExpected: (said === "yes") === !(step.refused || step.stale),
      says: step.says,
      then: step.then.replaceAll("{block}", blockAt(at).toLocaleString("en-US")),
      holdings: now.holdings,
      contract: now.contract,
      moved: movedBetween(was, now),
      ...(asked ? { asked } : {}),
    });
  });
  const tick = ending.tick ? { at: START + ending.tick.at, block: blockAt(START + ending.tick.at), label: ending.tick.label } : null;
  return { id: ending.id, label: ending.label, start: START, tick, steps };
}

type Picture = { holdings: Record<string, readonly Chip[]>; contract: readonly Chip[] | null };

/** What went from whom to whom between two pictures, as the page draws it. */
function movedBetween(was: Picture, now: Picture): Played["moved"] {
  const holders = [...Object.keys(now.holdings), "contract"];
  const have = (p: Picture, holder: string, unit: string): bigint => BigInt((holder === "contract" ? p.contract ?? [] : p.holdings[holder] ?? []).find((c) => c.unit === unit)?.quantity ?? "0");
  const units = new Set(holders.flatMap((hd) => [...(hd === "contract" ? [...(was.contract ?? []), ...(now.contract ?? [])] : [...(was.holdings[hd] ?? []), ...(now.holdings[hd] ?? [])])].map((c) => c.unit)));
  const moved: { unit: string; quantity: string; from: string; to: string }[] = [];
  for (const unit of units) {
    const lost = holders.map((hd) => ({ hd, n: have(was, hd, unit) - have(now, hd, unit) })).filter((x) => x.n > 0n);
    const won = holders.map((hd) => ({ hd, n: have(now, hd, unit) - have(was, hd, unit) })).filter((x) => x.n > 0n);
    for (const w of won) {
      for (const l of lost) {
        if (w.n === 0n || l.n === 0n) continue;
        const n = w.n < l.n ? w.n : l.n;
        moved.push({ unit, quantity: n.toString(), from: l.hd, to: w.hd });
        w.n -= n;
        l.n -= n;
      }
    }
  }
  return moved;
}
