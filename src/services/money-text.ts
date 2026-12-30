// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How an amount is written, in one place: "₳12.00", "250 STALL",
// "1 Stall Poster No 7". Every line a person reads about a payment — in the
// app, in an email, in either notifications answer — comes through here, so
// the same payment never reads two ways.
//
// A token cannot travel alone: the network wants some ADA in the same
// output. That ADA was not "sent" by anyone, so a line about a token payment
// leaves it out (`sentOf`), and the receipt says it apart: "plus ₳1.07 that
// travels with the token" (`carriedText`).

import type { Assets } from "../core/assets.ts";
import { LOVELACE, nativeAssetsOf } from "../core/assets.ts";
import { minAdaFor } from "../core/tx-build.ts";
import type { AssetInfo } from "../ports/asset-info.ts";
import { headerText } from "./mail-headers.ts";

/** 42440000n → "₳42.44"; never fewer than two decimals, never more than six, no float arithmetic. */
export function adaText(lovelace: bigint): string {
  const negative = lovelace < 0n;
  const abs = negative ? -lovelace : lovelace;
  const whole = (abs / 1_000_000n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let fraction = (abs % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  if (fraction.length < 2) fraction = fraction.padEnd(2, "0");
  return `${negative ? "-" : ""}₳${whole}.${fraction}`;
}

/** A token quantity with its decimals: (12345n, 2) → "123.45". */
export function quantityText(quantity: bigint, decimals: number): string {
  const text = quantity.toString();
  if (decimals <= 0) return text.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const padded = text.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

/**
 * "₳42.44", "₳1.20 + 250 STAR", "1 Deed No 7": ADA and tokens side by side, as the pages write them.
 * A one-of-a-kind token is counted like any other ("1 Deed No 7"): it reads as a thing that was sent.
 */
export function amountText(assets: Assets, info: ReadonlyMap<string, Pick<AssetInfo, "name" | "ticker" | "decimals" | "kind">>): string {
  const parts: string[] = [];
  const lovelace = assets[LOVELACE] ?? 0n;
  if (lovelace > 0n) parts.push(adaText(lovelace));
  for (const [unit, q] of Object.entries(assets)) {
    if (unit === LOVELACE || q <= 0n) continue;
    const a = info.get(unit);
    // A token's name and ticker are whatever its maker wrote on the chain: one short line, nothing else.
    if (a?.kind === "nft") parts.push(`${quantityText(q, 0)} ${headerText(a.name, 40)}`);
    else parts.push(`${quantityText(q, a?.decimals ?? 0)} ${headerText(a?.ticker ?? a?.name ?? `${unit.slice(0, 8)}…`, 40)}`);
  }
  return parts.join(" + ") || "a payment";
}

/**
 * What a payment's outputs sent, and the ADA that only travelled with a token.
 * An output that holds a token and no more ADA than the network makes it hold
 * sent the token; its ADA is `carried`. Anything else is counted whole.
 */
export function sentOf(outputs: readonly { readonly address: string; readonly assets: Assets }[]): { sent: Assets; carried: bigint } {
  const sent: Assets = {};
  let carried = 0n;
  for (const o of outputs) {
    const tokens = nativeAssetsOf(o.assets);
    const lovelace = o.assets[LOVELACE] ?? 0n;
    let least: bigint | null = null;
    if (Object.keys(tokens).length > 0) {
      try {
        // (A shade over the least still only travels: builders round up, and nobody "sends" a twentieth of the minimum.)
        least = (minAdaFor({ address: o.address, assets: o.assets }) * 21n) / 20n;
      } catch {
        least = null;
      }
    }
    const travels = least !== null && lovelace <= least;
    for (const [unit, q] of Object.entries(o.assets)) {
      if (q <= 0n) continue;
      if (unit === LOVELACE && travels) carried += q;
      else sent[unit] = (sent[unit] ?? 0n) + q;
    }
  }
  return { sent, carried };
}

/** "plus ₳1.07 that travels with the token": said in a receipt, never in the line that says what was sent. */
export function carriedText(carried: bigint): string | null {
  return carried > 0n ? `plus ${adaText(carried)} that travels with the token` : null;
}
