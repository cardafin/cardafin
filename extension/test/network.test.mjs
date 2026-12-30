// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every request the wallet can make, followed to its host.
//
// The wallet has no server of its own, no telemetry, no price feed and no
// update check. The only hosts it ever speaks to are the ones the person's
// own settings name: the chain-data provider chosen for the network in use,
// and — only if "Load token pictures" is on — the one IPFS gateway they
// chose. This test drives the real providers through the real service with
// a recording `fetch`, on every network and every kind of provider, and
// fails on a single request to anywhere else.

import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BLOCKFROST_URLS, KOIOS_URLS, checkChoice, createProvider, providerBase } from '../lib/providers/index.js';
import { createService } from '../lib/service.js';
import { memoryArea } from '../lib/storage.js';
import { OWN_PHRASE, PASSWORD, SITE, TEST_ITERATIONS } from './harness.mjs';
import { STRANGER } from './txs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DRIP = 'ab'.repeat(28) + '44524950';

/** A wallet over the REAL providers and a `fetch` that reaches nothing and writes every address down. */
async function recorded({ mainnetSending = false } = {}) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url: String(url), method: init.method ?? 'GET', headers: init.headers ?? {}, body: init.body });
    // An empty world: every list is empty, every single thing is "not found".
    const body = /\/(tip|blocks\/latest|params|epoch_params|epochs\/latest\/parameters)/.test(String(url)) ? null : '[]';
    return { ok: body !== null, status: body === null ? 404 : 200, statusText: '', headers: { get: () => 'application/json' }, async json() { return JSON.parse(body ?? 'null'); }, async text() { return body ?? ''; }, async arrayBuffer() { return new ArrayBuffer(0); } };
  };
  const storage = memoryArea();
  const session = memoryArea();
  let now = Date.UTC(2026, 11, 24, 12);
  const opened = [];
  const service = createService({
    storage, session, fetch, clock: () => now, version: '1.1.0', mainnetSending, kdfIterations: TEST_ITERATIONS, minIterations: TEST_ITERATIONS, chainTimeoutMs: 300,
    providerFor: (network, o) => createProvider({ network, ...o, retryDelayMs: 0, sleep: async () => {} }),
    async openWindow(id) { opened.push(id); return opened.length; },
    async closeWindow() {},
  });
  await service.ui('setPassword', { password: PASSWORD });
  await service.ui('importWallet', { text: OWN_PHRASE, name: 'Mine' });
  const answer = async (promise, approve = true) => {
    promise.catch(() => {});
    const before = opened.length;
    for (let i = 0; i < 400 && opened.length === before; i += 1) await new Promise((r) => setImmediate(r));
    if (opened.length === before) return promise.catch(() => undefined);
    const id = opened.at(-1);
    await service.ui('approval', { id });
    now += 700;
    await service.ui('answer', { id, approve }).catch(() => {});
    return promise.catch(() => undefined);
  };
  return { service, requests, answer, ui: (m, p) => service.ui(m, p).catch((e) => ({ error: e.code })), page: (m, ...a) => service.page(SITE, m, a).catch((e) => ({ error: e.code })) };
}

/** Everything the wallet can be asked that could reach the network, by its own pages and by a site. */
async function everything(w) {
  await w.answer(w.service.page(SITE, 'enable', [{ extensions: [{ cip: 104 }] }]));
  for (const method of ['getNetworkId', 'getBalance', 'getUtxos', 'getCollateral', 'getUsedAddresses', 'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'getRegisteredPubStakeKeys', 'getUnregisteredPubStakeKeys', 'getPubDRepKey', 'getExtensions']) await w.page(method);
  // (Asks the person: a window, answered yes.)
  await w.answer(w.service.page(SITE, 'getAccountPubs', []));
  await w.page('submitTx', '84a0a0f5f6');
  const [reward] = [].concat(await w.page('getRewardAddresses')).filter((x) => typeof x === 'string');
  if (reward) await w.answer(w.service.page(SITE, 'signData', [reward, '00']));
  for (const [method, params] of [
    ['state', {}], ['coins', {}], ['assets', {}], ['addresses', {}], ['receiveAddress', {}], ['receiveAddress', { private: true }], ['findPrivateCoins', {}],
    ['history', {}], ['historyCsv', {}], ['stakingInfo', {}], ['pools', { query: 'x' }], ['paid', {}], ['providerInfo', {}], ['contacts', {}],
    ['checkRecipient', { address: STRANGER }], ['quoteSend', { recipients: [{ address: STRANGER, lovelace: '1000000' }] }], ['quoteStake', { action: 'withdraw' }], ['quoteSweep', {}],
    ['tokenPicture', { unit: DRIP }], ['exportBackup', { password: PASSWORD }], ['lock', {}], ['unlock', { password: PASSWORD }],
  ]) await w.ui(method, params);
}

const hostsOf = (requests) => [...new Set(requests.map((r) => new URL(r.url).origin))].sort();

test('the hosts the wallet may speak to are worked out from the settings, and from nothing else', () => {
  assert.equal(providerBase({ network: 'dev', devServer: 'http://localhost:9999' }), 'http://localhost:9999');
  assert.equal(providerBase({ network: 'local', localNode: 'http://127.0.0.1:18080/api/v1' }), 'http://127.0.0.1:18080/api/v1');
  for (const network of ['preview', 'preprod', 'mainnet']) {
    assert.equal(providerBase({ network }), KOIOS_URLS[network]);
    assert.equal(providerBase({ network, choice: { kind: 'koios' } }), KOIOS_URLS[network]);
    assert.equal(providerBase({ network, choice: { kind: 'blockfrost', projectId: 'x' } }), BLOCKFROST_URLS[network]);
    assert.equal(providerBase({ network, choice: { kind: 'custom', url: 'https://node.example/api/v0' } }), 'https://node.example/api/v0');
  }
  assert.deepEqual(checkChoice({ kind: 'custom', url: 'https://node.example/api/v0/' }), { kind: 'custom', url: 'https://node.example/api/v0' });
  assert.deepEqual(checkChoice({ kind: 'custom', url: 'http://localhost:3000', projectId: 'k' }), { kind: 'custom', url: 'http://localhost:3000', projectId: 'k' });
  for (const bad of [{ kind: 'custom', url: 'http://node.example' }, { kind: 'custom', url: 'https://u:p@node.example' }, { kind: 'custom', url: 'https://node.example/?x=1' }, { kind: 'custom', url: 'ftp://node.example' }, { kind: 'custom', url: 'nonsense' }, { kind: 'blockfrost' }, { kind: 'blockfrost', projectId: 'short' }, { kind: 'carrier-pigeon' }, null]) assert.throws(() => checkChoice(bad), Error, JSON.stringify(bad));
});

test('Dev and Local: every request goes to the one address in Settings', async () => {
  const w = await recorded();
  await w.ui('setSettings', { devServer: 'http://localhost:9911' });
  await everything(w);
  assert.deepEqual(hostsOf(w.requests), ['http://localhost:9911']);
  assert.ok(w.requests.length > 10, `${w.requests.length} requests were followed`);

  const l = await recorded();
  await l.ui('setNetwork', { network: 'local' });
  await l.ui('setSettings', { localNode: 'http://127.0.0.1:18999/api/v1' });
  await everything(l);
  assert.deepEqual(hostsOf(l.requests), ['http://127.0.0.1:18999']);
  for (const r of l.requests) assert.ok(r.url.startsWith('http://127.0.0.1:18999/api/v1/'), r.url);
});

for (const network of ['preprod', 'preview', 'mainnet']) {
  test(`${network}: Koios unless the person chose otherwise; their own Blockfrost key goes to Blockfrost and nowhere else; their own server is the only host asked`, async () => {
    const koios = await recorded();
    await koios.ui('setNetwork', { network });
    await everything(koios);
    assert.deepEqual(hostsOf(koios.requests), [new URL(KOIOS_URLS[network]).origin]);

    const blockfrost = await recorded();
    await blockfrost.ui('setNetwork', { network });
    const set = await blockfrost.ui('setProvider', { network, kind: 'blockfrost', projectId: `${network}ABCDEFGHIJKLMNOPQRSTUVWX` });
    assert.equal(set.permission, `${new URL(BLOCKFROST_URLS[network]).origin}/*`, 'the one host the screen asks Chrome for');
    assert.deepEqual([set.current.kind, set.current.host, set.current.hasKey], ['blockfrost', new URL(BLOCKFROST_URLS[network]).host, true]);
    await everything(blockfrost);
    assert.deepEqual(hostsOf(blockfrost.requests), [new URL(BLOCKFROST_URLS[network]).origin]);
    assert.ok(blockfrost.requests.every((r) => r.headers.project_id === `${network}ABCDEFGHIJKLMNOPQRSTUVWX`));

    const own = await recorded();
    await own.ui('setNetwork', { network });
    await own.ui('setProvider', { network, kind: 'custom', url: 'https://node.my-own.example/api/v0' });
    await everything(own);
    assert.deepEqual(hostsOf(own.requests), ['https://node.my-own.example']);
    assert.ok(own.requests.every((r) => r.headers.project_id === undefined), 'no key is sent where none was given');
    const info = await own.ui('providerInfo', {});
    assert.match(info.current.learns, /^Only node\.my-own\.example is asked\./);
    // The key, and the choice, are in the encrypted part.
    await blockfrost.ui('lock', {});
  });
}

test('no request carries anything but what the chain already knows: addresses, units, a stake address, a signed transaction', async () => {
  const w = await recorded();
  await w.ui('setNetwork', { network: 'preprod' });
  await everything(w);
  const text = JSON.stringify(w.requests);
  for (const secret of ['abandon', PASSWORD, 'Mine', 'dapp.example', 'cookie', 'authorization']) assert.ok(!text.toLowerCase().includes(secret.toLowerCase()), secret);
  for (const r of w.requests) {
    assert.deepEqual(Object.keys(r.headers).map((k) => k.toLowerCase()).sort().filter((k) => !['accept', 'content-type'].includes(k)), [], `only plain headers to ${r.url}`);
  }
});

test('token pictures: off, nothing is fetched; on, only an IPFS picture, only through the one gateway chosen, and only a picture comes back', async () => {
  const requests = [];
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  const answers = { type: 'image/png', bytes: png };
  const fetch = async (url, init) => {
    requests.push({ url: String(url), init });
    return { ok: true, status: 200, headers: { get: (h) => (h === 'content-type' ? answers.type : null) }, async arrayBuffer() { return answers.bytes.buffer.slice(0); } };
  };
  const image = { current: 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG' };
  const provider = { async accountAddresses() { return []; }, async utxos() { return []; }, async assets(units) { return Object.fromEntries(units.map((u) => [u, { name: 'Drip', image: image.current }])); } };
  const service = createService({ storage: memoryArea(), session: memoryArea(), fetch, version: '1.1.0', kdfIterations: TEST_ITERATIONS, minIterations: TEST_ITERATIONS, providerFor: () => provider });
  await service.ui('setPassword', { password: PASSWORD });
  await service.ui('importWallet', { text: OWN_PHRASE });

  assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'off' });
  assert.equal(requests.length, 0);

  await service.ui('setSettings', { loadTokenPictures: true, ipfsGateway: 'https://gateway.my-choice.example/some/path' });
  assert.equal((await service.ui('state')).settings.ipfsGateway, 'https://gateway.my-choice.example');
  assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: `data:image/png;base64,${Buffer.from(png).toString('base64')}` });
  assert.deepEqual(requests.map((r) => r.url), ['https://gateway.my-choice.example/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG']);
  assert.deepEqual([requests[0].init.credentials, requests[0].init.redirect, requests[0].init.referrerPolicy], ['omit', 'error', 'no-referrer'], 'no cookies, no following to another host, no word of where it was asked from');

  // A picture at somebody's own https address is not fetched: that server would learn who looks.
  image.current = 'https://tracker.example/pixel.png';
  assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'not-ipfs' });
  image.current = 'https://arweave.net/abc';
  assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'not-ipfs' });
  assert.equal(requests.length, 1);
  // What comes back must be a picture of a kind that cannot carry a script, and not a large one.
  image.current = 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG';
  for (const type of ['image/svg+xml', 'text/html', 'application/javascript', '']) {
    answers.type = type;
    assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'not-a-picture' }, type);
  }
  answers.type = 'image/png';
  answers.bytes = new Uint8Array(600 * 1024);
  assert.deepEqual(await service.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'too-large' });
  for (const bad of ['http://gateway.example', 'ipfs://x', 'nonsense']) await assert.rejects(service.ui('setSettings', { ipfsGateway: bad }), { code: 'INVALID' });
  assert.deepEqual(hostsOfUrls(requests), ['https://gateway.my-choice.example']);
});

const hostsOfUrls = (requests) => [...new Set(requests.map((r) => new URL(r.url).origin))];

test('in the source: no host is written into the wallet but the public chain-data services it names, and nothing that phones home', () => {
  const files = (dir) => readdirSync(path.join(HERE, '..', dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(dir, e.name)) : e.name.endsWith('.js') ? [path.join(dir, e.name)] : []));
  const shipped = ['background.js', ...files('content'), ...files('lib')].filter((f) => f !== path.join('lib', 'cardafin.js'));
  const hosts = new Set();
  for (const file of shipped) {
    const code = readFileSync(path.join(HERE, '..', file), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n');
    for (const m of code.matchAll(/https?:\/\/([a-z0-9.-]+\.[a-z]{2,})/gi)) hosts.add(m[1].toLowerCase());
    assert.doesNotMatch(code, /sendBeacon|google-analytics|sentry|segment\.|mixpanel|amplitude|posthog|telemetry|coingecko|coinmarketcap|cryptocompare|binance|kraken/i, file);
  }
  const allowed = new Set([
    'preview.koios.rest', 'preprod.koios.rest', 'api.koios.rest',                                          // Koios, when it is the provider
    'cardano-preview.blockfrost.io', 'cardano-preprod.blockfrost.io', 'cardano-mainnet.blockfrost.io',     // Blockfrost, with the person's own key
    'ipfs.io', 'arweave.net',                                                                                // how a token's picture is NAMED (and the default gateway, used only when pictures are on)
    'node.example', 'cardafin.io',                                                                           // words in messages to the person, never requested
  ]);
  assert.deepEqual([...hosts].filter((h) => !allowed.has(h)), [], 'a host nobody chose');
});
