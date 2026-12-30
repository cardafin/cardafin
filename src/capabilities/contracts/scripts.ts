// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The compiled contracts: contracts/plutus.json, the blueprint Aiken writes,
// and the source files it was made from. Read once, from the tree: the hash
// the page shows is the hash in the blueprint, and it is checked here against
// the compiled bytes before anybody sees it.

import { readFileSync } from "node:fs";
import path from "node:path";
import { encodeBech32 } from "../../core/address.ts";
import { bytesToHex, hexToBytes } from "../../core/assets.ts";
import { blake2b224 } from "../../core/blake2b.ts";
import type { Network } from "../../core/network.ts";
import { addressPrefix, networkId } from "../../core/network.ts";

export type Script = {
  readonly module: string;
  /** blake2b-224 of 0x03 ‖ the compiled bytes: what the network knows it by. */
  readonly hash: string;
  /** The compiled script, as it goes into a transaction. Hex. */
  readonly compiled: string;
  readonly size: number;
  /** contracts/validators/<module>.ak */
  readonly source: string;
};

export type Scripts = {
  /** "1.1.24" */
  readonly aiken: string;
  /** "v1.1.24+bacbeb3" */
  readonly compiler: string;
  readonly plutus: string;
  /** contracts/lib/ledger.ak */
  readonly ledger: string;
  readonly byModule: ReadonlyMap<string, Script>;
};

/** Plutus V3 scripts are hashed with this in front. */
const V3 = 0x03;

export const scriptHashOf = (compiledHex: string): string => bytesToHex(blake2b224(Uint8Array.from([V3, ...hexToBytes(compiledHex)])));

/** The address everybody's contract of one kind lies at: the script, and no stake part. */
export function scriptAddress(hash: string, network: Network): string {
  const made = encodeBech32(addressPrefix(network), Uint8Array.from([0x70 | networkId(network), ...hexToBytes(hash)]));
  if (!made.ok) throw made.error;
  return made.value;
}

export const CONTRACTS_DIR = path.resolve(import.meta.dirname, "../../../contracts");

type Blueprint = { preamble: { plutusVersion: string; compiler: { name: string; version: string } }; validators: { title: string; compiledCode: string; hash: string }[] };

export function loadScripts(dir = CONTRACTS_DIR): Scripts {
  const blueprint = JSON.parse(readFileSync(path.join(dir, "plutus.json"), "utf8")) as Blueprint;
  if (blueprint.preamble.compiler.name !== "Aiken" || blueprint.preamble.plutusVersion !== "v3") throw new Error("contracts/plutus.json is not an Aiken blueprint for Plutus V3");
  const byModule = new Map<string, Script>();
  for (const v of blueprint.validators) {
    const [module, , handler] = v.title.split(".");
    if (handler !== "spend" || module === undefined) continue;
    if (scriptHashOf(v.compiledCode) !== v.hash) throw new Error(`contracts/plutus.json: the hash of ${v.title} is not the hash of its code`);
    byModule.set(module, { module, hash: v.hash, compiled: v.compiledCode, size: v.compiledCode.length / 2, source: readFileSync(path.join(dir, "validators", `${module}.ak`), "utf8") });
  }
  const compiler = blueprint.preamble.compiler.version;
  return { aiken: compiler.replace(/^v/, "").replace(/\+.*$/, ""), compiler, plutus: "V3", ledger: readFileSync(path.join(dir, "lib", "ledger.ak"), "utf8"), byModule };
}

let loaded: Scripts | undefined;
export const scripts = (): Scripts => (loaded ??= loadScripts());
