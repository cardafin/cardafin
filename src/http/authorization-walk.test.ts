// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One profile reaching for what belongs to another: wallets, payment quotes,
// transactions waiting to be signed, mints and contracts. The companion of
// "one profile cannot read, change or remove what belongs to another" in
// security.test.ts (sessions, address book, notifications, websites), which
// runs on a server with no coins to spend; this one is wired the way the dev
// console is (every module, the in-memory test network, the stand-in for
// contracts), so Alice really has a wallet with money in it, a payment
// waiting, a mint waiting and a contract open — and Mallory, signed in to a
// profile of her own, names each of them over HTTP.
//
// docs/SECURITY-REVIEW.md, "Who may call what".

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import assert from "node:assert/strict";

import { createMemoryApp } from "../adapters/memory/app.ts";
import { TestInbox } from "../adapters/memory/inbox.ts";
import { SqliteDatabase } from "../adapters/sqlite/database.ts";
import { DRIP, POOLS, seededTestnet } from "../adapters/testnet/scenario.ts";
import { createTestSigner } from "../capabilities/identity/testkit.ts";
import { CAPABILITIES } from "../capabilities/registry.ts";
import { encodeBaseAddress } from "../core/address.ts";
import { bytesToHex } from "../core/assets.ts";
import { createHttpHandler } from "./router.ts";
import { createUserServices } from "./services.ts";

const DOMAIN = "localhost:8787";
const ADA = 1_000_000n;
const DAY = 24 * 60 * 60 * 1000;
type Answer = { status: number; body: any; text: string };
type As = { cookie: string };

async function world(t: test.TestContext) {
  const inbox = new TestInbox();
  const app = createMemoryApp("Preview", { logSink: () => {} });
  const net = seededTestnet();
  const db = new SqliteDatabase(":memory:");
  const { services } = await createUserServices({ db, mailer: inbox, capabilities: CAPABILITIES, chain: { accounts: net, stake: net, assets: net, delegator: net, submitter: net, explorer: net }, network: "Preview" });
  const api = createHttpHandler({
    wallet: app.wallet,
    tx: app.tx,
    config: { network: "Preview", apiKeys: ["obviously_fake_key_7"] },
    log: app.log,
    capabilities: CAPABILITIES,
    services: { ...services, signInDomain: DOMAIN },
    secureCookies: false,
  });
  const server = createServer((req, res) => void api(req, res));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => server.close());

  const call = async (method: string, path: string, body: unknown, as?: As): Promise<Answer> => {
    const res = await fetch(`http://${host}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(as ?? {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = undefined;
    }
    return { status: res.status, body: parsed, text };
  };
  const get = (path: string, as?: As) => call("GET", path, undefined, as);
  const post = (path: string, body: unknown, as?: As) => call("POST", path, body, as);

  /** A profile with a username and a wallet of its own, with money in it. */
  const person = async (name: string, assets: Record<string, bigint>) => {
    const email = `${name}@example.com`;
    assert.equal((await post("/v1/sessions/email/start", { email })).status, 200);
    const res = await fetch(`http://${host}/v1/sessions/email/verify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, code: inbox.latestCode(email) }) });
    assert.equal(res.status, 200);
    const as: As = { cookie: (res.headers.get("set-cookie") ?? "").split(";")[0]! };
    assert.equal((await post("/v1/profiles/username", { username: name }, as)).status, 200);
    const signer = createTestSigner();
    const challenge = await post("/v1/identity/challenge", { domain: DOMAIN, purpose: "link" });
    const linked = await post("/v1/sessions/link/wallet", { nonce: challenge.body.nonce, domain: DOMAIN, signature: signer.signData(new TextEncoder().encode(challenge.body.message), 0), label: "Test wallet" }, as);
    assert.equal(linked.status, 200, linked.text);
    const stake = linked.body.account.wallets[0].rewardAddress as string;
    const hex = bytesToHex(signer.keyHash);
    const address = encodeBaseAddress(0, hex, hex);
    assert.ok(address.ok);
    net.fund(address.value, assets);
    return { name, email, as, stake, address: address.value };
  };

  return { net, db, get, post, person };
}

/** Refused, and not by accident: a 4xx with the module's own reason, never a 2xx and never a 5xx. */
function refused(what: string, res: Answer, statuses: readonly number[] = [400, 403, 404, 409]): void {
  assert.ok(statuses.includes(res.status), `mallory could ${what}: ${res.status} ${res.text.slice(0, 300)}`);
}

test("one profile cannot read or act on another's wallet, payment quote, waiting transaction, mint or contract", async (t) => {
  const w = await world(t);
  const alice = await w.person("alice", { lovelace: 900n * ADA, [DRIP.unit]: 50_000_000n });
  const mallory = await w.person("mallory", { lovelace: 300n * ADA });
  const everything = async (): Promise<string> =>
    JSON.stringify([
      (await w.get("/v1/accounts/wallets", alice.as)).body,
      (await w.get("/v1/accounts/activity", alice.as)).body,
      (await w.get("/v1/assets/mine", alice.as)).body,
      (await w.get(`/v1/contracts/mine?wallets=${alice.stake}`, alice.as)).body,
      (await w.get("/v1/accounts/receiving", alice.as)).body.settings,
    ]);

  // --- what Alice has ---
  const wallets = (await w.get("/v1/accounts/wallets", alice.as)).body.wallets as { id: string; name: string }[];
  assert.equal(wallets.length, 1);
  const walletId = wallets[0]!.id;
  const quote = await w.post("/v1/accounts/send/quote", { to: { address: mallory.address }, amounts: { lovelace: "5000000" }, payFrom: alice.stake, note: "private note" }, alice.as);
  assert.equal(quote.status, 200, quote.text);
  const mint = await w.post("/v1/assets/mint", { payFrom: alice.stake, kind: "token", name: "AliceCoin", quantity: "1000", policy: { open: true } }, alice.as);
  assert.equal(mint.status, 200, mint.text);
  const opened = await w.post("/v1/contracts/open", { kind: "sell", wallet: alice.stake, terms: { thing: { unit: DRIP.unit, quantity: "1000000" }, price: { unit: "lovelace", quantity: (20n * ADA).toString() }, lasts: 7 * DAY } }, alice.as);
  assert.equal(opened.status, 200, opened.text);
  const contract = opened.body.contract as { id: string; actions: { name: string }[] };
  const before = await everything();

  // --- her wallets: not listed to Mallory, not readable by id or by stake address, not changeable ---
  const hers = (await w.get("/v1/accounts/wallets", mallory.as)).body;
  assert.equal(JSON.stringify(hers).includes(alice.stake), false);
  assert.equal(JSON.stringify(hers).includes(walletId), false);
  refused("read her wallet by its id", await w.get(`/v1/accounts/wallet?id=${walletId}`, mallory.as));
  refused("list her coins", await w.get(`/v1/accounts/coins?rewardAddress=${alice.stake}`, mallory.as));
  refused("see her balance history", await w.get(`/v1/accounts/balance-history?wallet=${walletId}`, mallory.as));
  refused("rename her wallet", await w.post("/v1/accounts/wallet/rename", { id: walletId, name: "Mallory's" }, mallory.as));
  refused("change her wallet's kind", await w.post("/v1/accounts/wallet/kind", { id: walletId, kind: "hardware" }, mallory.as));
  refused("change her wallet's mode", await w.post("/v1/accounts/wallet/mode", { id: walletId, advanced: true }, mallory.as));
  refused("change what her account tracks", await w.post("/v1/accounts/settings", { rewardAddress: alice.stake, track: { external: 40, internal: 20, enterprise: 20, enterpriseInternal: 20 } }, mallory.as));
  refused("put her account on Mallory's profile without a signature from it", await w.post("/v1/accounts/stake-accounts", { rewardAddress: alice.stake }, mallory.as));
  refused("remove her account", await w.post("/v1/accounts/stake-accounts/remove", { rewardAddress: alice.stake }, mallory.as));
  refused("forget her account's key", await w.post("/v1/accounts/stake-accounts/forget-key", { rewardAddress: alice.stake }, mallory.as));
  refused("activate her account", await w.post("/v1/accounts/stake-accounts/activate", { rewardAddress: alice.stake }, mallory.as));
  // Where Alice is paid, and from which account she pays, are hers to set.
  refused("receive into her account", await w.post("/v1/accounts/receiving", { receiveRewardAddress: alice.stake }, mallory.as));
  refused("pay from her account by default", await w.post("/v1/accounts/receiving", { payFromRewardAddress: alice.stake }, mallory.as));
  refused("make her account an inbox of Mallory's", await w.post("/v1/accounts/receiving", { inboxRewardAddress: alice.stake }, mallory.as));
  refused("take an address of hers to hand out", await w.post("/v1/accounts/receiving/address", { rewardAddress: alice.stake }, mallory.as));

  // --- her money: nothing is built out of her account for anyone else ---
  refused("quote a payment out of her account", await w.post("/v1/accounts/send/quote", { to: { address: mallory.address }, amounts: { lovelace: "5000000" }, payFrom: alice.stake }, mallory.as));
  refused("quote out of both accounts at once", await w.post("/v1/accounts/send/quote", { to: { address: mallory.address }, amounts: { lovelace: "5000000" }, payFrom: [mallory.stake, alice.stake] }, mallory.as));
  refused("move her money", await w.post("/v1/accounts/move", { fromAccount: alice.stake, toAccount: mallory.stake }, mallory.as));
  refused("move into her account as if it were Mallory's", await w.post("/v1/accounts/send/quote", { to: { account: alice.stake }, amounts: { lovelace: "5000000" }, payFrom: mallory.stake }, mallory.as));
  refused("build a staking transaction for her account", await w.post("/v1/accounts/stake", { rewardAddress: alice.stake, action: "stop" }, mallory.as));
  refused("mint out of her account", await w.post("/v1/assets/mint", { payFrom: alice.stake, kind: "token", name: "Stolen", quantity: "1", policy: { open: true } }, mallory.as));
  refused("burn her tokens", await w.post("/v1/assets/burn", { unit: DRIP.unit, quantity: "1", payFrom: alice.stake }, mallory.as));

  // --- her payment, waiting for her signature: Mallory can neither send it, stop it, nor see it ---
  const noSuch = await w.post("/v1/accounts/send/submit", { id: quote.body.id, witnessSetHex: "a0" }, mallory.as);
  refused("submit her payment", noSuch);
  assert.match(noSuch.body.error.message, /no such payment/, "her payment's id is nobody's to anyone else — the same words as an id that never was");
  assert.equal((await w.post("/v1/accounts/send/submit", { id: "pay_made_up_0", witnessSetHex: "a0" }, mallory.as)).text, noSuch.text);
  refused("cancel her payment", await w.post("/v1/accounts/send/cancel", { id: quote.body.id }, mallory.as));
  refused("read her payment's receipt", await w.get(`/v1/accounts/history/item?id=${quote.body.id}`, mallory.as));
  const activity = JSON.stringify((await w.get("/v1/accounts/activity", mallory.as)).body) + JSON.stringify((await w.get("/v1/accounts/history", mallory.as)).body) + JSON.stringify((await w.get("/v1/accounts/notifications", mallory.as)).body);
  assert.equal(activity.includes(quote.body.id) || activity.includes("private note"), false, "an unsigned payment to Mallory's address is not Mallory's to see, and its note never");

  // --- her mint, waiting: the same ---
  refused("submit her mint", await w.post("/v1/assets/submit", { id: mint.body.id, witnessSetHex: "a0" }, mallory.as));
  refused("cancel her mint", await w.post("/v1/assets/cancel", { id: mint.body.id }, mallory.as));
  const tokens = JSON.stringify((await w.get("/v1/assets/mine", mallory.as)).body);
  assert.equal(tokens.includes("AliceCoin") || tokens.includes(mint.body.id), false);
  const unit = (mint.body.unit ?? mint.body.summary?.unit ?? mint.body.units?.[0]) as string | undefined;
  if (unit) {
    refused("describe her token", await w.post("/v1/assets/details", { unit, description: "Mallory was here" }, mallory.as));
  }

  // --- her contract: anyone with the link may read it (that is what a contract is); only its parties act, each with their own wallet ---
  const seen = await w.get(`/v1/contracts/one?id=${contract.id}&wallets=${alice.stake}`, mallory.as);
  assert.equal(seen.status, 200);
  const offered = (c: { actions: { name: string; wallets: string[] }[] }) => c.actions.filter((a) => a.wallets.length > 0).map((a) => a.name);
  assert.deepEqual(offered(seen.body.contract), [], "naming Alice's wallet does not make Mallory her: nothing is offered");
  refused("take Alice's thing back as Alice", await w.post("/v1/contracts/act", { id: contract.id, wallet: alice.stake, action: "take-back" }, mallory.as));
  refused("take Alice's thing back with her own wallet", await w.post("/v1/contracts/act", { id: contract.id, wallet: mallory.stake, action: "take-back" }, mallory.as));
  refused("buy with Alice's money", await w.post("/v1/contracts/act", { id: contract.id, wallet: alice.stake, action: "buy" }, mallory.as));
  refused("open a contract with Alice's wallet", await w.post("/v1/contracts/open", { kind: "sell", wallet: alice.stake, terms: { thing: { unit: DRIP.unit, quantity: "1" }, price: { unit: "lovelace", quantity: (20n * ADA).toString() }, lasts: 7 * DAY } }, mallory.as));
  refused("submit a transaction of Alice's contract", await w.post("/v1/contracts/submit", { id: contract.id, witnessSetHex: "a0" }, mallory.as), [400, 403, 404, 409, 501]);
  refused("see what Alice's wallet holds in contracts", await w.get(`/v1/contracts/holds?wallet=${alice.stake}`, mallory.as));
  const mine = (await w.get(`/v1/contracts/mine?wallets=${alice.stake}`, mallory.as)).body;
  assert.equal(JSON.stringify(mine).includes(contract.id), false, "Alice's contracts are not listed as Mallory's, whatever wallets Mallory names");

  // --- and after all of it, everything of Alice's is exactly as it was ---
  assert.equal(await everything(), before);
  // The refusals above were about whose it is, not about how it was asked: the same requests from Alice are answered.
  for (const [what, res] of [
    ["read her wallet", await w.get(`/v1/accounts/wallet?id=${walletId}`, alice.as)],
    ["list her coins", await w.get(`/v1/accounts/coins?rewardAddress=${alice.stake}`, alice.as)],
    ["see her balance history", await w.get(`/v1/accounts/balance-history?wallet=${walletId}`, alice.as)],
    ["read her payment's receipt", await w.get(`/v1/accounts/history/item?id=${quote.body.id}`, alice.as)],
    ["see what her wallet holds in contracts", await w.get(`/v1/contracts/holds?wallet=${alice.stake}`, alice.as)],
    ["rename her wallet", await w.post("/v1/accounts/wallet/rename", { id: walletId, name: "Everyday" }, alice.as)],
    ["change her wallet's kind", await w.post("/v1/accounts/wallet/kind", { id: walletId, kind: "hardware" }, alice.as)],
    ["change her wallet's mode", await w.post("/v1/accounts/wallet/mode", { id: walletId, advanced: true }, alice.as)],
    ["change what her account tracks", await w.post("/v1/accounts/settings", { rewardAddress: alice.stake, track: { external: 40, internal: 20, enterprise: 20, enterpriseInternal: 20 } }, alice.as)],
    ["receive into her account", await w.post("/v1/accounts/receiving", { receiveRewardAddress: alice.stake }, alice.as)],
    ["pay from her account by default", await w.post("/v1/accounts/receiving", { payFromRewardAddress: alice.stake }, alice.as)],
    ["build a staking transaction for her account", await w.post("/v1/accounts/stake", { rewardAddress: alice.stake, action: "delegate", poolId: POOLS[0]!.poolId }, alice.as)],
    ["burn her tokens… of a policy that is not hers (refused for that, not for the account)", await w.post("/v1/assets/burn", { unit: DRIP.unit, quantity: "1", payFrom: alice.stake }, alice.as)],
  ] as const) {
    if (what.startsWith("burn")) assert.notEqual(res.status, 401, what);
    else assert.equal(res.status, 200, `alice could not ${what}: ${res.status} ${res.text.slice(0, 300)}`);
  }
  // …and still hers to use: she cancels her payment and her mint, and takes her thing back.
  assert.equal((await w.post("/v1/accounts/send/cancel", { id: quote.body.id }, alice.as)).status, 200);
  assert.equal((await w.post("/v1/assets/cancel", { id: mint.body.id }, alice.as)).status, 200);
  assert.equal((await w.post("/v1/contracts/act", { id: contract.id, wallet: alice.stake, action: "take-back" }, alice.as)).status, 200);
});
