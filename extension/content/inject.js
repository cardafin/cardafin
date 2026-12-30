// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Page world (manifest "world": "MAIN"): window.cardano.cardafin, the CIP-30
// entry point a site discovers. It holds nothing secret and decides nothing:
// every call goes over a private MessageChannel to content/bridge.js, and the
// background decides by the origin Chrome reports for this tab.
//
// window.cardano.cardafinweb is the same object under its earlier name, so
// pages and tests written for it keep working. It is not enumerable: a site
// that lists the wallets in window.cardano sees this one once.
//
// The channel: this script makes a MessageChannel and hands one port to the
// bridge with a window message. Only the bridge (and anything else listening
// at that instant) sees that one message; the calls and answers after it
// travel on the port, not on window. If the bridge was not listening yet, it
// says so when it starts and a new channel is made.

(() => {
  if (window.cardano?.cardafin) return;

  const HELLO = 'cardafin-web-wallet:connect';
  const READY = 'cardafin-web-wallet:bridge-ready';
  const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCIgZmlsbD0ibm9uZSI+PHJlY3Qgd2lkdGg9IjI0IiBoZWlnaHQ9IjI0IiBmaWxsPSIjMjcyYzMzIi8+PHBhdGggZD0iTTE4LjUgNy4yYTggOCAwIDEgMCAwIDkuNiIgc3Ryb2tlPSIjYTJiNWRjIiBzdHJva2Utd2lkdGg9IjIiIHN0cm9rZS1saW5lY2FwPSJyb3VuZCIvPjxwYXRoIGQ9Ik0xNS40IDkuNmE0IDQgMCAxIDAgMCA0LjgiIHN0cm9rZT0iI2ZmZiIgc3Ryb2tlLXdpZHRoPSIyIiBzdHJva2UtbGluZWNhcD0icm91bmQiLz48L3N2Zz4=';

  const waiting = new Map();
  let port;
  let acked = false;
  let counter = 0;
  const queued = [];

  function onReply(event) {
    const data = event.data;
    if (data?.type === 'ack') {
      acked = true;
      for (const message of queued.splice(0)) port.postMessage(message);
      return;
    }
    const entry = waiting.get(data?.id);
    if (!entry) return;
    waiting.delete(data.id);
    if (data.ok === true) entry.resolve(data.value);
    else entry.reject(Object.freeze({ ...(data.error ?? { code: -2, info: 'the wallet did not answer' }) }));
  }

  function open() {
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = onReply;
    window.postMessage({ type: HELLO }, window.location.origin, [channel.port2]);
  }

  window.addEventListener('message', (event) => {
    if (event.source === window && event.data?.type === READY && !acked) open();
  });
  open();

  function call(method, args = []) {
    return new Promise((resolve, reject) => {
      counter += 1;
      const id = counter;
      waiting.set(id, { resolve, reject });
      const message = { id, method, args };
      if (acked) port.postMessage(message);
      else queued.push(message);
    });
  }

  // CIP-95 (governance): public keys only — the account's DRep key and its stake key.
  const cip95 = Object.freeze({
    getPubDRepKey: () => call('getPubDRepKey'),
    getRegisteredPubStakeKeys: () => call('getRegisteredPubStakeKeys'),
    getUnregisteredPubStakeKeys: () => call('getUnregisteredPubStakeKeys'),
  });
  // CIP-103 (bulk signing): several transactions, one window that shows every one of them.
  const cip103 = Object.freeze({
    signTxs: (requests) => call('signTxs', [requests]),
  });

  // CIP-30 "Full API". Hex in, hex out, errors as { code, info }.
  const api = Object.freeze({
    getNetworkId: () => call('getNetworkId'),
    getExtensions: () => call('getExtensions'),
    getUtxos: (amount, paginate) => call('getUtxos', [amount, paginate]),
    getCollateral: (params) => call('getCollateral', [params]),
    getBalance: () => call('getBalance'),
    getUsedAddresses: (paginate) => call('getUsedAddresses', [paginate]),
    getUnusedAddresses: () => call('getUnusedAddresses'),
    getChangeAddress: () => call('getChangeAddress'),
    getRewardAddresses: () => call('getRewardAddresses'),
    signTx: (tx, partialSign = false) => call('signTx', [tx, partialSign]),
    signData: (address, payload) => call('signData', [address, payload]),
    submitTx: (tx) => call('submitTx', [tx]),
    cip95,
    cip103,
    // Not CIP-30: the account public keys (as CIP-104 proposes) — of the
    // account in use, or of every account at once — the account's CIP-1852
    // index, and the wallet's name. The keys ask the person first, unless the
    // person already said yes when connecting.
    experimental: Object.freeze({
      getAccountPub: () => call('getAccountPub'),
      getAccountPubs: () => call('getAccountPubs'),
      getAccountIndex: () => call('getAccountIndex'),
      getWalletName: () => call('getWalletName'),
      // signTx, with who the page says is paid: `says` is { payee: { name: '@ben', address? } }. The window shows
      // the name as the site's word, beside the address. It changes nothing about what is signed.
      signTxSaying: (tx, partialSign = false, says = undefined) => call('signTx', [tx, partialSign, says]),
    }),
  });

  const provider = Object.freeze({
    name: 'Cardafin Web Wallet',
    icon: ICON,
    apiVersion: '1.0.0',
    supportedExtensions: Object.freeze([Object.freeze({ cip: 95 }), Object.freeze({ cip: 103 }), Object.freeze({ cip: 104 })]),
    isEnabled: () => call('isEnabled'),
    // CIP-30 enable({ extensions }): asking for { cip: 104 } adds "and let it
    // see every account" to the same connection window.
    enable: async (options) => {
      const extensions = Array.isArray(options?.extensions) ? options.extensions.map((e) => ({ cip: Number(e?.cip) })) : [];
      await call('enable', [{ extensions }]);
      return api;
    },
  });

  window.cardano = window.cardano || {};
  Object.defineProperty(window.cardano, 'cardafin', { value: provider, enumerable: true, configurable: false, writable: false });
  // The earlier name. If the older test-wallet extension is installed too, it owns that name: leave it.
  if (!('cardafinweb' in window.cardano)) {
    try {
      Object.defineProperty(window.cardano, 'cardafinweb', { value: provider, enumerable: false, configurable: true, writable: false });
    } catch {
      // another script defined it first
    }
  }
})();
