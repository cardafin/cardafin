// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from 'node:assert/strict';
import test from 'node:test';

import { connect, disconnect, forgetWallet, grantKeys, hasKeys, isConnected, list, nameList, normaliseOrigin } from '../lib/permissions.js';
import { defaults } from '../lib/storage.js';

const A = 'http://localhost:8787';
const B = 'https://b.example';

function state() {
  return { ...defaults(), wallets: [{ id: 'w2', name: 'web wallet 2' }, { id: 'bob', name: 'Bob' }, { id: 'erin', name: 'Erin' }, { id: 'grace', name: 'Grace' }], activeWalletId: 'erin' };
}

test('an origin is scheme, host and port: nothing else is a website', () => {
  assert.equal(normaliseOrigin('https://a.example/path?q#h'), 'https://a.example');
  assert.equal(normaliseOrigin('http://localhost:8787'), 'http://localhost:8787');
  assert.equal(normaliseOrigin('http://127.0.0.1:3000/x'), 'http://127.0.0.1:3000');
  for (const bad of ['chrome-extension://abc', 'file:///etc/passwd', 'null', '', undefined, 'javascript:alert(1)', 'http://a.example', 'http://192.168.1.4:8080', 'https://user:pw@a.example']) assert.equal(normaliseOrigin(bad), undefined, String(bad));
});

test('a site is let in to one wallet on one network; another wallet or network has to be asked for', () => {
  const s = state();
  connect(s, A, 'bob', 'dev', {}, 10);
  assert.equal(isConnected(s, A, 'bob', 'dev'), true);
  assert.equal(isConnected(s, A, 'erin', 'dev'), false);
  assert.equal(isConnected(s, A, 'bob', 'preprod'), false);
  assert.equal(isConnected(s, B, 'bob', 'dev'), false);
  connect(s, A, 'bob', 'preprod', {}, 20);
  assert.deepEqual(s.sites[A].wallets.bob, { at: 10, used: 20, networks: ['dev', 'preprod'], account: null, level: 'sign', keys: false, limit: null });
});

test('the account keys are a separate yes, per wallet, and stay once given', () => {
  const s = state();
  connect(s, A, 'bob', 'dev', { keys: true });
  connect(s, A, 'erin', 'dev');
  assert.equal(hasKeys(s, A, 'bob'), true);
  assert.equal(hasKeys(s, A, 'erin'), false);
  connect(s, A, 'bob', 'dev');
  assert.equal(hasKeys(s, A, 'bob'), true);
  grantKeys(s, A, 'erin');
  assert.equal(hasKeys(s, A, 'erin'), true);
  grantKeys(s, B, 'erin');
  assert.equal(hasKeys(s, B, 'erin'), false, 'keys without a connection are nothing');
});

test('disconnect forgets the site; removing a wallet forgets it everywhere', () => {
  const s = state();
  connect(s, A, 'bob', 'dev');
  connect(s, A, 'erin', 'dev');
  connect(s, B, 'erin', 'dev');
  forgetWallet(s, 'erin');
  assert.deepEqual(Object.keys(s.sites), [A]);
  assert.deepEqual(Object.keys(s.sites[A].wallets), ['bob']);
  disconnect(s, A);
  assert.deepEqual(s.sites, {});
  s.sites[A] = { wallets: { gone: { at: 1, networks: ['dev'], keys: true } } };
  assert.equal(isConnected(s, A, 'gone', 'dev'), false, 'a wallet that is no longer here');
});

test('the Websites list says, in words, whether it is connected and what it sees', () => {
  const s = state();
  for (const id of ['w2', 'bob', 'grace']) connect(s, A, id, 'dev', { keys: true }, 1);
  connect(s, B, 'erin', 'dev', {}, 2);
  connect(s, B, 'grace', 'dev', { keys: true }, 3);
  assert.deepEqual(list(s).map((x) => [x.origin, x.connected, x.sees]), [
    [A, false, 'Sees everything in web wallet 2, Bob and 1 more'],
    [B, true, 'Sees everything in Grace. Sees Erin'],
  ]);
  assert.equal(list(s, 'bob')[0].connected, true);
  assert.equal(nameList(['Grace', 'Workshop (big)']), 'Grace and Workshop (big)');
  assert.equal(nameList(['web wallet 2', 'Bob', 'a', 'b', 'c', 'd']), 'web wallet 2, Bob and 4 more');
});
