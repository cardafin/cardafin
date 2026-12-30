// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables the websites module owns. Account ids come from sessions; no
// foreign key crosses a module. Lists (return addresses, scopes) are kept as
// JSON text; times are epoch milliseconds. Runs on SQLite and Postgres.
//
// What is a secret here, and how it is kept:
//   * a website's secret (cfk_…), an API key (cfa_…), a sign-in code and an
//     access token are stored only as SHA-256 hashes: a copy of the database
//     holds none of them;
//   * the ID-token signing key (private_jwk) and a callback's signing secret
//     (webhook_secret) must be usable by the server, so they cannot be
//     hashed: they are sealed (AES-256-GCM, ports/secrets.ts) with the
//     operator's CARDAFIN_SECRET_KEY before they are written, each bound to
//     its own row. The columns hold "sealed:v1:<key id>:…" text. A copy of
//     this database without that key can sign nothing. (Rows written before
//     sealing existed are sealed at the next start: store.ts, sealStoredSecrets.)

import type { Migration } from "../../ports/database.ts";

export const APPS_MIGRATIONS: readonly Migration[] = [
  {
    id: "apps/001-websites",
    statements: [
      `CREATE TABLE apps_signing_keys (
         kid TEXT PRIMARY KEY,
         public_jwk TEXT NOT NULL,
         private_jwk TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         retired_at BIGINT
       )`,
      `CREATE TABLE apps_clients (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         domain TEXT NOT NULL,
         secret_hash TEXT NOT NULL,
         secret_hint TEXT NOT NULL,
         redirect_uris TEXT NOT NULL,
         webhook_url TEXT,
         webhook_secret TEXT,
         created_at BIGINT NOT NULL,
         first_signin_at BIGINT
       )`,
      `CREATE UNIQUE INDEX apps_clients_owner_domain ON apps_clients (owner_id, domain)`,
      `CREATE TABLE apps_codes (
         code_hash TEXT PRIMARY KEY,
         client_id TEXT NOT NULL,
         account_id TEXT NOT NULL,
         redirect_uri TEXT NOT NULL,
         scope TEXT NOT NULL,
         code_challenge TEXT NOT NULL,
         nonce TEXT,
         wallet TEXT,
         wallet_proven_at BIGINT,
         auth_time BIGINT NOT NULL,
         expires_at BIGINT NOT NULL,
         used_at BIGINT
       )`,
      `CREATE TABLE apps_grants (
         client_id TEXT NOT NULL,
         account_id TEXT NOT NULL,
         scope TEXT NOT NULL,
         wallet TEXT,
         created_at BIGINT NOT NULL,
         last_used_at BIGINT NOT NULL,
         PRIMARY KEY (client_id, account_id)
       )`,
      `CREATE INDEX apps_grants_account ON apps_grants (account_id)`,
      `CREATE TABLE apps_tokens (
         token_hash TEXT PRIMARY KEY,
         client_id TEXT NOT NULL,
         account_id TEXT NOT NULL,
         code_hash TEXT NOT NULL,
         scope TEXT NOT NULL,
         wallet TEXT,
         expires_at BIGINT NOT NULL
       )`,
      `CREATE INDEX apps_tokens_grant ON apps_tokens (client_id, account_id)`,
      `CREATE TABLE apps_api_keys (
         id TEXT PRIMARY KEY,
         client_id TEXT NOT NULL,
         name TEXT NOT NULL,
         key_hash TEXT NOT NULL UNIQUE,
         key_hint TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         last_used_at BIGINT,
         revoked_at BIGINT
       )`,
      `CREATE INDEX apps_api_keys_client ON apps_api_keys (client_id)`,
      `CREATE TABLE apps_pay_requests (
         id TEXT PRIMARY KEY,
         client_id TEXT,
         via TEXT NOT NULL,
         origin TEXT,
         to_account_id TEXT NOT NULL,
         to_username TEXT NOT NULL,
         unit TEXT NOT NULL,
         quantity TEXT NOT NULL,
         note TEXT,
         reference TEXT,
         status TEXT NOT NULL,
         payment_id TEXT UNIQUE,
         payer_id TEXT,
         tx_hash TEXT,
         created_at BIGINT NOT NULL,
         expires_at BIGINT NOT NULL,
         paid_at BIGINT,
         confirmed_at BIGINT
       )`,
      `CREATE INDEX apps_pay_requests_client ON apps_pay_requests (client_id, created_at)`,
      `CREATE TABLE apps_deliveries (
         id TEXT PRIMARY KEY,
         client_id TEXT NOT NULL,
         event TEXT NOT NULL,
         url TEXT NOT NULL,
         payload TEXT NOT NULL,
         status TEXT NOT NULL,
         attempts BIGINT NOT NULL,
         next_attempt_at BIGINT,
         response_status BIGINT,
         error TEXT,
         created_at BIGINT NOT NULL,
         finished_at BIGINT
       )`,
      `CREATE INDEX apps_deliveries_client ON apps_deliveries (client_id, created_at)`,
      `CREATE INDEX apps_deliveries_due ON apps_deliveries (status, next_attempt_at)`,
    ],
  },
];
