// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The hosted server, put together: a `ServerConfig` in, one request handler
// out — the whole website and every capability, on one network, with a
// database, a chain reader, a mailer and the payment watcher behind it.
// `server.ts` reads the environment, calls this and listens; tests call this
// with a config and a fake `fetch` and never open the network.
//
// It holds no key. People sign with their own wallets; the server builds,
// they sign, the server submits — and on Mainnet, unless the operator has
// said otherwise, it does not even build (read-only.ts).

import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";

import { CoinGeckoRates } from "../adapters/coingecko/rates.ts";
import { createBlockfrostChain, rulesMismatch } from "../adapters/blockfrost/index.ts";
import type { BlockfrostPorts } from "../adapters/blockfrost/index.ts";
import { secretBoxFrom } from "../adapters/crypto/secret-box.ts";
import { FileInbox } from "../adapters/file/inbox.ts";
import { GoogleOAuthProvider } from "../adapters/google/google.ts";
import { lazyContractChain } from "../adapters/plutus/lazy.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { createAppsHandler } from "../capabilities/apps/http.ts";
import type { PaymentWatcher } from "../capabilities/notifications/watcher.ts";
import { REAL_NETWORK_WATCH } from "../capabilities/notifications/watcher.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { ChainPorts } from "../capabilities/types.ts";
import type { ServerConfig } from "../config.ts";
import { serverSecretsOf } from "../config.ts";
import { maskEmail } from "../core/email.ts";
import { CardafinError } from "../core/errors.ts";
import { isMainnet } from "../core/network.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { Logger } from "../ports/logger.ts";
import type { Mailer, OutgoingEmail } from "../ports/mailer.ts";
import { systemClock } from "../services/clock.ts";
import type { LogSink } from "../services/logger.ts";
import { createLogger } from "../services/logger.ts";
import { createGoogleRoutes } from "./oauth-routes.ts";
import { withoutSending } from "./read-only.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";
import { baseHeaders, createSiteHandler, responseHeaders, securityHeaders } from "./site.ts";
import { WALLET_STORES_PATH, walletStoresBody } from "./wallet-stores.ts";

/** What a private devnet (CARDAFIN_DEVNET_MAGIC) is called in the site: never the public test network it stands in for. */
export const LOCAL_NETWORK_NAME = "Local";

export type HostedOptions = {
  /** Where the log goes. Default: one JSON line a record on stderr. */
  logSink?: LogSink;
  /** The `fetch` the chain reader and the price source use. Tests pass a fake. */
  fetch?: typeof fetch;
  /** How the chain reader waits between tries. Tests pass one that does not. */
  sleep?: (ms: number) => Promise<void>;
  /** The website's files. Default: web/. */
  webDir?: string;
  /** A mailer to use instead of the configured one. Tests pass one, so that nothing is sent and no SMTP library is loaded. */
  mailer?: Mailer;
};

export type HealthReport = {
  ok: boolean;
  database: { ok: boolean; kind: "sqlite" | "postgres"; error?: string };
  chain: { ok: boolean; configured: boolean; host?: string; block?: number | null; requests?: number; error?: string };
  mailer: { ok: boolean; kind: "smtp" | "inbox"; sent: number; failed: number; error?: string };
  watcher: { running: boolean; accounts: number; lastRoundAt: number | null; events: number; errors: number } | { running: false; reason: string };
  sending: boolean;
};

export type HostedServer = {
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  log: Logger;
  health: () => Promise<HealthReport>;
  watcher: PaymentWatcher | undefined;
  chain: BlockfrostPorts | undefined;
  /** Start the background work: the payment watcher, a first look at the chain reader. */
  start: () => void;
  /** Stop the background work and close the database and the mailer. */
  close: () => Promise<void>;
  /** What was decided at start, for the first log lines. */
  notes: { migrationsApplied: number; database: string; chain: string; mailer: string; readOnly: boolean; secretKey: string; secretsSealed: number; secretsUnreadable: number };
};

/** A mailer that remembers how it went, for /v1/health. */
function counted(mailer: Mailer): { mailer: Mailer; stats: { sent: number; failed: number; error: string | undefined } } {
  const stats = { sent: 0, failed: 0, error: undefined as string | undefined };
  return {
    stats,
    mailer: {
      send: async (email: OutgoingEmail) => {
        try {
          await mailer.send(email);
          stats.sent += 1;
          stats.error = undefined;
        } catch (error) {
          stats.failed += 1;
          stats.error = error instanceof Error ? error.message : String(error);
          throw error;
        }
      },
    },
  };
}

/** The client's address as the last trusted proxy reported it. */
export function forwardedAddress(header: string | string[] | undefined, trusted: number): string | undefined {
  if (trusted <= 0 || header === undefined) return undefined;
  const hops = (Array.isArray(header) ? header.join(",") : header).split(",").map((h) => h.trim()).filter((h) => h !== "");
  // Each proxy appends the address it saw: the one `trusted` from the end was written by our outermost proxy.
  const address = hops[hops.length - trusted];
  return address && /^[0-9a-fA-F:.]{3,45}$/.test(address) ? address : undefined;
}

async function openDatabase(config: ServerConfig): Promise<SqlDatabase> {
  if (config.database.kind === "postgres") {
    // Loaded only when asked for: a SQLite server needs no `pg`.
    const { PostgresDatabase } = await import("../adapters/postgres/database.ts");
    return new PostgresDatabase(config.database.url);
  }
  if (config.database.file !== ":memory:") mkdirSync(path.dirname(path.resolve(config.database.file)), { recursive: true });
  return new SqliteDatabase(config.database.file);
}

export async function createHostedServer(config: ServerConfig, opts: HostedOptions = {}): Promise<HostedServer> {
  const log = createLogger({ secrets: serverSecretsOf(config), level: config.logLevel, ...(opts.logSink ? { sink: opts.logSink } : {}) });
  const readOnly = !config.sending;
  const closers: (() => Promise<void> | void)[] = [];

  // --- the database ------------------------------------------------------------------------------
  const db = await openDatabase(config);
  closers.push(() => db.close());

  // --- the mailer --------------------------------------------------------------------------------
  let inbox: FileInbox | undefined;
  let rawMailer: Mailer;
  if (opts.mailer) {
    rawMailer = opts.mailer;
  } else if (config.smtp) {
    const { SmtpMailer } = await import("../adapters/smtp/mailer.ts");
    const smtp = new SmtpMailer({ url: config.smtp.url, from: config.mailFrom });
    rawMailer = smtp;
    closers.push(() => smtp.close());
    // Said once, at start, in the log — a wrong SMTP password should not wait for the first person to sign in.
    void smtp.verify().then(
      () => log.info("mailer: the SMTP server takes our login"),
      (error) => log.error("mailer: the SMTP server cannot be used; sign-in codes will not arrive", { reason: error instanceof Error ? error.message : String(error) }),
    );
  } else {
    if (isMainnet(config.network)) throw new CardafinError("NOT_CONFIGURED", "Mainnet needs SMTP_URL: sign-in codes must reach a real inbox");
    // Nothing can be sent. Only when the operator asked for exactly this (loadServerConfig refuses otherwise; this is the second check).
    if (config.devMail !== "inbox") throw new CardafinError("NOT_CONFIGURED", "no SMTP_URL: sign-in codes could not be sent. Set SMTP_URL and MAIL_FROM, or CARDAFIN_DEV_MAIL=inbox on a test network");
    // Kept in a file only the server's own user can read, and shown at /inbox with the dev tools. The log gets one
    // line per email saying that there was one, and to whom (masked): never its subject or its text, which carry the code.
    inbox = new FileInbox({ file: path.join(config.dataDir, "mail.jsonl") });
    const kept = inbox;
    rawMailer = {
      send: async (email: OutgoingEmail) => {
        await kept.send(email);
        log.info("email kept, not sent (CARDAFIN_DEV_MAIL=inbox)", { to: maskEmail(email.to) });
      },
    };
  }
  const { mailer, stats: mailStats } = counted(rawMailer);

  // --- the chain reader --------------------------------------------------------------------------
  let reader: BlockfrostPorts | undefined;
  if (config.chain) {
    reader = createBlockfrostChain({
      network: config.network,
      ...(config.devnet ? { devnetMagic: config.devnet.magic } : {}),
      baseUrl: config.chain.url,
      projectId: config.chain.projectId,
      requestsPerSecond: config.chain.requestsPerSecond,
      ...(opts.fetch ? { fetch: opts.fetch } : {}),
      ...(opts.sleep ? { sleep: opts.sleep } : {}),
      onEvent: (e) => (e.kind === "error" ? log.warn("chain reader: a request failed", { path: e.path, status: e.status }) : log.debug("chain reader: trying again", { path: e.path, status: e.status, attempt: e.attempt, waitMs: e.waitMs })),
    });
    // The one mistake that must stop the server: a reader for another network.
    let checked;
    try {
      checked = await reader.reader.checkNetwork();
    } catch (error) {
      // Unreachable now is not wrong: the site starts, health says the reader is down, and it is asked again on use.
      log.warn("chain reader: could not be reached at start; carrying on without checking its network", { reason: error instanceof Error ? error.message : String(error) });
    }
    if (checked && !checked.ok) {
      await Promise.all(closers.map((close) => close()));
      throw checked.error;
    }
    if (checked?.ok && checked.value.local) {
      if (config.devnet) log.info("chain reader: a private devnet is standing in for this test network", { magic: checked.value.magic, network: config.network });
      else log.warn("chain reader: a local network (not a public one) is standing in for this test network; say so with CARDAFIN_DEVNET_MAGIC", { magic: checked.value.magic });
    }
    // The transaction builder works from fixed protocol parameters and one slot a second. They hold on
    // the public networks today; a devnet has a genesis of its own, so it is asked, not assumed.
    if (checked?.ok && !readOnly) {
      let mismatch: ReturnType<typeof rulesMismatch> | undefined;
      try {
        mismatch = rulesMismatch(await reader.reader.rules());
      } catch (error) {
        log.warn("chain reader: could not read the network's protocol parameters at start", { reason: error instanceof Error ? error.message : String(error) });
      }
      if (mismatch && mismatch.differences.length > 0) {
        if (config.devnet) {
          await Promise.all(closers.map((close) => close()));
          throw new CardafinError("WRONG_NETWORK", `this devnet's rules are not the ones cardafin builds transactions for: ${mismatch.differences.join("; ")}. Start the devnet with the standard parameters (npm run devnet -- reset)`, { differences: mismatch.differences });
        }
        log.error("chain reader: this network's rules differ from the ones transactions are built for; sending may be refused by the network", { differences: mismatch.differences });
      }
      if (mismatch && mismatch.unknown.length > 0) log.warn("chain reader: it does not say some of the network's rules; transactions are built with the public networks' values", { unknown: mismatch.unknown });
    }
  }
  // On a read-only Mainnet the chain every module sees cannot submit: the second lock (read-only.ts).
  const ports: ChainPorts | undefined = reader ? { accounts: reader.accounts, stake: reader.stake, assets: reader.assets, ...(reader.submitter ? { submitter: reader.submitter } : {}), ...(reader.explorer ? { explorer: reader.explorer } : {}) } : undefined;
  const chain = ports ? (readOnly ? withoutSending(ports) : ports) : undefined;

  // --- the modules -------------------------------------------------------------------------------
  const secrets = secretBoxFrom(config.secretKey);
  const created = await createUserServices({
    db,
    mailer,
    secrets,
    capabilities: CAPABILITIES,
    ...(chain ? { chain } : {}),
    // Contracts are real transactions here. Never on Mainnet, and not where nothing may be sent; lucid is loaded when one is first made.
    ...(config.chain && !readOnly && !isMainnet(config.network) ? { contracts: lazyContractChain({ network: config.network, url: config.chain.url, projectId: config.chain.projectId, ...(config.devnet ? { devnet: config.devnet } : {}), ...(opts.fetch ? { fetch: opts.fetch } : {}) }) } : {}),
    network: config.network,
    log,
    ...(config.publicUrl ? { siteUrl: config.publicUrl } : {}),
    watch: { ...REAL_NETWORK_WATCH, intervalMs: config.watcher.intervalMs, maxIdleMs: config.watcher.maxIdleMs, tickMs: Math.min(REAL_NETWORK_WATCH.tickMs, config.watcher.intervalMs), confirmations: config.watcher.confirmations },
  });
  const watcher = config.watcher.enabled ? created.watcher : undefined;
  // With the watcher turned off nobody records payments: the accounts module goes back to emailing its own.
  const { paymentEvents, ...withoutEvents } = created.services;
  const services = {
    ...(watcher ? created.services : withoutEvents),
    ...(config.sites.length > 0 ? { sites: config.sites } : {}),
    // The only domain a wallet's sign-in signature is accepted for. Without a public URL: the Host each request came to (server.ts warns).
    // (And then only when that Host is this machine: a header anyone can write is not a domain to sign in to.)
    ...(config.publicUrl ? { signInDomain: new URL(config.publicUrl).host } : { signInLocalOnly: true }),
    // A private devnet has a name of its own: it is not the public test network whose addresses it borrows.
    ...(config.devnet ? { networkName: LOCAL_NETWORK_NAME } : {}),
    // Real prices only where the money is real; a test network's rates are made up, and say so.
    ...(isMainnet(config.network) ? { rates: new CoinGeckoRates({ clock: systemClock, ...(opts.fetch ? { fetch: opts.fetch } : {}) }) } : {}),
  };
  void paymentEvents;

  // --- health ------------------------------------------------------------------------------------
  let lastHealth: { at: number; report: Promise<HealthReport> } | undefined;
  const readHealth = async (): Promise<HealthReport> => {
    const database: HealthReport["database"] = { ok: true, kind: config.database.kind };
    try {
      await db.query("SELECT 1 AS ok");
    } catch (error) {
      database.ok = false;
      database.error = error instanceof Error ? error.message : String(error);
    }
    const chainReport: HealthReport["chain"] = { ok: false, configured: reader !== undefined };
    if (reader && config.chain) {
      chainReport.host = new URL(config.chain.url).host;
      try {
        const tip = await reader.reader.tip();
        chainReport.ok = tip !== undefined;
        chainReport.block = tip?.height ?? null;
        if (!tip) chainReport.error = "no latest block";
      } catch (error) {
        chainReport.error = error instanceof Error ? error.message : String(error);
      }
      chainReport.requests = reader.client.health().requests;
    }
    const status = watcher?.status();
    return {
      // The site can serve people as long as it can read and write its own records.
      ok: database.ok,
      database,
      chain: chainReport,
      mailer: { ok: mailStats.error === undefined, kind: config.smtp ? "smtp" : "inbox", sent: mailStats.sent, failed: mailStats.failed, ...(mailStats.error ? { error: mailStats.error } : {}) },
      watcher: status ? { running: status.running, accounts: status.accounts, lastRoundAt: status.lastRoundAt, events: status.events, errors: status.errors } : { running: false, reason: !config.watcher.enabled ? "turned off (CARDAFIN_WATCHER)" : "no chain reader" },
      sending: config.sending,
    };
  };
  /** Anyone may ask; the answer is worked out at most every few seconds. */
  const health = (): Promise<HealthReport> => {
    const now = Date.now();
    if (!lastHealth || now - lastHealth.at > 5000) lastHealth = { at: now, report: readHealth() };
    return lastHealth.report;
  };

  // --- the handlers ------------------------------------------------------------------------------
  const api = createHttpHandler({
    config: { network: config.network, apiKeys: config.apiKeys },
    log,
    capabilities: CAPABILITIES,
    clock: systemClock,
    services,
    secureCookies: config.secureCookies,
    readOnly,
    // Passed through the redacting logger's rules too: an error message can quote a connection string.
    health: async () => {
      const report = await health();
      const scrub = (text: string | undefined): string | undefined => {
        if (text === undefined) return undefined;
        let out = text;
        for (const secret of serverSecretsOf(config)) if (secret.length >= 8) out = out.split(secret).join("[REDACTED]");
        return out.slice(0, 300);
      };
      return {
        ...report,
        database: { ...report.database, ...(report.database.error ? { error: scrub(report.database.error) } : {}) },
        chain: { ...report.chain, ...(report.chain.error ? { error: scrub(report.chain.error) } : {}) },
        mailer: { ...report.mailer, ...(report.mailer.error ? { error: scrub(report.mailer.error) } : {}) },
      };
    },
  });
  // Cookies marked Secure means the site is on https: that is when a browser may be told to insist on it.
  const secure = config.secureCookies;
  const site = createSiteHandler(opts.webDir ?? "web", { devTools: config.devTools, secure });
  const google = createGoogleRoutes({
    services,
    ...(config.google ? { provider: new GoogleOAuthProvider({ clientId: config.google.clientId, clientSecret: config.google.clientSecret }) } : {}),
    redirectUri: config.google?.redirectUrl ?? "",
    network: config.network,
    log,
    clock: systemClock,
    secureCookies: config.secureCookies,
  });
  // "Sign in with Cardafin" for other websites, their REST API and the widget frames.
  const apps = createAppsHandler({ services, network: config.network, log, clock: systemClock, secureCookies: secure, ...(config.publicUrl ? { issuer: config.publicUrl } : {}), ...(opts.webDir ? { webDir: opts.webDir } : {}) });
  closers.push(() => apps.close());

  const trustProxy = config.trustProxy;
  const walletStoresText = walletStoresBody(config.walletStores.links);
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...responseHeaders({ secure }) });
    res.end(JSON.stringify(body));
  };

  const handler = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      // Behind a proxy every request comes from the proxy: limits and the audit trail need the person's address.
      const forwarded = forwardedAddress(req.headers["x-forwarded-for"], trustProxy);
      if (forwarded) Object.defineProperty(req.socket, "remoteAddress", { value: forwarded, configurable: true });
      const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

      // On every answer, whoever writes it: no guessing at content types, no browser features, https only.
      for (const [name, value] of Object.entries(baseHeaders({ secure }))) res.setHeader(name, value);
      // The API and the sign-in redirects are not pages: nothing may frame them or load them from elsewhere.
      // (Set here, as defaults, because the router and the Google routes write their own answers.)
      if (urlPath.startsWith("/v1/")) for (const [name, value] of Object.entries(responseHeaders({ secure }))) res.setHeader(name, value);

      if (await google(req, res)) return;
      if (await apps(req, res)) return;

      // The test inbox (CARDAFIN_DEV_TOOLS=1, test networks only): what would have been emailed, with the sign-in codes.
      if (urlPath === "/dev/inbox") {
        if (!config.devTools || !inbox) return json(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
        if (req.method === "POST") inbox.clear();
        return json(res, 200, { messages: inbox.list() });
      }

      if (urlPath.startsWith("/v1/")) return await api(req, res);
      // Where the Cardafin Web Wallet is listed, per browser store: from this server's settings, not from the file
      // of that name in web/ (which says "nowhere"). Public, the same for everyone, and nothing but four links.
      if (urlPath === WALLET_STORES_PATH && (req.method === "GET" || req.method === "HEAD")) {
        res.writeHead(200, { "content-type": "application/json; charset=utf-8", ...responseHeaders({ secure }), "cache-control": "no-cache" });
        res.end(req.method === "HEAD" ? undefined : walletStoresText);
        return;
      }
      if (await site(req, res)) return;
      // Not a page, not the API.
      if (req.method === "GET" || req.method === "HEAD") {
        // A person in a browser gets the not-found page in the site's look; anything else, plain text.
        const page = String(req.headers.accept ?? "").includes("text/html")
          ? await readFile(path.join(opts.webDir ?? "web", "404.html")).catch(() => undefined)
          : undefined;
        res.writeHead(404, { "content-type": page ? "text/html; charset=utf-8" : "text/plain; charset=utf-8", "cache-control": "no-store", ...securityHeaders({ secure }) });
        res.end(req.method === "HEAD" ? undefined : (page ?? "Not found\n"));
        return;
      }
      json(res, 404, { error: { code: "NOT_FOUND", message: "not found" } });
    } catch (error) {
      log.error("unhandled error serving a request", { error });
      if (!res.headersSent) json(res, 500, { error: { code: "INTERNAL", message: "internal server error" } });
      else res.end();
    }
  };

  return {
    handler,
    log,
    health,
    watcher,
    chain: reader,
    start: () => {
      watcher?.start();
      // Read the pool list now, in the background: it is long, and the first person to open Staking should not wait for it.
      if (reader) void reader.stake.listPools().catch(() => {});
    },
    close: async () => {
      await watcher?.stop();
      for (const close of closers.reverse()) {
        try {
          await close();
        } catch (error) {
          log.warn("closing down: something did not close cleanly", { reason: error instanceof Error ? error.message : String(error) });
        }
      }
    },
    notes: {
      migrationsApplied: created.applied.length,
      database: config.database.kind === "sqlite" ? `sqlite (${config.database.file})` : "postgres",
      chain: config.chain ? new URL(config.chain.url).host : "none",
      mailer: config.smtp ? "smtp" : "kept in a file, not sent (CARDAFIN_DEV_MAIL=inbox)",
      readOnly,
      // The id only: it says which key is in use, and is written in front of every sealed value anyway.
      secretKey: secrets.keyId,
      secretsSealed: created.sealed.sealed,
      secretsUnreadable: created.sealed.unreadable,
    },
  };
}
