// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Using a smart contract on a real network: a transaction with a Plutus
// script in it, built without a key, signed by the person's own wallet, and
// submitted. The contracts module says WHAT the transaction is (a plan: the
// script, the terms, what is asked, who is paid what, when it counts, who
// signs); an adapter turns that into a transaction the network takes: coin
// selection, collateral, the script's cost, the fee, the least ADA an output
// may hold.
//
// No key ever comes near it: `build` gives an unsigned transaction, and
// `submit` takes the signatures a wallet made over exactly that.

import type { Result } from "../core/result.ts";
import type { Utxo } from "../core/types.ts";

export type ContractOutput = {
  readonly address: string;
  /** unit → quantity; "lovelace" for ADA. */
  readonly assets: Readonly<Record<string, string>>;
  /** Plutus Data as CBOR, hex: written into the output itself (an inline datum). Null for none. */
  readonly datum: string | null;
};

/** What a transaction that uses a contract consists of. */
export type ContractPlan = {
  /** `compiled` is the Plutus V3 script as the blueprint has it (hex); `hash` and `address` are checked against it. */
  readonly script: { readonly hash: string; readonly address: string; readonly compiled: string };
  /** The contract's own output being spent; absent when it is being made. */
  readonly spends?: { readonly txId: string; readonly index: number };
  /** What is asked of the contract: Plutus Data as CBOR, hex. With `spends`. */
  readonly redeemer?: string;
  /** In this order, before any change. */
  readonly outputs: readonly ContractOutput[];
  /** Milliseconds; null for no limit on that side. The contract reads the time off these and off nothing else. */
  readonly validFrom: number | null;
  readonly validTo: number | null;
  /** Key hashes whose signatures the transaction demands. */
  readonly signers: readonly string[];
};

/** What pays for it: the coins of the person's account, and where what is over goes back to. */
export type ContractFunds = {
  readonly utxos: readonly Utxo[];
  readonly change: string;
  /**
   * Coins another account lends that hold tokens beside their ADA: they go
   * in whole, and each lot's tokens go straight back to its `address`, in an
   * output after the plan's, with the least ADA the network lets them lie
   * with. Only the ADA over that is lent.
   */
  readonly lent?: readonly { readonly utxos: readonly Utxo[]; readonly address: string }[];
};

export type BuiltContractTx = {
  /** The whole unsigned transaction, CBOR, hex: what a CIP-30 wallet is handed (`signTx(tx, true)`). */
  readonly txHex: string;
  readonly txId: string;
  /** Lovelace. */
  readonly fee: string;
  /**
   * The plan's outputs as they are in the transaction, with where each is.
   * The ADA of one may be more than the plan said: the network's least.
   */
  readonly outputs: readonly (ContractOutput & { readonly index: number })[];
  /** What running the script costs, as it was measured; null when no script runs (making a contract). */
  readonly units: { readonly mem: string; readonly steps: string } | null;
  /**
   * The last moment (ms) this transaction can be put in a block; null when
   * it has none. The plan's `validTo`, or earlier where the network cannot
   * tell the time that far ahead. Once it has passed and the network does
   * not have the transaction, it never will.
   */
  readonly validTo: number | null;
};

export interface ContractChain {
  /**
   * The start of the slot `ms` falls in. A network counts time in slots, and
   * a contract reads a transaction's time as the start of its slot: a moment
   * is put to a contract's rules as this, so that the rules and the network
   * read the same clock.
   */
  slotStart(ms: number): Promise<number>;
  /**
   * The unsigned transaction for a plan. Refused (CONFLICT, `details.reason`
   * "script") when the contract itself says no: the script is run on the
   * very transaction, here, before anybody signs.
   */
  build(plan: ContractPlan, from: ContractFunds): Promise<Result<BuiltContractTx>>;
  /**
   * Put the signatures to the transaction that `build` gave and send it.
   * `witnessSetHex` is what the wallet answered: a witness set, or the whole
   * signed transaction. Only its signatures are taken; the transaction stays
   * the one that was built.
   */
  submit(txHex: string, witnessSetHex: string): Promise<Result<{ txHash: string }>>;
  /**
   * Whether the network has this transaction in a block. `submit` only hands
   * a transaction over; until this says yes, what it makes cannot be used,
   * and a transaction can be handed over and never arrive.
   */
  landed(txId: string): Promise<Result<boolean>>;
}
