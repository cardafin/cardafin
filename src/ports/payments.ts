// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A payment cardafin itself saw through: built for a signed-in payer, signed
// by their wallet, submitted here. For a module other than the one that
// keeps payments (accounts): the websites module checks a payment request
// against these facts and never trusts what a browser says was paid.

import type { Assets } from "../core/assets.ts";

export type PaymentFact = {
  id: string;
  payerId: string;
  /** The profile paid; null for a payment to a bare address. */
  recipientId: string | null;
  /** Exactly what was sent, by unit ("lovelace" or policy id + asset name hex). */
  assets: Assets;
  /** True once the signed transaction was submitted. */
  paid: boolean;
  txHash: string | null;
  createdAt: number;
  paidAt: number | null;
};

export interface PaymentLookup {
  /** One payment by its id; undefined if there is none. */
  get(id: string): Promise<PaymentFact | undefined>;
}
