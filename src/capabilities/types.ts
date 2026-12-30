// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the router knows about a capability.
//
// A capability declares its routes in its own folder and `registry.ts` lists
// it in one line, so adding one never means editing a shared table.
// `registry.test.ts` enforces the rule that makes that safe: a capability's
// paths all live under /<its own name>.

import { CardafinError } from "../core/errors.ts";
import type { Network } from "../core/network.ts";
import type { ChallengeStore } from "../ports/challenges.ts";
import type { Clock } from "../ports/clock.ts";
import type { Migration, SqlDatabase } from "../ports/database.ts";
import type { IdentityVerifier } from "../ports/identity.ts";
import type { Logger } from "../ports/logger.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { AccountLinkStore, Session, SessionAuthenticator, SessionStore } from "../ports/sessions.ts";
import type { AccountReader } from "../ports/accounts.ts";
import type { AssetInfoReader } from "../ports/asset-info.ts";
import type { StakeDelegator, StakeReader } from "../ports/stake.ts";
import type { TxSubmitter } from "../ports/submit.ts";
import type { FindSettings, PeopleDirectory } from "../ports/people.ts";
import type { ChainExplorer } from "../ports/explorer.ts";
import type { ContractChain } from "../ports/contracts.ts";
import type { AccountFunds } from "../ports/funds.ts";
import type { PaymentLookup } from "../ports/payments.ts";
import type { PaymentEventLog, PaymentFeed } from "../ports/payment-events.ts";
import type { RateSource } from "../ports/rates.ts";
import type { RateLimiter } from "../ports/limits.ts";
import type { SecretBox } from "../ports/secrets.ts";
import type { ContractTies, PaymentEmailPrefs } from "../ports/ties.ts";

/** What a module reads from the chain. The test network, or a real-network adapter. */
export type ChainPorts = {
  readonly accounts: AccountReader;
  readonly stake: StakeReader;
  readonly assets: AssetInfoReader;
  /** Only where a delegation can be applied directly: the test network. */
  readonly delegator?: StakeDelegator;
  /** Where signed transactions go. Without it, nothing can be sent. */
  readonly submitter?: TxSubmitter;
  /** The chain as an explorer reads it. Without it, /v1/explorer answers 503. */
  readonly explorer?: ChainExplorer;
};

/**
 * Ports only — never an adapter, never `process.env`. The optional ones are
 * there when the composition root wired them (the dev console and the
 * server do; a bare router in a test may not). A route that needs one that
 * is missing answers 503 NOT_CONFIGURED rather than failing to build.
 */
export type CapabilityContext = {
  readonly network: Network;
  /** What this network is called for people, when that is not `network`: "Local" for a private devnet standing in for a test network. */
  readonly networkName?: string;
  readonly log: Logger;
  readonly clock: Clock;
  readonly db?: SqlDatabase;
  readonly mailer?: Mailer;
  /** Counts sign-in codes, wrong passwords, wrong keys and requests, in the database: the same on every instance, and after a restart. */
  readonly limits?: RateLimiter;
  /** Seals the secrets the server must read back (a callback's signing secret, the ID-token key, an authenticator's key) before they are stored. */
  readonly secrets?: SecretBox;
  /**
   * DEVELOPMENT ONLY. When set, every emailed sign-in code is this one, so a
   * developer can sign in as any email without opening an inbox. Only the dev
   * console sets it; the production server never does.
   */
  readonly devEmailCode?: string;
  /** Shared by identity (which issues challenges) and sessions (which verifies them). */
  readonly challenges?: ChallengeStore;
  readonly identity?: IdentityVerifier;
  readonly accounts?: AccountLinkStore;
  readonly sessions?: SessionStore & SessionAuthenticator;
  readonly chain?: ChainPorts;
  /** Who has which username: for finding a person to pay. */
  readonly people?: PeopleDirectory;
  /** Whether a person lets themselves be found by username: asked before a profile is shown to a stranger. */
  readonly findable?: FindSettings;
  /** What one of a person's accounts can spend: for minting from it. */
  readonly funds?: AccountFunds;
  /** Builds and submits the transactions that use a smart contract, on a real network. Absent on the in-memory test network. */
  readonly contracts?: ContractChain;
  /** Payments cardafin saw through, by id: the websites module checks payment requests against them. */
  readonly payments?: PaymentLookup;
  /** Where real prices come from, on mainnet. Absent on test networks, where rates are made up. */
  readonly rates?: RateSource;
  /** The same site on other networks, for the network switch: [{ name: "Preprod", url: "https://preprod.cardafin.com" }]. */
  readonly sites?: readonly { readonly name: string; readonly url: string }[];
  /** Where this site itself is, for links in emails: "https://cardafin.com". Without it, emails carry no link. */
  readonly siteUrl?: string;
  /**
   * The one domain a wallet's signature is accepted for: this site's own host, "cardafin.com", as the
   * operator configured it. A wallet signs "<domain> wants you to sign in…"; if the server took the
   * domain from the request, a signature made for another site's sign-in page would sign in here.
   * Absent (the dev console, a server with no CARDAFIN_PUBLIC_URL): the Host the request came to.
   */
  readonly signInDomain?: string;
  /**
   * With no `signInDomain`: accept the request's own Host only when it is this machine (localhost,
   * 127.0.0.1, [::1]). The hosted server sets it, so a test-network server put on the internet
   * without CARDAFIN_PUBLIC_URL refuses wallet sign-ins instead of taking the domain from a header
   * any caller can write. The dev console does not: it is a developer's own machine or network.
   */
  readonly signInLocalOnly?: boolean;
  /** Payments arriving in people's wallets, as the payment watcher finds them: subscribe with `onPayment`. */
  readonly paymentFeed?: PaymentFeed;
  /** The payments the watcher has recorded for a profile, for showing a person their news. Its presence also means the watcher does the emailing. */
  readonly paymentEvents?: PaymentEventLog;
  /** The contracts a person's wallets are part of: asked when a wallet is taken off a profile, and by History. */
  readonly contractTies?: ContractTies;
  /** Whether a person wants emails about payments: a payment request is emailed by the same setting. */
  readonly emailPrefs?: PaymentEmailPrefs;
};

/**
 * The session cookie's name over plain http (the dev console, a local test), and the name every
 * cookie had before the `__Host-` one below: still read for a while, never set over https.
 */
export const SESSION_COOKIE = "cardafin_session";

/**
 * The session cookie's name over https. The `__Host-` prefix makes the browser itself refuse the
 * cookie unless it is Secure, has Path=/ and no Domain — so no other subdomain, and nothing on
 * plain http, can set or overwrite it.
 */
export const SECURE_SESSION_COOKIE = "__Host-cardafin_session";

/** The name the session cookie is set under. */
export const sessionCookieName = (secure: boolean): string => (secure ? SECURE_SESSION_COOKIE : SESSION_COOKIE);

/**
 * The session token in a Cookie header, and which cookie it came in. The `__Host-` cookie wins:
 * the plain one can be planted by a sibling subdomain or over http, the prefixed one cannot.
 * Where cookies are Secure, the plain name is only read (`legacy: true`) so that people signed
 * in before the rename stay signed in; the router then moves them to the new name.
 */
export function readSessionCookie(header: string | undefined, secure: boolean): { token: string; legacy: boolean } | undefined {
  const found = new Map<string, string>();
  for (const part of String(header ?? "").split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if ((name === SESSION_COOKIE || name === SECURE_SESSION_COOKIE) && !found.has(name)) found.set(name, rest.join("="));
  }
  const good = (value: string | undefined): value is string => value !== undefined && value.startsWith(SESSION_TOKEN_PREFIX) && /^[A-Za-z0-9_-]{20,200}$/.test(value);
  const prefixed = found.get(SECURE_SESSION_COOKIE);
  if (secure && good(prefixed)) return { token: prefixed, legacy: false };
  const plain = found.get(SESSION_COOKIE);
  if (good(plain)) return { token: plain, legacy: secure };
  return undefined;
}

/** Every session token starts with this, so a bearer session token is never mistaken for an API key. */
export const SESSION_TOKEN_PREFIX = "cfs_";

/** Who may call a route. */
export type RouteAccess =
  /** Machine clients holding a CARDAFIN_API_KEYS bearer key. The default. */
  | "api-key"
  /** Anyone: a browser before sign-in, an app. The session is passed if there is one. */
  | "public"
  /** Signed in: a session cookie (web) or an `Authorization: Bearer cfs_…` token (app). */
  | "session";

/** No `IncomingMessage`: auth, headers and body limits stay with the router. */
export type CapabilityInput = {
  /** Parsed JSON body; `{}` for a GET or an empty body. */
  readonly body: unknown;
  readonly query: URLSearchParams;
  /** The signed-in session, when there is one. Always present on "session" routes. */
  readonly session?: Session;
  /** For rate limits and audit. `host` is the Host header the request came to. */
  readonly client: { readonly ip: string; readonly userAgent: string; readonly host?: string };
};

export type SetCookie = {
  /** SESSION_COOKIE for the session: the router sets it under the name that fits the connection (`sessionCookieName`). */
  readonly name: string;
  /** "" with maxAgeSeconds 0 clears it. */
  readonly value: string;
  readonly maxAgeSeconds: number;
};

export type CapabilityResult = {
  readonly status: number;
  readonly body: unknown;
  /** Always HttpOnly, SameSite=Lax, Path=/; Secure when the router is told so. */
  readonly cookies?: readonly SetCookie[];
};

export type CapabilityRoute = {
  readonly method: "GET" | "POST";
  /** Under `/v1`, and must start with `/<capability name>`. */
  readonly path: string;
  readonly access?: RouteAccess;
  /**
   * True for a route that builds or submits a transaction. On Mainnet the
   * router refuses these (403 MAINNET_READ_ONLY) unless the operator has
   * turned sending on. A route named in src/http/read-only.ts needs no flag.
   */
  readonly sends?: boolean;
  readonly handler: (input: CapabilityInput) => Promise<CapabilityResult> | CapabilityResult;
};

export type CapabilityModule = {
  /** Must equal the folder name under `src/capabilities/`. */
  readonly name: string;
  readonly summary: string;
  readonly routes: (ctx: CapabilityContext) => readonly CapabilityRoute[];
  /** Tables this module owns. Ids start with "<name>/". Applied in registry order. */
  readonly migrations?: readonly Migration[];
};

/** This site's own domain, for wallet signatures: the configured one, else the Host the request came to. */
export function ownDomain(ctx: Pick<CapabilityContext, "signInDomain" | "signInLocalOnly">, client: { readonly host?: string }): string | undefined {
  const domain = ctx.signInDomain ?? client.host;
  if (domain === undefined || domain === "") return undefined;
  // The Host header is whatever the caller wrote: where that is all there is to go by, only this machine's own names count.
  if (ctx.signInDomain === undefined && ctx.signInLocalOnly && !/^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(domain)) return undefined;
  return domain.toLowerCase();
}

/**
 * Refuse a wallet challenge or signature made for any domain but this site's own. Throws
 * WRONG_DOMAIN. Where the server cannot tell what its own domain is (no configuration and no
 * Host header: not a browser), nothing is accepted.
 */
export function requireOwnDomain(ctx: Pick<CapabilityContext, "signInDomain" | "signInLocalOnly">, client: { readonly host?: string }, domain: unknown): void {
  const own = ownDomain(ctx, client);
  if (own === undefined || typeof domain !== "string" || domain.toLowerCase() !== own) {
    throw new CardafinError("WRONG_DOMAIN", "a wallet signs in to this site with a message that names this site, and no other", { ...(own ? { expected: own } : {}) });
  }
}
