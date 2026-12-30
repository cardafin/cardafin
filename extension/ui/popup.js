// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The toolbar popup, and the same page in a full tab (popup.html?tab=1). A
// dark bar with the network, then either one of the first screens (choose a
// password, add a wallet, unlock) or the wallet in use: five places in the
// tab row — Home, Receive, Send, Activity, Settings — and the rest behind
// "More". A bar at the bottom always names the host the wallet reads the
// chain from.
//
// Simple by default. "Show details" in Settings brings out the places and
// fields an advanced person wants (coins, addresses, staking, paths, limits);
// with it off they are not in anybody's way, and nothing is lost.
//
// Everything it knows comes from the background (`state`); it holds no key,
// and makes no request of its own to anywhere but the background. The screens
// are in ui/screens/, what they share in ui/app.js.

import { h, inTab, net, netPicker, notice, slimbar } from './dom.js';
import { MORE, TABS, firstScreen, placeOf, tabOf } from './logic.js';
import { active, apply, cleanup, forget, go, load, prefs, root, run, says, setDraw, source, ui } from './app.js';
import { addressesPlace, coinsPlace, offlinePlace, stakingPlace, tidyPlace } from './screens/advanced.js';
import { confirmScreen } from './screens/confirm.js';
import { addScreen, lockedScreen, passwordScreen, startFlow } from './screens/first.js';
import { activityTab, homeTab, receiveTab } from './screens/home.js';
import { backupPlace, bookPlace, chainPlace, moreTab, sitesPlace, tokensPlace, watchPlace } from './screens/more.js';
import { sendTab } from './screens/send.js';
import { setNetwork, settingsTab, walletBadges } from './screens/settings.js';

const PLACES = {
  home: homeTab, receive: receiveTab, send: sendTab, activity: activityTab, settings: settingsTab, more: moreTab,
  tokens: tokensPlace, book: bookPlace, sites: sitesPlace, chain: chainPlace, backup: backupPlace, watch: watchPlace,
  coins: coinsPlace, addresses: addressesPlace, staking: stakingPlace, tidy: tidyPlace, offline: offlinePlace,
};

const asked = new URLSearchParams(location.search);
if (inTab()) document.documentElement.classList.add('tab');
if (asked.get('go')) ui.tab = asked.get('go');
let askedFlow = asked.get('flow');
let stopHold = () => {};
let lastScope = '';

function walletBar() {
  const s = ui.state;
  const w = active();
  const pick = async (e) => {
    const state = await run('useAccount', { walletId: e.currentTarget.value });
    if (state) apply(state);
  };
  const name = s.wallets.length > 1
    ? h('select.select.auto', { id: 'wallet-pick', 'aria-label': 'Wallet in use', onchange: pick }, s.wallets.map((x) => h('option', { value: x.id, selected: x.id === w.id, disabled: Boolean(x.unusable) && x.id !== w.id }, x.name)))
    : null;
  const tab = tabOf(ui.tab);
  const button = (id, label) => h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-selected': String(tab === id), onclick: () => go({ tab: id }) }, label);
  // a named region, so the wallet in use and the tabs are inside a landmark
  return h('section.bar', { 'aria-label': 'Wallet' },
    h('div.who', {}, h('span.wname.clip', { id: 'wallet-name', hidden: Boolean(name) }, w.name), name,
      h('span.small.muted.clip', { id: 'wallet-kind' }, w.kind === 'hd' ? `/${w.activeAccount}` : w.kind === 'stake' ? 'stake address' : 'single key'),
      walletBadges(w).slice(0, 1)),
    h('nav.tabs', { role: 'tablist' }, TABS.map(([id, label]) => button(id, label)), button('more', 'More')));
}

function statusBar() {
  const s = ui.state;
  const from = source();
  return h('footer.source', {},
    from.locked
      ? h('span', {}, 'Chain data: said once unlocked', h('span.mono', { id: 'source', hidden: true }, ''))
      : h('span', {}, 'Chain data from ', h('span.mono', { id: 'source', title: 'The only host this wallet asks about your addresses on this network' }, from.host || '…'), from.here ? ' (this computer)' : ''),
    h('span.mono', { id: 'ver' }, s.version));
}

/** A place behind "More": its name, and the way back. */
const backRow = (place) => h('div.crumb', {}, h('button.linkbtn', { type: 'button', id: 'back-more', 'aria-label': 'Back to More', onclick: () => go({ tab: 'more' }) }, 'More'), h('span.sep', {}, ' / '), h('b', {}, place));

/**
 * "Remove" in five rows sounds the same five times to a screen reader. A button whose words are
 * said more than once on a screen is named with what it acts on: its row's first line, or its
 * form's label, or its box's title ("Remove: Heidi").
 */
function nameRowButtons(main) {
  const buttons = [...main.querySelectorAll('button:not([aria-label]), a.btn:not([aria-label])')];
  const said = new Map();
  for (const b of buttons) { const t = b.textContent.trim(); said.set(t, (said.get(t) ?? 0) + 1); }
  for (const b of buttons) {
    const text = b.textContent.trim();
    if (!text || said.get(text) < 2) continue;
    let from = b.closest('.item');
    if (from) {
      // The row's first line: the first part with words in it, down to where the words themselves begin.
      from = [...from.children].find((c) => c.textContent.trim() && !c.contains(b)) ?? null;
      while (from?.firstElementChild && !from.firstElementChild.matches('span, b, i, code, small, button')) from = from.firstElementChild;
    } else {
      // Whichever is nearer: the form it sends (its label) or the box it heads (its title).
      const near = b.closest('form, .box');
      from = near?.matches('form') ? near.querySelector('label') ?? near.closest('.box')?.querySelector('h2, h3') : near?.querySelector('h2, h3');
    }
    const about = from && !from.contains(b) ? from.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    if (about) b.setAttribute('aria-label', `${text}: ${about}`);
  }
}

function draw() {
  const s = ui.state;
  stopHold();
  for (const stop of cleanup.splice(0)) stop();
  const screen = firstScreen(s);
  if (screen === 'add' && !ui.flow) { startFlow(askedFlow === 'backup' ? 'backup' : 'create'); askedFlow = null; return; }
  if (screen === 'locked' || screen === 'password') { ui.flow = null; ui.confirm = null; }
  // Another wallet, account or network: what was half done belongs to the one before.
  const scope = screen === 'home' ? `${s.network}|${s.activeWalletId}|${active()?.activeAccount}` : '';
  if (scope !== lastScope) { if (lastScope && scope) { ui.p = {}; ui.confirm = null; forget(); } lastScope = scope; }

  let bar = null;
  let content;
  let name;
  let after = null;
  if (screen === 'locked') { const l = lockedScreen(); content = l.nodes; after = l.after; name = 'locked'; }
  else if (screen === 'password') { content = passwordScreen(); name = 'password'; }
  else if (ui.flow) { content = addScreen(); name = `add-${ui.flow.step}`; }
  else {
    ui.tab = placeOf(ui.tab, prefs.details);
    bar = walletBar();
    if (ui.confirm) { content = confirmScreen(); name = 'confirm'; }
    else {
      const more = tabOf(ui.tab) === 'more' && ui.tab !== 'more';
      content = [more ? backRow(MORE.find((x) => x.id === ui.tab)?.name ?? ui.tab) : null, says(), PLACES[ui.tab]()];
      name = ui.tab;
    }
  }
  const main = h(`main.main${bar ? '' : '.narrow'}`, { 'data-screen': name }, content);
  // Every screen has one h1. A tab's screen is named by its tab, so its heading is for a screen reader only.
  if (!main.querySelector('h1')) main.prepend(h('h1.sr-only', { id: 'screen-title' }, TABS.find(([id]) => id === name)?.[1] ?? MORE.find((x) => x.id === name)?.name ?? 'More'));

  // Drawn again in the same place (something read from the chain arrived, a call was refused): what was being typed stays.
  const old = root.querySelector('.main');
  const same = root.dataset.screen === name && !ui.focus;
  const typed = new Map();
  let focused = null;
  if (same && old) {
    for (const el of old.querySelectorAll('input[id]:not([type=checkbox]):not([type=radio]):not([type=file]), textarea[id]')) typed.set(el.id, el.value);
    for (const el of old.querySelectorAll('details[id]')) typed.set(`details:${el.id}`, el.open);
    const a = document.activeElement;
    if (a?.id && old.contains(a)) focused = { id: a.id, start: a.selectionStart ?? null, end: a.selectionEnd ?? null };
  }
  const scroll = old?.scrollTop ?? 0;
  nameRowButtons(main);
  root.replaceChildren(slimbar(screen === 'locked' ? net(s) : netPicker(s, setNetwork)), ...(bar ? [bar] : []), main, statusBar());
  root.dataset.screen = name;
  if (same) {
    for (const el of main.querySelectorAll('input[id]:not([type=checkbox]):not([type=radio]):not([type=file]), textarea[id]')) if (typed.has(el.id) && !el.dataset.model) el.value = typed.get(el.id);
    for (const el of main.querySelectorAll('details[id]')) if (typed.get(`details:${el.id}`)) el.open = true;
    main.scrollTop = ui.error && !ui.form ? 0 : scroll;
    const el = focused ? document.getElementById(focused.id) : null;
    if (el && main.contains(el)) {
      el.focus({ preventScroll: true });
      try { if (focused.start !== null) el.setSelectionRange(focused.start, focused.end); } catch { /* not a text field */ }
    }
  } else {
    main.querySelector('[autofocus]')?.focus({ preventScroll: false });
    if (ui.form) main.querySelector('.sub, #password-form, #backup-form')?.scrollIntoView({ block: 'nearest' });
  }
  if (after) stopHold = after();
  ui.focus = false;
}

setDraw(draw);

load().catch((error) => {
  root.replaceChildren(slimbar(), h('main.main.narrow', {}, h('h1.sr-only', {}, 'Cardafin wallet'), notice('bad', { id: 'error' }, error?.message ?? 'The wallet could not start. Close this and open it again.')));
});
