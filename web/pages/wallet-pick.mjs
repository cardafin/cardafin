// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Choosing a wallet in the browser, for the sign-in page and for "+ Add a
// wallet" on the profile page: the wallets found here (the Cardafin Web
// Wallet first), or how to get one when there is none. And the three things
// a wallet is asked to do with a profile: sign in, be added, share its
// accounts. Keys never leave the wallet; it signs a message and that is all.

import { api } from '/api.mjs';
import { h, fill } from '/kit.mjs';
import { accountKeysOf, attachWallet, rememberAddressOf, walletProof } from '/auth.mjs';
import { installDevWallet } from '/dev-wallet.mjs';
import { helpLink, openHelp } from '/help-sheet.mjs';
import { receivingWords } from '/pages/pay-parts.mjs';
import { discoverWallets, enableWallet, rewardAddressesOf, walletIcon, walletLabel } from '/wallet.mjs';
import { walletGet } from '/wallet-get.mjs';

let devWallet;
let looked = false;

/** The wallets in this browser: `{ wallets, dev }`. On the dev console a test wallet is built into the page. */
export async function walletsHere() {
  if (!looked) {
    looked = true;
    devWallet = await installDevWallet().catch(() => undefined);
  }
  // Ours first, then the others by name; each once (wallet.mjs).
  return { wallets: discoverWallets(globalThis.cardano), dev: devWallet };
}

/** What the wallet calls itself, for a person ("Lace", "Eternl"); the built-in test wallet is the Cardafin Web Wallet's own code. */
export const walletTitle = (wallet) => walletLabel(wallet);

/** Tell cardafin which accounts the wallet has (public keys only), so its money can be shown. */
async function shareAccounts(wallet, cip30, rewardAddress) {
  const accounts = await accountKeysOf(cip30);
  const own = typeof cip30.experimental?.getWalletName === 'function' ? await cip30.experimental.getWalletName().catch(() => null) : null;
  const shared = await api('/v1/accounts/wallets/connect', {
    method: 'POST',
    body: {
      rewardAddress: rewardAddress ?? (await rewardAddressesOf(cip30))[0],
      walletName: String(own || walletTitle(wallet)).slice(0, 40),
      walletApp: String(walletTitle(wallet) || 'Wallet').slice(0, 40),
      accounts,
    },
  });
  // A wallet that shares no key: its own address, so it can be paid by username from the start.
  await rememberAddressOf(cip30, accounts);
  return shared;
}

/**
 * Sign in with a wallet. A wallet on a profile signs in to it; a wallet on
 * none starts one (`created`), and its accounts are shared so the new
 * profile can show its money.
 */
export async function signInWithWallet(wallet) {
  const connected = await enableWallet(wallet, { accountKeys: true });
  const proof = await walletProof(wallet, 'login');
  const result = await api('/v1/sessions/wallet', { method: 'POST', body: { ...proof, label: walletTitle(wallet).slice(0, 40) } });
  if (result.created) {
    // Not worth failing the sign-up over: the wallet is on the profile either way.
    await shareAccounts(wallet, connected.api, proof.rewardAddress).catch(() => undefined);
  }
  return result;
}

/** Add a wallet to the signed-in profile: it signs a "link" message, and shares its accounts. */
export const addWallet = (wallet) => attachWallet(wallet);

/**
 * What to show after a wallet was added: which wallet payments to the name go to now. When adding it
 * moved them, a button puts them back (the same choice Receive saves). `added` is addWallet's answer;
 * `onChange()` runs after a switch back. Null when there is nothing to say.
 */
export function receivingNote(added, username, { onChange } = {}) {
  const words = receivingWords(added, username);
  if (!words) return null;
  const note = h(`p.note${words.moved ? '.warn' : ''}`, { id: 'receiving-note', role: 'status', dataset: { moved: String(words.moved) } }, h('b', words.text));
  if (!words.back) {
    note.append(' ', h('a', { href: '/receive' }, 'Change it on Receive'));
    return note;
  }
  const back = h('button.linkbtn', { type: 'button', id: 'receiving-back' }, words.back.label);
  back.addEventListener('click', async () => {
    back.disabled = true;
    try {
      await api('/v1/accounts/receiving', { method: 'POST', body: { receiveRewardAddress: words.back.rewardAddress } });
      const name = username ? `@${username}` : 'your name';
      note.className = 'note';
      note.dataset.moved = 'false';
      fill(note, h('b', `Payments to ${name} go to ${words.back.label.replace(/^Switch back to /, '')} again.`));
      await onChange?.();
    } catch (error) {
      back.disabled = false;
      fill(note, h('b', words.text), ' ', back, ' ', h('span', sentence(error)));
    }
  });
  note.append(' ', back, ' or choose on ', h('a', { href: '/receive' }, 'Receive'), '.');
  return note;
}

const sentence = (error) => {
  const text = String(error?.message ?? error);
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.');
};

/**
 * The list of wallets to choose from. `onPick(wallet)` does the work and may
 * throw; the message shows under the list. `onError(error, wallet)` may
 * return an element to show instead (for "that wallet is on another profile").
 */
export function walletPicker({ onPick, onError, verb = 'Connect' }) {
  const list = h('div.wallet-list');
  const error = h('div.wallet-error', { role: 'alert' });
  const el = h('div.wallet-picker', list, error);

  let shown = -1;
  let picking = false;

  let turn = 0;

  async function pick(wallet, button) {
    const mine = ++turn;
    const free = () => {
      picking = false;
      button.classList.remove('busy');
      for (const b of list.querySelectorAll('button')) b.disabled = false;
    };
    picking = true;
    fill(error);
    for (const b of list.querySelectorAll('button')) b.disabled = true;
    button.classList.add('busy');
    // Some wallets never answer (a window left open, a wallet not set up yet): say so, and let the person go on.
    const slow = setTimeout(() => {
      if (mine !== turn) return;
      const name = wallet?.name ?? 'the wallet';
      fill(error, [
        h('span.muted', `Still waiting for ${name}. Look for its window. If there is none, open ${name} and check that it is unlocked and has a wallet.`),
        h('div.row', h('button.btn.sm', { type: 'button', onclick: () => { turn += 1; fill(error); free(); } }, 'Stop waiting')),
      ]);
    }, 20000);
    try {
      await onPick(wallet);
      if (mine === turn) fill(error);
    } catch (e) {
      if (mine !== turn) return;
      // A wallet that refuses without asking (Lace, after a no on this page) asks again only after a reload.
      const reload = e?.reason === 'blocked' ? h('div.row', h('button.btn.sm', { type: 'button', onclick: () => location.reload() }, 'Reload and try again')) : null;
      fill(error, onError?.(e, wallet) ?? [h('span.err', sentence(e)), reload]);
    } finally {
      clearTimeout(slow);
      if (mine === turn) free();
    }
  }

  el.refresh = async () => {
    const { wallets, dev } = await walletsHere();
    shown = wallets.length;
    if (!wallets.length) {
      // The button for this browser's store (or, honestly, that the wallet is not in it yet). When the wallet turns
      // up — the person added it and came back — the list is drawn again with it, with no reload where the browser
      // puts a new extension into open pages.
      fill(list, h('div.note.wallet-none',
        h('b', 'No wallet found in this browser.'),
        h('p', 'A wallet is the app that holds your money. The Cardafin Web Wallet is ours.'),
        walletGet({ recheck: false, onInstalled: () => { if (!picking) el.refresh(); } }),
        h('p', 'Other Cardano wallets work too: Lace, Eternl, and others that websites can connect to. ', helpLink('which-wallets', { text: 'Which wallets work?' })),
        h('div.row',
          h('button.btn.sm', { type: 'button', onclick: () => openHelp('get-wallet') }, 'How to get a wallet'),
          h('button.btn.sm', { type: 'button', onclick: () => location.reload() }, 'I have one now'))));
      return el;
    }
    const rows = wallets.map((wallet) => {
      const title = walletTitle(wallet);
      const icon = walletIcon(wallet);
      const picture = icon ? h('img.wallet-icon', { src: icon, alt: '' }) : h('span.avatar', title.charAt(0).toUpperCase());
      const button = h('button.wallet-pick', { type: 'button' }, picture, h('b', title), h('span.go', verb));
      button.addEventListener('click', () => pick(wallet, button));
      return button;
    });
    if (dev) {
      const people = await dev.people();
      const select = h('select.select.auto', { 'aria-label': 'Test wallet', onchange: (e) => dev.use(e.target.value) },
        people.map((p) => h('option', { value: p.id, selected: p.active }, p.name)));
      rows.push(h('label.wallet-dev', h('span.tag.warn', 'Dev'), 'The built-in test wallet signs as', select));
    }
    fill(list, rows);
    return el;
  };
  el.refresh();
  // A wallet extension (and a wallet app's own browser on a phone) may put
  // itself in the page a moment after the page starts: look again, a few times.
  const relook = () => {
    if (!picking && shown !== -1 && discoverWallets(globalThis.cardano).length !== shown) el.refresh();
  };
  for (const ms of [400, 1500, 4000]) setTimeout(relook, ms);
  // Back on this tab — from a browser's store, most likely, with a wallet just added: look again.
  document.addEventListener('visibilitychange', () => { if (el.isConnected && document.visibilityState === 'visible') relook(); });
  window.addEventListener('focus', () => { if (el.isConnected) relook(); });
  return el;
}
