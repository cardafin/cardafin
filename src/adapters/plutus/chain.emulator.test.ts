// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every contract, lived through on a network in memory, with real Plutus
// transactions: built by PlutusContractChain from the contracts module's
// plans, signed with keys made for the run, submitted to lucid's Emulator.
//
// What is held to what:
//
//   * every step of every ending (kinds/*.ts) is built and sent, and goes as
//     the stand-in says it goes: accepted, refused by the contract, or
//     refused by the network because what it spends is gone;
//   * around every accepted step the transaction is bent the ways
//     vectors.ts bends it (no signature, another time, a payment left out,
//     halved or not marked, another action) and the compiled script, run on
//     the bent transaction, says what the rule in TypeScript says;
//   * every action is tried by everybody, early and late;
//   * after each step everybody holds what the stand-in says they hold.
//
// "Refused by the contract" here always means: the compiled validator from
// contracts/plutus.json was run on the transaction's own script context and
// did not accept. It is never one of this module's own checks (`cannot` is
// not consulted). See testing.ts for what the Emulator itself checks.

import test from "node:test";
import assert from "node:assert/strict";
import { calculateMinLovelaceFromUTxO, generatePrivateKey, Lucid } from "@lucid-evolution/lucid";

import type { EndingSpec, Instance, Kind, Move } from "../../capabilities/contracts/kind.ts";
import { BESIDE, DAY, HOUR } from "../../capabilities/contracts/kind.ts";
import { KINDS, kindById } from "../../capabilities/contracts/kinds/index.ts";
import type { Address } from "../../capabilities/contracts/ledger.ts";
import { valueOf, verdict } from "../../capabilities/contracts/ledger.ts";
import { play } from "../../capabilities/contracts/preview.ts";
import { scriptAddress, scripts } from "../../capabilities/contracts/scripts.ts";
import { planOf } from "../../capabilities/contracts/service.ts";
import { bent } from "../../capabilities/contracts/vectors.ts";
import type { BuiltContractTx, ContractPlan } from "../../ports/contracts.ts";
import type { World } from "./testing.ts";
import { worldOf, worldOfKind } from "./testing.ts";

const NETWORK = "Preprod" as const;
const PER_BYTE = 4310n;
/** How far somebody's ADA may be from the stand-in's: fees, and the ADA that lies beside tokens. */
const ABOUT = 8_000_000n;
/** The network's limits for one transaction (protocol parameters, 2026). */
const MAX_MEM = 14_000_000n;
const MAX_STEPS = 10_000_000_000n;
const MAX_TX_BYTES = 16_384;

type Outcome = "yes" | "script" | "gone";
type Tried = { outcome: Outcome; built?: BuiltContractTx; said?: string };

const stats = { built: 0, sent: 0, refusedByScript: 0, bends: 0, bendsTaken: 0, tightest: -1n, tightestAt: "", maxMem: 0n, maxSteps: 0n, maxFee: 0n, maxBytes: 0, most: "" };

const scriptOf = (kind: Kind) => scripts().byModule.get(kind.module)!;
const scriptAt = (kind: Kind): Address => ({ payment: { kind: "script", hash: scriptOf(kind).hash }, stake: null });
const valueFrom = (assets: Readonly<Record<string, string>>) => valueOf(Object.fromEntries(Object.entries(assets).map(([u, q]) => [u, BigInt(q)])));

/** Build it. Whatever the answer, it is one of three: made, refused by the script, or what it spends is not there. */
async function attempt(w: World, role: string, plan: ContractPlan): Promise<Tried> {
  const r = await w.chain.build(plan, { utxos: await w.coins(role), change: w.people[role]!.address });
  if (r.ok) {
    stats.built += 1;
    return { outcome: "yes", built: r.value };
  }
  const details = (r.error.details ?? {}) as { reason?: string; said?: string };
  if (r.error.code === "CONFLICT" && details.reason === "script") {
    stats.refusedByScript += 1;
    return { outcome: "script", said: details.said ?? "" };
  }
  if (r.error.code === "CONFLICT" && details.reason === "not-on-chain") return { outcome: "gone" };
  throw r.error;
}

/** Sign as the wallet of `role` and send. Everything about the transaction that a node would hold it to and the Emulator does not is checked here. */
async function send(w: World, role: string, built: BuiltContractTx, what: string): Promise<void> {
  for (const o of built.outputs) {
    const assets = Object.fromEntries(Object.entries(o.assets).map(([u, q]) => [u, BigInt(q)]));
    const least = calculateMinLovelaceFromUTxO(PER_BYTE, { txHash: "00".repeat(32), outputIndex: 0, address: o.address, assets, ...(o.datum ? { datum: o.datum } : {}) });
    assert.ok((assets.lovelace ?? 0n) >= least, `${what}: output ${o.index} holds ${assets.lovelace} lovelace, the network's least for it is ${least}`);
    if (o.address.startsWith("addr_test1w") && (stats.tightest < 0n || (assets.lovelace ?? 0n) - least < stats.tightest)) [stats.tightest, stats.tightestAt] = [(assets.lovelace ?? 0n) - least, what];
  }
  const witness = await w.sign(role, built.txHex);
  const bytes = built.txHex.length / 2 + witness.length / 2;
  assert.ok(bytes <= MAX_TX_BYTES, `${what}: ${bytes} bytes`);
  assert.ok(BigInt(built.fee) > 150_000n && BigInt(built.fee) < 2_000_000n, `${what}: a fee of ${built.fee}`);
  if (built.units) {
    const [mem, steps] = [BigInt(built.units.mem), BigInt(built.units.steps)];
    assert.ok(mem > 0n && mem <= MAX_MEM && steps > 0n && steps <= MAX_STEPS, `${what}: ${mem} mem, ${steps} steps`);
    if (mem > stats.maxMem) [stats.maxMem, stats.maxSteps, stats.most] = [mem, steps, what];
  }
  if (BigInt(built.fee) > stats.maxFee) stats.maxFee = BigInt(built.fee);
  if (bytes > stats.maxBytes) stats.maxBytes = bytes;
  const sent = await w.chain.submit(built.txHex, witness);
  if (!sent.ok) throw sent.error;
  assert.equal(sent.value.txHash, built.txId, `${what}: the transaction that was sent is the one that was built`);
  stats.sent += 1;
  w.block();
}

async function opened(w: World, kind: Kind, by: string, now: number): Promise<Instance<unknown>> {
  const made = kind.open(kind.example_terms(w.cast, w.start), w.cast[by]!, now);
  const plan = planOf(kind, scriptOf(kind), NETWORK, { opened: made });
  assert.equal(plan.script.address, scriptAddress(scriptOf(kind).hash, NETWORK));
  const tried = await attempt(w, by, plan);
  assert.equal(tried.outcome, "yes", `${kind.id}: making it`);
  assert.equal(tried.built!.units, null, "making a contract runs no script");
  await send(w, by, tried.built!, `${kind.id}: making it`);
  const lies = tried.built!.outputs[0]!;
  return { own: { txId: tried.built!.txId, index: lies.index }, script: scriptAt(kind), datum: made.datum, value: valueFrom(lies.assets) };
}

/** After a move that was sent: the contract as it lies on the network now, or null when it is over. */
function after(kind: Kind, move: Move<unknown>, built: BuiltContractTx): Instance<unknown> | null {
  if (!move.next) return null;
  const at = scriptAddress(scriptOf(kind).hash, NETWORK);
  const lies = built.outputs.find((o) => o.address === at)!;
  assert.deepEqual(valueFrom(lies.assets), move.next.value, "a contract that goes on holds exactly what the rule says, to the lovelace");
  return { own: { txId: built.txId, index: lies.index }, script: scriptAt(kind), datum: move.next.datum, value: move.next.value };
}

const chips = (list: readonly { unit: string; quantity: string }[] | null | undefined): Record<string, bigint> => Object.fromEntries((list ?? []).map((c) => [c.unit, BigInt(c.quantity)]));
const near = (a: bigint, b: bigint): boolean => (a > b ? a - b : b - a) <= ABOUT;

/** Everybody holds what the stand-in's picture of this step shows: every token exactly, ADA to within fees and what lies beside tokens. */
async function samePicture(w: World, kind: Kind, inst: Instance<unknown> | null, shown: { holdings: Readonly<Record<string, readonly { unit: string; quantity: string }[]>>; contract: readonly { unit: string; quantity: string }[] | null }, what: string): Promise<void> {
  for (const party of kind.parties) {
    const person = w.people[party.role]!;
    const real = await w.holds(person.address);
    const want = chips(shown.holdings[party.role]);
    for (const unit of new Set([...Object.keys(real), ...Object.keys(want)])) {
      if (unit === "lovelace") continue;
      assert.equal(real[unit] ?? 0n, want[unit] ?? 0n, `${what}: the ${party.role} holds ${real[unit] ?? 0n} of ${unit.slice(56)}, the stand-in says ${want[unit] ?? 0n}`);
    }
    const gained = (real.lovelace ?? 0n) - (person.started.lovelace ?? 0n);
    const wanted = (want.lovelace ?? 0n) - (kind.starts[party.role]?.lovelace ?? 0n);
    assert.ok(near(gained, wanted), `${what}: the ${party.role}'s ADA changed by ${gained}, the stand-in says ${wanted}`);
  }
  if (inst === null) {
    assert.equal(shown.contract, null, `${what}: the stand-in still has a contract`);
    return;
  }
  const [lies] = await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }]);
  assert.ok(lies, `${what}: the contract is on the network`);
  assert.deepEqual(valueOf(lies.assets), inst.value, `${what}: what lies there`);
  const want = chips(shown.contract);
  for (const unit of new Set([...Object.keys(lies.assets), ...Object.keys(want)])) {
    if (unit === "lovelace") assert.ok(near(lies.assets.lovelace ?? 0n, (want.lovelace ?? 0n) + BESIDE), `${what}: the contract holds ${lies.assets.lovelace} lovelace, the stand-in says about ${(want.lovelace ?? 0n) + BESIDE}`);
    else assert.equal(lies.assets[unit] ?? 0n, want[unit] ?? 0n, `${what}: the contract holds ${lies.assets[unit] ?? 0n} of ${unit.slice(56)}`);
  }
}

async function live(kind: Kind, ending: EndingSpec): Promise<void> {
  const w = await worldOfKind(kind);
  const played = play(kind, ending);
  let inst: Instance<unknown> | null = null;
  let earlier: Instance<unknown> | null = null;
  for (const [n, step] of ending.steps.entries()) {
    const what = `${kind.id}/${ending.id} step ${n} (${step.stop})`;
    w.goto(step.at);
    const now = await w.chain.slotStart(w.emulator.now());
    assert.equal(now, w.emulator.now(), "the Emulator's time is the start of its slot");
    if (step.act === "open") {
      inst = await opened(w, kind, step.by, now);
    } else {
      const on: Instance<unknown> | null = step.stale ? earlier : inst;
      assert.ok(on, what);
      const action = kind.actions.find((a) => a.name === step.act)!;
      const move = action.move(on, w.cast[step.by]!, now, step.input ?? {});
      const says: string = step.stale ? "stale" : verdict(() => kind.check(on.datum, move.action, on.own, move.tx));
      assert.equal(says, played.steps[n]!.verdict, `${what}: with these people the rule says ${says}, with the stand-in's ${played.steps[n]!.verdict}`);
      const tried = await attempt(w, step.by, planOf(kind, scriptOf(kind), NETWORK, { inst: on, move }));
      assert.equal(tried.outcome, says === "yes" ? "yes" : says === "stale" ? "gone" : "script", `${what}: the rule says ${says}; on the network: ${tried.outcome} ${tried.said ?? ""}`);
      if (says === "yes") {
        for (const b of bent(move.tx, move.action, kind.cases)) {
          const rule = verdict(() => kind.check(on.datum, b.action, on.own, b.tx));
          const real = await attempt(w, step.by, planOf(kind, scriptOf(kind), NETWORK, { inst: on, move: { ...move, action: b.action, tx: b.tx } }));
          stats.bends += 1;
          if (rule === "yes") stats.bendsTaken += 1;
          assert.equal(real.outcome, rule === "yes" ? "yes" : "script", `${what}, ${b.how}: the rule says ${rule}; the script: ${real.outcome}`);
        }
        await send(w, step.by, tried.built!, what);
        earlier = on;
        inst = after(kind, move, tried.built!);
      }
    }
    await samePicture(w, kind, inst, played.steps[n]!, what);
  }
}

for (const kind of KINDS) {
  for (const ending of kind.endings) {
    test(`${kind.id}: "${ending.label}", in real transactions, goes as the stand-in says; and bent, the script says what the rule says`, async () => {
      await live(kind, ending);
    });
  }
}

/** What somebody might type where an action asks for something: enough, and not enough. */
function inputsFor(kind: Kind, inst: Instance<unknown>, action: { fields?: readonly { name: string }[] }): Record<string, unknown>[] {
  if (!action.fields?.length) return [{}];
  const start = (inst.datum as { start?: bigint }).start;
  assert.ok(kind.id === "auction" && start !== undefined, "only a bid asks for anything");
  return [{ amount: start!.toString() }, { amount: (start! - 1n).toString() }, { amount: (start! * 3n).toString() }];
}

for (const kind of KINDS) {
  test(`${kind.id}: every action, tried by everybody, early and late: the script says what the rule says`, async () => {
    const w = await worldOfKind(kind);
    const opener = kind.endings[0]!.steps[0]!.by;
    const inst = await opened(w, kind, opener, await w.chain.slotStart(w.emulator.now()));
    let yes = 0;
    let no = 0;
    for (const at of [HOUR, 400 * DAY]) {
      w.goto(at);
      const now = await w.chain.slotStart(w.emulator.now());
      for (const role of Object.keys(w.cast)) {
        for (const action of kind.actions) {
          for (const input of inputsFor(kind, inst, action)) {
            const move = action.move(inst, w.cast[role]!, now, input);
            const rule = verdict(() => kind.check(inst.datum, move.action, inst.own, move.tx));
            const real = await attempt(w, role, planOf(kind, scriptOf(kind), NETWORK, { inst, move }));
            assert.equal(real.outcome, rule === "yes" ? "yes" : "script", `${kind.id}: ${action.name} by the ${role}, ${at === HOUR ? "an hour in" : "400 days in"}, ${JSON.stringify(input)}: the rule says ${rule}; the script: ${real.outcome} ${real.said ?? ""}`);
            if (rule === "yes") yes += 1;
            else no += 1;
          }
        }
      }
    }
    assert.ok(yes > 0 && no > 0, `${kind.id}: ${yes} accepted, ${no} refused`);
  });
}

// --- money that is a token, with the longest names there are ------------------------------------
//
// The examples all pay in ADA. Paid in a token, a contract holds two kinds of token, its output is as
// long as it gets, and the order tokens are kept in matters to the validator (`holds` compares lists).

const POLICY_A = "0a".repeat(28);
const POLICY_Z = "fa".repeat(28);
const LONG = (byte: string): string => byte.repeat(32);
/** [what is sold or left, what is paid in, what it shows] */
const PAIRS: readonly (readonly [string, string, string])[] = [
  [POLICY_Z + LONG("11"), POLICY_A + LONG("22"), "the money's policy sorts first"],
  [POLICY_A + LONG("11"), POLICY_Z + LONG("22"), "the money's policy sorts last"],
  // One policy, two names: by their bytes "0000" comes before "ff"; by length it would come after.
  [`${POLICY_A}ff`, `${POLICY_A}0000`, "one policy, the shorter name sorts last"],
  [`${POLICY_A}0000`, `${POLICY_A}ff`, "one policy, the shorter name sorts first"],
];

type Walk = { kind: string; terms: (cast: World["cast"], thing: string, money: string) => Record<string, unknown>; steps: readonly { by: string; at: number; act: string; input?: Record<string, unknown> }[] };
const one = (unit: string) => ({ unit, quantity: "1" });
const WALKS: readonly Walk[] = [
  { kind: "sell", terms: (_c, t, m) => ({ thing: one(t), price: { unit: m, quantity: "5" }, lasts: 7 * DAY }), steps: [{ by: "buyer", at: DAY, act: "buy" }] },
  { kind: "parts", terms: (c, t, m) => ({ thing: one(t), buyer: c.buyer!.address, part: { unit: m, quantity: "10" }, parts: 3, every: 30 * DAY }), steps: [{ by: "buyer", at: DAY, act: "pay" }, { by: "buyer", at: 31 * DAY, act: "pay" }, { by: "buyer", at: 61 * DAY, act: "pay" }] },
  { kind: "parts", terms: (c, t, m) => ({ thing: one(t), buyer: c.buyer!.address, part: { unit: m, quantity: "10" }, parts: 3, every: 30 * DAY }), steps: [{ by: "buyer", at: DAY, act: "pay" }, { by: "anybody", at: 61 * DAY, act: "undo" }] },
  { kind: "overtime", terms: (c, _t, m) => ({ to: c.receiver!.address, part: { unit: m, quantity: "10" }, parts: 3, every: 30 * DAY }), steps: [{ by: "receiver", at: 31 * DAY, act: "take" }, { by: "receiver", at: 100 * DAY, act: "take" }] },
  { kind: "borrow", terms: (_c, t, m) => ({ thing: one(t), amount: { unit: m, quantity: "50" }, back: "55", lendWithin: 7 * DAY, lasts: 30 * DAY }), steps: [{ by: "lender", at: DAY, act: "lend" }, { by: "anybody", at: 2 * DAY, act: "pay-back" }] },
  { kind: "switch", terms: (c, t, m) => ({ thing: one(t), money: { unit: m, quantity: "500" }, to: c.heir!.address, every: 90 * DAY }), steps: [{ by: "owner", at: DAY, act: "still-here" }, { by: "anybody", at: 100 * DAY, act: "pass-on" }] },
  {
    kind: "auction",
    terms: (_c, t, m) => ({ thing: one(t), start: { unit: m, quantity: "10" }, raise: "1", lasts: 7 * DAY }),
    // The second bid is the largest a bid can be: the longest number a contract's output can hold.
    steps: [{ by: "a", at: DAY, act: "bid", input: { amount: "10" } }, { by: "b", at: 2 * DAY, act: "bid", input: { amount: (10n ** 18n).toString() } }, { by: "anybody", at: 8 * DAY, act: "pay-out" }],
  },
];

for (const walk of WALKS) {
  for (const [thing, money, shows] of PAIRS) {
    test(`${walk.kind}, paid in a token (${walk.steps.map((s) => s.act).join(", ")}): ${shows}`, async () => {
      const kind = kindById(walk.kind)!;
      const opener = kind.endings[0]!.steps[0]!.by;
      const gives: Record<string, Record<string, bigint>> = {};
      for (const role of [...kind.parties.map((p) => p.role), "anybody"]) gives[role] = { [money]: 2n * 10n ** 18n };
      gives[opener] = { ...gives[opener], [thing]: 1n };
      const w = await worldOf(gives);
      const made = kind.open(walk.terms(w.cast, thing, money), w.cast[opener]!, w.emulator.now());
      const first = await attempt(w, opener, planOf(kind, scriptOf(kind), NETWORK, { opened: made }));
      assert.equal(first.outcome, "yes");
      await send(w, opener, first.built!, `${walk.kind}: making it`);
      let inst: Instance<unknown> | null = { own: { txId: first.built!.txId, index: 0 }, script: scriptAt(kind), datum: made.datum, value: valueFrom(first.built!.outputs[0]!.assets) };
      let everything = 0n;
      for (const person of Object.values(w.people)) everything += (await w.holds(person.address))[money] ?? 0n;
      const inContract = async (): Promise<bigint> => (inst ? ((await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }]))[0]?.assets[money] ?? 0n) : 0n);
      everything += await inContract();
      for (const [n, step] of walk.steps.entries()) {
        const what = `${walk.kind} paid in a token, step ${n} (${step.act})`;
        assert.ok(inst, what);
        w.goto(step.at);
        const move: Move<unknown> = kind.actions.find((a) => a.name === step.act)!.move(inst, w.cast[step.by]!, w.emulator.now(), step.input ?? {});
        assert.equal(verdict(() => kind.check(inst!.datum, move.action, inst!.own, move.tx)), "yes", `${what}: the rule`);
        const tried = await attempt(w, step.by, planOf(kind, scriptOf(kind), NETWORK, { inst, move }));
        assert.equal(tried.outcome, "yes", `${what}: the script ${tried.said ?? ""}`);
        await send(w, step.by, tried.built!, what);
        inst = after(kind, move, tried.built!);
      }
      assert.equal(inst, null, "it is over");
      // Nothing was made or lost, and the thing is with somebody.
      let now = 0n;
      let things = 0n;
      for (const person of Object.values(w.people)) {
        const has = await w.holds(person.address);
        now += has[money] ?? 0n;
        things += has[thing] ?? 0n;
      }
      assert.equal(now, everything);
      assert.equal(things, 1n);
    });
  }
}

// --- what the network itself refuses, and what it does not look at -----------------------------

const sell = kindById("sell")!;
const buy = sell.actions.find((a) => a.name === "buy")!;
const sendBack = sell.actions.find((a) => a.name === "send-back")!;

test("sell: two people buy at once; the network takes the first and refuses the second, which spends what is gone", async () => {
  const w = await worldOfKind(sell);
  const inst = await opened(w, sell, "seller", w.emulator.now());
  w.goto(DAY);
  const now = w.emulator.now();
  const first = await attempt(w, "buyer", planOf(sell, scriptOf(sell), NETWORK, { inst, move: buy.move(inst, w.cast.buyer!, now, {}) }));
  const second = await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: buy.move(inst, w.cast.anybody!, now, {}) }));
  assert.deepEqual([first.outcome, second.outcome], ["yes", "yes"], "the contract takes either");
  const late = await w.sign("anybody", second.built!.txHex);
  await send(w, "buyer", first.built!, "the first buyer");
  const refused = await w.chain.submit(second.built!.txHex, late);
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual([refused.error.code, (refused.error.details as { reason: string }).reason], ["CONFLICT", "spent"]);
  // And asked again, it is not even built.
  assert.equal((await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: buy.move(inst, w.cast.anybody!, w.emulator.now(), {}) }))).outcome, "gone");
  assert.equal((await w.holds(w.people.anybody!.address))[Object.keys(sell.starts.seller!)[0]!] ?? 0n, 0n);
});

test("sell: a transaction that lies about the time passes the script and is refused by the network", async () => {
  const w = await worldOfKind(sell);
  const inst = await opened(w, sell, "seller", w.emulator.now());
  w.goto(DAY);
  const until = Number((inst.datum as { until: bigint }).until);
  // Honest: a day in, sending it back is refused by the contract.
  assert.equal((await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: sendBack.move(inst, w.cast.anybody!, w.emulator.now(), {}) }))).outcome, "script");
  // Dishonest: the same, saying it is a second after the last day. The contract only sees what the transaction says.
  const lie = await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: sendBack.move(inst, w.cast.anybody!, until + 1000, {}) }));
  assert.equal(lie.outcome, "yes");
  const refused = await w.chain.submit(lie.built!.txHex, await w.sign("anybody", lie.built!.txHex));
  assert.equal(refused.ok, false);
  if (!refused.ok) assert.deepEqual([refused.error.code, (refused.error.details as { reason: string }).reason], ["CONFLICT", "time"]);
  w.block();
  assert.ok((await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }])).length === 1, "it still lies in the contract");
});

test("signatures: only the wallet's own, only over this transaction; a whole signed transaction is taken too; everything else stays as built", async () => {
  const w = await worldOfKind(sell);
  const inst = await opened(w, sell, "seller", w.emulator.now());
  w.goto(DAY);
  const now = w.emulator.now();
  const tried = await attempt(w, "buyer", planOf(sell, scriptOf(sell), NETWORK, { inst, move: buy.move(inst, w.cast.buyer!, now, {}) }));
  const other = await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: buy.move(inst, w.cast.anybody!, now, {}) }));
  const tx = tried.built!.txHex;

  const nothing = await w.chain.submit(tx, "a0");
  assert.equal(nothing.ok, false);
  if (!nothing.ok) assert.equal(nothing.error.code, "INVALID_REQUEST");

  // Somebody else signs: their signature is good, but the key the transaction names has not signed.
  const sellers = await Lucid(w.emulator, "Custom");
  const stranger = await w.chain.submit(tx, await sellers.fromTx(tx).partialSign.withPrivateKey(generatePrivateKey()));
  assert.equal(stranger.ok, false);
  if (!stranger.ok) assert.equal((stranger.error.details as { reason: string }).reason, "missing-signatures");

  // The buyer's signature over another transaction.
  const elsewhere = await w.chain.submit(tx, await w.sign("anybody", other.built!.txHex));
  assert.equal(elsewhere.ok, false);
  if (!elsewhere.ok) assert.equal(elsewhere.error.code, "INVALID_SIGNATURE");

  // What some wallets hand back: the whole transaction, signed.
  const wallet = await Lucid(w.emulator, "Custom");
  wallet.selectWallet.fromSeed(w.people.buyer!.account.seedPhrase);
  const whole = (await wallet.fromTx(tx).sign.withWallet().complete()).toCBOR();
  assert.notEqual(whole, tx);
  const sent = await w.chain.submit(tx, whole);
  assert.equal(sent.ok, true);
  if (sent.ok) assert.equal(sent.value.txHash, tried.built!.txId);
  w.block();
  assert.equal((await w.holds(w.people.buyer!.address))[Object.keys(sell.starts.seller!)[0]!], 1n);
});

test("what is in a built transaction: the script, its terms, what is asked, collateral, the signer, the time", async () => {
  const { CML } = await import("@lucid-evolution/lucid");
  const w = await worldOfKind(sell);
  const inst = await opened(w, sell, "seller", w.emulator.now());
  w.goto(DAY);
  const now = w.emulator.now();
  const move = buy.move(inst, w.cast.buyer!, now, {});
  const plan = planOf(sell, scriptOf(sell), NETWORK, { inst, move });
  const built = (await attempt(w, "buyer", plan)).built!;
  const tx = CML.Transaction.from_cbor_hex(built.txHex);
  const body = tx.body();
  assert.equal(tx.witness_set().vkeywitnesses(), undefined, "nobody has signed");
  assert.equal(tx.witness_set().plutus_v3_scripts()!.len(), 1);
  assert.equal(tx.witness_set().plutus_v3_scripts()!.get(0).hash().to_hex(), scriptOf(sell).hash);
  assert.ok(tx.witness_set().redeemers()!.to_cbor_hex().includes(plan.redeemer!));
  assert.ok(body.script_data_hash(), "the script data hash");
  assert.ok(body.collateral_inputs()!.len() >= 1 && body.total_collateral()! >= (BigInt(built.fee) * 150n) / 100n, "collateral, at least one and a half times the fee");
  assert.equal(body.required_signers()!.get(0).to_hex(), w.cast.buyer!.key);
  // One slot a second from the start: the time the plan names, in slots.
  assert.equal(body.validity_interval_start(), BigInt((move.tx.from! - w.start) / 1000));
  assert.equal(body.ttl(), BigInt((move.tx.to! - w.start) / 1000));
  // The seller's payment: marked for this contract, in the output itself.
  const paid = body.outputs().get(0);
  assert.equal(paid.address().to_bech32(), w.people.seller!.address);
  assert.equal(paid.datum()?.as_datum()?.to_cbor_hex(), plan.outputs[0]!.datum);
  assert.equal(paid.amount().coin(), 240_000_000n);
});

test("the Emulator does not run scripts when a transaction is submitted: a contract's no is found when it is built, or not at all", async () => {
  // This is the limit of what these tests prove, written as a test so that it cannot be forgotten: if a
  // later lucid makes its Emulator run the script, this fails, and the tests above can be made to submit
  // what the script refuses and watch the network refuse it.
  const w = await worldOfKind(sell);
  const inst = await opened(w, sell, "seller", w.emulator.now());
  w.goto(DAY);
  const [own] = await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }]);
  const thief = await Lucid(w.emulator, "Custom");
  thief.selectWallet.fromSeed(w.people.anybody!.account.seedPhrase);
  const take = () => thief.newTx().collectFrom([own!], "d87a80").attach.SpendingValidator({ type: "PlutusV3", script: scriptOf(sell).compiled }).addSignerKey(w.cast.anybody!.key);
  // PlutusContractChain always has the script run, and hands on its no.
  const refused = await attempt(w, "anybody", planOf(sell, scriptOf(sell), NETWORK, { inst, move: sell.actions.find((a) => a.name === "take-back")!.move(inst, w.cast.anybody!, w.emulator.now(), {}) }));
  assert.equal(refused.outcome, "script");
  // The same by hand: take it back, as somebody who is not the seller. Run, the script refuses it…
  await assert.rejects(take().complete(), /script/i);
  // …not run, the Emulator takes it.
  const unchecked = await take().complete({ localUPLCEval: false });
  await (await unchecked.sign.withWallet().complete()).submit();
  w.block();
  assert.equal((await w.emulator.getUtxosByOutRef([{ txHash: inst.own.txId, outputIndex: inst.own.index }])).length, 0);
  assert.equal((await w.holds(w.people.anybody!.address))[Object.keys(sell.starts.seller!)[0]!], 1n, "and the thief has it: nothing but the script stood in the way");
});

test("in all", (t) => {
  t.diagnostic(`built ${stats.built}, sent ${stats.sent}, refused by the script ${stats.refusedByScript}; bent transactions tried ${stats.bends}, of which the rule and the script both took ${stats.bendsTaken}`);
  t.diagnostic(`the least ADA a contract's output had over the network's minimum: ${stats.tightest} lovelace (${stats.tightestAt})`);
  t.diagnostic(`the dearest script run: ${stats.maxMem} mem, ${stats.maxSteps} steps (${stats.most}); the highest fee ${stats.maxFee} lovelace; the longest transaction ${stats.maxBytes} bytes`);
  assert.ok(stats.sent > 0);
});
