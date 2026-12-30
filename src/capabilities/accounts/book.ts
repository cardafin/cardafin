// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The address book.
//
//   * People on cardafin: anyone you paid or who paid you through cardafin
//     is kept for you, and you can add someone by username. Each keeps the
//     handle they had when they were saved ("@nadia") until you give them a
//     name of your own; if they change what they call themselves, the book
//     says so and changes nothing.
//   * Labels: names you gave to plain addresses.
//   * Invitations: ask someone in by email. Nothing about the email is told
//     to the person inviting — not whether it is a member, not a username —
//     until the person invited accepts, by the emailed link or from their
//     own address book. Only the hash of the link's token is stored; "New
//     link" makes the old one stop working.
//   * An invitation is an email cardafin sends to an address a stranger
//     typed, so it is rationed and it says nothing its sender wrote: a fixed
//     subject, the sender's @username and no free text; so many a day per
//     sender, per sender and address, and per address from everybody; never
//     to an address whose owner said stop (the link in every invitation), nor
//     from someone the address's owner has blocked. Whether an email actually
//     left is never told to the sender: the answer is the same either way,
//     and it does not wait for the mail server.
//
// Removing a person keeps a "removed" row, so the next payment between you
// does not quietly put them back.

import { createHash, randomBytes } from "node:crypto";

import { validateAddress } from "../../core/address.ts";
import { fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { RateLimiter } from "../../ports/limits.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";
import type { AccountLinkStore, Session } from "../../ports/sessions.ts";
import type { ContactRecord, InvitationRecord, LabelRecord, SqlBookStore } from "./book-store.ts";
import type { SqlPaymentStore } from "./payments-store.ts";
import type { AssetInfoReader } from "../../ports/asset-info.ts";
import { amountText } from "../../services/money-text.ts";
import { visibleTo } from "./visibility.ts";

export const BOOK_NAME_MAX = 50;
export const BOOK_NOTE_MAX = 280;
/** Invitations one profile may have waiting at once. */
export const MAX_PENDING_INVITATIONS = 20;
/** A new link for the same invitation, at most this often. */
export const RENEW_EVERY_MS = 60_000;
/** Invitation emails one profile may cause in a day, to anyone. */
export const INVITES_PER_SENDER_PER_DAY = 20;
/** …and to one address: the invitation, and one new link. Cancelling and inviting again does not buy more. */
export const INVITES_PER_PAIR_PER_DAY = 2;
/** Invitation emails one address gets in a day, from everybody together. Past it, nothing is sent and nobody is told. */
export const INVITES_PER_ADDRESS_PER_DAY = 3;
const DAY = 24 * 60 * 60 * 1000;

/** What every invitation email is called: nothing its sender chose is in a subject line. */
export const INVITATION_SUBJECT = "You are invited to cardafin";

export type BookDeps = {
  store: SqlBookStore;
  payments: SqlPaymentStore;
  links: AccountLinkStore;
  people?: PeopleDirectory;
  mailer?: Mailer;
  /** Where invitation emails are counted. The servers pass the database's; without one the count is this process's own. */
  limits?: RateLimiter;
  clock: Clock;
  network: Network;
  /** Where this site is, for the link in an invitation: "https://cardafin.com". Without it the email carries no link. */
  siteUrl?: string;
  /** What tokens are called, for the amount in the email a payer gets when their invitation is accepted. */
  assets?: AssetInfoReader;
};

export type PersonView = {
  /** Their username now: what Pay and their profile page use. */
  username: string;
  displayName: string | null;
  /** Your own name for them, if you gave one. */
  name: string | null;
  note: string | null;
  /** The username they were saved under. */
  savedAs: string;
  /** What the book calls them: your name, else "@" and the saved username. */
  shown: string;
  /** What they call themselves now, when that changed since they were saved and you have not named them. */
  nowCalled: string | null;
  addedAt: number;
  /** The last payment between you, if any. */
  lastAt: number | null;
};

export type InvitationView = { id: string; email: string; name: string | null; shown: string; invitedAt: number; sentAt: number };
/** Someone who invited you: shown in your own address book until you answer. */
export type AskedView = { id: string; from: string; fromName: string | null; invitedAt: number };
export type LabelView = { id: string; address: string; name: string; note: string | null; createdAt: number };

export type BookView = { people: PersonView[]; invited: InvitationView[]; asked: AskedView[]; labels: LabelView[] };

/** The names History and receipts use in place of handles and addresses. */
export type BookNames = { people: Map<string, string>; labels: Map<string, { id: string; name: string }> };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const tokenHash = (token: string): string => createHash("sha256").update(token).digest("hex");
/** What is kept of an address that wants no invitations, and what its limits are counted under: never the address. */
export const stopHash = (email: string): string => createHash("sha256").update(`invite-stop:${email.trim().toLowerCase()}`).digest("hex");

/** Ordinary text, single spaces, at most `max`; "" and null both mean nothing. A Result so a bad name is told, not trimmed. */
export function cleanText(input: unknown, max: number, field: string): Result<string | null> {
  if (input === undefined || input === null) return ok(null);
  if (typeof input !== "string") return fail("INVALID_REQUEST", `${field} must be text`, { field });
  const text = input.trim().replace(/\s+/g, " ");
  if (/[\u0000-\u001f\u007f]/.test(text)) return fail("INVALID_REQUEST", `${field} must be ordinary text`, { field });
  if (text.length > max) return fail("INVALID_REQUEST", `${field} can be at most ${max} characters`, { field });
  return ok(text === "" ? null : text);
}

/** What the book calls a person, and whether they have since changed what they call themselves. */
export function namingOf(c: Pick<ContactRecord, "savedAs" | "savedDisplay" | "name">, now: Pick<Person, "username" | "displayName">): { shown: string; nowCalled: string | null } {
  const shown = c.name ?? `@${c.savedAs}`;
  const changed = now.username !== c.savedAs || (now.displayName ?? null) !== (c.savedDisplay ?? null);
  return { shown, nowCalled: c.name === null && changed ? (now.displayName ?? `@${now.username}`) : null };
}

const labelView = (l: LabelRecord): LabelView => ({ id: l.id, address: l.address, name: l.name, note: l.note, createdAt: l.createdAt });
const invitationView = (i: InvitationRecord): InvitationView => ({ id: i.id, email: i.email, name: i.name, shown: i.name ?? i.email, invitedAt: i.createdAt, sentAt: i.sentAt });

export class BookService {
  readonly #d: BookDeps;
  readonly #limits: RateLimiter;

  constructor(deps: BookDeps) {
    this.#d = deps;
    this.#limits = deps.limits ?? new MemoryRateLimiter();
  }

  #now(): number {
    return this.#d.clock.now();
  }

  async #person(accountId: string): Promise<Person | undefined> {
    return this.#d.people ? this.#d.people.get(accountId) : undefined;
  }

  async #emails(accountId: string): Promise<string[]> {
    const account = await this.#d.links.get(accountId);
    return (account?.credentials ?? []).flatMap((c) => (c.ref.kind === "email" ? [c.ref.email.toLowerCase()] : []));
  }

  /** Paid payments between the owner and other profiles: who, and when last. */
  async #paidWith(ownerId: string): Promise<Map<string, { first: number; last: number }>> {
    const out = new Map<string, { first: number; last: number }>();
    for (const p of await this.#d.payments.forOwner(ownerId, 2000)) {
      if (p.kind !== "payment" || p.status !== "paid" || p.recipientId === null) continue;
      const other = p.payerId === ownerId ? p.recipientId : p.payerId;
      if (other === ownerId) continue;
      const at = p.paidAt ?? p.createdAt;
      const seen = out.get(other);
      out.set(other, { first: Math.min(seen?.first ?? at, at), last: Math.max(seen?.last ?? at, at) });
    }
    return out;
  }

  /** Everyone paid or paying through cardafin is kept — once: a row already there (removed or not) is left alone. */
  async #keepPaid(ownerId: string, paid: Map<string, { first: number; last: number }>, known: ContactRecord[]): Promise<ContactRecord[]> {
    const have = new Set(known.map((c) => c.contactId));
    let added = false;
    for (const [other, when] of paid) {
      if (have.has(other)) continue;
      const person = await this.#person(other);
      if (!person) continue;
      await this.#d.store.saveContact({ ownerId, contactId: other, savedAs: person.username, savedDisplay: person.displayName, now: when.first });
      added = true;
    }
    return added ? this.#d.store.contacts(ownerId) : known;
  }

  /** The owner's rows, after keeping everyone they have paid or been paid by. */
  async #contacts(ownerId: string): Promise<{ contacts: ContactRecord[]; paid: Map<string, { first: number; last: number }> }> {
    const paid = await this.#paidWith(ownerId);
    return { contacts: await this.#keepPaid(ownerId, paid, await this.#d.store.contacts(ownerId)), paid };
  }

  async view(session: Session): Promise<BookView> {
    const me = session.accountId;
    const { contacts, paid } = await this.#contacts(me);
    const people: PersonView[] = [];
    for (const c of contacts) {
      if (c.status !== "saved") continue;
      const person = await this.#person(c.contactId);
      // Someone who gave up their username cannot be named or paid: not shown until they have one again.
      if (!person) continue;
      // Somebody you blocked is under Blocked, not among your People.
      if (await this.#d.payments.isBlocked(me, c.contactId)) continue;
      people.push({
        username: person.username,
        displayName: person.displayName,
        name: c.name,
        note: c.note,
        savedAs: c.savedAs,
        ...namingOf(c, person),
        addedAt: c.createdAt,
        lastAt: paid.get(c.contactId)?.last ?? null,
      });
    }
    people.sort((a, b) => (b.lastAt ?? b.addedAt) - (a.lastAt ?? a.addedAt) || a.shown.localeCompare(b.shown));

    const asked: AskedView[] = [];
    for (const i of await this.#d.store.invitationsTo(await this.#emails(me))) {
      if (i.ownerId === me) continue;
      // Not from someone I blocked, and none at all to an address of mine that said stop.
      if ((await this.#d.payments.isBlocked(me, i.ownerId)) || (await this.#d.store.invitationsStopped(stopHash(i.email)))) continue;
      const from = await this.#person(i.ownerId);
      if (from) asked.push({ id: i.id, from: `@${from.username}`, fromName: from.displayName, invitedAt: i.createdAt });
    }
    return {
      people,
      invited: (await this.#d.store.invitations(me)).map(invitationView),
      asked,
      labels: (await this.#d.store.labels(me)).map(labelView),
    };
  }

  /** The owner's names for people (by account) and addresses, for History and receipts. */
  async names(ownerId: string): Promise<BookNames> {
    const people = new Map<string, string>();
    for (const c of await this.#d.store.contacts(ownerId)) {
      if (c.status === "saved" && c.name !== null) people.set(c.contactId, c.name);
    }
    return { people, labels: new Map((await this.#d.store.labels(ownerId)).map((l) => [l.address, { id: l.id, name: l.name }])) };
  }

  // --- people ---------------------------------------------------------------------------------

  async #byUsername(session: Session, username: unknown): Promise<Result<Person>> {
    if (typeof username !== "string" || !/^@?[A-Za-z0-9_]{1,30}$/.test(username.trim())) return fail("INVALID_REQUEST", "username is a cardafin username", { field: "username" });
    const name = username.trim().replace(/^@/, "").toLowerCase();
    const person = this.#d.people ? await this.#d.people.byUsername(name) : undefined;
    // Somebody who turned "find me by username" off is, to a stranger, a name nobody has: adding them tells nothing.
    // (Someone already in your book stays yours to rename or remove.)
    const seen = person
      ? (await visibleTo({ payments: this.#d.payments, book: this.#d.store }, session.accountId, person.accountId)) || (await this.#d.store.contact(session.accountId, person.accountId))?.status === "saved"
      : false;
    if (!person || !seen) return fail("INVALID_REQUEST", `no one is @${name}`, { field: "username", reason: "not-found" });
    if (person.accountId === session.accountId) return fail("INVALID_REQUEST", "that is you", { field: "username", reason: "self" });
    return ok(person);
  }

  /** Keep someone by username. Their handle and public name are public already; nothing else is learned. */
  async add(session: Session, username: unknown): Promise<Result<{ username: string }>> {
    const person = await this.#byUsername(session, username);
    if (!person.ok) return person;
    await this.#d.store.saveContact({ ownerId: session.accountId, contactId: person.value.accountId, savedAs: person.value.username, savedDisplay: person.value.displayName, now: this.#now(), revive: true });
    return ok({ username: person.value.username });
  }

  async update(session: Session, username: unknown, input: { name?: unknown; note?: unknown }): Promise<Result<true>> {
    const person = await this.#byUsername(session, username);
    if (!person.ok) return person;
    const name = cleanText(input.name, BOOK_NAME_MAX, "name");
    if (!name.ok) return name;
    const note = cleanText(input.note, BOOK_NOTE_MAX, "note");
    if (!note.ok) return note;
    // Someone you paid is in the book whether or not you have opened it yet.
    await this.#contacts(session.accountId);
    const saved = await this.#d.store.updateContact(session.accountId, person.value.accountId, { name: name.value, note: note.value }, this.#now());
    return saved ? ok(true) : fail("INVALID_REQUEST", "they are not in your address book", { field: "username", reason: "not-in-book" });
  }

  async remove(session: Session, username: unknown): Promise<Result<true>> {
    const person = await this.#byUsername(session, username);
    if (!person.ok) return person;
    await this.#contacts(session.accountId);
    const gone = await this.#d.store.removeContact(session.accountId, person.value.accountId, this.#now());
    return gone ? ok(true) : fail("INVALID_REQUEST", "they are not in your address book", { field: "username", reason: "not-in-book" });
  }

  // --- labels ---------------------------------------------------------------------------------

  async saveLabel(session: Session, input: { address?: unknown; name?: unknown; note?: unknown }): Promise<Result<LabelView>> {
    if (typeof input.address !== "string" || input.address.length > 200) return fail("INVALID_REQUEST", "address is a Cardano address", { field: "address" });
    const address = validateAddress(input.address.trim(), this.#d.network);
    if (!address.ok) return fail("INVALID_REQUEST", address.error.message, { field: "address" });
    if (address.value.kind === "reward") return fail("INVALID_REQUEST", "that is a stake address: label an address money can be sent to", { field: "address" });
    const name = cleanText(input.name, BOOK_NAME_MAX, "name");
    if (!name.ok) return name;
    if (name.value === null) return fail("INVALID_REQUEST", "give the address a name", { field: "name" });
    const note = cleanText(input.note, BOOK_NOTE_MAX, "note");
    if (!note.ok) return note;
    return ok(labelView(await this.#d.store.saveLabel({ ownerId: session.accountId, address: address.value.bech32, name: name.value, note: note.value, now: this.#now() })));
  }

  async updateLabel(session: Session, id: unknown, input: { name?: unknown; note?: unknown }): Promise<Result<LabelView>> {
    const name = cleanText(input.name, BOOK_NAME_MAX, "name");
    if (!name.ok) return name;
    if (name.value === null) return fail("INVALID_REQUEST", "give the address a name", { field: "name" });
    const note = cleanText(input.note, BOOK_NOTE_MAX, "note");
    if (!note.ok) return note;
    const saved = typeof id === "string" ? await this.#d.store.updateLabel(session.accountId, id, { name: name.value, note: note.value }, this.#now()) : undefined;
    return saved ? ok(labelView(saved)) : fail("INVALID_REQUEST", "no such label", { field: "id" });
  }

  async removeLabel(session: Session, id: unknown): Promise<Result<true>> {
    const gone = typeof id === "string" && (await this.#d.store.removeLabel(session.accountId, id));
    return gone ? ok(true) : fail("INVALID_REQUEST", "no such label", { field: "id" });
  }

  // --- invitations ----------------------------------------------------------------------------

  /**
   * Email the invitation — unless the address said stop, its owner blocked the sender, or it has
   * had its share for today. The checks are the same statements whoever the address belongs to,
   * and the mail server is not waited for: how long this takes says nothing about the address.
   */
  async #send(invitation: InvitationRecord, token: string): Promise<void> {
    if (!this.#d.mailer) return;
    const hash = stopHash(invitation.email);
    const stopped = await this.#d.store.invitationsStopped(hash);
    const holder = await this.#d.links.findByCredential({ kind: "email", email: invitation.email });
    const blocked = await this.#d.payments.isBlocked(holder?.accountId ?? "", invitation.ownerId);
    const room = await this.#limits.take(`book:invites:address:${hash}`, INVITES_PER_ADDRESS_PER_DAY, DAY, this.#now());
    if (stopped || blocked || !room) return;
    const from = await this.#person(invitation.ownerId);
    // The sender's handle (letters, digits, underscore) and nothing they wrote: not their display name, not the name they gave you.
    const who = from ? `@${from.username}` : "Someone";
    const site = this.#d.siteUrl ? this.#d.siteUrl.replace(/\/+$/, "") : null;
    const wants = invitation.wantsToPay ? `${who} wants to pay you on cardafin.` : `${who} added you to their address book on cardafin, so you can pay each other by name.`;
    void this.#d.mailer
      .send({
        to: invitation.email,
        subject: INVITATION_SUBJECT,
        text:
          `${wants}\n\n` +
          (site
            ? `Open this link and sign in, or sign up:\n${site}/address-book?invite=${token}\n\nYou will be in each other's address book.`
            : "Open cardafin, sign in or sign up with this email address, and look in Address book: the invitation is waiting there.") +
          "\n\nIf you do not know them, ignore this email: nothing happens, and they are told nothing." +
          (site ? `\n\nNo more invitations to this address, from anyone:\n${site}/invitations/stop?token=${token}` : ""),
      })
      .catch(() => {});
  }

  /** May this profile cause another invitation email to this address today? Depends only on what the sender has done. */
  async #senderRoom(me: string, email: string): Promise<Result<true>> {
    const now = this.#now();
    const pair = `book:invites:pair:${me}:${stopHash(email)}`;
    if (await this.#limits.full(pair, INVITES_PER_PAIR_PER_DAY, now)) {
      return fail("RATE_LIMITED", "you have invited this address already today: wait for their answer, or try again tomorrow", { reason: "invitation-sent-today" });
    }
    if (!(await this.#limits.take(`book:invites:sender:${me}`, INVITES_PER_SENDER_PER_DAY, DAY, now))) {
      return fail("RATE_LIMITED", "you have sent many invitations today: try again tomorrow", { reason: "invitations-today" });
    }
    await this.#limits.take(pair, INVITES_PER_PAIR_PER_DAY, DAY, now);
    return ok(true);
  }

  /**
   * Ask someone in by email. The answer is the same whoever the email
   * belongs to — a member or not — so inviting never tells who is on
   * cardafin. Inviting the same email again sends a new link.
   */
  async invite(session: Session, input: { email?: unknown; name?: unknown; wantsToPay?: boolean; want?: { assets: Record<string, string>; note: string | null } }): Promise<Result<InvitationView>> {
    const me = session.accountId;
    if (typeof input.email !== "string" || input.email.length > 254 || !EMAIL.test(input.email.trim())) return fail("INVALID_REQUEST", "that is not an email address", { field: "email" });
    const email = input.email.trim().toLowerCase();
    const name = cleanText(input.name, BOOK_NAME_MAX, "name");
    if (!name.ok) return name;
    if ((await this.#emails(me)).includes(email)) return fail("INVALID_REQUEST", "that is your own email", { field: "email", reason: "self" });
    const waiting = await this.#d.store.invitations(me);
    const again = waiting.find((i) => i.email === email);
    if (again) {
      if (input.wantsToPay) await this.#d.store.markWantsToPay(again.id, input.want);
      return this.renew(session, again.id);
    }
    if (waiting.length >= MAX_PENDING_INVITATIONS) return fail("RATE_LIMITED", "you have many invitations waiting: cancel one first", { reason: "invitations" });
    const room = await this.#senderRoom(me, email);
    if (!room.ok) return room;
    const token = randomBytes(24).toString("base64url");
    const created = await this.#d.store.createInvitation({ ownerId: me, email, name: name.value, tokenHash: tokenHash(token), now: this.#now(), wantsToPay: input.wantsToPay === true, ...(input.wantsToPay && input.want ? { want: input.want } : {}) });
    await this.#send(created, token);
    return ok(invitationView(created));
  }

  async #mine(session: Session, id: unknown): Promise<Result<InvitationRecord>> {
    const found = typeof id === "string" ? await this.#d.store.invitation(id) : undefined;
    if (!found || found.ownerId !== session.accountId || (found.status !== "pending" && found.status !== "declined")) return fail("INVALID_REQUEST", "no such invitation", { field: "id" });
    return ok(found);
  }

  /** A new link, emailed again. The old one stops working. */
  async renew(session: Session, id: unknown): Promise<Result<InvitationView>> {
    const found = await this.#mine(session, id);
    if (!found.ok) return found;
    if (this.#now() - found.value.sentAt < RENEW_EVERY_MS) return fail("RATE_LIMITED", "a link was just sent: wait a minute before sending another", { reason: "invitation-just-sent" });
    // Before the link changes: a new link that is never emailed would only break the one they have.
    const room = await this.#senderRoom(session.accountId, found.value.email);
    if (!room.ok) return room;
    const token = randomBytes(24).toString("base64url");
    const renewed = await this.#d.store.renewInvitation(found.value.id, tokenHash(token), this.#now());
    if (!renewed) return fail("INVALID_REQUEST", "no such invitation", { field: "id" });
    await this.#send(renewed, token);
    return ok(invitationView(renewed));
  }

  async cancel(session: Session, id: unknown): Promise<Result<true>> {
    const found = await this.#mine(session, id);
    if (!found.ok) return found;
    await this.#d.store.closeInvitation(found.value.id, "cancelled");
    return ok(true);
  }

  /** An invitation the signed-in person may answer: by the link's token, or by id when it was sent to one of their emails. */
  async #toMe(session: Session, input: { token?: unknown; id?: unknown }): Promise<Result<InvitationRecord>> {
    const gone = () => fail("INVALID_REQUEST", "this invitation is no longer open: ask for a new link", { reason: "invitation-closed" });
    let found: InvitationRecord | undefined;
    if (typeof input.token === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(input.token)) {
      found = await this.#d.store.invitationByToken(tokenHash(input.token));
    } else if (typeof input.id === "string") {
      const byId = await this.#d.store.invitation(input.id);
      if (byId && (await this.#emails(session.accountId)).includes(byId.email)) found = byId;
    } else {
      return fail("INVALID_REQUEST", "pass the invitation's token or id", { field: "token" });
    }
    if (!found || found.status !== "pending") return gone();
    if (found.ownerId === session.accountId) return fail("INVALID_REQUEST", "that is your own invitation", { reason: "self" });
    return ok(found);
  }

  /** Accept: each of you is in the other's address book from now on. This is the moment the inviter learns your username. */
  async accept(session: Session, input: { token?: unknown; id?: unknown }): Promise<Result<{ from: string }>> {
    const me = session.accountId;
    const found = await this.#toMe(session, input);
    if (!found.ok) return found;
    const invitation = found.value;
    const mine = await this.#person(me);
    if (!mine) return fail("INVALID_REQUEST", "choose a username first, on your Profile: it is how they will see you", { reason: "needs-username" });
    const from = await this.#person(invitation.ownerId);
    if (!(await this.#d.store.closeInvitation(invitation.id, "joined", me))) return fail("INVALID_REQUEST", "this invitation is no longer open: ask for a new link", { reason: "invitation-closed" });
    const now = this.#now();
    await this.#d.store.saveContact({ ownerId: invitation.ownerId, contactId: me, savedAs: mine.username, savedDisplay: mine.displayName, name: invitation.name, now, revive: true });
    if (from) await this.#d.store.saveContact({ ownerId: me, contactId: invitation.ownerId, savedAs: from.username, savedDisplay: from.displayName, now, revive: true });
    if (invitation.wantsToPay && this.#d.mailer) {
      // They were waiting to pay this person: now they can, by name. Told once, to their own address.
      const [to] = await this.#emails(invitation.ownerId);
      const site = this.#d.siteUrl ? this.#d.siteUrl.replace(/\/+$/, "") : null;
      if (to) {
        // What they had wanted to send, and their note: said back to them, with a link that opens Send filled in.
        // Nothing was held for it and nothing has been sent.
        const want = invitation.wantAssets ? Object.fromEntries(Object.entries(invitation.wantAssets).map(([k, v]) => [k, BigInt(v)])) : null;
        const units = want ? Object.keys(want).filter((u) => u !== "lovelace") : [];
        const info = units.length > 0 && this.#d.assets ? await this.#d.assets.describe(units).catch(() => new Map()) : new Map();
        const amount = want && Object.keys(want).length > 0 ? amountText(want, info) : null;
        const query = new URLSearchParams({ to: `@${mine.username}` });
        // Only ADA alone can be put in the link's amount; anything else the person types again.
        if (want && units.length === 0 && want["lovelace"]) query.set("amount", (Number(want["lovelace"]) / 1e6).toString());
        if (invitation.wantNote) query.set("note", invitation.wantNote);
        void this.#d.mailer
          .send({
            to,
            subject: "Someone you wanted to pay is on cardafin now",
            text:
              `You wanted to pay ${invitation.email}. They accepted your invitation and are @${mine.username} on cardafin: you can pay them now.` +
              (amount ? `\n\nYou had wanted to send ${amount}${invitation.wantNote ? `, with the note “${invitation.wantNote}”` : ""}.` : "") +
              "\n\nNothing has been sent yet. The payment is made when you send it." +
              (site ? `\n\nSend it now:\n${site}/send?${query.toString()}` : ""),
          })
          .catch(() => {});
      }
    }
    return ok({ from: from ? `@${from.username}` : "someone" });
  }

  // --- "no more invitations" ------------------------------------------------------------------------

  /**
   * The link at the foot of every invitation: no more invitation emails to
   * that address, from anyone, and the ones waiting are closed without their
   * senders being told. The token proves the email was received; it works
   * whatever became of the invitation. The answer is the same for a token
   * that is not one, so the route cannot be used to test tokens.
   */
  async stopByToken(token: unknown): Promise<true> {
    if (typeof token === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(token)) {
      const found = await this.#d.store.invitationByToken(tokenHash(token));
      if (found) {
        await this.#d.store.stopInvitations(stopHash(found.email), this.#now());
        await this.#d.store.declineAllTo(found.email);
      }
    }
    return true;
  }

  /** Signed in: stop, or allow again, invitations to every email on the profile. */
  async setInvitations(session: Session, allow: boolean): Promise<{ invitations: "allowed" | "stopped" }> {
    for (const email of await this.#emails(session.accountId)) {
      if (allow) await this.#d.store.allowInvitations(stopHash(email));
      else {
        await this.#d.store.stopInvitations(stopHash(email), this.#now());
        await this.#d.store.declineAllTo(email);
      }
    }
    return { invitations: allow ? "allowed" : "stopped" };
  }

  /** Whether any email on the profile has said stop. */
  async invitationsStopped(session: Session): Promise<boolean> {
    for (const email of await this.#emails(session.accountId)) if (await this.#d.store.invitationsStopped(stopHash(email))) return true;
    return false;
  }

  /** No thanks. The inviter is told nothing: to them the invitation still looks as if it were waiting. */
  async decline(session: Session, input: { token?: unknown; id?: unknown }): Promise<Result<true>> {
    const found = await this.#toMe(session, input);
    if (!found.ok) return found;
    await this.#d.store.closeInvitation(found.value.id, "declined");
    return ok(true);
  }
}
