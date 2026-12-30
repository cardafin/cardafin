// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The run scripts/contracts-devnet.mjs makes against a devnet, made here
// against lucid's Emulator: the same function, so what the devnet is asked
// to prove is code that has been seen to work.

import test from "node:test";
import assert from "node:assert/strict";
import { Emulator, generateEmulatorAccount } from "@lucid-evolution/lucid";

import { sellLife } from "./sell-life.ts";

test("one Sell contract, from a made token to the buyer holding it", async () => {
  // As on a devnet after its faucet: each has one coin of plain ADA and nothing else.
  const seller = generateEmulatorAccount({ lovelace: 100_000_000n });
  const buyer = generateEmulatorAccount({ lovelace: 100_000_000n });
  const emulator = new Emulator([seller, buyer]);
  const said: string[] = [];
  const report = await sellLife({
    provider: emulator,
    network: "Custom",
    seller: seller.seedPhrase,
    buyer: buyer.seedPhrase,
    price: 25_000_000n,
    now: () => emulator.now(),
    landed: async () => {
      emulator.awaitBlock(1);
    },
    say: (line) => said.push(line),
  });
  assert.equal(report.script.hash, "3463b3bf6a9052125d954938a82656fc7ac8633b6f49f1bfe27c1fd1");
  assert.match(report.script.address, /^addr_test1w/);
  assert.equal(report.opened.holds[report.token], "1");
  assert.deepEqual(report.after, { contractSpent: true, buyerHoldsToken: true, sellerPaid: "25000000" });
  assert.ok(BigInt(report.bought.mem) > 0n && BigInt(report.bought.steps) > 0n);
  assert.equal(said.length, 3);
});
