#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Make a dev console feel lived-in: eight other people around demo@example.com
// (@maya), paying her and being paid, tokens, an address book, a blocked
// sender, addresses given to someone in particular, contracts in every state,
// a registered website and staking. Everything goes through the public API,
// the way a person does it: the server builds each transaction, a test
// wallet's key signs it here, the server sends it. Nothing is written to the
// database, and the only dev tools used are the test network's faucet and
// "next epoch" (/testnet/api/fund, /testnet/api/epoch).
//
//   npm run demo:seed -- --base http://localhost:8790
//
// What it makes is spread over the last two weeks: the dev console's clock is
// set back while it runs (POST /dev/clock, which only `npm run console` has)
// and put right again at the end. Against a console without that route
// everything simply happens today.
//
// Safe to run twice (each thing is looked for before it is made) and safe on
// a new server (it makes demo@example.com with Grace, Heidi and Ivan itself).
// Development only: it refuses a server that has no test network, or one
// with real money. TEST WALLETS ONLY: test-wallet/fixtures/test-wallets.js.

import process from 'node:process';
import { pathToFileURL } from 'node:url';

import { bytesToHex, hexToBytes } from '../src/core/assets.ts';
import { encodeWitnessSet, inspectTx } from '../src/core/tx.ts';
import { TEST_WALLETS } from '../test-wallet/fixtures/test-wallets.js';
import { mnemonicToEntropy } from '../test-wallet/lib/bip39.js';
import { addressOf, bech32Address, createHdWallet } from '../test-wallet/lib/cip30.js';
import { signExtended } from '../test-wallet/lib/ed25519.js';
import { ROLE, hdAccount } from '../test-wallet/lib/hd.js';

const CODE = '111111';
const ADA = 1_000_000n;
const ada = (n) => String(BigInt(Math.round(n * 1_000_000)));
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Seed the dev console at `base`. `say` gets each line of the report (default: stdout).
 * Answers the people (each with `call`, signed in), what failed, and how much was made.
 */
export async function seedDemo({ base: at = 'http://localhost:8787', say = (line) => process.stdout.write(`${line}\n`) } = {}) {
const base = String(at).replace(/\/$/, '');

// --- the people ---------------------------------------------------------------------------------
//
// Maya has Grace, Heidi and Ivan. Alice is left alone (people testing by hand
// use her). That leaves six test wallets for eight people, so two phrases are
// used twice, by account: each person signs with a different stake key, and
// to cardafin two stake keys are two wallets (nothing can show they share a
// phrase). `sign` is the account whose stake key links the wallet; `share`
// the accounts whose keys the wallet shares (null: none, like a wallet app
// that only signs). A wallet that shares one unused account after the ones in
// use is paid privately, at a one-time address each time, as the Cardafin
// Web Wallet does it.

const MAYA = {
  key: 'maya', email: 'demo@example.com', username: 'maya', displayName: null, what: 'You. Grace (with a spare account for private payments), Heidi, Ivan',
  wallets: [{ id: 'grace', sign: 0, share: [0, 1, 2] }, { id: 'heidi', sign: 0, share: [0] }, { id: 'ivan', sign: 0, share: [0] }],
};
// A fourth wallet of Maya's, added later and then lost: she stops payments to it. (Judy's phrase, account 5.)
const OLD_PHONE = { id: 'judy', sign: 5, share: [5], name: 'Old phone' };
const PEOPLE = [
  { key: 'drip', email: 'dripcoffee@example.com', username: 'dripcoffee', displayName: 'Drip Coffee', what: 'A café. You buy coffee there; it refunded you once and pays you over time', wallets: [{ id: 'frank', sign: 0, share: [0, 1] }] },
  { key: 'ben', email: 'ben@example.com', username: 'ben', displayName: 'Ben Okafor', what: 'A friend (flatmate). Pays you back, bought from your Sell, bids in your auction', wallets: [{ id: 'bob', sign: 0, share: [0, 1] }], fund: 400 },
  { key: 'nadia', email: 'nadia@example.com', username: 'nadia', displayName: 'Nadia Rahman', what: 'A friend. You invited her by email, so you can pay her email; she lent to your Borrow', wallets: [{ id: 'carol', sign: 0, share: [0, 1] }] },
  { key: 'oak', email: 'oakstreet@example.com', username: 'oakstreet', displayName: 'Oak Street Lettings', what: 'Your landlord. Rent goes out, a deposit came back', wallets: [{ id: 'judy', sign: 0, share: [0, 1, 2] }] },
  { key: 'stall', email: 'tokenstall@example.com', username: 'tokenstall', displayName: 'Token Stall', what: 'A shop that makes and sells tokens (STALL, a poster). Its wallet shared no spare account, so it is paid at ordinary addresses', wallets: [{ id: 'erin', sign: 0, share: [0, 1, 2] }] },
  { key: 'kai', email: 'kai@example.com', username: 'kai_quiet', displayName: 'Kai Lindqvist', what: 'Turned "find me by username" OFF: not in search, no public page, cannot be paid by name', wallets: [{ id: 'dave', sign: 0, share: [0, 1] }], fund: 300, findByUsername: false },
  { key: 'sam', email: 'sam@example.com', username: 'sam', displayName: 'Sam Whitfield', what: 'On a wallet that shared no account key (it only signed): one address, the same every time', wallets: [{ id: 'dave', sign: 7, share: null, app: 'Eternl' }], fund: 200 },
  { key: 'lucky', email: 'luckyspin@example.com', username: 'luckyspin', displayName: 'Lucky Spin Giveaway', what: 'A stranger who sent you 1 ADA with a scam note. You blocked them', wallets: [{ id: 'erin', sign: 3, share: [3, 4] }], fund: 60 },
];

// --- the API, as one signed-in person -------------------------------------------------------------

function client() {
  let cookie = '';
  return async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: base },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith('cardafin_session=')) cookie = c.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`${path}: ${res.status} ${data.error?.code ?? ''} ${data.error?.message ?? ''}`.trim()), { code: data.error?.code, status: res.status, details: data.error?.details });
    return data;
  };
}

/** The dev tools of the test network: the faucet and the epoch. */
async function testnet(path, body) {
  const res = await fetch(`${base}/testnet/api/${path}`, { method: body === undefined ? 'GET' : 'POST', headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`/testnet/api/${path}: ${res.status} ${data.error?.message ?? ''}`);
  return data;
}

/** The keys of some accounts of a test wallet, by key hash, and the addresses they stand behind. */
async function walletKeys(id, indexes) {
  const fixture = TEST_WALLETS.find((w) => w.id === id);
  const entropy = await mnemonicToEntropy(fixture.mnemonic);
  const keys = new Map();
  const accounts = [];
  for (const index of indexes) {
    const account = await hdAccount(entropy, index);
    const stake = await account.stakeKey();
    keys.set(bytesToHex(stake.keyHash), stake);
    const external = [];
    const oneTime = [];
    for (const role of [ROLE.external, ROLE.internal]) {
      for (let i = 0; i < 100; i++) {
        const key = await account.key(role, i);
        keys.set(bytesToHex(key.keyHash), key);
        if (role !== ROLE.external) continue;
        external.push(bech32Address(addressOf.base(0, key.keyHash, stake.keyHash)));
        oneTime.push(bech32Address(addressOf.enterprise(0, key.keyHash)));
      }
    }
    accounts.push({ wallet: id, index, publicKeyHex: account.publicKeyHex, reward: bech32Address(addressOf.reward(0, stake.keyHash)), external, oneTime });
  }
  return { fixture, entropy, keys, accounts };
}

/** Sign in (or sign up), link each wallet with its stake key, share its account keys, take the username. */
async function person(spec) {
  const call = client();
  await call('/v1/sessions/email/start', { email: spec.email });
  await call('/v1/sessions/email/verify', { email: spec.email, code: CODE });
  const domain = new URL(base).host;
  const keys = new Map();
  const accounts = [];
  let made = false;
  for (const w of spec.wallets) {
    const k = await walletKeys(w.id, [...new Set([w.sign, ...(w.share ?? [])])]);
    for (const [hash, key] of k.keys) keys.set(hash, key);
    accounts.push(...k.accounts);
    const signer = k.accounts.find((a) => a.index === w.sign);
    const known = JSON.stringify(await call('/v1/accounts/wallets').catch(() => ({})));
    const app = w.app ?? 'Cardafin Web Wallet';
    if (!known.includes(signer.reward)) {
      const wallet = await createHdWallet(k.entropy, w.sign, 0);
      const challenge = await call('/v1/identity/challenge', { domain, purpose: 'link' });
      const signature = await wallet.signData(wallet.rewardAddressHex, Buffer.from(challenge.message, 'utf8').toString('hex'));
      await call('/v1/sessions/link/wallet', { nonce: challenge.nonce, domain, signature, label: app });
      made = true;
    }
    // Share the account keys, if some account the wallet would share is not on the profile yet.
    const shared = k.accounts.filter((a) => (w.share ?? []).includes(a.index));
    if (shared.some((a) => !known.includes(a.reward))) {
      await call('/v1/accounts/wallets/connect', { rewardAddress: signer.reward, walletName: w.name ?? k.fixture.name, walletApp: app, accounts: shared.map((a) => ({ index: a.index, publicKeyHex: a.publicKeyHex })) });
      made = true;
    }
  }
  let me = await call('/v1/profiles/me');
  if (!me.username) me = await call('/v1/profiles/username', { username: spec.username });
  if (spec.displayName && me.displayName !== spec.displayName) me = await call('/v1/profiles/me', { displayName: spec.displayName });
  if (spec.findByUsername === false && (await call('/v1/accounts/receiving')).settings.findByUsername) await call('/v1/accounts/receiving', { findByUsername: false });

  const p = {
    ...spec,
    username: me.username,
    handle: `@${me.username}`,
    made,
    call,
    keys,
    accounts,
    /** The stake address of one of the person's accounts: `reward('grace', 0)`, or the first. */
    reward: (wallet, index = 0) => (wallet ? accounts.find((a) => a.wallet === wallet && a.index === index) : accounts[0]).reward,
    rewards: () => accounts.map((a) => a.reward).join(','),
    /** What CIP-30 signTx answers: a witness for every key the transaction names that is this person's. */
    async sign(txHex) {
      const tx = inspectTx(hexToBytes(txHex));
      if (!tx.ok) throw new Error(`the transaction does not read: ${tx.error.message}`);
      const witnesses = [];
      for (const hash of tx.value.requiredSigners) {
        const key = keys.get(hash);
        if (key) witnesses.push({ vkey: bytesToHex(key.publicKey), signature: bytesToHex(await signExtended(key.extended, hexToBytes(tx.value.hash))) });
      }
      return bytesToHex(encodeWitnessSet(witnesses));
    },
    /** quote → sign → submit. A quote that cannot be sent is cancelled, so nothing is left waiting. */
    async send(quotePath, submitPath, cancelPath, body) {
      const quote = await call(quotePath, body);
      if (!quote.txHex) return { quote };
      try {
        const sent = await call(submitPath, { id: quote.id, witnessSetHex: await p.sign(quote.txHex) });
        return { ...sent, quote };
      } catch (error) {
        await call(cancelPath, { id: quote.id }).catch(() => {});
        throw error;
      }
    },
    activity: undefined,
    /** Has this person already sent a payment with this note? (Notes are how the seed knows its own payments.) */
    async sent(note) {
      p.activity ??= (await call('/v1/accounts/activity')).items ?? [];
      return p.activity.some((i) => i.direction === 'sent' && i.status === 'paid' && i.note === note);
    },
    async lovelace() {
      return BigInt((await call('/v1/accounts/wallets')).portfolio?.lovelace ?? 0);
    },
  };
  return p;
}

/** Link one more wallet to a signed-in person (its stake key signs a link message) and share its account keys. Answers its first account, or undefined if it was there already. */
async function addWallet(p, spec) {
  const k = await walletKeys(spec.id, [...new Set([spec.sign, ...(spec.share ?? [])])]);
  const account = k.accounts.find((a) => a.index === spec.sign);
  for (const [hash, key] of k.keys) p.keys.set(hash, key);
  if (JSON.stringify(await p.call('/v1/accounts/wallets')).includes(account.reward)) return undefined;
  const domain = new URL(base).host;
  const wallet = await createHdWallet(k.entropy, spec.sign, 0);
  const challenge = await p.call('/v1/identity/challenge', { domain, purpose: 'link' });
  const signature = await wallet.signData(wallet.rewardAddressHex, Buffer.from(challenge.message, 'utf8').toString('hex'));
  await p.call('/v1/sessions/link/wallet', { nonce: challenge.nonce, domain, signature, label: spec.app ?? 'Cardafin Web Wallet' });
  const shared = k.accounts.filter((a) => (spec.share ?? []).includes(a.index));
  await p.call('/v1/accounts/wallets/connect', { rewardAddress: account.reward, walletName: spec.name ?? k.fixture.name, walletApp: spec.app ?? 'Cardafin Web Wallet', accounts: shared.map((a) => ({ index: a.index, publicKeyHex: a.publicKeyHex })) });
  return account;
}

// --- steps: each says what it did, and a failure does not stop the rest ---------------------------

const failures = [];
const counts = { made: 0, there: 0 };
/** `fn` answers false when the thing was there already, anything else when it made it. */
async function step(label, fn) {
  try {
    const result = await fn();
    if (result === false) counts.there += 1;
    else counts.made += 1;
    say(`  ${result === false ? '·' : '+'} ${label}${typeof result === 'string' ? `  (${result})` : result === false ? '  (already there)' : ''}`);
    return result;
  } catch (error) {
    failures.push({ label, error: error.message });
    say(`  ! ${label}\n      ${error.message}`);
    return undefined;
  }
}

/** A payment, once: by its note. `to` is { username } | { email } | { address }. */
function pay(from, to, amounts, note, extra = {}) {
  const who = to.username ? `@${to.username}` : to.email ?? `${to.address.slice(0, 18)}…`;
  const what = Object.entries(amounts).map(([unit, q]) => (unit === 'lovelace' ? `₳${Number(q) / 1e6}` : `${q} of a token`)).join(' + ');
  return step(`${from.handle} pays ${who} ${what}: "${note}"`, async () => {
    if (await from.sent(note)) return false;
    const sent = await from.send('/v1/accounts/send/quote', '/v1/accounts/send/submit', '/v1/accounts/send/cancel', { to, amounts, note, ...extra });
    if (!sent.txHash) throw new Error(`no transaction was built: ${JSON.stringify(sent.quote)}`);
    return sent.quote.summary.to.oneTime ? 'a one-time address' : 'an ordinary address';
  });
}

/** A token, once: by its name among the tokens this person made. */
async function mint(who, body) {
  let unit;
  await step(`${who.handle} makes ${body.kind === 'nft' ? 'the one-of-a-kind' : `${body.quantity} of`} "${body.name}"${body.ticker ? ` (${body.ticker}, ${body.decimals ?? 0} decimals)` : ''}`, async () => {
    const have = ((await who.call('/v1/assets/mine')).tokens ?? []).find((t) => t.name === body.name);
    if (have) {
      unit = have.unit;
      return false;
    }
    const sent = await who.send('/v1/assets/mint', '/v1/assets/submit', '/v1/assets/cancel', body);
    unit = sent.quote.summary.unit;
    return true;
  });
  return unit;
}

/** A contract this person is part of, found again by its kind and what was put into it ("500 MAYA"): its first line under "What happened". */
async function contractOf(who, kind, mark) {
  const list = (await who.call(`/v1/contracts/mine?wallets=${who.rewards()}`)).contracts ?? [];
  return list.find((c) => c.kind === kind && String(c.history?.[0]?.said ?? '').includes(`put in ${mark}.`));
}
async function open(who, wallet, kind, terms, mark, label) {
  let contract;
  await step(label, async () => {
    contract = await contractOf(who, kind, mark);
    if (contract) return false;
    contract = (await who.call('/v1/contracts/open', { kind, wallet, terms })).contract;
    return true;
  });
  return contract;
}
/** A step on a contract, once: `done` says whether the contract already shows it. */
function act(who, wallet, contract, action, input, label, done) {
  return step(label, async () => {
    if (!contract) throw new Error('the contract was not made');
    const now = (await who.call(`/v1/contracts/one?id=${encodeURIComponent(contract.id)}&wallets=${who.rewards()}`)).contract;
    if (done(now)) return false;
    await who.call('/v1/contracts/act', { id: contract.id, wallet, action, input });
    return true;
  });
}
const did = (action, times = 1) => (c) => (c.history ?? []).filter((h) => h.action === action).length >= times;

// --- the seed --------------------------------------------------------------------------------------

const networks = await fetch(`${base}/v1/networks`).then((r) => r.json()).catch(() => null);
const tip = await fetch(`${base}/testnet/api/tip`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (!networks || networks.realMoney !== false || !tip) {
  throw Object.assign(new Error(`${base} is not a dev console with the in-memory test network (npm run console). Nothing was done.`), { exitCode: 2 });
}
// The console's clock, set back: `ago(9)` is nine days ago. Only where the console has the route.
const hasClock = await fetch(`${base}/dev/clock`).then((r) => r.ok && r.headers.get('content-type')?.includes('json')).catch(() => false);
const ago = async (days) => {
  if (!hasClock) return;
  await fetch(`${base}/dev/clock`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ offsetMs: -Math.round(days * DAY) }) });
};
try {
await ago(14);
say(`Seeding ${base} (${networks.current}, test money, epoch ${tip.epoch})\n`);

say('People');
const who = {};
for (const spec of [MAYA, ...PEOPLE]) {
  await step(`${spec.email} is @${spec.username}${spec.displayName ? `, "${spec.displayName}"` : ''} (${spec.wallets.map((w) => `${w.id}/${w.sign}${w.share ? '' : ', no keys shared'}`).join(', ')})`, async () => {
    who[spec.key] = await person(spec);
    return who[spec.key].made ? true : false;
  });
}
const missing = [MAYA, ...PEOPLE].filter((s) => !who[s.key]);
if (missing.length) throw Object.assign(new Error(`Could not set up ${missing.map((s) => s.email).join(', ')}: stopping.`), { exitCode: 1 });
const { maya, drip, ben, nadia, oak, stall, kai, sam, lucky } = who;

say('\nTest money from the faucet, for those who start with little');
for (const p of PEOPLE.map((s) => who[s.key]).filter((x) => x.fund)) {
  await step(`${p.handle} is given ₳${p.fund}`, async () => {
    // Half of it is enough: they have paid some of it out by the second run.
    if ((await p.lovelace()) >= (BigInt(p.fund) * ADA) / 2n) return false;
    await testnet('fund', { address: p.accounts[0].external[0], ada: p.fund });
    return true;
  });
}

const mayaHome = maya.accounts.find((a) => a.wallet === 'grace' && a.index === 0);

await ago(13);
say('\nTokens');
const points = await mint(maya, { payFrom: maya.reward('grace', 0), kind: 'token', name: 'Maya Points', ticker: 'MAYA', quantity: '100000000', decimals: 2, description: 'Thank-you points from Maya. 1,000,000.00 of them.', policy: { open: true } });
const sunrise = await mint(maya, { payFrom: maya.reward('grace', 0), kind: 'nft', name: 'Sunrise Over Lisbon', quantity: '1', description: 'A photograph. There is one.', policy: { lockAfter: Date.now() + 60 * MINUTE } });
const credits = await mint(stall, { payFrom: stall.reward('erin', 0), kind: 'token', name: 'Stall Credits', ticker: 'STALL', quantity: '10000', decimals: 0, description: 'Good for anything at the Token Stall.', policy: { open: true } });
const poster = await mint(stall, { payFrom: stall.reward('erin', 0), kind: 'nft', name: 'Stall Poster No 7', quantity: '1', description: 'A printed poster, number seven.', policy: { lockAfter: Date.now() + 60 * MINUTE } });

say('\nTwo weeks of payments, to @maya and by her (each on its own day)');
const fromHeidi = { payFrom: maya.reward('heidi', 0) };
const fromGrace = { payFrom: maya.reward('grace', 0) };
const fromIvan = { payFrom: maya.reward('ivan', 0) };
await ago(12.6); await pay(maya, { username: oak.username }, { lovelace: ada(650) }, 'Rent, December', fromGrace);
await ago(12.2); await pay(ben, { username: maya.username }, { lovelace: ada(12) }, 'Pizza on Friday');
await ago(11.7); await pay(maya, { username: drip.username }, { lovelace: ada(4.5) }, 'Flat white and a croissant', fromHeidi);
await ago(11.1); await pay(nadia, { username: maya.username }, { lovelace: ada(8.5) }, 'Half of the taxi');
await ago(10.4); await pay(drip, { username: maya.username }, { lovelace: ada(3) }, 'Refund: oat flat white. Sorry about the wait');
await ago(9.8); await pay(oak, { username: maya.username }, { lovelace: ada(150) }, 'Deposit returned, flat 4B');
await ago(9.3); await pay(maya, { username: ben.username }, { lovelace: ada(30) }, 'Concert ticket', fromIvan);
await ago(8.9); await pay(lucky, { username: maya.username }, { lovelace: ada(1) }, 'You WON! Claim 5,000 ADA at lucky-spin.example');
await ago(8.2); await pay(ben, { username: maya.username }, { lovelace: ada(45) }, 'Festival tickets. Thanks for sorting them');
await ago(7.6); await pay(maya, { username: stall.username }, { lovelace: ada(22) }, 'Two tote bags', fromIvan);
await ago(7.1); if (credits) await pay(stall, { username: maya.username }, { [credits]: '250' }, 'Welcome bundle: 250 credits', { payFrom: stall.reward('erin', 0) });
await ago(6.5); await pay(kai, { username: maya.username }, { lovelace: ada(15) }, 'Thanks for the lift');
await ago(6.0); await pay(maya, { username: drip.username }, { lovelace: ada(3.8) }, 'Cappuccino', fromHeidi);
await ago(5.4); await pay(sam, { username: maya.username }, { lovelace: ada(20) }, 'Book club kitty');
await ago(4.9); if (poster) await pay(stall, { username: maya.username }, { [poster]: '1' }, 'Your poster, number seven', { payFrom: stall.reward('erin', 0) });
await ago(4.3); await pay(maya, { username: sam.username }, { lovelace: ada(9) }, 'Printer paper', fromHeidi);
await ago(3.8); if (points) await pay(maya, { username: ben.username }, { [points]: '2500' }, 'Thanks for helping me move: 25 points', fromGrace);
// Kai turned "find me by username" off, but he paid Maya: people he already deals with can still pay him by name.
await ago(3.4); await pay(maya, { username: kai.username }, { lovelace: ada(7) }, 'Petrol money', fromHeidi);

// Paid over time: ₳100 in four parts a day apart, set aside three and a half days ago. Three parts are due by now.
await ago(3.5);
say('\nContracts (stand-ins on this network: the rules decide, nothing leaves a wallet)');
const stream = await open(drip, drip.reward(), 'overtime', { to: mayaHome.external[0], part: { unit: 'lovelace', quantity: ada(25) }, parts: 4, every: DAY }, '₳100',
  '@dripcoffee sets ₳100 aside for @maya, paid over time: 4 parts of ₳25, one a day');

// An email is paid only when you already know whose it is: you invited that address and they accepted.
// Until then paying an email sends an invitation and nothing else: no money is held, and the answer says so.
await ago(3.0);
say('\nBy email: @maya tries to pay nadia@example.com (an invitation goes out, no money), Nadia accepts, then the email can be paid');
await step('@maya pays nadia@example.com ₳18: "We emailed them an invitation. Nothing has been sent."', async () => {
  if (await maya.sent('Yoga class, four sessions')) return false;
  const book = await maya.call('/v1/accounts/book');
  if (JSON.stringify(book.invited ?? []).includes(nadia.email)) return false;
  const answer = await maya.call('/v1/accounts/send/quote', { to: { email: nadia.email }, amounts: { lovelace: ada(18) }, note: 'Yoga class, four sessions', ...fromGrace });
  if (answer.status !== 'emailed') {
    if (answer.id) await maya.call('/v1/accounts/send/cancel', { id: answer.id }).catch(() => {});
    return false;
  }
  return answer.message;
});
await step('@maya also tries theo@example.com (nobody on cardafin): the same answer, and nothing is owed to anyone', async () => {
  const book = await maya.call('/v1/accounts/book');
  if (JSON.stringify(book.invited ?? []).includes('theo@example.com')) return false;
  const answer = await maya.call('/v1/accounts/send/quote', { to: { email: 'theo@example.com' }, amounts: { lovelace: ada(15) }, note: 'Bike parts', ...fromGrace });
  return answer.status === 'emailed' ? answer.message : false;
});
await ago(2.8);
await step('@nadia accepts it from her own People page', async () => {
  const waiting = ((await nadia.call('/v1/accounts/book')).asked ?? []).find((a) => a.from === maya.handle);
  if (!waiting) return false;
  await nadia.call('/v1/accounts/book/invitations/accept', { id: waiting.id });
  return true;
});
await step('@maya names her "Nadia" in People', async () => {
  const entry = ((await maya.call('/v1/accounts/book')).people ?? []).find((x) => x.username === nadia.username);
  if (!entry || entry.name === 'Nadia') return false;
  await maya.call('/v1/accounts/book/people/update', { username: nadia.username, name: 'Nadia', note: entry.note ?? null });
  return true;
});
await ago(2.6);
await pay(maya, { email: nadia.email }, { lovelace: ada(18) }, 'Yoga class, four sessions', { payFrom: maya.reward('grace', 0) });

await ago(2.4);
say('\nPeople, labels, and a blocked sender');
const gym = (await walletKeys('dave', [9])).accounts[0].external[0];
await step('@maya labels an address "Riverside Gym"', async () => {
  if (((await maya.call('/v1/accounts/book')).labels ?? []).some((l) => l.address === gym)) return false;
  await maya.call('/v1/accounts/book/labels', { address: gym, name: 'Riverside Gym', note: 'Membership 0412, monthly' });
  return true;
});
await pay(maya, { address: gym }, { lovelace: ada(25) }, 'Gym, January', { payFrom: maya.reward('heidi', 0) });
for (const [p, name, note] of [[ben, 'Ben (flatmate)', 'Splits the bills. Owes me a pizza'], [drip, null, 'Corner of Mill Lane. Closed on Mondays'], [oak, 'Landlord', 'Rent is due on the 1st'], [stall, null, 'Sells STALL credits and posters']]) {
  await step(`@maya keeps ${p.handle} in People${name ? ` as "${name}"` : ''}, with a note`, async () => {
    let entry = ((await maya.call('/v1/accounts/book')).people ?? []).find((x) => x.username === p.username);
    if (entry && entry.note === note && (entry.name ?? null) === name) return false;
    if (!entry) await maya.call('/v1/accounts/book/people', { username: p.username });
    await maya.call('/v1/accounts/book/people/update', { username: p.username, name, note });
    return true;
  });
}
await step('@maya blocks @luckyspin', async () => {
  if (((await maya.call('/v1/accounts/blocked')).blocked ?? []).some((b) => b.username === lucky.username)) return false;
  await maya.call('/v1/accounts/blocked', { username: lucky.username });
  return true;
});

// Payment requests: kept by the server, shown to whoever is asked, paid by an ordinary payment that names them.
await ago(2.2);
say('\nPayment requests');
const asksOf = async (p) => (await p.call('/v1/accounts/requests')).asked ?? [];
const ask = (from, to, amounts, note, days) =>
  step(`${from.handle} asks ${to?.username ? `@${to.username}` : to?.email ?? 'anyone with the link'} for ${Object.entries(amounts).map(([u, q]) => (u === 'lovelace' ? `₳${Number(q) / 1e6}` : `${q} of a token`)).join(' + ')}: "${note}"`, async () => {
    if ((await asksOf(from)).some((r) => r.note === note)) return false;
    await from.call('/v1/accounts/requests', { ...(to ? { to } : {}), amounts, note, ...(days ? { days } : {}) });
    return true;
  });
await ask(maya, { username: drip.username }, { lovelace: ada(3.5) }, 'Refund for the cold latte');
await ask(maya, { username: ben.username }, { lovelace: ada(12) }, 'Cinema, your ticket');
await ask(maya, { username: nadia.username }, { lovelace: ada(45) }, 'Cabin weekend, your half');
await ask(maya, null, { lovelace: ada(10) }, 'Raffle ticket for the street party', 14);
await ask(ben, { username: maya.username }, { lovelace: ada(20) }, 'Dinner on Saturday');
await ask(oak, { username: maya.username }, { lovelace: ada(650) }, 'Rent, January');
await ask(lucky, { username: maya.username }, { lovelace: ada(99) }, 'Processing fee for your prize');
await ago(1.9);
await step('@dripcoffee pays what @maya asked for: the request is paid, and points at the payment', async () => {
  const mine = ((await drip.call('/v1/accounts/requests')).toYou ?? []).find((r) => r.note === 'Refund for the cold latte');
  if (!mine || mine.status !== 'open') return false;
  const sent = await drip.send('/v1/accounts/send/quote', '/v1/accounts/send/submit', '/v1/accounts/send/cancel', { request: mine.id, amounts: {}, note: 'Sorry about that one' });
  if (!sent.txHash) throw new Error('no transaction was built');
  return true;
});
await step('@ben declines "Cinema, your ticket"', async () => {
  const mine = ((await ben.call('/v1/accounts/requests')).toYou ?? []).find((r) => r.note === 'Cinema, your ticket');
  if (!mine || mine.status !== 'open') return false;
  await ben.call('/v1/accounts/requests/decline', { id: mine.id });
  return true;
});

// An address given to someone in particular: its own address, with a label only you see. One waits; one was paid.
await ago(1.6);
say('\nAddresses for someone in particular');
const given = async (label) => ((await maya.call('/v1/accounts/receiving/addresses')).addresses ?? []).find((a) => a.label === label);
await step('@maya gives an address for "Nadia: cabin weekend, her half" (still waiting)', async () => {
  if (await given('Nadia: cabin weekend, her half')) return false;
  await maya.call('/v1/accounts/receiving/address', { label: 'Nadia: cabin weekend, her half' });
  return true;
});
let bike;
await step('@maya gives an address for "Sam: bike repair"', async () => {
  bike = await given('Sam: bike repair');
  if (bike) return false;
  const made = await maya.call('/v1/accounts/receiving/address', { label: 'Sam: bike repair' });
  bike = { address: made.address };
  return true;
});
if (bike) await pay(sam, { address: bike.address }, { lovelace: ada(14) }, 'Bike repair');

await ago(1.4);
say('\nMore contracts');
const graceW = maya.reward('grace', 0);
const sold = points && await open(maya, graceW, 'sell', { thing: { unit: points, quantity: '50000' }, price: { unit: 'lovelace', quantity: ada(40) }, lasts: 7 * DAY }, '500 MAYA', '@maya sells 500.00 MAYA for ₳40');
if (points) await act(ben, ben.reward(), sold, 'buy', {}, '@ben buys it', (c) => c.status === 'over');
if (sunrise) await open(maya, graceW, 'sell', { thing: { unit: sunrise, quantity: '1' }, price: { unit: 'lovelace', quantity: ada(120) }, lasts: 7 * DAY }, '1 Sunrise Over Lisbon', '@maya puts "Sunrise Over Lisbon" up for ₳120 (still waiting for a buyer)');
const auction = points && await open(maya, graceW, 'auction', { thing: { unit: points, quantity: '100000' }, start: { unit: 'lovelace', quantity: ada(50) }, raise: ada(5), lasts: 3 * DAY }, '1,000 MAYA', '@maya auctions 1,000.00 MAYA: bids start at ₳50, three days');
if (points) await act(ben, ben.reward(), auction, 'bid', { amount: ada(50) }, '@ben bids ₳50', did('bid', 1));
if (points) await act(nadia, nadia.reward(), auction, 'bid', { amount: ada(62) }, '@nadia bids ₳62', did('bid', 2));
const loan = points && await open(maya, graceW, 'borrow', { thing: { unit: points, quantity: '200000' }, amount: { unit: 'lovelace', quantity: ada(200) }, back: ada(210), lendWithin: 7 * DAY, lasts: 30 * DAY }, '2,000 MAYA', '@maya borrows ₳200 on 2,000.00 MAYA, to pay back ₳210 within 30 days');
if (points) await act(nadia, nadia.reward(), loan, 'lend', {}, '@nadia lends it', did('lend'));
const small = credits && await open(stall, stall.reward('erin', 0), 'borrow', { thing: { unit: credits, quantity: '1000' }, amount: { unit: 'lovelace', quantity: ada(60) }, back: ada(63), lendWithin: 7 * DAY, lasts: 14 * DAY }, '1,000 STALL', '@tokenstall borrows ₳60 on 1,000 STALL');
if (credits) await act(maya, maya.reward('ivan', 0), small, 'lend', {}, '@maya lends it (from Ivan)', did('lend'));
if (credits) await act(stall, stall.reward('erin', 0), small, 'pay-back', {}, '@tokenstall pays ₳63 back: that one has ended', (c) => c.status === 'over');

// A wallet that was lost: Maya stops payments to it. What hung on it stays, marked.
await ago(1.0);
say('\nA lost wallet: @maya adds "Old phone", uses it, then stops payments to it');
let oldPhone;
await step('@maya adds the wallet "Old phone" (it only signs in and shares one account)', async () => {
  const removed = (await maya.call('/v1/accounts/wallets/removed')).wallets ?? [];
  if (removed.some((w) => w.name === OLD_PHONE.name)) return false;
  oldPhone = await addWallet(maya, OLD_PHONE);
  if (!oldPhone) return false;
  await testnet('fund', { address: oldPhone.external[0], ada: 80 });
  return true;
});
if (oldPhone) {
  await step('@maya gives an address of it to "Theo: deposit for the van" (it will still be waiting)', async () => {
    if (await given('Theo: deposit for the van')) return false;
    await maya.call('/v1/accounts/receiving/address', { rewardAddress: oldPhone.reward, label: 'Theo: deposit for the van' });
    // Receiving goes back to Grace: giving that address made Old phone the wallet she receives into.
    await maya.call('/v1/accounts/receiving', { receiveRewardAddress: maya.reward('grace', 0) });
    return true;
  });
  const fromOld = credits && await open(stall, stall.reward('erin', 0), 'borrow', { thing: { unit: credits, quantity: '500' }, amount: { unit: 'lovelace', quantity: ada(25) }, back: ada(26), lendWithin: 7 * DAY, lasts: 21 * DAY }, '500 STALL', '@tokenstall borrows ₳25 on 500 STALL');
  if (credits) await act(maya, oldPhone.reward, fromOld, 'lend', {}, '@maya lends it from Old phone: an open contract tied to that wallet', did('lend'));
  await ago(0.6);
  await step('@maya stops payments to "Old phone": it leaves her profile; the address and the contract stay, marked', async () => {
    const wallet = ((await maya.call('/v1/accounts/wallets')).wallets ?? []).find((w) => w.name === OLD_PHONE.name);
    if (!wallet) return false;
    const before = await maya.call(`/v1/accounts/wallet/stop-payments?id=${encodeURIComponent(wallet.id)}`);
    const done = await maya.call('/v1/accounts/wallet/stop-payments', { id: wallet.id, confirm: true });
    return `${before.says.length} things said before confirming; ${done.requests.length} address and ${done.contracts.length} contract stay`;
  });
}

await ago(0.4);
say('\nA website of yours, with an API key (Developers)');
await step('@maya registers mayas-prints.example and makes the key "Shop checkout"', async () => {
  const sites = (await maya.call('/v1/apps/yours')).websites ?? [];
  if (sites.some((s) => s.domain === 'mayas-prints.example')) return false;
  await maya.call('/v1/apps/yours', { address: 'https://mayas-prints.example' });
  const key = await maya.call('/v1/apps/yours/keys', { domain: 'mayas-prints.example', name: 'Shop checkout' });
  return `the key ends in ${key.hint}; it was shown once and is not kept here`;
});

// Staking happens today: epochs are the network's own time, and are not moved about.
await ago(0);
say('\nStaking');
const stakeOf = async (reward) => {
  for (const w of (await maya.call('/v1/accounts/wallets')).wallets ?? []) {
    const view = await maya.call(`/v1/accounts/wallet?id=${encodeURIComponent(w.id)}`);
    const account = (view.stakeAccounts ?? []).find((a) => a.rewardAddress === reward);
    if (account) return account.stake;
  }
  return undefined;
};
await step('@maya moves Heidi from the pool ECO to STAR (a staking transaction her wallet signs)', async () => {
  const pools = (await maya.call('/v1/accounts/pools')).pools ?? [];
  const star = pools.find((x) => x.ticker === 'STAR');
  const now = await stakeOf(maya.reward('heidi', 0));
  if (!star || now?.pool?.ticker === 'STAR') return false;
  await maya.send('/v1/accounts/stake', '/v1/accounts/send/submit', '/v1/accounts/send/cancel', { rewardAddress: maya.reward('heidi', 0), action: 'delegate', poolId: star.poolId });
  return true;
});
// Once only: History shows rewards that were taken as a staking item that reads "collected".
await step('@maya takes the rewards of Grace, then the network moves on one epoch so new ones are paid', async () => {
  const history = (await maya.call('/v1/accounts/history')).items ?? [];
  if (history.some((i) => i.kind === 'staking' && i.status === 'collected')) return false;
  const now = await stakeOf(graceW);
  if (!now || BigInt(now.rewardsLovelace ?? 0) === 0n) return false;
  await maya.send('/v1/accounts/stake', '/v1/accounts/send/submit', '/v1/accounts/send/cancel', { rewardAddress: graceW, action: 'withdraw' });
  const next = await testnet('epoch', {});
  return `₳${Number(now.rewardsLovelace) / 1e6} taken; now epoch ${next.epoch}`;
});

// Paid over time, part-way: three of the four parts are due by now; she takes one.
if (stream) {
  const wait = hasClock ? 0 : (stream.openedAt ?? Date.now()) + DAY + 3000 - Date.now();
  if (wait > 0 && !did('take')(stream)) say('\nPaid over time: its first part is due a day after it was made. Run the seed again tomorrow to take it (this console has no clock to set back).');
  else await act(maya, graceW, stream, 'take', { parts: 1 }, '@maya takes the first ₳25 of what @dripcoffee set aside (two more are due, one is not yet)', did('take'));
}


// --- what is there now ------------------------------------------------------------------------------

const table = (rows) => {
  const widths = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
  return rows.map((r, n) => `  ${r.map((c, i) => (i === r.length - 1 ? String(c) : String(c).padEnd(widths[i]))).join('  ')}${n === 0 ? `\n  ${widths.map((w) => '-'.repeat(w)).join('  ')}` : ''}`).join('\n');
};
say(`\n${counts.made} made, ${counts.there} already there, ${failures.length} failed.\n`);
say('Who is who (sign in as any of them: the code is always 111111)\n');
say(table([['Email', 'Username', 'Name', 'What they are for'], ...[MAYA, ...PEOPLE].map((s) => [s.email, who[s.key].handle, s.displayName ?? '', s.what])]));

const link = (to, amount, note) => `${base}/pay?to=${encodeURIComponent(to)}&amount=${amount}&note=${encodeURIComponent(note)}`;
say('\nThings to try, signed in as demo@example.com\n');
say([
  'Type "coffee", "okafor", "flat" or "Ben Okafor" in the "Pay or find" bar: people you know are found by any part of their name, or of your own name and note for them.',
  'Type "@tok": strangers are found only by how their @name begins, from three letters, five at most. Type "@maya": "That is you."',
  'Type "@kai": Kai turned "find me by username" off, but he paid you, so you still find him and can pay @kai_quiet. Signed in as ben@example.com, "@kai_quiet" finds nobody, and paying, adding or blocking that name all answer as for a name nobody has.',
  'Type "@lucky": nothing. You blocked them, so they are not offered (they are under Blocked in People). Signed in as luckyspin@example.com, paying @maya says "@maya is not taking payments right now".',
  'Type theo@example.com and pay: "We emailed them an invitation. Nothing has been sent. You can pay them once they accept." Look at /inbox: the email Maya got when Nadia accepted names the ₳18 and the note, with a link that opens Send filled in.',
  'Open Activity: two weeks of payments, each on its own day. "Bike repair" from @sam shows his name, his note and the label "Sam: bike repair". "Your poster, number seven" reads 1 Stall Poster No 7, with the ₳ that travels with it said apart.',
  'Open Activity, requests: @ben asks you for ₳20 ("Dinner on Saturday") and @oakstreet for ₳650 ("Rent, January"), each with Pay and Decline. What you asked for: @dripcoffee paid, @ben declined, @nadia and the raffle link still open. @luckyspin asked too: you never see it.',
  `A request's own page, for anyone, signed in or not: open one of the links under "You asked". Old links still work: ${base}/pay?to=%40ben&amount=20&note=Dinner`,
  'Open Wallets: "Old phone" is gone. Open Receive: the address for "Theo: deposit for the van" is still listed, marked as from a wallet you removed. Open Contracts, "Yours": the ₳25 you lent @tokenstall is still there, marked the same way.',
  'On any wallet, "Stop payments to this wallet" first says exactly what will happen: where payments to @maya go instead, whether that is private, what stays. For Grace it would no longer be private; with one wallet it offers "Pause payments to my @maya" instead.',
  'Open Receive: "Every payment to your name goes to a new address." Signed in as tokenstall@example.com or sam@example.com it says people who pay can see the balance, and how to fix it.',
  'Type "@sam 5": pay Sam ₳5. His wallet shared no key, so it lands at the same address every time. Ask to send ₳0.5 to anyone: the review says ₳0.85 or so will be sent, and why.',
  'Open People: Ben (flatmate), Landlord, Nadia, @dripcoffee with notes; the label "Riverside Gym"; @luckyspin only under Blocked.',
  'Open Tokens: Maya Points (MAYA, 2 decimals) and Sunrise Over Lisbon are yours; STALL and the poster came from @tokenstall.',
  'Open Contracts, "Yours" (no wallet needs choosing): a Sell that @ben bought, a Sell still waiting, an Auction with two bids, a Borrow that @nadia lent, a Borrow you lent that was paid back, and ₳100 paid over time by @dripcoffee ("put in ₳100. ₳2 more is kept in the contract for its own use") with the first ₳25 taken and two more due: "Take what is due". Each step is also a row in Activity.',
  'Open Developers: mayas-prints.example with the key "Shop checkout".',
  'Open Wallets: Heidi stakes with STAR now; Grace has a new account 2, where payments to @maya land, each at an address of its own.',
].map((line) => `  - ${line}`).join('\n'));

if (failures.length) {
  say('\nWhat could not be made\n');
  for (const f of failures) say(`  ! ${f.label}\n      ${f.error}`);
}
return { who, failures, counts, addWallet, oldPhone: OLD_PHONE };
} finally {
  await ago(0);
}
}

// Run from the command line: `npm run demo:seed -- --base http://localhost:8790`.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--base');
  try {
    const done = await seedDemo({ base: i > 0 && process.argv[i + 1] ? process.argv[i + 1] : 'http://localhost:8787' });
    process.exitCode = done.failures.length > 0 ? 1 : 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = error.exitCode ?? 1;
  }
}
