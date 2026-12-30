// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The two content scripts, run in a made-up page: what a site finds in
// window.cardano, that calls reach the background with nothing added by the
// page, and that the page-side script holds nothing but a relay.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const inject = readFileSync(path.join(HERE, '..', 'content', 'inject.js'), 'utf8');
const bridge = readFileSync(path.join(HERE, '..', 'content', 'bridge.js'), 'utf8');

// Open message ports keep Node alive: every channel a script makes is remembered and closed at the end.
const ports = [];
class TrackedChannel {
  constructor() {
    const channel = new MessageChannel();
    this.port1 = channel.port1;
    this.port2 = channel.port2;
    ports.push(channel.port1, channel.port2);
  }
}
test.after(() => { for (const port of ports) port.close(); });

/** A page: one window both scripts see, as the page world and the isolated world see the same DOM. */
function page({ answer = async () => ({ ok: true, value: 'pong' }), cardano } = {}) {
  const listeners = [];
  const sent = [];
  const window = {
    location: { origin: 'https://site.example' },
    cardano,
    addEventListener: (type, fn) => { if (type === 'message') listeners.push(fn); },
    postMessage: (data, _origin, ports = []) => { queueMicrotask(() => { for (const fn of [...listeners]) fn({ source: window, origin: window.location.origin, data, ports }); }); },
  };
  const chrome = { runtime: { sendMessage: async (message) => { sent.push(message); return answer(message); } } };
  const context = vm.createContext({ window, chrome, MessageChannel: TrackedChannel, Promise, Object, Map, Array, Number, JSON, queueMicrotask });
  return { window, sent, run: (code) => vm.runInContext(code, context) };
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test('window.cardano.cardafin is the CIP-30 entry point; cardafinweb is the same object, listed once', () => {
  const p = page();
  p.run(inject);
  const w = p.window.cardano.cardafin;
  assert.equal(w.name, 'Cardafin Web Wallet');
  assert.equal(w.apiVersion, '1.0.0');
  assert.match(w.icon, /^data:image\/svg\+xml;base64,/);
  assert.equal(JSON.stringify(w.supportedExtensions), '[{"cip":95},{"cip":103},{"cip":104}]');
  assert.equal(typeof w.enable, 'function');
  assert.equal(typeof w.isEnabled, 'function');
  assert.equal(p.window.cardano.cardafinweb, w, 'the earlier name still works');
  assert.deepEqual(Object.keys(p.window.cardano), ['cardafin'], 'a site listing wallets sees one');
  assert.ok(Object.isFrozen(w));
  assert.throws(() => { 'use strict'; p.run('"use strict"; window.cardano.cardafin = {}'); });
});

test('it leaves other wallets alone, and an older test-wallet that owns the earlier name', () => {
  const other = { name: 'Other' };
  const older = { name: 'Cardafin Web Wallet (older)' };
  const p = page({ cardano: { other, cardafinweb: older } });
  p.run(inject);
  assert.equal(p.window.cardano.other, other);
  assert.equal(p.window.cardano.cardafinweb, older);
  assert.equal(p.window.cardano.cardafin.name, 'Cardafin Web Wallet');
  p.run(inject);
  assert.equal(p.window.cardano.cardafin.name, 'Cardafin Web Wallet', 'a second run changes nothing');
});

test('calls go page -> bridge -> background and back, whichever script starts first', async () => {
  for (const order of [[bridge, inject], [inject, bridge]]) {
    const p = page({ answer: async (m) => (m.method === 'enable' ? { ok: true, value: true } : m.method === 'getNetworkId' ? { ok: true, value: 0 } : { ok: false, error: { code: -3, info: 'no' } }) });
    for (const code of order) p.run(code);
    await settle();
    const api = await p.window.cardano.cardafin.enable({ extensions: [{ cip: '104', anything: 'else' }] });
    assert.deepEqual(JSON.parse(JSON.stringify(p.sent[0])), { type: 'cip30', method: 'enable', args: [{ extensions: [{ cip: 104 }] }] });
    assert.equal(await api.getNetworkId(), 0);
    await assert.rejects(api.getBalance(), (e) => e.code === -3 && e.info === 'no' && Object.isFrozen(e));
    assert.deepEqual(Object.keys(api).sort(), ['cip103', 'cip95', 'experimental', 'getBalance', 'getChangeAddress', 'getCollateral', 'getExtensions', 'getNetworkId', 'getRewardAddresses', 'getUnusedAddresses', 'getUsedAddresses', 'getUtxos', 'signData', 'signTx', 'submitTx'].sort());
    assert.deepEqual(Object.keys(api.experimental).sort(), ['getAccountIndex', 'getAccountPub', 'getAccountPubs', 'getWalletName', 'signTxSaying']);
    assert.deepEqual(Object.keys(api.cip95).sort(), ['getPubDRepKey', 'getRegisteredPubStakeKeys', 'getUnregisteredPubStakeKeys']);
    assert.deepEqual(Object.keys(api.cip103), ['signTxs']);
    assert.ok(Object.isFrozen(api) && Object.isFrozen(api.cip95) && Object.isFrozen(api.cip103) && Object.isFrozen(api.experimental));
  }
});

test('signTx passes partialSign through; a wallet that does not answer is an error, not a hang', async () => {
  const p = page({ answer: async () => undefined });
  p.run(bridge);
  p.run(inject);
  await settle();
  await assert.rejects(p.window.cardano.cardafin.isEnabled(), { code: -2 });
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent[0])), { type: 'cip30', method: 'isEnabled', args: [] });
  const q = page();
  q.run(bridge);
  q.run(inject);
  await settle();
  const api = await q.window.cardano.cardafin.enable();
  await api.signTx('84a0', true);
  await api.signTx('84a0');
  assert.deepEqual(q.sent.slice(1).map((m) => [...m.args]), [['84a0', true], ['84a0', false]]);
});

test('the bridge relays only well-formed calls, and says nothing about who is asking', async () => {
  const p = page();
  p.run(bridge);
  const channel = new TrackedChannel();
  p.window.postMessage({ type: 'cardafin-web-wallet:connect' }, 'https://site.example', [channel.port2]);
  await settle();
  const replies = [];
  channel.port1.onmessage = (e) => replies.push(e.data);
  channel.port1.postMessage({ id: 1, method: 42 });
  channel.port1.postMessage({ id: 2, method: 'getBalance', args: 'not a list' });
  channel.port1.postMessage({ id: 3, method: 'state' });
  channel.port1.postMessage({ id: 4, method: 'getBalance', args: [], origin: 'https://bank.example', type: 'ui' });
  channel.port1.postMessage({ method: 'getBalance' });
  channel.port1.postMessage({ id: 5, method: 'signData', args: ['addr', '00', 'one too many'] });
  channel.port1.postMessage({ id: 6, method: 'submitTx', args: ['ab'.repeat(1_600_000)] });
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(p.sent)), [{ type: 'cip30', method: 'getBalance', args: [] }], 'only the well-formed call, with no origin and no type from the page');
  const byId = Object.fromEntries(replies.filter((r) => r.id).map((r) => [r.id, r]));
  assert.deepEqual(Object.keys(byId).map(Number).sort(), [1, 2, 3, 4, 5, 6]);
  for (const id of [1, 2, 3, 5, 6]) assert.deepEqual(byId[id], { id, ok: false, error: { code: -1, info: 'the wallet does not take that request' } });
  assert.deepEqual(byId[4], { id: 4, ok: true, value: 'pong' });
});

test('neither script holds or fetches anything: no storage, no network, no key code', () => {
  for (const [name, code] of [['inject.js', inject], ['bridge.js', bridge]]) {
    assert.doesNotMatch(code, /\bfetch\s*\(|XMLHttpRequest|WebSocket|localStorage|chrome\.storage|eval\(|new Function|import\s/, name);
  }
  assert.doesNotMatch(inject, /chrome\./, 'the page-world script cannot reach the extension at all');
});
