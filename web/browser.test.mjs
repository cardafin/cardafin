// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Get the wallet": which browser this is, which store link may be used, and
// what the one button says, for every browser a person may arrive in.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { STORES, STORE_IDS, TESTER_STEPS, browserOf, checkStoreLink, installPlan, seen, storeLinks } from './browser.mjs';
import { WALLET_STORES_PATH, walletHere, walletStores } from './wallet-get.mjs';

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const CHROMIUM = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const UA = {
  chrome: `${MAC} ${CHROMIUM}`,
  edge: `${WIN} ${CHROMIUM} Edg/143.0.0.0`,
  opera: `${WIN} ${CHROMIUM} OPR/127.0.0.0`,
  vivaldiOld: `${WIN} ${CHROMIUM} Vivaldi/7.7`,
  firefox: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0',
  firefoxLinux: 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0',
  safari: `${MAC} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Safari/605.1.15`,
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.7499.92 Mobile/15E148 Safari/604.1',
  iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/146.0 Mobile/15E148 Safari/605.1.15',
  iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 EdgiOS/143.0.0.0 Mobile/15E148 Safari/605.1.15',
  androidChrome: `Mozilla/5.0 (Linux; Android 16; Pixel 9) ${CHROMIUM.replace('Safari', 'Mobile Safari')}`,
  androidFirefox: 'Mozilla/5.0 (Android 16; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0',
  samsung: 'Mozilla/5.0 (Linux; Android 15; SM-S938B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  curl: 'curl/8.7.1',
};
const brands = (...names) => [{ brand: 'Not_A Brand', version: '24' }, { brand: 'Chromium', version: '143' }, ...names.map((brand) => ({ brand, version: '143' }))];
const of = (ua, more = {}) => browserOf({ userAgent: ua, ...more });
const short = (b) => [b.id, b.name, b.stores.join('+') || '-', b.extensions, b.phone];

test('the browser, from its user agent alone', () => {
  assert.deepEqual(short(of(UA.chrome)), ['chrome', 'Chrome', 'chrome', true, false]);
  assert.deepEqual(short(of(UA.edge)), ['edge', 'Edge', 'edge+chrome', true, false], 'Edge has its own store, and can add from Chrome\'s');
  assert.deepEqual(short(of(UA.opera)), ['opera', 'Opera', 'chrome', true, false]);
  assert.deepEqual(short(of(UA.vivaldiOld)), ['vivaldi', 'Vivaldi', 'chrome', true, false]);
  assert.deepEqual(short(of(UA.firefox)), ['firefox', 'Firefox', 'firefox', true, false]);
  assert.deepEqual(short(of(UA.firefoxLinux)), ['firefox', 'Firefox', 'firefox', true, false]);
  assert.deepEqual(short(of(UA.safari)), ['safari', 'Safari', 'safari', true, false]);
});

test('the browser, from its brands where it has them: they win over a user agent that says "Chrome"', () => {
  const chromeUa = { userAgent: UA.chrome, platform: 'macOS', mobile: false };
  assert.equal(browserOf({ ...chromeUa, brands: brands('Google Chrome') }).id, 'chrome');
  assert.equal(browserOf({ ...chromeUa, brands: brands('Microsoft Edge') }).id, 'edge');
  assert.equal(browserOf({ ...chromeUa, brands: brands('Brave') }).id, 'brave');
  assert.equal(browserOf({ ...chromeUa, brands: brands('Opera') }).id, 'opera');
  assert.equal(browserOf({ ...chromeUa, brands: brands('Vivaldi') }).id, 'vivaldi');
  // Brave says nothing in its user agent, and older ones nothing in the brands either: navigator.brave is there.
  assert.deepEqual(short(browserOf({ ...chromeUa, brave: true })), ['brave', 'Brave', 'chrome', true, false]);
  // Arc, and Vivaldi as it ships, say "Google Chrome": told Chrome, which is the store they add from.
  assert.equal(browserOf({ ...chromeUa, brands: brands('Google Chrome') }).name, 'Chrome');
  // A Chromium nobody named: still the Chrome Web Store, and not called Chrome.
  assert.deepEqual(short(browserOf({ ...chromeUa, brands: brands() })), ['chromium', 'this browser', 'chrome', true, false]);
  for (const b of ['chrome', 'edge', 'brave', 'opera', 'vivaldi']) assert.ok(STORE_IDS.includes(of(UA[b] ?? UA.chrome, b === 'brave' ? { brave: true } : {}).stores[0]));
});

test('phones and tablets: no browser there takes the wallet yet, and each is called what it is', () => {
  assert.deepEqual(short(of(UA.iphone)), ['ios-safari', 'Safari on iPhone', '-', false, true]);
  assert.deepEqual(short(of(UA.ipad)), ['ios-safari', 'Safari on iPad', '-', false, true]);
  // An iPad says it is a Mac; a Mac has no touch screen.
  assert.deepEqual(short(of(UA.safari, { maxTouchPoints: 5, platform: 'MacIntel' })), ['ios-safari', 'Safari on iPad', '-', false, true]);
  assert.deepEqual(short(of(UA.safari, { maxTouchPoints: 0, platform: 'MacIntel' })), ['safari', 'Safari', 'safari', true, false]);
  // Chrome, Firefox and Edge on an iPhone are Safari underneath and take no extensions at all.
  assert.deepEqual(short(of(UA.iphoneChrome)), ['ios-other', 'Chrome on iPhone', '-', false, true]);
  assert.deepEqual(short(of(UA.iphoneFirefox)), ['ios-other', 'Firefox on iPhone', '-', false, true]);
  assert.deepEqual(short(of(UA.iphoneEdge)), ['ios-other', 'Edge on iPhone', '-', false, true]);
  assert.deepEqual(short(of(UA.androidChrome)), ['android', 'Chrome on Android', '-', false, true]);
  assert.deepEqual(short(of(UA.androidFirefox)), ['android', 'Firefox on Android', '-', false, true]);
  assert.deepEqual(short(of(UA.samsung)), ['android', 'Samsung Internet on Android', '-', false, true]);
  assert.deepEqual(short(browserOf({ userAgent: UA.chrome, brands: brands('Google Chrome'), platform: 'Android', mobile: true })), ['android', 'Chrome on Android', '-', false, true], '"desktop site" on a phone is still a phone');
});

test('what cannot be told is "unknown", never a guess', () => {
  for (const ua of [UA.curl, '', undefined, null, 'Mozilla/5.0']) assert.deepEqual(short(of(ua)), ['unknown', '', '-', false, false], String(ua));
  assert.deepEqual(short(browserOf()), ['unknown', '', '-', false, false]);
  assert.deepEqual(short(browserOf({ userAgent: 'Mozilla/5.0 (Mobile; rv:48.0) Gecko/48.0 KAIOS/2.5', mobile: undefined })).slice(0, 1), ['unknown']);
  // Safari's words on a Windows machine are not Safari.
  assert.equal(of('Mozilla/5.0 (Windows NT 10.0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/5.1 Safari/605.1.15').id, 'unknown');
});

test('what a page hands over: read from navigator, whatever is missing', () => {
  assert.deepEqual(seen({ navigator: { userAgent: UA.firefox, platform: 'MacIntel', maxTouchPoints: 0 } }), { userAgent: UA.firefox, brands: undefined, mobile: undefined, platform: 'MacIntel', maxTouchPoints: 0, brave: false });
  assert.deepEqual(seen({ navigator: { userAgent: UA.chrome, userAgentData: { brands: brands('Brave'), mobile: false, platform: 'macOS' }, brave: {} } }).brave, true);
  assert.equal(browserOf(seen({})).id, 'unknown');
});

const GOOD = {
  chrome: 'https://chromewebstore.google.com/detail/cardafin-web-wallet/abcdefghijklmnopabcdefghijklmnop',
  edge: 'https://microsoftedge.microsoft.com/addons/detail/cardafin-web-wallet/abcdefghijklmnopabcdefghijklmnop',
  firefox: 'https://addons.mozilla.org/en-US/firefox/addon/cardafin-web-wallet/',
  safari: 'https://apps.apple.com/app/cardafin-web-wallet/id0000000000',
};

test('a store link: https, on that store\'s own host, and nothing else', () => {
  for (const id of STORE_IDS) assert.equal(checkStoreLink(id, GOOD[id]), GOOD[id], id);
  assert.equal(checkStoreLink('chrome', 'https://chrome.google.com/webstore/detail/x/abcdefghijklmnopabcdefghijklmnop'), 'https://chrome.google.com/webstore/detail/x/abcdefghijklmnopabcdefghijklmnop', 'the older address of the same store');
  assert.equal(checkStoreLink('chrome', `  ${GOOD.chrome}  `), GOOD.chrome);
  for (const [why, store, link] of [
    ['http', 'chrome', GOOD.chrome.replace('https:', 'http:')],
    ['another store\'s host', 'chrome', GOOD.firefox],
    ['another store\'s host', 'firefox', GOOD.chrome],
    ['a host that only ends like the store\'s', 'chrome', 'https://evilchromewebstore.google.com/detail/x'],
    ['the store\'s host as a subdomain of another', 'chrome', 'https://chromewebstore.google.com.evil.example/detail/x'],
    ['the store\'s host in the path', 'firefox', 'https://evil.example/addons.mozilla.org/firefox/addon/x'],
    ['a name before the host', 'firefox', 'https://addons.mozilla.org@evil.example/firefox/addon/x'],
    ['a name and password', 'safari', 'https://user:pass@apps.apple.com/app/x'],
    ['a port', 'edge', 'https://microsoftedge.microsoft.com:8443/addons/detail/x'],
    ['a script', 'chrome', 'javascript:alert(1)'],
    ['a data address', 'chrome', 'data:text/html,<p>'],
    ['a download', 'chrome', 'https://cardafin.com/wallet.crx'],
    ['a link shortener', 'safari', 'https://apple.co/x'],
    ['not a link', 'chrome', 'chromewebstore.google.com/detail/x'],
    ['empty', 'chrome', ''],
    ['not text', 'chrome', { href: GOOD.chrome }],
    ['nothing', 'chrome', undefined],
    ['no such store', 'opera', GOOD.chrome],
    ['very long', 'chrome', `${GOOD.chrome}?${'x'.repeat(600)}`],
  ]) assert.equal(checkStoreLink(store, link), null, why);
});

test('the links a page uses: the four stores, each checked or null, whatever the server said', () => {
  const none = { chrome: null, edge: null, firefox: null, safari: null };
  assert.deepEqual(storeLinks(GOOD), GOOD);
  assert.deepEqual(storeLinks({ ...GOOD, chrome: 'https://evil.example/', extra: GOOD.chrome }), { ...GOOD, chrome: null });
  for (const not of [null, undefined, [], 'x', 1, {}, [GOOD]]) assert.deepEqual(storeLinks(not), none);
});

test('the page and the server keep the same stores and the same hosts, and agree on every link', async () => {
  const server = await import('../src/http/wallet-stores.ts');
  assert.equal(server.WALLET_STORES_PATH, WALLET_STORES_PATH);
  assert.deepEqual(server.WALLET_STORES, STORE_IDS);
  for (const id of STORE_IDS) assert.deepEqual([...server.WALLET_STORE_HOSTS[id]], [...STORES[id].hosts], id);
  for (const id of STORE_IDS) {
    for (const link of [...Object.values(GOOD), 'http://addons.mozilla.org/x', 'https://addons.mozilla.org@evil.example/', 'https://apps.apple.com:444/', '', 'x']) {
      assert.equal(server.checkWalletStoreLink(id, link), checkStoreLink(id, link), `${id} ${link}`);
    }
  }
});

test('the file a plain file server would hand out says: in no store', async () => {
  const published = JSON.parse(await readFile(new URL(`.${WALLET_STORES_PATH}`, import.meta.url), 'utf8'));
  assert.deepEqual(published, { chrome: null, edge: null, firefox: null, safari: null });
});

test('the store links are asked for once a page, and no answer means none', async () => {
  const win = (answer) => { const w = { asked: [], fetch: async (path) => { w.asked.push(path); return answer(); } }; return w; };
  const json = (body, status = 200) => () => ({ ok: status < 300, status, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
  const good = win(json({ ...GOOD, edge: 'https://evil.example/' }));
  assert.deepEqual(await walletStores(good), { ...GOOD, edge: null });
  await walletStores(good);
  assert.deepEqual(good.asked, [WALLET_STORES_PATH]);
  const none = { chrome: null, edge: null, firefox: null, safari: null };
  assert.deepEqual(await walletStores(win(json('<!doctype html>'))), none);
  assert.deepEqual(await walletStores(win(json(GOOD, 404))), none, 'a not-found page that happens to be JSON');
  assert.deepEqual(await walletStores(win(() => { throw new Error('offline'); })), none);
});

test('is the wallet in the page: only something that can be asked to connect, at cardano.cardafin', () => {
  assert.equal(walletHere({ cardano: { cardafin: { name: 'Cardafin Web Wallet', enable: async () => ({}) } } }), true);
  assert.equal(walletHere({ cardano: { lace: { enable: async () => ({}) } } }), false, 'another wallet is not ours');
  assert.equal(walletHere({ cardano: { cardafin: {} } }), false);
  assert.equal(walletHere({}), false);
  assert.equal(walletHere({ get cardano() { throw new Error('no'); } }), false);
});

const NONE = storeLinks(null);
const plan = (ua, links = NONE, more = {}, opts = {}) => installPlan(of(ua, more), links, opts);

test('with a link for this browser\'s store: one button, "Add to <browser>", and the rest in a row', () => {
  const p = plan(UA.chrome, GOOD);
  assert.equal(p.state, 'store');
  assert.deepEqual(p.primary, { label: 'Add to Chrome', href: GOOD.chrome, store: 'chrome' });
  assert.equal(p.tester, false);
  assert.deepEqual(p.others.map((o) => [o.id, o.state, o.href]), [['edge', 'ready', GOOD.edge], ['firefox', 'ready', GOOD.firefox], ['safari', 'ready', GOOD.safari]]);
  assert.deepEqual(plan(UA.firefox, GOOD).primary, { label: 'Add to Firefox', href: GOOD.firefox, store: 'firefox' });
  assert.deepEqual(plan(UA.safari, GOOD).primary, { label: 'Add to Safari', href: GOOD.safari, store: 'safari' });
  assert.deepEqual(plan(UA.edge, GOOD).primary, { label: 'Add to Edge', href: GOOD.edge, store: 'edge' });
  assert.deepEqual(plan(UA.opera, GOOD).primary, { label: 'Add to Opera', href: GOOD.chrome, store: 'chrome' });
  assert.deepEqual(plan(UA.chrome, GOOD, { brave: true }).primary, { label: 'Add to Brave', href: GOOD.chrome, store: 'chrome' });
  assert.deepEqual(plan(UA.chrome, GOOD, { brands: brands() }).primary.label, 'Add to this browser');
  // The button never promises more than a store page: the person presses the store's own button there.
  for (const ua of [UA.chrome, UA.firefox, UA.safari, UA.edge]) assert.match(plan(ua, GOOD).say, /^Opens (the Chrome Web Store|the Mac App Store|Edge Add-ons|Firefox Add-ons)\. Press its button there\.$/);
});

test('Edge with only the Chrome Web Store listed: it can add from there, and the page says which store opens', () => {
  const p = plan(UA.edge, { ...NONE, chrome: GOOD.chrome });
  assert.deepEqual(p.primary, { label: 'Add to Edge', href: GOOD.chrome, store: 'chrome' });
  assert.equal(p.say, 'Opens the Chrome Web Store, which Edge can add from. Press its button there.');
  assert.deepEqual(p.others.map((o) => [o.id, o.state]), [['edge', 'not-yet'], ['firefox', 'not-yet'], ['safari', 'not-yet']]);
  // The other way round is not offered: Chrome cannot add from Edge's store.
  assert.equal(plan(UA.chrome, { ...NONE, edge: GOOD.edge }).primary, null);
});

test('with no link for this browser: no button, the truth, and what does work today', () => {
  const chrome = plan(UA.chrome);
  assert.deepEqual([chrome.state, chrome.primary, chrome.tester], ['not-yet', null, true]);
  assert.equal(chrome.title, 'The wallet is not in the Chrome Web Store yet.');
  assert.equal(chrome.say, 'It is not in any store yet. Testers can load it by hand.');
  assert.ok(chrome.others.every((o) => o.state === 'not-yet' && o.href === null));

  const firefox = plan(UA.firefox);
  assert.deepEqual([firefox.state, firefox.primary, firefox.tester], ['not-yet', null, false], 'loading by hand is a Chromium thing; Firefox forgets a temporary add-on when it closes');
  assert.equal(firefox.title, 'The wallet is not on Firefox Add-ons yet.');
  assert.equal(firefox.say, 'It is not in any store yet.');

  // Listed somewhere else: say where, with the link in the row.
  const safari = plan(UA.safari, { ...NONE, chrome: GOOD.chrome, firefox: GOOD.firefox });
  assert.deepEqual([safari.state, safari.primary, safari.tester], ['not-yet', null, false]);
  assert.equal(safari.title, 'The wallet is not in the Mac App Store yet.');
  assert.equal(safari.say, 'It is in the store for Chrome and Firefox.');
  assert.deepEqual(safari.others.map((o) => [o.id, o.state]), [['chrome', 'ready'], ['edge', 'not-yet'], ['firefox', 'ready']]);
  assert.equal(plan(UA.safari, { ...NONE, chrome: GOOD.chrome, edge: GOOD.edge, firefox: GOOD.firefox }).say, 'It is in the store for Chrome, Edge and Firefox.');
});

test('a phone: no button and no false hope, in Safari on an iPhone as in Chrome on one, links or not', () => {
  for (const ua of [UA.iphone, UA.ipad, UA.iphoneChrome, UA.iphoneFirefox, UA.androidChrome, UA.androidFirefox]) {
    for (const links of [NONE, GOOD]) {
      const p = plan(ua, links);
      assert.deepEqual([p.state, p.primary, p.tester], ['cannot', null, false], ua);
      assert.match(p.title, /^The wallet does not work in .+ on (iPhone|iPad|Android) yet\.$/);
      assert.equal(p.say, 'It is made for a computer. Open cardafin there to add it.');
      assert.equal(p.others.length, 4, 'every browser it is made for, with its state');
    }
  }
});

test('a browser that cannot be named: every store, none chosen for the person', () => {
  const p = plan(UA.curl, GOOD);
  assert.deepEqual([p.state, p.primary, p.tester], ['unknown', null, false]);
  assert.deepEqual(p.others.map((o) => o.id), STORE_IDS);
  assert.match(plan(UA.curl).say, /not in any browser’s store yet/);
});

test('already installed: no button at all, in any browser, whatever the links', () => {
  for (const ua of [UA.chrome, UA.firefox, UA.safari, UA.edge]) {
    for (const links of [NONE, GOOD]) {
      const p = plan(ua, links, {}, { installed: true });
      assert.deepEqual([p.state, p.primary, p.tester, p.others], ['installed', null, false, []]);
      assert.equal(p.title, 'The Cardafin Web Wallet is in this browser.');
    }
  }
});

test('the words: plain, and none that promise what is not so', () => {
  const said = [];
  for (const ua of Object.values(UA)) for (const links of [NONE, GOOD, { ...NONE, firefox: GOOD.firefox }]) for (const installed of [false, true]) {
    const p = plan(ua, links, {}, { installed });
    said.push(p.title, p.say, p.primary?.label ?? '', ...p.others.map((o) => `${o.browser} ${o.also} ${o.store}`));
  }
  said.push(...TESTER_STEPS);
  for (const text of said) {
    assert.doesNotMatch(text, /\bNFTs?\b/i, text);
    assert.doesNotMatch(text, /one[- ]click|install(s|ed)? (it )?for you|automatic/i, text);
    assert.doesNotMatch(text, /\b(he|she|his|her)\b/i, text);
    assert.doesNotMatch(text, /undefined|null|\[object/, text);
  }
});
