// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The dev console sends the hosted server's security headers, so a page the
// Content-Security-Policy would break breaks on the developer's machine and
// not after it is published. What is relaxed there is listed in
// dev-server.ts, and is checked here to be no more than that list.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createDevHandler, devPageCsp } from "./dev-server.ts";
import { API_CSP, DEV_PAGE_CSP, SITE_CSP } from "./site.ts";

async function serve(t: test.TestContext) {
  const handler = createDevHandler("Preview", { logSink: () => {}, watch: false });
  const server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return (p: string, init: RequestInit = {}) => fetch(`${base}${p}`, { redirect: "manual", ...init });
}

test("the dev console serves the website under the same policy as the hosted server", async (t) => {
  const get = await serve(t);
  for (const page of ["/", "/signin", "/send", "/wallets", "/explorer", "/@someone", "/apps/pay", "/design", "/app.css", "/cds/theme.js", "/cds/tokens.css", "/cds/cds.css", "/cds/cds.js", "/cds/fonts/geist.woff2", "/kit.mjs", "/pages/home.mjs", "/pictures.css", "/pictures.mjs"]) {
    const res = await get(page);
    assert.equal(res.status, 200, page);
    assert.equal(res.headers.get("content-security-policy"), SITE_CSP, page);
    assert.equal(res.headers.get("x-frame-options"), "DENY", page);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", page);
    assert.equal(res.headers.get("cross-origin-opener-policy"), "same-origin", page);
    assert.equal(res.headers.get("referrer-policy"), "same-origin", page);
    assert.match(res.headers.get("permissions-policy") ?? "", /camera=\(\)/, page);
    assert.equal(res.headers.get("strict-transport-security"), null, `${page}: plain http, so no HSTS (relaxation 1)`);
  }
  const lost = await get("/nothing-here", { headers: { accept: "text/html" } });
  assert.deepEqual([lost.status, lost.headers.get("content-security-policy")], [404, SITE_CSP]);
  // The API and the console's own JSON.
  for (const p of ["/v1/health", "/v1/sessions/current", "/dev/config", "/dev/inbox", "/testnet/api/wallets"]) {
    const res = await get(p);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", p);
    assert.equal(res.headers.get("content-security-policy"), API_CSP, p);
    assert.equal(res.headers.get("x-frame-options"), "DENY", p);
  }
  // What the pages ask (web/dev-config.mjs): here, and only here, the answer says dev — not the file a published server sends.
  const asked = await get("/dev-tools.json");
  assert.equal(asked.headers.get("content-security-policy"), API_CSP);
  const tools = (await asked.json()) as Record<string, unknown>;
  assert.deepEqual([tools["dev"], tools["emailCode"], typeof tools["network"]], [true, "111111", "string"]);
  // The fake Google page: the site's policy, and nothing inline left in it.
  const google = await get("/dev/google?state=s&redirect_uri=x&code_challenge=c");
  assert.equal(google.headers.get("content-security-policy"), SITE_CSP);
  const html = await google.text();
  assert.equal(/<style|\sstyle=/.test(html), false);
});

test("what the dev console relaxes is exactly the list in dev-server.ts", async (t) => {
  const get = await serve(t);
  // 2. The development pages are drawn in the current design now: the site's own policy, and nothing inline in them.
  for (const page of ["/testnet", "/inbox", "/design"]) {
    const res = await get(page);
    assert.equal(res.status, 200, page);
    assert.equal(res.headers.get("content-security-policy"), SITE_CSP, page);
    const html = await res.text();
    assert.equal(/<style|\sstyle=|site\.css|nav\.mjs/.test(html), false, `${page}: no <style>, no style="", nothing of the previous design`);
    assert.match(html, /href="\/app\.css"/, page);
  }
  // The harness draws its rows from script: no style="" given to an element there either (the policy would drop it).
  assert.equal(/style:|setAttribute\('style'/.test(await (await get("/testnet.mjs")).text()), false);
  assert.ok(DEV_PAGE_CSP.includes("style-src 'self' 'unsafe-inline'") && DEV_PAGE_CSP.includes("script-src 'self';"), "styles only: scripts still come from files");
  // The harness page's Mint, as the page sends it (to a wallet, `kind` being the token's): it used to be refused as an address kind.
  const minted = await get("/testnet/api/mint", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: "alice", account: 0, kind: "token", role: "external", index: 0, name: "HarnessCoin", ticker: "HRN", decimals: 2, quantity: 10, ada: 2 }) });
  assert.equal(minted.status, 200, await minted.clone().text());
  // Pages of the previous design that nothing links to are not served here either; their work is done elsewhere.
  for (const gone of ["/build", "/build.html", "/tracked", "/tracked.html", "/tracked.mjs"]) assert.equal((await get(gone)).status, 404, gone);
  for (const still of ["/wallets", "/pages/addresses.mjs"]) assert.equal((await get(still)).status, 200, still);
  // 3. Planning pages, never published, keep their inline script as well.
  const drafts = await get("/drafts/");
  assert.equal(drafts.status, 200);
  assert.match(drafts.headers.get("content-security-policy") ?? "", /script-src 'self' 'unsafe-inline'/);
  // Nothing else is relaxed: every other path gets the site's policy.
  for (const p of ["/", "/signin", "/testnet.mjs", "/inbox.mjs", "/pages/design.mjs", "/draftsx", "/v1/health", "/dev/wallet/lib/wallet.js"]) assert.equal(devPageCsp(p), SITE_CSP, p);
  for (const csp of [SITE_CSP, DEV_PAGE_CSP]) assert.ok(csp.includes("frame-ancestors 'none'") && csp.includes("object-src 'none'") && csp.includes("base-uri 'none'"));
  // A path that is not a path is a 404, not the end of the console.
  assert.equal((await get("/%E0%A4%A")).status, 404);
  assert.equal((await get("/")).status, 200);
});
