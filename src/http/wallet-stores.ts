// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Where the Cardafin Web Wallet can be added from: one optional link per
// browser store, set by whoever runs the site, read by the pages.
//
// A website cannot install a browser extension. What the "Get the wallet"
// button can do is open the right store for the visitor's browser; the store
// has the browser's own install button. So the site needs to know one thing
// per store: the address of the wallet's listing, once there is one.
//
//   CARDAFIN_WALLET_STORE_CHROME    https://chromewebstore.google.com/detail/…
//   CARDAFIN_WALLET_STORE_EDGE      https://microsoftedge.microsoft.com/addons/detail/…
//   CARDAFIN_WALLET_STORE_FIREFOX   https://addons.mozilla.org/firefox/addon/…
//   CARDAFIN_WALLET_STORE_SAFARI    https://apps.apple.com/app/…
//
// Each is used only if it is an https address on that store's own host.
// Anything else — a typo, a link shortener, somebody's download page — is
// left out (and said in the log when the server starts): a button that
// promises a browser's store must never open anything else. With no link for
// a store the pages say the wallet is not in that store yet.
//
// The pages ask /wallet-stores.json. The server answers it from its settings;
// the file of that name in web/ (all four null) is what a plain file server
// would hand out. web/browser.mjs checks every link again before using it.

/** The stores, and the hosts a link to each may be on. web/browser.mjs has the same list (a test keeps them alike). */
export const WALLET_STORE_HOSTS = {
  chrome: ["chromewebstore.google.com", "chrome.google.com"],
  edge: ["microsoftedge.microsoft.com"],
  firefox: ["addons.mozilla.org"],
  safari: ["apps.apple.com"],
} as const;

export type WalletStore = keyof typeof WALLET_STORE_HOSTS;
export const WALLET_STORES = Object.keys(WALLET_STORE_HOSTS) as WalletStore[];

/** What the pages are told: for each store, the wallet's listing there or null. */
export type WalletStoreLinks = Record<WalletStore, string | null>;

/** Where the pages ask. */
export const WALLET_STORES_PATH = "/wallet-stores.json";

/** The setting that holds a store's link. */
export const walletStoreVariable = (store: WalletStore): string => `CARDAFIN_WALLET_STORE_${store.toUpperCase()}`;

/** The link as it may be handed out (https, that store's own host, no port, no name or password), or null. */
export function checkWalletStoreLink(store: WalletStore, link: unknown): string | null {
  if (typeof link !== "string" || link.length > 500) return null;
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") return null;
  if (!(WALLET_STORE_HOSTS[store] as readonly string[]).includes(url.hostname.toLowerCase())) return null;
  return url.href;
}

/** The links from the environment, and the settings that were there and are not a link to their store. */
export function walletStoresFrom(env: Record<string, string | undefined>): { links: WalletStoreLinks; ignored: string[] } {
  const links = { chrome: null, edge: null, firefox: null, safari: null } as WalletStoreLinks;
  const ignored: string[] = [];
  for (const store of WALLET_STORES) {
    const raw = (env[walletStoreVariable(store)] ?? "").trim();
    if (raw === "") continue;
    const link = checkWalletStoreLink(store, raw);
    if (link === null) ignored.push(walletStoreVariable(store));
    links[store] = link;
  }
  return { links, ignored };
}

/** The answer to WALLET_STORES_PATH, as text. Nothing but the four links. */
export const walletStoresBody = (links: WalletStoreLinks): string =>
  JSON.stringify(Object.fromEntries(WALLET_STORES.map((store) => [store, checkWalletStoreLink(store, links[store])])));
