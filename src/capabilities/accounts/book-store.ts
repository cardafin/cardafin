// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The address book in SQL: people on cardafin you keep, names you gave to
// plain addresses, people you asked in by email — and the marks History uses
// to say what each epoch's staking rewards were. Runs on SQLite and Postgres
// (book-store.contract.ts checks both).

import { randomBytes } from "node:crypto";

import type { SqlDatabase, SqlValue } from "../../ports/database.ts";

export type ContactStatus = "saved" | "removed";

export type ContactRecord = {
  ownerId: string;
  /** The other profile's account. */
  contactId: string;
  /** The username they had when they were saved: the name they keep here until the owner gives another. */
  savedAs: string;
  /** The name they showed then, if any: so a later change can be noticed. */
  savedDisplay: string | null;
  /** The owner's own name for them. */
  name: string | null;
  note: string | null;
  status: ContactStatus;
  createdAt: number;
  updatedAt: number;
};

export type LabelRecord = { id: string; ownerId: string; address: string; name: string; note: string | null; createdAt: number; updatedAt: number };

export type InvitationStatus = "pending" | "cancelled" | "joined" | "declined";

export type InvitationRecord = {
  id: string;
  ownerId: string;
  email: string;
  name: string | null;
  /** SHA-256 of the token in the emailed link. The token itself is never stored. */
  tokenHash: string;
  status: InvitationStatus;
  /** Who it turned out to be, once they accepted. */
  joinedId: string | null;
  createdAt: number;
  sentAt: number;
  /** Its sender was trying to pay this address: when it is accepted, they are told the person can be paid now. */
  wantsToPay: boolean;
  /** What they had wanted to send (unit → quantity, as text) and their note: a reminder for the sender. Never shown to the person invited; nothing is held. */
  wantAssets: Record<string, string> | null;
  wantNote: string | null;
};

export type RewardMark = { rewardAddress: string; epoch: number; rewards: bigint; poolId: string | null; seenAt: number };

type ContactRow = { owner_id: string; contact_id: string; saved_as: string; saved_display: string | null; name: string | null; note: string | null; status: string; created_at: number | string; updated_at: number | string };
type LabelRow = { id: string; owner_id: string; address: string; name: string; note: string | null; created_at: number | string; updated_at: number | string };
type InvitationRow = { id: string; owner_id: string; email: string; name: string | null; token_hash: string; status: string; joined_id: string | null; created_at: number | string; sent_at: number | string; wants_to_pay?: number | string | null; want_assets?: string | null; want_note?: string | null };
type MarkRow = { reward_address: string; epoch: number | string; rewards: string; pool_id: string | null; seen_at: number | string };

const toContact = (r: ContactRow): ContactRecord => ({
  ownerId: r.owner_id,
  contactId: r.contact_id,
  savedAs: r.saved_as,
  savedDisplay: r.saved_display,
  name: r.name,
  note: r.note,
  status: r.status === "removed" ? "removed" : "saved",
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
});
const toLabel = (r: LabelRow): LabelRecord => ({ id: r.id, ownerId: r.owner_id, address: r.address, name: r.name, note: r.note, createdAt: Number(r.created_at), updatedAt: Number(r.updated_at) });
const toInvitation = (r: InvitationRow): InvitationRecord => ({
  id: r.id,
  ownerId: r.owner_id,
  email: r.email,
  name: r.name,
  tokenHash: r.token_hash,
  status: r.status as InvitationStatus,
  joinedId: r.joined_id,
  createdAt: Number(r.created_at),
  sentAt: Number(r.sent_at),
  wantsToPay: Number(r.wants_to_pay ?? 0) === 1,
  wantAssets: r.want_assets ? (JSON.parse(r.want_assets) as Record<string, string>) : null,
  wantNote: r.want_note ?? null,
});
const toMark = (r: MarkRow): RewardMark => ({ rewardAddress: r.reward_address, epoch: Number(r.epoch), rewards: BigInt(r.rewards), poolId: r.pool_id, seenAt: Number(r.seen_at) });

/** "$1, $2, $3" starting after `offset` parameters already used. */
const marksFor = (n: number, offset = 0): string => Array.from({ length: n }, (_, i) => `$${offset + i + 1}`).join(", ");

export class SqlBookStore {
  readonly #db: SqlDatabase;

  constructor(db: SqlDatabase) {
    this.#db = db;
  }

  newId(prefix: "lbl" | "inv"): string {
    return `${prefix}_${randomBytes(9).toString("base64url")}`;
  }

  // --- people ---------------------------------------------------------------------------------

  /** Everyone the owner ever kept, removed ones included, oldest first. */
  async contacts(ownerId: string): Promise<ContactRecord[]> {
    return (await this.#db.query<ContactRow>("SELECT * FROM book_contacts WHERE owner_id = $1 ORDER BY created_at, contact_id", [ownerId])).map(toContact);
  }

  async contact(ownerId: string, contactId: string): Promise<ContactRecord | undefined> {
    const [row] = await this.#db.query<ContactRow>("SELECT * FROM book_contacts WHERE owner_id = $1 AND contact_id = $2", [ownerId, contactId]);
    return row ? toContact(row) : undefined;
  }

  /**
   * Keep a person. A row already there is left exactly as it is — a removed
   * person stays removed, a named one keeps their name — unless `revive`
   * says the owner asked for them again: then a removed person is saved
   * afresh, as they are called now and under `name` if one is given.
   */
  async saveContact(c: { ownerId: string; contactId: string; savedAs: string; savedDisplay: string | null; name?: string | null; now: number; revive?: boolean }): Promise<ContactRecord> {
    await this.#db.query(
      `INSERT INTO book_contacts (owner_id, contact_id, saved_as, saved_display, name, note, status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NULL, 'saved', $6, $6)
       ON CONFLICT (owner_id, contact_id) DO NOTHING`,
      [c.ownerId, c.contactId, c.savedAs, c.savedDisplay, c.name ?? null, c.now],
    );
    if (c.revive) {
      await this.#db.query(
        "UPDATE book_contacts SET status = 'saved', saved_as = $3, saved_display = $4, name = $5, updated_at = $6 WHERE owner_id = $1 AND contact_id = $2 AND status = 'removed'",
        [c.ownerId, c.contactId, c.savedAs, c.savedDisplay, c.name ?? null, c.now],
      );
    }
    return (await this.contact(c.ownerId, c.contactId))!;
  }

  /** The owner's own name and note for a person; null clears either. */
  async updateContact(ownerId: string, contactId: string, patch: { name: string | null; note: string | null }, now: number): Promise<ContactRecord | undefined> {
    const [row] = await this.#db.query<ContactRow>(
      "UPDATE book_contacts SET name = $3, note = $4, updated_at = $5 WHERE owner_id = $1 AND contact_id = $2 AND status = 'saved' RETURNING *",
      [ownerId, contactId, patch.name, patch.note, now],
    );
    return row ? toContact(row) : undefined;
  }

  /** Out of the book. The row stays (with the name and note dropped), so payments do not bring them back. */
  async removeContact(ownerId: string, contactId: string, now: number): Promise<boolean> {
    return (
      await this.#db.query("UPDATE book_contacts SET status = 'removed', name = NULL, note = NULL, updated_at = $3 WHERE owner_id = $1 AND contact_id = $2 AND status = 'saved' RETURNING contact_id", [ownerId, contactId, now])
    ).length > 0;
  }

  // --- labels ---------------------------------------------------------------------------------

  async labels(ownerId: string): Promise<LabelRecord[]> {
    return (await this.#db.query<LabelRow>("SELECT * FROM book_labels WHERE owner_id = $1 ORDER BY name, id", [ownerId])).map(toLabel);
  }

  async label(ownerId: string, id: string): Promise<LabelRecord | undefined> {
    const [row] = await this.#db.query<LabelRow>("SELECT * FROM book_labels WHERE owner_id = $1 AND id = $2", [ownerId, id]);
    return row ? toLabel(row) : undefined;
  }

  /** One name per address: labelling an address again renames it. */
  async saveLabel(l: { ownerId: string; address: string; name: string; note: string | null; now: number }): Promise<LabelRecord> {
    const [row] = await this.#db.query<LabelRow>(
      `INSERT INTO book_labels (id, owner_id, address, name, note, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $6)
       ON CONFLICT (owner_id, address) DO UPDATE SET name = excluded.name, note = excluded.note, updated_at = excluded.updated_at
       RETURNING *`,
      [this.newId("lbl"), l.ownerId, l.address, l.name, l.note, l.now],
    );
    return toLabel(row!);
  }

  async updateLabel(ownerId: string, id: string, patch: { name: string; note: string | null }, now: number): Promise<LabelRecord | undefined> {
    const [row] = await this.#db.query<LabelRow>("UPDATE book_labels SET name = $3, note = $4, updated_at = $5 WHERE owner_id = $1 AND id = $2 RETURNING *", [ownerId, id, patch.name, patch.note, now]);
    return row ? toLabel(row) : undefined;
  }

  async removeLabel(ownerId: string, id: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM book_labels WHERE owner_id = $1 AND id = $2 RETURNING id", [ownerId, id])).length > 0;
  }

  // --- invitations ----------------------------------------------------------------------------

  /**
   * The owner's invitations still waiting, oldest first. One the invited
   * person declined looks exactly the same to the owner: they are told nothing.
   */
  async invitations(ownerId: string): Promise<InvitationRecord[]> {
    return (await this.#db.query<InvitationRow>("SELECT * FROM book_invitations WHERE owner_id = $1 AND status IN ('pending', 'declined') ORDER BY created_at, id", [ownerId])).map(toInvitation);
  }

  async invitation(id: string): Promise<InvitationRecord | undefined> {
    const [row] = await this.#db.query<InvitationRow>("SELECT * FROM book_invitations WHERE id = $1", [id]);
    return row ? toInvitation(row) : undefined;
  }

  /** Waiting invitations sent to any of these (lowercase) emails. */
  async invitationsTo(emails: readonly string[]): Promise<InvitationRecord[]> {
    if (emails.length === 0) return [];
    return (
      await this.#db.query<InvitationRow>(`SELECT * FROM book_invitations WHERE status = 'pending' AND email IN (${marksFor(emails.length)}) ORDER BY created_at, id`, [...emails])
    ).map(toInvitation);
  }

  async invitationByToken(tokenHash: string): Promise<InvitationRecord | undefined> {
    const [row] = await this.#db.query<InvitationRow>("SELECT * FROM book_invitations WHERE token_hash = $1", [tokenHash]);
    return row ? toInvitation(row) : undefined;
  }

  async createInvitation(i: { ownerId: string; email: string; name: string | null; tokenHash: string; now: number; wantsToPay?: boolean; want?: { assets: Record<string, string>; note: string | null } }): Promise<InvitationRecord> {
    const [row] = await this.#db.query<InvitationRow>(
      `INSERT INTO book_invitations (id, owner_id, email, name, token_hash, status, joined_id, created_at, sent_at, wants_to_pay, want_assets, want_note)
       VALUES ($1, $2, $3, $4, $5, 'pending', NULL, $6, $6, $7, $8, $9) RETURNING *`,
      [this.newId("inv"), i.ownerId, i.email, i.name, i.tokenHash, i.now, i.wantsToPay ? 1 : 0, i.want ? JSON.stringify(i.want.assets) : null, i.want?.note ?? null],
    );
    return toInvitation(row!);
  }

  /** The sender of a waiting invitation wants to pay the person: remembered until it is accepted. */
  async markWantsToPay(id: string, want?: { assets: Record<string, string>; note: string | null }): Promise<void> {
    await this.#db.query("UPDATE book_invitations SET wants_to_pay = 1 WHERE id = $1", [id]);
    // The latest amount and note they typed replace the ones before.
    if (want) await this.#db.query("UPDATE book_invitations SET want_assets = $2, want_note = $3 WHERE id = $1", [id, JSON.stringify(want.assets), want.note]);
  }

  /** The owner's invitation to this email that was accepted, if one was: how a payer comes to know whose an email is. */
  async joinedInvitation(ownerId: string, email: string): Promise<InvitationRecord | undefined> {
    const [row] = await this.#db.query<InvitationRow>("SELECT * FROM book_invitations WHERE owner_id = $1 AND email = $2 AND status = 'joined' ORDER BY created_at DESC, id LIMIT 1", [ownerId, email]);
    return row ? toInvitation(row) : undefined;
  }

  // --- "no more invitations to this address" ---------------------------------------------------

  /** Only the hash of the address is kept. True the first time. */
  async stopInvitations(emailHash: string, now: number): Promise<boolean> {
    return (await this.#db.query("INSERT INTO book_invite_stops (email_hash, created_at) VALUES ($1, $2) ON CONFLICT (email_hash) DO NOTHING RETURNING email_hash", [emailHash, now])).length > 0;
  }

  async invitationsStopped(emailHash: string): Promise<boolean> {
    return (await this.#db.query("SELECT email_hash FROM book_invite_stops WHERE email_hash = $1", [emailHash])).length > 0;
  }

  async allowInvitations(emailHash: string): Promise<boolean> {
    return (await this.#db.query("DELETE FROM book_invite_stops WHERE email_hash = $1 RETURNING email_hash", [emailHash])).length > 0;
  }

  /** Every waiting invitation to this address is closed, quietly: to its sender it still looks as if it were waiting. */
  async declineAllTo(email: string): Promise<number> {
    return (await this.#db.query("UPDATE book_invitations SET status = 'declined' WHERE email = $1 AND status = 'pending' RETURNING id", [email])).length;
  }

  /** A new link: the old token stops working, and a declined invitation is asked again. */
  async renewInvitation(id: string, tokenHash: string, now: number): Promise<InvitationRecord | undefined> {
    const [row] = await this.#db.query<InvitationRow>("UPDATE book_invitations SET token_hash = $2, sent_at = $3, status = 'pending' WHERE id = $1 AND status IN ('pending', 'declined') RETURNING *", [id, tokenHash, now]);
    return row ? toInvitation(row) : undefined;
  }

  /**
   * Close a waiting invitation. False if it was not waiting any more (so it
   * is accepted once). The owner can cancel one that was declined, too.
   */
  async closeInvitation(id: string, status: Exclude<InvitationStatus, "pending">, joinedId: string | null = null): Promise<boolean> {
    const from = status === "cancelled" ? "status IN ('pending', 'declined')" : "status = 'pending'";
    return (await this.#db.query(`UPDATE book_invitations SET status = $2, joined_id = $3 WHERE id = $1 AND ${from} RETURNING id`, [id, status, joinedId])).length > 0;
  }

  // --- reward marks ---------------------------------------------------------------------------

  /** What an account's rewards stand at in `epoch`. Seen again in the same epoch, the newer figure replaces the older. */
  async markRewards(m: RewardMark): Promise<void> {
    await this.#db.query(
      `INSERT INTO reward_marks (reward_address, epoch, rewards, pool_id, seen_at) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (reward_address, epoch) DO UPDATE SET rewards = excluded.rewards, pool_id = excluded.pool_id`,
      [m.rewardAddress, m.epoch, m.rewards.toString(), m.poolId, m.seenAt],
    );
  }

  /** Every mark of these accounts, oldest epoch first. */
  async rewardMarks(rewardAddresses: readonly string[]): Promise<RewardMark[]> {
    if (rewardAddresses.length === 0) return [];
    const params: SqlValue[] = [...rewardAddresses];
    return (await this.#db.query<MarkRow>(`SELECT * FROM reward_marks WHERE reward_address IN (${marksFor(params.length)}) ORDER BY epoch, reward_address`, params)).map(toMark);
  }
}
