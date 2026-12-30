// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What other accounts lend, and in what order: plain ADA first, then coins
// that hold tokens too, the most ADA to spare first, as few as it takes.

import test from "node:test";
import assert from "node:assert/strict";

import { minAdaFor } from "../core/tx-build.ts";
import type { Utxo } from "../core/types.ts";
import { testWalletAccount } from "../adapters/testnet/scenario.ts";
import type { AccountLender } from "../ports/funds.ts";
import { changeOf, coinsOf, LEND_MIXED_AT_MOST, lendable, offers, payerOf, returnsOf, spareAda } from "./lending.ts";

const MAIN = testWalletAccount("alice", 0);
const OTHER = testWalletAccount("alice", 1);
const mainChange = MAIN.address("base", "internal", 0).address;
const otherChange = OTHER.address("base", "internal", 0).address;
const TOKEN = (n: number): string => `${"ab".repeat(28)}${n.toString(16).padStart(4, "0")}`;
let made = 0;
const coin = (address: string, lovelace: bigint, tokens: Record<string, bigint> = {}): Utxo => ({ txHash: (made += 1).toString(16).padStart(64, "0"), outputIndex: 0, address, assets: { lovelace, ...tokens } });

test("nothing to lend: no offer", () => {
  assert.deepEqual(offers([]), []);
  assert.deepEqual(offers([{ rewardAddress: MAIN.rewardAddress, utxos: [], mixed: [], changeAddress: mainChange }]), []);
  assert.equal(lendable([]), 0n);
});

test("plain ADA is the first offer, alone; a lender known without `mixed` lends as before", () => {
  const plain = coin(mainChange, 50_000_000n);
  const old: AccountLender = { rewardAddress: MAIN.rewardAddress, utxos: [plain], changeAddress: mainChange };
  const list = offers([old]);
  assert.equal(list.length, 1);
  assert.deepEqual(coinsOf(list[0]!), [plain]);
  assert.deepEqual(returnsOf(list[0]!), []);
  assert.equal(changeOf(list[0]!), mainChange);
  assert.equal(lendable([old]), 50_000_000n);
});

test("coins that hold tokens come after the plain ADA, the most ADA to spare first, 1, 2, 4, … of them; their tokens go back to the account each came out of", () => {
  const plain = coin(mainChange, 2_000_000n);
  const small = coin(mainChange, 1_500_000n, { [TOKEN(1)]: 1n });
  const big = coin(mainChange, 40_000_000n, { [TOKEN(2)]: 5n });
  const mid = coin(otherChange, 9_000_000n, { [TOKEN(3)]: 2n, [TOKEN(2)]: 1n });
  const lenders: AccountLender[] = [
    { rewardAddress: MAIN.rewardAddress, utxos: [plain], mixed: [small, big], changeAddress: mainChange },
    { rewardAddress: OTHER.rewardAddress, utxos: [], mixed: [mid], changeAddress: otherChange },
  ];
  const list = offers(lenders);
  assert.deepEqual(list.map((o) => o.mixed), [0, 1, 2, 3]);
  assert.deepEqual(coinsOf(list[0]!), [plain], "first the plain ADA alone");
  assert.deepEqual(coinsOf(list[1]!), [plain, big], "then with the coin that has the most to spare");
  assert.deepEqual(returnsOf(list[1]!), [{ address: mainChange, assets: { [TOKEN(2)]: 5n } }]);
  assert.deepEqual(coinsOf(list[2]!), [plain, big, mid]);
  assert.deepEqual(returnsOf(list[2]!), [
    { address: mainChange, assets: { [TOKEN(2)]: 5n } },
    { address: otherChange, assets: { [TOKEN(3)]: 2n, [TOKEN(2)]: 1n } },
  ], "each account takes its own tokens back: the same token in two accounts stays apart");
  assert.deepEqual(returnsOf(list[3]!)[0], { address: mainChange, assets: { [TOKEN(1)]: 1n, [TOKEN(2)]: 5n } }, "one output per account, whatever number of its coins went in");
  assert.equal(changeOf(list[3]!), mainChange, "what is over goes to the first lender");
  assert.equal(payerOf(list[2]!, [{ txHash: mid.txHash, outputIndex: 0 }]), OTHER.rewardAddress);
  assert.equal(payerOf(list[2]!, [{ txHash: mid.txHash, outputIndex: 0 }, { txHash: big.txHash, outputIndex: 0 }]), MAIN.rewardAddress);

  // A coin lends its ADA less what must go back beside its tokens.
  const least = minAdaFor({ address: mainChange, assets: { [TOKEN(2)]: 5n } });
  assert.equal(spareAda(big, mainChange), 40_000_000n - least);
  assert.equal(spareAda(plain, mainChange), 2_000_000n);
  const backMain = minAdaFor({ address: mainChange, assets: { [TOKEN(1)]: 1n, [TOKEN(2)]: 5n } });
  const backOther = minAdaFor({ address: otherChange, assets: { [TOKEN(3)]: 2n, [TOKEN(2)]: 1n } });
  assert.equal(lendable(lenders), 2_000_000n + 1_500_000n + 40_000_000n - backMain + 9_000_000n - backOther);
});

test("with no plain ADA at all the first offer is one coin with tokens; never more than the most allowed", () => {
  const many = Array.from({ length: LEND_MIXED_AT_MOST + 9 }, (_, i) => coin(mainChange, 1_500_000n + BigInt(i) * 1000n, { [TOKEN(100 + i)]: 1n }));
  const list = offers([{ rewardAddress: MAIN.rewardAddress, utxos: [], mixed: many, changeAddress: mainChange }]);
  assert.deepEqual(list.map((o) => o.mixed), [1, 2, 4, 8, 16]);
  assert.equal(LEND_MIXED_AT_MOST, 16);
  assert.deepEqual(coinsOf(list[0]!), [many.at(-1)], "the one with the most ADA");
  assert.equal(coinsOf(list.at(-1)!).length, LEND_MIXED_AT_MOST);
});
