// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Borrow on a token: contracts/validators/borrow.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int, option } from "../data.ts";
import type { Kind, StepSpec } from "../kind.ts";
import { amountIn, amountOf, around, DAY, HOUR, kept, MINUTE, paid, putIn, refuse, SECOND, spanIn, stays, wholeOf } from "../kind.ts";
import type { Address, Token } from "../ledger.ts";
import { addressData, after, aKey, before, Crash, ofToken, fieldsOf, gets, getsAll, goesOn, has, here, inSight, nothingElse, payable, readAddress, readBytes, sameAda, tokenData, tokenOf, unitOf } from "../ledger.ts";
import { ADA_OF, caseOf, NOTE_BESIDE, NOTE_NOBODY, SEA_ATLAS } from "./common.ts";

export type Lender = { readonly key: string; readonly payTo: Address };
export type Loan = {
  readonly borrower: string;
  readonly payTo: Address;
  readonly pledge: Token;
  readonly amount: bigint;
  readonly back: bigint;
  readonly money: Token;
  readonly lendBy: bigint;
  readonly until: bigint;
  readonly lender: Lender | null;
};

const lenderData = (l: Lender): Data => constr(0, bytes(l.key), addressData(l.payTo));
const loanData = (l: Loan): Data =>
  constr(0, bytes(l.borrower), addressData(l.payTo), tokenData(l.pledge), int(l.amount), int(l.back), tokenData(l.money), int(l.lendBy), int(l.until), option(l.lender, lenderData));

const PAY_BACK: Data = constr(1);
const KEEP: Data = constr(2);
const TAKE_BACK: Data = constr(3);

function lent(loan: Loan): Lender {
  if (loan.lender === null) throw new Crash("nobody has lent");
  return loan.lender;
}

const LEFT: StepSpec = {
  stop: "Left",
  by: "borrower",
  at: 0,
  act: "open",
  says: "The borrower leaves Sea atlas in the contract and asks for ₳100, to be paid back as ₳105 within 30 days.",
  then: "It is in block {block}. Whoever lends the ₳100 within 7 days is the lender.",
};
const LENT: StepSpec = {
  stop: "Lent",
  by: "lender",
  at: 2 * DAY,
  act: "lend",
  says: "The lender pays ₳100 to the borrower. The same transaction writes into the contract who lent.",
  then: "It is in block {block}. The borrower has the money. The Sea atlas stays in the contract until it is paid back, or the last day is over.",
};

export const borrow: Kind<Loan> = {
  id: "borrow",
  module: "borrow",
  terms: "Loan",
  cases: 4,
  title: "Borrow on a token",
  summary: "Borrow, and leave a token for it. Paid back in time, it is yours again. If not, it is the lender's.",
  tags: ["Loan", "Collateral", "Pawn"],
  button: "Borrow",
  example: ["For example: I leave ", { b: "my sea atlas" }, " and borrow ", { b: "₳100" }, ". Whoever lends it gets ", { b: "₳105" }, " back within ", { b: "30 days" }, ", or keeps the sea atlas."],
  other: "Do you want to lend? Open the link that the borrower gives you.",
  picture: "pawn",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Lend", who: "Anybody, while nobody else has", checks: "The whole amount reaches the borrower in the same transaction, before the last day to lend. The token stays where it is", goes: "The money to the borrower. The lender is written into the contract" },
      { what: "Pay it back", who: "Anybody, for the borrower", checks: "All that is owed reaches the lender in the same transaction, before the last day", goes: "The token only to the borrower" },
      { what: "Keep the token", who: "Only the lender", only: true, checks: "The last day is over and it was not paid back. The lender's signature", goes: "Where the lender says" },
      { what: "Take it back", who: "Only the borrower", only: true, checks: "Nobody has lent. The borrower's signature", goes: "Where the borrower says" },
      { what: "Send it back when nobody lent", who: "Anybody", checks: "Nobody has lent and the last day to lend is over", goes: "Only to the borrower, all of it" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "Nothing is stuck", text: "Before anybody lends, the borrower can take the token back. After that it leaves one of two ways: paid back, to the borrower; or after the last day, to the lender." },
      NOTE_BESIDE("whoever ends up with the token gets that too."),
      { title: "What a contract cannot know", text: "What the token is worth. If it is worth less than the loan, the borrower may never come back. Look at the token before you lend." },
    ],
  },
  parties: [
    { role: "borrower", initial: "B", name: "Borrower", short: "borrower", side: "left" },
    { role: "lender", initial: "L", name: "Lender", short: "lender", side: "right" },
  ],
  fields: [
    { name: "thing", label: "What you leave for it", kind: "thing" },
    { name: "amount", label: "How much you borrow", kind: "money" },
    { name: "back", label: "How much you pay back", kind: "amount", of: "amount" },
    { name: "lendWithin", label: "Somebody can lend within", kind: "span", eg: 7 },
    { name: "lasts", label: "You pay back within", kind: "span", eg: 30 },
  ],
  datumData: loanData,
  check(loan, action, own, self) {
    const now = here(self.inputs, own);
    const { index, fields } = caseOf(action, 4);
    switch (index) {
      case 0: {
        const [key, to] = fieldsOf(fields[0], 0, 2);
        const lender: Lender = { key: readBytes(key), payTo: readAddress(to) };
        return (
          loan.lender === null &&
          loan.amount > 0n &&
          loan.back >= loan.amount &&
          loan.lendBy <= loan.until &&
          aKey(lender.key) &&
          payable(lender.payTo, now) &&
          payable(loan.payTo, now) &&
          nothingElse(now.value, loan.pledge, loan.money) &&
          before(self, loan.lendBy) &&
          inSight(self, loan.until) &&
          gets(self, loan.payTo, loan.money, loan.amount, own) &&
          goesOn(self, now, loanData({ ...loan, lender }), now.value) &&
          sameAda(self, now, now.value)
        );
      }
      case 1: {
        const lender = lent(loan);
        return before(self, loan.until) && gets(self, lender.payTo, loan.money, loan.back, own) && (has(self.signatories, loan.borrower) || getsAll(self, loan.payTo, now.value, own));
      }
      case 2: {
        const lender = lent(loan);
        return after(self, loan.until) && has(self.signatories, lender.key);
      }
      default:
        return loan.lender === null && (has(self.signatories, loan.borrower) || (after(self, loan.lendBy) && payable(loan.payTo, now) && getsAll(self, loan.payTo, now.value, own)));
    }
  },
  open(terms, me, now) {
    const thing = amountIn(terms.thing, "thing");
    const amount = amountIn(terms.amount, "amount");
    const back = wholeOf(terms.back, "back");
    const lendWithin = spanIn(terms.lendWithin, "lendWithin");
    const lasts = spanIn(terms.lasts, "lasts");
    if (back < amount.quantity) refuse("you pay back at least what you borrow", "back");
    if (lendWithin >= lasts) refuse("the time to pay back is longer than the time to lend", "lasts");
    if (thing.unit === amount.unit) refuse("what you leave and what you borrow are two different things", "amount");
    return {
      datum: { borrower: me.key, payTo: me.address, pledge: tokenOf(thing.unit), amount: amount.quantity, back, money: tokenOf(amount.unit), lendBy: BigInt(now + lendWithin), until: BigInt(now + lasts), lender: null },
      value: putIn(thing),
    };
  },
  actions: [
    {
      name: "lend",
      label: "Lend it",
      cannot: (inst, me, now) => (inst.datum.lender !== null ? "Somebody has lent already." : inst.datum.borrower === me.key ? "It is your own." : BigInt(now) >= inst.datum.lendBy ? "The last day to lend is over." : null),
      move(inst, me, now) {
        const d = inst.datum;
        const lender: Lender = { key: me.key, payTo: me.address };
        const next = { datum: { ...d, lender }, value: inst.value };
        return { action: constr(0, lenderData(lender)), tx: around(inst, me, now, [paid(d.payTo, amountOf(d.money, d.amount), inst.own), stays(inst, loanData(next.datum), next.value)], { before: d.lendBy }), next };
      },
    },
    {
      name: "pay-back",
      label: "Pay it back",
      cannot: (inst, _me, now) => (inst.datum.lender === null ? "Nobody has lent yet." : BigInt(now) >= inst.datum.until ? "The last day is over." : null),
      move(inst, me, now) {
        const d = inst.datum;
        const mine = d.borrower === me.key;
        // With nobody having lent there is nobody to pay: the contract stops at that, and so does this.
        const to = d.lender?.payTo ?? d.payTo;
        return {
          action: PAY_BACK,
          tx: around(inst, me, now, [paid(to, amountOf(d.money, d.back), inst.own), mine ? kept(me.address, inst.value) : paid(d.payTo, inst.value, inst.own)], { before: d.until }),
          next: null,
          rest: mine ? me.address : d.payTo,
        };
      },
    },
    {
      name: "keep",
      label: "Keep the token",
      cannot: (inst, me, now) => (inst.datum.lender === null ? "Nobody has lent yet." : inst.datum.lender.key !== me.key ? "Only the lender can keep it." : BigInt(now) < inst.datum.until ? "The last day is not over yet." : null),
      move: (inst, me, now) => ({ action: KEEP, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
    {
      name: "take-back",
      label: "Take it back",
      cannot: (inst, me) => (inst.datum.borrower !== me.key ? "Only the borrower can take it back." : inst.datum.lender !== null ? "Somebody has lent. Pay it back and it is yours again." : null),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
    {
      name: "send-back",
      label: "Send it back to the borrower",
      cannot: (inst, me, now) => (inst.datum.lender !== null ? "Somebody has lent." : inst.datum.borrower === me.key ? "You can simply take it back." : BigInt(now) < inst.datum.lendBy ? "The last day to lend is not over yet." : null),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [paid(inst.datum.payTo, inst.value, inst.own)]), next: null, rest: inst.datum.payTo }),
    },
  ],
  roles: (d) => [
    { role: "borrower", key: d.borrower, address: d.payTo },
    { role: "lender", key: d.lender?.key ?? null, address: d.lender?.payTo ?? null },
  ],
  facts: (inst) => [
    { label: "Borrowed", amount: { unit: unitOf(inst.datum.money), quantity: inst.datum.amount } },
    { label: "To pay back", amount: { unit: unitOf(inst.datum.money), quantity: inst.datum.back } },
    inst.datum.lender === null ? { label: "Somebody can lend until", at: Number(inst.datum.lendBy) } : { label: "Lent", text: "Yes" },
    { label: "To be paid back by", at: Number(inst.datum.until) },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const borrower = tell.me(d.borrower, d.payTo);
    const pledge = tell.amount(d.pledge, ofToken(end.value, d.pledge));
    const back = tell.amount(d.money, d.back);
    if (end.action === "pay-back" && d.lender !== null) {
      if (borrower) return `You paid back ${back}. ${pledge} is yours again.`;
      if (tell.me(d.lender.key, d.lender.payTo)) return `You were paid back ${back}. ${tell.name(d.borrower, d.payTo)} has ${pledge} again.`;
      return `It was paid back: ${back}. ${tell.name(d.borrower, d.payTo)} has ${pledge} again.`;
    }
    if (end.action === "keep" && d.lender !== null) {
      if (tell.me(d.lender.key, d.lender.payTo)) return `It was not paid back. You kept ${pledge}.`;
      if (borrower) return `You did not pay back in time. ${tell.name(d.lender.key, d.lender.payTo)} kept ${pledge}.`;
      return `It was not paid back. ${tell.name(d.lender.key, d.lender.payTo)} kept ${pledge}.`;
    }
    if (end.action === "take-back") return borrower ? "Nobody lent. You took it back." : `Nobody lent. ${tell.name(d.borrower, d.payTo)} took it back.`;
    return borrower ? "Nobody lent. It was sent back to you." : `Nobody lent. It was sent back to ${tell.name(d.borrower, d.payTo)}.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const borrower = tell.me(d.borrower, d.payTo);
    if (d.lender === null) {
      const open = BigInt(now) < d.lendBy;
      const last = { at: Number(d.lendBy) };
      if (borrower) return open ? ["Waiting for somebody to lend, until ", last, ". You can take it back."] : ["Nobody lent. You can take it back."];
      return open ? ["Somebody can lend ", tell.amount(d.money, d.amount), " until ", last, "."] : ["Nobody lent. Anybody can send it back to the borrower."];
    }
    const lender = tell.me(d.lender.key, d.lender.payTo);
    const back = tell.amount(d.money, d.back);
    const last = { at: Number(d.until) };
    if (BigInt(now) < d.until) {
      if (borrower) return ["Pay back ", back, " by ", last, " and it is yours again."];
      if (lender) return ["Waiting to be paid back ", back, ", by ", last, ". After that you can keep the token."];
      return ["To be paid back by ", last, "."];
    }
    if (lender) return ["It was not paid back. You can keep the token."];
    return ["The last day is over. The lender can keep the token now."];
  },
  example_terms: () => ({ thing: { unit: SEA_ATLAS, quantity: "1" }, amount: { unit: "lovelace", quantity: ADA_OF(100).toString() }, back: ADA_OF(105).toString(), lendWithin: 7 * DAY, lasts: 30 * DAY }),
  starts: { borrower: { [SEA_ATLAS]: 1n, lovelace: ADA_OF(5) }, lender: { lovelace: ADA_OF(100) } },
  endings: [
    {
      id: "paid",
      label: "It is paid back",
      tick: { at: 30 * DAY, label: "The last day", name: "the last day" },
      steps: [
        LEFT,
        LENT,
        { stop: "Paid back", by: "borrower", at: 25 * DAY, act: "pay-back", says: "The borrower pays ₳105 to the lender. The same transaction takes the Sea atlas out.", then: "It is in block {block}. The lender has ₳105 and the borrower has the Sea atlas again." },
      ],
    },
    {
      id: "kept",
      label: "It is not paid back",
      tick: { at: 30 * DAY, label: "The last day", name: "the last day" },
      steps: [LEFT, LENT, { stop: "Kept", by: "lender", at: 30 * DAY + HOUR, act: "keep", says: "The last day is over and nothing came back. The lender signs and takes the Sea atlas.", then: "It is in block {block}. The lender has the Sea atlas, and the borrower keeps the ₳100." }],
    },
    {
      id: "late",
      label: "Paying back too late",
      tick: { at: 30 * DAY, label: "The last day", name: "the last day" },
      steps: [
        LEFT,
        LENT,
        { stop: "Paid back, late", by: "borrower", at: 30 * DAY + MINUTE, act: "pay-back", refused: true, says: "A minute after the last day, the borrower sends the ₳105.", then: "The contract refuses it. The money never left the borrower's wallet, and the Sea atlas is the lender's to take." },
        { stop: "Kept", by: "lender", at: 30 * DAY + HOUR, act: "keep", says: "The lender signs and takes the Sea atlas.", then: "It is in block {block}. The lender has the Sea atlas, and the borrower keeps the ₳100." },
      ],
    },
    {
      id: "nobody",
      label: "Nobody lends",
      tick: { at: 7 * DAY, label: "Last day to lend", name: "the last day to lend" },
      steps: [LEFT, { stop: "Sent back", by: "anybody", at: 7 * DAY + 9 * SECOND, act: "send-back", says: "Seven days are over and nobody has lent. Anybody can send it back, and only to the borrower.", then: "It is in block {block}. The borrower has the Sea atlas again." }],
    },
    {
      id: "back",
      label: "The borrower takes it back",
      tick: { at: 7 * DAY, label: "Last day to lend", name: "the last day to lend" },
      steps: [LEFT, { stop: "Taken back", by: "borrower", at: DAY, act: "take-back", says: "Nobody has lent yet, so the borrower can change their mind, and signs.", then: "It is in block {block}. The borrower has the Sea atlas again." }],
    },
  ],
};
