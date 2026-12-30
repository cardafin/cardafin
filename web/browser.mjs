// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which browser is this, and where does it get the Cardafin Web Wallet?
//
// A website cannot install a browser extension: only the browser can, from
// its own store, when the person presses the store's button. So "one click"
// here is one button that opens the right store for the browser in use.
// This file is the part with no page in it: it names the browser from what a
// page can see, checks a store link, and says what the button should be.
// /wallet-get.mjs draws it.
//
// The stores:
//   chrome   Chrome Web Store. Also where Brave, Opera, Vivaldi, Arc and the
//            other Chromium browsers add extensions, and Edge can too.
//   edge     Edge Add-ons
//   firefox  Firefox Add-ons (addons.mozilla.org)
//   safari   the Mac App Store (a Safari extension comes inside an app)
//
// A link is used only if it is https and on that store's own host. The
// server checks the same thing before it hands the links out
// (src/http/wallet-stores.ts; a test keeps the two lists alike).

/** The stores: what each is called, the hosts a link to it may be on, and the browser it is the home of. */
export const STORES = Object.freeze({
  chrome: Object.freeze({ id: 'chrome', name: 'Chrome Web Store', the: true, browser: 'Chrome', also: 'Brave, Opera, Vivaldi, Arc', hosts: Object.freeze(['chromewebstore.google.com', 'chrome.google.com']) }),
  edge: Object.freeze({ id: 'edge', name: 'Edge Add-ons', browser: 'Edge', hosts: Object.freeze(['microsoftedge.microsoft.com']) }),
  firefox: Object.freeze({ id: 'firefox', name: 'Firefox Add-ons', browser: 'Firefox', hosts: Object.freeze(['addons.mozilla.org']) }),
  safari: Object.freeze({ id: 'safari', name: 'Mac App Store', the: true, browser: 'Safari', hosts: Object.freeze(['apps.apple.com']) }),
});
export const STORE_IDS = Object.freeze(Object.keys(STORES));

/** The link as it may be used (https, the store's own host, no name or password in it), or null. */
export function checkStoreLink(store, link) {
  const hosts = STORES[store]?.hosts;
  if (!hosts || typeof link !== 'string' || link.length > 500) return null;
  let url;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
  if (!hosts.includes(url.hostname.toLowerCase())) return null;
  return url.href;
}

/** The store in a sentence: "the Chrome Web Store", "Firefox Add-ons". */
const called = (store) => (store.the ? `the ${store.name}` : store.name);

/** `{ chrome, edge, firefox, safari }`, each a checked link or null, from whatever the server answered. */
export function storeLinks(answer) {
  const from = answer !== null && typeof answer === 'object' && !Array.isArray(answer) ? answer : {};
  return Object.fromEntries(STORE_IDS.map((id) => [id, checkStoreLink(id, from[id])]));
}

/**
 * The browser, from what a page can see of it:
 *   userAgent       navigator.userAgent
 *   brands          navigator.userAgentData?.brands  ([{ brand, version }]), where the browser has it
 *   mobile          navigator.userAgentData?.mobile
 *   platform        navigator.userAgentData?.platform ?? navigator.platform
 *   maxTouchPoints  navigator.maxTouchPoints (an iPad says it is a Mac; a Mac has no touch screen)
 *   brave           whether navigator.brave is there
 *
 * Returns `{ id, name, stores, extensions, phone }`:
 *   id          'chrome' | 'edge' | 'brave' | 'opera' | 'vivaldi' | 'chromium' | 'firefox' | 'safari'
 *               | 'ios-safari' | 'ios-other' | 'android' | 'unknown'
 *   name        as a person calls it ("Chrome", "Firefox on iPhone"); '' when unknown
 *   stores      where it adds extensions from, the best first ([] when it cannot take the wallet)
 *   extensions  can this browser take the wallet at all
 *   phone       a phone or tablet
 *
 * Arc, and Vivaldi as it ships, say they are Chrome, word for word; they are told "Chrome", which is the store they use.
 */
export function browserOf({ userAgent = '', brands, mobile, platform = '', maxTouchPoints = 0, brave = false } = {}) {
  const ua = String(userAgent ?? '');
  const names = Array.isArray(brands) ? brands.map((b) => String(b?.brand ?? '')) : [];
  const brand = (re) => names.some((n) => re.test(n));
  const is = (id, name, stores, phone = false) => ({ id, name, stores, extensions: stores.length > 0, phone });

  // iPhone and iPad: every browser there is Safari underneath, and only Safari itself takes extensions.
  const ios = /\b(iPhone|iPad|iPod)\b/.test(ua) || (/Macintosh/.test(ua) && Number(maxTouchPoints) > 1) || /^(iPhone|iPad|iPod)/.test(String(platform));
  if (ios) {
    const device = /iPhone|iPod/.test(ua) ? 'iPhone' : 'iPad';
    const other = /CriOS\//.test(ua) ? 'Chrome' : /FxiOS\//.test(ua) ? 'Firefox' : /EdgiOS\//.test(ua) ? 'Edge' : /OPiOS\/|OPT\//.test(ua) ? 'Opera' : /Brave\//.test(ua) || brave ? 'Brave' : /DuckDuckGo\//.test(ua) ? 'DuckDuckGo' : null;
    // The wallet is not made for a phone yet (PUBLISHING.md): no store is offered there, in Safari either.
    return other ? is('ios-other', `${other} on ${device}`, [], true) : is('ios-safari', `Safari on ${device}`, [], true);
  }

  if (/Android/.test(ua) || String(platform) === 'Android') {
    const which = /Firefox\//.test(ua) ? 'Firefox' : /EdgA\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /SamsungBrowser\//.test(ua) ? 'Samsung Internet' : brave || brand(/Brave/) ? 'Brave' : /Chrome\//.test(ua) ? 'Chrome' : 'This browser';
    return is('android', `${which} on Android`, [], true);
  }
  // Another phone or tablet we have no name for.
  if (mobile === true || /\bMobile\b/.test(ua)) return is('unknown', '', [], true);

  // Chromium on a computer: the brands say which, where there are brands; the user agent says it everywhere.
  if (brand(/Microsoft Edge/) || /\bEdg\//.test(ua)) return is('edge', 'Edge', ['edge', 'chrome']);
  if (brand(/^Opera/) || /\bOPR\//.test(ua)) return is('opera', 'Opera', ['chrome']);
  if (brave === true || brand(/^Brave$/)) return is('brave', 'Brave', ['chrome']);
  if (brand(/Vivaldi/) || /\bVivaldi\//.test(ua)) return is('vivaldi', 'Vivaldi', ['chrome']);
  if (brand(/^Google Chrome$/)) return is('chrome', 'Chrome', ['chrome']);
  if (brand(/^Chromium$/)) return is('chromium', 'this browser', ['chrome']);
  if (/\bFirefox\//.test(ua) && !/Seamonkey\//i.test(ua)) return is('firefox', 'Firefox', ['firefox']);
  if (/\b(Chrome|Chromium)\//.test(ua)) return is(/\bChrome\//.test(ua) ? 'chrome' : 'chromium', /\bChrome\//.test(ua) ? 'Chrome' : 'this browser', ['chrome']);
  // Safari says "Safari/" and "Version/"; so did everything above, which is why it is asked last.
  if (/\bSafari\//.test(ua) && /\bVersion\//.test(ua) && /Macintosh|Mac OS X/.test(ua)) return is('safari', 'Safari', ['safari']);
  return is('unknown', '', []);
}

/** What `browserOf` needs, read from a window's navigator. */
export function seen(win = globalThis) {
  const nav = win.navigator ?? {};
  return {
    userAgent: nav.userAgent,
    brands: nav.userAgentData?.brands,
    mobile: nav.userAgentData?.mobile,
    platform: nav.userAgentData?.platform ?? nav.platform,
    maxTouchPoints: nav.maxTouchPoints,
    brave: Boolean(nav.brave),
  };
}

/** The steps for loading the wallet by hand in a Chromium browser. For testers: it needs the code, and Developer mode. */
export const TESTER_STEPS = Object.freeze([
  'Get the cardafin code and find its “extension” folder.',
  'Open the browser’s Extensions page and turn on Developer mode.',
  'Press “Load unpacked” and choose that folder.',
]);

/**
 * What the "Get the wallet" box shows.
 *   browser    from browserOf
 *   links      from storeLinks
 *   installed  the wallet is in this page already (window.cardano.cardafin)
 *
 * Returns:
 *   state     'installed' | 'store' | 'not-yet' | 'cannot' | 'unknown'
 *   title     one short line
 *   say       one more, or ''
 *   primary   { label, href, store } | null     the one button
 *   tester    true: also offer the load-it-yourself steps, marked as for testers
 *   others    [{ id, browser, also, href, state }]  every store but the primary's: 'ready' with its link, or 'not-yet'
 */
export function installPlan(browser, links, { installed = false } = {}) {
  const row = (id) => ({ id, browser: STORES[id].browser, also: STORES[id].also ?? '', store: STORES[id].name, href: links?.[id] ?? null, state: links?.[id] ? 'ready' : 'not-yet' });
  const rows = (except) => STORE_IDS.filter((id) => id !== except).map(row);
  const anyReady = STORE_IDS.filter((id) => links?.[id]).map((id) => STORES[id].browser);
  const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
  const where = anyReady.length ? `It is in the store for ${list(anyReady)}.` : 'It is not in any browser’s store yet.';

  if (installed) {
    return { state: 'installed', title: 'The Cardafin Web Wallet is in this browser.', say: 'Open it from the toolbar to make or unlock a wallet.', primary: null, tester: false, others: [] };
  }
  if (!browser?.extensions) {
    if (browser?.phone) {
      const title = browser.name ? `The wallet does not work in ${browser.name} yet.` : 'The wallet does not work on a phone yet.';
      return { state: 'cannot', title, say: 'It is made for a computer. Open cardafin there to add it.', primary: null, tester: false, others: rows() };
    }
    return { state: 'unknown', title: 'Add the Cardafin Web Wallet to your browser.', say: `We could not tell which browser this is. ${where}`, primary: null, tester: false, others: rows() };
  }
  const store = browser.stores.find((id) => links?.[id]);
  const label = `Add to ${browser.name === 'this browser' ? 'this browser' : browser.name}`;
  if (store) {
    const say = store === browser.stores[0] ? `Opens ${called(STORES[store])}. Press its button there.` : `Opens ${called(STORES[store])}, which ${browser.name} can add from. Press its button there.`;
    return { state: 'store', title: 'Add the Cardafin Web Wallet.', say, primary: { label, href: links[store], store }, tester: false, others: rows(store) };
  }
  const home = STORES[browser.stores[0]];
  const chromium = browser.stores.includes('chrome');
  return {
    state: 'not-yet',
    title: `The wallet is not ${home.the ? 'in' : 'on'} ${called(home)} yet.`,
    say: anyReady.length ? where : chromium ? 'It is not in any store yet. Testers can load it by hand.' : 'It is not in any store yet.',
    primary: null,
    tester: chromium,
    others: rows(browser.stores[0]),
  };
}
