// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The whole schema, as `npm run serve` builds it, on a real Postgres: every
// registered capability's migrations, in registry order — the same list the
// SQLite database gets (src/http/schema.test.ts runs it there). And the
// payment watcher's reads across the accounts tables, which are joins and
// aggregates rather than a store's single-table statements.
// `npm run test:postgres`.

import test from "node:test";
import assert from "node:assert/strict";

import { accountsWatchContract } from "../../capabilities/accounts/watch.contract.ts";
import { CAPABILITIES } from "../../capabilities/registry.ts";
import { migrate } from "../../services/migrations.ts";
import { openTestSchema } from "./testing.ts";

const ALL = CAPABILITIES.flatMap((c) => c.migrations ?? []);

test("every capability's migrations apply on postgres, once", async () => {
  const db = await openTestSchema();
  try {
    const applied = await migrate(db, ALL);
    assert.deepEqual(applied, ALL.map((m) => m.id));
    assert.deepEqual(await migrate(db, ALL), [], "a second start applies nothing");
    const tables = (await db.query<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema()")).map((r) => r.table_name);
    for (const table of ["schema_migrations", "wallet_groups", "stake_accounts", "payments", "notify_settings", "notify_events", "notify_cursors"]) {
      assert.ok(tables.includes(table), `${table} is missing`);
    }
  } finally {
    await db.close();
  }
});

// The payment watcher's view (joins and aggregates across the accounts tables, `since` included): the same
// contract SQLite runs in src/capabilities/accounts/watch-view.test.ts.
accountsWatchContract("the payment watcher's view on postgres", openTestSchema);
