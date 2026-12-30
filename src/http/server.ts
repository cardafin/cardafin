// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The HTTP entry point: `npm run serve`. Reads the environment, builds the
// hosted server (hosted.ts) and listens. Everything it is told is in
// .env.example; how to run it is docs/HOSTING.md.
//
// Two rules for a misconfigured environment, the same as the CLI's: a bad
// setting is reported before anything is opened, and the process exits 2
// (not 1), so a deploy script can tell "cardafin refused to start" from "a
// request failed".

import { createServer } from "node:http";
import process from "node:process";

import { loadServerConfig, MAINNET_CONFIRM_TOKEN } from "../config.ts";
import type { ServerConfig } from "../config.ts";
import { isMainnet } from "../core/network.ts";
import type { HostedServer } from "./hosted.ts";
import { createHostedServer } from "./hosted.ts";

const EXIT_MISCONFIGURED = 2;
/** How long a shutdown waits for requests in flight before it stops waiting. */
const SHUTDOWN_GRACE_MS = 10_000;

function mainnetBanner(config: ServerConfig): void {
  const line = "!".repeat(78);
  const text = config.sending
    ? `MAINNET, SENDING ON (CARDAFIN_MAINNET_SENDING=${MAINNET_CONFIRM_TOKEN}): this server builds and\nsubmits transactions that move REAL FUNDS.`
    : "MAINNET, read-only: this server shows real wallets and refuses every route that\nbuilds or submits a transaction (403 MAINNET_READ_ONLY).";
  process.stderr.write(`\n${line}\n${text}\n${line}\n\n`);
}

async function main(): Promise<void> {
  const loaded = loadServerConfig(process.env);
  if (!loaded.ok) {
    process.stderr.write(`error: ${loaded.error.code} ${loaded.error.message}\n`);
    process.exitCode = EXIT_MISCONFIGURED;
    return;
  }
  const config = loaded.value;
  if (isMainnet(config.network)) mainnetBanner(config);

  let hosted: HostedServer;
  try {
    hosted = await createHostedServer(config);
  } catch (error) {
    // A wrong-network chain reader, a database that cannot be opened: refuse to start, and say why.
    const code = (error as { code?: string }).code;
    process.stderr.write(`error: ${code ? `${code} ` : ""}${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = EXIT_MISCONFIGURED;
    return;
  }
  const { log } = hosted;
  log.info("starting", { network: config.network, ...hosted.notes, devTools: config.devTools, publicUrl: config.publicUrl ?? null, watcher: config.watcher.enabled && hosted.watcher !== undefined });
  if (!config.chain) log.warn("no chain reader: set BLOCKFROST_PROJECT_ID (or BLOCKFROST_URL) — until then wallets, sending and the explorer answer 503");
  if (!config.smtp) log.warn("CARDAFIN_DEV_MAIL=inbox: emails are NOT sent; each is kept in mail.jsonl in the data folder, sign-in codes included (test networks only)");
  if (hosted.notes.secretsSealed > 0) log.info("stored secrets sealed with the current secret key", { sealed: hosted.notes.secretsSealed, key: hosted.notes.secretKey });
  if (hosted.notes.secretsUnreadable > 0) log.error("some stored secrets cannot be opened with CARDAFIN_SECRET_KEY or CARDAFIN_SECRET_KEYS_OLD; what they protect will not work until the key that sealed them is given back", { unreadable: hosted.notes.secretsUnreadable });
  if (!config.publicUrl) log.warn("no CARDAFIN_PUBLIC_URL: emails carry no links, other websites cannot use \"Sign in with Cardafin\", and wallet sign-in signatures are checked against each request's Host header instead of this site's own name — set it before other people use this server");
  for (const variable of config.walletStores.ignored) log.warn("a wallet store link is not an https link to that store's own site, and is left out: the \"Get the wallet\" button stays off for that browser", { variable });
  if (config.devTools) log.warn("CARDAFIN_DEV_TOOLS is on: every email, sign-in codes included, is shown at /inbox to anyone who opens it");
  if (!config.secureCookies) log.warn("CARDAFIN_COOKIE_SECURE is off: session cookies travel over plain http — for local testing only");

  // One origin for the website and the API, so the session cookie works.
  const server = createServer((req, res) => {
    void hosted.handler(req, res);
  });
  // A slow or silent client must not hold a connection for ever.
  server.requestTimeout = 60_000;
  server.headersTimeout = 20_000;
  server.on("error", (error) => {
    process.stderr.write(`error: could not listen on ${config.host ?? "*"}:${config.httpPort}: ${error.message}\n`);
    void hosted.close().finally(() => process.exit(EXIT_MISCONFIGURED));
  });
  server.listen(config.httpPort, config.host, () => {
    log.info("listening", { port: config.httpPort, host: config.host ?? "*", network: config.network });
    hosted.start();
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info("shutting down", { signal });
    // Stop taking requests, let the ones in flight finish, then close what is open — in that order.
    const force = setTimeout(() => {
      log.warn("shutting down: requests still in flight after the grace period; closing anyway");
      server.closeAllConnections();
    }, SHUTDOWN_GRACE_MS);
    force.unref();
    server.close(() => {
      void hosted
        .close()
        .catch((error) => log.error("shutting down: closing failed", { error }))
        .finally(() => {
          log.info("stopped");
          process.exit(0);
        });
    });
    server.closeIdleConnections();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

await main();
