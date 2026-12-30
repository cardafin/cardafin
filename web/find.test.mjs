// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Pay or find": what each kind of thing typed offers, and what it says when nobody is found.

import assert from 'node:assert/strict';
import test from 'node:test';

import { findResults, matchKnown, readPay } from './find.mjs';

const known = [{ username: 'judy', name: 'Judy from the café' }, { username: 'ben', displayName: 'Ben Okafor' }];
const everyone = ['ben', 'benita', 'judy', 'frankie'];
const asked = [];
const ctx = {
  signedIn: true,
  known,
  // The server's rule (GET /v1/accounts/payees): people you know by any part of a name, from two letters; anybody
  // else by how their @name begins, from three letters, or by the whole @name. Each says whether it can be paid.
  payees: async (q) => {
    asked.push(q);
    const mine = known.filter((p) => [p.username, p.name, p.displayName].filter(Boolean).some((s) => s.toLowerCase().includes(q))).map((p) => ({ ...p, canPay: p.username !== 'judy' || !ctx.judyPaused, why: p.username === 'judy' && ctx.judyPaused ? '@judy is not taking payments right now' : null }));
    const rest = /^[a-z0-9_]+$/.test(q) ? everyone.filter((u) => (q.length >= 3 ? u.startsWith(q) : u === q) && !known.some((k) => k.username === u)).map((username) => ({ username, displayName: null, canPay: true, why: null })) : [];
    const you = q === 'maya' ? { username: 'maya', message: 'That is you. To move money between your own accounts, use Move.' } : null;
    return { kind: 'username', known: mine, others: rest, people: [...mine, ...rest], you, limited: null };
  },
  tokens: [{ unit: 'u1', ticker: 'DRIP', name: 'Drip Coffee points', label: 'DRIP' }, { unit: 'u2', name: 'IvanArt01', label: 'IvanArt01' }],
  adaText: '₳9,932.75',
  places: [{ label: 'Contracts', href: '/contracts' }, { label: 'Help', href: '/help' }, { label: 'People', href: '/address-book' }],
};
const titles = async (text, c = ctx) => (await findResults(text, c)).map((r) => `${r.group}: ${r.title}`);

test('an amount after the name is read with it', () => {
  assert.deepEqual(readPay('@ben 25'), { who: '@ben', amount: '25' });
  assert.deepEqual(readPay('@ben'), { who: '@ben' });
});

test('people you know are found by any part of their @name or the name you gave them, from the first letter', async () => {
  assert.deepEqual(matchKnown(known, 'caf').map((p) => p.username), ['judy']);
  assert.deepEqual(matchKnown(known, 'en').map((p) => p.username), ['ben'], 'the middle of a name');
  assert.deepEqual(await titles('j'), ['People you know: Pay @judy']);
  assert.deepEqual(await titles('okaf'), ['People you know: Pay @ben', 'On the network: Search the network for “okaf”']);
});

test('people you know are found with spaces too; one who cannot be paid says why and is not a link; your own name says so', async () => {
  assert.deepEqual(await titles('Ben Okafor'), ['People you know: Pay @ben', 'On the network: Search the network for “Ben Okafor”']);
  assert.deepEqual(await titles('the café'), ['People you know: Pay @judy', 'On the network: Search the network for “the café”']);
  ctx.judyPaused = true;
  const paused = await findResults('@judy', ctx);
  assert.deepEqual(paused.map((r) => [r.group, r.title, r.href]), [['People you know', '@judy is not taking payments right now', undefined]]);
  ctx.judyPaused = false;
  assert.deepEqual(await titles('@maya'), ['People: That is you. To move money between your own accounts, use Move.']);
});

test('others are found by how their @name begins, from three letters (or the whole name), and never twice', async () => {
  assert.deepEqual(await titles('be'), ['People you know: Pay @ben']);
  assert.deepEqual(await titles('ben'), ['People you know: Pay @ben', 'Others on cardafin: Pay @benita', 'On the network: Search the network for “ben”']);
  assert.deepEqual(await titles('@fra'), ['Others on cardafin: Pay @frankie']);
  assert.deepEqual(await titles('FRANKIE 12.5'), ['Others on cardafin: Pay ₳12.5 to @frankie', 'On the network: Search the network for “FRANKIE 12.5”']);
  assert.match((await findResults('@fra 3', ctx))[0].href, /^\/send\?to=%40frankie&amount=3$/);
});

test('nobody found: it says so, and says how names are found', async () => {
  assert.deepEqual(await titles('@zed'), ['People: No one called @zed on cardafin. Names are found by how they begin: type the whole @name, or pay by email or address.']);
  assert.deepEqual(await titles('@'), ['People: Type a @name. People you know are found from the first letter.']);
  assert.deepEqual(await titles('z'), ['People: Keep typing. Others on cardafin are found from three letters of their @name.']);
  assert.deepEqual(await titles('ze'), ['People: Keep typing. Others on cardafin are found from three letters of their @name.']);
  assert.deepEqual(await titles('nobodyhere'), [
    'People: No one called @nobodyhere on cardafin. Names are found by how they begin: type the whole @name, or pay by email or address.',
    'On the network: Search the network for “nobodyhere”']);
  // A token or a page was meant: no word about people.
  assert.deepEqual(await titles('drip'), ['Tokens: DRIP', 'On the network: Search the network for “drip”']);
});

test('tokens, ADA and pages', async () => {
  assert.deepEqual(await titles('ada'), ['Tokens: ADA', 'On the network: Search the network for “ada”']);
  assert.deepEqual(await titles('ivan'), ['Tokens: IvanArt01', 'On the network: Search the network for “ivan”']);
  assert.deepEqual(await titles('contracts'), ['Pages: Contracts', 'On the network: Search the network for “contracts”']);
  assert.deepEqual(await titles('hel'), ['Pages: Help', 'On the network: Search the network for “hel”']);
  assert.deepEqual(await titles('@hel'), ['People: No one called @hel on cardafin. Names are found by how they begin: type the whole @name, or pay by email or address.'], '“@” means a person, not a page');
});

test('an email, an address, a transaction', async () => {
  const before = asked.length;
  assert.deepEqual(await titles('judy@example.com'), ['Pay by email: Pay judy@example.com']);
  assert.equal(asked.length, before, 'nobody is looked up by email while it is typed');
  const address = `addr_test1${'q'.repeat(40)}`;
  assert.deepEqual(await titles(address), ['This address: Pay this address', 'This address: See this address on the network']);
  assert.deepEqual(await titles('ab'.repeat(32)), ['On the network: Look up this transaction']);
  assert.deepEqual(await titles('addr_test1qqnd5e'), ['This address: That is the start of an address. Paste the whole address to pay it or to look it up.'], 'half an address is not a name');
});

test('signed out: only the network, and no names are looked up', async () => {
  const out = { ...ctx, signedIn: false };
  const before = asked.length;
  assert.deepEqual(await titles('be', out), ['On the network: Paste an address or a transaction, or type three letters of a token or a pool.']);
  assert.deepEqual(await titles('contracts', out), ['Pages: Contracts', 'On the network: Search the network for “contracts”']);
  assert.equal(asked.length, before);
});
