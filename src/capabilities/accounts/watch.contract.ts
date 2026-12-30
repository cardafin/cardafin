// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payment watcher's view of the accounts tables, as a contract: joins and
// aggregates rather than a store's single-table statements, so the places
// where SQLite and Postgres differ (BIGINT as text, MAX over nothing, NULLs)
// are read on both. SQLite: watch-view.test.ts. Postgres:
// src/adapters/postgres/migrations.pg-test.ts.

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { CAPABILITIES } from "../registry.ts";
import { AccountsWatch } from "./watch.ts";

const ALL = CAPABILITIES.flatMap((c) => c.migrations ?? []);

export function accountsWatchContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (db: SqlDatabase, watch: AccountsWatch, now: number) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, ALL);
        const now = Date.parse("2026-12-24T12:00:00Z");
        const links = { findByCredential: async () => undefined } as never;
        await fn(db, new AccountsWatch({ db, links, network: "Preprod", clock: { now: () => now } }), now);
      } finally {
        await db.close();
      }
    });

  const account = (db: SqlDatabase, owner: string, group: string, reward: string, createdAt: number) =>
    db.query(
      `INSERT INTO stake_accounts (owner_id, reward_address, group_id, account_index, account_key, track_external, track_internal, track_enterprise, track_enterprise_internal, status, source, grouped_by, created_at, updated_at)
       VALUES ($1, $2, $3, NULL, NULL, 20, 20, 20, 20, 'active', 'link', 'wallet', $4, $4)`,
      [owner, reward, group, createdAt],
    );

  it("an account is watched with its wallet's name and the moment it came onto the profile (`since`)", async (db, watch, now) => {
    await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_1', 'acct_bob', 'web wallet 2', 1)");
    // A real moment, past 2^31 ms: Postgres hands a BIGINT back as text unless the adapter says otherwise.
    const joined = now - 3 * 24 * 60 * 60 * 1000;
    await account(db, "acct_bob", "wal_1", "stake_test1uq", joined);
    const watched = await watch.watchedAccounts();
    assert.deepEqual(watched, [
      { ownerId: "acct_bob", rewardAddress: "stake_test1uq", accountIndex: null, walletId: "wal_1", walletName: "web wallet 2", enterprise: [], expecting: [], since: joined },
    ]);
    assert.equal(typeof watched[0]!.since, "number", "`since` is a number on every database, never text");
  });

  it("`since` is each account's own, in owner then address order", async (db, watch) => {
    await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_1', 'acct_bob', 'one', 1)");
    await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_2', 'acct_ann', 'two', 2)");
    await account(db, "acct_bob", "wal_1", "stake_test1ub", 1_766_000_000_000);
    await account(db, "acct_bob", "wal_1", "stake_test1ua", 1_766_000_500_000);
    await account(db, "acct_ann", "wal_2", "stake_test1uc", 1_766_000_900_000);
    assert.deepEqual(
      (await watch.watchedAccounts()).map((a) => [a.ownerId, a.rewardAddress, a.since]),
      [
        ["acct_ann", "stake_test1uc", 1_766_000_900_000],
        ["acct_bob", "stake_test1ua", 1_766_000_500_000],
        ["acct_bob", "stake_test1ub", 1_766_000_000_000],
      ],
    );
  });

  it("who paid, and their note, are told to the person paid and to nobody else watching", async (db, watch, now) => {
    await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_1', 'acct_bob', 'web wallet 2', 1)");
    await account(db, "acct_bob", "wal_1", "stake_test1uq", 1);
    await db.query(
      `INSERT INTO payments (id, kind, payer_id, recipient_id, recipient_via, recipient_label, to_address, inbox_reward_address, inbox_index, assets, note, status, tx_hash, created_at)
       VALUES ('pay_1', 'payment', 'acct_nadia', 'acct_bob', 'username', '@bob', 'addr_test1v', 'stake_test1uq', 37, '{}', 'for lunch', 'paid', $1, $2)`,
      ["e".repeat(64), now],
    );
    assert.deepEqual(await watch.payerOf("e".repeat(64), []), { accountId: "acct_nadia", note: "for lunch" });
    assert.deepEqual(await watch.payerOf("e".repeat(64), [], "acct_bob"), { accountId: "acct_nadia", note: "for lunch" });
    assert.equal(await watch.payerOf("e".repeat(64), [], "acct_watcher"), null, "someone only watching the account is not told");
    assert.equal(await watch.payerOf("0".repeat(64), []), null);
  });

  it("a payment to an address somebody made for one payer: the payer and the note are told to whoever made that address, and to no watcher; a removed wallet is not watched", async (db, watch, now) => {
    await db.query("INSERT INTO wallet_groups (id, owner_id, name, created_at) VALUES ('wal_1', 'acct_maya', 'Grace', 1)");
    await account(db, "acct_maya", "wal_1", "stake_test1uq", 1);
    await db.query(
      `INSERT INTO payments (id, kind, payer_id, recipient_id, recipient_via, recipient_label, to_address, assets, note, status, created_at)
       VALUES ('pay_label', 'receive', 'acct_maya', 'acct_maya', 'self', 'shared by you', 'addr_test1label', '{}', 'Sam: bike repair', 'shared', $1)`,
      [now],
    );
    await db.query(
      `INSERT INTO payments (id, kind, payer_id, recipient_id, recipient_via, recipient_label, to_address, assets, note, status, tx_hash, created_at)
       VALUES ('pay_2', 'payment', 'acct_sam', NULL, 'address', 'addr_test1label', 'addr_test1label', '{}', 'Bike repair', 'paid', $1, $2)`,
      ["f".repeat(64), now],
    );
    assert.deepEqual(await watch.payerOf("f".repeat(64), [], "acct_maya"), { accountId: "acct_sam", note: "Bike repair" });
    assert.equal(await watch.payerOf("f".repeat(64), [], "acct_watcher"), null, "watching her account is not being paid");
    assert.equal((await watch.watchedAccounts()).length, 1);
    await db.query("UPDATE wallet_groups SET removed_at = 5 WHERE id = 'wal_1'");
    assert.deepEqual(await watch.watchedAccounts(), [], "a wallet taken off a profile is no longer watched");
  });
}
