#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet's "share account keys" box, left as it comes and ticked, with
// the real Cardafin Web Wallet (extension/) in a real browser:
//
//   * Ann leaves the box unticked. Signing up must go straight on (no second
//     wallet window, nothing to wait for): cardafin knows her one account by
//     its stake address, as it does with Lace. Receive has an address, and
//     her wallet page offers "Share your other accounts".
//   * She presses that: only now does the wallet ask, in a window of its own.
//     After her yes cardafin has the account key.
//   * Ben ticks the box while connecting: cardafin has his account key from
//     the start and offers nothing.
//
//   node --experimental-strip-types e2e/share-keys.e2e.mjs [--base http://localhost:8796] [--shots <folder>]
//
// Without --base it starts a dev console of its own.
// Needs Playwright (not a dependency of this repo): npm i --no-save playwright

import assert from 'node:assert/strict';
import process from 'node:process';

import { startPerson } from './people.mjs';
import { devServer } from './server.mjs';

const arg = (name, fallback) => { const i = process.argv.indexOf(`--${name}`); return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback; };
const server = await devServer(arg('base', ''));
const base = server.base;
const shots = arg('shots', '');
const stamp = Date.now().toString(36).slice(-5);
const say = (...a) => console.log(...a);
const walletWindows = (person) => person.context.pages().filter((p) => p.url().includes('/ui/approve.html'));
const accountsOf = async (person) => (await person.get('/v1/accounts/wallets')).wallets.flatMap((w) => w.stakeAccounts.map((a) => ({ ...a, walletId: w.id })));

let failed = false;
const people = [];
try {
  // ---- unticked ----------------------------------------------------------------------------
  const ann = await startPerson(base, { name: 'ann', ...(shots ? { shots } : {}) });
  people.push(ann);
  await ann.createWallet('Ann main');
  const started = Date.now();
  // Every box unticked: no account's keys, and not the receiving account for private payments either.
  await ann.signUp(`ann-${stamp}@example.com`, `ann_${stamp}`, { shareKeys: false, privatePayments: false });
  say(`ok  Ann left "share account keys" unticked and signed up in ${Math.round((Date.now() - started) / 1000)} s: the page did not wait`);
  assert.equal(walletWindows(ann).length, 0, 'no wallet window is left open, asking for keys');
  const [mine, ...rest] = await accountsOf(ann);
  assert.equal(rest.length, 0, 'one account on the profile');
  assert.equal(mine.hasAccountKey, false, 'cardafin has no account key of it');
  assert.ok(mine.yours ?? mine.linked, 'and it is hers: its wallet signed');
  say('ok  her profile has the one account, known by its stake address, and it is hers');

  await ann.page.goto(`${base}/receive`);
  await ann.page.locator('#address').waitFor();
  assert.match(await ann.page.locator('#address').innerText(), /^addr_test1/, 'Receive shows an address of her wallet');
  assert.equal(walletWindows(ann).length, 0, 'Receive opened no wallet window');
  say('ok  Receive shows an address, and asked the wallet nothing');

  await ann.page.goto(`${base}/wallet?id=${encodeURIComponent(mine.walletId)}`);
  await ann.page.locator('#no-account-key').waitFor();
  await ann.page.locator('#share-accounts').waitFor();
  await ann.shot('unticked-wallet-page', ann.page, { fullPage: true });
  say('ok  her wallet page says it knows one account and offers "Share your other accounts"');

  const asked = await ann.approval(() => ann.page.locator('#share-accounts').click());
  await ann.shot('unticked-wallet-asks', asked);
  await ann.press(asked, 'Approve');
  await ann.page.locator('#no-account-key').waitFor({ state: 'detached' });
  assert.ok((await accountsOf(ann)).find((a) => a.rewardAddress === mine.rewardAddress).hasAccountKey, 'cardafin now has the account key');
  await ann.shot('unticked-after-sharing', ann.page, { fullPage: true });
  say('ok  she pressed it, said yes in the wallet, and cardafin has the account key');
  if (ann.problems.length) { failed = true; say(`PROBLEMS (ann):\n  ${ann.problems.join('\n  ')}`); }

  // ---- ticked -------------------------------------------------------------------------------
  const ben = await startPerson(base, { name: 'ben', ...(shots ? { shots } : {}) });
  people.push(ben);
  await ben.createWallet('Ben main');
  await ben.signUp(`ben-${stamp}@example.com`, `ben_${stamp}`, { shareKeys: true });
  const his = await accountsOf(ben);
  assert.ok(his.every((a) => a.hasAccountKey), 'every account of his came with its key');
  await ben.page.goto(`${base}/wallet?id=${encodeURIComponent(his[0].walletId)}`);
  await ben.page.locator('.wp-amount').first().waitFor();
  assert.equal(await ben.page.locator('#no-account-key').count(), 0, 'nothing is offered: it is all shared');
  await ben.shot('ticked-wallet-page', ben.page, { fullPage: true });
  say(`ok  Ben ticked the box: cardafin has the key of ${his.length === 1 ? 'his account' : `his ${his.length} accounts`} from the start`);
  if (ben.problems.length) { failed = true; say(`PROBLEMS (ben):\n  ${ben.problems.join('\n  ')}`); }
} catch (error) {
  failed = true;
  console.error(error);
  for (const p of people) await p.shot('failed').catch(() => {});
} finally {
  for (const p of people) await p.close();
  await server.stop?.();
}
say(failed ? 'FAILED' : 'share-keys: all ok');
process.exit(failed ? 1 : 0);
