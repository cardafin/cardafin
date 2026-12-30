// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Pay in parts: contracts/validators/parts.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int } from "../data.ts";
import type { Kind, StepSpec } from "../kind.ts";
import { addressIn, amountIn, amountOf, around, DAY, kept, keyOf, MINUTE, paid, putIn, refuse, SECOND, spanIn, stays, wholeOf } from "../kind.ts";
import type { Address, Token, Value } from "../ledger.ts";
import { add, addressData, after, aKey, aStep, before, ofToken, gets, getsAll, goesOn, has, here, inSight, nothingElse, payable, sameAda, tokenData, tokenOf, unitOf } from "../ledger.ts";
import { ADA_OF, caseOf, NOTE_BESIDE, NOTE_NOBODY, SEA_ATLAS } from "./common.ts";

export type Plan = {
  readonly seller: string;
  readonly sellerTo: Address;
  readonly buyerTo: Address;
  readonly sold: Token;
  readonly part: bigint;
  readonly payIn: Token;
  readonly parts: bigint;
  readonly first: bigint;
  readonly every: bigint;
  readonly paid: bigint;
};

const PAY: Data = constr(0);
const TAKE_BACK: Data = constr(1);
const UNDO: Data = constr(2);

const planData = (p: Plan): Data =>
  constr(0, bytes(p.seller), addressData(p.sellerTo), addressData(p.buyerTo), tokenData(p.sold), int(p.part), tokenData(p.payIn), int(p.parts), int(p.first), int(p.every), int(p.paid));

/** What is left when so much of one token is taken out. */
const less = (value: Value, token: Token, amount: bigint): Value => (amount === 0n ? value : add(value, token, -amount));

const dueOf = (p: Plan): bigint => p.first + p.paid * p.every;

const PUT_IN: StepSpec = {
  stop: "Put in",
  by: "seller",
  at: 0,
  act: "open",
  says: "The seller puts Sea atlas into the contract, for the buyer: three parts of ₳80, one every 30 days.",
  then: "It is in block {block}. The Sea atlas waits in the contract. It is not the buyer's yet, and no longer in the seller's hands.",
  ref: { at: 30 * DAY, name: "the day of part 1" },
};
const part = (n: number, at: number, more: Partial<StepSpec> = {}): StepSpec => ({
  stop: `Part ${n}`,
  by: "buyer",
  at,
  act: "pay",
  says: `The buyer pays part ${n}, ₳80. It goes into the contract, not to the seller.`,
  then: `It is in block {block}. ₳${80 * n} lies in the contract beside the Sea atlas.`,
  ref: { at: 30 * DAY * n, name: "its day" },
  ...more,
});

export const parts: Kind<Plan> = {
  id: "parts",
  module: "parts",
  terms: "Plan",
  cases: 3,
  title: "Pay in parts",
  summary: "Sell a token to somebody who pays in instalments. If one is missed, each has their own back.",
  tags: ["Instalments", "Payment plan"],
  button: "Sell in parts",
  example: ["For example: I sell ", { b: "my sea atlas" }, " to ", { b: "@sam" }, " for ", { b: "3 parts" }, " of ", { b: "₳80" }, ", one every ", { b: "30 days" }, ". With the last part it is theirs. If one is missed, each has their own back."],
  other: "Are you the one who pays? It is in “Yours” once the seller has made it.",
  picture: "parts",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Pay a part", who: "Anybody, for the buyer", checks: "It is paid before its day, and the whole part goes into the contract. With the last part: all the money reaches the seller in the same transaction", goes: "The parts stay in the contract. At the last one: the money to the seller, the token to the buyer" },
      { what: "Take it back", who: "Only the seller", only: true, checks: "The seller's signature, and that no part is paid yet", goes: "Where the seller says" },
      { what: "Undo it after a missed part", who: "Anybody", checks: "The day of the next part is over and it is not paid", goes: "The token only to the seller, the parts paid only to the buyer" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "Nothing is stuck", text: "Either every part is paid and each has what they wanted, or one is missed and each has their own back. There is no third way out." },
      NOTE_BESIDE("whoever ends up with the token gets that too."),
      { title: "What a contract cannot know", text: "Why a part was missed. A day late is late: the contract does not wait, and it does not listen to reasons." },
    ],
  },
  parties: [
    { role: "seller", initial: "S", name: "Seller", short: "seller", side: "left" },
    { role: "buyer", initial: "B", name: "Buyer", short: "buyer", side: "right" },
  ],
  fields: [
    { name: "thing", label: "What you sell", kind: "thing" },
    { name: "buyer", label: "To whom", kind: "person" },
    { name: "part", label: "How much each part is", kind: "money" },
    { name: "parts", label: "How many parts", kind: "count", eg: 3 },
    { name: "every", label: "One part every", kind: "span", eg: 30 },
  ],
  datumData: planData,
  check(plan, action, own, self) {
    const now = here(self.inputs, own);
    const due = dueOf(plan);
    const inside = plan.paid * plan.part;
    switch (caseOf(action, 3).index) {
      case 0: {
        if (
          !(
            plan.part > 0n &&
            plan.paid >= 0n &&
            plan.paid < plan.parts &&
            aStep(plan.every) &&
            aKey(plan.seller) &&
            payable(plan.sellerTo, now) &&
            payable(plan.buyerTo, now) &&
            nothingElse(now.value, plan.sold, plan.payIn) &&
            before(self, due) &&
            inSight(self, plan.first + plan.parts * plan.every)
          )
        )
          return false;
        if (plan.paid + 1n === plan.parts) return gets(self, plan.sellerTo, plan.payIn, plan.parts * plan.part, own) && getsAll(self, plan.buyerTo, less(now.value, plan.payIn, inside), own);
        const next = add(now.value, plan.payIn, plan.part);
        return goesOn(self, now, planData({ ...plan, paid: plan.paid + 1n }), next) && sameAda(self, now, next);
      }
      case 1:
        return plan.paid === 0n && has(self.signatories, plan.seller);
      default:
        if (!(after(self, due) && payable(plan.sellerTo, now))) return false;
        if (inside > 0n) return payable(plan.buyerTo, now) && gets(self, plan.buyerTo, plan.payIn, inside, own) && getsAll(self, plan.sellerTo, less(now.value, plan.payIn, inside), own);
        return getsAll(self, plan.sellerTo, now.value, own);
    }
  },
  open(terms, me, now) {
    const thing = amountIn(terms.thing, "thing");
    const each = amountIn(terms.part, "part");
    const every = spanIn(terms.every, "every");
    const count = wholeOf(terms.parts, "parts", { min: 2n, max: 120n });
    const buyerTo = addressIn(terms.buyer, "buyer");
    keyOf(buyerTo, "buyer");
    if (thing.unit === each.unit) refuse("what is sold and what it is paid in are two different things", "part");
    return {
      datum: { seller: me.key, sellerTo: me.address, buyerTo, sold: tokenOf(thing.unit), part: each.quantity, payIn: tokenOf(each.unit), parts: count, first: BigInt(now + every), every: BigInt(every), paid: 0n },
      value: putIn(thing),
    };
  },
  actions: [
    {
      name: "pay",
      label: "Pay the next part",
      cannot: (inst, _me, now) => (BigInt(now) >= dueOf(inst.datum) ? "The day of this part is over." : null),
      move(inst, me, now) {
        const d = inst.datum;
        if (d.paid + 1n === d.parts) {
          return {
            action: PAY,
            tx: around(inst, me, now, [paid(d.sellerTo, amountOf(d.payIn, d.parts * d.part), inst.own), paid(d.buyerTo, less(inst.value, d.payIn, d.paid * d.part), inst.own)], { before: dueOf(d) }),
            next: null,
            rest: d.buyerTo,
          };
        }
        const next = { datum: { ...d, paid: d.paid + 1n }, value: add(inst.value, d.payIn, d.part) };
        return { action: PAY, tx: around(inst, me, now, [stays(inst, planData(next.datum), next.value)], { before: dueOf(d) }), next };
      },
    },
    {
      name: "take-back",
      label: "Take it back",
      cannot: (inst, me) => (inst.datum.seller !== me.key ? "Only the seller can take it back." : inst.datum.paid > 0n ? "A part is paid. It cannot be taken back any more." : null),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
    {
      name: "undo",
      label: "Undo it: each their own back",
      cannot: (inst, _me, now) => (BigInt(now) < dueOf(inst.datum) ? "No part is missed." : null),
      move(inst, me, now) {
        const d = inst.datum;
        const inside = d.paid * d.part;
        const outputs = inside > 0n ? [paid(d.buyerTo, amountOf(d.payIn, inside), inst.own), paid(d.sellerTo, less(inst.value, d.payIn, inside), inst.own)] : [paid(d.sellerTo, inst.value, inst.own)];
        return { action: UNDO, tx: around(inst, me, now, outputs), next: null, rest: d.sellerTo };
      },
    },
  ],
  roles: (d) => [
    { role: "seller", key: d.seller, address: d.sellerTo },
    { role: "buyer", key: d.buyerTo.payment.kind === "key" ? d.buyerTo.payment.hash : null, address: d.buyerTo },
  ],
  facts: (inst) => [
    { label: "Each part", amount: { unit: unitOf(inst.datum.payIn), quantity: inst.datum.part } },
    { label: "Parts paid", text: `${inst.datum.paid} of ${inst.datum.parts}` },
    { label: "The next part by", at: Number(dueOf(inst.datum)) },
    { label: "One part every", span: Number(inst.datum.every) },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const seller = tell.me(d.seller, d.sellerTo);
    const buyer = tell.me(null, d.buyerTo);
    const sold = tell.amount(d.sold, ofToken(end.value, d.sold));
    if (end.action === "pay") {
      const all = tell.amount(d.payIn, d.parts * d.part);
      if (buyer) return `You paid all ${d.parts} parts, ${all} in all. ${sold} is yours.`;
      if (seller) return `${tell.name(null, d.buyerTo)} paid all ${d.parts} parts. You were paid ${all}.`;
      return `${tell.name(null, d.buyerTo)} paid all ${d.parts} parts, ${all} in all, and has ${sold}.`;
    }
    if (end.action === "take-back") return seller ? "Nothing was paid. You took it back." : `Nothing was paid. ${tell.name(d.seller, d.sellerTo)} took it back.`;
    if (d.paid === 0n) return seller ? "No part was paid in time. It was sent back to you." : `No part was paid in time. It was sent back to ${tell.name(d.seller, d.sellerTo)}.`;
    const inside = tell.amount(d.payIn, d.paid * d.part);
    if (buyer) return `A part was missed. You have your ${inside} back, and ${tell.name(d.seller, d.sellerTo)} has ${sold} back.`;
    if (seller) return `A part was missed. You have ${sold} back, and ${tell.name(null, d.buyerTo)} has their ${inside} back.`;
    return `A part was missed. Each has their own back: ${sold}, and ${inside}.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const due = { at: Number(dueOf(d)) };
    if (BigInt(now) >= dueOf(d)) return ["A part was missed. Anybody can undo it, and each has their own back."];
    const part = tell.amount(d.payIn, d.part);
    if (tell.me(null, d.buyerTo)) return ["Part ", `${d.paid + 1n} of ${d.parts}`, ", ", part, ", is due by ", due, "."];
    if (tell.me(d.seller, d.sellerTo) && d.paid === 0n) return ["Waiting for the first part, by ", due, ". Until it is paid you can take it back."];
    return [`${d.paid} of ${d.parts} parts are paid. The next is due by `, due, "."];
  },
  example_terms: (cast) => ({ thing: { unit: SEA_ATLAS, quantity: "1" }, buyer: cast.buyer!.address, part: { unit: "lovelace", quantity: ADA_OF(80).toString() }, parts: 3, every: 30 * DAY }),
  starts: { seller: { [SEA_ATLAS]: 1n }, buyer: { lovelace: ADA_OF(240) } },
  endings: [
    {
      id: "paid",
      label: "Every part is paid",
      steps: [
        PUT_IN,
        part(1, 10 * DAY),
        part(2, 40 * DAY),
        part(3, 70 * DAY, { says: "The buyer pays the last part. The same transaction sends all ₳240 to the seller and the Sea atlas to the buyer.", then: "It is in block {block}. The seller has ₳240, the buyer has the Sea atlas, and the contract is empty." }),
      ],
    },
    {
      id: "missed",
      label: "A part is missed",
      tick: { at: 60 * DAY, label: "Day of part 2", name: "its day" },
      steps: [
        { ...PUT_IN, ref: undefined },
        part(1, 10 * DAY, { ref: undefined }),
        { stop: "Undone", by: "anybody", at: 60 * DAY + 9 * SECOND, act: "undo", says: "The day of part 2 is over and it was not paid. Now anybody can undo the sale.", then: "It is in block {block}. The seller has the Sea atlas again and the buyer has their ₳80 back." },
      ],
    },
    {
      id: "late",
      label: "A part comes too late",
      tick: { at: 60 * DAY, label: "Day of part 2", name: "its day" },
      steps: [
        { ...PUT_IN, ref: undefined },
        part(1, 10 * DAY, { ref: undefined }),
        part(2, 60 * DAY + MINUTE, { stop: "Part 2, late", refused: true, ref: undefined, says: "The buyer pays part 2 a minute after its day.", then: "The contract refuses it. The ₳80 never left the buyer's wallet." }),
        { stop: "Undone", by: "anybody", at: 60 * DAY + 2 * MINUTE, act: "undo", says: "A part was missed, so anybody can undo the sale.", then: "It is in block {block}. The seller has the Sea atlas again and the buyer has the first ₳80 back." },
      ],
    },
    {
      id: "back",
      label: "The seller takes it back",
      steps: [PUT_IN, { stop: "Taken back", by: "seller", at: DAY, act: "take-back", says: "Nothing is paid yet, so the seller can still change their mind, and signs.", then: "It is in block {block}. The seller has the Sea atlas again.", ref: PUT_IN.ref }],
    },
    {
      id: "never",
      label: "Nothing is ever paid",
      tick: { at: 30 * DAY, label: "Day of part 1", name: "its day" },
      steps: [
        { ...PUT_IN, ref: undefined },
        { stop: "Sent back", by: "anybody", at: 30 * DAY + 9 * SECOND, act: "undo", says: "The day of the first part is over and nothing was paid. Anybody can send it back, and only to the seller.", then: "It is in block {block}. The seller has the Sea atlas again." },
      ],
    },
  ],
};
