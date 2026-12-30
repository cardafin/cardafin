// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables the contracts module owns: the contracts made on the test
// network's stand-in, who is a party to each, and what each person opened
// last. No foreign key to another module's tables.

import type { Migration } from "../../ports/database.ts";

export const CONTRACTS_MIGRATIONS: readonly Migration[] = [
  {
    id: "contracts/001-held-parties-seen",
    statements: [
      // One contract: its kind, its terms and what it holds (as JSON, in `body`), and whether it is over.
      `CREATE TABLE contracts_held (
         id TEXT PRIMARY KEY,
         kind TEXT NOT NULL,
         status TEXT NOT NULL,
         body TEXT NOT NULL,
         opened_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      // Who is a party: a key that signs, or the stake part of an address that is paid.
      `CREATE TABLE contracts_parties (
         id TEXT NOT NULL,
         who TEXT NOT NULL,
         PRIMARY KEY (id, who)
       )`,
      "CREATE INDEX contracts_parties_by_who ON contracts_parties (who)",
      // What a person opened, newest kept: a kind ("kind:sell") or a contract ("one:<id>").
      `CREATE TABLE contracts_seen (
         account_id TEXT NOT NULL,
         what TEXT NOT NULL,
         at BIGINT NOT NULL,
         PRIMARY KEY (account_id, what)
       )`,
    ],
  },
];
