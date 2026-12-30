// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Your own tokens: list, mint, burn — each built here and signed by your
// wallet — their details, and your own sorting of what you hold. A token's
// info and fingerprint are public.

import { CardafinError } from "../../core/errors.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { Result } from "../../core/result.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import type { MintInput } from "./service.ts";
import { TokensService } from "./service.ts";
import { SqlTokenStore } from "./store.ts";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  return body as Record<string, unknown>;
}

function text(b: Record<string, unknown>, key: string, required = true): string | undefined {
  const v = b[key];
  if (v === undefined && !required) return undefined;
  if (typeof v !== "string" || v === "") throw new CardafinError("INVALID_REQUEST", `${key} must be a string`, { field: key });
  return v;
}

function stake(b: Record<string, unknown>, key: string): string {
  const v = text(b, key)!;
  if (!/^stake(_test)?1[0-9a-z]{20,120}$/.test(v)) throw new CardafinError("INVALID_REQUEST", `${key} must be a stake address (the account to pay from)`, { field: key });
  return v;
}

export function assetsRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let service: TokensService | undefined;
  const tokens = (): TokensService => {
    if (!service && ctx.db && ctx.funds && ctx.chain) {
      service = new TokensService({ store: new SqlTokenStore(ctx.db), funds: ctx.funds, chain: ctx.chain, clock: ctx.clock, ...(ctx.people ? { people: ctx.people } : {}) });
    }
    if (!service) throw new CardafinError("NOT_CONFIGURED", "minting needs a database and a chain, which this server was started without");
    return service;
  };

  return [
    {
      method: "GET",
      path: "/assets/mine",
      access: "session",
      handler: async ({ session }) => ({ status: 200, body: await tokens().list(session!) }),
    },
    {
      method: "POST",
      path: "/assets/mint",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["payFrom", "kind", "name", "quantity", "ticker", "decimals", "description", "image", "url", "items", "policy", "changeAddress"]);
        const policy = b["policy"];
        let parsedPolicy: MintInput["policy"];
        if (typeof policy === "object" && policy !== null && typeof (policy as { id?: unknown }).id === "string") parsedPolicy = { id: (policy as { id: string }).id };
        else if (typeof policy === "object" && policy !== null && (policy as { open?: unknown }).open === true) parsedPolicy = { open: true };
        else if (typeof policy === "object" && policy !== null && "lockAfter" in policy) {
          const at = (policy as { lockAfter: unknown }).lockAfter;
          if (at !== null && (typeof at !== "number" || !Number.isSafeInteger(at))) throw new CardafinError("INVALID_REQUEST", "policy.lockAfter is a time in ms, or null for an open policy", { field: "policy" });
          parsedPolicy = { lockAfter: at as number | null };
        } else throw new CardafinError("INVALID_REQUEST", "policy is { id } (one of yours), { open: true } or { lockAfter: ms | null } (a new one)", { field: "policy" });
        const decimals = b["decimals"];
        if (decimals !== undefined && typeof decimals !== "number") throw new CardafinError("INVALID_REQUEST", "decimals must be a number", { field: "decimals" });
        const rawItems = b["items"];
        let items: MintInput["items"];
        if (rawItems !== undefined) {
          if (!Array.isArray(rawItems) || rawItems.length > 50) throw new CardafinError("INVALID_REQUEST", "items is a list of { name, description?, image? }", { field: "items" });
          items = rawItems.map((raw) => {
            const it = closed(raw, ["name", "description", "image"]);
            const description = text(it, "description", false);
            const image = text(it, "image", false);
            return { name: text(it, "name")!, ...(description ? { description } : {}), ...(image ? { image } : {}) };
          });
        }
        const input: MintInput = {
          payFrom: stake(b, "payFrom"),
          kind: b["kind"] === "nft" ? "nft" : b["kind"] === "collection" ? "collection" : "token",
          name: text(b, "name")!,
          quantity: text(b, "quantity")!,
          policy: parsedPolicy,
          ...(typeof b["ticker"] === "string" ? { ticker: b["ticker"] } : {}),
          ...(typeof decimals === "number" ? { decimals } : {}),
          ...(typeof b["description"] === "string" ? { description: b["description"] } : {}),
          ...(typeof b["image"] === "string" ? { image: b["image"] } : {}),
          ...(typeof b["url"] === "string" ? { url: b["url"] } : {}),
          ...(items ? { items } : {}),
          ...(typeof b["changeAddress"] === "string" ? { changeAddress: b["changeAddress"] } : {}),
        };
        return { status: 200, body: unwrap(await tokens().quoteMint(session!, input)) };
      },
    },
    {
      method: "POST",
      path: "/assets/burn",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["unit", "quantity", "payFrom", "changeAddress"]);
        const changeAddress = text(b, "changeAddress", false);
        return { status: 200, body: unwrap(await tokens().quoteBurn(session!, { unit: text(b, "unit")!, quantity: text(b, "quantity")!, payFrom: stake(b, "payFrom"), ...(changeAddress ? { changeAddress } : {}) })) };
      },
    },
    {
      method: "POST",
      path: "/assets/submit",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["id", "witnessSetHex"]);
        return { status: 200, body: unwrap(await tokens().submit(session!, { id: text(b, "id")!, witnessSetHex: text(b, "witnessSetHex")! })) };
      },
    },
    {
      method: "POST",
      path: "/assets/cancel",
      access: "session",
      handler: async ({ session, body }) => {
        unwrap(await tokens().cancel(session!, text(closed(body, ["id"]), "id")!));
        return { status: 200, body: { ok: true } };
      },
    },
    {
      // A coin's details, kept by cardafin as the token registry keeps them: no transaction, nothing to sign.
      method: "POST",
      path: "/assets/details",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["unit", "ticker", "description", "image", "url"]);
        const field = (key: string): { [k: string]: string | null } => {
          const v = b[key];
          if (v === undefined) return {};
          if (v !== null && typeof v !== "string") throw new CardafinError("INVALID_REQUEST", `${key} must be a string, or null for none`, { field: key });
          return { [key]: v };
        };
        return { status: 200, body: unwrap(await tokens().editDetails(session!, { unit: text(b, "unit")!, ...field("ticker"), ...field("description"), ...field("image"), ...field("url") })) };
      },
    },
    {
      // Your own sorting: put a token aside ("came unasked"), or keep it with your coins.
      method: "POST",
      path: "/assets/shelf",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["unit", "aside"]);
        if (typeof b["aside"] !== "boolean") throw new CardafinError("INVALID_REQUEST", "aside is true (put it aside) or false (keep it with your coins)", { field: "aside" });
        unwrap(await tokens().setShelf(session!, text(b, "unit")!, b["aside"]));
        return { status: 200, body: { ok: true } };
      },
    },
    {
      // One token, for anyone: the chain's word, its maker's details, what its policy allows.
      method: "GET",
      path: "/assets/info",
      access: "public",
      handler: async ({ query }) => {
        const unit = (query.get("unit") ?? "").toLowerCase();
        if (!/^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/.test(unit)) throw new CardafinError("INVALID_REQUEST", "pass ?unit= — a policy id (56 hex) and an asset name (hex, up to 32 bytes)", { field: "unit" });
        const info = await tokens().info(unit);
        if (!info) return { status: 404, body: { error: { code: "NOT_FOUND", message: "no such token on this network" } } };
        return { status: 200, body: info };
      },
    },
    {
      method: "GET",
      path: "/assets/fingerprint",
      access: "public",
      handler: ({ query }) => {
        const unit = (query.get("unit") ?? "").toLowerCase();
        if (!/^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/.test(unit)) throw new CardafinError("INVALID_REQUEST", "pass ?unit= — a policy id (56 hex) and an asset name (hex, up to 32 bytes)", { field: "unit" });
        return { status: 200, body: { unit, fingerprint: unitFingerprint(unit) } };
      },
    },
  ];
}
