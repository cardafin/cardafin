// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Ask to be paid": payment requests.
//
// Somebody asks — one person by @name, the holder of an email address, or
// anyone with the link — for an amount of ADA or of a token, with a note,
// until a day. Nothing is held or reserved. The person asked sees it under
// Activity with Pay and Decline, and is told (in the app, and by email if
// they want payment emails). Paying it is an ordinary payment that names the
// request (`send/quote` with `request`): when that payment is sent the
// request is paid, and each points at the other. The asker sees what they
// asked for and what became of it. A link (`/pay?r=<id>`) shows the request
// to anyone, signed in or not.
//
// What it must not become:
//
//   * a way to find people. A request to a name that cannot be found by the
//     asker gets the answer for a name nobody has; a request to an email
//     never says whether the email is a member's, and no email leaves for it
//     except by the address book's invitation rules.
//   * a way round a block. Somebody who blocked the asker never sees their
//     requests; to the asker the request looks like any other (so asking
//     cannot be used to learn who blocked whom).
//   * a way to pester. So many a day per asker, one open at a time to any one
//     person from an asker they do not know, and a cap on what strangers can
//     have waiting for one person at once.

import { LOVELACE, nativeAssetsOf, validateUnit } from "../../core/assets.ts";
import type { Assets } from "../../core/assets.ts";
import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { AssetInfoReader } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { RateLimiter } from "../../ports/limits.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { PeopleDirectory, Person } from "../../ports/people.ts";
import type { AccountLinkStore, Session } from "../../ports/sessions.ts";
import type { PaymentEmailPrefs } from "../../ports/ties.ts";
import { amountText } from "../../services/money-text.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";
import type { SqlBookStore } from "./book-store.ts";
import type { SqlPaymentStore } from "./payments-store.ts";
import type { RequestRecord, RequestStatus, SqlRequestStore } from "./requests-store.ts";
import { visibleTo } from "./visibility.ts";

const DAY = 24 * 60 * 60 * 1000;
/** How long a request waits when its asker does not say: thirty days. At most ninety. */
export const REQUEST_DAYS = 30;
export const REQUEST_DAYS_MAX = 90;
/** Requests one profile may make in a day, and have open at once. */
export const REQUESTS_PER_DAY = 30;
export const REQUESTS_OPEN_MAX = 50;
/** Open requests one asker may have to one person at once: 1 from a stranger, a few from someone they know. */
export const REQUESTS_PER_PERSON_KNOWN = 5;
/** Open requests strangers may have waiting for one person, together. */
export const REQUESTS_FROM_STRANGERS_MAX = 5;
export const REQUEST_NOTE_MAX = 280;

export type RequestsDeps = {
  store: SqlRequestStore;
  payments: SqlPaymentStore;
  book?: SqlBookStore;
  links: AccountLinkStore;
  people?: PeopleDirectory;
  assets?: AssetInfoReader;
  mailer?: Mailer;
  emailPrefs?: PaymentEmailPrefs;
  limits?: RateLimiter;
  /** Invite an email by the address book's rules (its limits, its "no more invitations"): the only email a request to an address causes. */
  invite?: (session: Session, email: string) => Promise<Result<unknown>>;
  siteUrl?: string;
  clock: Clock;
};

export type RequestAsset = { unit: string; name: string; ticker: string | null; decimals: number; kind: "token" | "nft" };

/** A request as its asker sees it. */
export type AskedView = {
  id: string;
  /** "@nadia", an email address, or "Anyone with the link". */
  to: string;
  toKind: RequestRecord["toKind"];
  amounts: Record<string, string>;
  note: string | null;
  status: RequestStatus;
  createdAt: number;
  expiresAt: number;
  closedAt: number | null;
  /** Who paid it, and the transaction: the payment in History. */
  paidBy: string | null;
  txHash: string | null;
  paymentId: string | null;
  /** The page to share: "/pay?r=<id>", and with the site's address when it is known. */
  link: string;
  text: string;
};

/** A request as the person asked (or anyone with the link) sees it. */
export type RequestView = {
  id: string;
  from: string;
  fromName: string | null;
  amounts: Record<string, string>;
  note: string | null;
  status: RequestStatus;
  createdAt: number;
  expiresAt: number;
  txHash: string | null;
  /** "@ben asks you for ₳20.00 — Dinner on Saturday" */
  text: string;
  /** True for the signed-in person it was made for, or anyone when it is for anyone: they may pay or decline it. */
  forYou: boolean;
  /** True when the one looking is the one who asked. */
  yours: boolean;
  link: string;
  assets: RequestAsset[];
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const stringify = (a: Assets): Record<string, string> => Object.fromEntries(Object.entries(a).map(([k, v]) => [k, v.toString()]));

export class RequestsService {
  readonly #d: RequestsDeps;
  readonly #limits: RateLimiter;

  constructor(deps: RequestsDeps) {
    this.#d = deps;
    this.#limits = deps.limits ?? new MemoryRateLimiter();
  }

  #now(): number {
    return this.#d.clock.now();
  }

  async #person(accountId: string | null): Promise<Person | undefined> {
    return accountId && this.#d.people ? this.#d.people.get(accountId) : undefined;
  }

  async #emails(accountId: string): Promise<string[]> {
    return ((await this.#d.links.get(accountId))?.credentials ?? []).flatMap((c) => (c.ref.kind === "email" ? [c.ref.email.toLowerCase()] : []));
  }

  async #describe(assets: Assets): Promise<Map<string, RequestAsset>> {
    const units = Object.keys(nativeAssetsOf(assets));
    const info = units.length > 0 && this.#d.assets ? await this.#d.assets.describe(units).catch(() => new Map()) : new Map();
    return new Map(units.map((unit) => [unit, { unit, name: info.get(unit)?.name ?? unit.slice(56), ticker: info.get(unit)?.ticker ?? null, decimals: info.get(unit)?.decimals ?? 0, kind: info.get(unit)?.kind === "nft" ? "nft" : "token" }]));
  }

  #link(id: string): string {
    return `${this.#d.siteUrl ? this.#d.siteUrl.replace(/\/+$/, "") : ""}/pay?r=${id}`;
  }

  /** Does the person asked know the asker: a payment between them either way, or the asker is in their People? */
  async #knows(personId: string, askerId: string): Promise<boolean> {
    if (await this.#d.payments.paidEitherWay(personId, askerId)) return true;
    return (await this.#d.book?.contact(personId, askerId))?.status === "saved";
  }

  /** Ask to be paid. `to`: { username }, { email }, or nothing — anyone with the link. */
  async ask(session: Session, input: { to?: { username?: unknown; email?: unknown } | null; amounts?: unknown; note?: unknown; days?: unknown }): Promise<Result<{ request: AskedView }>> {
    const me = session.accountId;
    const mine = await this.#person(me);
    if (!mine) return fail("INVALID_REQUEST", "Choose a username first, on your Profile: it is how people see who is asking.", { reason: "needs-username" });

    // What is asked for.
    if (typeof input.amounts !== "object" || input.amounts === null || Array.isArray(input.amounts)) return fail("INVALID_REQUEST", 'amounts is { "lovelace": "20000000" } or { "<unit>": "…" }', { field: "amounts" });
    const assets: Assets = {};
    for (const [unit, raw] of Object.entries(input.amounts as Record<string, unknown>)) {
      if (unit !== LOVELACE) {
        const v = validateUnit(unit);
        if (!v.ok) return v;
      }
      if (typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw)) return fail("INVALID_AMOUNT", `${unit}: an amount is a whole number of the smallest unit, as a string`, { field: unit });
      if (BigInt(raw) > 0n) assets[unit] = BigInt(raw);
    }
    if (Object.keys(assets).length === 0) return fail("INVALID_AMOUNT", "Ask for something: some ADA, or a token.", { field: "amounts" });
    if (Object.keys(assets).length > 5) return fail("INVALID_AMOUNT", "Ask for at most five things at once.", { field: "amounts" });
    if (input.note !== undefined && input.note !== null && typeof input.note !== "string") return fail("INVALID_REQUEST", "note must be text", { field: "note" });
    const note = (input.note as string | undefined)?.trim().replace(/\s+/g, " ") || null;
    if (note && (note.length > REQUEST_NOTE_MAX || /[\u0000-\u001f\u007f]/.test(note))) return fail("INVALID_REQUEST", `a note is ordinary text, at most ${REQUEST_NOTE_MAX} characters`, { field: "note" });
    const days = input.days === undefined || input.days === null ? REQUEST_DAYS : input.days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > REQUEST_DAYS_MAX) return fail("INVALID_REQUEST", `days is 1 to ${REQUEST_DAYS_MAX}`, { field: "days" });

    // Who is asked.
    let toKind: RequestRecord["toKind"] = "anyone";
    let toId: string | null = null;
    let toEmail: string | null = null;
    let hidden = false;
    let asked: Person | undefined;
    const to = input.to ?? {};
    if (to.username !== undefined) {
      if (typeof to.username !== "string" || !/^@?[A-Za-z0-9_]{1,30}$/.test(to.username.trim())) return fail("INVALID_REQUEST", "username is a cardafin username", { field: "username" });
      const name = to.username.trim().replace(/^@/, "").toLowerCase();
      asked = this.#d.people ? await this.#d.people.byUsername(name) : undefined;
      // Somebody the asker cannot find is a name nobody has, whatever is asked of it.
      if (!asked || !(await visibleTo({ payments: this.#d.payments, book: this.#d.book }, me, asked.accountId))) return fail("INVALID_REQUEST", `no one is @${name}`, { field: "username", reason: "not-found" });
      if (asked.accountId === me) return fail("INVALID_REQUEST", "That is you. Ask somebody else.", { field: "username", reason: "self" });
      toKind = "username";
      toId = asked.accountId;
      // They blocked the asker: the request is made, and never shown to them.
      hidden = await this.#d.payments.isBlocked(asked.accountId, me);
    } else if (to.email !== undefined) {
      if (typeof to.email !== "string" || to.email.length > 254 || !EMAIL.test(to.email.trim())) return fail("INVALID_REQUEST", "that is not an email address", { field: "email" });
      toEmail = to.email.trim().toLowerCase();
      if ((await this.#emails(me)).includes(toEmail)) return fail("INVALID_REQUEST", "That is your own email. Ask somebody else.", { field: "email", reason: "self" });
      toKind = "email";
    }

    // How often.
    await this.#d.store.expireStale(this.#now());
    if ((await this.#d.store.countOpenBy(me)) >= REQUESTS_OPEN_MAX) return fail("RATE_LIMITED", "You have many requests waiting. Cancel one first.", { reason: "requests-open" });
    if (toId && !hidden) {
      const known = await this.#knows(toId, me);
      const open = await this.#d.store.countOpenBetween(me, toId);
      if (open >= (known ? REQUESTS_PER_PERSON_KNOWN : 1)) return fail("RATE_LIMITED", "You already have a request waiting for this person. Wait for their answer, or cancel it first.", { reason: "request-waiting" });
      if (!known) {
        // What people they do not know may have waiting for them, together: counted without the askers they know.
        const theirs = new Set<string>();
        for (const c of (await this.#d.book?.contacts(toId)) ?? []) if (c.status === "saved") theirs.add(c.contactId);
        if ((await this.#d.store.countOpenToFromOthers(toId, [...theirs])) >= REQUESTS_FROM_STRANGERS_MAX) {
          return fail("RATE_LIMITED", "This person has many requests waiting. Try again later.", { reason: "requests-to-person" });
        }
      }
    }
    if (!(await this.#limits.take(`accounts:requests:asker:${me}`, REQUESTS_PER_DAY, DAY, this.#now()))) return fail("RATE_LIMITED", "You have asked for many payments today. Try again tomorrow.", { reason: "requests-today" });

    const record = await this.#d.store.create({ id: this.#d.store.newId(), askerId: me, toKind, toId, toEmail, assets, note, hidden, createdAt: this.#now(), expiresAt: this.#now() + days * DAY });
    const amount = amountText(assets, await this.#describe(assets));

    // Telling them. A person asked by name gets an email if they want payment emails (and did not block the asker).
    // An email address gets the address book's invitation and nothing else: the same answer and the same work
    // whoever it belongs to, by rules that address's owner can switch off. The mail server is never waited for.
    if (toKind === "username" && toId && !hidden && this.#d.mailer && (await this.#d.emailPrefs?.wantsEmail(toId).catch(() => false))) {
      const [address] = await this.#emails(toId);
      if (address) {
        void this.#d.mailer
          .send({
            to: address,
            subject: `@${mine.username} asks you for ${amount}`,
            text:
              `@${mine.username} asks you for ${amount} on cardafin.${note ? `\n\nTheir note: “${note}”` : ""}` +
              `\n\nNothing is taken from you. To pay it, or to say no, open:\n${this.#link(record.id)}` +
              "\n\nIf you do not know them, you can decline it, or block them in People.",
          })
          .catch(() => {});
      }
    }
    if (toKind === "email" && toEmail && this.#d.invite) await this.#d.invite(session, toEmail).catch(() => undefined);
    return ok({ request: await this.#asked(record) });
  }

  async #asked(r: RequestRecord): Promise<AskedView> {
    const to = r.toKind === "username" ? ((await this.#person(r.toId)) ? `@${(await this.#person(r.toId))!.username}` : "someone") : r.toKind === "email" ? r.toEmail! : "Anyone with the link";
    const paidBy = r.paidById ? await this.#person(r.paidById) : undefined;
    const amount = amountText(r.assets, await this.#describe(r.assets));
    return {
      id: r.id,
      to,
      toKind: r.toKind,
      amounts: stringify(r.assets),
      note: r.note,
      status: r.status,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      closedAt: r.closedAt,
      paidBy: paidBy ? `@${paidBy.username}` : null,
      txHash: r.txHash,
      paymentId: r.paymentId,
      link: this.#link(r.id),
      text: `You asked ${r.toKind === "anyone" ? "for" : `${to} for`} ${amount}${r.note ? ` — ${r.note}` : ""}`,
    };
  }

  async #view(r: RequestRecord, viewerId: string | undefined, forYou: boolean): Promise<RequestView> {
    const from = await this.#person(r.askerId);
    const described = await this.#describe(r.assets);
    const amount = amountText(r.assets, described);
    const who = from ? `@${from.username}` : "Someone";
    return {
      id: r.id,
      from: who,
      fromName: from?.displayName ?? null,
      amounts: stringify(r.assets),
      note: r.note,
      status: r.status,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      txHash: viewerId !== undefined && (viewerId === r.askerId || viewerId === r.paidById) ? r.txHash : null,
      text: `${who} asks ${forYou ? "you " : ""}for ${amount}${r.note ? ` — ${r.note}` : ""}`,
      forYou,
      yours: viewerId === r.askerId,
      link: this.#link(r.id),
      assets: [...described.values()],
    };
  }

  /** What you asked for, and what you are asked for (open ones first, then what became of the rest). */
  async list(session: Session): Promise<{ asked: AskedView[]; toYou: RequestView[] }> {
    const me = session.accountId;
    await this.#d.store.expireStale(this.#now());
    const asked = await Promise.all((await this.#d.store.askedBy(me)).map((r) => this.#asked(r)));
    const toYou: RequestView[] = [];
    for (const r of await this.#d.store.askedOf(me, await this.#emails(me))) {
      // Not from someone you blocked since, either.
      if (await this.#d.payments.isBlocked(me, r.askerId)) continue;
      toYou.push(await this.#view(r, me, true));
    }
    const open = (s: RequestStatus): number => (s === "open" ? 0 : 1);
    asked.sort((a, b) => open(a.status) - open(b.status) || b.createdAt - a.createdAt);
    toYou.sort((a, b) => open(a.status) - open(b.status) || b.createdAt - a.createdAt);
    return { asked, toYou };
  }

  /**
   * One request, for anyone holding its link — signed in or not. The id is long and random: it is the
   * whole of the permission. A request to one person in particular still shows to a visitor (the asker
   * chose to send the link); only that person, or — for an email — whoever signs in with that address,
   * may answer it.
   */
  async one(id: unknown, session?: Session): Promise<Result<{ request: RequestView }>> {
    const gone = () => fail("INVALID_REQUEST", "There is no such payment request. Check the link, or ask for a new one.", { field: "id", reason: "not-found" });
    if (typeof id !== "string" || !/^req_[A-Za-z0-9_-]{10,40}$/.test(id)) return gone();
    await this.#d.store.expireStale(this.#now());
    const r = await this.#d.store.get(id);
    if (!r) return gone();
    const viewer = session?.accountId;
    // Hidden from the one who blocked the asker, here too.
    if (r.hidden && viewer !== r.askerId && viewer === r.toId) return gone();
    return ok({ request: await this.#view(r, viewer, await this.#mayAnswer(r, viewer)) });
  }

  async #mayAnswer(r: RequestRecord, viewer: string | undefined): Promise<boolean> {
    if (viewer === undefined || viewer === r.askerId) return false;
    if (r.toKind === "anyone") return true;
    if (r.toKind === "username") return r.toId === viewer && !r.hidden;
    return r.toEmail !== null && (await this.#emails(viewer)).includes(r.toEmail);
  }

  /** The person asked says no. The asker sees it as declined. */
  async decline(session: Session, id: unknown): Promise<Result<true>> {
    const r = typeof id === "string" ? await this.#d.store.get(id) : undefined;
    if (!r || r.toKind === "anyone" || !(await this.#mayAnswer(r, session.accountId))) return fail("INVALID_REQUEST", "There is no such request to you.", { field: "id" });
    if (!(await this.#d.store.close(r.id, "declined", this.#now()))) return fail("CONFLICT", `This request is ${r.status} already.`, { reason: `request-${r.status}` });
    return ok(true);
  }

  /** The asker takes it back. */
  async cancel(session: Session, id: unknown): Promise<Result<true>> {
    const r = typeof id === "string" ? await this.#d.store.get(id) : undefined;
    if (!r || r.askerId !== session.accountId) return fail("INVALID_REQUEST", "That is not a request of yours.", { field: "id" });
    if (!(await this.#d.store.close(r.id, "cancelled", this.#now()))) return fail("CONFLICT", `This request is ${r.status} already.`, { reason: `request-${r.status}` });
    return ok(true);
  }
}
