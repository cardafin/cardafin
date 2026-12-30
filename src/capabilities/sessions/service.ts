// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Signing in, and the sign-in methods on an account.
//
// A profile needs both an email and a wallet, and a new person may start
// with either: signing in with an email that has no account creates one, and
// so does signing in with a wallet that is on no account. The profiles module
// then says what is still missing (`needs`), and the sign-in page walks the
// person through it.
//
// The link rules live here and in the stores, each with a test:
//   * one credential, one account — a wallet on another profile is refused;
//   * linking a wallet needs a fresh signature for purpose "link" from that
//     wallet; a login signature, or a session alone, is not enough;
//   * the last email, the last wallet, and the last credential, cannot be
//     removed.
//
// Second factor: with an authenticator app on, a password or an email code
// is only the first step — the answer is a short-lived ticket, finished with
// a code from the app (or a recovery code). A wallet signature over the
// message itself is already proof of something you hold and of what you
// agreed to, so that wallet sign-in stays one step.
//
// A wallet that signed only the HASH of the message (CIP-8 `hashed`, what a
// hardware wallet does) showed its holder 28 opaque bytes: any website can
// ask for those. Such a signature never opens a session by itself. It is the
// first step, and the second is the authenticator app if the profile has
// one, else a 6-digit code emailed to the profile's address for that one
// sign-in. A hashed signature from a wallet on no profile, or on a profile
// with no email yet, opens nothing: the person starts with their email and
// adds the wallet while signed in (linking accepts a hashed signature,
// because it only ever adds the wallet to the session that presents it).

import { maskEmail } from "../../core/email.ts";
import { CardafinError, fail } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Clock } from "../../ports/clock.ts";
import type { IdentityVerifier, VerifiedIdentity } from "../../ports/identity.ts";
import type { RateLimiter } from "../../ports/limits.ts";
import type { Logger } from "../../ports/logger.ts";
import type { Mailer } from "../../ports/mailer.ts";
import type { OAuthProvider } from "../../ports/oauth.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { AccountLinkStore, CredentialRef, LinkedAccount, Session, SessionClient } from "../../ports/sessions.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { SecretBox } from "../../ports/secrets.ts";
import { MemoryRateLimiter } from "../../services/rate-limiter.ts";
import { SqlOAuthStateStore, SqlPasswordStore, SqlTicketStore, SqlTotpStore } from "./factors.ts";
import { decoyHash, hashPassword, passwordProblem, verifyPassword } from "./password.ts";
import type { WalletProof } from "./requests.ts";
import type { ListedSession, SqlSessionStore } from "./stores.ts";
import { refKey, sessionFor, SqlEmailCodeStore } from "./stores.ts";
import { hashEmailCode, newAccountId, newCodeId, newEmailCode, newOpaque, newSessionToken, pkceChallenge, sameHash, sha256Hex } from "./tokens.ts";
import {
  hashRecoveryCode,
  looksLikeRecoveryCode,
  matchTotp,
  newRecoveryCode,
  newTotpSecret,
  otpauthUri,
  RECOVERY_CODE_COUNT,
} from "./totp.ts";

export const CODE_TTL_MS = 10 * 60 * 1000;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_EMAIL_PER_HOUR = 5;
export const CODES_PER_CLIENT_PER_HOUR = 20;
/** The longest a session lives, however much it is used. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session nobody has used for this long is over (stores.ts enforces it; SESSION_IDLE_MS there). */
export { SESSION_IDLE_MS } from "./stores.ts";
/** Sign-in codes checked per address an hour, right or wrong, across every code sent to it. */
export const CODE_CHECKS_PER_EMAIL_PER_HOUR = 30;
/** Second-step tries from one place an hour, across tickets. */
export const TICKET_TRIES_PER_CLIENT_PER_HOUR = 60;
/** Wrong passwords: per address (known or not) and per client, in a sliding window. */
export const PASSWORD_FAILS_PER_EMAIL = 5;
export const PASSWORD_FAILS_PER_CLIENT = 20;
export const PASSWORD_FAIL_WINDOW_MS = 15 * 60 * 1000;
/** The second step: a ticket lives 5 minutes and takes 5 wrong codes. */
export const TICKET_TTL_MS = 5 * 60 * 1000;
export const TICKET_MAX_ATTEMPTS = 5;
/** Wrong authenticator codes per account, across tickets and settings. */
export const TOTP_FAILS_PER_ACCOUNT = 10;
/** A pending authenticator setup must be confirmed within this. */
export const TOTP_SETUP_TTL_MS = 15 * 60 * 1000;
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
const HOUR = 60 * 60 * 1000;

export type SignedIn = {
  session: Session;
  /** Shown to its holder once: as a cookie (web) or in the response (app). */
  token: string;
  account: LinkedAccount;
  /** True when this sign-in created the account. */
  created: boolean;
};

/** The first step was right, and the account wants a code from its authenticator app too. */
export type NeedsSecondFactor = {
  signedIn: false;
  /** "totp": a code from the authenticator app (or a recovery code). "email-code": the 6-digit code just emailed for this sign-in. */
  needs: "totp" | "email-code";
  ticket: string;
  expiresAt: number;
  /** For "email-code": where the code went, masked. */
  sentTo?: string;
};

/** What a password or email-code sign-in answers: in, or one more step. */
export type SignInStep = ({ signedIn: true } & SignedIn) | NeedsSecondFactor;

/**
 * A wallet signature over the message signs in: to the profile the wallet is on, or to a new one
 * it starts. A signature over only the message's hash is one step of two.
 */
export type WalletSignInResult = SignInStep;

/** Codes emailed for hashed wallet sign-ins to one profile an hour. */
export const WALLET_CODES_PER_ACCOUNT_PER_HOUR = 5;

/** Who is asking, for the session list. */
export type ClientInfo = { client: SessionClient; userAgent?: string };

export type SignInDeps = {
  accounts: AccountLinkStore;
  sessions: SqlSessionStore;
  codes: SqlEmailCodeStore;
  passwords: SqlPasswordStore;
  totp: SqlTotpStore;
  tickets: SqlTicketStore;
  oauthStates: SqlOAuthStateStore;
  mailer: Mailer;
  /**
   * Where the limits are counted. The servers pass the database's, so a
   * limit holds across restarts and instances; without one (a unit test) the
   * count is this process's own.
   */
  limits?: RateLimiter;
  /** DEVELOPMENT ONLY: a fixed code in place of a random one. Unset in production. */
  devEmailCode?: string;
  identity: IdentityVerifier;
  network: Network;
  clock: Clock;
  log: Logger;
  /** For the authenticator app's label: the username, when there is one. */
  people?: PeopleDirectory;
  /** Removes an account that was never finished (see `abandon`). Without it, nothing is ever removed. */
  unfinished?: { removeUnfinished(accountId: string): Promise<boolean> };
};

/** The module's own stores, on one database. `secrets` seals the authenticator keys before they are stored. */
export function sqlSignInStores(db: SqlDatabase, secrets?: SecretBox) {
  return {
    codes: new SqlEmailCodeStore(db),
    passwords: new SqlPasswordStore(db),
    totp: new SqlTotpStore(db, secrets),
    tickets: new SqlTicketStore(db),
    oauthStates: new SqlOAuthStateStore(db),
  };
}

/** Every way into an account, as its holder sees them on the profile page. */
export type MethodsView = {
  emails: { email: string; verified: true; linkedAt: number; lastUsedAt: number | null; removable: boolean; reason: string | null }[];
  password: { set: boolean; updatedAt: number | null; removable: boolean; reason: string | null };
  totp: { enabled: boolean; enabledAt: number | null; recoveryCodesLeft: number };
  google: { linked: boolean; email: string | null; linkedAt: number | null; lastUsedAt: number | null; removable: boolean; reason: string | null };
  wallets: { rewardAddress: string; label: string | null; linkedAt: number; lastUsedAt: number | null; removable: boolean; reason: string | null }[];
};

export type SessionListView = {
  id: string;
  current: boolean;
  client: SessionClient;
  method: string | null;
  signedInWith: { kind: string; value: string; label: string | null };
  userAgent: string | null;
  issuedAt: number;
  lastSeenAt: number;
  expiresAt: number;
};

const ONLY_WAY_IN = "This is the only way you can sign in. Add another first.";
const LAST_EMAIL = "A profile keeps at least one email.";
const LAST_WALLET = "A profile keeps at least one wallet. Add another first.";

function sameRef(a: CredentialRef, b: CredentialRef): boolean {
  const x = refKey(a);
  const y = refKey(b);
  return x.kind === y.kind && x.ref === y.ref;
}

/** The method a credential signs in with, for the session list. */
function methodOf(ref: CredentialRef): string {
  return ref.kind === "email" ? "email-code" : ref.kind === "wallet" ? "wallet" : ref.providerId;
}

function emailBody(code: string, purpose: "login" | "link" = "login"): { subject: string; text: string; html: string } {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const what = purpose === "link" ? "code to add this email" : "sign-in code";
  return {
    subject: `${spaced} is your cardafin ${what}`,
    text: [
      `Your cardafin ${what} is ${spaced}.`,
      "",
      "It works once and expires in 10 minutes.",
      "If you did not ask for it, you can ignore this email: nobody can sign in without the code.",
    ].join("\n"),
    html: `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto;padding:24px;color:#0b1c33">
<p style="font-size:15px">Your cardafin ${what} is</p>
<p style="font-size:34px;font-weight:800;letter-spacing:6px;margin:8px 0 16px">${spaced}</p>
<p style="font-size:14px;color:#4d6580">It works once and expires in 10 minutes. If you did not ask for it, you can ignore this email.</p>
</div>`,
  };
}

function walletCodeBody(code: string): { subject: string; text: string; html: string } {
  const spaced = `${code.slice(0, 3)} ${code.slice(3)}`;
  const warn = "Someone is signing in to cardafin with your wallet. If that is not you, do not give this code to anyone: without it nobody gets in.";
  return {
    subject: `${spaced} is your cardafin sign-in code`,
    text: [`Your cardafin sign-in code is ${spaced}.`, "", "It works once and expires in 10 minutes.", warn].join("\n"),
    html: `<div style="font-family:system-ui,sans-serif;max-width:420px;margin:auto;padding:24px;color:#0b1c33">
<p style="font-size:15px">Your cardafin sign-in code is</p>
<p style="font-size:34px;font-weight:800;letter-spacing:6px;margin:8px 0 16px">${spaced}</p>
<p style="font-size:14px;color:#4d6580">It works once and expires in 10 minutes. ${warn}</p>
</div>`,
  };
}

export class SignInService {
  readonly #d: SignInDeps;
  readonly #limits: RateLimiter;

  constructor(deps: SignInDeps) {
    this.#d = deps;
    this.#limits = deps.limits ?? new MemoryRateLimiter();
  }

  // Every limit this module keeps, by name. The key says what is counted, so two limits never share a count.
  #codesFrom = (ip: string, now: number) => this.#limits.take(`signin:codes:client:${ip}`, CODES_PER_CLIENT_PER_HOUR, HOUR, now);
  #codeCheck = (email: string, now: number) => this.#limits.take(`signin:code-checks:email:${email}`, CODE_CHECKS_PER_EMAIL_PER_HOUR, HOUR, now);
  #passwordKeys = (email: string, ip: string) =>
    [
      [`signin:password-fails:email:${email}`, PASSWORD_FAILS_PER_EMAIL, PASSWORD_FAIL_WINDOW_MS],
      [`signin:password-fails:client:${ip}`, PASSWORD_FAILS_PER_CLIENT, HOUR],
    ] as const;
  #totpKey = (accountId: string) => `signin:totp-fails:account:${accountId}`;
  #totpFull = (accountId: string, now: number) => this.#limits.full(this.#totpKey(accountId), TOTP_FAILS_PER_ACCOUNT, now);
  #totpFailed = (accountId: string, now: number) => this.#limits.take(this.#totpKey(accountId), TOTP_FAILS_PER_ACCOUNT, PASSWORD_FAIL_WINDOW_MS, now);

  // --- email ------------------------------------------------------------------

  /**
   * Send a code. The answer is the same whether or not the email has an
   * account, so nobody can use this to find out who is registered.
   */
  async startEmail(email: string, clientIp: string, purpose: "login" | "link" = "login"): Promise<Result<{ sentTo: string; expiresAt: number }>> {
    const now = this.#d.clock.now();
    // A fixed development code is not a secret worth rate-limiting, and a developer switches emails all day.
    const limited = this.#d.devEmailCode === undefined;
    if (limited && !(await this.#codesFrom(clientIp, now))) {
      return fail("RATE_LIMITED", "too many codes requested from here; try again later");
    }
    if (limited && (await this.#d.codes.countSince(email, now - HOUR)) >= CODES_PER_EMAIL_PER_HOUR) {
      return fail("RATE_LIMITED", "too many codes sent to this email in the last hour; use the latest one, or try again later");
    }
    const id = newCodeId();
    const code = this.#d.devEmailCode ?? newEmailCode();
    await this.#d.codes.replace(
      { id, email, code_hash: hashEmailCode(id, code), created_at: now, expires_at: now + CODE_TTL_MS, attempts: 0, purpose },
      now,
    );
    await this.#d.mailer.send({ to: email, ...emailBody(code, purpose) });
    // Who it went to, masked — never the code.
    this.#d.log.info("sign-in code sent", { to: maskEmail(email) });
    await this.#d.codes.sweep(now - 24 * HOUR);
    await this.#limits.sweep(now);
    return ok({ sentTo: maskEmail(email), expiresAt: now + CODE_TTL_MS });
  }

  /** Check and use up an emailed code. */
  async #useCode(email: string, code: string, purpose: "login" | "link"): Promise<Result<true>> {
    const now = this.#d.clock.now();
    // Across every code sent to this address: asking for a fresh code does not buy a fresh set of guesses for ever.
    if (this.#d.devEmailCode === undefined && !(await this.#codeCheck(email, now))) {
      return fail("RATE_LIMITED", "too many codes tried for this email; wait an hour, then request a new one", { reason: "too-many-attempts" });
    }
    const outstanding = await this.#d.codes.outstanding(email, purpose);
    if (!outstanding || outstanding.expires_at <= now) {
      return fail("INVALID_CODE", "that code has expired or was never sent; request a new one", { reason: "expired" });
    }
    // The try is counted before the code is looked at, in one statement that refuses the sixth:
    // however many guesses arrive at once, five are compared and no more.
    const used = await this.#d.codes.takeAttempt(outstanding.id, CODE_MAX_ATTEMPTS);
    if (used === undefined) {
      return fail("INVALID_CODE", "too many wrong codes; request a new one", { reason: "too-many-attempts" });
    }
    if (!sameHash(hashEmailCode(outstanding.id, code), outstanding.code_hash)) {
      const left = Math.max(0, CODE_MAX_ATTEMPTS - used);
      return fail("INVALID_CODE", left > 0 ? `that code is not right; ${left} ${left === 1 ? "try" : "tries"} left` : "too many wrong codes; request a new one", {
        reason: "wrong-code",
        attemptsLeft: left,
      });
    }
    if (!(await this.#d.codes.consume(outstanding.id, now))) {
      return fail("INVALID_CODE", "that code has already been used; request a new one", { reason: "used" });
    }
    return ok(true);
  }

  async verifyEmail(email: string, code: string, client: SessionClient, userAgent?: string): Promise<Result<SignInStep>> {
    const used = await this.#useCode(email, code, "login");
    if (!used.ok) return used;
    const now = this.#d.clock.now();
    const ref: CredentialRef = { kind: "email", email };
    let account = await this.#d.accounts.findByCredential(ref);
    let created = false;
    if (!account) {
      const made = await this.#d.accounts.create(newAccountId(), ref, now);
      if (made.ok) {
        account = made.value;
        created = true;
      } else {
        // Two first sign-ins with one email racing: the other one won.
        account = await this.#d.accounts.findByCredential(ref);
        if (!account) return made;
      }
    }
    return ok(await this.#firstStepDone(account, ref, "email-code", { client, ...(userAgent ? { userAgent } : {}) }, created));
  }

  /** Add an email to the signed-in profile: a code to that address first. */
  async startEmailLink(session: Session, email: string, clientIp: string): Promise<Result<{ sentTo: string; expiresAt: number }>> {
    const account = await this.#account(session);
    if (account.credentials.some((c) => c.ref.kind === "email" && c.ref.email === email)) {
      return fail("INVALID_REQUEST", "that email is already on your profile", { field: "email", reason: "already-here" });
    }
    return this.startEmail(email, clientIp, "link");
  }

  /**
   * The code from the new address adds it. With `replace`, the email it
   * replaces comes off in the same step ("Verify & replace").
   */
  async verifyEmailLink(session: Session, email: string, code: string, replace?: string): Promise<Result<LinkedAccount>> {
    const used = await this.#useCode(email, code, "link");
    if (!used.ok) return used;
    const linked = await this.#d.accounts.link(session.accountId, { kind: "email", email }, this.#d.clock.now());
    if (!linked.ok || replace === undefined || replace === email) return linked;
    const removed = await this.unlink(session, { kind: "email", email: replace });
    return removed.ok ? removed : linked;
  }

  // --- password ------------------------------------------------------------------------------

  /**
   * Email and password. One answer for an unknown email, an email with no
   * password and a wrong password — and they take the same time.
   */
  async passwordSignIn(email: string, password: string, info: ClientInfo, clientIp: string): Promise<Result<SignInStep>> {
    const now = this.#d.clock.now();
    const limits = this.#passwordKeys(email, clientIp);
    for (const [key, limit] of limits) {
      if (await this.#limits.full(key, limit, now)) {
        return fail("RATE_LIMITED", "too many wrong passwords; wait 15 minutes, or sign in with an email code", { reason: "too-many-passwords" });
      }
    }
    const ref: CredentialRef = { kind: "email", email };
    const account = await this.#d.accounts.findByCredential(ref);
    const stored = account ? await this.#d.passwords.get(account.accountId) : undefined;
    const matches = await verifyPassword(password, stored?.hash ?? (await decoyHash()));
    if (!account || !stored || !matches) {
      for (const [key, limit, windowMs] of limits) await this.#limits.take(key, limit, windowMs, now);
      return fail("INVALID_CODE", "that email and password do not match", { reason: "wrong-password" });
    }
    return ok(await this.#firstStepDone(account, ref, "password", info, false));
  }

  /** Set a password, or change one: changing needs the current one. */
  async setPassword(session: Session, password: string, current?: string): Promise<Result<{ set: true; updatedAt: number }>> {
    const problem = passwordProblem(password);
    if (problem) return fail("INVALID_REQUEST", problem, { field: "password" });
    const existing = await this.#d.passwords.get(session.accountId);
    if (existing) {
      const now = this.#d.clock.now();
      const key = `signin:password-fails:account:${session.accountId}`;
      if (await this.#limits.full(key, PASSWORD_FAILS_PER_CLIENT, now)) {
        return fail("RATE_LIMITED", "too many wrong passwords; try again later", { reason: "too-many-passwords" });
      }
      if (current === undefined || !(await verifyPassword(current, existing.hash))) {
        await this.#limits.take(key, PASSWORD_FAILS_PER_CLIENT, HOUR, now);
        return fail("INVALID_CODE", "your current password is not right", { field: "currentPassword", reason: "wrong-password" });
      }
    }
    const now = this.#d.clock.now();
    await this.#d.passwords.set(session.accountId, await hashPassword(password), now);
    // A changed password is often changed because someone else knew the old one: whoever else is signed in, is not any more.
    const others = existing ? await this.#d.sessions.revokeOthers(session.accountId, session.id) : 0;
    this.#d.log.info(existing ? "password changed" : "password set", { accountId: session.accountId, ...(existing ? { otherSessionsEnded: others } : {}) });
    return ok({ set: true, updatedAt: now });
  }

  async removePassword(session: Session): Promise<Result<{ set: false }>> {
    const account = await this.#account(session);
    if (!(await this.#d.passwords.get(account.accountId))) {
      return fail("INVALID_REQUEST", "there is no password on this profile");
    }
    // Every account keeps an email or a wallet, so a password is never the
    // last way in; the rule is still the rule.
    if (account.credentials.length === 0) {
      return fail("CONFLICT", "this is the profile's only sign-in method", { reason: "last-credential" });
    }
    await this.#d.passwords.remove(account.accountId);
    this.#d.log.info("password removed", { accountId: account.accountId });
    return ok({ set: false });
  }

  // --- authenticator app ---------------------------------------------------------------------------

  async #totpOn(accountId: string): Promise<boolean> {
    return Boolean((await this.#d.totp.get(accountId))?.secret);
  }

  /** A fresh secret for the app. Shown this once; on only after a code from the app confirms it. */
  async totpSetup(session: Session): Promise<Result<{ secret: string; uri: string }>> {
    const account = await this.#account(session);
    if (await this.#totpOn(account.accountId)) {
      return fail("CONFLICT", "the authenticator app is already on; turn it off first to set up another", { reason: "already-on" });
    }
    const person = await this.#d.people?.get(account.accountId);
    const email = account.credentials.flatMap((c) => (c.ref.kind === "email" ? [c.ref.email] : []))[0];
    const label = person?.username ?? email ?? account.accountId;
    const secret = newTotpSecret();
    await this.#d.totp.setPending(account.accountId, secret, this.#d.clock.now());
    return ok({ secret, uri: otpauthUri(secret, label) });
  }

  /** The first code from the app turns it on, and brings the recovery codes — shown once. */
  async totpEnable(session: Session, code: string): Promise<Result<{ enabled: true; recoveryCodes: string[] }>> {
    const now = this.#d.clock.now();
    const state = await this.#d.totp.get(session.accountId);
    if (state?.secret) return fail("CONFLICT", "the authenticator app is already on", { reason: "already-on" });
    if (!state?.pendingSecret || (state.pendingAt ?? 0) + TOTP_SETUP_TTL_MS <= now) {
      return fail("INVALID_REQUEST", "start the setup again: that key has expired", { reason: "no-setup" });
    }
    if (await this.#totpFull(session.accountId, now)) {
      return fail("RATE_LIMITED", "too many wrong codes; try again later");
    }
    const step = matchTotp(state.pendingSecret, code, now);
    if (step === undefined) {
      await this.#totpFailed(session.accountId, now);
      return fail("INVALID_CODE", "that code is not right; check the time on your phone and try the next one", { reason: "wrong-code" });
    }
    if (!(await this.#d.totp.enable(session.accountId, state.pendingSecret, step, now))) {
      return fail("CONFLICT", "the setup changed while you were typing; start again", { reason: "no-setup" });
    }
    const recoveryCodes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
    await this.#d.totp.replaceRecoveryCodes(session.accountId, recoveryCodes.map((c) => hashRecoveryCode(session.accountId, c)), now);
    this.#d.log.info("authenticator app turned on", { accountId: session.accountId });
    return ok({ enabled: true, recoveryCodes });
  }

  /** Turning it off needs a current code (or a recovery code). */
  async totpDisable(session: Session, code: string): Promise<Result<{ enabled: false }>> {
    if (!(await this.#totpOn(session.accountId))) return fail("INVALID_REQUEST", "the authenticator app is not on");
    const checked = await this.#secondFactor(session.accountId, code);
    if (!checked.ok) return checked;
    await this.#d.totp.remove(session.accountId);
    this.#d.log.info("authenticator app turned off", { accountId: session.accountId });
    return ok({ enabled: false });
  }

  /** A code from the app (each used once), or a recovery code (each used once). */
  async #secondFactor(accountId: string, input: string): Promise<Result<"totp" | "recovery">> {
    const now = this.#d.clock.now();
    if (await this.#totpFull(accountId, now)) {
      return fail("RATE_LIMITED", "too many wrong codes; wait 15 minutes and try again", { reason: "too-many-codes" });
    }
    const code = input.replace(/\s/g, "");
    if (/^\d{6}$/.test(code)) {
      const state = await this.#d.totp.get(accountId);
      const step = state?.secret ? matchTotp(state.secret, code, now) : undefined;
      if (step !== undefined) {
        if (await this.#d.totp.useStep(accountId, step)) return ok("totp");
        await this.#totpFailed(accountId, now);
        return fail("INVALID_CODE", "that code was just used; wait for the next one", { reason: "reused-code" });
      }
    } else if (looksLikeRecoveryCode(code) && (await this.#d.totp.useRecoveryCode(accountId, hashRecoveryCode(accountId, code), now))) {
      this.#d.log.info("recovery code used", { accountId });
      return ok("recovery");
    }
    await this.#totpFailed(accountId, now);
    return fail("INVALID_CODE", "that code is not right", { reason: "wrong-code" });
  }

  /** The second step: the ticket from the first, and a code. */
  async finishSecondFactor(ticket: string, code: string, clientIp = ""): Promise<Result<SignedIn>> {
    const now = this.#d.clock.now();
    if (!(await this.#limits.take(`signin:ticket-tries:client:${clientIp}`, TICKET_TRIES_PER_CLIENT_PER_HOUR, HOUR, now))) {
      return fail("RATE_LIMITED", "too many codes tried from here; try again later", { reason: "too-many-codes" });
    }
    const id = sha256Hex(`ticket:${ticket}`);
    const found = await this.#d.tickets.get(id);
    if (!found || found.expiresAt <= now) {
      return fail("INVALID_CODE", "that sign-in took too long; start again", { reason: "expired" });
    }
    // Counted before the code is looked at, and refused past the limit in the same statement.
    if ((await this.#d.tickets.takeAttempt(id, TICKET_MAX_ATTEMPTS)) === undefined) {
      return fail("INVALID_CODE", "too many wrong codes; start again", { reason: "too-many-attempts" });
    }
    if (found.codeHash) {
      // The code emailed for this ticket, and no other: not the authenticator's, not a code sent to sign in by email,
      // not the code of another ticket (the hash is over this ticket's id).
      const typed = code.replace(/\s/g, "");
      if (!/^\d{6}$/.test(typed) || !sameHash(hashEmailCode(id, typed), found.codeHash)) {
        return fail("INVALID_CODE", "that code is not right", { reason: "wrong-code" });
      }
    } else {
      const checked = await this.#secondFactor(found.accountId, code);
      if (!checked.ok) {
        return checked;
      }
    }
    if (!(await this.#d.tickets.consume(id, now))) {
      return fail("INVALID_CODE", "that sign-in was already finished; start again", { reason: "used" });
    }
    const account = await this.#d.accounts.get(found.accountId);
    if (!account || !account.credentials.some((c) => sameRef(c.ref, found.credential))) {
      return fail("INVALID_CODE", "that sign-in method is no longer on the profile; start again", { reason: "gone" });
    }
    return ok(await this.#open(account, found.credential, { client: found.client, ...(found.userAgent ? { userAgent: found.userAgent } : {}) }, now, false, found.method));
  }

  /** The first factor checked out: sign in, or hand out a ticket for the second. */
  async #firstStepDone(account: LinkedAccount, ref: CredentialRef, method: string, info: ClientInfo, created: boolean): Promise<SignInStep> {
    const now = this.#d.clock.now();
    if (!created && (await this.#totpOn(account.accountId))) {
      const ticket = newOpaque();
      await this.#d.tickets.create({
        id: sha256Hex(`ticket:${ticket}`),
        accountId: account.accountId,
        credential: ref,
        method,
        client: info.client,
        userAgent: info.userAgent ?? null,
        createdAt: now,
        expiresAt: now + TICKET_TTL_MS,
        attempts: 0,
      });
      await this.#d.tickets.sweep(now - HOUR);
      return { signedIn: false, needs: "totp", ticket, expiresAt: now + TICKET_TTL_MS };
    }
    return { signedIn: true, ...(await this.#open(account, ref, info, now, created, method)) };
  }

  // --- wallets ---------------------------------------------------------------------

  async #verify(proof: WalletProof, purpose: "login" | "link"): Promise<Result<VerifiedIdentity>> {
    const verified = await this.#d.identity.verify({
      signature: proof.signature,
      expectedDomain: proof.domain,
      network: this.#d.network,
      now: this.#d.clock.now(),
      nonce: proof.nonce,
    });
    if (!verified.ok) return verified;
    if (verified.value.nonce !== proof.nonce) {
      return fail("INVALID_REQUEST", "the nonce sent does not match the challenge that was signed", { field: "nonce" });
    }
    if (verified.value.purpose !== purpose) {
      return fail(
        "INVALID_SIGNATURE",
        purpose === "link"
          ? "adding a wallet needs a signature made for linking; request a challenge with purpose \"link\""
          : "signing in needs a signature made for signing in; request a challenge with purpose \"login\"",
        { reason: "wrong-purpose", purpose: verified.value.purpose },
      );
    }
    return verified;
  }

  async walletSignIn(proof: WalletProof, client: SessionClient, userAgent?: string): Promise<Result<WalletSignInResult>> {
    const verified = await this.#verify(proof, "login");
    if (!verified.ok) return verified;
    const ref: CredentialRef = { kind: "wallet", rewardAddress: verified.value.rewardAddress };
    const now = this.#d.clock.now();
    const info = { publicKeyHex: verified.value.publicKeyHex, ...(proof.label ? { label: proof.label } : {}) };
    let account = await this.#d.accounts.findByCredential(ref);
    if (verified.value.hashed) {
      // Only the hash was signed: the wallet never showed the words. One step of two, and never a new profile.
      return this.#hashedWalletStep(account, ref, { client, ...(userAgent ? { userAgent } : {}) }, now);
    }
    let created = false;
    if (!account) {
      // Wallet first: the wallet starts a profile. It is not complete until
      // an email is verified too (profiles says so in `needs`).
      const made = await this.#d.accounts.create(newAccountId(), ref, now, info);
      if (made.ok) {
        account = made.value;
        created = true;
        this.#d.log.info("profile started with a wallet", { accountId: account.accountId });
      } else {
        // Two first sign-ins with one wallet racing: the other one won.
        account = await this.#d.accounts.findByCredential(ref);
        if (!account) return made;
      }
    }
    // Keep the wallet's name and key current, for the profile page.
    if (!created) await this.#d.accounts.link(account.accountId, ref, now, info);
    return ok({ signedIn: true, ...(await this.#open(account, ref, { client, ...(userAgent ? { userAgent } : {}) }, now, created, "wallet")) });
  }

  /**
   * The wallet signed only the hash of the challenge. That proves the key and nothing about what
   * its holder was shown, so it opens no session: the profile's authenticator app, or a code to
   * the profile's email, is asked for as well. The challenge is used up either way.
   */
  async #hashedWalletStep(account: LinkedAccount | undefined, ref: CredentialRef, info: ClientInfo, now: number): Promise<Result<WalletSignInResult>> {
    const email = account?.credentials
      .filter((c) => c.ref.kind === "email")
      .sort((a, b) => a.linkedAt - b.linkedAt)
      .flatMap((c) => (c.ref.kind === "email" ? [c.ref.email] : []))[0];
    const totp = account ? await this.#totpOn(account.accountId) : false;
    if (!account || (!totp && email === undefined)) {
      return fail(
        "INVALID_SIGNATURE",
        "this wallet signs without showing you the message, so it cannot sign in on its own; sign in with your email, then add the wallet to your profile",
        { reason: "hashed-needs-email" },
      );
    }
    const ticket = newOpaque();
    const id = sha256Hex(`ticket:${ticket}`);
    const base = { id, accountId: account.accountId, credential: ref, method: "wallet", client: info.client, userAgent: info.userAgent ?? null, createdAt: now, attempts: 0 };
    await this.#d.tickets.sweep(now - HOUR);
    if (totp) {
      await this.#d.tickets.create({ ...base, expiresAt: now + TICKET_TTL_MS });
      return ok({ signedIn: false, needs: "totp", ticket, expiresAt: now + TICKET_TTL_MS });
    }
    if (this.#d.devEmailCode === undefined && (await this.#d.tickets.emailedSince(account.accountId, now - HOUR)) >= WALLET_CODES_PER_ACCOUNT_PER_HOUR) {
      return fail("RATE_LIMITED", "too many sign-in codes sent for this wallet in the last hour; use the latest one, or try again later");
    }
    const code = this.#d.devEmailCode ?? newEmailCode();
    await this.#d.tickets.create({ ...base, expiresAt: now + CODE_TTL_MS, codeHash: hashEmailCode(id, code) });
    await this.#d.mailer.send({ to: email!, ...walletCodeBody(code) });
    this.#d.log.info("wallet sign-in code sent", { to: maskEmail(email!), accountId: account.accountId });
    return ok({ signedIn: false, needs: "email-code", ticket, expiresAt: now + CODE_TTL_MS, sentTo: maskEmail(email!) });
  }

  async linkWallet(session: Session, proof: WalletProof): Promise<Result<LinkedAccount>> {
    const verified = await this.#verify(proof, "link");
    if (!verified.ok) return verified;
    const linked = await this.#d.accounts.link(
      session.accountId,
      { kind: "wallet", rewardAddress: verified.value.rewardAddress },
      this.#d.clock.now(),
      { publicKeyHex: verified.value.publicKeyHex, ...(proof.label ? { label: proof.label } : {}) },
    );
    if (linked.ok) {
      this.#d.log.info("wallet linked", { accountId: session.accountId });
    }
    return linked;
  }

  async unlinkWallet(session: Session, rewardAddress: string): Promise<Result<LinkedAccount>> {
    return this.unlink(session, { kind: "wallet", rewardAddress });
  }

  /** Take a sign-in method off the profile. The last email, the last wallet, and the last method, stay. */
  async unlink(session: Session, ref: CredentialRef): Promise<Result<LinkedAccount>> {
    const result = await this.#d.accounts.unlink(session.accountId, ref);
    if (result.ok) {
      // A removed method keeps no way in: sessions it opened end with it.
      await this.#d.sessions.revokeByCredential(session.accountId, ref);
      this.#d.log.info("sign-in method removed", { accountId: session.accountId, kind: ref.kind });
    }
    return result;
  }

  /**
   * Start over. A profile that was started with one of the two things it
   * needs (an email or a wallet) and never got the other is taken away, and
   * what it held is free again. It is the way out for someone whose email
   * (or wallet) turns out to be on a profile already: they sign in to that
   * one, and add the other thing there. A profile with both an email and a
   * wallet, or with a username, is never removed this way.
   */
  async abandon(session: Session): Promise<Result<{ abandoned: true }>> {
    const account = await this.#account(session);
    const has = (kind: string) => account.credentials.some((c) => c.ref.kind === kind);
    if (has("email") && has("wallet")) {
      return fail("CONFLICT", "this profile has an email and a wallet, so it stays; sign out instead", { reason: "finished" });
    }
    if ((await this.#d.people?.get(account.accountId))?.username) {
      return fail("CONFLICT", "this profile has a username, so it stays; sign out instead", { reason: "has-username" });
    }
    if (!this.#d.unfinished || !(await this.#d.unfinished.removeUnfinished(account.accountId))) {
      return fail("CONFLICT", "this profile cannot be started over; sign out instead", { reason: "not-removable" });
    }
    this.#d.log.info("unfinished profile removed", { accountId: account.accountId });
    return ok({ abandoned: true });
  }

  // --- OAuth (Google) ------------------------------------------------------------------------------

  /**
   * Begin the round trip: a `state` for the provider to echo, a PKCE
   * verifier kept here, and a `binding` for the caller to set as a cookie so
   * the callback must come back to the same browser.
   */
  async oauthStart(provider: OAuthProvider, mode: "signin" | "link", redirectUri: string, session?: Session): Promise<Result<{ url: string; binding: string }>> {
    if (mode === "link" && !session) return fail("NOT_SIGNED_IN", "sign in first, then connect Google");
    const now = this.#d.clock.now();
    const state = newOpaque();
    const binding = newOpaque();
    const codeVerifier = newOpaque(48);
    await this.#d.oauthStates.sweep(now);
    await this.#d.oauthStates.create({
      id: sha256Hex(`oauth-state:${state}`),
      bindingHash: sha256Hex(`oauth-binding:${binding}`),
      providerId: provider.id,
      mode,
      accountId: mode === "link" ? session!.accountId : null,
      codeVerifier,
      createdAt: now,
      expiresAt: now + OAUTH_STATE_TTL_MS,
    });
    return ok({ url: provider.authorizeUrl({ state, redirectUri, codeChallenge: pkceChallenge(codeVerifier), scopes: ["openid", "email"] }), binding });
  }

  /**
   * The provider sent the browser back. The state must be one we issued,
   * unused, unexpired, for this provider and this browser; the code is
   * traded with the PKCE verifier. Then:
   *   * link — attach to the signed-in account that started it;
   *   * sign in — the account that already has this identity; else the one
   *     with this verified email (and attach it); else a new account,
   *     anchored on that email.
   */
  async oauthFinish(
    provider: OAuthProvider,
    input: { code: string; state: string; binding: string | undefined; redirectUri: string },
    info: ClientInfo,
    session?: Session,
  ): Promise<Result<{ mode: "link"; account: LinkedAccount } | { mode: "signin"; step: SignInStep }>> {
    const now = this.#d.clock.now();
    const state = await this.#d.oauthStates.take(sha256Hex(`oauth-state:${input.state}`));
    if (!state || state.expiresAt <= now || state.providerId !== provider.id) {
      return fail("INVALID_REQUEST", "that sign-in link has expired or was already used; start again", { reason: "bad-state" });
    }
    if (!input.binding || !sameHash(sha256Hex(`oauth-binding:${input.binding}`), state.bindingHash)) {
      return fail("INVALID_REQUEST", "that sign-in was started in another browser; start again here", { reason: "bad-state" });
    }
    const exchanged = await provider.exchangeCode(input.code, input.redirectUri, state.codeVerifier);
    if (!exchanged.ok) return exchanged;
    const who = exchanged.value;
    const ref: CredentialRef = { kind: "oauth", providerId: provider.id, subject: who.subject };
    const label = who.email && who.emailVerified ? who.email : undefined;

    if (state.mode === "link") {
      if (!session || session.accountId !== state.accountId) {
        return fail("NOT_SIGNED_IN", "sign in again, then connect Google", { reason: "session-changed" });
      }
      const linked = await this.#d.accounts.link(session.accountId, ref, now, label ? { label } : {});
      if (linked.ok) this.#d.log.info("oauth linked", { accountId: session.accountId, provider: provider.id });
      return linked.ok ? ok({ mode: "link", account: linked.value }) : linked;
    }

    const holder = await this.#d.accounts.findByCredential(ref);
    if (holder) {
      if (label) await this.#d.accounts.link(holder.accountId, ref, now, { label });
      return ok({ mode: "signin", step: await this.#firstStepDone(holder, ref, provider.id, info, false) });
    }
    if (!who.email || !who.emailVerified) {
      return fail("INVALID_REQUEST", "Google did not confirm that email address, so it cannot sign you in", { reason: "email-not-verified" });
    }
    const emailRef: CredentialRef = { kind: "email", email: who.email.toLowerCase() };
    const byEmail = await this.#d.accounts.findByCredential(emailRef);
    if (byEmail) {
      const linked = await this.#d.accounts.link(byEmail.accountId, ref, now, { label: who.email });
      if (!linked.ok) return linked;
      return ok({ mode: "signin", step: await this.#firstStepDone(linked.value, ref, provider.id, info, false) });
    }
    const made = await this.#d.accounts.create(newAccountId(), emailRef, now);
    if (!made.ok) return made;
    const linked = await this.#d.accounts.link(made.value.accountId, ref, now, { label: who.email });
    if (!linked.ok) return linked;
    return ok({ mode: "signin", step: await this.#firstStepDone(linked.value, ref, provider.id, info, true) });
  }

  // --- what the profile page shows ---------------------------------------------------------------------

  async #account(session: Session): Promise<LinkedAccount> {
    const account = await this.#d.accounts.get(session.accountId);
    if (!account) throw new CardafinError("NOT_SIGNED_IN", "this session's account no longer exists; sign in again");
    return account;
  }

  async methods(session: Session): Promise<MethodsView> {
    const account = await this.#account(session);
    const password = await this.#d.passwords.get(account.accountId);
    const totp = await this.#d.totp.get(account.accountId);
    const credentials = account.credentials;
    const emails = credentials.filter((c) => c.ref.kind === "email");
    const walletCount = credentials.filter((c) => c.ref.kind === "wallet").length;
    const only = credentials.length <= 1;
    const removable = (kind: string): { removable: boolean; reason: string | null } =>
      only
        ? { removable: false, reason: ONLY_WAY_IN }
        : kind === "email" && emails.length <= 1
          ? { removable: false, reason: LAST_EMAIL }
          : kind === "wallet" && walletCount <= 1
            ? { removable: false, reason: LAST_WALLET }
            : { removable: true, reason: null };
    const google = credentials.find((c) => c.ref.kind === "oauth" && c.ref.providerId === "google");
    return {
      emails: emails.map((c) => ({
        email: c.ref.kind === "email" ? c.ref.email : "",
        verified: true,
        linkedAt: c.linkedAt,
        lastUsedAt: c.lastUsedAt ?? null,
        ...removable("email"),
      })),
      password: { set: Boolean(password), updatedAt: password?.updatedAt ?? null, ...(credentials.length > 0 ? { removable: true, reason: null } : { removable: false, reason: ONLY_WAY_IN }) },
      totp: {
        enabled: Boolean(totp?.secret),
        enabledAt: totp?.enabledAt ?? null,
        recoveryCodesLeft: totp?.secret ? await this.#d.totp.recoveryCodesLeft(account.accountId) : 0,
      },
      google: google
        ? { linked: true, email: google.label ?? null, linkedAt: google.linkedAt, lastUsedAt: google.lastUsedAt ?? null, ...removable("oauth") }
        : { linked: false, email: null, linkedAt: null, lastUsedAt: null, removable: false, reason: null },
      wallets: credentials.flatMap((c) =>
        c.ref.kind === "wallet"
          ? [{ rewardAddress: c.ref.rewardAddress, label: c.label ?? null, linkedAt: c.linkedAt, lastUsedAt: c.lastUsedAt ?? null, ...removable("wallet") }]
          : [],
      ),
    };
  }

  async listSessions(session: Session): Promise<SessionListView[]> {
    const account = await this.#account(session);
    const listed = await this.#d.sessions.listForAccount(account.accountId, this.#d.clock.now());
    const labelOf = (ref: CredentialRef): string | null => account.credentials.find((c) => sameRef(c.ref, ref))?.label ?? null;
    return listed.map(({ session: s, method, userAgent, lastSeenAt }: ListedSession) => ({
      id: s.id,
      current: s.id === session.id,
      client: s.client,
      method: method ?? methodOf(s.credential),
      signedInWith:
        s.credential.kind === "email"
          ? { kind: "email", value: s.credential.email, label: null }
          : s.credential.kind === "wallet"
            ? { kind: "wallet", value: s.credential.rewardAddress, label: labelOf(s.credential) }
            : { kind: "oauth", value: s.credential.providerId, label: labelOf(s.credential) },
      userAgent,
      issuedAt: s.issuedAt,
      lastSeenAt,
      expiresAt: s.expiresAt,
    }));
  }

  async revokeSession(session: Session, id: string): Promise<Result<{ revoked: true; current: boolean }>> {
    if (!(await this.#d.sessions.revokeForAccount(session.accountId, id))) {
      return fail("INVALID_REQUEST", "no such session on this profile", { field: "id" });
    }
    return ok({ revoked: true, current: id === session.id });
  }

  async signOutOthers(session: Session): Promise<number> {
    return this.#d.sessions.revokeOthers(session.accountId, session.id);
  }

  // --- sessions ----------------------------------------------------------------------

  async #open(account: LinkedAccount, ref: CredentialRef, info: ClientInfo, now: number, created: boolean, method: string): Promise<SignedIn> {
    const token = newSessionToken();
    const session = sessionFor(token, account.accountId, ref, info.client, now, SESSION_TTL_MS);
    await this.#d.sessions.create(session, { method, ...(info.userAgent ? { userAgent: info.userAgent } : {}) });
    await this.#d.accounts.touch(ref, now);
    await this.#d.sessions.sweep(now);
    const fresh = (await this.#d.accounts.get(account.accountId)) ?? account;
    return { session, token, account: fresh, created };
  }

  async signOut(session: Session | undefined): Promise<void> {
    if (session) await this.#d.sessions.revoke(session.id);
  }

  async signOutEverywhere(session: Session): Promise<number> {
    return this.#d.sessions.revokeAllForAccount(session.accountId);
  }
}

export function requireService<T>(service: T | undefined): T {
  if (service === undefined) {
    throw new CardafinError("NOT_CONFIGURED", "sign-in needs a database and a mailer, which this server was started without");
  }
  return service;
}
