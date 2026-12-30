// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Random things, their hashes, and the two signatures this module makes:
// RS256 on an ID token and HMAC-SHA256 on a callback. Node's crypto only.
//
// Every secret this module hands out is 32 random bytes, so a plain SHA-256
// is the right hash for it (there is nothing to guess, so nothing to slow
// down), and every comparison of a secret or a signature is constant-time.

import { createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, timingSafeEqual, verify } from "node:crypto";

export const CLIENT_ID_PREFIX = "cfw_";
export const CLIENT_SECRET_PREFIX = "cfk_";
export const API_KEY_PREFIX = "cfa_";
export const CODE_PREFIX = "cfc_";
export const ACCESS_TOKEN_PREFIX = "cft_";
export const WEBHOOK_SECRET_PREFIX = "cfh_";

export const random = (prefix: string, bytes = 32): string => `${prefix}${randomBytes(bytes).toString("base64url")}`;

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** Constant-time: both sides are hashed first, so neither length nor content leaks. */
export function sameSecret(a: string, b: string): boolean {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
}

/** RFC 7636 S256: base64url(SHA-256(verifier)). */
export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

/** A PKCE verifier is 43 to 128 characters of [A-Za-z0-9-._~]. */
export const isPkceVerifier = (v: string): boolean => /^[A-Za-z0-9\-._~]{43,128}$/.test(v);
/** An S256 challenge is 43 base64url characters. */
export const isPkceChallenge = (v: string): boolean => /^[A-Za-z0-9_-]{43}$/.test(v);

// ---- signing keys and ID tokens ---------------------------------------

export type Jwk = Record<string, string>;
export type SigningKey = { kid: string; publicJwk: Jwk; privateJwk: Jwk };

export function newSigningKey(): SigningKey {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const kid = randomBytes(9).toString("base64url");
  const publicJwk = { ...(publicKey.export({ format: "jwk" }) as Jwk), kid, use: "sig", alg: "RS256" };
  return { kid, publicJwk, privateJwk: privateKey.export({ format: "jwk" }) as Jwk };
}

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signJwt(key: SigningKey, claims: Record<string, unknown>): string {
  const head = `${b64({ alg: "RS256", typ: "JWT", kid: key.kid })}.${b64(claims)}`;
  const signature = sign("sha256", Buffer.from(head), createPrivateKey({ key: key.privateJwk, format: "jwk" }));
  return `${head}.${signature.toString("base64url")}`;
}

/** Check a token against a set of public keys (a JWKS). The claims, or undefined. For tests and for the example shop's logic. */
export function verifyJwt(token: string, keys: readonly Jwk[]): Record<string, unknown> | undefined {
  const parts = token.split(".");
  if (parts.length !== 3) return undefined;
  try {
    const header = JSON.parse(Buffer.from(parts[0]!, "base64url").toString("utf8")) as { alg?: string; kid?: string };
    if (header.alg !== "RS256") return undefined;
    const jwk = keys.find((k) => k["kid"] === header.kid);
    if (!jwk) return undefined;
    const good = verify("sha256", Buffer.from(`${parts[0]}.${parts[1]}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(parts[2]!, "base64url"));
    return good ? (JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** OIDC at_hash: the left half of SHA-256 of the access token, base64url. */
export function atHash(accessToken: string): string {
  return createHash("sha256").update(accessToken).digest().subarray(0, 16).toString("base64url");
}

// ---- callbacks --------------------------------------------------------

/** The header value: "t=<unix seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>". */
export function signWebhook(secret: string, body: string, nowMs: number): string {
  const t = Math.floor(nowMs / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

/** What a receiving website does: recompute, compare in constant time, refuse an old timestamp. */
export function verifyWebhook(secret: string, body: string, header: string, nowMs: number, toleranceSeconds = 300): boolean {
  const parts = Object.fromEntries(header.split(",").map((p) => p.trim().split("=") as [string, string]));
  const t = Number(parts["t"]);
  if (!Number.isInteger(t) || typeof parts["v1"] !== "string" || Math.abs(nowMs / 1000 - t) > toleranceSeconds) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  const given = Buffer.from(parts["v1"], "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
