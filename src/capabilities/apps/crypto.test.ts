// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { atHash, isPkceChallenge, isPkceVerifier, newSigningKey, pkceChallenge, random, sameSecret, signJwt, signWebhook, verifyJwt, verifyWebhook } from "./crypto.ts";

test("PKCE S256, against the example in RFC 7636", () => {
  const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
  assert.equal(pkceChallenge(verifier), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  assert.ok(isPkceVerifier(verifier));
  assert.ok(isPkceChallenge(pkceChallenge(verifier)));
  assert.equal(isPkceVerifier("too-short"), false);
  assert.equal(isPkceVerifier(`${verifier}!`), false);
  assert.equal(isPkceChallenge("plain"), false);
});

test("an ID token verifies with its own public key and no other, and not when changed", () => {
  const key = newSigningKey();
  const other = newSigningKey();
  const token = signJwt(key, { sub: "acct_1", aud: "cfw_x" });
  assert.deepEqual(verifyJwt(token, [other.publicJwk, key.publicJwk]), { sub: "acct_1", aud: "cfw_x" });
  assert.equal(verifyJwt(token, [other.publicJwk]), undefined);
  const [head, body, sig] = token.split(".");
  const forged = `${head}.${Buffer.from(JSON.stringify({ sub: "acct_2", aud: "cfw_x" })).toString("base64url")}.${sig}`;
  assert.equal(verifyJwt(forged, [key.publicJwk]), undefined);
  const none = `${Buffer.from(JSON.stringify({ alg: "none", kid: key.kid })).toString("base64url")}.${body}.`;
  assert.equal(verifyJwt(none, [key.publicJwk]), undefined, "alg none is never accepted");
  assert.equal(verifyJwt("not a token", [key.publicJwk]), undefined);
  assert.equal(key.publicJwk["d"], undefined, "the published key has no private part");
  assert.equal(key.publicJwk["alg"], "RS256");
});

test("a callback signature: right secret and body only, and not an old one", () => {
  const secret = random("cfh_");
  const body = JSON.stringify({ type: "ping" });
  const now = 1_800_000_000_000;
  const header = signWebhook(secret, body, now);
  assert.match(header, /^t=1800000000,v1=[0-9a-f]{64}$/);
  assert.ok(verifyWebhook(secret, body, header, now));
  assert.equal(verifyWebhook(random("cfh_"), body, header, now), false);
  assert.equal(verifyWebhook(secret, `${body} `, header, now), false);
  assert.equal(verifyWebhook(secret, body, header, now + 301_000), false, "a replay five minutes on is refused");
  assert.equal(verifyWebhook(secret, body, "t=abc,v1=00", now), false);
  assert.equal(verifyWebhook(secret, body, "", now), false);
});

test("secrets compare by value; at_hash is the left half of the hash", () => {
  assert.ok(sameSecret("abc", "abc"));
  assert.equal(sameSecret("abc", "abd"), false);
  assert.equal(sameSecret("abc", "abcd"), false);
  assert.equal(atHash("x").length, 22);
  assert.notEqual(random("cfk_"), random("cfk_"));
  assert.match(random("cfk_"), /^cfk_[A-Za-z0-9_-]{43}$/);
});
