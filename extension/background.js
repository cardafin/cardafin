// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The background (a service worker in Chromium and Safari, an event page in
// Firefox: the same file, see scripts/wallet-package.mjs): chrome.* wiring around lib/service.js, which holds every
// rule. Its jobs:
//   * tell a website's request (from content/bridge.js) from the wallet's own
//     pages, by the sender Chrome reports — never by what a message claims —
//     and check every message for what it is before the rules see it
//     (lib/messages.js);
//   * keep state in chrome.storage.local (the private part encrypted), and
//     the vault key, while unlocked, in chrome.storage.session (memory only,
//     the wallet's own pages only) or, if the person chose so, in this
//     worker's memory alone;
//   * lock: on the timer, when the browser starts, when the computer's
//     screen locks, and on the "lock now" keyboard command;
//   * open the approval window, and treat closing it as "no".
// It logs nothing, and it makes no request of its own: `fetch` is handed to
// the service, which hands it to the chain-data provider the person chose
// (and, only if they turned token pictures on, to the one gateway they chose).

import { BadMessage, checkPageCall, checkUiCall, senderOf } from './lib/messages.js';
import { createProvider } from './lib/providers/index.js';
import { createService, toUiError, toWireError } from './lib/service.js';

const EXTENSION_ORIGIN = new URL(chrome.runtime.getURL('')).origin;
const LOCK_ALARM = 'autolock';

chrome.storage.session.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {});

// Does this browser say when the computer's screen locks? Chromium does (chrome.idle reports 'locked'). Safari has no
// idle API at all. Firefox has the API, and its documentation promises 'active' and 'idle' only: there the wallet
// listens all the same and does not count on it. The Settings screen says which it is, in the browser it is.
const SCREEN_LOCK = !chrome.idle?.onStateChanged ? 'no' : typeof chrome.runtime.getBrowserInfo === 'function' ? 'unsure' : 'yes';

const service = createService({
  screenLock: SCREEN_LOCK,
  storage: chrome.storage.local,
  session: chrome.storage.session,
  version: chrome.runtime.getManifest().version,
  fetch: (...args) => globalThis.fetch(...args),
  providerFor: (network, { fetch, devServer, localNode, choice }) => createProvider({ network, fetch, devServer, localNode, choice }),
  async openWindow(id) {
    const win = await chrome.windows.create({
      url: chrome.runtime.getURL(`ui/approve.html?id=${encodeURIComponent(id)}`),
      type: 'popup',
      // The page is drawn for 380 by 600. These are the window's outer sizes, a title bar included, so the page
      // puts its own area right once it knows how much the frame takes (ui/approve.js fitWindow).
      width: 380,
      height: 628,
      focused: true,
    });
    return win.id;
  },
  async closeWindow(windowId) {
    await chrome.windows.remove(windowId).catch(() => {});
  },
  async scheduleLock(when) {
    if (when) await chrome.alarms.create(LOCK_ALARM, { when });
    else await chrome.alarms.clear(LOCK_ALARM);
  },
});

chrome.windows.onRemoved.addListener((windowId) => service.windowClosed(windowId));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === LOCK_ALARM) service.alarm().catch(() => {});
});

// The browser was started: whatever a crash or a restored session left behind, the wallet begins locked.
chrome.runtime.onStartup.addListener(() => {
  service.lockNow().catch(() => {});
});

// The computer's screen locked (or the person switched user): lock with it. `idle` and `active` change nothing;
// the timer the person chose looks after an unattended, unlocked screen.
chrome.idle?.onStateChanged?.addListener((state) => {
  service.systemState(state).catch(() => {});
});

// "Lock now", from the keyboard (chrome://extensions/shortcuts).
chrome.commands?.onCommand?.addListener((command) => {
  if (command === 'lock-now') service.lockNow().catch(() => {});
});

const WHO = { extensionId: chrome.runtime.id, extensionOrigin: EXTENSION_ORIGIN };

async function handle(message, sender) {
  const who = senderOf(sender, WHO);

  if (message?.type === 'ui') {
    if (who?.from !== 'ui') return { ok: false, error: { code: 'REFUSED', message: 'Not from the wallet.' } };
    try {
      const { method, params } = checkUiCall(message);
      return { ok: true, value: await service.ui(method, params) };
    } catch (error) {
      if (error instanceof BadMessage) return { ok: false, error: { code: 'INVALID', message: 'That is not something the wallet can be asked.' } };
      return { ok: false, error: toUiError(error) };
    }
  }

  if (message?.type === 'cip30') {
    // A content script in a web page's tab, top frame only. The origin is Chrome's word, not the page's.
    if (who?.from !== 'page') return { ok: false, error: { code: -3, info: 'refused' } };
    try {
      const { method, args } = checkPageCall(message);
      return { ok: true, value: await service.page(who.origin, method, args) };
    } catch (error) {
      if (error instanceof BadMessage) return { ok: false, error: { code: -1, info: `the wallet does not take that request (${error.message})` } };
      return { ok: false, error: toWireError(error) };
    }
  }

  return undefined;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handle(message, sender).then(sendResponse, () => sendResponse({ ok: false, error: { code: 'INVALID', message: 'Something went wrong in the wallet.' } }));
  return true; // answered asynchronously
});

// The approval window holds a port open while it is showing, which keeps this
// worker alive for as long as a person takes to decide. Nothing is said on it,
// and only the wallet's own pages may hold one.
chrome.runtime.onConnect.addListener((port) => {
  if (senderOf(port.sender, WHO)?.from !== 'ui') {
    port.disconnect();
    return;
  }
  port.onMessage.addListener(() => {});
});
