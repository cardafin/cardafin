// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The contracts builder for a server on a real network: a `ContractChain`
// over a Blockfrost-style API (Blockfrost, Demeter, or the Yaci Store of a
// devnet of one's own), made the first time it is asked for anything.
//
// Nothing of lucid is loaded until then: this file imports no library, so a
// server that nobody makes a contract on never pays for it, and the tests of
// the composition root never touch it.
//
// A public test network's slots are known to lucid. A devnet's are its own:
// they are read from its genesis (when slot 0 began, how long a slot lasts)
// and checked against its latest block before anything is built, because a
// contract reads the time off a transaction's slots and a wrong start would
// put every deadline in the wrong place.

import { CardafinError, isCardafinError } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import type { ContractChain } from "../../ports/contracts.ts";

export type RealChainConfig = {
  readonly network: Network;
  /** The API's base, as the chain reader has it: "https://cardano-preprod.blockfrost.io/api/v0", "http://127.0.0.1:18080/api/v1". */
  readonly url: string;
  /** Blockfrost's project id; "" where the API asks for none. */
  readonly projectId: string;
  /** Set for a private devnet: its slots are its own. */
  readonly devnet?: { readonly magic: number };
  readonly fetch?: typeof fetch;
};

export type Slots = { readonly zeroTime: number; readonly zeroSlot: number; readonly slotLength: number };

/**
 * A devnet's slots, from what its API says: GET /genesis (`system_start` in
 * seconds, `slot_length` in seconds) and GET /blocks/latest (`slot`, `time`
 * in seconds). The latest block must be where the genesis says it is, to the
 * second; otherwise the chain did not count one kind of slot from its start
 * and nothing can be timed on it.
 */
export function slotsOf(genesis: unknown, latest: unknown): Result<Slots> {
  const g = (genesis ?? {}) as { system_start?: unknown; slot_length?: unknown };
  const b = (latest ?? {}) as { slot?: unknown; time?: unknown };
  const no = (message: string, details?: Record<string, unknown>): Result<never> => ({ ok: false, error: new CardafinError("PROVIDER_ERROR", message, details) });
  if (typeof g.system_start !== "number" || !Number.isFinite(g.system_start) || g.system_start <= 0) return no("the devnet's genesis does not say when it began (system_start)");
  if (typeof g.slot_length !== "number" || !(g.slot_length > 0)) return no("the devnet's genesis does not say how long a slot lasts (slot_length)");
  const slots: Slots = { zeroTime: Math.round(g.system_start * 1000), zeroSlot: 0, slotLength: Math.round(g.slot_length * 1000) };
  if (typeof b.slot !== "number" || typeof b.time !== "number") return no("the devnet's latest block has no slot or no time to check its genesis against");
  const expected = slots.zeroTime + b.slot * slots.slotLength;
  if (Math.abs(b.time * 1000 - expected) >= 1000) {
    return no("the devnet's latest block is not where its genesis says that slot is: its slots cannot be turned into times", { slot: b.slot, blockTime: b.time, expected: expected / 1000 });
  }
  return { ok: true, value: slots };
}

/**
 * How far ahead of its newest block a devnet can turn a slot into a time, in
 * milliseconds, from its genesis (`security_param` k, `active_slots_coefficient`
 * f). The ledger knows the calendar for 3k/f slots past its tip and refuses a
 * transaction with a script whose last moment lies further
 * ("TimeTranslationPastHorizon"; seen on Yaci DevKit, k = 100, f = 1: 300
 * slots, where a transaction good for ten minutes was refused). A fifth is
 * kept back: the newest block is a little behind the clock, and the
 * transaction waits for a signature. Undefined when the genesis does not say.
 */
export function horizonOf(genesis: unknown, slots: Slots): number | undefined {
  const g = (genesis ?? {}) as { security_param?: unknown; active_slots_coefficient?: unknown };
  if (typeof g.security_param !== "number" || !(g.security_param > 0) || typeof g.active_slots_coefficient !== "number" || !(g.active_slots_coefficient > 0) || g.active_slots_coefficient > 1) return undefined;
  const window = Math.ceil((3 * g.security_param) / g.active_slots_coefficient);
  return Math.floor(window * 0.8) * slots.slotLength;
}

async function ask(config: RealChainConfig, path: string): Promise<unknown> {
  const response = await (config.fetch ?? fetch)(`${config.url.replace(/\/+$/, "")}${path}`, { headers: config.projectId ? { project_id: config.projectId } : {} });
  if (!response.ok) throw new CardafinError("PROVIDER_ERROR", `the chain API answered ${response.status} to ${path}`);
  return response.json();
}

async function make(config: RealChainConfig): Promise<ContractChain> {
  if (config.network === "Mainnet") throw new CardafinError("MAINNET_NOT_CONFIRMED", "contracts are not built on Mainnet");
  // Here, and only here, the libraries are loaded.
  const [{ Blockfrost }, { PlutusContractChain }] = await Promise.all([import("@lucid-evolution/lucid"), import("./chain.ts")]);
  const provider = new Blockfrost(config.url.replace(/\/+$/, ""), config.projectId === "" ? undefined : config.projectId);
  if (!config.devnet) return new PlutusContractChain({ provider, network: config.network });
  const genesis = await ask(config, "/genesis");
  const slots = slotsOf(genesis, await ask(config, "/blocks/latest"));
  if (!slots.ok) throw slots.error;
  const horizonMs = horizonOf(genesis, slots.value);
  return new PlutusContractChain({ provider, network: "Custom", slotConfig: slots.value, ...(horizonMs !== undefined ? { horizonMs } : {}) });
}

const refusal = (error: unknown): Result<never> => ({
  ok: false,
  error: isCardafinError(error) ? error : new CardafinError("PROVIDER_ERROR", `the contracts builder could not be started: ${error instanceof Error ? error.message : String(error)}`.slice(0, 400)),
});

export function lazyContractChain(config: RealChainConfig, makeIt: (config: RealChainConfig) => Promise<ContractChain> = make): ContractChain {
  let made: Promise<ContractChain> | undefined;
  const chain = (): Promise<ContractChain> => {
    if (!made) {
      const mine = makeIt(config);
      made = mine;
      // What could not be made now is tried again the next time somebody asks.
      mine.catch(() => {
        if (made === mine) made = undefined;
      });
    }
    return made;
  };
  return {
    slotStart: async (ms) => (await chain()).slotStart(ms),
    async build(plan, from) {
      let real: ContractChain;
      try {
        real = await chain();
      } catch (error) {
        return refusal(error);
      }
      return real.build(plan, from);
    },
    async submit(txHex, witnessSetHex) {
      let real: ContractChain;
      try {
        real = await chain();
      } catch (error) {
        return refusal(error);
      }
      return real.submit(txHex, witnessSetHex);
    },
    async landed(txId) {
      let real: ContractChain;
      try {
        real = await chain();
      } catch (error) {
        return refusal(error);
      }
      return real.landed(txId);
    },
  };
}
