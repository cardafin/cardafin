// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// extension/vendor/keys is test-wallet/lib, file for file: the key code that
// interop/ checks against CML and Emurgo's message signing. A difference is a
// failure: copy the file across again (both ways are the same file).

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const VENDOR = path.join(HERE, '..', 'vendor', 'keys');
const SOURCE = path.join(HERE, '..', '..', 'test-wallet');
const FILES = ['bech32', 'bip32', 'bip39', 'blake2b', 'bytes', 'cbor', 'cip30', 'ed25519', 'hd', 'keys', 'tx', 'wordlist-english'];

test('every key module is byte for byte the one in test-wallet/lib', () => {
  assert.deepEqual(readdirSync(VENDOR).sort(), [...FILES.map((f) => `${f}.js`), 'test-wallets.js'].sort());
  for (const name of FILES) {
    assert.equal(readFileSync(path.join(VENDOR, `${name}.js`), 'utf8'), readFileSync(path.join(SOURCE, 'lib', `${name}.js`), 'utf8'), `${name}.js differs`);
  }
});

test('the ten test wallets are the same ten', () => {
  assert.equal(readFileSync(path.join(VENDOR, 'test-wallets.js'), 'utf8'), readFileSync(path.join(SOURCE, 'fixtures', 'test-wallets.js'), 'utf8'));
});

test('none of them reaches outside its folder, the network or Node', () => {
  for (const name of readdirSync(VENDOR)) {
    const text = readFileSync(path.join(VENDOR, name), 'utf8');
    for (const m of text.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*["']([^"']+)["']/gm)) assert.match(m[1], /^\.\/[a-z0-9-]+\.js$/, `${name} imports ${m[1]}`);
    assert.doesNotMatch(text, /\bfetch\s*\(|XMLHttpRequest|WebSocket|sendBeacon|chrome\./, name);
  }
});
