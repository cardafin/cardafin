// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// PlutusContractChain: the real `ContractChain`. It turns a plan of the
// contracts module into a Plutus V3 transaction with lucid-evolution, and
// submits what a wallet signed.
//
// What it adds to a plan, and nothing else:
//
//   * the contract's own output, read from the network (so a contract that
//     is not there, or not there any more, is found out here);
//   * the script itself, in the transaction's witnesses;
//   * coin selection, change and collateral from the person's coins. The
//     collateral need not be a coin of ADA alone: lucid names a collateral
//     return output that takes back whatever the collateral coin holds over
//     the collateral itself (tokens included), as Babbage and Conway allow;
//   * what running the script costs, measured by running it: lucid's own
//     evaluator (the Aiken UPLC machine) is handed the finished transaction
//     and the script says yes or no to it BEFORE anybody signs. A no is a
//     refusal (CONFLICT, reason "script"), not a failed transaction;
//   * the fee, and the least ADA each output may hold.
//
// No key is here. `build` gives the unsigned transaction; `submit` takes
// the signatures a wallet made, puts them to that same transaction and
// leaves everything else of it (script, redeemer, script data hash) as it
// was built.
//
// The provider is whatever lucid can talk to: its Emulator in the tests, a
// Blockfrost-style API on a real network (lazy.ts).
//
// The ADA beside a contract. The validators hold a contract that goes on to
// exactly the ADA it had (`same_ada`), while its terms may grow (a lender, a
// bid) and a second token may join the first — and the network asks for more
// ADA the more bytes an output has. So when a contract is MADE, its output is
// given the network's least for it and ROOM_BYTES more; afterwards its ADA is
// never touched, and a step that would leave it under the least is refused
// here in words rather than by the network.

import { calculateMinLovelaceFromUTxO, CML, Lucid, validatorToAddress, validatorToScriptHash } from "@lucid-evolution/lucid";
import type { LucidEvolution, Provider, TxBuilder, UTxO } from "@lucid-evolution/lucid";

import { CardafinError, isCardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { BuiltContractTx, ContractChain, ContractFunds, ContractOutput, ContractPlan } from "../../ports/contracts.ts";

export type SlotConfig = { readonly zeroTime: number; readonly zeroSlot: number; readonly slotLength: number };

export type PlutusChainConfig = {
  readonly provider: Provider;
  /** "Custom": a network of one's own (the Emulator, a devnet). Its slots are the provider's (the Emulator) or `slotConfig`'s. Never Mainnet. */
  readonly network: "Preview" | "Preprod" | "Custom";
  /** When slot `zeroSlot` began (ms) and how long a slot lasts (ms). Needed for "Custom" with anything but the Emulator. */
  readonly slotConfig?: SlotConfig;
  /**
   * How far ahead of now (ms) this network can turn a slot into a time. A
   * node only knows the calendar a little past its newest block (3k/f slots:
   * a day and a half on the public networks, five minutes on a devnet with
   * k = 100), and a transaction with a script in it whose last moment lies
   * past that is refused: "TimeTranslationPastHorizon". A plan's `validTo`
   * is brought in to this; it is never moved out. Absent: no limit known.
   */
  readonly horizonMs?: number;
  /** The clock `horizonMs` is counted from. Date.now() unless said. */
  readonly now?: () => number;
};

/** How many bytes a contract's output may grow by after it is made: a lender or a bid in its terms (about 125), a second token in it (about 76), longer numbers. Measured: the fullest contract there is (an auction of a token for a token, both with 32-byte names, the largest bid) grows by 198. */
export const ROOM_BYTES = 256;

/** Protocol parameters are read with the instance; a new one is made after this long. */
const REFRESH_MS = 10 * 60_000;

const HEX_RUN = /[0-9a-fA-F]{200,}/g;

/** A provider's or lucid's words, safe to hand on: no serialised transaction, not endless. */
export function tidy(message: string): string {
  const stripped = message.replace(HEX_RUN, (m) => `[hex, ${m.length} long]`);
  return stripped.length > 600 ? `${stripped.slice(0, 600)}…` : stripped;
}

function words(error: unknown): string {
  if (error instanceof Error) return `${error.message}${error.cause instanceof Error ? `: ${error.cause.message}` : ""}`;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const no = (code: ConstructorParameters<typeof CardafinError>[0], message: string, details?: Record<string, unknown>): Result<never> => ({ ok: false, error: new CardafinError(code, message, details) });

/** unit → quantity as text → as lucid counts. Nothing of which there is none. */
function assetsOf(assets: Readonly<Record<string, string>>): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const [unit, q] of Object.entries(assets)) if (BigInt(q) !== 0n) out[unit] = BigInt(q);
  return out;
}

/** The signatures in what a wallet answered: a witness set, or a whole signed transaction. */
function signaturesIn(hex: string): CML.VkeywitnessList | undefined {
  if (!/^([0-9a-f]{2})+$/i.test(hex)) return undefined;
  try {
    return CML.TransactionWitnessSet.from_cbor_hex(hex).vkeywitnesses();
  } catch {
    // not a witness set
  }
  try {
    return CML.Transaction.from_cbor_hex(hex).witness_set().vkeywitnesses();
  } catch {
    return undefined;
  }
}

/** The Plutus V3 scripts a transaction carries, by hash. */
function scriptsIn(tx: CML.Transaction): string {
  const list = tx.witness_set().plutus_v3_scripts();
  const hashes: string[] = [];
  for (let i = 0; list && i < list.len(); i++) hashes.push(list.get(i).hash().to_hex());
  return hashes.join(",");
}

/** What the scripts of a built transaction were measured to cost, all together. Null when it runs none. */
function unitsOf(tx: CML.Transaction): { mem: bigint; steps: bigint } | null {
  const redeemers = tx.witness_set().redeemers();
  if (!redeemers) return null;
  let mem = 0n;
  let steps = 0n;
  let count = 0;
  const legacy = redeemers.as_arr_legacy_redeemer();
  if (legacy) {
    for (let i = 0; i < legacy.len(); i++) {
      const units = legacy.get(i).ex_units();
      mem += units.mem();
      steps += units.steps();
      count += 1;
    }
  }
  const byKey = redeemers.as_map_redeemer_key_to_redeemer_val();
  if (byKey) {
    const keys = byKey.keys();
    for (let i = 0; i < keys.len(); i++) {
      const units = byKey.get(keys.get(i))?.ex_units();
      if (!units) continue;
      mem += units.mem();
      steps += units.steps();
      count += 1;
    }
  }
  return count === 0 ? null : { mem, steps };
}

export type Planned = { readonly tx: TxBuilder; readonly validTo: number | null; readonly outputs: readonly { readonly address: string; readonly assets: Record<string, bigint>; readonly datum: string | null }[] };

/**
 * A plan laid out as a transaction that is not finished yet: the contract's
 * own output found on the network, the script, the outputs with the least ADA
 * each may hold, the signers, the time. Nothing is evaluated and no fee is
 * set here; `PlutusContractChain.build` finishes it with the script run on
 * it. On its own it is for the devnet proof (scripts/contracts-devnet-all.mjs),
 * which finishes a transaction the script refuses WITHOUT running the script,
 * to hear the node refuse it. Nothing that serves people does that.
 */
export async function planned(lucid: LucidEvolution, network: PlutusChainConfig["network"], plan: ContractPlan, from: ContractFunds, validTo: number | null = plan.validTo): Promise<Result<Planned>> {
  const script = { type: "PlutusV3" as const, script: plan.script.compiled };
  if (validatorToScriptHash(script) !== plan.script.hash) return no("PROVIDER_ERROR", "the compiled contract does not have the hash the plan names");
  const at = validatorToAddress(network, script);
  if (at !== plan.script.address) return no("WRONG_NETWORK", "the contract's address in the plan is not its address on this network", { plan: plan.script.address, here: at });
  if ((plan.spends === undefined) !== (plan.redeemer === undefined)) return no("INVALID_REQUEST", "a plan spends a contract and says what is asked of it, or does neither");
  const perByte = lucid.config().protocolParameters?.coinsPerUtxoByte;
  if (perByte === undefined) return no("PROVIDER_ERROR", "the network's protocol parameters could not be read");

  const coinOf = (u: ContractFunds["utxos"][number]): UTxO => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, assets: { ...u.assets } });
  const lent = (from.lent ?? []).map((lot) => ({ address: lot.address, coins: lot.utxos.map(coinOf) })).filter((lot) => lot.coins.length > 0);
  const lentRefs = new Set(lent.flatMap((lot) => lot.coins.map((u) => `${u.txHash}#${u.outputIndex}`)));
  const coins: UTxO[] = [...from.utxos.filter((u) => !lentRefs.has(`${u.txHash}#${u.outputIndex}`)).map(coinOf), ...lent.flatMap((lot) => lot.coins)];
  lucid.selectWallet.fromAddress(from.change, coins);
  let tx = lucid.newTx();
  // Lent coins that hold tokens go in whole, whatever the builder would have chosen: their tokens are sent back below.
  if (lent.length > 0) tx = tx.collectFrom(lent.flatMap((lot) => lot.coins));

  if (plan.spends) {
    // What lies at the contract's address NOW. Asking for the output by its transaction would not do: a
    // Blockfrost-style API answers that with the transaction's outputs whether or not they have been
    // spent since (seen on a devnet: a contract somebody had bought was still "there").
    const spends = plan.spends;
    const own = (await lucid.utxosAt(at)).find((u) => u.txHash === spends.txId && u.outputIndex === spends.index);
    if (!own) return no("CONFLICT", "The network does not have this contract as it is written down here: it is not in a block yet, or somebody has used it since. Try again in a moment.", { reason: "not-on-chain" });
    tx = tx.collectFrom([own], plan.redeemer!).attach.SpendingValidator(script);
  }

  const outputs: { address: string; assets: Record<string, bigint>; datum: string | null }[] = [];
  for (const o of plan.outputs) {
    const assets = assetsOf(o.assets);
    const least = (): bigint => calculateMinLovelaceFromUTxO(perByte, { txHash: "00".repeat(32), outputIndex: 0, address: o.address, assets, ...(o.datum ? { datum: o.datum } : {}) });
    const has = assets.lovelace ?? 0n;
    if (o.address === at && plan.spends) {
      // The contract goes on: the validator holds it to the ADA it has. Lucid would quietly add what is missing, and the contract would refuse that.
      if (has < least()) return no("BELOW_MIN_ADA", "The ADA that lies in this contract is less than the network asks for what it would hold after this. It cannot go on this way.", { has: has.toString(), needs: least().toString() });
    } else {
      const room = o.address === at ? perByte * BigInt(ROOM_BYTES) : 0n;
      if (has < least() + room) {
        assets.lovelace = least() + room;
        // More ADA can take more bytes to write, which asks for a little more again.
        if (assets.lovelace < least() + room) assets.lovelace = least() + room;
      }
    }
    outputs.push({ address: o.address, assets, datum: o.datum });
  }
  for (const o of outputs) tx = o.datum ? tx.pay.ToAddressWithData(o.address, { kind: "inline", value: o.datum }, o.assets) : tx.pay.ToAddress(o.address, o.assets);
  // After the plan's outputs (which keep their places): the tokens of lent coins, back to the account each lot came out of.
  for (const lot of lent) {
    const back: Record<string, bigint> = {};
    for (const u of lot.coins) for (const [unit, q] of Object.entries(u.assets)) if (unit !== "lovelace" && q !== 0n) back[unit] = (back[unit] ?? 0n) + q;
    if (Object.keys(back).length === 0) continue;
    const least = (): bigint => calculateMinLovelaceFromUTxO(perByte, { txHash: "00".repeat(32), outputIndex: 0, address: lot.address, assets: back });
    back.lovelace = least();
    if (back.lovelace < least()) back.lovelace = least();
    tx = tx.pay.ToAddress(lot.address, back);
  }
  for (const key of plan.signers) tx = tx.addSignerKey(key);
  if (plan.validFrom !== null) tx = tx.validFrom(plan.validFrom);
  if (validTo !== null) {
    // Lucid turns a moment into the slot it falls in; a moment that IS a slot's start stays that slot.
    if (plan.validFrom !== null && lucid.unixTimeToSlot(validTo) <= lucid.unixTimeToSlot(plan.validFrom)) {
      return no("CONFLICT", "The network refuses it: it is not the time this transaction was made for. Make it again.", { reason: "time", said: "the transaction would begin past what this network can turn into a time" });
    }
    tx = tx.validTo(validTo);
  }

  return ok({ tx, outputs, validTo });
}

export class PlutusContractChain implements ContractChain {
  readonly #config: PlutusChainConfig;
  #lucid: { made: number; instance: Promise<LucidEvolution> } | undefined;
  /** One build at a time: the builder is told whose coins to use, and two at once would mix them up. */
  #queue: Promise<unknown> = Promise.resolve();

  constructor(config: PlutusChainConfig) {
    if ((config.network as string) === "Mainnet") throw new CardafinError("MAINNET_NOT_CONFIRMED", "contracts are not built on Mainnet");
    this.#config = config;
  }

  #instance(): Promise<LucidEvolution> {
    const now = Date.now();
    if (!this.#lucid || now - this.#lucid.made > REFRESH_MS) {
      const instance = Lucid(this.#config.provider, this.#config.network, this.#config.slotConfig ? { slotConfig: { ...this.#config.slotConfig } } : undefined);
      this.#lucid = { made: now, instance };
      // A provider that could not be reached now is asked again next time.
      instance.catch(() => {
        if (this.#lucid?.instance === instance) this.#lucid = undefined;
      });
    }
    return this.#lucid.instance;
  }

  #serial<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => {});
    return run;
  }

  async slotStart(ms: number): Promise<number> {
    const lucid = await this.#instance();
    return lucid.slotToUnixTime(lucid.unixTimeToSlot(ms));
  }

  build(plan: ContractPlan, from: ContractFunds): Promise<Result<BuiltContractTx>> {
    return this.#serial(async () => {
      try {
        return await this.#build(plan, from);
      } catch (error) {
        return this.#refusal(error, "building the transaction");
      }
    });
  }

  async #build(plan: ContractPlan, from: ContractFunds): Promise<Result<BuiltContractTx>> {
    const lucid = await this.#instance();
    const laid = await planned(lucid, this.#config.network, plan, from, this.#within(plan.validTo));
    if (!laid.ok) return laid;
    const { tx, outputs } = laid.value;

    // The script runs here, on the finished transaction (localUPLCEval is lucid's default, and is never turned off).
    const done = await tx.complete({ localUPLCEval: true });
    const built = done.toTransaction();
    const body = built.body();

    // What was planned is what was built, output for output.
    const made = body.outputs();
    const placed: (ContractOutput & { index: number })[] = [];
    for (let i = 0; i < outputs.length; i++) {
      const want = outputs[i]!;
      const got = i < made.len() ? made.get(i) : undefined;
      if (!got || got.address().to_bech32() !== want.address || got.amount().coin() !== (want.assets.lovelace ?? 0n)) {
        return no("PROVIDER_ERROR", "the transaction builder changed an output of the plan; nothing was made", { output: i, planned: (want.assets.lovelace ?? 0n).toString(), built: got ? got.amount().coin().toString() : null });
      }
      placed.push({ index: i, address: want.address, assets: Object.fromEntries(Object.entries(want.assets).map(([u, q]) => [u, q.toString()])), datum: want.datum });
    }
    const units = unitsOf(built);
    if (plan.spends && (units === null || units.mem === 0n || units.steps === 0n)) return no("PROVIDER_ERROR", "the contract was not run on this transaction, so nothing says it would take it; nothing was made");
    return ok({ txHex: done.toCBOR(), txId: done.toHash(), fee: body.fee().toString(), outputs: placed, units: units ? { mem: units.mem.toString(), steps: units.steps.toString() } : null, validTo: laid.value.validTo });
  }

  /** A plan's last moment, no further ahead than this network can tell the time. Only ever earlier: a contract that says "before" is still met. */
  #within(validTo: number | null): number | null {
    if (validTo === null || this.#config.horizonMs === undefined) return validTo;
    const furthest = (this.#config.now ?? Date.now)() + this.#config.horizonMs;
    return validTo > furthest ? furthest : validTo;
  }

  async submit(txHex: string, witnessSetHex: string): Promise<Result<{ txHash: string }>> {
    try {
      const signatures = signaturesIn(witnessSetHex);
      if (!signatures || signatures.len() === 0) return no("INVALID_REQUEST", "that is not what a wallet gives back: a witness set with signatures, or the signed transaction", { field: "witnessSetHex" });
      const unsigned = CML.Transaction.from_cbor_hex(txHex);
      const id = CML.hash_transaction(unsigned.body());
      // Every signature is over this transaction, and every key it names has signed.
      const signed = new Set<string>();
      for (let i = 0; i < signatures.len(); i++) {
        const w = signatures.get(i);
        if (!w.vkey().verify(id.to_raw_bytes(), w.ed25519_signature())) return no("INVALID_SIGNATURE", "a signature is not over this transaction, so nothing was sent");
        signed.add(w.vkey().hash().to_hex());
      }
      const named = unsigned.body().required_signers();
      const missing: string[] = [];
      for (let i = 0; named && i < named.len(); i++) if (!signed.has(named.get(i).to_hex())) missing.push(named.get(i).to_hex());
      if (missing.length > 0) return no("INVALID_REQUEST", "the wallet did not sign for every key this needs, so nothing was sent", { reason: "missing-signatures", missing: missing.length });

      // Only the signatures are taken from what came back. The rest is the transaction as it was built, byte for byte:
      // it is put together here and not by lucid, whose way goes through a wallet its instance may not have (an
      // instance is made anew every ten minutes, and a transaction can be signed after that).
      const witnesses = unsigned.witness_set();
      witnesses.set_vkeywitnesses(signatures);
      const whole = CML.Transaction.new(unsigned.body(), witnesses, unsigned.is_valid(), unsigned.auxiliary_data()).to_cbor_hex();
      const after = CML.Transaction.from_cbor_hex(whole);
      const same = (a: { to_cbor_hex(): string } | undefined, b: { to_cbor_hex(): string } | undefined): boolean => (a?.to_cbor_hex() ?? "") === (b?.to_cbor_hex() ?? "");
      if (
        CML.hash_transaction(after.body()).to_hex() !== id.to_hex() ||
        after.body().to_cbor_hex() !== unsigned.body().to_cbor_hex() ||
        !same(after.witness_set().redeemers(), unsigned.witness_set().redeemers()) ||
        scriptsIn(after) !== scriptsIn(unsigned) ||
        after.is_valid() !== unsigned.is_valid() ||
        (after.witness_set().vkeywitnesses()?.len() ?? 0) !== signatures.len()
      ) {
        return no("PROVIDER_ERROR", "putting the signatures to the transaction changed it; nothing was sent");
      }
      return ok({ txHash: await this.#config.provider.submitTx(whole) });
    } catch (error) {
      return this.#refusal(error, "sending the transaction");
    }
  }

  async landed(txId: string): Promise<Result<boolean>> {
    try {
      // A Blockfrost-style API is asked for the transaction itself (found only once it is in a block).
      const provider = this.#config.provider as Provider & { getTransactionStatus?: (txHash: string) => Promise<{ status: string }> };
      if (typeof provider.getTransactionStatus === "function") return ok((await provider.getTransactionStatus(txId)).status === "confirmed");
      // Any other (the Emulator): its first output is known. Good until that output is spent, which is long enough to be asked once.
      const lucid = await this.#instance();
      return ok((await lucid.utxosByOutRef([{ txHash: txId, outputIndex: 0 }])).length > 0);
    } catch (error) {
      return this.#refusal(error, "asking whether a transaction is in a block");
    }
  }

  #refusal(error: unknown, doing: string): Result<never> {
    if (isCardafinError(error)) return { ok: false, error };
    const said = tidy(words(error));
    if (/failed script execution|validator crashed|exited prematurely|validator returned false/i.test(said)) {
      return no("CONFLICT", "The contract refuses this. Nothing has changed.", { reason: "script", said });
    }
    if (/ValidationTagMismatch|PlutusFailure|FailedUnexpectedly/.test(said)) {
      // The node ran the script itself and it said no: the transaction is not taken, and nothing is spent (not the collateral either).
      return no("CONFLICT", "The contract refuses this. Nothing has changed.", { reason: "script", said });
    }
    if (/missing (vkey|verification key) witness|MissingVKeyWitnesses/i.test(said)) {
      return no("INVALID_REQUEST", "the wallet did not sign for every key this needs, so nothing was sent", { reason: "missing-signatures", said });
    }
    if (/insufficient|not have enough funds|InputsExhausted|could not .*collateral|no collateral/i.test(said)) {
      return no("INSUFFICIENT_FUNDS", "This wallet does not hold enough for this: what goes in, the fee, and about ₳5 that stands as collateral while the contract runs.", { said });
    }
    if (/does not exist or was already spent|BadInputsUTxO|already been spent|ValueNotConservedUTxO/i.test(said)) {
      return no("CONFLICT", "The network refuses it: something it would spend is gone. Somebody else may have been quicker.", { reason: "spent", said });
    }
    if (/TimeTranslationPastHorizon|PastHorizon|OutsideForecast/i.test(said)) {
      return no("CONFLICT", "The network refuses it: this transaction names a time further ahead than the network can tell yet. Make it again.", { reason: "horizon", said });
    }
    if (/not in slot range|OutsideValidityIntervalUTxO|validity interval/i.test(said)) {
      return no("CONFLICT", "The network refuses it: it is not the time this transaction was made for. Make it again.", { reason: "time", said });
    }
    return no("PROVIDER_ERROR", `the network could not be used while ${doing}: ${said}`);
  }
}
