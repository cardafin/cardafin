// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { seededTestnet, testWalletAccount } from "../../adapters/testnet/scenario.ts";
import { TEST_WALLETS } from "../../adapters/testnet/test-wallets.ts";
import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { ok } from "../../core/result.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import { migrate } from "../../services/migrations.ts";
import type { Change, LookAccount } from "./insight.ts";
import { balanceSeries, mergeChanges, needsALook, unaskedUnits } from "./insight.ts";
import { InsightService } from "./insight-service.ts";
import { ACCOUNTS_MIGRATIONS } from "./migrations.ts";
import { AccountsService } from "./service.ts";
import { SqlWalletStore } from "./store.ts";

const T = "ab".repeat(28) + "54";
const N = "cd".repeat(28) + "4e";
const change = (hash: string, at: number, net: Change["net"], kind = "payment"): Change => ({ hash, at, kind, net });

test("a balance history is now, less what each transaction did, walked back", () => {
  const changes = [change("c", 250, { lovelace: -30n }), change("a", 50, { lovelace: 100n }), change("b", 150, { lovelace: 40n, [T]: 5n })];
  const series = balanceSeries({ lovelace: 110n, [T]: 5n }, changes, { from: 0, to: 300, points: 4, units: ["lovelace", T] });
  assert.deepEqual(series.map((p) => [p.at, p.assets["lovelace"], p.assets[T]]), [[0, 0n, 0n], [100, 100n, 0n], [200, 140n, 5n], [300, 110n, 5n]]);
});

test("a change at exactly a point's moment is in that point; later ones are undone even past `to`", () => {
  const series = balanceSeries({ lovelace: 10n }, [change("a", 100, { lovelace: 4n }), change("z", 999, { lovelace: 1n })], { from: 0, to: 200, points: 3, units: ["lovelace"] });
  assert.deepEqual(series.map((p) => p.assets["lovelace"]), [5n, 9n, 9n]);
  assert.deepEqual(balanceSeries({}, [], { from: 0, to: 10, points: 1, units: ["lovelace"] }).map((p) => [p.at, p.assets["lovelace"]]), [[0, 0n], [10, 0n]], "never fewer than two points; a unit not held is zero");
});

test("a transaction that touched two accounts counts once, its nets added", () => {
  const merged = mergeChanges([[change("m", 10, { lovelace: -50n })], [change("m", 10, { lovelace: 49n }), change("x", 20, { lovelace: 1n })]]);
  assert.deepEqual(merged.map((c) => [c.hash, c.net["lovelace"]]), [["x", 1n], ["m", -1n]], "newest first; a move between your own accounts costs only its fee");
});

test("tokens came unasked when nothing of yours went into the transactions that brought them", () => {
  const changes = [
    change("gift", 1, { lovelace: 1_200_000n, [T]: 1n }),
    change("minted", 2, { lovelace: -200_000n, [N]: 1n }, "mint"),
  ];
  assert.deepEqual(unaskedUnits({ lovelace: 5n, [T]: 1n, [N]: 1n }, changes), [T]);
  assert.deepEqual(unaskedUnits({ [T]: 1n }, [change("gift", 1, { [T]: 1n }, "faucet")]), [], "the test network's faucet is you asking");
  assert.deepEqual(unaskedUnits({ [T]: 1n }, changes, new Set(["gift"])), [], "nor a payment made to you by name");
  assert.deepEqual(unaskedUnits({ [T]: 3n }, [change("gift", 1, { [T]: 1n }), change("bought", 2, { lovelace: -9n, [T]: 2n })]), [], "asked for once is asked for");
  assert.deepEqual(unaskedUnits({ [T]: 0n }, changes), [], "gone again: nothing to keep apart");
  assert.deepEqual(unaskedUnits({ [T]: 1n }, []), [], "arrival not seen: not claimed");
});

const acct = (i: number, lovelace: bigint, pool: LookAccount["pool"]): LookAccount => ({ walletId: "w", walletName: "Shop", accountIndex: i, rewardAddress: `stake${i}`, lovelace, pool });

test("needs a look: closing pools, full pools, addresses waiting, ADA not staked", () => {
  const items = needsALook({
    epoch: 10,
    waiting: [{ note: null }, { note: "Old bike" }],
    accounts: [
      acct(0, 5_000_000_000n, { ticker: "OK", saturationPercent: 60, retiringEpoch: null }),
      acct(1, 1n, { ticker: "FULL", saturationPercent: 209, retiringEpoch: null }),
      acct(2, 1n, { ticker: "BLUE", saturationPercent: 108, retiringEpoch: null }),
      acct(3, 1n, { ticker: "BYE", saturationPercent: 120, retiringEpoch: 12 }),
      acct(4, 250_000_000n, null),
      acct(5, 1_000_000_000n, null),
      acct(6, 99_999_999n, null),
    ],
  });
  assert.deepEqual(items.map((i) => [i.kind, i.tone, i.count]), [["retiring", "amber", 1], ["saturated", "amber", 2], ["waiting", "grey", 2], ["unstaked", "grey", 2]]);
  const [retiring, full, waiting, idle] = items;
  assert.ok(retiring?.kind === "retiring" && retiring.pool === "BYE" && retiring.epoch === 12 && retiring.first.accountIndex === 3);
  assert.ok(full?.kind === "saturated" && full.pool === "FULL" && full.first.accountIndex === 1, "a closing pool is said once, not also as full");
  assert.ok(waiting?.kind === "waiting" && waiting.note === "Old bike");
  assert.ok(idle?.kind === "unstaked" && idle.lovelace === 1_000_000_000n && idle.first.accountIndex === 5, "the biggest one; under 100 ADA is not worth saying");
  assert.deepEqual(needsALook({ epoch: 1, waiting: [], accounts: [acct(0, 1n, { ticker: "OK", saturationPercent: 100, retiringEpoch: null })] }), []);
});

// --- on the seeded test network ----------------------------------------------------------

const OWNER = "acct_owner";
const SESSION: Session = { id: "s", accountId: OWNER, client: "web", credential: { kind: "email", email: "o@example.com" }, issuedAt: 0, expiresAt: 1e15 };

async function setup(linked: [wallet: string, account: number][]) {
  const db = new SqliteDatabase(":memory:");
  await migrate(db, ACCOUNTS_MIGRATIONS);
  const net = seededTestnet();
  const account: LinkedAccount = {
    accountId: OWNER,
    createdAt: 0,
    credentials: linked.map(([wallet, n], i) => ({ ref: { kind: "wallet" as const, rewardAddress: testWalletAccount(wallet, n).rewardAddress }, linkedAt: i, label: "Cardafin Web Wallet" })),
  };
  const links: AccountLinkStore = { get: async (id) => (id === OWNER ? account : undefined), findByCredential: async () => undefined, create: async () => ok(account), link: async () => ok(account), unlink: async () => ok(account), touch: async () => {} };
  const clock = { now: () => Date.now() };
  const chain = { accounts: net, stake: net, assets: net, explorer: net };
  const accounts = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: "Preview", clock });
  const ids: string[] = [];
  for (const [wallet, n] of linked) {
    const key = TEST_WALLETS.find((w) => w.id === wallet)!.accounts[n]!.accountPublicKeyHex;
    const r = await accounts.register(SESSION, { rewardAddress: testWalletAccount(wallet, n).rewardAddress, accountPublicKeyHex: key, accountIndex: n });
    assert.ok(r.ok, r.ok ? "" : r.error.message);
    ids.push(r.value.id);
  }
  return { accounts, insight: new InsightService({ accounts, chain, clock }), ids, net };
}

test("the history of a seeded wallet ends at what it holds now and never dips below nothing", async () => {
  const { accounts, insight, ids } = await setup([["grace", 0], ["heidi", 0]]);
  const overview = await accounts.overview(SESSION);
  const drip = overview.portfolio.tokens.find((t) => t.ticker === "DRIP")!;
  const all = await insight.history(SESSION, { walletId: null, days: 30, units: [drip.unit] });
  assert.ok(all.ok);
  assert.equal(all.value.complete, true);
  assert.equal(all.value.points.length, 31);
  assert.deepEqual(all.value.points.at(-1)!.assets, { lovelace: overview.portfolio.lovelace, [drip.unit]: drip.quantity });
  assert.deepEqual(all.value.points[0]!.assets, { lovelace: 0n, [drip.unit]: 0n }, "the seeded history is two weeks long: a month ago there was nothing");
  assert.ok(all.value.points.every((p) => Object.values(p.assets).every((q) => q >= 0n)));
  assert.ok(new Set(all.value.points.map((p) => p.assets["lovelace"])).size > 3, "it moved on more than one day");

  const one = await insight.history(SESSION, { walletId: ids[1]!, days: 7, units: [] });
  assert.ok(one.ok);
  assert.equal(one.value.points.at(-1)!.assets["lovelace"], overview.wallets.find((w) => w.id === ids[1])!.portfolio.lovelace);
  assert.equal(one.value.points.length, 8);
  assert.equal((await insight.history(SESSION, { walletId: "wal_nope", days: 7, units: [] })).ok, false);
  assert.equal((await insight.history(SESSION, { walletId: null, days: 0, units: [] })).ok, false);
});

test("Erin's account in the overfull pool needs a look; without an indexer there is still a list", async () => {
  const { insight, accounts, net } = await setup([["erin", 3], ["erin", 0]]);
  const look = await insight.look(SESSION);
  const full = look.items.find((i) => i.kind === "saturated");
  assert.ok(full?.kind === "saturated" && full.pool === "FULL" && full.first.accountIndex === 3 && full.first.walletName !== "");
  assert.deepEqual(look.unasked, [], "everything seeded came from the faucet or was paid for");
  const blind = new InsightService({ accounts, chain: { accounts: net, stake: net, assets: net }, clock: { now: () => Date.now() } });
  assert.deepEqual((await blind.look(SESSION)).items, look.items);
  await assert.rejects(blind.history(SESSION, { walletId: null, days: 7, units: [] }), /indexer/);
});
