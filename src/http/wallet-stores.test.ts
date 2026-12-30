// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Where the Cardafin Web Wallet is listed: a link is handed to the pages only
// if it is https on that store's own host; anything else is left out and named.

import test from "node:test";
import assert from "node:assert/strict";

import { WALLET_STORES, checkWalletStoreLink, walletStoreVariable, walletStoresBody, walletStoresFrom } from "./wallet-stores.ts";

const GOOD = {
  CARDAFIN_WALLET_STORE_CHROME: "https://chromewebstore.google.com/detail/cardafin-web-wallet/abcdefghijklmnopabcdefghijklmnop",
  CARDAFIN_WALLET_STORE_EDGE: "https://microsoftedge.microsoft.com/addons/detail/cardafin-web-wallet/abcdefghijklmnopabcdefghijklmnop",
  CARDAFIN_WALLET_STORE_FIREFOX: "https://addons.mozilla.org/en-US/firefox/addon/cardafin-web-wallet/",
  CARDAFIN_WALLET_STORE_SAFARI: "https://apps.apple.com/app/cardafin-web-wallet/id0000000000",
};

test("the settings: one per store, named after it", () => {
  assert.deepEqual(WALLET_STORES.map(walletStoreVariable), Object.keys(GOOD));
});

test("nothing set: in no store, and nothing to complain about", () => {
  assert.deepEqual(walletStoresFrom({}), { links: { chrome: null, edge: null, firefox: null, safari: null }, ignored: [] });
  assert.deepEqual(walletStoresFrom({ CARDAFIN_WALLET_STORE_CHROME: "  " }).ignored, []);
});

test("good links are handed out as they are; one store set leaves the others null", () => {
  assert.deepEqual(walletStoresFrom(GOOD), {
    links: { chrome: GOOD.CARDAFIN_WALLET_STORE_CHROME, edge: GOOD.CARDAFIN_WALLET_STORE_EDGE, firefox: GOOD.CARDAFIN_WALLET_STORE_FIREFOX, safari: GOOD.CARDAFIN_WALLET_STORE_SAFARI },
    ignored: [],
  });
  assert.deepEqual(walletStoresFrom({ CARDAFIN_WALLET_STORE_FIREFOX: ` ${GOOD.CARDAFIN_WALLET_STORE_FIREFOX} ` }).links, { chrome: null, edge: null, firefox: GOOD.CARDAFIN_WALLET_STORE_FIREFOX, safari: null });
});

test("anything that is not https on the store's own host is left out, and named", () => {
  for (const [why, bad] of [
    ["http", "http://chromewebstore.google.com/detail/x"],
    ["another host", "https://cardafin.example/wallet.zip"],
    ["a look-alike host", "https://chromewebstore.google.com.evil.example/detail/x"],
    ["the host as a name before another host", "https://chromewebstore.google.com@evil.example/detail/x"],
    ["a port", "https://chromewebstore.google.com:444/detail/x"],
    ["a script", "javascript:alert(1)"],
    ["not a link", "the chrome store"],
  ] as const) {
    const got = walletStoresFrom({ ...GOOD, CARDAFIN_WALLET_STORE_CHROME: bad });
    assert.equal(got.links.chrome, null, why);
    assert.deepEqual(got.ignored, ["CARDAFIN_WALLET_STORE_CHROME"], why);
    assert.equal(got.links.firefox, GOOD.CARDAFIN_WALLET_STORE_FIREFOX, "the others are untouched");
  }
  // A real store link, in the wrong store's setting.
  assert.deepEqual(walletStoresFrom({ CARDAFIN_WALLET_STORE_EDGE: GOOD.CARDAFIN_WALLET_STORE_CHROME }), { links: { chrome: null, edge: null, firefox: null, safari: null }, ignored: ["CARDAFIN_WALLET_STORE_EDGE"] });
  assert.equal(checkWalletStoreLink("safari", 42), null);
  assert.equal(checkWalletStoreLink("chrome", "https://chrome.google.com/webstore/detail/x/y"), "https://chrome.google.com/webstore/detail/x/y", "the store's older address");
});

test("what the pages are sent: the four links and nothing else, checked once more on the way out", () => {
  assert.equal(walletStoresBody(walletStoresFrom({}).links), '{"chrome":null,"edge":null,"firefox":null,"safari":null}');
  const body = JSON.parse(walletStoresBody({ ...walletStoresFrom(GOOD).links, edge: "https://evil.example/" }));
  assert.deepEqual(Object.keys(body), ["chrome", "edge", "firefox", "safari"]);
  assert.equal(body.edge, null);
  assert.equal(body.chrome, GOOD.CARDAFIN_WALLET_STORE_CHROME);
});
