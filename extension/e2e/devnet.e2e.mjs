// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet does by itself, on a real ledger: the extension in Chromium
// set to "Local", reading and sending through the devnet of scripts/devnet.mjs
// (`npm run devnet -- up`; a real cardano-node, made-up money). No cardafin
// server is involved. Everything is clicked in the wallet's own screens:
//
//   a new address each time; Send (one person, several, ADA and a token
//   together, everything); a frozen coin is not spent; tidy up; staking
//   (choose a pool, move, set the vote to abstain, no confidence and a
//   representative, collect rewards, stop); a payment built by a watch-only
//   wallet, signed by a second install that reaches no network, sent by the
//   first; the history and its CSV; a backup brought into a new install,
//   which then shows the same balance.
//
// After each transaction the node itself is asked (the devnet's own
// cardano-cli): it is in the ledger, in a block, and the fee the block
// carries is the fee the review showed.
//
//   node --test --test-concurrency=1 extension/e2e/devnet.e2e.mjs
//
//   WALLET_DEVNET_WAIT_REWARDS  seconds to wait for Dave's rewards (default 0: collecting is skipped, and said so,
//                               when none are there yet). Rewards reach a stake address at the fourth epoch boundary
//                               after it chose the devnet's own pool (40 minutes): the first run makes that choice
//                               for the test wallet Dave if nothing has, a later run on the same devnet collects.
//   WALLET_E2E_SHOTS            where pictures go (default: none are taken)
//
// Not part of the offline suite: it needs the devnet. Needs Playwright.
// Only test wallets and made-up money: nothing here touches a public network.

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { ADMIN_URL, NATIVE_CARDANO_CLI, NATIVE_SOCKET, NETWORK_MAGIC, STORE_URL, nodeQuery } from '../../scripts/devnet.mjs';
import { EXTENSION, ROOT, confirmSend, fillSend, firstRun, launch, newWallet, openPlace, showDetails, uiCall, walletState } from './driver.mjs';

const SHOTS = process.env.WALLET_E2E_SHOTS ?? null;
const WAIT_REWARDS = Number(process.env.WALLET_DEVNET_WAIT_REWARDS ?? 0);
const PASSWORD = 'correct horse battery staple';
const BACKUP_PASSWORD = 'a password for the backup file';
const TOKEN_NAME_HEX = Buffer.from('DevnetProof').toString('hex');
const scratch = mkdtempSync(path.join(tmpdir(), 'cardafin-wallet-devnet-'));
const COPY = path.join(scratch, 'second-install');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let wallet;
let popup;
let shot = 0;
const made = { txs: [] };

const picture = async (page, name) => {
  if (!SHOTS) return;
  shot += 1;
  await page.screenshot({ path: path.join(SHOTS, `d${String(shot).padStart(2, '0')}-${name}.png`) });
};
const ui = (method, params) => uiCall(popup, method, params);
const screen = (name, page = popup) => page.locator(`main[data-screen="${name}"]`);
const reload = async (page = popup) => { await page.reload(); await page.locator('main.main').waitFor(); };
const useWallet = async (id) => {
  await popup.selectOption('#wallet-pick', id);
  await popup.waitForFunction((w) => chrome.runtime.sendMessage({ type: 'ui', method: 'state' }).then((a) => a.value.activeWalletId === w), id);
  await popup.click('#tab-home');
  await popup.locator('#balance .bal').first().waitFor();
};
const walletNamed = async (name) => (await walletState(popup)).wallets.find((w) => w.name === name);
const idOf = async (name) => (await walletNamed(name)).id;
async function saved(page, click) {
  const [download] = await Promise.all([page.waitForEvent('download'), click()]);
  const file = path.join(scratch, download.suggestedFilename());
  await download.saveAs(file);
  return { name: download.suggestedFilename(), file, text: readFileSync(file, 'utf8') };
}
async function until(what, check, seconds = 90) {
  for (let i = 0; i < seconds * 2; i += 1) {
    const got = await check();
    if (got) return got;
    await sleep(500);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}

// --- the node, asked directly ---------------------------------------------------------------------

const lovelaceOf = (text) => { const [whole, frac = ''] = String(text).replace(/[₳,\s]/g, '').split('.'); return BigInt(whole) * 1_000_000n + BigInt(frac.padEnd(6, '0').slice(0, 6)); };
/** What the node's ledger holds at these addresses: { lovelace, <unit>: … }. */
function nodeHoldings(addresses) {
  const total = { lovelace: 0n };
  for (let i = 0; i < addresses.length; i += 40) {
    for (const u of Object.values(nodeQuery(['query', 'utxo', ...addresses.slice(i, i + 40).flatMap((a) => ['--address', a])]))) {
      for (const [policy, v] of Object.entries(u.value)) {
        if (policy === 'lovelace') total.lovelace += BigInt(v);
        else for (const [name, q] of Object.entries(v)) total[policy + name] = (total[policy + name] ?? 0n) + BigInt(q);
      }
    }
  }
  return total;
}
const nodeHasCoin = (ref) => Object.keys(nodeQuery(['query', 'utxo', '--tx-in', ref])).length > 0;
/** The node's own word on a stake address. */
function nodeStake(stakeAddress) {
  const rows = nodeQuery(['query', 'stake-address-info', '--address', stakeAddress]);
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return { registered: false, poolId: null, rewards: 0n, vote: null };
  const pool = row.stakeDelegation ?? row.delegation;
  const vote = row.voteDelegation ?? null;
  return { registered: true, poolId: (typeof pool === 'object' ? pool?.stakePoolBech32 : pool) ?? null, rewards: BigInt(row.rewardAccountBalance ?? 0), vote: typeof vote === 'string' ? vote : vote ? JSON.stringify(vote) : null };
}
async function faucet(address, ada) {
  const res = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ address, adaAmount: ada }) });
  assert.ok(res.ok, `the faucet: ${res.status}`);
}
/** The transaction as the node's indexer has it, once it is in a block: { block, fee }. */
const onChain = (hash) => until(`${hash} in a block`, async () => {
  const t = await fetch(`${STORE_URL}/txs/${hash}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return t && Number.isInteger(t.block_height) ? { block: t.block_height, fee: BigInt(t.fees) } : null;
});

/**
 * On the review screen (with "Show details" on): read the fee and the transaction it shows, say yes, and hold the
 * node to it: the transaction that was sent is the one that was shown, it is in the node's ledger and in a block,
 * and the block's fee is the fee the review showed.
 */
async function sendAndProve(what, { button } = {}) {
  await popup.locator('main[data-screen="confirm"], #error').first().waitFor();
  if (!(await screen('confirm').count())) throw new Error(`${what}: the wallet would not build it: ${await popup.locator('#error').textContent()}`);
  if (button) assert.equal(await popup.locator('#confirm').textContent(), button);
  const text = await popup.locator('main.main').innerText();
  const shown = text.match(/Network fee\s+(₳[\d,]+\.\d{2,6})/)?.[1];
  assert.ok(shown, `${what}: the review shows the fee: ${text}`);
  const built = await popup.locator('#draft-detail .addr').getAttribute('title');
  assert.match(built, /^[0-9a-f]{64}$/);
  await picture(popup, what.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  const txHash = await confirmSend(popup);
  assert.equal(txHash, built, `${what}: what was sent is what was shown`);
  const chain = await onChain(txHash);
  // The transaction's first output is in the node's own ledger (asked at once: nothing has spent it yet).
  await until(`${what}: ${txHash} in the node's ledger`, () => nodeHasCoin(`${txHash}#0`), 30);
  assert.equal(chain.fee, lovelaceOf(shown), `${what}: the fee in the block is the fee the review showed`);
  const proof = { what, txHash, block: chain.block, fee: String(chain.fee) };
  made.txs.push(proof);
  process.stdout.write(`# ${JSON.stringify(proof)}\n`);
  await sleep(1500);
  return { ...proof, text };
}
/** The addresses the wallet lists for an account (the ones handed out, and the ones the network has seen). */
const listedAddresses = async (walletId) => (await ui('addresses', { walletId, account: 0 })).value.addresses.map((a) => a.address);
/** The ones the wallet itself handed out (to be paid at, or for change): what only this wallet, or its backup, remembers. */
const handedOutAddresses = async (walletId) => (await ui('addresses', { walletId, account: 0 })).value.addresses.filter((a) => a.issuedAt !== null).map((a) => a.address).sort();
/**
 * Every address of a wallet's first account that this run has seen: the ones the wallet lists, and the ones the
 * node's indexer says hold a coin of its stake key now (change lies at addresses the wallet lists a moment later).
 * Kept for the whole run, so that an address that was emptied is still asked about.
 */
const seenAddresses = new Map();
async function accountAddresses(walletId) {
  const seen = seenAddresses.get(walletId) ?? new Set();
  seenAddresses.set(walletId, seen);
  const listed = (await ui('addresses', { walletId, account: 0 })).value;
  for (const a of listed.addresses) seen.add(a.address);
  const rows = await fetch(`${STORE_URL}/addresses/${listed.stakeAddress}/utxos?count=100&page=1`).then((r) => (r.ok ? r.json() : [])).catch(() => []);
  for (const r of rows) seen.add(r.address);
  return [...seen];
}
/** What the node holds for a wallet's first account, once `check` says yes (the indexer lists change a moment after the block). */
async function nodeHolds(what, walletId, check) {
  let held;
  return until(what, async () => { held = nodeHoldings(await accountAddresses(walletId)); return check(held) ? held : null; }, 30)
    .catch(() => { throw new Error(`${what}: the node holds ${JSON.stringify(held, (_k, v) => (typeof v === 'bigint' ? String(v) : v))}`); });
}
const coinsNow = async () => { await reload(); return (await ui('coins')).value.coins; };
/** Wait until the wallet's own list of coins says `check` (it reads the node's indexer). */
const coinsUntil = (what, check) => until(what, async () => { const coins = (await ui('coins')).value?.coins; return coins && check(coins) ? coins : null; }, 60);
const balanceText = async (walletId) => Object.fromEntries((await ui('assets', { walletId })).value.assets.map((a) => [a.name, a.text]));

// --- a representative, registered with the devnet's own cardano-cli --------------------------------

/** Register a DRep on the devnet (a key made here, funded by the faucet). -> its id ("drep1…", CIP-105) and key hash. */
async function registerDRep() {
  const dir = mkdtempSync(path.join(scratch, 'drep-'));
  const f = (name) => path.join(dir, name);
  const cli = (args, opts = {}) => execFileSync(NATIVE_CARDANO_CLI, args, { encoding: 'utf8', ...opts });
  const net = ['--testnet-magic', String(NETWORK_MAGIC), '--socket-path', NATIVE_SOCKET];
  cli(['address', 'key-gen', '--verification-key-file', f('pay.vkey'), '--signing-key-file', f('pay.skey')]);
  const address = cli(['address', 'build', '--payment-verification-key-file', f('pay.vkey'), '--testnet-magic', String(NETWORK_MAGIC)]).trim();
  await faucet(address, 600);
  const txIn = await until('the faucet\'s coin for the DRep', () => Object.keys(nodeQuery(['query', 'utxo', '--address', address]))[0] ?? null, 60);
  cli(['conway', 'governance', 'drep', 'key-gen', '--verification-key-file', f('drep.vkey'), '--signing-key-file', f('drep.skey')]);
  const id = cli(['conway', 'governance', 'drep', 'id', '--drep-verification-key-file', f('drep.vkey')]).trim();
  const deposit = nodeQuery(['conway', 'query', 'protocol-parameters']).dRepDeposit;
  cli(['conway', 'governance', 'drep', 'registration-certificate', '--drep-verification-key-file', f('drep.vkey'), '--key-reg-deposit-amt', String(deposit), '--out-file', f('drep.cert')]);
  cli(['conway', 'transaction', 'build', ...net, '--tx-in', txIn, '--change-address', address, '--certificate-file', f('drep.cert'), '--witness-override', '2', '--out-file', f('tx.raw')]);
  cli(['conway', 'transaction', 'sign', '--tx-body-file', f('tx.raw'), '--signing-key-file', f('pay.skey'), '--signing-key-file', f('drep.skey'), '--testnet-magic', String(NETWORK_MAGIC), '--out-file', f('tx.signed')]);
  cli(['conway', 'transaction', 'submit', ...net, '--tx-file', f('tx.signed')]);
  const state = await until('the DRep in the node\'s ledger', () => { const s = nodeQuery(['conway', 'query', 'drep-state', '--drep-verification-key-file', f('drep.vkey')]); return s.length ? s[0] : null; }, 60);
  return { id, keyHash: state[0].keyHash };
}

// --- the devnet, two installs of the wallet --------------------------------------------------------

/** Set a wallet page's install to Local, as a person does in Settings. */
async function toLocal(page) {
  await page.click('#tab-settings');
  await page.check('input[name="network"][value="local"]');
  await page.locator('#local').waitFor();
  assert.equal(await page.locator('#local').inputValue(), STORE_URL);
  await page.locator('#source', { hasText: new URL(STORE_URL).host }).waitFor();
}

before(async () => {
  const tip = await fetch(`${STORE_URL}/blocks/latest`).then((r) => r.json()).catch(() => null);
  if (!tip?.height) throw new Error('the devnet is not running: npm run devnet -- up');
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  cpSync(EXTENSION, COPY, { recursive: true, filter: (src) => !/\/(e2e|test)(\/|$)/.test(src.slice(EXTENSION.length)) });
  wallet = await launch({ scale: 1, extensions: [EXTENSION, COPY] });
  popup = await wallet.installs[0].popup();
  popup.on('pageerror', (e) => process.stderr.write(`popup error: ${e.message}\n`));
  // A wallet made here, with a phrase nobody has seen: nothing on this chain knows it.
  await firstRun(popup, { password: PASSWORD, name: 'Everyday' });
  await toLocal(popup);
  assert.equal((await ui('setSettings', { autoLockMinutes: 0, lockOnSystemLock: false })).ok, true);
  await popup.click('#add-wallet');
  await newWallet(popup, { name: 'Second' });
  assert.equal((await ui('addTestWallets')).ok, true);
  await reload();
  await showDetails(popup, true);
  made.everyday = await idOf('Everyday');
  made.second = await idOf('Second');
  made.secondAddress = (await walletNamed('Second')).accounts[0].paymentAddress;
  made.stake = (await walletNamed('Everyday')).accounts[0].stakeAddress;
  await useWallet(made.everyday);
});

after(async () => {
  await wallet?.close();
  rmSync(scratch, { recursive: true, force: true });
  process.stdout.write(`# transactions: ${JSON.stringify(made.txs)}\n`);
});

test('receive: a new address each time, and one that was paid is not offered again; the balance is the node\'s', async () => {
  assert.equal(await popup.locator('#source').textContent(), new URL(STORE_URL).host, 'the bar at the bottom names the node the wallet reads');
  await popup.click('#go-receive');
  await popup.locator('#address-full').waitFor();
  const given = [await popup.locator('#address-full').textContent()];
  for (let i = 0; i < 2; i += 1) {
    const was = given.at(-1);
    await popup.click('#new-address');
    await popup.waitForFunction((a) => { const el = document.querySelector('#address-full'); return el && el.textContent !== a; }, was);
    given.push(await popup.locator('#address-full').textContent());
  }
  assert.equal(new Set(given).size, 3, `three addresses, all different: ${given}`);
  for (const a of given) assert.match(a, /^addr_test1q[0-9a-z]+$/);
  await picture(popup, 'receive');
  // Test ada from the devnet's faucet: one large coin, a middling one, and three small ones for tidy-up.
  for (const [address, ada] of [[given[0], 600], [given[1], 150], [given[2], 2], [given[2], 2], [given[2], 3]]) {
    await faucet(address, ada);
    await sleep(1500);
  }
  await until('the faucet\'s coins in the node\'s ledger', () => nodeHoldings(given).lovelace === 757_000_000n, 120);
  const coins = await coinsUntil('the five coins in the wallet', (list) => list.length === 5);
  assert.equal(coins.reduce((n, c) => n + BigInt(c.lovelace), 0n), 757_000_000n);
  await reload();
  await popup.locator('#balance .bal').first().waitFor();
  assert.equal(await popup.locator('#balance .bal .amt .mono').first().textContent(), '757.00');
  // The next address offered is none of the ones that were paid.
  await popup.click('#go-receive');
  await popup.locator('#address-full').waitFor();
  const next = await popup.locator('#address-full').textContent();
  assert.ok(!given.includes(next), `a paid address is not offered again: ${next}`);
  made.given = given;
});

test('send to one person: accepted by the node, in a block, at the fee the review showed', async () => {
  await useWallet(made.everyday);
  await fillSend(popup, [{ address: made.secondAddress, amounts: [{ amount: '25' }] }]);
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#title').textContent(), 'Pay ₳25.00');
  assert.equal(await popup.locator('#money .pay-row > :first-child').textContent(), 'You pay');
  assert.match(await popup.locator('#details').innerText(), /To someone else\s+addr_test1\S+…\S+\s+₳25\.00[\s\S]*Back to you/);
  const sent = await sendAndProve('send to one person', { button: 'Send' });
  assert.equal(nodeHoldings([made.secondAddress]).lovelace, 25_000_000n, 'the node holds 25 ada at the address that was paid');
  made.firstTx = sent.txHash;
  await until('25 ada in the second wallet, as the wallet reads it', async () => (await balanceText(made.second)).ADA === '25', 60);
});

test('send ADA and a token together, to several people: one transaction, and the node holds each part where it was sent', async () => {
  // The token: 400 DevnetProof lie with the test wallet Grace on a devnet scripts/devnet-proof.mjs has run on; it makes them if not.
  const grace = (await walletState(popup)).wallets.find((w) => w.id === 'grace');
  const graceAddress = grace.accounts[0].paymentAddress;
  // (Wherever in her account they lie: the wallet's own list says. Two mints under two policies share the name, and
  // the list tells them apart by policy; the one with the most is used, by its unit.)
  const graceToken = async () => ((await ui('assets', { walletId: 'grace' })).value?.assets ?? []).filter((a) => a.unit.endsWith(TOKEN_NAME_HEX) && BigInt(a.quantity) >= 100n).sort((a, b) => (BigInt(a.quantity) < BigInt(b.quantity) ? 1 : -1))[0];
  await faucet(graceAddress, 50);
  await useWallet('grace');
  if (!(await graceToken())) {
    execFileSync(process.execPath, ['--experimental-strip-types', '--disable-warning=ExperimentalWarning', 'scripts/devnet-proof.mjs', 'mint'], { cwd: ROOT, stdio: 'ignore' });
  }
  const token = await until('the token in Grace\'s wallet', async () => { await reload(); return graceToken(); }, 90);
  const unit = token.unit;
  const name = token.name;
  await until('Grace\'s ada in her wallet', async () => { await reload(); return lovelaceOf((await balanceText('grace')).ADA) >= 50_000_000n; }, 60);
  const everydayAddress = made.given[0];
  const everydayHad = await nodeHolds('what Everyday holds before', made.everyday, (h) => h.lovelace === 757_000_000n - 25_000_000n - BigInt(made.txs[0].fee));

  // Grace pays Everyday ADA and the token in one output, and Second ADA, in one transaction.
  await fillSend(popup, [
    { address: everydayAddress, amounts: [{ amount: '10' }, { amount: '100', unit }] },
    { address: made.secondAddress, amounts: [{ amount: '3.5' }] },
  ]);
  await screen('confirm').waitFor();
  const details = await popup.locator('#details').innerText();
  assert.match(details, new RegExp(`₳10\\.00\\s+100 ${name}`));
  assert.match(details, /₳3\.50/);
  assert.match(await popup.locator('#money .pay-row > :last-child').innerText(), new RegExp(`^₳13\\.\\d{2,6}\\s+100 ${name}`));
  await sendAndProve('ADA and a token to two people');
  await nodeHolds('the 100 tokens and 10 ada more with Everyday', made.everyday, (h) => h[unit] === 100n && h.lovelace - everydayHad.lovelace === 10_000_000n);
  assert.equal(nodeHoldings([made.secondAddress]).lovelace, 28_500_000n);

  // Everyday sends 40 of the token on with ADA, and ADA to Grace.
  await useWallet(made.everyday);
  await until('the token in Everyday\'s wallet', async () => { await reload(); return (await balanceText(made.everyday))[name] === '100'; }, 60);
  await fillSend(popup, [
    { address: made.secondAddress, amounts: [{ amount: '5' }, { amount: '40', unit }] },
    { address: graceAddress, amounts: [{ amount: '2' }] },
  ]);
  await sendAndProve('Everyday sends ADA and the token on, to two people');
  const secondHas = nodeHoldings([made.secondAddress]);
  assert.equal(secondHas[unit], 40n);
  assert.equal(secondHas.lovelace, 33_500_000n);
  await nodeHolds('the 60 tokens that stayed, back with the change', made.everyday, (h) => h[unit] === 60n);
  made.unit = unit;
  made.tokenName = name;
});

test('send everything, from the second wallet: the node holds nothing of it afterwards', async () => {
  await useWallet(made.second);
  await until('the second wallet\'s coins', async () => { await reload(); const b = await balanceText(made.second); return b.ADA === '33.5' && b[made.tokenName] === '40'; }, 60);
  const before = await nodeHolds('what Everyday holds before', made.everyday, (h) => h[made.unit] === 60n);
  await fillSend(popup, [{ address: made.given[1], amounts: [] }], { sendAll: true });
  await screen('confirm').waitFor();
  assert.match(await popup.locator('#money .pay-row > :last-child').innerText(), new RegExp(`^₳33\\.50\\s+40 ${made.tokenName}`));
  assert.equal(await popup.locator('#details .pairs > *', { hasText: 'Back to you' }).count(), 0, 'nothing comes back');
  const sent = await sendAndProve('send everything');
  await nodeHolds('nothing at the second wallet\'s addresses', made.second, (h) => Object.keys(h).length === 1 && h.lovelace === 0n);
  await nodeHolds('all of it with Everyday, less the fee', made.everyday, (h) => h.lovelace - before.lovelace === 33_500_000n - BigInt(sent.fee) && h[made.unit] === 100n);
  await useWallet(made.everyday);
});

test('a frozen coin is not spent: a payment that needs it is refused, one that does not leaves it in the node\'s ledger', async () => {
  await useWallet(made.everyday);
  const coins = (await coinsNow()).map((c) => ({ ref: c.ref, lovelace: BigInt(c.lovelace) })).sort((a, b) => (a.lovelace < b.lovelace ? 1 : -1));
  const total = coins.reduce((n, c) => n + c.lovelace, 0n);
  const big = coins[0];
  await openPlace(popup, 'coins');
  const row = (ref) => popup.locator(`[data-coin="${ref}"]`);
  await row(big.ref).locator('[data-act="freeze"]').click();
  await row(big.ref).locator('[data-mark="frozen"]').waitFor();
  await picture(popup, 'coins-frozen');
  const over = (total - big.lovelace) / 1_000_000n + 20n;
  assert.ok(over * 1_000_000n < total, 'the account holds enough; only the frozen coin is missing');
  await fillSend(popup, [{ address: made.secondAddress, amounts: [{ amount: String(over) }] }]);
  await popup.locator('#error').waitFor();
  assert.equal(await screen('confirm').count(), 0);
  made.frozenRefusal = await popup.locator('#error').textContent();
  await fillSend(popup, [{ address: made.secondAddress, amounts: [{ amount: '4' }] }]);
  await sendAndProve('a payment while the largest coin is frozen');
  assert.ok(nodeHasCoin(big.ref), 'the frozen coin is still in the node\'s ledger');
  assert.ok((await coinsNow()).some((c) => c.ref === big.ref && c.frozen));
  await openPlace(popup, 'coins');
  await row(big.ref).locator('[data-act="freeze"]').click();
  await popup.waitForFunction((ref) => !document.querySelector(`[data-coin="${ref}"] [data-mark="frozen"]`), big.ref);
});

test('tidy up: the small coins become one, and the node no longer holds them', async () => {
  // Three more small coins at a new address, so that there is dust whatever the payments above spent.
  await useWallet(made.everyday);
  await popup.click('#go-receive');
  await popup.locator('#address-full').waitFor();
  const dustAt = await popup.locator('#address-full').textContent();
  for (const ada of [2, 2, 3]) { await faucet(dustAt, ada); await sleep(1500); }
  await until('the dust in the node\'s ledger', () => nodeHoldings([dustAt]).lovelace === 7_000_000n, 120);
  const small = (c) => BigInt(c.lovelace) <= 5_000_000n && c.tokens.length === 0;
  const coins = await until('the dust in the wallet', async () => { const list = await coinsNow(); return list.filter(small).length >= 3 ? list : null; }, 60);
  const dust = coins.filter(small);
  await openPlace(popup, 'tidy');
  assert.match(await popup.locator('#tidy-warning').innerText(), /show everyone that their addresses belong to one wallet/);
  await popup.fill('#tidy-max', '5');
  await popup.click('#tidy-review');
  await screen('confirm').waitFor();
  assert.match(await popup.locator('main.main').innerText(), /Back to you/);
  const sent = await sendAndProve('tidy up', { button: 'Tidy up' });
  for (const c of dust) assert.equal(nodeHasCoin(c.ref), false, `the node no longer holds ${c.ref}`);
  const after = await coinsUntil('the wallet\'s coins after tidying', (list) => list.every((c) => !dust.some((d) => d.ref === c.ref)) && list.some((c) => c.ref === `${sent.txHash}#0`));
  assert.ok(dust.length >= 3, `${dust.length} small coins became one`);
  const merged = dust.reduce((n, c) => n + BigInt(c.lovelace), 0n) - BigInt(sent.fee);
  assert.ok(after.some((c) => c.ref === `${sent.txHash}#0` && BigInt(c.lovelace) === merged), 'the one coin holds what they held, less the fee');
});

test('staking: choose a pool, move to another, set the vote three ways, stop — each as the node\'s ledger has it', async () => {
  await useWallet(made.everyday);
  const start = nodeStake(made.stake);
  assert.equal(start.registered, false, 'a new wallet: its stake key is not registered');
  await openPlace(popup, 'staking');
  await popup.locator('#staked-with', { hasText: 'Nobody yet' }).waitFor();
  await popup.locator('.pool').first().waitFor();
  const pools = await popup.locator('.pool').evaluateAll((els) => els.map((e) => e.getAttribute('data-pool')));
  assert.ok(pools.length >= 1, 'the devnet\'s pool is listed');
  assert.equal(await popup.locator('#vote-now').textContent(), 'Not set');
  const heldBefore = (await nodeHolds('what Everyday holds before staking', made.everyday, () => true)).lovelace;

  // The first pool: registration (the deposit) and the delegation, in one transaction. The vote is not touched.
  await popup.locator(`.pool[data-pool="${pools[0]}"] [data-act="delegate"]`).click();
  const first = await sendAndProve('choose a pool for the first time', { button: 'Stake' });
  assert.match(first.text, /pool1/);
  let now = await until('the delegation in the node\'s ledger', () => { const n = nodeStake(made.stake); return n.registered && n.poolId === pools[0] ? n : null; }, 30);
  assert.equal(now.vote, null, `the vote is not set: ${now.vote}`);
  await nodeHolds('the deposit and the fee left the account, and nothing else', made.everyday, (h) => heldBefore - h.lovelace === 2_000_000n + BigInt(first.fee));
  await screen('staking').waitFor();
  await until('the wallet says who it stakes with', async () => { await reload(); await openPlace(popup, 'staking'); await popup.locator('#staked-with').waitFor(); return (await ui('stakingInfo')).value.poolId === pools[0]; }, 60);
  await popup.locator('#vote-now', { hasText: 'Not set' }).waitFor();
  await picture(popup, 'staking-delegated');

  // Another pool (`npm run devnet -- pool` registers a second one).
  if (pools.length > 1) {
    await popup.locator(`.pool[data-pool="${pools[1]}"] [data-act="delegate"]`).click();
    await sendAndProve('move to another pool', { button: 'Stake' });
    await until('the new pool in the node\'s ledger', () => nodeStake(made.stake).poolId === pools[1], 30);
    await until('the wallet says the new pool', async () => { await reload(); return (await ui('stakingInfo')).value.poolId === pools[1]; }, 60);
    await openPlace(popup, 'staking');
  } else {
    process.stdout.write('# NOTE this devnet has one stake pool (npm run devnet -- pool adds a second): "move to another pool" was not made\n');
  }

  // The vote: abstain, no confidence, then a representative registered on this devnet.
  const setVote = async (id, what, drepId) => {
    await popup.locator('#vote-form').waitFor();
    await popup.check(`#vote-${id}`);
    if (drepId) await popup.fill('#drep-id', drepId);
    await popup.click('#vote-set');
    const sent = await sendAndProve(what, { button: 'Set my vote' });
    await screen('staking').waitFor();
    return sent;
  };
  await setVote('abstain', 'vote: abstain');
  await until('abstain in the node\'s ledger', () => /abstain/i.test(String(nodeStake(made.stake).vote)), 30);
  await until('the wallet says "Abstain"', async () => { await reload(); return (await ui('stakingInfo')).value.drep === 'abstain'; }, 60);
  await openPlace(popup, 'staking');
  await popup.locator('#vote-now', { hasText: 'Abstain' }).waitFor();
  await setVote('noConfidence', 'vote: no confidence');
  now = await until('no confidence in the node\'s ledger', () => { const n = nodeStake(made.stake); return /noconfidence/i.test(String(n.vote)) ? n : null; }, 30);
  await until('the wallet says "No confidence"', async () => { await reload(); return (await ui('stakingInfo')).value.drep === 'noConfidence'; }, 60);
  await openPlace(popup, 'staking');
  await popup.locator('#vote-now', { hasText: 'No confidence' }).waitFor();

  const drep = await registerDRep();
  await setVote('drep', 'vote: a representative', drep.id);
  now = await until('the representative in the node\'s ledger', () => { const n = nodeStake(made.stake); return String(n.vote).includes(drep.keyHash) ? n : null; }, 30);
  await until('the wallet names the representative', async () => { await reload(); const d = (await ui('stakingInfo')).value.drep; return typeof d === 'string' && d.startsWith('drep1'); }, 60);
  await openPlace(popup, 'staking');
  await popup.locator('#vote-now', { hasText: /^drep1/ }).waitFor();
  await picture(popup, 'staking-vote-drep');
  made.drep = drep;

  // Stop: the deposit comes back.
  await sleep(3000);
  const heldStaked = (await nodeHolds('what Everyday holds while staked', made.everyday, () => true)).lovelace;
  await popup.click('#stop-staking');
  const stopped = await sendAndProve('stop staking', { button: 'Stop staking' });
  await until('the stake key gone from the node\'s ledger', () => !nodeStake(made.stake).registered, 30);
  await nodeHolds('the deposit came back, less the fee', made.everyday, (h) => h.lovelace - heldStaked === 2_000_000n - BigInt(stopped.fee));
  await until('the wallet says nobody', async () => { await reload(); const v = (await ui('stakingInfo')).value; return v.registered === false && v.drep === null; }, 60);
});

test('rewards: collected from the devnet\'s own pool, without touching the vote that was set', async (t) => {
  // The test wallet Dave: scripts/devnet-proof.mjs stakes it with the devnet's own pool (the one that makes blocks).
  await useWallet('dave');
  const dave = (await walletState(popup)).wallets.find((w) => w.id === 'dave');
  const stake = dave.accounts[0].stakeAddress;
  let node = nodeStake(stake);
  if (!node.registered) {
    await faucet(dave.accounts[0].paymentAddress, 50);
    await until('Dave\'s ada', async () => { await reload(); return lovelaceOf((await balanceText('dave')).ADA) >= 50_000_000n; }, 60);
    await openPlace(popup, 'staking');
    await popup.locator('.pool').first().waitFor();
    // The devnet's own pool is the one registered first (at genesis): the last in the list, which is newest first, or the only one.
    const pools = await popup.locator('.pool').evaluateAll((els) => els.map((e) => e.getAttribute('data-pool')));
    const own = (await fetch(`${STORE_URL}/pools/registrations?count=100&page=1`).then((r) => r.json())).sort((a, b) => Number(a.slot) - Number(b.slot))[0]?.pool_id_bech32 ?? pools[0];
    await popup.locator(`.pool[data-pool="${own}"] [data-act="delegate"]`).click();
    await sendAndProve('Dave chooses the devnet\'s own pool', { button: 'Stake' });
    node = nodeStake(stake);
  }
  for (let i = 0; node.rewards === 0n && i < WAIT_REWARDS; i += 5) {
    await sleep(5000);
    node = nodeStake(stake);
  }
  if (node.rewards === 0n) {
    await openPlace(popup, 'staking');
    await popup.locator('#rewards').waitFor();
    assert.equal(await popup.locator('#collect').isDisabled(), true, 'with nothing to collect, Collect is switched off');
    t.skip('no rewards on Dave\'s stake address yet: they arrive at the fourth epoch boundary after the delegation. Run again later (WALLET_DEVNET_WAIT_REWARDS=<seconds> waits).');
    return;
  }
  // A vote that is not "abstain", set first when the node has none: collecting must leave it as it is.
  await until('Dave\'s rewards in the wallet', async () => { await reload(); return BigInt((await ui('stakingInfo')).value.rewards) === node.rewards; }, 60);
  await openPlace(popup, 'staking');
  await popup.locator('#vote-form').waitFor();
  await popup.check('#vote-noConfidence');
  await popup.click('#vote-set');
  await sendAndProve('Dave sets his vote to no confidence', { button: 'Set my vote' });
  await until('Dave\'s vote in the node\'s ledger', () => /noconfidence/i.test(String(nodeStake(stake).vote)), 30);
  await until('Dave\'s vote in the wallet', async () => { await reload(); return (await ui('stakingInfo')).value.drep === 'noConfidence'; }, 60);
  node = nodeStake(stake);
  await sleep(3000);
  const held = (await nodeHolds('what Dave holds before', 'dave', () => true)).lovelace;
  await openPlace(popup, 'staking');
  await popup.locator('#rewards', { hasText: /₳\d/ }).waitFor();
  assert.equal(lovelaceOf(await popup.locator('#rewards').textContent()), node.rewards, 'the wallet shows the rewards the node holds');
  await popup.locator('#collect:enabled').click();
  const collected = await sendAndProve('collect rewards', { button: 'Collect' });
  assert.doesNotMatch(collected.text, /also sets yours to abstain/, 'the vote is set: collecting does not change it');
  // (Rewards of the epoch that turned meanwhile may have arrived: what was there is what was taken.)
  const after = await until('the rewards taken, in the node\'s ledger', () => { const n = nodeStake(stake); return n.rewards < node.rewards || n.rewards === 0n ? n : null; }, 30);
  assert.match(String(after.vote), /noconfidence/i, `the vote is what it was: ${after.vote}`);
  await nodeHolds('the rewards arrived in the account, less the fee', 'dave', (h) => h.lovelace - held === node.rewards - BigInt(collected.fee));
  process.stdout.write(`# collected ${Number(node.rewards) / 1e6} ada of rewards\n`);
});

test('history: every payment made here, each in its block; "Save as CSV" saves them', async () => {
  await useWallet(made.everyday);
  await popup.click('#tab-activity');
  await popup.locator('#history .hist').first().waitFor();
  const mine = made.txs.filter((t) => !/Grace|Dave|send everything|collect rewards/.test(t.what) && t.what !== 'ADA and a token to two people');
  let missing = mine;
  await until('every transaction in the history', async () => {
    const rows = (await ui('history', { walletId: made.everyday, limit: 100 })).value?.rows ?? [];
    missing = mine.filter((t) => !rows.some((r) => r.hash === t.txHash));
    return missing.length === 0;
  }, 60).catch(() => { throw new Error(`the wallet's history does not list: ${missing.map((t) => `${t.what} (${t.txHash})`).join('; ')}`); });
  await reload();
  await popup.click('#tab-activity');
  await popup.locator(`#history .hist[data-tx="${made.firstTx}"]`).waitFor();
  const csv = await saved(popup, () => popup.click('#save-csv'));
  assert.match(csv.name, /^cardafin-Everyday-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(csv.text.split('\n')[0], /^date \(UTC\),kind,ada,/);
  for (const t of mine) assert.ok(csv.text.includes(t.txHash), `the CSV lists "${t.what}" (${t.txHash})`);
  await picture(popup, 'history');
});

test('sign on another computer: built by a watch-only wallet, signed by an install that reaches no network, sent by the first', async () => {
  // The second install: its own password, and the same phrase as "Second" here. Its Local node is an address nothing answers on.
  const words = (await ui('revealWords', { walletId: made.second, password: PASSWORD })).value.words;
  const key = (await ui('accountKey', { walletId: made.second, account: 0 })).value.acctXvk;
  const cold = await wallet.installs[1].popup('?tab=1');
  cold.on('pageerror', (e) => process.stderr.write(`cold error: ${e.message}\n`));
  assert.equal((await uiCall(cold, 'setPassword', { password: `${PASSWORD} cold` })).ok, true);
  assert.equal((await uiCall(cold, 'importWallet', { text: words.join(' '), name: 'Second, with keys', password: `${PASSWORD} cold` })).ok, true);
  assert.equal((await uiCall(cold, 'setNetwork', { network: 'local' })).ok, true);
  assert.equal((await uiCall(cold, 'setSettings', { localNode: 'http://127.0.0.1:9/api/v1' })).ok, true);
  await cold.evaluate(() => localStorage.setItem('details', '1'));

  // Here the keys go: "Second" is removed, and watched by its account key alone.
  await popup.click('#tab-settings');
  await popup.locator('.wrow', { hasText: 'Second' }).locator('[data-act="remove"]').click();
  await popup.fill('#confirm-name', 'Second');
  await popup.click('#remove');
  await popup.locator('#said', { hasText: 'Second was removed' }).waitFor();
  await openPlace(popup, 'watch');
  await popup.fill('#watch-text', key);
  await popup.locator('#watch-found.pos').waitFor();
  await popup.fill('#watch-name', 'Second, watched');
  await popup.click('#watch-add');
  await screen('home').waitFor();
  const watched = await walletNamed('Second, watched');
  assert.equal(watched.watch, true);
  // Something to spend: it was emptied above, and paid 4 ada while the largest coin was frozen.
  let seen;
  await until('the watched wallet\'s 4 ada', async () => { await reload(); seen = await balanceText(watched.id).catch((e) => e.message); return seen?.ADA === '4'; }, 90)
    .catch(() => { throw new Error(`the watched wallet shows ${JSON.stringify(seen)}; the node holds ${nodeHoldings([made.secondAddress]).lovelace} lovelace at its address`); });
  await popup.locator('#watch-only').waitFor();

  await fillSend(popup, [{ address: made.given[0], amounts: [{ amount: '2.5' }] }]);
  await screen('confirm').waitFor();
  assert.equal(await popup.locator('#confirm').count(), 0, 'no Send button: there is no key here');
  const shownFee = (await popup.locator('main.main').innerText()).match(/Network fee\s+(₳[\d,]+\.\d{2,6})/)[1];
  const built = await popup.locator('#draft-detail .addr').getAttribute('title');
  await popup.click('#carry');
  await popup.locator('#carry-qr svg').waitFor();
  const carriedOut = await saved(popup, () => popup.click('#carry-qr-save'));
  assert.ok(carriedOut.text.split('\n').filter(Boolean).every((line) => line.startsWith('cardafin:tx:')));

  await cold.goto(wallet.installs[1].url('popup', '?tab=1&go=offline'));
  await screen('offline', cold).waitFor();
  await cold.locator('#tx-file-input').setInputFiles(carriedOut.file);
  await cold.locator('#offline-sign').waitFor();
  assert.equal(await cold.locator('#title').textContent(), 'Pay ₳2.50');
  assert.match(await cold.locator('main.main').innerText(), /could not look up the coins it spends/);
  await picture(cold, 'sign-for-another-computer');
  await cold.click('#offline-sign');
  await cold.locator('#sig-qr svg').waitFor();
  const carriedBack = await saved(cold, () => cold.click('#sig-qr-save'));
  await cold.close();

  await popup.bringToFront();
  await popup.fill('#sig-text', carriedBack.text);
  await popup.click('#sig-read');
  await popup.locator('#sig-ok').waitFor();
  await popup.click('#submit-draft');
  await popup.locator('#sent').waitFor();
  const txHash = await popup.locator('#txid').getAttribute('title');
  await popup.click('#done');
  assert.equal(txHash, built, 'what was sent is what the watch-only wallet built');
  const chain = await onChain(txHash);
  assert.ok(nodeHasCoin(`${txHash}#0`), 'the node has it');
  assert.equal(chain.fee, lovelaceOf(shownFee), 'the fee in the block is the fee the review showed');
  made.txs.push({ what: 'signed on another computer', txHash, block: chain.block, fee: String(chain.fee) });
  process.stdout.write(`# ${JSON.stringify(made.txs.at(-1))}\n`);
  // The install that signed asked nothing of anywhere but the address nothing answers on.
  const hosts = [...new Set(wallet.requests.worker)].filter((h) => h !== new URL(STORE_URL).host && h !== '127.0.0.1:9' && h !== 'localhost:8787');
  assert.deepEqual(hosts, [], 'no other host was asked anything');
});

test('backup: saved, the browser thrown away, brought into a new install: the same wallet, and the same balance from the node', async () => {
  await useWallet(made.everyday);
  await sleep(3000);
  const addresses = await accountAddresses(made.everyday);
  const handedOut = await handedOutAddresses(made.everyday);
  const node = nodeHoldings(addresses);
  const before = await until('the balance the node holds, in the wallet', async () => { await reload(); const b = await balanceText(made.everyday); return lovelaceOf(b.ADA) === node.lovelace ? b : null; }, 60);
  const everyday = await walletNamed('Everyday');
  await openPlace(popup, 'backup');
  await popup.click('#backup-start');
  await popup.fill('#backup-wallet-password', PASSWORD);
  await popup.fill('#backup-new', BACKUP_PASSWORD);
  await popup.fill('#backup-new2', BACKUP_PASSWORD);
  const backup = await saved(popup, () => popup.click('#backup-save'));
  assert.match(backup.name, /^cardafin-wallet-backup-\d{4}-\d{2}-\d{2}\.json$/);
  assert.ok(!backup.text.includes(everyday.accounts[0].stakeAddress), 'the backup file does not show the stake address');
  assert.deepEqual(wallet.requests.pages, [], 'no wallet page asked anything of anywhere outside the package');

  await wallet.close();
  wallet = await launch({ scale: 1 });
  popup = await wallet.popup();
  await screen('password').waitFor();
  await popup.fill('#new-password', `${PASSWORD} again`);
  await popup.fill('#confirm-password', `${PASSWORD} again`);
  await popup.click('#password-next');
  await screen('add-words').waitFor();
  await popup.click('#path-backup');
  await screen('add-backup').waitFor();
  const [tab] = await Promise.all([wallet.context.waitForEvent('page'), popup.click('#backup-open-tab')]);
  await tab.locator('main[data-screen="add-backup"]').waitFor();
  await tab.locator('#backup-file-input').setInputFiles(backup.file);
  await tab.locator('#backup-info').waitFor();
  await tab.fill('#backup-password', BACKUP_PASSWORD);
  await tab.click('#restore-go');
  await tab.locator('main[data-screen="home"]').waitFor();
  await tab.close();
  await reload();
  const restored = await walletNamed('Everyday');
  assert.deepEqual(restored.accounts.map((a) => [a.stakeAddress, a.paymentAddress]), everyday.accounts.map((a) => [a.stakeAddress, a.paymentAddress]));
  if ((await walletState(popup)).network !== 'local') await toLocal(popup);
  await useWallet(restored.id);
  const after = await until('the balance in the new install', async () => { await reload(); const b = await balanceText(restored.id).catch(() => null); return b && b.ADA === before.ADA ? b : null; }, 60);
  assert.deepEqual(after, before, 'the same ADA and the same tokens');
  assert.deepEqual(nodeHoldings(addresses), node, 'and it is what the node holds');
  assert.ok(handedOut.length >= 4, `the wallet handed out addresses: ${handedOut.length}`);
  assert.deepEqual(await handedOutAddresses(restored.id), handedOut, 'the addresses handed out came back too');
  assert.equal(lovelaceOf(await popup.locator('#balance .bal .amt .mono').first().textContent()), node.lovelace, 'Home shows it');
  assert.deepEqual(wallet.requests.pages, [], 'no wallet page asked anything of anywhere outside the package');
});
