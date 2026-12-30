// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Isolated world: relays CIP-30 calls from content/inject.js to the background
// and the answers back, over the MessageChannel port inject.js hands over. It
// decides nothing about the wallet; the background identifies the page by the
// sender Chrome reports, never by anything in these messages.
//
// What it does decide: whether a message is worth passing on at all. The
// page world is the website's world — anything there can post to this port —
// so only a known method with a short list of arguments of bounded size goes
// through (the same list and limit as lib/messages.js, which the background
// checks again: test/messages.test.mjs keeps the two alike). Everything else
// is answered here with CIP-30's InvalidRequest and never reaches the wallet.

(() => {
  const HELLO = 'cardafin-web-wallet:connect';
  const READY = 'cardafin-web-wallet:bridge-ready';

  // method -> the most arguments it takes (lib/messages.js PAGE_METHODS)
  const METHODS = {
    isEnabled: 0, enable: 1, getNetworkId: 0, getExtensions: 0, getUtxos: 2, getCollateral: 1, getBalance: 0,
    getUsedAddresses: 1, getUnusedAddresses: 0, getChangeAddress: 0, getRewardAddresses: 0,
    signTx: 3, signTxs: 1, signData: 2, submitTx: 1,
    getPubDRepKey: 0, getRegisteredPubStakeKeys: 0, getUnregisteredPubStakeKeys: 0,
    getAccountPub: 0, getAccountPubs: 0, getAccountIndex: 0, getWalletName: 0,
  };
  const MAX_CHARS = 3000000;

  /** The call as it may be passed on: { method, args }, or null. */
  function checked(data) {
    if (!data || typeof data !== 'object') return null;
    const { id, method, args } = data;
    if (typeof id !== 'number' || !Number.isFinite(id)) return null;
    if (typeof method !== 'string' || !Object.prototype.hasOwnProperty.call(METHODS, method)) return null;
    const list = args === undefined ? [] : args;
    if (!Array.isArray(list)) return null;
    let length = list.length;
    while (length > 0 && (list[length - 1] === undefined || list[length - 1] === null)) length -= 1;
    if (length > METHODS[method]) return null;
    let text;
    try {
      text = JSON.stringify(list.slice(0, length));
    } catch {
      return null;
    }
    if (typeof text !== 'string' || text.length > MAX_CHARS) return null;
    // A copy made from the text: nothing but plain data goes on from here.
    return { method, args: JSON.parse(text) };
  }

  function relay(port, event) {
    const id = event.data?.id;
    const reply = (body) => {
      if (typeof id === 'number' && Number.isFinite(id)) port.postMessage({ id, ...body });
    };
    const call = checked(event.data);
    if (!call) {
      reply({ ok: false, error: { code: -1, info: 'the wallet does not take that request' } });
      return;
    }
    chrome.runtime
      .sendMessage({ type: 'cip30', method: call.method, args: call.args })
      .then((answer) => reply(answer && typeof answer.ok === 'boolean' ? (answer.ok ? { ok: true, value: answer.value } : { ok: false, error: answer.error }) : { ok: false, error: { code: -2, info: 'the wallet did not answer' } }))
      .catch(() => reply({ ok: false, error: { code: -2, info: 'the wallet is unavailable' } }));
  }

  window.addEventListener('message', (event) => {
    // From this very window, and from this page's own origin. (Any script of the page can offer a channel, as inject.js
    // does: the page world is the website's. That gives it nothing window.cardano.cardafin does not give it already —
    // every call is checked here and again in the background, and answered for the origin Chrome reports.)
    if (event.source !== window || event.origin !== window.location.origin || event.data?.type !== HELLO || !event.ports?.[0]) return;
    const port = event.ports[0];
    port.onmessage = (e) => relay(port, e);
    port.postMessage({ type: 'ack' });
  });

  // In case inject.js spoke before this listener existed.
  window.postMessage({ type: READY }, window.location.origin);
})();
