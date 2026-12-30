// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// rates: what ADA is worth in ordinary money, for "Convert".
//
// A test network's ADA is worth nothing, so there the rates are made up and
// labelled "made-up": the pages show "Made-up rates". On mainnet they come
// from the configured source (ctx.rates); if that cannot be read the answer
// is 503, never a made-up number next to real money.

import { isMainnet } from "../../core/network.ts";
import type { Rates } from "../../ports/rates.ts";
import type { CapabilityContext, CapabilityModule, CapabilityRoute } from "../types.ts";

export const MADE_UP_RATES: Omit<Rates, "at"> = {
  source: "made-up",
  ada: { USD: 0.3807, EUR: 0.3521, GBP: 0.3012, INR: 32.36, JPY: 58.4, AUD: 0.5832, CAD: 0.5301 },
  tokens: {},
};

function routes(ctx: CapabilityContext): readonly CapabilityRoute[] {
  return [
    {
      method: "GET",
      path: "/rates",
      access: "public",
      handler: async () => {
        if (!isMainnet(ctx.network)) {
          return { status: 200, body: { ...MADE_UP_RATES, at: ctx.clock.now() } };
        }
        if (!ctx.rates) {
          return { status: 503, body: { error: { code: "RATES_UNAVAILABLE", message: "no price source is configured" } } };
        }
        try {
          return { status: 200, body: await ctx.rates.current() };
        } catch (error) {
          ctx.log.warn("rates: the price source could not be read", { reason: error instanceof Error ? error.message : String(error) });
          return { status: 503, body: { error: { code: "RATES_UNAVAILABLE", message: "the price source could not be read" } } };
        }
      },
    },
  ];
}

export const ratesCapability: CapabilityModule = {
  name: "rates",
  summary: "What ADA is worth in ordinary money: made up on test networks, from a price source on mainnet.",
  routes,
};
