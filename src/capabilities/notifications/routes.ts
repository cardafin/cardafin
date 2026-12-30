// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How a profile hears about payments: its settings, and the payments the
// watcher has recorded for it. All of it needs a session.

import { LOVELACE, nativeAssetsOf } from "../../core/assets.ts";
import { CardafinError } from "../../core/errors.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { PaymentEvent } from "../../ports/payment-events.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { lineText, walletText } from "./message.ts";
import type { NotifySettings } from "./store.ts";
import { SqlNotificationStore, toPaymentEvent } from "./store.ts";

/** The most a minimum can be: more ADA than exists. */
const MAX_MIN_LOVELACE = 45_000_000_000_000_000n;
const MAX_WALLETS = 200;

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CardafinError("INVALID_REQUEST", "body must be a JSON object");
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) throw new CardafinError("INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`, { allowed });
  return body as Record<string, unknown>;
}

const settingsView = (s: NotifySettings) => ({ email: s.email, minLovelace: s.minLovelace.toString(), wallets: s.wallets });

export function notificationsRoutes(ctx: CapabilityContext): CapabilityRoute[] {
  let made: SqlNotificationStore | undefined;
  const store = (): SqlNotificationStore => {
    if (!made && ctx.db) made = new SqlNotificationStore(ctx.db);
    if (!made) throw new CardafinError("NOT_CONFIGURED", "notifications need a database, which this server was started without");
    return made;
  };
  /** The profile's email: where payment emails go. Shown to its owner only. */
  const emailOf = async (accountId: string): Promise<string | null> => {
    const account = ctx.accounts ? await ctx.accounts.get(accountId) : undefined;
    const ref = account?.credentials.map((c) => c.ref).find((r) => r.kind === "email");
    return ref?.email ?? null;
  };
  const describe = async (events: readonly PaymentEvent[]): Promise<Map<string, AssetInfo>> => {
    const units = [...new Set(events.flatMap((e) => Object.keys(nativeAssetsOf(e.assets))))];
    if (units.length === 0 || !ctx.chain) return new Map();
    try {
      return await ctx.chain.assets.describe(units);
    } catch {
      return new Map();
    }
  };

  return [
    {
      method: "GET",
      path: "/notifications/settings",
      access: "session",
      handler: async ({ session }) => ({
        status: 200,
        body: {
          settings: settingsView(await store().settings(session!.accountId)),
          emailTo: await emailOf(session!.accountId),
          /** False where the server has no chain reader or no mailer: the page says so instead of promising. */
          watching: ctx.chain !== undefined,
          canEmail: ctx.mailer !== undefined,
        },
      }),
    },
    {
      method: "POST",
      path: "/notifications/settings",
      access: "session",
      handler: async ({ session, body }) => {
        const b = closed(body, ["email", "minLovelace", "wallets"]);
        const current = await store().settings(session!.accountId);
        let { email, minLovelace, wallets } = current;
        if (b["email"] !== undefined) {
          if (typeof b["email"] !== "boolean") throw new CardafinError("INVALID_REQUEST", "email must be true or false", { field: "email" });
          email = b["email"];
        }
        if (b["minLovelace"] !== undefined) {
          const raw = b["minLovelace"];
          if (typeof raw !== "string" || !/^[0-9]{1,20}$/.test(raw) || BigInt(raw) > MAX_MIN_LOVELACE) {
            throw new CardafinError("INVALID_AMOUNT", "minLovelace is a whole number of lovelace, as a string", { field: "minLovelace" });
          }
          minLovelace = BigInt(raw);
        }
        if (b["wallets"] !== undefined) {
          const raw = b["wallets"];
          if (raw === "all") wallets = "all";
          else if (Array.isArray(raw) && raw.length <= MAX_WALLETS && raw.every((w) => typeof w === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(w))) wallets = [...new Set(raw as string[])];
          else throw new CardafinError("INVALID_REQUEST", 'wallets is "all" or a list of wallet ids', { field: "wallets" });
        }
        const saved = await store().saveSettings({ ownerId: session!.accountId, email, minLovelace, wallets }, ctx.clock.now());
        return { status: 200, body: { settings: settingsView(saved) } };
      },
    },
    {
      method: "GET",
      path: "/notifications/events",
      access: "session",
      handler: async ({ session, query }) => {
        const raw = query.get("since");
        if (raw !== null && !/^[0-9]{1,16}$/.test(raw)) throw new CardafinError("INVALID_REQUEST", "since is a cursor from an earlier answer (milliseconds)", { field: "since" });
        const since = raw === null ? 0 : Number(raw);
        const events = (await store().list(session!.accountId, { since, limit: 50 })).map((e) => toPaymentEvent(e, ctx.network));
        const info = await describe(events);
        return {
          status: 200,
          body: {
            items: events.map((e) => ({
              id: e.id,
              phase: e.phase,
              at: e.at,
              seenAt: e.seenAt,
              txHash: e.txHash,
              assets: e.assets,
              lovelace: e.assets[LOVELACE] ?? 0n,
              from: e.from.username ? `@${e.from.username}` : e.from.address,
              wallet: e.wallet,
              walletText: walletText(e),
              note: e.note,
              text: lineText(e, info),
              href: e.href,
            })),
            cursor: events.reduce((max, e) => Math.max(max, e.seenAt), since),
          },
        };
      },
    },
  ];
}
