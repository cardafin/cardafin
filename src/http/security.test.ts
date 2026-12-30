// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The hosted server, looked at the way someone who means it harm looks at
// it. Built from an environment exactly as `npm run serve` builds it (https
// cookies, a public URL, a sealing key), over a SQLite file, and asked over
// real HTTP. Each test here guards a finding in docs/SECURITY-REVIEW.md.
//
// Nothing opens the network, and no real key or phrase is anywhere in it.

import { createServer, request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { BOB_1, fakeBlockfrost } from "../adapters/blockfrost/fixtures.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { createTestSigner } from "../capabilities/identity/testkit.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { CapabilityRoute } from "../capabilities/types.ts";
import { loadServerConfig } from "../config.ts";
import type { ServerConfig } from "../config.ts";
import type { LogLevel } from "../ports/logger.ts";
import { systemClock } from "../services/clock.ts";
import { nullLogger } from "../services/logger.ts";
import { createHostedServer } from "./hosted.ts";
import { ROUTE_LIMITS } from "./route-limits.ts";
import { API_CSP, SITE_CSP } from "./site.ts";

const key = (text: string): string => Buffer.from(text).toString("base64");
/** Thirty-two obviously made-up bytes each: sealing keys for these tests and for nothing else. */
const KEY_A = `a:${key("cardafin-test-secret-key-AAAAAAA")}`;
const KEY_B = `b:${key("cardafin-test-secret-key-BBBBBBB")}`;
const KEY_C = `c:${key("cardafin-test-secret-key-CCCCCCC")}`;
const SITE = "https://cardafin.test";
const DOMAIN = "cardafin.test";

type Logged = { level: LogLevel; msg: string; data: Record<string, unknown> };
type Answer = { status: number; body: any; text: string; headers: Headers; cookies: string[] };

async function boot(t: test.TestContext, env: Record<string, string> = {}, opts: { dataDir?: string; change?: (c: ServerConfig) => ServerConfig } = {}) {
  const dataDir = opts.dataDir ?? (await mkdtemp(path.join(os.tmpdir(), "cardafin-security-")));
  if (!opts.dataDir) t.after(() => rm(dataDir, { recursive: true, force: true }));
  const loaded = loadServerConfig({
    CARDAFIN_NETWORK: "Preprod",
    CARDAFIN_SECRET_KEY: KEY_A,
    CARDAFIN_DEV_MAIL: "inbox",
    CARDAFIN_DEV_TOOLS: "1",
    CARDAFIN_PUBLIC_URL: SITE,
    CARDAFIN_DATA_DIR: dataDir,
    CARDAFIN_WATCHER: "0",
    ...env,
  });
  if (!loaded.ok) assert.fail(`${loaded.error.code} ${loaded.error.message}`);
  const logs: Logged[] = [];
  // With a chain reader configured, it is the recorded Blockfrost: nothing here opens the network.
  const chain = loaded.value.chain ? { fetch: fakeBlockfrost(loaded.value.chain.url).fetch } : {};
  const hosted = await createHostedServer(opts.change ? opts.change(loaded.value) : loaded.value, { ...chain, logSink: (level, msg, data) => logs.push({ level, msg, data }) });
  const server = createServer((req, res) => void hosted.handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await hosted.close();
  };
  t.after(close);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, p: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const res = await fetch(`${base}${p}`, {
      method,
      redirect: "manual",
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      ...(body !== undefined ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed, text, headers: res.headers, cookies: res.headers.getSetCookie() };
  };
  const get = (p: string, headers: Record<string, string> = {}) => call("GET", p, undefined, headers);
  const post = (p: string, body: unknown = {}, headers: Record<string, string> = {}) => call("POST", p, body, headers);

  /** The sign-in code last kept for `email` (CARDAFIN_DEV_MAIL=inbox, with the dev tools on). */
  const codeFor = async (email: string): Promise<string> => {
    const messages = (await get("/dev/inbox")).body.messages as { to: string; subject: string }[];
    const subject = messages.find((m) => m.to === email)?.subject ?? "";
    return /(\d{3}) (\d{3})/.exec(subject)!.slice(1, 3).join("");
  };

  /** Sign up (or in) by email. `cookie` is the header to send; `token` the session token inside it. */
  const signIn = async (email: string, headers: Record<string, string> = {}) => {
    assert.equal((await post("/v1/sessions/email/start", { email })).status, 200);
    const verified = await post("/v1/sessions/email/verify", { email, code: await codeFor(email) }, headers);
    assert.equal(verified.status, 200, verified.text);
    const cookie = verified.cookies.map((c) => c.split(";")[0]!).find((c) => /=cfs_/.test(c))!;
    return { email, cookie, token: cookie.slice(cookie.indexOf("=") + 1), as: { cookie }, verified, accountId: verified.body.accountId as string };
  };

  /** A person with a username and a linked wallet. */
  const person = async (name: string) => {
    const who = await signIn(`${name}@example.com`);
    assert.equal((await post("/v1/profiles/username", { username: name }, who.as)).status, 200);
    const signer = createTestSigner();
    const challenge = await post("/v1/identity/challenge", { domain: DOMAIN, purpose: "link" });
    assert.equal(challenge.status, 200, challenge.text);
    const linked = await post("/v1/sessions/link/wallet", { nonce: challenge.body.nonce, domain: DOMAIN, signature: signer.signData(new TextEncoder().encode(challenge.body.message), 0), label: "Test wallet" }, who.as);
    assert.equal(linked.status, 200, linked.text);
    return { ...who, name, signer };
  };

  return { hosted, base, call, get, post, signIn, person, codeFor, logs, dataDir, close, config: loaded.value };
}

/** Every route every registered module declares, as the router mounts them. */
function allRoutes(): CapabilityRoute[] {
  const ctx = { network: "Preprod" as const, log: nullLogger(), clock: systemClock };
  return CAPABILITIES.flatMap((c) => c.routes(ctx));
}

// --- who may call what --------------------------------------------------------------------------

test("every route, signed out: nothing private answers, nothing falls over", async (t) => {
  const s = await boot(t);
  const routes = allRoutes();
  assert.ok(routes.length > 100, `the walk covers the whole table (${routes.length} routes)`);
  const wrong: string[] = [];
  const counts = { session: 0, "api-key": 0, public: 0 };
  for (const route of routes) {
    const access = route.access ?? "api-key";
    counts[access] += 1;
    const res = route.method === "GET" ? await s.get(`/v1${route.path}`) : await s.post(`/v1${route.path}`, {});
    const code = res.body?.error?.code as string | undefined;
    const what = `${route.method} /v1${route.path} (${access}) -> ${res.status} ${code ?? ""}`;
    if (res.status >= 500 && res.status !== 503) wrong.push(`${what}: a server error`);
    if (access === "session" && !(res.status === 401 && code === "NOT_SIGNED_IN")) wrong.push(`${what}: a signed-in route answered someone who is not`);
    // No machine keys are configured on this server: a machine route is closed, not open.
    if (access === "api-key" && ![401, 503].includes(res.status)) wrong.push(`${what}: a machine route answered without a key`);
    if (access !== "session" && res.status === 503 && !["NOT_CONFIGURED", "NO_API_KEYS"].includes(code ?? "")) wrong.push(`${what}: 503 for no stated reason`);
    // A made-up session cookie is nobody.
    if (access === "session") {
      const forged = route.method === "GET" ? await s.get(`/v1${route.path}`, { cookie: "__Host-cardafin_session=cfs_not-a-real-session-token-000000000000000000" }) : await s.post(`/v1${route.path}`, {}, { cookie: "cardafin_session=cfs_not-a-real-session-token-000000000000000000" });
      if (forged.status !== 401) wrong.push(`${what}: a made-up cookie got ${forged.status}`);
    }
  }
  assert.deepEqual(wrong, []);
  assert.ok(counts.session > 60 && counts.public > 10, JSON.stringify(counts));
});

test("every route a browser can POST to refuses another site's page, a sibling subdomain's, and anything that is not JSON", async (t) => {
  const s = await boot(t);
  const posts = allRoutes().filter((r) => r.method === "POST" && (r.access === "public" || r.access === "session"));
  assert.ok(posts.length > 50);
  const host = new URL(s.base).host;
  const wrong: string[] = [];
  for (const route of posts) {
    const p = `/v1${route.path}`;
    const check = async (why: string, headers: Record<string, string>, expected: number, body: unknown = {}) => {
      const res = await s.call("POST", p, body, headers);
      if (res.status !== expected) wrong.push(`POST ${p}: ${why} -> ${res.status}, expected ${expected}`);
    };
    await check("another site's Origin", { origin: "https://evil.example" }, 403);
    await check("Origin: null (a sandboxed frame)", { origin: "null" }, 403);
    await check("the browser says cross-site", { "sec-fetch-site": "cross-site" }, 403);
    await check("the browser says same-site (a sibling subdomain)", { "sec-fetch-site": "same-site" }, 403);
    await check("this host over plain http, where the site is https", { origin: `http://evil.example:${host.split(":")[1]}` }, 403);
    await check("a form", { "content-type": "application/x-www-form-urlencoded" }, 415, "a=1");
    await check("text/plain (what a cross-site form can send)", { "content-type": "text/plain" }, 415, "{}");
    await check("a type that only starts like JSON", { "content-type": "application/jsonp" }, 415, "{}");
  }
  assert.deepEqual(wrong, []);
  // And the other way round: this site's own page, as a browser reports it, is let through to the route's own answer.
  const own = await s.post("/v1/sessions/signout", {}, { origin: `https://${host}`, "sec-fetch-site": "same-origin" });
  assert.equal(own.status, 200);
  // No CORS anywhere on the API: a preflight gets no permission.
  const preflight = await s.call("OPTIONS", "/v1/sessions/current", undefined, { origin: "https://evil.example", "access-control-request-method": "POST" });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  assert.equal((await s.get("/v1/sessions/current", { origin: "https://evil.example" })).headers.get("access-control-allow-origin"), null);
});

test("one profile cannot read, change or remove what belongs to another", async (t) => {
  const s = await boot(t, { BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000" });
  const alice = await s.person("alice");
  const mallory = await s.person("mallory");

  // --- sessions ---
  const aliceSessions = (await s.get("/v1/sessions/list", alice.as)).body.sessions as { id: string; current: boolean }[];
  assert.equal(aliceSessions.length, 1);
  const stolen = await s.post("/v1/sessions/revoke", { id: aliceSessions[0]!.id }, mallory.as);
  assert.equal(stolen.status, 400, "another profile's session id is not a session of yours");
  assert.equal((await s.get("/v1/profiles/me", alice.as)).status, 200, "and it is still alive");
  assert.equal(((await s.get("/v1/sessions/list", mallory.as)).body.sessions as unknown[]).length, 1);
  // Unlinking somebody else's wallet or email by naming it does nothing to them.
  const aliceMethods = (await s.get("/v1/sessions/methods", alice.as)).body;
  assert.equal((await s.post("/v1/sessions/unlink", { kind: "wallet", rewardAddress: aliceMethods.wallets[0].rewardAddress }, mallory.as)).status, 400);
  assert.equal((await s.post("/v1/sessions/unlink", { kind: "email", email: alice.email }, mallory.as)).status, 400);
  assert.equal((await s.get("/v1/sessions/methods", alice.as)).body.wallets.length, 1);

  // --- the profile ---
  const me = (await s.get("/v1/profiles/me", mallory.as)).body;
  assert.equal(JSON.stringify(me).includes(alice.email), false);
  const pub = (await s.get("/v1/profiles/public?username=alice")).body;
  assert.equal(JSON.stringify(pub).includes(alice.email), false, "a public profile never carries an email");
  assert.equal(JSON.stringify(pub).includes("stake_test"), false, "nor a wallet");

  // --- the address book: a label has an id ---
  const label = await s.post("/v1/accounts/book/labels", { address: BOB_1, name: "Alice's landlord" }, alice.as);
  assert.equal(label.status, 200, label.text);
  const labelId = (await s.get("/v1/accounts/book", alice.as)).body.labels[0].id as string;
  assert.equal((await s.post("/v1/accounts/book/labels/update", { id: labelId, name: "Mallory was here" }, mallory.as)).status, 400);
  assert.equal((await s.post("/v1/accounts/book/labels/remove", { id: labelId }, mallory.as)).status, 400);
  const book = (await s.get("/v1/accounts/book", alice.as)).body;
  assert.deepEqual([book.labels.length, book.labels[0].name], [1, "Alice's landlord"]);
  assert.equal(JSON.stringify((await s.get("/v1/accounts/book", mallory.as)).body).includes("landlord"), false);

  // --- notification settings ---
  await s.post("/v1/notifications/settings", { email: false, minLovelace: "7000000" }, alice.as);
  assert.equal((await s.get("/v1/notifications/settings", mallory.as)).body.settings.minLovelace, "0");
  assert.equal((await s.get("/v1/notifications/settings", mallory.as)).body.emailTo, mallory.email);

  // --- a website of one's own, its secret, its keys, its callback, its deliveries ---
  const site = await s.post("/v1/apps/yours", { address: "shop.example.com" }, alice.as);
  assert.equal(site.status, 200, site.text);
  const madeKey = await s.post("/v1/apps/yours/keys", { domain: "shop.example.com", name: "server" }, alice.as);
  assert.equal(madeKey.status, 200, madeKey.text);
  assert.equal((await s.post("/v1/apps/yours/callback", { domain: "shop.example.com", url: "https://shop.example.com/hooks/cardafin" }, alice.as)).status, 200);
  const before = (await s.get("/v1/apps/yours/site?domain=shop.example.com", alice.as)).body;
  for (const [what, res] of [
    ["read it", await s.get("/v1/apps/yours/site?domain=shop.example.com", mallory.as)],
    ["read its deliveries", await s.get("/v1/apps/yours/deliveries?domain=shop.example.com", mallory.as)],
    ["make a new secret", await s.post("/v1/apps/yours/secret", { domain: "shop.example.com" }, mallory.as)],
    ["change its return addresses", await s.post("/v1/apps/yours/redirects", { domain: "shop.example.com", redirectUris: ["https://shop.example.com/evil"] }, mallory.as)],
    ["make a key", await s.post("/v1/apps/yours/keys", { domain: "shop.example.com", name: "mine now" }, mallory.as)],
    ["revoke its key", await s.post("/v1/apps/yours/keys/revoke", { domain: "shop.example.com", id: madeKey.body.id }, mallory.as)],
    ["point its callback elsewhere", await s.post("/v1/apps/yours/callback", { domain: "shop.example.com", url: "https://shop.example.com/evil" }, mallory.as)],
    ["send a test event", await s.post("/v1/apps/yours/callback/test", { domain: "shop.example.com" }, mallory.as)],
    ["remove it", await s.post("/v1/apps/yours/remove", { domain: "shop.example.com" }, mallory.as)],
  ] as const) {
    assert.equal(res.status, 400, `mallory could ${what}: ${res.text}`);
    assert.equal(res.body.error.details?.reason, "not-found", what);
  }
  assert.deepEqual((await s.get("/v1/apps/yours/site?domain=shop.example.com", alice.as)).body, before, "and nothing about it changed");
  assert.deepEqual((await s.get("/v1/apps/yours", mallory.as)).body.websites, []);
  // The key still works for the website's own server, and says only whose it is.
  const api = await s.get("/api/v1/website", { authorization: `Bearer ${madeKey.body.key}` });
  assert.deepEqual([api.status, api.body.domain], [200, "shop.example.com"]);
  // "Stop" on a website someone else uses does nothing to them.
  assert.deepEqual((await s.post("/v1/apps/used/stop", { id: site.body.id }, mallory.as)).body, { stopped: false });

  // --- what a payment request shows to anyone who has its id is the request, never the profile behind it ---
  const request = await s.post("/embed/api/pay", { to: "@alice", amount: "5" });
  assert.equal(request.status, 201, request.text);
  assert.equal(JSON.stringify(request.body).includes(alice.email), false);
  assert.equal(JSON.stringify(request.body).includes(alice.accountId), false);
  assert.equal((await s.post("/v1/apps/pay/paid", { request: request.body.id, payment: "pay_made_up_0000000000" }, mallory.as)).status, 400, "saying 'I paid' proves nothing");
});

test("someone who turned 'find me by username' off is nobody to everyone but themselves; paying an email says the same for a member as for nobody", async (t) => {
  const s = await boot(t, { BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000" });
  const alice = await s.person("alice");
  const mallory = await s.person("mallory");

  // --- the public profile ---
  const shown = await s.get("/v1/profiles/public?username=alice");
  assert.deepEqual([shown.status, shown.body.username], [200, "alice"]);
  const hide = await s.post("/v1/accounts/receiving", { findByUsername: false }, alice.as);
  assert.equal(hide.status, 200, hide.text);
  const nobody = await s.get("/v1/profiles/public?username=nobody_at_all");
  assert.equal(nobody.status, 404);
  for (const headers of [{}, mallory.as]) {
    const hidden = await s.get("/v1/profiles/public?username=alice", headers);
    assert.deepEqual([hidden.status, hidden.text], [404, nobody.text], "hidden reads exactly as no such person");
  }
  assert.equal((await s.get("/v1/profiles/public?username=alice", alice.as)).status, 200, "she still sees her own");
  assert.deepEqual((await s.get("/v1/accounts/payees?q=ali", mallory.as)).body.people, [], "and the payee search agrees");
  assert.equal((await s.post("/v1/accounts/receiving", { findByUsername: true }, alice.as)).status, 200);
  assert.equal((await s.get("/v1/profiles/public?username=alice")).status, 200);

  // --- paying an email ---
  await s.post("/dev/inbox");
  const amounts = { lovelace: "5000000" };
  const member = await s.post("/v1/accounts/send/quote", { to: { email: alice.email }, amounts }, mallory.as);
  const stranger = await s.post("/v1/accounts/send/quote", { to: { email: "not-a-member@example.com" }, amounts }, mallory.as);
  assert.equal(member.status, 200, member.text);
  assert.deepEqual(member.body, { status: "emailed", to: { label: alice.email, via: "email" }, message: "We emailed them an invitation. Nothing has been sent. You can pay them once they accept." });
  assert.deepEqual({ ...stranger.body, to: null }, { ...member.body, to: null });
  assert.deepEqual([...member.headers.keys()].sort(), [...stranger.headers.keys()].sort());
  // A wallet (the extension's lookup) is told nothing either.
  const w1 = await s.post("/v1/accounts/pay-address", { to: alice.email }, mallory.as);
  const w2 = await s.post("/v1/accounts/pay-address", { to: "not-a-member@example.com" }, mallory.as);
  assert.deepEqual([w1.status, w1.body.error.details.reason, w1.body.error.message.replace(alice.email, "X")], [w2.status, w2.body.error.details.reason, w2.body.error.message.replace("not-a-member@example.com", "X")]);
  // Both addresses got the same invitation, with the fixed subject.
  await new Promise((resolve) => setTimeout(resolve, 50));
  const mails = (await s.get("/dev/inbox")).body.messages as { to: string; subject: string }[];
  assert.deepEqual(mails.map((m) => [m.to, m.subject]).sort(), [[alice.email, "You are invited to cardafin"], ["not-a-member@example.com", "You are invited to cardafin"]].sort());

  // --- the link in that email stops invitations, signed in or not; a wrong token says the same and does nothing ---
  assert.deepEqual((await s.post("/v1/accounts/book/invitations/stop", { token: "x".repeat(32) })).body, { invitations: "stopped" });
  assert.equal((await s.get("/v1/accounts/book", alice.as)).body.asked.length, 1);
  assert.deepEqual((await s.post("/v1/accounts/book/invitations/stop", {}, alice.as)).body, { invitations: "stopped" });
  assert.deepEqual((await s.get("/v1/accounts/book", alice.as)).body.asked, []);

  // --- blocking: Alice's list is hers; Mallory, blocked, is told only that Alice does not take her payments ---
  assert.equal((await s.post("/v1/accounts/blocked", { username: "mallory" }, alice.as)).status, 200);
  assert.deepEqual((await s.get("/v1/accounts/blocked", alice.as)).body.blocked.map((b: { username: string }) => b.username), ["mallory"]);
  assert.deepEqual((await s.get("/v1/accounts/blocked", mallory.as)).body.blocked, []);
  assert.equal((await s.post("/v1/accounts/blocked/remove", { username: "alice" }, mallory.as)).status, 400, "nobody unblocks themselves from someone else's list");
  const blocked = await s.post("/v1/accounts/send/quote", { to: { username: "alice" }, amounts }, mallory.as);
  assert.deepEqual([blocked.status, blocked.body.error.details.reason, blocked.body.error.message], [400, "not-taking-payments", "@alice is not taking payments right now"]);
});

// --- sign-in ------------------------------------------------------------------------------------

test("a wallet signs in only with a message that names this site: another site's sign-in is not a sign-in here", async (t) => {
  const s = await boot(t);
  const signer = createTestSigner();
  const sign = (message: string) => signer.signData(new TextEncoder().encode(message), 0);

  // A phishing site asks cardafin for a challenge in its own name: refused, whatever Host it claims to be calling.
  for (const headers of [{}, { host: "evil.example" }] as Record<string, string>[]) {
    const res = await s.post("/v1/identity/challenge", { domain: "evil.example", purpose: "login" }, headers);
    assert.deepEqual([res.status, res.body.error.code], [401, "WRONG_DOMAIN"]);
  }
  // A real challenge, signed, then presented as if it had been for somewhere else.
  const challenge = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose: "login" });
  assert.equal(challenge.status, 200);
  assert.match(challenge.body.message, /^cardafin\.test wants you to sign in/);
  const elsewhere = await s.post("/v1/sessions/wallet", { nonce: challenge.body.nonce, domain: "evil.example", signature: sign(challenge.body.message) });
  assert.deepEqual([elsewhere.status, elsewhere.body.error.code], [401, "WRONG_DOMAIN"]);
  // The refusal did not burn the challenge: the person's own sign-in still works, once.
  const body = { nonce: challenge.body.nonce, domain: DOMAIN, signature: sign(challenge.body.message) };
  const signedIn = await s.post("/v1/sessions/wallet", body);
  assert.equal(signedIn.status, 200, signedIn.text);
  const replay = await s.post("/v1/sessions/wallet", body);
  assert.deepEqual([replay.status, replay.body.error.code], [401, "UNKNOWN_CHALLENGE"], "a signature works once");

  // A signature made for linking does not sign in, and one made for signing in does not link.
  const link = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose: "link" });
  const asLogin = await s.post("/v1/sessions/wallet", { nonce: link.body.nonce, domain: DOMAIN, signature: sign(link.body.message) });
  assert.deepEqual([asLogin.status, asLogin.body.error.details?.reason], [401, "wrong-purpose"]);

  // The challenge is in the database: used once across every instance, and it survives the process that issued it.
  const waiting = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose: "login" });
  const file = path.join(s.dataDir, "cardafin.sqlite");
  await s.close();
  const db = new SqliteDatabase(file);
  const rows = await db.query<{ nonce: string; domain: string; network: string }>("SELECT nonce, domain, network FROM identity_challenges");
  await db.close();
  assert.deepEqual(rows.map((r) => [r.nonce, r.domain, r.network]), [[waiting.body.nonce, DOMAIN, "Preprod"]]);
});

test("a hosted server with no public address configured takes its domain from the request only when that is this machine", async (t) => {
  const s = await boot(t, { CARDAFIN_PUBLIC_URL: "" });
  const port = Number(new URL(s.base).port);
  /** A request whose Host header is exactly what the caller chooses to write. */
  const ask = (host: string, domain: string) =>
    new Promise<{ status: number; body: any }>((resolve, reject) => {
      const body = JSON.stringify({ domain, purpose: "login" });
      const req = httpRequest({ host: "127.0.0.1", port, method: "POST", path: "/v1/identity/challenge", headers: { host, "content-type": "application/json", "content-length": Buffer.byteLength(body) } }, (res) => {
        let text = "";
        res.on("data", (c) => (text += c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      });
      req.on("error", reject);
      req.end(body);
    });
  // A phishing site calls the server directly and writes its own name in the Host header: refused.
  const phish = await ask("evil.example", "evil.example");
  assert.deepEqual([phish.status, phish.body.error.code], [401, "WRONG_DOMAIN"]);
  const lookalike = await ask("localhost.evil.example", "localhost.evil.example");
  assert.deepEqual([lookalike.status, lookalike.body.error.code], [401, "WRONG_DOMAIN"]);
  // On the machine itself (how a test-network server without a public address is used) it works as before.
  const local = await ask(`127.0.0.1:${port}`, `127.0.0.1:${port}`);
  assert.equal(local.status, 200);
  assert.match(local.body.message, new RegExp(`^127\\.0\\.0\\.1:${port} wants you to sign in`));
  assert.equal((await ask(`localhost:${port}`, `localhost:${port}`)).status, 200);
  assert.equal((await ask(`localhost:${port}`, "evil.example")).status, 401, "and still only for the host it came to");
});

test("a wallet that signed only the hash of the message is not signed in by that: the code emailed to the profile (or its authenticator) is asked for too", async (t) => {
  const s = await boot(t);
  const alice = await s.person("alice");
  const mallory = await s.person("mallory");
  const bytes = (text: string) => new TextEncoder().encode(text);
  /** What a site gets from a hardware wallet it asked to sign 28 opaque bytes: a signature over the hash of a real cardafin challenge. */
  const hashedProof = async (signer: ReturnType<typeof createTestSigner>, purpose = "login") => {
    const challenge = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose });
    return { nonce: challenge.body.nonce as string, domain: DOMAIN, signature: signer.signData(bytes(challenge.body.message), 0, { hashed: true }) };
  };
  const session = (res: Answer) => res.cookies.some((c) => /=cfs_/.test(c));
  const clearInbox = () => s.post("/dev/inbox");

  // --- the hashed signature alone: no session, a ticket, and a code on its way to Alice's own inbox ---
  await clearInbox();
  const proof = await hashedProof(alice.signer);
  const first = await s.post("/v1/sessions/wallet", proof);
  assert.equal(first.status, 200, first.text);
  assert.deepEqual([first.body.signedIn, first.body.needs, first.body.sentTo], [false, "email-code", "al…@example.com"]);
  assert.equal(session(first), false, "no session cookie for a hashed signature");
  assert.equal("token" in first.body || "accountId" in first.body || "account" in first.body, false, "and nothing about the profile");
  const replay = await s.post("/v1/sessions/wallet", proof);
  assert.deepEqual([replay.status, replay.body.error.code], [401, "UNKNOWN_CHALLENGE"], "the signature works once");
  const aliceCode = await s.codeFor(alice.email);
  assert.match(aliceCode, /^\d{6}$/);

  // --- an app client gets no token either ---
  const asApp = await s.post("/v1/sessions/wallet", { ...(await hashedProof(alice.signer)), client: "app" });
  assert.deepEqual([asApp.status, asApp.body.signedIn, "token" in asApp.body], [200, false, false]);

  // --- wrong codes: counted on the ticket; someone else's code for someone else's ticket does not fit ---
  await clearInbox();
  const malloryStep = await s.post("/v1/sessions/wallet", await hashedProof(mallory.signer));
  assert.equal(malloryStep.body.needs, "email-code");
  const malloryCode = await s.codeFor(mallory.email);
  const mixed = await s.post("/v1/sessions/wallet/code", { ticket: first.body.ticket, code: malloryCode === aliceCode ? "000000" : malloryCode });
  assert.deepEqual([mixed.status, mixed.body.error.code, session(mixed)], [401, "INVALID_CODE", false], "Mallory's code does not finish Alice's sign-in");
  const swapped = await s.post("/v1/sessions/wallet/code", { ticket: malloryStep.body.ticket, code: aliceCode === malloryCode ? "000000" : aliceCode });
  assert.deepEqual([swapped.status, session(swapped)], [401, false], "nor Alice's code Mallory's");
  // A code sent to sign in by email is another code: it does not finish a wallet's ticket.
  await clearInbox();
  await s.post("/v1/sessions/email/start", { email: alice.email });
  const emailCode = await s.codeFor(alice.email);
  if (emailCode !== aliceCode) {
    const other = await s.post("/v1/sessions/wallet/code", { ticket: first.body.ticket, code: emailCode });
    assert.deepEqual([other.status, session(other)], [401, false]);
  }

  // --- the right code, for the right ticket: in, as Alice, once ---
  const done = await s.post("/v1/sessions/wallet/code", { ticket: first.body.ticket, code: aliceCode });
  assert.equal(done.status, 200, done.text);
  assert.deepEqual([done.body.signedIn, done.body.accountId, done.body.signedInWith.kind, session(done)], [true, alice.accountId, "wallet", true]);
  const again = await s.post("/v1/sessions/wallet/code", { ticket: first.body.ticket, code: aliceCode });
  assert.deepEqual([again.status, session(again)], [401, false], "a ticket and its code work once");

  // --- five wrong codes end a ticket, even for the right code ---
  await clearInbox();
  const guessed = await s.post("/v1/sessions/wallet", await hashedProof(alice.signer));
  const right = await s.codeFor(alice.email);
  const wrong = right === "123456" ? "654321" : "123456";
  const burst = await Promise.all(Array.from({ length: 12 }, () => s.post("/v1/sessions/wallet/code", { ticket: guessed.body.ticket, code: wrong })));
  assert.ok(burst.every((r) => r.status === 401 && !session(r)));
  const tooLate = await s.post("/v1/sessions/wallet/code", { ticket: guessed.body.ticket, code: right });
  assert.deepEqual([tooLate.status, tooLate.body.error.details?.reason, session(tooLate)], [401, "too-many-attempts", false]);

  // --- a hashed signature never starts a profile, and a wallet with no profile gets no code sent anywhere ---
  await clearInbox();
  const stranger = createTestSigner();
  const nobody = await s.post("/v1/sessions/wallet", await hashedProof(stranger));
  assert.deepEqual([nobody.status, nobody.body.error.code, nobody.body.error.details?.reason, session(nobody)], [401, "INVALID_SIGNATURE", "hashed-needs-email", false]);
  assert.deepEqual((await s.get("/dev/inbox")).body.messages, []);
  // The same wallet signing the words themselves still starts one, as before.
  const plain = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose: "login" });
  const started = await s.post("/v1/sessions/wallet", { nonce: plain.body.nonce, domain: DOMAIN, signature: stranger.signData(bytes(plain.body.message), 0) });
  assert.deepEqual([started.status, started.body.signedIn, started.body.created, session(started)], [200, true, true, true]);
  // …and that profile has no email yet, so a hashed signature for it has nowhere to send a code: refused.
  const noEmail = await s.post("/v1/sessions/wallet", await hashedProof(stranger));
  assert.deepEqual([noEmail.status, noEmail.body.error.details?.reason, session(noEmail)], [401, "hashed-needs-email", false]);

  // --- the `hashed` flag is not covered by the signature: lying about it either way opens nothing ---
  const c1 = await s.post("/v1/identity/challenge", { domain: DOMAIN, purpose: "login" });
  // Signed the hash, says "not hashed": the payload is 28 bytes that are not the message.
  const liar = await s.post("/v1/sessions/wallet", { nonce: c1.body.nonce, domain: DOMAIN, signature: alice.signer.signData(bytes(c1.body.message), 0, { hashed: true, hashedFlag: false }) });
  assert.deepEqual([liar.status, session(liar)], [401, false]);

  // --- signed in already, a hashed signature still adds a wallet to that session's profile, and proves nothing else ---
  const ledger = createTestSigner();
  const linked = await s.post("/v1/sessions/link/wallet", { ...(await hashedProof(ledger, "link")), label: "Ledger" }, alice.as);
  assert.equal(linked.status, 200, linked.text);
  assert.equal(linked.body.account.wallets.length, 2);
  assert.equal(session(linked), false);
  // That wallet then signs in with the second step too.
  await clearInbox();
  const viaLedger = await s.post("/v1/sessions/wallet", await hashedProof(ledger));
  assert.deepEqual([viaLedger.body.signedIn, viaLedger.body.needs, session(viaLedger)], [false, "email-code", false]);
  const inWithLedger = await s.post("/v1/sessions/wallet/code", { ticket: viaLedger.body.ticket, code: await s.codeFor(alice.email) });
  assert.deepEqual([inWithLedger.status, inWithLedger.body.accountId], [200, alice.accountId]);
});

test("a sign-in code gets five tries, however many guesses arrive at once", async (t) => {
  const s = await boot(t);
  const email = "guessed@example.com";
  assert.equal((await s.post("/v1/sessions/email/start", { email })).status, 200);
  const code = await s.codeFor(email);
  const wrong = code === "000000" ? "000001" : "000000";
  // Twenty-five guesses in one burst: with a check-then-count, all of them would have been compared.
  const burst = await Promise.all(Array.from({ length: 25 }, () => s.post("/v1/sessions/email/verify", { email, code: wrong })));
  const reasons = burst.map((r) => r.body.error.details?.reason as string);
  assert.equal(reasons.filter((r) => r === "wrong-code").length, 5, "five were compared");
  assert.equal(reasons.filter((r) => r === "too-many-attempts").length, 20, "the rest were refused unread");
  // The right code is now worth nothing: the code is spent, not the guesser rewarded for speed.
  const late = await s.post("/v1/sessions/email/verify", { email, code });
  assert.deepEqual([late.status, late.body.error.details?.reason], [401, "too-many-attempts"]);
});

test("limits are kept in the database: a restart does not hand out a fresh allowance", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-security-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const email = "flooded@example.com";
  const first = await boot(t, {}, { dataDir });
  const sent: number[] = [];
  for (let i = 0; i < 6; i += 1) sent.push((await first.post("/v1/sessions/email/start", { email })).status);
  assert.deepEqual(sent, [200, 200, 200, 200, 200, 429], "five codes an hour to one address");
  // Twenty an hour from one place, whatever the address: fifteen more go through, then no more.
  const others: number[] = [];
  for (let i = 0; i < 16; i += 1) others.push((await first.post("/v1/sessions/email/start", { email: `other-${i}@example.com` })).status);
  assert.deepEqual([others.filter((x) => x === 200).length, others.at(-1)], [14, 429], "the sixth try above was counted too");
  await first.close();

  const second = await boot(t, {}, { dataDir });
  assert.equal((await second.post("/v1/sessions/email/start", { email: "after-restart@example.com" })).status, 429, "the same place is still over its limit after a restart");
  assert.equal((await second.post("/v1/sessions/email/start", { email })).status, 429);
  await second.close();
  // The table holds hashes of what was counted, never an email or an address.
  const db = new SqliteDatabase(path.join(dataDir, "cardafin.sqlite"));
  const rows = await db.query<{ bucket: string }>("SELECT bucket FROM rate_limits");
  await db.close();
  assert.ok(rows.length >= 1);
  for (const r of rows) assert.match(r.bucket, /^[0-9a-f]{64}$/);
});

test("the routes anyone may call are counted too, per place, and say when to come back", async (t) => {
  const s = await boot(t);
  const limit = ROUTE_LIMITS.get("POST /contracts/simulate")!;
  let refused: Answer | undefined;
  for (let i = 0; i <= limit.max && !refused; i += 1) {
    const res = await s.post("/v1/contracts/simulate", {});
    if (res.status === 429) refused = res;
    else assert.notEqual(res.status, 500);
  }
  assert.ok(refused, `refused after ${limit.max} calls in a minute`);
  assert.equal(refused.body.error.code, "RATE_LIMITED");
  assert.equal(refused.headers.get("retry-after"), "60");
  // Another route is counted on its own.
  assert.notEqual((await s.get("/v1/contracts/kinds")).status, 429);
});

// --- sessions and their cookie ------------------------------------------------------------------

test("over https the session cookie is __Host-, and a session from before the rename is moved to it", async (t) => {
  const s = await boot(t);
  const who = await s.signIn("cookie@example.com");
  const set = who.verified.cookies;
  assert.match(set[0]!, /^__Host-cardafin_session=cfs_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000; Secure$/);
  assert.equal(set.some((c) => /Domain=/i.test(c)), false, "no Domain: the cookie is this host's alone");
  assert.deepEqual(set.slice(1), ["cardafin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"], "and the old name is cleared");
  assert.equal(who.verified.text.includes(who.token), false, "a browser never sees its token in the answer");
  assert.equal((await s.get("/v1/profiles/me", who.as)).status, 200);

  // The same session under the cookie's old name (signed in before the rename): accepted, and handed back under the new one.
  const legacy = await s.get("/v1/profiles/me", { cookie: `cardafin_session=${who.token}` });
  assert.equal(legacy.status, 200);
  assert.match(legacy.cookies[0]!, new RegExp(`^__Host-cardafin_session=${who.token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=\\d+; Secure$`));
  assert.ok(Number(/Max-Age=(\d+)/.exec(legacy.cookies[0]!)![1]) <= 2_592_000, "for the time it has left, not a fresh thirty days");
  assert.equal(legacy.cookies[1], "cardafin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure");
  assert.deepEqual((await s.get("/v1/profiles/me", who.as)).cookies, [], "the new name is not set again on every request");
  // The pages that are not the API read it too: the consent page's guard knows who is signed in.
  // A planted old-name cookie does not beat the real one.
  const both = await s.get("/v1/sessions/current", { cookie: `cardafin_session=cfs_planted-by-a-sibling-subdomain-0000000000000; ${who.cookie}` });
  assert.equal(both.body.signedIn, true);

  // Signing out clears both names, and the session is gone on the server, not just in the browser.
  const out = await s.post("/v1/sessions/signout", {}, who.as);
  assert.deepEqual(out.cookies, ["__Host-cardafin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure", "cardafin_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure"]);
  assert.equal((await s.get("/v1/profiles/me", who.as)).status, 401);
  assert.equal((await s.get("/v1/profiles/me", { cookie: `cardafin_session=${who.token}` })).status, 401);
});

test("over plain http (a local test) the cookie keeps its plain name, and a __Host- one is not read", async (t) => {
  const s = await boot(t, { CARDAFIN_COOKIE_SECURE: "false", CARDAFIN_PUBLIC_URL: "http://localhost:8787" });
  assert.equal((await s.post("/v1/sessions/email/start", { email: "plain@example.com" })).status, 200);
  const verified = await s.post("/v1/sessions/email/verify", { email: "plain@example.com", code: await s.codeFor("plain@example.com") });
  assert.equal(verified.cookies.length, 1);
  assert.match(verified.cookies[0]!, /^cardafin_session=cfs_[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=2592000$/);
  const token = verified.cookies[0]!.split(";")[0]!.split("=")[1]!;
  assert.equal((await s.get("/v1/profiles/me", { cookie: `cardafin_session=${token}` })).status, 200);
  assert.equal((await s.get("/v1/profiles/me", { cookie: `__Host-cardafin_session=${token}` })).status, 401);
  assert.equal((await s.get("/")).headers.get("strict-transport-security"), null, "and no HSTS over http");
});

test("signing in again replaces the session that was there; signing out everywhere ends them all", async (t) => {
  const s = await boot(t);
  const first = await s.signIn("twice@example.com");
  // The same browser signs in again: the cookie it sent is the session being replaced.
  const second = await s.signIn("twice@example.com", first.as);
  assert.notEqual(second.token, first.token, "a new token every time: nothing chosen before sign-in survives it");
  assert.equal((await s.get("/v1/profiles/me", first.as)).status, 401, "the old session is over");
  assert.equal((await s.get("/v1/profiles/me", second.as)).status, 200);
  // A second device, then "sign out everywhere".
  const phone = await s.signIn("twice@example.com");
  assert.equal(((await s.get("/v1/sessions/list", second.as)).body.sessions as unknown[]).length, 2);
  assert.equal((await s.post("/v1/sessions/signout-everywhere", {}, second.as)).body.revoked, 2);
  assert.equal((await s.get("/v1/profiles/me", second.as)).status, 401);
  assert.equal((await s.get("/v1/profiles/me", phone.as)).status, 401);
});

// --- what is stored -----------------------------------------------------------------------------

test("secrets the server must read back are sealed in the database; plain ones from before are sealed at start; a new key takes over", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-security-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const file = path.join(dataDir, "cardafin.sqlite");
  const stored = async () => {
    const db = new SqliteDatabase(file);
    const out = {
      webhook: (await db.query<{ id: string; webhook_secret: string | null }>("SELECT id, webhook_secret FROM apps_clients"))[0]!,
      keys: await db.query<{ kid: string; private_jwk: string; retired_at: number | null }>("SELECT kid, private_jwk, retired_at FROM apps_signing_keys ORDER BY created_at"),
      totp: (await db.query<{ secret: string | null; pending_secret: string | null }>("SELECT secret, pending_secret FROM account_totp"))[0]!,
      hashes: await db.query<{ secret_hash: string }>("SELECT secret_hash FROM apps_clients"),
    };
    await db.close();
    return out;
  };

  // --- with key A ---
  const a = await boot(t, {}, { dataDir });
  const owner = await a.person("owner");
  const site = await a.post("/v1/apps/yours", { address: "shop.example.com" }, owner.as);
  const callback = await a.post("/v1/apps/yours/callback", { domain: "shop.example.com", url: "https://shop.example.com/hook" }, owner.as);
  const webhookSecret = callback.body.secret as string;
  assert.match(webhookSecret, /^cfh_/);
  const jwks = (await a.get("/oauth/jwks")).body.keys as { kid: string }[];
  assert.equal(jwks.length, 1);
  const totp = await a.post("/v1/sessions/totp/setup", {}, owner.as);
  assert.equal(totp.status, 200, totp.text);
  await a.close();

  const first = await stored();
  assert.match(first.webhook.webhook_secret ?? "", /^sealed:v1:a:/);
  assert.match(first.keys[0]!.private_jwk, /^sealed:v1:a:/);
  assert.match(first.totp.pending_secret ?? "", /^sealed:v1:a:/);
  const everything = JSON.stringify(first) + (await readFile(file)).toString("latin1");
  for (const secret of [webhookSecret, totp.body.secret as string, site.body.secret as string]) assert.equal(everything.includes(secret), false, "no secret is in the database file as it is");
  assert.equal(everything.includes('"d":"'), false, "nor the signing key's private half");
  assert.match(first.hashes[0]!.secret_hash, /^[0-9a-f]{64}$/, "a secret that only needs checking stays a hash");

  // --- rows from before sealing: plain text in the same columns ---
  {
    const db = new SqliteDatabase(file);
    await db.query("UPDATE apps_clients SET webhook_secret = $1", ["cfh_written-before-sealing-began"]);
    await db.query("UPDATE account_totp SET pending_secret = $1", ["JBSWY3DPEHPK3PXP"]);
    await db.close();
  }
  const again = await boot(t, {}, { dataDir });
  assert.equal(again.hosted.notes.secretsSealed, 2, "the two plain values were sealed at start");
  const view = (await again.get("/v1/apps/yours/site?domain=shop.example.com", owner.as)).body;
  assert.equal(view.callback.secretHint, "egan", "and still read as what they were");
  await again.close();
  const second = await stored();
  assert.match(second.webhook.webhook_secret ?? "", /^sealed:v1:a:/);
  assert.match(second.totp.pending_secret ?? "", /^sealed:v1:a:/);

  // --- the key is changed: B seals, A still opens, and everything is sealed again with B ---
  const rotated = await boot(t, { CARDAFIN_SECRET_KEY: KEY_B, CARDAFIN_SECRET_KEYS_OLD: KEY_A }, { dataDir });
  assert.deepEqual([rotated.hosted.notes.secretKey, rotated.hosted.notes.secretsSealed, rotated.hosted.notes.secretsUnreadable], ["b", 3, 0]);
  assert.deepEqual(((await rotated.get("/oauth/jwks")).body.keys as { kid: string }[]).map((k) => k.kid), jwks.map((k) => k.kid), "the same signing key, still usable");
  await rotated.close();
  const third = await stored();
  for (const value of [third.webhook.webhook_secret, third.keys[0]!.private_jwk, third.totp.pending_secret]) assert.match(value ?? "", /^sealed:v1:b:/);

  // --- now A can go: B alone opens everything ---
  const alone = await boot(t, { CARDAFIN_SECRET_KEY: KEY_B }, { dataDir });
  assert.deepEqual([alone.hosted.notes.secretsSealed, alone.hosted.notes.secretsUnreadable], [0, 0]);
  assert.equal((await alone.get("/v1/apps/yours/site?domain=shop.example.com", owner.as)).body.callback.secretHint, "egan");
  await alone.close();

  // --- a server started with a key that sealed none of it: nothing leaks, nothing is guessed, and it says so ---
  const lost = await boot(t, { CARDAFIN_SECRET_KEY: KEY_C }, { dataDir });
  assert.equal(lost.hosted.notes.secretsUnreadable, 3);
  assert.equal((await lost.get("/v1/apps/yours/site?domain=shop.example.com", owner.as)).body.callback.secretHint, "", "an unreadable callback secret is no secret: nothing is signed with a guess");
  const keysNow = (await lost.get("/oauth/jwks")).body.keys as { kid: string }[];
  assert.equal(keysNow.length, 2, "a new signing key takes over; the old one's public half stays published for its day");
  assert.ok(lost.logs.some((l) => l.level === "error" && /signing key cannot be opened/.test(l.msg)));
  await lost.close();
  const last = await stored();
  assert.match(last.keys.find((k) => k.retired_at === null)!.private_jwk, /^sealed:v1:c:/);
  assert.match(last.webhook.webhook_secret ?? "", /^sealed:v1:b:/, "what could not be opened was left as it was, for the day the key comes back");
});

test("an authenticator key that cannot be opened is an error, never 'no second step'", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-security-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const a = await boot(t, {}, { dataDir });
  const who = await a.signIn("second-step@example.com");
  assert.equal((await a.post("/v1/sessions/password/set", { password: "correct horse battery staple 42" }, who.as)).status, 200);
  await a.post("/v1/sessions/totp/setup", {}, who.as);
  await a.close();
  // The setup is finished behind the server's back, as if a code had been typed: the key is on.
  const db = new SqliteDatabase(path.join(dataDir, "cardafin.sqlite"));
  await db.query("UPDATE account_totp SET secret = pending_secret, pending_secret = NULL, enabled_at = 1");
  await db.close();

  // The same key in a different column no longer opens (it was sealed for the pending column), and neither would another key's.
  const b = await boot(t, { CARDAFIN_SECRET_KEY: KEY_C }, { dataDir });
  const signIn = await b.post("/v1/sessions/password", { email: "second-step@example.com", password: "correct horse battery staple 42" });
  assert.equal(signIn.status, 503, "not signed in on the password alone");
  assert.equal(signIn.body.error.code, "NOT_CONFIGURED");
  assert.equal(signIn.cookies.length, 0);
  assert.equal(JSON.stringify(signIn.body).includes("sealed:"), false);
});

test("with no SMTP the hosted server starts only when told emails are to be kept — and a kept code is never in the log", async (t) => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "cardafin-security-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  // A configuration put together in code, without the opt-in: the server itself refuses, not only the loader.
  const loaded = loadServerConfig({ CARDAFIN_SECRET_KEY: KEY_A, CARDAFIN_DEV_MAIL: "inbox", CARDAFIN_DATA_DIR: dataDir, DATABASE_URL: "sqlite::memory:" });
  assert.ok(loaded.ok);
  await assert.rejects(createHostedServer({ ...loaded.value, devMail: undefined }, { logSink: () => {} }), /no SMTP_URL: sign-in codes could not be sent/);

  const lines: string[] = [];
  const write = process.stderr.write.bind(process.stderr);
  process.stderr.write = ((chunk: string | Uint8Array) => {
    lines.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  t.after(() => {
    process.stderr.write = write;
  });
  const s = await boot(t);
  const email = "quiet@example.com";
  await s.post("/v1/sessions/email/start", { email });
  const code = await s.codeFor(email);
  process.stderr.write = write;
  const everythingLogged = JSON.stringify(s.logs) + lines.join("");
  assert.equal(everythingLogged.includes(code), false);
  assert.equal(everythingLogged.includes(`${code.slice(0, 3)} ${code.slice(3)}`), false);
  assert.equal(everythingLogged.includes(email), false, "nor the whole address");
  assert.match(everythingLogged, /qu…@example\.com/);
  // It is kept where the operator asked for it, readable by the server's own user and nobody else.
  const kept = await readFile(path.join(s.dataDir, "mail.jsonl"), "utf8");
  assert.ok(kept.includes(email));
  const { stat } = await import("node:fs/promises");
  assert.equal((await stat(path.join(s.dataDir, "mail.jsonl"))).mode & 0o077, 0);
});

// --- headers ------------------------------------------------------------------------------------

test("every page: scripts and styles from this site's files only, never framed, https from now on", async (t) => {
  const s = await boot(t);
  for (const page of ["/", "/signin", "/send", "/wallets", "/explorer", "/apps/pay", "/@someone", "/app.css", "/kit.mjs"]) {
    const res = await s.get(page);
    assert.equal(res.status, 200, page);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.equal(csp, SITE_CSP, page);
    assert.equal(/unsafe-inline|unsafe-eval|\*|https?:/.test(csp), false, `${page}: nothing inline, nothing from elsewhere`);
    for (const part of ["default-src 'self'", "script-src 'self'", "style-src 'self'", "style-src-attr 'none'", "object-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'"]) assert.ok(csp.includes(part), `${page}: ${part}`);
    assert.equal(res.headers.get("x-frame-options"), "DENY", page);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", page);
    assert.equal(res.headers.get("referrer-policy"), "same-origin", page);
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin", page);
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin", page);
    assert.equal(res.headers.get("strict-transport-security"), "max-age=63072000", page);
    assert.match(res.headers.get("permissions-policy") ?? "", /camera=\(\).*geolocation=\(\).*microphone=\(\).*payment=\(\)/, page);
  }
  // The not-found page is a page too.
  const lost = await s.get("/nothing-here", { accept: "text/html" });
  assert.deepEqual([lost.status, lost.headers.get("content-security-policy"), lost.headers.get("x-frame-options")], [404, SITE_CSP, "DENY"]);
});

test("no published page carries a <style>, a style attribute or a script of its own — the policy would break it", async (t) => {
  // Without the dev tools: the test inbox is the one page still drawn the old way, and it is not published.
  const s = await boot(t, { CARDAFIN_DEV_TOOLS: "0" });
  const { readdir } = await import("node:fs/promises");
  const pages = [...(await readdir("web")).filter((f) => f.endsWith(".html")), ...(await readdir("web/apps")).filter((f) => f.endsWith(".html")).map((f) => `apps/${f}`), "embed/frame.html"];
  const broken: string[] = [];
  let published = 0;
  for (const file of pages) {
    const res = file === "embed/frame.html" ? await s.get("/embed/pay") : file === "authorize.html" ? { status: 200, text: await readFile("web/authorize.html", "utf8") } : await s.get(`/${file}`);
    if (res.status !== 200) continue; // not published (development pages, the previous design)
    published += 1;
    if (/<style[\s>]/i.test(res.text)) broken.push(`${file}: an inline <style>`);
    if (/\sstyle\s*=\s*["']/i.test(res.text)) broken.push(`${file}: a style="" attribute`);
    if (/<script(?![^>]*\ssrc=)[^>]*>/i.test(res.text)) broken.push(`${file}: an inline <script>`);
    if (/\son[a-z]+\s*=\s*["']/i.test(res.text)) broken.push(`${file}: an inline event handler`);
    if (/(?:src|href)\s*=\s*["'](?:https?:)?\/\//i.test(res.text.replace(/<a\s[^>]*>/gi, ""))) broken.push(`${file}: something loaded from another site`);
  }
  assert.deepEqual(broken, []);
  assert.ok(published >= 15, `${published} published pages were looked at`);
});

test("the API is not a page: never stored, never framed, loads nothing", async (t) => {
  const s = await boot(t);
  const who = await s.signIn("headers@example.com");
  for (const res of [await s.get("/v1/health"), await s.get("/v1/profiles/me", who.as), await s.get("/v1/profiles/me"), await s.post("/v1/sessions/email/start", { email: "x" }), await s.get("/v1/nothing"), await s.get("/v1/sessions/google"), await s.get("/dev/inbox")]) {
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
    assert.equal(res.headers.get("content-security-policy"), API_CSP);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("cross-origin-resource-policy"), "same-origin");
    assert.equal(res.headers.get("strict-transport-security"), "max-age=63072000");
    assert.match(res.headers.get("content-type") ?? "", /^application\/json/);
  }
  // An error says what went wrong in a sentence, never how the server is built.
  const bad = await s.post("/v1/sessions/email/start", "{not json", { "content-type": "application/json" });
  assert.deepEqual(bad.body, { error: { code: "INVALID_REQUEST", message: "invalid JSON body" } });
  assert.equal(/\bat\b.*\.ts|node:|Error:/.test(bad.text), false);
});

test("widgets may be framed where they belong, and only there; everything else of the websites module may not be framed at all", async (t) => {
  const s = await boot(t);
  const owner = await s.person("framer");
  const site = await s.post("/v1/apps/yours", { address: "shop.example.com" }, owner.as);
  const ancestors = (csp: string | null) => /frame-ancestors ([^;]+)/.exec(csp ?? "")?.[1];

  // A sign-in button: on its own website and nowhere else. An unknown website's: nowhere.
  const signin = await s.get(`/embed/signin?client-id=${site.body.id}&origin=https://shop.example.com&channel=abc`);
  assert.equal(ancestors(signin.headers.get("content-security-policy")), "https://shop.example.com");
  assert.equal(ancestors((await s.get("/embed/signin?client-id=cfw_nobody")).headers.get("content-security-policy")), "'none'");
  assert.equal(ancestors((await s.get("/embed/signin")).headers.get("content-security-policy")), "'none'");
  // The others can sit on any page: they are told nothing private, and can do nothing but draw themselves.
  for (const kind of ["pay", "contract", "token", "signin"]) {
    const frame = await s.get(`/embed/${kind}`);
    const csp = frame.headers.get("content-security-policy") ?? "";
    assert.equal(frame.status, 200, kind);
    assert.equal(frame.headers.get("x-frame-options"), null, `${kind}: a frame is meant to be framed`);
    for (const part of ["default-src 'none'", "script-src 'self'", "style-src 'self'", "style-src-attr 'none'", "connect-src 'self'", "base-uri 'none'", "form-action 'none'"]) assert.ok(csp.includes(part), `${kind}: ${part}`);
    assert.equal(/unsafe-inline|unsafe-eval/.test(csp), false, kind);
    assert.equal(frame.headers.get("cache-control"), "no-store");
    assert.equal(frame.headers.get("set-cookie"), null);
  }
  // A frame is never told who is signed in: the same bytes with and without a session.
  assert.equal((await s.get("/embed/pay?to=@framer", owner.as)).text, (await s.get("/embed/pay?to=@framer")).text);
  // What the frame's own endpoints answer is public and says so little: a website's domain by its id.
  assert.deepEqual((await s.get(`/embed/api/website?client_id=${site.body.id}`)).body, { id: site.body.id, domain: "shop.example.com" });
  assert.equal((await s.get("/embed/api/pay?r=pr_doesnotexist000000")).status, 404);
  for (const p of ["/embed/api/pay", `/embed/api/website?client_id=${site.body.id}`, "/api/v1/website"]) {
    assert.equal((await s.get(p, { origin: "https://evil.example" })).headers.get("access-control-allow-origin"), null, `${p}: no CORS`);
  }
  // The consent page, the token endpoint and the REST API: never in a frame.
  const consent = await s.get(`/oauth/authorize?client_id=${site.body.id}&redirect_uri=${encodeURIComponent("https://shop.example.com/signin/cardafin/back")}&response_type=code&scope=openid&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`, owner.as);
  assert.equal(consent.status, 200);
  assert.equal(ancestors(consent.headers.get("content-security-policy")), "'none'");
  assert.equal(consent.headers.get("x-frame-options"), "DENY");
  assert.equal(/unsafe-inline/.test(consent.headers.get("content-security-policy") ?? ""), false);
  assert.ok((consent.headers.get("content-security-policy") ?? "").includes("style-src-attr 'none'"));
  assert.equal(ancestors((await s.get("/api/v1/website")).headers.get("content-security-policy")), "'none'");
  // The script other websites include is the one thing meant to be loaded from elsewhere.
  assert.equal((await s.get("/widgets.js")).headers.get("cross-origin-resource-policy"), "cross-origin");
});

test("signing in for another website never sends anyone anywhere the website's owner did not list", async (t) => {
  const s = await boot(t);
  const owner = await s.person("redirector");
  const site = await s.post("/v1/apps/yours", { address: "shop.example.com" }, owner.as);
  const good = "https://shop.example.com/signin/cardafin/back";
  const authorize = (redirect: string, extra = "") =>
    s.get(`/oauth/authorize?client_id=${site.body.id}&redirect_uri=${encodeURIComponent(redirect)}&response_type=code&scope=openid&state=xyz&code_challenge=${"a".repeat(43)}&code_challenge_method=S256${extra}`, owner.as);
  for (const evil of ["https://evil.example/back", `${good}/../../evil`, `${good}?next=https://evil.example`, "https://shop.example.com.evil.example/signin/cardafin/back", "https://shop.example.com@evil.example/", "//evil.example", "javascript:alert(1)", `${good}#frag`, good.toUpperCase(), `${good}/`]) {
    const res = await authorize(evil);
    assert.equal(res.status, 400, evil);
    assert.equal(res.headers.get("location"), null, `${evil}: a page, not a redirect`);
  }
  // No PKCE: told so at the registered address, and nowhere else.
  const noPkce = await s.get(`/oauth/authorize?client_id=${site.body.id}&redirect_uri=${encodeURIComponent(good)}&response_type=code&scope=openid&state=xyz`, owner.as);
  assert.equal(noPkce.status, 302);
  const back = new URL(noPkce.headers.get("location")!);
  assert.deepEqual([back.origin + back.pathname, back.searchParams.get("error"), back.searchParams.get("state")], [good, "invalid_request", "xyz"]);
  // Signed out: to this site's own sign-in page, with a path of this site's to come back to.
  const signedOut = await s.get(`/oauth/authorize?client_id=${site.body.id}&redirect_uri=${encodeURIComponent(good)}&response_type=code&scope=openid&code_challenge=${"a".repeat(43)}&code_challenge_method=S256`);
  const to = signedOut.headers.get("location") ?? "";
  assert.match(to, /^\/signin\?next=%2Foauth%2Fauthorize%3F/);
});

// --- what a request may be ----------------------------------------------------------------------

test("a request body is small, shallow JSON, or it is refused before any module sees it", async (t) => {
  const s = await boot(t);
  const big = await s.post("/v1/sessions/email/start", { email: "a@example.com", pad: "x".repeat(70_000) });
  assert.deepEqual([big.status, big.body.error.code], [413, "PAYLOAD_TOO_LARGE"]);
  const deep = await s.post("/v1/sessions/email/start", `${"[".repeat(40)}${"]".repeat(40)}`, { "content-type": "application/json" });
  assert.deepEqual([deep.status, deep.body.error.code], [400, "INVALID_REQUEST"]);
  assert.match(deep.body.error.message, /nested/);
  const veryDeep = await s.post("/v1/contracts/simulate", `${'{"a":'.repeat(9_000)}1${"}".repeat(9_000)}`, { "content-type": "application/json" });
  assert.equal(veryDeep.status, 400, "nine thousand levels: refused, not a crash");
  assert.equal((await s.get("/v1/health")).status, 200, "and the server is still there");
  // Names that would reach into an object's insides are just unknown fields.
  const proto = await s.post("/v1/sessions/email/start", '{"email":"a@example.com","__proto__":{"admin":true},"constructor":{"prototype":{"admin":true}}}', { "content-type": "application/json" });
  assert.equal(proto.status, 400);
  assert.equal(({} as Record<string, unknown>)["admin"], undefined);
});

test("the website's files: nothing outside web/, no dotfiles, no tests, no development pages, no source of the server", async (t) => {
  const s = await boot(t, { CARDAFIN_DEV_TOOLS: "0" });
  for (const p of [
    "/../package.json", "/..%2f..%2fpackage.json", "/%2e%2e/%2e%2e/.env", "/.env", "/.env.example", "/..%5c..%5cpackage.json", "/%00", "/kit.mjs%00.html", "//etc/passwd", "/./../src/config.ts",
    "/.git/config", "/.DS_Store", "/pages/../../package.json", "/pages/%2e%2e/%2e%2e/package.json", "/app.css/../../package.json",
    "/auth.test.mjs", "/pages/next.test.mjs", "/testnet", "/testnet.html", "/testnet.mjs", "/inbox", "/inbox.html", "/design", "/pages/design.mjs", "/drafts/", "/drafts/index.html", "/old/", "/dev/config", "/dev/wallet/lib/wallet.js", "/testnet/api/users",
    "/app.css.map", "/kit.mjs.map", "/README.md", "/package.json", "/tsconfig.json",
  ]) {
    const res = await fetch(`${s.base}${p}`);
    assert.equal(res.status, 404, p);
    const text = await res.text();
    assert.equal(/"dependencies"|CARDAFIN_SECRET_KEY|BEGIN [A-Z ]*PRIVATE KEY/.test(text), false, p);
  }
  // And a path that is not a path does not take the server down.
  assert.equal((await fetch(`${s.base}/%E0%A4%A`)).status, 404);
  assert.equal((await s.get("/")).status, 200);
});
