// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// ?next= after signing in: a path on this site, or nothing.

import assert from 'node:assert/strict';
import test from 'node:test';

import { safeNext } from './next.mjs';

const HERE = 'https://cardafin.example';

test('a path on this site is kept, with its query and hash', () => {
  assert.equal(safeNext('/send', HERE), '/send');
  assert.equal(safeNext('/wallet?id=w_1', HERE), '/wallet?id=w_1');
  assert.equal(safeNext('/send?to=%40bob&amount=5', HERE), '/send?to=%40bob&amount=5');
  assert.equal(safeNext('/help#change', HERE), '/help#change');
  assert.equal(safeNext('/apps/yours/plotmap.com', HERE), '/apps/yours/plotmap.com');
  assert.equal(safeNext('/@ajay', HERE), '/@ajay');
});

test('another website is never honoured, however it is spelled', () => {
  for (const bad of [
    'https://evil.example/', 'http://evil.example', '//evil.example', '//evil.example/send', '/\\evil.example', '\\\\evil.example',
    '/\\/evil.example', 'javascript:alert(1)', 'data:text/html,x', 'evil.example', 'send', '', ' /send', '/\t/evil.example', '/send\nx',
    'https://cardafin.example.evil.example/', '///evil.example',
  ]) {
    assert.equal(safeNext(bad, HERE), null, JSON.stringify(bad));
  }
});

test('not a string, too long, or the sign-in page itself: nothing', () => {
  assert.equal(safeNext(null, HERE), null);
  assert.equal(safeNext(undefined, HERE), null);
  assert.equal(safeNext(['/send'], HERE), null);
  assert.equal(safeNext(`/${'a'.repeat(2001)}`, HERE), null);
  assert.equal(safeNext('/signin', HERE), null);
  assert.equal(safeNext('/signin?next=/signin', HERE), null);
  assert.equal(safeNext('/signin.html', HERE), null);
});

test('a path that only looks like it leaves stays here', () => {
  assert.equal(safeNext('/go?to=https://evil.example', HERE), '/go?to=https://evil.example');
  assert.equal(safeNext('/a/../wallets', HERE), '/wallets');
});
