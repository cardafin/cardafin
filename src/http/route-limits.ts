// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How often a route may be called, decided in one place (as read-only.ts
// decides which routes send). Not every route: the ones that anyone may
// call without signing in and that cost something each time (a chain read,
// a row, a search), and the signed-in ones that touch other people (finding
// a payee, starting a payment, inviting someone by email) or add something
// the payment watcher must then follow for ever.
//
// Counted in the database (ports/limits.ts), so a limit is the same on
// every instance and survives a restart. Sign-in has limits of its own, in
// the sessions module; "Sign in with Cardafin" and the widgets, in apps.
//
// The numbers are generous: a person never meets them, a loop does.

export type RouteLimit = {
  /** Calls allowed in a window. */
  readonly max: number;
  readonly windowMs: number;
  /** Counted per client address, or per signed-in profile (per address when nobody is signed in). */
  readonly by: "client" | "profile";
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** "<METHOD> <path under /v1>" → its limit. */
export const ROUTE_LIMITS: ReadonlyMap<string, RouteLimit> = new Map<string, RouteLimit>([
  // Anyone may ask; each answer is a database or chain read.
  ["GET /profiles/public", { max: 240, windowMs: MINUTE, by: "client" }],
  ["GET /assets/info", { max: 300, windowMs: MINUTE, by: "client" }],
  ["GET /contracts/one", { max: 300, windowMs: MINUTE, by: "client" }],
  ["POST /contracts/simulate", { max: 60, windowMs: MINUTE, by: "client" }],
  ["GET /accounts/pools", { max: 120, windowMs: MINUTE, by: "client" }],
  ["GET /rates", { max: 300, windowMs: MINUTE, by: "client" }],
  ["GET /explorer/search", { max: 120, windowMs: MINUTE, by: "client" }],
  // Other people's names: enough to type one, not to list them all.
  ["GET /profiles/username/check", { max: 120, windowMs: MINUTE, by: "profile" }],
  ["GET /accounts/payees", { max: 120, windowMs: MINUTE, by: "profile" }],
  // Each of these takes something from another person: a one-time address of theirs, a place in their queue.
  ["POST /accounts/send/quote", { max: 60, windowMs: MINUTE, by: "profile" }],
  ["POST /accounts/pay-address", { max: 30, windowMs: MINUTE, by: "profile" }],
  // Asking somebody for a payment puts a line in front of them (and may email them); reading one by its link is open to anyone.
  ["POST /accounts/requests", { max: 20, windowMs: MINUTE, by: "profile" }],
  ["GET /accounts/requests/one", { max: 120, windowMs: MINUTE, by: "client" }],
  // An email leaves the building, to an address the caller chose.
  ["POST /accounts/book/invitations", { max: 30, windowMs: HOUR, by: "profile" }],
  ["POST /accounts/book/invitations/renew", { max: 30, windowMs: HOUR, by: "profile" }],
  // Anyone holding a token from an invitation email may say "no more": enough for a person, not for guessing tokens.
  ["POST /accounts/book/invitations/stop", { max: 30, windowMs: HOUR, by: "client" }],
  // Every account added is watched from then on, and looking one over costs many chain reads.
  ["POST /accounts/keys", { max: 60, windowMs: MINUTE, by: "profile" }],
  ["POST /accounts/wallets/connect", { max: 20, windowMs: MINUTE, by: "profile" }],
  ["POST /accounts/stake-accounts", { max: 60, windowMs: MINUTE, by: "profile" }],
]);

/** Every explorer route that is not named above: a chain read each. */
const EXPLORER: RouteLimit = { max: 600, windowMs: MINUTE, by: "client" };

/** The limit on a route, if it has one. `path` is under /v1, as a capability declares it. */
export function routeLimit(method: string, path: string): RouteLimit | undefined {
  return ROUTE_LIMITS.get(`${method} ${path}`) ?? (method === "GET" && path.startsWith("/explorer/") ? EXPLORER : undefined);
}
