// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// For the tests of this adapter, and for nothing that serves people: a
// network in memory (lucid's Emulator) with made-up people on it, each with
// a key generated for the run and thrown away after it, and a way to sign as
// one of them the way a CIP-30 wallet would: a witness set over a
// transaction somebody else built.
//
// What the Emulator is, measured (chain.emulator.test.ts holds it to this):
// it keeps a ledger and refuses a transaction that spends what is not there,
// lacks a signature, or is outside its time. It does NOT run a Plutus script
// when a transaction is submitted. The scripts are run by lucid's evaluator
// when the transaction is built (PlutusContractChain.build), on the real
// script context of that transaction; that is where a contract says no.

import { Emulator, generateEmulatorAccount, getAddressDetails, Lucid } from "@lucid-evolution/lucid";
import type { EmulatorAccount, LucidEvolution } from "@lucid-evolution/lucid";

import type { Utxo } from "../../core/types.ts";
import type { Kind, Me } from "../../capabilities/contracts/kind.ts";
import { PlutusContractChain } from "./chain.ts";

/** What everybody is given, beside what the kind's example gives them: enough for fees, collateral and anything they pay. */
export const POCKET = 10_000_000_000n;

export type Person = { readonly role: string; readonly account: EmulatorAccount; readonly me: Me; readonly address: string; readonly started: Readonly<Record<string, bigint>> };

export type World = {
  readonly emulator: Emulator;
  readonly chain: PlutusContractChain;
  readonly people: Readonly<Record<string, Person>>;
  readonly cast: Readonly<Record<string, Me>>;
  /** The moment slot 0 began: where every example starts. */
  readonly start: number;
  /** The coins of one of them, as the server's own reader would give them. */
  coins(role: string): Promise<Utxo[]>;
  /** Everything at an address, added up. */
  holds(address: string): Promise<Record<string, bigint>>;
  /** Sign as a wallet does: the witness set, hex. */
  sign(role: string, txHex: string): Promise<string>;
  /** Sign with the keys of several of them at once, as a wallet that holds all those accounts does: the signed transaction, hex. */
  signAll(roles: readonly string[], txHex: string): Promise<string>;
  /** Let time pass until so long after the start. Never backwards. */
  goto(msAfterStart: number): void;
  /** The next block: what was submitted is in it. */
  block(): void;
};

function personOf(role: string, assets: Record<string, bigint>): Person {
  const account = generateEmulatorAccount(assets);
  const details = getAddressDetails(account.address);
  const key = details.paymentCredential!.hash;
  return { role, account, address: account.address, started: assets, me: { key, address: { payment: { kind: "key", hash: key }, stake: { kind: "key", hash: details.stakeCredential!.hash } } } };
}

/** A network of its own with these people on it. `gives` is what each starts with beside POCKET. */
export async function worldOf(gives: Readonly<Record<string, Readonly<Record<string, bigint>>>>): Promise<World> {
  const people: Record<string, Person> = {};
  for (const [role, assets] of Object.entries(gives)) people[role] = personOf(role, { ...assets, lovelace: (assets.lovelace ?? 0n) + POCKET });
  const emulator = new Emulator(Object.values(people).map((p) => p.account));
  const start = emulator.now();
  const chain = new PlutusContractChain({ provider: emulator, network: "Custom" });
  const wallets = new Map<string, LucidEvolution>();
  const walletOf = async (role: string): Promise<LucidEvolution> => {
    let w = wallets.get(role);
    if (!w) {
      w = await Lucid(emulator, "Custom");
      w.selectWallet.fromSeed(people[role]!.account.seedPhrase);
      wallets.set(role, w);
    }
    return w;
  };
  return {
    emulator,
    chain,
    people,
    cast: Object.fromEntries(Object.entries(people).map(([role, p]) => [role, p.me])),
    start,
    coins: async (role) => (await emulator.getUtxos(people[role]!.address)).map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, assets: { ...u.assets } })),
    async holds(address) {
      const sum: Record<string, bigint> = {};
      for (const u of await emulator.getUtxos(address)) for (const [unit, q] of Object.entries(u.assets)) sum[unit] = (sum[unit] ?? 0n) + q;
      return sum;
    },
    sign: async (role, txHex) => (await walletOf(role)).fromTx(txHex).partialSign.withWallet(),
    async signAll(roles, txHex) {
      const witnesses: string[] = [];
      for (const role of roles) witnesses.push(await (await walletOf(role)).fromTx(txHex).partialSign.withWallet());
      return (await (await walletOf(roles[0]!)).fromTx(txHex).assemble(witnesses).complete()).toCBOR();
    },
    goto(msAfterStart) {
      const target = Math.floor(msAfterStart / 1000);
      if (emulator.slot < target) emulator.awaitSlot(target - emulator.slot);
    },
    block: () => emulator.awaitBlock(1),
  };
}

/** The people of a kind's examples (its parties, and somebody who is none of them), each with what the example starts them with. */
export function worldOfKind(kind: Kind): Promise<World> {
  const gives: Record<string, Record<string, bigint>> = {};
  for (const role of [...kind.parties.map((p) => p.role), "anybody"]) gives[role] = { ...(kind.starts[role] ?? {}) };
  return worldOf(gives);
}
