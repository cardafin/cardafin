// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// `npm run console` — the whole service over the in-memory adapters, plus a
// page to watch it work.
//
// It needs no node_modules, no network and no key: `createMemoryApp` imports
// only node builtins and relative files, and the page is three static files.
// So it runs offline from a clean clone, which is what makes "open the
// accounts panel and see 120 rows" a check a stranger can perform.
//
// This is not `src/http/server.ts`. That one wires the real adapters and can
// move real funds. There is no executor behind this one but a fake ledger.

import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import process from "node:process";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { CapabilityModule } from "../capabilities/types.ts";
import type { PolicyInfo } from "../core/plan.ts";
import type { Network } from "../core/network.ts";
import { parseNetwork } from "../core/network.ts";
import type { LogSink } from "../services/logger.ts";
import { createLogger } from "../services/logger.ts";
import { systemClock } from "../services/clock.ts";
import type { DraftsOptions } from "./drafts.ts";
import { handleDraftsApi } from "./drafts.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";
import { DEV_NETWORK_WATCH } from "../capabilities/notifications/watcher.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { ChainPorts } from "../capabilities/types.ts";
import { labelTestWallets, SCENARIO_VERSION, seededTestnet } from "../adapters/testnet/scenario.ts";
import { Testnet } from "../adapters/testnet/testnet.ts";
import { extensionOrigin, handleTestnetApi } from "./testnet-api.ts";
import { FAKE_GOOGLE_PATH, FakeGoogle } from "../adapters/google/fake.ts";
import { createGoogleRoutes } from "./oauth-routes.ts";
import { createAppsHandler } from "../capabilities/apps/http.ts";
import { WALLET_STORES_PATH, walletStoresBody, walletStoresFrom } from "./wallet-stores.ts";
import { APP_SETUP_PATH, baseHeaders, DEV_PAGE_CSP, PERSON_PATH, responseHeaders, securityHeaders, SITE_CSP } from "./site.ts";
import { devSecretBox } from "../adapters/crypto/secret-box.ts";

/**
 * The console sends the same security headers as the hosted server, so that a
 * page the Content-Security-Policy would break breaks here first, not after
 * it is published. What is relaxed here, and why — each is development only:
 *
 *   1. No Strict-Transport-Security: the console is plain http on localhost.
 *   2. (Nothing now. /testnet and /inbox used to keep their own <style> and
 *      style="" under DEV_PAGE_CSP; both are drawn in the current design and
 *      get the site's policy like every other page.)
 *   3. /drafts/* (planning pages, never published) also keep their inline
 *      <script>: each is one self-contained file.
 *   4. The fake Google page posts a form to this console: form-action 'self',
 *      which the site's policy already allows.
 *
 * Nothing else: every page of the website itself gets exactly SITE_CSP.
 */
/**
 * Pages of the previous design that nothing links to and whose work is done elsewhere, not served here
 * either (a published server never served them: site.ts, OLD_DESIGN_FILES). /build was the blueprint
 * (docs/ARCHITECTURE.md is); /tracked listed every address (/wallets?show=addresses does). The files are
 * still in web/ until somebody deletes them.
 */
export const RETIRED_PAGES: ReadonlySet<string> = new Set(["/build", "/build.html", "/tracked", "/tracked.html", "/tracked.mjs"]);
/** The dev wallet's script files, served under /dev/: the site's policy (they are loaded by its pages). */
const API_SCRIPT_CSP = SITE_CSP;
const DRAFTS_CSP = DEV_PAGE_CSP.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'");

export function devPageCsp(urlPath: string): string {
  if (urlPath === "/drafts" || urlPath.startsWith("/drafts/")) return DRAFTS_CSP;
  return SITE_CSP;
}

/**
 * Not a secret and could not be one: the console is a local development
 * surface over imaginary money. It is spelled obviously-fake so that no
 * automatic credential scanner — and no reader — mistakes it for a key.
 */
const DEV_API_KEY = "dev-console-not-a-real-key";

/**
 * DEVELOPMENT ONLY. Every emailed sign-in code on this console is this one,
 * so signing in as a different email is typing six ones. The email still
 * lands in the test inbox. The production server (server.ts) has no such thing.
 */
export const DEV_EMAIL_CODE = "111111";

/** What every page asks to learn whether this is the dev console (web/dev-config.mjs). Published, it is a file that says no. */
export const DEV_TOOLS_PATH = "/dev-tools.json";

/** The test wallet's own code, served to the sign-in page so a browser with no wallet extension still has one. */
const DEV_WALLET_DIR = "test-wallet";
const DEV_WALLET_PATH = /^\/dev\/wallet\/((?:lib|fixtures)\/[a-z0-9-]+\.js)$/;

const WEB_DIR = "web";

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webmanifest": "application/manifest+json",
};

/**
 * Resolve a URL path inside `web/`, or undefined if it escapes. Traversal is
 * rejected rather than clamped — a request for `../../.env` is a bug or an
 * attack, and either way the answer is 404, not a file.
 */
export function resolveStatic(urlPath: string, root = WEB_DIR): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    // "%zz": not a path. (Unanswered, it would be an unhandled rejection, and the console would stop.)
    return undefined;
  }
  const name =
    PERSON_PATH.test(decoded)
        ? "/person.html"
      : APP_SETUP_PATH.test(decoded)
        ? "/apps/yours.html"
      : decoded === "/drafts" || decoded.endsWith("/")
        ? `${decoded.replace(/\/?$/, "/")}index.html`
        : decoded;
  const resolved = path.resolve(root, `.${name}`);
  const rootResolved = path.resolve(root);
  if (resolved !== rootResolved && !resolved.startsWith(rootResolved + path.sep)) {
    return undefined;
  }
  return resolved;
}

async function serveStatic(res: ServerResponse, file: string, status = 200, csp = SITE_CSP): Promise<boolean> {
  try {
    const body = await readFile(file);
    res.writeHead(status, {
      "content-type": CONTENT_TYPES[path.extname(file)] ?? "application/octet-stream",
      "cache-control": "no-store",
      ...securityHeaders({ csp }),
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

/** Is this a person's browser asking for a page (not the API, not a script or a picture a page loads)? */
function wantsPage(req: IncomingMessage, urlPath: string): boolean {
  if (urlPath.startsWith("/v1/") || urlPath.startsWith("/dev/")) return false;
  return String(req.headers.accept ?? "").includes("text/html");
}

export type CapabilityStatus = {
  name: string;
  description: string;
  /** "scaffold" while any route still answers 501. A light, not a gate. */
  state: "scaffold" | "implemented";
  doneWhen: string[];
  routes: { method: "GET" | "POST"; path: string }[];
};

/** Per-module status for the console: the registered routes, read back from
 *  the capability itself, plus its README's description and Done-when. */
export async function describeCapabilities(
  capabilities: readonly CapabilityModule[] = CAPABILITIES,
  root = "src/capabilities",
): Promise<CapabilityStatus[]> {
  const ctx = {
    network: "Preview" as Network,
    log: createLogger({ secrets: [], sink: () => {} }),
    clock: systemClock,
  };

  const out: CapabilityStatus[] = [];
  for (const capability of [...capabilities].sort((a, b) => a.name.localeCompare(b.name))) {
    const dir = path.join(root, capability.name);
    const readme = await readFile(path.join(dir, "README.md"), "utf8").catch(() => "");
    const declaration = await readFile(path.join(dir, "capability.ts"), "utf8").catch(() => "");
    // The registered one-line summary: a README's second line is often half a wrapped sentence.
    const description = capability.summary;
    const doneWhen = [...readme.matchAll(/^(node |npm run )[^\n]*$/gm)].map((m) => m[0] ?? "");
    out.push({
      name: capability.name,
      description,
      state: declaration.includes("notBuilt") ? "scaffold" : "implemented",
      doneWhen,
      routes: capability.routes(ctx).map((r) => ({ method: r.method, path: `/v1${r.path}` })),
    });
  }
  return out;
}

export type DevHandlerOptions = {
  /** The database for profiles and sign-in. Default: a fresh in-memory SQLite. */
  db?: SqlDatabase;
  /** Where sign-in emails go. Default: a fresh test inbox. */
  inbox?: TestInbox;
  /** The test network wallet management reads. Default: the seeded scenario. */
  testnet?: Testnet;
  /**
   * Where the test network is saved after every change and restored from on
   * start, so payments made in the app survive a restart. Default: not saved.
   */
  testnetFile?: string;
  /** Where /drafts reads pages and saves answers. Tests point these at a temp folder. */
  drafts?: DraftsOptions;
  /** Where the request log goes. The console leaves it on stderr; the probe
   *  silences it, since its own report is the output. */
  logSink?: LogSink;
  /** false: do not start the payment watcher (a test that counts emails itself). Default: started. */
  watch?: boolean;
  /** The stand-in for Google. Default: a fresh one, its consent page at /dev/google. */
  google?: FakeGoogle;
  /** Where links in emails point. Default: http://localhost:<CARDAFIN_HTTP_PORT or 8787>. */
  siteUrl?: string;
};

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** The fake Google's consent screen: type an email, press Continue. No script, so no CSP trouble. */
function fakeGooglePage(q: URLSearchParams): string {
  const hidden = ["state", "redirect_uri", "code_challenge"]
    .map((name) => `<input type="hidden" name="${name}" value="${escapeHtml(q.get(name) ?? "")}">`)
    .join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Google (dev) · cardafin</title><link rel="icon" href="/mark.svg" type="image/svg+xml"><script src="/cds/theme.js"></script><link rel="stylesheet" href="/cds/tokens.css"><link rel="stylesheet" href="/cds/cds.css"><link rel="stylesheet" href="/app.css"></head>
<body><main class="work column"><form class="box" method="post" action="${FAKE_GOOGLE_PATH}"><div class="box-body">
  <p><span class="tag amber">Dev only · fake Google</span></p>
  <h1>Sign in with Google</h1>
  <p class="muted">Nothing leaves this computer. The email you type is the Google account cardafin sees, already verified.</p>
  <div class="field"><label for="email">Email</label><input class="input" id="email" name="email" type="email" autocomplete="email" placeholder="you@example.com" required autofocus></div>
  ${hidden}
  <div class="row end"><button class="btn" type="submit" name="action" value="cancel" formnovalidate>Cancel</button><button class="btn primary" type="submit" name="action" value="continue">Continue</button></div>
</div></form></main></body></html>`;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > 16_384) break;
  }
  return new URLSearchParams(body);
}

export function createDevHandler(network: Network, opts: DevHandlerOptions = {}) {
  const app = createMemoryApp(network, opts.logSink ? { logSink: opts.logSink } : {});
  const policies = new Map<string, PolicyInfo>();
  const inbox = opts.inbox ?? new TestInbox();
  // DEVELOPMENT ONLY: the console's clock can be set back (POST /dev/clock), so that a seed can spread what it
  // makes over two weeks instead of one afternoon. Everything in this process reads this one clock — the test
  // network, the modules, the watcher — so nothing disagrees about what time it is. The hosted server
  // (`npm run serve`, server.ts and hosted.ts) has no such route and reads the system's clock.
  let clockOffset = 0;
  const devClock = { now: (): number => Date.now() + clockOffset };
  const restored = opts.testnet ? undefined : opts.testnetFile ? loadTestnet(opts.testnetFile, devClock.now) : undefined;
  let testnet = opts.testnet ?? restored ?? seededTestnet({ now: devClock.now });
  let savedAt = restored ? testnet.changes : -1;
  const save = (): void => {
    if (!opts.testnetFile || testnet.changes === savedAt) return;
    const tmp = `${opts.testnetFile}.tmp`;
    writeFileSync(tmp, JSON.stringify({ scenario: SCENARIO_VERSION, chain: testnet.snapshot() }));
    renameSync(tmp, opts.testnetFile);
    savedAt = testnet.changes;
  };
  // The harness can reset the network; modules hold this proxy, not the instance.
  const chain: ChainPorts = {
    accounts: { getAccountAddresses: (a) => testnet.getAccountAddresses(a), getUtxosBatch: (a) => testnet.getUtxosBatch(a), isUsed: (a) => testnet.isUsed(a), get network() { return testnet.network; } },
    stake: { getStakeAccount: (a) => testnet.getStakeAccount(a), listPools: () => testnet.listPools(), currentEpoch: () => testnet.currentEpoch(), get network() { return testnet.network; } },
    assets: { describe: (u) => testnet.describe(u) },
    delegator: { delegate: (a, p) => testnet.delegate(a, p) },
    submitter: { submitTx: (tx) => testnet.submitTx(tx), currentSlot: () => testnet.currentSlot() },
    explorer: {
      chainSummary: () => testnet.chainSummary(),
      latestTxs: (l, o) => testnet.latestTxs(l, o),
      txDetail: (h) => testnet.txDetail(h),
      latestBlocks: (l, o) => testnet.latestBlocks(l, o),
      blockDetail: (b) => testnet.blockDetail(b),
      addressDetail: (a, l) => testnet.addressDetail(a, l),
      stakeDetail: (a, l) => testnet.stakeDetail(a, l),
      assetDetail: (u, l) => testnet.assetDetail(u, l),
      assetList: () => testnet.assetList(),
      poolList: () => testnet.poolList(),
      search: (q) => testnet.search(q),
    },
  };
  const db = opts.db ?? new SqliteDatabase(":memory:");
  const fakeGoogle = opts.google ?? new FakeGoogle();
  const callbackPath = "/v1/sessions/google/callback";
  // Migrations are async, so the API is ready a moment after the handler exists.
  const ready = (async () => {
    const { services, watcher } = await createUserServices({
      db,
      mailer: inbox,
      devEmailCode: DEV_EMAIL_CODE,
      // The console's own key (not a secret: see devSecretBox): the same sealing code runs here as on the hosted server.
      secrets: devSecretBox(),
      capabilities: CAPABILITIES,
      chain,
      network,
      log: app.log,
      siteUrl: opts.siteUrl ?? `http://localhost:${process.env["CARDAFIN_HTTP_PORT"] ?? 8787}`,
      watch: DEV_NETWORK_WATCH,
      clock: devClock,
    });
    // The payment watcher: every address of every wallet, looked at every second here (the test network is in memory).
    if (opts.watch !== false) watcher?.start();
    const google = createGoogleRoutes({
      services,
      provider: fakeGoogle,
      // The console answers on whatever host it was opened as.
      redirectUri: (req) => `http://${req.headers.host ?? "localhost"}${callbackPath}`,
      network,
      log: app.log,
      clock: devClock,
      secureCookies: false,
    });
    const handler = createHttpHandler({
      wallet: app.wallet,
      tx: app.tx,
      config: { network, apiKeys: [DEV_API_KEY] },
      log: app.log,
      policies,
      capabilities: CAPABILITIES,
      clock: devClock,
      // Links in emails (an address-book invitation) point back at this console.
      services: { ...services, siteUrl: opts.siteUrl ?? `http://localhost:${process.env["CARDAFIN_HTTP_PORT"] ?? 8787}` },
      // Served over plain http://localhost, where a Secure cookie would never be sent.
      secureCookies: false,
    });
    // "Sign in with Cardafin" for other websites, their REST API and the widget frames (dev: callbacks may go to localhost).
    const apps = createAppsHandler({ services, network, log: app.log, clock: devClock, issuer: (req) => `http://${req.headers.host ?? "localhost"}`, allowPrivateCallbacks: true });
    return { handler, google, apps };
  })();
  const api = ready.then((r) => r.handler);

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    // The hosted server's headers (hosted.ts), here too: on everything, and the API's on the API and the console's own JSON.
    for (const [name, value] of Object.entries(baseHeaders())) res.setHeader(name, value);
    if (urlPath.startsWith("/v1/") || urlPath.startsWith("/dev/") || urlPath.startsWith("/testnet/api/") || urlPath === DEV_TOOLS_PATH) {
      for (const [name, value] of Object.entries(responseHeaders())) res.setHeader(name, value);
    }

    if (await (await ready).google(req, res)) {
      return;
    }
    if (await (await ready).apps(req, res)) {
      save();
      return;
    }

    // The fake Google's consent screen (dev only): type an email, Continue.
    if (urlPath === FAKE_GOOGLE_PATH) {
      if (req.method === "POST") {
        const form = await readForm(req);
        const redirectUri = form.get("redirect_uri") ?? "";
        // Only ever back to this console's own callback: no open redirect, even in dev.
        let target: URL | undefined;
        try {
          target = new URL(redirectUri);
        } catch {
          target = undefined;
        }
        if (!target || target.host !== req.headers.host || target.pathname !== callbackPath) {
          res.writeHead(400, { "content-type": "text/plain; charset=utf-8", ...securityHeaders() });
          res.end("bad redirect_uri");
          return;
        }
        const state = form.get("state") ?? "";
        const location =
          form.get("action") === "cancel" || !form.get("email")
            ? `${callbackPath}?error=access_denied&state=${encodeURIComponent(state)}`
            : fakeGoogle.consent({ email: form.get("email") ?? "", state, redirectUri, codeChallenge: form.get("code_challenge") ?? "" });
        res.writeHead(302, { location, "cache-control": "no-store" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", ...securityHeaders() });
      res.end(fakeGooglePage(new URL(req.url ?? "/", "http://localhost").searchParams));
      return;
    }

    // The wallet extension's dev provider reads the explorer (pools, asset names) from its own origin.
    const walletOrigin = extensionOrigin(req);
    if (walletOrigin && req.method === "GET" && urlPath.startsWith("/v1/explorer/")) {
      res.setHeader("access-control-allow-origin", walletOrigin);
      res.setHeader("vary", "origin");
    }

    if (urlPath.startsWith("/v1/")) {
      // The console is same-origin and unauthenticated by design; the API
      // key exists only so the router's fail-closed gate stays exercised
      // exactly as it is in production rather than being bypassed here.
      req.headers.authorization ??= `Bearer ${DEV_API_KEY}`;
      await (await api)(req, res);
      save();
      return;
    }

    // The test inbox: every email the dev server "sent", newest first.
    if (urlPath === "/dev/inbox") {
      if (req.method === "POST") {
        inbox.clear();
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ messages: inbox.list() }));
      return;
    }

    if (await handleDraftsApi(req, res, urlPath, opts.drafts)) {
      return;
    }

    if (urlPath.startsWith("/testnet/api/")) {
      // The users list reads the profile tables, which exist once migrations have run.
      await api;
      await handleTestnetApi(req, res, urlPath, {
        db,
        get: () => testnet,
        reset: () => {
          testnet = seededTestnet({ now: devClock.now });
          savedAt = -1;
          return testnet;
        },
      });
      save();
      return;
    }

    // The console's clock (development only; see `devClock` above). GET reads it; POST { offsetMs } sets how far
    // it is from the real time: negative is the past. { offsetMs: 0 } is the real time again.
    if (urlPath === "/dev/clock") {
      if (req.method === "POST") {
        let raw = "";
        for await (const chunk of req) {
          raw += String(chunk);
          if (raw.length > 1024) break;
        }
        let offset: unknown;
        try {
          offset = (JSON.parse(raw || "{}") as { offsetMs?: unknown }).offsetMs;
        } catch {
          offset = undefined;
        }
        if (typeof offset !== "number" || !Number.isFinite(offset) || Math.abs(offset) > 400 * 24 * 3600 * 1000) {
          res.writeHead(400, { "content-type": "application/json; charset=utf-8" });
          res.end(JSON.stringify({ error: { code: "INVALID_REQUEST", message: "offsetMs is a number of milliseconds, at most 400 days either way" } }));
          return;
        }
        clockOffset = Math.trunc(offset);
      }
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ now: devClock.now(), offsetMs: clockOffset, devOnly: true }));
      return;
    }

    // Only the dev server answers these itself: the header's Dev menu appears where it does.
    // /dev/config is for scripts and journeys (a published server has no such address). The pages ask
    // DEV_TOOLS_PATH (web/dev-config.mjs), which a published server answers with the file web/dev-tools.json:
    // {"dev":false}. Only `dev: true`, said here and nowhere else, switches the development tools on.
    if (urlPath === "/dev/config" || urlPath === DEV_TOOLS_PATH) {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ...(urlPath === DEV_TOOLS_PATH ? { dev: true } : {}), network, apiKey: DEV_API_KEY, emailCode: DEV_EMAIL_CODE }));
      return;
    }

    // Where the Cardafin Web Wallet is listed, per browser store: the same settings as the hosted server
    // (CARDAFIN_WALLET_STORE_CHROME …), read when asked so a journey can try a page with and without them.
    if (urlPath === WALLET_STORES_PATH && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(walletStoresBody(walletStoresFrom(process.env).links));
      return;
    }

    // The built-in test wallet (dev only): its library and the ten throwaway test wallets.
    const walletFile = DEV_WALLET_PATH.exec(urlPath)?.[1];
    if (walletFile !== undefined && (await serveStatic(res, path.join(DEV_WALLET_DIR, walletFile), 200, API_SCRIPT_CSP))) {
      return;
    }

    const csp = devPageCsp(urlPath);
    const file = RETIRED_PAGES.has(urlPath) ? undefined : resolveStatic(urlPath);
    if (file !== undefined && (await serveStatic(res, file, 200, csp))) {
      return;
    }
    // Pages without their extension: /signin → signin.html.
    if (file !== undefined && path.extname(file) === "" && (await serveStatic(res, `${file}.html`, 200, csp))) {
      return;
    }

    // Not a page: a person in a browser gets the not-found page, a program gets JSON.
    if ((req.method === "GET" || req.method === "HEAD") && wantsPage(req, urlPath) && (await serveStatic(res, path.join(WEB_DIR, "404.html"), 404))) {
      return;
    }
    res.writeHead(404, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ error: { code: "NOT_FOUND", message: urlPath } }));
  };
}

function main(): void {
  const requested = process.env["CARDAFIN_NETWORK"] ?? "Preview";
  const parsed = parseNetwork(requested);
  if (!parsed.ok) {
    process.stderr.write(`error: ${parsed.error.code} ${parsed.error.message}\n`);
    process.exitCode = 2;
    return;
  }

  const port = Number(process.env["CARDAFIN_HTTP_PORT"] ?? 8787);
  const server = createServer((req, res) => {
    void createDevHandlerSingleton(parsed.value)(req, res);
  });

  server.listen(port, () => {
    process.stdout.write(
      `cardafin on http://localhost:${port}/  (${parsed.value}, memory adapters, no real funds)\n` +
        `  tools    http://localhost:${port}/testnet   (the Dev menu in the header has the rest)\n` +
        `  inbox    http://localhost:${port}/inbox     (sign-in emails land here, nothing is really sent)\n` +
        `  database ${devDatabasePath()}\n` +
        `wallet login needs a CIP-30 wallet in the browser: install test-wallet/ once with \`npm run wallet:install\` (test-wallet/README.md)\n`,
    );
  });

  const shutdown = (): void => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

/** The saved test network, if there is one from this scenario; else undefined (and it is seeded afresh). */
function loadTestnet(file: string, now?: () => number): Testnet | undefined {
  if (!existsSync(file)) return undefined;
  try {
    const saved = JSON.parse(readFileSync(file, "utf8")) as { scenario?: string; chain?: unknown };
    if (saved.scenario !== SCENARIO_VERSION) return undefined;
    const net = Testnet.restore(saved.chain, now ? { now } : {});
    if (net) labelTestWallets(net);
    return net ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The console keeps profiles in a SQLite file under .data/ (git-ignored), so
 * what you set up survives a restart. CARDAFIN_DEV_DB=:memory: starts clean
 * every time; any other value is a file path.
 */
function devDatabasePath(): string {
  return process.env["CARDAFIN_DEV_DB"] ?? path.join(".data", "dev.sqlite");
}

let handler: ReturnType<typeof createDevHandler> | undefined;
function createDevHandlerSingleton(network: Network): ReturnType<typeof createDevHandler> {
  if (!handler) {
    const file = devDatabasePath();
    if (file !== ":memory:") {
      mkdirSync(path.dirname(file), { recursive: true });
    }
    handler = createDevHandler(network, { db: new SqliteDatabase(file), ...(file !== ":memory:" ? { testnetFile: path.join(path.dirname(file), "testnet.json") } : {}) });
  }
  return handler;
}

if (process.argv[1] !== undefined && import.meta.url.endsWith(path.basename(process.argv[1]))) {
  main();
}
