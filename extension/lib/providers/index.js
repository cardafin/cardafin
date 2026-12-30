// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Choose the provider for a network. Every provider has the same shape:
//
//   network, networkId
//   tip()                         -> { slot, epoch, time (ms), block }
//   params()                      -> core ProtocolParams + keyDeposit, poolDeposit (numbers)
//   utxos(addresses)              -> Utxo[]  (core shape, bigint assets; inlineDatum or datumHash, hex, when the coin carries one)
//   outputs(refs)                 -> Utxo[]  the outputs [{ txHash, outputIndex }] name, spent or not; unknown ones left out.
//                                    What signing looks coins up with, so it never leans on a remembered list of addresses.
//   accountAddresses(stake)       -> string[]
//   account(stake)                -> { registered, poolId, rewards, controlled, drep, deposit }  (bigints)
//   txs(addresses, { before, limit }) -> TxSummary[], newest first; before = a time in ms
//        TxSummary = { hash, at, block, inputs: [{ address, assets }], outputs: [...], fee,
//                      certs: [{ type: 'registration'|'deregistration'|'delegation'|'vote'|'other', stakeAddress, poolId }],
//                      withdrawals: [{ rewardAddress, amount }], mint: Assets }
//   assets(units)                 -> { [unit]: { name, ticker, decimals, image, isNft, description } }
//   pools({ query })              -> Pool[] (message API shape, amounts as strings)
//   submit(cborHex)               -> tx hash
//
// Errors are ProviderError { code: 'NETWORK' } (could not reach, timed out,
// bad answer) or { code: 'INVALID' } (the network refused a transaction).

import { BLOCKFROST_URLS, createBlockfrostProvider } from './blockfrost.js';
import { createDevProvider, DEFAULT_DEV_SERVER } from './dev.js';
import { createKoiosProvider, KOIOS_URLS } from './koios.js';
import { createLocalProvider, DEFAULT_LOCAL_NODE } from './local.js';

export { ProviderError } from './http.js';
export { DEFAULT_DEV_SERVER, DEFAULT_LOCAL_NODE, KOIOS_URLS };

export { BLOCKFROST_URLS };

export const NETWORKS = ['preview', 'preprod', 'mainnet', 'dev', 'local'];
/** The networks whose chain data comes from somebody's server unless the person points the wallet at their own. */
export const PUBLIC_NETWORKS = ['preview', 'preprod', 'mainnet'];
/** How a public network's data may be read. `koios`: Koios's public servers. `blockfrost`: Blockfrost, with the person's own key. `custom`: a Blockfrost-style API at an address they typed (their own node). */
export const PROVIDER_KINDS = ['koios', 'blockfrost', 'custom'];

/**
 * A person's choice for a public network, checked: { kind, url?, projectId? }, or throws an Error with why.
 * A custom address is https, or http on this computer only (anything else in between could change what it says).
 */
export function checkChoice(choice) {
  const kind = choice?.kind;
  if (!PROVIDER_KINDS.includes(kind)) throw new Error('Choose Koios, Blockfrost or your own server.');
  if (kind === 'koios') return { kind };
  if (kind === 'blockfrost') {
    const projectId = String(choice.projectId ?? '').trim();
    if (!/^[A-Za-z0-9]{20,64}$/.test(projectId)) throw new Error('Paste your Blockfrost project key (it starts with the network\'s name).');
    return { kind, projectId };
  }
  let url;
  try {
    url = new URL(String(choice.url ?? ''));
  } catch {
    throw new Error('Your server is a web address, like https://node.example/api/v0.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) throw new Error('Your server is an https address (or http on this computer), like https://node.example/api/v0.');
  const projectId = String(choice.projectId ?? '').trim();
  if (projectId && !/^[A-Za-z0-9_-]{1,128}$/.test(projectId)) throw new Error('That key has characters a key does not have.');
  return { kind, url: `${url.origin}${url.pathname.replace(/\/+$/, '')}`, ...(projectId ? { projectId } : {}) };
}

/** The address every chain request for this network and choice goes to: the one host that learns which addresses the wallet asks about. */
export function providerBase({ network, devServer = DEFAULT_DEV_SERVER, localNode = DEFAULT_LOCAL_NODE, choice } = {}) {
  if (network === 'dev') return devServer;
  if (network === 'local') return localNode;
  if (choice?.kind === 'custom') return choice.url;
  if (choice?.kind === 'blockfrost') return BLOCKFROST_URLS[network];
  return KOIOS_URLS[network];
}

/**
 * @param {{ network: 'preview'|'preprod'|'mainnet'|'dev'|'local', fetch?: typeof fetch, devServer?: string, localNode?: string,
 *           choice?: { kind: 'koios'|'blockfrost'|'custom', url?: string, projectId?: string },
 *           koiosBase?: string, timeoutMs?: number, retryDelayMs?: number, sleep?: (ms: number) => Promise<void> }} opts
 */
export function createProvider({ network, fetch = globalThis.fetch, devServer = DEFAULT_DEV_SERVER, localNode = DEFAULT_LOCAL_NODE, koiosBase, choice, ...http }) {
  if (network === 'dev') return createDevProvider({ server: devServer, fetch, ...http });
  // A devnet on this computer, with a real node: read through its own Blockfrost-style API.
  if (network === 'local') return createLocalProvider({ base: localNode, fetch, ...http });
  if (!KOIOS_URLS[network]) throw new Error(`unknown network ${network}`);
  if (choice?.kind === 'blockfrost') return createBlockfrostProvider({ network, projectId: choice.projectId, fetch, ...http });
  if (choice?.kind === 'custom') return createBlockfrostProvider({ network, base: choice.url, projectId: choice.projectId, fetch, ...http });
  return createKoiosProvider({ network, fetch, ...(koiosBase ? { base: koiosBase } : {}), ...http });
}
