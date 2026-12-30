// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The tables behind the Address book and the staking-rewards rows of History.
// Kept in a file of their own so they can be read (and tested) without the
// wallet tables; capability.ts applies them after ACCOUNTS_MIGRATIONS.
//
//   book_contacts     a person on cardafin, in someone's address book: the
//                     handle they had when saved, and the owner's own name
//                     and note for them. "removed" rows stay, so a person
//                     taken out does not come back with the next payment.
//   book_labels       a name the owner gave to a plain address
//   book_invitations  someone asked in by email, not here yet. Only the hash
//                     of the link's token is kept.
//   reward_marks      what a stake account's rewards stood at in an epoch,
//                     as cardafin saw it: the difference between two marks
//                     is what that epoch paid. Chain facts, not per profile.

import type { Migration } from "../../ports/database.ts";

export const BOOK_MIGRATIONS: readonly Migration[] = [
  {
    id: "accounts/006-address-book",
    statements: [
      `CREATE TABLE book_contacts (
         owner_id TEXT NOT NULL,
         contact_id TEXT NOT NULL,
         saved_as TEXT NOT NULL,
         saved_display TEXT,
         name TEXT,
         note TEXT,
         status TEXT NOT NULL,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL,
         PRIMARY KEY (owner_id, contact_id)
       )`,
      `CREATE TABLE book_labels (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         address TEXT NOT NULL,
         name TEXT NOT NULL,
         note TEXT,
         created_at BIGINT NOT NULL,
         updated_at BIGINT NOT NULL
       )`,
      "CREATE UNIQUE INDEX book_labels_owner_address ON book_labels (owner_id, address)",
      `CREATE TABLE book_invitations (
         id TEXT PRIMARY KEY,
         owner_id TEXT NOT NULL,
         email TEXT NOT NULL,
         name TEXT,
         token_hash TEXT NOT NULL,
         status TEXT NOT NULL,
         joined_id TEXT,
         created_at BIGINT NOT NULL,
         sent_at BIGINT NOT NULL
       )`,
      "CREATE INDEX book_invitations_by_owner ON book_invitations (owner_id)",
      "CREATE INDEX book_invitations_by_email ON book_invitations (email)",
      "CREATE UNIQUE INDEX book_invitations_token ON book_invitations (token_hash)",
    ],
  },
  {
    id: "accounts/007-reward-marks",
    statements: [
      `CREATE TABLE reward_marks (
         reward_address TEXT NOT NULL,
         epoch BIGINT NOT NULL,
         rewards TEXT NOT NULL,
         pool_id TEXT,
         seen_at BIGINT NOT NULL,
         PRIMARY KEY (reward_address, epoch)
       )`,
    ],
  },
  {
    // docs/SECURITY-REVIEW.md, the second pass:
    //   * an invitation remembers that its sender wanted to pay, so they are told when it is accepted;
    //   * an address whose owner said "no more invitations" (only its hash is kept).
    id: "accounts/009-invitation-stops",
    statements: [
      "ALTER TABLE book_invitations ADD COLUMN wants_to_pay BIGINT NOT NULL DEFAULT 0",
      "CREATE TABLE book_invite_stops (email_hash TEXT PRIMARY KEY, created_at BIGINT NOT NULL)",
    ],
  },
  {
    // What the sender of an invitation wanted to pay: the amount and their note, kept with the invitation
    // so that the email they get when it is accepted can say so and open Send filled in. Nothing is held:
    // it is a reminder for the sender, and never shown to the person invited.
    id: "accounts/011-invitation-intent",
    statements: [
      "ALTER TABLE book_invitations ADD COLUMN want_assets TEXT",
      "ALTER TABLE book_invitations ADD COLUMN want_note TEXT",
    ],
  },
];
