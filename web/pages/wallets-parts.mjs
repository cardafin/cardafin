// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What /wallets and /wallet both need: telling coins from tokens, the small
// sums under a balance, which browser wallet signs, and "Add a wallet".

import { messageOf } from '/api.mjs';
import { attachWallet, pasteAccountKey } from '/auth.mjs';
import { installDevWallet } from '/dev-wallet.mjs';
import { h, fill, ada, qty, modal, toast } from '/kit.mjs';
import { browserSigners } from '/signer.mjs';
import { isCoin, isKept, tokenName } from '/token-window.mjs';
import { receivingNote } from '/pages/wallet-pick.mjs';
import { chooseWallet, discoverWallets, walletIcon, walletLabel } from '/wallet.mjs';

/** Everything in a portfolio that is not ADA. */
export const holdingsOf = (p) => [...(p?.tokens ?? []), ...(p?.nfts ?? [])];

/**
 * A portfolio in the three heaps the pages show: coins, tokens, and tokens
 * that came unasked (`unasked`: units the server says nobody asked for;
 * one you starred to keep, or chose to show with your coins, is not apart).
 */
export function heaps(portfolio, unasked = new Set()) {
  const out = { coins: [], tokens: [], apart: [] };
  for (const t of holdingsOf(portfolio)) {
    if (isCoin(t)) out.coins.push(t);
    else if (unasked.has(t.unit) && !isKept(t.unit)) out.apart.push(t);
    else out.tokens.push(t);
  }
  const byAmount = (a, b) => tokenName(a).localeCompare(tokenName(b));
  out.coins.sort(byAmount);
  out.tokens.sort(byAmount);
  return out;
}

/** "DRIP 120  PLOT 6  11 tokens", in the mono face. */
export function coinLine(portfolio, { max = 3 } = {}) {
  const { coins, tokens, apart } = heaps(portfolio);
  const rest = tokens.length + apart.length + Math.max(0, coins.length - max);
  const parts = coins.slice(0, max).map((t) => h('span', `${tokenName(t)} ${qty(t.quantity, t.decimals)}`));
  if (rest) parts.push(h('span', `${rest} token${rest === 1 ? '' : 's'}`));
  return parts.length ? h('div.coinline.num', parts) : null;
}

/** "₳14.94 +1": the ADA, and how many other things are with it. */
export function adaPlus(portfolio) {
  const n = holdingsOf(portfolio).length;
  return `${ada(portfolio.lovelace)}${n ? ` +${n}` : ''}`;
}

/**
 * The sums under a balance. `accounts`: [{ lovelace, rewardsLovelace, staked }].
 * usable = ADA not holding a token in place; staked = the share of ADA in
 * accounts that have a pool.
 */
export function sums(portfolio, accounts) {
  const total = BigInt(portfolio.lovelace ?? 0);
  const locked = BigInt(portfolio.lockedLovelace ?? 0);
  let staked = 0n, rewards = 0n;
  for (const a of accounts) {
    if (a.staked) staked += BigInt(a.lovelace ?? 0);
    rewards += BigInt(a.rewardsLovelace ?? 0);
  }
  return { total, locked, usable: total - locked, rewards, stakedPercent: total > 0n ? Number((staked * 1000n) / total) / 10 : 0 };
}

export const percent = (n) => `${Math.round(n)}%`;

export const ABOUT_USABLE = 'ADA you can send right now. A little ADA has to stay with tokens; that part is not counted here.';
export const ABOUT_STAKED = 'The share of your ADA in accounts that have a stake pool. Staked ADA earns a little more ADA, stays in your account, and can be spent at any time.';

// ---- the wallet in this browser ---------------------------------------------------

let dev;
/** On the dev console, with no wallet extension: the built-in test wallet. Resolves to { people(), use(id) } or undefined. */
export function devWallet() {
  dev ??= installDevWallet().catch(() => undefined);
  return dev;
}

/**
 * An account's name in a list: "Grace /1". A wallet that shares no account
 * key (Lace, and most wallets) never says which number its account is, so
 * that account goes by the wallet's name alone, and by the ends of its
 * stake address when the wallet has several such.
 */
export function accountLabel(walletName, account, siblings = 1) {
  const index = account?.accountIndex;
  if (index !== null && index !== undefined) return `${walletName} /${index}`;
  const stake = String(account?.rewardAddress ?? '');
  return siblings > 1 && stake ? `${walletName} (${stake.slice(0, 11)}…${stake.slice(-6)})` : walletName;
}

/** The browser wallet to sign with: the one this wallet was linked with, or the only one there is. */
export async function signingWallet(label, walletName) {
  const tools = await devWallet();
  // Development only: the built-in test wallet answers as the test wallet of the same name.
  if (tools && walletName) {
    const person = (await tools.people().catch(() => [])).find((p) => p.name === walletName);
    if (person && !person.active) await tools.use(person.id);
  }
  // The wallet app this one was added with ("Lace", "Eternl", …), else the first there is.
  const wallet = chooseWallet({ app: label });
  if (!wallet) throw new Error('There is no Cardano wallet in this browser to approve it with.');
  return wallet;
}

/** The line under the wallet list: is a wallet connected here now? With "Check again". */
export function connectedNote() {
  const el = h('p.muted');
  const check = async () => {
    await devWallet();
    const signers = await browserSigners().catch(() => []);
    const again = h('button.linkbtn', { type: 'button', onclick: check }, 'Check again');
    if (!signers.length) fill(el, 'Your wallet in this browser is not connected now. It asks you when there is something to approve. ', again);
    else {
      const names = signers.map((s) => s.walletName ?? s.name);
      fill(el, `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} connected in this browser. `, again);
    }
  };
  check();
  return el;
}

// ---- Add a wallet ---------------------------------------------------------------------

/**
 * The "Add a wallet" window: connect a wallet in this browser (it shares its
 * accounts and signs a message; no key leaves it), or watch an account by
 * its public key. Calls onDone(result) after one is added.
 */
export async function addWalletWindow(app, onDone) {
  const tools = await devWallet();
  const error = h('p.neg', { role: 'alert' });
  const list = h('div.stack');
  const m = modal({ title: 'Add a wallet', body: [] });
  m.el.classList.add('tokwin');

  const connect = async (wallet, button) => {
    error.textContent = '';
    button.disabled = true;
    try {
      const result = await attachWallet(wallet);
      const n = result.listed.length;
      toast(`${result.wallet.name} added, with ${n} account${n === 1 ? '' : 's'}`);
      // Adding it moved payments to the @name: the window stays to say so, with the way back. Else it closes as before.
      const moved = result.receiving?.moved ? receivingNote(result, app.profile?.username) : null;
      if (moved) {
        m.el.querySelector('.modal-head h2')?.replaceChildren('Wallet added');
        fill(m.body, h('div.box-body', moved, h('div.row.end', h('button.btn.primary', { type: 'button', onclick: () => m.close() }, 'Done'))));
      } else {
        m.close();
      }
      await onDone(result);
    } catch (e) {
      // A wallet that refuses without asking (Lace, after a no on this page) asks again only after a reload.
      fill(error, messageOf(e), e?.reason === 'blocked' ? [' ', h('button.linkbtn', { type: 'button', onclick: () => location.reload() }, 'Reload and try again')] : null);
      button.disabled = false;
    }
  };

  const wallets = discoverWallets(window.cardano);
  if (!wallets.length) {
    list.append(h('p.note', 'There is no Cardano wallet in this browser. Add the Cardafin Web Wallet and open this again. Other Cardano wallets, such as Lace and Eternl, work too. ', h('a', { href: '/help#which-wallets', target: '_blank', rel: 'noopener' }, 'Which wallets work?')));
  }
  for (const wallet of wallets) {
    const go = h('button.btn', { type: 'button' }, 'Connect');
    go.addEventListener('click', () => connect(wallet, go));
    const title = walletLabel(wallet);
    const icon = walletIcon(wallet) ? h('img.wallet-ic', { src: walletIcon(wallet), alt: '' }) : h('span.avatar', title.charAt(0).toUpperCase());
    list.append(h('div.row.spread', h('span.asset', icon, h('b', title)), go));
  }

  // Development only: which of the built-in test wallets answers.
  let people = null;
  if (tools) {
    const all = await tools.people().catch(() => []);
    if (all.length) {
      people = h('div.field',
        h('label', { for: 'dev-person' }, h('span.tag.warn', 'Development only'), ' Test wallet to connect'),
        h('select.select', { id: 'dev-person', onchange: (e) => tools.use(e.target.value) }, all.map((p) => h('option', { value: p.id, selected: p.active }, p.name))));
    }
  }

  const key = h('input.input.mono.grow', { id: 'watch-key', placeholder: 'acct_xvk1…', autocomplete: 'off', spellcheck: false });
  const watch = h('form.stack', {
    onsubmit: async (e) => {
      e.preventDefault();
      error.textContent = '';
      try {
        const r = await pasteAccountKey(key.value.trim());
        m.close();
        toast(r.watchOnly ? 'Added to watch. It is not counted as yours until its wallet proves it.' : 'Account key added');
        await onDone(r);
      } catch (err) {
        error.textContent = messageOf(err);
      }
    },
  }, h('div.field', h('label', { for: 'watch-key' }, 'Account key'), h('div.row', key, h('button.btn', { type: 'submit' }, 'Watch')),
    h('span.hint', 'A public key: it shows the account, and cannot spend. Never paste a recovery phrase or a private key anywhere.')));

  fill(m.body,
    h('p', 'Connect a wallet in this browser. It shares its accounts and signs a message to show it is yours. Your keys stay in the wallet.'),
    people, list, error,
    h('details.tokwin-more', h('summary', 'Only watch an account'), watch));
  return m;
}

/** Open the receipt for something in "Lately"; if the receipt window is not there, go to History. */
export async function openReceiptFor(app, item) {
  try {
    const { openReceipt } = await import('/receipt.mjs');
    await openReceipt(app, item);
  } catch {
    location.href = `/history?open=${encodeURIComponent(item.id)}`;
  }
}
