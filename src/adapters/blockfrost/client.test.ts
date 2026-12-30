// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The HTTP client, against a fake `fetch` and a clock that moves only when
// the client sleeps: the key header, errors, retries, the cache, paging and
// — the part a free tier depends on — the rate limit.

import test from "node:test";
import assert from "node:assert/strict";

import { isCardafinError } from "../../core/errors.ts";
import { BlockfrostClient } from "./client.ts";
import { fakeBlockfrost } from "./fixtures.ts";

const BASE = "https://cardano-preprod.blockfrost.io/api/v0";
const KEY = "preprodObviouslyFakeProjectId0000";

/** A clock the client's sleeps advance. */
function time(start = 1_000_000) {
  let now = start;
  const sleeps: number[] = [];
  return {
    now: () => now,
    sleep: async (ms: number) => {
      sleeps.push(ms);
      now += ms;
    },
    sleeps,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function setup(opts: Partial<ConstructorParameters<typeof BlockfrostClient>[0]> = {}, routes?: Record<string, unknown>) {
  const api = fakeBlockfrost(BASE, routes);
  const clock = time();
  const events: { kind: string; path: string; status: number | null }[] = [];
  const client = new BlockfrostClient({ baseUrl: `${BASE}/`, projectId: KEY, fetch: api.fetch, now: clock.now, sleep: clock.sleep, onEvent: (e) => events.push(e), ...opts });
  return { api, clock, client, events };
}

test("the key goes in the project_id header, and nowhere else; a reader of your own needs none", async () => {
  const { api, client } = setup();
  await client.get("/blocks/latest");
  assert.equal(api.calls[0]!.headers["project_id"], KEY);
  assert.equal(api.calls[0]!.path, "/blocks/latest", "a trailing slash on the base URL does no harm");
  const local = fakeBlockfrost("http://localhost:3000");
  const bare = new BlockfrostClient({ baseUrl: "http://localhost:3000", fetch: local.fetch });
  await bare.get("/blocks/latest");
  assert.equal("project_id" in local.calls[0]!.headers, false);
});

test("a 404 is an answer: nothing there", async () => {
  const { client, events } = setup();
  assert.equal(await client.get("/addresses/addr_test1nobody/utxos"), undefined);
  assert.deepEqual(await client.all("/addresses/addr_test1nobody/utxos"), []);
  assert.deepEqual(events, []);
  assert.equal(client.health().ok, true);
});

test("any other refusal is a PROVIDER_ERROR that says what the API said, with a hint for a bad key — and never the key", async () => {
  const { api, client } = setup();
  api.failNext("/blocks/latest", 400, { status_code: 400, error: "Bad Request", message: "Backend did not understand your request." });
  await assert.rejects(client.get("/blocks/latest"), (e) => isCardafinError(e) && e.code === "PROVIDER_ERROR" && /answered 400 for \/blocks\/latest: Backend did not understand/.test(e.message));
  api.failNext("/blocks/latest", 403, { status_code: 403, error: "Forbidden", message: "Invalid project token." });
  await assert.rejects(client.get("/blocks/latest"), (e) => isCardafinError(e) && /Invalid project token.*check BLOCKFROST_PROJECT_ID/.test(e.message) && !e.message.includes(KEY) && !JSON.stringify(e.details).includes(KEY));
  // Demeter's 401 has no body at all.
  api.failNext("/blocks/latest", 401, undefined);
  await assert.rejects(client.get("/blocks/latest"), (e) => isCardafinError(e) && /answered 401/.test(e.message));
  api.failNext("/blocks/latest", 402, { status_code: 402, error: "Project Over Limit", message: "Usage is over limit." });
  await assert.rejects(client.get("/blocks/latest"), /daily allowance/);
  const health = client.health();
  assert.equal(health.ok, false);
  assert.equal(health.lastError?.status, 402);
  assert.equal(health.consecutiveFailures, 4);
  // …and it recovers.
  await client.get("/blocks/latest");
  assert.equal(client.health().ok, true);
  assert.equal(client.health().consecutiveFailures, 0);
});

test("429 and 5xx are tried again, further apart each time; Retry-After is honoured", async () => {
  const { api, client, clock, events } = setup();
  api.failNext("/epochs/latest", 429, { status_code: 429, error: "Project Over Limit", message: "Rate limited" });
  api.failNext("/epochs/latest", 500, { status_code: 500, error: "Internal Server Error", message: "oops" });
  api.failNext("/epochs/latest", 503, undefined);
  const epoch = await client.get<{ epoch: number }>("/epochs/latest");
  assert.equal(epoch?.epoch, 7);
  assert.equal(api.count("/epochs/latest"), 4);
  assert.deepEqual(events.map((e) => [e.kind, e.status]), [["retry", 429], ["retry", 500], ["retry", 503]]);
  // 500 ms, 1 s, 2 s — plus the limiter's own waits after the 429 emptied the bucket.
  for (const wait of [500, 1000, 2000]) assert.ok(clock.sleeps.includes(wait), `waited ${wait} ms`);

  api.failNext("/network", 429, undefined, { "retry-after": "7" });
  await client.get("/network");
  assert.ok(clock.sleeps.includes(7000), "waited the 7 seconds it was told");
});

test("a dropped connection is tried again; after the last try it is a PROVIDER_ERROR", async () => {
  let attempts = 0;
  const clock = time();
  const client = new BlockfrostClient({
    baseUrl: BASE,
    retries: 2,
    now: clock.now,
    sleep: clock.sleep,
    fetch: (async () => {
      attempts += 1;
      throw new TypeError("fetch failed");
    }) as typeof fetch,
  });
  await assert.rejects(client.get("/blocks/latest"), (e) => isCardafinError(e) && e.code === "PROVIDER_ERROR" && /answered nothing for \/blocks\/latest: fetch failed/.test(e.message));
  assert.equal(attempts, 3);
  assert.equal(client.health().retries, 2);
});

test("the cache: one request serves everyone for as long as the caller said; many askers at once share one request", async () => {
  const { api, client, clock } = setup();
  await client.get("/blocks/latest", { ttl: 5000 });
  await client.get("/blocks/latest", { ttl: 5000 });
  assert.equal(api.count("/blocks/latest"), 1);
  clock.advance(5001);
  await client.get("/blocks/latest", { ttl: 5000 });
  assert.equal(api.count("/blocks/latest"), 2);
  // No ttl: never cached.
  await client.get("/network");
  await client.get("/network");
  assert.equal(api.count("/network"), 2);
  // Ten askers, one request.
  await Promise.all(Array.from({ length: 10 }, () => client.get("/epochs/latest", { ttl: 1000 })));
  assert.equal(api.count("/epochs/latest"), 1);
  // A different query is a different question.
  await client.get("/assets", { ttl: 1000, query: { count: 1 } });
  await client.get("/assets", { ttl: 1000, query: { count: 2 } });
  assert.equal(api.count("/assets"), 2);
  assert.equal(client.health().cacheHits, 1);
  // Forgetting: what a submit does to balances.
  client.forget("/blocks/");
  await client.get("/blocks/latest", { ttl: 5000 });
  assert.equal(api.count("/blocks/latest"), 3);
});

test("a miss is remembered only briefly: an address that is not there yet may be there in a moment", async () => {
  const { api, client, clock } = setup();
  await client.get("/addresses/addr_test1new/total", { ttl: 3_600_000 });
  clock.advance(9_000);
  await client.get("/addresses/addr_test1new/total", { ttl: 3_600_000 });
  assert.equal(api.count("/addresses/addr_test1new/total"), 1);
  clock.advance(2_000);
  await client.get("/addresses/addr_test1new/total", { ttl: 3_600_000 });
  assert.equal(api.count("/addresses/addr_test1new/total"), 2);
});

test("paging: every row of a long list, 100 at a time, and a bound for lists that could be the whole chain", async () => {
  const rows = Array.from({ length: 250 }, (_, i) => ({ address: `addr_test1row${i}` }));
  const { api, client } = setup({}, { "/accounts/stake_test1big/addresses": rows });
  const all = await client.all<{ address: string }>("/accounts/stake_test1big/addresses");
  assert.equal(all.length, 250);
  assert.equal(all[249]!.address, "addr_test1row249");
  assert.deepEqual(api.calls.map((c) => [c.query["page"], c.query["count"]]), [["1", "100"], ["2", "100"], ["3", "100"]]);
  assert.equal(all.truncated, undefined);
  const some = await client.all<{ address: string }>("/accounts/stake_test1big/addresses", { maxPages: 2 });
  assert.equal(some.length, 200);
  assert.equal(some.truncated, true);
  const newest = await client.all<{ address: string }>("/accounts/stake_test1big/addresses", { order: "desc", maxPages: 1 });
  assert.equal(newest[0]!.address, "addr_test1row249");
});

test("the rate limit: never faster than told, never more at once than told — however many are asked for together", async () => {
  let inFlight = 0;
  let most = 0;
  const stamps: number[] = [];
  const clock = time();
  const client = new BlockfrostClient({
    baseUrl: BASE,
    requestsPerSecond: 5,
    burst: 5,
    concurrency: 3,
    now: clock.now,
    sleep: clock.sleep,
    fetch: (async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      stamps.push(clock.now());
      await Promise.resolve();
      inFlight -= 1;
      return new Response("{}", { status: 200 });
    }) as typeof fetch,
  });
  const started = clock.now();
  await Promise.all(Array.from({ length: 40 }, (_, i) => client.get(`/txs/${i}`)));
  assert.equal(stamps.length, 40);
  assert.ok(most <= 3, `${most} requests were in flight at once`);
  // 40 requests at 5 a second with 5 to start with: at least 7 seconds.
  assert.ok(clock.now() - started >= 6_800, `40 requests took ${clock.now() - started} ms`);
  // In any one-second window, no more than the burst plus the second's allowance.
  for (const t of stamps) {
    const inWindow = stamps.filter((s) => s >= t && s < t + 1000).length;
    assert.ok(inWindow <= 10, `${inWindow} requests within a second`);
  }
  // After a quiet spell the burst is back, and no more than the burst.
  clock.advance(60_000);
  stamps.length = 0;
  const quiet = clock.now();
  await Promise.all(Array.from({ length: 5 }, (_, i) => client.get(`/blocks/${i}`)));
  assert.equal(clock.now(), quiet, "five go at once");
  await client.get("/blocks/again");
  assert.ok(clock.now() > quiet, "the sixth waits");
});

test("a 429 slows everything down, not just the request that got it", async () => {
  const { api, client, clock } = setup({ requestsPerSecond: 10, burst: 10 });
  api.failNext("/network", 429, undefined);
  const before = clock.now();
  await Promise.all([client.get("/network"), client.get("/blocks/latest"), client.get("/epochs/latest")]);
  assert.ok(clock.now() - before >= 500);
  assert.equal(api.count("/network"), 2);
});

test("posting bytes: the content type, the bytes, the answer — and a refusal is not retried", async () => {
  const { api, client } = setup();
  const ok = await client.postBytes("/tx/submit", new Uint8Array([0x84, 1, 2, 3]), "application/cbor");
  assert.deepEqual(ok, { status: 200, ok: true, body: "6".repeat(64) });
  const call = api.calls.at(-1)!;
  assert.equal(call.method, "POST");
  assert.equal(call.headers["content-type"], "application/cbor");
  assert.equal(call.headers["project_id"], KEY);
  assert.deepEqual([...call.body!], [0x84, 1, 2, 3]);
  const refused = await client.postBytes("/tx/submit", new Uint8Array([0x00]), "application/cbor");
  assert.equal(refused.status, 400);
  assert.equal(refused.ok, false);
  assert.match((refused.body as { message: string }).message, /transaction read error/);
  assert.equal(api.count("/tx/submit"), 2);
});
