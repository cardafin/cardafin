// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the other accounts of a wallet lend to a transaction that is short of
// ADA (`AccountFunds.lendersOf`), in the order it is offered.
//
// Coins that hold ADA and nothing else are offered first, all of them: the
// builder takes what it needs. Only when those are not enough are coins that
// hold tokens too offered, the ones with the most ADA to spare first, and as
// few as it takes (1, 2, 4, …). Such a coin goes in whole. Its tokens are not
// part of the loan: they go straight back to the account they came from, in
// an output of their own with the least ADA the network lets them lie with.
// What a coin lends is its ADA less that.
//
// The accounts, assets and contracts modules all lend this way.

import type { Assets } from "../core/assets.ts";
import { LOVELACE, nativeAssetsOf } from "../core/assets.ts";
import { minAdaFor } from "../core/tx-build.ts";
import type { Utxo } from "../core/types.ts";
import type { AccountLender } from "../ports/funds.ts";

/** At most this many coins that hold tokens are lent to one transaction. */
export const LEND_MIXED_AT_MOST = 16;

/** One lender's part in an offer: the coins it puts in, and the tokens of them that go back to it (null: none). */
export type LenderOffer = { rewardAddress: string; changeAddress: string; utxos: Utxo[]; mixed: Utxo[]; back: Assets | null };

/** One offer: every lender's plain ADA, and `mixed` coins that hold tokens too. */
export type Offer = { mixed: number; lenders: LenderOffer[] };

const tokensOf = (utxos: readonly Utxo[]): Assets => {
  const out: Assets = {};
  for (const u of utxos) for (const [unit, q] of Object.entries(nativeAssetsOf(u.assets))) out[unit] = (out[unit] ?? 0n) + q;
  return out;
};

/** The ADA a coin can lend: all of it, less what must go back beside its tokens. */
export function spareAda(u: Utxo, backTo: string): bigint {
  const tokens = nativeAssetsOf(u.assets);
  const ada = u.assets[LOVELACE] ?? 0n;
  return Object.keys(tokens).length === 0 ? ada : ada - minAdaFor({ address: backTo, assets: tokens });
}

/** The coins that hold tokens, of every lender, the most ADA to spare first. */
function ranked(lenders: readonly AccountLender[]): { lender: AccountLender; utxo: Utxo }[] {
  return lenders
    .flatMap((lender) => (lender.mixed ?? []).map((utxo) => ({ lender, utxo, spare: spareAda(utxo, lender.changeAddress) })))
    .sort((a, b) => (b.spare > a.spare ? 1 : b.spare < a.spare ? -1 : 0))
    .slice(0, LEND_MIXED_AT_MOST);
}

function offerOf(lenders: readonly AccountLender[], mixed: readonly { lender: AccountLender; utxo: Utxo }[]): Offer {
  return {
    mixed: mixed.length,
    lenders: lenders
      .map((l) => {
        const own = mixed.filter((m) => m.lender === l).map((m) => m.utxo);
        return { rewardAddress: l.rewardAddress, changeAddress: l.changeAddress, utxos: [...l.utxos, ...own], mixed: own, back: own.length > 0 ? tokensOf(own) : null };
      })
      .filter((l) => l.utxos.length > 0),
  };
}

/**
 * What can be lent, the least first: the plain ADA alone (when there is
 * any), then with 1, 2, 4, … coins that hold tokens. Empty when nothing can
 * be lent. A caller tries them in order and stops at the first that is enough.
 */
export function offers(lenders: readonly AccountLender[]): Offer[] {
  const out: Offer[] = [];
  if (lenders.some((l) => l.utxos.length > 0)) out.push(offerOf(lenders, []));
  const mixed = ranked(lenders);
  for (let n = 1; mixed.length > 0; n *= 2) {
    const take = Math.min(n, mixed.length);
    out.push(offerOf(lenders, mixed.slice(0, take)));
    if (take === mixed.length) break;
  }
  return out;
}

/** Every coin of an offer. */
export const coinsOf = (offer: Offer): Utxo[] => offer.lenders.flatMap((l) => l.utxos);

/** The outputs that take the tokens of an offer's coins back to where they came from. The builder adds the ADA they need. */
export const returnsOf = (offer: Offer): { address: string; assets: Assets }[] => offer.lenders.filter((l) => l.back !== null).map((l) => ({ address: l.changeAddress, assets: l.back! }));

/** Where what is over goes: the first lender (the main account). */
export const changeOf = (offer: Offer): string => offer.lenders[0]!.changeAddress;

/** Which lender a built transaction took a coin from: the one that paid. */
export function payerOf(offer: Offer, inputs: readonly { txHash: string; outputIndex: number }[]): string {
  const used = (u: Utxo) => inputs.some((i) => i.txHash === u.txHash && i.outputIndex === u.outputIndex);
  return (offer.lenders.find((l) => l.utxos.some(used)) ?? offer.lenders[0]!).rewardAddress;
}

/** The most ADA these lenders can put up together: their plain ADA, and what their coins with tokens can spare. */
export function lendable(lenders: readonly AccountLender[]): bigint {
  const plain = lenders.reduce((n, l) => n + l.utxos.reduce((m, u) => m + (u.assets[LOVELACE] ?? 0n), 0n), 0n);
  const last = offers(lenders).at(-1);
  if (!last || last.mixed === 0) return plain;
  let spare = 0n;
  for (const l of last.lenders) {
    if (l.back === null) continue;
    spare += l.mixed.reduce((n, u) => n + (u.assets[LOVELACE] ?? 0n), 0n) - minAdaFor({ address: l.changeAddress, assets: l.back });
  }
  return plain + (spare > 0n ? spare : 0n);
}
