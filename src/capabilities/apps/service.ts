// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The websites module's rules: cardafin as an OpenID Connect provider
// (authorization code + PKCE), a person's own websites with their keys,
// payment requests, and signed callbacks.
//
// Rules this file keeps:
//   * a return address is used only if it is, character for character, one
//     the website's owner registered; until that is known, nothing is ever
//     redirected anywhere;
//   * a code is good once, for two minutes, for the website, return address
//     and PKCE challenge it was made for; shown twice, what it bought stops;
//   * a secret is compared in constant time and never logged; logs carry
//     ids and reasons only;
//   * a payment request is paid when cardafin's own record of a submitted
//     payment says so (the PaymentLookup port), never because a browser says so.

import { CardafinError, fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { AssetInfoReader } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { ChainExplorer } from "../../ports/explorer.ts";
import type { DataSignature, IdentityVerifier } from "../../ports/identity.ts";
import type { RateLimiter } from "../../ports/limits.ts";
import type { Logger } from "../../ports/logger.ts";
import type { PaymentLookup } from "../../ports/payments.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { AccountLinkStore, LinkedAccount, Session } from "../../ports/sessions.ts";
import {
  ACCESS_TOKEN_PREFIX,
  API_KEY_PREFIX,
  atHash,
  CLIENT_ID_PREFIX,
  CLIENT_SECRET_PREFIX,
  CODE_PREFIX,
  isPkceChallenge,
  isPkceVerifier,
  newSigningKey,
  pkceChallenge,
  random,
  sameSecret,
  sha256Hex,
  signJwt,
  signWebhook,
  WEBHOOK_SECRET_PREFIX,
} from "./crypto.ts";
import type { Jwk, SigningKey } from "./crypto.ts";
import type { Scope } from "./rules.ts";
import { checkRedirectUri, checkWebhookUrl, defaultRedirectUri, fromSmallest, originOf, parseDomain, parseScope, plainText, SCOPES, toSmallest, usernameOf } from "./rules.ts";
import type { ClientRecord, DeliveryRecord, PayRequestRecord, SqlAppsStore } from "./store.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";

export const CODE_TTL_MS = 2 * 60 * 1000;
export const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
export const ID_TOKEN_TTL_MS = 10 * 60 * 1000;
export const KEY_ROTATE_MS = 90 * 24 * 3600 * 1000;
/** A retired key stays in the published set this long, so tokens it signed can still be checked. */
export const KEY_KEEP_MS = 24 * 3600 * 1000;
export const MAX_SITES = 20;
export const MAX_REDIRECTS = 10;
export const MAX_API_KEYS = 10;
export const WIDGET_REQUEST_TTL_MS = 60 * 60 * 1000;
export const API_REQUEST_TTL_MS = 24 * 60 * 60 * 1000;
/** After a failed delivery: wait this long before try 2, 3, 4, 5, 6. Then it is given up. */
export const RETRY_AFTER_MS: readonly number[] = [30_000, 120_000, 600_000, 3_600_000, 21_600_000];
export const DELIVERY_TIMEOUT_MS = 5000;

export const EVENTS = ["payment.received", "payment.confirmed", "signin", "ping"] as const;
export type EventType = (typeof EVENTS)[number];

/** Makes the HTTP request of one delivery. Resolves with the status; rejects if nothing answered. */
export type WebhookSender = (req: { url: string; headers: Record<string, string>; body: string; timeoutMs: number }) => Promise<{ status: number }>;

export type AppsDeps = {
  store: SqlAppsStore;
  accounts: AccountLinkStore;
  clock: Clock;
  network: Network;
  log: Logger;
  people?: PeopleDirectory;
  identity?: IdentityVerifier;
  assets?: AssetInfoReader;
  explorer?: ChainExplorer;
  payments?: PaymentLookup;
  /** Where tries and requests are counted. The servers pass the database's; without one (a unit test) the count is this process's own. */
  limits?: RateLimiter;
};

/** An OAuth error, as the token and userinfo endpoints answer it. */
export type OAuthAnswer = { status: number; body: Record<string, unknown>; headers?: Record<string, string> };

export type AuthRequest = {
  client: ClientRecord;
  redirectUri: string;
  scopes: Scope[];
  state: string | null;
  nonce: string | null;
  codeChallenge: string;
  prompt: string | null;
  /** The website asked for a fresh signature from the wallet (prove=wallet). */
  proveWallet: boolean;
};

export type AuthCheck =
  /** Nothing can be trusted about where to send the person: show a page, redirect nowhere. */
  | { kind: "page"; reason: "unknown-website" | "wrong-return-address" | "bad-request"; message: string }
  /** The website and return address are good; the rest is not. The website is told. */
  | { kind: "back"; redirectUri: string; error: string; description: string; state: string | null }
  | { kind: "ok"; request: AuthRequest };

export type SiteView = {
  domain: string;
  id: string;
  secretHint: string;
  finished: boolean;
  people: number;
  createdAt: number;
  firstSigninAt: number | null;
};

export type PayView = {
  id: string;
  to: string;
  displayName: string | null;
  amount: string;
  unit: string;
  quantity: string;
  ticker: string;
  decimals: number;
  note: string | null;
  reference: string | null;
  status: PayRequestRecord["status"];
  /** The website that asked, when it is one of the payee's own; null otherwise. */
  website: string | null;
  txHash: string | null;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
  confirmedAt: number | null;
};

const ADA = { ticker: "ADA", decimals: 6 };
const backUrl = (redirectUri: string, params: Record<string, string | null>): string => {
  const url = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== null) url.searchParams.set(k, v);
  return url.href;
};
const bad = (message: string, details?: Record<string, unknown>) => fail("INVALID_REQUEST", message, details);
const oauthError = (status: number, error: string, description: string, headers?: Record<string, string>): OAuthAnswer => ({
  status,
  body: { error, error_description: description },
  ...(headers ? { headers } : {}),
});

export class AppsService {
  readonly #d: AppsDeps;
  readonly #limits: RateLimiter;
  #send: WebhookSender | undefined;
  #pumping: Promise<void> | undefined;

  constructor(deps: AppsDeps) {
    this.#d = deps;
    this.#limits = deps.limits ?? new MemoryRateLimiter();
  }

  /** True if `key` may go again: fewer than `max` in its window. Counts this one, in the database when the server gave one. */
  #allow(key: string, max: number, windowMs: number, now: number): Promise<boolean> {
    return this.#limits.take(`apps:${key}`, max, windowMs, now);
  }

  /** Given by whoever runs the server: how a callback leaves the building. Without one, deliveries wait. */
  setSender(send: WebhookSender): void {
    this.#send = send;
  }

  get #now(): number {
    return this.#d.clock.now();
  }

  // ==== signing keys =======================================================

  /** The key that signs now: made on first use, replaced when it is 90 days old. */
  async signingKey(): Promise<SigningKey> {
    const now = this.#now;
    const active = (await this.#d.store.signingKeys()).find((k) => k.retiredAt === null);
    if (active && active.privateJwk !== null && now - active.createdAt < KEY_ROTATE_MS) return { kid: active.kid, publicJwk: active.publicJwk, privateJwk: active.privateJwk };
    // Sealed with a key this server no longer has: it cannot sign, so a new one takes over (and the old one stays published for its day).
    if (active && active.privateJwk === null) this.#d.log.error("websites: the signing key cannot be opened with this server's secret key; making a new one", { kid: active.kid });
    return this.rotateSigningKey();
  }

  /** A new key signs from now on. The old one stays published for a day, then is forgotten. */
  async rotateSigningKey(): Promise<SigningKey> {
    const now = this.#now;
    const key = newSigningKey();
    await this.#d.store.addSigningKey(key, now);
    await this.#d.store.retireSigningKeys(key.kid, now);
    await this.#d.store.dropSigningKeys(now - KEY_KEEP_MS);
    this.#d.log.info("websites: a new signing key", { kid: key.kid });
    return key;
  }

  /** The public halves, for /oauth/jwks. */
  async jwks(): Promise<{ keys: Jwk[] }> {
    await this.signingKey();
    const now = this.#now;
    const keys = (await this.#d.store.signingKeys()).filter((k) => k.retiredAt === null || k.retiredAt > now - KEY_KEEP_MS);
    return { keys: keys.map((k) => k.publicJwk) };
  }

  discovery(issuer: string): Record<string, unknown> {
    return {
      issuer,
      authorization_endpoint: `${issuer}/oauth/authorize`,
      token_endpoint: `${issuer}/oauth/token`,
      userinfo_endpoint: `${issuer}/oauth/userinfo`,
      jwks_uri: `${issuer}/oauth/jwks`,
      scopes_supported: [...SCOPES],
      response_types_supported: ["code"],
      response_modes_supported: ["query"],
      grant_types_supported: ["authorization_code"],
      subject_types_supported: ["public"],
      id_token_signing_alg_values_supported: ["RS256"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
      code_challenge_methods_supported: ["S256"],
      claims_supported: ["sub", "iss", "aud", "exp", "iat", "auth_time", "nonce", "at_hash", "amr", "preferred_username", "name", "profile", "email", "email_verified", "wallet"],
    };
  }

  // ==== the authorize request ==============================================

  /** Read an authorization request. The website and its return address are settled first; only then is anyone sent back. */
  async checkAuthorize(q: URLSearchParams): Promise<AuthCheck> {
    const page = (reason: "unknown-website" | "wrong-return-address" | "bad-request", message: string): AuthCheck => ({ kind: "page", reason, message });
    for (const key of ["client_id", "redirect_uri", "response_type", "scope", "state", "nonce", "code_challenge", "code_challenge_method", "prompt", "prove"]) {
      if (q.getAll(key).length > 1) return page("bad-request", `"${key}" was sent more than once.`);
    }
    const clientId = q.get("client_id") ?? "";
    const client = clientId.startsWith(CLIENT_ID_PREFIX) && clientId.length <= 80 ? await this.#d.store.client(clientId) : undefined;
    if (!client) return page("unknown-website", "cardafin does not know this website.");
    const redirectUri = q.get("redirect_uri") ?? "";
    if (!client.redirectUris.includes(redirectUri)) {
      return page("wrong-return-address", `${client.domain} asked to send you somewhere its owner has not listed.`);
    }

    const state = q.get("state");
    const back = (error: string, description: string): AuthCheck => ({ kind: "back", redirectUri, error, description, state: state !== null && state.length <= 512 ? state : null });
    if (state !== null && state.length > 512) return back("invalid_request", "state is too long");
    if (q.has("request") || q.has("request_uri")) return back("request_not_supported", "request objects are not supported");
    if (q.get("response_type") !== "code") return back("unsupported_response_type", "only response_type=code is supported");
    if ((q.get("response_mode") ?? "query") !== "query") return back("invalid_request", "only response_mode=query is supported");
    const scopes = parseScope(q.get("scope"));
    if (!scopes) return back("invalid_scope", `scope must include openid and only ${SCOPES.join(", ")}`);
    const codeChallenge = q.get("code_challenge") ?? "";
    if (codeChallenge === "") return back("invalid_request", "PKCE is required: send code_challenge and code_challenge_method=S256");
    if (q.get("code_challenge_method") !== "S256" || !isPkceChallenge(codeChallenge)) {
      return back("invalid_request", "code_challenge_method must be S256, with a 43-character challenge");
    }
    const nonce = q.get("nonce");
    if (nonce !== null && nonce.length > 255) return back("invalid_request", "nonce is too long");
    const prove = q.get("prove");
    if (prove !== null && prove !== "wallet") return back("invalid_request", "prove can only be wallet");
    if (prove === "wallet" && !scopes.includes("wallet")) return back("invalid_scope", "prove=wallet needs the wallet scope");
    return { kind: "ok", request: { client, redirectUri, scopes, state, nonce, codeChallenge, prompt: q.get("prompt"), proveWallet: prove === "wallet" } };
  }

  /** A redirect back to the website with an error, as OAuth words it. */
  errorRedirect(check: Extract<AuthCheck, { kind: "back" }>): string {
    return backUrl(check.redirectUri, { error: check.error, error_description: check.description, state: check.state });
  }

  /** What the consent page shows: which website, and what it will learn. */
  async consentView(session: Session, q: URLSearchParams): Promise<Result<Record<string, unknown>>> {
    const check = await this.checkAuthorize(q);
    if (check.kind === "page") return bad(check.message, { reason: check.reason });
    if (check.kind === "back") return ok({ redirect: this.errorRedirect(check) });
    const { client, scopes, proveWallet } = check.request;
    const account = await this.#d.accounts.get(session.accountId);
    const person = await this.#d.people?.get(session.accountId);
    const wallets = this.#walletsOf(account);
    const grant = await this.#d.store.grant(client.id, session.accountId);
    return ok({
      website: client.domain,
      scopes,
      username: person?.username ?? null,
      displayName: person?.displayName ?? null,
      email: scopes.includes("email") ? (this.#emailOf(account) ?? null) : null,
      wallets: wallets.map((w) => ({ rewardAddress: w.rewardAddress, label: w.label ?? null })),
      wallet: grant?.wallet && wallets.some((w) => w.rewardAddress === grant.wallet) ? grant.wallet : (wallets[0]?.rewardAddress ?? null),
      proveWallet,
      before: Boolean(grant),
      needs: !person?.username ? "username" : wallets.length === 0 ? "wallet" : null,
    });
  }

  /**
   * The person's answer. "Not now" sends them back with access_denied. Yes
   * makes the code: single use, two minutes, bound to the website, the
   * return address and the PKCE challenge.
   */
  async consent(
    session: Session,
    q: URLSearchParams,
    answer: { allow: boolean; wallet?: string; proof?: { nonce: string; domain: string; signature: DataSignature } },
  ): Promise<Result<{ redirect: string }>> {
    const check = await this.checkAuthorize(q);
    if (check.kind === "page") return bad(check.message, { reason: check.reason });
    if (check.kind === "back") return ok({ redirect: this.errorRedirect(check) });
    const { client, redirectUri, scopes, state, nonce, codeChallenge, proveWallet } = check.request;
    if (!answer.allow) {
      this.#d.log.info("websites: sign-in declined", { client: client.id });
      return ok({ redirect: backUrl(redirectUri, { error: "access_denied", error_description: "the person said not now", state }) });
    }
    const now = this.#now;
    const account = await this.#d.accounts.get(session.accountId);
    const person = await this.#d.people?.get(session.accountId);
    if (!person?.username) return bad("choose a username first", { reason: "no-username" });
    const wallets = this.#walletsOf(account);
    // The owner's rule: signing in with cardafin means the person has a wallet.
    if (wallets.length === 0) return bad("add a wallet first: signing in with cardafin means you have one", { reason: "no-wallet" });

    let wallet: string | null = null;
    let walletProvenAt: number | null = null;
    if (scopes.includes("wallet")) {
      const chosen = wallets.find((w) => w.rewardAddress === (answer.wallet ?? wallets[0]!.rewardAddress));
      if (!chosen) return bad("that is not one of your wallets", { reason: "not-your-wallet", field: "wallet" });
      wallet = chosen.rewardAddress;
      walletProvenAt = chosen.linkedAt;
      if (proveWallet) {
        if (!answer.proof || !this.#d.identity) return bad("this website asks your wallet to sign: sign with the wallet you chose", { reason: "proof-needed" });
        const verified = await this.#d.identity.verify({ signature: answer.proof.signature, expectedDomain: answer.proof.domain, network: this.#d.network, now, nonce: answer.proof.nonce });
        if (!verified.ok) return verified;
        if (verified.value.nonce !== answer.proof.nonce || verified.value.purpose !== "proof-of-holding" || verified.value.rewardAddress !== wallet) {
          return fail("INVALID_SIGNATURE", "that signature is not from the wallet you chose", { reason: "wrong-proof" });
        }
        walletProvenAt = now;
      }
    }

    const code = random(CODE_PREFIX);
    await this.#d.store.addCode({
      codeHash: sha256Hex(code),
      clientId: client.id,
      accountId: session.accountId,
      redirectUri,
      scope: scopes.join(" "),
      codeChallenge,
      nonce,
      wallet,
      walletProvenAt: proveWallet ? walletProvenAt : null,
      authTime: session.issuedAt,
      expiresAt: now + CODE_TTL_MS,
    });
    await this.#d.store.saveGrant({ clientId: client.id, accountId: session.accountId, scope: scopes.join(" "), wallet }, now);
    this.#d.log.info("websites: sign-in allowed", { client: client.id, scope: scopes.join(" ") });
    return ok({ redirect: backUrl(redirectUri, { code, state }) });
  }

  #walletsOf(account: LinkedAccount | undefined): { rewardAddress: string; label?: string; linkedAt: number }[] {
    return (account?.credentials ?? []).flatMap((c) => (c.ref.kind === "wallet" ? [{ rewardAddress: c.ref.rewardAddress, ...(c.label ? { label: c.label } : {}), linkedAt: c.linkedAt }] : []));
  }

  #emailOf(account: LinkedAccount | undefined): string | undefined {
    for (const c of account?.credentials ?? []) if (c.ref.kind === "email") return c.ref.email;
    return undefined;
  }

  // ==== the token endpoint =================================================

  /**
   * Trade a code for tokens. `basic` is the Authorization header's id and
   * secret, when the website sent them that way. Every refusal says as
   * little as OAuth allows.
   */
  async token(form: URLSearchParams, basic: { id: string; secret: string } | undefined, issuer: string, ip: string): Promise<OAuthAnswer> {
    const now = this.#now;
    const noStore = { "cache-control": "no-store", pragma: "no-cache" };
    const refuse = (status: number, error: string, description: string, extra: Record<string, string> = {}) => oauthError(status, error, description, { ...noStore, ...extra });
    for (const key of ["grant_type", "code", "redirect_uri", "client_id", "client_secret", "code_verifier"]) {
      if (form.getAll(key).length > 1) return refuse(400, "invalid_request", `"${key}" was sent more than once`);
    }

    // Who is asking: the header or the form, never both.
    const posted = form.has("client_secret") ? { id: form.get("client_id") ?? "", secret: form.get("client_secret") ?? "" } : undefined;
    if (basic && posted) return refuse(400, "invalid_request", "send the secret one way: the Authorization header or the form");
    const creds = basic ?? posted;
    const challenge: Record<string, string> = basic ? { "www-authenticate": 'Basic realm="cardafin", charset="UTF-8"' } : {};
    if (!creds) return refuse(401, "invalid_client", "the website's id and secret are missing", challenge);
    if (!(await this.#allow(`token:${ip}:${creds.id.slice(0, 80)}`, 20, 60_000, now))) return refuse(429, "slow_down", "too many tries: wait a minute");
    const client = creds.id.startsWith(CLIENT_ID_PREFIX) && creds.id.length <= 80 ? await this.#d.store.client(creds.id) : undefined;
    // Compared even when the website is unknown, so the answer takes as long either way.
    const good = sameSecret(sha256Hex(creds.secret), client?.secretHash ?? sha256Hex("no such website")) && client !== undefined;
    if (!good || !client) {
      // Nothing the caller typed is logged: an id field can hold a secret by mistake.
      this.#d.log.info("websites: token refused", { reason: "wrong-secret", knownWebsite: client !== undefined });
      return refuse(401, "invalid_client", "that id and secret do not match a website", challenge);
    }
    if (form.get("grant_type") !== "authorization_code") return refuse(400, "unsupported_grant_type", "only grant_type=authorization_code is supported");

    const invalid = (reason: string) => {
      this.#d.log.info("websites: token refused", { reason, client: client.id });
      return refuse(400, "invalid_grant", "that code cannot be used");
    };
    const presented = form.get("code") ?? "";
    if (presented === "" || presented.length > 200) return refuse(400, "invalid_request", "code is missing");
    const codeHash = sha256Hex(presented);
    const code = await this.#d.store.code(codeHash);
    if (!code || code.clientId !== client.id) return invalid("unknown-code");
    if (code.usedAt !== null) {
      // Shown twice: somebody else has it. What it bought stops working.
      await this.#d.store.dropTokensOfCode(codeHash);
      return invalid("reused-code");
    }
    if (code.expiresAt <= now) return invalid("expired-code");
    if (form.get("redirect_uri") !== code.redirectUri) return invalid("wrong-redirect");
    const verifier = form.get("code_verifier") ?? "";
    if (verifier === "") return refuse(400, "invalid_request", "PKCE is required: send code_verifier");
    if (!isPkceVerifier(verifier) || !sameSecret(pkceChallenge(verifier), code.codeChallenge)) return invalid("wrong-verifier");
    const used = await this.#d.store.useCode(codeHash, now);
    if (!used) {
      await this.#d.store.dropTokensOfCode(codeHash);
      return invalid("reused-code");
    }
    // "Stop" pressed between yes and now: the code is worth nothing.
    if (!(await this.#d.store.grant(client.id, code.accountId))) return invalid("stopped");

    const scopes = (parseScope(code.scope) ?? ["openid"]) as Scope[];
    const accessToken = random(ACCESS_TOKEN_PREFIX);
    await this.#d.store.addToken({ tokenHash: sha256Hex(accessToken), clientId: client.id, accountId: code.accountId, codeHash, scope: code.scope, wallet: code.wallet, expiresAt: now + ACCESS_TOKEN_TTL_MS });
    const claims = await this.#claims(code.accountId, scopes, code.wallet, code.walletProvenAt, issuer);
    const idToken = signJwt(await this.signingKey(), {
      iss: issuer,
      sub: code.accountId,
      aud: client.id,
      iat: Math.floor(now / 1000),
      exp: Math.floor((now + ID_TOKEN_TTL_MS) / 1000),
      auth_time: Math.floor(code.authTime / 1000),
      ...(code.nonce !== null ? { nonce: code.nonce } : {}),
      at_hash: atHash(accessToken),
      ...(code.walletProvenAt !== null ? { amr: ["wallet"] } : {}),
      ...claims,
    });
    await this.#d.store.saveGrant({ clientId: client.id, accountId: code.accountId, scope: code.scope, wallet: code.wallet }, now);
    await this.#d.store.markSignedIn(client.id, now);
    this.#d.log.info("websites: signed in", { client: client.id });
    await this.emit(client, "signin", { sub: code.accountId, username: claims["preferred_username"] ?? null, scope: code.scope });
    return { status: 200, headers: noStore, body: { access_token: accessToken, token_type: "Bearer", expires_in: ACCESS_TOKEN_TTL_MS / 1000, scope: code.scope, id_token: idToken } };
  }

  /** What a website may know about the person behind an access token. */
  async userinfo(bearer: string | undefined, issuer: string): Promise<OAuthAnswer> {
    const refuse = (description: string) => oauthError(401, "invalid_token", description, { "www-authenticate": `Bearer error="invalid_token", error_description="${description}"`, "cache-control": "no-store" });
    if (!bearer || !bearer.startsWith(ACCESS_TOKEN_PREFIX) || bearer.length > 200) return refuse("an access token is needed");
    const token = await this.#d.store.token(sha256Hex(bearer));
    if (!token || token.expiresAt <= this.#now) return refuse("that token is not good any more");
    const scopes = (parseScope(token.scope) ?? ["openid"]) as Scope[];
    return { status: 200, headers: { "cache-control": "no-store" }, body: { sub: token.accountId, ...(await this.#claims(token.accountId, scopes, token.wallet, null, issuer)) } };
  }

  async #claims(accountId: string, scopes: readonly Scope[], wallet: string | null, provenAt: number | null, issuer: string): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {};
    const account = scopes.includes("email") || scopes.includes("wallet") ? await this.#d.accounts.get(accountId) : undefined;
    if (scopes.includes("profile")) {
      const person = await this.#d.people?.get(accountId);
      if (person?.username) {
        out["preferred_username"] = person.username;
        out["profile"] = `${issuer}/@${person.username}`;
        if (person.displayName) out["name"] = person.displayName;
      }
    }
    if (scopes.includes("email")) {
      const email = this.#emailOf(account);
      if (email) {
        out["email"] = email;
        out["email_verified"] = true;
      }
    }
    if (scopes.includes("wallet") && wallet) {
      const linked = this.#walletsOf(account).find((w) => w.rewardAddress === wallet);
      // A wallet taken off the profile since is not passed on.
      if (linked) out["wallet"] = { stake_address: wallet, network: this.#d.network, proven_at: Math.floor((provenAt ?? linked.linkedAt) / 1000) };
    }
    return out;
  }

  // ==== websites you use ===================================================

  async used(accountId: string): Promise<{ websites: Record<string, unknown>[] }> {
    const grants = await this.#d.store.grantsOf(accountId);
    return {
      websites: grants.map((g) => ({ id: g.clientId, domain: g.domain, scopes: g.scope.split(" "), wallet: g.wallet, since: g.createdAt, lastUsedAt: g.lastUsedAt })),
    };
  }

  async stop(accountId: string, clientId: unknown): Promise<Result<{ stopped: boolean }>> {
    if (typeof clientId !== "string") return bad("say which website", { field: "id" });
    const stopped = await this.#d.store.revokeGrant(clientId, accountId);
    if (stopped) this.#d.log.info("websites: stopped", { client: clientId });
    return ok({ stopped });
  }

  // ==== your own websites ==================================================

  async #view(c: ClientRecord): Promise<SiteView> {
    return { domain: c.domain, id: c.id, secretHint: c.secretHint, finished: c.firstSigninAt !== null, people: await this.#d.store.countGrants(c.id), createdAt: c.createdAt, firstSigninAt: c.firstSigninAt };
  }

  async sites(ownerId: string): Promise<{ websites: SiteView[]; unfinished: number }> {
    const websites = await Promise.all((await this.#d.store.clientsOf(ownerId)).map((c) => this.#view(c)));
    return { websites, unfinished: websites.filter((w) => !w.finished).length };
  }

  /** Add a website by its address. The secret is in this answer and nowhere else, ever. */
  async addSite(ownerId: string, address: unknown): Promise<Result<SiteView & { secret: string }>> {
    const domain = parseDomain(address);
    if (!domain.ok) return domain;
    if ((await this.#d.store.clientsOf(ownerId)).length >= MAX_SITES) return bad(`a profile can have ${MAX_SITES} websites`, { reason: "too-many" });
    const secret = random(CLIENT_SECRET_PREFIX);
    const created = await this.#d.store.createClient({
      id: random(CLIENT_ID_PREFIX, 12),
      ownerId,
      domain: domain.value,
      secretHash: sha256Hex(secret),
      secretHint: secret.slice(-4),
      redirectUris: [defaultRedirectUri(domain.value)],
      createdAt: this.#now,
    });
    if (!created) return fail("CONFLICT", "you already added that website", { reason: "exists", domain: domain.value });
    this.#d.log.info("websites: added", { client: created.id, domain: created.domain });
    return ok({ ...(await this.#view(created)), secret });
  }

  async #own(ownerId: string, domain: unknown): Promise<Result<ClientRecord>> {
    const client = typeof domain === "string" ? await this.#d.store.clientOf(ownerId, domain) : undefined;
    return client ? ok(client) : fail("INVALID_REQUEST", "you have no website with that address", { reason: "not-found", field: "domain" });
  }

  async site(ownerId: string, domain: unknown): Promise<Result<Record<string, unknown>>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    const c = own.value;
    const keys = await this.#d.store.apiKeysOf(c.id);
    return ok({
      ...(await this.#view(c)),
      origin: originOf(c.domain),
      redirectUris: c.redirectUris,
      callback: c.webhookUrl ? { url: c.webhookUrl, secretHint: (c.webhookSecret ?? "").slice(-4) } : null,
      keys: keys.map((k) => ({ id: k.id, name: k.name, hint: k.keyHint, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt })),
      events: EVENTS.filter((e) => e !== "ping"),
    });
  }

  /** A new secret; the old one stops working at once. Shown once. */
  async newSecret(ownerId: string, domain: unknown): Promise<Result<{ secret: string; secretHint: string }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    const secret = random(CLIENT_SECRET_PREFIX);
    await this.#d.store.setSecret(own.value.id, sha256Hex(secret), secret.slice(-4));
    this.#d.log.info("websites: new secret", { client: own.value.id });
    return ok({ secret, secretHint: secret.slice(-4) });
  }

  async setRedirects(ownerId: string, domain: unknown, uris: unknown): Promise<Result<{ redirectUris: string[] }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    if (!Array.isArray(uris) || uris.length === 0 || uris.length > MAX_REDIRECTS) return bad(`give 1 to ${MAX_REDIRECTS} return addresses`, { field: "redirectUris" });
    const checked: string[] = [];
    for (const uri of uris) {
      const one = checkRedirectUri(own.value.domain, uri);
      if (!one.ok) return one;
      if (!checked.includes(one.value)) checked.push(one.value);
    }
    await this.#d.store.setRedirectUris(own.value.id, checked);
    return ok({ redirectUris: checked });
  }

  async removeSite(ownerId: string, domain: unknown): Promise<Result<{ removed: true }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    await this.#d.store.removeClient(own.value.id);
    this.#d.log.info("websites: removed", { client: own.value.id });
    return ok({ removed: true });
  }

  // ---- API keys ----------------------------------------------------------

  /** A key for the website's server. Shown once. */
  async addKey(ownerId: string, domain: unknown, name: unknown): Promise<Result<{ id: string; name: string; key: string; hint: string }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    const label = plainText(name, 40);
    if (!label) return bad("give the key a name, up to 40 characters", { field: "name" });
    if ((await this.#d.store.apiKeysOf(own.value.id)).length >= MAX_API_KEYS) return bad(`a website can have ${MAX_API_KEYS} keys: remove one first`, { reason: "too-many" });
    const key = random(API_KEY_PREFIX);
    const id = random("key_", 9);
    await this.#d.store.addApiKey({ id, clientId: own.value.id, name: label, keyHash: sha256Hex(key), keyHint: key.slice(-4), createdAt: this.#now });
    this.#d.log.info("websites: API key made", { client: own.value.id, key: id });
    return ok({ id, name: label, key, hint: key.slice(-4) });
  }

  async revokeKey(ownerId: string, domain: unknown, id: unknown): Promise<Result<{ revoked: boolean }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    if (typeof id !== "string") return bad("say which key", { field: "id" });
    const revoked = await this.#d.store.revokeApiKey(own.value.id, id, this.#now);
    if (revoked) this.#d.log.info("websites: API key revoked", { client: own.value.id, key: id });
    return ok({ revoked });
  }

  /** The website an API key belongs to; undefined for anything that is not a working key. */
  async siteOfKey(bearer: string | undefined, ip: string): Promise<{ client: ClientRecord } | { refused: "missing" | "wrong" | "slow" }> {
    const now = this.#now;
    if (!bearer) return { refused: "missing" };
    if (!(await this.#allow(`key:${ip}`, 600, 60_000, now))) return { refused: "slow" };
    if (!bearer.startsWith(API_KEY_PREFIX) || bearer.length > 200) return { refused: "wrong" };
    const hash = sha256Hex(bearer);
    const key = await this.#d.store.apiKeyByHash(hash);
    if (!key || !sameSecret(key.keyHash, hash)) {
      // Wrong keys from one place are counted on their own, much more tightly.
      if (!(await this.#allow(`key-wrong:${ip}`, 20, 60_000, now))) return { refused: "slow" };
      return { refused: "wrong" };
    }
    const client = await this.#d.store.client(key.clientId);
    if (!client) return { refused: "wrong" };
    await this.#d.store.touchApiKey(key.id, now);
    return { client };
  }

  /** A person as anyone may see them: for a website's server looking up a @username. */
  async publicProfile(input: unknown, issuer: string): Promise<{ username: string; displayName: string | null; url: string } | undefined> {
    const username = usernameOf(input);
    const person = username ? await this.#d.people?.byUsername(username) : undefined;
    return person ? { username: person.username, displayName: person.displayName, url: `${issuer}/@${person.username}` } : undefined;
  }

  // ---- callbacks ---------------------------------------------------------

  /** Set, change or remove (null) the callback address. A signing secret is made the first time, or when asked. */
  async setCallback(ownerId: string, domain: unknown, url: unknown, newSecret = false): Promise<Result<{ url: string | null; secret?: string }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    const c = own.value;
    if (url === null || url === "") {
      await this.#d.store.setWebhook(c.id, null, null);
      return ok({ url: null });
    }
    const checked = checkWebhookUrl(c.domain, url);
    if (!checked.ok) return checked;
    const fresh = newSecret || !c.webhookSecret;
    const secret = fresh ? random(WEBHOOK_SECRET_PREFIX) : c.webhookSecret!;
    await this.#d.store.setWebhook(c.id, checked.value, secret);
    this.#d.log.info("websites: callback set", { client: c.id, newSecret: fresh });
    return ok({ url: checked.value, ...(fresh ? { secret } : {}) });
  }

  async deliveries(ownerId: string, domain: unknown): Promise<Result<{ deliveries: Record<string, unknown>[] }>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    return ok({ deliveries: (await this.#d.store.deliveriesOf(own.value.id, 30)).map(deliveryView) });
  }

  /** "Send a test event": a ping, tried now, and the result. */
  async testCallback(ownerId: string, domain: unknown): Promise<Result<Record<string, unknown>>> {
    const own = await this.#own(ownerId, domain);
    if (!own.ok) return own;
    if (!own.value.webhookUrl) return bad("add a callback address first", { reason: "no-callback" });
    if (!(await this.#allow(`ping:${own.value.id}`, 10, 60_000, this.#now))) return fail("RATE_LIMITED", "that is a lot of test events: wait a minute");
    const queued = await this.emit(own.value, "ping", { message: "A test event from cardafin." }, { now: false });
    if (!queued) return bad("add a callback address first", { reason: "no-callback" });
    await this.#attempt(queued.id);
    return ok(deliveryView((await this.#d.store.delivery(queued.id)) ?? queued));
  }

  /** Queue an event for a website's callback, if it has one. Signed and sent by the pump. */
  async emit(client: ClientRecord, type: EventType, data: Record<string, unknown>, opts: { now?: boolean } = {}): Promise<DeliveryRecord | undefined> {
    if (!client.webhookUrl || !client.webhookSecret) return undefined;
    const now = this.#now;
    const id = random("evt_", 12);
    const payload = JSON.stringify({ id, type, created: Math.floor(now / 1000), website: client.domain, data });
    const queued = await this.#d.store.addDelivery({ id, clientId: client.id, event: type, url: client.webhookUrl, payload, createdAt: now });
    if (opts.now !== false) void this.pump().catch((error) => this.#d.log.error("websites: pump failed", { error: error instanceof Error ? error.message : String(error) }));
    return queued;
  }

  /** One try of one delivery. */
  async #attempt(id: string): Promise<void> {
    const now = this.#now;
    const d = await this.#d.store.claimDelivery(id, now, now + DELIVERY_TIMEOUT_MS * 4);
    if (!d) return;
    const client = await this.#d.store.client(d.clientId);
    let responseStatus: number | null = null;
    let error: string | null = null;
    if (!client?.webhookSecret || client.webhookUrl !== d.url) {
      // The owner changed or removed the address since: this one is not sent anywhere.
      await this.#d.store.finishDelivery(d.id, { status: "failed", nextAttemptAt: null, responseStatus: null, error: "the callback address changed", at: now });
      return;
    }
    if (!this.#send) {
      error = "this server cannot send callbacks";
    } else {
      try {
        const answer = await this.#send({
          url: d.url,
          timeoutMs: DELIVERY_TIMEOUT_MS,
          body: d.payload,
          headers: {
            "content-type": "application/json",
            "user-agent": "cardafin-callbacks/1",
            "cardafin-event": d.event,
            "cardafin-delivery": d.id,
            "cardafin-signature": signWebhook(client.webhookSecret, d.payload, now),
          },
        });
        responseStatus = answer.status;
        if (answer.status < 200 || answer.status > 299) error = `answered ${answer.status}`;
      } catch (e) {
        error = (e instanceof Error ? e.message : String(e)).slice(0, 200);
      }
    }
    const after = this.#now;
    if (error === null) {
      await this.#d.store.finishDelivery(d.id, { status: "delivered", nextAttemptAt: null, responseStatus, error: null, at: after });
      return;
    }
    const wait = RETRY_AFTER_MS[d.attempts - 1];
    await this.#d.store.finishDelivery(d.id, wait === undefined
      ? { status: "failed", nextAttemptAt: null, responseStatus, error, at: after }
      : { status: "waiting", nextAttemptAt: after + wait, responseStatus, error, at: after });
    this.#d.log.info("websites: delivery failed", { delivery: d.id, attempt: d.attempts, final: wait === undefined });
  }

  /**
   * The housekeeping, run every few seconds and after every event: send what
   * is due, see whether paid requests are in a block yet, expire old ones.
   * One at a time: a second call waits for the first.
   */
  async pump(): Promise<void> {
    if (this.#pumping) return this.#pumping;
    this.#pumping = (async () => {
      try {
        const now = this.#now;
        await this.#d.store.expirePayRequests(now);
        for (const p of await this.#d.store.unconfirmed(50)) await this.#confirm(p);
        for (let round = 0; round < 5; round += 1) {
          const due = await this.#d.store.dueDeliveries(this.#now, 20);
          if (due.length === 0) break;
          await Promise.all(due.map((d) => this.#attempt(d.id)));
        }
      } finally {
        this.#pumping = undefined;
      }
    })();
    return this.#pumping;
  }

  /** Now and then: forget what has run out. */
  async sweep(): Promise<void> {
    const now = this.#now;
    await this.#d.store.sweep(now);
    await this.#limits.sweep(now);
    await this.#d.store.pruneDeliveries(now - 30 * 24 * 3600 * 1000);
  }

  // ==== payment requests ===================================================

  async #asset(unit: string): Promise<{ ticker: string; decimals: number } | undefined> {
    if (unit === "lovelace") return ADA;
    const info = (await this.#d.assets?.describe([unit]))?.get(unit);
    return info ? { ticker: info.ticker ?? info.name, decimals: info.decimals } : undefined;
  }

  async #payView(p: PayRequestRecord): Promise<PayView> {
    const asset = (await this.#asset(p.unit)) ?? { ticker: "token", decimals: 0 };
    const person = await this.#d.people?.get(p.toAccountId);
    const client = p.clientId ? await this.#d.store.client(p.clientId) : undefined;
    return {
      id: p.id,
      to: `@${person?.username ?? p.toUsername}`,
      displayName: person?.displayName ?? null,
      amount: fromSmallest(p.quantity, asset.decimals),
      unit: p.unit,
      quantity: p.quantity,
      ticker: asset.ticker,
      decimals: asset.decimals,
      note: p.note,
      reference: p.reference,
      status: p.status,
      website: client?.domain ?? null,
      txHash: p.txHash,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      paidAt: p.paidAt,
      confirmedAt: p.confirmedAt,
    };
  }

  /**
   * Ask for a payment. From a website's server (`client`), it is to that
   * website's owner and nobody else. From a pay button (`to`), it is to the
   * @username on the button; the website it came from is recorded only if it
   * is one of that person's own.
   */
  async requestPayment(input: {
    client?: ClientRecord;
    to?: unknown;
    amount: unknown;
    unit?: unknown;
    note?: unknown;
    reference?: unknown;
    origin?: unknown;
    clientId?: unknown;
  }): Promise<Result<PayView>> {
    const now = this.#now;
    if (!this.#d.people) return fail("NOT_CONFIGURED", "payments need profiles, which this server was started without");
    const person = input.client ? await this.#d.people.get(input.client.ownerId) : await this.#d.people.byUsername(usernameOf(input.to) ?? "");
    if (!person?.username) {
      return input.client ? bad("choose a username on cardafin first: payments go to it", { reason: "no-username" }) : bad("there is nobody with that username", { reason: "unknown-person", field: "to" });
    }
    const rawUnit = input.unit === undefined || input.unit === null || input.unit === "" ? "ADA" : input.unit;
    if (typeof rawUnit !== "string" || rawUnit.length > 130) return fail("INVALID_UNIT", "unit is ADA, or a token's unit (policy id and name, in hex)", { field: "unit" });
    const unit = /^(ada|lovelace)$/i.test(rawUnit) ? "lovelace" : rawUnit.toLowerCase();
    if (unit !== "lovelace" && !/^[0-9a-f]{56,120}$/.test(unit)) return fail("INVALID_UNIT", "unit is ADA, or a token's unit (policy id and name, in hex)", { field: "unit" });
    const asset = await this.#asset(unit);
    if (!asset) return fail("INVALID_UNIT", "cardafin does not know that token on this network", { field: "unit" });
    const quantity = toSmallest(input.amount, asset.decimals);
    if (!quantity) return fail("INVALID_AMOUNT", `amount is a number above zero, like 12.5, with at most ${asset.decimals} decimals`, { field: "amount" });
    const note = plainText(input.note, 140);
    const reference = plainText(input.reference, 80);
    if (note === undefined) return bad("note is plain text, up to 140 characters", { field: "note" });
    if (reference === undefined) return bad("reference is plain text, up to 80 characters", { field: "reference" });

    // Which of the payee's own websites asked, if any: named on the button, or the page it sits on.
    let client = input.client;
    let origin: string | null = null;
    if (!client) {
      if (typeof input.origin === "string" && input.origin.length <= 300) {
        try {
          origin = new URL(input.origin).origin;
        } catch {
          origin = null;
        }
      }
      const theirs = await this.#d.store.clientsOf(person.accountId);
      client = theirs.find((c) => c.id === input.clientId) ?? theirs.find((c) => origin !== null && originOf(c.domain) === origin);
    }
    const record = await this.#d.store.addPayRequest({
      id: random("pr_", 16),
      clientId: client?.id ?? null,
      via: input.client ? "api" : "widget",
      origin,
      toAccountId: person.accountId,
      toUsername: person.username,
      unit,
      quantity,
      note,
      reference,
      createdAt: now,
      expiresAt: now + (input.client ? API_REQUEST_TTL_MS : WIDGET_REQUEST_TTL_MS),
    });
    return ok(await this.#payView(record));
  }

  /** A request as anyone holding its id may see it. Looks again at the chain first. */
  async payment(id: unknown, client?: ClientRecord): Promise<PayView | undefined> {
    if (typeof id !== "string" || !/^pr_[A-Za-z0-9_-]{10,40}$/.test(id)) return undefined;
    let p = await this.#d.store.payRequest(id);
    if (!p || (client && p.clientId !== client.id)) return undefined;
    if (p.status === "open" && p.expiresAt < this.#now) {
      await this.#d.store.expirePayRequests(this.#now);
      p = (await this.#d.store.payRequest(id)) ?? p;
    }
    if (p.status === "paid") p = (await this.#confirm(p)) ?? p;
    return this.#payView(p);
  }

  async paymentsOf(client: ClientRecord, limit = 50): Promise<PayView[]> {
    return Promise.all((await this.#d.store.payRequestsOf(client.id, Math.max(1, Math.min(100, limit)))).map((p) => this.#payView(p)));
  }

  /**
   * The payer's window says "I paid, with payment X". Believed only if
   * cardafin's own record of X says: submitted, by this person, to the
   * person asked for, at least the amount asked, after the request was made,
   * and not already counted for another request.
   */
  async claimPaid(session: Session, id: unknown, paymentId: unknown): Promise<Result<PayView>> {
    if (!this.#d.payments) return fail("NOT_CONFIGURED", "payments are not set up on this server");
    const request = typeof id === "string" ? await this.#d.store.payRequest(id) : undefined;
    if (!request) return bad("there is no such payment request", { reason: "not-found" });
    if (request.status !== "open") return request.status === "expired" ? bad("that request ran out", { reason: "expired" }) : ok(await this.#payView(request));
    const refuse = (reason: string) => {
      this.#d.log.info("websites: payment claim refused", { request: request.id, reason });
      return bad("that payment does not pay this request", { reason: "no-match" });
    };
    const fact = typeof paymentId === "string" && paymentId.length <= 100 ? await this.#d.payments.get(paymentId) : undefined;
    if (!fact) return refuse("unknown-payment");
    if (!fact.paid) return refuse("not-submitted");
    if (fact.payerId !== session.accountId) return refuse("not-the-payer");
    if (fact.recipientId !== request.toAccountId) return refuse("wrong-recipient");
    if ((fact.assets[request.unit] ?? 0n) < BigInt(request.quantity)) return refuse("too-little");
    if (fact.createdAt < request.createdAt) return refuse("older-than-request");
    const now = this.#now;
    const paid = await this.#d.store.markPaid(request.id, { paymentId: fact.id, payerId: fact.payerId, txHash: fact.txHash, at: fact.paidAt ?? now });
    if (!paid) return refuse("already-counted");
    this.#d.log.info("websites: payment received", { request: paid.id });
    const client = paid.clientId ? await this.#d.store.client(paid.clientId) : undefined;
    if (client) await this.emit(client, "payment.received", { payment: await this.#payView(paid) }, { now: false });
    const confirmed = await this.#confirm(paid);
    void this.pump().catch(() => {});
    return ok(await this.#payView(confirmed ?? paid));
  }

  /** Paid → confirmed once its transaction is in a block. The row if it changed. */
  async #confirm(p: PayRequestRecord): Promise<PayRequestRecord | undefined> {
    if (p.status !== "paid" || !p.txHash || !this.#d.explorer) return undefined;
    let seen = false;
    try {
      seen = (await this.#d.explorer.txDetail(p.txHash)) !== null;
    } catch {
      seen = false;
    }
    if (!seen) return undefined;
    const confirmed = await this.#d.store.markConfirmed(p.id, this.#now);
    if (!confirmed) return undefined;
    const client = confirmed.clientId ? await this.#d.store.client(confirmed.clientId) : undefined;
    if (client) await this.emit(client, "payment.confirmed", { payment: await this.#payView(confirmed) }, { now: false });
    return confirmed;
  }

  /** A website by its id, as a pay button or a sign-in button may know it: its domain and nothing else. */
  async websiteOf(clientId: unknown): Promise<{ id: string; domain: string; origin: string; redirectUris: string[] } | undefined> {
    if (typeof clientId !== "string" || !clientId.startsWith(CLIENT_ID_PREFIX) || clientId.length > 80) return undefined;
    const c = await this.#d.store.client(clientId);
    return c ? { id: c.id, domain: c.domain, origin: originOf(c.domain), redirectUris: c.redirectUris } : undefined;
  }

  /** For the public widget endpoints: slow one place down. */
  allow(key: string, max: number, windowMs: number): Promise<boolean> {
    return this.#allow(key, max, windowMs, this.#now);
  }
}

export function deliveryView(d: DeliveryRecord): Record<string, unknown> {
  return { id: d.id, event: d.event, url: d.url, status: d.status, attempts: d.attempts, responseStatus: d.responseStatus, error: d.error, createdAt: d.createdAt, finishedAt: d.finishedAt, nextAttemptAt: d.status === "waiting" ? d.nextAttemptAt : null };
}

/** Thrown where a route needs a port the server was started without. */
export const notConfigured = (): CardafinError => new CardafinError("NOT_CONFIGURED", "websites need a database, which this server was started without");
