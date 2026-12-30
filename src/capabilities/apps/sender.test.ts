// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createWebhookSender, isPrivateAddress } from "./sender.ts";

test("addresses a server on the internet must never be made to call", () => {
  for (const a of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "::", "fe80::1", "fc00::1", "fd12:3456::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "not-an-address"]) {
    assert.equal(isPrivateAddress(a), true, a);
  }
  for (const a of ["93.184.216.34", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "::ffff:8.8.8.8"]) assert.equal(isPrivateAddress(a), false, a);
});

test("a callback is one POST with the body and headers given; a private address is refused unless allowed", async (t) => {
  const seen: { method?: string; url?: string; body: string; signature?: string }[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += String(c)));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, body, signature: String(req.headers["cardafin-signature"]) });
      if (req.url === "/moved") res.writeHead(302, { location: "/elsewhere" }).end();
      else res.writeHead(204).end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const port = (server.address() as AddressInfo).port;
  const request = (path: string, host = "127.0.0.1") => ({ url: `http://${host}:${port}${path}`, headers: { "content-type": "application/json", "cardafin-signature": "t=1,v1=ab" }, body: '{"type":"ping"}', timeoutMs: 2000 });

  const dev = createWebhookSender({ allowPrivate: true });
  assert.deepEqual(await dev(request("/hook")), { status: 204 });
  assert.deepEqual(seen[0], { method: "POST", url: "/hook", body: '{"type":"ping"}', signature: "t=1,v1=ab" });
  assert.deepEqual(await dev(request("/moved")), { status: 302 }, "a redirect is reported, not followed");
  assert.equal(seen.length, 2);
  assert.deepEqual(await dev(request("/hook", "localhost")), { status: 204 });

  const real = createWebhookSender({ allowPrivate: false });
  const https = (path: string, host = "127.0.0.1") => ({ ...request(path, host), url: `https://${host}:${port}${path}` });
  await assert.rejects(real(https("/hook")), /private address/);
  await assert.rejects(real(https("/hook", "localhost")), /private address/, "a name that points at this machine is refused too");
  await assert.rejects(real(https("/hook", "[::1]")), /private address/);
  await assert.rejects(real(https("/hook", "[::ffff:127.0.0.1]")), /private address/, "an IPv4 address dressed as IPv6");
  // Plain http is refused outright where callbacks are real, whatever the address.
  await assert.rejects(real(request("/hook")), /callbacks go over https/);
  await assert.rejects(real({ ...request("/hook"), url: "http://example.com/hook" }), /callbacks go over https/);
  await assert.rejects(real({ ...request("/hook"), url: `https://user:pw@127.0.0.1:${port}/hook` }), /no name or password/);
  await assert.rejects(dev({ ...request("/hook"), url: "ftp://127.0.0.1/hook" }), /callbacks go over https/);
  assert.equal(seen.length, 3, "nothing reached the server");
});

test("IPv4 addresses hidden inside IPv6 ones are seen for what they are", () => {
  for (const a of ["::ffff:7f00:1", "::ffff:a00:1", "::ffff:c0a8:101", "::ffff:a9fe:a9fe", "::ffff:127.0.0.1", "2002:7f00:1::", "2002:c0a8:101::1", "2001:0:4136:e378:8000:63bf:3fff:fdd2", "64:ff9b::7f00:1", "fec0::1"]) {
    assert.equal(isPrivateAddress(a), true, a);
  }
  for (const a of ["::ffff:808:808", "2606:4700:4700::1111", "2a00:1450:4001:81b::200e"]) assert.equal(isPrivateAddress(a), false, a);
  for (const a of ["", "example.com", "127.1", "999.1.1.1"]) assert.equal(isPrivateAddress(a), true, `"${a}" is not an address at all`);
});

test("the answer's body is never read: an endless answer is still just its status", async (t) => {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/octet-stream" });
    // A megabyte every few milliseconds, for ever.
    const timer = setInterval(() => res.write(Buffer.alloc(1024 * 1024)), 5);
    res.on("close", () => clearInterval(timer));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = createWebhookSender({ allowPrivate: true });
  const started = Date.now();
  assert.deepEqual(await send({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: {}, body: "{}", timeoutMs: 2000 }), { status: 200 });
  assert.ok(Date.now() - started < 1500, "answered as soon as the status was known");
  // And the connection was let go: the server sees it close.
  await new Promise<void>((resolve) => setTimeout(resolve, 100));
  assert.equal(await new Promise<number>((resolve) => server.getConnections((_e, n) => resolve(n))), 0);
});

test("a server that does not answer in time is given up on", async (t) => {
  const server = createServer(() => { /* never answers */ });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const send = createWebhookSender({ allowPrivate: true });
  await assert.rejects(send({ url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, headers: {}, body: "{}", timeoutMs: 150 }), /no answer in time/);
});
