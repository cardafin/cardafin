// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createSiteHandler, DENIED_FOLDERS, DEV_ONLY_FILES, DEV_TOOLS_FILES, isPublic, OLD_DESIGN_FILES, VENDOR_NOTES } from "./site.ts";

async function serve(t: test.TestContext, opts: { devTools?: boolean } = {}) {
  const site = createSiteHandler("web", opts);
  const server = createServer(async (req, res) => {
    if (!(await site(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** Every file under web/, as the path it would be asked for: "/pages/send.mjs". */
async function webFiles(dir = "web", prefix = ""): Promise<string[]> {
  const { readdir } = await import("node:fs/promises");
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) out.push(...(await webFiles(`${dir}/${entry.name}`, `${prefix}/${entry.name}`)));
    else out.push(`${prefix}/${entry.name}`);
  }
  return out;
}

test("the public pages are served, at their short paths, with security headers", async (t) => {
  const url = await serve(t);
  for (const page of ["/", "/signin", "/profile", "/explorer", "/app.webmanifest", "/app.css", "/cds/theme.js", "/cds/tokens.css", "/cds/cds.css", "/cds/cds.js", "/cds/fonts/geist.woff2", "/cds/fonts/geist-mono.woff2", "/pictures.css", "/pictures.mjs", "/kit.mjs", "/shell.mjs", "/pages/explorer.mjs", "/@someone_1", "/auth.mjs", "/mark.svg"]) {
    const res = await fetch(`${url}${page}`);
    assert.equal(res.status, 200, page);
    assert.match(res.headers.get("content-security-policy") ?? "", /script-src 'self'/);
    assert.equal(res.headers.get("x-frame-options"), "DENY");
    assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  }
  assert.match((await fetch(`${url}/`)).headers.get("content-type") ?? "", /text\/html/);
  assert.match((await fetch(`${url}/@someone_1`)).headers.get("content-type") ?? "", /text\/html/);
});

test("the dev console, drafts, test inbox, design page, tests and anything outside web/ are never published", async (t) => {
  const url = await serve(t);
  for (const page of [
    "/console", "/dev/config", "/dev/inbox", "/drafts", "/drafts/", "/drafts/index.html", "/drafts/drafts.json",
    "/inbox", "/inbox.html", "/testnet", "/testnet.html", "/testnet.mjs", "/design", "/design.html", "/pages/design.mjs",
    "/@not a name", "/auth.test.mjs", "/ui.test.mjs", "/old/anything.html", "/../package.json", "/%2e%2e/.env", "/%2e%2e%2fpackage.json", "/.env", "/pages/../../package.json", "/%zz",
  ]) {
    assert.equal((await fetch(`${url}${page}`)).status, 404, page);
  }
  assert.equal((await fetch(`${url}/index.html`, { method: "POST" })).status, 404, "only GET and HEAD");
});

test("the deny list: every file under web/ is either published or denied for a stated reason, and the list is not stale", async () => {
  const files = await webFiles();
  const denied = files.filter((f) => !isPublic(f));
  for (const f of denied) {
    const why = DEV_ONLY_FILES.has(f) || OLD_DESIGN_FILES.has(f) || VENDOR_NOTES.has(f) || DENIED_FOLDERS.some((d) => f.startsWith(d)) || /\.test\.mjs$/.test(f);
    assert.ok(why, `${f} is not served, and is on no list: give it a served file type or deny it on purpose`);
  }
  // A name on a list that no file has is a list nobody is keeping.
  for (const f of [...DEV_ONLY_FILES, ...OLD_DESIGN_FILES, ...DEV_TOOLS_FILES, ...VENDOR_NOTES]) assert.ok(files.includes(f), `${f} is listed in site.ts but is not in web/`);
  assert.ok(files.filter((f) => f.endsWith(".test.mjs")).length > 0);
  assert.ok(files.some((f) => f.startsWith("/drafts/")));
});

test("no published page loads a file that is denied: the deny list cannot break the site", async () => {
  const { readFile } = await import("node:fs/promises");
  const path = await import("node:path");
  const files = new Set(await webFiles());
  const broken: string[] = [];
  for (const file of files) {
    if (!isPublic(file) || !/\.(html|mjs)$/.test(file)) continue;
    const source = await readFile(`web${file}`, "utf8");
    const refs = file.endsWith(".html")
      ? [...source.matchAll(/\b(?:href|src)="(\/[^"#?]+\.(?:css|mjs|js|svg|png|woff2|webmanifest))"/g)].map((m) => m[1]!)
      : [...source.matchAll(/\b(?:from|import)\s*\(?\s*['"](\.\.?\/[^'"]+)['"]/g)].map((m) => path.posix.join(path.posix.dirname(file), m[1]!));
    // A file that is not there yet is its page's business; one that is there and denied is this list's.
    for (const ref of refs) if (files.has(ref) && !isPublic(ref)) broken.push(`${file} loads ${ref}`);
  }
  assert.deepEqual(broken, []);
});

test("the test inbox page is served only with the dev tools on", async (t) => {
  const off = await serve(t);
  assert.equal((await fetch(`${off}/inbox`)).status, 404);
  const on = await serve(t, { devTools: true });
  assert.equal((await fetch(`${on}/inbox`)).status, 200);
  // Dev tools open the inbox and nothing else: the harness and the drafts stay shut.
  for (const page of ["/testnet", "/drafts/index.html", "/design"]) assert.equal((await fetch(`${on}${page}`)).status, 404, page);
});

test("caching: fonts for good, pages and scripts asked about every time, and an unchanged file answered 304", async (t) => {
  const url = await serve(t);
  for (const font of ["/fonts/atkinson-next.woff2", "/cds/fonts/geist.woff2"]) assert.match((await fetch(`${url}${font}`)).headers.get("cache-control") ?? "", /max-age=31536000, immutable/, font);
  for (const page of ["/", "/app.css", "/cds/cds.css", "/cds/cds.js", "/kit.mjs", "/pages/explorer.mjs"]) assert.equal((await fetch(`${url}${page}`)).headers.get("cache-control"), "no-cache", page);
  const first = await fetch(`${url}/kit.mjs`);
  const etag = first.headers.get("etag") ?? "";
  assert.match(etag, /^W\/"/);
  const again = await fetch(`${url}/kit.mjs`, { headers: { "if-none-match": etag } });
  assert.equal(again.status, 304);
  assert.equal((await again.text()).length, 0);
  const head = await fetch(`${url}/kit.mjs`, { method: "HEAD" });
  assert.equal(head.status, 200);
});

test("published pages load scripts only from this site: no inline scripts to break the CSP", async () => {
  const { readFile } = await import("node:fs/promises");
  const pages = (await webFiles()).filter((f) => f.endsWith(".html") && isPublic(f));
  assert.ok(pages.length >= 5);
  for (const page of pages) {
    const html = await readFile(`web${page}`, "utf8");
    const inline = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>/g)];
    assert.deepEqual(inline.map((m) => m[0]), [], `${page} has an inline script`);
  }
});

/**
 * The help page is drawn by web/pages/help.mjs: one answer per `id`, and the
 * anchors older pages still link to are kept in `also`. (It used to be a long
 * static page, and these two tests read its ids from web/help.html.)
 */
async function helpAnchors(): Promise<{ ids: Set<string>; source: string }> {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile("web/pages/help.mjs", "utf8");
  const ids = [...source.matchAll(/\bid: '([\w-]+)'/g)].map((m) => m[1]!);
  const also = [...source.matchAll(/\balso: \[([^\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/'([\w-]+)'/g)].map((x) => x[1]!));
  assert.equal(new Set(ids).size, ids.length, "every answer has its own id");
  return { ids: new Set([...ids, ...also]), source };
}

test("the help page's links to its own answers all land somewhere", async () => {
  const { ids, source } = await helpAnchors();
  assert.ok(ids.size >= 8);
  const targets = [...source.matchAll(/'\/help#([\w-]+)'/g)].map((m) => m[1]!);
  assert.ok(targets.length >= 4);
  assert.deepEqual(targets.filter((t) => !ids.has(t)), []);
});

test("every link into the help page from another page lands on an answer that exists", async () => {
  const { readFile, readdir } = await import("node:fs/promises");
  const { ids } = await helpAnchors();
  const missing: string[] = [];
  const files = [...(await readdir("web")).map((f) => `web/${f}`), ...(await readdir("web/pages")).map((f) => `web/pages/${f}`)];
  for (const file of files) {
    if (!/\.(html|mjs)$/.test(file) || file === "web/pages/help.mjs") continue;
    const text = await readFile(file, "utf8");
    // href="/help#stake" in pages; ['#change', …] handed to `/help${…}` in manage.mjs.
    const anchors = [...text.matchAll(/\/help#([\w-]+)/g)].map((m) => m[1]);
    if (text.includes("`/help${")) anchors.push(...[...text.matchAll(/\['#([\w-]+)'/g)].map((m) => m[1]));
    for (const anchor of anchors) if (!ids.has(anchor!)) missing.push(`${file} → #${anchor}`);
  }
  assert.deepEqual(missing, []);
});
