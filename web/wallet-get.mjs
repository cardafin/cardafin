// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Get the wallet": one button that opens the store of the browser in use,
// where the browser's own install button is. A website cannot install an
// extension itself, in any browser.
//
//   walletGet()                       the box (sign-in, Help, /get-wallet)
//   walletGet({ onInstalled })        …and what to do when the wallet turns up
//
// What it shows is decided in /browser.mjs (installPlan): the wallet is here
// already; a button for this browser's store; "not in that store yet", with
// what does work today; or "not on a phone yet". The store links come from
// the server's settings (/wallet-stores.json) and each is checked again here.
//
// After the person adds the wallet and comes back to this tab the box looks
// again. Firefox puts a new extension into pages that are already open;
// Chromium does not, so there the box offers to reload.

import { h, fill, icon } from './kit.mjs';
import { STORES, TESTER_STEPS, browserOf, installPlan, seen, storeLinks } from './browser.mjs';

export const WALLET_STORES_PATH = '/wallet-stores.json';
/** The address other pages link to. */
export const GET_WALLET_PATH = '/get-wallet';

const asked = new WeakMap();

/** `{ chrome, edge, firefox, safari }`: the wallet's listing in each store, or null. One request a page; no answer is "none". */
export function walletStores(win = globalThis) {
  let answer = asked.get(win);
  if (!answer) {
    answer = (async () => {
      try {
        const res = await win.fetch(WALLET_STORES_PATH, { credentials: 'same-origin' });
        const text = await res.text();
        return storeLinks(res.ok ? JSON.parse(text) : null);
      } catch {
        return storeLinks(null);
      }
    })();
    asked.set(win, answer);
  }
  return answer;
}

/** Is the Cardafin Web Wallet in this page (the extension puts itself at window.cardano.cardafin)? */
export function walletHere(win = globalThis) {
  try {
    const wallet = win.cardano?.cardafin;
    return Boolean(wallet) && typeof wallet.enable === 'function';
  } catch {
    return false;
  }
}

const outLink = (cls, href, ...children) => h(cls, { href, target: '_blank', rel: 'noopener noreferrer' }, children);

/**
 * The box. `onInstalled()` runs once, when the wallet is found after not being there.
 * `recheck: false` leaves out the "I have added it" button, for a place that has such a button of its own.
 * `win`, `browser` and `links` are for tests and pictures; a page gives none of them.
 */
export function walletGet({ onInstalled, recheck = true, win = globalThis, browser = browserOf(seen(win)), links } = {}) {
  const el = h('div.getw', { dataset: { browser: browser.id } });
  let known = links ? storeLinks(links) : null;
  let wasHere = walletHere(win);
  let opened = false;
  let told = false;

  function draw() {
    const here = walletHere(win);
    const plan = installPlan(browser, known ?? storeLinks(null), { installed: here });
    el.dataset.state = plan.state;
    if (plan.state === 'installed') {
      fill(el, h('div.getw-line.ok', { role: 'status' }, icon('check'), h('div', h('b', plan.title), h('p.muted.small', plan.say))));
      return;
    }
    const again = !recheck ? null : h('button.btn.sm', { type: 'button', dataset: { act: 'recheck' }, onclick: () => { if (walletHere(win)) look(); else win.location.reload(); } }, opened ? 'Reload this page' : 'I have added it');
    fill(el,
      h('div.getw-line', h('div', h('b', plan.title), plan.say ? h('p.muted.small', plan.say) : null)),
      plan.primary
        ? h('div.row',
          outLink('a.btn.sm.primary.getw-add', plan.primary.href, plan.primary.label),
          again,
          opened ? h('span.muted.small', { role: 'status' }, 'Added it? Reload so this page can see it.') : null)
        : null,
      plan.primary ? h('p.muted.small', 'Then open it and make a wallet. Write its recovery phrase on paper, and never type it into a website.') : null,
      plan.tester
        ? h('details.getw-tester',
          h('summary', h('span.tag.warn', 'For testers'), ' Load it yourself'),
          h('ol', TESTER_STEPS.map((step) => h('li', step))),
          again ? h('div.row', again) : null)
        : null,
      plan.others.length
        ? h('div.getw-others',
          h('span.lbl', plan.primary || plan.state === 'not-yet' ? 'Other browsers' : 'Browsers'),
          h('ul', plan.others.map((o) => h('li', { dataset: { store: o.id, state: o.state } },
            h('span.getw-b', o.browser, o.also ? h('span.muted', `, ${o.also}`) : null),
            o.href ? outLink('a.getw-go', o.href, STORES[o.id].name) : h('span.tag', 'Not yet')))))
        : null);
    const add = el.querySelector('.getw-add');
    add?.addEventListener('click', () => { opened = true; setTimeout(draw, 0); });
  }

  function look() {
    const here = walletHere(win);
    if (here === wasHere && !(opened && !here)) return;
    wasHere = here;
    draw();
    if (here && !told) { told = true; onInstalled?.(); }
  }

  draw();
  if (!known) walletStores(win).then((got) => { known = got; draw(); });
  // Back on this tab (from the store, most likely): look again. And a few times at the start, as an extension
  // may put itself in the page a moment after the page begins.
  const doc = win.document;
  const back = () => { if (!el.isConnected) return; if (!doc || doc.visibilityState !== 'hidden') look(); };
  doc?.addEventListener?.('visibilitychange', back);
  win.addEventListener?.('focus', back);
  for (const ms of [400, 1500, 4000]) win.setTimeout?.(() => { if (el.isConnected) look(); }, ms);
  return el;
}
