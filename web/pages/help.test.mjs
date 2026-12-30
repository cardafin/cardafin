// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Help must stay easy: short sentences, plain words up front, technical words
// only under "More detail", a picture that exists, and every older link alive.

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';

import { CONTRACT_KINDS, GROUPS, KNOW, PICS, TOPICS, TOUR, search, topicFor } from './help.mjs';
import { CONTRACT_IDS, LINES, PICTURES } from '../living-world.mjs';
import { DIAGRAMS } from '../diagrams.mjs';

const plain = (v) => (Array.isArray(v) ? v.map((p) => (Array.isArray(p) ? p[0] : p)).join('') : String(v ?? ''));
const sentences = (text) => plain(text).split(/(?<=[.?!])\s+/).filter(Boolean);
const words = (s) => s.split(/\s+/).filter(Boolean).length;
/** Words a new person does not know: they belong under "More detail". */
const TECHNICAL = /\b(utxos?|derivation|polic(y|ies) ids?|epochs?|lovelace|cip-?30|stake keys?|public keys?|hash(es)?|scripts?|plutus|mempool|oauth|webhooks?|bech32|mint(ing|ed)?|burn(ing|ed)?|gap limit|enterprise|base address|extension)\b/i;

test('the groups are the ones a person looks for, in order', () => {
  assert.deepEqual(GROUPS.map((g) => g.label), ['Start here', 'Money in and out', 'Your wallet and safety', 'Tokens', 'Contracts', 'For websites', 'Advanced']);
});

test('every answer that was there is still there, under its id or an older anchor', () => {
  const before = ['begin', 'sign-in', 'get-wallet', 'which-wallets', 'phrase', 'inside', 'tree', 'missing', 'twenty', 'watched', 'only-watched', 'balance', 'change', 'locked', 'convert',
    'addresses', 'base', 'enterprise', 'privacy', 'staking', 'stake', 'rewards', 'send', 'receive', 'notifications', 'tokens', 'make-token', 'contracts', 'websites', 'widgets', 'networks', 'faq'];
  for (const anchor of before) assert.ok(topicFor(`#${anchor}`), `#${anchor}`);
  assert.ok(topicFor('safety'), 'the new answer about staying safe');
  assert.equal(topicFor(''), undefined, 'no anchor is the tour');
  assert.equal(topicFor('#no-such'), undefined);
});

test('an answer is one sentence, at most three points, and more detail folded away', () => {
  for (const t of TOPICS) {
    assert.equal(sentences(t.short).length, 1, `${t.id}: the short answer is one sentence`);
    assert.ok((t.points ?? []).length <= 3, `${t.id}: at most three points`);
    assert.ok(t.more?.length, `${t.id}: has more detail`);
    if (t.diagram) assert.ok(DIAGRAMS[t.diagram], `${t.id}: its picture ${t.diagram} exists`);
    if (t.go) assert.match(t.go[1], /^\/[a-z]/, `${t.id}: its link goes into the product`);
  }
});

test('no sentence is longer than about 20 words, anywhere', () => {
  const long = [];
  const check = (where, text) => { for (const s of sentences(text)) if (words(s) > 20) long.push(`${where}: ${words(s)} words: ${s}`); };
  for (const t of TOPICS) {
    check(t.id, t.short);
    for (const p of t.points ?? []) check(t.id, p);
    for (const [, body] of t.more ?? []) check(`${t.id} (more)`, body);
  }
  for (const step of TOUR) for (const line of LINES[step.pic]) check(`tour: ${step.title}`, line);
  for (const k of KNOW) check(`good to know: ${k.title}`, k.line);
  assert.deepEqual(long, []);
});

test('technical words appear only under "More detail"', () => {
  const found = [];
  const check = (where, text) => { const m = TECHNICAL.exec(plain(text)); if (m) found.push(`${where}: “${m[0]}”`); };
  for (const t of TOPICS) {
    check(t.id, t.q);
    check(t.id, t.short);
    for (const p of t.points ?? []) check(t.id, p);
  }
  for (const step of TOUR) { check(`tour: ${step.title}`, step.title); for (const line of LINES[step.pic]) check(`tour: ${step.title}`, line); }
  for (const k of KNOW) { check(`good to know: ${k.title}`, k.title); check(`good to know: ${k.title}`, k.line); }
  assert.deepEqual(found, []);
});

test('the tour is six living pictures, each told in three short lines, with a thing to do and an answer behind it', () => {
  assert.equal(TOUR.length, 6);
  for (const step of TOUR) {
    assert.ok(PICTURES.includes(step.pic), `${step.title}: its picture ${step.pic} exists`);
    assert.equal(LINES[step.pic].length, 3, `${step.title}: three lines`);
    for (const line of LINES[step.pic]) assert.ok(sentences(line).length <= 2 && words(line) <= 10, `${step.title}: “${line}” is short`);
    assert.match(step.go[1], /^\//);
    assert.ok(topicFor(step.more), `${step.title}: “Tell me more” lands on ${step.more}`);
  }
});

test('good to know: eight small pictures, each opening an answer that exists', () => {
  assert.equal(KNOW.length, 8);
  for (const k of KNOW) {
    assert.ok(PICTURES.includes(k.pic), `${k.title}: its picture ${k.pic} exists`);
    assert.ok(topicFor(k.to), `${k.title}: opens ${k.to}`);
    assert.ok(words(k.line) <= 10, `${k.title}: a few words`);
  }
  for (const [id, pic] of Object.entries(PICS)) {
    assert.ok(topicFor(id), `the answer ${id} exists`);
    assert.ok(PICTURES.includes(pic), `its picture ${pic} exists`);
  }
  assert.equal(new Set(Object.values(PICS)).size, PICTURES.length, 'every picture is used, each for one answer');
});

test('the answer about staying safe says the five things', () => {
  const t = topicFor('safety');
  const all = [t.short, ...t.points.map(plain), ...t.more.map(([a, b]) => `${a} ${plain(b)}`)].join(' ');
  for (const must of [/never share your 24 words/i, /never asks for your 24 words/i, /address in your wallet window, not the name/i, /made up/i, /cannot be undone/i]) assert.match(all, must);
});

test('every one of the six contracts has its living picture', () => {
  assert.equal(CONTRACT_KINDS.length, 6);
  assert.deepEqual(CONTRACT_KINDS.map((k) => k.kind), [...CONTRACT_IDS]);
  for (const k of CONTRACT_KINDS) assert.ok(DIAGRAMS[`contract-${k.kind}`], `${k.kind}: the plain drawing is kept too`);
});

test('search finds a question by a word in it, in its answer, or in its other words', () => {
  assert.equal(search('').length, TOPICS.length);
  assert.equal(search('staking')[0].id, 'staking');
  assert.ok(search('scam').some((t) => t.id === 'safety'), 'by another word for it');
  assert.ok(search('24 words').some((t) => t.id === 'phrase'));
  assert.ok(search('FEE').some((t) => t.id === 'send'), 'capitals do not matter');
  assert.ok(search('utxo').some((t) => t.id === 'change'), 'a word from “More detail”');
  assert.deepEqual(search('zzzz'), []);
});

test('every “?” in the product opens an answer that exists', async () => {
  const missing = [];
  let seen = 0;
  for (const dir of ['web', 'web/pages']) {
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.mjs') || file.endsWith('.test.mjs')) continue;
      const text = await readFile(`${dir}/${file}`, 'utf8');
      for (const m of text.matchAll(/\bhelpLink\('([\w-]+)'/g)) { seen += 1; if (!topicFor(m[1])) missing.push(`${dir}/${file} → ${m[1]}`); }
    }
  }
  assert.deepEqual(missing, []);
  assert.ok(seen >= 5, `the product asks for help in at least five places (found ${seen})`);
});
