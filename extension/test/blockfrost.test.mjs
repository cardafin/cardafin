// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Chain data through a Blockfrost-style API the person chose: Blockfrost
// with their own key, or their own server. Answers are in the shapes
// Blockfrost documents; nothing here reaches the network.

import assert from 'node:assert/strict';
import test from 'node:test';

import { BLOCKFROST_URLS, createBlockfrostProvider } from '../lib/providers/blockfrost.js';
import { createProvider } from '../lib/providers/index.js';

const STAKE = 'stake_test1urp0gksk5e59v9h9vmqqlsyplevl30t6keu7u90fecsrg3stmmepg';
const ADDR = 'addr_test1qqqt0pru382hy9vjlsxv3ye02z50sfvt8xunscg5pgden77z73dpdfng2ctw2ekqplqgrljelz7h4dneac27nn3qx3rqqpavzj';
const UNIT = 'ab'.repeat(28) + '44524950';
const HASH = 'cd'.repeat(32);

function server(routes) {
  const seen = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    seen.push({ path: u.pathname.replace(/^\/api\/v0/, '') + u.search, method: init.method ?? 'GET', headers: init.headers, body: init.body });
    const key = Object.keys(routes).find((r) => (u.pathname.replace(/^\/api\/v0/, '') + u.search).startsWith(r));
    const answer = key === undefined ? { status: 404, body: { status_code: 404, error: 'Not Found', message: 'The requested component has not been found.' } } : typeof routes[key] === 'function' ? routes[key](init) : { status: 200, body: routes[key] };
    const text = typeof answer.body === 'string' ? answer.body : JSON.stringify(answer.body);
    return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, statusText: '', async json() { return JSON.parse(text); }, async text() { return text; } };
  };
  return { fetch, seen };
}
const make = (routes, extra = {}) => {
  const s = server(routes);
  return { ...s, provider: createBlockfrostProvider({ network: 'preprod', projectId: 'preprodKEY', fetch: s.fetch, retryDelayMs: 0, sleep: async () => {}, ...extra }) };
};

test('it speaks to Blockfrost\'s address for the network, with the person\'s key in the project_id header; a server of their own gets no key unless one was given', async () => {
  const { provider, seen } = make({ '/blocks/latest': { slot: 100, epoch: 7, time: 1766577600, height: 55 } });
  assert.equal(provider.base, BLOCKFROST_URLS.preprod);
  assert.deepEqual(await provider.tip(), { slot: 100, epoch: 7, time: 1766577600000, block: 55 });
  assert.equal(seen[0].headers.project_id, 'preprodKEY');
  assert.equal(provider.networkId, 0);
  const own = server({ '/blocks/latest': { slot: 1, epoch: 1, time: 1, height: 1 } });
  const viaIndex = createProvider({ network: 'mainnet', fetch: own.fetch, choice: { kind: 'custom', url: 'https://node.example/api/v0' } });
  await viaIndex.tip();
  assert.equal(viaIndex.base, 'https://node.example/api/v0');
  assert.equal(viaIndex.networkId, 1);
  assert.equal(own.seen[0].headers.project_id, undefined);
  assert.throws(() => createBlockfrostProvider({ network: 'dev' }), /no Blockfrost/);
});

test('protocol parameters, coins (with their datums), the addresses of a stake key, and outputs by reference', async () => {
  const { provider, seen } = make({
    '/blocks/latest': { slot: 100, epoch: 7, time: 1766577600, height: 55 },
    '/epochs/latest/parameters': { min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: '4310', max_tx_size: 16384, max_val_size: '5000', key_deposit: '2000000', pool_deposit: '500000000' },
    [`/addresses/${ADDR}/utxos`]: [
      { tx_hash: HASH, output_index: 2, address: ADDR, amount: [{ unit: 'lovelace', quantity: '5000000' }, { unit: UNIT, quantity: '12' }], inline_datum: 'D87980', data_hash: null },
      { tx_hash: HASH, tx_index: 3, address: ADDR, amount: [{ unit: 'lovelace', quantity: '1000000' }], data_hash: 'EE'.repeat(32) },
    ],
    [`/accounts/${STAKE}/addresses`]: [{ address: ADDR }, { address: ADDR }],
    [`/txs/${HASH}/utxos`]: { inputs: [], outputs: [{ address: ADDR, amount: [{ unit: 'lovelace', quantity: '7' }], output_index: 0 }, { address: 'addr_other', amount: [{ unit: 'lovelace', quantity: '9' }], output_index: 1 }] },
  });
  assert.deepEqual(await provider.params(), { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2000000, poolDeposit: 500000000 });
  await provider.params();
  assert.equal(seen.filter((s) => s.path.startsWith('/epochs')).length, 1, 'kept for the epoch');
  assert.deepEqual(await provider.utxos([ADDR, ADDR]), [
    { txHash: HASH, outputIndex: 2, address: ADDR, assets: { lovelace: 5000000n, [UNIT]: 12n }, inlineDatum: 'd87980' },
    { txHash: HASH, outputIndex: 3, address: ADDR, assets: { lovelace: 1000000n }, datumHash: 'ee'.repeat(32) },
  ]);
  assert.deepEqual(await provider.utxos(['addr_never_seen']), [], 'an address the chain has not seen is an empty one');
  assert.deepEqual(await provider.accountAddresses(STAKE), [ADDR]);
  assert.deepEqual(await provider.outputs([{ txHash: HASH, outputIndex: 1 }, { txHash: 'ff'.repeat(32), outputIndex: 0 }]), [{ txHash: HASH, outputIndex: 1, address: 'addr_other', assets: { lovelace: 9n } }]);
});

test('a stake account, and one the chain has never seen', async () => {
  const { provider } = make({
    '/blocks/latest': { slot: 100, epoch: 7, time: 1, height: 1 },
    '/epochs/latest/parameters': { min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: '4310', max_tx_size: 16384, max_val_size: '5000', key_deposit: '2000000', pool_deposit: '500000000' },
    [`/accounts/${STAKE}`]: { active: true, pool_id: 'pool1abc', withdrawable_amount: '3300000', controlled_amount: '99000000', drep_id: 'drep1xyz' },
  });
  assert.deepEqual(await provider.account(STAKE), { registered: true, poolId: 'pool1abc', rewards: 3300000n, controlled: 99000000n, drep: 'drep1xyz', deposit: 2000000n });
  assert.deepEqual(await provider.account('stake_test1unknown'), { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n });
});

test('history: newest first, with what went in and out, staking changes and rewards collected', async () => {
  const older = 'aa'.repeat(32);
  const { provider } = make({
    [`/addresses/${ADDR}/transactions`]: [{ tx_hash: HASH, block_height: 20, block_time: 2000 }, { tx_hash: older, block_height: 10, block_time: 1000 }],
    [`/txs/${HASH}/utxos`]: { inputs: [{ address: ADDR, amount: [{ unit: 'lovelace', quantity: '10000000' }] }, { address: ADDR, amount: [{ unit: 'lovelace', quantity: '5000000' }], collateral: true }], outputs: [{ address: 'addr_ben', amount: [{ unit: 'lovelace', quantity: '3000000' }, { unit: UNIT, quantity: '4' }], output_index: 0 }] },
    [`/txs/${HASH}/delegations`]: [{ address: STAKE, pool_id: 'pool1abc' }],
    [`/txs/${HASH}/withdrawals`]: [{ address: STAKE, amount: '700000' }],
    [`/txs/${HASH}`]: { fees: '180000', stake_cert_count: 0, delegation_count: 1, withdrawal_count: 1 },
    [`/txs/${older}/utxos`]: { inputs: [], outputs: [{ address: ADDR, amount: [{ unit: 'lovelace', quantity: '10000000' }], output_index: 0 }] },
    [`/txs/${older}`]: { fees: '170000', stake_cert_count: 0, delegation_count: 0, withdrawal_count: 0 },
  });
  const txs = await provider.txs([ADDR], { limit: 5 });
  assert.deepEqual(txs.map((t) => [t.hash, t.at, t.block, t.fee]), [[HASH, 2000000, 20, 180000n], [older, 1000000, 10, 170000n]]);
  assert.equal(txs[0].inputs.length, 1, 'collateral is not money that moved');
  assert.deepEqual(txs[0].certs, [{ type: 'delegation', stakeAddress: STAKE, poolId: 'pool1abc' }]);
  assert.deepEqual(txs[0].withdrawals, [{ rewardAddress: STAKE, amount: 700000n }]);
  assert.deepEqual(txs[0].mint, { [UNIT]: 4n }, 'what came out that did not go in');
  assert.deepEqual((await provider.txs([ADDR], { before: 1500000 })).map((t) => t.hash), [older]);
});

test('a token: its registry entry and what its minting transaction said of it', async () => {
  const { provider } = make({ [`/assets/${UNIT}`]: { quantity: '1000', metadata: { name: 'Drip', ticker: 'DRIP', decimals: 2, description: 'a test' }, onchain_metadata: { name: 'Drip on chain', image: 'ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' } } });
  const info = (await provider.assets([UNIT, 'lovelace', 'ef'.repeat(28)]))[UNIT];
  assert.deepEqual([info.name, info.ticker, info.decimals, info.isNft], ['Drip on chain', 'DRIP', 2, false]);
  assert.equal(info.image, 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', 'named, never fetched here');
});

test('sending: the id when it is taken; the ledger\'s words when it is refused; a wrong key is said as that', async () => {
  const ok = make({ '/tx/submit': () => ({ status: 200, body: JSON.stringify(HASH) }) });
  assert.equal(await ok.provider.submit('84a0'), HASH);
  assert.equal(ok.seen[0].headers['content-type'], 'application/cbor');
  assert.deepEqual([...ok.seen[0].body], [0x84, 0xa0]);
  const refused = make({ '/tx/submit': () => ({ status: 400, body: { status_code: 400, error: 'Bad Request', message: 'ValueNotConservedUTxO' } }) });
  await assert.rejects(refused.provider.submit('84a0'), { code: 'INVALID', message: 'the network refused the transaction: ValueNotConservedUTxO' });
  await assert.rejects(ok.provider.submit('not hex'), { code: 'INVALID' });
  const down = make({ '/tx/submit': () => ({ status: 503, body: 'try later' }) });
  await assert.rejects(down.provider.submit('84a0'), { code: 'NETWORK' });
  const badKey = make({ '/blocks/latest': () => ({ status: 403, body: { status_code: 403, error: 'Forbidden', message: 'Invalid project token.' } }) });
  await assert.rejects(badKey.provider.tip(), { code: 'NETWORK', message: 'the chain data source refused the key' });
});
