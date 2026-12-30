// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// contracts: six ready-made smart contracts people can read, try and use.
// See README.md, and service.ts for where the stand-in ends and the network
// begins.

import { encodeBech32 } from "../../core/address.ts";
import { hexToBytes } from "../../core/assets.ts";
import { CardafinError } from "../../core/errors.ts";
import { networkId } from "../../core/network.ts";
import type { CapabilityContext, CapabilityModule, CapabilityResult, CapabilityRoute } from "../types.ts";
import { CONTRACTS_MIGRATIONS } from "./migrations.ts";
import type { ContractChain } from "./service.ts";
import { ContractsService } from "./service.ts";
import type { ContractStore } from "./store.ts";
import { MemoryContractStore, SqlContractStore } from "./store.ts";

function closed(body: unknown, allowed: readonly string[]): Record<string, unknown> {
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new CardafinError("INVALID_REQUEST", "send a JSON object");
  for (const key of Object.keys(body)) if (!allowed.includes(key)) throw new CardafinError("INVALID_REQUEST", `unknown field "${key}"`, { field: key, allowed });
  return body as Record<string, unknown>;
}

/** ?wallets=stake1…,stake1… */
const walletsOf = (query: URLSearchParams): string[] => (query.get("wallets") ?? "").split(",").filter((w) => w !== "");

export function contractsRoutes(ctx: CapabilityContext, more: { store?: ContractStore; chain?: ContractChain } = {}): CapabilityRoute[] {
  const service = new ContractsService({
    network: ctx.network,
    clock: ctx.clock,
    store: more.store ?? (ctx.db ? new SqlContractStore(ctx.db) : new MemoryContractStore()),
    // The in-memory test network is the one place a delegation can be applied without a signature;
    // that is how a module can tell it from a real one. There, contracts are kept by this module.
    standIn: ctx.chain?.delegator !== undefined && ctx.network !== "Mainnet",
    ...(ctx.funds ? { funds: ctx.funds } : {}),
    ...(ctx.chain ? { assets: ctx.chain.assets } : {}),
    ...(ctx.people ? { people: ctx.people } : {}),
    // Somebody named in a contract's terms by their address is called by their username, when they can be found by it.
    ...(ctx.accounts && ctx.people
      ? {
          nameOfStake: async (stakeKeyHash: string): Promise<string | null> => {
            const rewardAddress = encodeBech32(ctx.network === "Mainnet" ? "stake" : "stake_test", Uint8Array.from([0xe0 | networkId(ctx.network), ...hexToBytes(stakeKeyHash)]));
            if (!rewardAddress.ok) return null;
            const account = await ctx.accounts!.findByCredential({ kind: "wallet", rewardAddress: rewardAddress.value });
            if (!account || (ctx.findable && !(await ctx.findable.findableByUsername(account.accountId)))) return null;
            const person = await ctx.people!.get(account.accountId);
            return person ? `@${person.username}` : null;
          },
        }
      : {}),
    // A real network: the builder the server was started with (src/adapters/plutus/).
    ...(more.chain ?? ctx.contracts ? { chain: more.chain ?? ctx.contracts } : {}),
  });
  const ok = (body: unknown): CapabilityResult => ({ status: 200, body });

  return [
    { method: "GET", path: "/contracts/kinds", access: "public", handler: () => ok(service.kinds()) },
    { method: "GET", path: "/contracts/kind", access: "public", handler: ({ query }) => ok(service.kind(query.get("c"))) },
    {
      method: "POST",
      path: "/contracts/simulate",
      access: "public",
      handler: ({ body }) => {
        const b = closed(body, ["kind", "steps"]);
        return ok(service.simulate(b.kind, b.steps));
      },
    },
    {
      method: "GET",
      path: "/contracts/one",
      access: "public",
      handler: async ({ query, session }) => ok(await service.one(query.get("id"), session?.accountId, walletsOf(query))),
    },
    { method: "GET", path: "/contracts/holds", access: "session", handler: async ({ query, session }) => ok(await service.holds(session!.accountId, query.get("wallet"))) },
    { method: "GET", path: "/contracts/mine", access: "session", handler: async ({ query, session }) => ok(await service.mine(session!.accountId, walletsOf(query))) },
    { method: "GET", path: "/contracts/seen", access: "session", handler: async ({ query, session }) => ok(await service.seen(session!.accountId, walletsOf(query))) },
    {
      method: "POST",
      path: "/contracts/seen",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["kind", "id"]);
        await service.see(session!.accountId, b);
        return ok({ ok: true });
      },
    },
    {
      method: "POST",
      path: "/contracts/open",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["kind", "wallet", "terms"]);
        return ok(await service.open(session!.accountId, { kind: b.kind, wallet: b.wallet, terms: b.terms }));
      },
    },
    {
      method: "POST",
      path: "/contracts/act",
      access: "session",
      handler: async ({ body, session }) => {
        const b = closed(body, ["id", "wallet", "action", "input"]);
        return ok(await service.act(session!.accountId, { id: b.id, wallet: b.wallet, action: b.action, input: b.input }));
      },
    },
    {
      // The wallet signed what open or act made (a real network only): the signatures are put to it and it is sent.
      method: "POST",
      path: "/contracts/submit",
      access: "session",
      sends: true,
      handler: async ({ body, session }) => {
        const b = closed(body, ["id", "witnessSetHex"]);
        return ok(await service.submit(session!.accountId, { id: b.id, witnessSetHex: b.witnessSetHex }));
      },
    },
  ];
}

export const contractsCapability: CapabilityModule = {
  name: "contracts",
  summary: "Six ready-made smart contracts: what each does, its endings played, its Aiken source and compiled script, and making and using one.",
  routes: (ctx) => contractsRoutes(ctx),
  migrations: CONTRACTS_MIGRATIONS,
};
