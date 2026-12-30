// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// networks: which network this site is on, and where the same site runs on
// the others. One server serves one network; the switch in the rail is a
// link to the same page on the other network's site.

import { isMainnet } from "../../core/network.ts";
import type { CapabilityContext, CapabilityModule, CapabilityRoute } from "../types.ts";

function routes(ctx: CapabilityContext): readonly CapabilityRoute[] {
  return [
    {
      method: "GET",
      path: "/networks",
      access: "public",
      handler: () => {
        const others = (ctx.sites ?? []).filter((s) => s.name !== ctx.network);
        // A private devnet is never shown as the public test network it stands in for.
        const name = ctx.networkName ?? ctx.network;
        return {
          status: 200,
          body: {
            current: name,
            realMoney: isMainnet(ctx.network),
            networks: others.length === 0 ? [] : [{ name, url: "", current: true }, ...others.map((s) => ({ name: s.name, url: s.url, current: false }))],
          },
        };
      },
    },
  ];
}

export const networksCapability: CapabilityModule = {
  name: "networks",
  summary: "Which network this site is on, and where the same site runs on the others.",
  routes,
};
