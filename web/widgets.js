// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// cardafin widgets: one script, then a tag wherever the thing should be.
//
//   <script src="https://cardafin.com/widgets.js" async></script>
//   <cardafin-pay to="@shop" amount="12.5" unit="ADA" note="Order 1042"></cardafin-pay>
//   <cardafin-contract use="sell" seller="@shop" token="…" price="250"></cardafin-contract>
//   <cardafin-token unit="…"></cardafin-token>
//   <cardafin-signin client-id="cfw_…" href="/signin/cardafin"></cardafin-signin>
//
// Each tag draws a sandboxed frame that cardafin serves, sized to what is in
// it. The frame tells this page what happened, and this script turns that
// into DOM events on the tag (they bubble): cardafin:ready, cardafin:paid,
// cardafin:confirmed, cardafin:pay-opened, cardafin:contract-opened,
// cardafin:signin, and on the document cardafin:signed-in.
//
// This script runs in the page of the website that included it. It trusts a
// message only if it comes from the window of the frame it made itself, from
// cardafin's origin, carrying the channel it chose. It never sends anything
// into the frame. Paying and signing in happen in cardafin's own window,
// never inside the frame.

(() => {
  'use strict';
  if (window.cardafin?.widgets) return;

  const script = document.currentScript;
  /** The cardafin this script was loaded from. */
  const BASE = new URL(script?.src ?? location.href).origin;
  const SIGNIN_KEY = 'cardafin:signin';

  const KINDS = {
    'cardafin-pay': { kind: 'pay', attrs: ['to', 'amount', 'unit', 'note', 'reference', 'client-id', 'request'], events: ['ready', 'pay-opened', 'paid', 'confirmed', 'expired', 'error'], height: 104 },
    'cardafin-contract': { kind: 'contract', attrs: ['use', 'contract', 'seller', 'token', 'price', 'ends', 'title'], events: ['ready', 'contract-opened', 'error'], height: 104 },
    'cardafin-token': { kind: 'token', attrs: ['unit'], events: ['ready', 'error'], height: 96 },
    'cardafin-signin': { kind: 'signin', attrs: ['client-id', 'label'], events: ['ready', 'signin'], height: 32 },
  };

  const randomText = (bytes = 16) => Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
  const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

  /** What a frame said, as plain data and nothing else: a small JSON value. */
  function plain(detail) {
    try {
      const text = JSON.stringify(detail ?? {});
      return text.length > 4000 ? {} : JSON.parse(text);
    } catch {
      return {};
    }
  }

  // ---- signing in ------------------------------------------------------

  /**
   * Send the person to cardafin to sign in. With `href`, to the website's own
   * start page (its server keeps the PKCE verifier: the usual way). Without,
   * this script makes the verifier, keeps it for this tab, and hands it back
   * with the code as `cardafin:signed-in` when the person returns.
   */
  async function startSignIn(el) {
    const href = el.getAttribute('href');
    if (href) {
      const target = new URL(href, location.href);
      if (target.protocol === 'https:' || target.protocol === 'http:') location.assign(target.href);
      return;
    }
    const clientId = el.getAttribute('client-id') ?? '';
    const redirectUri = el.getAttribute('redirect-uri') ?? `${location.origin}/signin/cardafin/back`;
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const state = randomText();
    sessionStorage.setItem(SIGNIN_KEY, JSON.stringify({ state, verifier, redirectUri, clientId }));
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: el.getAttribute('scope') ?? 'openid profile', state, code_challenge: challenge, code_challenge_method: 'S256' });
    if (el.hasAttribute('prove')) q.set('prove', 'wallet');
    location.assign(`${BASE}/oauth/authorize?${q}`);
  }

  /** Back from cardafin with a code for a sign-in this tab started: tell the page, once. */
  let lastSignIn = null;
  function finishSignIn() {
    let kept;
    try { kept = JSON.parse(sessionStorage.getItem(SIGNIN_KEY) ?? 'null'); } catch { kept = null; }
    const q = new URLSearchParams(location.search);
    if (!kept || q.get('state') !== kept.state) return;
    sessionStorage.removeItem(SIGNIN_KEY);
    lastSignIn = q.get('code')
      ? { code: q.get('code'), state: kept.state, codeVerifier: kept.verifier, redirectUri: kept.redirectUri, clientId: kept.clientId }
      : { error: q.get('error') ?? 'failed', state: kept.state };
    const tell = () => document.dispatchEvent(new CustomEvent(lastSignIn.code ? 'cardafin:signed-in' : 'cardafin:signin-failed', { detail: { ...lastSignIn } }));
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tell, { once: true });
    else setTimeout(tell, 0);
  }

  // ---- the tags --------------------------------------------------------

  function define(tag, { kind, attrs, events, height }) {
    if (customElements.get(tag)) return;
    customElements.define(tag, class extends HTMLElement {
      static observedAttributes = attrs;
      #frame = null;
      #channel = '';
      #timer = 0;
      #root = this.attachShadow({ mode: 'open' });

      #onMessage = (event) => {
        // Only our own frame's window, from cardafin, on the channel made for it.
        if (event.origin !== BASE || !this.#frame || event.source !== this.#frame.contentWindow) return;
        const data = event.data;
        if (!data || typeof data !== 'object' || data.cardafin !== this.#channel) return;
        if (data.type === 'size') {
          const h = Number(data.height);
          if (Number.isFinite(h)) this.#frame.style.height = `${Math.max(24, Math.min(640, Math.ceil(h)))}px`;
          return;
        }
        if (data.type !== 'event' || typeof data.name !== 'string' || !events.includes(data.name)) return;
        const detail = plain(data.detail);
        const went = this.dispatchEvent(new CustomEvent(`cardafin:${data.name}`, { bubbles: true, composed: true, cancelable: true, detail }));
        if (kind === 'signin' && data.name === 'signin' && went) startSignIn(this).catch(() => {});
      };

      connectedCallback() {
        window.addEventListener('message', this.#onMessage);
        this.#draw();
      }

      disconnectedCallback() {
        window.removeEventListener('message', this.#onMessage);
        clearTimeout(this.#timer);
        this.#root.replaceChildren();
        this.#frame = null;
      }

      attributeChangedCallback() {
        if (!this.isConnected) return;
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.#draw(), 0);
      }

      #draw() {
        this.#channel = randomText();
        const q = new URLSearchParams();
        for (const name of attrs) if (this.hasAttribute(name)) q.set(name, this.getAttribute(name).slice(0, 300));
        q.set('origin', location.origin);
        q.set('channel', this.#channel);
        const frame = document.createElement('iframe');
        frame.src = `${BASE}/embed/${kind}?${q}`;
        frame.title = this.getAttribute('title') ?? `cardafin: ${kind}`;
        // Scripts, cardafin's own origin (so it can ask cardafin), and a window of its own for paying. Nothing else:
        // no forms, no moving this page, no pointer lock, no downloads.
        frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox');
        frame.setAttribute('referrerpolicy', 'origin');
        frame.setAttribute('loading', 'lazy');
        frame.setAttribute('allow', '');
        frame.style.cssText = `display:block;width:100%;height:${height}px;border:0;background:transparent;color-scheme:light`;
        // A constructed stylesheet, not a <style> element: a host page with a strict style-src refuses the element.
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(`:host{display:block;max-width:${kind === 'signin' ? '260px' : '420px'};min-width:200px}:host([hidden]){display:none}`);
        this.#root.adoptedStyleSheets = [sheet];
        this.#frame = frame;
        this.#root.replaceChildren(frame);
      }
    });
  }

  window.cardafin = Object.freeze({ widgets: true, origin: BASE, lastSignIn: () => (lastSignIn ? { ...lastSignIn } : null) });
  for (const [tag, spec] of Object.entries(KINDS)) define(tag, spec);
  finishSignIn();
})();
