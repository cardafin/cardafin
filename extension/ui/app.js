// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What every screen of the popup shares: the state last given by the
// background, where the person is, what was read from the chain while the
// popup is open, and the few verbs screens use (run a call, go somewhere,
// draw again). The screens are in ui/screens/; ui/popup.js puts them together.
//
// Nothing here holds a key. A password or a recovery phrase passes through a
// screen only on its way to the background or to the person's eyes, lives in
// this page's memory while that screen is up, and is never logged or stored.
// This page makes no request of its own to anywhere but the background.

import { call, h, notice } from './dom.js';
import { hostOf } from './logic.js';

export const root = document.getElementById('app');

/**
 * What is on screen.
 *   tab      a place: 'home' | 'receive' | 'send' | 'activity' | 'settings' | 'more' | one of logic.js MORE
 *   flow     null, or adding a wallet (screens/first.js)
 *   form     null, or a form open inside a place: { kind, … }
 *   confirm  null, or a payment being checked before the yes (screens/confirm.js)
 *   p        what each place remembers while the popup is open (a half-typed payment, the address being shown)
 */
export const ui = { state: null, tab: 'home', flow: null, form: null, confirm: null, error: '', said: '', focus: false, p: {} };

/** "Show details": off for most people, on for those who want coins, paths and limits. Kept in this browser; it says nothing about the wallet. */
export const prefs = {
  get details() {
    try { return localStorage.getItem('details') === '1'; } catch { return false; }
  },
  set details(on) {
    try { localStorage.setItem('details', on ? '1' : '0'); } catch { /* shown for this popup only */ }
  },
};

let drawNow = () => {};
/** Things to stop when the screen is drawn again (a timer that turns QR codes over). */
export const cleanup = [];
export const setDraw = (fn) => { drawNow = fn; };
export const draw = () => drawNow();

export const active = () => ui.state.wallets.find((w) => w.id === ui.state.activeWalletId) ?? ui.state.wallets[0] ?? null;
export const accountOf = (w) => w.accounts.find((a) => a.index === w.activeAccount) ?? w.accounts[0];

/** Take a new state from the background and draw. */
export function apply(state) {
  ui.state = state;
  draw();
}

export async function load() {
  apply(await call('state'));
}

/** Run a call; what it refuses is said in the red notice. Returns the value, or undefined. */
export async function run(method, params, { button } = {}) {
  ui.error = '';
  if (button) button.disabled = true;
  try {
    return await call(method, params);
  } catch (error) {
    if (error?.code === 'LOCKED') {
      Object.assign(ui, { flow: null, form: null, confirm: null, p: {} });
      reads.clear();
      await load();
      return undefined;
    }
    ui.error = error?.message ?? 'Something went wrong. Try again.';
    draw();
    return undefined;
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
}

/** Go somewhere, or change what is open: the notices are cleared and the first field takes the focus. */
export function go(change = {}) {
  Object.assign(ui, { form: null, confirm: null, error: '', said: '', focus: true }, change);
  draw();
}

/** What was refused, and what was done. With a form open the refusal is said inside the form (`formError`), where the eye is. */
export const says = () => [
  ui.error && !ui.form ? notice('bad', { id: 'error' }, ui.error) : null,
  ui.said ? notice('good', { id: 'said', role: 'status' }, ui.said) : null,
];
export const formError = () => (ui.error ? notice('bad', { id: 'error' }, ui.error) : null);
export const closeForm = () => { ui.form = null; ui.error = ''; draw(); };
export const cancelButton = (label = 'Cancel') => h('button.btn', { type: 'button', id: 'form-cancel', onclick: closeForm }, label);

// ---- what was read from the chain ------------------------------------------------------------

const reads = new Map();
const scope = () => {
  const s = ui.state;
  const w = active();
  return `${s.network}|${w?.id}|${w?.activeAccount}|${s.settings.devServer}|${s.settings.localNode}`;
};

/**
 * Something asked of the background once per popup, wallet, account and network, and drawn when it
 * comes: -> { loading, value, error }. `key` names it; the same key asks once.
 */
export function need(key, method, params = {}) {
  const k = `${scope()}|${key}`;
  let entry = reads.get(k);
  if (!entry) {
    entry = { loading: true, value: undefined, error: null };
    reads.set(k, entry);
    call(method, params).then((value) => { entry.value = value; }, (error) => { entry.error = error ?? { message: 'The wallet did not answer.' }; }).finally(() => {
      entry.loading = false;
      if (reads.get(k) !== entry) return;
      if (entry.error?.code === 'LOCKED') { reads.clear(); load().catch(() => {}); } else draw();
    });
  }
  return entry;
}

/** Ask again next time: everything, or the reads whose key starts with one of `keys`. */
export function forget(...keys) {
  if (keys.length === 0) { reads.clear(); return; }
  for (const k of [...reads.keys()]) if (keys.some((key) => k.split('|').slice(5).join('|').startsWith(key))) reads.delete(k);
}

/** The host the wallet reads the chain from on the network in use, as the background says it (`providerInfo`); '' until known. */
export function source() {
  const s = ui.state;
  if (s.network === 'dev') return { host: hostOf(s.settings.devServer), here: /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(hostOf(s.settings.devServer)) };
  if (s.network === 'local') return { host: hostOf(s.settings.localNode), here: true };
  if (s.status === 'locked') return { host: '', here: false, locked: true };
  const info = need('provider', 'providerInfo');
  const host = info.value?.current?.host ?? '';
  return { host, here: /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host), unknown: !info.value };
}

/** While a read is on its way, or when it failed: the line a box shows in place of its rows. Null when the value is there. */
export function pending(entry, { id } = {}) {
  if (entry.loading) return h('p.box-body.muted', {}, 'Reading the chain…');
  if (entry.error) {
    const host = source().host || 'the network';
    const net = entry.error.code === 'NETWORK' || !entry.error.code;
    return h('p.box-body.muted', { id }, net ? `Could not reach ${host}. Nothing is shown rather than a wrong number.` : entry.error.message);
  }
  return null;
}

export const random = (n) => {
  const max = Math.floor(0x100000000 / n) * n;
  const one = new Uint32Array(1);
  do crypto.getRandomValues(one); while (one[0] >= max);
  return one[0] % n;
};

export function when(at) {
  const d = new Date(at);
  return `${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}`;
}
