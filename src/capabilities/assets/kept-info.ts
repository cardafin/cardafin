// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Tokens made here, shown everywhere as their maker described them.
//
// A coin's ticker, decimals, picture and description are not on chain: on a
// real network they come from the token registry (CIP-26), which is a
// separate, slow, off-chain submission. For tokens made through cardafin,
// cardafin keeps those details itself (`token_details`) and lays them over
// what the chain reader knows — in wallets' holdings (`AssetInfoReader`) and
// in the explorer (`ChainExplorer`) alike. What the chain reader says stands
// for everything else.

import type { ChainPorts } from "../types.ts";
import type { AssetInfo, AssetInfoReader } from "../../ports/asset-info.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { ChainExplorer, ExplorerAssetInfo } from "../../ports/explorer.ts";
import type { TokenDetails } from "./store.ts";
import { SqlTokenStore } from "./store.ts";

/** Lay kept details over what the chain says about one asset. An NFT's picture and words are on chain: those stand. */
export function overlay<T extends { name: string | null; ticker: string | null; decimals: number; kind: string; image: string | null; description: string | null }>(base: T, d: TokenDetails): T {
  if (d.kind === "nft") return { ...base, kind: "nft", image: base.image ?? d.image, description: base.description ?? d.description };
  return { ...base, name: base.name ?? d.name, ticker: d.ticker, decimals: d.decimals, kind: "token", image: d.image ?? base.image, description: d.description ?? base.description };
}

/** The same chain ports, with cardafin's kept details laid over asset info and the explorer's assets. */
export function withKeptDetails(chain: ChainPorts, db: SqlDatabase): ChainPorts {
  const store = new SqlTokenStore(db);
  // A server started without the assets module has no such table: then the chain's word is all there is.
  const kept = async (units?: readonly string[]): Promise<Map<string, TokenDetails>> => {
    try {
      return new Map((await store.detailsFor(units)).map((d) => [d.unit, d]));
    } catch {
      return new Map();
    }
  };

  const assets: AssetInfoReader = {
    async describe(units) {
      const out = await chain.assets.describe(units);
      if (units.length === 0) return out;
      for (const [unit, d] of await kept(units)) {
        const base: AssetInfo = out.get(unit) ?? { unit, policyId: d.policyId, assetNameHex: unit.slice(56), name: d.name, ticker: null, decimals: 0, kind: d.kind, image: null, description: null };
        out.set(unit, overlay(base, d));
      }
      return out;
    },
  };

  const base = chain.explorer;
  if (!base) return { ...chain, assets };
  // Everything else is the chain reader's own, untouched: only assets are laid over.
  const laid: Pick<ChainExplorer, "assetDetail" | "assetList"> = {
    async assetDetail(id, limit) {
      const found = await base.assetDetail(id, limit);
      if (!found) return found;
      const d = (await kept([found.unit])).get(found.unit);
      return d ? overlay(found, d) : found;
    },
    async assetList() {
      const list = await base.assetList();
      const all = await kept();
      if (all.size === 0) return list;
      return list.map((a) => {
        const d = all.get(a.unit);
        return d ? overlay<ExplorerAssetInfo & { supply: bigint; holderCount: number | null }>(a, d) : a;
      });
    },
  };
  // Whatever else the explorer port has, now or later, is passed through as it is.
  const explorer = new Proxy(base, {
    get(target, prop) {
      if (prop === "assetDetail" || prop === "assetList") return laid[prop];
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { ...chain, assets, explorer };
}
