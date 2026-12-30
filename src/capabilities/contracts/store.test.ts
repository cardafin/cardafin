// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { migrate } from "../../services/migrations.ts";
import { CONTRACTS_MIGRATIONS } from "./migrations.ts";
import { contractStoreContract } from "./store.contract.ts";
import { MemoryContractStore, SqlContractStore } from "./store.ts";

contractStoreContract("contract store in memory", async () => new MemoryContractStore());

contractStoreContract("contract store on sqlite", async () => {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, CONTRACTS_MIGRATIONS);
  return new SqlContractStore(db);
});
