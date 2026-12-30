// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Sell for a price: contracts/validators/sell.ak.

import type { Data } from "../data.ts";
import { bytes, constr, int, option } from "../data.ts";
import type { Kind } from "../kind.ts";
import { addressIn, amountIn, amountOf, around, DAY, kept, keyOf, paid, putIn, SECOND, spanIn } from "../kind.ts";
import type { Address, Token } from "../ledger.ts";
import { addressData, after, before, gets, getsAll, has, here, payable, tokenData, tokenOf, unitOf } from "../ledger.ts";
import { ADA_OF, caseOf, NOTE_BESIDE, NOTE_NOBODY, SEA_ATLAS } from "./common.ts";

export type Offer = { readonly seller: string; readonly payTo: Address; readonly price: bigint; readonly priceIn: Token; readonly until: bigint; readonly buyer: string | null };

const BUY: Data = constr(0);
const TAKE_BACK: Data = constr(1);

export const sell: Kind<Offer> = {
  id: "sell",
  module: "sell",
  terms: "Offer",
  cases: 2,
  title: "Sell for a price",
  summary: "Sell a token. It and the money change hands at the same moment, so nobody has to go first.",
  tags: ["Escrow", "Swap", "Trade"],
  button: "Sell something",
  example: ["For example: I sell ", { b: "my sea atlas" }, " for ", { b: "₳240" }, ". Whoever pays that within ", { b: "7 days" }, " has it, at once. Until then I can take it back."],
  other: "Do you want to buy? Open the link that the seller gives you.",
  picture: "swap",
  codeNote: "The contract, in Aiken",
  who: {
    rows: [
      { what: "Buy it", who: "Anybody who pays, or only the person the seller chose", checks: "The whole price reaches the seller in the same transaction, before the last day. If it is for one person, their signature", goes: "Where whoever paid says" },
      { what: "Take it back", who: "Only the seller", only: true, checks: "The seller's signature", goes: "Where the seller says" },
      { what: "Send it back after the last day", who: "Anybody", checks: "The last day is over", goes: "Only to the seller, all of it" },
    ],
    notes: [
      NOTE_NOBODY,
      { title: "Nothing is stuck", text: "The seller can always take it back with the wallet that put it in. If that wallet is lost, so is what is in the contract, as everything else in it." },
      NOTE_BESIDE("whoever buys the token gets that too."),
      { title: "What a contract cannot know", text: "Whether the token is worth its price, or whether its maker keeps their word. Look at the token before you pay." },
    ],
  },
  parties: [
    { role: "seller", initial: "S", name: "Seller", short: "seller", side: "left" },
    { role: "buyer", initial: "B", name: "Buyer", short: "buyer", side: "right" },
  ],
  fields: [
    { name: "thing", label: "What you sell", kind: "thing" },
    { name: "price", label: "For how much", kind: "money" },
    { name: "lasts", label: "For how long it is for sale", kind: "span", eg: 7 },
    { name: "only", label: "Only for one person", kind: "person", optional: true, hint: "Leave empty and anybody can buy it." },
  ],
  datumData: (d) => constr(0, bytes(d.seller), addressData(d.payTo), int(d.price), tokenData(d.priceIn), int(d.until), option(d.buyer, bytes)),
  check(offer, action, own, self) {
    const now = here(self.inputs, own);
    switch (caseOf(action, 2).index) {
      case 0:
        return (offer.buyer === null || has(self.signatories, offer.buyer)) && offer.price > 0n && payable(offer.payTo, now) && before(self, offer.until) && gets(self, offer.payTo, offer.priceIn, offer.price, own);
      default:
        return has(self.signatories, offer.seller) || (after(self, offer.until) && payable(offer.payTo, now) && getsAll(self, offer.payTo, now.value, own));
    }
  },
  open(terms, me, now) {
    const thing = amountIn(terms.thing, "thing");
    const price = amountIn(terms.price, "price");
    const only = terms.only === undefined || terms.only === null ? null : keyOf(addressIn(terms.only, "only"), "only");
    return {
      datum: { seller: me.key, payTo: me.address, price: price.quantity, priceIn: tokenOf(price.unit), until: BigInt(now + spanIn(terms.lasts, "lasts")), buyer: only },
      value: putIn(thing),
    };
  },
  actions: [
    {
      name: "buy",
      label: "Buy it",
      cannot: (inst, me, now) => (inst.datum.seller === me.key ? "It is your own. You can take it back." : BigInt(now) >= inst.datum.until ? "The last day is over." : inst.datum.buyer !== null && inst.datum.buyer !== me.key ? "It is for somebody else." : null),
      move: (inst, me, now) => ({
        action: BUY,
        tx: around(inst, me, now, [paid(inst.datum.payTo, amountOf(inst.datum.priceIn, inst.datum.price), inst.own), kept(me.address, inst.value)], { before: inst.datum.until }),
        next: null,
        rest: me.address,
      }),
    },
    {
      name: "take-back",
      label: "Take it back",
      cannot: (inst, me) => (inst.datum.seller === me.key ? null : "Only the seller can take it back."),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [kept(me.address, inst.value)]), next: null, rest: me.address }),
    },
    {
      name: "send-back",
      label: "Send it back to the seller",
      cannot: (inst, me, now) => (inst.datum.seller === me.key ? "You can simply take it back." : BigInt(now) < inst.datum.until ? "The last day is not over yet." : null),
      move: (inst, me, now) => ({ action: TAKE_BACK, tx: around(inst, me, now, [paid(inst.datum.payTo, inst.value, inst.own)]), next: null, rest: inst.datum.payTo }),
    },
  ],
  roles: (d) => [
    { role: "seller", key: d.seller, address: d.payTo },
    { role: "buyer", key: d.buyer, address: null },
  ],
  facts: (inst) => [
    { label: "The price", amount: { unit: unitOf(inst.datum.priceIn), quantity: inst.datum.price } },
    { label: "For sale until", at: Number(inst.datum.until) },
    { label: "Who can buy", text: inst.datum.buyer === null ? "Anybody" : "Only the person the seller chose" },
  ],
  outcome(end, tell) {
    const d = end.datum;
    const seller = tell.me(d.seller, d.payTo);
    const price = tell.amount(d.priceIn, d.price);
    if (end.action === "buy") {
      if (tell.me(end.by.key, end.by.address)) return `You bought ${tell.things(end.value)} for ${price}.`;
      if (seller) return `${tell.name(end.by.key, end.by.address)} bought it for ${price}. You were paid ${price}.`;
      return `${tell.name(end.by.key, end.by.address)} bought ${tell.things(end.value)} for ${price}.`;
    }
    if (end.action === "take-back") return seller ? "Nobody bought it. You took it back." : `Nobody bought it. ${tell.name(d.seller, d.payTo)} took it back.`;
    return seller ? "Nobody bought it. It was sent back to you." : `Nobody bought it. It was sent back to ${tell.name(d.seller, d.payTo)}.`;
  },
  standing(inst, tell, now) {
    const d = inst.datum;
    const open = BigInt(now) < d.until;
    const last = { at: Number(d.until) };
    if (tell.me(d.seller, d.payTo)) return open ? ["Waiting for a buyer, until ", last, ". You can take it back."] : ["Nobody bought it by ", last, ". You can take it back."];
    if (!open) return ["The last day is over. Anybody can send it back to the seller."];
    if (d.buyer !== null && !tell.me(d.buyer)) return ["It is for one person only, and that is not you."];
    return ["For sale for ", tell.amount(d.priceIn, d.price), " until ", last, "."];
  },
  example_terms: () => ({ thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(240).toString() }, lasts: 7 * DAY }),
  starts: { seller: { [SEA_ATLAS]: 1n }, buyer: { lovelace: ADA_OF(240) } },
  endings: [
    {
      id: "sold",
      label: "It is sold",
      tick: { at: 7 * DAY, label: "The last day", name: "the last day" },
      steps: [
        { stop: "Put in", by: "seller", at: 0, act: "open", says: "The seller puts Sea atlas into the contract. That is where it stays now, with nobody.", then: "It is in block {block}. Whoever pays ₳240 before the last day has it." },
        { stop: "Bought", by: "buyer", at: 3 * DAY, act: "buy", says: "The buyer pays ₳240. The same transaction takes the Sea atlas out: one does not happen without the other.", then: "It is in block {block}. The seller has the money and the buyer has the Sea atlas. Nobody had to go first." },
      ],
    },
    {
      id: "back",
      label: "The seller takes it back",
      steps: [
        { stop: "Put in", by: "seller", at: 0, act: "open", says: "The seller puts Sea atlas into the contract. That is where it stays now, with nobody.", then: "It is in block {block}. Whoever pays ₳240 before the last day has it.", ref: { at: 7 * DAY, name: "the last day" } },
        { stop: "Taken back", by: "seller", at: DAY, act: "take-back", says: "The seller changes their mind and signs. Nobody else's signature would do.", then: "It is in block {block}. The seller has the Sea atlas again, and the contract is empty.", ref: { at: 7 * DAY, name: "the last day" } },
      ],
    },
    {
      id: "nobody",
      label: "Nobody buys it",
      tick: { at: 7 * DAY, label: "The last day", name: "the last day" },
      steps: [
        { stop: "Put in", by: "seller", at: 0, act: "open", says: "The seller puts Sea atlas into the contract. That is where it stays now, with nobody.", then: "It is in block {block}. Whoever pays ₳240 before the last day has it." },
        { stop: "Sent back", by: "anybody", at: 7 * DAY + 9 * SECOND, act: "send-back", says: "The last day is over and nobody has paid. Now anybody can send it back, and only to the seller.", then: "It is in block {block}. The seller has the Sea atlas again without having done anything." },
      ],
    },
  ],
};
