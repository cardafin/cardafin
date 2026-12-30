// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What a contract says to whoever looks at it: one plain line once it is
// over, for every way every kind can end and for each person it could be
// said to; one line of where it stands while it is open; and what a step
// moved, from whom to whom.

import test from "node:test";
import assert from "node:assert/strict";
import type { Ended, Instance, Kind, Me, Say, Teller } from "./kind.ts";
import { BESIDE } from "./kind.ts";
import { SEA_ATLAS } from "./kinds/common.ts";
import { KINDS } from "./kinds/index.ts";
import type { Address, OutRef } from "./ledger.ts";
import { assetsOf, sameAddress, unitOf, valueOf, verdict } from "./ledger.ts";
import { castOf, EXAMPLE_SCRIPT, settle, START } from "./preview.ts";
import { amountWords, movedIn } from "./service.ts";

const INFO = new Map([[SEA_ATLAS, { name: "Sea atlas", ticker: null, decimals: 0 }]]);
const own = (n: number): OutRef => ({ txId: (0x10 + n).toString(16).padStart(2, "0").repeat(32), index: 0 });

/** The words as `viewer` (a role of the cast, or "nobody") would read them; everybody else is called by their role. */
function teller(cast: Record<string, Me>, viewer: string): Teller {
  const roleOf = (key: string | null, address: Address | null | undefined): string | undefined =>
    Object.keys(cast).find((r) => (key !== null && cast[r]!.key === key) || (address != null && sameAddress(cast[r]!.address, address)));
  return {
    me: (key, address) => roleOf(key, address) === viewer,
    name: (key, address) => `@${roleOf(key, address) ?? "stranger"}`,
    amount: (token, q) => amountWords(unitOf(token), q, INFO),
    things(value) {
      const assets = assetsOf(value);
      const parts = Object.entries(assets).filter(([u]) => u !== "lovelace").map(([u, q]) => amountWords(u, q, INFO));
      const money = (assets.lovelace ?? 0n) - BESIDE;
      if (parts.length === 0 || money > 0n) parts.push(amountWords("lovelace", money > 0n ? money : (assets.lovelace ?? 0n), INFO));
      return parts.join(" and ");
    },
  };
}

type Walked = { ended: Ended<unknown> | null; standing: { at: number; inst: Instance<unknown> }[] };

/** An ending of a kind, step by step as the service makes them: the contract before each step, and how it ended. */
function walk(kind: Kind, endingId: string): Walked {
  const spec = kind.endings.find((e) => e.id === endingId)!;
  const cast = castOf(kind);
  let inst: Instance<unknown> | null = null;
  let ended: Ended<unknown> | null = null;
  const standing: Walked["standing"] = [];
  spec.steps.forEach((step, n) => {
    const at = START + step.at;
    const me = cast[step.by]!;
    if (step.act === "open") {
      const { datum, value } = kind.open(kind.example_terms(cast, START), me, at);
      inst = { own: own(n), script: EXAMPLE_SCRIPT, datum, value };
      standing.push({ at, inst });
      return;
    }
    if (!inst || step.stale) return;
    const action = kind.actions.find((a) => a.name === step.act)!;
    const move = action.move(inst, me, at, step.input ?? {});
    if (verdict(() => kind.check(inst!.datum, move.action, inst!.own, move.tx)) !== "yes") return;
    if (move.next) {
      inst = { own: own(n), script: inst.script, datum: move.next.datum, value: move.next.value };
      standing.push({ at, inst });
    } else {
      ended = { action: step.act, by: me, datum: inst.datum, value: inst.value };
      inst = null;
    }
  });
  return { ended, standing };
}

const text = (say: Say): string => say.map((p) => (typeof p === "string" ? p : "<day>")).join("");

/** kind/ending → what each one who looks is told. "nobody" is somebody who is no party to it. */
const OUTCOMES: Record<string, Record<string, string>> = {
  "sell/sold": {
    buyer: "You bought 1 Sea atlas for ₳240.",
    seller: "@buyer bought it for ₳240. You were paid ₳240.",
    nobody: "@buyer bought 1 Sea atlas for ₳240.",
  },
  "sell/back": { seller: "Nobody bought it. You took it back.", buyer: "Nobody bought it. @seller took it back." },
  "sell/nobody": { seller: "Nobody bought it. It was sent back to you.", nobody: "Nobody bought it. It was sent back to @seller." },
  "parts/paid": {
    buyer: "You paid all 3 parts, ₳240 in all. 1 Sea atlas is yours.",
    seller: "@buyer paid all 3 parts. You were paid ₳240.",
    nobody: "@buyer paid all 3 parts, ₳240 in all, and has 1 Sea atlas.",
  },
  "parts/missed": {
    buyer: "A part was missed. You have your ₳80 back, and @seller has 1 Sea atlas back.",
    seller: "A part was missed. You have 1 Sea atlas back, and @buyer has their ₳80 back.",
    nobody: "A part was missed. Each has their own back: 1 Sea atlas, and ₳80.",
  },
  "parts/late": {
    buyer: "A part was missed. You have your ₳80 back, and @seller has 1 Sea atlas back.",
    seller: "A part was missed. You have 1 Sea atlas back, and @buyer has their ₳80 back.",
  },
  "parts/back": { seller: "Nothing was paid. You took it back.", buyer: "Nothing was paid. @seller took it back." },
  "parts/never": { seller: "No part was paid in time. It was sent back to you.", buyer: "No part was paid in time. It was sent back to @seller." },
  "overtime/each": { receiver: "You took the last part. You were paid ₳300 in all.", giver: "@receiver took the last part: ₳300 in all." },
  "overtime/wait": { receiver: "You took the last part. You were paid ₳300 in all.", nobody: "@receiver took the last part: ₳300 in all." },
  "borrow/paid": {
    borrower: "You paid back ₳105. 1 Sea atlas is yours again.",
    lender: "You were paid back ₳105. @borrower has 1 Sea atlas again.",
    nobody: "It was paid back: ₳105. @borrower has 1 Sea atlas again.",
  },
  "borrow/kept": {
    lender: "It was not paid back. You kept 1 Sea atlas.",
    borrower: "You did not pay back in time. @lender kept 1 Sea atlas.",
    nobody: "It was not paid back. @lender kept 1 Sea atlas.",
  },
  "borrow/late": { lender: "It was not paid back. You kept 1 Sea atlas.", borrower: "You did not pay back in time. @lender kept 1 Sea atlas." },
  "borrow/nobody": { borrower: "Nobody lent. It was sent back to you.", nobody: "Nobody lent. It was sent back to @borrower." },
  "borrow/back": { borrower: "Nobody lent. You took it back.", lender: "Nobody lent. @borrower took it back." },
  "switch/silence": {
    heir: "@owner was not heard from in time. It was passed on to you: 1 Sea atlas and ₳500.",
    owner: "You were not heard from in time. It was passed on to @heir.",
    nobody: "@owner was not heard from in time. It was passed on to @heir.",
  },
  "switch/out": { owner: "You took it out again: 1 Sea atlas and ₳500.", heir: "@owner took it out again." },
  "auction/wins": {
    b: "You won 1 Sea atlas with a bid of ₳260.",
    seller: "@b won it with a bid of ₳260. You were paid ₳260.",
    a: "@b won 1 Sea atlas with a bid of ₳260.",
  },
  // The same end by other roads: a bid on a waiting bid, two bids at once, a bid that came too late.
  "auction/waiting": { b: "You won 1 Sea atlas with a bid of ₳260.", seller: "@b won it with a bid of ₳260. You were paid ₳260." },
  "auction/at-once": { b: "You won 1 Sea atlas with a bid of ₳260.", seller: "@b won it with a bid of ₳260. You were paid ₳260." },
  "auction/late": { a: "You won 1 Sea atlas with a bid of ₳240.", seller: "@a won it with a bid of ₳240. You were paid ₳240.", b: "@a won 1 Sea atlas with a bid of ₳240." },
  "auction/back": { seller: "Nobody bid. You took it back.", a: "Nobody bid. @seller took it back." },
  "auction/nobody": { seller: "Nobody bid. It was sent back to you.", a: "Nobody bid. It was sent back to @seller." },
};

test("every way every kind can end has its line, for each one who could be looking", () => {
  const seen: string[] = [];
  for (const kind of KINDS) {
    const cast = castOf(kind);
    for (const spec of kind.endings) {
      const { ended } = walk(kind, spec.id);
      if (!ended) continue;
      const lines: Record<string, string> = {};
      for (const viewer of [...kind.parties.map((p) => p.role), "nobody"]) lines[viewer] = kind.outcome(ended, teller(cast, viewer));
      const wanted = OUTCOMES[`${kind.id}/${spec.id}`];
      assert.ok(wanted, `${kind.id}/${spec.id} ends the contract, and no line is listed for it`);
      for (const [viewer, line] of Object.entries(wanted)) assert.equal(lines[viewer], line, `${kind.id}/${spec.id}, read by ${viewer}`);
      for (const line of Object.values(lines)) assert.match(line, /^[A-Z@].*\.$/, `${kind.id}/${spec.id}: a whole sentence`);
      seen.push(`${kind.id}/${spec.id}`);
    }
    // Every action that can empty the contract is reached by some ending walked here.
    const reached = new Set(kind.endings.map((spec) => walk(kind, spec.id).ended?.action));
    const first = walk(kind, kind.endings[0]!.id).standing[0]!.inst;
    for (const action of kind.actions) {
      let ends = false;
      try {
        ends = action.move(first, cast[kind.parties[0]!.role]!, START, {}).next === null;
      } catch {
        // an action that needs an input (a bid) goes on
      }
      if (ends) assert.ok(reached.has(action.name), `${kind.id}: no ending walked here ends by "${action.name}"`);
    }
  }
  assert.deepEqual(seen.sort(), Object.keys(OUTCOMES).sort(), "every line listed here was said");
});

test("while it is open, every kind says where it stands, to each one who could be looking", () => {
  for (const kind of KINDS) {
    const cast = castOf(kind);
    for (const spec of kind.endings) {
      for (const { at, inst } of walk(kind, spec.id).standing) {
        for (const viewer of [...kind.parties.map((p) => p.role), "nobody"]) {
          for (const now of [at, at + 400 * 86_400_000]) {
            const line = text(kind.standing(inst, teller(cast, viewer), now));
            assert.match(line, /^[A-Z0-9].*\.$/, `${kind.id}/${spec.id} for ${viewer}: "${line}"`);
          }
        }
      }
    }
  }
  const sell = KINDS.find((k) => k.id === "sell")!;
  const first = walk(sell, "sold").standing[0]!;
  assert.equal(text(sell.standing(first.inst, teller(castOf(sell), "seller"), first.at)), "Waiting for a buyer, until <day>. You can take it back.");
  assert.equal(text(sell.standing(first.inst, teller(castOf(sell), "buyer"), first.at)), "For sale for ₳240 until <day>.");
  assert.equal(text(sell.standing(first.inst, teller(castOf(sell), "nobody"), first.at + 8 * 86_400_000)), "The last day is over. Anybody can send it back to the seller.");
});

test("what a step moved: from whom to whom, without the ADA that only lies beside a token", () => {
  const sell = KINDS.find((k) => k.id === "sell")!;
  const cast = castOf(sell);
  const [seller, buyer] = [cast.seller!, cast.buyer!];
  const holder = (me: Me) => ({ key: me.address.payment.hash, stake: me.address.stake!.hash });
  const opened = sell.open(sell.example_terms(cast, START), seller, START);
  assert.deepEqual(movedIn(seller, valueOf({}), opened.value, []), [{ unit: SEA_ATLAS, quantity: "1", from: holder(seller), to: "contract" }]);
  const inst: Instance<unknown> = { own: own(0), script: EXAMPLE_SCRIPT, datum: opened.datum, value: opened.value };
  const move = sell.actions.find((a) => a.name === "buy")!.move(inst, buyer, START + 1000, {});
  assert.deepEqual(movedIn(buyer, inst.value, valueOf({}), settle(inst, move).gains), [
    { unit: SEA_ATLAS, quantity: "1", from: "contract", to: holder(buyer) },
    { unit: "lovelace", quantity: "240000000", from: holder(buyer), to: holder(seller) },
  ]);

  // A bid that beats another: the new bid goes in, and the old one goes back out of the contract.
  const auction = KINDS.find((k) => k.id === "auction")!;
  const people = castOf(auction);
  const lot = auction.open(auction.example_terms(people, START), people.seller!, START);
  let at: Instance<unknown> = { own: own(0), script: EXAMPLE_SCRIPT, datum: lot.datum, value: lot.value };
  const bid = (who: Me, amount: bigint) => auction.actions.find((a) => a.name === "bid")!.move(at, who, START + 1000, { amount: amount.toString() });
  const first = bid(people.a!, 240_000_000n);
  assert.deepEqual(movedIn(people.a!, at.value, first.next!.value, settle(at, first).gains), [{ unit: "lovelace", quantity: "240000000", from: holder(people.a!), to: "contract" }]);
  at = { own: own(1), script: EXAMPLE_SCRIPT, datum: first.next!.datum, value: first.next!.value };
  const second = bid(people.b!, 260_000_000n);
  assert.deepEqual(movedIn(people.b!, at.value, second.next!.value, settle(at, second).gains), [
    { unit: "lovelace", quantity: "240000000", from: "contract", to: holder(people.a!) },
    { unit: "lovelace", quantity: "260000000", from: holder(people.b!), to: "contract" },
  ]);
  // Paid out by somebody who is neither: the lot to the winner, the bid to the seller, nothing from the one who did it.
  at = { own: own(2), script: EXAMPLE_SCRIPT, datum: second.next!.datum, value: second.next!.value };
  const out = auction.actions.find((a) => a.name === "pay-out")!.move(at, people.anybody!, START + 8 * 86_400_000, {});
  assert.deepEqual(movedIn(people.anybody!, at.value, valueOf({}), settle(at, out).gains), [
    { unit: SEA_ATLAS, quantity: "1", from: "contract", to: holder(people.b!) },
    { unit: "lovelace", quantity: "260000000", from: "contract", to: holder(people.seller!) },
  ]);
});

test("amounts as a sentence says them", () => {
  assert.equal(amountWords("lovelace", 5_000_000n, INFO), "₳5");
  assert.equal(amountWords("lovelace", 1_234_500_000n, INFO), "₳1,234.5");
  assert.equal(amountWords(SEA_ATLAS, 1n, INFO), "1 Sea atlas");
  assert.equal(amountWords(`${"ab".repeat(28)}42424b`, 2550n, new Map([[`${"ab".repeat(28)}42424b`, { name: "Ben Bucks", ticker: "BBK", decimals: 2 }]])), "25.5 BBK");
  assert.equal(amountWords(`${"ab".repeat(28)}42424b`, 3n, new Map()), "3 BBK");
});
