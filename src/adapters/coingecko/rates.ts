// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Real ADA prices from CoinGecko's public API (no key), read at most once
// every five minutes. A failed read answers with the last good rates for up
// to an hour, then rejects: an old price is better than none, a stale one is not.

import type { Clock } from "../../ports/clock.ts";
import type { Rates, RateSource } from "../../ports/rates.ts";

export const COINGECKO_URL = "https://api.coingecko.com/api/v3/simple/price";
const CURRENCIES = ["USD", "EUR", "GBP", "INR", "JPY", "AUD", "CAD"] as const;
const FRESH_MS = 5 * 60_000;
const USABLE_MS = 60 * 60_000;

export type CoinGeckoOptions = {
  readonly clock: Clock;
  readonly fetch?: typeof fetch;
  readonly url?: string;
};

/** Turn CoinGecko's answer into rates, or undefined if it is not one. */
export function parseCoinGecko(body: unknown, at: number): Rates | undefined {
  const cardano = (body as { cardano?: Record<string, unknown> } | null)?.cardano;
  if (!cardano || typeof cardano !== "object") return undefined;
  const ada: Record<string, number> = {};
  for (const currency of CURRENCIES) {
    const value = cardano[currency.toLowerCase()];
    if (typeof value === "number" && Number.isFinite(value) && value > 0) ada[currency] = value;
  }
  return Object.keys(ada).length > 0 ? { source: "CoinGecko", at, ada, tokens: {} } : undefined;
}

export class CoinGeckoRates implements RateSource {
  private last: Rates | undefined;
  private pending: Promise<Rates> | undefined;
  private readonly clock: Clock;
  private readonly fetcher: typeof fetch;
  private readonly url: string;

  constructor(options: CoinGeckoOptions) {
    this.clock = options.clock;
    this.fetcher = options.fetch ?? fetch;
    this.url = options.url ?? COINGECKO_URL;
  }

  async current(): Promise<Rates> {
    const now = this.clock.now();
    if (this.last && now - this.last.at < FRESH_MS) return this.last;
    this.pending ??= this.read(now).finally(() => {
      this.pending = undefined;
    });
    try {
      return await this.pending;
    } catch (error) {
      if (this.last && now - this.last.at < USABLE_MS) return this.last;
      throw error;
    }
  }

  private async read(now: number): Promise<Rates> {
    const res = await this.fetcher(`${this.url}?ids=cardano&vs_currencies=${CURRENCIES.join(",").toLowerCase()}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`price source answered ${res.status}`);
    const rates = parseCoinGecko(await res.json(), now);
    if (!rates) throw new Error("price source answered without a price");
    this.last = rates;
    return rates;
  }
}
