// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the Developers pages share, as pure functions (apps-parts.test.mjs):
// how "what it can see" is worded, and the lines a website's owner copies.

/** What a website sees, in a sentence: "Sees your username @abcc and your email." */
export function seesText(scopes, { username = 'your username', wallet = null } = {}) {
  const parts = [];
  if (scopes.includes('profile')) parts.push(username.startsWith('@') ? `your username ${username}` : 'your username');
  if (scopes.includes('email')) parts.push('your email');
  if (scopes.includes('wallet')) parts.push(wallet ? `the address of ${wallet}, and so what is in it` : 'the address of one wallet, and so what is in it');
  if (parts.length === 0) return 'Sees a number that stands for you, and nothing else.';
  const text = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
  return `Sees ${text}.`;
}

/** "plotmap.com" → "https://plotmap.com"; a website on your own computer is plain http. */
export const originOf = (domain) => `${/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(domain) ? 'http' : 'https'}://${domain}`;

/** The domain a setup page is for: "/apps/yours/plotmap.com" → "plotmap.com"; null on the list page. */
export function domainFrom(pathname) {
  const m = /^\/apps\/yours\/([a-z0-9.-]{1,253}(?::[0-9]{1,5})?)$/.exec(pathname);
  return m ? m[1] : null;
}

/** Step 3, Node.js: the lines for a website's server, with the library openid-client. */
export function nodeSnippet({ issuer, redirectUri }) {
  const insecure = issuer.startsWith('http://');
  return `import * as client from 'openid-client';

const { CARDAFIN_ID, CARDAFIN_SECRET } = process.env;
const cardafin = await client.discovery(
  new URL('${issuer}'), CARDAFIN_ID, CARDAFIN_SECRET${insecure ? `,
  undefined, { execute: [client.allowInsecureRequests] }` : ''});

// Your page /signin/cardafin: send the person to cardafin.
export async function start(session) {
  session.verifier = client.randomPKCECodeVerifier();
  session.state = client.randomState();
  return client.buildAuthorizationUrl(cardafin, {
    redirect_uri: '${redirectUri}',
    scope: 'openid profile',
    state: session.state,
    code_challenge: await client.calculatePKCECodeChallenge(session.verifier),
    code_challenge_method: 'S256',
  });
}

// Your page ${new URL(redirectUri).pathname}: cardafin sent the person back.
export async function back(session, currentUrl) {
  const tokens = await client.authorizationCodeGrant(cardafin, currentUrl, {
    pkceCodeVerifier: session.verifier,
    expectedState: session.state,
    idTokenExpected: true,
  });
  const who = tokens.claims();
  session.user = { id: who.sub, username: who.preferred_username };
}
`;
}

/** The button, as plain HTML and CSS: the same small dark button the widget draws. */
export function buttonSnippet() {
  return `<a class="with-cardafin" href="/signin/cardafin">
  <svg viewBox="0 0 26 26" fill="none" aria-hidden="true">
    <path d="M19 8.2a7.4 7.4 0 1 0 0 9.6" stroke="#9fb4e0" stroke-width="2.6"/>
    <path d="M15.6 10.6a3.6 3.6 0 1 0 0 4.8" stroke="#ffffff" stroke-width="2"/>
  </svg>
  Sign in with Cardafin
</a>

<style>
  .with-cardafin { display: inline-flex; align-items: center; gap: 8px; height: 32px; padding: 0 12px;
    background: #1f242b; color: #fff; border-radius: 6px; font: 500 14px/1 system-ui, sans-serif; text-decoration: none; }
  .with-cardafin svg { width: 16px; height: 16px; }
</style>
`;
}

/** The widgets, as a website's owner copies them. */
export function widgetSnippet({ issuer, clientId, username, redirectUri }) {
  return `<script src="${issuer}/widgets.js" async></script>

<!-- The sign-in button, drawn by cardafin. It sends the person to your page /signin/cardafin. -->
<cardafin-signin client-id="${clientId}" href="/signin/cardafin"></cardafin-signin>

<!-- A pay button. Your page hears "cardafin:paid"; your server gets the callback. -->
<cardafin-pay to="@${username ?? 'you'}" amount="12.5" unit="ADA" note="Order 1042" client-id="${clientId}"></cardafin-pay>

<script>
  document.addEventListener('cardafin:paid', (event) => {
    console.log('paid', event.detail.id, event.detail.txHash);
  });
</script>
<!-- Sign-in comes back to ${redirectUri} -->
`;
}

/** What a website's server does with a callback, in Node.js. */
export function callbackSnippet() {
  return `import { createHmac, timingSafeEqual } from 'node:crypto';

// body: the raw request body, as text. header: the "Cardafin-Signature" header.
export function fromCardafin(body, header, secret = process.env.CARDAFIN_CALLBACK_SECRET) {
  const { t, v1 } = Object.fromEntries(String(header).split(',').map((p) => p.split('=')));
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const want = createHmac('sha256', secret).update(\`\${t}.\${body}\`).digest();
  const got = Buffer.from(v1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}
`;
}

/** Calling the REST API with a key, as a shell line. */
export function apiSnippet({ issuer }) {
  return `curl ${issuer}/api/v1/payments \\
  -H "Authorization: Bearer $CARDAFIN_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "amount": "12.5", "unit": "ADA", "note": "Order 1042" }'
`;
}
