// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The two identity routes. Parse, call the service, answer — errors are
// thrown as CardafinError and mapped to a status by the router.
//
// The challenge store comes from the context when the composition root
// shares one (sessions verifies what identity issued); otherwise one per
// `routes(ctx)` call, which the router makes once when it is built.
//
// Issuing a challenge is public: a browser asks for one before anyone is
// signed in, and it reveals nothing. Verifying stays a machine route; people
// sign in through /v1/sessions/wallet, which verifies the same way.

import { truncateAddress } from "../../core/address.ts";
import { CardafinError } from "../../core/errors.ts";
import type { CapabilityContext, CapabilityRoute } from "../types.ts";
import { requireOwnDomain } from "../types.ts";
import { MemoryChallengeStore } from "./memory.ts";
import { parseChallengeRequest, parseVerifyRequest } from "./requests.ts";
import { IdentityService } from "./service.ts";

/** Challenges one address may ask for a minute. A person signing in asks for one or two. */
export const CHALLENGES_PER_CLIENT_PER_MINUTE = 30;

export function identityRoutes(ctx: CapabilityContext, service?: IdentityService): CapabilityRoute[] {
  const identity =
    service ??
    new IdentityService({
      store: ctx.challenges ?? new MemoryChallengeStore(),
      clock: ctx.clock,
      network: ctx.network,
      ...(ctx.identity ? { verifier: ctx.identity } : {}),
    });

  return [
    {
      method: "POST",
      path: "/identity/challenge",
      access: "public",
      handler: async ({ body, client }) => {
        const req = parseChallengeRequest(body);
        if (!req.ok) {
          throw req.error;
        }
        // Only for this site: a challenge that names another site would be a sign-in to cardafin
        // that the wallet shows as a sign-in to somewhere else.
        requireOwnDomain(ctx, client, req.value.domain);
        // Anyone may ask, so not without end: each one is a row until it is signed or runs out.
        if (ctx.limits && !(await ctx.limits.take(`identity:challenges:client:${client.ip}`, CHALLENGES_PER_CLIENT_PER_MINUTE, 60_000, ctx.clock.now()))) {
          throw new CardafinError("RATE_LIMITED", "too many sign-in requests from here; wait a minute");
        }
        return { status: 200, body: await identity.issue(req.value) };
      },
    },
    {
      method: "POST",
      path: "/identity/verify",
      handler: async ({ body }) => {
        const req = parseVerifyRequest(body);
        if (!req.ok) {
          throw req.error;
        }
        const verified = await identity.verify(req.value);
        if (!verified.ok) {
          ctx.log.info("wallet login refused", { code: verified.error.code });
          throw verified.error;
        }
        ctx.log.info("wallet login verified", {
          rewardAddress: truncateAddress(verified.value.rewardAddress),
          purpose: verified.value.purpose,
        });
        return { status: 200, body: verified.value };
      },
    },
  ];
}
