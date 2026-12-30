// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /apps/pay?r=pr_… — cardafin's own window for a payment a website asked
// for. A pay button on another website opens it; nothing is ever signed
// inside that website's page. Here the person is signed in, sees who is
// paid, how much and what for, and their own wallet signs.
//
// It pays through the ordinary send routes (the payee's address stays
// private, as for any payment), then tells the server which payment it was.
// The server believes only its own record of that payment.

import { shell, mark } from '/shell.mjs';
import { api, messageOf } from '/api.mjs';
import { h, fill, ada, qty, dateTime, pill, notice } from '/kit.mjs';
import { signTxWith, walletLabel } from '/wallet.mjs';
import { browserSigners, otherAccountText, signerFor } from '/signer.mjs';
import { assetBook, canSend, loadAccounts, plainError, walletError, FEE_ROOM } from '/pages/pay-parts.mjs';
import { walletsHere } from '/pages/wallet-pick.mjs';

const app = await shell('apps', { bare: true });
const id = new URLSearchParams(location.search).get('r') ?? '';
// One box in the middle, under a slim dark bar: the mark, the network, and who is signed in.
const box = h('section.ap-pay');
app.main.classList.add('centre');
app.main.before(h('header.slimbar.ap-bar',
  h('a.brand', { href: '/', 'aria-label': 'cardafin, home' }, mark(), 'Cardafin'),
  h('div.right',
    h(`span.ap-net${app.network.test ? '.test' : ''}`, h('i', { 'aria-hidden': 'true' }), app.network.test ? `${app.network.name} test network` : app.network.name),
    h('nav.links', { 'aria-label': 'You' }, h('a', { href: '/profile' }, app.profile?.username ? `@${app.profile.username}` : 'You')))));
app.main.append(box);

const pending = {
  key: `cardafin:pay:${id}`,
  get() { try { return sessionStorage.getItem(this.key); } catch { return null; } },
  set(v) { try { v ? sessionStorage.setItem(this.key, v) : sessionStorage.removeItem(this.key); } catch { /* this window only */ } },
};

const amountOf = (r) => (r.unit === 'lovelace' ? ada(r.quantity, { full: true }) : `${qty(r.quantity, r.decimals)} ${r.ticker}`);
const closeButton = () => h('button.btn', { type: 'button', onclick: () => { window.close(); location.assign('/activity'); } }, 'Close');
const head = (title, status) => h('div.ap-pay-head', h('h1', title), status);
const row = (label, ...value) => h('div', h('dt', label), h('dd', value));
const foot = (...buttons) => h('div.box-foot', buttons);

/** Who is paid, what for, and who asked: the rows every state of this window shows. */
function facts(r, ...more) {
  return h('dl.pairs',
    row('To', r.displayName ? `${r.displayName} · ${r.to}` : r.to),
    r.note ? row('For', r.note) : null,
    r.website ? row('Asked by', r.website) : null,
    more);
}
/** The one dark row: what you pay. */
const payRow = (label, amount, small) => h('div.pay-row', h('span', label), h('span', amount, small ? h('small', small) : null));

function drawDone(r) {
  document.title = 'Paid · cardafin';
  fill(box,
    head(`Paid ${r.to}`, r.status === 'confirmed' ? pill('Paid', 'good') : pill('Sent', 'accent')),
    facts(r, r.paidAt ? row('When', dateTime(r.paidAt)) : null),
    payRow('You paid', amountOf(r)),
    h('div.box-body', notice('good', `${r.to} got ${amountOf(r)}. ${r.website ? `${r.website} has been told. ` : ''}You can close this window.`)),
    foot(h('a.btn', { href: '/activity' }, 'See it in Activity'), closeButton()));
}

async function draw() {
  let r;
  try {
    r = await api(`/v1/apps/pay?r=${encodeURIComponent(id)}`);
  } catch {
    return fill(box, head('No such payment request'), h('div.box-body', h('p', 'The link may have been cut short. Go back to the website and press its pay button again.')), foot(closeButton()));
  }
  document.title = `Pay ${r.to} · cardafin`;

  // Signed, sent, and the window was closed before cardafin heard which payment it was: say so now.
  if (r.status === 'open' && pending.get()) {
    try {
      r = await api('/v1/apps/pay/paid', { method: 'POST', body: { request: id, payment: pending.get() } });
    } catch { /* not paid after all */ }
    pending.set(null);
  }
  if (r.status === 'paid' || r.status === 'confirmed') return drawDone(r);
  /** A request that cannot be paid from here: the facts, why not, and the way out. */
  const cannot = (status, why, ...buttons) => fill(box, head(`Pay ${r.to}`, status), facts(r, row('Amount', h('span.num', amountOf(r)))), h('div.box-body', why), foot(buttons, closeButton()));
  if (r.status === 'expired') return cannot(pill('Ran out'), h('p', 'This request ran out, and nothing was paid. Press the pay button on the website again.'));
  if (app.profile?.username && r.to === `@${app.profile.username}`) return cannot(null, notice('warn', 'This asks for a payment to you. Nobody pays themselves.'));

  const book = assetBook();
  book.learn([{ unit: r.unit, ticker: r.ticker, name: r.ticker, decimals: r.decimals }]);
  const accounts = await loadAccounts(app, book);
  const need = BigInt(r.quantity) + (r.unit === 'lovelace' ? FEE_ROOM : 0n);
  // A token can lie in an account with hardly any ADA (the one payments land in): another account of the same wallet gives the ADA.
  const adaNear = (a) => accounts.some((b) => b.walletId === a.walletId && BigInt(b.spendable) >= 2_000_000n);
  const able = accounts.filter((a) => canSend(a, r.unit) >= need && (r.unit === 'lovelace' || adaNear(a)));
  if (accounts.length === 0) return cannot(pill('Not paid yet', 'warn'), notice('warn', 'Add a wallet first: there is nothing to pay from yet.'), h('a.btn.primary', { href: '/wallets' }, 'Add a wallet'));
  if (able.length === 0) return cannot(pill('Not paid yet', 'warn'), notice('warn', `None of your accounts holds ${amountOf(r)} and the network fee.`));

  const from = h('select.select', { id: 'pay-from', 'aria-label': 'Paid from' }, able.map((a) => h('option', { value: a.rewardAddress }, `${a.name} (${r.unit === 'lovelace' ? ada(a.spendable) : `${qty(canSend(a, r.unit), r.decimals)} ${r.ticker}`})`)));
  const err = h('p.err.neg', { role: 'alert' });
  const fee = row('Network fee', h('span.num'));
  const beside = row('ADA that travels with the token', h('span.num'));
  const total = h('div');
  const noFee = () => { fee.hidden = true; beside.hidden = true; fill(total, payRow('You pay', amountOf(r), '+ fee')); };
  const go = h('button.btn.primary', { type: 'button' }, `Pay ${amountOf(r)}`);
  const no = h('button.btn', { type: 'button' }, 'Not now');
  const devBox = h('div.ap-devbox', { hidden: true });
  let quote = null;

  const { dev } = await walletsHere();
  /** Development only: the built-in test wallet signs as the test person the account belongs to. */
  async function devSigner(account) {
    if (!dev) return;
    const people = await dev.people();
    const match = people.find((p) => p.name === account.walletName);
    if (match && !match.active) await dev.use(match.id);
    fill(devBox, h('span.tag.warn', 'Development only'), `The built-in test wallet signs as ${match?.name ?? people.find((p) => p.active)?.name ?? 'the wallet chosen on Send'}.`);
    devBox.hidden = false;
  }

  async function cancelQuote() {
    if (!quote) return;
    const was = quote;
    quote = null;
    pending.set(null);
    await api('/v1/accounts/send/cancel', { method: 'POST', body: { id: was.id } }).catch(() => {});
  }

  from.addEventListener('change', async () => { await cancelQuote(); noFee(); go.textContent = `Pay ${amountOf(r)}`; });
  no.addEventListener('click', async () => { await cancelQuote(); window.close(); history.length > 1 ? history.back() : location.assign('/wallets'); });

  go.addEventListener('click', async () => {
    err.textContent = '';
    go.disabled = true;
    const account = able.find((a) => a.rewardAddress === from.value);
    try {
      if (!quote) {
        // First press: build it, and show what it costs.
        quote = await api('/v1/accounts/send/quote', { method: 'POST', body: { to: { username: r.to.slice(1) }, amounts: { [r.unit]: r.quantity }, payFrom: account.rewardAddress, ...(r.note ? { note: r.note } : {}) } });
        const withToken = quote.summary.minAdaAdded && quote.summary.minAdaAdded !== '0' ? BigInt(quote.summary.minAdaAdded) : 0n;
        const extra = BigInt(quote.summary.fee) + withToken;
        fee.querySelector('.num').textContent = ada(quote.summary.fee, { full: true });
        fee.hidden = false;
        beside.querySelector('.num').textContent = ada(withToken, { full: true });
        beside.hidden = withToken === 0n;
        // ADA: one figure, the fee in it. A token: the token, and the ADA that goes with it under it.
        fill(total, r.unit === 'lovelace'
          ? payRow('You pay', ada(BigInt(r.quantity) + extra, { full: true }), 'with the fee')
          : payRow('You pay', amountOf(r), `+ ${ada(extra, { full: true })}`));
        await devSigner(account);
        go.textContent = 'Sign and pay';
        go.disabled = false;
        return;
      }
      // Second press: the wallet signs, cardafin sends.
      const here = await browserSigners().catch(() => []);
      const { wallet } = signerFor([account.rewardAddress], here, { app: (app.wallets?.wallets ?? []).find((w) => w.id === account.walletId)?.label ?? undefined });
      if (!wallet) {
        throw new Error(here.length
          ? otherAccountText(here, account.walletName, [account.rewardAddress])
          : `There is no wallet in this browser to sign with. Open this page in the browser that has ${account.walletName}.`);
      }
      let witnessSetHex;
      try {
        witnessSetHex = await signTxWith(wallet, quote.txHex, { network: app.network.chain, rewardAddresses: [account.rewardAddress] });
      } catch (e) {
        throw new Error(e?.code === undefined ? e.message : walletError(e, account.walletName, walletLabel(wallet)));
      }
      go.textContent = 'Paying…';
      pending.set(quote.id);
      await api('/v1/accounts/send/submit', { method: 'POST', body: { id: quote.id, witnessSetHex } });
      const paid = await api('/v1/apps/pay/paid', { method: 'POST', body: { request: id, payment: quote.id } });
      pending.set(null);
      drawDone(paid);
    } catch (error) {
      const gone = ['expired', 'cancelled'].includes(error?.details?.reason);
      if (gone) { quote = null; noFee(); go.textContent = `Pay ${amountOf(r)}`; }
      err.textContent = error?.code ? (error.details?.reason === 'no-match' ? messageOf(error) : plainError(error, { to: r.to, book, network: app.network.chain })) : error.message;
      go.disabled = false;
    }
  });

  noFee();
  fill(box,
    head(`Pay ${r.to}`, pill('Not paid yet', 'warn')),
    facts(r, row('Paid from', from), fee, beside),
    total,
    h('div.box-body', err, devBox,
      h('p.muted', 'Your wallet asks before anything leaves. The website never sees your wallet or what is in it.', app.network.test ? ' Test network: the money is made up.' : '')),
    foot(no, go));
}

await draw();
