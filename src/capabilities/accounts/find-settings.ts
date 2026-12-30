// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Find me by username", for the modules that show a person to strangers
// (ports/people.ts, FindSettings). The setting is one of the receiving
// settings this module keeps.

import type { SqlDatabase } from "../../ports/database.ts";
import type { FindSettings } from "../../ports/people.ts";
import { SqlPaymentStore } from "./payments-store.ts";

export class AccountsFindSettings implements FindSettings {
  readonly #payments: SqlPaymentStore;

  constructor(db: SqlDatabase) {
    this.#payments = new SqlPaymentStore(db);
  }

  async findableByUsername(accountId: string): Promise<boolean> {
    return (await this.#payments.settings(accountId)).findByUsername;
  }
}
