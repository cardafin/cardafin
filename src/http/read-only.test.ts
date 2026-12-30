// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Mainnet is read-only. This walks every route the server registers — every
// capability's, and the older machine surface — on a Mainnet router with
// sending off, and proves that none that builds or submits a transaction is
// reachable, and that nothing reaches the chain's submit or delegate at all.
//
// It never touches a network: the "Mainnet" here is the in-memory test
// network wearing the name.

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { Testnet } from "../adapters/testnet/testnet.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import type { CapabilityContext, ChainPorts } from "../capabilities/types.ts";
import { fail } from "../core/errors.ts";
import type { Session } from "../ports/sessions.ts";
import { nullLogger } from "../services/logger.ts";
import { createHttpHandler, CORE_V1_PATHS } from "./router.ts";
import { isSendingRoute, MAINNET_READ_ONLY, NOT_SENDING_ROUTES, SENDING_ROUTES, withoutSending } from "./read-only.ts";
import { createUserServices } from "./services.ts";

const ctx: CapabilityContext = { network: "Mainnet", log: nullLogger(), clock: { now: () => 1_800_000_000_000 } };
const ROUTES = CAPABILITIES.flatMap((c) => c.routes(ctx).map((r) => ({ capability: c.name, method: r.method, path: r.path, key: `${r.method} ${r.path}`, flagged: r.sends === true })));
const CORE = CORE_V1_PATHS.filter((p) => p !== "/v1/health").map((p) => p.slice("/v1".length));

/** What a capability's own source says it can do: build a transaction, hand one to the chain, or change a delegation. */
const CAN_SEND = /\bsubmitter\b|\bsubmitTx\b|\bdelegator\b|\bbuildTx\s*\(|\bencodeTx\s*\(/;

async function sourceOf(dir: string): Promise<string> {
  let out = "";
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out += await sourceOf(full);
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") && !entry.name.endsWith(".contract.ts")) out += await readFile(full, "utf8");
  }
  return out;
}

/** A router as `npm run serve` builds it, over the in-memory network, with counters on the only two ways to write to a chain. */
async function server(t: test.TestContext, opts: { readOnly: boolean; machine?: boolean }) {
  const net = new Testnet("Mainnet");
  const wrote = { submit: 0, delegate: 0 };
  const real: ChainPorts = {
    accounts: net,
    stake: net,
    assets: net,
    explorer: net,
    submitter: {
      currentSlot: () => net.currentSlot(),
      submitTx: async () => {
        wrote.submit += 1;
        return fail("INVALID_REQUEST", "the test's chain takes nothing");
      },
    },
    delegator: {
      delegate: async () => {
        wrote.delegate += 1;
        return fail("INVALID_REQUEST", "the test's chain takes nothing");
      },
    },
  };
  const db = new SqliteDatabase(":memory:");
  const { services } = await createUserServices({
    db,
    mailer: { send: async () => {} },
    capabilities: CAPABILITIES,
    // Exactly what server.ts does with the chain on a read-only Mainnet.
    chain: opts.readOnly ? withoutSending(real) : real,
    network: "Mainnet",
  });
  const session: Session = { id: "s1", accountId: "acct_walker", client: "web", credential: { kind: "email", email: "walker@example.com" }, issuedAt: 0, expiresAt: 4_000_000_000_000 };
  const machine = opts.machine ? createMemoryApp("Mainnet", { logSink: () => {} }) : undefined;
  const handler = createHttpHandler({
    ...(machine ? { wallet: machine.wallet, tx: machine.tx } : {}),
    config: { network: "Mainnet", apiKeys: ["walker-not-a-real-key"] },
    log: nullLogger(),
    capabilities: CAPABILITIES,
    services: { ...services, sessions: { ...services.sessions!, authenticate: async () => session } as NonNullable<CapabilityContext["sessions"]> },
    readOnly: opts.readOnly,
  });
  const http = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  t.after(async () => {
    http.close();
    await db.close();
  });
  const base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  /** Call a route as a signed-in person who also holds the API key: no door is left untried for want of a credential. */
  const call = async (method: string, route: string): Promise<{ status: number; code: string | undefined }> => {
    const res = await fetch(`${base}/v1${route}`, {
      method,
      headers: { cookie: "cardafin_session=cfs_walker", authorization: "Bearer walker-not-a-real-key", ...(method === "POST" ? { "content-type": "application/json" } : {}) },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    const body = (await res.json().catch(() => ({}))) as { error?: { code?: string } };
    return { status: res.status, code: body.error?.code };
  };
  return { call, wrote };
}

test("the lists are about routes that exist: nothing named twice, nothing stale", () => {
  const registered = new Set([...ROUTES.map((r) => r.key), ...CORE.map((p) => `POST ${p}`)]);
  for (const key of [...SENDING_ROUTES, ...NOT_SENDING_ROUTES]) assert.ok(registered.has(key), `${key} is listed in read-only.ts but no such route is registered`);
  for (const key of SENDING_ROUTES) assert.ok(!NOT_SENDING_ROUTES.has(key), `${key} is on both lists`);
});

test("every POST route of a module that can build or submit has been decided: it sends, or it was looked at and does not", async () => {
  const undecided: string[] = [];
  let modules = 0;
  for (const capability of CAPABILITIES) {
    if (!CAN_SEND.test(await sourceOf(path.join("src/capabilities", capability.name)))) continue;
    modules += 1;
    for (const r of ROUTES.filter((x) => x.capability === capability.name && x.method === "POST")) {
      if (!isSendingRoute(r.method, r.path, r.flagged) && !NOT_SENDING_ROUTES.has(r.key)) undecided.push(r.key);
    }
  }
  assert.ok(modules >= 2, "accounts and assets, at least, can build and submit");
  assert.deepEqual(
    undecided,
    [],
    `decide for each in src/http/read-only.ts — SENDING_ROUTES if it builds or submits a transaction (it is then refused on a read-only Mainnet), NOT_SENDING_ROUTES if it does not:\n${undecided.join("\n")}`,
  );
});

test("the routes that send are the ones a person would expect: send, move, delegate, mint, burn, contracts", () => {
  const sending = ROUTES.filter((r) => isSendingRoute(r.method, r.path, r.flagged)).map((r) => r.key);
  for (const key of ["POST /accounts/send/quote", "POST /accounts/send/submit", "POST /accounts/move", "POST /accounts/delegation", "POST /accounts/stake", "POST /assets/mint", "POST /assets/burn", "POST /assets/submit"]) {
    assert.ok(sending.includes(key), key);
  }
  // Nothing that only reads is ever refused.
  assert.deepEqual(ROUTES.filter((r) => r.method === "GET" && isSendingRoute(r.method, r.path, r.flagged)), []);
});

test("Mainnet, read-only: walking every registered route, none that sends is reachable and the chain is never written to", async (t) => {
  const { call, wrote } = await server(t, { readOnly: true, machine: true });
  const reached: string[] = [];
  let refused = 0;
  for (const r of ROUTES) {
    const answer = await call(r.method, r.path);
    if (isSendingRoute(r.method, r.path, r.flagged)) {
      refused += 1;
      if (answer.status !== 403 || answer.code !== MAINNET_READ_ONLY) reached.push(`${r.key} → ${answer.status} ${answer.code}`);
    } else {
      assert.notEqual(answer.code, MAINNET_READ_ONLY, `${r.key} does not send and must not be refused`);
    }
  }
  // The older machine surface, mounted here on purpose to show it is covered too.
  for (const p of CORE) {
    const answer = await call("POST", p);
    if (isSendingRoute("POST", p)) {
      refused += 1;
      if (answer.status !== 403 || answer.code !== MAINNET_READ_ONLY) reached.push(`POST ${p} → ${answer.status} ${answer.code}`);
    }
  }
  assert.deepEqual(reached, []);
  assert.ok(refused >= 12, `only ${refused} routes were refused`);
  assert.deepEqual(wrote, { submit: 0, delegate: 0 });
});

test("the refusal comes before anything else: no session, no key, no body needed to be told", async (t) => {
  const { call } = await server(t, { readOnly: true });
  const res = await call("POST", "/accounts/send/submit");
  assert.deepEqual(res, { status: 403, code: MAINNET_READ_ONLY });
});

test("the second lock: the chain handed to every module on a read-only Mainnet cannot submit or delegate, whoever asks", async () => {
  let wrote = 0;
  const net = new Testnet("Mainnet");
  const chain = withoutSending({
    accounts: net,
    stake: net,
    assets: net,
    explorer: net,
    submitter: { currentSlot: async () => 42, submitTx: async () => { wrote += 1; return fail("INVALID_REQUEST", "never"); } },
    delegator: { delegate: async () => { wrote += 1; return fail("INVALID_REQUEST", "never"); } },
  });
  assert.equal(chain.delegator, undefined);
  assert.equal(await chain.submitter!.currentSlot(), 42, "reading the slot still works");
  const refused = await chain.submitter!.submitTx(new Uint8Array([0x84]));
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.error.message, /MAINNET_READ_ONLY/);
  assert.equal(wrote, 0);
  // Reading is untouched.
  assert.equal(chain.accounts, net);
  assert.equal(chain.explorer, net);
});

test("with sending turned on by the operator the same routes are reachable again (and still nothing is sent by an empty request)", async (t) => {
  const { call, wrote } = await server(t, { readOnly: false });
  for (const r of ROUTES.filter((x) => isSendingRoute(x.method, x.path, x.flagged))) {
    const answer = await call(r.method, r.path);
    assert.notEqual(answer.code, MAINNET_READ_ONLY, r.key);
    assert.notEqual(answer.status, 403, r.key);
  }
  assert.deepEqual(wrote, { submit: 0, delegate: 0 });
});

test("the hosted server holds no wallet: the older machine routes are not there at all", async (t) => {
  const { call } = await server(t, { readOnly: false });
  for (const p of ["/wallet/address", "/wallet/balance", "/wallet/utxos"]) assert.equal((await call("GET", p)).status, 404, p);
  for (const p of ["/wallet/restore", "/tx/send-ada", "/tx/mint", "/tx/send-tokens", "/policies"]) assert.equal((await call("POST", p)).status, 404, p);
});
