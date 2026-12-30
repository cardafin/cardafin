// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Copying, for the wallet's own pages (the worker has no clipboard).
//
// Other programs — and every web page the person pastes into — read the
// clipboard. So:
//   * only public things are ever copied: an address, a transaction id, an
//     account public key. There is no "copy the recovery phrase": the words
//     are shown, to be written down (lib/service.js revealWords);
//   * what was copied is taken off the clipboard again after CLEAR_AFTER_MS,
//     if it is still what is there (the person may have copied something
//     else meanwhile: that is left alone). Reading the clipboard back needs
//     the page to have focus; where the browser refuses, nothing is cleared
//     and `cleared` says so.
//
//   copyThenClear(text, { clipboard, setTimer, ms }) -> { copied, clear: Promise<{ cleared, reason? }>, cancel() }
//
// A popup that closes takes its timer with it: the clipboard is then left as
// it is. That is the browser's limit, not a choice (THREAT-MODEL.md says so).

export const CLEAR_AFTER_MS = 60_000;

/** Words the pages must never hand to this file: anything that is a secret. */
const looksSecret = (text) => {
  const words = String(text).trim().toLowerCase().split(/\s+/);
  if ([12, 15, 18, 21, 24].includes(words.length) && words.every((w) => /^[a-z]{3,8}$/.test(w))) return true;
  return /\b(root_xsk|acct_xsk|addr_xsk|stake_xsk|ed25519e?_sk|xprv)1[0-9a-z]{20,}/.test(String(text));
};

export async function copyThenClear(text, { clipboard = globalThis.navigator?.clipboard, setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout, ms = CLEAR_AFTER_MS } = {}) {
  const value = String(text ?? '');
  if (value === '') throw new Error('nothing to copy');
  if (looksSecret(value)) throw new Error('a recovery phrase or a private key is never put on the clipboard');
  if (!clipboard?.writeText) throw new Error('this page cannot copy');
  await clipboard.writeText(value);
  let timer;
  let settle;
  const clear = new Promise((resolve) => {
    settle = resolve;
    timer = setTimer(async () => {
      try {
        if (typeof clipboard.readText !== 'function') return resolve({ cleared: false, reason: 'cannot-read' });
        const now = await clipboard.readText();
        if (now !== value) return resolve({ cleared: false, reason: 'changed' });
        await clipboard.writeText('');
        return resolve({ cleared: true });
      } catch {
        return resolve({ cleared: false, reason: 'refused' });
      }
    }, ms);
  });
  return {
    copied: true,
    clear,
    cancel() {
      clearTimer?.(timer);
      settle({ cleared: false, reason: 'cancelled' });
    },
  };
}
