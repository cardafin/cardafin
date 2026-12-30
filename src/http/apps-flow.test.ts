// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Sign in with Cardafin" and the rest of the websites module over real
// HTTP, wired the way the dev console and the server wire it: the router for
// cardafin's own pages, the apps handler for everything another website
// calls. The whole authorization-code flow with PKCE, every refusal, the
// REST API, payment requests, signed callbacks and the frame headers.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { seededTestnet, DRIP } from "../adapters/testnet/scenario.ts";
import { pkceChallenge, verifyJwt, verifyWebhook } from "../capabilities/apps/crypto.ts";
import type { Jwk } from "../capabilities/apps/crypto.ts";
import { createAppsHandler } from "../capabilities/apps/http.ts";
import { RETRY_AFTER_MS } from "../capabilities/apps/service.ts";
import { createTestSigner } from "../capabilities/identity/testkit.ts";
import { appsCapability } from "../capabilities/apps/capability.ts";
import { identityCapability } from "../capabilities/identity/capability.ts";
import { profilesCapability } from "../capabilities/profiles/capability.ts";
import { sessionsCapability } from "../capabilities/sessions/capability.ts";
import { encodeBech32 } from "../core/address.ts";
import type { ChainExplorer } from "../ports/explorer.ts";
import type { PaymentFact } from "../ports/payments.ts";
import { fixedClock } from "../services/clock.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";

// Only the modules this needs, so that work in progress on another one cannot break it.
const CAPABILITIES = [appsCapability, identityCapability, profilesCapability, sessionsCapability];

type Sent = { url: string; headers: Record<string, string>; body: string };

const VERIFIER = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const CHALLENGE = pkceChallenge(VERIFIER);

async function serve(t: test.TestContext) {
  const inbox = new TestInbox();
  const app = createMemoryApp("Preview", { logSink: () => {} });
  const net = seededTestnet();
  const clock = fixedClock(Date.now());
  const logged: string[] = [];
  const log = { debug() {}, info: (m: string, d?: unknown) => logged.push(`${m} ${JSON.stringify(d ?? {})}`), warn() {}, error: (m: string, d?: unknown) => logged.push(`${m} ${JSON.stringify(d ?? {})}`) };
  const created = await createUserServices({ db: new SqliteDatabase(":memory:"), mailer: inbox, capabilities: CAPABILITIES, network: "Preview" });

  // What cardafin "knows" was paid, and what is in a block: set by each test.
  const facts = new Map<string, PaymentFact>();
  const inBlock = new Set<string>();
  const explorer = { txDetail: async (hash: string) => (inBlock.has(hash) ? ({ hash } as never) : null) } as unknown as ChainExplorer;
  const services = { ...created.services, payments: { get: async (id: string) => facts.get(id) }, chain: { accounts: net, stake: net, assets: net, explorer } };

  // Callbacks go nowhere: each one is recorded, and answered as the test says.
  const sent: Sent[] = [];
  let answer: number | "down" = 200;
  const api = createHttpHandler({ wallet: app.wallet, tx: app.tx, config: { network: "Preview", apiKeys: ["obviously_fake_key_6"] }, log, capabilities: CAPABILITIES, services, clock });
  let host = "";
  const apps = createAppsHandler({
    services,
    network: "Preview",
    log,
    clock,
    issuer: () => `http://${host}`,
    webDir: "web",
    pumpEveryMs: 0,
    send: async (req) => {
      sent.push({ url: req.url, headers: req.headers, body: req.body });
      if (answer === "down") throw new Error("could not connect");
      return { status: answer };
    },
  });
  const server = createServer((req, res) => void apps(req, res).then((handled) => (handled ? undefined : api(req, res))));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const base = `http://${host}`;
  t.after(() => { apps.close(); server.close(); });

  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, redirect: "manual", headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    const text = await res.text();
    let parsed: any;
    try { parsed = JSON.parse(text); } catch { parsed = undefined; }
    return { status: res.status, body: parsed, text, headers: res.headers, location: res.headers.get("location") ?? "" };
  };

  /** A person with a username and, unless told otherwise, a wallet that signed to be linked. */
  const person = async (name: string, opts: { wallet?: boolean } = {}) => {
    const email = `${name}@example.com`;
    await call("POST", "/v1/sessions/email/start", { email });
    const signedIn = await call("POST", "/v1/sessions/email/verify", { email, code: inbox.latestCode(email) });
    const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0]!;
    const as = { cookie };
    assert.equal((await call("POST", "/v1/profiles/username", { username: name }, as)).status, 200);
    const signer = createTestSigner();
    const prove = async (purpose: "link" | "proof-of-holding", by = signer) => {
      const challenge = await call("POST", "/v1/identity/challenge", { domain: host, purpose });
      return { nonce: challenge.body.nonce as string, domain: host, signature: by.signData(new TextEncoder().encode(challenge.body.message), 0) };
    };
    if (opts.wallet !== false) assert.equal((await call("POST", "/v1/sessions/link/wallet", { ...(await prove("link")), label: "Test wallet" }, as)).status, 200);
    const accountId = (await services.accounts!.findByCredential({ kind: "email", email }))!.accountId;
    return { name, email, cookie, as, accountId, signer, prove, stake: (encodeBech32("stake_test", signer.rewardAddress(0)) as { value: string }).value };
  };

  /** One of `owner`'s websites, with its secret. */
  const website = async (owner: { as: Record<string, string> }, address = "shop.example.com") => {
    const made = await call("POST", "/v1/apps/yours", { address }, owner.as);
    assert.equal(made.status, 200, made.text);
    return { id: made.body.id as string, secret: made.body.secret as string, domain: made.body.domain as string, back: `https://${made.body.domain}/signin/cardafin/back` };
  };

  const query = (site: { id: string; back: string }, extra: Record<string, string | null> = {}) => {
    const q = new URLSearchParams({ client_id: site.id, redirect_uri: site.back, response_type: "code", scope: "openid profile", state: "state-123", nonce: "nonce-456", code_challenge: CHALLENGE, code_challenge_method: "S256" });
    for (const [k, v] of Object.entries(extra)) v === null ? q.delete(k) : q.set(k, v);
    return q.toString();
  };

  /** Say yes on the consent page; the code that comes back. */
  const allow = async (who: { as: Record<string, string> }, site: { id: string; back: string }, extra: Record<string, string | null> = {}, answerBody: Record<string, unknown> = {}) => {
    const res = await call("POST", "/v1/apps/consent", { request: query(site, extra), allow: true, ...answerBody }, who.as);
    assert.equal(res.status, 200, res.text);
    const back = new URL(res.body.redirect);
    return { code: back.searchParams.get("code") ?? "", back };
  };

  const form = (fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams(fields).toString() }).then(async (res) => ({ status: res.status, body: (await res.json()) as any, headers: res.headers }));
  const basic = (site: { id: string; secret: string }) => ({ authorization: `Basic ${Buffer.from(`${encodeURIComponent(site.id)}:${encodeURIComponent(site.secret)}`).toString("base64")}` });
  const exchange = (site: { id: string; secret: string; back: string }, code: string, change: Record<string, string | null> = {}) => {
    const fields: Record<string, string> = { grant_type: "authorization_code", code, redirect_uri: site.back, code_verifier: VERIFIER };
    for (const [k, v] of Object.entries(change)) v === null ? delete fields[k] : (fields[k] = v);
    return form(fields, basic(site));
  };

  return { call, person, website, query, allow, form, basic, exchange, base, host, clock, sent, facts, inBlock, logged, service: () => apps.service()!, setAnswer: (a: number | "down") => { answer = a; } };
}

test("the discovery document and the public keys", async (t) => {
  const { call, base } = await serve(t);
  const doc = await call("GET", "/.well-known/openid-configuration");
  assert.equal(doc.status, 200);
  assert.equal(doc.body.issuer, base);
  assert.equal(doc.body.authorization_endpoint, `${base}/oauth/authorize`);
  assert.equal(doc.body.token_endpoint, `${base}/oauth/token`);
  assert.deepEqual(doc.body.code_challenge_methods_supported, ["S256"]);
  assert.deepEqual(doc.body.scopes_supported, ["openid", "profile", "email", "wallet"]);
  assert.deepEqual(doc.body.response_types_supported, ["code"]);
  const jwks = await call("GET", "/oauth/jwks");
  assert.equal(jwks.body.keys.length, 1);
  assert.deepEqual(Object.keys(jwks.body.keys[0]).sort(), ["alg", "e", "kid", "kty", "n", "use"], "public parts only");
  assert.deepEqual((await call("GET", "/oauth/jwks")).body, jwks.body, "the key is made once and kept");
  assert.equal((await call("POST", "/oauth/jwks", {})).status, 405);
});

test("the whole sign-in: authorize, consent, code, tokens, userinfo", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const site = await s.website(owner);
  const ann = await s.person("ann");
  const q = s.query(site, { scope: "openid profile email wallet" });

  // Signed out: to the sign-in page, and back to exactly this request afterwards.
  const signedOut = await s.call("GET", `/oauth/authorize?${q}`);
  assert.equal(signedOut.status, 302);
  assert.equal(signedOut.location, `/signin?next=${encodeURIComponent(`/oauth/authorize?${q}`)}`);

  // Signed in: the consent page, which may never be framed.
  const page = await s.call("GET", `/oauth/authorize?${q}`, undefined, ann.as);
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-type") ?? "", /^text\/html/);
  assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(page.headers.get("x-frame-options"), "DENY");
  assert.equal(page.headers.get("cache-control"), "no-store");

  const view = await s.call("GET", `/v1/apps/consent?${q}`, undefined, ann.as);
  assert.equal(view.status, 200);
  assert.equal(view.body.website, "shop.example.com");
  assert.deepEqual(view.body.scopes, ["openid", "profile", "email", "wallet"]);
  assert.equal(view.body.username, "ann");
  assert.equal(view.body.email, "ann@example.com");
  assert.deepEqual(view.body.wallets, [{ rewardAddress: ann.stake, label: "Test wallet" }]);
  assert.equal(view.body.needs, null);
  assert.equal(view.body.before, false);

  const { code, back } = await s.allow(ann, site, { scope: "openid profile email wallet" });
  assert.equal(`${back.origin}${back.pathname}`, site.back);
  assert.equal(back.searchParams.get("state"), "state-123");
  assert.match(code, /^cfc_[A-Za-z0-9_-]{43}$/);

  const tokens = await s.exchange(site, code);
  assert.equal(tokens.status, 200);
  assert.equal(tokens.headers.get("cache-control"), "no-store");
  assert.equal(tokens.body.token_type, "Bearer");
  assert.equal(tokens.body.scope, "openid profile email wallet");
  assert.equal(tokens.body.refresh_token, undefined);

  const keys = (await s.call("GET", "/oauth/jwks")).body.keys as Jwk[];
  const claims = verifyJwt(tokens.body.id_token, keys)!;
  assert.ok(claims, "the ID token verifies against the published keys");
  assert.equal(claims["iss"], s.base);
  assert.equal(claims["aud"], site.id);
  assert.equal(claims["sub"], ann.accountId, "sub is the stable account id");
  assert.equal(claims["nonce"], "nonce-456");
  assert.equal(claims["preferred_username"], "ann");
  assert.equal(claims["profile"], `${s.base}/@ann`);
  assert.equal(claims["email"], "ann@example.com");
  assert.equal(claims["email_verified"], true);
  assert.equal((claims["wallet"] as any).stake_address, ann.stake);
  assert.equal((claims["wallet"] as any).network, "Preview");
  assert.equal(claims["amr"], undefined, "no fresh wallet signature was asked for");
  assert.equal((claims["exp"] as number) - (claims["iat"] as number), 600);

  const info = await s.call("GET", "/oauth/userinfo", undefined, { authorization: `Bearer ${tokens.body.access_token}` });
  assert.equal(info.status, 200);
  assert.equal(info.body.sub, ann.accountId);
  assert.equal(info.body.preferred_username, "ann");
  assert.equal(info.body.email, "ann@example.com");
  assert.equal(info.body.wallet.stake_address, ann.stake);

  // It is listed for Ann, and the owner's setup is finished.
  const used = await s.call("GET", "/v1/apps/used", undefined, ann.as);
  assert.equal(used.body.websites.length, 1);
  assert.equal(used.body.websites[0].domain, "shop.example.com");
  assert.deepEqual(used.body.websites[0].scopes, ["openid", "profile", "email", "wallet"]);
  const mine = await s.call("GET", "/v1/apps/yours", undefined, owner.as);
  assert.deepEqual(mine.body.websites.map((w: any) => [w.domain, w.finished, w.people]), [["shop.example.com", true, 1]]);
  assert.equal(mine.body.unfinished, 0);

  // Nothing secret was logged.
  for (const line of s.logged) {
    assert.ok(!line.includes(site.secret) && !line.includes(code) && !line.includes(tokens.body.access_token) && !line.includes(VERIFIER), line);
  }
});

test("only what was asked for is passed on", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");
  const { code } = await s.allow(ann, site, { scope: "openid" });
  const tokens = await s.exchange(site, code);
  const claims = verifyJwt(tokens.body.id_token, (await s.call("GET", "/oauth/jwks")).body.keys)!;
  for (const claim of ["preferred_username", "name", "profile", "email", "wallet"]) assert.equal(claims[claim], undefined, claim);
  const info = await s.call("GET", "/oauth/userinfo", undefined, { authorization: `Bearer ${tokens.body.access_token}` });
  assert.deepEqual(info.body, { sub: ann.accountId });
});

test("authorize: an unknown website or return address is never redirected to", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");
  for (const change of [
    { client_id: "cfw_nobody_at_all_here" },
    { client_id: "' OR 1=1 --" },
    { redirect_uri: "https://evil.example/back" },
    { redirect_uri: `${site.back}/` },
    { redirect_uri: `${site.back}?x=1` },
    { redirect_uri: site.back.replace("https://", "http://") },
    { redirect_uri: "https://shop.example.com.evil.example/signin/cardafin/back" },
    { redirect_uri: null },
  ] as Record<string, string | null>[]) {
    for (const headers of [{}, ann.as]) {
      const res = await s.call("GET", `/oauth/authorize?${s.query(site, change)}`, undefined, headers);
      assert.equal(res.status, 400, JSON.stringify(change));
      assert.equal(res.location, "", "no redirect");
      assert.match(res.text, /This sign-in cannot go on/);
      assert.ok(!res.text.includes("<script"), "the refusal page runs nothing");
    }
    const view = await s.call("GET", `/v1/apps/consent?${s.query(site, change)}`, undefined, ann.as);
    assert.equal(view.status, 400);
    const yes = await s.call("POST", "/v1/apps/consent", { request: s.query(site, change), allow: true }, ann.as);
    assert.equal(yes.status, 400, "and no code is made for it");
  }
  // The same parameter twice is refused before anything is believed.
  assert.equal((await s.call("GET", `/oauth/authorize?${s.query(site)}&redirect_uri=https://evil.example/`, undefined, ann.as)).status, 400);
});

test("authorize: a bad request to a known website goes back to it with an error, and no code", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");
  const cases: [Record<string, string | null>, string][] = [
    [{ code_challenge: null }, "invalid_request"], // missing PKCE
    [{ code_challenge_method: "plain" }, "invalid_request"],
    [{ code_challenge_method: null }, "invalid_request"],
    [{ code_challenge: "short" }, "invalid_request"],
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ response_type: "id_token" }, "unsupported_response_type"],
    [{ scope: "profile" }, "invalid_scope"],
    [{ scope: "openid admin" }, "invalid_scope"],
    [{ request: "eyJ" }, "request_not_supported"],
    [{ prove: "wallet" }, "invalid_scope"],
    [{ response_mode: "fragment" }, "invalid_request"],
  ];
  for (const [change, error] of cases) {
    const res = await s.call("GET", `/oauth/authorize?${s.query(site, change)}`, undefined, ann.as);
    assert.equal(res.status, 302, JSON.stringify(change));
    const back = new URL(res.location);
    assert.equal(`${back.origin}${back.pathname}`, site.back);
    assert.equal(back.searchParams.get("error"), error, JSON.stringify(change));
    assert.equal(back.searchParams.get("state"), "state-123");
    assert.equal(back.searchParams.get("code"), null);
    const yes = await s.call("POST", "/v1/apps/consent", { request: s.query(site, change), allow: true }, ann.as);
    assert.equal(new URL(yes.body.redirect).searchParams.get("error"), error, "the consent route refuses it the same way");
  }
  // prompt=none: no screen may be shown, and cardafin always shows one.
  const none = new URL((await s.call("GET", `/oauth/authorize?${s.query(site, { prompt: "none" })}`, undefined, ann.as)).location);
  assert.equal(none.searchParams.get("error"), "interaction_required");
  const noneOut = new URL((await s.call("GET", `/oauth/authorize?${s.query(site, { prompt: "none" })}`)).location);
  assert.equal(noneOut.searchParams.get("error"), "login_required");
});

test("token: every refusal", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const site = await s.website(owner);
  const other = await s.website(owner, "other.example.com");
  const ann = await s.person("ann");
  const fresh = async () => (await s.allow(ann, site)).code;

  // Wrong secret, unknown website, no secret: invalid_client, and the code survives.
  const code = await fresh();
  const wrong = await s.exchange({ ...site, secret: "cfk_this_is_not_the_secret" }, code);
  assert.equal(wrong.status, 401);
  assert.equal(wrong.body.error, "invalid_client");
  assert.match(wrong.headers.get("www-authenticate") ?? "", /^Basic/);
  assert.equal((await s.exchange({ ...site, id: "cfw_nobody_at_all_here" }, code)).body.error, "invalid_client");
  assert.equal((await s.form({ grant_type: "authorization_code", code, redirect_uri: site.back, code_verifier: VERIFIER })).body.error, "invalid_client");
  assert.equal((await s.form({ grant_type: "authorization_code", code, redirect_uri: site.back, code_verifier: VERIFIER, client_id: site.id, client_secret: "" })).body.error, "invalid_client");
  // The secret two ways at once.
  assert.equal((await s.form({ grant_type: "authorization_code", code, redirect_uri: site.back, code_verifier: VERIFIER, client_id: site.id, client_secret: site.secret }, s.basic(site))).body.error, "invalid_request");

  // Wrong redirect, missing PKCE, wrong PKCE, another website's secret, wrong grant type.
  const wrongRedirect = await s.exchange(site, code, { redirect_uri: "https://shop.example.com/elsewhere" });
  assert.deepEqual([wrongRedirect.status, wrongRedirect.body.error], [400, "invalid_grant"]);
  assert.equal((await s.exchange(site, code, { redirect_uri: null })).body.error, "invalid_grant");
  const noPkce = await s.exchange(site, code, { code_verifier: null });
  assert.deepEqual([noPkce.status, noPkce.body.error], [400, "invalid_request"]);
  assert.equal((await s.exchange(site, code, { code_verifier: "A".repeat(43) })).body.error, "invalid_grant");
  assert.equal((await s.exchange(site, code, { code_verifier: "short" })).body.error, "invalid_grant");
  assert.equal((await s.exchange(other, code, { redirect_uri: site.back })).body.error, "invalid_grant", "a code is bound to its website");
  assert.equal((await s.exchange(site, code, { grant_type: "client_credentials" })).body.error, "unsupported_grant_type");
  assert.equal((await s.exchange(site, "cfc_never_issued")).body.error, "invalid_grant");
  assert.equal((await s.exchange(site, code, { code: null })).body.error, "invalid_request");

  // After all that the code still works, once, the secret given in the form this time.
  const good = await s.form({ grant_type: "authorization_code", code, redirect_uri: site.back, code_verifier: VERIFIER, client_id: site.id, client_secret: site.secret });
  assert.equal(good.status, 200);
  const bearer = { authorization: `Bearer ${good.body.access_token}` };
  assert.equal((await s.call("GET", "/oauth/userinfo", undefined, bearer)).status, 200);

  // Reused: refused, and what it bought stops working.
  const again = await s.exchange(site, code);
  assert.deepEqual([again.status, again.body.error], [400, "invalid_grant"]);
  assert.equal((await s.call("GET", "/oauth/userinfo", undefined, bearer)).status, 401);

  // Expired: two minutes and it is gone.
  const late = await fresh();
  s.clock.advance(2 * 60_000 + 1);
  assert.equal((await s.exchange(site, late)).body.error, "invalid_grant");

  // Two exchanges at the same instant: one wins.
  const raced = await fresh();
  const both = await Promise.all([s.exchange(site, raced), s.exchange(site, raced)]);
  assert.equal(both.filter((r) => r.status === 200).length <= 1, true);

  // A new secret: the old one is dead at once.
  const next = await s.call("POST", "/v1/apps/yours/secret", { domain: site.domain }, owner.as);
  assert.match(next.body.secret, /^cfk_/);
  const c3 = await fresh();
  assert.equal((await s.exchange(site, c3)).body.error, "invalid_client");
  assert.equal((await s.exchange({ ...site, secret: next.body.secret }, c3)).status, 200);

  // Not a form, not a POST.
  assert.equal((await s.call("POST", "/oauth/token", { grant_type: "authorization_code" })).body.error, "invalid_request");
  assert.equal((await s.call("GET", "/oauth/token")).status, 405);
  // Userinfo without a good token.
  for (const headers of [{}, { authorization: "Bearer cft_nope" }, { authorization: `Bearer ${site.secret}` }] as Record<string, string>[]) {
    const res = await s.call("GET", "/oauth/userinfo", undefined, headers);
    assert.equal(res.status, 401);
    assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer error="invalid_token"/);
  }
});

test("guessing a secret is slowed down", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  let last = 0;
  for (let i = 0; i < 22; i += 1) last = (await s.exchange({ ...site, secret: `cfk_guess_${i}` }, "cfc_x")).status;
  assert.equal(last, 429);
  s.clock.advance(61_000);
  assert.equal((await s.exchange({ ...site, secret: "cfk_guess" }, "cfc_x")).status, 401);
});

test("consent: the person's rules", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");

  // Not now.
  const no = await s.call("POST", "/v1/apps/consent", { request: s.query(site), allow: false }, ann.as);
  const back = new URL(no.body.redirect);
  assert.equal(back.searchParams.get("error"), "access_denied");
  assert.equal(back.searchParams.get("state"), "state-123");
  assert.equal(back.searchParams.get("code"), null);

  // Signed out, or from another site: nothing.
  assert.equal((await s.call("POST", "/v1/apps/consent", { request: s.query(site), allow: true })).status, 401);
  const crossSite = await s.call("POST", "/v1/apps/consent", { request: s.query(site), allow: true }, { ...ann.as, origin: "https://evil.example" });
  assert.equal(crossSite.status, 403);
  const asForm = await fetch(`${s.base}/v1/apps/consent`, { method: "POST", headers: { ...ann.as, "content-type": "application/x-www-form-urlencoded" }, body: "allow=true" });
  assert.equal(asForm.status, 415, "a cross-site form cannot say yes for you");

  // Signing in with cardafin means you have a wallet.
  const bare = await s.person("nowallet", { wallet: false });
  const view = await s.call("GET", `/v1/apps/consent?${s.query(site)}`, undefined, bare.as);
  assert.equal(view.body.needs, "wallet");
  const refused = await s.call("POST", "/v1/apps/consent", { request: s.query(site), allow: true }, bare.as);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error.details.reason, "no-wallet");

  // The wallet passed on is one of yours.
  const scope = { scope: "openid wallet" };
  const notMine = await s.call("POST", "/v1/apps/consent", { request: s.query(site, scope), allow: true, wallet: bare.stake }, ann.as);
  assert.equal(notMine.body.error.details.reason, "not-your-wallet");

  // prove=wallet: a fresh signature from the chosen wallet, or no code.
  const prove = { scope: "openid wallet", prove: "wallet" };
  const without = await s.call("POST", "/v1/apps/consent", { request: s.query(site, prove), allow: true }, ann.as);
  assert.equal(without.body.error.details.reason, "proof-needed");
  const byAnother = await s.call("POST", "/v1/apps/consent", { request: s.query(site, prove), allow: true, proof: await ann.prove("proof-of-holding", bare.signer) }, ann.as);
  assert.equal(byAnother.status, 401);
  assert.equal(byAnother.body.error.details.reason, "wrong-proof");
  const linkProof = await s.call("POST", "/v1/apps/consent", { request: s.query(site, prove), allow: true, proof: await ann.prove("link") }, ann.as);
  assert.equal(linkProof.body.error.details.reason, "wrong-proof", "a signature made for something else does not count");
  const proof = await ann.prove("proof-of-holding");
  const { code } = await s.allow(ann, site, prove, { proof });
  const replay = await s.call("POST", "/v1/apps/consent", { request: s.query(site, prove), allow: true, proof }, ann.as);
  assert.equal(replay.status, 401, "a signature is good once");
  const tokens = await s.exchange(site, code);
  const claims = verifyJwt(tokens.body.id_token, (await s.call("GET", "/oauth/jwks")).body.keys)!;
  assert.deepEqual(claims["amr"], ["wallet"]);
  assert.equal((claims["wallet"] as any).stake_address, ann.stake);
  assert.equal((claims["wallet"] as any).proven_at, Math.floor(s.clock.now() / 1000));
});

test("Stop: the permission, its tokens and any unused code go", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");
  const tokens = await s.exchange(site, (await s.allow(ann, site)).code);
  const bearer = { authorization: `Bearer ${tokens.body.access_token}` };
  const unused = (await s.allow(ann, site)).code;

  const bob = await s.person("bob");
  assert.deepEqual((await s.call("POST", "/v1/apps/used/stop", { id: site.id }, bob.as)).body, { stopped: false }, "nobody stops it for you");
  assert.equal((await s.call("GET", "/oauth/userinfo", undefined, bearer)).status, 200);

  assert.deepEqual((await s.call("POST", "/v1/apps/used/stop", { id: site.id }, ann.as)).body, { stopped: true });
  assert.equal((await s.call("GET", "/oauth/userinfo", undefined, bearer)).status, 401);
  assert.equal((await s.exchange(site, unused)).body.error, "invalid_grant");
  assert.deepEqual((await s.call("GET", "/v1/apps/used", undefined, ann.as)).body.websites, []);

  // An access token runs out by itself after an hour.
  const later = await s.exchange(site, (await s.allow(ann, site)).code);
  s.clock.advance(3_600_001);
  assert.equal((await s.call("GET", "/oauth/userinfo", undefined, { authorization: `Bearer ${later.body.access_token}` })).status, 401);
});

test("your own websites: adding, the keys shown once, return addresses, removing", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const made = await s.call("POST", "/v1/apps/yours", { address: "https://Plotmap.com/" }, owner.as);
  assert.equal(made.body.domain, "plotmap.com");
  assert.match(made.body.id, /^cfw_[A-Za-z0-9_-]{16}$/);
  assert.match(made.body.secret, /^cfk_[A-Za-z0-9_-]{43}$/);
  assert.equal(made.body.finished, false);
  assert.equal((await s.call("POST", "/v1/apps/yours", { address: "plotmap.com" }, owner.as)).status, 409);
  assert.equal((await s.call("POST", "/v1/apps/yours", { address: "not a website" }, owner.as)).status, 400);
  assert.equal((await s.call("POST", "/v1/apps/yours", { address: "plotmap.com" })).status, 401);

  const list = await s.call("GET", "/v1/apps/yours", undefined, owner.as);
  assert.equal(list.body.unfinished, 1);
  assert.equal(JSON.stringify(list.body).includes(made.body.secret), false, "the secret is never shown again");
  const detail = await s.call("GET", "/v1/apps/yours/site?domain=plotmap.com", undefined, owner.as);
  assert.equal(detail.body.secretHint, made.body.secret.slice(-4));
  assert.deepEqual(detail.body.redirectUris, ["https://plotmap.com/signin/cardafin/back"]);
  assert.equal(JSON.stringify(detail.body).includes(made.body.secret), false);

  // Somebody else cannot see or change it.
  const other = await s.person("other");
  assert.equal((await s.call("GET", "/v1/apps/yours/site?domain=plotmap.com", undefined, other.as)).status, 400);
  assert.equal((await s.call("POST", "/v1/apps/yours/secret", { domain: "plotmap.com" }, other.as)).status, 400);
  assert.equal((await s.call("POST", "/v1/apps/yours/remove", { domain: "plotmap.com" }, other.as)).status, 400);

  // Return addresses: on the website itself, or refused.
  const set = await s.call("POST", "/v1/apps/yours/redirects", { domain: "plotmap.com", redirectUris: ["https://plotmap.com/a", "https://plotmap.com/b"] }, owner.as);
  assert.deepEqual(set.body.redirectUris, ["https://plotmap.com/a", "https://plotmap.com/b"]);
  for (const bad of [["https://evil.example/a"], ["http://plotmap.com/a"], [], "https://plotmap.com/a", ["https://plotmap.com/a#x"]]) {
    assert.equal((await s.call("POST", "/v1/apps/yours/redirects", { domain: "plotmap.com", redirectUris: bad }, owner.as)).status, 400, JSON.stringify(bad));
  }
  const site = { id: made.body.id as string, back: "https://plotmap.com/signin/cardafin/back" };
  assert.equal((await s.call("GET", `/oauth/authorize?${s.query(site)}`, undefined, owner.as)).status, 400, "the old return address stopped working");

  assert.deepEqual((await s.call("POST", "/v1/apps/yours/remove", { domain: "plotmap.com" }, owner.as)).body, { removed: true });
  assert.deepEqual((await s.call("GET", "/v1/apps/yours", undefined, owner.as)).body, { websites: [], unfinished: 0 });
});

test("API keys and the REST API for a website's server", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const site = await s.website(owner);
  const rival = await s.person("rival");
  const rivalSite = await s.website(rival, "rival.example.com");

  const made = await s.call("POST", "/v1/apps/yours/keys", { domain: site.domain, name: "Server" }, owner.as);
  assert.match(made.body.key, /^cfa_[A-Za-z0-9_-]{43}$/);
  const key = { authorization: `Bearer ${made.body.key}` };
  const rivalKey = { authorization: `Bearer ${(await s.call("POST", "/v1/apps/yours/keys", { domain: rivalSite.domain, name: "Theirs" }, rival.as)).body.key}` };
  const detail = await s.call("GET", `/v1/apps/yours/site?domain=${site.domain}`, undefined, owner.as);
  assert.deepEqual(detail.body.keys.map((k: any) => [k.name, k.hint]), [["Server", made.body.key.slice(-4)]]);
  assert.equal(JSON.stringify(detail.body).includes(made.body.key), false, "a key is shown once");
  assert.equal((await s.call("POST", "/v1/apps/yours/keys", { domain: site.domain, name: "" }, owner.as)).status, 400);

  // No key, a wrong key, a session token, the website's secret: all refused.
  for (const headers of [{}, { authorization: "Bearer cfa_wrong" }, { authorization: `Bearer ${site.secret}` }, owner.as] as Record<string, string>[]) {
    const res = await s.call("GET", "/api/v1/website", undefined, headers);
    assert.equal(res.status, 401);
  }
  assert.deepEqual((await s.call("GET", "/api/v1/website", undefined, key)).body, { id: site.id, domain: site.domain });

  // A @username's public profile, and nothing more.
  const who = await s.call("GET", "/api/v1/people/@rival", undefined, key);
  assert.deepEqual(who.body, { username: "rival", displayName: null, url: `${s.base}/@rival` });
  assert.equal((await s.call("GET", "/api/v1/people/@nobody_here", undefined, key)).status, 404);

  // A payment request is always to the website's owner.
  const asked = await s.call("POST", "/api/v1/payments", { amount: "12.5", unit: "ADA", note: "Order 1042", reference: "1042" }, key);
  assert.equal(asked.status, 201, asked.text);
  assert.equal(asked.body.to, "@shopkeeper");
  assert.deepEqual([asked.body.amount, asked.body.unit, asked.body.quantity, asked.body.ticker], ["12.5", "lovelace", "12500000", "ADA"]);
  assert.equal(asked.body.status, "open");
  assert.equal(asked.body.website, site.domain);
  assert.equal(asked.body.payUrl, `${s.base}/apps/pay?r=${asked.body.id}`);
  const token = await s.call("POST", "/api/v1/payments", { amount: "3", unit: DRIP.unit }, key);
  assert.deepEqual([token.body.ticker, token.body.quantity], ["DRIP", "3000000"]);
  for (const bad of [{ amount: "0" }, { amount: "-1" }, { amount: "1", unit: "ffff" }, { amount: "1", unit: "ab".repeat(30) }, { amount: "1", to: "@rival" }, { amount: "1", note: "x".repeat(200) }, {}]) {
    assert.equal((await s.call("POST", "/api/v1/payments", bad, key)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await s.call("GET", `/api/v1/payments/${asked.body.id}`, undefined, key)).body.status, "open");
  assert.equal((await s.call("GET", `/api/v1/payments/${asked.body.id}`, undefined, rivalKey)).status, 404, "another website cannot read it");
  assert.deepEqual((await s.call("GET", "/api/v1/payments", undefined, key)).body.payments.map((p: any) => p.id).sort(), [asked.body.id, token.body.id].sort());
  assert.deepEqual((await s.call("GET", "/api/v1/payments", undefined, rivalKey)).body.payments, []);

  // Revoked: dead at once. Only its owner can revoke it.
  assert.deepEqual((await s.call("POST", "/v1/apps/yours/keys/revoke", { domain: rivalSite.domain, id: made.body.id }, rival.as)).body, { revoked: false });
  assert.deepEqual((await s.call("POST", "/v1/apps/yours/keys/revoke", { domain: site.domain, id: made.body.id }, owner.as)).body, { revoked: true });
  assert.equal((await s.call("GET", "/api/v1/website", undefined, key)).status, 401);
  assert.ok(!s.logged.some((line) => line.includes(made.body.key)), "a key is never logged");
});

test("a payment request is paid only by a payment cardafin saw, and the website is told", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shop");
  const site = await s.website(owner);
  const hook = await s.call("POST", "/v1/apps/yours/callback", { domain: site.domain, url: `https://${site.domain}/hooks/cardafin` }, owner.as);
  assert.match(hook.body.secret, /^cfh_/);
  const payer = await s.person("ann");
  const stranger = await s.person("mallory");

  // A pay button on the shop's own page makes the request.
  const made = await s.call("POST", "/embed/api/pay", { to: "@shop", amount: "12.5", unit: "ADA", note: "Order 1042", origin: `https://${site.domain}` });
  assert.equal(made.status, 201, made.text);
  assert.equal(made.body.website, site.domain, "the page it sits on is one of the payee's own websites");
  const elsewhere = await s.call("POST", "/embed/api/pay", { to: "@shop", amount: "1", origin: "https://evil.example" });
  assert.equal(elsewhere.body.website, null, "a button on someone else's page is not the shop's");
  assert.equal((await s.call("POST", "/embed/api/pay", { to: "@nobody_here", amount: "1" })).status, 400);
  const id = made.body.id as string;
  assert.equal((await s.call("GET", `/embed/api/pay?r=${id}`)).body.status, "open");
  assert.equal((await s.call("GET", `/v1/apps/pay?r=${id}`)).body.note, "Order 1042");
  assert.equal((await s.call("GET", "/embed/api/pay?r=pr_does_not_exist_at_all")).status, 404);

  const fact = (over: Partial<PaymentFact>): PaymentFact => ({ id: "pay_1", payerId: payer.accountId, recipientId: owner.accountId, assets: { lovelace: 12_500_000n }, paid: true, txHash: "ab".repeat(32), createdAt: s.clock.now() + 1, paidAt: s.clock.now() + 2, ...over });
  const claim = (who: { as: Record<string, string> }, payment: string, request = id) => s.call("POST", "/v1/apps/pay/paid", { request, payment }, who.as);

  // Every way of saying "I paid" that is not true.
  s.facts.set("pay_unsigned", fact({ id: "pay_unsigned", paid: false, txHash: null }));
  s.facts.set("pay_small", fact({ id: "pay_small", assets: { lovelace: 12_499_999n } }));
  s.facts.set("pay_wrong_coin", fact({ id: "pay_wrong_coin", assets: { [DRIP.unit]: 99_000_000n } }));
  s.facts.set("pay_other_person", fact({ id: "pay_other_person", recipientId: stranger.accountId }));
  s.facts.set("pay_old", fact({ id: "pay_old", createdAt: s.clock.now() - 60_000 }));
  s.facts.set("pay_1", fact({}));
  for (const payment of ["pay_never_made", "pay_unsigned", "pay_small", "pay_wrong_coin", "pay_other_person", "pay_old"]) {
    const res = await claim(payer, payment);
    assert.equal(res.status, 400, payment);
    assert.equal(res.body.error.details.reason, "no-match", payment);
  }
  assert.equal((await claim(stranger, "pay_1")).status, 400, "only the payer can say so");
  assert.equal((await s.call("POST", "/v1/apps/pay/paid", { request: id, payment: "pay_1" })).status, 401);
  assert.equal((await s.call("GET", `/embed/api/pay?r=${id}`)).body.status, "open");
  assert.equal(s.sent.length, 0);

  // The true one.
  const paid = await claim(payer, "pay_1");
  assert.equal(paid.status, 200, paid.text);
  assert.equal(paid.body.status, "paid");
  assert.equal(paid.body.txHash, "ab".repeat(32));
  await s.service().pump();
  assert.equal(s.sent.length, 1);
  const received = JSON.parse(s.sent[0]!.body);
  assert.equal(s.sent[0]!.url, `https://${site.domain}/hooks/cardafin`);
  assert.equal(s.sent[0]!.headers["cardafin-event"], "payment.received");
  assert.equal(received.type, "payment.received");
  assert.equal(received.website, site.domain);
  assert.deepEqual([received.data.payment.id, received.data.payment.status, received.data.payment.amount, received.data.payment.note], [id, "paid", "12.5", "Order 1042"]);
  assert.ok(verifyWebhook(hook.body.secret, s.sent[0]!.body, s.sent[0]!.headers["cardafin-signature"]!, s.clock.now()), "signed with the callback's secret");
  assert.equal(verifyWebhook("cfh_another_secret", s.sent[0]!.body, s.sent[0]!.headers["cardafin-signature"]!, s.clock.now()), false);
  assert.equal(JSON.stringify(received).includes(payer.accountId), false, "the website is not told who paid");

  // One payment pays one request.
  const second = await s.call("POST", "/embed/api/pay", { to: "@shop", amount: "12.5", origin: `https://${site.domain}` });
  assert.equal((await claim(payer, "pay_1", second.body.id)).status, 400);
  assert.equal((await claim(payer, "pay_1")).body.status, "paid", "saying it again changes nothing");

  // In a block: confirmed, and the website is told once.
  s.inBlock.add("ab".repeat(32));
  assert.equal((await s.call("GET", `/embed/api/pay?r=${id}`)).body.status, "confirmed");
  await s.service().pump();
  await s.service().pump();
  assert.deepEqual(s.sent.map((d) => d.headers["cardafin-event"]), ["payment.received", "payment.confirmed"]);

  // A request nobody paid runs out.
  s.clock.advance(3_600_001);
  assert.equal((await s.call("GET", `/embed/api/pay?r=${second.body.id}`)).body.status, "expired");
  assert.equal((await claim(payer, "pay_1", second.body.id)).body.error.details.reason, "expired");
});

test("callbacks: a sign-in is announced, failures are retried with backoff, then given up", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const site = await s.website(owner);
  const ann = await s.person("ann");

  // The address must be on the website itself.
  for (const url of ["https://evil.example/hook", "http://shop.example.com/hook", "https://shop.example.com/hook#x", "http://169.254.169.254/", "nonsense"]) {
    assert.equal((await s.call("POST", "/v1/apps/yours/callback", { domain: site.domain, url }, owner.as)).status, 400, url);
  }
  assert.equal((await s.call("POST", "/v1/apps/yours/callback/test", { domain: site.domain }, owner.as)).status, 400, "no address yet");
  const hook = await s.call("POST", "/v1/apps/yours/callback", { domain: site.domain, url: "https://shop.example.com/hook" }, owner.as);
  const again = await s.call("POST", "/v1/apps/yours/callback", { domain: site.domain, url: "https://shop.example.com/hook" }, owner.as);
  assert.equal(again.body.secret, undefined, "the signing secret is shown once");
  const detail = await s.call("GET", `/v1/apps/yours/site?domain=${site.domain}`, undefined, owner.as);
  assert.deepEqual(detail.body.callback, { url: "https://shop.example.com/hook", secretHint: hook.body.secret.slice(-4) });

  // "Send a test event".
  const ping = await s.call("POST", "/v1/apps/yours/callback/test", { domain: site.domain }, owner.as);
  assert.deepEqual([ping.body.event, ping.body.status, ping.body.attempts, ping.body.responseStatus], ["ping", "delivered", 1, 200]);
  assert.ok(verifyWebhook(hook.body.secret, s.sent[0]!.body, s.sent[0]!.headers["cardafin-signature"]!, s.clock.now()));

  // A sign-in, while the website's server is down.
  s.setAnswer(500);
  await s.exchange(site, (await s.allow(ann, site)).code);
  await s.service().pump();
  await s.service().pump();
  const signin = s.sent.filter((d) => d.headers["cardafin-event"] === "signin");
  assert.equal(signin.length, 1);
  assert.deepEqual(JSON.parse(signin[0]!.body).data, { sub: ann.accountId, username: "ann", scope: "openid profile" });
  const log = async () => (await s.call("GET", `/v1/apps/yours/deliveries?domain=${site.domain}`, undefined, owner.as)).body.deliveries as any[];
  let entry = (await log()).find((d) => d.event === "signin");
  assert.deepEqual([entry.status, entry.attempts, entry.responseStatus, entry.error], ["waiting", 1, 500, "answered 500"]);
  assert.equal(entry.nextAttemptAt, s.clock.now() + RETRY_AFTER_MS[0]!);

  // Not before it is due; then again and again, each wait longer than the last.
  await s.service().pump();
  assert.equal(s.sent.filter((d) => d.headers["cardafin-event"] === "signin").length, 1);
  s.setAnswer("down");
  for (const [i, wait] of RETRY_AFTER_MS.entries()) {
    s.clock.advance(wait - 1);
    await s.service().pump();
    assert.equal(s.sent.filter((d) => d.headers["cardafin-event"] === "signin").length, i + 1, "not a millisecond early");
    s.clock.advance(1);
    await s.service().pump();
    assert.equal(s.sent.filter((d) => d.headers["cardafin-event"] === "signin").length, i + 2);
  }
  entry = (await log()).find((d) => d.event === "signin");
  assert.deepEqual([entry.status, entry.attempts, entry.error, entry.nextAttemptAt], ["failed", 6, "could not connect", null]);
  s.clock.advance(24 * 3_600_000);
  await s.service().pump();
  assert.equal(s.sent.filter((d) => d.headers["cardafin-event"] === "signin").length, 6, "given up for good");
  // Every try carries the same delivery id, so the website can tell a repeat.
  assert.equal(new Set(s.sent.filter((d) => d.headers["cardafin-event"] === "signin").map((d) => d.headers["cardafin-delivery"])).size, 1);

  // A failed try that then works is delivered.
  s.setAnswer(503);
  await s.exchange(site, (await s.allow(ann, site)).code);
  await s.service().pump();
  s.setAnswer(204);
  s.clock.advance(RETRY_AFTER_MS[0]!);
  await s.service().pump();
  assert.deepEqual((await log()).filter((d) => d.event === "signin").map((d) => [d.status, d.attempts]).sort(), [["delivered", 2], ["failed", 6]]);

  // Removed: nothing more is sent.
  await s.call("POST", "/v1/apps/yours/callback", { domain: site.domain, url: null }, owner.as);
  const before = s.sent.length;
  await s.exchange(site, (await s.allow(ann, site)).code);
  await s.service().pump();
  assert.equal(s.sent.length, before);
  // Somebody else cannot read the log or send tests.
  assert.equal((await s.call("GET", `/v1/apps/yours/deliveries?domain=${site.domain}`, undefined, ann.as)).status, 400);
});

test("signing keys rotate: the new one signs, the old one still checks for a day", async (t) => {
  const s = await serve(t);
  const site = await s.website(await s.person("shopkeeper"));
  const ann = await s.person("ann");
  const old = await s.exchange(site, (await s.allow(ann, site)).code);
  const before = (await s.call("GET", "/oauth/jwks")).body.keys as Jwk[];
  await s.service().rotateSigningKey();
  const after = (await s.call("GET", "/oauth/jwks")).body.keys as Jwk[];
  assert.equal(after.length, 2);
  assert.ok(verifyJwt(old.body.id_token, after), "a token from before the change still verifies");
  const fresh = await s.exchange(site, (await s.allow(ann, site)).code);
  assert.equal(verifyJwt(fresh.body.id_token, before), undefined, "new tokens are signed by the new key");
  assert.ok(verifyJwt(fresh.body.id_token, after));
  s.clock.advance(24 * 3_600_000 + 1);
  assert.equal((await s.call("GET", "/oauth/jwks")).body.keys.length, 1);
  // Ninety days on, it changes by itself.
  s.clock.advance(90 * 24 * 3_600_000);
  const later = (await s.call("GET", "/oauth/jwks")).body.keys as Jwk[];
  assert.notEqual(later[0]!["kid"], after[0]!["kid"]);
});

test("frames: only the widget frames may be embedded, and they are told nothing private", async (t) => {
  const s = await serve(t);
  const owner = await s.person("shopkeeper");
  const site = await s.website(owner);

  for (const kind of ["pay", "contract", "token"]) {
    const res = await s.call("GET", `/embed/${kind}?to=@shopkeeper`);
    assert.equal(res.status, 200, kind);
    const csp = res.headers.get("content-security-policy") ?? "";
    assert.match(csp, /frame-ancestors http: https:;/);
    assert.match(csp, /default-src 'none'/);
    assert.match(csp, /script-src 'self';/);
    assert.equal(res.headers.get("x-frame-options"), null);
  }
  // A sign-in button: on its own website only.
  const own = await s.call("GET", `/embed/signin?client-id=${site.id}`);
  assert.match(own.headers.get("content-security-policy") ?? "", /frame-ancestors https:\/\/shop\.example\.com;/);
  assert.match((await s.call("GET", "/embed/signin?client-id=cfw_nobody_at_all_here")).headers.get("content-security-policy") ?? "", /frame-ancestors 'none';/);
  assert.match((await s.call("GET", "/embed/signin")).headers.get("content-security-policy") ?? "", /frame-ancestors 'none';/);
  assert.equal((await s.call("GET", "/embed/secrets")).status, 404);
  assert.equal((await s.call("GET", "/embed/..%2Fauthorize.html")).status, 404);
  assert.equal((await s.call("GET", "/embed/frame.mjs")).status, 200);

  // What a frame can ask: a website's domain by its id, and nothing about who is looking.
  const about = await s.call("GET", `/embed/api/website?client_id=${site.id}`, undefined, owner.as);
  assert.deepEqual(about.body, { id: site.id, domain: site.domain });
  assert.equal((await s.call("GET", "/embed/api/website?client_id=cfw_nobody_at_all_here")).status, 404);

  // The script any page may load.
  const script = await s.call("GET", "/widgets.js");
  assert.equal(script.status, 200);
  assert.equal(script.headers.get("cross-origin-resource-policy"), "cross-origin");
  assert.match(script.headers.get("content-type") ?? "", /javascript/);

  // Pay buttons cannot be made without end from one place.
  let last = 0;
  for (let i = 0; i < 32; i += 1) last = (await s.call("POST", "/embed/api/pay", { to: "@shopkeeper", amount: "1" })).status;
  assert.equal(last, 429);
});
