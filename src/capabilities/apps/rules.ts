// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What this module accepts from outside, checked in one place. Everything
// here is typed by a stranger (a website's address, a return address, a
// callback URL, a scope list, an amount) and is treated as hostile: parsed,
// compared exactly, and refused when in doubt. Pure functions.

import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";

export const SCOPES = ["openid", "profile", "email", "wallet"] as const;
export type Scope = (typeof SCOPES)[number];

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);
const DNS_NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

const hostOf = (domain: string): string => domain.replace(/:\d+$/, "");

/** A website that only its developer can reach: plain http is fine there, and nowhere else. */
export const isLocal = (domain: string): boolean => LOCAL_HOSTS.has(hostOf(domain));

/** "https://plotmap.com", or "http://localhost:8809" for a local one. */
export const originOf = (domain: string): string => `${isLocal(domain) ? "http" : "https"}://${domain}`;

/**
 * What a person typed as their website's address → its domain: "plotmap.com",
 * "shop.example.com", "localhost:8809". A scheme and a trailing path are
 * dropped; anything else odd is refused.
 */
export function parseDomain(input: unknown): Result<string> {
  const bad = (message: string) => fail("INVALID_REQUEST", message, { field: "address" });
  if (typeof input !== "string" || input.trim() === "") return bad("Type your website's address, like plotmap.com.");
  let text = input.trim().toLowerCase();
  if (text.length > 300) return bad("That is too long to be a website's address.");
  if (!/^[a-z][a-z0-9+.-]*:\/\//.test(text)) text = `https://${text}`;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return bad("That is not a website's address. It looks like plotmap.com.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return bad("A website's address starts with https://.");
  if (url.username !== "" || url.password !== "") return bad("Leave out the name and password.");
  const host = url.hostname;
  if (!LOCAL_HOSTS.has(host) && !DNS_NAME.test(host)) return bad("That is not a website's address. It looks like plotmap.com.");
  if (url.port !== "" && !LOCAL_HOSTS.has(host)) return bad("Leave out the port: a website people use is on the usual one.");
  return ok(url.port ? `${host}:${url.port}` : host);
}

/**
 * A URL on the website itself, written exactly as it will be compared:
 * https (http only on a local one), that host and no other, no name or
 * password, no fragment, and already in its normal form.
 */
function ownUrl(domain: string, input: unknown, field: string, what: string): Result<string> {
  const bad = (message: string) => fail("INVALID_REQUEST", message, { field });
  if (typeof input !== "string" || input === "" || input.length > 500) return bad(`${what} is a URL on ${domain}.`);
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return bad(`${what} is a whole URL, like ${originOf(domain)}/signin/cardafin/back.`);
  }
  if (url.origin !== originOf(domain)) return bad(`${what} must start with ${originOf(domain)}/ and nothing else.`);
  if (url.username !== "" || url.password !== "") return bad("Leave out the name and password.");
  if (url.hash !== "" || input.includes("#")) return bad("Leave out the part after #.");
  if (url.href !== input) return bad(`Write it in its plain form: ${url.href}`);
  return ok(input);
}

export const checkRedirectUri = (domain: string, input: unknown): Result<string> => ownUrl(domain, input, "redirectUris", "A return address");
export const checkWebhookUrl = (domain: string, input: unknown): Result<string> => ownUrl(domain, input, "url", "The callback address");

/** Where a website's sign-in comes back to unless its owner says otherwise. */
export const defaultRedirectUri = (domain: string): string => `${originOf(domain)}/signin/cardafin/back`;

/** "openid profile email" → the scopes asked, in the fixed order. Needs openid; nothing unknown. */
export function parseScope(input: string | null | undefined): Scope[] | undefined {
  const asked = (input ?? "").split(/ +/).filter(Boolean);
  if (!asked.includes("openid") || asked.some((s) => !(SCOPES as readonly string[]).includes(s))) return undefined;
  return SCOPES.filter((s) => asked.includes(s));
}

/** "12.5" with `decimals` → "12500000". Undefined for anything that is not a positive amount. */
export function toSmallest(amount: unknown, decimals: number): string | undefined {
  const text = typeof amount === "number" ? String(amount) : amount;
  if (typeof text !== "string") return undefined;
  const m = /^([0-9]{1,15})(?:\.([0-9]{1,18}))?$/.exec(text.trim());
  if (!m) return undefined;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  if (frac.length > decimals) return undefined;
  const n = BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, "0") || "0");
  return n > 0n ? n.toString() : undefined;
}

/** "12500000" with `decimals` → "12.5". */
export function fromSmallest(quantity: string, decimals: number): string {
  const n = BigInt(quantity);
  if (decimals === 0) return n.toString();
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return `${n / base}${frac ? `.${frac}` : ""}`;
}

/** "@Shop" or "shop" → "shop"; undefined if it cannot be a username. */
export function usernameOf(input: unknown): string | undefined {
  if (typeof input !== "string") return undefined;
  const name = input.trim().replace(/^@/, "").toLowerCase();
  return /^[a-z0-9_]{1,30}$/.test(name) ? name : undefined;
}

/** A short line of plain text from outside: trimmed, control characters refused, capped. */
export function plainText(input: unknown, max: number): string | null | undefined {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "string") return undefined;
  const text = input.trim();
  // eslint-disable-next-line no-control-regex
  if (text.length > max || /[\u0000-\u001f\u007f]/.test(text)) return undefined;
  return text === "" ? null : text;
}
