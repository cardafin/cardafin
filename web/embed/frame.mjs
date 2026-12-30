// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What is drawn inside a widget's frame: /embed/pay, /embed/contract,
// /embed/token, /embed/signin. The page around it belongs to someone else.
//
// Rules this file keeps:
//   * it asks cardafin only for things anyone may know (a payment request by
//     its id, a token's public facts, a contract's state, a website's
//     domain), always without the cookie. It never asks who is looking, so
//     it cannot show a balance or a name: it does not know them;
//   * it speaks only to the page that says it embedded it, by that page's
//     exact origin, and listens to nobody;
//   * paying, acting on a contract and signing in open cardafin's own
//     window. Nothing is signed in here.

import { h, fill, ada, qty, short, coinMark } from '/kit.mjs';
import { mark } from '/embed/mark.mjs';

const kind = location.pathname.split('/').pop();
const params = new URLSearchParams(location.search);
const attr = (name) => (params.get(name) ?? '').trim();

// ---- talking to the page around us -----------------------------------

/** The origin of the page that embedded this frame, as it said; null if it said nothing usable. */
const parentOrigin = (() => {
  try {
    const url = new URL(attr('origin'));
    return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === attr('origin') ? url.origin : null;
  } catch {
    return null;
  }
})();
const channel = /^[0-9a-f]{8,64}$/.test(attr('channel')) ? attr('channel') : null;

/** To the embedding page, and only to it: a page on any other origin never receives this. */
function post(message) {
  if (!parentOrigin || !channel || window.parent === window) return;
  window.parent.postMessage({ cardafin: channel, ...message }, parentOrigin);
}
const tell = (name, detail = {}) => post({ type: 'event', name, detail });

new ResizeObserver(() => post({ type: 'size', height: document.documentElement.scrollHeight })).observe(document.body);

/** Public things only, and never with the cookie. */
async function ask(path, init = {}) {
  const res = await fetch(path, { credentials: 'omit', ...init });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.error?.message ?? 'That did not work.'), { status: res.status, details: data?.error?.details });
  return data;
}

const say = (text) => text.charAt(0).toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.');
const box = h('div.em');
document.body.append(box);
const by = () => h('span.em-by', 'cardafin');
const button = (label, onclick, cls = '') => h(`button.em-btn${cls}`, { type: 'button', onclick }, mark(), label);

// ---- pay -------------------------------------------------------------

function pay() {
  const asked = { to: attr('to'), amount: attr('amount'), unit: attr('unit') || 'ADA', note: attr('note'), reference: attr('reference'), clientId: attr('client-id') };
  let request = /^pr_[A-Za-z0-9_-]{10,40}$/.test(attr('request')) ? { id: attr('request') } : null;
  let watching = 0;
  let told = '';
  const err = h('span.em-err', { role: 'alert' });
  const amountOf = (r) => (r.unit === 'lovelace' ? ada(r.quantity, { full: true }) : `${qty(r.quantity, r.decimals)} ${r.ticker}`);
  const facts = (r) => ({ id: r.id, status: r.status, to: r.to, amount: r.amount, unit: r.unit, note: r.note, reference: r.reference, txHash: r.txHash });

  function draw(view) {
    const r = view?.to ? view : null;
    const title = r ? r.to : (asked.to.startsWith('@') ? asked.to : `@${asked.to}`);
    const amount = r ? amountOf(r) : (/^ada$/i.test(asked.unit) ? `₳${asked.amount}` : asked.amount);
    const note = r ? r.note : asked.note;
    const done = r && (r.status === 'paid' || r.status === 'confirmed');
    const go = button(done ? 'Paid' : 'Pay with Cardafin', open);
    go.disabled = Boolean(done);
    fill(box,
      h('div.em-top', h('b', `Pay ${title}`), h('span.num', amount)),
      note ? h('span.em-sub', note) : null,
      h('div.em-foot',
        done ? h('span.status', h('i.dot'), r.status === 'confirmed' ? 'Paid' : 'Paid, on its way')
          : r?.status === 'expired' ? h('span.status', h('i.dot.off'), 'Ran out. Press to start again.')
          : watching ? h('span.status', h('i.dot.warn'), 'Waiting for you in the cardafin window') : h('span.em-sub', { style: { marginRight: 'auto' } }, 'Opens cardafin in its own window.'),
        go),
      err);
  }

  /** Ask how the request stands every couple of seconds, and tell the page when that changes. */
  async function watch() {
    const mine = ++watching;
    for (let i = 0; i < 1800 && mine === watching && request; i += 1) {
      await new Promise((r) => setTimeout(r, document.hidden ? 5000 : 2000));
      if (mine !== watching || !request) return;
      let r;
      try { r = await ask(`/embed/api/pay?r=${encodeURIComponent(request.id)}`); } catch { continue; }
      if (mine !== watching || r.status === told) continue;
      if (r.status === 'paid' || (r.status === 'confirmed' && told !== 'paid')) tell('paid', facts(r));
      if (r.status === 'confirmed') tell('confirmed', facts(r));
      if (r.status === 'expired') tell('expired', facts(r));
      told = r.status;
      request = r;
      if (r.status === 'confirmed' || r.status === 'expired') {
        watching = 0;
        draw(r);
        if (r.status === 'expired') request = null;
        return;
      }
      draw(r);
    }
    if (mine === watching) watching = 0;
  }

  async function open() {
    err.textContent = '';
    // The window is opened now, in the press itself, or a browser would block it; it is pointed at cardafin once the request exists.
    const win = request ? null : window.open('', '_blank');
    try {
      if (!request) {
        request = await ask('/embed/api/pay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ to: asked.to, amount: asked.amount, unit: asked.unit, ...(asked.note ? { note: asked.note } : {}), ...(asked.reference ? { reference: asked.reference } : {}), ...(asked.clientId ? { clientId: asked.clientId } : {}), origin: parentOrigin ?? '' }) });
        told = 'open';
      }
      const url = `${location.origin}/apps/pay?r=${encodeURIComponent(request.id)}`;
      if (win) { win.opener = null; win.location.replace(url); } else window.open(url, '_blank', 'noopener');
      tell('pay-opened', { id: request.id });
      if (!watching) watch();
      draw(request);
    } catch (error) {
      win?.close();
      request = null;
      err.textContent = say(error.message);
      tell('error', { message: error.message });
    }
  }

  draw(null);
  if (request) {
    ask(`/embed/api/pay?r=${encodeURIComponent(request.id)}`).then((r) => { request = r; told = r.status; draw(r); if (r.status === 'paid') watch(); }, () => { request = null; err.textContent = 'There is no such payment request.'; });
  }
}

// ---- token -----------------------------------------------------------

async function token() {
  const unit = attr('unit');
  try {
    const t = await ask(`/v1/explorer/asset?id=${encodeURIComponent(unit)}&limit=1`);
    const name = t.name ?? t.ticker ?? short(t.unit, 10, 6);
    fill(box,
      h('div.em-top', h('span.em-asset', coinMark(t, { lg: true }), h('span.stack', h('b', name), h('span.em-sub', t.kind === 'nft' ? 'Token' : (t.ticker ?? 'Token')))), by()),
      t.description ? h('span.em-sub', t.description) : null,
      h('dl.em-kv',
        h('dt', 'In existence'), h('dd.num', qty(t.supply, t.decimals)),
        h('dt', 'Held by'), h('dd.num', `${Number(t.holderCount).toLocaleString('en-US')} ${t.holderCount === 1 ? 'address' : 'addresses'}`),
        h('dt', 'Policy'), h('dd.num', { title: t.policyId }, short(t.policyId, 10, 6))),
      h('a.em-sub', { href: `${location.origin}/explorer?token=${encodeURIComponent(t.unit)}`, target: '_blank', rel: 'noopener' }, 'See it on cardafin'));
  } catch (error) {
    fill(box, h('div.em-top', h('b', 'Token'), by()), h('span.em-err', error.status === 404 ? 'cardafin does not know this token on this network.' : 'Could not load this token.'));
    tell('error', { message: 'unknown token' });
  }
}

// ---- contract --------------------------------------------------------

async function contract() {
  const id = attr('contract');
  const use = attr('use') || 'sell';
  const titles = { sell: 'For sale', auction: 'Auction', escrow: 'Escrow' };
  // Everything on the tag goes to cardafin's contracts page as it is: that page decides what it means.
  const link = new URL('/contracts', location.origin);
  if (id) link.searchParams.set('c', id);
  for (const name of ['use', 'seller', 'token', 'price', 'ends']) if (attr(name)) link.searchParams.set(name, attr(name));

  // The contract as anyone may see it. The contracts area owns its shape; only a title, a status and a line of facts are read.
  let state = null;
  if (id) {
    try {
      const one = (await ask(`/v1/contracts/one?id=${encodeURIComponent(id)}`)).contract;
      const fact = (one.facts ?? []).map((f) => (f.label && f.text ? `${f.label}: ${f.text}` : (f.text ?? f.label ?? ''))).filter(Boolean).slice(0, 2).join(' · ');
      // Where it stands is a line in parts; a moment in it is written in this reader's own time.
      const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
      const standing = Array.isArray(one.standing) ? one.standing.map((part) => (typeof part === 'string' ? part : part?.at ? when(part.at) : '')).join('') : '';
      state = { title: String(one.title ?? 'Contract'), status: String(one.status ?? ''), standing: (one.status === 'open' ? standing : String(one.outcome ?? '')) || fact };
    } catch {
      state = null;
    }
  }
  const terms = [attr('price') ? `Price ₳${attr('price')}` : null, attr('seller') ? `from ${attr('seller')}` : null].filter(Boolean).join(' ');
  const open = () => { window.open(link.href, '_blank', 'noopener'); tell('contract-opened', { contract: id || null, use }); };
  fill(box,
    h('div.em-top', h('b', state?.title || attr('title') || titles[use] || 'Contract'), attr('price') ? h('span.num', `₳${attr('price')}`) : null),
    state ? h('span.em-sub', state.standing) : (terms ? h('span.em-sub', terms) : null),
    attr('token') ? h('span.em-sub.num', { title: attr('token') }, short(attr('token'), 12, 6)) : null,
    h('div.em-foot',
      state ? h('span.status', h(`i.dot${state.status === 'open' ? '' : '.off'}`), state.status === 'open' ? 'Open' : 'Finished')
        : h('span.em-sub', { style: { marginRight: 'auto' } }, id ? 'Its state is on cardafin.' : 'Opens cardafin in its own window.'),
      button(state && state.status !== 'open' ? 'See it on Cardafin' : 'Open in Cardafin', open)));
}

// ---- sign in ---------------------------------------------------------

function signin() {
  box.className = 'em-bare';
  fill(box, button(attr('label').slice(0, 40) || 'Sign in with Cardafin', () => tell('signin', {}), '.block'));
}

const draws = { pay, token, contract, signin };
try {
  await draws[kind]?.();
} catch {
  fill(box, h('span.em-err', 'Could not draw this.'));
}
tell('ready', { kind });
