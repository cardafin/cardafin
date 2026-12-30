// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every chain port, answered by one Blockfrost-style API through one client
// (one rate limit, one cache). See client.ts, chain.ts, explorer.ts.

import type { ChainPorts } from "../../capabilities/types.ts";
import type { Network } from "../../core/network.ts";
import type { BlockfrostClientOptions } from "./client.ts";
import { BlockfrostClient } from "./client.ts";
import { BlockfrostChain } from "./chain.ts";
import { BlockfrostExplorer } from "./explorer.ts";

export { BlockfrostClient } from "./client.ts";
export { BlockfrostChain, NETWORK_MAGIC, protocolParamsOf, rulesMismatch } from "./chain.ts";
export type { NetworkRules } from "./chain.ts";
export { BlockfrostExplorer } from "./explorer.ts";

export type BlockfrostPorts = ChainPorts & { readonly reader: BlockfrostChain; readonly client: BlockfrostClient };

/**
 * The chain ports over a Blockfrost-style API. No `delegator`: on a real
 * network a delegation is a transaction the person's wallet signs, never
 * something a server applies.
 */
export function createBlockfrostChain(opts: { network: Network; now?: () => number; devnetMagic?: number } & BlockfrostClientOptions): BlockfrostPorts {
  const { network, devnetMagic, ...clientOptions } = opts;
  const client = new BlockfrostClient(clientOptions);
  const reader = new BlockfrostChain({ network, client, ...(opts.now ? { now: opts.now } : {}), ...(devnetMagic !== undefined ? { devnetMagic } : {}), ...(opts.sleep ? { sleep: opts.sleep } : {}) });
  const explorer = new BlockfrostExplorer({ network, chain: reader, ...(opts.now ? { now: opts.now } : {}) });
  return { accounts: reader, stake: reader, assets: reader, submitter: reader, explorer, reader, client };
}
