// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from 'node:test';
import assert from 'node:assert/strict';

import { buttonSnippet, domainFrom, nodeSnippet, originOf, seesText, widgetSnippet } from './apps-parts.mjs';

test('what a website sees, in a sentence', () => {
  assert.equal(seesText(['openid']), 'Sees a number that stands for you, and nothing else.');
  assert.equal(seesText(['openid', 'profile'], { username: '@abcc' }), 'Sees your username @abcc.');
  assert.equal(seesText(['openid', 'profile', 'email'], { username: '@abcc' }), 'Sees your username @abcc and your email.');
  assert.equal(seesText(['openid', 'profile', 'email', 'wallet'], { username: '@abcc', wallet: 'Pocket (small)' }), 'Sees your username @abcc, your email and the address of Pocket (small), and so what is in it.');
  assert.equal(seesText(['openid', 'wallet']), 'Sees the address of one wallet, and so what is in it.');
});

test('the domain a setup page is for', () => {
  assert.equal(domainFrom('/apps/yours/plotmap.com'), 'plotmap.com');
  assert.equal(domainFrom('/apps/yours/localhost:8809'), 'localhost:8809');
  assert.equal(domainFrom('/apps/yours'), null);
  assert.equal(domainFrom('/apps/yours/Plotmap.com/extra'), null);
  assert.equal(originOf('plotmap.com'), 'https://plotmap.com');
  assert.equal(originOf('localhost:8809'), 'http://localhost:8809');
});

test('the lines to copy name this cardafin and this website', () => {
  const live = nodeSnippet({ issuer: 'https://cardafin.com', redirectUri: 'https://plotmap.com/signin/cardafin/back' });
  assert.ok(live.includes("new URL('https://cardafin.com'), CARDAFIN_ID, CARDAFIN_SECRET);"));
  assert.ok(live.includes("redirect_uri: 'https://plotmap.com/signin/cardafin/back',"));
  assert.ok(live.includes("code_challenge_method: 'S256'"));
  assert.ok(!live.includes('allowInsecureRequests'), 'only a cardafin on plain http needs that');
  assert.ok(nodeSnippet({ issuer: 'http://localhost:8787', redirectUri: 'http://localhost:3000/back' }).includes('allowInsecureRequests'));
  assert.ok(buttonSnippet().startsWith('<a class="with-cardafin" href="/signin/cardafin">'));
  const widgets = widgetSnippet({ issuer: 'https://cardafin.com', clientId: 'cfw_example', username: 'shop', redirectUri: 'https://plotmap.com/back' });
  assert.ok(widgets.includes('<script src="https://cardafin.com/widgets.js" async></script>'));
  assert.ok(widgets.includes('<cardafin-pay to="@shop"'));
  assert.ok(!/cfk_|cfa_|cfh_/.test(live + widgets), 'no secret is ever in a snippet');
});
