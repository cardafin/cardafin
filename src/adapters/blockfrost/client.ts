// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The one place that talks HTTP to a Blockfrost-style API: blockfrost.io,
// Demeter's Blockfrost port, or a Dolos / Yaci "minibf" you run yourself.
// Written against `fetch`; no SDK.
//
// What it owns, so nothing above it has to think about them:
//   * the rate limit — a token bucket (requests a second, a small burst) and
//     a cap on requests in flight. The free tiers are small (Blockfrost 10/s,
//     Demeter 5/s), and going over is answered with 429s that help no one;
//   * retries — 429 and 5xx and a dropped connection are tried again, a few
//     times, further apart each time, honouring Retry-After when one is sent.
//     A 429 also empties the bucket, so everything else slows down too;
//   * a cache, by path, with a lifetime the caller chooses, and one request
//     for many callers asking the same thing at once;
//   * paging — `all()` follows ?page= until a short page;
//   * errors — a 404 is an answer ("nothing there": `undefined`), anything
//     else that is not a 2xx is a PROVIDER_ERROR that says which path and
//     what the API said, never the key.

import { CardafinError } from "../../core/errors.ts";

export type BlockfrostClientOptions = {
  /** "https://cardano-preprod.blockfrost.io/api/v0" — no trailing slash needed. */
  readonly baseUrl: string;
  /** Sent as the `project_id` header. Optional: a local minibf needs none. */
  readonly projectId?: string;
  /** Requests a second, on average. Default 8 (Blockfrost allows 10). */
  readonly requestsPerSecond?: number;
  /** How many may go at once after a quiet spell. Default 2 × requestsPerSecond. */
  readonly burst?: number;
  /** Requests in flight at once. Default 6. */
  readonly concurrency?: number;
  /** Tries after the first, for 429 / 5xx / network errors. Default 4. */
  readonly retries?: number;
  /** One request's time limit. Default 20 s. */
  readonly timeoutMs?: number;
  /** Cache entries kept. Default 5000. */
  readonly cacheSize?: number;
  readonly fetch?: typeof fetch;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  /** Called on every retry and failure, for the log. Never given the key. */
  readonly onEvent?: (event: { kind: "retry" | "error"; path: string; status: number | null; attempt: number; waitMs: number }) => void;
};

export type GetOptions = {
  /** Keep the answer this long (ms). 0 or absent: do not cache. */
  readonly ttl?: number;
  readonly query?: Readonly<Record<string, string | number | undefined>>;
};

export type ClientHealth = {
  ok: boolean;
  requests: number;
  cacheHits: number;
  retries: number;
  failures: number;
  consecutiveFailures: number;
  lastOkAt: number | null;
  lastError: { at: number; path: string; status: number | null; message: string } | null;
};

const PAGE_SIZE = 100;
/** The furthest `all()` will page unless told otherwise: 100 pages, 10,000 rows. */
const MAX_PAGES = 100;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 15_000;

type CacheEntry = { until: number; value: unknown };

export class BlockfrostClient {
  readonly baseUrl: string;
  readonly #projectId: string | undefined;
  readonly #rate: number;
  readonly #burst: number;
  readonly #concurrency: number;
  readonly #retries: number;
  readonly #timeoutMs: number;
  readonly #cacheSize: number;
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #sleep: (ms: number) => Promise<void>;
  readonly #onEvent: BlockfrostClientOptions["onEvent"];

  /** Tokens in the bucket, and when it was last topped up. */
  #tokens: number;
  #filledAt: number;
  #inFlight = 0;
  readonly #waiting: (() => void)[] = [];
  readonly #cache = new Map<string, CacheEntry>();
  readonly #pending = new Map<string, Promise<unknown>>();
  /** Paths whose 404 said "this API has no such route", not "the chain has no such thing". */
  readonly #noRoute = new Set<string>();
  readonly #health: ClientHealth = { ok: true, requests: 0, cacheHits: 0, retries: 0, failures: 0, consecutiveFailures: 0, lastOkAt: null, lastError: null };

  constructor(opts: BlockfrostClientOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.#projectId = opts.projectId && opts.projectId !== "" ? opts.projectId : undefined;
    this.#rate = Math.max(0.1, opts.requestsPerSecond ?? 8);
    this.#burst = Math.max(1, opts.burst ?? Math.ceil(this.#rate * 2));
    this.#concurrency = Math.max(1, opts.concurrency ?? 6);
    this.#retries = Math.max(0, opts.retries ?? 4);
    this.#timeoutMs = opts.timeoutMs ?? 20_000;
    this.#cacheSize = opts.cacheSize ?? 5000;
    this.#fetch = opts.fetch ?? fetch;
    this.#now = opts.now ?? Date.now;
    this.#sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.#onEvent = opts.onEvent;
    this.#tokens = this.#burst;
    this.#filledAt = this.#now();
  }

  health(): ClientHealth {
    return { ...this.#health, lastError: this.#health.lastError ? { ...this.#health.lastError } : null };
  }

  /**
   * Did the API say it has no such route when `path` was last asked for (and answered `undefined`)?
   * Blockfrost answers 404 for a thing the chain has never seen; a reader that only resembles it
   * (Yaci Store) also answers 404 for a route it does not have, and says so in the body. The two
   * must not be confused: one is an empty wallet, the other is a question to ask another way.
   */
  lacksRoute(path: string): boolean {
    return this.#noRoute.has(path);
  }

  /** Forget cached answers whose path starts with `prefix` (after a submit, say). */
  forget(prefix = ""): void {
    for (const key of this.#cache.keys()) if (key.startsWith(prefix)) this.#cache.delete(key);
  }

  // --- the limiter ---------------------------------------------------------------------

  #refill(): void {
    const now = this.#now();
    const elapsed = Math.max(0, now - this.#filledAt);
    this.#tokens = Math.min(this.#burst, this.#tokens + (elapsed / 1000) * this.#rate);
    this.#filledAt = now;
  }

  /** Wait for a place in flight and a token. Resolves in the order asked. */
  async #acquire(): Promise<void> {
    if (this.#inFlight >= this.#concurrency) {
      await new Promise<void>((resolve) => this.#waiting.push(resolve));
    } else {
      this.#inFlight += 1;
    }
    for (;;) {
      this.#refill();
      if (this.#tokens >= 1) {
        this.#tokens -= 1;
        return;
      }
      await this.#sleep(Math.max(1, Math.ceil(((1 - this.#tokens) / this.#rate) * 1000)));
    }
  }

  #release(): void {
    const next = this.#waiting.shift();
    // The place is handed straight on, so the count does not change.
    if (next) next();
    else this.#inFlight -= 1;
  }

  // --- requests ------------------------------------------------------------------------

  #url(path: string, query?: GetOptions["query"]): string {
    const params = Object.entries(query ?? {}).filter(([, v]) => v !== undefined);
    const qs = params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
    return `${this.baseUrl}${path}${qs ? `?${qs}` : ""}`;
  }

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    return { accept: "application/json", ...(this.#projectId ? { project_id: this.#projectId } : {}), ...extra };
  }

  #failed(path: string, status: number | null, message: string): CardafinError {
    this.#health.failures += 1;
    this.#health.consecutiveFailures += 1;
    this.#health.ok = false;
    this.#health.lastError = { at: this.#now(), path, status, message };
    this.#onEvent?.({ kind: "error", path, status, attempt: 0, waitMs: 0 });
    const hint =
      status === 401 || status === 403
        ? " (the chain reader refused the key: check BLOCKFROST_PROJECT_ID and that it is for this network)"
        : status === 402
          ? " (the chain reader's daily allowance is used up)"
          : status === 418
            ? " (the chain reader has banned this key for a while, for sending too much)"
            : "";
    return new CardafinError("PROVIDER_ERROR", `the chain reader answered ${status ?? "nothing"} for ${path}: ${message}${hint}`, { path, status });
  }

  /**
   * One HTTP exchange with the limiter and retries around it. Resolves with
   * the response for anything final (2xx, 4xx other than 429); throws a
   * PROVIDER_ERROR when it stays unreachable.
   */
  async #exchange(path: string, url: string, init: RequestInit, attempts?: { sent: number }): Promise<Response> {
    let lastStatus: number | null = null;
    let lastMessage = "no answer";
    for (let attempt = 0; attempt <= this.#retries; attempt++) {
      await this.#acquire();
      let res: Response | undefined;
      let retryAfterMs: number | undefined;
      try {
        this.#health.requests += 1;
        if (attempts) attempts.sent += 1;
        res = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(this.#timeoutMs) });
      } catch (error) {
        lastStatus = null;
        lastMessage = error instanceof Error ? error.message : String(error);
      } finally {
        this.#release();
      }
      if (res) {
        if (res.status !== 429 && res.status < 500) return res;
        lastStatus = res.status;
        lastMessage = await errorMessage(res);
        const header = Number(res.headers.get("retry-after"));
        if (Number.isFinite(header) && header > 0) retryAfterMs = Math.min(header * 1000, 60_000);
        // Over the limit: everyone waits, not just this request.
        if (res.status === 429) this.#tokens = Math.min(this.#tokens, 0);
      }
      if (attempt === this.#retries) break;
      const waitMs = retryAfterMs ?? Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** attempt);
      this.#health.retries += 1;
      this.#onEvent?.({ kind: "retry", path, status: lastStatus, attempt: attempt + 1, waitMs });
      await this.#sleep(waitMs);
    }
    throw this.#failed(path, lastStatus, lastMessage);
  }

  #ok(): void {
    this.#health.ok = true;
    this.#health.consecutiveFailures = 0;
    this.#health.lastOkAt = this.#now();
  }

  #remember(key: string, value: unknown, ttl: number): void {
    if (ttl <= 0) return;
    this.#cache.delete(key);
    this.#cache.set(key, { until: this.#now() + ttl, value });
    while (this.#cache.size > this.#cacheSize) this.#cache.delete(this.#cache.keys().next().value!);
  }

  /**
   * GET a path. `undefined` for a 404: on this API that means "the chain has
   * never seen that", which for an address or a stake key is an ordinary
   * answer, not a failure.
   */
  async get<T>(path: string, opts: GetOptions = {}): Promise<T | undefined> {
    const url = this.#url(path, opts.query);
    const key = url.slice(this.baseUrl.length);
    const ttl = opts.ttl ?? 0;
    if (ttl > 0) {
      const hit = this.#cache.get(key);
      if (hit && hit.until > this.#now()) {
        this.#health.cacheHits += 1;
        return hit.value as T | undefined;
      }
    }
    const running = this.#pending.get(key);
    if (running) return running as Promise<T | undefined>;
    const request = (async (): Promise<T | undefined> => {
      const res = await this.#exchange(path, url, { method: "GET", headers: this.#headers() });
      if (res.status === 404) {
        if (await saysNoRoute(res)) {
          this.#noRoute.add(path);
          // A route that is not there will not appear: no need to ask again soon.
          this.#ok();
          this.#remember(key, undefined, Math.max(ttl, 10 * 60_000));
          return undefined;
        }
        this.#noRoute.delete(path);
        this.#ok();
        // Not there *yet* is common (a fresh address), so a miss is kept only briefly.
        this.#remember(key, undefined, Math.min(ttl, 10_000));
        return undefined;
      }
      if (!res.ok) throw this.#failed(path, res.status, await errorMessage(res));
      let body: unknown;
      try {
        body = await res.json();
      } catch {
        throw this.#failed(path, res.status, "the answer was not JSON");
      }
      this.#ok();
      this.#remember(key, body, ttl);
      return body as T;
    })().finally(() => this.#pending.delete(key));
    this.#pending.set(key, request);
    return request;
  }

  /**
   * Every row of a paged list: ?count=100&page=1, 2, … until a short page.
   * `[]` when the thing listed does not exist. `maxPages` bounds a list that
   * could be the whole chain; `truncated` says the bound was hit.
   */
  async all<T>(path: string, opts: GetOptions & { maxPages?: number; order?: "asc" | "desc" } = {}): Promise<T[] & { truncated?: boolean }> {
    const out: T[] & { truncated?: boolean } = [];
    const maxPages = opts.maxPages ?? MAX_PAGES;
    for (let page = 1; ; page++) {
      if (page > maxPages) {
        out.truncated = true;
        break;
      }
      const rows = await this.get<T[]>(path, { ...(opts.ttl !== undefined ? { ttl: opts.ttl } : {}), query: { ...opts.query, count: PAGE_SIZE, page, ...(opts.order ? { order: opts.order } : {}) } });
      if (rows === undefined) break;
      if (!Array.isArray(rows)) throw this.#failed(path, 200, "expected a list");
      out.push(...rows);
      if (rows.length < PAGE_SIZE) break;
    }
    return out;
  }

  /**
   * POST raw bytes (a signed transaction). Not retried on a 4xx — the API
   * has judged it — and never cached. Resolves with the status and the
   * parsed body either way, so the caller can say why it was refused.
   * `attempts.sent`, when given, counts how many times the bytes were sent:
   * more than one means an earlier try got no final answer (a timeout, a
   * 5xx) — and may have got through all the same.
   */
  async postBytes(path: string, body: Uint8Array, contentType: string, attempts: { sent: number } = { sent: 0 }): Promise<{ status: number; ok: boolean; body: unknown }> {
    const res = await this.#exchange(path, this.#url(path), { method: "POST", headers: this.#headers({ "content-type": contentType }), body }, attempts);
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      // Some servers answer a bare hash or a plain message.
    }
    if (res.ok) this.#ok();
    return { status: res.status, ok: res.ok, body: parsed };
  }
}

/**
 * A 404 that means "no such route": Spring's (Yaci Store's) problem document says
 * `"detail": "No endpoint GET /api/v1/…"`. Blockfrost's own 404 says "The requested
 * component has not been found", which is about the chain, and is not this.
 */
async function saysNoRoute(res: Response): Promise<boolean> {
  try {
    const body = (await res.clone().json()) as { detail?: unknown };
    return typeof body?.detail === "string" && /^No (endpoint|static resource|handler)\b/i.test(body.detail);
  } catch {
    return false;
  }
}

/** What an error response says, from Blockfrost's `{ status_code, error, message }` or whatever came instead (Demeter's 401 and 429 are empty). */
async function errorMessage(res: Response): Promise<string> {
  let text = "";
  try {
    text = await res.text();
  } catch {
    return res.statusText || "no body";
  }
  if (text === "") return res.statusText || "no body";
  try {
    const body = JSON.parse(text) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string") return body.message;
    if (typeof body.error === "string") return body.error;
  } catch {
    // Not JSON: say what it said.
  }
  return text.slice(0, 300);
}
