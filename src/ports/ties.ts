// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What hangs on a person's wallets in other modules, for the module that
// knows the wallets: the contracts they are part of (so that taking a wallet
// off a profile can say which contracts it is tied to, and History can show
// the steps of contracts that never touch the network), and whether the
// person wants emails about payments (so that a payment request tells them
// the way a payment would).
//
// The contracts module answers the first, notifications the second; the
// accounts module only ever sees these.

/** A contract one of these wallets is a party to. */
export type TiedContract = {
  readonly id: string;
  readonly kind: string;
  readonly title: string;
  readonly status: "open" | "over";
  /** Where it stands for this person, in one line; null when the contract says nothing. */
  readonly line: string | null;
};

/** One step of a contract kept by cardafin and not by the network (the Dev network's stand-ins). */
export type ContractStep = {
  /** The contract, and which of its steps (0 is making it). */
  readonly contractId: string;
  readonly step: number;
  readonly at: number;
  readonly kind: string;
  readonly title: string;
  /** "Put in", "Buy", "Take what is due". */
  readonly label: string;
  /** The step in words, for this person: "You put in ₳100." */
  readonly said: string | null;
  /** What this person's wallets gave and got in the step, by unit. */
  readonly gave: Readonly<Record<string, string>>;
  readonly got: Readonly<Record<string, string>>;
  /** The stake address of theirs it was made with or paid to, when it is one of those asked about. */
  readonly wallet: string | null;
};

export interface ContractTies {
  /** Contracts still open that any of these stake addresses is a party to. */
  openFor(ownerId: string, stakeAddresses: readonly string[]): Promise<TiedContract[]>;
  /** Steps that moved something of these stake addresses, in contracts the network never sees. Newest first. */
  standInSteps(ownerId: string, stakeAddresses: readonly string[], limit: number): Promise<ContractStep[]>;
}

export interface PaymentEmailPrefs {
  /** Does this profile want an email when it is paid (and so, when it is asked for a payment)? */
  wantsEmail(accountId: string): Promise<boolean>;
}
