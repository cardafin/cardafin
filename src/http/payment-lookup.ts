// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The `PaymentLookup` port, answered from the accounts module's payments
// table. It lives here, at the composition root, because it is the one place
// allowed to know which module keeps payments; the websites module only
// ever sees the port.

import { SqlPaymentStore } from "../capabilities/accounts/payments-store.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { PaymentFact, PaymentLookup } from "../ports/payments.ts";

export class SqlPaymentLookup implements PaymentLookup {
  readonly #store: SqlPaymentStore;

  constructor(db: SqlDatabase) {
    this.#store = new SqlPaymentStore(db);
  }

  async get(id: string): Promise<PaymentFact | undefined> {
    const p = await this.#store.get(id);
    if (!p || p.kind !== "payment") return undefined;
    return {
      id: p.id,
      payerId: p.payerId,
      recipientId: p.recipientId,
      assets: p.assets,
      paid: p.status === "paid",
      txHash: p.txHash,
      createdAt: p.createdAt,
      paidAt: p.paidAt,
    };
  }
}
