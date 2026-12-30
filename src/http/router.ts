// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// createHttpHandler: a thin node:http surface over WalletService and
// TxService. No framework, no new dependencies — just a routing table, a
// bearer-auth gate and JSON in/out. See docs/ARCHITECTURE.md §1 and §9.
//
// Rules this file keeps:
//   * fail closed — an empty `apiKeys` list means every protected route is
//     refused with 503, never silently open.
//   * never log a request body. The one-line-per-request log
//     (`{ method, path, status, ms }`) is the only thing this module logs
//     about a request; everything else (plan summaries, receipts) is logged
//     by the services themselves, through the same redacting logger.
//   * bigints never reach `JSON.stringify` directly — `toJson` converts them
//     to decimal strings first, recursively.
//   * the in-memory `policies` map is process-lifetime only. There is no
//     registry: v1 expects the caller to keep the PolicyInfo JSON it got
//     back from `POST /v1/policies`, the same as the CLI's `policy.json`.

import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

import { validatePolicyId } from "../core/assets.ts";
import type { ErrorCode } from "../core/errors.ts";
import { CardafinError, isCardafinError } from "../core/errors.ts";
import { validateNativeScript } from "../core/native-script.ts";
import type { PolicyInfo } from "../core/plan.ts";
import type { Config } from "../config.ts";
import type {
  CapabilityContext,
  CapabilityModule,
  CapabilityResult,
  RouteAccess,
  SetCookie,
} from "../capabilities/types.ts";
import { readSessionCookie, SESSION_COOKIE, SESSION_TOKEN_PREFIX, sessionCookieName } from "../capabilities/types.ts";
import type { Session } from "../ports/sessions.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import { systemClock } from "../services/clock.ts";
import type { TxKind, TxService } from "../services/tx.ts";
import type { WalletService } from "../services/wallet.ts";
import { VERSION } from "../version.ts";
import { isSendingRoute, MAINNET_READ_ONLY, MAINNET_READ_ONLY_MESSAGE } from "./read-only.ts";
import type { RouteLimit } from "./route-limits.ts";
import { routeLimit } from "./route-limits.ts";

export type RouterDeps = {
  /**
   * The older machine surface: one wallet held by the server (the CLI's, and
   * the dev console's fake one). The hosted server holds no key and leaves
   * both out; its /v1/wallet/* and /v1/tx/* routes then answer 404.
   */
  wallet?: WalletService;
  tx?: TxService;
  config: Pick<Config, "network" | "apiKeys">;
  log: Logger;
  /**
   * In-memory policy registry, keyed by policyId. Optional: when omitted,
   * `createHttpHandler` keeps its own map for the life of the process.
   */
  policies?: Map<string, PolicyInfo>;
  /**
   * The capability modules to mount under /v1. Each one declares its own
   * paths in its own folder (see `src/capabilities/registry.ts`); this
   * module never names a capability or a capability path. Omitted means
   * none — the v1 surface below, and nothing else.
   */
  capabilities?: readonly CapabilityModule[];
  /** Injected so anything that expires is testable without sleeping. */
  clock?: Clock;
  /**
   * The ports user-facing modules need — database, mailer, session and
   * account stores — from the composition root (`src/http/services.ts`).
   * Without them those routes answer 503 NOT_CONFIGURED.
   */
  services?: Omit<CapabilityContext, "network" | "log" | "clock">;
  /** Mark session cookies `Secure`. On for anything served over HTTPS; off for the local console. */
  secureCookies?: boolean;
  /**
   * Mainnet, read-only: refuse every route that builds or submits a
   * transaction (see read-only.ts) with 403 MAINNET_READ_ONLY.
   */
  readOnly?: boolean;
  /**
   * What /v1/health reports besides the network and version: the database,
   * the chain reader, the mailer. `ok: false` in what it returns makes the
   * answer a 503.
   */
  health?: () => Promise<Record<string, unknown> & { ok?: boolean }>;
};

type Method = "GET" | "POST";

type RouteResult = { status: number; body: unknown };

/** The largest JSON body this surface will read. Beyond it: 413. */
const BODY_LIMIT_BYTES = 64 * 1024;

/** `account` is a CIP-1852 account index: a non-negative 31-bit integer. */
const MAX_ACCOUNT_INDEX = 2 ** 31 - 1;

// --- errors -----------------------------------------------------------

/**
 * An error carrying its own HTTP status and wire code, for failures that are
 * about the HTTP surface itself (auth, routing, body size, malformed JSON)
 * rather than a `CardafinError` from core or a service.
 */
class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly allow?: string;

  constructor(status: number, code: string, message: string, details?: unknown, allow?: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
    if (allow !== undefined) {
      this.allow = allow;
    }
  }
}

/** CardafinError code → HTTP status. See docs/ARCHITECTURE.md §9. */
function statusForCode(code: ErrorCode): number {
  switch (code) {
    case "INVALID_ADDRESS":
    case "WRONG_NETWORK":
    case "INVALID_AMOUNT":
    case "INVALID_ASSET_NAME":
    case "INVALID_POLICY_ID":
    case "INVALID_UNIT":
    case "INVALID_METADATA":
    case "INVALID_REQUEST":
    case "BELOW_MIN_ADA":
      return 400;
    case "INSUFFICIENT_FUNDS":
      return 402;
    case "INVALID_SIGNATURE":
    case "UNKNOWN_CHALLENGE":
    case "CHALLENGE_EXPIRED":
    case "WRONG_DOMAIN":
    case "NOT_SIGNED_IN":
    case "INVALID_CODE":
      return 401;
    case "CONFLICT":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "NOT_CONFIGURED":
      return 503;
    case "MAINNET_NOT_CONFIRMED":
      return 403;
    case "NOT_IMPLEMENTED":
      return 501;
    case "PROVIDER_ERROR":
      return 502;
  }
}

type ErrorBody = { error: { code: string; message: string; details?: unknown } };

/**
 * Turn whatever a handler threw into a status + JSON body. An error this
 * module and core do not know about is a 500 with a generic message — never
 * the stack, never the raw error text in the response — logged server-side
 * through the redacting logger instead.
 */
function mapError(e: unknown, log: Logger): { status: number; body: ErrorBody } {
  if (e instanceof HttpError) {
    return {
      status: e.status,
      body: {
        error:
          e.details === undefined
            ? { code: e.code, message: e.message }
            : { code: e.code, message: e.message, details: e.details },
      },
    };
  }
  if (isCardafinError(e)) {
    // A unique-key conflict that no module turned into words of its own still carries the database's
    // table and column names (ports/database.ts): those stay here.
    const details = e.details as { table?: unknown; columns?: unknown } | undefined;
    if (e.code === "CONFLICT" && details && typeof details === "object" && "table" in details && "columns" in details) {
      return { status: 409, body: { error: { code: e.code, message: e.message } } };
    }
    return { status: statusForCode(e.code), body: { error: e.toJSON() } };
  }
  log.error("unhandled error in HTTP handler", { error: e });
  return { status: 500, body: { error: { code: "INTERNAL", message: "internal server error" } } };
}

// --- JSON helpers -------------------------------------------------------

/**
 * Recursively replace every `bigint` with its decimal string, since
 * `JSON.stringify` cannot serialise one. Everything else passes through
 * unchanged, including `undefined` entries in objects (dropped by
 * `JSON.stringify` as usual) and arrays (mapped in place).
 */
export function toJson(value: unknown): unknown {
  if (typeof value === "bigint") {
    return value.toString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJson(item));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = toJson(item);
    }
    return out;
  }
  return value;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(toJson(body)));
}

// --- auth -----------------------------------------------------------------

/**
 * Fail closed: no configured keys means no protected route runs, ever — a
 * misconfigured deployment refuses traffic instead of serving it
 * unauthenticated. A configured key must match exactly, length included, so
 * the comparison is `crypto.timingSafeEqual` on equal-length buffers only.
 */
function requireAuth(req: IncomingMessage, apiKeys: readonly string[]): void {
  if (apiKeys.length === 0) {
    throw new HttpError(503, "NO_API_KEYS", "set CARDAFIN_API_KEYS");
  }
  const header = req.headers.authorization;
  const match = typeof header === "string" ? /^Bearer (.+)$/.exec(header) : null;
  if (!match) {
    throw new HttpError(401, "UNAUTHORIZED", "missing or malformed Authorization header");
  }
  const provided = Buffer.from(match[1] ?? "", "utf8");
  let matched = false;
  for (const key of apiKeys) {
    const configured = Buffer.from(key, "utf8");
    if (configured.length === provided.length && timingSafeEqual(configured, provided)) {
      matched = true;
    }
  }
  if (!matched) {
    throw new HttpError(401, "UNAUTHORIZED", "invalid API key");
  }
}

// --- body / query parsing --------------------------------------------------

function readBody(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let failed = false;
    req.on("data", (chunk: Buffer) => {
      if (failed) {
        return;
      }
      total += chunk.length;
      if (total > limitBytes) {
        failed = true;
        // Do not `req.destroy()`: on HTTP/1.1 the request and response share
        // one socket, and destroying it would drop the 413 response too.
        // Just stop buffering and let the rest of the body drain unread.
        reject(
          new HttpError(413, "PAYLOAD_TOO_LARGE", `request body exceeds ${limitBytes} bytes`),
        );
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!failed) {
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!failed) {
        failed = true;
        reject(err);
      }
    });
  });
}

/** How deep a JSON body may nest. Nothing this API reads is deeper than a handful of levels. */
export const JSON_MAX_DEPTH = 32;

/**
 * Is `value` nested no deeper than `max`? Walked with a list, not by calling
 * itself: the point is to turn away a body made of ten thousand brackets
 * before some validator recurses into it.
 */
export function withinDepth(value: unknown, max: number): boolean {
  let level: unknown[] = [value];
  for (let depth = 0; level.length > 0; depth += 1) {
    if (depth > max) return false;
    const next: unknown[] = [];
    for (const item of level) {
      if (item !== null && typeof item === "object") {
        for (const child of Array.isArray(item) ? item : Object.values(item)) {
          if (child !== null && typeof child === "object") next.push(child);
        }
      }
    }
    level = next;
  }
  return true;
}

/** Empty body reads as `{}`, so an endpoint with no required fields works. */
function parseJsonBody(buf: Buffer): unknown {
  if (buf.length === 0) {
    return {};
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(buf.toString("utf8"));
  } catch {
    // Also where a body nested deeper than the parser's own stack ends up.
    throw new HttpError(400, "INVALID_REQUEST", "invalid JSON body");
  }
  if (!withinDepth(parsed, JSON_MAX_DEPTH)) {
    throw new HttpError(400, "INVALID_REQUEST", `the JSON body is nested more than ${JSON_MAX_DEPTH} levels deep`);
  }
  return parsed;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fieldOf(value: unknown, key: string): unknown {
  return isPlainRecord(value) ? value[key] : undefined;
}

/**
 * Split request-level fields (`account`, `dryRun`, `policy`) out of a body
 * before it reaches a core `validate*` function — those reject any field
 * they do not recognise, and none of them know about HTTP-layer concerns.
 */
function extractFields(
  body: unknown,
  keys: readonly string[],
): { rest: unknown; extracted: Record<string, unknown> } {
  if (!isPlainRecord(body)) {
    return { rest: body, extracted: {} };
  }
  const rest: Record<string, unknown> = {};
  const extracted: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(body)) {
    if (keys.includes(key)) {
      extracted[key] = item;
    } else {
      rest[key] = item;
    }
  }
  return { rest, extracted };
}

/** Accepts `undefined`/`null` (→ account 0), a safe-integer `number`, or a
 *  digits-only `string`. Anything else — negative, fractional, too big,
 *  non-numeric — is a 400. */
function parseAccountValue(raw: unknown): number {
  if (raw === undefined || raw === null) {
    return 0;
  }
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 0 && raw <= MAX_ACCOUNT_INDEX) {
    return raw;
  }
  if (typeof raw === "string" && /^\d+$/.test(raw)) {
    const n = Number(raw);
    if (Number.isSafeInteger(n) && n <= MAX_ACCOUNT_INDEX) {
      return n;
    }
  }
  throw new HttpError(
    400,
    "INVALID_REQUEST",
    `\`account\` must be a non-negative integer ≤ ${MAX_ACCOUNT_INDEX}`,
  );
}

function resolveDryRun(url: URL, extracted: Record<string, unknown>): boolean {
  const q = url.searchParams.get("dryRun");
  return q === "1" || q === "true" || extracted.dryRun === true;
}

/**
 * Validate a `policy` object the same way `cli.ts`'s `loadPolicy` validates
 * one read off disk: trust nothing, check the policy id's shape and the
 * native script's structure before handing it to `TxService.mint`.
 */
function coercePolicyInfo(raw: unknown): PolicyInfo {
  if (!isPlainRecord(raw)) {
    throw new CardafinError("INVALID_REQUEST", "`policy` must be a PolicyInfo object");
  }
  const policyId = validatePolicyId(String(raw.policyId ?? ""));
  if (!policyId.ok) {
    throw policyId.error;
  }
  const script = validateNativeScript(raw.script);
  if (!script.ok) {
    throw script.error;
  }
  const keyHash = typeof raw.keyHash === "string" ? raw.keyHash : "";
  const policy: PolicyInfo = { policyId: policyId.value, script: script.value, keyHash };
  if (typeof raw.lockBeforeSlot === "number") {
    policy.lockBeforeSlot = raw.lockBeforeSlot;
  }
  return policy;
}

// --- route handlers ---------------------------------------------------

type Ctx = { req: IncomingMessage; url: URL; deps: RouterDeps; policies: Map<string, PolicyInfo> };

/** The machine surface with a server-held wallet, where there is one. */
type MachineCtx = Ctx & { deps: RouterDeps & { wallet: WalletService; tx: TxService } };

async function handleHealth(ctx: Ctx): Promise<RouteResult> {
  const base = { ok: true, network: ctx.deps.config.network, version: VERSION, ...(ctx.deps.readOnly ? { readOnly: true } : {}) };
  if (!ctx.deps.health) return { status: 200, body: base };
  let parts: Record<string, unknown> & { ok?: boolean };
  try {
    parts = await ctx.deps.health();
  } catch {
    parts = { ok: false };
  }
  const ok = parts.ok !== false;
  return { status: ok ? 200 : 503, body: { ...base, ...parts, ok } };
}

async function handleWalletAddress(ctx: MachineCtx): Promise<RouteResult> {
  const account = parseAccountValue(ctx.url.searchParams.get("account"));
  const info = await ctx.deps.wallet.address(account);
  return { status: 200, body: info };
}

/** `address` wins when given; otherwise the service's own wallet at `account` (default 0). */
async function resolveAddress(ctx: MachineCtx): Promise<string> {
  const address = ctx.url.searchParams.get("address");
  if (address !== null && address !== "") {
    return address;
  }
  const account = parseAccountValue(ctx.url.searchParams.get("account"));
  return (await ctx.deps.wallet.address(account)).address;
}

async function handleWalletBalance(ctx: MachineCtx): Promise<RouteResult> {
  const address = await resolveAddress(ctx);
  const report = await ctx.deps.wallet.balance(address);
  return { status: 200, body: report };
}

async function handleWalletUtxos(ctx: MachineCtx): Promise<RouteResult> {
  const address = await resolveAddress(ctx);
  const utxos = await ctx.deps.wallet.utxos(address);
  return { status: 200, body: { utxos } };
}

/**
 * Never logs the body: `mnemonic` is read straight off the parsed JSON and
 * handed to `WalletService.restore`, and nothing about this request reaches
 * `deps.log` except the one-line `{ method, path, status, ms }` the main
 * dispatcher writes for every request.
 */
async function handleWalletRestore(ctx: MachineCtx): Promise<RouteResult> {
  const body = parseJsonBody(await readBody(ctx.req, BODY_LIMIT_BYTES));
  const mnemonic = fieldOf(body, "mnemonic");
  if (typeof mnemonic !== "string") {
    throw new CardafinError("INVALID_REQUEST", "`mnemonic` must be a string");
  }
  const account = parseAccountValue(fieldOf(body, "account"));
  const info = await ctx.deps.wallet.restore(mnemonic, account);
  return { status: 200, body: info };
}

async function handleSendAda(ctx: MachineCtx): Promise<RouteResult> {
  const body = parseJsonBody(await readBody(ctx.req, BODY_LIMIT_BYTES));
  const { rest, extracted } = extractFields(body, ["account", "dryRun"]);
  const account = parseAccountValue(extracted.account);
  if (resolveDryRun(ctx.url, extracted)) {
    return { status: 200, body: await ctx.deps.tx.preview("send-ada", rest, account) };
  }
  const receipt = await ctx.deps.tx.sendAda(rest, account);
  return { status: 200, body: { receipt } };
}

async function handleSendTokens(ctx: MachineCtx): Promise<RouteResult> {
  const body = parseJsonBody(await readBody(ctx.req, BODY_LIMIT_BYTES));
  const { rest, extracted } = extractFields(body, ["account", "dryRun"]);
  const account = parseAccountValue(extracted.account);
  if (resolveDryRun(ctx.url, extracted)) {
    return { status: 200, body: await ctx.deps.tx.preview("send-tokens", rest, account) };
  }
  const receipt = await ctx.deps.tx.sendTokens(rest, account);
  return { status: 200, body: { receipt } };
}

/**
 * No `POST /v1/wallet/create`: minting a mnemonic through an HTTP call and
 * handing it back in the response body is a footgun (it will end up in an
 * access log, a proxy, a browser history, somewhere). Generate one offline
 * with `cli wallet new` instead and restore it through `/v1/wallet/restore`.
 */
async function handleCreatePolicy(ctx: MachineCtx): Promise<RouteResult> {
  const body = parseJsonBody(await readBody(ctx.req, BODY_LIMIT_BYTES));
  const { rest, extracted } = extractFields(body, ["account"]);
  const account = parseAccountValue(extracted.account);
  const policy = await ctx.deps.tx.createPolicy(rest, account);
  ctx.policies.set(policy.policyId, policy);
  return { status: 200, body: policy };
}

async function handleMint(ctx: MachineCtx): Promise<RouteResult> {
  const body = parseJsonBody(await readBody(ctx.req, BODY_LIMIT_BYTES));
  const { rest, extracted } = extractFields(body, ["account", "policy", "dryRun"]);
  const account = parseAccountValue(extracted.account);

  let policy: PolicyInfo | undefined;
  if (extracted.policy !== undefined) {
    policy = coercePolicyInfo(extracted.policy);
  } else {
    const policyId = fieldOf(rest, "policyId");
    policy = typeof policyId === "string" ? ctx.policies.get(policyId) : undefined;
  }
  if (policy === undefined) {
    throw new CardafinError("INVALID_REQUEST", "unknown policyId; pass the policy object");
  }

  if (resolveDryRun(ctx.url, extracted)) {
    const kind: TxKind = "mint";
    return { status: 200, body: await ctx.deps.tx.preview(kind, rest, account, policy) };
  }
  const receipt = await ctx.deps.tx.mint(rest, policy, account);
  return { status: 200, body: { receipt } };
}

// --- dispatch ---------------------------------------------------------

type RouteTable = Partial<Record<Method, (ctx: MachineCtx) => Promise<RouteResult> | RouteResult>>;

const PROTECTED_ROUTES: Record<string, RouteTable> = {
  "/v1/wallet/address": { GET: handleWalletAddress },
  "/v1/wallet/balance": { GET: handleWalletBalance },
  "/v1/wallet/utxos": { GET: handleWalletUtxos },
  "/v1/wallet/restore": { POST: handleWalletRestore },
  "/v1/tx/send-ada": { POST: handleSendAda },
  "/v1/policies": { POST: handleCreatePolicy },
  "/v1/tx/mint": { POST: handleMint },
  "/v1/tx/send-tokens": { POST: handleSendTokens },
};

/** The paths this module serves itself, exported so `registry.test.ts` can
 *  check that no capability shadows one. */
export const CORE_V1_PATHS: readonly string[] = ["/v1/health", ...Object.keys(PROTECTED_ROUTES)];

/**
 * Mount a capability's declared routes. A handler gets the parsed body and
 * the query string and nothing else — auth, body limits and error mapping
 * stay here, so a capability needs no HTTP server to test. A path that
 * collides with a v1 route or another capability throws at construction
 * rather than being silently shadowed.
 */
type MountedRoute = {
  access: RouteAccess;
  /** Builds or submits a transaction: refused on a read-only Mainnet. */
  sends: boolean;
  /** How often it may be called (route-limits.ts), and the name the count is kept under. */
  limit?: RouteLimit & { name: string };
  run: (c: Ctx, session: Session | undefined) => Promise<CapabilityResult>;
};

function mountCapabilities(
  capabilities: readonly CapabilityModule[],
  ctx: CapabilityContext,
): Record<string, Partial<Record<Method, MountedRoute>>> {
  const mounted: Record<string, Partial<Record<Method, MountedRoute>>> = {};

  for (const capability of capabilities) {
    for (const route of capability.routes(ctx)) {
      const path = `/v1${route.path}`;
      if (PROTECTED_ROUTES[path] !== undefined || path === "/v1/health") {
        throw new Error(`capability "${capability.name}" shadows the v1 route ${path}`);
      }
      const table = (mounted[path] ??= {});
      if (table[route.method] !== undefined) {
        throw new Error(`two capabilities claim ${route.method} ${path}`);
      }
      table[route.method] = {
        access: route.access ?? "api-key",
        sends: isSendingRoute(route.method, route.path, route.sends === true),
        ...(routeLimit(route.method, route.path) ? { limit: { ...routeLimit(route.method, route.path)!, name: `${route.method} ${route.path}` } } : {}),
        run: async (c, session) => {
          const body =
            c.req.method === "POST" ? parseJsonBody(await readBody(c.req, BODY_LIMIT_BYTES)) : {};
          return await route.handler({
            body,
            query: c.url.searchParams,
            ...(session ? { session } : {}),
            client: {
              ip: c.req.socket.remoteAddress ?? "",
              userAgent: String(c.req.headers["user-agent"] ?? ""),
              host: String(c.req.headers.host ?? ""),
            },
          });
        },
      };
    }
  }

  return mounted;
}

// --- user-facing routes: sessions, cookies, browser checks -------------------

/**
 * The session token from `Authorization: Bearer cfs_…` (app) or the cookie (web).
 * `legacy` is true when it came in the cookie's old name on a server whose cookies
 * are now `__Host-` ones: the caller then hands the same token back under the new name.
 */
function sessionToken(req: IncomingMessage, secure: boolean): { token: string; legacy: boolean } | undefined {
  const auth = req.headers.authorization;
  if (typeof auth === "string" && auth.startsWith(`Bearer ${SESSION_TOKEN_PREFIX}`)) {
    return { token: auth.slice("Bearer ".length), legacy: false };
  }
  return readSessionCookie(req.headers.cookie, secure);
}

/**
 * A cookie is sent by the browser on its own, so a POST that relies on one
 * must come from our own pages: JSON only (a cross-site form cannot send
 * that without a CORS preflight), and if the browser says where it came
 * from, that must be here.
 */
const EXTENSION_SCHEMES = new Set(["chrome-extension:", "moz-extension:", "safari-web-extension:"]);

const LOCAL_HOSTNAMES = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Exported for its test. `secure`: this server's cookies are Secure, so its
 * own pages are on https — a page on plain http with the same host name is
 * not one of them (except on localhost, where there is no https to be on).
 */
export function checkBrowserPost(req: IncomingMessage, secure = false): void {
  const type = String(req.headers["content-type"] ?? "");
  if (!/^application\/json\s*(;|$)/i.test(type)) {
    throw new HttpError(415, "UNSUPPORTED_MEDIA_TYPE", "send JSON, with Content-Type: application/json");
  }
  const origin = req.headers.origin;
  if (typeof origin === "string" && origin !== "") {
    let host = "";
    let protocol = "";
    let hostname = "";
    try {
      ({ host, protocol, hostname } = new URL(origin));
    } catch {
      host = "";
    }
    // A browser extension (the Cardafin Wallet) calls from its own origin. A web
    // page cannot send one of these Origin values, so this opens nothing to
    // cross-site requests; an extension able to reach this host can already
    // make any request it likes.
    if (EXTENSION_SCHEMES.has(protocol)) {
      return;
    }
    if (host === "" || host !== req.headers.host) {
      throw new HttpError(403, "FORBIDDEN_ORIGIN", "cross-site requests are not accepted here");
    }
    if (secure && protocol !== "https:" && !LOCAL_HOSTNAMES.has(hostname)) {
      throw new HttpError(403, "FORBIDDEN_ORIGIN", "cross-site requests are not accepted here");
    }
  }
  // What the browser itself says about where the request came from; a page cannot set or remove it.
  // "same-site" is a sibling subdomain, which is not this site. A request with no such header and
  // no Origin is not a browser's: it carries no cookie the person did not hand it.
  const site = req.headers["sec-fetch-site"];
  if (typeof site === "string" && site !== "" && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "FORBIDDEN_ORIGIN", "cross-site requests are not accepted here");
  }
}

function serializeOne(name: string, value: string, maxAgeSeconds: number, secure: boolean): string {
  // No Domain, ever: the cookie belongs to this host alone (and `__Host-` requires it).
  return [`${name}=${value}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`, ...(secure ? ["Secure"] : [])].join("; ");
}

/**
 * A capability's cookie, as Set-Cookie lines. The session cookie is set under
 * the name that fits the connection (`__Host-cardafin_session` over https);
 * and whenever it is set or cleared there, the cookie's old name is cleared
 * with it, so a browser never keeps two.
 */
export function serializeCookie(cookie: SetCookie, secure: boolean): string[] {
  if (cookie.name !== SESSION_COOKIE) return [serializeOne(cookie.name, cookie.value, cookie.maxAgeSeconds, secure)];
  const lines = [serializeOne(sessionCookieName(secure), cookie.value, cookie.maxAgeSeconds, secure)];
  if (secure) lines.push(serializeOne(SESSION_COOKIE, "", 0, secure));
  return lines;
}

export function createHttpHandler(
  deps: RouterDeps,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const policies = deps.policies ?? new Map<string, PolicyInfo>();
  const clock = deps.clock ?? systemClock;
  const capabilityRoutes = mountCapabilities(deps.capabilities ?? [], {
    ...deps.services,
    network: deps.config.network,
    log: deps.log,
    clock,
  });
  const authenticator = deps.services?.sessions;

  return async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const start = Date.now();
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = (req.method ?? "GET") as Method;
    let status = 500;

    try {
      if (path === "/v1/health" && method === "GET") {
        const result = await handleHealth({ req, url, deps, policies });
        status = result.status;
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, result.status, result.body);
        return;
      }

      const capabilityTable = capabilityRoutes[path];
      const userRoute = capabilityTable?.[method];
      // Mainnet, read-only: nothing that builds or submits a transaction is reachable — decided here,
      // before the session is looked at or the body is read, for every kind of route alike.
      if (deps.readOnly && (userRoute?.sends || (path.startsWith("/v1/") && isSendingRoute(method, path.slice("/v1".length))))) {
        throw new HttpError(403, MAINNET_READ_ONLY, MAINNET_READ_ONLY_MESSAGE);
      }
      if (userRoute && userRoute.access !== "api-key") {
        // People, not machines: no API key; a session if there is one.
        const secure = deps.secureCookies === true;
        if (method === "POST") {
          checkBrowserPost(req, secure);
        }
        const presented = sessionToken(req, secure);
        const now = clock.now();
        const session = presented && authenticator ? await authenticator.authenticate(presented.token, now) : undefined;
        if (userRoute.access === "session" && !session) {
          throw new CardafinError("NOT_SIGNED_IN", "sign in first");
        }
        // Counted in the database, so the same on every instance. The dev console (the one place with a fixed
        // sign-in code) is one person on one machine, and every journey comes from 127.0.0.1: not counted there.
        const limits = deps.services?.limits;
        if (userRoute.limit && limits && deps.services?.devEmailCode === undefined) {
          const who = userRoute.limit.by === "profile" && session ? `profile:${session.accountId}` : `client:${req.socket.remoteAddress ?? ""}`;
          if (!(await limits.take(`route:${userRoute.limit.name}:${who}`, userRoute.limit.max, userRoute.limit.windowMs, now))) {
            res.setHeader("Retry-After", String(Math.ceil(userRoute.limit.windowMs / 1000)));
            throw new CardafinError("RATE_LIMITED", "too many requests; wait a little and try again");
          }
        }
        const result = await userRoute.run({ req, url, deps, policies }, session);
        status = result.status;
        const setCookies = (result.cookies ?? []).flatMap((c) => serializeCookie(c, secure));
        // Signed in before the cookie was renamed: the same session, handed back under the `__Host-`
        // name for the time it has left, and the old name cleared. Unless this very answer signs in or out.
        if (session && presented?.legacy && !(result.cookies ?? []).some((c) => c.name === SESSION_COOKIE)) {
          setCookies.push(...serializeCookie({ name: SESSION_COOKIE, value: presented.token, maxAgeSeconds: (session.expiresAt - now) / 1000 }, secure));
        }
        if (setCookies.length) {
          res.setHeader("Set-Cookie", setCookies);
        }
        res.setHeader("Cache-Control", "no-store");
        sendJson(res, result.status, result.body);
        return;
      }

      // With no machine surface and no such capability route there is nothing here to protect: say so, rather than ask for a key.
      if (!deps.wallet && !capabilityTable) {
        throw new HttpError(404, "NOT_FOUND", "not found");
      }
      requireAuth(req, deps.config.apiKeys);

      // Without a server-held wallet the older machine surface is simply not there.
      const machine = deps.wallet && deps.tx ? { wallet: deps.wallet, tx: deps.tx } : undefined;
      const coreTable = machine ? PROTECTED_ROUTES[path] : undefined;
      const methods = coreTable ? Object.keys(coreTable) : Object.keys(capabilityTable ?? {});
      if (!coreTable && !capabilityTable) {
        throw new HttpError(404, "NOT_FOUND", "not found");
      }
      const coreRoute = coreTable?.[method];
      const machineRoute = capabilityTable?.[method];
      if (!coreRoute && !machineRoute) {
        throw new HttpError(405, "METHOD_NOT_ALLOWED", "method not allowed", undefined, methods.join(", "));
      }

      const result = coreRoute
        ? await coreRoute({ req, url, deps: { ...deps, ...machine! }, policies })
        : await machineRoute!.run({ req, url, deps, policies }, undefined);
      status = result.status;
      sendJson(res, result.status, result.body);
    } catch (e) {
      const mapped = mapError(e, deps.log);
      status = mapped.status;
      if (e instanceof HttpError && e.allow !== undefined) {
        res.setHeader("Allow", e.allow);
      }
      sendJson(res, mapped.status, mapped.body);
    } finally {
      // Path only, never the query string's values and never the body —
      // an address can ride along in `?address=`, which is fine, but
      // nothing here depends on that staying true.
      deps.log.info("request", { method: req.method ?? "GET", path, status, ms: Date.now() - start });
    }
  };
}
