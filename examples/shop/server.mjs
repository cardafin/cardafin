#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A tiny shop that is not cardafin: a separate website on its own port,
// with nothing installed. It shows the three things another website does
// with cardafin:
//
//   1. "Sign in with Cardafin": the authorization-code flow with PKCE, done
//      by hand with fetch so there is nothing to npm install (a real website
//      would use a library such as openid-client; cardafin's setup page
//      shows those lines);
//   2. a pay button: the <cardafin-pay> widget;
//   3. a callback: cardafin POSTs signed events to /hooks/cardafin.
//
//   CARDAFIN_URL=http://localhost:8808 CARDAFIN_ID=cfw_… CARDAFIN_SECRET=cfk_… \
//   CARDAFIN_CALLBACK_SECRET=cfh_… SHOP_PAYEE=@shop node examples/shop/server.mjs
//
// On cardafin: add the website "localhost:8809" under Websites → Your own
// websites, and set its callback to http://localhost:8809/hooks/cardafin.
// Everything it keeps is in memory. Test networks only.

import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import { createServer } from 'node:http';
import process from 'node:process';

const PORT = Number(process.env.SHOP_PORT ?? 8809);
const CARDAFIN = (process.env.CARDAFIN_URL ?? 'http://localhost:8787').replace(/\/+$/, '');
const { CARDAFIN_ID = '', CARDAFIN_SECRET = '', CARDAFIN_CALLBACK_SECRET = '' } = process.env;
const PAYEE = process.env.SHOP_PAYEE ?? '@shop';
const SELF = `http://localhost:${PORT}`;
const REDIRECT_URI = `${SELF}/signin/cardafin/back`;

/** What the shop keeps about one visitor, by the value of their cookie. */
const sessions = new Map();
/** Callbacks received, newest first. */
const events = [];

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function sessionOf(req, res) {
  const id = /(?:^|;\s*)shop_session=([A-Za-z0-9_-]{20,})/.exec(req.headers.cookie ?? '')?.[1];
  if (id && sessions.has(id)) return sessions.get(id);
  const fresh = b64url(randomBytes(24));
  sessions.set(fresh, {});
  res.setHeader('set-cookie', `shop_session=${fresh}; Path=/; HttpOnly; SameSite=Lax`);
  return sessions.get(fresh);
}

async function readBody(req, limit = 64 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

// ---- sign in with cardafin, by hand ------------------------------------

let discovered;
const discovery = async () => (discovered ??= await (await fetch(`${CARDAFIN}/.well-known/openid-configuration`)).json());

/** Check an ID token: signed by one of cardafin's published keys, for us, from it, not run out, our nonce. */
async function checkIdToken(idToken, nonce) {
  const doc = await discovery();
  const [head, body, signature] = idToken.split('.');
  const header = JSON.parse(Buffer.from(head, 'base64url').toString('utf8'));
  if (header.alg !== 'RS256') throw new Error('unexpected signing algorithm');
  const { keys } = await (await fetch(doc.jwks_uri)).json();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error('signed with a key cardafin does not publish');
  if (!verify('sha256', Buffer.from(`${head}.${body}`), createPublicKey({ key: jwk, format: 'jwk' }), Buffer.from(signature, 'base64url'))) throw new Error('bad signature');
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (claims.iss !== doc.issuer) throw new Error('not from cardafin');
  if (claims.aud !== CARDAFIN_ID) throw new Error('not for this website');
  if (claims.exp * 1000 < Date.now()) throw new Error('run out');
  if (claims.nonce !== nonce) throw new Error('not the sign-in this visitor started');
  return claims;
}

/** /signin/cardafin: remember a state, a nonce and a PKCE verifier for this visitor; send them to cardafin. */
async function startSignIn(session, res) {
  const doc = await discovery();
  session.state = b64url(randomBytes(16));
  session.nonce = b64url(randomBytes(16));
  session.verifier = b64url(randomBytes(32));
  const q = new URLSearchParams({
    client_id: CARDAFIN_ID,
    redirect_uri: REDIRECT_URI,
    response_type: 'code',
    scope: 'openid profile',
    state: session.state,
    nonce: session.nonce,
    code_challenge: b64url(createHash('sha256').update(session.verifier).digest()),
    code_challenge_method: 'S256',
  });
  res.writeHead(302, { location: `${doc.authorization_endpoint}?${q}` });
  res.end();
}

/** /signin/cardafin/back: cardafin sent the visitor back with a code. Trade it, with the secret and the verifier. */
async function finishSignIn(session, url, res) {
  const { state, nonce, verifier } = session;
  delete session.state;
  delete session.nonce;
  delete session.verifier;
  const fail = (why) => { session.error = why; res.writeHead(302, { location: '/' }); res.end(); };
  if (!state || url.searchParams.get('state') !== state) return fail('That sign-in was not started here.');
  if (url.searchParams.get('error')) return fail(url.searchParams.get('error') === 'access_denied' ? 'You said not now.' : `cardafin said: ${url.searchParams.get('error')}`);
  const doc = await discovery();
  const answer = await fetch(doc.token_endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      authorization: `Basic ${Buffer.from(`${encodeURIComponent(CARDAFIN_ID)}:${encodeURIComponent(CARDAFIN_SECRET)}`).toString('base64')}`,
    },
    body: new URLSearchParams({ grant_type: 'authorization_code', code: url.searchParams.get('code') ?? '', redirect_uri: REDIRECT_URI, code_verifier: verifier }),
  });
  const tokens = await answer.json();
  if (!answer.ok) return fail(`cardafin refused the code: ${tokens.error}`);
  try {
    const who = await checkIdToken(tokens.id_token, nonce);
    // Know people by id: a username can change.
    session.user = { id: who.sub, username: who.preferred_username };
    delete session.error;
  } catch (error) {
    return fail(`The ID token did not check out: ${error.message}`);
  }
  res.writeHead(302, { location: '/' });
  res.end();
}

// ---- the callback ------------------------------------------------------

/** True if `body` was signed by cardafin with our callback secret, lately. */
function fromCardafin(body, header) {
  const { t, v1 } = Object.fromEntries(String(header ?? '').split(',').map((p) => p.split('=')));
  if (!t || !v1 || !CARDAFIN_CALLBACK_SECRET || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const want = createHmac('sha256', CARDAFIN_CALLBACK_SECRET).update(`${t}.${body}`).digest();
  const got = Buffer.from(v1, 'hex');
  return got.length === want.length && timingSafeEqual(got, want);
}

// ---- pages -------------------------------------------------------------

function page(session) {
  const user = session.user;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>The example shop</title>
<link rel="stylesheet" href="/shop.css">
<script src="${CARDAFIN}/widgets.js" async></script>
<script src="/shop.js" defer></script>
</head><body>
<header><b>The example shop</b><span>${user ? `Signed in as <b id="who">@${escapeHtml(user.username ?? user.id)}</b> <form method="post" action="/signout"><button>Sign out</button></form>` : '<span id="who">Not signed in</span>'}</span></header>
<main>
  <p class="note">This is not cardafin. It is a separate website (${escapeHtml(SELF)}) that uses cardafin at ${escapeHtml(CARDAFIN)}. Test network: the money is made up.</p>
  ${session.error ? `<p class="error" id="error">${escapeHtml(session.error)}</p>` : ''}
  <section><h2>1. Sign in</h2>
    ${user ? `<p>cardafin told this shop your id <code>${escapeHtml(user.id)}</code> and your username. Nothing else.</p>` : `<p>The shop's own link, and the same thing as a cardafin widget:</p>
    <p><a class="with-cardafin" id="signin" href="/signin/cardafin">Sign in with Cardafin</a></p>
    <cardafin-signin client-id="${escapeHtml(CARDAFIN_ID)}" href="/signin/cardafin"></cardafin-signin>`}
  </section>
  <section><h2>2. Pay</h2>
    <p>Order 1042: a bag of made-up coffee.</p>
    <cardafin-pay to="${escapeHtml(PAYEE)}" amount="12.5" unit="ADA" note="Order 1042" client-id="${escapeHtml(CARDAFIN_ID)}"></cardafin-pay>
    <p id="paid" class="ok" hidden></p>
  </section>
  <section><h2>3. What cardafin told this shop's server</h2>
    <ul id="events"><li>Nothing yet.</li></ul>
  </section>
</main></body></html>`;
}

const SHOP_CSS = `body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#14181d;background:#f6f4ef}
header{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:14px 24px;background:#5b3a1e;color:#fff}
header form{display:inline}header button{font:inherit;margin-left:8px}
main{max-width:640px;margin:0 auto;padding:24px 16px 64px;display:grid;gap:8px}
h2{font-size:18px;margin:18px 0 4px}p{margin:6px 0}
.note{background:#fff;border-left:4px solid #5b3a1e;padding:10px 12px}.error{color:#90302c}.ok{color:#2f5c40;font-weight:700}
.with-cardafin{display:inline-flex;align-items:center;height:40px;padding:0 16px;background:#272c33;color:#fff;font-weight:700;text-decoration:none}
code{font-size:13px;overflow-wrap:anywhere}li{overflow-wrap:anywhere}
`;

const SHOP_JS = `// What the page hears from the widgets, and what the shop's server heard from cardafin.
document.addEventListener('cardafin:paid', (event) => {
  const el = document.getElementById('paid');
  el.hidden = false;
  el.textContent = 'The pay button says: paid ' + event.detail.amount + ' to ' + event.detail.to + '. The server waits for the callback before it believes it.';
});
async function showEvents() {
  const list = await (await fetch('/events.json')).json();
  const ul = document.getElementById('events');
  if (!list.length) return;
  ul.replaceChildren(...list.map((e) => Object.assign(document.createElement('li'), { textContent: e.type + (e.data && e.data.payment ? ': ' + e.data.payment.amount + ' ' + e.data.payment.ticker + ' for "' + (e.data.payment.note || '') + '", ' + e.data.payment.status : e.data && e.data.username ? ': @' + e.data.username : '') })));
}
showEvents();
setInterval(showEvents, 1500);
`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', SELF);
  try {
    if (req.method === 'POST' && url.pathname === '/hooks/cardafin') {
      const body = await readBody(req);
      if (!fromCardafin(body, req.headers['cardafin-signature'])) {
        res.writeHead(401).end('bad signature');
        return;
      }
      const event = JSON.parse(body);
      // cardafin may send one event more than once: its id says so.
      if (!events.some((e) => e.id === event.id)) events.unshift(event);
      events.length = Math.min(events.length, 50);
      res.writeHead(204).end();
      return;
    }
    if (req.method === 'GET' && url.pathname === '/shop.css') return void res.writeHead(200, { 'content-type': 'text/css; charset=utf-8' }).end(SHOP_CSS);
    if (req.method === 'GET' && url.pathname === '/shop.js') return void res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8' }).end(SHOP_JS);
    if (req.method === 'GET' && url.pathname === '/events.json') return void res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify(events));

    const session = sessionOf(req, res);
    if (req.method === 'GET' && url.pathname === '/signin/cardafin') return await startSignIn(session, res);
    if (req.method === 'GET' && url.pathname === '/signin/cardafin/back') return await finishSignIn(session, url, res);
    if (req.method === 'POST' && url.pathname === '/signout') {
      // Only from the shop's own pages.
      if (req.headers.origin && req.headers.origin !== SELF) return void res.writeHead(403).end();
      delete session.user;
      return void res.writeHead(302, { location: '/' }).end();
    }
    if (req.method === 'GET' && url.pathname === '/') {
      const html = page(session);
      delete session.error;
      return void res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
    }
    res.writeHead(404, { 'content-type': 'text/plain' }).end('not found');
  } catch (error) {
    process.stderr.write(`shop: ${error?.message ?? error}\n`);
    if (!res.headersSent) res.writeHead(500, { 'content-type': 'text/plain' });
    res.end('the shop broke');
  }
});

server.listen(PORT, () => process.stdout.write(`the example shop on ${SELF}/  (cardafin at ${CARDAFIN}, payee ${PAYEE})\n`));
