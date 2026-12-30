// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What may cross each hop. The validator is tried with thousands of made-up
// messages: whatever comes in, it either hands back plain data inside its
// limits or says no — it never throws anything else, never lets a function,
// a prototype or an oversized value through. And the content script's own
// copy of the list agrees with it.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import { BadMessage, MAX_DEPTH, MAX_ITEMS, MAX_KEYS, MAX_PAGE_MESSAGE_CHARS, PAGE_METHODS, checkPageCall, checkUiCall, plain, senderOf } from '../lib/messages.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const bridge = readFileSync(path.join(HERE, '..', 'content', 'bridge.js'), 'utf8');
const inject = readFileSync(path.join(HERE, '..', 'content', 'inject.js'), 'utf8');

// A small generator with a seed, so a failure can be run again.
function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s ^ (s >>> 15), 1 | s) + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 7), 61 | s) ^ s;
    t = (t + Math.imul(t ^ (t >>> 14), 0x27d4eb2d)) >>> 0;
    return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
  };
}

const ODD = [undefined, null, true, false, 0, -1, 1.5, NaN, Infinity, -Infinity, '', 'x', '84a0', '__proto__', () => {}, Symbol('s'), 10n, new Date(0), new Map([[1, 2]]), new Uint8Array(4), /re/, Object.create({ inherited: 1 }), Object.create(null)];

function anything(r, depth = 0) {
  const pick = Math.floor(r() * 12);
  if (depth > 9 || pick < 5) return ODD[Math.floor(r() * ODD.length)];
  if (pick < 7) return 'ab'.repeat(Math.floor(r() * 40));
  if (pick < 9) return Array.from({ length: Math.floor(r() * 6) }, () => anything(r, depth + 1));
  const o = {};
  const keys = Math.floor(r() * 6);
  for (let i = 0; i < keys; i += 1) o[['a', 'cbor', 'partialSign', 'extensions', 'cip', 'page', 'limit', 'constructor', 'prototype', 'amount'][Math.floor(r() * 10)]] = anything(r, depth + 1);
  return o;
}

/** Is this value nothing but plain data, inside the limits? */
function isPlain(value, depth = 0) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value !== 'object' || depth >= MAX_DEPTH) return false;
  if (Array.isArray(value)) return value.length <= MAX_ITEMS && value.every((v) => isPlain(v, depth + 1));
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype) return false;
  const keys = Object.keys(value);
  return keys.length <= MAX_KEYS && keys.every((k) => !['__proto__', 'constructor', 'prototype'].includes(k) && isPlain(value[k], depth + 1));
}

test('property: for any message at all, a page call is either refused (BadMessage) or comes out a known method with plain arguments inside the limits', () => {
  const r = rng(20261224);
  const methods = [...Object.keys(PAGE_METHODS), 'state', 'unlock', 'revealWords', 'toString', '__proto__', 'hasOwnProperty', 42, null, undefined];
  let passed = 0;
  let refused = 0;
  for (let i = 0; i < 6000; i += 1) {
    const message = r() < 0.05 ? anything(r) : { type: r() < 0.9 ? 'cip30' : anything(r), method: methods[Math.floor(r() * methods.length)], args: r() < 0.85 ? Array.from({ length: Math.floor(r() * 5) }, () => anything(r)) : anything(r) };
    let out;
    try {
      out = checkPageCall(message);
    } catch (error) {
      assert.ok(error instanceof BadMessage, `message ${i}: threw ${error?.constructor?.name}: ${error?.message}`);
      refused += 1;
      continue;
    }
    passed += 1;
    assert.ok(Object.hasOwn(PAGE_METHODS, out.method), `message ${i}: method ${String(out.method)}`);
    assert.ok(Array.isArray(out.args) && out.args.length <= PAGE_METHODS[out.method], `message ${i}: ${out.args.length} arguments for ${out.method}`);
    assert.ok(isPlain(out.args), `message ${i}: something that is not plain data got through`);
    assert.ok(JSON.stringify(out.args).length <= MAX_PAGE_MESSAGE_CHARS + 1000);
    assert.notEqual(out.args, message.args, 'a copy, not the page\'s own object');
  }
  assert.ok(passed > 300 && refused > 300, `${passed} passed, ${refused} refused: both sides were tried`);
});

test('property: a call from the wallet\'s own pages is checked the same way', () => {
  const r = rng(7);
  for (let i = 0; i < 3000; i += 1) {
    const message = { type: 'ui', method: r() < 0.7 ? ['state', 'unlock', 'quoteSend', 'importBackup'][Math.floor(r() * 4)] : anything(r), params: r() < 0.6 ? { a: anything(r), b: anything(r) } : anything(r) };
    try {
      const out = checkUiCall(message);
      assert.match(out.method, /^[a-zA-Z]{1,40}$/);
      assert.ok(isPlain(out.params) && !Array.isArray(out.params));
    } catch (error) {
      assert.ok(error instanceof BadMessage, `message ${i}: threw ${error?.constructor?.name}: ${error?.message}`);
    }
  }
  assert.deepEqual(checkUiCall({ type: 'ui', method: 'state' }), { method: 'state', params: {} });
  for (const bad of [{ type: 'ui', method: 'state()' }, { type: 'ui', method: '' }, { type: 'ui', method: 'state', params: [] }, { type: 'ui', method: 'state', params: 'x' }, { type: 'cip30', method: 'state' }, null]) assert.throws(() => checkUiCall(bad), BadMessage);
});

test('the limits themselves: size, depth, how many keys, how many items', () => {
  const call = (method, ...args) => checkPageCall({ type: 'cip30', method, args });
  assert.deepEqual(call('signTx', '84a0', true), { method: 'signTx', args: ['84a0', true] });
  assert.deepEqual(call('getUtxos', undefined, undefined), { method: 'getUtxos', args: [] }, 'arguments left out do not count');
  assert.deepEqual(call('getUtxos', null, { page: 0, limit: 5 }), { method: 'getUtxos', args: [null, { page: 0, limit: 5 }] });
  assert.throws(() => call('getBalance', 1), /too many arguments/);
  assert.throws(() => call('signData', 'a', 'b', 'c'), /too many arguments/);
  assert.throws(() => call('submitTx', 'a'.repeat(MAX_PAGE_MESSAGE_CHARS + 1)), /too large/);
  let deep = 'x';
  for (let i = 0; i < MAX_DEPTH + 1; i += 1) deep = [deep];
  assert.throws(() => call('enable', deep), /too deep/);
  assert.throws(() => call('enable', Object.fromEntries(Array.from({ length: MAX_KEYS + 1 }, (_, i) => [`k${i}`, 1]))), /too many keys/);
  assert.throws(() => call('signTxs', Array.from({ length: MAX_ITEMS + 1 }, () => 'aa')), /too long/);
  assert.throws(() => call('enable', JSON.parse('{"__proto__": {"x": 1}}')), /not allowed/);
  assert.throws(() => call('enable', { constructor: 1 }), /not allowed/);
  assert.throws(() => call('enable', new Map()), /plain objects/);
  assert.throws(() => call('enable', { f() {} }), /cannot be sent/);
  assert.deepEqual(plain({ a: [undefined, 1], b: undefined }), { a: [null, 1] });
});

// The bridge, run in a made-up page, asked the same things.
function bridgeVerdict(data) {
  const sent = [];
  const listeners = [];
  const window = { location: { origin: 'https://site.example' }, addEventListener: (t, fn) => listeners.push(fn), postMessage() {} };
  const context = vm.createContext({ window, chrome: { runtime: { sendMessage: async (m) => { sent.push(m); return { ok: true, value: 1 }; } } }, Promise, Object, Array, Number, JSON });
  vm.runInContext(bridge, context);
  const port = { postMessage() {}, onmessage: null };
  listeners[0]({ source: window, origin: 'https://site.example', data: { type: 'cardafin-web-wallet:connect' }, ports: [port] });
  port.onmessage({ data });
  return sent[0];
}

test('the content script\'s own list of methods and limits is the validator\'s: what one passes on, the other accepts, and the other way round', () => {
  const inBridge = Object.fromEntries([...bridge.matchAll(/\b([a-zA-Z]+): (\d),?/g)].filter((m) => Object.hasOwn(PAGE_METHODS, m[1]) || /^(get|sign|submit|enable|is)/.test(m[1])).map((m) => [m[1], Number(m[2])]));
  assert.deepEqual(inBridge, { ...PAGE_METHODS });
  assert.match(bridge, new RegExp(`MAX_CHARS = ${MAX_PAGE_MESSAGE_CHARS};`));
  // Every method the page-world script can call is one of them.
  for (const m of inject.matchAll(/call\('([a-zA-Z]+)'/g)) assert.ok(Object.hasOwn(PAGE_METHODS, m[1]), m[1]);
  const r = rng(99);
  const methods = [...Object.keys(PAGE_METHODS), 'state', 'unlock', 'toString', '__proto__', 5];
  const simple = [undefined, null, true, 3, 'ab', '84a0', [1, 'a'], { cbor: '84', partialSign: true }, { extensions: [{ cip: 104 }] }];
  let agreed = 0;
  for (let i = 0; i < 2500; i += 1) {
    const method = methods[Math.floor(r() * methods.length)];
    const args = r() < 0.9 ? Array.from({ length: Math.floor(r() * 5) }, () => simple[Math.floor(r() * simple.length)]) : simple[Math.floor(r() * simple.length)];
    const passedOn = bridgeVerdict({ id: i + 1, method, args });
    let accepted;
    try {
      accepted = checkPageCall({ type: 'cip30', method, args });
    } catch {
      accepted = undefined;
    }
    assert.equal(Boolean(passedOn), Boolean(accepted), `${String(method)}(${JSON.stringify(args)})`);
    if (passedOn) {
      assert.deepEqual(JSON.parse(JSON.stringify(passedOn)), { type: 'cip30', method, args: accepted.args });
      agreed += 1;
    }
  }
  assert.ok(agreed > 200);
});

test('who sent it is what Chrome says, never what the message says', () => {
  const ids = { extensionId: 'abcdefgh', extensionOrigin: 'chrome-extension://abcdefgh' };
  const pageSender = { id: 'abcdefgh', origin: 'https://dapp.example', url: 'https://dapp.example/app', frameId: 0, tab: { id: 7 } };
  assert.deepEqual(senderOf(pageSender, ids), { from: 'page', origin: 'https://dapp.example', tabId: 7 });
  assert.deepEqual(senderOf({ id: 'abcdefgh', origin: 'chrome-extension://abcdefgh', url: 'chrome-extension://abcdefgh/ui/popup.html' }, ids), { from: 'ui' });
  assert.deepEqual(senderOf({ id: 'abcdefgh', url: 'chrome-extension://abcdefgh/ui/approve.html?id=1', tab: { id: 3 } }, ids), { from: 'ui' }, 'the approval window is a tab of the wallet\'s own');
  for (const [why, sender] of [
    ['another extension', { ...pageSender, id: 'zzzz' }],
    ['a frame inside the page', { ...pageSender, frameId: 3 }],
    ['a page in a private window (Safari can run the wallet there; it answers nothing)', { ...pageSender, tab: { id: 7, incognito: true } }],
    ['no tab', { id: 'abcdefgh', origin: 'https://dapp.example', frameId: 0 }],
    ['a frame of another origin than its tab', { ...pageSender, tab: { id: 7, url: 'https://bank.example/' } }],
    ['not a web page', { ...pageSender, origin: 'file://', url: 'file:///x.html' }],
    ['a wallet page framed in a web page', { id: 'abcdefgh', origin: 'chrome-extension://abcdefgh', tab: { id: 1, url: 'https://evil.example' } }],
    ['nothing', undefined],
  ]) assert.equal(senderOf(sender, ids), null, why);
});
