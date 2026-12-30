// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Which of your accounts can sign right now, in this browser — asked of the
// wallets that already let this site in (CIP-30 isEnabled), so no window
// ever opens just to find out. A wallet lists the stake addresses it will
// sign for (the active account first); anything else needs the wallet
// switched, another device, or "sign another way".

import { discoverWallets, rememberedRewards, rememberWallet, rewardAddressesOf, walletLabel } from './wallet.mjs';

/**
 * Every wallet in this browser that already let this site in:
 * `{ wallet, name, walletName, active, rewardAddresses }`. Never opens a window.
 *
 * A wallet that says it is enabled is asked which accounts it is on now. One
 * that says it is not, but let this site in before, is listed from what was
 * remembered then (`remembered: true`): Lace answers "not enabled" on every
 * fresh page until it is asked to connect again, and asking could open its
 * window. Whether it is still on that account is checked when it signs.
 */
export async function browserSigners(cardano = globalThis.window?.cardano) {
  const out = [];
  for (const wallet of discoverWallets(cardano)) {
    const name = walletLabel(wallet);
    const before = () => {
      const rewardAddresses = rememberedRewards(wallet);
      if (rewardAddresses.length) out.push({ wallet, name, walletName: null, active: rewardAddresses[0], rewardAddresses, remembered: true });
    };
    try {
      if (typeof wallet.isEnabled !== 'function' || (await wallet.isEnabled()) !== true) {
        before();
        continue;
      }
      const api = await wallet.enable();
      const rewardAddresses = await rewardAddressesOf(api);
      if (!rewardAddresses.length) continue;
      rememberWallet(wallet, rewardAddresses);
      const walletName = typeof api.experimental?.getWalletName === 'function' ? await api.experimental.getWalletName().catch(() => null) : null;
      out.push({ wallet, name, walletName, active: rewardAddresses[0], rewardAddresses });
    } catch {
      // a wallet that is locked or refuses: it simply cannot sign now
    }
  }
  return out;
}

/**
 * The wallet to ask for a signature by one of `rewardAddresses`, given what
 * browserSigners() found: `{ wallet, known }`.
 *
 * `known`: a wallet here is on that account now (or was, last time). If none
 * is, the wallets not heard from are still worth asking: "not enabled" only
 * means the wallet has not been asked on this page (Lace says so after every
 * reload, and lets the site back in without a window). Only a wallet that is
 * connected now and on another account is ruled out. `wallet` is null when
 * that is true of every wallet here, or there is none.
 * `app`: the wallet app the account was added with ("Lace"). If that app is
 * in this browser, no other wallet is asked in its place.
 */
export function signerFor(rewardAddresses, signers, { app, cardano = globalThis.window?.cardano } = {}) {
  const wallets = discoverWallets(cardano);
  const on = (s) => rewardAddresses.some((r) => s.rewardAddresses.includes(r)) && wallets.includes(s.wallet);
  const known = signers.find((s) => !s.remembered && on(s)) ?? signers.find(on);
  if (known) return { wallet: known.wallet, known: true };
  const elsewhere = new Set(signers.filter((s) => !s.remembered).map((s) => s.wallet));
  const heard = new Set(signers.map((s) => s.wallet));
  // Wallets never heard from first; then ones remembered on another account (they may have been switched back).
  const open = [...wallets.filter((w) => !heard.has(w)), ...wallets.filter((w) => heard.has(w) && !elsewhere.has(w))];
  const isApp = (w) => w.name === app || walletLabel(w) === app;
  const pool = app && wallets.some(isApp) ? open.filter(isApp) : open;
  return { wallet: pool[0] ?? null, known: false };
}

/**
 * Can this account sign now? `account`: `{ rewardAddress, linked, walletName, accountIndex }`.
 * Returns `{ state, text, signer? }` where state is
 *   'now'      — a wallet here will sign for it;
 *   'switch'   — it is yours (proven), but no wallet here is on it now;
 *   'elsewhere'— watched: no wallet here holds its key;
 *   'unknown'  — no wallet here has let this site in yet.
 */
export function signState(account, signers) {
  const signer = signers.find((s) => s.rewardAddresses.includes(account.rewardAddress));
  const where = `${account.walletName ?? 'its wallet'}${account.accountIndex === null || account.accountIndex === undefined ? '' : ` · account ${account.accountIndex}`}`;
  if (signer?.remembered) return { state: 'now', signer, text: `${signer.name} signs for it. It will ask you first.` };
  if (signer) return { state: 'now', signer, text: `${signer.name}${signer.walletName ? ` (${signer.walletName})` : ''} can sign for it now.` };
  if (!signers.length) return { state: 'unknown', text: 'No wallet connected here yet. It will ask when you sign.' };
  const on = signers.map((s) => `${s.name}${s.walletName ? ` is on ${s.walletName}` : ''}`).join('; ');
  if (account.linked) return { state: 'switch', text: `Switch your wallet to ${where} to sign (${on}).` };
  return { state: 'elsewhere', text: `No wallet here holds this account's key (${on}). Sign another way.` };
}

/**
 * What to tell someone whose wallet here is on another account than the one
 * that must sign (`walletName`: what cardafin calls the wallet it comes out
 * of). Our own wallet says which of its wallets it is on; Lace, Eternl and
 * the rest only give the stake address, so the account is named by that.
 */
export function otherAccountText(signers, walletName, rewardAddresses = [], { again = true } = {}) {
  const then = again ? 'then sign again.' : 'then sign.';
  // The right wallet, on another of its accounts ("is on Ivan. Open Ivan in it" told nobody what to do).
  if (signers.length && signers.some((s) => s.walletName === walletName)) {
    const stake = rewardAddresses[0] ? ` (stake address ${rewardAddresses[0].slice(0, 14)}…${rewardAddresses[0].slice(-6)})` : '';
    return `The wallet in this browser is on another account of ${walletName}. In the wallet, use the account this comes out of${stake}; if it is not listed there yet, add it with "+ Account". ${then[0].toUpperCase()}${then.slice(1)}`;
  }
  if (signers.length && signers.every((s) => s.walletName)) {
    return `The wallet in this browser is on ${signers.map((s) => s.walletName).join(', ')}. Open ${walletName} in it, ${then}`;
  }
  const names = [...new Set(signers.map((s) => s.name))];
  const who = names.length ? names.join(' and ') : 'Your wallet';
  const stake = rewardAddresses[0] ? ` (stake address ${rewardAddresses[0].slice(0, 14)}…${rewardAddresses[0].slice(-6)})` : '';
  return `${who} ${names.length > 1 ? 'are' : 'is'} on another account. Switch to the account this comes out of${stake}, ${then}`;
}

/** A short tag for lists: "Can sign" / "Switch wallet" / "Sign elsewhere". */
export function signTag(state) {
  return { now: 'Can sign', switch: 'Switch wallet', elsewhere: 'Sign elsewhere', unknown: '' }[state] ?? '';
}

// --- the pieces pages share --------------------------------------------------------------------

const make = (tag, props = {}, ...children) => {
  const node = Object.assign(globalThis.document.createElement(tag), props);
  node.append(...children.filter((c) => c !== undefined && c !== null && c !== false));
  return node;
};

/** The line under a "pay from" choice: can it sign now, and if not, what to do. */
export function signStatusLine(account, signers, onRecheck) {
  const st = signState(account, signers);
  const line = make('p', { className: `sign-line ${st.state}` }, make('span', { textContent: st.text }));
  if (st.state !== 'now' && onRecheck) {
    const again = make('button', { type: 'button', className: 'btn btn-quiet btn-sm', textContent: 'Check again' });
    again.addEventListener('click', onRecheck);
    line.append(again);
  }
  line.dataset.state = st.state;
  return line;
}

/**
 * "Sign another way": the transaction to copy out to any wallet or tool that
 * signs Cardano transactions, and a box for what it gives back — a witness
 * set, or the whole signed transaction. `submit(hex)` sends it in.
 */
export function signElsewhere({ txHex, submit, onDone }) {
  const copy = make('button', { type: 'button', className: 'btn btn-ghost btn-sm', textContent: 'Copy the transaction' });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(txHex);
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Select it below';
    }
  });
  const raw = make('textarea', { className: 'input mono', readOnly: true, rows: 3, value: txHex });
  const back = make('textarea', { className: 'input mono', rows: 3, placeholder: 'Paste the witness set or the signed transaction (hex)' });
  const go = make('button', { type: 'button', className: 'btn btn-primary btn-sm', textContent: 'Submit the signed transaction' });
  const err = make('p', { className: 'error-text' });
  go.addEventListener('click', async () => {
    err.textContent = '';
    const hex = back.value.trim().replace(/\s+/g, '');
    if (!/^([0-9a-fA-F]{2})+$/.test(hex)) {
      err.textContent = 'Paste hex: the witness set or the signed transaction.';
      return;
    }
    go.disabled = true;
    try {
      onDone(await submit(hex.toLowerCase()));
    } catch (error) {
      err.textContent = error?.message ?? String(error);
      go.disabled = false;
    }
  });
  return make('details', { className: 'elsewhere' },
    make('summary', { textContent: 'Sign another way' }),
    make('p', { className: 'hint', textContent: 'Sign this transaction (CBOR hex) in any wallet or tool, then paste back the witness set or the signed transaction.' }),
    raw, make('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, copy), back, make('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, go), err);
}
