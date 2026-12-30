// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Paying from one of a person's accounts, for a module other than the one
// that knows their wallets: the coins it can spend, where change goes, and
// a key of the account that can sign. The accounts module implements it;
// the assets module mints with it.

import type { Result } from "../core/result.ts";
import type { Utxo } from "../core/types.ts";

export type AccountFundsView = {
  /** Every coin of the account, found through its key (or its stake key). */
  utxos: Utxo[];
  /** Where change goes: the account's next unused change address, or an address its wallet gave. */
  changeAddress: string | null;
  /** Where to send things to the account itself: its next unused receive address, if known. */
  receiveAddress: string | null;
  /**
   * A payment key hash of the account the person's wallet can sign with — the
   * key at m/1852'/1815'/a'/0/0 when the account key is known, else the key of
   * an address it already uses. What a policy for this account is locked to.
   */
  signingKeyHash: string | null;
  /**
   * How many coins were left out of `utxos` because a transaction just
   * submitted is spending them. Short of funds with any held means "your last
   * payment is still on its way", not "you have too little".
   */
  held?: number;
};

/**
 * Another account of the same wallet, as far as it can lend ADA. `utxos`:
 * its coins that hold nothing but ADA, offered first. `mixed`: its coins
 * that hold tokens too, for when those are not enough. Such a coin goes in
 * whole, and its tokens go straight back to `changeAddress` with the least
 * ADA they may lie with (src/services/lending.ts).
 */
export type AccountLender = { rewardAddress: string; utxos: Utxo[]; changeAddress: string; mixed?: Utxo[] };

export interface AccountFunds {
  /**
   * The funds of one of `ownerId`'s accounts. Refused if it is not theirs.
   * `changeAddress` is an address the wallet gave, used when cardafin cannot
   * work one out (an account with no key).
   */
  fundsOf(ownerId: string, rewardAddress: string, opts?: { changeAddress?: string }): Promise<Result<AccountFundsView>>;
  /**
   * The other accounts of the same wallet that can pay the ADA a transaction
   * of this account is short of: the coins of accounts proved to be the same
   * person's, when their wallet signs for all of its accounts at once.
   * The main account first; what is over goes back to its `changeAddress`.
   * Empty when there is none (and for a wallet that signs one account at a time).
   */
  lendersOf?(ownerId: string, rewardAddress: string): Promise<AccountLender[]>;
  /**
   * A transaction built from somebody's funds was taken by the network (the
   * whole signed transaction, CBOR). Its inputs are left out of `utxos` from
   * now until the chain shows them spent, so nothing is built on them twice.
   */
  submitted?(tx: Uint8Array): void;
  /**
   * The stake addresses of a profile's accounts: the ones that are theirs now, and the ones of wallets
   * they took off the profile (nothing can be done with those here; what hangs on them stays visible).
   */
  walletsOf?(ownerId: string): Promise<{ yours: string[]; removed: string[] }>;
}
