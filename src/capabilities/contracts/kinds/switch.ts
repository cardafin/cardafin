// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Dead man's switch: contracts/validators/switch.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int } from "../data.ts";
import type { Kind, StepSpec } from "../kind.ts";
import { addressIn, amountIn, around, BESIDE, DAY, kept, keyOf, paid, refuse, SECOND, spanIn, stays } from "../kind.ts";
import type { Address } from "../ledger.ts";
import { addressData, after, getsAll, has, here, payable, valueOf } from "../ledger.ts";
import { ADA_OF, caseOf, NOTE_NOBODY, SEA_ATLAS } from "./common.ts";

export type Switch = { readonly owner: string; readonly to: Address; readonly every: bigint; readonly until: bigint };

const switchData = (s: Switch): Data => constr(0, bytes(s.owner), addressData(s.to), int(s.every), int(s.until));

const OWNER: Data = constr(0);
const PASS_ON: Data = constr(1);

const PUT_IN: StepSpec = {
  stop: "Put in",
  by: "owner",
  at: 0,
  act: "open",
  says: "The owner puts Sea atlas and ₳500 into the contract, for the heir, and has 90 days to be heard from.",
  then: "It is in block {block}. It is still the owner's: with their signature they can do with it as they like.",
};
const here_i_am = (n: number, at: number): StepSpec => ({
  stop: "Still here",
  by: "owner",
  at,
  act: "still-here",
  says: "The owner signs to say they are still here. Nothing moves; the day is set 90 days on.",
  then: `It is in block {block}. The contract waits ${n === 1 ? "another" : "yet another"} 90 days.`,
});

export const deadSwitch: Kind<Switch> = {
  id: "switch",
  module: "switch",
  terms: "Switch",
  cases: 2,
  title: "Dead man’s switch",
  summary: "What you put in goes to those you choose, by itself, when nobody hears from you any more.",
  tags: ["Inheritance", "Will", "Leverage"],
  button: "Set one up",
  example: ["For example: I put in ", { b: "my sea atlas" }, " and ", { b: "₳500" }, " for ", { b: "@kim" }, ". Every ", { b: "90 days" }, " I say that I am still here. If I do not, it is theirs."],
  other: "Is it for you? There is nothing to do. It comes by itself.",
  picture: "pulse",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Say “I am still here”", who: "Only the owner", only: true, checks: "The owner's signature", goes: "Nothing moves. The day is set further on" },
      { what: "Take it out, or put more in", who: "Only the owner", only: true, checks: "The owner's signature", goes: "Where the owner says" },
      { what: "Pass it on", who: "Anybody", checks: "The day is over and nothing was heard of the owner", goes: "Only to the one it is for, all of it" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "It is yours until the day", text: "With your signature you can do anything: take it all out, put more in, choose somebody else. Nobody else can do anything before the day." },
      { title: "One person each", text: "A switch passes everything in it on to one address. For several people, make one for each." },
      { title: "What a contract cannot know", text: "Whether you are well. It knows one thing: whether your wallet signed before the day. If you forget, it is passed on." },
    ],
  },
  parties: [
    { role: "owner", initial: "O", name: "Owner", short: "owner", side: "left" },
    { role: "heir", initial: "H", name: "Heir", short: "heir", side: "right" },
  ],
  fields: [
    { name: "thing", label: "A token you put in", kind: "thing", optional: true },
    { name: "money", label: "Money you put in", kind: "money", optional: true },
    { name: "to", label: "For whom", kind: "person" },
    { name: "every", label: "You are heard from every", kind: "span", eg: 90 },
  ],
  datumData: switchData,
  check(terms, action, own, self) {
    const now = here(self.inputs, own);
    if (caseOf(action, 2).index === 0) return has(self.signatories, terms.owner);
    return after(self, terms.until) && payable(terms.to, now) && getsAll(self, terms.to, now.value, own);
  },
  open(terms, me, now) {
    const assets: Record<string, bigint> = { lovelace: BESIDE };
    for (const field of ["thing", "money"] as const) {
      if (terms[field] === undefined || terms[field] === null) continue;
      const a = amountIn(terms[field], field);
      assets[a.unit] = (assets[a.unit] ?? 0n) + a.quantity;
    }
    if (Object.keys(assets).length === 1 && assets.lovelace === BESIDE) refuse("put something in: a token, money, or both", "thing");
    const to = addressIn(terms.to, "to");
    keyOf(to, "to");
    const every = spanIn(terms.every, "every");
    return { datum: { owner: me.key, to, every: BigInt(every), until: BigInt(now + every) }, value: valueOf(assets) };
  },
  actions: [
    {
      name: "still-here",
      label: "I am still here",
      cannot: (inst, me) => (inst.datum.owner === me.key ? null : "Only the owner can say that."),
      move(inst, me, now) {
        const next = { datum: { ...inst.datum, until: BigInt(now) + inst.datum.every }, value: inst.value };
        return { action: OWNER, tx: around(inst, me, now, [stays(inst, switchData(next.datum), next.value)]), next };
      },
    },
    {
      name: "take-out",
      label: "Take it out",
      cannot: (inst, me) => (inst.datum.owner === me.key ? null : "Only the owner can take it out."),
      move: (inst, me, now) => ({ action: OWNER, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
    {
      name: "pass-on",
      label: "Pass it on",
      cannot: (inst, _me, now) => (BigInt(now) < inst.datum.until ? "The day is not over. The owner may still be heard from." : null),
      move: (inst, me, now) => ({ action: PASS_ON, tx: around(inst, me, now, [paid(inst.datum.to, inst.value, inst.own)]), next: null, rest: inst.datum.to }),
    },
  ],
  roles: (d) => [
    { role: "owner", key: d.owner, address: null },
    { role: "heir", key: d.to.payment.kind === "key" ? d.to.payment.hash : null, address: d.to },
  ],
  facts: (inst) => [
    { label: "To be heard from by", at: Number(inst.datum.until) },
    { label: "Then again every", span: Number(inst.datum.every) },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const owner = tell.me(d.owner);
    if (end.action === "take-out") return owner ? `You took it out again: ${tell.things(end.value)}.` : `${tell.name(d.owner)} took it out again.`;
    if (tell.me(null, d.to)) return `${tell.name(d.owner)} was not heard from in time. It was passed on to you: ${tell.things(end.value)}.`;
    if (owner) return `You were not heard from in time. It was passed on to ${tell.name(null, d.to)}.`;
    return `${tell.name(d.owner)} was not heard from in time. It was passed on to ${tell.name(null, d.to)}.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const day = { at: Number(d.until) };
    if (tell.me(d.owner)) return ["Say you are still here by ", day, ", or it can be passed on."];
    const open = BigInt(now) < d.until;
    if (tell.me(null, d.to)) return open ? ["If the owner is not heard from by ", day, ", it can be passed on to you."] : ["The owner was not heard from in time. It can be passed on to you now."];
    return open ? ["Nothing can be done before ", day, "."] : ["The owner was not heard from in time. Anybody can pass it on."];
  },
  example_terms: (cast) => ({ thing: { unit: SEA_ATLAS, quantity: "1" }, money: { unit: "lovelace", quantity: ADA_OF(500).toString() }, to: cast.heir!.address, every: 90 * DAY }),
  starts: { owner: { [SEA_ATLAS]: 1n, lovelace: ADA_OF(500) } },
  endings: [
    {
      id: "touch",
      label: "You stay in touch",
      steps: [
        { ...PUT_IN, ref: { at: 90 * DAY, name: "the day" } },
        { ...here_i_am(1, 80 * DAY), ref: { at: 90 * DAY, name: "the day" } },
        { ...here_i_am(2, 160 * DAY), ref: { at: 170 * DAY, name: "the day" } },
      ],
    },
    {
      id: "silence",
      label: "Nobody hears from you",
      tick: { at: 170 * DAY, label: "The day", name: "the day" },
      steps: [
        { ...PUT_IN, ref: { at: 90 * DAY, name: "the day" } },
        { ...here_i_am(1, 80 * DAY), ref: { at: 90 * DAY, name: "the day" } },
        { stop: "Passed on", by: "anybody", at: 170 * DAY + 9 * SECOND, act: "pass-on", says: "Ninety days went by without a word from the owner. Now anybody can pass it on, and only to the heir.", then: "It is in block {block}. The heir has the Sea atlas and the ₳500, without anybody's leave." },
      ],
    },
    {
      id: "out",
      label: "You take it out again",
      tick: { at: 90 * DAY, label: "The day", name: "the day" },
      steps: [PUT_IN, { stop: "Taken out", by: "owner", at: 30 * DAY, act: "take-out", says: "The owner changes their mind and signs. It was theirs all along.", then: "It is in block {block}. The owner has the Sea atlas and the ₳500 again." }],
    },
    {
      id: "early",
      label: "Somebody tries too early",
      tick: { at: 90 * DAY, label: "The day", name: "the day" },
      steps: [
        PUT_IN,
        { stop: "Too early", by: "heir", at: 30 * DAY, act: "pass-on", refused: true, says: "After thirty days the heir tries to have it passed on.", then: "The contract refuses it: the day is not over. Nothing moved." },
        { ...here_i_am(1, 80 * DAY) },
      ],
    },
  ],
};
