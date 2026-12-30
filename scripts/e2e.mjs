#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every browser journey, one at a time, each over its own in-memory dev
// console, with a table at the end.
//   npm run e2e                     all of them
//   npm run e2e -- journey shop     only the ones whose path has one of these words
//   E2E_LOGS=<folder>               keep each journey's output there
// Needs Playwright (npm i --no-save playwright && npx playwright install chromium).

import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The journeys, quickest first. */
export const JOURNEYS = [
  'e2e/front-signup.e2e.mjs',
  'e2e/send-receive.e2e.mjs',
  'e2e/paid-by-username.e2e.mjs',
  'e2e/tokens-page.e2e.mjs',
  'e2e/contracts.e2e.mjs',
  'e2e/explorer.e2e.mjs',
  'e2e/pages.e2e.mjs',
  'e2e/login.e2e.mjs',
  // e2e/install.e2e.mjs is not in the list: it installs the older wallet copy (test-wallet/) into a
  // browser profile, which current Chromium no longer allows from outside. Run it by name to try it.
  'e2e/web-wallet.e2e.mjs',
  'e2e/wallets/journeys.e2e.mjs',
  'extension/e2e/wallet.e2e.mjs',
  'extension/e2e/features.e2e.mjs',
  'extension/e2e/inbox.e2e.mjs',
  'e2e/share-keys.e2e.mjs',
  'examples/shop/e2e.mjs',
  'e2e/journey.e2e.mjs',
];

const words = process.argv.slice(2);
const chosen = words.length ? JOURNEYS.filter((file) => words.some((w) => file.includes(w))) : JOURNEYS;
const logs = process.env.E2E_LOGS;
if (logs) mkdirSync(logs, { recursive: true });

function run(file) {
  return new Promise((resolve) => {
    const started = Date.now();
    // --test: a journey written as tests reports each one; a plain script is run as one test.
    const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', '--test', '--test-concurrency=1', file], {
      cwd: ROOT,
      env: process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { output += chunk; });
    child.on('exit', (code) => {
      if (logs) writeFileSync(path.join(logs, `${file.replace(/[/\\]/g, '_')}.log`), output);
      resolve({ file, ok: code === 0, seconds: Math.round((Date.now() - started) / 1000), output });
    });
  });
}

const results = [];
for (const file of chosen) {
  process.stdout.write(`${file} … `);
  const result = await run(file);
  results.push(result);
  process.stdout.write(`${result.ok ? 'pass' : 'FAIL'} (${result.seconds}s)\n`);
  if (!result.ok) process.stdout.write(`${result.output.split('\n').slice(-60).join('\n')}\n`);
}

const failed = results.filter((r) => !r.ok);
process.stdout.write(`\n${results.length - failed.length} of ${results.length} journeys pass${failed.length ? `; failed: ${failed.map((r) => r.file).join(', ')}` : ''}\n`);
process.exit(failed.length ? 1 : 0);
