// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Cardafin wallet, built into the page. DEVELOPMENT CONSOLE ONLY.
//
// A browser with no wallet extension cannot sign in with a wallet, which
// makes wallet sign-in awkward to build. On the dev console this module runs
// the Cardafin Web Wallet's own code (test-wallet/lib/service.js, the same
// rules the extension runs) inside the page, with the ten throwaway test
// wallets, and puts it where a page looks for wallets: window.cardano.
//
// It only ever loads where /dev-config.mjs says this is the dev console.
// A production server serves neither that nor the wallet's code. The keys
// are test keys, kept in this browser's localStorage: never for real money.

import { devConfig } from './dev-config.mjs';

const STORE_KEY = 'cardafin:dev-wallet';
const PROVIDER_KEY = 'cardafinweb';
const WALLET_SOURCE = '/dev/wallet/lib/service.js';

/** The wallet's state, as one JSON value in localStorage. */
export function localStore(storage = globalThis.localStorage, key = STORE_KEY) {
  const read = () => {
    try {
      const value = JSON.parse(storage.getItem(key) ?? '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  };
  return {
    get: async () => read(),
    set: async (patch) => { storage.setItem(key, JSON.stringify({ ...read(), ...patch })); },
  };
}

/** What an approval asks, in a sentence a person can check. */
export function describeRequest(request, walletName = 'This wallet') {
  const site = String(request?.origin ?? '').replace(/^https?:\/\//, '');
  switch (request?.kind) {
    case 'connect':
      return { title: `Connect ${walletName} to ${site}?`, text: 'The site will see this wallet\'s addresses. It cannot move anything.', detail: '', share: Boolean(request.shareKeys) };
    case 'sign':
      return { title: `Sign this message as ${walletName}?`, text: 'Signing proves the wallet is yours. Nothing moves.', detail: String(request.payload?.text ?? ''), share: false };
    case 'account-key':
    case 'account-keys':
      return { title: `Share ${walletName}'s account keys with ${site}?`, text: 'Public keys only: the site can list this wallet\'s addresses and balances. It cannot spend.', detail: '', share: false };
    default:
      return { title: `Approve this request from ${site}?`, text: `Request: ${String(request?.kind ?? 'unknown')}.`, detail: '', share: false };
  }
}

/** A dialog on the page in place of the extension's approval window. Closing it is "no". */
function askOnPage(doc, nameOf) {
  return async (request) => {
    const what = describeRequest(request, await nameOf());
    const make = (tag, props = {}, ...children) => {
      const node = Object.assign(doc.createElement(tag), props);
      node.append(...children);
      return node;
    };
    const share = make('input', { type: 'checkbox', checked: true });
    const decline = make('button', { type: 'button', className: 'btn', textContent: 'Decline' });
    const approve = make('button', { type: 'button', className: 'btn primary', textContent: 'Approve' });
    const body = make('div', { className: 'modal-body' },
      make('span', { className: 'tag', textContent: 'Test wallet · development only' }),
      make('h2', { textContent: what.title }),
      make('p', { className: 'muted', textContent: what.text }));
    if (what.detail) body.append(make('pre', { className: 'dev-wallet-detail', textContent: what.detail }));
    if (what.share) body.append(make('label', { className: 'dev-wallet-share' }, share, 'Also share this wallet\'s account keys, so its balances can be listed'));
    const dialog = make('dialog', { className: 'modal' }, body, make('div', { className: 'modal-foot' }, decline, approve));
    doc.body.append(dialog);
    return new Promise((resolve) => {
      let answer = false;
      decline.addEventListener('click', () => dialog.close());
      approve.addEventListener('click', () => {
        answer = { approved: true, shareKeys: what.share && share.checked };
        dialog.close();
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(answer);
      });
      dialog.showModal();
      approve.focus();
    });
  };
}

/**
 * Put the built-in wallet in `win.cardano`, unless a real Cardafin wallet
 * extension is already there or this is not the dev console. Returns
 * `undefined` then, or `{ people(), use(id) }` to choose which test wallet signs.
 */
export async function installDevWallet(win = globalThis.window) {
  if (!win || win.cardano?.[PROVIDER_KEY]) return undefined;
  if (!(await devConfig(win))) return undefined;
  let lib;
  try {
    lib = await import(WALLET_SOURCE);
  } catch {
    return undefined;
  }

  const store = localStore(win.localStorage);
  let service;
  const nameOf = async () => (await service.wallet('status')).walletName ?? 'This wallet';
  service = lib.createWalletService({ storage: store, askUser: askOnPage(win.document, nameOf) });
  const { offeredIds } = await store.get();
  const offered = await service.wallet('offerTestWallets', [Array.isArray(offeredIds) ? offeredIds : []]);
  await store.set({ offeredIds: offered.offered });

  const origin = win.location.origin;
  const call = async (method, params = []) => {
    try {
      return await service.page(origin, method, params);
    } catch (error) {
      throw lib.toWireError(error);
    }
  };
  const methods = ['getNetworkId', 'getExtensions', 'getUtxos', 'getCollateral', 'getBalance', 'getUsedAddresses', 'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'signTx', 'signData', 'submitTx'];
  const api = Object.freeze({
    ...Object.fromEntries(methods.map((m) => [m, (...params) => call(m, params)])),
    experimental: Object.freeze(Object.fromEntries(['getAccountPub', 'getAccountPubs', 'getAccountIndex', 'getWalletName'].map((m) => [m, () => call(m)]))),
  });
  const provider = Object.freeze({
    name: 'Cardafin Wallet',
    apiVersion: '1.0.0',
    supportedExtensions: Object.freeze([Object.freeze({ cip: 104 })]),
    isEnabled: () => call('isEnabled'),
    enable: async (options) => {
      const extensions = Array.isArray(options?.extensions) ? options.extensions.map((e) => ({ cip: Number(e?.cip) })) : [];
      await call('enable', [{ extensions }]);
      return api;
    },
  });
  // Not assigned when it is there already: Typhon makes `window.cardano` a property nobody can write to, and
  // writing to it throws here (seen with Typhon 3.2.38: the built-in test wallet went missing beside it).
  if (!win.cardano) win.cardano = {};
  Object.defineProperty(win.cardano, PROVIDER_KEY, { value: provider, enumerable: true, configurable: true });

  return {
    /** The test wallets: `{ id, name, active }`. */
    async people() {
      return (await service.wallet('status')).wallets.map((w) => ({ id: w.id, name: w.name, active: w.active }));
    },
    /** Sign as this one from now on. */
    async use(id) {
      await service.wallet('selectWallet', [id]);
    },
  };
}
