// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The table identity owns: the challenges a wallet has been asked to sign
// and has not signed yet. A row lives for minutes. Portable SQL
// (ports/database.ts).

import type { Migration } from "../../ports/database.ts";

export const IDENTITY_MIGRATIONS: readonly Migration[] = [
  {
    id: "identity/001-challenges",
    statements: [
      `CREATE TABLE identity_challenges (
         nonce TEXT PRIMARY KEY,
         domain TEXT NOT NULL,
         network TEXT NOT NULL,
         purpose TEXT NOT NULL,
         issued_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL
       )`,
      "CREATE INDEX identity_challenges_by_expiry ON identity_challenges (expires_at)",
    ],
  },
];
