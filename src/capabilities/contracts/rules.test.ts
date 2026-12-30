// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every ending of every contract, walked: each step goes the way the ending
// says, nothing is made or lost on the way, and everybody ends up with what
// the words promise.

import test from "node:test";
import assert from "node:assert/strict";
import { encodeData, bytes, constr, int, list, map, dataHex } from "./data.ts";
import { ADA_OF, SEA_ATLAS } from "./kinds/common.ts";
import { KINDS, kindById } from "./kinds/index.ts";
import { add, valueOf } from "./ledger.ts";
import type { Chip, PlayedEnding } from "./preview.ts";
import { play, span } from "./preview.ts";

const total = (chips: readonly (readonly Chip[] | null)[]): Record<string, bigint> => {
  const sum: Record<string, bigint> = {};
  for (const c of chips.flatMap((x) => x ?? [])) sum[c.unit] = (sum[c.unit] ?? 0n) + BigInt(c.quantity);
  return sum;
};

const ending = (kind: string, id: string): PlayedEnding => {
  const k = kindById(kind)!;
  return play(k, k.endings.find((e) => e.id === id)!);
};
const has = (played: PlayedEnding, role: string): Record<string, bigint> => total([played.steps.at(-1)!.holdings[role]!]);

test("the six kinds, in the order of the page", () => {
  assert.deepEqual(KINDS.map((k) => k.id), ["sell", "parts", "overtime", "borrow", "switch", "auction"]);
  assert.deepEqual(KINDS.map((k) => k.title), ["Sell for a price", "Pay in parts", "Paid over time", "Borrow on a token", "Dead man’s switch", "Highest bid wins"]);
});

for (const kind of KINDS) {
  for (const spec of kind.endings) {
    test(`${kind.id}: "${spec.label}" goes as it says, and nothing is made or lost`, () => {
      const played = play(kind, spec);
      assert.equal(played.steps[0]!.act, "open");
      let before: Record<string, bigint> | undefined;
      for (const step of played.steps) {
        assert.equal(step.asExpected, true, `${step.stop}: the rule said ${step.verdict}`);
        const now = total([...Object.values(step.holdings), step.contract]);
        if (before) assert.deepEqual(now, before, `${step.stop}: the totals changed`);
        before = now;
        if (step.refused) assert.deepEqual(step.moved, [], `${step.stop}: refused, yet something moved`);
        assert.ok(step.says.length > 0 && step.then.length > 0 && !step.then.includes("{block}"));
      }
    });
  }
}

test("every action of every kind is used by some ending, and every ending but the open-ended ones leaves the contract empty", () => {
  for (const kind of KINDS) {
    const used = new Set(kind.endings.flatMap((e) => e.steps.map((s) => s.act)));
    for (const a of kind.actions) assert.ok(used.has(a.name), `${kind.id}: no ending uses "${a.name}"`);
    for (const spec of kind.endings) {
      const last = play(kind, spec).steps.at(-1)!;
      const goesOn = ["overtime/early", "overtime/giver", "switch/touch", "switch/early"].includes(`${kind.id}/${spec.id}`);
      assert.equal(last.contract === null, !goesOn, `${kind.id}/${spec.id}`);
    }
  }
});

test("who has what at the end", () => {
  assert.deepEqual(has(ending("sell", "sold"), "seller"), { lovelace: ADA_OF(240) });
  assert.deepEqual(has(ending("sell", "sold"), "buyer"), { [SEA_ATLAS]: 1n });
  assert.deepEqual(has(ending("sell", "back"), "seller"), { [SEA_ATLAS]: 1n });
  assert.deepEqual(has(ending("sell", "nobody"), "seller"), { [SEA_ATLAS]: 1n });
  assert.deepEqual(has(ending("sell", "nobody"), "buyer"), { lovelace: ADA_OF(240) });

  assert.deepEqual(has(ending("parts", "paid"), "seller"), { lovelace: ADA_OF(240) });
  assert.deepEqual(has(ending("parts", "paid"), "buyer"), { [SEA_ATLAS]: 1n });
  for (const id of ["missed", "late", "back", "never"]) {
    assert.deepEqual(has(ending("parts", id), "seller"), { [SEA_ATLAS]: 1n }, id);
    assert.deepEqual(has(ending("parts", id), "buyer"), { lovelace: ADA_OF(240) }, id);
  }

  assert.deepEqual(has(ending("overtime", "each"), "receiver"), { lovelace: ADA_OF(300) });
  assert.deepEqual(has(ending("overtime", "wait"), "receiver"), { lovelace: ADA_OF(300) });
  assert.deepEqual(has(ending("overtime", "giver"), "giver"), {});
  assert.deepEqual(has(ending("overtime", "giver"), "receiver"), { lovelace: ADA_OF(100) });

  assert.deepEqual(has(ending("borrow", "paid"), "borrower"), { [SEA_ATLAS]: 1n });
  assert.deepEqual(has(ending("borrow", "paid"), "lender"), { lovelace: ADA_OF(105) });
  for (const id of ["kept", "late"]) {
    assert.deepEqual(has(ending("borrow", id), "borrower"), { lovelace: ADA_OF(105) }, id);
    assert.deepEqual(has(ending("borrow", id), "lender"), { [SEA_ATLAS]: 1n }, id);
  }
  assert.deepEqual(has(ending("borrow", "nobody"), "borrower"), { [SEA_ATLAS]: 1n, lovelace: ADA_OF(5) });

  assert.deepEqual(has(ending("switch", "silence"), "heir"), { [SEA_ATLAS]: 1n, lovelace: ADA_OF(500) });
  assert.deepEqual(has(ending("switch", "out"), "owner"), { [SEA_ATLAS]: 1n, lovelace: ADA_OF(500) });
  assert.deepEqual(has(ending("switch", "early"), "heir"), {});

  for (const id of ["wins", "waiting", "at-once"]) {
    assert.deepEqual(has(ending("auction", id), "seller"), { lovelace: ADA_OF(260) }, id);
    assert.deepEqual(has(ending("auction", id), "a"), { lovelace: ADA_OF(240) }, id);
    assert.deepEqual(has(ending("auction", id), "b"), { [SEA_ATLAS]: 1n }, id);
  }
  assert.deepEqual(has(ending("auction", "late"), "a"), { [SEA_ATLAS]: 1n });
  assert.deepEqual(has(ending("auction", "late"), "b"), { lovelace: ADA_OF(260) });
  assert.deepEqual(has(ending("auction", "late"), "seller"), { lovelace: ADA_OF(240) });
  assert.deepEqual(has(ending("auction", "nobody"), "seller"), { [SEA_ATLAS]: 1n });
});

test("the picture of the screenshots: the auction after A's bid, and the blocks and days under the line", () => {
  const wins = ending("auction", "wins");
  const [putIn, aBids, bBids, paidOut] = wins.steps;
  assert.deepEqual(aBids!.contract, [{ unit: "lovelace", quantity: ADA_OF(240).toString() }, { unit: SEA_ATLAS, quantity: "1" }]);
  assert.deepEqual(aBids!.holdings, { seller: [], a: [], b: [{ unit: "lovelace", quantity: ADA_OF(260).toString() }] });
  assert.deepEqual(aBids!.moved, [{ unit: "lovelace", quantity: ADA_OF(240).toString(), from: "a", to: "contract" }]);
  assert.deepEqual([putIn!.block, aBids!.block, bBids!.block, paidOut!.block], [41_200, 58_480, 70_900, 71_440]);
  assert.deepEqual([putIn!.clock, aBids!.clock, bBids!.clock, paidOut!.clock], ["7 days left", "3 days left", "3 hours left", "9 seconds after the end"]);
  assert.equal(aBids!.then, "It is in block 58,480. Now the money lies in the contract with the Sea atlas.");
  assert.equal(new Date(bBids!.at).toISOString(), "2026-12-29T15:00:00.000Z");
  const back = ending("sell", "back");
  assert.deepEqual(back.steps.map((s) => [s.stop, s.block, s.clock]), [["Put in", 41_200, "7 days left"], ["Taken back", 45_520, "6 days left"]]);
  assert.deepEqual(back.steps[0]!.moved, [{ unit: SEA_ATLAS, quantity: "1", from: "seller", to: "contract" }]);
});

test("two bids at once: the network refuses the second, the contract is never asked", () => {
  const second = ending("auction", "at-once").steps[2]!;
  assert.equal(second.verdict, "stale");
  assert.equal(second.refused, true);
  assert.equal(second.asked, undefined);
});

test("spans read as a person says them", () => {
  assert.deepEqual([9_000, 60_000, 3 * 3_600_000, 86_400_000, 7 * 86_400_000].map(span), ["9 seconds", "1 minute", "3 hours", "1 day", "7 days"]);
});

test("values keep the network's order, and nothing of which there is none", () => {
  const b = { policy: "bb".repeat(28), name: "01" };
  const a = { policy: "aa".repeat(28), name: "02" };
  let v = valueOf({ lovelace: 5n });
  v = add(v, b, 3n);
  v = add(v, a, 1n);
  v = add(v, { policy: a.policy, name: "01" }, 7n);
  assert.deepEqual(v, [["", [["", 5n]]], [a.policy, [["01", 7n], ["02", 1n]]], [b.policy, [["01", 3n]]]]);
  assert.deepEqual(add(add(v, b, -3n), a, -1n), [["", [["", 5n]]], [a.policy, [["01", 7n]]]]);
});

test("Plutus Data is written as the ledger reads it", () => {
  assert.equal(dataHex(constr(0, int(1), bytes("ff"))), "d8799f0141ffff");
  assert.equal(dataHex(constr(1)), "d87a80");
  assert.equal(dataHex(constr(7, int(-1))), "d905009f20ff");
  assert.equal(dataHex(list([])), "80");
  assert.equal(dataHex(map([[bytes(""), int(24)]])), "a1401818");
  assert.equal(dataHex(int(2n ** 64n)), "c249010000000000000000");
  assert.equal(dataHex(int(1_000_000)), "1a000f4240");
  const long = encodeData(bytes("ab".repeat(70)));
  assert.deepEqual([...long.slice(0, 3)], [0x5f, 0x58, 0x40]);
  assert.equal(long.at(-1), 0xff);
  assert.equal(long.length, 1 + 2 + 64 + 1 + 6 + 1);
});
