// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The promises the package itself makes: few permissions, a strict content
// security policy, no remote code, and no path by which a key leaves.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const read = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

function files(dir, out = []) {
  for (const name of readdirSync(path.join(ROOT, dir))) {
    const rel = path.join(dir, name);
    if (statSync(path.join(ROOT, rel)).isDirectory()) files(rel, out);
    else out.push(rel);
  }
  return out;
}

const SHIPPED = ['background.js', ...files('content'), ...files('lib'), ...files('ui'), ...files('vendor')];
const SCRIPTS = SHIPPED.filter((f) => f.endsWith('.js'));

test('version 1.1.0, Manifest V3, a module service worker', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '1.1.0');
  assert.equal(manifest.name, 'Cardafin Web Wallet');
  assert.deepEqual(manifest.background, { service_worker: 'background.js', type: 'module' });
});

test('permissions: storage, alarms and idle, nothing else; no host is granted at install; nothing web-accessible', () => {
  // storage: the wallet's own state. alarms: the lock timer. idle: to lock when the computer's screen locks.
  assert.deepEqual(manifest.permissions, ['storage', 'alarms', 'idle']);
  assert.equal(manifest.host_permissions, undefined, 'no site\'s data can be read by the wallet');
  assert.equal(manifest.optional_permissions, undefined);
  // Asked for one host at a time, when the person chooses who chain data is read from (lib/features.js setProvider).
  assert.deepEqual(manifest.optional_host_permissions, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
  assert.equal(manifest.web_accessible_resources, undefined, 'no page can load or frame the wallet\'s files');
  assert.equal(manifest.externally_connectable, undefined, 'no website or other extension can message it directly');
  assert.equal(manifest.incognito, 'not_allowed', 'a private window does not share this wallet, and so cannot be tied to it');
  assert.deepEqual(Object.keys(manifest.commands), ['lock-now']);
  for (const forbidden of ['tabs', 'activeTab', 'scripting', 'webRequest', 'cookies', 'history', 'clipboardRead', 'nativeMessaging', 'debugger', 'unlimitedStorage']) assert.ok(!manifest.permissions.includes(forbidden), forbidden);
});

test('content scripts: https pages and localhost, the top frame only; one in the page, one beside it', () => {
  assert.equal(manifest.content_scripts.length, 2);
  for (const script of manifest.content_scripts) {
    assert.deepEqual(script.matches, ['https://*/*', 'http://localhost/*', 'http://127.0.0.1/*']);
    assert.equal(script.all_frames, false);
    assert.equal(script.run_at, 'document_start');
  }
  assert.deepEqual(manifest.content_scripts.map((s) => [s.js, s.world]), [[['content/inject.js'], 'MAIN'], [['content/bridge.js'], undefined]]);
});

test('the content security policy: nothing by default, scripts and styles from the package only', () => {
  const csp = Object.fromEntries(manifest.content_security_policy.extension_pages.split(';').map((part) => part.trim().split(/\s+/)).map(([name, ...values]) => [name, values]));
  assert.deepEqual(csp['default-src'], ["'none'"]);
  assert.deepEqual(csp['script-src'], ["'self'"]);
  assert.deepEqual(csp['style-src'], ["'self'"]);
  assert.deepEqual(csp['font-src'], ["'self'"]);
  assert.deepEqual(csp['object-src'], ["'none'"]);
  assert.deepEqual(csp['base-uri'], ["'none'"]);
  assert.deepEqual(csp['form-action'], ["'none'"]);
  assert.deepEqual(csp['frame-ancestors'], ["'none'"]);
  assert.deepEqual(csp['connect-src'], ['https:', 'http://localhost:*', 'http://127.0.0.1:*'], 'chain data over https, or a Dev server on this computer');
  for (const values of Object.values(csp)) for (const v of values) assert.ok(!/unsafe|wasm|blob:|\*$/.test(v) || v.endsWith(':*'), v);
});

test('pages: no inline script or style, nothing loaded from anywhere else', () => {
  for (const page of SHIPPED.filter((f) => f.endsWith('.html'))) {
    const html = read(page);
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i, `${page}: inline script`);
    assert.doesNotMatch(html, /<style|\sstyle=|\son[a-z]+=/i, `${page}: inline style or handler`);
    // A file beside the page, or one of the design system's in cds/ beside it: never a path out of the folder, never a URL.
    for (const m of html.matchAll(/(?:src|href)="([^"]+)"/g)) assert.match(m[1], /^(?:cds\/)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i, `${page} loads ${m[1]}`);
    // The design system's own scripts are not loaded: the wallet's pages run only the wallet's code.
    assert.deepEqual([...html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]), [`${path.basename(page, '.html')}.js`], page);
  }
  for (const sheet of SHIPPED.filter((f) => f.endsWith('.css'))) {
    for (const m of read(sheet).matchAll(/url\(([^)]+)\)/g)) assert.match(m[1], /^"fonts\/[a-z-]+\.woff2"$/, `${sheet} loads ${m[1]}`);
    assert.doesNotMatch(read(sheet), /@import/, sheet);
  }
});

test('the wallet writes no colour, font or corner of its own: its styles use the design system\'s tokens, and only ones that exist', () => {
  const tokens = new Set([...read(path.join('ui', 'cds', 'tokens.css')).matchAll(/^\s*(--[a-z0-9-]+)\s*:/gm)].map((m) => m[1]));
  assert.ok(tokens.size > 80);
  for (const sheet of ['wallet.css', 'popup.css', 'approve.css']) {
    const css = read(path.join('ui', sheet)).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(|light-dark\(/i, `${sheet} writes a colour`);
    assert.doesNotMatch(css, /font-family\s*:(?!\s*var\()|border-radius\s*:(?!\s*var\()/, `${sheet} writes a font or a corner`);
    const set = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
    for (const m of css.matchAll(/var\((--[a-z0-9-]+)/g)) assert.ok(tokens.has(m[1]) || set.has(m[1]), `${sheet} uses ${m[1]}, which is not a token`);
  }
  // The pages take the system first, then the wallet's own, then their layout.
  for (const page of ['popup', 'approve']) {
    assert.deepEqual([...read(path.join('ui', `${page}.html`)).matchAll(/<link[^>]*\shref="([^"]+)"/g)].map((m) => m[1]), ['cds/tokens.css', 'cds/cds.css', 'wallet.css', `${page}.css`]);
  }
});

const importsOf = (code) => [...code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/\bimport\s*\(\s*['"]?([^'")]+)/g)].map((m) => m[1]);

/** Every script the browser can end up loading, starting from the worker and the two pages. */
function reachable() {
  const seen = new Set();
  const walk = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const spec of importsOf(read(file))) if (spec.startsWith('.')) walk(path.join(path.dirname(file), spec));
  };
  for (const entry of ['background.js', path.join('ui', 'popup.js'), path.join('ui', 'approve.js')]) walk(entry);
  return [...seen];
}

test('no remote code: no eval, no script built from text, no markup from strings', () => {
  for (const file of SCRIPTS) {
    assert.doesNotMatch(read(file), /\beval\s*\(|new Function\s*\(|importScripts|document\.write|innerHTML|outerHTML|insertAdjacentHTML/, file);
  }
});

test('everything the browser loads is in the package: imports are relative files, never a URL or a Node builtin', () => {
  const loaded = reachable();
  assert.ok(loaded.length > 20);
  for (const file of [...loaded, ...files('content')]) {
    for (const spec of importsOf(read(file))) assert.match(spec, /^\.{1,2}\/[\w./-]+\.js$/, `${file} imports ${spec}`);
  }
  // The vendored core has modules that need Node (bip32, ed25519, metadata): none of them is ever loaded.
  for (const file of loaded) assert.doesNotMatch(read(file), /from\s*["']node:/, file);
});

test('every import resolves to a file in the package', () => {
  for (const file of SCRIPTS.filter((f) => !f.startsWith(path.join('vendor', 'core')))) {
    for (const m of read(file).matchAll(/from\s*['"](\.{1,2}\/[^'"]+)['"]/g)) {
      assert.ok(existsSync(path.join(ROOT, path.dirname(file), m[1])), `${file} imports ${m[1]}`);
    }
  }
});

test('only the provider layer talks to the network; key code and the pages never do', () => {
  const NETWORK = /\bfetch\s*\(|fetchFn\s*\(|fetchImpl\s*\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource/;
  const talkers = SCRIPTS.filter((f) => NETWORK.test(read(f))).sort();
  // lib/features.js: one call, for a token's picture, through the gateway the person chose, and only when they turned
  // pictures on (test/network.test.mjs follows every request the wallet can make to its host).
  assert.deepEqual(talkers, ['background.js', 'lib/cardafin.js', 'lib/features.js', 'lib/providers/http.js'].sort());
  assert.equal([...read(path.join('lib', 'features.js')).matchAll(/ctx\.fetch\(/g)].length, 1);
  // lib/cardafin.js can talk to a cardafin server, and nothing the browser loads imports it.
  assert.ok(!reachable().includes(path.join('lib', 'cardafin.js')), 'no code that calls a cardafin server is loaded');
  // background.js only hands fetch to the service, which only hands it to a provider.
  assert.match(read('background.js'), /fetch: \(\.\.\.args\) => globalThis\.fetch\(\.\.\.args\)/);
  const service = read(path.join('lib', 'service.js'));
  assert.equal([...service.matchAll(/fetchFn/g)].length, 3, 'named once as a parameter, handed to providerFor, and handed to lib/features.js for the picture gateway');
  assert.doesNotMatch(service, /cardafin\.js/, 'the service does not use the profile link (it sends a signature to a server)');
});

test('what a provider is ever given: addresses, units, a signed transaction — never a payload or a password', () => {
  const service = read(path.join('lib', 'service.js'));
  const calls = [...service.matchAll(/provider\(state\)\.(\w+)\(([^)]*)\)/g)].map((m) => `${m[1]}(${m[2]})`).sort();
  assert.deepEqual(calls, ['account(rewardAddress(networkOf(state)', 'accountAddresses(stakeAddress)', 'assets(units)', 'submit(txHex)', 'utxos(a.all)', 'utxos(paidAddressList)']);
  // The wallet's own features ask for the same kinds of thing: addresses, units, a stake address, a signed transaction.
  const features = read(path.join('lib', 'features.js'));
  const asked = [...new Set([...features.matchAll(/(?:provider\(state\)|\bp)\.(\w+)\(/g)].map((m) => m[1]))].sort();
  assert.deepEqual(asked, ['account', 'assets', 'params', 'pools', 'submit', 'tip', 'txs', 'utxos']);
  for (const file of [service, features]) assert.doesNotMatch(file, /provider\([^)]*\)\.\w+\([^)]*(payload|password|entropy|passphrase|words)/i);
});

test('nothing is logged', () => {
  for (const file of SCRIPTS.filter((f) => !f.startsWith('vendor'))) assert.doesNotMatch(read(file), /console\.(log|info|debug|warn|error)/, file);
});

test('every file of ours starts with the two licence lines', () => {
  for (const file of [...SHIPPED, ...files('test')].filter((f) => /\.(js|mjs|css|html)$/.test(f))) {
    const head = read(file).slice(0, 200);
    assert.match(head, /SPDX-License-Identifier: Apache-2\.0/, file);
    // ui/cds/ is the design system's copy, never edited here: it carries the system's own licence line.
    if (!file.startsWith(path.join('ui', 'cds') + path.sep)) assert.match(head, /Copyright 2026 Ajay George/, file);
  }
});
