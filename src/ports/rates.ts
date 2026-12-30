// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What ADA is worth in ordinary money. On a test network nothing is worth
// anything, so the rates capability makes them up and says so; on mainnet
// they come through this port from a public price source.

export type Rates = {
  /** Who said so: "made-up", or the name of the source ("CoinGecko"). */
  readonly source: string;
  /** When the source was last read, ms since the epoch. */
  readonly at: number;
  /** One ADA in each currency: { USD: 0.38, EUR: 0.35 }. */
  readonly ada: Readonly<Record<string, number>>;
  /** One smallest unit of a token, in lovelace, where known: { "<policy><name>": 12.5 }. */
  readonly tokens: Readonly<Record<string, number>>;
};

export interface RateSource {
  /** The latest rates. May answer from a cache; rejects when the source cannot be read and nothing is cached. */
  current(): Promise<Rates>;
}
