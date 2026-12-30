// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Routes for History and the Address book. All need a session: both show
// only what belongs to the person asking. Spread into `accountsRoutes`.

import { CardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { BookService } from "./book.ts";
import { SqlBookStore } from "./book-store.ts";
import { HistoryService } from "./history.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { AccountsService } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  }
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  return body as Record<string, unknown>;
}

export function bookRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let built: { book: BookService; history: HistoryService } | undefined;
  const services = (): { book: BookService; history: HistoryService } => {
    if (!built && ctx.db && ctx.accounts && ctx.chain) {
      const payments = new SqlPaymentStore(ctx.db);
      const store = new SqlBookStore(ctx.db);
      const accounts = new AccountsService({
        store: new SqlWalletStore(ctx.db),
        links: ctx.accounts,
        chain: ctx.chain,
        ...(ctx.identity ? { identity: ctx.identity } : {}),
        network: ctx.network,
        clock: ctx.clock,
        payments,
      });
      const book = new BookService({
        store,
        payments,
        links: ctx.accounts,
        ...(ctx.people ? { people: ctx.people } : {}),
        ...(ctx.mailer ? { mailer: ctx.mailer } : {}),
        ...(ctx.limits ? { limits: ctx.limits } : {}),
        clock: ctx.clock,
        network: ctx.network,
        ...(ctx.siteUrl ? { siteUrl: ctx.siteUrl } : {}),
        assets: ctx.chain.assets,
      });
      built = {
        book,
        history: new HistoryService({ accounts, payments, book, marks: store, chain: ctx.chain, ...(ctx.people ? { people: ctx.people } : {}), ...(ctx.contractTies ? { ties: ctx.contractTies } : {}), clock: ctx.clock }),
      };
    }
    if (!built) throw new CardafinError("NOT_CONFIGURED", "history and the address book need a database and a chain to read, which this server was started without");
    return built;
  };
  const book = () => services().book;
  const done = { status: 200, body: { ok: true } };

  return [
    // --- history --------------------------------------------------------------------------------
    {
      method: "GET",
      path: "/accounts/history",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await services().history.view(session!) }),
    },
    {
      method: "GET",
      path: "/accounts/history/item",
      access: "session",
      handler: async ({ session, query }) => {
        const id = (query.get("id") ?? "").trim();
        if (id === "" || id.length > 100) throw new CardafinError("INVALID_REQUEST", "pass ?id= (a history item's id, a transaction hash or a payment id)", { field: "id" });
        const found = await services().history.item(session!, id);
        if (!found) return { status: 404, body: { error: { code: "NOT_FOUND", message: "nothing in your history has that id" } } };
        return { status: 200, body: found };
      },
    },
    // --- address book ---------------------------------------------------------------------------
    {
      method: "GET",
      path: "/accounts/book",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await book().view(session!) }),
    },
    {
      method: "POST",
      path: "/accounts/book/people",
      access: "session",
      handler: async ({ session, body }) => ({ status: 200, body: unwrap(await book().add(session!, closed(body, ["username"])["username"])) }),
    },
    {
      method: "POST",
      path: "/accounts/book/people/update",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["username", "name", "note"]);
        unwrap(await book().update(session!, b["username"], { name: b["name"], note: b["note"] }));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/book/people/remove",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await book().remove(session!, closed(body, ["username"])["username"]));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/book/labels",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["address", "name", "note"]);
        return { status: 200, body: unwrap(await book().saveLabel(session!, { address: b["address"], name: b["name"], note: b["note"] })) };
      },
    },
    {
      method: "POST",
      path: "/accounts/book/labels/update",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "name", "note"]);
        return { status: 200, body: unwrap(await book().updateLabel(session!, b["id"], { name: b["name"], note: b["note"] })) };
      },
    },
    {
      method: "POST",
      path: "/accounts/book/labels/remove",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await book().removeLabel(session!, closed(body, ["id"])["id"]));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/book/invitations",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["email", "name"]);
        return { status: 200, body: unwrap(await book().invite(session!, { email: b["email"], name: b["name"] })) };
      },
    },
    {
      method: "POST",
      path: "/accounts/book/invitations/renew",
      access: "session",
      handler: async ({ session, body }) => ({ status: 200, body: unwrap(await book().renew(session!, closed(body, ["id"])["id"])) }),
    },
    {
      method: "POST",
      path: "/accounts/book/invitations/cancel",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await book().cancel(session!, closed(body, ["id"])["id"]));
        return done;
      },
    },
    {
      method: "POST",
      path: "/accounts/book/invitations/accept",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["token", "id"]);
        return { status: 200, body: unwrap(await book().accept(session!, { token: b["token"], id: b["id"] })) };
      },
    },
    {
      method: "POST",
      path: "/accounts/book/invitations/decline",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["token", "id"]);
        unwrap(await book().decline(session!, { token: b["token"], id: b["id"] }));
        return done;
      },
    },
    {
      // The link at the foot of an invitation email: no more invitations to that address. Anyone holding the
      // token may call it (they are not signed in: they may not even be a member). Signed in and without a
      // token, it stops invitations to every email on the profile.
      method: "POST",
      path: "/accounts/book/invitations/stop",
      access: "public",
      handler: async ({ session, body }) => {
        const b = closed(body, ["token"]);
        if (b["token"] === undefined && session) return { status: 200, body: await book().setInvitations(session, false) };
        await book().stopByToken(b["token"]);
        return { status: 200, body: { invitations: "stopped" } };
      },
    },
    {
      // Whether people may invite you by email: what the switch on the Profile page shows.
      method: "GET",
      path: "/accounts/book/invitations/setting",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: { invitations: (await book().invitationsStopped(session!)) ? "stopped" : "allowed" } }),
    },
    {
      method: "POST",
      path: "/accounts/book/invitations/allow",
      access: "session",
      handler: async ({ session, body }) => {
        closed(body, []);
        return { status: 200, body: await book().setInvitations(session!, true) };
      },
    },
  ];

}
