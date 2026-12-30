// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the six kinds share when they describe themselves.

import type { Data } from "../data.ts";
import { Crash } from "../ledger.ts";

/** The made-up token every example is about. */
export const SEA_ATLAS = `${"a7".repeat(28)}5365612061746c6173`;

export const ADA_OF = (ada: number): bigint => BigInt(ada) * 1_000_000n;

/** Which case of an Aiken type this is; the validator stops at anything it does not know. */
export function caseOf(action: Data, cases: number): { index: number; fields: readonly Data[] } {
  if (!("constr" in action) || action.constr >= cases) throw new Crash("not an action of this contract");
  return { index: action.constr, fields: action.fields };
}

export const NOTE_NOBODY = {
  title: "Nobody holds it",
  text: "Neither cardafin nor the other one. It lies at the contract's address, and the contract lets it out only as it says here.",
};

export const NOTE_BESIDE = (who: string) => ({
  title: "What lies beside it",
  text: `The network wants about ₳2 beside each token. It goes in with the token and out with it: ${who}`,
});
