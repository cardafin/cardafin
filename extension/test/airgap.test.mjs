// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Carrying a transaction between two computers as text frames (QR codes or a file).

import assert from 'node:assert/strict';
import test from 'node:test';

import { CHUNK, MAX_PARTS, fromBase64Url, fromFrames, parseCarried, parseFrame, toBase64Url, toFrames } from '../lib/airgap.js';

const bytesOf = (n, seed = 7) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255);

test('base64url: the same bytes come back, for every length, and it agrees with Node', () => {
  for (let n = 0; n < 70; n += 1) {
    const b = bytesOf(n, n);
    const text = toBase64Url(b);
    assert.equal(text, Buffer.from(b).toString('base64url'));
    assert.deepEqual(fromBase64Url(text), b);
  }
  for (const bad of ['a', 'ab=d', 'ab+d', 'ab/d', 'ab d', 12]) assert.throws(() => fromBase64Url(bad));
});

test('frames: kind, part of parts, a check of the whole, the payload; any order, repeats and all, gives the bytes back', () => {
  const tx = bytesOf(900);
  const frames = toFrames('tx', tx);
  assert.equal(frames.length, Math.ceil(Buffer.from(tx).toString('base64url').length / CHUNK));
  assert.ok(frames.length > 1);
  for (const [i, f] of frames.entries()) {
    assert.match(f, new RegExp(`^cardafin:tx:${i + 1}/${frames.length}:[0-9a-f]{8}:[A-Za-z0-9_-]+$`));
    assert.ok(f.length <= CHUNK + 40);
  }
  assert.equal(new Set(frames.map((f) => parseFrame(f).check)).size, 1, 'every part carries the check of the whole');
  const shuffled = [frames[2], frames[0], frames[2], frames[3], frames[1], frames[0]];
  assert.deepEqual(fromFrames(shuffled), { done: true, kind: 'tx', bytes: tx });
  assert.deepEqual(fromFrames([frames[2], frames[0]]), { done: false, kind: 'tx', parts: frames.length, have: [1, 3] });
  assert.deepEqual(toFrames('sig', bytesOf(40)).length, 1);
});

test('frames of two different things are never put together; a changed part is noticed', () => {
  const a = toFrames('tx', bytesOf(900, 1));
  const b = toFrames('tx', bytesOf(900, 2));
  assert.throws(() => fromFrames([a[0], b[1], a[2], a[3]]), /different things/);
  assert.throws(() => fromFrames([a[0], toFrames('sig', bytesOf(30))[0]]), /different things/);
  // Same check claimed, another payload in one part.
  const p = parseFrame(a[1]);
  const forged = `cardafin:tx:${p.part}/${p.parts}:${p.check}:${'A'.repeat(p.payload.length)}`;
  assert.throws(() => fromFrames([a[0], forged, a[2], a[3]]), /do not add up/);
  assert.throws(() => fromFrames([a[0], a[1], forged]), /same number/);
  assert.throws(() => fromFrames([]), /nothing/);
  assert.throws(() => fromFrames(['hello']), /not a cardafin frame/);
});

test('what is not a frame is not read as one', () => {
  for (const bad of ['', 'cardafin:tx:0/1:00000000:AA', 'cardafin:tx:2/1:00000000:AA', 'cardafin:key:1/1:00000000:AA', 'cardafin:tx:1/1:0000000:AA', 'cardafin:tx:1/1:00000000:', 'cardafin:tx:1/1:00000000:A+', `cardafin:tx:1/${MAX_PARTS + 1}:00000000:AA`, 'CARDAFIN:tx:1/1:00000000:AA', 'x cardafin:tx:1/1:00000000:AA y']) {
    assert.equal(parseFrame(bad), null, bad);
  }
  assert.throws(() => toFrames('key', bytesOf(3)));
  assert.throws(() => toFrames('tx', new Uint8Array(0)));
  assert.throws(() => toFrames('tx', bytesOf(200_000)), /too large/);
});

test('pasted text: frames one a line, or plain hex as other tools write it', () => {
  const tx = bytesOf(500);
  assert.deepEqual(parseCarried(toFrames('tx', tx).join('\n')), { done: true, kind: 'tx', bytes: tx });
  assert.deepEqual(parseCarried(`  ${Buffer.from(tx).toString('hex').toUpperCase()}\n`), { done: true, kind: undefined, bytes: tx });
  assert.deepEqual(parseCarried(toFrames('tx', tx)), { done: true, kind: 'tx', bytes: tx });
  assert.throws(() => parseCarried(''), /nothing was pasted/);
  assert.throws(() => parseCarried('abc'), /not a cardafin frame/);
});
