// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Highest bid wins: contracts/validators/auction.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int, option } from "../data.ts";
import type { Kind, StepSpec } from "../kind.ts";
import { amountIn, amountOf, around, DAY, HOUR, kept, MINUTE, paid, putIn, refuse, SECOND, spanIn, stays, wholeOf } from "../kind.ts";
import type { Address, Token } from "../ledger.ts";
import { add, addressData, ofToken, after, aKey, before, fieldsOf, gets, getsAll, goesOn, has, here, inSight, nothingElse, payable, readAddress, readBytes, readInt, sameAda, tokenData, tokenOf, unitOf } from "../ledger.ts";
import { ADA_OF, caseOf, NOTE_BESIDE, NOTE_NOBODY, SEA_ATLAS } from "./common.ts";

export type Bid = { readonly by: string; readonly payTo: Address; readonly amount: bigint };
export type Auction = {
  readonly seller: string;
  readonly payTo: Address;
  readonly lot: Token;
  readonly bidIn: Token;
  readonly start: bigint;
  readonly raise: bigint;
  readonly until: bigint;
  readonly best: Bid | null;
};

const bidData = (b: Bid): Data => constr(0, bytes(b.by), addressData(b.payTo), int(b.amount));
const auctionData = (a: Auction): Data => constr(0, bytes(a.seller), addressData(a.payTo), tokenData(a.lot), tokenData(a.bidIn), int(a.start), int(a.raise), int(a.until), option(a.best, bidData));

const PAY_OUT: Data = constr(1);
const TAKE_BACK: Data = constr(2);

/** The smallest bid the contract takes now. */
export const smallest = (a: Auction): bigint => (a.best === null ? a.start : a.best.amount + a.raise);

const PUT_IN: StepSpec = {
  stop: "Put in",
  by: "seller",
  at: 0,
  act: "open",
  says: "The seller puts Sea atlas into the contract. Bids start at ₳240 and the auction runs for 7 days.",
  then: "It is in block {block}. The Sea atlas lies in the contract and waits for bids.",
};
const A_BIDS: StepSpec = { stop: "A bids", by: "a", at: 4 * DAY, act: "bid", input: { amount: ADA_OF(240).toString() }, says: "A bids ₳240. The money does not go to the seller: it goes into the contract.", then: "It is in block {block}. Now the money lies in the contract with the Sea atlas." };
const b_bids = (at: number, more: Partial<StepSpec> = {}): StepSpec => ({
  stop: "B bids",
  by: "b",
  at,
  act: "bid",
  input: { amount: ADA_OF(260).toString() },
  says: "B bids ₳260. The same transaction pays A's ₳240 back.",
  then: "It is in block {block}. B's ₳260 lies in the contract, and A has their money again without doing anything.",
  ...more,
});
const paid_out = (at: number, who: string): StepSpec => ({
  stop: "Paid out",
  by: "anybody",
  at,
  act: "pay-out",
  says: "The time is over. Anybody can send the transaction that pays it out; it can only go one way.",
  then: `It is in block {block}. The seller has ${who === "A" ? "₳240" : "₳260"} and ${who} has the Sea atlas.`,
});
const END = { at: 7 * DAY, label: "The end", name: "the end" };

export const auction: Kind<Auction> = {
  id: "auction",
  module: "auction",
  terms: "Auction",
  cases: 3,
  title: "Highest bid wins",
  summary: "Auction a token. Whoever has bid the most when the time is over gets it. Who is outbid has their money back at once.",
  tags: ["Auction", "Bidding"],
  button: "Start an auction",
  example: ["For example: I auction ", { b: "my sea atlas" }, ", starting at ", { b: "₳240" }, " with a smallest raise of ", { b: "₳10" }, ", for ", { b: "7 days" }, ". Whoever has bid the most when the time is over gets it."],
  other: "Do you want to bid? Open the link that the seller gives you.",
  picture: "bids",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Bid", who: "Anybody", checks: "The bid is at least the start, or the last bid and the smallest raise. All of it goes into the contract, before the end. Whoever was outbid has their money back in the same transaction", goes: "The bid into the contract. The last bid back to who made it" },
      { what: "Pay it out after the end", who: "Anybody", checks: "The time is over", goes: "The highest bid only to the seller, the token only to who bid it. With no bid: all of it back to the seller" },
      { what: "Take it back", who: "Only the seller", only: true, checks: "The seller's signature, and that nobody has bid", goes: "Where the seller says" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "Nothing is stuck", text: "After the end anybody can pay it out, the winner and the seller too. A bid that is not the highest any more is paid back by the bid that beats it." },
      { title: "One bid at a time", text: "Each bid takes the place of the one before. If two come at the same moment, the network takes one and refuses the other, whose money never leaves the wallet. They bid again." },
      NOTE_BESIDE("whoever wins the token gets that too."),
    ],
  },
  parties: [
    { role: "seller", initial: "S", name: "Seller", short: "seller", side: "left" },
    { role: "a", initial: "A", name: "Bidder A", short: "A", side: "right" },
    { role: "b", initial: "B", name: "Bidder B", short: "B", side: "right" },
  ],
  fields: [
    { name: "thing", label: "What you auction", kind: "thing" },
    { name: "start", label: "Bids start at", kind: "money" },
    { name: "raise", label: "The smallest raise", kind: "amount", of: "start" },
    { name: "lasts", label: "For how long", kind: "span", eg: 7 },
  ],
  datumData: auctionData,
  check(terms, action, own, self) {
    const now = here(self.inputs, own);
    const { index, fields } = caseOf(action, 3);
    switch (index) {
      case 0: {
        const [by, to, amount] = fieldsOf(fields[0], 0, 3);
        const bid: Bid = { by: readBytes(by), payTo: readAddress(to), amount: readInt(amount) };
        if (
          !(
            terms.start > 0n &&
            terms.raise > 0n &&
            aKey(terms.seller) &&
            aKey(bid.by) &&
            payable(terms.payTo, now) &&
            payable(bid.payTo, now) &&
            nothingElse(now.value, terms.lot, terms.bidIn) &&
            before(self, terms.until) &&
            inSight(self, terms.until)
          )
        )
          return false;
        const state = auctionData({ ...terms, best: bid });
        if (terms.best === null) {
          const next = add(now.value, terms.bidIn, bid.amount);
          return bid.amount >= terms.start && goesOn(self, now, state, next) && sameAda(self, now, next);
        }
        const last = terms.best;
        const next = add(now.value, terms.bidIn, bid.amount - last.amount);
        return bid.amount >= last.amount + terms.raise && gets(self, last.payTo, terms.bidIn, last.amount, own) && goesOn(self, now, state, next) && sameAda(self, now, next);
      }
      case 1:
        if (!after(self, terms.until)) return false;
        if (terms.best === null) return payable(terms.payTo, now) && getsAll(self, terms.payTo, now.value, own);
        return gets(self, terms.payTo, terms.bidIn, terms.best.amount, own) && getsAll(self, terms.best.payTo, add(now.value, terms.bidIn, -terms.best.amount), own);
      default:
        return terms.best === null && has(self.signatories, terms.seller);
    }
  },
  open(terms, me, now) {
    const thing = amountIn(terms.thing, "thing");
    const start = amountIn(terms.start, "start");
    if (thing.unit === start.unit) refuse("what is auctioned and what is bid are two different things", "start");
    return {
      datum: { seller: me.key, payTo: me.address, lot: tokenOf(thing.unit), bidIn: tokenOf(start.unit), start: start.quantity, raise: wholeOf(terms.raise, "raise"), until: BigInt(now + spanIn(terms.lasts, "lasts")), best: null },
      value: putIn(thing),
    };
  },
  actions: [
    {
      name: "bid",
      label: "Bid",
      fields: [{ name: "amount", label: "Your bid", kind: "amount" }],
      cannot: (inst, me, now) => (inst.datum.seller === me.key ? "It is your own auction." : BigInt(now) >= inst.datum.until ? "The auction is over." : null),
      move(inst, me, now, input) {
        const d = inst.datum;
        const bid: Bid = { by: me.key, payTo: me.address, amount: wholeOf(input.amount, "amount") };
        const next = { datum: { ...d, best: bid }, value: add(inst.value, d.bidIn, bid.amount - (d.best?.amount ?? 0n)) };
        const outputs = [stays(inst, auctionData(next.datum), next.value), ...(d.best ? [paid(d.best.payTo, amountOf(d.bidIn, d.best.amount), inst.own)] : [])];
        return { action: constr(0, bidData(bid)), tx: around(inst, me, now, outputs, { before: d.until }), next };
      },
    },
    {
      name: "pay-out",
      label: "Pay it out",
      cannot: (inst, _me, now) => (BigInt(now) < inst.datum.until ? "The auction is not over yet." : null),
      move(inst, me, now) {
        const d = inst.datum;
        if (d.best === null) return { action: PAY_OUT, tx: around(inst, me, now, [paid(d.payTo, inst.value, inst.own)]), next: null, rest: d.payTo };
        return {
          action: PAY_OUT,
          tx: around(inst, me, now, [paid(d.payTo, amountOf(d.bidIn, d.best.amount), inst.own), paid(d.best.payTo, add(inst.value, d.bidIn, -d.best.amount), inst.own)]),
          next: null,
          rest: d.best.payTo,
        };
      },
    },
    {
      name: "take-back",
      label: "Take it back",
      cannot: (inst, me) => (inst.datum.seller !== me.key ? "Only the seller can take it back." : inst.datum.best !== null ? "Somebody has bid. It cannot be taken back any more." : null),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
  ],
  roles: (d) => [
    { role: "seller", key: d.seller, address: d.payTo },
    { role: "bidder", key: d.best?.by ?? null, address: d.best?.payTo ?? null },
  ],
  facts: (inst) => [
    inst.datum.best === null ? { label: "Bids start at", amount: { unit: unitOf(inst.datum.bidIn), quantity: inst.datum.start } } : { label: "The highest bid", amount: { unit: unitOf(inst.datum.bidIn), quantity: inst.datum.best.amount } },
    { label: "The smallest bid now", amount: { unit: unitOf(inst.datum.bidIn), quantity: smallest(inst.datum) } },
    { label: "It ends", at: Number(inst.datum.until) },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const seller = tell.me(d.seller, d.payTo);
    const lot = tell.amount(d.lot, ofToken(end.value, d.lot));
    if (end.action === "pay-out" && d.best !== null) {
      const bid = tell.amount(d.bidIn, d.best.amount);
      if (tell.me(d.best.by, d.best.payTo)) return `You won ${lot} with a bid of ${bid}.`;
      if (seller) return `${tell.name(d.best.by, d.best.payTo)} won it with a bid of ${bid}. You were paid ${bid}.`;
      return `${tell.name(d.best.by, d.best.payTo)} won ${lot} with a bid of ${bid}.`;
    }
    if (end.action === "take-back") return seller ? "Nobody bid. You took it back." : `Nobody bid. ${tell.name(d.seller, d.payTo)} took it back.`;
    return seller ? "Nobody bid. It was sent back to you." : `Nobody bid. It was sent back to ${tell.name(d.seller, d.payTo)}.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const open = BigInt(now) < d.until;
    const end = { at: Number(d.until) };
    const best = d.best === null ? null : tell.amount(d.bidIn, d.best.amount);
    if (tell.me(d.seller, d.payTo)) {
      if (open) return best === null ? ["Waiting for a first bid. It ends ", end, ". Until somebody bids you can take it back."] : ["The highest bid is ", best, ". It ends ", end, "."];
      return best === null ? ["Nobody bid. Pay it out and it comes back to you."] : ["It is over. Pay it out: the highest bidder gets it, and you get ", best, "."];
    }
    const mine = d.best !== null && tell.me(d.best.by, d.best.payTo);
    if (open) return mine ? ["Your bid of ", best!, " is the highest. It ends ", end, "."] : ["Bids are taken until ", end, "."];
    return mine ? ["You won. Pay it out and it is yours."] : ["It is over. Anybody can pay it out."];
  },
  example_terms: () => ({ thing: { unit: SEA_ATLAS, quantity: "1" }, start: { unit: "lovelace", quantity: ADA_OF(240).toString() }, raise: ADA_OF(10).toString(), lasts: 7 * DAY }),
  starts: { seller: { [SEA_ATLAS]: 1n }, a: { lovelace: ADA_OF(240) }, b: { lovelace: ADA_OF(260) } },
  endings: [
    { id: "wins", label: "The highest bid wins", tick: END, steps: [PUT_IN, A_BIDS, b_bids(6 * DAY + 21 * HOUR), paid_out(7 * DAY + 9 * SECOND, "B")] },
    {
      id: "waiting",
      label: "Bidding on a waiting bid",
      tick: END,
      steps: [
        PUT_IN,
        A_BIDS,
        b_bids(4 * DAY, { says: "A's bid is still waiting for a block when B bids ₳260 on top of it. B's transaction can only follow A's.", then: "Both are in block {block}, one after the other. B's ₳260 lies in the contract and A has their ₳240 back." }),
        paid_out(7 * DAY + 9 * SECOND, "B"),
      ],
    },
    {
      id: "at-once",
      label: "Two bids at once",
      tick: END,
      steps: [
        PUT_IN,
        A_BIDS,
        b_bids(4 * DAY, { stale: true, stop: "B bids too", says: "At the same moment B bids too, on the contract as it was before A's bid. Only one of the two can have it.", then: "The network took A's and refuses B's: what it wanted to spend is gone. B's money never left the wallet." }),
        b_bids(4 * DAY + 2 * MINUTE, { stop: "B bids again", says: "B bids again, this time on top of A's bid." }),
        paid_out(7 * DAY + 9 * SECOND, "B"),
      ],
    },
    {
      id: "late",
      label: "A bid comes too late",
      tick: END,
      steps: [
        PUT_IN,
        A_BIDS,
        b_bids(7 * DAY + MINUTE, { stop: "B bids, late", refused: true, says: "A minute after the end B bids ₳260.", then: "The contract refuses it: the time is over. B's money never left the wallet, and A's bid stands." }),
        paid_out(7 * DAY + 2 * MINUTE, "A"),
      ],
    },
    {
      id: "back",
      label: "The seller takes it back",
      tick: END,
      steps: [PUT_IN, { stop: "Taken back", by: "seller", at: DAY, act: "take-back", says: "Nobody has bid yet, so the seller can still change their mind, and signs.", then: "It is in block {block}. The seller has the Sea atlas again. After the first bid this would be refused." }],
    },
    {
      id: "nobody",
      label: "Nobody bids",
      tick: END,
      steps: [PUT_IN, { stop: "Sent back", by: "anybody", at: 7 * DAY + 9 * SECOND, act: "pay-out", says: "The time is over and nobody has bid. Anybody can send it back, and only to the seller.", then: "It is in block {block}. The seller has the Sea atlas again." }],
    },
  ],
};
