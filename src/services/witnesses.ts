// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Checking the signatures a browser hands back before they are put on a
// transaction and sent.
//
// It lives here and not in src/core because core is also what the Web Wallet
// runs in a browser (extension/vendor/core is src/core, stripped of its
// types), and verifying takes node:crypto.

import { hexToBytes } from "../core/assets.ts";
import { verifyEd25519 } from "../core/ed25519.ts";
import type { VkeyWitness } from "../core/tx.ts";
import { txHash } from "../core/tx.ts";

/**
 * How many of `witnesses` are not a signature, by their own key, of this
 * body's hash. A witness set is taken from the person's browser; before it
 * is put on a transaction and sent, each signature is checked against the
 * body the server itself built — a signature over some other transaction,
 * or a made-up one, is found here and not by the network.
 */
export function badSignaturesOf(bodyBytes: Uint8Array, witnesses: readonly VkeyWitness[]): number {
  const hash = hexToBytes(txHash(bodyBytes));
  let bad = 0;
  for (const w of witnesses) {
    let good = false;
    try {
      good = verifyEd25519(hexToBytes(w.vkey), hash, hexToBytes(w.signature));
    } catch {
      good = false;
    }
    if (!good) bad += 1;
  }
  return bad;
}
