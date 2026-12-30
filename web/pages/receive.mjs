// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /receive — where you are paid. "Your address": a big QR code, your @name
// for people on cardafin, the address for anybody else, and the account it
// goes into. "Ask to be paid" (a tab; /receive?tab=ask): a link that asks
// for an amount, or an address of its own for someone in particular (with a
// label only you see). Beside them: what you are waiting for, and what came.

import { shell } from '../shell.mjs';
import { api } from '../api.mjs';
import { h, fill, ada, dateShort, dateTime, copyButton, modal, saveFile, toast, query, detail, skeleton, lovelaceOf } from '../kit.mjs';
import { requestLink } from '../pay.mjs';
import { addressOfWallet, chooseWallet, enableWallet } from '../wallet.mjs';
import { installDevWallet } from '../dev-wallet.mjs';
import { helpLink } from '../help-sheet.mjs';
import { openReceiptFor } from './wallets-parts.mjs';
import { titleOf } from '../receipt.mjs';
import { accountName, activityRow, amountText, assetBook, plainError, qrBox, receiptNo, receiptWindow, rowNote, unitsOf } from './pay-parts.mjs';

const app = await shell('receive', { width: 'task' });
const book = assetBook();
const username = app.profile?.username ?? null;
const me = username ? `@${username}` : 'You';
if (app.network.dev) await installDevWallet().catch(() => undefined);

const panel = h('section.box.lead.rv');
const side = h('aside.side.rv-side');
app.main.append(h('div.view.receive',
  h('div.split', panel, side)));

let recv = null;
let shown = null; // { address, oneTime, rewardAddress } — the address on the page now

/** What each account holds, from what the rail already asked for. */
function balances() {
  const out = new Map();
  for (const w of app.wallets?.wallets ?? []) for (const s of w.stakeAccounts) out.set(s.rewardAddress, s.lovelace);
  return out;
}

/** Ask for the address to show; an account cardafin knows no address of yet needs its wallet to give one. */
async function addressFor(rewardAddress, { askWallet = false } = {}) {
  const body = { reuse: true, ...(rewardAddress ? { rewardAddress } : {}) };
  try {
    return await api('/v1/accounts/receiving/address', { method: 'POST', body });
  } catch (error) {
    if (error?.details?.reason !== 'need-wallet-address' || !askWallet) throw error;
    const wallet = chooseWallet({ rewardAddresses: rewardAddress ? [rewardAddress] : [] });
    if (!wallet) throw new Error('There is no wallet in this browser to ask. Open this page in the browser that has that wallet.');
    const connected = await enableWallet(wallet);
    const walletAddress = await addressOfWallet(connected.api, connected.label);
    return api('/v1/accounts/receiving/address', { method: 'POST', body: { ...body, walletAddress } });
  }
}

// ---- the address panel ---------------------------------------------------

const addressBox = h('div.rv-main', { id: 'address-box' });

// Asked for twice at nearly the same time (you choose another account as a payment arrives): only
// the last one asked for is drawn, or the page could show an address of the account you just left.
let addressAsked = 0;
async function drawAddress(rewardAddress, opts) {
  const asked = ++addressAsked;
  fill(addressBox, h('div.rv-qr', skeleton('block')), h('div.rv-say', skeleton('num'), skeleton(), skeleton()));
  let got;
  try {
    got = await addressFor(rewardAddress, opts);
    if (asked !== addressAsked) return;
    shown = got;
  } catch (error) {
    if (asked !== addressAsked) return;
    shown = null;
    const needsWallet = error?.details?.reason === 'need-wallet-address';
    fill(addressBox, h('div.rv-say',
      username ? h('div.rv-name', { id: 'username' }, me) : null,
      h('p.note.warn', needsWallet ? 'cardafin does not know an address of this account yet. Its wallet can give one.' : plainError(error)),
      needsWallet ? h('div.row', h('button.btn', { type: 'button', onclick: () => drawAddress(rewardAddress, { askWallet: true }) }, 'Ask my wallet for an address')) : null,
      username ? h('div.row', copyButton(me, 'Copy name', 'btn'), copyButton(`${location.origin}/@${username}`, 'Copy link', 'btn')) : null));
    return;
  }
  const address = shown.address;
  const qr = await qrBox(address);
  if (asked !== addressAsked) return;
  fill(addressBox,
    h('div.rv-qr', qr),
    h('div.rv-say',
      username ? h('div.rv-name', { id: 'username' }, me) : null,
      h('p.rv-lede', username
        ? `On cardafin, people only need your name. ${recv?.receiving?.private ? 'Every payment to it goes to a new address, so they cannot see your other payments or your balance. ' : ''}Anybody else pays to this address, or scans the code. It takes ADA and every token.`
        : ['Anybody pays to this address, or scans the code. It takes ADA and every token. ', h('a', { href: '/profile' }, 'Choose a name'), ' and people on cardafin need only that.']),
      h('div.rv-addr-box', h('span.lbl', 'Your address', helpLink('receive', { about: 'How getting paid works' })), h('div.addr.rv-addr', { id: 'address' }, address)),
      h('div.row',
        copyButton(address, 'Copy address', 'btn.primary'),
        username ? copyButton(me, 'Copy name', 'btn') : null,
        username ? copyButton(`${location.origin}/@${username}`, 'Copy link', 'btn') : null),
      shown.oneTime ? detail(h('p.small', 'A new address is shown after each payment, so nobody can add up what you have.')) : null));
}

// ---- an address for someone in particular -----------------------------------

function showGiven(given) {
  const body = h('div.stack');
  const m = modal({ title: given.label, body: [body] });
  qrBox(given.address).then((qr) => fill(body, qr, h('div.addr.rv-addr', given.address),
    h('p.muted', given.oneTime ? 'An address for this one payment. Only you see the label.' : 'An address of your account, given to nobody else. Only you see the label.'),
    h('div.row', copyButton(given.address, 'Copy address', 'btn.primary'), h('button.btn', { type: 'button', onclick: () => m.close() }, 'Done'))));
}

const particular = h('div.rv-particular', { id: 'particular' });
function drawParticular(open = false) {
  const head = [h('h3', 'An address just for one person'), h('p.muted', 'For somebody who is not on cardafin. You give it a label only you see, so you know who paid.')];
  if (!open) {
    fill(particular, head, h('button.btn', { type: 'button', id: 'new-address', onclick: () => drawParticular(true) }, 'New address'));
    return;
  }
  const label = h('input.input', { id: 'label', maxLength: 80, placeholder: 'Old bike, second hand', autocomplete: 'off', 'aria-label': 'Label, only you see it' });
  const error = h('p.err', { role: 'alert' });
  const make = h('button.btn.primary', { type: 'submit' }, 'Make the address');
  fill(particular, head, h('form', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!label.value.trim()) { error.textContent = 'Give it a label, so you know who paid.'; label.focus(); return; }
    make.disabled = true;
    try {
      const given = await api('/v1/accounts/receiving/address', { method: 'POST', body: { label: label.value.trim(), ...(shown?.rewardAddress ? { rewardAddress: shown.rewardAddress } : {}) } });
      drawParticular(false);
      await drawSide();
      showGiven({ label: given.label, address: given.address, oneTime: given.oneTime });
    } catch (err) {
      error.textContent = plainError(err);
      make.disabled = false;
    }
  } }, h('div.field', h('label', { for: 'label' }, 'Label, only you see it'), label), error, h('div.row', make, h('button.btn', { type: 'button', onclick: () => drawParticular(false) }, 'Cancel'))));
  label.focus();
}

// ---- ask for an amount: a link anyone can open ---------------------------------

function askForAmount() {
  if (!username) return h('div.box-body', h('h3', 'Ask for an amount'), h('p.muted', 'Choose a name first: the link says who is asking. ', h('a', { href: '/profile' }, 'Choose a name')));
  const amount = h('input.rv-amount', { id: 'ask-amount', inputMode: 'decimal', placeholder: '0.00', autocomplete: 'off', 'aria-label': 'Amount of ADA to ask for' });
  const what = h('input.input', { id: 'ask-note', maxLength: 280, placeholder: 'Tickets', autocomplete: 'off' });
  const out = h('div.rv-ask-out', { id: 'ask-out', hidden: true });
  const draw = async () => {
    const base = requestLink(location.origin, username, amount.value);
    if (!base || !lovelaceOf(amount.value)) { out.hidden = true; return; }
    const link = what.value.trim() ? `${base}&note=${encodeURIComponent(what.value.trim())}` : base;
    const qr = await qrBox(link, 'QR code of the link');
    fill(out, h('div.rv-qr.sm', qr), h('div.rv-say',
      h('p', h('b', `${me} asks for ${ada(lovelaceOf(amount.value))}`), what.value.trim() ? `, for ${what.value.trim()}` : '', '.'),
      h('div.addr.rv-addr', { id: 'ask-link' }, link),
      h('div.row', copyButton(link, 'Copy link', 'btn.primary'), h('a.btn', { href: link, target: '_blank', rel: 'noopener' }, 'Open it')),
      h('p.muted.small', 'Whoever opens it sees who asks and how much, and pays from their own wallet.')));
    out.hidden = false;
  };
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(draw, 200); };
  amount.addEventListener('input', later);
  what.addEventListener('input', later);
  return h('div.box-body.rv-ask',
    h('p.muted', 'Make a link and send it to anybody. They see who asks and how much.'),
    h('div.field', h('label', { for: 'ask-amount' }, 'Amount'),
      h('div.rv-amount-row', amount, h('span.rv-sign', { 'aria-hidden': 'true' }, h('span.coin.sm', '₳'), 'ADA'))),
    h('div.field', h('label', { for: 'ask-note' }, 'What for ', h('span.opt', '(they see it)')), what),
    out);
}

// ---- waiting for, received ------------------------------------------------------

function givenReceipt(g) {
  const units = unitsOf(g.received);
  const total = units.map((u) => amountText(u, g.received[u], book)).join(' + ');
  const text = () => [`cardafin receipt ${receiptNo(g.txHash)}`, `Received: ${total}`, `From: ${g.label}`, `To: ${me}`, g.receivedAt ? `Date: ${dateTime(g.receivedAt)}` : null, `At address: ${g.address}`].filter(Boolean).join('\n');
  return {
    title: 'Received', no: receiptNo(g.txHash), status: ['', 'Received'],
    from: [g.label, 'at an address you gave them'], to: [me],
    lines: units.map((u, i) => [i === 0 ? 'Payment' : book.get(u).name, amountText(u, g.received[u], book)]),
    total: ['Received', total],
    details: [...(g.receivedAt ? [['Date', dateTime(g.receivedAt)]] : []), ['At address', h('span.addr', g.address)]],
    buttons: [h('a.btn.sm', { href: g.txHash ? `/explorer?tx=${g.txHash}` : `/explorer?address=${g.address}` }, 'Show in the explorer'), h('button.btn.sm', { type: 'button', onclick: () => saveFile(`cardafin-receipt-${receiptNo(g.txHash) || 'address'}.txt`, text()) }, 'Save receipt')],
  };
}

let sideKey = '';
let cameBefore = 0;
async function drawSide() {
  const [activity, given, history] = await Promise.all([
    api('/v1/accounts/activity').catch(() => ({ items: [] })),
    api('/v1/accounts/receiving/addresses').catch(() => ({ addresses: [] })),
    api('/v1/accounts/history').catch(() => ({ items: [], assets: {} })),
  ]);
  // Paid from another app, to the address on this page: not a cardafin payment and not a labelled address, but it was received.
  const told = new Set([...activity.items.map((i) => i.txHash), ...given.addresses.map((g) => g.txHash)].filter(Boolean));
  const outside = history.items.filter((i) => i.kind === 'payment' && i.direction === 'in' && i.status !== 'waiting' && !i.paymentId && !told.has(i.txHash));
  const key = JSON.stringify([activity.items.map((i) => [i.id, i.status]), given.addresses.map((g) => [g.id, g.status, g.received]), outside.map((i) => i.id)]);
  if (key === sideKey) return;
  // Something came in if there is more under "Received" than the last time we looked.
  const came = activity.items.filter((i) => i.direction === 'received' && i.status === 'paid').length + given.addresses.filter((g) => g.status === 'received').length + outside.length;
  const arrived = sideKey !== '' && came > cameBefore;
  cameBefore = came;
  sideKey = key;
  await book.ensure([...activity.items.flatMap((i) => Object.keys(i.assets)), ...given.addresses.flatMap((g) => Object.keys(g.received)), ...outside.flatMap((i) => Object.keys(i.amounts ?? {}))]);
  const waiting = given.addresses.filter((g) => g.status === 'waiting');
  const received = [
    ...activity.items.filter((i) => i.direction === 'received' && i.status === 'paid').map((i) => ({ at: i.paidAt ?? i.createdAt, row: activityRow(i, { me, book }) })),
    ...given.addresses.filter((g) => g.status === 'received').map((g) => {
      const units = unitsOf(g.received);
      const at = g.receivedAt ?? g.createdAt;
      return { at, row: h('button.item.sr-row', { type: 'button', onclick: () => receiptWindow(givenReceipt(g)) },
        h('b.clip', g.label), h('span.amt.pos', h('b', units[0] ? amountText(units[0], g.received[units[0]], book, { sign: '+' }) : '')),
        h('span.sub', rowNote(dateShort(at), 'at an address', units.length - 1))) };
    }),
    ...outside.map((i) => {
      const units = unitsOf(i.amounts ?? {});
      return { at: i.at, row: h('button.item.sr-row', { type: 'button', onclick: () => openReceiptFor(app, i) },
        h('b.clip', /^(stake|addr)/.test(titleOf(i, history.assets ?? {})) ? 'Another wallet' : titleOf(i, history.assets ?? {})), h('span.amt.pos', h('b', units[0] ? amountText(units[0], i.amounts[units[0]], book, { sign: '+' }) : '')),
        h('span.sub', rowNote(dateShort(i.at), 'to your address', units.length - 1))) };
    }),
  ].sort((a, b) => b.at - a.at);
  fill(side,
    waiting.length ? h('section.box',
      h('div.box-head', h('h2', 'Waiting for')),
      h('div.items.sr-rows', { id: 'waiting' }, waiting.map((g) => h('button.item.sr-row', { type: 'button', title: 'Show this address again', onclick: () => showGiven(g) },
        h('b.clip', g.label), h('span.status', h('i.dot.warn'), 'Waiting'), h('span.sub', g.fromRemovedWallet ? `Given out ${dateShort(g.createdAt)} · from a wallet you removed` : `Given out ${dateShort(g.createdAt)}`))))) : null,
    h('section.box',
      h('div.box-head', h('h2', 'Received'), h('a', { href: '/activity?show=in' }, 'View all')),
      received.length
        ? h('div.items.sr-rows', { id: 'received' }, received.slice(0, 6).map((r) => r.row))
        : h('div.empty', h('h3', 'Nothing yet'), h('p', 'What people pay you shows here.'))));
  if (arrived) {
    toast('Something came in');
    app.reload().then(drawInto).catch(() => {});
    // The address on the page is for one payment: once used, show the next.
    if (shown?.oneTime && shown.rewardAddress === into.value) drawAddress(into.value).catch(() => {});
  }
}

// ---- is it private, and is it on -----------------------------------------------------
//
// The server says whether people who pay your name can see your balance, why, and what to do
// (`receiving`); and payments to your name can be paused and taken up again. Said to you only.

const privacy = h('div.rv-privacy', { id: 'receiving-privacy' });
function drawPrivacy() {
  const r = recv?.receiving;
  if (!r || !username) { fill(privacy); return; }
  const pause = h('button.linkbtn', { type: 'button', id: 'pause', onclick: async () => {
    pause.disabled = true;
    try {
      const done = await api('/v1/accounts/receiving/pause', { method: 'POST', body: { paused: !recv.paused } });
      toast(done.says);
      recv = await api('/v1/accounts/receiving');
    } catch (error) {
      toast(plainError(error));
    }
    drawPrivacy();
  } }, recv.paused ? `Take payments to ${me} again` : `Pause payments to ${me}`);
  fill(privacy,
    recv.paused ? h('p.note.warn', { id: 'paused-note' }, h('b', `Payments to ${me} are paused. `), 'People who try are told you are not taking payments right now. ', pause) : null,
    h(`p.note${r.private ? '' : '.warn'}.small`, { id: 'privacy-note', dataset: { private: String(r.private) } }, h('b', r.private ? 'Private. ' : 'Not private. '), r.why, r.fix ? ` ${r.fix}` : '', helpLink('private-receiving', { about: 'Private receiving' })),
    recv.paused ? null : h('p.muted.small', pause, helpLink('pause-payments', { about: 'Pausing payments' })));
}

// ---- start ------------------------------------------------------------------------

const into = h('select.select', { id: 'into', onchange: async () => {
  await drawAddress(into.value);
  recv = await api('/v1/accounts/receiving').catch(() => recv);
  drawPrivacy();
  const a = recv?.accounts.find((x) => x.rewardAddress === into.value);
  if (username && a) toast(`Payments to ${me} now go into ${accountName(a.walletName, a.accountIndex)}`);
} });
function drawInto() {
  const held = balances();
  const current = into.value || recv?.receiveInto?.rewardAddress;
  const several = (a) => (recv?.accounts ?? []).filter((x) => x.walletName === a.walletName).length > 1;
  fill(into, (recv?.accounts ?? []).map((a) => h('option', { value: a.rewardAddress, selected: a.rewardAddress === current },
    `${accountName(a.walletName, a.accountIndex, several(a) ? a.rewardAddress : undefined)}${held.has(a.rewardAddress) ? ` (${ada(held.get(a.rewardAddress))})` : ''}`)));
}

try {
  recv = await api('/v1/accounts/receiving');
  if (!recv.accounts.length) {
    fill(panel, h('div.empty', h('h3', 'Add a wallet first'), h('p', 'Then people can pay you here.'), h('div.row', h('a.btn.primary', { href: '/' }, 'Go to Home'))));
  } else {
    drawInto();
    // ---- the two tabs ----
    const several = recv.accounts.length > 1;
    const addressPanel = h('div', { id: 'panel-address', role: 'tabpanel', 'aria-labelledby': 'tab-address' },
      h('div.box-body', addressBox),
      h('div.box-body', privacy),
      h('div.box-foot.rv-into', { hidden: !several }, h('label.lbl', { for: 'into' }, 'Paid into'), into));
    const askPanel = h('div', { id: 'panel-ask', role: 'tabpanel', 'aria-labelledby': 'tab-ask', hidden: true },
      h('div.box-body', h('h3', 'Ask somebody'), h('p.muted', 'Ask one person, by name or email. They see it in their Activity, and you see when it is paid.', helpLink('payment-requests', { about: 'Payment requests' })),
        h('div.row', h('a.btn.primary', { href: '/pay', id: 'ask-person' }, 'Ask to be paid'))),
      askForAmount(), h('div.box-body', particular));
    const tab = (id, label) => h('button', { type: 'button', role: 'tab', id: `tab-${id}`, 'aria-controls': `panel-${id}`, onclick: () => choose(id) }, label);
    const tabs = h('div.tabs', { role: 'tablist', 'aria-label': 'How to be paid' }, tab('address', 'Your address'), tab('ask', 'Request a payment'));
    const choose = (id, { quiet = false } = {}) => {
      for (const b of tabs.children) b.setAttribute('aria-selected', String(b.id === `tab-${id}`));
      addressPanel.hidden = id !== 'address';
      askPanel.hidden = id !== 'ask';
      if (!quiet) query.set({ tab: id === 'ask' ? 'ask' : '' }, { replace: true });
    };
    tabs.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const next = e.target === tabs.firstElementChild ? tabs.lastElementChild : tabs.firstElementChild;
      next.focus();
      next.click();
    });
    fill(panel, tabs, addressPanel, askPanel);
    choose(query.get('tab') === 'ask' ? 'ask' : 'address', { quiet: true });
    drawParticular();
    drawPrivacy();
    await Promise.all([drawAddress(), drawSide()]);
    setInterval(() => { if (!document.hidden) drawSide().catch(() => {}); }, 8000);
  }
} catch (error) {
  fill(panel, h('p.note.bad', plainError(error)));
}
