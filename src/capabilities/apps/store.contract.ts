// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The websites store, as a contract: SQLite (store.test.ts) and Postgres
// (store.pg-test.ts, through `npm run test:postgres`).

import test from "node:test";
import assert from "node:assert/strict";

import type { SqlDatabase } from "../../ports/database.ts";
import { migrate } from "../../services/migrations.ts";
import { newSigningKey } from "./crypto.ts";
import { APPS_MIGRATIONS } from "./migrations.ts";
import { SqlAppsStore } from "./store.ts";

export function appsStoreContract(label: string, open: () => Promise<SqlDatabase>): void {
  const it = (name: string, fn: (store: SqlAppsStore) => Promise<void>) =>
    test(`${label}: ${name}`, async () => {
      const db = await open();
      try {
        await migrate(db, APPS_MIGRATIONS);
        await fn(new SqlAppsStore(db));
      } finally {
        await db.close();
      }
    });

  const site = (store: SqlAppsStore, id: string, ownerId = "acct_1", domain = "plotmap.com") =>
    store.createClient({ id, ownerId, domain, secretHash: "hash", secretHint: "5MHU", redirectUris: [`https://${domain}/back`], createdAt: 100 });

  it("a person adds a domain once; another person may add the same one", async (store) => {
    const first = await site(store, "cfw_a");
    assert.deepEqual(first, { id: "cfw_a", ownerId: "acct_1", domain: "plotmap.com", secretHash: "hash", secretHint: "5MHU", redirectUris: ["https://plotmap.com/back"], webhookUrl: null, webhookSecret: null, createdAt: 100, firstSigninAt: null });
    assert.equal(await site(store, "cfw_b"), undefined);
    assert.ok(await site(store, "cfw_c", "acct_2"));
    assert.equal((await store.clientOf("acct_1", "plotmap.com"))?.id, "cfw_a");
    assert.deepEqual((await store.clientsOf("acct_1")).map((c) => c.id), ["cfw_a"]);
    await store.setSecret("cfw_a", "hash2", "abcd");
    await store.setRedirectUris("cfw_a", ["https://plotmap.com/one", "https://plotmap.com/two"]);
    await store.setWebhook("cfw_a", "https://plotmap.com/hook", "cfh_secret");
    await store.markSignedIn("cfw_a", 500);
    await store.markSignedIn("cfw_a", 900);
    const after = await store.client("cfw_a");
    assert.equal(after?.secretHash, "hash2");
    assert.deepEqual(after?.redirectUris, ["https://plotmap.com/one", "https://plotmap.com/two"]);
    assert.equal(after?.webhookUrl, "https://plotmap.com/hook");
    assert.equal(after?.firstSigninAt, 500, "the first sign-in is the one remembered");
  });

  it("a code is used once, even by two callers at the same instant", async (store) => {
    await store.addCode({ codeHash: "c1", clientId: "cfw_a", accountId: "acct_9", redirectUri: "https://plotmap.com/back", scope: "openid", codeChallenge: "ch", nonce: null, wallet: null, walletProvenAt: null, authTime: 1, expiresAt: 200 });
    const [a, b] = await Promise.all([store.useCode("c1", 150), store.useCode("c1", 150)]);
    assert.equal([a, b].filter(Boolean).length, 1);
    assert.equal(await store.useCode("c1", 160), undefined);
    assert.equal(await store.useCode("nope", 160), undefined);
    assert.equal((await store.code("c1"))?.usedAt, 150);
  });

  it("stopping a website takes its permission, tokens and unused codes with it", async (store) => {
    await site(store, "cfw_a");
    await store.saveGrant({ clientId: "cfw_a", accountId: "acct_9", scope: "openid profile", wallet: null }, 10);
    await store.saveGrant({ clientId: "cfw_a", accountId: "acct_9", scope: "openid profile email", wallet: "stake_test1u" }, 20);
    const [grant] = await store.grantsOf("acct_9");
    assert.deepEqual(grant, { clientId: "cfw_a", accountId: "acct_9", scope: "openid profile email", wallet: "stake_test1u", createdAt: 10, lastUsedAt: 20, domain: "plotmap.com" });
    assert.equal(await store.countGrants("cfw_a"), 1);
    await store.addToken({ tokenHash: "t1", clientId: "cfw_a", accountId: "acct_9", codeHash: "c1", scope: "openid", wallet: null, expiresAt: 999 });
    await store.addToken({ tokenHash: "t2", clientId: "cfw_a", accountId: "acct_other", codeHash: "c2", scope: "openid", wallet: null, expiresAt: 999 });
    await store.addCode({ codeHash: "c3", clientId: "cfw_a", accountId: "acct_9", redirectUri: "x", scope: "openid", codeChallenge: "ch", nonce: "n", wallet: null, walletProvenAt: null, authTime: 1, expiresAt: 200 });
    assert.equal(await store.revokeGrant("cfw_a", "acct_9"), true);
    assert.equal(await store.revokeGrant("cfw_a", "acct_9"), false);
    assert.equal(await store.token("t1"), undefined);
    assert.ok(await store.token("t2"), "somebody else's token is untouched");
    assert.equal(await store.code("c3"), undefined);
    assert.deepEqual(await store.grantsOf("acct_9"), []);
    await store.dropTokensOfCode("c2");
    assert.equal(await store.token("t2"), undefined);
  });

  it("API keys: found by hash while they work, never after they are revoked", async (store) => {
    await store.addApiKey({ id: "key_1", clientId: "cfw_a", name: "Server", keyHash: "h1", keyHint: "abcd", createdAt: 5 });
    assert.equal((await store.apiKeyByHash("h1"))?.id, "key_1");
    await store.touchApiKey("key_1", 50);
    assert.equal((await store.apiKeysOf("cfw_a"))[0]?.lastUsedAt, 50);
    assert.equal(await store.revokeApiKey("cfw_other", "key_1", 60), false, "only its own website can revoke it");
    assert.equal(await store.revokeApiKey("cfw_a", "key_1", 60), true);
    assert.equal(await store.revokeApiKey("cfw_a", "key_1", 61), false);
    assert.equal(await store.apiKeyByHash("h1"), undefined);
    assert.deepEqual(await store.apiKeysOf("cfw_a"), []);
  });

  it("a payment backs one request, and a request is paid once", async (store) => {
    const make = (id: string) => store.addPayRequest({ id, clientId: "cfw_a", via: "api", origin: null, toAccountId: "acct_1", toUsername: "shop", unit: "lovelace", quantity: "12500000", note: "Order 1042", reference: null, createdAt: 10, expiresAt: 1000 });
    const first = await make("pr_one");
    assert.equal(first.status, "open");
    await make("pr_two");
    const paid = await store.markPaid("pr_one", { paymentId: "pay_1", payerId: "acct_7", txHash: "ab".repeat(32), at: 20 });
    assert.equal(paid?.status, "paid");
    assert.equal(await store.markPaid("pr_one", { paymentId: "pay_2", payerId: "acct_7", txHash: null, at: 21 }), undefined, "already paid");
    assert.equal(await store.markPaid("pr_two", { paymentId: "pay_1", payerId: "acct_7", txHash: null, at: 22 }), undefined, "that payment is spoken for");
    assert.equal((await store.payRequest("pr_two"))?.status, "open");
    assert.deepEqual((await store.unconfirmed(10)).map((p) => p.id), ["pr_one"]);
    assert.equal((await store.markConfirmed("pr_one", 30))?.confirmedAt, 30);
    assert.equal(await store.markConfirmed("pr_one", 31), undefined);
    await store.expirePayRequests(2000);
    assert.equal((await store.payRequest("pr_two"))?.status, "expired");
    assert.equal((await store.payRequest("pr_one"))?.status, "confirmed", "a paid request never expires");
    assert.deepEqual((await store.payRequestsOf("cfw_a", 10)).map((p) => p.id).sort(), ["pr_one", "pr_two"]);
  });

  it("a delivery is taken by one pump at a time, and waits until it is due", async (store) => {
    await store.addDelivery({ id: "evt_1", clientId: "cfw_a", event: "ping", url: "https://plotmap.com/hook", payload: "{}", createdAt: 100 });
    assert.deepEqual((await store.dueDeliveries(99, 10)).map((d) => d.id), []);
    assert.deepEqual((await store.dueDeliveries(100, 10)).map((d) => d.id), ["evt_1"]);
    const [a, b] = await Promise.all([store.claimDelivery("evt_1", 100, 200), store.claimDelivery("evt_1", 100, 200)]);
    assert.equal([a, b].filter(Boolean).length, 1);
    assert.equal((a ?? b)?.attempts, 1);
    await store.finishDelivery("evt_1", { status: "waiting", nextAttemptAt: 500, responseStatus: 500, error: "answered 500", at: 110 });
    assert.deepEqual(await store.dueDeliveries(499, 10), []);
    assert.equal((await store.claimDelivery("evt_1", 500, 600))?.attempts, 2);
    await store.finishDelivery("evt_1", { status: "delivered", nextAttemptAt: null, responseStatus: 204, error: null, at: 510 });
    const done = await store.delivery("evt_1");
    assert.equal(done?.status, "delivered");
    assert.equal(done?.finishedAt, 510);
    assert.equal(await store.claimDelivery("evt_1", 9999, 99999), undefined);
    assert.equal((await store.deliveriesOf("cfw_a", 10)).length, 1);
  });

  it("signing keys: newest first, retired ones kept until dropped; removing a website removes what hangs off it", async (store) => {
    const one = newSigningKey();
    const two = newSigningKey();
    await store.addSigningKey(one, 10);
    await store.addSigningKey(two, 20);
    await store.retireSigningKeys(two.kid, 20);
    const keys = await store.signingKeys();
    assert.deepEqual(keys.map((k) => [k.kid, k.retiredAt]), [[two.kid, null], [one.kid, 20]]);
    assert.deepEqual(keys[0]?.privateJwk, two.privateJwk);
    await store.dropSigningKeys(21);
    assert.deepEqual((await store.signingKeys()).map((k) => k.kid), [two.kid]);

    await site(store, "cfw_a");
    await store.saveGrant({ clientId: "cfw_a", accountId: "acct_9", scope: "openid", wallet: null }, 10);
    await store.addApiKey({ id: "key_1", clientId: "cfw_a", name: "Server", keyHash: "h1", keyHint: "abcd", createdAt: 5 });
    await store.removeClient("cfw_a");
    assert.equal(await store.client("cfw_a"), undefined);
    assert.equal(await store.apiKeyByHash("h1"), undefined);
    assert.deepEqual(await store.grantsOf("acct_9"), []);
  });
}
