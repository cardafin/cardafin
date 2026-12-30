// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The whole schema, as `npm run serve` builds it, on SQLite: every
// registered capability's migrations, in registry order. The same list runs
// on a real Postgres in src/adapters/postgres/migrations.pg-test.ts — one
// set of migrations, two databases.

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import { migrate } from "../services/migrations.ts";

const ALL = CAPABILITIES.flatMap((c) => c.migrations ?? []);

test("every capability's migrations apply on sqlite, once, and every id says whose it is", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    assert.deepEqual(await migrate(db, ALL), ALL.map((m) => m.id));
    assert.deepEqual(await migrate(db, ALL), [], "a second start applies nothing");
    for (const capability of CAPABILITIES) {
      for (const m of capability.migrations ?? []) assert.ok(m.id.startsWith(`${capability.name}/`), `${m.id} belongs to ${capability.name}`);
    }
  } finally {
    await db.close();
  }
});

test("the migrations are written in the SQL both databases speak", () => {
  // What SQLite accepts and Postgres does not (or the reverse) — caught here, without a Postgres.
  const suspect = [/\bAUTOINCREMENT\b/i, /\bSERIAL\b/i, /\bJSONB?\b/i, /\bBOOLEAN\b/i, /\bDATETIME\b/i, /\bTIMESTAMP\b/i, /\bINTEGER PRIMARY KEY\b/i, /\bIF NOT EXISTS\b.*\bCOLUMN\b/i, /`/];
  const found: string[] = [];
  for (const m of ALL) for (const statement of m.statements) for (const re of suspect) if (re.test(statement)) found.push(`${m.id}: ${re}`);
  assert.deepEqual(found, []);
});
