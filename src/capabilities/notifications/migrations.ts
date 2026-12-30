// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables notifications owns.
//
//   notify_settings  how one profile wants to hear about payments
//   notify_events    one row per payment received: (profile, transaction) is
//                    the key, which is what makes "exactly once" a fact of
//                    the database rather than a hope of the worker
//   notify_cursors   what the watcher already knew of an account when it
//                    last looked, so a restart neither misses a payment nor
//                    reports an old one
//
// `owner_id` is the profile's account (sessions owns that table; no foreign
// key across modules). Amounts are JSON text ({ "<unit>": "<quantity>" }):
// a lovelace total can pass 2^53, and BIGINT comes back as a number.

import type { Migration } from "../../ports/database.ts";

export const NOTIFICATIONS_MIGRATIONS: readonly Migration[] = [
  {
    id: "notifications/001-settings-events-cursors",
    statements: [
      `CREATE TABLE notify_settings (
         owner_id TEXT PRIMARY KEY,
         email_on BIGINT NOT NULL,
         min_lovelace TEXT NOT NULL,
         wallets TEXT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      `CREATE TABLE notify_events (
         owner_id TEXT NOT NULL,
         tx_hash TEXT NOT NULL,
         reward_address TEXT NOT NULL,
         account_index BIGINT,
         wallet_id TEXT NOT NULL,
         wallet_name TEXT NOT NULL,
         assets TEXT NOT NULL,
         outputs TEXT NOT NULL,
         from_account_id TEXT,
         from_username TEXT,
         from_address TEXT,
         note TEXT,
         block BIGINT,
         at BIGINT NOT NULL,
         seen_at BIGINT NOT NULL,
         status TEXT NOT NULL,
         confirmed_at BIGINT,
         quiet BIGINT NOT NULL,
         emailed_at BIGINT,
         PRIMARY KEY (owner_id, tx_hash)
       )`,
      "CREATE INDEX notify_events_by_owner ON notify_events (owner_id, seen_at)",
      "CREATE INDEX notify_events_by_status ON notify_events (status)",
      `CREATE TABLE notify_cursors (
         owner_id TEXT NOT NULL,
         reward_address TEXT NOT NULL,
         known TEXT NOT NULL,
         started_at BIGINT NOT NULL,
         looked_at BIGINT NOT NULL,
         PRIMARY KEY (owner_id, reward_address)
       )`,
    ],
  },
];
