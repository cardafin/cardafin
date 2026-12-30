#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every contract, every ending, on the local devnet (npm run devnet): real
// Plutus V3 transactions, built by src/adapters/plutus/ exactly as the server
// builds them, judged by a real node.
//
//   npm run devnet -- up
//   npm run contracts:devnet:all                    # all six kinds, all 27 endings (about ten minutes)
//   node --experimental-strip-types scripts/contracts-devnet-all.mjs [--only sell,auction] [--ending sold] [--parallel 9] [--out report.json]
//                                                   [--url <Blockfrost-style API>] [--faucet <Yaci admin API>] [--ogmios <Ogmios, HTTP>]
//
// What it does, for each ending written in src/capabilities/contracts/kinds/*.ts:
//
//   * makes the people of the ending (recovery phrases made here, for this
//     run), funds them from the devnet's faucet through a bank made here too,
//     and lets the opener make the token that is put in;
//   * goes through the ending's steps on the devnet's own clock, with the
//     example's days brought down to seconds (a devnet cannot be told the
//     time; the shortest span a contract takes is a minute);
//   * a step the contract takes: built (the script runs on it), the node's own
//     evaluator (Ogmios) is asked what it costs and must say what was
//     measured here, signed, submitted, and found in a block;
//   * a step the contract refuses: the builder must refuse it, and then the
//     same transaction is finished WITHOUT running the script, signed, and
//     submitted for real, to hear the node itself refuse it. So are, around
//     the first step each kind takes, three transactions bent as vectors.ts
//     bends them. A transaction the node refuses this way is in no block and
//     costs nothing: the collateral is only taken from a transaction that
//     says of itself that its script fails, and none of these does;
//   * after every step, everybody must hold what the stand-in's picture of
//     that step shows.
//
// It refuses any network that is not a private devnet. Exit 0: everything
// went as the endings say, and every refusal came from the node.

import process from "node:process";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

import { ADMIN_URL, NETWORK_MAGIC, PORTS, STORE_URL } from "./devnet.mjs";

const PUBLIC_MAGICS = new Map([[764824073, "Mainnet"], [1, "Preprod"], [2, "Preview"]]);
const SECOND = 1000;
const DAY = 86_400_000;
const ADA = 1_000_000n;

/** What a span of the example becomes here: `to` seconds for `from` days. Nothing under a minute: the contracts take no shorter span. */
const SCALE = {
  sell: (90 * SECOND) / (7 * DAY),
  parts: (60 * SECOND) / (30 * DAY),
  overtime: (60 * SECOND) / (30 * DAY),
  borrow: (60 * SECOND) / (7 * DAY),
  switch: (60 * SECOND) / (90 * DAY),
  auction: (120 * SECOND) / (7 * DAY),
};
/** Steps whose moment, scaled, would fall too close to a last day to be reached honestly. */
const AT_INSTEAD = { "auction/wins/2": 5.5 * DAY };
/** The bends tried against a real node, in this order, where the rule refuses them. Bends of the time are left out: the node refuses those before it runs the script. */
const BENDS = [/^unsigned$/, /^without_output_/, /^half_in_output_/, /^output_\d+_not_marked$/, /^as_action_/, /^any_time$/];
const BENDS_PER_KIND = 3;
/** What a script is said to cost in a transaction finished without running it: enough for any of these, and within a devnet's limits. */
const SAID_TO_COST = { mem: 1_500_000, steps: 600_000_000 };
/** How far somebody's ADA may be from the stand-in's: fees, and the ADA that lies beside tokens. */
const ABOUT = 8n * ADA;

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const say = (line) => process.stderr.write(`${line}\n`);

async function getJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
  return body;
}

/** Deep: every text that is `from` becomes `to`. */
function renamed(value, from, to) {
  if (value === from) return to;
  if (Array.isArray(value)) return value.map((v) => renamed(v, from, to));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renamed(v, from, to)]));
  return value;
}

async function main() {
  const url = arg("url", STORE_URL).replace(/\/+$/, "");
  const faucet = arg("faucet", ADMIN_URL).replace(/\/+$/, "");
  const ogmiosUrl = arg("ogmios", `http://127.0.0.1:${PORTS.ogmios}`);
  const only = arg("only", "").split(",").filter(Boolean);
  const onlyEnding = arg("ending", "");
  const parallel = Math.max(1, Number(arg("parallel", "9")));
  const outFile = arg("out", "");

  const genesis = await getJson(`${url}/genesis`).catch((error) => {
    throw new Error(`the devnet's API is not there (${url}): ${error.message}\nStart it with: npm run devnet -- up`);
  });
  if (PUBLIC_MAGICS.has(genesis.network_magic)) throw new Error(`this is ${PUBLIC_MAGICS.get(genesis.network_magic)} (magic ${genesis.network_magic}), not a private devnet. Nothing was done.`);
  if (genesis.network_magic !== NETWORK_MAGIC) say(`note: this network's magic is ${genesis.network_magic}, not the ${NETWORK_MAGIC} of npm run devnet`);

  const { Blockfrost, CML, generateSeedPhrase, getAddressDetails, Lucid, mintingPolicyToId, scriptFromNative } = await import("@lucid-evolution/lucid");
  const { horizonOf, slotsOf } = await import("../src/adapters/plutus/lazy.ts");
  const { planned, PlutusContractChain } = await import("../src/adapters/plutus/chain.ts");
  const { KINDS } = await import("../src/capabilities/contracts/kinds/index.ts");
  const { SEA_ATLAS } = await import("../src/capabilities/contracts/kinds/common.ts");
  const { valueOf, verdict } = await import("../src/capabilities/contracts/ledger.ts");
  const { play } = await import("../src/capabilities/contracts/preview.ts");
  const { scriptAddress, scripts } = await import("../src/capabilities/contracts/scripts.ts");
  const { planOf } = await import("../src/capabilities/contracts/service.ts");
  const { bent } = await import("../src/capabilities/contracts/vectors.ts");

  const slots = slotsOf(genesis, await getJson(`${url}/blocks/latest`));
  if (!slots.ok) throw slots.error;
  const horizonMs = horizonOf(genesis, slots.value);
  say(`devnet at ${url}: magic ${genesis.network_magic}, a slot lasts ${slots.value.slotLength} ms, it can tell the time ${horizonMs / 1000} s ahead`);

  const NETWORK = "Preprod"; // The contracts module writes test-network addresses the same for every test network.
  const provider = new Blockfrost(url);
  const options = { slotConfig: { ...slots.value } };
  const chain = new PlutusContractChain({ provider, network: "Custom", slotConfig: slots.value, ...(horizonMs !== undefined ? { horizonMs } : {}) });

  // --- the node's own evaluator -------------------------------------------------------------
  const ogmios = async (txHex) => {
    // Ogmios answers a refusal with 400 and says why in the body.
    const answer = await fetch(ogmiosUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", method: "evaluateTransaction", params: { transaction: { cbor: txHex } }, id: 1 }) })
      .then((response) => response.json())
      .catch((error) => ({ error: { code: -1, message: `Ogmios could not be asked: ${error.message}` } }));
    if (answer.error) return { ok: false, said: JSON.stringify(answer.error).replace(/[A-Za-z0-9+/=]{300,}/g, (m) => `[${m.length} characters]`).slice(0, 900), code: answer.error.code };
    let mem = 0n;
    let steps = 0n;
    for (const r of answer.result ?? []) {
      mem += BigInt(r.budget.memory);
      steps += BigInt(r.budget.cpu);
    }
    return { ok: true, mem: mem.toString(), steps: steps.toString(), each: answer.result };
  };

  // A provider that never lets lucid run a script: it says every script costs SAID_TO_COST. Only for the transactions the node is to refuse.
  const unrun = Object.create(provider);
  unrun.evaluateTx = async (tx) => {
    const parsed = CML.Transaction.from_cbor_hex(typeof tx === "string" ? tx : tx.to_cbor_hex());
    const redeemers = parsed.witness_set().redeemers();
    const out = [];
    const tags = ["spend", "mint", "publish", "withdraw", "vote", "propose"];
    const legacy = redeemers?.as_arr_legacy_redeemer();
    for (let i = 0; legacy && i < legacy.len(); i++) out.push({ ex_units: { ...SAID_TO_COST }, redeemer_index: Number(legacy.get(i).index()), redeemer_tag: tags[legacy.get(i).tag()] });
    const byKey = redeemers?.as_map_redeemer_key_to_redeemer_val();
    const keys = byKey?.keys();
    for (let i = 0; keys && i < keys.len(); i++) out.push({ ex_units: { ...SAID_TO_COST }, redeemer_index: Number(keys.get(i).index()), redeemer_tag: tags[keys.get(i).tag()] });
    return out;
  };
  const unrunLucid = await Lucid(unrun, "Custom", options);
  let unrunQueue = Promise.resolve();
  const oneAtATime = (work) => {
    const run = unrunQueue.then(work, work);
    unrunQueue = run.catch(() => {});
    return run;
  };

  // --- people ---------------------------------------------------------------------------------
  const personOf = async (role) => {
    const phrase = generateSeedPhrase();
    const wallet = await Lucid(provider, "Custom", options);
    wallet.selectWallet.fromSeed(phrase);
    const address = await wallet.wallet().address();
    const d = getAddressDetails(address);
    return { role, wallet, address, me: { key: d.paymentCredential.hash, address: { payment: { kind: "key", hash: d.paymentCredential.hash }, stake: { kind: "key", hash: d.stakeCredential.hash } } }, started: 0n };
  };
  const coins = async (person) => (await provider.getUtxos(person.address)).map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, assets: { ...u.assets } }));
  const holds = async (address) => {
    const sum = {};
    for (const u of await provider.getUtxos(address)) for (const [unit, q] of Object.entries(u.assets)) sum[unit] = (sum[unit] ?? 0n) + q;
    return sum;
  };
  const sign = (person, txHex) => person.wallet.fromTx(txHex).partialSign.withWallet();

  /** In a block, and the indexer shows what it made. Answers what the network says of it. */
  const landed = async (txHash) => {
    for (let i = 0; i < 180; i++) {
      const response = await fetch(`${url}/txs/${txHash}`);
      if (response.ok) {
        const tx = await response.json();
        if (tx.block_height !== undefined && tx.block_height !== null) {
          await sleep(1500);
          return { block: tx.block_height, slot: tx.slot, fee: String(tx.fees), invalid: tx.invalid === true };
        }
      }
      await sleep(1000);
    }
    throw new Error(`${txHash} was sent, but is in no block after 180 s`);
  };

  const kinds = KINDS.filter((k) => only.length === 0 || only.includes(k.id));
  const jobs = [];
  for (const kind of kinds) for (const ending of kind.endings) if (!onlyEnding || ending.id === onlyEnding) jobs.push({ kind, ending, people: {} });
  if (jobs.length === 0) throw new Error("no such kind or ending");

  // --- the bank: one wallet the faucet fills, which gives everybody what their example starts them with ---
  const bank = await personOf("bank");
  let need = 0n;
  for (const job of jobs) {
    for (const role of [...job.kind.parties.map((p) => p.role), "anybody"]) {
      const person = await personOf(role);
      person.gets = [(job.kind.starts[role]?.lovelace ?? 0n) + 100n * ADA, 10n * ADA];
      person.started = person.gets[0] + person.gets[1];
      need += person.started;
      job.people[role] = person;
    }
  }
  const chunks = Number((need + 50n * ADA) / (9000n * ADA)) + 1;
  for (let i = 0; i < chunks; i++) await getJson(`${faucet}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: bank.address, adaAmount: 9000 }) });
  for (let i = 0; (await coins(bank)).length < chunks; i++) {
    if (i >= 90) throw new Error("the faucet took the requests, but the bank's coins did not show up within 90 s");
    await sleep(1000);
  }
  say(`${jobs.length} endings, ${jobs.reduce((n, j) => n + Object.keys(j.people).length, 0)} people made for this run; the bank holds ${chunks * 9000} test ada`);
  for (const kind of kinds) {
    let tx = bank.wallet.newTx();
    for (const job of jobs.filter((j) => j.kind === kind)) for (const person of Object.values(job.people)) for (const lovelace of person.gets) tx = tx.pay.ToAddress(person.address, { lovelace });
    const done = await tx.complete();
    const hash = await (await done.sign.withWallet().complete()).submit();
    await landed(hash);
    say(`the people of "${kind.id}" are funded: ${hash}`);
  }

  // --- one ending -------------------------------------------------------------------------------
  const scriptOf = (kind) => scripts().byModule.get(kind.module);
  const scriptAt = (kind) => ({ payment: { kind: "script", hash: scriptOf(kind).hash }, stake: null });
  const valueFrom = (assets) => valueOf(Object.fromEntries(Object.entries(assets).map(([u, q]) => [u, BigInt(q)])));
  const within = (validTo) => (validTo === null || horizonMs === undefined ? validTo : Math.min(validTo, Date.now() + horizonMs));
  /** Where each kind's bent transactions are tried: the first step its first ending takes after the opening. */
  const bendAt = new Map();
  for (const job of jobs) {
    if (bendAt.has(job.kind.id)) continue;
    const taken = play(job.kind, job.ending).steps.findIndex((s, n) => n > 0 && s.verdict === "yes");
    if (taken > 0) bendAt.set(job.kind.id, `${job.ending.id}/${taken}`);
  }

  async function there(kind, inst) {
    return (await provider.getUtxos(scriptAddress(scriptOf(kind).hash, NETWORK))).find((u) => u.txHash === inst.own.txId && u.outputIndex === inst.own.index);
  }

  /** Finish a plan without running the script, sign, submit: what the node's evaluator says to it, and what the node says when it is sent. */
  async function nodeOn(kind, person, plan, inst) {
    const before = (await coins(person)).map((u) => `${u.txHash}#${u.outputIndex}`).sort().join(",");
    const funds = { utxos: await coins(person), change: person.address };
    const txHex = await oneAtATime(async () => {
      const laid = await planned(unrunLucid, "Custom", plan, funds, within(plan.validTo));
      if (!laid.ok) throw laid.error;
      return (await laid.value.tx.complete({ localUPLCEval: false })).toCBOR();
    });
    const evaluated = await ogmios(txHex);
    const sent = await chain.submit(txHex, await sign(person, txHex));
    await sleep(2500);
    const after = (await coins(person)).map((u) => `${u.txHash}#${u.outputIndex}`).sort().join(",");
    return {
      txId: CML.hash_transaction(CML.Transaction.from_cbor_hex(txHex).body()).to_hex(),
      evaluator: evaluated.ok ? { accepted: true, mem: evaluated.mem, steps: evaluated.steps } : { accepted: false, said: evaluated.said },
      submit: sent.ok ? { accepted: true, txHash: sent.value.txHash } : { accepted: false, code: sent.error.code, reason: sent.error.details?.reason ?? null, said: sent.error.details?.said ?? sent.error.message },
      contractStillThere: Boolean(await there(kind, inst)),
      coinsUntouched: before === after,
    };
  }

  async function runEnding(job) {
    const { kind, ending, people } = job;
    const name = `${kind.id}/${ending.id}`;
    const played = play(kind, ending);
    const cast = Object.fromEntries(Object.entries(people).map(([role, p]) => [role, p.me]));
    const record = { kind: kind.id, ending: ending.id, label: ending.label, ok: true, problems: [], steps: [] };
    const problem = (text) => {
      record.ok = false;
      record.problems.push(text);
      say(`  !! ${name}: ${text}`);
    };
    const factor = SCALE[kind.id];
    const opener = people[ending.steps[0].by];

    // Something to put in: one token, made by the opener under a policy of their own key.
    let token = null;
    let terms = kind.example_terms(cast, Date.now());
    if (JSON.stringify(terms, (_k, v) => (typeof v === "bigint" ? v.toString() : v)).includes(SEA_ATLAS)) {
      const policy = scriptFromNative({ type: "sig", keyHash: opener.me.key });
      token = `${mintingPolicyToId(policy)}${SEA_ATLAS.slice(56)}`;
      const mint = await opener.wallet.newTx().mintAssets({ [token]: 1n }).attach.MintingPolicy(policy).complete();
      await landed(await (await mint.sign.withWallet().complete()).submit());
      terms = renamed(terms, SEA_ATLAS, token);
    }
    for (const field of kind.fields) if (field.kind === "span" && typeof terms[field.name] === "number") terms[field.name] = Math.max(60 * SECOND, Math.round((terms[field.name] * factor) / SECOND) * SECOND);
    record.token = token;
    record.terms = Object.fromEntries(kind.fields.filter((f) => f.kind === "span").map((f) => [f.name, `${terms[f.name] / SECOND} s`]));

    const atOf = (n, step) => {
      const at = AT_INSTEAD[`${name}/${n}`] ?? step.at;
      const whole = Math.floor(at / DAY) * DAY;
      const over = at - whole;
      if (over === 0 || over >= 2 * 3_600_000) return at * factor;
      return whole * factor + (over <= 10 * SECOND ? 4 : over <= 61 * SECOND ? 8 : over <= 121 * SECOND ? 14 : 20) * SECOND;
    };

    const picture = async (n, inst, what) => {
      const shown = played.steps[n];
      const chips = (list) => Object.fromEntries((list ?? []).map((c) => [c.unit === SEA_ATLAS ? token : c.unit, BigInt(c.quantity)]));
      for (const party of kind.parties) {
        const person = people[party.role];
        const real = await holds(person.address);
        const want = chips(shown.holdings[party.role]);
        for (const unit of new Set([...Object.keys(real), ...Object.keys(want)])) {
          if (unit !== "lovelace" && (real[unit] ?? 0n) !== (want[unit] ?? 0n)) problem(`${what}: the ${party.role} holds ${real[unit] ?? 0n} of the token, the stand-in says ${want[unit] ?? 0n}`);
        }
        const gained = (real.lovelace ?? 0n) - person.started;
        const wanted = (want.lovelace ?? 0n) - (kind.starts[party.role]?.lovelace ?? 0n);
        const off = gained > wanted ? gained - wanted : wanted - gained;
        if (off > ABOUT) problem(`${what}: the ${party.role}'s ADA changed by ${gained}, the stand-in says ${wanted}`);
      }
      if (inst === null) {
        if (shown.contract !== null) problem(`${what}: the stand-in still has a contract`);
        return;
      }
      const lies = await there(kind, inst);
      if (!lies) return problem(`${what}: the contract is not on the network`);
      const want = chips(shown.contract);
      for (const unit of new Set([...Object.keys(lies.assets), ...Object.keys(want)])) {
        if (unit !== "lovelace" && (lies.assets[unit] ?? 0n) !== (want[unit] ?? 0n)) problem(`${what}: the contract holds ${lies.assets[unit] ?? 0n} of the token, the stand-in says ${want[unit] ?? 0n}`);
      }
    };

    let inst = null;
    let earlier = null;
    let t0 = 0;
    let prebuilt = null;
    for (const [n, step] of ending.steps.entries()) {
      const what = `${name} step ${n} (${step.stop})`;
      const person = people[step.by];
      const row = { n, stop: step.stop, by: step.by, act: step.act, expected: played.steps[n].verdict };
      record.steps.push(row);

      if (step.act === "open") {
        const now = await chain.slotStart(Date.now());
        t0 = now;
        const made = kind.open(terms, person.me, now);
        const built = await chain.build(planOf(kind, scriptOf(kind), NETWORK, { opened: made }), { utxos: await coins(person), change: person.address });
        if (!built.ok) throw built.error;
        const sent = await chain.submit(built.value.txHex, await sign(person, built.value.txHex));
        if (!sent.ok) throw sent.error;
        const on = await landed(sent.value.txHash);
        const lies = built.value.outputs[0];
        inst = { own: { txId: sent.value.txHash, index: lies.index }, script: scriptAt(kind), datum: made.datum, value: valueFrom(lies.assets) };
        Object.assign(row, { outcome: "accepted", txHash: sent.value.txHash, ...on, builtFee: built.value.fee, units: null, contractHolds: lies.assets });
        say(`${what}: in block ${on.block}, ${sent.value.txHash} (fee ${on.fee})`);
        await picture(n, inst, what);
        continue;
      }

      const target = t0 + atOf(n, step);
      row.secondsAfterOpening = Math.round((target - t0) / SECOND);
      while (Date.now() < target) await sleep(Math.min(1000, target - Date.now()));
      const action = kind.actions.find((a) => a.name === step.act);

      if (step.stale) {
        // Made a step earlier against the contract as it then was; that contract has been used since.
        if (!prebuilt) throw new Error(`${what}: nothing was made ahead for it`);
        const sent = await chain.submit(prebuilt.txHex, prebuilt.witness);
        const again = await chain.build(planOf(kind, scriptOf(kind), NETWORK, { inst: earlier, move: action.move(earlier, person.me, await chain.slotStart(Date.now()), step.input ?? {}) }), { utxos: await coins(person), change: person.address });
        Object.assign(row, {
          outcome: sent.ok ? "ACCEPTED" : "refused by the node",
          submit: sent.ok ? { accepted: true } : { accepted: false, code: sent.error.code, reason: sent.error.details?.reason ?? null, said: sent.error.details?.said ?? sent.error.message },
          builtAgain: again.ok ? "built" : `${again.error.code} ${again.error.details?.reason ?? ""}`,
        });
        if (sent.ok) problem(`${what}: the node took a transaction that spends a contract already used`);
        if (again.ok || again.error.details?.reason !== "not-on-chain") problem(`${what}: asked again, the builder should say the contract is not there; it said ${row.builtAgain}`);
        say(`${what}: refused by the node (${row.submit.reason}); the builder, asked again: ${row.builtAgain}`);
        prebuilt = null;
        await picture(n, inst, what);
        continue;
      }

      const on = inst;
      if (!on) throw new Error(`${what}: there is no contract to act on`);
      const wants = played.steps[n].verdict;
      let now;
      let move;
      let rule;
      for (let waited = 0; ; waited++) {
        now = await chain.slotStart(Date.now());
        move = action.move(on, person.me, now, step.input ?? {});
        rule = verdict(() => kind.check(on.datum, move.action, on.own, move.tx));
        // The clock of a real network is not ours to set: a step the contract is to take is made as soon as the rule says it would.
        if (wants !== "yes" || rule === "yes" || waited >= 90) break;
        await sleep(1000);
      }
      row.rule = rule;
      if (rule !== wants) {
        row.outcome = "not reached";
        problem(`${what}: at this moment the rule says ${rule}, the ending says ${wants}; this time path was not reached`);
        continue;
      }
      const plan = planOf(kind, scriptOf(kind), NETWORK, { inst: on, move });
      const built = await chain.build(plan, { utxos: await coins(person), change: person.address });

      if (wants !== "yes") {
        row.builder = built.ok ? "built" : `${built.error.code} ${built.error.details?.reason ?? ""}`;
        if (built.ok || built.error.details?.reason !== "script") problem(`${what}: the builder should refuse it (the script, run here); it said ${row.builder}`);
        row.node = await nodeOn(kind, person, plan, on);
        row.outcome = row.node.submit.accepted ? "ACCEPTED" : "refused by the node";
        if (row.node.submit.accepted) problem(`${what}: THE NODE TOOK what the contract is to refuse`);
        if (row.node.evaluator.accepted) problem(`${what}: the node's evaluator passes what the rule refuses`);
        if (!row.node.contractStillThere || !row.node.coinsUntouched) problem(`${what}: after the refusal the contract or the sender's coins are not as they were`);
        say(`${what}: refused. The builder: ${row.builder}. The node: ${row.node.submit.code} ${row.node.submit.reason ?? ""}`);
        await picture(n, inst, what);
        continue;
      }

      if (!built.ok) {
        row.outcome = "not built";
        row.builder = `${built.error.code} ${built.error.details?.reason ?? ""}: ${built.error.details?.said ?? built.error.message}`;
        problem(`${what}: ${row.builder}`);
        break;
      }
      const evaluated = await ogmios(built.value.txHex);
      row.units = built.value.units;
      row.nodeEvaluator = evaluated.ok ? { mem: evaluated.mem, steps: evaluated.steps } : { said: evaluated.said };
      if (!evaluated.ok) problem(`${what}: the node's evaluator refuses what was built: ${evaluated.said}`);
      else if (evaluated.mem !== built.value.units.mem || evaluated.steps !== built.value.units.steps) problem(`${what}: measured here ${built.value.units.mem} mem / ${built.value.units.steps} steps, by the node ${evaluated.mem} / ${evaluated.steps}`);

      // Around the first step a kind takes: the same transaction, bent, put to the node.
      if (bendAt.get(kind.id) === `${ending.id}/${n}`) {
        row.bent = [];
        const all = bent(move.tx, move.action, kind.cases).filter((b) => verdict(() => kind.check(on.datum, b.action, on.own, b.tx)) !== "yes");
        const chosen = [];
        for (const pattern of BENDS) for (const b of all) if (chosen.length < BENDS_PER_KIND && pattern.test(b.how) && !chosen.some((c) => pattern.test(c.how))) chosen.push(b);
        for (const b of chosen) {
          const bentPlan = planOf(kind, scriptOf(kind), NETWORK, { inst: on, move: { ...move, action: b.action, tx: b.tx } });
          const local = await chain.build(bentPlan, { utxos: await coins(person), change: person.address });
          const node = await nodeOn(kind, person, bentPlan, on);
          const builder = local.ok ? "built" : `${local.error.code} ${local.error.details?.reason ?? ""}`;
          row.bent.push({ how: b.how, rule: verdict(() => kind.check(on.datum, b.action, on.own, b.tx)), builder, node });
          if (local.ok || node.submit.accepted || node.evaluator.accepted) problem(`${what}, bent (${b.how}): it should be refused everywhere; the builder ${builder}, the node's evaluator ${node.evaluator.accepted ? "accepts" : "refuses"}, the node ${node.submit.accepted ? "ACCEPTS" : "refuses"}`);
          if (!node.contractStillThere || !node.coinsUntouched) problem(`${what}, bent (${b.how}): after the refusal the contract or the sender's coins are not as they were`);
          say(`${what}, bent (${b.how}): the builder ${builder}; the node: ${node.submit.code ?? "ACCEPTED"} ${node.submit.reason ?? ""}`);
        }
      }

      // A transaction that lies about the time: the script, which only sees what the transaction says, passes it; the node does not.
      if (kind.id === "sell" && ending.id === "sold") {
        const until = Number(on.datum.until);
        const lie = kind.actions.find((a) => a.name === "send-back").move(on, person.me, until + SECOND, {});
        const lying = await chain.build(planOf(kind, scriptOf(kind), NETWORK, { inst: on, move: lie }), { utxos: await coins(person), change: person.address });
        if (!lying.ok) problem(`${what}, a lie about the time: it could not be built: ${lying.error.code} ${lying.error.details?.said ?? lying.error.message}`);
        else {
          const sent = await chain.submit(lying.value.txHex, await sign(person, lying.value.txHex));
          row.timeLie = sent.ok ? { accepted: true } : { accepted: false, code: sent.error.code, reason: sent.error.details?.reason ?? null, said: sent.error.details?.said ?? sent.error.message };
          if (sent.ok) problem(`${what}: THE NODE TOOK a transaction that says it is later than it is`);
          say(`${what}, a lie about the time (sending it back ${Math.round((until - Date.now()) / SECOND)} s before the last day, saying it is after): ${sent.ok ? "ACCEPTED" : `refused by the node (${row.timeLie.reason})`}`);
        }
      }

      // The next step is one that comes too late for this contract: it is made now, on the contract as it is, and sent after this one.
      const next = ending.steps[n + 1];
      if (next?.stale) {
        const other = people[next.by];
        const otherMove = kind.actions.find((a) => a.name === next.act).move(on, other.me, now, next.input ?? {});
        const ahead = await chain.build(planOf(kind, scriptOf(kind), NETWORK, { inst: on, move: otherMove }), { utxos: await coins(other), change: other.address });
        if (!ahead.ok) throw ahead.error;
        prebuilt = { txHex: ahead.value.txHex, witness: await sign(other, ahead.value.txHex) };
      }

      const sent = await chain.submit(built.value.txHex, await sign(person, built.value.txHex));
      if (!sent.ok) {
        row.outcome = "REFUSED BY THE NODE";
        row.submit = { code: sent.error.code, reason: sent.error.details?.reason ?? null, said: sent.error.details?.said ?? sent.error.message };
        problem(`${what}: the node refused what the contract is to take: ${row.submit.said}`);
        break;
      }
      const block = await landed(sent.value.txHash);
      Object.assign(row, { outcome: "accepted", txHash: sent.value.txHash, ...block, builtFee: built.value.fee });
      if (block.invalid) problem(`${what}: it is in a block as a transaction whose script FAILED (the collateral was taken)`);
      if (block.fee !== built.value.fee) problem(`${what}: the fee on the network (${block.fee}) is not the fee that was built (${built.value.fee})`);
      say(`${what}: in block ${block.block}, ${sent.value.txHash} (fee ${block.fee}; ${built.value.units.mem} mem, ${built.value.units.steps} steps; the node's evaluator: ${evaluated.ok ? `${evaluated.mem} / ${evaluated.steps}` : "refused"})`);
      earlier = on;
      if (move.next) {
        const at = scriptAddress(scriptOf(kind).hash, NETWORK);
        const lies = built.value.outputs.find((o) => o.address === at);
        inst = { own: { txId: sent.value.txHash, index: lies.index }, script: scriptAt(kind), datum: move.next.datum, value: move.next.value };
      } else inst = null;
      await picture(n, inst, what);
    }
    return record;
  }

  // --- all of them, a few at a time -----------------------------------------------------------
  const results = [];
  let nextJob = 0;
  const worker = async () => {
    while (nextJob < jobs.length) {
      const job = jobs[nextJob++];
      try {
        results.push(await runEnding(job));
      } catch (error) {
        const said = `${error?.code ? `${error.code} ` : ""}${error?.details?.said ?? error?.message ?? String(error)}`;
        say(`  !! ${job.kind.id}/${job.ending.id}: stopped: ${said}`);
        results.push({ kind: job.kind.id, ending: job.ending.id, label: job.ending.label, ok: false, problems: [`stopped: ${said}`], steps: [] });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, jobs.length) }, worker));
  results.sort((a, b) => jobs.findIndex((j) => j.kind.id === a.kind && j.ending.id === a.ending) - jobs.findIndex((j) => j.kind.id === b.kind && j.ending.id === b.ending));

  const count = { accepted: 0, refused: 0, bent: 0 };
  for (const r of results) {
    for (const s of r.steps) {
      if (s.outcome === "accepted") count.accepted += 1;
      if (s.outcome === "refused by the node") count.refused += 1;
      count.bent += (s.bent ?? []).filter((b) => !b.node.submit.accepted).length;
      if (s.timeLie && !s.timeLie.accepted) count.refused += 1;
    }
  }
  const report = { url, magic: genesis.network_magic, horizonMs, endings: results.length, endingsAsWritten: results.filter((r) => r.ok).length, transactionsInBlocks: count.accepted, refusedByTheNode: count.refused + count.bent, results };
  const text = `${JSON.stringify(report, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2)}\n`;
  if (outFile) writeFileSync(outFile, text);
  else process.stdout.write(text);
  say(`\n${report.endingsAsWritten} of ${report.endings} endings went as written; ${count.accepted} transactions are in blocks; the node refused ${report.refusedByTheNode} that it was to refuse.`);
  for (const r of results.filter((x) => !x.ok)) say(`  ${r.kind}/${r.ending}: ${r.problems.join(" | ")}`);
  if (report.endingsAsWritten !== report.endings) process.exitCode = 1;
}

main().catch((error) => {
  const details = error?.details ? `\n${JSON.stringify(error.details, null, 2)}` : "";
  process.stderr.write(`\nerror: ${error?.code ? `${error.code} ` : ""}${error?.message ?? String(error)}${details}\n`);
  process.exitCode = 1;
});
