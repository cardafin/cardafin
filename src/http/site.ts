// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The public website, as `npm run serve` serves it: everything in web/
// except what is on the deny list below — the development-only pages, the
// drafts, the tests, and what is left of the previous design. A new page
// needs no entry here; a file that must never be published needs one.
//
// Same origin as the API on purpose: the session cookie is SameSite=Lax and
// the sign-in POSTs must come from this origin (router.ts checks).
//
// Routing is the dev server's: "/" is index.html, "/send" is send.html,
// "/@name" is the public profile page, "/apps/yours/<domain>" the page for
// one of your own websites.

import { readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

/**
 * Pages for developing cardafin, never for the people using it: the test
 * network's harness, the test inbox, the design system's own page.
 */
export const DEV_ONLY_FILES: ReadonlySet<string> = new Set(["/testnet.html", "/testnet.mjs", "/pages/testnet.css", "/inbox.html", "/inbox.mjs", "/design.html", "/pages/design.mjs"]);

/**
 * The test inbox page, served only with the dev tools on (CARDAFIN_DEV_TOOLS=1,
 * test networks only). It is drawn in the current design (app.css, shell.mjs),
 * so it needs nothing of the previous one.
 */
export const DEV_TOOLS_FILES: ReadonlySet<string> = new Set(["/inbox.html", "/inbox.mjs"]);

/**
 * The previous design's files that no page of the new one loads. Listed one
 * by one, so that taking a file off this list is a decision. site.test.ts
 * fails if a published page still needs one of them, or one that is gone.
 */
export const OLD_DESIGN_FILES: ReadonlySet<string> = new Set<string>([
  // Its stylesheet and its header. No page that is served anywhere loads either now.
  "/site.css",
  "/nav.mjs",
  // Pages that were not carried over. The dev console does not serve them either (dev-server.ts, RETIRED_PAGES).
  "/build.html",
  "/tracked.html",
  "/tracked.mjs",
  // The scripts of pages that now live in /pages/.
  "/explorer.mjs",
  "/help.mjs",
  "/manage.mjs",
  "/person.mjs",
  "/profile.mjs",
  "/send.mjs",
  "/signin.mjs",
  "/tokens.mjs",
  "/wallets.mjs",
  "/wallets-ui.mjs",
]);

/**
 * Notes that travel with a copy of something made elsewhere and are not part
 * of the site: which version of the design system web/cds/ is a copy of.
 * (The copy itself, /cds/*.css, /cds/*.js and /cds/fonts/, is published: every page loads it.)
 */
export const VENDOR_NOTES: ReadonlySet<string> = new Set(["/cds/VERSION"]);

/** Whole folders that are never published. */
export const DENIED_FOLDERS: readonly string[] = ["/drafts/", "/old/"];

/** Tests live next to the code they test; they are not part of the site. */
const TEST_FILE = /\.test\.mjs$/;

/** Only these kinds of file are ever served; anything else in web/ is not the website. */
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
};

/**
 * The site's Content-Security-Policy. Scripts and styles come from this
 * site's own files and from nowhere else — no inline <script>, no inline
 * <style>, no style="" attribute (`style-src 'self'` already refuses those;
 * `style-src-attr 'none'` says so by name, so that nobody "fixes" a page by
 * loosening it). What a script does to an element through the CSSOM
 * (`el.style.left = …`, `el.style.setProperty('--x', …)`, `el.style.cssText`)
 * is not markup and is not blocked; `el.setAttribute('style', …)` and
 * `innerHTML` with a style attribute are. Checked in headless Chromium: see
 * docs/SECURITY-REVIEW.md, "What the stricter CSP blocks".
 *
 * Wallets hand over their icon as a data: URL, hence img-src. Nothing may
 * frame a page (frame-ancestors 'none'); a page may frame this site's own
 * widget previews and nothing else.
 */
export const SITE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'self'; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

/** DEVELOPMENT ONLY (pages that are never published, or only with the dev tools): the same policy, but the page's own <style> and style="" are let through. */
export const DEV_PAGE_CSP = SITE_CSP.replace("style-src 'self'; style-src-attr 'none'", "style-src 'self' 'unsafe-inline'");

/** A JSON answer is not a page: it loads nothing and sits in no frame. */
export const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

/** Browser features no page of this site uses, turned off for it and for anything it might frame. */
export const PERMISSIONS_POLICY =
  "accelerometer=(), bluetooth=(), camera=(), display-capture=(), geolocation=(), gyroscope=(), hid=(), magnetometer=(), microphone=(), midi=(), payment=(), serial=(), usb=(), browsing-topics=()";

/** Two years. Not includeSubDomains: this server speaks for its own host name only; a proxy in front may say more. */
export const HSTS = "max-age=63072000";

export type HeaderOptions = {
  /** Served over https (session cookies are Secure): also send Strict-Transport-Security. Never over plain http. */
  readonly secure?: boolean;
};

/** What every answer carries, page or not, framed or not. */
export function baseHeaders(opts: HeaderOptions = {}): Record<string, string> {
  return {
    "x-content-type-options": "nosniff",
    "permissions-policy": PERMISSIONS_POLICY,
    ...(opts.secure ? { "strict-transport-security": HSTS } : {}),
  };
}

/** A page of the site, and the files it loads. Never in a frame; never sharing a window group with another site's page. */
export function securityHeaders(opts: HeaderOptions & { csp?: string } = {}): Record<string, string> {
  return {
    ...baseHeaders(opts),
    "content-security-policy": opts.csp ?? SITE_CSP,
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "cross-origin-opener-policy": "same-origin",
    "cross-origin-resource-policy": "same-origin",
  };
}

/** A JSON answer from the API: private unless a route says otherwise, and never stored. */
export function responseHeaders(opts: HeaderOptions = {}): Record<string, string> {
  return {
    ...baseHeaders(opts),
    "content-security-policy": API_CSP,
    "referrer-policy": "same-origin",
    "x-frame-options": "DENY",
    "cross-origin-resource-policy": "same-origin",
    "cache-control": "no-store",
  };
}

/** The page headers over plain http, for callers that have no options to pass. */
export const SECURITY_HEADERS: Record<string, string> = securityHeaders();

/** A person's public profile: /@username. */
export const PERSON_PATH = /^\/@[A-Za-z0-9_]{1,30}$/;

/** One of your own websites, by its domain: /apps/yours/plotmap.com. Drawn by the same page as /apps/yours. */
export const APP_SETUP_PATH = /^\/apps\/yours\/[a-z0-9.-]{1,253}(?::[0-9]{1,5})?$/;

/** "/" → "/index.html", "/signin" → "/signin.html", "/@name" → "/person.html"; anything else as it is. */
export function sitePath(urlPath: string): string {
  if (urlPath === "/") return "/index.html";
  if (PERSON_PATH.test(urlPath)) return "/person.html";
  if (APP_SETUP_PATH.test(urlPath)) return "/apps/yours.html";
  if (urlPath.endsWith("/")) return `${urlPath}index.html`;
  return path.extname(urlPath) === "" ? `${urlPath}.html` : urlPath;
}

export type SiteOptions = {
  /** Also serve the test inbox page (CARDAFIN_DEV_TOOLS=1). Never on mainnet: the server refuses to start with it. */
  readonly devTools?: boolean;
  /** Served over https: send Strict-Transport-Security too. */
  readonly secure?: boolean;
};

/** May this file of web/ be published? `file` is a path inside web/, starting with "/". */
export function isPublic(file: string, opts: SiteOptions = {}): boolean {
  if (TYPES[path.extname(file)] === undefined) return false;
  // No dotfiles, no climbing out, nothing odd in a name.
  if (!/^(\/[A-Za-z0-9_@-][A-Za-z0-9_.@-]*)+$/.test(file) || file.includes("..")) return false;
  if (opts.devTools && DEV_TOOLS_FILES.has(file)) return true;
  if (DEV_ONLY_FILES.has(file) || OLD_DESIGN_FILES.has(file) || VENDOR_NOTES.has(file)) return false;
  if (DENIED_FOLDERS.some((folder) => file.startsWith(folder))) return false;
  if (TEST_FILE.test(file)) return false;
  return true;
}

/** Fonts never change under a name; pages and scripts change with every release and have no build step to rename them. */
function cacheControl(file: string): string {
  const ext = path.extname(file);
  if (ext === ".woff2") return "public, max-age=31536000, immutable";
  if (ext === ".html" || ext === ".mjs" || ext === ".js" || ext === ".css" || ext === ".json" || ext === ".webmanifest") return "no-cache";
  return "public, max-age=3600";
}

/** Serves a public file and returns true, or returns false and writes nothing. */
export function createSiteHandler(root = "web", opts: SiteOptions = {}) {
  const rootResolved = path.resolve(root);
  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    if (req.method !== "GET" && req.method !== "HEAD") return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/");
    } catch {
      return false;
    }
    const file = sitePath(decoded);
    if (!isPublic(file, opts)) return false;
    const full = path.resolve(rootResolved, `.${file}`);
    if (!full.startsWith(rootResolved + path.sep)) return false;
    let body: Buffer;
    let etag: string;
    try {
      const info = await stat(full);
      if (!info.isFile()) return false;
      etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      body = await readFile(full);
    } catch {
      return false;
    }
    const headers = {
      "content-type": TYPES[path.extname(file)]!,
      "cache-control": cacheControl(file),
      etag,
      // Every file, the test inbox too (dev tools only; it is drawn in the current design): the site's own policy.
      ...securityHeaders({ secure: opts.secure === true }),
    };
    // "no-cache" means "ask first": an unchanged file costs a header, not the file.
    if (req.headers["if-none-match"] === etag) {
      res.writeHead(304, headers);
      res.end();
      return true;
    }
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
    return true;
  };
}
