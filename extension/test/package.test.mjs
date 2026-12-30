// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The packages for the browser stores (scripts/wallet-package.mjs): what is
// in them, what each store's manifest says, that the same source gives the
// same bytes, and that none of them can send real money.

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { inflateRawSync } from 'node:zlib';

import { FIREFOX, SAFARI_MIN, TARGETS, assertMainnetSendingOff, buildPackages, manifestFor, packageEntries, shippedFiles, zip, zipNames } from '../../scripts/wallet-package.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const base = JSON.parse(readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const files = shippedFiles();

test('what ships: what the browser loads, and nothing else', () => {
  for (const must of ['background.js', 'content/inject.js', 'content/bridge.js', 'ui/popup.html', 'ui/approve.html', 'ui/popup.js', 'ui/approve.js', 'ui/wallet.css', 'ui/popup.css', 'ui/approve.css', 'ui/cds/tokens.css', 'ui/cds/cds.css', 'ui/cds/VERSION', 'lib/service.js', 'icons/128.png', 'ui/cds/fonts/geist.woff2', 'ui/cds/fonts/geist-mono.woff2', 'ui/cds/fonts/GEIST-OFL.txt']) assert.ok(files.includes(must), must);
  // The design system's scripts are loaded by no page: they are not in a package. Nothing of the old look is left.
  for (const gone of ['ui/cds/cds.js', 'ui/cds/theme.js', 'ui/design.css']) assert.ok(!files.includes(gone), gone);
  assert.ok(!files.some((f) => f.startsWith('ui/fonts/')), 'fonts come from ui/cds/fonts');
  for (const file of files) {
    assert.doesNotMatch(file, /(^|\/)(test|e2e|fixtures)\//, `${file}: tests and journeys do not ship`);
    assert.doesNotMatch(file, /\.(test\.mjs|mjs|md|map|json)$/, `${file}: not something the browser loads`);
    assert.match(file, /^[a-z0-9/._-]+$/i, file);
    assert.ok(existsSync(path.join(ROOT, file)), file);
  }
  assert.ok(!files.includes('manifest.json'), 'each package gets a manifest of its own');
  // The one module that can call a cardafin server is loaded by nothing, so it is not in a package at all.
  assert.ok(!files.includes('lib/cardafin.js'));
  // The vendored core has modules that need Node: none is reached, none ships.
  for (const file of files.filter((f) => f.endsWith('.js'))) assert.doesNotMatch(readFileSync(path.join(ROOT, file), 'utf8'), /from\s*["']node:/, file);
});

test('every package: the shipped files, a manifest, and the licence', () => {
  for (const target of TARGETS) {
    const names = packageEntries(target).map((e) => e.name).sort();
    assert.deepEqual(names, [...files, 'manifest.json', 'LICENSE', 'NOTICE'].sort(), target);
  }
});

test('Chrome and Edge: the manifest as it is in the source, and the same bytes', () => {
  assert.deepEqual(manifestFor('chrome', base), base);
  assert.deepEqual(manifestFor('edge', base), base);
  assert.ok(zip(packageEntries('chrome')).equals(zip(packageEntries('edge'))));
  assert.throws(() => manifestFor('opera', base), /no such store/);
});

test('Firefox: an event page for a background, an id for good, a version it can run on, and what leaves the browser said', () => {
  const m = manifestFor('firefox', base);
  assert.deepEqual(m.background, { scripts: ['background.js'], type: 'module' }, 'Firefox has no service worker for extensions');
  assert.equal(m.minimum_chrome_version, undefined);
  assert.deepEqual(m.browser_specific_settings, { gecko: { id: FIREFOX.id, strict_min_version: FIREFOX.min, data_collection_permissions: { required: ['financialAndPaymentInfo'] } } });
  assert.match(FIREFOX.id, /^[a-z0-9-._]*@[a-z0-9-._]+$/i, 'the form Mozilla takes');
  assert.ok(Number.parseInt(FIREFOX.min, 10) >= 128, 'a content script in the page\'s own world, and optional_host_permissions');
  assert.ok(Number.parseInt(FIREFOX.min, 10) >= 142, 'the built-in consent screen, without a second number for Android');
  assert.equal(m.browser_specific_settings.gecko_android, undefined, 'not offered for Android: there is no window to ask in');
  // Everything a promise hangs on is as the source has it.
  for (const key of ['manifest_version', 'name', 'version', 'permissions', 'optional_host_permissions', 'content_scripts', 'content_security_policy', 'incognito', 'commands', 'action', 'icons']) assert.deepEqual(m[key], base[key], key);
  assert.equal(m.host_permissions, undefined);
  assert.equal(m.web_accessible_resources, undefined);
  assert.equal(m.externally_connectable, undefined);
  assert.deepEqual(base.background, { service_worker: 'background.js', type: 'module' }, 'the source is not changed by making a package');
});

test('Safari: no permission it does not know, nothing else changed', () => {
  const m = manifestFor('safari', base);
  assert.deepEqual(m.permissions, ['storage', 'alarms'], 'Safari has no idle API: the wallet says so in Settings there');
  assert.deepEqual(m.background, base.background);
  assert.equal(m.minimum_chrome_version, undefined);
  assert.deepEqual(m.browser_specific_settings, { safari: { strict_min_version: SAFARI_MIN } });
  for (const key of ['optional_host_permissions', 'content_scripts', 'content_security_policy', 'incognito', 'commands']) assert.deepEqual(m[key], base[key], key);
});

test('the zip: the same entries give the same bytes, in any order, and unpack to what went in', () => {
  const entries = [{ name: 'b/two.txt', data: Buffer.from('two '.repeat(400)) }, { name: 'a.txt', data: Buffer.from('one') }, { name: 'c.bin', data: Buffer.from([0, 255, 1, 254]) }];
  const packed = zip(entries);
  assert.ok(packed.equals(zip([...entries].reverse())));
  assert.deepEqual(zipNames(packed), ['a.txt', 'b/two.txt', 'c.bin']);
  // Read each one back from its local header.
  let at = 0;
  for (const name of zipNames(packed)) {
    assert.equal(packed.readUInt32LE(at), 0x04034b50);
    const method = packed.readUInt16LE(at + 8);
    const size = packed.readUInt32LE(at + 18);
    const nameLength = packed.readUInt16LE(at + 26);
    assert.equal(packed.subarray(at + 30, at + 30 + nameLength).toString('utf8'), name);
    const body = packed.subarray(at + 30 + nameLength, at + 30 + nameLength + size);
    assert.ok((method === 8 ? inflateRawSync(body) : body).equals(entries.find((e) => e.name === name).data), name);
    at += 30 + nameLength + size;
  }
});

test('built: a zip for Chrome, Edge and Firefox and a folder for Safari; twice gives the same', () => {
  const out = mkdtempSync(path.join(tmpdir(), 'cardafin-wallet-package-'));
  try {
    const first = buildPackages({ out });
    const second = buildPackages({ out });
    assert.deepEqual(first.map((r) => r.target), TARGETS);
    assert.deepEqual(first.map((r) => r.sha256), second.map((r) => r.sha256));
    for (const r of first) {
      assert.match(path.basename(r.path), new RegExp(`^cardafin-web-wallet-${base.version.replaceAll('.', '\\.')}-${r.target}(\\.zip)?$`));
      assert.match(r.sha256, /^[0-9a-f]{64}$/);
      if (r.target === 'safari') {
        assert.deepEqual(JSON.parse(readFileSync(path.join(r.path, 'manifest.json'), 'utf8')), manifestFor('safari', base));
        assert.ok(existsSync(path.join(r.path, 'background.js')) && existsSync(path.join(r.path, 'ui', 'popup.html')));
        assert.ok(!existsSync(path.join(r.path, 'test')) && !existsSync(path.join(r.path, 'README.md')));
      } else {
        const names = zipNames(readFileSync(r.path));
        assert.equal(names.length, r.files);
        assert.ok(names.includes('manifest.json') && !names.some((n) => /(^|\/)(test|e2e)\/|\.md$/.test(n)), r.target);
      }
    }
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test('sending on mainnet is off in what is packaged, and a tree that turns it on is refused', () => {
  assert.doesNotThrow(() => assertMainnetSendingOff(files));
  const dir = mkdtempSync(path.join(tmpdir(), 'cardafin-wallet-mainnet-'));
  try {
    mkdirSync(path.join(dir, 'lib'));
    const service = (line) => writeFileSync(path.join(dir, 'lib', 'service.js'), `export function createService({\n  ${line},\n} = {}) {}\n`);
    service('mainnetSending = false');
    writeFileSync(path.join(dir, 'background.js'), 'createService({ storage });\n');
    assert.doesNotThrow(() => assertMainnetSendingOff(['background.js', 'lib/service.js'], dir));
    writeFileSync(path.join(dir, 'background.js'), 'createService({ storage, mainnetSending: true });\n');
    assert.throws(() => assertMainnetSendingOff(['background.js', 'lib/service.js'], dir), /mainnetSending/);
    writeFileSync(path.join(dir, 'background.js'), 'createService({ storage });\n');
    service('mainnetSending = true');
    assert.throws(() => assertMainnetSendingOff(['background.js', 'lib/service.js'], dir), /not off by default/);
    service('mainnetSending = false');
    writeFileSync(path.join(dir, 'lib', 'other.js'), 'const s = createService({ mainnetSending: true });\n');
    assert.throws(() => assertMainnetSendingOff(['background.js', 'lib/service.js', 'lib/other.js'], dir), /service of its own/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
