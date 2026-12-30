// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Who paid, and the note they wrote, are for the person who was paid. Anyone
// may watch any account by pasting its public key; the watcher must not tell
// a watcher what only the recipient should hear. (docs/SECURITY-REVIEW.md, "The payer's note".)

import test from "node:test";
import assert from "node:assert/strict";

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { migrate } from "../../services/migrations.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { AccountsWatch } from "./watch.ts";

test("the payer and their note are told to the profile that was paid, and to nobody who merely watches the account", async () => {
  const db = new SqliteDatabase(":memory:");
  try {
    await migrate(db, ACCOUNTS_MIGRATIONS);
    const hash = "e".repeat(64);
    await db.query(
      `INSERT INTO payments (id, kind, payer_id, recipient_id, recipient_via, recipient_label, to_address, inbox_reward_address, inbox_index, assets, note, status, tx_hash, created_at)
       VALUES ('pay_1', 'payment', 'acct_nadia', 'acct_bob', 'username', '@bob', 'addr_test1v', 'stake_test1uq', 37, '{}', 'for the surprise party', 'paid', $1, $2)`,
      [hash, Date.now()],
    );
    const links = { findByCredential: async () => undefined } as never;
    const watch = new AccountsWatch({ db, links, network: "Preprod", clock: { now: () => Date.now() } });

    assert.deepEqual(await watch.payerOf(hash, [], "acct_bob"), { accountId: "acct_nadia", note: "for the surprise party" }, "Bob was paid: he is told");
    assert.equal(await watch.payerOf(hash, [], "acct_mallory"), null, "Mallory only watches Bob's account: neither the payer nor the note");
    assert.equal(await watch.payerOf(hash, [], ""), null);
    assert.equal(await watch.payerOf("0".repeat(64), [], "acct_bob"), null, "not a payment made here");
  } finally {
    await db.close();
  }
});
