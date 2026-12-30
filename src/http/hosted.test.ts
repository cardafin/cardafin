// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The hosted server, whole: built from an environment the way `npm run
// serve` builds it, over an in-memory SQLite and a fake Blockfrost (the
// recorded shapes in src/adapters/blockfrost/fixtures.ts). Nothing here
// opens the network or needs node_modules.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { fakeBlockfrost, fixtureRoutes, BOB_1, BOB_STAKE, TX_PAY } from "../adapters/blockfrost/fixtures.ts";
import { loadServerConfig } from "../config.ts";
import type { LogLevel } from "../ports/logger.ts";
import type { OutgoingEmail } from "../ports/mailer.ts";
import { createHostedServer, forwardedAddress } from "./hosted.ts";

const KEY = "preprodObviouslyFakeProjectId0000";
/** Thirty-two obviously made-up bytes, in base64: the key that seals stored secrets, for these tests only. */
const SECRET_KEY = Buffer.from("cardafin-test-secret-key-0123456").toString("base64");
/** What every server must be told before it starts: its sealing key, and (with no SMTP) that emails are to be kept, not sent. */
const NEEDED = { CARDAFIN_SECRET_KEY: SECRET_KEY, CARDAFIN_DEV_MAIL: "inbox" };
const PREPROD = "https://cardano-preprod.blockfrost.io/api/v0";
const MAINNET = "https://cardano-mainnet.blockfrost.io/api/v0";

type Logged = { level: LogLevel; msg: string; data: Record<string, unknown> };

async function boot(t: test.TestContext, env: Record<string, string>, opts: { routes?: Record<string, unknown>; base?: string; mailer?: boolean } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-hosted-"));
  // Mainnet refuses a database that forgets: it gets a file, like a real one would.
  const database = env["CARDAFIN_NETWORK"] === "Mainnet" ? `sqlite:${path.join(dataDir, "cardafin.sqlite")}` : "sqlite::memory:";
  const { CARDAFIN_DEV_MAIL: devMail, ...needed } = NEEDED;
  const loaded = loadServerConfig({ ...needed, ...("SMTP_URL" in env ? {} : { CARDAFIN_DEV_MAIL: devMail }), DATABASE_URL: database, CARDAFIN_DATA_DIR: dataDir, CARDAFIN_COOKIE_SECURE: "false", CARDAFIN_WATCHER: "0", ...env });
  if (!loaded.ok) assert.fail(`${loaded.error.code} ${loaded.error.message}`);
  const api = fakeBlockfrost(opts.base ?? PREPROD, opts.routes);
  const prices: string[] = [];
  const fetcher = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith("https://api.coingecko.com/")) {
      prices.push(url);
      return new Response(JSON.stringify({ cardano: { usd: 0.5, eur: 0.45 } }), { status: 200 });
    }
    return api.fetch(input, init);
  }) as typeof fetch;
  const logs: Logged[] = [];
  const sent: OutgoingEmail[] = [];
  const hosted = await createHostedServer(loaded.value, {
    fetch: fetcher,
    logSink: (level, msg, data) => logs.push({ level, msg, data }),
    ...(opts.mailer ? { mailer: { send: async (e) => void sent.push(e) } } : {}),
  });
  const server = createServer((req, res) => void hosted.handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    server.close();
    await hosted.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = async (p: string, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${p}`, { headers });
    const text = await res.text();
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {
      // a page
    }
    return { status: res.status, body: body as Record<string, any>, text, headers: res.headers };
  };
  const post = async (p: string, body: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${p}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, any>, headers: res.headers };
  };
  return { hosted, api, base, get, post, logs, sent, dataDir, prices, config: loaded.value };
}

test("it starts with a network, a sealing key and somewhere for email to go: SQLite, no chain reader, emails kept — and says so in health", async (t) => {
  const s = await boot(t, { CARDAFIN_NETWORK: "Preprod" });
  const health = await s.get("/v1/health");
  assert.equal(health.status, 200);
  assert.deepEqual(health.body, {
    ok: true,
    network: "Preprod",
    version: health.body["version"],
    database: { ok: true, kind: "sqlite" },
    chain: { ok: false, configured: false },
    mailer: { ok: true, kind: "inbox", sent: 0, failed: 0 },
    watcher: { running: false, reason: "turned off (CARDAFIN_WATCHER)" },
    sending: true,
  });
  // The website is there; what needs the chain says it is not set up, rather than failing.
  const front = await s.get("/");
  assert.equal(front.status, 200);
  assert.match(front.headers.get("content-type") ?? "", /text\/html/);
  assert.match(front.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.equal((await s.get("/v1/explorer/summary")).status, 503);
  assert.deepEqual((await s.get("/v1/networks")).body, { current: "Preprod", realMoney: false, networks: [] });
  assert.equal((await s.get("/v1/rates")).body["source"], "made-up");
});

// Every page asks "is this the dev console?" (web/dev-config.mjs). A published server answers, so the
// browser's console stays clean, and what it answers switches nothing on.
test("what the pages ask about dev tools: a published server answers 200 and 'no', with nothing in it that enables dev behaviour", async (t) => {
  for (const env of [{ CARDAFIN_NETWORK: "Preprod", BLOCKFROST_PROJECT_ID: KEY }, { CARDAFIN_NETWORK: "Preview", CARDAFIN_DEV_TOOLS: "1" }] as Record<string, string>[]) {
    const s = await boot(t, env);
    const asked = await s.get("/dev-tools.json");
    assert.equal(asked.status, 200);
    assert.match(asked.headers.get("content-type") ?? "", /^application\/json/);
    // The whole answer, to the letter: no network, no API key, no sign-in code, and `dev` is false and not merely missing.
    assert.deepEqual(asked.body, { dev: false });
    assert.equal(/apiKey|emailCode|network|true|111111/i.test(asked.text), false, asked.text);
    // The dev console's own addresses are still not there, with the test inbox on or off.
    for (const p of ["/dev/config", "/dev/wallet/lib/service.js", "/dev/clock", "/testnet", "/testnet/api/users"]) assert.equal((await s.get(p)).status, 404, p);
    assert.equal((await fetch(`${s.base}/dev-tools.json`, { method: "POST", body: "{}" })).status, 404, "a file, read only");
  }
});

test("where the wallet is listed: the pages are told the store links from the settings, checked, and nothing when there are none", async (t) => {
  const none = await boot(t, { CARDAFIN_NETWORK: "Preprod", BLOCKFROST_PROJECT_ID: KEY });
  const empty = await none.get("/wallet-stores.json");
  assert.equal(empty.status, 200);
  assert.match(empty.headers.get("content-type") ?? "", /^application\/json/);
  assert.deepEqual(empty.body, { chrome: null, edge: null, firefox: null, safari: null });

  const firefox = "https://addons.mozilla.org/en-US/firefox/addon/cardafin-web-wallet/";
  const s = await boot(t, {
    CARDAFIN_NETWORK: "Preprod",
    BLOCKFROST_PROJECT_ID: KEY,
    CARDAFIN_WALLET_STORE_FIREFOX: firefox,
    // Not the Chrome Web Store: never handed to a page, whatever it is.
    CARDAFIN_WALLET_STORE_CHROME: "https://downloads.example/cardafin-wallet.crx",
    CARDAFIN_WALLET_STORE_SAFARI: "http://apps.apple.com/app/x",
  });
  const asked = await s.get("/wallet-stores.json");
  assert.deepEqual(asked.body, { chrome: null, edge: null, firefox, safari: null });
  assert.doesNotMatch(asked.text, /downloads\.example|http:/);
  assert.equal((await fetch(`${s.base}/wallet-stores.json`, { method: "POST", body: "{}" })).status, 404, "read only");
  // The page that shows them, and the address other pages link to.
  for (const page of ["/get-wallet", "/wallet-get.mjs", "/browser.mjs", "/pages/get-wallet.mjs"]) assert.equal((await s.get(page)).status, 200, page);
  assert.equal((await s.get("/browser.test.mjs")).status, 404);
});

test("the whole surface on one origin: pages, the API, the chain through the reader, and none of the development pages", async (t) => {
  const s = await boot(t, { CARDAFIN_NETWORK: "Preprod", BLOCKFROST_PROJECT_ID: KEY, CARDAFIN_SITES: "Preprod=https://preprod.cardafin.example,Mainnet=https://cardafin.example", CARDAFIN_WATCHER: "1" });
  for (const page of ["/", "/signin", "/explorer", "/app.css", "/pictures.css", "/pictures.mjs", "/kit.mjs", "/shell.mjs", "/@someone", "/fonts/atkinson-next.woff2"]) assert.equal((await s.get(page)).status, 200, page);
  for (const page of ["/testnet", "/testnet/api/users", "/inbox", "/dev/inbox", "/dev/config", "/drafts/index.html", "/design", "/auth.test.mjs", "/../package.json", "/nothing-here"]) assert.equal((await s.get(page)).status, 404, page);
  // The server holds no wallet: the older machine routes are gone, with or without a key.
  assert.equal((await s.get("/v1/wallet/address")).status, 404);
  assert.equal((await s.get("/v1/nothing")).status, 404);
  // A person in a browser gets the not-found page in the site's look, still with status 404 and the site's headers.
  const lost = await s.get("/nothing-here", { accept: "text/html,application/xhtml+xml" });
  assert.equal(lost.status, 404);
  assert.match(lost.headers.get("content-type") ?? "", /text\/html/);
  assert.match(lost.headers.get("content-security-policy") ?? "", /script-src 'self'/);
  assert.match(String(lost.body), /<title>Not found · cardafin<\/title>/);

  const tx = await s.get(`/v1/explorer/tx?hash=${TX_PAY}`);
  assert.equal(tx.status, 200);
  assert.equal(tx.body["movement"].moved.lovelace, "42440000");
  const address = await s.get(`/v1/explorer/address?address=${BOB_1}`);
  assert.equal(address.body["stakeAddress"], BOB_STAKE);
  assert.equal(s.api.calls[0]!.headers["project_id"], KEY, "the key travels as the project_id header");

  assert.deepEqual((await s.get("/v1/networks")).body, {
    current: "Preprod",
    realMoney: false,
    networks: [{ name: "Preprod", url: "", current: true }, { name: "Mainnet", url: "https://cardafin.example", current: false }],
  });
  const health = (await s.get("/v1/health")).body;
  assert.deepEqual([health["chain"].ok, health["chain"].host, health["chain"].block], [true, "cardano-preprod.blockfrost.io", 100]);
  assert.equal(health["watcher"].running, false, "built, and started only by start()");
  s.hosted.start();
  assert.equal((await s.hosted.health()).watcher.running === false, true, "health is worked out at most every few seconds");
  assert.equal(s.hosted.watcher?.status().running, true);
});

test("signing in with no SMTP, emails kept (CARDAFIN_DEV_MAIL=inbox): the code is in the mail file and at /inbox with the dev tools — and nowhere in the log or on the console", async (t) => {
  const lines: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  // Anything written straight to stderr, for the length of this test.
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  t.after(() => {
    process.stderr.write = write;
  });
  const s = await boot(t, { CARDAFIN_NETWORK: "Preview", CARDAFIN_DEV_TOOLS: "1" });
  const email = "server-builder@example.com";
  assert.equal((await s.post("/v1/sessions/email/start", { email })).status, 200);
  process.stderr.write = write;

  const kept = (await s.get("/dev/inbox")).body["messages"][0];
  const code = /(\d{3}) (\d{3}) is your cardafin sign-in code/.exec(kept.subject)!.slice(1, 3).join("");
  // The log says an email was kept, and to whom, masked. The code, spaced or not, is in neither the log nor stderr.
  const logged = JSON.stringify(s.logs) + lines.join("");
  assert.ok(s.logs.some((l) => /email kept, not sent/.test(l.msg)), "the log says an email was kept");
  for (const secret of [code, `${code.slice(0, 3)} ${code.slice(3)}`, "is your cardafin sign-in code", email]) assert.equal(logged.includes(secret), false, `"${secret}" must not be logged`);
  const file = await readFile(path.join(s.dataDir, "mail.jsonl"), "utf8");
  assert.match(file, new RegExp(`"to":"${email}"`));
  const inbox = await s.get("/dev/inbox");
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body["messages"][0].to, email);
  assert.equal((await s.get("/inbox")).status, 200);

  const verify = await s.post("/v1/sessions/email/verify", { email, code });
  assert.equal(verify.status, 200);
  const cookie = verify.headers.get("set-cookie")!.split(";")[0]!;
  assert.match(cookie, /^cardafin_session=cfs_/);
  assert.equal((await s.get("/v1/profiles/me", { cookie })).body["emails"][0].email, email);
  // Its notification settings are there from the start: emails on, every wallet, no minimum.
  assert.deepEqual((await s.get("/v1/notifications/settings", { cookie })).body, { settings: { email: true, minLovelace: "0", wallets: "all" }, emailTo: email, watching: false, canEmail: true });
  const saved = await s.post("/v1/notifications/settings", { email: false, minLovelace: "5000000", wallets: ["wal_abc"] }, { cookie });
  assert.deepEqual(saved.body, { settings: { email: false, minLovelace: "5000000", wallets: ["wal_abc"] } });
  assert.equal((await s.post("/v1/notifications/settings", { minLovelace: "-1" }, { cookie })).status, 400);
  assert.equal((await s.post("/v1/notifications/settings", { wallets: "some" }, { cookie })).status, 400);
  assert.equal((await s.post("/v1/notifications/settings", { sms: true }, { cookie })).status, 400);
  assert.deepEqual((await s.get("/v1/notifications/events", { cookie })).body, { items: [], cursor: 0 });
  assert.equal((await s.get("/v1/notifications/settings")).status, 401);
  assert.equal((await s.get("/v1/health")).body["mailer"].sent, 1);
});

test("without the dev tools there is no inbox to read, even though emails are kept, not sent", async (t) => {
  const s = await boot(t, { CARDAFIN_NETWORK: "Preview" });
  assert.equal((await s.get("/dev/inbox")).status, 404);
  assert.equal((await s.get("/inbox")).status, 404);
});

test("Mainnet is read-only: real prices, the chain readable, and every route that sends refused — with the chain's submit shut behind it", async (t) => {
  const routes = { ...fixtureRoutes(), "/genesis": { ...(fixtureRoutes()["/genesis"] as object), network_magic: 764824073 } };
  const s = await boot(
    t,
    { CARDAFIN_NETWORK: "Mainnet", BLOCKFROST_PROJECT_ID: "mainnetObviouslyFakeProjectId0000", SMTP_URL: "smtp://mail.example:587", MAIL_FROM: "cardafin <no-reply@cardafin.example>", CARDAFIN_COOKIE_SECURE: "true", CARDAFIN_PUBLIC_URL: "https://cardafin.example" },
    { routes, base: MAINNET, mailer: true },
  );
  const health = (await s.get("/v1/health")).body;
  assert.deepEqual([health["network"], health["readOnly"], health["sending"], health["mailer"].kind], ["Mainnet", true, false, "smtp"]);
  assert.equal((await s.get("/v1/networks")).body["realMoney"], true);
  const rates = (await s.get("/v1/rates")).body;
  assert.deepEqual([rates["source"], rates["ada"].USD], ["CoinGecko", 0.5]);
  assert.equal((await s.get(`/v1/explorer/tx?hash=${TX_PAY}`)).status, 200, "looking is allowed");
  for (const route of ["/v1/accounts/send/quote", "/v1/accounts/send/submit", "/v1/accounts/move", "/v1/accounts/delegation", "/v1/assets/mint", "/v1/assets/burn", "/v1/assets/submit"]) {
    const refused = await s.post(route, {});
    assert.deepEqual([refused.status, refused.body["error"]?.code], [403, "MAINNET_READ_ONLY"], route);
  }
  assert.equal(s.api.calls.some((c) => c.method === "POST"), false, "nothing was posted to the chain reader");
  assert.equal(s.hosted.notes.readOnly, true);
  // The dev pages are as absent as ever.
  assert.equal((await s.get("/inbox")).status, 404);
});

test("a chain reader for another network stops the server before it serves anything", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-hosted-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const mainnetChain = { ...fixtureRoutes(), "/genesis": { ...(fixtureRoutes()["/genesis"] as object), network_magic: 764824073 } };
  // A reader of one's own (no telltale key prefix), pointed at the wrong network.
  const loaded = loadServerConfig({ ...NEEDED, CARDAFIN_NETWORK: "Preprod", BLOCKFROST_URL: "http://localhost:3000", DATABASE_URL: "sqlite::memory:", CARDAFIN_DATA_DIR: dataDir });
  assert.ok(loaded.ok);
  const api = fakeBlockfrost("http://localhost:3000", mainnetChain);
  await assert.rejects(createHostedServer(loaded.value, { fetch: api.fetch, logSink: () => {} }), /the chain reader is on Mainnet, but CARDAFIN_NETWORK is Preprod/);
});

test("a chain reader that is down does not stop the site: health says so, with 200, and the key never appears", async (t) => {
  const down = (async () => {
    throw new TypeError(`connect ECONNREFUSED (project ${KEY})`);
  }) as unknown as typeof fetch;
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-hosted-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const loaded = loadServerConfig({ ...NEEDED, CARDAFIN_NETWORK: "Preprod", BLOCKFROST_PROJECT_ID: KEY, BLOCKFROST_URL: "http://127.0.0.1:9", DATABASE_URL: "sqlite::memory:", CARDAFIN_DATA_DIR: dataDir, CARDAFIN_WATCHER: "0" });
  assert.ok(loaded.ok);
  const logs: Logged[] = [];
  // The client's retries wait half a second and more between tries: not in a test.
  const hosted = await createHostedServer(loaded.value, { fetch: down, sleep: async () => {}, logSink: (level, msg, data) => logs.push({ level, msg, data }) });
  t.after(() => hosted.close());
  const server = createServer((req, res) => void hosted.handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/health`);
  const text = await res.text();
  assert.equal(res.status, 200, "the database is fine, so the site is up");
  const body = JSON.parse(text) as Record<string, any>;
  assert.deepEqual([body["ok"], body["chain"].ok, body["chain"].configured], [true, false, true]);
  assert.match(body["chain"].error, /could not|answered nothing|ECONNREFUSED/);
  assert.equal(text.includes(KEY), false, "not in the health answer");
  assert.equal(JSON.stringify(logs).includes(KEY), false, "not in the log");
  assert.ok(logs.some((l) => l.level === "warn" && /chain reader/.test(l.msg)));
});

test("the client's address behind a proxy: the one our own proxy wrote, and only when told to trust it", () => {
  assert.equal(forwardedAddress("203.0.113.7", 1), "203.0.113.7");
  assert.equal(forwardedAddress("198.51.100.1, 203.0.113.7", 1), "203.0.113.7", "what the client claimed is ignored");
  assert.equal(forwardedAddress("198.51.100.1, 203.0.113.7, 10.0.0.2", 2), "203.0.113.7");
  assert.equal(forwardedAddress("2001:db8::1", 1), "2001:db8::1");
  assert.equal(forwardedAddress("203.0.113.7", 0), undefined);
  assert.equal(forwardedAddress(undefined, 1), undefined);
  assert.equal(forwardedAddress("<script>", 1), undefined);
  assert.equal(forwardedAddress("203.0.113.7", 3), undefined);
});

// --- a private devnet (CARDAFIN_DEVNET_MAGIC) ---------------------------------------------------

const DEVNET_PARAMS = { min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, key_deposit: "2000000", protocol_major_ver: 11, max_val_size: "5000", coins_per_utxo_size: "4310" };
const devnetRoutes = (magic: number, params: Record<string, unknown> = DEVNET_PARAMS, slotLength = 1): Record<string, unknown> => ({
  ...fixtureRoutes(),
  "/genesis": { ...(fixtureRoutes()["/genesis"] as object), network_magic: magic, slot_length: slotLength },
  "/epochs/latest/parameters": params,
});

async function devnetServer(t: test.TestContext, routes: Record<string, unknown>, logs: Logged[] = []) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-hosted-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const loaded = loadServerConfig({ ...NEEDED, CARDAFIN_NETWORK: "Preview", CARDAFIN_DEVNET_MAGIC: "42", BLOCKFROST_URL: "http://127.0.0.1:18080/api/v1", DATABASE_URL: "sqlite::memory:", CARDAFIN_DATA_DIR: dataDir, CARDAFIN_WATCHER: "0" });
  assert.ok(loaded.ok);
  const api = fakeBlockfrost("http://127.0.0.1:18080/api/v1", routes);
  return createHostedServer(loaded.value, { fetch: api.fetch, sleep: async () => {}, logSink: (level, msg, data) => logs.push({ level, msg, data }) });
}

test("a named devnet whose rules are the ones transactions are built for starts, and says what it is", async (t) => {
  const logs: Logged[] = [];
  const hosted = await devnetServer(t, devnetRoutes(42), logs);
  t.after(() => hosted.close());
  assert.ok(logs.some((l) => l.level === "info" && /a private devnet is standing in for this test network/.test(l.msg)));
  assert.equal(logs.some((l) => /rules differ|does not say some of the network's rules/.test(l.msg)), false);
  assert.equal((await hosted.health()).chain.ok, true);
  // In the site it is "Local", not the public test network whose addresses it borrows.
  const server = createServer((req, res) => void hosted.handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const networks = await (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/networks`)).json();
  assert.deepEqual(networks, { current: "Local", realMoney: false, networks: [] });
});

test("a named devnet is refused when the reader is on another network, or on a devnet with other rules", async (t) => {
  await assert.rejects(devnetServer(t, devnetRoutes(1)), /CARDAFIN_DEVNET_MAGIC is 42, but the chain reader is on Preprod/);
  await assert.rejects(devnetServer(t, devnetRoutes(43)), /is on a network with magic 43/);
  await assert.rejects(devnetServer(t, devnetRoutes(42, { ...DEVNET_PARAMS, min_fee_a: 50 })), /this devnet's rules are not the ones cardafin builds transactions for: minFeeA is 50 on this network; cardafin builds with 44/);
  await assert.rejects(devnetServer(t, devnetRoutes(42, DEVNET_PARAMS, 0.2)), /a slot lasts 0.2 s on this network; cardafin counts one slot a second/);
  await assert.rejects(devnetServer(t, devnetRoutes(42, { ...DEVNET_PARAMS, key_deposit: "400000" })), /the stake key deposit is 400000 lovelace/);
});
