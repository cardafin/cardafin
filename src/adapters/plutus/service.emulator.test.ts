// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The contracts routes on a real network, end to end, with lucid's Emulator
// as that network: open and act answer with a transaction to sign, a wallet
// signs it, submit sends it, and only then is anything written down.

import test from "node:test";
import assert from "node:assert/strict";

import { CML } from "@lucid-evolution/lucid";

import { encodeRewardAddress } from "../../core/address.ts";
import { CardafinError, fail } from "../../core/errors.ts";
import { ok } from "../../core/result.ts";
import { contractsRoutes } from "../../capabilities/contracts/capability.ts";
import { DAY } from "../../capabilities/contracts/kind.ts";
import { ADA_OF, SEA_ATLAS } from "../../capabilities/contracts/kinds/common.ts";
import type { CapabilityContext, CapabilityRoute } from "../../capabilities/types.ts";
import { GOOD_FOR } from "../../capabilities/contracts/kind.ts";
import { LOST_AFTER } from "../../capabilities/contracts/service.ts";
import type { ContractChain } from "../../ports/contracts.ts";
import type { AccountFunds } from "../../ports/funds.ts";
import type { World } from "./testing.ts";
import { POCKET, worldOf } from "./testing.ts";

type Sign = { id: string; txHex: string; fee: string };

/** `between` stands between the routes and the network: a test can lose a transaction there, or cut the line. */
async function site(gives: Record<string, Record<string, bigint>>, between: (real: ContractChain) => ContractChain = (real) => real, lends: Record<string, string> = {}) {
  const w = await worldOf(gives);
  const wallet = (role: string): string => {
    const made = encodeRewardAddress(0, w.cast[role]!.address.stake!.hash);
    if (!made.ok) throw made.error;
    return made.value;
  };
  const funds: AccountFunds = {
    async fundsOf(ownerId, rewardAddress) {
      const person = w.people[ownerId];
      if (!person || wallet(ownerId) !== rewardAddress) return fail("INVALID_REQUEST", "not one of your wallets");
      return ok({ utxos: await w.coins(ownerId), changeAddress: person.address, receiveAddress: person.address, signingKeyHash: person.me.key });
    },
    // `lends`: whose other account (a person of the cast, standing in for it) gives ADA when theirs is short.
    async lendersOf(ownerId) {
      const other = lends[ownerId];
      if (!other) return [];
      const plain = (u: { assets: Record<string, bigint> }): boolean => Object.keys(u.assets).every((unit) => unit === "lovelace");
      const coins = await w.coins(other);
      return [{ rewardAddress: wallet(other), utxos: coins.filter(plain), mixed: coins.filter((u) => !plain(u)), changeAddress: w.people[other]!.address }];
    },
  };
  const ctx = {
    network: "Preprod",
    clock: { now: () => w.emulator.now() },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    funds,
    contracts: between(w.chain),
    // A real network's reader: nothing on it applies a delegation by itself, which is how the module knows it is not the stand-in.
    chain: { accounts: {}, stake: {}, assets: { describe: async () => new Map() } },
  } as unknown as CapabilityContext;
  const routes = contractsRoutes(ctx);
  const call = async (method: "GET" | "POST", path: string, as: string | null, body: unknown = {}, query = ""): Promise<any> => {
    const route = routes.find((r: CapabilityRoute) => r.method === method && r.path === path)!;
    assert.ok(route, `${method} ${path}`);
    const result = await route.handler({ body, query: new URLSearchParams(query), client: { ip: "::1", userAgent: "test" }, ...(as ? { session: { id: "s", accountId: as, client: "web" as const, credential: { kind: "email" as const, email: "x@example.com" }, issuedAt: 0, expiresAt: 0 } } : {}) });
    return result.body;
  };
  /** Open the wallet, sign, hand the signatures in: what the page does. */
  const signAndSubmit = async (as: string, sign: Sign): Promise<any> => {
    const answer = await call("POST", "/contracts/submit", as, { id: sign.id, witnessSetHex: await w.sign(as, sign.txHex) });
    w.block();
    return answer;
  };
  return { w, wallet, call, signAndSubmit };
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

const tokens = async (w: World, role: string): Promise<bigint> => (await w.holds(w.people[role]!.address))[SEA_ATLAS] ?? 0n;
const ada = async (w: World, role: string): Promise<bigint> => (await w.holds(w.people[role]!.address)).lovelace ?? 0n;

test("sell, on a real network: made, signed, sent; bought, signed, sent; and nothing is written down before the network has it", async () => {
  const { w, wallet, call, signAndSubmit } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: {}, other: {} });
  const use = (await call("GET", "/contracts/kinds", null)).use;
  assert.deepEqual(use, { standIn: false, open: true, note: "" });

  const terms = { thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(240).toString() }, lasts: 7 * DAY };
  const opened = await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms });
  assert.deepEqual(Object.keys(opened), ["sign"]);
  const sign: Sign = opened.sign;
  assert.match(sign.txHex, /^84[0-9a-f]+$/);
  assert.match(sign.id, /^[0-9a-f]{64}$/);
  // Made, not signed: nothing is anybody's yet.
  assert.deepEqual((await call("GET", "/contracts/mine", "seller", {}, `wallets=${wallet("seller")}`)).contracts, []);
  assert.equal(await tokens(w, "seller"), 1n);

  // Somebody else cannot hand in signatures for it; nor can it be handed in without any.
  assert.equal((await refusal(call("POST", "/contracts/submit", "buyer", { id: sign.id, witnessSetHex: await w.sign("seller", sign.txHex) }))).code, "CONFLICT");
  assert.equal((await refusal(call("POST", "/contracts/submit", "seller", { id: sign.id, witnessSetHex: "a0" }))).code, "INVALID_REQUEST");
  assert.equal((await refusal(call("POST", "/contracts/submit", "seller", { id: sign.id, witnessSetHex: "not hex" }))).code, "INVALID_REQUEST");

  const made = await signAndSubmit("seller", sign);
  assert.equal(made.txHash, sign.id);
  const c = made.contract;
  assert.equal(c.status, "open");
  assert.equal(c.standIn, false);
  assert.equal(c.note, "");
  assert.equal(c.holds[SEA_ATLAS], "1");
  assert.ok(BigInt(c.holds.lovelace) >= 2_000_000n);
  assert.equal(await tokens(w, "seller"), 0n);
  // The same signatures a second time: it is not waiting any more.
  assert.equal((await refusal(call("POST", "/contracts/submit", "seller", { id: sign.id, witnessSetHex: await w.sign("seller", sign.txHex) }))).code, "CONFLICT");
  assert.equal((await call("GET", "/contracts/mine", "seller", {}, `wallets=${wallet("seller")}`)).contracts.length, 1);

  // The buyer sees it and what they can do.
  w.goto(DAY);
  const seen = (await call("GET", "/contracts/one", "buyer", {}, `id=${c.id}&wallets=${wallet("buyer")}`)).contract;
  assert.deepEqual(seen.actions.find((a: { name: string }) => a.name === "buy").wallets, [wallet("buyer")]);
  const before = await ada(w, "seller");
  const buying = await call("POST", "/contracts/act", "buyer", { id: c.id, wallet: wallet("buyer"), action: "buy", input: {} });
  // Until it is signed and sent, the contract is as it was.
  assert.equal((await call("GET", "/contracts/one", null, {}, `id=${c.id}`)).contract.status, "open");
  const bought = await signAndSubmit("buyer", buying.sign);
  assert.equal(bought.contract.status, "over");
  assert.deepEqual(bought.contract.holds, {});
  assert.deepEqual(bought.contract.history.map((h: { action: string }) => h.action), ["open", "buy"]);
  // The same words as on the stand-in: who did what, and how it ended, for whoever looks. Nobody here has a username.
  const short = (role: string): string => `${w.people[role]!.address.slice(0, 12)}…${w.people[role]!.address.slice(-6)}`;
  assert.equal(bought.contract.outcome, null, "on its way to a block: nothing is said to have happened yet");
  const settled = (await call("GET", "/contracts/one", "buyer", {}, `id=${c.id}&wallets=${wallet("buyer")}`)).contract;
  assert.equal(settled.outcome, "You bought 1 Sea atlas for ₳240.");
  assert.deepEqual(settled.history.map((h: { said: string }) => h.said), [`${short("seller")} put in 1 Sea atlas.`, `You paid ₳240 to ${short("seller")} and took out 1 Sea atlas.`]);
  assert.equal((await call("GET", "/contracts/one", "seller", {}, `id=${c.id}&wallets=${wallet("seller")}`)).contract.outcome, `${short("buyer")} bought it for ₳240. You were paid ₳240.`);
  assert.equal((await call("GET", "/contracts/one", null, {}, `id=${c.id}`)).contract.outcome, `${short("buyer")} bought 1 Sea atlas for ₳240.`);
  assert.equal(await tokens(w, "buyer"), 1n);
  assert.equal((await ada(w, "seller")) - before, ADA_OF(240));
  assert.ok(POCKET - (await ada(w, "buyer")) < ADA_OF(240) + 1_000_000n, "the buyer paid the price and a fee, and has the ADA that lay beside the token");
  assert.equal((await refusal(call("POST", "/contracts/act", "other", { id: c.id, wallet: wallet("other"), action: "buy", input: {} }))).code, "CONFLICT");
});

test("an auction, on a real network: a bid the contract refuses is refused by the script; one bid at a time", async () => {
  const { w, wallet, call, signAndSubmit } = await site({ seller: { [SEA_ATLAS]: 1n }, a: {}, b: {} });
  const terms = { thing: { unit: SEA_ATLAS, quantity: "1" }, start: { unit: "lovelace", quantity: ADA_OF(240).toString() }, raise: ADA_OF(10).toString(), lasts: 7 * DAY };
  const { contract: c } = await signAndSubmit("seller", (await call("POST", "/contracts/open", "seller", { kind: "auction", wallet: wallet("seller"), terms })).sign);
  w.goto(DAY);

  // Under the start. Nothing here looks at the amount before the script does.
  const low = await refusal(call("POST", "/contracts/act", "a", { id: c.id, wallet: wallet("a"), action: "bid", input: { amount: (ADA_OF(240) - 1n).toString() } }));
  assert.deepEqual([low.code, low.message, (low.details as { reason: string }).reason], ["CONFLICT", "The contract refuses this. Nothing has changed.", "script"]);

  const first = await call("POST", "/contracts/act", "a", { id: c.id, wallet: wallet("a"), action: "bid", input: { amount: ADA_OF(240).toString() } });
  // B makes a bid on the same contract at the same moment: both are built, the network takes one.
  const also = await call("POST", "/contracts/act", "b", { id: c.id, wallet: wallet("b"), action: "bid", input: { amount: ADA_OF(250).toString() } });
  const after = (await signAndSubmit("a", first.sign)).contract;
  assert.equal(after.holds.lovelace, (BigInt(c.holds.lovelace) + ADA_OF(240)).toString());
  const lost = await refusal(call("POST", "/contracts/submit", "b", { id: also.sign.id, witnessSetHex: await w.sign("b", also.sign.txHex) }));
  assert.deepEqual([lost.code, (lost.details as { reason: string }).reason], ["CONFLICT", "spent"]);
  assert.equal(await ada(w, "b"), POCKET, "B's money never left the wallet");

  // B bids again, on top of A's: too little first, then enough. A has their money back in the same transaction.
  const small = await refusal(call("POST", "/contracts/act", "b", { id: c.id, wallet: wallet("b"), action: "bid", input: { amount: ADA_OF(245).toString() } }));
  assert.equal((small.details as { reason: string }).reason, "script");
  const aBefore = await ada(w, "a");
  const second = await call("POST", "/contracts/act", "b", { id: c.id, wallet: wallet("b"), action: "bid", input: { amount: ADA_OF(260).toString() } });
  // Sent, and not yet in a block: the next step cannot be built on it.
  const answer = await call("POST", "/contracts/submit", "b", { id: second.sign.id, witnessSetHex: await w.sign("b", second.sign.txHex) });
  const early = await refusal(call("POST", "/contracts/act", "a", { id: c.id, wallet: wallet("a"), action: "bid", input: { amount: ADA_OF(300).toString() } }));
  assert.deepEqual([early.code, (early.details as { reason: string }).reason], ["CONFLICT", "not-on-chain"]);
  w.block();
  assert.equal((await ada(w, "a")) - aBefore, ADA_OF(240));
  assert.equal(answer.contract.facts.find((f: { label: string }) => f.label === "The highest bid").amount.quantity, ADA_OF(260).toString());

  // After the end anybody pays it out.
  w.goto(7 * DAY + 60_000);
  const sellerBefore = await ada(w, "seller");
  const out = await signAndSubmit("a", (await call("POST", "/contracts/act", "a", { id: c.id, wallet: wallet("a"), action: "pay-out", input: {} })).sign);
  assert.equal(out.contract.status, "over");
  assert.equal(await tokens(w, "b"), 1n);
  assert.equal((await ada(w, "seller")) - sellerBefore, ADA_OF(260));
});

// --- sent is not in a block ---------------------------------------------------------------------
//
// `submit` hands a transaction to the network. Most arrive in the next block; one can be handed over and
// never arrive (dropped from a full mempool, a node that restarts, coins spent elsewhere first). The
// contract is written down as on its way until the network shows the transaction, and when the
// transaction's last moment has passed without it, the step is undone here and can be made again.

/** A line to the network that can lose what is sent on it, and can be cut. */
function faulty() {
  const state = { lose: false, cut: false, lost: [] as string[] };
  const between = (real: ContractChain): ContractChain => ({
    slotStart: (ms) => real.slotStart(ms),
    build: (plan, from) => real.build(plan, from),
    async submit(txHex, witnessSetHex) {
      if (!state.lose) return real.submit(txHex, witnessSetHex);
      // Taken, as far as anybody can tell, and never seen again.
      const { CML } = await import("@lucid-evolution/lucid");
      const txHash = CML.hash_transaction(CML.Transaction.from_cbor_hex(txHex).body()).to_hex();
      state.lost.push(txHash);
      return ok({ txHash });
    },
    landed: async (txId) => (state.cut ? fail("PROVIDER_ERROR", "the network could not be asked") : real.landed(txId)),
  });
  return { state, between };
}

const SELL_TERMS = { thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(240).toString() }, lasts: 7 * DAY };

test("sent and not yet in a block: the contract says it is on its way, offers nothing, and moves on when the network has it", async () => {
  const { w, wallet, call } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: {} });
  const one = async (as: string) => (await call("GET", "/contracts/one", as, {}, `id=${id}&wallets=${wallet(as)}`)).contract;
  const opened = await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms: SELL_TERMS });
  const sent = await call("POST", "/contracts/submit", "seller", { id: opened.sign.id, witnessSetHex: await w.sign("seller", opened.sign.txHex) });
  const id: string = sent.contract.id;
  assert.equal(sent.contract.waiting.txHash, opened.sign.id);
  assert.equal(sent.contract.status, "open");
  // No block yet: asked again it still waits, and nobody is offered anything.
  const waiting = await one("buyer");
  assert.equal(waiting.waiting.txHash, opened.sign.id);
  assert.ok(waiting.actions.length > 0 && waiting.actions.every((a: { wallets: string[]; cannot: string }) => a.wallets.length === 0 && a.cannot === "Waiting for the network."));
  const early = await refusal(call("POST", "/contracts/act", "buyer", { id, wallet: wallet("buyer"), action: "buy", input: {} }));
  assert.deepEqual([early.code, (early.details as { reason: string }).reason], ["CONFLICT", "not-on-chain"]);
  assert.equal((await call("GET", "/contracts/mine", "seller", {}, `wallets=${wallet("seller")}`)).contracts[0].waiting.txHash, opened.sign.id);
  // The block comes. Whoever asks next sees it, with nothing told to this module in between.
  w.block();
  const there = await one("buyer");
  assert.equal(there.waiting, null);
  assert.deepEqual(there.actions.find((a: { name: string }) => a.name === "buy").wallets, [wallet("buyer")]);
  // Long after: it is not taken for lost because time went by.
  w.goto(3 * DAY);
  assert.equal((await one("buyer")).waiting, null);
  assert.equal((await one("buyer")).status, "open");
});

test("a step that never reaches the network is undone once it cannot arrive any more, and can be made again", async () => {
  const net = faulty();
  const { w, wallet, call, signAndSubmit } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: {} }, net.between);
  const { contract: c } = await signAndSubmit("seller", (await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms: SELL_TERMS })).sign);
  const one = async () => (await call("GET", "/contracts/one", "buyer", {}, `id=${c.id}&wallets=${wallet("buyer")}`)).contract;
  w.goto(DAY);
  assert.equal((await one()).waiting, null);

  // The buyer buys; the transaction is taken and lost.
  net.state.lose = true;
  const buying = await call("POST", "/contracts/act", "buyer", { id: c.id, wallet: wallet("buyer"), action: "buy", input: {} });
  const sentAt = w.emulator.now();
  const sent = await call("POST", "/contracts/submit", "buyer", { id: buying.sign.id, witnessSetHex: await w.sign("buyer", buying.sign.txHex) });
  net.state.lose = false;
  assert.deepEqual(net.state.lost, [buying.sign.id]);
  assert.equal(sent.contract.status, "over");
  assert.equal(sent.contract.waiting.txHash, buying.sign.id);
  w.block();
  assert.equal(await tokens(w, "buyer"), 0n, "it never arrived");

  // While it could still arrive, it waits. Nothing is undone early.
  w.goto(DAY + GOOD_FOR + LOST_AFTER - 2000);
  assert.equal((await one()).waiting.txHash, buying.sign.id);
  assert.equal((await one()).status, "over");

  // Past its last moment and not on the network: but the network cannot be asked. Nothing is undone on a guess.
  w.goto(DAY + GOOD_FOR + LOST_AFTER + 2000);
  assert.ok(w.emulator.now() > sentAt + GOOD_FOR + LOST_AFTER);
  net.state.cut = true;
  assert.equal((await one()).waiting.txHash, buying.sign.id);
  net.state.cut = false;

  // Asked, the network does not have it, and never can: the contract is as it was before the step.
  const back = await one();
  assert.equal(back.waiting, null);
  assert.equal(back.status, "open");
  assert.equal(back.holds[SEA_ATLAS], "1");
  assert.deepEqual(back.holds, c.holds);
  assert.deepEqual(back.history.map((h: { action: string }) => h.action), ["open", "lost"]);
  assert.match(back.history[1].label, /^Buy.*never reached the network/);
  assert.deepEqual(back.actions.find((a: { name: string }) => a.name === "buy").wallets, [wallet("buyer")]);

  // And it can be made again: this time it arrives.
  const again = await signAndSubmit("buyer", (await call("POST", "/contracts/act", "buyer", { id: c.id, wallet: wallet("buyer"), action: "buy", input: {} })).sign);
  assert.notEqual(again.txHash, buying.sign.id);
  const over = await one();
  assert.deepEqual([over.status, over.waiting], ["over", null]);
  assert.deepEqual(over.history.map((h: { action: string }) => h.action), ["open", "lost", "buy"]);
  assert.equal(await tokens(w, "buyer"), 1n);
});

test("a contract whose making never reaches the network is over, and nothing left the wallet", async () => {
  const net = faulty();
  const { w, wallet, call } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: {} }, net.between);
  net.state.lose = true;
  const opened = await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms: SELL_TERMS });
  const sent = await call("POST", "/contracts/submit", "seller", { id: opened.sign.id, witnessSetHex: await w.sign("seller", opened.sign.txHex) });
  const mine = async () => (await call("GET", "/contracts/mine", "seller", {}, `wallets=${wallet("seller")}`)).contracts;
  assert.equal(sent.contract.waiting.txHash, opened.sign.id);
  w.block();
  assert.equal((await mine())[0].waiting.txHash, opened.sign.id);
  // The transaction that makes a contract has a last moment too; without one nobody could ever call it lost.
  w.goto(GOOD_FOR + LOST_AFTER + 2000);
  const [gone] = await mine();
  assert.deepEqual([gone.status, gone.waiting, gone.holds, gone.actions], ["over", null, {}, []]);
  assert.match(gone.history.at(-1).label, /never reached the network\. Nothing left the wallet/);
  assert.equal(await tokens(w, "seller"), 1n);
  const late = await refusal(call("POST", "/contracts/act", "buyer", { id: gone.id, wallet: wallet("buyer"), action: "buy", input: {} }));
  assert.equal(late.code, "CONFLICT");
});

// A token paid to a username lies in a side account with hardly any ADA. Selling it used to need ADA moved in first.
test("sell, from an account with a token and hardly any ADA: the main account of the same wallet pays, in one signing, and the change goes back to it", async () => {
  // "seller" is the side account: the token and ₳1.5. "main" is the same person's main account.
  const { w, wallet, call } = await site({ seller: { [SEA_ATLAS]: 1n, lovelace: 1_500_000n - POCKET }, main: {}, buyer: {} }, (real) => real, { seller: "main" });
  assert.deepEqual(await w.holds(w.people.seller!.address), { lovelace: 1_500_000n, [SEA_ATLAS]: 1n });
  const terms = { thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(5).toString() }, lasts: 7 * DAY };

  // Alone it cannot: the same request, with nobody to help, is refused for want of ADA.
  const alone = await site({ seller: { [SEA_ATLAS]: 1n, lovelace: 1_500_000n - POCKET } });
  assert.equal((await refusal(alone.call("POST", "/contracts/open", "seller", { kind: "sell", wallet: alone.wallet("seller"), terms }))).code, "INSUFFICIENT_FUNDS");

  const opened = await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms });
  const mainBefore = (await w.holds(w.people.main!.address)).lovelace!;
  // One wallet holds both accounts and signs for both at once. One signature alone is not enough.
  assert.equal((await refusal(call("POST", "/contracts/submit", "seller", { id: opened.sign.id, witnessSetHex: await w.sign("seller", opened.sign.txHex) }))).code, "INVALID_REQUEST");
  const made = await call("POST", "/contracts/submit", "seller", { id: opened.sign.id, witnessSetHex: await w.signAll(["seller", "main"], opened.sign.txHex) });
  w.block();
  assert.equal(made.contract.status, "open");
  assert.equal(made.contract.holds[SEA_ATLAS], "1");
  assert.equal((await w.holds(w.people.seller!.address))[SEA_ATLAS] ?? 0n, 0n, "the token left the side account");
  const paid = mainBefore - (await w.holds(w.people.main!.address)).lovelace!;
  // The main account paid what lies beside the token and the fee, less the ₳1.5 that came with the side account's coin.
  assert.ok(paid > 0n && paid < 2_000_000n, `the main account paid ${paid}`);
  assert.deepEqual(await w.holds(w.people.seller!.address), {}, "and what was over went back to the main account");
});

// The main account's ADA all lies in a coin that holds tokens too. It used to lend nothing then: only coins of ADA alone
// were lent. Now that coin goes in whole, its tokens go straight back to the main account, and where a script runs the
// same coin stands as collateral, with a collateral return that takes the tokens back as well.
test("buy, from an account with hardly any ADA, when the main account's ADA all lies beside tokens: its coin is lent, its tokens go straight back, and it stands as collateral", async () => {
  const KEPT = `${"cd".repeat(28)}4b455054`;
  // "buyer" is the side account with ₳1.5. "main" is the same person's main account: one coin, ADA and 7 of a token.
  const { w, wallet, call, signAndSubmit } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: { lovelace: 1_500_000n - POCKET }, main: { [KEPT]: 7n } }, (real) => real, { buyer: "main" });
  assert.deepEqual((await w.coins("main")).map((u) => Object.keys(u.assets).sort()), [[KEPT, "lovelace"].sort()], "the main account has no coin of ADA alone");
  const terms = { thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(5).toString() }, lasts: 7 * DAY };
  const opened = await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms });
  const made = await signAndSubmit("seller", opened.sign);
  assert.equal(made.contract.status, "open");

  const mainBefore = (await w.holds(w.people.main!.address)).lovelace!;
  const buy = await call("POST", "/contracts/act", "buyer", { id: made.contract.id, wallet: wallet("buyer"), action: "buy", input: {} });
  // What was built: the main account's coin among the inputs, its 7 tokens in an output of their own back to the main
  // account, and collateral with a return output that names those tokens too.
  const tx = CML.Transaction.from_cbor_hex(buy.sign.txHex).body();
  const mainCoin = (await w.coins("main"))[0]!;
  const refs = (list: CML.TransactionInputList | undefined): string[] => Array.from({ length: list?.len() ?? 0 }, (_, i) => `${list!.get(i).transaction_id().to_hex()}#${list!.get(i).index()}`);
  assert.ok(refs(tx.inputs()).includes(`${mainCoin.txHash}#${mainCoin.outputIndex}`), "the main account's coin goes in");
  const outs = Array.from({ length: tx.outputs().len() }, (_, i) => tx.outputs().get(i));
  const keptIn = (o: CML.TransactionOutput): bigint => o.amount().multi_asset().get(CML.ScriptHash.from_hex(KEPT.slice(0, 56)), CML.AssetName.from_hex(KEPT.slice(56))) ?? 0n;
  const back = outs.filter((o) => keptIn(o) > 0n);
  assert.equal(back.length, 1, "one output takes the tokens back");
  assert.equal(back[0]!.address().to_bech32(), w.people.main!.address, "to the main account");
  assert.equal(keptIn(back[0]!), 7n, "all of them");
  assert.ok(back[0]!.amount().coin() < 2_000_000n, `with the least ADA they may lie with, not the coin's: ${back[0]!.amount().coin()}`);
  assert.ok((tx.collateral_inputs()?.len() ?? 0) > 0, "a script runs: there is collateral");
  const collateral = refs(tx.collateral_inputs());
  assert.deepEqual(collateral, [`${mainCoin.txHash}#${mainCoin.outputIndex}`], "the coin with the tokens is the collateral: nothing else holds ₳5");
  const returned = tx.collateral_return();
  assert.ok(returned, "and a collateral return is named");
  assert.equal(keptIn(returned!), 7n, "which takes the tokens back should the collateral ever be taken");
  assert.equal(tx.total_collateral(), mainCoin.assets.lovelace! - returned!.amount().coin(), "the total collateral is what the return leaves");

  const bought = await call("POST", "/contracts/submit", "buyer", { id: buy.sign.id, witnessSetHex: await w.signAll(["buyer", "main"], buy.sign.txHex) });
  w.block();
  assert.equal(bought.contract.status, "over");
  assert.equal((await w.holds(w.people.buyer!.address))[SEA_ATLAS], 1n, "the buyer has what was sold");
  const mainNow = await w.holds(w.people.main!.address);
  assert.equal(mainNow[KEPT], 7n, "the main account's tokens are where they were");
  const paid = mainBefore - mainNow.lovelace!;
  assert.ok(paid > ADA_OF(3) && paid < ADA_OF(7), `the main account paid the price less what the side account had, and the fee: ${paid}`);
});

test("when nothing the other accounts hold is enough, the answer is the plain one: not enough", async () => {
  const KEPT = `${"cd".repeat(28)}4b455054`;
  // The main account: ₳3 beside a token. The price is ₳50.
  const { call, wallet, signAndSubmit } = await site({ seller: { [SEA_ATLAS]: 1n }, buyer: { lovelace: 1_500_000n - POCKET }, main: { [KEPT]: 7n, lovelace: 3_000_000n - POCKET } }, (real) => real, { buyer: "main" });
  const terms = { thing: { unit: SEA_ATLAS, quantity: "1" }, price: { unit: "lovelace", quantity: ADA_OF(50).toString() }, lasts: 7 * DAY };
  const made = await signAndSubmit("seller", (await call("POST", "/contracts/open", "seller", { kind: "sell", wallet: wallet("seller"), terms })).sign);
  assert.equal((await refusal(call("POST", "/contracts/act", "buyer", { id: made.contract.id, wallet: wallet("buyer"), action: "buy", input: {} }))).code, "INSUFFICIENT_FUNDS");
});
