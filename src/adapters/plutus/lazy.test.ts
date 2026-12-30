// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The builder a server is started with: nothing is made until it is asked,
// what cannot be made is said as a refusal and tried again, and a devnet's
// slots are read from what it says and held to its latest block.

import test from "node:test";
import assert from "node:assert/strict";

import { CardafinError } from "../../core/errors.ts";
import type { ContractChain, ContractPlan } from "../../ports/contracts.ts";
import { lazyContractChain, slotsOf } from "./lazy.ts";

const PLAN: ContractPlan = { script: { hash: "", address: "", compiled: "" }, outputs: [], validFrom: null, validTo: null, signers: [] };
const CONFIG = { network: "Preprod" as const, url: "http://127.0.0.1:1/api/v1", projectId: "" };

test("a devnet's slots: from its genesis, checked against its latest block", () => {
  // Yaci DevKit: one slot a second from the moment the chain began.
  const genesis = { system_start: 1_798_000_000, slot_length: 1, network_magic: 42 };
  assert.deepEqual(slotsOf(genesis, { slot: 500, time: 1_798_000_500 }), { ok: true, value: { zeroTime: 1_798_000_000_000, zeroSlot: 0, slotLength: 1000 } });
  // A chain that ran another kind of slot first: its latest block is not where the genesis puts it.
  const off = slotsOf(genesis, { slot: 500, time: 1_798_009_500 });
  assert.equal(off.ok, false);
  for (const [g, b] of [[{}, { slot: 1, time: 1 }], [{ system_start: 1_798_000_000 }, { slot: 1, time: 1 }], [genesis, {}], [null, null]] as const) assert.equal(slotsOf(g, b).ok, false);
  // Half-second slots.
  assert.deepEqual(slotsOf({ system_start: 1_798_000_000, slot_length: 0.5 }, { slot: 10, time: 1_798_000_005 }), { ok: true, value: { zeroTime: 1_798_000_000_000, zeroSlot: 0, slotLength: 500 } });
});

test("nothing is made until it is asked; it is made once; what fails is a refusal and is tried again", async () => {
  let made = 0;
  let broken = true;
  const real: ContractChain = {
    slotStart: async (ms) => ms - (ms % 1000),
    build: async () => ({ ok: false, error: new CardafinError("CONFLICT", "from the real one") }),
    submit: async () => ({ ok: true, value: { txHash: "ab" } }),
    landed: async () => ({ ok: true, value: true }),
  };
  const chain = lazyContractChain(CONFIG, async () => {
    made += 1;
    if (broken) throw new Error("the API is not there");
    return real;
  });
  assert.equal(made, 0);
  const first = await chain.build(PLAN, { utxos: [], change: "" });
  assert.equal(first.ok, false);
  if (!first.ok) assert.deepEqual([first.error.code, first.error.message], ["PROVIDER_ERROR", "the contracts builder could not be started: the API is not there"]);
  const sent = await chain.submit("00", "00");
  assert.equal(sent.ok, false);
  await assert.rejects(chain.slotStart(1500));
  assert.equal(made, 3);
  broken = false;
  assert.equal(await chain.slotStart(1500), 1000);
  const again = await chain.build(PLAN, { utxos: [], change: "" });
  if (!again.ok) assert.equal(again.error.message, "from the real one");
  assert.deepEqual(await chain.submit("00", "00"), { ok: true, value: { txHash: "ab" } });
  assert.equal(made, 4);
});

test("never on Mainnet", async () => {
  const built = await lazyContractChain({ ...CONFIG, network: "Mainnet" }).build(PLAN, { utxos: [], change: "" });
  assert.equal(built.ok, false);
  if (!built.ok) assert.equal(built.error.code, "MAINNET_NOT_CONFIRMED");
});
