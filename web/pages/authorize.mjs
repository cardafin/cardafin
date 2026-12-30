// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /oauth/authorize — the consent page of "Sign in with Cardafin": which
// website, what it will learn, and two buttons. The server has already
// checked the website and where it wants the person sent back; this page
// shows it and posts the answer. Where to go next comes from the server,
// never from the address bar.
//
// Served only by the apps handler, with frame-ancestors 'none': it cannot
// be drawn inside another page.

import { api, messageOf } from '/api.mjs';
import { h, fill, short } from '/kit.mjs';
import { mark } from '/shell.mjs';
import { devConfig } from '/dev-config.mjs';

const request = location.search.replace(/^\?/, '');
const box = h('main.consent-box');
const net = h('span.tag.warn', { hidden: true });
document.body.append(h('header.slimbar.consent-bar', h('span.brand', mark(), 'Cardafin'), net), box);

devConfig().then((dev) => { if (dev) { net.textContent = 'Dev'; net.hidden = false; } });

/** Only ever to an http(s) address the server gave: the website's own return address. */
function leave(redirect) {
  let url;
  try { url = new URL(redirect); } catch { url = null; }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new Error('cardafin gave no place to go back to.');
  location.replace(url.href);
}

const stop = (title, ...content) => fill(box, h('h1', title), content);

async function draw() {
  let view;
  try {
    view = await api(`/v1/apps/consent?${request}`);
  } catch (error) {
    if (error.status === 401) return location.replace(`/signin?next=${encodeURIComponent(location.pathname + location.search)}`);
    return stop('This sign-in cannot go on', h('p', messageOf(error)), h('p.muted', 'Nothing was shared. Go back to the website and tell whoever runs it.'));
  }
  if (view.redirect) return leave(view.redirect);
  document.title = `Sign in to ${view.website} · cardafin`;

  const head = h('div.consent-site', h('span.avatar', view.website.charAt(0).toUpperCase()), h('h1', `Sign in to ${view.website}`));
  const here = `${location.pathname}${location.search}`;
  if (view.needs === 'username') {
    return fill(box, head, h('p', 'Finish your profile first: a website knows you by your username, and you have none yet.'),
      h('div.consent-go', h('a.btn.primary', { href: `/signin?next=${encodeURIComponent(here)}` }, 'Finish my profile')));
  }
  if (view.needs === 'wallet') {
    return fill(box, head, h('p', 'Add a wallet first. Signing in with cardafin tells a website you are somebody with a Cardano wallet, and your profile has none yet.'),
      h('div.consent-go', h('a.btn.primary', { href: '/wallets' }, 'Add a wallet'), h('button.btn', { type: 'button', onclick: () => answer(false) }, 'Not now')));
  }

  // Wallet names are yours to see here; the website gets the stake address only.
  const names = new Map();
  if (view.scopes.includes('wallet')) {
    const mine = await api('/v1/accounts/wallets').catch(() => null);
    for (const w of mine?.wallets ?? []) for (const s of w.stakeAccounts ?? []) names.set(s.rewardAddress, w.name);
  }
  const pick = h('select.select', { 'aria-label': 'Which wallet' }, view.wallets.map((w) =>
    h('option', { value: w.rewardAddress, selected: w.rewardAddress === view.wallet }, `${names.get(w.rewardAddress) ?? w.label ?? 'Wallet'} · ${short(w.rewardAddress, 12, 6)}`)));

  const learns = [view.scopes.includes('profile')
    ? h('li', h('b', `Your username, @${view.username}`), h('span', view.displayName ? `And the name you show, ${view.displayName}.` : 'And a number that stays the same if you change it.'))
    : h('li', h('b', 'A number that stands for you'), h('span', 'The same one every time, so it knows you again. Not your username.'))];
  if (view.email) learns.push(h('li', h('b', `Your email, ${view.email}`), h('span', 'It asked for it.')));
  if (view.scopes.includes('wallet')) {
    learns.push(h('li', h('b', 'The address of one wallet'), h('span', view.proveWallet
      ? 'It asked for it, and for that wallet to sign, so it knows the wallet is yours. With the address, anyone can look up what is in it.'
      : 'It asked for it. With the address, anyone can look up what is in it.'), pick));
  }

  const err = h('p.consent-err', { role: 'alert' });
  const yes = h('button.btn.primary', { type: 'button' }, `Sign in as @${view.username}`);
  const no = h('button.btn', { type: 'button' }, 'Not now');
  yes.addEventListener('click', () => answer(true));
  no.addEventListener('click', () => answer(false));

  async function answer(allow) {
    err.textContent = '';
    yes.disabled = no.disabled = true;
    try {
      const body = { request, allow };
      if (allow && view.scopes.includes('wallet')) {
        body.wallet = pick.value;
        if (view.proveWallet) body.proof = await prove(pick.value, names.get(pick.value) ?? 'that wallet');
      }
      const done = await api('/v1/apps/consent', { method: 'POST', body });
      leave(done.redirect);
    } catch (error) {
      err.textContent = error.details?.reason === 'wrong-proof'
        ? 'The wallet in this browser signed, but it is not the wallet you chose. Open that one in your wallet, or choose the one that is open.'
        : (error.code ? messageOf(error) : error.message);
      yes.disabled = no.disabled = false;
    }
  }

  fill(box, head,
    h('p', view.before ? 'You have signed in here before. It will learn:' : 'It will learn:'),
    h('ul.consent-learn', learns),
    h('p.consent-not', view.scopes.includes('wallet')
      ? 'It will not learn your other wallets, and it can never move anything.'
      : 'It will not learn your wallets or balances, and it can never move anything.'),
    err,
    h('div.consent-go', yes, no),
    h('p.consent-foot', 'You can stop it any time: ', h('a', { href: '/apps' }, 'Websites'), '.'));
  yes.focus();
}

/** Have the wallet in this browser sign a fresh message; the server checks it is the one chosen. */
async function prove(rewardAddress, name) {
  const [{ walletsHere }, { walletProof }] = await Promise.all([import('/pages/wallet-pick.mjs'), import('/auth.mjs')]);
  const { wallets } = await walletsHere();
  if (!wallets.length) throw new Error(`There is no wallet in this browser to sign with. Open this page in the browser that has ${name}.`);
  const { browserSigners } = await import('/signer.mjs');
  const here = await browserSigners().catch(() => []);
  // The wallet on that account now, or last time; not just the first one in the browser.
  const { chooseWallet } = await import('/wallet.mjs');
  const wallet = chooseWallet({ rewardAddresses: [rewardAddress], signers: here }) ?? wallets[0];
  const proof = await walletProof(wallet, 'proof-of-holding', { rewardAddress });
  return { nonce: proof.nonce, domain: proof.domain, signature: proof.signature };
}

async function answer(allow) {
  const done = await api('/v1/apps/consent', { method: 'POST', body: { request, allow } }).catch(() => null);
  if (done?.redirect) leave(done.redirect);
}

await draw();
