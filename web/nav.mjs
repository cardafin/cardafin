// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The header on every page: Pay, Contracts, Explorer and Help for everyone,
// plus Profile and Wallets once you are signed in (signed out, both only lead
// to the sign-in page, so they are not shown) — then "Sign in" for visitors
// or your @username for you.
// On the development console only, a "Dev" menu with the tools: the test
// network, the test inbox, drafts, how it is built. It is built here, not
// written into the pages, and only when /dev-config.mjs says this is the dev
// console — which only the dev console answers — so a production server never shows it.

import { currentSession, myProfile } from './auth.mjs';
import { devConfig } from './dev-config.mjs';

export const MAIN_NAV = [
  { href: '/pay', label: 'Pay', also: [] },
  { href: '/contracts', label: 'Contracts', also: [] },
  { href: '/profile', label: 'Profile', also: [], signedIn: true },
  { href: '/wallets', label: 'Wallets', also: ['/wallet', '/send', '/tracked', '/tokens'], signedIn: true },
  { href: '/explorer', label: 'Explorer', also: [] },
  { href: '/help', label: 'Help', also: [] },
];

export const DEV_NAV = [
  { href: '/testnet', label: 'Test network', text: 'Users, test wallets and their keys, mint, epochs' },
  { href: '/inbox', label: 'Test inbox', text: 'Every email the dev server “sent”: sign-in codes' },
  { href: '/drafts', label: 'Drafts', text: 'Plans and their decisions' },
  { href: '/build', label: 'How it\'s built', text: 'The whole blueprint: parts, tables, flows, traps' },
];

/** Which main item a path belongs to, or undefined. */
export function currentNav(pathname) {
  const path = pathname.replace(/\.html$/, '').replace(/\/$/, '') || '/';
  return MAIN_NAV.find((n) => n.href === path || n.also.includes(path))?.href;
}

/** The places a visitor who is not signed in is shown. */
export function navFor(isSignedIn) {
  return MAIN_NAV.filter((n) => isSignedIn || !n.signedIn);
}

/** Remembered from the last page, so a signed-in person's links do not blink in after each load. */
const SIGNED_IN_HINT = 'cardafin:signed-in';
function hint(value) {
  try {
    if (value === undefined) return globalThis.localStorage?.getItem(SIGNED_IN_HINT) === '1';
    if (value) globalThis.localStorage?.setItem(SIGNED_IN_HINT, '1');
    else globalThis.localStorage?.removeItem(SIGNED_IN_HINT);
  } catch {
    // storage is unavailable: the links appear once the server has answered
  }
  return value;
}

/** Show or hide the signed-in-only places. The stylesheet hides them unless the page says signed-in. */
export function markSignedIn(isSignedIn, root = document) {
  root.documentElement?.classList.toggle('signed-in', Boolean(isSignedIn));
}

let signedIn;
/** Fill in the header for whoever is signed in. Asks the server once per page. */
export function showSignedIn(root = document) {
  signedIn ??= (async () => {
    const session = await currentSession();
    return session.signedIn ? myProfile() : undefined;
  })().catch(() => undefined);
  return signedIn.then((profile) => {
    markSignedIn(Boolean(profile), root);
    hint(Boolean(profile));
    if (!profile) return undefined;
    for (const el of root.querySelectorAll('[data-signed-out]')) el.hidden = true;
    for (const el of root.querySelectorAll('[data-signed-in]')) el.hidden = false;
    const name = profile.username ? `@${profile.username}` : 'Finish your profile';
    for (const el of root.querySelectorAll('[data-me-name]')) el.textContent = name;
    for (const el of root.querySelectorAll('[data-me-initial]')) el.textContent = (profile.username ?? profile.emails[0]?.email ?? '?').charAt(0).toUpperCase();
    return profile;
  });
}

function markCurrent(root) {
  const here = currentNav(globalThis.location?.pathname ?? '/');
  for (const a of root.querySelectorAll('.nav-links a')) {
    if (a.getAttribute('href') === here) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

/** The Dev menu, if this is the development console. */
export async function addDevMenu(root = document) {
  const actions = root.querySelector('[data-nav-actions]');
  if (!actions || actions.querySelector('.dev-menu')) return false;
  if (!(await devConfig())) return false;
  const doc = root.ownerDocument ?? root;
  const make = (tag, props = {}, ...children) => {
    const node = Object.assign(doc.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const here = globalThis.location?.pathname ?? '';
  const menu = make('details', { className: 'dev-menu' },
    make('summary', { textContent: 'Dev', title: 'Development tools — the dev console only, never in production' }),
    make('div', { className: 'dev-pop' },
      make('span', { className: 'dev-note', textContent: 'Development only · not in production' }),
      ...DEV_NAV.map((d) => {
        const a = make('a', { href: d.href }, make('b', { textContent: d.label }), make('small', { textContent: d.text }));
        if (here === d.href || here.startsWith(`${d.href}/`)) a.setAttribute('aria-current', 'page');
        return a;
      })));
  actions.prepend(menu);
  doc.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu.open) {
      menu.open = false;
      menu.querySelector('summary').focus();
    }
  });
  return true;
}

/** On a narrow screen the four places fold into a "Menu" button. */
function addMobileMenu(root) {
  const row = root.querySelector('.nav-row');
  const links = root.querySelector('.nav-links');
  if (!row || !links || row.querySelector('.nav-menu')) return;
  const doc = root.ownerDocument ?? root;
  const menu = doc.createElement('details');
  menu.className = 'nav-menu';
  const summary = doc.createElement('summary');
  summary.textContent = 'Menu';
  const pop = doc.createElement('div');
  pop.className = 'nav-pop';
  for (const a of links.querySelectorAll('a')) pop.append(a.cloneNode(true));
  menu.append(summary, pop);
  links.after(menu);
  doc.addEventListener('click', (e) => {
    if (menu.open && !menu.contains(e.target)) menu.open = false;
  });
}

if (globalThis.document?.querySelector('[data-nav-actions]')) {
  markSignedIn(hint());
  markCurrent(document);
  addMobileMenu(document);
  addDevMenu(document);
  showSignedIn();
}
