// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A fresh dev console of its own for one journey: a child process on a free
// port, over an in-memory database and the seeded test network, stopped when
// the journey ends. A journey that is given a server (--base, or its own
// environment variable) uses that one instead and starts nothing.
//
// A child process, not the handler in this process: the journeys run
// scripts/link-test-wallets.mjs synchronously, and a server in the same
// process could not answer it.

import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** A port nothing is listening on. */
export const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/**
 * @param {string | undefined | null} given a server that is already running, if any
 * @returns {Promise<{ base: string, stop: () => Promise<void> }>}
 */
export async function devServer(given) {
  if (given) return { base: String(given).replace(/\/$/, ''), stop: async () => {} };
  const port = await freePort();
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'src/http/dev-server.ts'], {
    cwd: ROOT,
    env: { ...process.env, CARDAFIN_HTTP_PORT: String(port), CARDAFIN_DEV_DB: ':memory:', CARDAFIN_NETWORK: 'Preview' },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null) return resolve();
    child.once('exit', () => resolve());
    child.kill();
  });
  // If the journey dies, the server must not outlive it.
  process.once('exit', () => { child.kill(); });
  for (let i = 0; i < 120; i += 1) {
    if (child.exitCode !== null) throw new Error(`the dev server stopped as it started:\n${stderr}`);
    const res = await fetch(`${base}/dev/config`).catch(() => undefined);
    if (res?.ok) return { base, stop };
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  await stop();
  throw new Error(`the dev server did not answer on ${base}:\n${stderr}`);
}

/** Put test wallets on a profile, the way a person would link them (scripts/link-test-wallets.mjs). */
export function linkTestWallets(base, email, wallets) {
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/link-test-wallets.mjs'), '--email', email, '--wallets', wallets, '--base', base], { stdio: 'ignore' });
}
