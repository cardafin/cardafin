// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The rest of a token's life, with real keys on the test network: a coin's
// details kept registry-style and laid over the explorer, edited by its
// maker only; a collection of NFTs made in one transaction (CIP-25); more of
// a coin saying again what was said; a dated policy that locks itself; what
// a policy allows, told to anyone; CIP-68 names read with their reference
// token; and a person's own sorting.

import assert from 'node:assert/strict';
import test from 'node:test';

import { seededTestnet, testWalletAccount } from '../../src/adapters/testnet/scenario.ts';
import { TEST_WALLETS as PUBLIC_WALLETS } from '../../src/adapters/testnet/test-wallets.ts';
import { SqliteDatabase } from '../../src/adapters/sqlite/database.ts';
import { ok } from '../../src/core/result.ts';
import { decodeAuxiliaryData, decodeTx } from '../../src/core/tx.ts';
import { readCip25 } from '../../src/core/token-meta.ts';
import { migrate } from '../../src/services/migrations.ts';
import { ACCOUNTS_MIGRATIONS } from '../../src/capabilities/accounts/migrations.ts';
import { ASSETS_MIGRATIONS } from '../../src/capabilities/assets/migrations.ts';
import { AccountsFunds } from '../../src/capabilities/accounts/funds.ts';
import { AccountsService } from '../../src/capabilities/accounts/service.ts';
import { SqlWalletStore } from '../../src/capabilities/accounts/store.ts';
import { SqlPaymentStore } from '../../src/capabilities/accounts/payments-store.ts';
import { withKeptDetails } from '../../src/capabilities/assets/kept-info.ts';
import { MAX_COLLECTION, TokensService } from '../../src/capabilities/assets/service.ts';
import { SqlTokenStore } from '../../src/capabilities/assets/store.ts';
import { createWalletService } from '../lib/service.js';

const ORIGIN = 'http://localhost:8787';
const stake = (w, a = 0) => testWalletAccount(w, a).rewardAddress;
const keyOf = (w, a) => PUBLIC_WALLETS.find((x) => x.id === w).accounts[a].accountPublicKeyHex;
const hex = (bytes) => Buffer.from(bytes).toString('hex');

async function setup() {
  const db = new SqliteDatabase(':memory:');
  await migrate(db, [...ACCOUNTS_MIGRATIONS, ...ASSETS_MIGRATIONS]);
  let now = Date.now();
  const clock = { now: () => now };
  const net = seededTestnet({ now: () => now });
  const account = { accountId: 'acct_alice', createdAt: 0, credentials: [{ ref: { kind: 'wallet', rewardAddress: stake('alice') }, linkedAt: 1, label: 'Cardafin Web Wallet' }] };
  const links = { get: async () => account, findByCredential: async () => account, create: async () => ok(null), link: async () => ok(null), unlink: async () => ok(null), touch: async () => {} };
  const chain = withKeptDetails({ accounts: net, stake: net, assets: net, submitter: net, explorer: net }, db);
  const acc = new AccountsService({ store: new SqlWalletStore(db), links, chain, network: 'Preview', clock, payments: new SqlPaymentStore(db) });
  const session = { id: 's', accountId: 'acct_alice', client: 'web', credential: { kind: 'email', email: 'x' }, issuedAt: 0, expiresAt: 1e15 };
  const mallory = { ...session, id: 'm', accountId: 'acct_mallory' };
  assert.ok((await acc.connect(session, { rewardAddress: stake('alice'), accounts: [0, 1].map((i) => ({ index: i, publicKeyHex: keyOf('alice', i) })), walletName: 'Alice' })).ok);
  const funds = new AccountsFunds({ db, links, chain, network: 'Preview', clock });
  const people = { get: async (id) => (id === 'acct_alice' ? { accountId: id, username: 'alice', displayName: null } : undefined), byUsername: async () => undefined, searchUsernames: async () => [] };
  const tokens = new TokensService({ store: new SqlTokenStore(db), funds, chain, clock, people });
  let data = {};
  const asked = [];
  const wallet = createWalletService({
    storage: { async get() { return structuredClone(data); }, async set(p) { data = { ...data, ...structuredClone(p) }; } },
    askUser: async (request) => { asked.push(request); return true; },
  });
  await wallet.wallet('loadTestWallets');
  await wallet.page(ORIGIN, 'enable');
  await wallet.wallet('selectWallet', ['alice']);
  const sign = async (q) => {
    assert.ok(q.ok, q.ok ? '' : q.error.message);
    const done = await tokens.submit(session, { id: q.value.id, witnessSetHex: await wallet.page(ORIGIN, 'signTx', [q.value.txHex, false]) });
    assert.ok(done.ok, done.ok ? '' : done.error.message);
    return done.value;
  };
  return { net, chain, tokens, session, mallory, sign, asked, advance: (ms) => { now += ms; } };
}

const LOGO = `data:image/png;base64,${'A'.repeat(20_000)}`;

test('a coin: its logo, link and description are kept by cardafin and shown by the explorer; only its maker edits them', async () => {
  const { net, chain, tokens, session, mallory, sign } = await setup();
  const q = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', ticker: 'alc', decimals: 2, quantity: '100000', policy: { open: true }, description: 'Points for the shop.', image: LOGO, url: 'https://example.com/alc' });
  const { unit } = await sign(q);

  // The big logo is not written on chain (every byte costs a fee): the chain alone has no picture…
  assert.equal((await net.assetDetail(unit, 1)).image, null);
  assert.ok(q.value.summary.metadataBytes < 400, `metadata is small: ${q.value.summary.metadataBytes}`);
  // …and the explorer and wallets, reading through cardafin, show it.
  const shown = await chain.explorer.assetDetail(unit, 1);
  assert.deepEqual([shown.name, shown.ticker, shown.decimals, shown.image, shown.description, shown.supply], ['Alice Coin', 'ALC', 2, LOGO, 'Points for the shop.', 100_000n]);
  assert.equal((await chain.explorer.assetList()).find((a) => a.unit === unit).image, LOGO);
  assert.equal((await chain.assets.describe([unit])).get(unit).image, LOGO);
  // Everything else in the explorer is untouched.
  assert.equal((await chain.explorer.chainSummary()).kind, 'test');
  assert.ok((await chain.explorer.assetList()).length > 3);

  const mine = (await tokens.list(session)).tokens;
  assert.deepEqual(mine.map((t) => [t.name, t.rule, t.open, t.locked, t.editable, t.url, t.description]), [['Alice Coin', 'open', true, false, true, 'https://example.com/alc', 'Points for the shop.']]);

  // Edited: no transaction. Someone else cannot.
  const refused = await tokens.editDetails(mallory, { unit, description: 'Mine now' });
  assert.equal(refused.ok, false);
  const bad = await tokens.editDetails(session, { unit, url: 'http://not-https.example' });
  assert.equal(bad.ok ? '' : bad.error.details.field, 'url');
  const edited = await tokens.editDetails(session, { unit, description: 'Points for the shop and the café.', ticker: 'alco', image: null });
  assert.ok(edited.ok, edited.ok ? '' : edited.error.message);
  const after = await chain.explorer.assetDetail(unit, 1);
  assert.deepEqual([after.ticker, after.description, after.image, after.decimals], ['ALCO', 'Points for the shop and the café.', null, 2]);

  // More of it: the transaction says again what is kept now, so the chain's own word keeps up.
  const more = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', quantity: '500', policy: { id: q.value.summary.policyId } });
  assert.deepEqual([more.value.summary.ticker, more.value.summary.decimals], ['ALCO', 2]);
  await sign(more);
  const raw = await net.assetDetail(unit, 1);
  assert.deepEqual([raw.ticker, raw.decimals, raw.description, raw.supply], ['ALCO', 2, 'Points for the shop and the café.', 100_500n]);
  const wrong = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', quantity: '5', decimals: 6, policy: { id: q.value.summary.policyId } });
  assert.equal(wrong.ok ? '' : wrong.error.details.field, 'decimals');
});

test('anyone can read a token: who made it, what its policy allows, its supply', async () => {
  const { tokens, session, sign } = await setup();
  const q = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Alice Coin', ticker: 'ALC', quantity: '1000', policy: { open: true } });
  const { unit } = await sign(q);
  const info = await tokens.info(unit);
  assert.deepEqual([info.name, info.ticker, info.kind, info.madeHere, info.madeBy.username, info.fingerprint], ['Alice Coin', 'ALC', 'token', true, 'alice', q.value.summary.fingerprint]);
  assert.deepEqual([info.policy.rule, info.policy.open, info.policy.locked, info.policy.keys.length, info.policy.keysNeeded, info.policy.lockedAfter], ['open', true, false, 1, 1, null]);
  assert.deepEqual([info.chain.supply, info.chain.holderCount, info.chain.mints.length], [1000n, 1, 1]);
  assert.equal(info.cip68, null);

  // A token cardafin did not make: the chain's word, and no claim about its policy.
  const seeded = (await tokens.info('8d6d105f4d082313f96af7bf7f94079c511d26e09dda956778bd88f344524950'));
  assert.deepEqual([seeded.name, seeded.madeHere, seeded.madeBy, seeded.policy], ['DRIP', false, null, null]);
  assert.equal(await tokens.info('ab'.repeat(28)), null);
});

test('a collection: several NFTs in one transaction under one policy, each with its own CIP-25 entry', async () => {
  const { net, tokens, session, sign, asked } = await setup();
  const q = await tokens.quoteMint(session, {
    payFrom: stake('alice'), kind: 'collection', name: 'Harbour views', quantity: '1', policy: { open: true },
    items: [{ name: 'Harbour 01', description: 'First light', image: 'ipfs://bafyexamplecid0001' }, { name: 'Harbour 02' }, { name: 'Harbour 03', image: 'https://example.com/h3.png' }],
  });
  assert.ok(q.ok, q.ok ? '' : q.error.message);
  assert.deepEqual([q.value.summary.kind, q.value.summary.collection, q.value.summary.items.map((i) => i.name)], ['nft', 'Harbour views', ['Harbour 01', 'Harbour 02', 'Harbour 03']]);
  assert.equal(new Set(q.value.summary.items.map((i) => i.unit.slice(0, 56))).size, 1, 'one policy');

  // What is about to be signed carries one 721 entry per NFT.
  const tx = decodeTx(Buffer.from(q.value.txHex, 'hex'));
  assert.ok(tx.ok);
  const meta = decodeAuxiliaryData(tx.value.auxData);
  const first = readCip25(meta.value.get(721), q.value.summary.policyId, hex(new TextEncoder().encode('Harbour 01')), 'Harbour 01');
  assert.deepEqual([first.name, first.description, first.image, first.fields.collection], ['Harbour 01', 'First light', 'ipfs://bafyexamplecid0001', 'Harbour views']);
  const drawn = readCip25(meta.value.get(721), q.value.summary.policyId, hex(new TextEncoder().encode('Harbour 02')), 'Harbour 02');
  assert.match(drawn.image, /^data:image\/svg\+xml;base64,/, 'a picture is drawn when none is given');
  assert.equal(drawn.mediaType, 'image/svg+xml');

  const done = await sign(q);
  assert.equal(done.units.length, 3);
  assert.deepEqual(asked.at(-1).mint.map((m) => [m.name, m.quantity]).sort(), [['Harbour 01', '1'], ['Harbour 02', '1'], ['Harbour 03', '1']], 'the wallet shows all three');
  for (const unit of done.units) {
    const a = await net.assetDetail(unit, 2);
    assert.deepEqual([a.kind, a.supply], ['nft', 1n]);
  }
  const mine = (await tokens.list(session)).tokens;
  assert.deepEqual(mine.map((t) => [t.name, t.kind, t.supply, t.collection, t.editable]), [['Harbour 01', 'nft', '1', 'Harbour views', false], ['Harbour 02', 'nft', '1', 'Harbour views', false], ['Harbour 03', 'nft', '1', 'Harbour views', false]]);

  // One of a kind: none of them again. One more under the same open policy is fine; one can be destroyed.
  const twin = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'collection', name: 'Harbour views', quantity: '1', policy: { id: q.value.summary.policyId }, items: [{ name: 'Harbour 04' }, { name: 'Harbour 02' }] });
  assert.equal(twin.ok ? '' : twin.error.details.reason, 'exists');
  await sign(await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Harbour 04', quantity: '1', policy: { id: q.value.summary.policyId } }));
  await sign(await tokens.quoteBurn(session, { unit: done.units[1], quantity: '1', payFrom: stake('alice') }));
  assert.deepEqual((await tokens.list(session)).tokens.map((t) => [t.name, t.supply]), [['Harbour 01', '1'], ['Harbour 02', '0'], ['Harbour 03', '1'], ['Harbour 04', '1']]);
  // Its details are on chain: they stay as made.
  const fixed = await tokens.editDetails(session, { unit: done.units[0], description: 'Changed' });
  assert.equal(fixed.ok ? '' : fixed.error.details.reason, 'fixed');
});

test('a collection refuses: none, too many, a name twice, pictures too big for one transaction', async () => {
  const { tokens, session } = await setup();
  const base = { payFrom: stake('alice'), kind: 'collection', name: 'Set', quantity: '1', policy: { open: true } };
  assert.equal((await tokens.quoteMint(session, { ...base, items: [] })).ok, false);
  assert.equal((await tokens.quoteMint(session, { ...base, items: Array.from({ length: MAX_COLLECTION + 1 }, (_, i) => ({ name: `N${i}` })) })).ok, false);
  assert.equal((await tokens.quoteMint(session, { ...base, items: [{ name: 'Same' }, { name: 'Same' }] })).ok, false);
  const big = `data:image/png;base64,${'A'.repeat(5_000)}`;
  const heavy = await tokens.quoteMint(session, { ...base, items: [{ name: 'A', image: big }, { name: 'B', image: big }, { name: 'C', image: big }] });
  assert.equal(heavy.ok ? '' : heavy.error.details.reason, 'too-big');
  const tooBigForChain = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Big', quantity: '1', policy: { open: true }, image: `data:image/png;base64,${'A'.repeat(20_000)}` });
  assert.equal(tooBigForChain.ok ? '' : tooBigForChain.error.details.field, 'image');
});

test('"fixed for good after…": more can be made and destroyed until then; after it, never — and everyone can see that', async () => {
  const { tokens, session, sign, advance } = await setup();
  const lockAfter = Date.now() + 20 * 60 * 1000;
  const q = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Dated', quantity: '1000', policy: { lockAfter } });
  const { unit } = await sign(q);
  await sign(await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Dated', quantity: '500', policy: { id: q.value.summary.policyId } }));
  await sign(await tokens.quoteBurn(session, { unit, quantity: '200', payFrom: stake('alice') }));
  const before = (await tokens.list(session)).tokens[0];
  assert.deepEqual([before.supply, before.rule, before.open, before.locked], ['1300', 'dated', true, false]);
  assert.equal((await tokens.info(unit)).policy.locked, false);

  advance(21 * 60 * 1000);
  const after = (await tokens.list(session)).tokens[0];
  assert.deepEqual([after.supply, after.rule, after.open, after.locked], ['1300', 'dated', false, true]);
  const pub = (await tokens.info(unit)).policy;
  assert.deepEqual([pub.rule, pub.open, pub.locked], ['dated', false, true]);
  assert.ok(Math.abs(pub.lockedAfter - lockAfter) < 5_000);
  const more = await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'token', name: 'Dated', quantity: '1', policy: { id: q.value.summary.policyId } });
  assert.equal(more.ok ? '' : more.error.details.reason, 'locked');
});

test('an NFT under { open: true } stays open; under { lockAfter: null } it locks in an hour, as before', async () => {
  const { tokens, session, sign } = await setup();
  await sign(await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Open Art', quantity: '1', policy: { open: true } }));
  await sign(await tokens.quoteMint(session, { payFrom: stake('alice'), kind: 'nft', name: 'Hour Art', quantity: '1', policy: { lockAfter: null } }));
  assert.deepEqual((await tokens.list(session)).tokens.map((t) => [t.name, t.rule, t.lockedAfter === null]), [['Open Art', 'open', true], ['Hour Art', 'dated', false]]);
});

test('CIP-68: a token named that way is read with what its reference token says', async () => {
  const { net, tokens } = await setup();
  const policy = '11'.repeat(28);
  const name = hex(new TextEncoder().encode('Plot7'));
  const user = `${policy}000de140${name}`;
  const reference = `${policy}000643b0${name}`;
  net.registerAsset({ unit: reference, policyId: policy, assetNameHex: `000643b0${name}`, name: 'Plot 7, Harbour Road', ticker: null, decimals: 0, kind: 'nft', image: 'ipfs://bafyexamplecid0007', description: 'A plot by the harbour.' });
  net.registerAsset({ unit: user, policyId: policy, assetNameHex: `000de140${name}`, name: 'ignored', ticker: null, decimals: 0, kind: 'nft', image: null, description: null });
  const info = await tokens.info(user);
  assert.deepEqual([info.cip68.label, info.cip68.kind, info.cip68.referenceUnit], [222, 'nft', reference]);
  assert.deepEqual([info.name, info.description, info.image], ['Plot 7, Harbour Road', 'A plot by the harbour.', 'ipfs://bafyexamplecid0007']);
  // No reference token known: the label is still told, and the name is read without it.
  const lone = `${'22'.repeat(28)}0014df10${name}`;
  net.registerAsset({ unit: lone, policyId: '22'.repeat(28), assetNameHex: `0014df10${name}`, name: '', ticker: null, decimals: 0, kind: 'token', image: null, description: null });
  const alone = await tokens.info(lone);
  assert.deepEqual([alone.cip68.kind, alone.cip68.reference], ['coin', null]);
});

test('your own sorting: aside or kept, remembered per person', async () => {
  const { tokens, session, mallory } = await setup();
  const unit = '8d6d105f4d082313f96af7bf7f94079c511d26e09dda956778bd88f344524950';
  assert.ok((await tokens.setShelf(session, unit, true)).ok);
  assert.deepEqual((await tokens.list(session)).shelf, { [unit]: true });
  assert.ok((await tokens.setShelf(session, unit, false)).ok);
  assert.deepEqual((await tokens.list(session)).shelf, { [unit]: false });
  assert.deepEqual((await tokens.list(mallory)).shelf, {});
  assert.equal((await tokens.setShelf(session, 'not-a-unit', true)).ok, false);
});
