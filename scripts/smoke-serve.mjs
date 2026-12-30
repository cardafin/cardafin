#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Smoke-test `npm run serve` — the production entry point — with its real
// adapters: Postgres (DATABASE_URL, from scripts/with-postgres.mjs), SMTP
// (a local SMTP catcher started here) and the public website. No chain
// reader is configured: signing up touches no chain, and the server says in
// /v1/health that it has none.
//
//   npm run smoke:serve
//
// Starts the server, signs up by email (the code is read out of the SMTP
// catcher), claims a username, reads the profile, signs out, and checks the
// old cookie is refused. Exits non-zero on the first thing that is wrong.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer as createTcpServer } from "node:net";
import process from "node:process";

function smtpCatcher() {
  const mails = [];
  const server = createTcpServer((socket) => {
    let buffer = "";
    let data = false;
    socket.write("220 smoke ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString();
      for (;;) {
        if (data) {
          const end = buffer.indexOf("\r\n.\r\n");
          if (end === -1) return;
          mails.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          data = false;
          socket.write("250 queued\r\n");
          continue;
        }
        const eol = buffer.indexOf("\r\n");
        if (eol === -1) return;
        const line = buffer.slice(0, eol).toUpperCase();
        buffer = buffer.slice(eol + 2);
        if (line.startsWith("EHLO") || line.startsWith("HELO")) socket.write("250-smoke\r\n250 8BITMIME\r\n");
        else if (line.startsWith("DATA")) { data = true; socket.write("354 go\r\n"); }
        else if (line.startsWith("QUIT")) { socket.end("221 bye\r\n"); return; }
        else socket.write("250 ok\r\n");
      }
    });
  });
  return { server, mails };
}

const step = (text) => process.stdout.write(`  ✓ ${text}\n`);
function check(condition, text) {
  if (!condition) throw new Error(text);
}

if (!process.env.DATABASE_URL) {
  process.stderr.write("run this through scripts/with-postgres.mjs (npm run smoke:serve)\n");
  process.exit(2);
}

// Without the key that seals stored secrets the server must refuse to start (exit 2), before it opens anything.
{
  const refused = spawn(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/http/server.ts"], {
    env: { ...process.env, CARDAFIN_NETWORK: "Preview", CARDAFIN_HTTP_PORT: "1", CARDAFIN_SECRET_KEY: "", CARDAFIN_DEV_MAIL: "inbox", SMTP_URL: "", BLOCKFROST_PROJECT_ID: "", BLOCKFROST_URL: "" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let said = "";
  refused.stderr.on("data", (c) => { said += c; });
  const code = await new Promise((resolve) => refused.on("exit", resolve));
  if (code !== 2 || !/CARDAFIN_SECRET_KEY is needed/.test(said)) {
    process.stderr.write(`smoke test FAILED: without CARDAFIN_SECRET_KEY the server should refuse to start (exit 2); it exited ${code}: ${said.slice(0, 300)}\n`);
    process.exit(1);
  }
  step("without CARDAFIN_SECRET_KEY the server refuses to start");
}

const smtp = smtpCatcher();
await new Promise((resolve) => smtp.server.listen(0, "127.0.0.1", resolve));
const port = 20000 + Math.floor(Math.random() * 20000);
const child = spawn(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/http/server.ts"], {
  env: {
    ...process.env,
    CARDAFIN_NETWORK: "Preview",
    BLOCKFROST_PROJECT_ID: "",
    BLOCKFROST_URL: "",
    CARDAFIN_HTTP_PORT: String(port),
    CARDAFIN_HOST: "127.0.0.1",
    CARDAFIN_API_KEYS: "obviously_fake_key_4",
    SMTP_URL: `smtp://127.0.0.1:${smtp.server.address().port}?ignoreTLS=true`,
    MAIL_FROM: "cardafin <no-reply@example.com>",
    CARDAFIN_COOKIE_SECURE: "false",
    // The key that seals stored secrets: required. A throwaway one for a throwaway database.
    CARDAFIN_SECRET_KEY: randomBytes(32).toString("base64"),
    CARDAFIN_DEV_MAIL: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
child.stdout.on("data", (c) => { log += c; });
child.stderr.on("data", (c) => { log += c; });

const base = `http://127.0.0.1:${port}`;
let exit = 0;
try {
  for (let i = 0; ; i++) {
    try {
      if ((await fetch(`${base}/v1/health`)).ok) break;
    } catch {
      // not listening yet
    }
    if (i > 100) throw new Error(`the server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  step("npm run serve started against Postgres and SMTP");
  const health = await (await fetch(`${base}/v1/health`)).json();
  check(health.database?.ok === true && health.database?.kind === "postgres", `the server is not on Postgres: ${JSON.stringify(health.database)}`);
  check(health.mailer?.kind === "smtp", "the server is not sending over SMTP");
  check(health.chain?.configured === false, "no chain reader was configured, and health should say so");
  step("health: Postgres, SMTP, and no chain reader");

  const landing = await fetch(`${base}/`);
  check(landing.ok && /<title>[^<]*cardafin/i.test(await landing.text()), "the landing page is not served at /");
  check((landing.headers.get("content-security-policy") ?? "").includes("script-src 'self'"), "no CSP on the landing page");
  const csp = landing.headers.get("content-security-policy") ?? "";
  check(!csp.includes("unsafe-inline") && csp.includes("style-src 'self'") && csp.includes("style-src-attr 'none'") && csp.includes("frame-ancestors 'none'"), `the page's CSP lets inline styles or frames through: ${csp}`);
  check(landing.headers.get("x-content-type-options") === "nosniff" && landing.headers.get("cross-origin-opener-policy") === "same-origin", "the page is missing nosniff or COOP");
  check(health.ok !== undefined && (await fetch(`${base}/v1/health`)).headers.get("x-content-type-options") === "nosniff", "the API is missing nosniff");
  // The header's Dev menu appears only where /dev/config answers: never here.
  for (const dev of ["/dev/config", "/dev/inbox", "/testnet", "/testnet/api/users", "/inbox", "/drafts"]) {
    check((await fetch(`${base}${dev}`)).status !== 200, `${dev} must not be published (it is development only)`);
  }
  check((await fetch(`${base}/@someone`)).ok, "public profile pages are served at /@username");
  step("the website is served at /, with security headers, and without the dev console");

  const post = (path, body, cookie) => fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
  const email = `smoke-${Date.now()}@example.com`;
  check((await post("/v1/sessions/email/start", { email })).ok, "email/start failed");
  for (let i = 0; i < 50 && smtp.mails.length === 0; i++) await new Promise((r) => setTimeout(r, 100));
  const code = /(\d{3}) (\d{3}) is your cardafin sign-in code/.exec(smtp.mails.at(-1) ?? "")?.slice(1, 3).join("");
  check(code, "no sign-in code reached the SMTP server");
  step(`a sign-in code went out over SMTP to ${email}`);

  const verify = await post("/v1/sessions/email/verify", { email, code });
  const cookie = verify.headers.get("set-cookie")?.split(";")[0];
  check(verify.ok && cookie?.startsWith("cardafin_session=cfs_"), "verify did not sign in");
  step("the code signed in and set the session cookie");

  const username = `smoke_${Date.now().toString(36)}`;
  check((await post("/v1/profiles/username", { username }, cookie)).ok, "username claim failed");
  const me = await (await fetch(`${base}/v1/profiles/me`, { headers: { cookie } })).json();
  check(me.username === username && me.emails[0]?.email === email, "the profile read back wrong");
  step(`@${username} claimed, and the profile reads back from Postgres`);

  check((await post("/v1/sessions/signout", {}, cookie)).ok, "sign-out failed");
  check((await fetch(`${base}/v1/profiles/me`, { headers: { cookie } })).status === 401, "the old cookie still works");
  step("signed out, and the old cookie is refused");
  // The hosted server holds no wallet: the older machine routes are not mounted, with a key or without.
  check((await fetch(`${base}/v1/wallet/address`, { headers: { authorization: "Bearer obviously_fake_key_4" } })).status === 404, "the server-wallet routes must not exist on the hosted server");
  step("no server-held wallet: /v1/wallet/* is not there");
  // Stopping: SIGTERM, a clean exit.
  const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code)));
  child.kill("SIGTERM");
  check((await exited) === 0, "the server did not shut down cleanly on SIGTERM");
  check(/"msg":"stopped"/.test(log), "the server did not say it stopped");
  step("SIGTERM: closed the database and exited 0");
  process.stdout.write("smoke test passed\n");
} catch (error) {
  process.stderr.write(`smoke test FAILED: ${error.message}\n`);
  exit = 1;
} finally {
  child.kill();
  smtp.server.close();
}
process.exit(exit);
