// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The challenge store on a real Postgres: `npm run test:postgres`.

import { openTestSchema } from "../../adapters/postgres/testing.ts";
import { migrate } from "../../services/migrations.ts";
import { IDENTITY_MIGRATIONS } from "./migrations.ts";
import { challengeStoreContract } from "./store.contract.ts";
import { SqlChallengeStore } from "./store.ts";

challengeStoreContract("challenge store on postgres", async () => {
  const db = await openTestSchema();
  await migrate(db, IDENTITY_MIGRATIONS);
  return { store: new SqlChallengeStore(db), close: () => db.close() };
});
