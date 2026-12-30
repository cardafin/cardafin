// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { checkRedirectUri, checkWebhookUrl, defaultRedirectUri, fromSmallest, originOf, parseDomain, parseScope, plainText, toSmallest, usernameOf } from "./rules.ts";

const domainOf = (input: unknown): string => {
  const r = parseDomain(input);
  return r.ok ? r.value : "refused";
};

test("a website's address becomes its domain, however it was typed", () => {
  assert.equal(domainOf("plotmap.com"), "plotmap.com");
  assert.equal(domainOf("  HTTPS://Plotmap.com/some/page?x=1 "), "plotmap.com");
  assert.equal(domainOf("shop.example.com"), "shop.example.com");
  assert.equal(domainOf("https://plotmap.com:443"), "plotmap.com");
  assert.equal(domainOf("localhost:8809"), "localhost:8809");
  assert.equal(domainOf("http://127.0.0.1:3000/"), "127.0.0.1:3000");
});

test("anything that is not a website's address is refused", () => {
  for (const bad of ["", "   ", 42, null, "plotmap", "plot map.com", "ftp://plotmap.com", "javascript:alert(1)", "https://user:pw@plotmap.com", "plotmap.com:8443", "10.0.0.5", "http://[::1]/", "-bad.com", "a".repeat(400)]) {
    assert.equal(domainOf(bad), "refused", String(bad));
  }
});

test("a website is https, except one on your own computer", () => {
  assert.equal(originOf("plotmap.com"), "https://plotmap.com");
  assert.equal(originOf("localhost:8809"), "http://localhost:8809");
  assert.equal(defaultRedirectUri("plotmap.com"), "https://plotmap.com/signin/cardafin/back");
});

test("a return address must be on the website itself, exactly", () => {
  const good = (uri: string) => checkRedirectUri("plotmap.com", uri).ok;
  assert.ok(good("https://plotmap.com/signin/cardafin/back"));
  assert.ok(good("https://plotmap.com/cb?x=1"));
  for (const bad of [
    "http://plotmap.com/cb", // not https
    "https://plotmap.com.evil.example/cb",
    "https://evil.example/plotmap.com",
    "https://plotmap.com@evil.example/cb",
    "https://user:pw@plotmap.com/cb",
    "https://plotmap.com:8443/cb",
    "https://plotmap.com/cb#frag",
    "https://plotmap.com/cb#",
    "https://PLOTMAP.com/cb", // not in its plain form
    "https://plotmap.com/a/../cb",
    "https://plotmap.com\\@evil.example/",
    "//plotmap.com/cb",
    "/cb",
    "javascript:alert(1)",
    "",
  ]) {
    assert.equal(good(bad), false, bad);
  }
  assert.ok(checkRedirectUri("localhost:8809", "http://localhost:8809/back").ok);
  assert.equal(checkRedirectUri("localhost:8809", "http://localhost:9999/back").ok, false);
  assert.equal(checkRedirectUri("plotmap.com", 7).ok, false);
});

test("a callback address follows the same rule", () => {
  assert.ok(checkWebhookUrl("plotmap.com", "https://plotmap.com/hooks/cardafin").ok);
  assert.equal(checkWebhookUrl("plotmap.com", "https://internal.example/hooks").ok, false);
  assert.equal(checkWebhookUrl("plotmap.com", "http://169.254.169.254/latest/meta-data").ok, false);
});

test("scopes: openid is needed, nothing unknown, always in the same order", () => {
  assert.deepEqual(parseScope("openid"), ["openid"]);
  assert.deepEqual(parseScope("wallet  email openid profile"), ["openid", "profile", "email", "wallet"]);
  assert.equal(parseScope("profile email"), undefined);
  assert.equal(parseScope("openid admin"), undefined);
  assert.equal(parseScope(null), undefined);
});

test("amounts are exact, in the token's own decimals", () => {
  assert.equal(toSmallest("12.5", 6), "12500000");
  assert.equal(toSmallest(12.5, 6), "12500000");
  assert.equal(toSmallest("250", 0), "250");
  assert.equal(toSmallest("1.50", 1), "15");
  for (const bad of ["0", "0.0", "-1", "1e3", "1.2345678", "abc", "", " ", "1,5", null, {}, "1.5.2"]) assert.equal(toSmallest(bad, 6), undefined, String(bad));
  assert.equal(toSmallest("1.5", 0), undefined);
  assert.equal(fromSmallest("12500000", 6), "12.5");
  assert.equal(fromSmallest("250", 0), "250");
  assert.equal(fromSmallest("1000000", 6), "1");
});

test("usernames and short text from outside", () => {
  assert.equal(usernameOf("@Shop"), "shop");
  assert.equal(usernameOf("shop_2"), "shop_2");
  assert.equal(usernameOf("@sh op"), undefined);
  assert.equal(usernameOf(5), undefined);
  assert.equal(plainText("  Order 1042 ", 140), "Order 1042");
  assert.equal(plainText("", 140), null);
  assert.equal(plainText(undefined, 140), null);
  assert.equal(plainText("a\nb", 140), undefined);
  assert.equal(plainText("x".repeat(141), 140), undefined);
  assert.equal(plainText(5, 140), undefined);
});
