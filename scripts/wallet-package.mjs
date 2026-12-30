#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One package of the Cardafin Web Wallet per browser store, from extension/.
//   npm run wallet:package            writes dist/wallet/ (git-ignored) and prints each package's path, size and SHA-256
//   npm run wallet:package -- --out <folder>
//
// It uploads nothing and publishes nothing: docs/PUBLISHING.md says what the owner does with each file.
//
//   cardafin-web-wallet-<version>-chrome.zip    Chrome Web Store (Chrome, Brave, Opera, Vivaldi, Arc …)
//   cardafin-web-wallet-<version>-edge.zip      Edge Add-ons: the same bytes as the Chrome one
//   cardafin-web-wallet-<version>-firefox.zip   Firefox Add-ons: the Firefox manifest (FIREFOX below)
//   cardafin-web-wallet-<version>-safari/       the folder Apple's `xcrun safari-web-extension-converter` takes
//
// What goes in is what the browser can load, worked out and not listed by hand: the manifest, the icons, the two
// pages with their styles and fonts, the content scripts, and every script reached by imports from the background
// and the two pages. So no test, no journey, no document, no fixture, and none of the vendored modules that need
// Node. No build step: a file in a package is the file in extension/, byte for byte; only manifest.json is written.
//
// The same input gives the same bytes (sorted names, a fixed date, no extra fields), so a SHA-256 printed here can
// be checked by anyone with the source.
//
// Sending on mainnet stays off: it is on only if background.js hands `mainnetSending: true` to the service, and
// this script refuses to package a tree in which anything does.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { crc32, deflateRawSync } from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const EXTENSION_DIR = path.join(ROOT, 'extension');
export const DEFAULT_OUT = path.join(ROOT, 'dist', 'wallet');

/** The stores, in the order they are printed. `chrome` and `edge` take the manifest as it is in extension/. */
export const TARGETS = ['chrome', 'edge', 'firefox', 'safari'];

/**
 * What Firefox needs said in the manifest.
 *   id        the add-on's name for good: it cannot be changed after the first upload. Not an email anyone reads.
 *   min       142: the built-in consent screen for `data` below came with Firefox 140 on computers and 142 on
 *             Android, and Mozilla's linter warns about anything under 142 unless Android is named separately. The
 *             wallet is not offered for Android (it opens its approval in a window of its own, which Firefox for
 *             Android does not have), so one number is used. (The wallet's code itself needs 128: a content script in
 *             the page's own world, and optional_host_permissions.)
 *   data      what leaves the browser, in Mozilla's categories. The wallet sends the addresses it asks about and the
 *             transactions the person signed to the chain data server the person chose (Koios unless they change it).
 *             That is "financial and payment information" sent outside the add-on, so it is said, and Firefox shows
 *             it when the wallet is added. cardafin itself receives nothing. See docs/PUBLISHING.md before changing it.
 */
export const FIREFOX = Object.freeze({ id: 'web-wallet@cardafin.com', min: '142.0', data: Object.freeze(['financialAndPaymentInfo']) });

/** The first Safari with a content script in the page's own world (`"world": "MAIN"`), which is how a site finds the wallet. */
export const SAFARI_MIN = '18.0';

const read = (rel, dir = EXTENSION_DIR) => readFileSync(path.join(dir, rel));
const posix = (p) => p.split(path.sep).join('/');

function filesIn(rel, dir) {
  const out = [];
  for (const name of readdirSync(path.join(dir, rel)).sort()) {
    const child = path.join(rel, name);
    if (statSync(path.join(dir, child)).isDirectory()) out.push(...filesIn(child, dir));
    else out.push(posix(child));
  }
  return out;
}

const importsOf = (code) => [...code.matchAll(/^\s*(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm), ...code.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]);

/**
 * Every file of extension/ that ships, sorted, as paths with "/" (manifest.json is not among them: each package gets
 * its own). Throws if a page or a script names a file that is not there, or one outside the folder.
 */
export function shippedFiles(dir = EXTENSION_DIR) {
  const manifest = JSON.parse(read('manifest.json', dir).toString('utf8'));
  const out = new Set();
  const add = (rel, from) => {
    const clean = posix(path.normalize(rel));
    if (clean.startsWith('..') || path.isAbsolute(clean)) throw new Error(`${from} names ${rel}, which is outside the wallet's folder`);
    if (!existsSync(path.join(dir, clean))) throw new Error(`${from} names ${rel}, which is not there`);
    out.add(clean);
    return clean;
  };
  const walk = (rel, from) => {
    if (out.has(posix(path.normalize(rel)))) return;
    const file = add(rel, from);
    for (const spec of importsOf(read(file, dir).toString('utf8'))) {
      if (!/^\.{1,2}\//.test(spec)) throw new Error(`${file} imports ${spec}: only files of the package may be loaded`);
      walk(path.join(path.dirname(file), spec), file);
    }
  };

  for (const icon of [...Object.values(manifest.icons ?? {}), ...Object.values(manifest.action?.default_icon ?? {})]) add(icon, 'manifest.json');
  walk(manifest.background.service_worker, 'manifest.json');
  for (const entry of manifest.content_scripts ?? []) for (const js of entry.js ?? []) walk(js, 'manifest.json');

  // The pages: the popup, and the approval window, which the background opens by name.
  const pages = [manifest.action.default_popup, ...filesIn('ui', dir).filter((f) => /^ui\/[^/]+\.html$/.test(f))];
  for (const page of new Set(pages)) {
    add(page, 'manifest.json');
    const html = read(page, dir).toString('utf8');
    for (const m of html.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)) walk(path.join(path.dirname(page), m[1]), page);
    for (const m of html.matchAll(/<link[^>]*\shref="([^"]+)"/g)) {
      const sheet = add(path.join(path.dirname(page), m[1]), page);
      for (const u of read(sheet, dir).toString('utf8').matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/g)) {
        if (!u[1].startsWith('data:')) add(path.join(path.dirname(sheet), u[1]), sheet);
      }
    }
  }
  // The design system (ui/cds/, a copy): what a page loads of it ships, with the note of which version it is. Its
  // scripts are loaded by nothing, so they stay out. A font ships with its licence.
  if ([...out].some((o) => o.startsWith('ui/cds/')) && existsSync(path.join(dir, 'ui', 'cds', 'VERSION'))) out.add('ui/cds/VERSION');
  for (const f of filesIn('ui', dir)) if (/^ui\/cds\/fonts\/[^/]+\.txt$/.test(f) && [...out].some((o) => o.startsWith('ui/cds/fonts/'))) out.add(f);
  return [...out].sort();
}

/** manifest.json for one store, as an object. `base` is extension/manifest.json, which is Chromium's as it stands. */
export function manifestFor(target, base) {
  if (!TARGETS.includes(target)) throw new Error(`no such store: ${target}`);
  const manifest = structuredClone(base);
  if (target === 'chrome' || target === 'edge') return manifest;

  // Not Chromium: its version number means nothing there.
  delete manifest.minimum_chrome_version;

  if (target === 'firefox') {
    // Firefox runs a Manifest V3 background as an event page, not a service worker: the same file, named differently.
    manifest.background = { scripts: [base.background.service_worker], type: 'module' };
    manifest.browser_specific_settings = {
      gecko: { id: FIREFOX.id, strict_min_version: FIREFOX.min, data_collection_permissions: { required: [...FIREFOX.data] } },
    };
    return manifest;
  }

  // Safari has no `idle` API (the wallet says so in Settings there, lib/service.js `screenLock`), and asking for a
  // permission it does not know only earns a warning.
  manifest.permissions = base.permissions.filter((p) => p !== 'idle');
  manifest.browser_specific_settings = { safari: { strict_min_version: SAFARI_MIN } };
  return manifest;
}

/**
 * Refuses a tree that would send real money. There is one switch, `mainnetSending`, an option of createService
 * (lib/service.js) that is off unless the one caller, background.js, hands it in. So: the default must be off, the
 * background must not name it, and no other file that ships may make a service of its own.
 */
export function assertMainnetSendingOff(files, dir = EXTENSION_DIR) {
  const text = (file) => read(file, dir).toString('utf8');
  if (!/^\s*mainnetSending = false,$/m.test(text('lib/service.js'))) throw new Error('lib/service.js: mainnetSending is not off by default: not packaged');
  if (/mainnetSending/.test(text('background.js'))) throw new Error('background.js names mainnetSending: a package is made only with it left at its default, off');
  for (const file of files.filter((f) => f.endsWith('.js') && f !== 'background.js')) {
    if (/\bcreateService\s*\(/.test(text(file)) && file !== 'lib/service.js') throw new Error(`${file} makes a wallet service of its own: not packaged`);
  }
}

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
// 1 January 2026, 00:00, in the zip format's own date and time: the same in every package, whenever it is made.
const ZIP_TIME = 0;
const ZIP_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;

/** A zip of `entries` ([{ name, data: Buffer }]), the same bytes for the same entries. Plain deflate, no extra fields. */
export function zip(entries) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of sorted) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    // version needed 2.0, flags: bit 11 (names are UTF-8)
    const shared = Buffer.concat([u16(20), u16(0x0800), u16(stored ? 0 : 8), u16(ZIP_TIME), u16(ZIP_DATE), u32(crc32(data)), u32(body.length), u32(data.length), u16(nameBytes.length), u16(0)]);
    const local = Buffer.concat([u32(0x04034b50), shared, nameBytes, body]);
    // made by: 3 (unix) so the mode below is read; -rw-r--r--
    central.push(Buffer.concat([u32(0x02014b50), u16((3 << 8) | 20), shared, u16(0), u16(0), u16(0), u32((0o100644 << 16) >>> 0), u32(offset), nameBytes]));
    parts.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(sorted.length), u16(sorted.length), u32(directory.length), u32(offset), u16(0)]);
  return Buffer.concat([...parts, directory, end]);
}

/** The names in a zip made by `zip` (or any plain one), from its central directory. For the tests. */
export function zipNames(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buffer.readUInt16LE(end + 10);
  let at = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let i = 0; i < count; i += 1) {
    const nameLength = buffer.readUInt16LE(at + 28);
    const skip = buffer.readUInt16LE(at + 30) + buffer.readUInt16LE(at + 32);
    names.push(buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8'));
    at += 46 + nameLength + skip;
  }
  return names;
}

/** What one store's package holds: [{ name, data }], manifest.json first among equals. */
export function packageEntries(target, dir = EXTENSION_DIR) {
  const base = JSON.parse(read('manifest.json', dir).toString('utf8'));
  const files = shippedFiles(dir);
  assertMainnetSendingOff(files, dir);
  const entries = files.map((name) => ({ name, data: read(name, dir) }));
  entries.push({ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifestFor(target, base), null, 2)}\n`, 'utf8') });
  // The licence of the code, beside the code (Apache-2.0 asks for it).
  for (const name of ['LICENSE', 'NOTICE']) if (existsSync(path.join(ROOT, name))) entries.push({ name, data: readFileSync(path.join(ROOT, name)) });
  return entries;
}

const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** Write every package into `out`; returns [{ target, path, bytes, sha256, files }]. */
export function buildPackages({ out = DEFAULT_OUT, dir = EXTENSION_DIR } = {}) {
  const version = JSON.parse(read('manifest.json', dir).toString('utf8')).version;
  mkdirSync(out, { recursive: true });
  const results = [];
  for (const target of TARGETS) {
    const entries = packageEntries(target, dir);
    const name = `cardafin-web-wallet-${version}-${target}`;
    if (target === 'safari') {
      // A folder, because that is what the converter reads. Made new each time: this folder is this script's own.
      const folder = path.join(out, name);
      rmSync(folder, { recursive: true, force: true });
      for (const entry of entries) {
        const file = path.join(folder, entry.name);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, entry.data);
      }
      // The folder's hash: of the zip the same entries would make.
      const packed = zip(entries);
      results.push({ target, path: folder, bytes: entries.reduce((n, e) => n + e.data.length, 0), sha256: sha256(packed), files: entries.length });
      continue;
    }
    const packed = zip(entries);
    const file = path.join(out, `${name}.zip`);
    writeFileSync(file, packed);
    results.push({ target, path: file, bytes: packed.length, sha256: sha256(packed), files: entries.length });
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--out');
  const out = at >= 0 && process.argv[at + 1] ? path.resolve(process.argv[at + 1]) : DEFAULT_OUT;
  const results = buildPackages({ out });
  for (const r of results) {
    process.stdout.write(`${r.target.padEnd(8)} ${path.relative(process.cwd(), r.path)}${r.target === 'safari' ? '/' : ''}\n         ${r.files} files, ${r.bytes.toLocaleString('en-US')} bytes${r.target === 'safari' ? ' (unpacked)' : ''}, sha256 ${r.sha256}${r.target === 'safari' ? ' (of the same files zipped)' : ''}\n`);
  }
  process.stdout.write('\nMainnet sending is off in every package. Nothing was uploaded: docs/PUBLISHING.md says what to do with these.\n');
}
