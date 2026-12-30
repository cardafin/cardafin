// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Who is asking: what the wallet works out from a site's name alone, before a
// person is asked to trust it.

import assert from 'node:assert/strict';
import test from 'node:test';

import { OWN_DOMAINS, assessSite, editDistance, lookalikeOf, normaliseOrigin, punycodeDecode, skeleton, unicodeHost } from '../lib/origins.js';

test('an origin the wallet talks to: https, or http on this computer; nothing with a user name in it', () => {
  assert.equal(normaliseOrigin('https://App.Example:443/path?x#y'), 'https://app.example');
  assert.equal(normaliseOrigin('https://a.example:8443'), 'https://a.example:8443');
  assert.equal(normaliseOrigin('http://localhost:8787/x'), 'http://localhost:8787');
  assert.equal(normaliseOrigin('http://127.0.0.1'), 'http://127.0.0.1');
  for (const bad of ['http://a.example', 'http://10.0.0.2', 'http://localhost.evil.example', 'https://u:p@a.example', 'ftp://a.example', 'chrome-extension://x', 'data:text/html,hi', 'null', '', null, undefined, 42, 'https://']) {
    assert.equal(normaliseOrigin(bad), undefined, String(bad));
  }
});

test('punycode (RFC 3492): the known answers, and nonsense is not decoded', () => {
  // RFC 3492 §7.1 and the usual examples.
  assert.equal(punycodeDecode('mnchen-3ya'), 'münchen');
  assert.equal(punycodeDecode('bcher-kva'), 'bücher');
  assert.equal(punycodeDecode('80ak6aa92e'), 'аррӏе', 'the well-known look-alike of "apple", in Cyrillic');
  assert.equal(punycodeDecode('egbpdaj6bu4bxfgehfvwxn'), 'ليهمابتكلموشعربي؟', 'RFC 3492 (A) Arabic');
  assert.equal(punycodeDecode('ihqwcrb4cv8a8dqg056pqjye'), '他们为什么不说中文', 'RFC 3492 (B) Chinese');
  assert.equal(punycodeDecode('Hello-Another-Way--fc4qua05auwb3674vfr0b'), 'Hello-Another-Way-それぞれの場所', 'RFC 3492 (N)');
  for (const bad of ['!!!', 'a-é', '99999999999999999999']) assert.equal(punycodeDecode(bad), undefined, bad);
  assert.deepEqual(unicodeHost('xn--mnchen-3ya.example'), { unicode: 'münchen.example', idn: true });
  assert.deepEqual(unicodeHost('plain.example'), { unicode: 'plain.example', idn: false });
});

test('edit distance counts adds, drops, changes and swapped neighbours, and stops counting past the limit', () => {
  assert.equal(editDistance('cardafin', 'cardafin'), 0);
  assert.equal(editDistance('cardafin', 'cardaffin'), 1);
  assert.equal(editDistance('cardafin', 'cardfin'), 1);
  assert.equal(editDistance('cardafin', 'cardafim'), 1);
  assert.equal(editDistance('cardafin', 'cardafni'), 1, 'two neighbours swapped is one slip of the fingers');
  assert.equal(editDistance('cardafin', 'kardafim'), 2);
  assert.equal(editDistance('cardafin', 'something'), 3, 'more than two: not counted further');
  assert.equal(editDistance('', 'ab'), 2);
});

test('a look-alike: the same letters in another alphabet, one or two letters off, or the real name borrowed inside another', () => {
  assert.equal(lookalikeOf('cardafin.com', 'cardafin.com'), null);
  assert.equal(lookalikeOf('www.cardafin.com', 'cardafin.com'), null);
  assert.equal(lookalikeOf('app.cardafin.com', 'cardafin.com'), null, 'a subdomain of the real site is the real site');
  assert.equal(lookalikeOf('example.org', 'cardafin.com'), null);
  assert.equal(lookalikeOf('cardano.org', 'cardafin.com'), null, 'a different name is a different name');
  // "саrdаfin.com" with Cyrillic с and а, as its punycode.
  const cyrillic = new URL('https://саrdаfin.com').hostname;
  assert.match(cyrillic, /^xn--/);
  assert.deepEqual(lookalikeOf(cyrillic, 'cardafin.com'), { of: 'cardafin.com', distance: 0, why: 'homograph' });
  assert.equal(lookalikeOf(new URL('https://cardaf\u0131n.com').hostname, 'cardafin.com').why, 'homograph', 'a dotless i');
  assert.equal(lookalikeOf('cardaf1n.com', 'cardafin.com').why, 'edit', 'a digit for a letter');
  assert.equal(lookalikeOf('cardafln.com', 'cardafin.com').why, 'edit');
  assert.equal(lookalikeOf('carclafin.com', 'cardafin.com').why, 'edit');
  assert.deepEqual(lookalikeOf('cardafim.com', 'cardafin.com'), { of: 'cardafin.com', distance: 1, why: 'edit' });
  assert.deepEqual(lookalikeOf('cardaffin.com', 'cardafin.com'), { of: 'cardafin.com', distance: 1, why: 'edit' });
  assert.equal(lookalikeOf('cardafin.co', 'cardafin.com').why, 'edit');
  assert.equal(lookalikeOf('cardafin.com.pay.example', 'cardafin.com').why, 'borrowed');
  assert.equal(lookalikeOf('cardafin-com.app', 'cardafin.com').why, 'borrowed');
  assert.equal(lookalikeOf('secure-cardafin.com', 'cardafin.com').why, 'borrowed');
  // Short names are one letter from many others: no alarm for those.
  assert.equal(lookalikeOf('abd.io', 'abc.io'), null);
  assert.equal(skeleton('Саrdаfin'), 'cardafin');
});

test('what the connect window is told about a site: first time, another alphabet, a look-alike of cardafin or of a site the person uses', () => {
  assert.deepEqual(OWN_DOMAINS, ['cardafin.com']);
  const plain = assessSite('https://dapp.example');
  assert.deepEqual([plain.host, plain.firstTime, plain.idn, plain.lookalike, plain.suspicious, plain.warnings], ['dapp.example', true, null, null, false, []]);
  assert.match(plain.notes.join(' '), /first time/);
  assert.equal(assessSite('https://dapp.example', { seen: { 'https://dapp.example': 5 } }).firstTime, false);
  assert.equal(assessSite('https://dapp.example', { known: ['https://dapp.example'] }).firstTime, false);
  assert.equal(assessSite('https://cardafin.com').suspicious, false);
  const fake = assessSite('https://cardafim.com');
  assert.equal(fake.suspicious, true);
  assert.match(fake.warnings[0], /one letter away from cardafin\.com\. It is not that site\. Check the address bar/);
  // A site one letter from one the person is connected to.
  const near = assessSite('https://minswapp.example', { known: ['https://minswap.example'] });
  assert.deepEqual(near.lookalike, { of: 'minswap.example', distance: 1, why: 'edit' });
  assert.match(near.warnings[0], /a site you use/);
  const idn = assessSite('https://xn--mnchen-3ya.example');
  assert.deepEqual(idn.idn, { unicode: 'münchen.example', ascii: 'xn--mnchen-3ya.example' });
  assert.equal(idn.suspicious, false, 'another alphabet is said, not accused');
  assert.match(idn.notes.join(' '), /not all plain Latin/);
  const local = assessSite('http://localhost:8787', { known: ['https://localhosts.example'] });
  assert.deepEqual([local.local, local.suspicious, local.notes], [true, false, []], 'a developer\'s own server is not judged by its name');
});
