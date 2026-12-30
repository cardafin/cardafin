// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paid over time: contracts/validators/over_time.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int } from "../data.ts";
import type { Instance, Kind, StepSpec } from "../kind.ts";
import { addressIn, amountIn, amountOf, around, DAY, HOUR, kept, keyOf, putIn, spanIn, stays, wholeOf } from "../kind.ts";
import type { Token } from "../ledger.ts";
import { add, after, fieldsOf, goesOn, has, here, readInt, sameAda, tokenData, tokenOf, unitOf } from "../ledger.ts";
import { ADA_OF, NOTE_NOBODY } from "./common.ts";

export type Stream = {
  readonly giver: string;
  readonly to: string;
  readonly part: bigint;
  readonly paidIn: Token;
  readonly parts: bigint;
  readonly first: bigint;
  readonly every: bigint;
  readonly taken: bigint;
};

const streamData = (s: Stream): Data => constr(0, bytes(s.giver), bytes(s.to), int(s.part), tokenData(s.paidIn), int(s.parts), int(s.first), int(s.every), int(s.taken));

/** How many parts' days have come and are not taken. */
function ripe(s: Stream, now: number): bigint {
  if (BigInt(now) < s.first) return 0n;
  const come = (BigInt(now) - s.first) / s.every + 1n;
  return (come > s.parts ? s.parts : come) - s.taken;
}

const SET_ASIDE: StepSpec = {
  stop: "Set aside",
  by: "giver",
  at: 0,
  act: "open",
  says: "The giver puts ₳300 into the contract: three parts of ₳100, the first in 30 days.",
  then: "It is in block {block}. The money is no longer the giver's. It is the receiver's, part by part.",
};
const take = (stop: string, at: number, count: number, says: string, then: string, more: Partial<StepSpec> = {}): StepSpec => ({ stop, by: "receiver", at, act: "take", input: { parts: count }, says, then, ...more });

export const overtime: Kind<Stream> = {
  id: "overtime",
  module: "over_time",
  terms: "Stream",
  cases: 1,
  title: "Paid over time",
  summary: "Set money aside for somebody now. They can have a part of it from each day on.",
  tags: ["Salary", "Vesting", "Allowance"],
  button: "Set money aside",
  example: ["For example: I set aside ", { b: "₳300" }, " for ", { b: "@sam" }, ", in ", { b: "3 parts" }, " of ", { b: "₳100" }, ", one every ", { b: "30 days" }, ". From its day on, each part is theirs to take."],
  other: "Is it for you? It is in “Yours” once it is made.",
  picture: "drip",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Take what is due", who: "Only the one it is for", only: true, checks: "Their signature, and that the day of every part they take has come. What is not due yet stays, untouched", goes: "Where they say" },
      { what: "Take it back", who: "Nobody", checks: "There is no such rule", goes: "Nowhere" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "It cannot be undone", text: "What is set aside is theirs, day by day. The giver cannot have it back, not even the parts whose day has not come. Set aside only what you mean to give." },
      { title: "No hurry", text: "A part does not lapse. Whoever waits can take several at once, and with the last one everything that is left." },
      { title: "If their wallet is lost", text: "Then nobody can take it, and it stays where it is for ever. The contract knows one key and no other." },
    ],
  },
  parties: [
    { role: "giver", initial: "G", name: "Giver", short: "giver", side: "left" },
    { role: "receiver", initial: "R", name: "Receiver", short: "receiver", side: "right" },
  ],
  fields: [
    { name: "to", label: "For whom", kind: "person" },
    { name: "part", label: "How much each part is", kind: "money" },
    { name: "parts", label: "How many parts", kind: "count", eg: 3 },
    { name: "every", label: "One part every", kind: "span", eg: 30, hint: "The first part is theirs after this long." },
  ],
  datumData: streamData,
  check(stream, action, own, self) {
    const now = here(self.inputs, own);
    const parts = readInt(fieldsOf(action, 0, 1)[0]);
    const taken = stream.taken + parts;
    if (!(has(self.signatories, stream.to) && parts > 0n && stream.taken >= 0n && taken <= stream.parts && after(self, stream.first + (taken - 1n) * stream.every))) return false;
    if (taken === stream.parts) return true;
    const next = add(now.value, stream.paidIn, -parts * stream.part);
    return stream.part > 0n && goesOn(self, now, streamData({ ...stream, taken }), next) && sameAda(self, now, next);
  },
  open(terms, me, now) {
    const each = amountIn(terms.part, "part");
    const count = wholeOf(terms.parts, "parts", { min: 1n, max: 600n });
    const every = spanIn(terms.every, "every");
    return {
      datum: { giver: me.key, to: keyOf(addressIn(terms.to, "to"), "to"), part: each.quantity, paidIn: tokenOf(each.unit), parts: count, first: BigInt(now + every), every: BigInt(every), taken: 0n },
      value: putIn({ unit: each.unit, quantity: each.quantity * count }),
    };
  },
  actions: [
    {
      name: "take",
      label: "Take what is due",
      cannot: (inst, me, now) => (inst.datum.to !== me.key ? "Only the one it is for can take it." : ripe(inst.datum, now) <= 0n ? "The day of the next part has not come." : null),
      move(inst: Instance<Stream>, me, now, input) {
        const s = inst.datum;
        const due = ripe(s, now);
        const count = input.parts === undefined ? (due > 0n ? due : 1n) : wholeOf(input.parts, "parts", { max: 600n });
        const action = constr(0, int(count));
        if (s.taken + count === s.parts) return { action, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address };
        const next = { datum: { ...s, taken: s.taken + count }, value: add(inst.value, s.paidIn, -count * s.part) };
        return { action, tx: around(inst, me, now, [stays(inst, streamData(next.datum), next.value), kept(me.address, amountOf(s.paidIn, count * s.part))]), next };
      },
    },
  ],
  roles: (d) => [
    { role: "giver", key: d.giver, address: null },
    { role: "receiver", key: d.to, address: null },
  ],
  facts: (inst) => [
    { label: "Each part", amount: { unit: unitOf(inst.datum.paidIn), quantity: inst.datum.part } },
    { label: "Parts taken", text: `${inst.datum.taken} of ${inst.datum.parts}` },
    { label: "The day of the next part", at: Number(inst.datum.first + inst.datum.taken * inst.datum.every) },
    { label: "One part every", span: Number(inst.datum.every) },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const all = tell.amount(d.paidIn, d.parts * d.part);
    if (tell.me(d.to)) return `You took the last part. You were paid ${all} in all.`;
    return `${tell.name(d.to)} took the last part: ${all} in all.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const next = { at: Number(d.first + d.taken * d.every) };
    if (tell.me(d.to)) return ripe(d, now) > 0n ? ["A part is due. You can take it."] : ["You can take the next part after ", next, "."];
    return [`${d.taken} of ${d.parts} parts are taken. The next can be taken after `, next, "."];
  },
  example_terms: (cast) => ({ to: cast.receiver!.address, part: { unit: "lovelace", quantity: ADA_OF(100).toString() }, parts: 3, every: 30 * DAY }),
  starts: { giver: { lovelace: ADA_OF(300) } },
  endings: [
    {
      id: "each",
      label: "Each part as it comes",
      steps: [
        SET_ASIDE,
        take("Part 1", 30 * DAY + HOUR, 1, "The day of the first part has come. The receiver signs and takes ₳100.", "It is in block {block}. ₳200 stays in the contract for the days to come."),
        take("Part 2", 60 * DAY + HOUR, 1, "Thirty days on, the second part is due. The receiver takes it.", "It is in block {block}. ₳100 is left."),
        take("Part 3", 90 * DAY + HOUR, 1, "The last part. With it the receiver takes everything that is left.", "It is in block {block}. The receiver has all ₳300 and the contract is empty."),
      ],
    },
    {
      id: "wait",
      label: "They wait and take it all",
      tick: { at: 90 * DAY, label: "Day of part 3", name: "its day" },
      steps: [SET_ASIDE, take("All of it", 95 * DAY, 3, "The receiver never came for a part. Nothing lapsed: now all three are due, and they take them at once.", "It is in block {block}. The receiver has all ₳300.")],
    },
    {
      id: "early",
      label: "They come too early",
      tick: { at: 30 * DAY, label: "Day of part 1", name: "its day" },
      steps: [
        SET_ASIDE,
        take("Too early", 10 * DAY, 1, "After ten days the receiver tries to take the first part.", "The contract refuses it: the day has not come. Nothing moved.", { refused: true }),
        take("Part 1", 31 * DAY, 1, "A day after the first part is due, the receiver tries again.", "It is in block {block}. The receiver has ₳100, and ₳200 waits for its days."),
      ],
    },
    {
      id: "giver",
      label: "The giver wants it back",
      steps: [
        SET_ASIDE,
        { stop: "The giver tries", by: "giver", at: 5 * DAY, act: "take", input: { parts: 3 }, refused: true, says: "The giver has second thoughts and tries to take the money out again.", then: "The contract refuses it. Only the receiver's signature counts, and only for what is due." },
        take("Part 1", 30 * DAY + HOUR, 1, "The day of the first part has come. The receiver takes ₳100.", "It is in block {block}. It went as it was set down, whatever the giver thought later."),
      ],
    },
  ],
};
