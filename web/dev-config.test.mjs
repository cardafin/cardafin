// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The pages' one question, "is this the dev console?": only an answer that
// says `dev: true` switches anything on, and it is asked once a page.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { DEV_TOOLS_PATH, devAnswer, devConfig } from './dev-config.mjs';

const win = (answer) => {
  const w = { asked: [], fetch: async (path) => { w.asked.push(path); return answer(); } };
  return w;
};
const json = (body, status = 200) => () => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

test('the file a published server answers with says "no dev tools", and carries nothing else', async () => {
  const published = JSON.parse(await readFile(new URL(`.${DEV_TOOLS_PATH}`, import.meta.url), 'utf8'));
  assert.deepEqual(published, { dev: false });
  assert.equal(devAnswer(published), null);
  assert.equal(await devConfig(win(json(published))), null);
});

test('only an answer that says dev: true counts', async () => {
  const dev = { dev: true, network: 'Preview', emailCode: '111111', apiKey: 'dev-key' };
  assert.deepEqual(await devConfig(win(json(dev))), dev);
  for (const not of [{}, { dev: false }, { dev: 'true' }, { dev: 1 }, { network: 'Preview', emailCode: '111111' }, [], [{ dev: true }], null, 'true', 0]) {
    assert.equal(devAnswer(not), null, JSON.stringify(not));
    assert.equal(await devConfig(win(json(not))), null, JSON.stringify(not));
  }
  // Not found, a server error, a page of HTML, no network: not dev.
  assert.equal(await devConfig(win(json(dev, 404))), null, 'a dev answer with a 404 is still no');
  assert.equal(await devConfig(win(json(dev, 500))), null);
  assert.equal(await devConfig(win(json('<!doctype html><title>Not found</title>'))), null);
  assert.equal(await devConfig(win(() => { throw new Error('offline'); })), null);
});

test('asked once a page, however many parts of the page ask', async () => {
  const page = win(json({ dev: true, network: 'Preview' }));
  const answers = await Promise.all([devConfig(page), devConfig(page), devConfig(page)]);
  assert.deepEqual(page.asked, [DEV_TOOLS_PATH]);
  assert.equal(answers[0], answers[2]);
  const other = win(json({ dev: false }));
  assert.equal(await devConfig(other), null, 'another page asks for itself');
});
