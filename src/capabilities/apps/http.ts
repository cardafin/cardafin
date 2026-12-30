// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What other websites call. None of it is JSON-from-our-own-pages, so none
// of it fits the router: browser navigations, a form-encoded token endpoint,
// a REST API with its own keys, and the frames widgets are drawn in.
//
//   GET  /.well-known/openid-configuration      the discovery document
//   GET  /oauth/jwks                            the public signing keys
//   GET  /oauth/authorize                       → /signin, the consent page, or back with an error
//   POST /oauth/token                           code → tokens (id + secret, PKCE)
//   GET  /oauth/userinfo                        claims for an access token
//
//   GET  /api/v1/website                        } a website's server, with an API key:
//   GET  /api/v1/people/@username               }   Authorization: Bearer cfa_…
//   POST /api/v1/payments                       }
//   GET  /api/v1/payments, /api/v1/payments/<id>}
//
//   GET  /widgets.js                            the script a website includes
//   GET  /embed/pay|contract|token|signin       the frame a widget is drawn in
//   GET  /embed/<file>.mjs|.css                 what the frame loads
//   POST /embed/api/pay                         a pay button makes its request
//   GET  /embed/api/pay?r=…                     and asks how it stands
//   GET  /embed/api/website?client_id=…         a website's domain, for a button's label
//
// Nothing under /embed or /api reads the session cookie: a frame on someone
// else's page can show nothing private because it is never told anything
// private. Frames may be embedded (frame-ancestors); every other page this
// file serves may not.

import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { isCardafinError } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Clock } from "../../ports/clock.ts";
import type { Logger } from "../../ports/logger.ts";
import type { Session } from "../../ports/sessions.ts";
import type { CapabilityContext } from "../types.ts";
import { readSessionCookie } from "../types.ts";
import { appsServiceFor } from "./routes.ts";
import { createWebhookSender } from "./sender.ts";
import type { AppsService, OAuthAnswer, WebhookSender } from "./service.ts";

export type AppsHandlerOptions = {
  services?: Omit<CapabilityContext, "network" | "log" | "clock">;
  network: Network;
  log: Logger;
  clock: Clock;
  /**
   * This site's public address, the OpenID issuer: "https://cardafin.com".
   * A function for the dev console, which knows only the Host it was opened
   * as. Default: `services.siteUrl`. Without one, the sign-in endpoints answer 503.
   */
  issuer?: string | ((req: IncomingMessage) => string);
  /** Where the website's files are. */
  webDir?: string;
  /** How callbacks are sent. Default: over the network, refusing private addresses unless `allowPrivateCallbacks`. */
  send?: WebhookSender;
  /** DEVELOPMENT ONLY: let a callback go to localhost. */
  allowPrivateCallbacks?: boolean;
  /** Session cookies are Secure (the site is on https): read the `__Host-` cookie. Off for the dev console. */
  secureCookies?: boolean;
  /** How often due callbacks are sent and paid requests looked at again. 0: only when something happens (tests). */
  pumpEveryMs?: number;
};

export type AppsHandler = ((req: IncomingMessage, res: ServerResponse) => Promise<boolean>) & {
  /** Stop the timer. */
  close(): void;
  service(): AppsService | undefined;
};

const FRAME_KINDS = new Set(["pay", "contract", "token", "signin"]);
const EMBED_FILE = /^\/embed\/([a-z][a-z0-9-]{0,40}\.(?:mjs|css))$/;
const FORM_LIMIT = 16 * 1024;
const JSON_LIMIT = 16 * 1024;

const BASE_HEADERS: Record<string, string> = { "x-content-type-options": "nosniff", "referrer-policy": "no-referrer" };
/** Pages of ours a person acts on: never in a frame. */
const PAGE_HEADERS: Record<string, string> = {
  ...BASE_HEADERS,
  // The site's own policy (src/http/site.ts), and no form may post anywhere: the consent page answers through the API.
  "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "x-frame-options": "DENY",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin",
  "cache-control": "no-store",
};
/**
 * A widget's frame: may sit on another website's page (which ones: `ancestors`), and can do nothing but draw itself.
 * No inline script or style, no style="" attribute, nothing loaded from anywhere but here, no frames of its own.
 */
const frameHeaders = (ancestors: string): Record<string, string> => ({
  ...BASE_HEADERS,
  "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self'; style-src-attr 'none'; font-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors ${ancestors}; base-uri 'none'; form-action 'none'`,
  "cache-control": "no-store",
});

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function send(res: ServerResponse, status: number, headers: Record<string, string>, body: string | Buffer = ""): true {
  res.writeHead(status, headers);
  res.end(body);
  return true;
}

/** JSON is data, not a page: it loads nothing and sits in no frame. */
const JSON_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const json = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): true =>
  send(res, status, { ...BASE_HEADERS, "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "content-security-policy": JSON_CSP, ...headers }, JSON.stringify(body));

const apiError = (res: ServerResponse, status: number, code: string, message: string, headers: Record<string, string> = {}): true =>
  json(res, status, { error: { code, message } }, headers);

const oauth = (res: ServerResponse, answer: OAuthAnswer): true => json(res, answer.status, answer.body, answer.headers ?? {});

async function readBody(req: IncomingMessage, limit: number): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    total += (chunk as Buffer).length;
    if (total > limit) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function bearerOf(req: IncomingMessage): string | undefined {
  const header = req.headers.authorization;
  const m = typeof header === "string" ? /^Bearer +([A-Za-z0-9._~+/=-]{1,300})$/.exec(header) : null;
  return m?.[1];
}

/** HTTP Basic, as OAuth uses it: both halves form-encoded before the base64. */
function basicOf(req: IncomingMessage): { id: string; secret: string } | undefined | "malformed" {
  const header = req.headers.authorization;
  if (typeof header !== "string" || !/^Basic /i.test(header)) return undefined;
  try {
    const text = Buffer.from(header.slice(6).trim(), "base64").toString("utf8");
    const colon = text.indexOf(":");
    if (colon < 0) return "malformed";
    const decode = (s: string) => decodeURIComponent(s.replace(/\+/g, "%20"));
    return { id: decode(text.slice(0, colon)), secret: decode(text.slice(colon + 1)) };
  } catch {
    return "malformed";
  }
}

/** The page shown when a sign-in request cannot be trusted enough to send anyone anywhere. No script. */
function refusalPage(message: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in with Cardafin · cardafin</title><link rel="icon" href="/mark.svg" type="image/svg+xml">
<link rel="stylesheet" href="/app.css"><link rel="stylesheet" href="/pages/authorize.css"></head>
<body class="consent"><main class="consent-box"><a class="consent-brand" href="/">Cardafin</a>
<h1>This sign-in cannot go on</h1><p>${escapeHtml(message)}</p>
<p class="muted">Nothing was shared. Go back to the website and tell whoever runs it.</p></main></body></html>`;
}

export function createAppsHandler(opts: AppsHandlerOptions): AppsHandler {
  const webDir = opts.webDir ?? "web";
  let configured = false;
  const service = (): AppsService | undefined => {
    const s = opts.services ? appsServiceFor({ ...opts.services, network: opts.network, log: opts.log, clock: opts.clock }) : undefined;
    if (s && !configured) {
      s.setSender(opts.send ?? createWebhookSender({ allowPrivate: opts.allowPrivateCallbacks === true }));
      configured = true;
    }
    return s;
  };
  const issuerOf = (req: IncomingMessage): string | undefined => {
    const raw = typeof opts.issuer === "function" ? opts.issuer(req) : (opts.issuer ?? opts.services?.siteUrl);
    return raw ? raw.replace(/\/+$/, "") : undefined;
  };
  const ipOf = (req: IncomingMessage): string => req.socket.remoteAddress ?? "";
  // Now, not on the first request here: the router's routes share this service and may be called first.
  service();

  const every = opts.pumpEveryMs ?? 5000;
  let rounds = 0;
  const timer = every > 0
    ? setInterval(() => {
        const s = service();
        if (!s) return;
        rounds += 1;
        void s.pump().catch((error) => opts.log.error("websites: pump failed", { error: error instanceof Error ? error.message : String(error) }));
        if (rounds % 120 === 0) void s.sweep().catch(() => {});
      }, every)
    : undefined;
  timer?.unref();

  async function sessionOf(req: IncomingMessage): Promise<Session | undefined> {
    const token = readSessionCookie(req.headers.cookie, opts.secureCookies === true)?.token;
    if (!token || !opts.services?.sessions) return undefined;
    return opts.services.sessions.authenticate(token, opts.clock.now());
  }

  async function file(res: ServerResponse, name: string, type: string, headers: Record<string, string>): Promise<true> {
    try {
      return send(res, 200, { "content-type": type, ...headers }, await readFile(path.join(webDir, name)));
    } catch {
      return apiError(res, 404, "NOT_FOUND", "not found");
    }
  }

  // ---- OpenID Connect ---------------------------------------------------

  async function authorize(req: IncomingMessage, res: ServerResponse, url: URL, s: AppsService): Promise<true> {
    if (req.method !== "GET") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET" });
    const check = await s.checkAuthorize(url.searchParams);
    if (check.kind === "page") {
      opts.log.info("websites: authorize refused", { reason: check.reason });
      return send(res, 400, { ...PAGE_HEADERS, "content-type": "text/html; charset=utf-8" }, refusalPage(check.message));
    }
    const back = (location: string): true => send(res, 302, { ...BASE_HEADERS, location, "cache-control": "no-store" });
    if (check.kind === "back") return back(s.errorRedirect(check));
    const session = await sessionOf(req);
    const { redirectUri, state, prompt } = check.request;
    if (prompt === "none") {
      // No screen may be shown, and cardafin always shows one: say so.
      return back(s.errorRedirect({ kind: "back", redirectUri, state, error: session ? "interaction_required" : "login_required", description: "the person has to see this one" }));
    }
    if (!session) return back(`/signin?next=${encodeURIComponent(`${url.pathname}${url.search}`)}`);
    return file(res, "authorize.html", "text/html; charset=utf-8", PAGE_HEADERS);
  }

  async function token(req: IncomingMessage, res: ServerResponse, s: AppsService, issuer: string): Promise<true> {
    if (req.method !== "POST") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "POST" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded")) {
      return oauth(res, { status: 400, body: { error: "invalid_request", error_description: "send a form: Content-Type: application/x-www-form-urlencoded" } });
    }
    const body = await readBody(req, FORM_LIMIT);
    if (body === undefined) return oauth(res, { status: 413, body: { error: "invalid_request", error_description: "that is too much" } });
    const basic = basicOf(req);
    if (basic === "malformed") return oauth(res, { status: 401, body: { error: "invalid_client", error_description: "the Authorization header is not readable" }, headers: { "www-authenticate": 'Basic realm="cardafin", charset="UTF-8"' } });
    return oauth(res, await s.token(new URLSearchParams(body), basic, issuer, ipOf(req)));
  }

  // ---- the REST API for a website's server ------------------------------

  async function restApi(req: IncomingMessage, res: ServerResponse, url: URL, s: AppsService, issuer: string | undefined): Promise<true> {
    const who = await s.siteOfKey(bearerOf(req), ipOf(req));
    if ("refused" in who) {
      if (who.refused === "slow") return apiError(res, 429, "RATE_LIMITED", "too many requests: wait a minute", { "retry-after": "60" });
      return apiError(res, 401, "UNAUTHORIZED", who.refused === "missing" ? "send your key: Authorization: Bearer cfa_…" : "that key does not work", { "www-authenticate": "Bearer" });
    }
    const { client } = who;
    const rest = url.pathname.slice("/api/v1".length);
    const method = req.method ?? "GET";
    const site = issuer ?? "";

    if (rest === "/website" && method === "GET") return json(res, 200, { id: client.id, domain: client.domain });

    const person = /^\/people\/@?([A-Za-z0-9_]{1,30})$/.exec(rest);
    if (person && method === "GET") {
      const found = await s.publicProfile(person[1], site);
      return found ? json(res, 200, found) : apiError(res, 404, "NOT_FOUND", "there is nobody with that username");
    }

    const payView = (view: Awaited<ReturnType<AppsService["payment"]>>) => (view ? { ...view, payUrl: `${site}/apps/pay?r=${view.id}` } : view);
    if (rest === "/payments" && method === "POST") {
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return apiError(res, 415, "UNSUPPORTED_MEDIA_TYPE", "send JSON, with Content-Type: application/json");
      const text = await readBody(req, JSON_LIMIT);
      let body: unknown;
      try {
        body = text === undefined ? undefined : JSON.parse(text || "{}");
      } catch {
        body = undefined;
      }
      if (typeof body !== "object" || body === null || Array.isArray(body)) return apiError(res, 400, "INVALID_REQUEST", "the body is a JSON object: { amount, unit?, note?, reference? }");
      const b = body as Record<string, unknown>;
      const unknown = Object.keys(b).filter((k) => !["amount", "unit", "note", "reference"].includes(k));
      if (unknown.length) return apiError(res, 400, "INVALID_REQUEST", `unknown field(s): ${unknown.join(", ")}`);
      const made = await s.requestPayment({ client, amount: b["amount"], unit: b["unit"], note: b["note"], reference: b["reference"] });
      if (!made.ok) return json(res, 400, { error: made.error.toJSON() });
      return json(res, 201, payView(made.value));
    }
    if (rest === "/payments" && method === "GET") {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const list = await s.paymentsOf(client, Number.isInteger(limit) ? limit : 50);
      return json(res, 200, { payments: list.map(payView) });
    }
    const one = /^\/payments\/(pr_[A-Za-z0-9_-]{10,40})$/.exec(rest);
    if (one && method === "GET") {
      const view = await s.payment(one[1], client);
      return view ? json(res, 200, payView(view)) : apiError(res, 404, "NOT_FOUND", "this website has no such payment request");
    }
    return apiError(res, 404, "NOT_FOUND", "not found");
  }

  // ---- widgets ----------------------------------------------------------

  async function embed(req: IncomingMessage, res: ServerResponse, url: URL, s: AppsService | undefined): Promise<true> {
    const method = req.method ?? "GET";
    const p = url.pathname;

    if (p === "/embed/api/pay") {
      if (!s) return apiError(res, 503, "NOT_CONFIGURED", "payments are not set up on this server");
      if (method === "GET") {
        if (!(await s.allow(`pay-read:${ipOf(req)}`, 240, 60_000))) return apiError(res, 429, "RATE_LIMITED", "too many requests: wait a minute");
        const view = await s.payment(url.searchParams.get("r"));
        return view ? json(res, 200, view) : apiError(res, 404, "NOT_FOUND", "there is no such payment request");
      }
      if (method !== "POST") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET, POST" });
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return apiError(res, 415, "UNSUPPORTED_MEDIA_TYPE", "send JSON");
      if (!(await s.allow(`pay-make:${ipOf(req)}`, 30, 60_000))) return apiError(res, 429, "RATE_LIMITED", "too many payment requests: wait a minute");
      const text = await readBody(req, JSON_LIMIT);
      let b: Record<string, unknown> | undefined;
      try {
        const parsed: unknown = text === undefined ? undefined : JSON.parse(text || "{}");
        b = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : undefined;
      } catch {
        b = undefined;
      }
      if (!b) return apiError(res, 400, "INVALID_REQUEST", "the body is a JSON object");
      const made = await s.requestPayment({ to: b["to"], amount: b["amount"], unit: b["unit"], note: b["note"], reference: b["reference"], origin: b["origin"], clientId: b["clientId"] });
      return made.ok ? json(res, 201, made.value) : json(res, 400, { error: made.error.toJSON() });
    }

    if (method !== "GET" && method !== "HEAD") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET" });

    if (p === "/embed/api/website") {
      const site = await s?.websiteOf(url.searchParams.get("client_id"));
      return site ? json(res, 200, { id: site.id, domain: site.domain }) : apiError(res, 404, "NOT_FOUND", "cardafin does not know this website");
    }

    const asset = EMBED_FILE.exec(p)?.[1];
    if (asset) {
      return file(res, path.join("embed", asset), asset.endsWith(".css") ? "text/css; charset=utf-8" : "text/javascript; charset=utf-8", { ...BASE_HEADERS, "cache-control": "no-cache" });
    }

    const kind = p.slice("/embed/".length);
    if (!FRAME_KINDS.has(kind)) return apiError(res, 404, "NOT_FOUND", "not found");
    // A sign-in button belongs on its own website and nowhere else; the others may sit on any page.
    let ancestors = "http: https:";
    if (kind === "signin") {
      const site = await s?.websiteOf(url.searchParams.get("client-id"));
      ancestors = site ? site.origin : "'none'";
    }
    return file(res, "embed/frame.html", "text/html; charset=utf-8", frameHeaders(ancestors));
  }

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname;
    const ours = p === "/.well-known/openid-configuration" || p.startsWith("/oauth/") || p.startsWith("/api/v1/") || p === "/widgets.js" || p.startsWith("/embed/");
    if (!ours) return false;
    try {
      if (p === "/widgets.js") {
        if (req.method !== "GET" && req.method !== "HEAD") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET" });
        return await file(res, "widgets.js", "text/javascript; charset=utf-8", { ...BASE_HEADERS, "cache-control": "no-cache", "cross-origin-resource-policy": "cross-origin" });
      }
      const s = service();
      if (p.startsWith("/embed/")) return await embed(req, res, url, s);

      const issuer = issuerOf(req);
      if (!s) return apiError(res, 503, "NOT_CONFIGURED", "websites need a database, which this server was started without");
      if (p.startsWith("/api/v1/")) return await restApi(req, res, url, s, issuer);
      if (!issuer) return apiError(res, 503, "NOT_CONFIGURED", "this server does not know its own public address, so it cannot sign anyone in elsewhere");

      if (p === "/.well-known/openid-configuration") {
        if (req.method !== "GET") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET" });
        return json(res, 200, s.discovery(issuer), { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" });
      }
      if (p === "/oauth/jwks") {
        if (req.method !== "GET") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET" });
        return json(res, 200, await s.jwks(), { "cache-control": "public, max-age=300", "access-control-allow-origin": "*" });
      }
      if (p === "/oauth/authorize") return await authorize(req, res, url, s);
      if (p === "/oauth/token") return await token(req, res, s, issuer);
      if (p === "/oauth/userinfo") {
        if (req.method !== "GET" && req.method !== "POST") return apiError(res, 405, "METHOD_NOT_ALLOWED", "method not allowed", { allow: "GET, POST" });
        return oauth(res, await s.userinfo(bearerOf(req), issuer));
      }
      return apiError(res, 404, "NOT_FOUND", "not found");
    } catch (error) {
      if (isCardafinError(error)) return json(res, error.code === "NOT_CONFIGURED" ? 503 : 400, { error: error.toJSON() });
      // The message only: never the request, which may carry a secret.
      opts.log.error("websites: unhandled error", { path: p, error: error instanceof Error ? error.message : String(error) });
      if (!res.headersSent) return apiError(res, 500, "INTERNAL", "internal server error");
      res.end();
      return true;
    }
  };

  return Object.assign(handler, { close: () => { if (timer) clearInterval(timer); }, service });
}
