// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The routes, with made-up wallets: reading, trying, and using a contract on
// the stand-in; and what a real network is told instead.

import test from "node:test";
import assert from "node:assert/strict";
import { encodeBaseAddress, encodeRewardAddress } from "../../core/address.ts";
import { CardafinError } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import { fail } from "../../core/errors.ts";
import { ok } from "../../core/result.ts";
import type { AccountFunds } from "../../ports/funds.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { contractsRoutes } from "./capability.ts";
import { DAY, MINUTE } from "./kind.ts";

const DEED = `${"d1".repeat(28)}44454544`;
const ADA = 1_000_000n;

const unwrap = <T>(r: { ok: true; value: T } | { ok: false; error: unknown }): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

/** A made-up person: one wallet, one key, some coins. */
function person(n: number, assets: Record<string, bigint>) {
  const key = (0x10 + n).toString(16).repeat(28);
  const stake = (0x80 + n).toString(16).repeat(28);
  return { owner: `account-${n}`, key, stake, wallet: unwrap(encodeRewardAddress(0, stake)), address: unwrap(encodeBaseAddress(0, key, stake)), assets };
}

function world(opts: { network?: Network; standIn?: boolean; lenders?: bigint } = {}) {
  const alice = person(1, { lovelace: 50n * ADA, [DEED]: 1n });
  const bob = person(2, { lovelace: 500n * ADA });
  const carol = person(3, { lovelace: 400n * ADA });
  const people = [alice, bob, carol];
  let now = Date.UTC(2026, 11, 23, 9, 0, 0);
  const funds: AccountFunds = {
    async fundsOf(ownerId, rewardAddress) {
      const p = people.find((x) => x.owner === ownerId && x.wallet === rewardAddress);
      if (!p) return fail("INVALID_REQUEST", "not one of your wallets");
      return ok({ utxos: [{ txHash: "00".repeat(32), outputIndex: 0, address: p.address, assets: p.assets }], changeAddress: p.address, receiveAddress: p.address, signingKeyHash: p.key });
    },
    // Another account of the same wallet, with plain ADA, for everybody (when the test asks for it).
    async lendersOf() {
      return opts.lenders ? [{ rewardAddress: "stake_test1other", utxos: [{ txHash: "11".repeat(32), outputIndex: 0, address: alice.address, assets: { lovelace: opts.lenders } }], changeAddress: alice.address }] : [];
    },
  };
  const ctx = {
    network: opts.network ?? "Preview",
    clock: { now: () => now },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    funds,
    // Alice and Bob have usernames; Carol has none, and is called by a short address.
    people: { get: async (id: string) => (id === alice.owner ? { accountId: id, username: "ana", displayName: null } : id === bob.owner ? { accountId: id, username: "ben", displayName: null } : undefined) },
    chain: { accounts: {}, stake: {}, assets: { describe: async () => new Map([[DEED, { name: "Deed", ticker: "DEED", decimals: 0 }]]) }, ...(opts.standIn === false ? {} : { delegator: {} }) },
  } as unknown as CapabilityContext;
  const routes = contractsRoutes(ctx);
  const call = async (method: "GET" | "POST", path: string, as: { owner: string } | null, body: unknown = {}, query = ""): Promise<any> => {
    const route = routes.find((r: CapabilityRoute) => r.method === method && r.path === path)!;
    assert.ok(route, `${method} ${path}`);
    if (route.access === "session") assert.ok(as, `${path} needs a session`);
    const result = await route.handler({ body, query: new URLSearchParams(query), client: { ip: "::1", userAgent: "test" }, ...(as ? { session: { id: "s", accountId: as.owner, client: "web" as const, credential: { kind: "email" as const, email: "x@example.com" }, issuedAt: 0, expiresAt: 0 } } : {}) });
    return result.body;
  };
  return { alice, bob, carol, call, later: (ms: number) => { now += ms; } };
}

const refusal = async (p: Promise<unknown>): Promise<CardafinError> => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof CardafinError, String(e));
    return e;
  }
  return assert.fail("it was not refused");
};

const sellTerms = (more: Record<string, unknown> = {}) => ({ thing: { unit: DEED, quantity: "1" }, price: { unit: "lovelace", quantity: (240n * ADA).toString() }, lasts: 7 * DAY, ...more });

test("the list: six kinds, and whether one can be made here", async () => {
  const { call } = world();
  const list = await call("GET", "/contracts/kinds", null);
  assert.deepEqual(list.kinds.map((k: { id: string }) => k.id), ["sell", "parts", "overtime", "borrow", "switch", "auction"]);
  assert.deepEqual(list.kinds[0], { id: "sell", title: "Sell for a price", summary: "Sell a token. It and the money change hands at the same moment, so nobody has to go first.", tags: ["Escrow", "Swap", "Trade"], picture: "swap", button: "Sell something" });
  assert.equal(list.use.standIn, true);
  assert.match(list.use.note, /stand-in/);
});

test("one kind: its words, its endings played, its code and where the script lies", async () => {
  const { call } = world();
  const sell = await call("GET", "/contracts/kind", null, {}, "c=sell");
  assert.equal(sell.who.rows.length, 3);
  assert.deepEqual(sell.endings.map((e: { label: string }) => e.label), ["It is sold", "The seller takes it back", "Nobody buys it"]);
  assert.equal(sell.endings[1].steps[0].payer, "seller");
  assert.match(sell.endings[1].steps[0].fee, /^1[0-9]{5}$/);
  assert.equal(sell.endings[2].steps[1].payer, "anybody");
  assert.equal(JSON.stringify(sell).includes('"asked"'), false);
  assert.deepEqual({ aiken: sell.code.aiken, plutus: sell.code.plutus, hash: sell.code.hash, address: sell.code.address, size: sell.code.size }, {
    aiken: "1.1.24",
    plutus: "V3",
    hash: "3463b3bf6a9052125d954938a82656fc7ac8633b6f49f1bfe27c1fd1",
    address: "addr_test1wq6x8vald2g9yyjaj4yn32px2m784jrr8dh5nudluf7pl5gw8n0vw",
    size: 1619,
  });
  assert.deepEqual(sell.code.files.map((f: { name: string; note: string }) => [f.name, f.note]), [["sell.ak", "The contract, in Aiken"], ["ledger.ak", "The questions it asks of a transaction"]]);
  for (const id of ["parts", "overtime", "borrow", "switch", "auction"]) {
    const k = await call("GET", "/contracts/kind", null, {}, `c=${id}`);
    assert.equal(k.code.files.length, 2, id);
    assert.ok(k.endings.every((e: { steps: { asExpected: boolean }[] }) => e.steps.every((s) => s.asExpected)), id);
  }
  assert.equal((await refusal(call("GET", "/contracts/kind", null, {}, "c=escrow"))).code, "INVALID_REQUEST");
});

test("simulate: steps in an order of one's own, each put to the rule", async () => {
  const { call } = world();
  const played = await call("POST", "/contracts/simulate", null, {
    kind: "auction",
    steps: [
      { by: "seller" },
      { by: "a", at: DAY, act: "bid", input: { amount: "100000000" } },
      { by: "a", at: DAY, act: "bid", input: { amount: "240000000" } },
      { by: "seller", at: 2 * DAY, act: "take-back" },
      { by: "anybody", at: 8 * DAY, act: "pay-out" },
    ],
  });
  assert.deepEqual(played.steps.map((s: { refused: boolean }) => s.refused), [false, true, false, true, false]);
  assert.deepEqual(played.steps.at(-1).holdings.a, [{ unit: played.steps[0].contract[0].unit, quantity: "1" }]);
  assert.equal(played.steps.at(-1).contract, null);
  assert.equal((await refusal(call("POST", "/contracts/simulate", null, { kind: "auction", steps: [{ by: "seller" }, { by: "nobody", act: "bid" }] }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/simulate", null, { kind: "auction", steps: [{ by: "seller" }, { by: "a", act: "open" }] }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/simulate", null, { kind: "auction", steps: [] }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/simulate", null, { kind: "auction", steps: [{ by: "seller" }], seed: 1 }))).code, "INVALID_REQUEST");
});

test("on the stand-in: sell, and buy. Each sees it in Yours, and only who may act is offered the action", async () => {
  const { alice, bob, carol, call } = world();
  const made = (await call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms() })).contract;
  assert.equal(made.status, "open");
  assert.equal(made.standIn, true);
  assert.deepEqual(made.holds, { lovelace: "2000000", [DEED]: "1" });
  assert.deepEqual(made.parties, [{ role: "seller", name: "Seller", known: true, you: true, who: "@ana" }, { role: "buyer", name: "Buyer", known: false, you: false, who: null }]);
  assert.equal(made.outcome, null);
  assert.equal(made.standing[0], "Waiting for a buyer, until ");
  assert.deepEqual(made.history.map((h: { said: string }) => h.said), ["You put in 1 DEED."]);
  const offered = (c: { actions: { name: string; wallets: string[] }[] }) => c.actions.filter((a) => a.wallets.length > 0).map((a) => a.name);
  assert.deepEqual(offered(made), ["take-back"]);

  // Anybody with the link reads it; signed out, nothing is offered.
  const link = (await call("GET", "/contracts/one", null, {}, `id=${made.id}`)).contract;
  assert.deepEqual(offered(link), []);
  assert.equal(link.actions[0].cannot, "Sign in to do this.");
  const forBob = (await call("GET", "/contracts/one", bob, {}, `id=${made.id}&wallets=${bob.wallet}`)).contract;
  assert.deepEqual(offered(forBob), ["buy"]);
  assert.equal(forBob.standing.map((p: string | { at: number }) => (typeof p === "string" ? p : "<day>")).join(""), "For sale for ₳240 until <day>.");
  assert.deepEqual(forBob.history.map((h: { said: string }) => h.said), ["@ana put in 1 DEED."]);
  assert.equal(forBob.actions.find((a: { name: string }) => a.name === "send-back").cannot, "The last day is not over yet.");
  // Somebody else's wallet does not make you them.
  assert.deepEqual(offered((await call("GET", "/contracts/one", bob, {}, `id=${made.id}&wallets=${alice.wallet}`)).contract), []);

  assert.equal((await refusal(call("POST", "/contracts/act", bob, { id: made.id, wallet: bob.wallet, action: "take-back" }))).message, "Only the seller can take it back.");
  const bought = (await call("POST", "/contracts/act", bob, { id: made.id, wallet: bob.wallet, action: "buy" })).contract;
  assert.equal(bought.status, "over");
  assert.deepEqual(bought.holds, {});
  assert.deepEqual(bought.history.map((h: { action: string }) => h.action), ["open", "buy"]);
  // Over: one plain line for whoever looks, and each step says who and how much.
  assert.equal(bought.standing, null);
  assert.equal(bought.outcome, "You bought 1 DEED for ₳240.");
  assert.deepEqual(bought.history.map((h: { said: string }) => h.said), ["@ana put in 1 DEED.", "You paid ₳240 to @ana and took out 1 DEED."]);
  const forAlice = (await call("GET", "/contracts/one", alice, {}, `id=${made.id}&wallets=${alice.wallet}`)).contract;
  assert.equal(forAlice.outcome, "@ben bought it for ₳240. You were paid ₳240.");
  assert.equal(forAlice.history[1].said, "@ben paid ₳240 to you and took out 1 DEED.");
  const forAnybody = (await call("GET", "/contracts/one", null, {}, `id=${made.id}`)).contract;
  assert.equal(forAnybody.outcome, "@ben bought 1 DEED for ₳240.");
  assert.equal(forAnybody.history[1].said, "@ben paid ₳240 to @ana and took out 1 DEED.");
  assert.equal((await refusal(call("POST", "/contracts/act", alice, { id: made.id, wallet: alice.wallet, action: "take-back" }))).code, "CONFLICT");

  const mine = async (p: typeof alice) => (await call("GET", "/contracts/mine", p, {}, `wallets=${p.wallet}`)).contracts.map((c: { id: string }) => c.id);
  assert.deepEqual(await mine(alice), [made.id]);
  assert.deepEqual(await mine(bob), [made.id]);
  assert.deepEqual(await mine(carol), []);
});

test("on the stand-in: nobody puts in what they do not hold, or pays what they do not have", async () => {
  const { alice, bob, carol, call } = world();
  assert.equal((await refusal(call("POST", "/contracts/open", bob, { kind: "sell", wallet: bob.wallet, terms: sellTerms() }))).code, "INSUFFICIENT_FUNDS");
  const dear = (await call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms({ price: { unit: "lovelace", quantity: (450n * ADA).toString() } }) })).contract;
  assert.equal((await refusal(call("POST", "/contracts/act", carol, { id: dear.id, wallet: carol.wallet, action: "buy" }))).code, "INSUFFICIENT_FUNDS");
  assert.equal((await call("GET", "/contracts/one", null, {}, `id=${dear.id}`)).contract.status, "open");
  assert.equal((await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: bob.wallet, terms: sellTerms() }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms({ lasts: 5 }) }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms({ colour: "red" }) }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: { thing: { unit: DEED, quantity: "1" } } }))).code, "INVALID_REQUEST");
});

test("on the stand-in: an auction over real time, with a person named by their address", async () => {
  const { alice, bob, carol, call, later } = world();
  const terms = { thing: { unit: DEED, quantity: "1" }, start: { unit: "lovelace", quantity: (100n * ADA).toString() }, raise: (10n * ADA).toString(), lasts: 10 * MINUTE };
  const made = (await call("POST", "/contracts/open", alice, { kind: "auction", wallet: alice.wallet, terms })).contract;
  const act = (p: typeof alice, action: string, input: unknown = {}) => call("POST", "/contracts/act", p, { id: made.id, wallet: p.wallet, action, input });
  assert.equal((await refusal(act(bob, "bid", { amount: (50n * ADA).toString() }))).message, "The contract refuses this. Nothing has changed.");
  assert.deepEqual((await act(bob, "bid", { amount: (100n * ADA).toString() })).contract.holds, { lovelace: (102n * ADA).toString(), [DEED]: "1" });
  assert.equal((await refusal(act(alice, "take-back"))).message, "Somebody has bid. It cannot be taken back any more.");
  assert.equal((await refusal(act(carol, "bid", { amount: (105n * ADA).toString() }))).code, "CONFLICT");
  assert.equal((await act(carol, "bid", { amount: (110n * ADA).toString() })).contract.facts[0].amount.quantity, (110n * ADA).toString());
  assert.equal((await refusal(act(bob, "pay-out"))).message, "The auction is not over yet.");
  later(11 * MINUTE);
  assert.equal((await refusal(act(bob, "bid", { amount: (200n * ADA).toString() }))).message, "The auction is over.");
  const over = (await act(bob, "pay-out")).contract;
  assert.equal(over.status, "over");
  // Carol has no username: she is called by her address, cut short. Bob paid it out and got nothing: the lines say where things went.
  const carolName = `${carol.address.slice(0, 12)}…${carol.address.slice(-6)}`;
  assert.equal(over.outcome, `${carolName} won 1 DEED with a bid of ₳110.`);
  assert.deepEqual(over.history.map((h: { said: string }) => h.said), [
    "@ana put in 1 DEED.",
    "You put in ₳100.",
    `${carolName} put in ₳110. ₳100 went to you.`,
    `By you. 1 DEED went to ${carolName}. ₳110 went to @ana.`,
  ]);
  const carols = (await call("GET", "/contracts/one", carol, {}, `id=${made.id}&wallets=${carol.wallet}`)).contract;
  assert.equal(carols.outcome, "You won 1 DEED with a bid of ₳110.");
  assert.equal((await call("GET", "/contracts/one", alice, {}, `id=${made.id}&wallets=${alice.wallet}`)).contract.outcome, `${carolName} won it with a bid of ₳110. You were paid ₳110.`);
  // Bob was outbid and is no longer in the terms, but he was a party: it stays in his list.
  for (const p of [alice, bob, carol]) assert.equal((await call("GET", "/contracts/mine", p, {}, `wallets=${p.wallet}`)).contracts.length, 1);

  const stream = (await call("POST", "/contracts/open", bob, { kind: "overtime", wallet: bob.wallet, terms: { to: carol.address, part: { unit: "lovelace", quantity: (10n * ADA).toString() }, parts: 3, every: 10 * MINUTE } })).contract;
  const forCarol = (await call("GET", "/contracts/mine", carol, {}, `wallets=${carol.wallet}`)).contracts.find((c: { id: string }) => c.id === stream.id);
  assert.deepEqual(forCarol.parties.map((x: { role: string; you: boolean }) => [x.role, x.you]), [["giver", false], ["receiver", true]]);
  assert.equal(forCarol.actions[0].cannot, "The day of the next part has not come.");
  later(25 * MINUTE);
  const taken = (await call("POST", "/contracts/act", carol, { id: stream.id, wallet: carol.wallet, action: "take" })).contract;
  assert.deepEqual(taken.holds, { lovelace: (12n * ADA).toString() });
  assert.equal(taken.facts[1].text, "2 of 3");
  assert.equal((await refusal(call("POST", "/contracts/open", bob, { kind: "overtime", wallet: bob.wallet, terms: { to: "addr1qxnotanaddress", part: { unit: "lovelace", quantity: "1" }, parts: 3, every: 10 * MINUTE } }))).code, "INVALID_ADDRESS");
});

test("seen recently: what you opened, the newest first", async () => {
  const { alice, call, later } = world();
  const made = (await call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms() })).contract;
  await call("POST", "/contracts/seen", alice, { kind: "sell" });
  later(1000);
  await call("POST", "/contracts/seen", alice, { kind: "auction" });
  later(1000);
  await call("POST", "/contracts/seen", alice, { id: made.id });
  later(1000);
  await call("POST", "/contracts/seen", alice, { kind: "sell" });
  const seen = (await call("GET", "/contracts/seen", alice, {}, `wallets=${alice.wallet}`)).seen;
  assert.deepEqual(seen.map((s: { kind?: { id: string }; contract?: { id: string } }) => s.kind?.id ?? s.contract?.id), ["sell", made.id, "auction"]);
  assert.equal((await refusal(call("POST", "/contracts/seen", alice, { kind: "nope" }))).code, "INVALID_REQUEST");
});

test("on a real test network nothing is made: the answer says so, and hands back what a transaction would need", async () => {
  const { alice, call } = world({ network: "Preprod", standIn: false });
  assert.deepEqual((await call("GET", "/contracts/kinds", null)).use, { standIn: false, open: false, note: "You can read and try every contract here. Making one is not turned on for this network." });
  const e = await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms() }));
  assert.equal(e.code, "NOT_IMPLEMENTED");
  const plan = (e.details as { plan: { script: { hash: string; address: string }; outputs: { address: string; assets: Record<string, string>; datum: string }[] } }).plan;
  assert.equal(plan.script.hash, "3463b3bf6a9052125d954938a82656fc7ac8633b6f49f1bfe27c1fd1");
  assert.equal(plan.outputs[0]!.address, plan.script.address);
  assert.deepEqual(plan.outputs[0]!.assets, { lovelace: "2000000", [DEED]: "1" });
  // Offer { seller, pay_to, price, price_in, until, buyer }: constructor 0, six fields, the seller's key first.
  assert.ok(plan.outputs[0]!.datum.startsWith(`d8799f581c${alice.key}d8799fd8799f581c${alice.key}ff`), plan.outputs[0]!.datum);
  assert.ok(plan.outputs[0]!.datum.endsWith("d87a80ff"));
});

test("on mainnet: nothing at all", async () => {
  const { alice, call } = world({ network: "Mainnet", standIn: false });
  assert.equal((await call("GET", "/contracts/kinds", null)).use.open, false);
  assert.match((await call("GET", "/contracts/kind", null, {}, "c=sell")).code.address, /^addr1w/);
  // The made-up wallets here are test-network ones, so mainnet stops at the address already; either way nothing is made.
  const e = await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms() }));
  assert.ok(["NOT_IMPLEMENTED", "WRONG_NETWORK", "INVALID_REQUEST"].includes(e.code), e.code);
});

test("on the stand-in: an account short of ADA is helped by the other accounts of its wallet, when that wallet signs for all of them", async () => {
  const { alice, call } = world();
  // Alice's account as it is after a payment to her username: the deed, and hardly any ADA.
  alice.assets.lovelace = 1_200_000n;
  assert.equal((await refusal(call("POST", "/contracts/open", alice, { kind: "sell", wallet: alice.wallet, terms: sellTerms() }))).code, "INSUFFICIENT_FUNDS", "alone it is short of the ADA that lies beside the token");
  const helped = world({ lenders: 40n * ADA });
  helped.alice.assets.lovelace = 1_200_000n;
  const made = (await helped.call("POST", "/contracts/open", helped.alice, { kind: "sell", wallet: helped.alice.wallet, terms: sellTerms() })).contract;
  assert.equal(made.status, "open");
  // Not for what the account does not hold at all: a token is put in from the account that holds it.
  assert.equal((await refusal(helped.call("POST", "/contracts/open", helped.bob, { kind: "sell", wallet: helped.bob.wallet, terms: sellTerms() }))).code, "INSUFFICIENT_FUNDS");
});
