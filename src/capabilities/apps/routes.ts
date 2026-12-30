// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The JSON routes cardafin's own pages call, under /v1/apps: the consent
// page, "Websites you use", "Your own websites" and the pay window. All but
// one need a session, and the router has already checked a POST comes from
// this site. What other websites call (the OpenID Connect endpoints, the
// REST API for a website's server, the widget frames) is in http.ts.

import { CardafinError } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { DataSignature } from "../../ports/identity.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { requireOwnDomain } from "../types.ts";
import { AppsService, notConfigured } from "./service.ts";
import { SqlAppsStore } from "./store.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  }
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  }
  return body as Record<string, unknown>;
}

/** One service per database, so the routes here and the handler in http.ts are the same thing with the same sender. */
const services = new WeakMap<SqlDatabase, AppsService>();

export function appsServiceFor(ctx: Pick<CapabilityContext, "db" | "accounts" | "people" | "identity" | "chain" | "payments" | "clock" | "network" | "log" | "limits" | "secrets">): AppsService | undefined {
  if (!ctx.db || !ctx.accounts) return undefined;
  let service = services.get(ctx.db);
  if (!service) {
    service = new AppsService({
      store: new SqlAppsStore(ctx.db, ctx.secrets),
      ...(ctx.limits ? { limits: ctx.limits } : {}),
      accounts: ctx.accounts,
      clock: ctx.clock,
      network: ctx.network,
      log: ctx.log,
      ...(ctx.people ? { people: ctx.people } : {}),
      ...(ctx.identity ? { identity: ctx.identity } : {}),
      ...(ctx.chain?.assets ? { assets: ctx.chain.assets } : {}),
      ...(ctx.chain?.explorer ? { explorer: ctx.chain.explorer } : {}),
      ...(ctx.payments ? { payments: ctx.payments } : {}),
    });
    services.set(ctx.db, service);
  }
  return service;
}

/** The authorization request, as the consent page passes it on: the query string it was opened with. */
function requestOf(raw: unknown): URLSearchParams {
  if (typeof raw !== "string" || raw.length > 4000) throw new CardafinError("INVALID_REQUEST", "request is the query string of the sign-in", { field: "request" });
  return new URLSearchParams(raw.replace(/^\?/, ""));
}

function proofOf(raw: unknown): { nonce: string; domain: string; signature: DataSignature } | undefined {
  if (raw === undefined || raw === null) return undefined;
  const p = closed(raw, ["nonce", "domain", "signature", "label"]);
  const s = typeof p["signature"] === "object" && p["signature"] !== null ? (p["signature"] as Record<string, unknown>) : {};
  if (typeof p["nonce"] !== "string" || typeof p["domain"] !== "string" || typeof s["signature"] !== "string" || typeof s["key"] !== "string") {
    throw new CardafinError("INVALID_REQUEST", "proof is { nonce, domain, signature: { signature, key } }", { field: "proof" });
  }
  return { nonce: p["nonce"], domain: p["domain"], signature: { signature: s["signature"], key: s["key"] } };
}

export function appsRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  const apps = (): AppsService => {
    const service = appsServiceFor(ctx);
    if (!service) throw notConfigured();
    return service;
  };

  return [
    // ---- the consent page ------------------------------------------------
    {
      method: "GET",
      path: "/apps/consent",
      access: "session",
      handler: async ({ query, session }) => ({ status: 200, body: unwrap(await apps().consentView(session!, query)) }),
    },
    {
      method: "POST",
      path: "/apps/consent",
      access: "session",
      handler: async ({ body, session, client }) => {
        const b = closed(body, ["request", "allow", "wallet", "proof"]);
        if (typeof b["allow"] !== "boolean") throw new CardafinError("INVALID_REQUEST", "allow is true or false", { field: "allow" });
        if (b["wallet"] !== undefined && typeof b["wallet"] !== "string") throw new CardafinError("INVALID_REQUEST", "wallet is a stake address", { field: "wallet" });
        const proof = proofOf(b["proof"]);
        // A wallet proving itself to a website through cardafin signs a message that names cardafin, and nothing else.
        if (proof) requireOwnDomain(ctx, client, proof.domain);
        return {
          status: 200,
          body: unwrap(await apps().consent(session!, requestOf(b["request"]), { allow: b["allow"], ...(typeof b["wallet"] === "string" ? { wallet: b["wallet"] } : {}), ...(proof ? { proof } : {}) })),
        };
      },
    },

    // ---- websites you use ------------------------------------------------
    {
      method: "GET",
      path: "/apps/used",
      access: "session",
      handler: async ({ session }) => {
        const [used, own] = await Promise.all([apps().used(session!.accountId), apps().sites(session!.accountId)]);
        return { status: 200, body: { ...used, yours: { count: own.websites.length, unfinished: own.unfinished } } };
      },
    },
    {
      method: "POST",
      path: "/apps/used/stop",
      access: "session",
      handler: async ({ body, session }) => ({ status: 200, body: unwrap(await apps().stop(session!.accountId, closed(body, ["id"])["id"])) }),
    },

    // ---- your own websites -----------------------------------------------
    {
      method: "GET",
      path: "/apps/yours",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await apps().sites(session!.accountId) }),
    },
    {
      method: "POST",
      path: "/apps/yours",
      access: "session",
      handler: async ({ body, session }) => ({ status: 200, body: unwrap(await apps().addSite(session!.accountId, closed(body, ["address"])["address"])) }),
    },
    {
      method: "GET",
      path: "/apps/yours/site",
      access: "session",
      handler: async ({ query, session }) => ({ status: 200, body: unwrap(await apps().site(session!.accountId, query.get("domain"))) }),
    },
    {
      method: "POST",
      path: "/apps/yours/secret",
      access: "session",
      handler: async ({ body, session }) => ({ status: 200, body: unwrap(await apps().newSecret(session!.accountId, closed(body, ["domain"])["domain"])) }),
    },
    {
      method: "POST",
      path: "/apps/yours/redirects",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["domain", "redirectUris"]);
        return { status: 200, body: unwrap(await apps().setRedirects(session!.accountId, b["domain"], b["redirectUris"])) };
      },
    },
    {
      method: "POST",
      path: "/apps/yours/remove",
      access: "session",
      handler: async ({ body, session }) => ({ status: 200, body: unwrap(await apps().removeSite(session!.accountId, closed(body, ["domain"])["domain"])) }),
    },
    {
      method: "POST",
      path: "/apps/yours/keys",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["domain", "name"]);
        return { status: 200, body: unwrap(await apps().addKey(session!.accountId, b["domain"], b["name"])) };
      },
    },
    {
      method: "POST",
      path: "/apps/yours/keys/revoke",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["domain", "id"]);
        return { status: 200, body: unwrap(await apps().revokeKey(session!.accountId, b["domain"], b["id"])) };
      },
    },
    {
      method: "POST",
      path: "/apps/yours/callback",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["domain", "url", "newSecret"]);
        return { status: 200, body: unwrap(await apps().setCallback(session!.accountId, b["domain"], b["url"] ?? null, b["newSecret"] === true)) };
      },
    },
    {
      method: "POST",
      path: "/apps/yours/callback/test",
      access: "session",
      handler: async ({ body, session }) => ({ status: 200, body: unwrap(await apps().testCallback(session!.accountId, closed(body, ["domain"])["domain"])) }),
    },
    {
      method: "GET",
      path: "/apps/yours/deliveries",
      access: "session",
      handler: async ({ query, session }) => ({ status: 200, body: unwrap(await apps().deliveries(session!.accountId, query.get("domain"))) }),
    },

    // ---- the pay window --------------------------------------------------
    {
      method: "GET",
      path: "/apps/pay",
      access: "public",
      handler: async ({ query }) => {
        const view = await apps().payment(query.get("r"));
        if (!view) throw new CardafinError("INVALID_REQUEST", "there is no such payment request", { reason: "not-found", field: "r" });
        return { status: 200, body: view };
      },
    },
    {
      method: "POST",
      path: "/apps/pay/paid",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["request", "payment"]);
        return { status: 200, body: unwrap(await apps().claimPaid(session!, b["request"], b["payment"])) };
      },
    },
  ];
}
