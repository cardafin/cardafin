// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Local provider against a fake fetch answering as Yaci Store does. The
// answers below were captured from a running devnet (Yaci DevKit 0.12.0,
// `npm run devnet -- up`), cut down to the fields that matter; the two
// refusals are the node's own words for transactions it really turned down.

import test from 'node:test';
import assert from 'node:assert/strict';

import { assetsFromAmount, createLocalProvider, DEFAULT_LOCAL_NODE, ledgerWords, txSummaryFromYaci } from '../lib/providers/local.js';
import { ProviderError } from '../lib/providers/http.js';

const STAKE = 'stake_test1uz272ju5s629u27wzc4qk3gcam2nfkuqhdsnrtarl8smhts9kfps3';
const BOB_STAKE = 'stake_test1up8xvrmeeepzr4f29hpynk5j2yft86jxhj46nnjgza86xkqmjgl8l';
const DAVE_STAKE = 'stake_test1urce3333y3ugm66tn5zwm30mq7afvkqzn4ccym2lzjuukgcpskcqs';
const ADDR_A = 'addr_test1qr98rjzvg4mn373t64dmj09hp6uce0daey53cltpqt62fcy4u49efp55tc4uu932pdz33mk4xndcpwmpxxh6870phwhq9aa3eq';
const ADDR_B = 'addr_test1qr726e8muxu2lr6tgyza7wdgf4uk87dsh40w407umhvkfxu4u49efp55tc4uu932pdz33mk4xndcpwmpxxh6870phwhqaue6fc';
const BOB_IN = 'addr_test1qr94ux8x48dqwzl0p035hj0mww2j2zy9gn07p56rdjqt7uzwvc8hnnjzy82j5twzf8dfy5gjk04yd09t488ys9605dvq9d0a65';
const BOB_CHANGE = 'addr_test1qp73aedn2eer9u8xgquys5klpfgtljvnf74t4uh4cgf2gpjwvc8hnnjzy82j5twzf8dfy5gjk04yd09t488ys9605dvqnps5ee';
const POLICY = '568c68330bf7699dc971e58a5e89a47776fa6ad0fb02378a9f63f0ef';
const UNIT = `${POLICY}50726f6f66`;
const TX = '15e9d89409541896cad59cb8f45607cfe7cecf9fcba477d5eec8980433d25435';
const TX_OLD = '5f71455b39f7328d5c17be967f00d5c978254c7ab743bec38932bf5373f5874a';
const TX_MINT = '83c743c21ddfdaa089b358f1ff4e97b0a3fc57eda7896d560ef93a2189bf0e77';
const TX_STAKE = '5900a82dcbfc181576ab99031f25fde63ac2506b3111e6af5d949dbce906cb2b';
const POOL_HEX = '7301761068762f5900bde9eb7c1c15b09840285130f5b0f53606cc57';
const POOL = 'pool1wvqhvyrgwch4jq9aa84hc8q4kzvyq2z3xr6mpafkqmx9wce39zy';

const ada = (quantity) => ({ unit: 'lovelace', policy_id: null, asset_name: 'lovelace', quantity });
const proof = (quantity) => ({ unit: UNIT, policy_id: POLICY, asset_name: 'Proof', quantity });
const UTXO_A = { tx_hash: TX, output_index: 0, address: ADDR_A, amount: [{ unit: 'lovelace', quantity: '2000000' }], data_hash: null, inline_datum: null, reference_script_hash: null, epoch: 4, block_number: 714, block_time: 1798093079, tx_index: 0 };
const UTXO_B = { tx_hash: TX_OLD, output_index: 0, address: ADDR_B, amount: [{ unit: 'lovelace', quantity: '2000000' }, { unit: UNIT, quantity: '350' }], data_hash: null, inline_datum: null, reference_script_hash: null, epoch: 4, block_number: 709, block_time: 1798093074, tx_index: 0 };

const FEE_TOO_SMALL = { status_code: 400, error: '400 BAD_REQUEST', message: '{"contents":{"contents":{"contents":{"era":"ShelleyBasedEraConway","error":["ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO Mismatch (RelGTEQ) {supplied: Coin 169240, expected: Coin 169241}))"],"kind":"ShelleyTxValidationError"},"tag":"TxValidationErrorInCardanoMode"},"tag":"TxCmdTxSubmitValidationError"},"tag":"TxSubmitFail"}' };

function routes() {
  return {
    '/blocks/latest': { time: 1798093297, height: 932, number: 932, hash: 'bde3d7c1213c7977e746b6c8d1af96bb077333be6a5d96c9ea5920c9c06e815f', slot: 2724, epoch: 4, era: 7, epoch_slot: 324, slot_leader: POOL_HEX, size: 4, tx_count: 0 },
    '/epochs/latest/parameters': { min_fee_a: 44, min_fee_b: 155381, max_block_size: 90112, max_tx_size: 16384, key_deposit: '2000000', pool_deposit: '500000000', protocol_major_ver: 11, protocol_minor_ver: 0, min_utxo: '4310', max_val_size: '5000', coins_per_utxo_size: '4310', coins_per_utxo_word: '4310' },
    [`/addresses/${STAKE}/utxos`]: [UTXO_A, UTXO_B],
    [`/addresses/${ADDR_A}/utxos`]: [UTXO_A],
    [`/addresses/${ADDR_B}/utxos`]: [UTXO_B],
    [`/addresses/${ADDR_A}/transactions`]: [{ tx_hash: TX, block_height: 714, block_number: 714, block_time: 1798093079 }, { tx_hash: TX_STAKE, block_height: 58, block_number: 58, block_time: 1798092423 }],
    [`/accounts/${STAKE}`]: { stake_address: STAKE, controlled_amount: 5460386, withdrawable_amount: 0, pool_id: null },
    [`/accounts/${DAVE_STAKE}`]: { stake_address: DAVE_STAKE, controlled_amount: 984482182, withdrawable_amount: 0, pool_id: POOL },
    [`/txs/${TX}`]: {
      hash: TX, block_height: 714, slot: 2506, fees: 171133, ttl: 0, invalid: false,
      inputs: [{ tx_hash: TX_OLD, output_index: 1, address: BOB_IN, stake_address: BOB_STAKE, amount: [ada('195080513'), proof('300')] }],
      outputs: [{ tx_hash: TX, output_index: 0, address: ADDR_A, stake_address: STAKE, amount: [ada('2000000')] }, { tx_hash: TX, output_index: 1, address: BOB_CHANGE, stake_address: BOB_STAKE, amount: [ada('192909380'), proof('300')] }],
    },
    [`/txs/${TX}/withdrawals`]: [],
    [`/txs/${TX_STAKE}`]: { hash: TX_STAKE, block_height: 58, slot: 1850, fees: 176809, inputs: [{ tx_hash: 'aa'.repeat(32), output_index: 0, address: ADDR_A, amount: [ada('993305879')] }], outputs: [{ tx_hash: TX_STAKE, output_index: 0, address: ADDR_A, amount: [ada('991129070')] }] },
    [`/txs/${TX_STAKE}/withdrawals`]: [],
    '/stake/registrations': [{ block_number: 58, credential: 'f198c63124788deb4b9d04edc5fb07ba9658029d71826d5f14b9cb23', address: DAVE_STAKE, tx_hash: TX_STAKE, cert_index: 0, tx_index: 0, type: 'STAKE_REGISTRATION', deposit: 2000000, epoch: 3, slot: 1850 }],
    '/stake/deregistrations': [],
    '/stake/delegations': [{ block_number: 58, address: DAVE_STAKE, pool_id: POOL_HEX, tx_hash: TX_STAKE, cert_index: 1, tx_index: 0, epoch: 3, slot: 1850 }],
    [`/assets/${UNIT}/supply`]: { unit: UNIT, supply: 1500 },
    [`/assets/${UNIT}/history`]: [
      { block_number: 672, slot: 2464, tx_hash: '1cf84f17e9113b820c4c7e678b393a7832a890a540f10953eae0b0b0c1424b0d', policy: POLICY, asset_name: 'Proof', unit: UNIT, quantity: -500, mint_type: 'BURN' },
      { block_number: 551, slot: 2343, tx_hash: TX_MINT, policy: POLICY, asset_name: 'Proof', unit: UNIT, quantity: 1000, mint_type: 'MINT' },
    ],
    [`/txs/${TX_MINT}/metadata`]: [{ block_number: 551, label: '721', body: {}, json_metadata: { [POLICY]: { Proof: { ticker: 'PROOF', name: 'Proof', description: 'Made on the local devnet' } }, version: '1.0' }, slot: 2343 }],
    '/pools/registrations': [{ block_number: -1, tx_hash: 'Genesis', pool_id: POOL_HEX, pledge: 0, cost: 340000000, margin: 0.0, epoch: 0, slot: -1, pool_id_bech32: POOL }],
  };
}

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function yaciFake(table = routes()) {
  const calls = [];
  const submits = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    const path = u.pathname.slice(new URL(DEFAULT_LOCAL_NODE).pathname.length);
    const method = init.method ?? 'GET';
    calls.push({ method, path, query: Object.fromEntries(u.searchParams), body: init.body, headers: init.headers });
    if (method === 'POST' && path === '/tx/submit') return (submits.shift() ?? (() => json('ab'.repeat(32))))();
    // As Spring says it: a route it does not have, and an address it has never seen.
    if (!(path in table)) return /\/utxos$|\/transactions$/.test(path) ? json([]) : json({ type: 'about:blank', title: 'Not Found', status: 404, detail: `No endpoint GET /api/v1${path}.` }, 404);
    const answer = table[path];
    if (!Array.isArray(answer)) return json(answer);
    const count = Number(u.searchParams.get('count') ?? 100);
    const page = Number(u.searchParams.get('page') ?? 1);
    return json(answer.slice((page - 1) * count, page * count));
  };
  return { fetch, calls, submits, table, provider: createLocalProvider({ fetch, sleep: async () => {} }) };
}

test('tip and parameters, as the wallet uses them', async () => {
  const { provider } = yaciFake();
  assert.equal(provider.network, 'local');
  assert.equal(provider.networkId, 0);
  assert.deepEqual(await provider.tip(), { slot: 2724, epoch: 4, time: 1798093297000, block: 932 });
  assert.deepEqual(await provider.params(), { minFeeA: 44, minFeeB: 155381, coinsPerUtxoByte: 4310, maxTxSize: 16384, maxValSize: 5000, keyDeposit: 2000000, poolDeposit: 500000000 });
});

test('coins: by address, with tokens; an address never seen has none', async () => {
  const { provider } = yaciFake();
  assert.deepEqual(await provider.utxos([ADDR_A, ADDR_B, ADDR_A, BOB_CHANGE]), [
    { txHash: TX, outputIndex: 0, address: ADDR_A, assets: { lovelace: 2000000n } },
    { txHash: TX_OLD, outputIndex: 0, address: ADDR_B, assets: { lovelace: 2000000n, [UNIT]: 350n } },
  ]);
  assert.deepEqual(assetsFromAmount([{ unit: 'lovelace', quantity: '5' }, { unit: UNIT, quantity: '2' }, { unit: UNIT, quantity: '3' }]), { lovelace: 5n, [UNIT]: 5n });
});

test('a list longer than a page is read to its end', async () => {
  const many = Array.from({ length: 230 }, (_, i) => ({ ...UTXO_A, output_index: i }));
  const { provider, calls } = yaciFake({ ...routes(), [`/addresses/${ADDR_A}/utxos`]: many });
  assert.equal((await provider.utxos([ADDR_A])).length, 230);
  assert.deepEqual(calls.map((c) => c.query.page), ['1', '2', '3']);
});

test("an account's addresses are the ones its stake key holds coins at (Yaci lists no others)", async () => {
  const { provider, calls } = yaciFake();
  assert.deepEqual(await provider.accountAddresses(STAKE), [ADDR_A, ADDR_B]);
  assert.equal(calls[0].path, `/addresses/${STAKE}/utxos`);
  assert.deepEqual(await provider.accountAddresses(BOB_STAKE), []);
});

test('a stake account: delegated means registered; otherwise the certificates on the chain say', async () => {
  const { provider, table } = yaciFake();
  assert.deepEqual(await provider.account(DAVE_STAKE), { registered: true, poolId: POOL, rewards: 0n, controlled: 984482182n, drep: null, deposit: 2000000n });
  assert.deepEqual(await provider.account(STAKE), { registered: false, poolId: null, rewards: 0n, controlled: 5460386n, drep: null, deposit: 0n });
  // Registered, not delegated.
  table[`/accounts/${DAVE_STAKE}`] = { ...table[`/accounts/${DAVE_STAKE}`], pool_id: null };
  assert.equal((await provider.account(DAVE_STAKE)).registered, true);
  // …and deregistered later.
  table['/stake/deregistrations'] = [{ address: DAVE_STAKE, tx_hash: 'cc'.repeat(32), cert_index: 0, slot: 1900 }];
  assert.equal((await provider.account(DAVE_STAKE)).registered, false);
  // Never seen at all (Yaci answers 404).
  delete table[`/accounts/${STAKE}`];
  assert.deepEqual(await provider.account(STAKE), { registered: false, poolId: null, rewards: 0n, controlled: 0n, drep: null, deposit: 0n });
});

test("a stake account's vote: the newest vote delegation on the chain says, and one made before a deregistration is gone", async () => {
  // Rows as a running Yaci Store (DevKit 0.12.0) answers /governance/delegation-votes, newest first.
  const voteRow = (slot, drep_type, extra = {}) => ({ block_number: slot - 1792, tx_hash: 'dd'.repeat(32), cert_index: 0, tx_index: 0, slot, address: DAVE_STAKE, drep_hash: null, drep_id: null, drep_type, cred_type: 'ADDR_KEYHASH', epoch: 3, ...extra });
  const { provider, table } = yaciFake();
  assert.equal((await provider.account(DAVE_STAKE)).drep, null, 'never said');
  table['/governance/delegation-votes'] = [voteRow(2061, 'ABSTAIN'), voteRow(2000, 'ABSTAIN', { address: BOB_STAKE })];
  assert.equal((await provider.account(DAVE_STAKE)).drep, 'abstain');
  table['/governance/delegation-votes'] = [voteRow(2100, 'NO_CONFIDENCE'), voteRow(2061, 'ABSTAIN')];
  assert.equal((await provider.account(DAVE_STAKE)).drep, 'noConfidence');
  const DREP = 'drep1ytr5qn6mlq7vmqh257gk4ra47uvavn7z6nxscdwtn9zxudq09rr23';
  table['/governance/delegation-votes'] = [voteRow(2200, 'ADDR_KEYHASH', { drep_hash: 'c7404f5bf83ccd82eaa7916a8fb5f719d64fc2d4cd0c35cb99446e34', drep_id: DREP }), voteRow(2100, 'NO_CONFIDENCE')];
  assert.equal((await provider.account(DAVE_STAKE)).drep, DREP);
  // Another account's vote is not this one's.
  assert.equal((await provider.account(STAKE)).drep, null);
  // Deregistered after the vote and registered again (still delegated, says Yaci): the vote went with the old registration.
  table['/stake/deregistrations'] = [{ address: DAVE_STAKE, tx_hash: 'cc'.repeat(32), cert_index: 0, slot: 2300 }];
  assert.equal((await provider.account(DAVE_STAKE)).drep, null);
  // …and a vote after that counts again.
  table['/governance/delegation-votes'] = [voteRow(2400, 'ABSTAIN'), ...table['/governance/delegation-votes']];
  assert.equal((await provider.account(DAVE_STAKE)).drep, 'abstain');
});

test('history: newest first, with what moved, the fee, and the stake certificates of each', async () => {
  const { provider } = yaciFake();
  const txs = await provider.txs([ADDR_A]);
  assert.deepEqual(txs.map((t) => t.hash), [TX, TX_STAKE]);
  assert.deepEqual(txs[0], {
    hash: TX,
    at: 1798093079000,
    block: 714,
    inputs: [{ address: BOB_IN, assets: { lovelace: 195080513n, [UNIT]: 300n } }],
    outputs: [{ address: ADDR_A, assets: { lovelace: 2000000n } }, { address: BOB_CHANGE, assets: { lovelace: 192909380n, [UNIT]: 300n } }],
    fee: 171133n,
    certs: [],
    withdrawals: [],
    mint: {},
  });
  assert.deepEqual(txs[1].certs, [{ type: 'registration', stakeAddress: DAVE_STAKE, poolId: null }, { type: 'delegation', stakeAddress: DAVE_STAKE, poolId: POOL_HEX }]);
  assert.equal(txs[1].fee, 176809n);
  // Older than a time, and no more than asked for.
  assert.deepEqual((await provider.txs([ADDR_A], { before: 1798093079000 })).map((t) => t.hash), [TX_STAKE]);
  assert.deepEqual((await provider.txs([ADDR_A], { limit: 1 })).map((t) => t.hash), [TX]);
  assert.deepEqual(await provider.txs([BOB_CHANGE]), []);
});

test('a mint or a burn shows as what came out less what went in', () => {
  const minted = txSummaryFromYaci({ hash: TX_MINT, block_height: 551, fees: 188293, inputs: [{ address: ADDR_A, amount: [ada('60000000')] }], outputs: [{ address: ADDR_A, amount: [ada('59811707'), proof('1000')] }] }, 5);
  assert.deepEqual(minted.mint, { [UNIT]: 1000n });
  const burned = txSummaryFromYaci({ hash: 'dd'.repeat(32), block_height: 672, fees: 177513, inputs: [{ address: ADDR_A, amount: [ada('5000000'), proof('850')] }], outputs: [{ address: ADDR_A, amount: [ada('4822487'), proof('350')] }] }, 6);
  assert.deepEqual(burned.mint, { [UNIT]: -500n });
});

test('a token is named by the metadata of the transaction that minted it (CIP-25)', async () => {
  const { provider, calls } = yaciFake();
  const info = await provider.assets(['lovelace', UNIT]);
  assert.deepEqual(info, { [UNIT]: { name: 'Proof', ticker: 'PROOF', decimals: 0, image: null, isNft: false, description: 'Made on the local devnet' } });
  assert.ok(calls.some((c) => c.path === `/txs/${TX_MINT}/metadata`), 'the mint, not the burn after it');
  // One the chain has never minted: its name is read from its unit, and nothing is made up.
  const other = `${'ab'.repeat(28)}44524950`;
  assert.deepEqual((await provider.assets([other]))[other], { name: 'DRIP', ticker: null, decimals: 0, image: null, isNft: false, description: null });
});

test('pools, from their registrations', async () => {
  const { provider } = yaciFake();
  assert.deepEqual(await provider.pools(), [{ id: POOL, ticker: null, name: POOL, saturation: null, margin: 0, fixedCost: '340000000', pledge: '0', liveStake: '0', delegators: null, retiringEpoch: null, current: false }]);
  assert.deepEqual(await provider.pools({ query: 'pool1nothere' }), []);
});

test('sending: the bytes go as CBOR; a refusal is the ledger\'s own words', async () => {
  const { provider, calls, submits } = yaciFake();
  assert.equal(await provider.submit('84a400'), 'ab'.repeat(32));
  const sent = calls.at(-1);
  assert.equal(sent.path, '/tx/submit');
  assert.equal(sent.headers['content-type'], 'application/cbor');
  assert.deepEqual([...sent.body], [0x84, 0xa4, 0x00]);

  submits.push(() => json(FEE_TOO_SMALL, 400));
  await assert.rejects(provider.submit('84a400'), (e) => e instanceof ProviderError && e.code === 'INVALID' && e.message === 'the network refused the transaction: ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO Mismatch (RelGTEQ) {supplied: Coin 169240, expected: Coin 169241}))');
  // Not a refusal: the node could not be asked.
  submits.push(() => json({ status_code: 500, error: '500 INTERNAL_SERVER_ERROR', message: 'Connection refused' }, 500), () => json({ status_code: 500, error: '500 INTERNAL_SERVER_ERROR', message: 'Connection refused' }, 500));
  await assert.rejects(provider.submit('84a400'), (e) => e.code === 'NETWORK' && /Connection refused/.test(e.message));
  await assert.rejects(provider.submit('not hex'), (e) => e.code === 'INVALID');
});

test('the ledger\'s words are dug out of the wrapping, and only they', () => {
  assert.equal(ledgerWords(FEE_TOO_SMALL), 'ConwayUtxowFailure (UtxoFailure (FeeTooSmallUTxO Mismatch (RelGTEQ) {supplied: Coin 169240, expected: Coin 169241}))');
  assert.equal(ledgerWords(JSON.stringify(FEE_TOO_SMALL)), ledgerWords(FEE_TOO_SMALL));
  assert.equal(ledgerWords({ contents: { contents: { contents: { error: ['ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"'] } } } }), 'ConwayMempoolFailure "All inputs are spent. Transaction has probably already been included"');
  assert.equal(ledgerWords('not json'), null);
  assert.equal(ledgerWords({ status_code: 500, error: '500 INTERNAL_SERVER_ERROR', message: 'Connection refused' }), 'Connection refused');
  assert.equal(ledgerWords({}), null);
});

test('a node that is not there is a NETWORK error, said plainly', async () => {
  const provider = createLocalProvider({ fetch: async () => { throw new TypeError('fetch failed'); }, sleep: async () => {} });
  await assert.rejects(provider.tip(), (e) => e instanceof ProviderError && e.code === 'NETWORK' && /could not reach the local node/.test(e.message));
  await assert.rejects(provider.utxos([ADDR_A]), (e) => e.code === 'NETWORK');
});

test('outputs: a transaction\'s outputs by their index, spent or not; a row that does not say its index is not guessed at', async () => {
  const t = routes();
  const { provider, calls } = yaciFake({ ...t, [`/txs/${TX_STAKE}`]: { ...t[`/txs/${TX_STAKE}`], outputs: [...t[`/txs/${TX_STAKE}`].outputs, { tx_hash: TX_STAKE, output_index: 1, address: ADDR_B, amount: [ada('40000000')], inline_datum: 'D87980' }, { address: ADDR_B, amount: [ada('1')] }] } });
  const out = await provider.outputs([{ txHash: TX_STAKE, outputIndex: 1 }, { txHash: TX_STAKE, outputIndex: 0 }, { txHash: 'ee'.repeat(32), outputIndex: 0 }, { txHash: TX_STAKE, outputIndex: 2 }]);
  assert.deepEqual(out, [
    { txHash: TX_STAKE, outputIndex: 0, address: ADDR_A, assets: { lovelace: 991129070n } },
    { txHash: TX_STAKE, outputIndex: 1, address: ADDR_B, assets: { lovelace: 40000000n }, inlineDatum: 'd87980' },
  ]);
  assert.deepEqual(calls.map((c) => c.path), [`/txs/${TX_STAKE}`, `/txs/${'ee'.repeat(32)}`], 'one question for each transaction');
});

test('a coin that carries an inline datum is listed like any other, with its datum', async () => {
  const marked = { ...UTXO_A, inline_datum: 'd87980' };
  const { provider } = yaciFake({ ...routes(), [`/addresses/${ADDR_A}/utxos`]: [marked] });
  assert.deepEqual(await provider.utxos([ADDR_A]), [{ txHash: TX, outputIndex: 0, address: ADDR_A, assets: { lovelace: 2000000n }, inlineDatum: 'd87980' }]);
});
