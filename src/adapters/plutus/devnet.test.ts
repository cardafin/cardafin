// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What a real node taught this adapter, held down so it stays learnt. The
// devnet's own answers are in fixtures/devnet.json, captured on the run that
// first put these contracts to a cardano-node (scripts/contracts-devnet-all.mjs);
// the tests here need no devnet.
//
//   * A node can tell the time only a little way ahead (3k/f slots past its
//     newest block). A transaction with a script whose last moment lies past
//     that was refused: "TimeTranslationPastHorizon". The last moment is
//     brought in; it is never moved out.
//   * A Blockfrost-style API asked for an output by its transaction shows it
//     whether or not it has been spent (Yaci Store does; lucid tells the two
//     apart only by a field Blockfrost alone sends). A contract is looked for
//     among what lies at its address now.
//   * The ledger's words for each refusal, as they arrive, are told apart.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CML } from "@lucid-evolution/lucid";
import type { Provider } from "@lucid-evolution/lucid";

import type { Instance } from "../../capabilities/contracts/kind.ts";
import { DAY, GOOD_FOR } from "../../capabilities/contracts/kind.ts";
import { kindById } from "../../capabilities/contracts/kinds/index.ts";
import { valueOf } from "../../capabilities/contracts/ledger.ts";
import { scripts } from "../../capabilities/contracts/scripts.ts";
import { planOf } from "../../capabilities/contracts/service.ts";
import { PlutusContractChain } from "./chain.ts";
import { horizonOf, slotsOf } from "./lazy.ts";
import type { World } from "./testing.ts";
import { worldOfKind } from "./testing.ts";

type Fixture = { genesis: Record<string, unknown>; latestBlock: { slot: number; time: number }; eraSummaryNow: { end: { slot: number }; parameters: { safeZone: number } }; refusals: Record<"script" | "time" | "spent" | "horizon", string> };
const devnet = JSON.parse(readFileSync(new URL("./fixtures/devnet.json", import.meta.url), "utf8")) as Fixture;

const NETWORK = "Preprod" as const;
const sell = kindById("sell")!;
const script = scripts().byModule.get(sell.module)!;
const buy = sell.actions.find((a) => a.name === "buy")!;

/** The Emulator, answering some things another way: an API that is not quite what lucid expects. */
function instead(real: Provider, answers: Record<string, unknown>): Provider {
  return new Proxy(real, {
    get(target, key) {
      if (typeof key === "string" && key in answers) return answers[key];
      const value = (target as unknown as Record<string | symbol, unknown>)[key];
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
}

async function soldBy(w: World): Promise<Instance<unknown>> {
  const made = sell.open(sell.example_terms(w.cast, w.start), w.cast.seller!, w.emulator.now());
  const built = await w.chain.build(planOf(sell, script, NETWORK, { opened: made }), { utxos: await w.coins("seller"), change: w.people.seller!.address });
  if (!built.ok) throw built.error;
  const sent = await w.chain.submit(built.value.txHex, await w.sign("seller", built.value.txHex));
  if (!sent.ok) throw sent.error;
  w.block();
  const lies = built.value.outputs[0]!;
  return { own: { txId: built.value.txId, index: lies.index }, script: { payment: { kind: "script", hash: script.hash }, stake: null }, datum: made.datum, value: valueOf(Object.fromEntries(Object.entries(lies.assets).map(([u, q]) => [u, BigInt(q)]))) };
}

test("a devnet's horizon: how far ahead it can tell the time, from its genesis", () => {
  const slots = slotsOf(devnet.genesis, devnet.latestBlock);
  assert.ok(slots.ok);
  if (!slots.ok) return;
  // k = 100, f = 1: the ledger knows 300 slots ahead (what the node itself reported as its safe zone); a fifth is kept back.
  assert.equal(devnet.eraSummaryNow.parameters.safeZone, 300);
  assert.equal(horizonOf(devnet.genesis, slots.value), 240_000);
  // The ten minutes a transaction is good for elsewhere do not fit: that was the first thing the node refused.
  assert.ok(GOOD_FOR > 300_000);
  // A public network's numbers (k = 2160, f = 0.05): a day and a half; nothing is cut there.
  assert.equal(horizonOf({ security_param: 2160, active_slots_coefficient: 0.05 }, slots.value), 103_680_000);
  // Half-second slots.
  assert.equal(horizonOf(devnet.genesis, { ...slots.value, slotLength: 500 }), 120_000);
  for (const g of [null, {}, { security_param: 100 }, { security_param: 0, active_slots_coefficient: 1 }, { security_param: 100, active_slots_coefficient: 0 }, { security_param: 100, active_slots_coefficient: 2 }, { security_param: "100", active_slots_coefficient: 1 }]) assert.equal(horizonOf(g, slots.value), undefined);
});

test("a transaction's last moment is brought in to what the network can tell, and never moved out", async () => {
  const w = await worldOfKind(sell);
  const inst = await soldBy(w);
  w.goto(DAY);
  const now = w.emulator.now();
  const move = buy.move(inst, w.cast.buyer!, now, {});
  const plan = planOf(sell, script, NETWORK, { inst, move });
  assert.equal(plan.validTo, now + GOOD_FOR);
  const funds = { utxos: await w.coins("buyer"), change: w.people.buyer!.address };
  const ttl = (txHex: string): bigint | undefined => CML.Transaction.from_cbor_hex(txHex).body().ttl();

  // No horizon known (the Emulator, a public network): as planned.
  const plain = await w.chain.build(plan, funds);
  assert.ok(plain.ok);
  if (plain.ok) assert.deepEqual([plain.value.validTo, ttl(plain.value.txHex)], [now + GOOD_FOR, BigInt((now + GOOD_FOR - w.start) / 1000)]);

  // The devnet's four minutes: the last moment is four minutes from now, the first is untouched, and the script still says yes.
  const near = new PlutusContractChain({ provider: w.emulator, network: "Custom", horizonMs: 240_000, now: () => now });
  const cut = await near.build(plan, funds);
  assert.ok(cut.ok);
  if (cut.ok) {
    assert.equal(cut.value.validTo, now + 240_000);
    assert.equal(ttl(cut.value.txHex), BigInt((now + 240_000 - w.start) / 1000));
    assert.equal(CML.Transaction.from_cbor_hex(cut.value.txHex).body().validity_interval_start(), BigInt((now - w.start) / 1000));
    assert.ok(BigInt(cut.value.units!.mem) > 0n);
  }

  // A last moment that is nearer than the horizon stays where the contract's rule put it: bought in the sale's last minute.
  const until = Number((inst.datum as { until: bigint }).until);
  w.goto(until - w.start - 60_000);
  const late = w.emulator.now();
  const lastMinute = planOf(sell, script, NETWORK, { inst, move: buy.move(inst, w.cast.buyer!, late, {}) });
  assert.equal(lastMinute.validTo, until);
  const kept = await new PlutusContractChain({ provider: w.emulator, network: "Custom", horizonMs: 240_000, now: () => late }).build(lastMinute, funds);
  assert.ok(kept.ok);
  if (kept.ok) assert.equal(kept.value.validTo, until);

  // A transaction that would begin past the horizon cannot be made at all; that is said in words, not left to the node.
  const far = await new PlutusContractChain({ provider: w.emulator, network: "Custom", horizonMs: 240_000, now: () => late - DAY }).build(lastMinute, funds);
  assert.equal(far.ok, false);
  if (!far.ok) assert.deepEqual([far.error.code, (far.error.details as { reason: string }).reason], ["CONFLICT", "time"]);
});

test("a contract somebody has used is not there, even when the API still shows its output by its transaction", async () => {
  const w = await worldOfKind(sell);
  const inst = await soldBy(w);
  w.goto(DAY);
  const [output] = await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }]);
  assert.ok(output);
  // The buyer buys it.
  const bought = await w.chain.build(planOf(sell, script, NETWORK, { inst, move: buy.move(inst, w.cast.buyer!, w.emulator.now(), {}) }), { utxos: await w.coins("buyer"), change: w.people.buyer!.address });
  assert.ok(bought.ok);
  if (!bought.ok) return;
  assert.ok((await w.chain.submit(bought.value.txHex, await w.sign("buyer", bought.value.txHex))).ok);
  w.block();
  // An API like the devnet's: asked for the output by its transaction, it still answers with it.
  const stale = instead(w.emulator, { getUtxosByOutRef: async () => [output] });
  assert.equal((await stale.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }])).length, 1);
  const chain = new PlutusContractChain({ provider: stale, network: "Custom" });
  const again = await chain.build(planOf(sell, script, NETWORK, { inst, move: buy.move(inst, w.cast.anybody!, w.emulator.now(), {}) }), { utxos: await w.coins("anybody"), change: w.people.anybody!.address });
  assert.equal(again.ok, false);
  if (!again.ok) assert.deepEqual([again.error.code, (again.error.details as { reason?: string } | undefined)?.reason, again.error.message.slice(0, 60)], ["CONFLICT", "not-on-chain", "The network does not have this contract as it is written dow"]);
});

test("the ledger's own words for a refusal, as a devnet sends them, are told apart", async () => {
  const w = await worldOfKind(sell);
  const inst = await soldBy(w);
  w.goto(DAY);
  const built = await w.chain.build(planOf(sell, script, NETWORK, { inst, move: buy.move(inst, w.cast.buyer!, w.emulator.now(), {}) }), { utxos: await w.coins("buyer"), change: w.people.buyer!.address });
  assert.ok(built.ok);
  if (!built.ok) return;
  const witness = await w.sign("buyer", built.value.txHex);
  const saying = async (said: string) => {
    const refusing = instead(w.emulator, {
      submitTx: async () => {
        throw new Error(said);
      },
    });
    const sent = await new PlutusContractChain({ provider: refusing, network: "Custom" }).submit(built.value.txHex, witness);
    assert.equal(sent.ok, false);
    return sent.ok ? assert.fail() : { code: sent.error.code, message: sent.error.message, reason: (sent.error.details as { reason?: string } | undefined)?.reason, said: (sent.error.details as { said?: string } | undefined)?.said ?? "" };
  };
  // The node ran the script and it said no (phase 2). Nothing is in a block, nothing is spent.
  const byScript = await saying(devnet.refusals.script);
  assert.deepEqual([byScript.code, byScript.reason, byScript.message], ["CONFLICT", "script", "The contract refuses this. Nothing has changed."]);
  assert.match(byScript.said, /ValidationTagMismatch \(IsValid True\) \(FailedUnexpectedly \(PlutusFailure/);
  // It is not the time the transaction says it is.
  assert.deepEqual([(await saying(devnet.refusals.time)).reason], ["time"]);
  assert.match(devnet.refusals.time, /OutsideValidityIntervalUTxO/);
  // What it spends is gone.
  assert.deepEqual([(await saying(devnet.refusals.spent)).reason], ["spent"]);
  assert.match(devnet.refusals.spent, /BadInputsUTxO/);
  // Its last moment is further ahead than the node can tell the time.
  const past = await saying(devnet.refusals.horizon);
  assert.deepEqual([past.code, past.reason], ["CONFLICT", "horizon"]);
  assert.match(past.message, /further ahead than the network can tell/);
  // Anything else stays what it is: the network could not be used.
  assert.equal((await saying("Error: something nobody has seen yet")).code, "PROVIDER_ERROR");
});

test("whether a transaction is in a block: asked of the network, and a network that cannot be asked is not a no", async () => {
  const w = await worldOfKind(sell);
  const made = sell.open(sell.example_terms(w.cast, w.start), w.cast.seller!, w.emulator.now());
  const built = await w.chain.build(planOf(sell, script, NETWORK, { opened: made }), { utxos: await w.coins("seller"), change: w.people.seller!.address });
  assert.ok(built.ok);
  if (!built.ok) return;
  assert.deepEqual(await w.chain.landed(built.value.txId), { ok: true, value: false });
  assert.ok((await w.chain.submit(built.value.txHex, await w.sign("seller", built.value.txHex))).ok);
  assert.deepEqual(await w.chain.landed(built.value.txId), { ok: true, value: false }, "handed over is not in a block");
  w.block();
  assert.deepEqual(await w.chain.landed(built.value.txId), { ok: true, value: true });

  // A Blockfrost-style API is asked for the transaction itself: 404 until it is in a block (the devnet's own answer is in the fixture).
  const asked: string[] = [];
  let status: () => unknown = () => ({ status: asked.length === 1 ? "not_found" : "confirmed" });
  const api = instead(w.emulator, {
    getTransactionStatus: async (txHash: string) => {
      asked.push(txHash);
      return status();
    },
  });
  const chain = new PlutusContractChain({ provider: api, network: "Custom" });
  assert.deepEqual(await chain.landed("ab".repeat(32)), { ok: true, value: false });
  assert.deepEqual(await chain.landed("ab".repeat(32)), { ok: true, value: true });
  status = () => {
    throw new Error("fetch failed");
  };
  const down = await chain.landed("ab".repeat(32));
  assert.equal(down.ok, false);
  if (!down.ok) assert.equal(down.error.code, "PROVIDER_ERROR");
});
