// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /send — three steps shown at the top. 1: the "New payment" box (who, how
// much of what, out of which wallet, a note) with the Summary box beside it:
// what they get, the fee, and the one dark row, "You pay". 2: "Check it"
// shows the review in place, with the exact sums. 3: the wallet. Then the
// receipt. Sending to
// one of your own accounts is the same form. The keys stay in the wallet:
// this page asks it to sign (CIP-30 signTx) and never sees them.

import { shell } from '../shell.mjs';
import { api } from '../api.mjs';
import { tellApart } from '../token-names.mjs';
import { h, fill, seg, ada, adaNumber, qty, short, dateTime, saveFile, copyText, query, coinMark, approx, skeleton, stepper, notice, pill } from '../kit.mjs';
import { browserSigners, otherAccountText, signerFor } from '../signer.mjs';
import { addressOfWallet, chooseWallet, discoverWallets, enableWallet, rewardAddressesOf, signTxWith, walletLabel } from '../wallet.mjs';
import { installDevWallet } from '../dev-wallet.mjs';
import { helpLink } from '../help-sheet.mjs';
import {
  FEE_ROOM, accountName, activityRow, addressSays, amountText, assetBook, canSend, canSendAll, exactPerson, loadAccounts, moveLabel, pickAccounts,
  plainError, plainNumber, receipt, receiptNo, recipientOf, toSmallest, unitsOf, walletError,
} from './pay-parts.mjs';

const app = await shell('send', { width: 'task', find: false });
const book = assetBook();
const me = app.profile?.username ? `@${app.profile.username}` : 'You';
const dev = app.network.dev ? await installDevWallet().catch(() => undefined) : undefined;

let accounts = [];
let recv = null;
let activity = { items: [] };

const state = {
  mode: query.get('mode') === 'own' ? 'own' : 'someone',
  toText: query.get('mode') === 'own' ? '' : query.get('to') ?? '',
  to: null, // { username, displayName } | { email } | { address }
  own: query.get('mode') === 'own' ? query.get('to') ?? '' : '', // stake address of the account to move to
  rows: [{ unit: query.get('unit') ?? 'lovelace', value: query.get('amount') ?? '', max: false }],
  manual: null, // Set of stake addresses ticked by hand; null while cardafin chooses
  open: false,
  note: query.get('note') ?? '',
  // Answering a payment request (/pay?r=…): who is paid and how much come from the request itself.
  request: /^req_[A-Za-z0-9_-]{10,40}$/.test(query.get('request') ?? '') ? query.get('request') : null,
};

const steps = stepper(['Who and how much', 'Check it', 'Approve in your wallet'], 0, { label: 'Steps of a payment' });
const formPane = h('div.lead.sr-lead');
const ink = h('section.box.sr-sum', { 'aria-label': 'Summary: what you pay' });
const under = h('div.sr-acts');
const side = h('section.box.sr-sent');
const top = h('div.sr-top');
app.main.append(h('div.view.send',
  steps,
  top,
  h('div.split', formPane, h('aside.side.sr-side', ink, under)),
  side));
// "/" goes to who you pay, as it goes to the pay-or-find field on other pages.
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
  const t = e.target;
  if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
  const to = document.getElementById('to');
  if (to) { e.preventDefault(); to.focus(); }
});
const SAFE = 'Nothing leaves until your wallet says yes. cardafin never holds your keys.';

// ---- what is known -------------------------------------------------------

async function load() {
  [accounts, recv, activity] = await Promise.all([
    loadAccounts(app, book),
    api('/v1/accounts/receiving').catch(() => null),
    api('/v1/accounts/activity').catch(() => ({ items: [] })),
  ]);
  await book.ensure(activity.items.flatMap((i) => Object.keys(i.assets)));
}

/** The accounts money can come out of now: all of them, less the one it goes to. */
const candidates = () => accounts.filter((a) => !(state.mode === 'own' && a.rewardAddress === state.own));
/** The accounts "Can send" counts: the ones ticked by hand, else all of them. */
const pool = () => (state.manual ? candidates().filter((a) => state.manual.has(a.rewardAddress)) : candidates());
/** Every coin and token you hold anywhere, ADA first. */
function heldUnits() {
  const units = new Set(['lovelace']);
  for (const a of accounts) for (const u of a.holdings.keys()) units.add(u);
  return [...units];
}
const unitName = (unit) => (unit === 'lovelace' ? 'ADA' : (book.get(unit).ticker ?? book.get(unit).name));
const STAKE_ADDRESS = 'That is a stake address. It earns rewards, and cannot be paid. Ask for an address that starts with addr.';
const numberOf = (unit, q) => (unit === 'lovelace' ? adaNumber(q) : qty(q, book.get(unit).decimals));

/** What the rows ask for: { amounts } in smallest units, or { error } in plain words. */
function amountsNow({ strict = true } = {}) {
  const out = {};
  for (const r of state.rows) {
    const name = unitName(r.unit);
    if (String(r.value).trim() === '') continue;
    const q = toSmallest(r.value, book.get(r.unit).decimals);
    if (q === null) {
      const d = book.get(r.unit).decimals;
      return { error: d ? `${name}: write the amount as a number with at most ${d} decimals, like 4.50.` : `${name} comes in whole numbers only.` };
    }
    if (BigInt(q) === 0n) continue;
    const have = canSendAll(pool(), r.unit);
    if (strict && BigInt(q) > have) {
      if (have > 0n) return { error: `That is more ${name} than ${state.manual ? 'the accounts ticked' : 'you'} can send: ${numberOf(r.unit, have)}.${r.unit === 'lovelace' ? ' Send less, or press Max.' : ''}` };
      // Nothing to send at all: say why, and what to do.
      const held = r.unit === 'lovelace' ? pool().reduce((n, a) => n + BigInt(a.lovelace), 0n) : 0n;
      if (held > 0n) return { error: `The ${ada(held)} ${state.manual ? 'in the accounts ticked' : 'you have'} has to stay with your tokens, so there is no ADA to send. Put more ADA in first.` };
      if (state.manual) return { error: `The accounts ticked hold no ${name}.` };
      return { error: r.unit === 'lovelace' ? 'You have no ADA to send yet. Receive shows the address to put some in.' : `You hold no ${name}.` };
    }
    out[r.unit] = (BigInt(out[r.unit] ?? 0) + BigInt(q)).toString();
  }
  return Object.keys(out).length ? { amounts: out } : { error: 'Put in an amount to send.' };
}

/** The accounts this payment comes out of, as things stand. */
function sources() {
  if (state.manual) return pool();
  const got = amountsNow({ strict: false });
  if (!got.amounts) return [];
  const picked = pickAccounts(candidates(), got.amounts, recv?.payFrom?.rewardAddress);
  if (picked.length) return picked;
  // Nothing covers it by the page's own sums, which keep room for the ADA a token needs. If the accounts
  // do hold what is asked for, the server works it out to the lovelace and says exactly what is short.
  const units = Object.keys(got.amounts);
  if (!units.every((u) => canSendAll(candidates(), u) >= BigInt(got.amounts[u]))) return [];
  return candidates().filter((a) => units.some((u) => canSend(a, u) > 0n) || BigInt(a.lovelace) > 0n);
}

// ---- the "Sent" column -----------------------------------------------------

function drawSide() {
  const sent = activity.items.filter((i) => i.direction !== 'received' && i.status === 'paid').sort((a, b) => (b.paidAt ?? 0) - (a.paidAt ?? 0));
  side.hidden = sent.length === 0;
  fill(side,
    h('div.box-head', h('h2', 'Sent lately'), h('a', { href: '/activity?show=out' }, 'View all')),
    h('div.items.sr-rows', { id: 'sent' }, sent.slice(0, 5).map((i) => activityRow(i, { me, book }))));
}

// ---- the form ----------------------------------------------------------------

/** People you have paid before, newest first: [{ username, displayName? }]. Names are looked up once. */
const known = [];
/** The addresses named in People: [{ address, name }]. */
let labelled = [];
api('/v1/accounts/book').then((book) => { labelled = (book.labels ?? []).filter((l) => l.address && l.name); }).catch(() => {});
async function loadKnown() {
  const seen = new Set();
  for (const i of activity.items) {
    if (i.direction !== 'sent' || !i.counterpart.startsWith('@') || seen.has(i.counterpart)) continue;
    seen.add(i.counterpart);
    if (!known.some((k) => k.username === i.counterpart.slice(1))) known.push({ username: i.counterpart.slice(1), displayName: undefined });
  }
  await Promise.all(known.filter((k) => k.displayName === undefined).map(async (k) => {
    k.displayName = (await api(`/v1/profiles/public?username=${encodeURIComponent(k.username)}`).catch(() => null))?.displayName ?? null;
  }));
}

function drawForm() {
  const error = h('p.err', { id: 'form-error', role: 'alert' });
  const fromBox = h('div.stack', { id: 'from' });
  const rowsBox = h('div.stack', { id: 'amounts' });

  // --- To ---
  const toHint = h('span.hint', { id: 'to-hint' });
  const toMark = h('span.avatar.sm.sr-to-mark', { 'aria-hidden': 'true' });
  const toWho = h('span.tag.good.sr-to-who', { id: 'to-who', 'aria-live': 'polite' });
  /** The square and the green words in the box say who cardafin took what you typed to be. */
  const paintTo = () => {
    const to = state.to;
    toMark.textContent = to?.username ? to.username.charAt(0).toUpperCase() : to?.email ? '@' : to?.address ? '→' : '';
    toMark.classList.toggle('on', Boolean(to));
    toWho.textContent = to?.username ? (to.displayName || 'On cardafin') : '';
    drawInk();
  };
  // A plain text field on purpose: in a search field Escape empties what was typed, and here Escape only closes the list.
  const input = h('input.sr-to', { type: 'text', name: 'payto', 'aria-autocomplete': 'list', id: 'to', value: state.toText, placeholder: '@name, email or Cardano address', autocomplete: 'off', spellcheck: false, autocapitalize: 'none', role: 'combobox', 'aria-expanded': 'false', 'aria-controls': 'to-list', 'aria-label': 'To: @username, email or Cardano address' });
  // In the flow of the form, not over it: the list pushes the amount down and never covers it.
  const list = h('div.listbox.flow.sr-pop', { id: 'to-list', role: 'listbox', hidden: true });
  const ownSelect = h('select.select', { id: 'to-own', 'aria-label': 'To my own account', onchange: () => { state.own = ownSelect.value; if (state.manual?.has(state.own)) state.manual.delete(state.own); drawRows(); drawFrom(); } });

  const hintFor = (to) => {
    if (!to) return '';
    if (to.username) return ''; // said in the box itself, in green
    if (to.email) return 'By email. If you already know them here, it is paid. If not, they get an invitation and nothing is sent.';
    return 'A Cardano address. Check its first and last letters with who gave it to you.';
  };
  const choose = (to, text) => {
    state.to = to;
    state.toText = text;
    input.value = text;
    toHint.textContent = hintFor(to);
    toHint.classList.remove('err');
    closeList();
    paintTo();
  };
  /** Taken as it stands, with nothing to click: it is said under the field, and the amount is next. */
  const accept = (to, text, { move = true, close = true } = {}) => {
    state.to = to;
    toHint.textContent = hintFor(to);
    toHint.classList.remove('err');
    if (close) closeList();
    paintTo();
    if (move && document.activeElement === input) rowsBox.querySelector('.sr-amount')?.focus();
    void text;
  };
  /** What is wrong with what was typed, under the field (never in a list over the form). */
  const refuse = (text) => {
    state.to = null;
    toHint.textContent = text;
    toHint.classList.add('err');
    paintTo();
  };
  const closeList = () => { list.hidden = true; input.setAttribute('aria-expanded', 'false'); };
  const option = (avatar, title, sub, onpick, disabled = false) => h('button', { type: 'button', role: 'option', disabled, tabIndex: -1, onmousedown: (e) => e.preventDefault(), onclick: onpick },
    h('span.avatar', avatar), h('span.what', h('b', title), sub ? h('span', sub) : null));
  // Somebody who cannot be paid right now is shown with the reason, and cannot be chosen.
  // The first guess (from who you paid before) and the server's answer say a person the same way, so the line does not change under the eye.
  const person = (p, isKnown) => option(p.username.charAt(0).toUpperCase(), `@${p.username}`,
    p.canPay === false ? p.why : p.name ? p.name : p.displayName ? p.displayName : (isKnown ? 'You paid them before' : null),
    () => choose({ username: p.username, displayName: p.displayName ?? null }, `@${p.username}`), p.canPay === false);

  let seq = 0;
  let pasted = false;
  // `typing`: called for something just typed or pasted. Coming back into the field to change it never sends you on.
  async function suggest({ typing = true } = {}) {
    const text = input.value.trim();
    const mine = ++seq;
    const wasPasted = pasted;
    pasted = false;
    const typed = text.replace(/^@/, '').toLowerCase();
    // A stake address is known for what it is without asking anybody.
    if (/^stake(_test)?1/.test(text)) { closeList(); refuse(STAKE_ADDRESS); return; }
    let items = known.filter((k) => !typed || k.username.includes(typed) || (k.displayName ?? '').toLowerCase().includes(typed)).slice(0, 6).map((k) => person(k, true));
    const show = () => {
      if (mine !== seq) return;
      fill(list, items);
      list.hidden = items.length === 0;
      input.setAttribute('aria-expanded', String(items.length > 0));
    };
    show();
    if (text.length < 2) return;
    let found = { kind: 'none', people: [] };
    try {
      found = await api(`/v1/accounts/payees?q=${encodeURIComponent(text)}`);
    } catch { /* offline: what was typed is still read on Review */ }
    if (mine !== seq) return;
    // The server's answer comes in two groups, each person with whether they can be paid: it replaces the first guess.
    if (Array.isArray(found.known) && Array.isArray(found.others)) {
      items = [...found.known.map((p) => person({ ...p, known: true }, true)), ...found.others.map((p) => person(p, false))];
      if (found.you) items.push(h('div.listbox-none.sr-nobody', found.you.message));
      if (found.limited) items.push(h('div.listbox-none.sr-nobody', found.limited));
    } else for (const p of found.people) if (!known.some((k) => k.username === p.username)) items.push(person(p, false));
    const payable = (found.people ?? []).filter((p) => p.canPay !== false);
    const local = recipientOf(text);
    if (found.kind === 'address') {
      // A whole, valid address is taken at once: nothing to click. One that is not says why, under the field.
      const said = addressSays(found.address, app.network.chain);
      closeList();
      if (said === null) accept({ address: text }, text, { move: typing });
      else refuse(said);
      return;
    }
    if (found.kind === 'email' && local?.email) {
      // Nobody is looked up by email while it is typed. Pasted whole, it is taken as it is; typed, it is offered.
      if (wasPasted) { accept(local, local.email, { move: typing }); return; }
      items.push(option('@', local.email, 'Pay this email', () => choose(local, local.email)));
    }
    // A whole @username of somebody who can be paid is taken as typed. With longer names that begin the same still
    // possible, the list stays and so do you; with none, or pasted, the amount is next.
    const cannot = new Set((found.people ?? []).filter((p) => p.canPay === false).map((p) => p.username));
    const exact = exactPerson(typed, [...known.filter((k) => !cannot.has(k.username)), ...payable]);
    if (exact) {
      const more = [...known, ...payable].some((p) => p.username !== exact.username && p.username.startsWith(typed));
      accept({ username: exact.username, displayName: exact.displayName ?? null }, text, { move: typing && (wasPasted || !more), close: typing && (wasPasted || !more) });
      if (typing && (wasPasted || !more)) return;
    }
    if (!items.length && found.kind === 'username') items.push(h('div.listbox-none.sr-nobody', /^[a-z0-9_]+$/.test(typed) ? `No one called @${typed} on cardafin. Names are found by how they begin: type the whole @name, an email or an address.` : 'A @name has only letters, numbers and underscores. Or type an email or an address.'));
    show();
  }
  const move = (step) => {
    const options = [...list.querySelectorAll('button:not([disabled])')];
    if (!options.length) return;
    const at = options.findIndex((o) => o.getAttribute('aria-selected') === 'true');
    options.forEach((o) => o.removeAttribute('aria-selected'));
    options[(at + step + options.length) % options.length].setAttribute('aria-selected', 'true');
  };
  input.addEventListener('paste', () => { pasted = true; });
  input.addEventListener('input', () => { state.toText = input.value; state.to = null; toHint.textContent = ''; toHint.classList.remove('err'); paintTo(); suggest(); });
  input.addEventListener('focus', () => suggest({ typing: false }));
  input.addEventListener('blur', () => setTimeout(closeList, 120));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (list.hidden) suggest({ typing: false }); else move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Escape') closeList();
    else if (e.key === 'Enter' && !list.hidden) {
      const pick = list.querySelector('[aria-selected="true"]') ?? list.querySelector('button:not([disabled])');
      if (pick) { e.preventDefault(); pick.click(); }
    }
  });

  const toBox = h('div.sr-combo', h('label.sr-tobox', toMark, input, toWho), list);
  const mode = seg([{ value: 'someone', label: 'Someone' }, { value: 'own', label: 'My own account' }], state.mode, (v) => { state.mode = v; state.manual = null; state.open = false; drawTo(); drawRows(); drawFrom(); }, { label: 'Who it goes to' });
  mode.id = 'mode';
  const toSlot = h('div.stack.tight');
  function drawTo() {
    if (state.mode === 'own') {
      if (!accounts.some((a) => a.rewardAddress === state.own)) state.own = (accounts.find((a) => a.rewardAddress !== recv?.payFrom?.rewardAddress) ?? accounts[0])?.rewardAddress ?? '';
      fill(ownSelect, accounts.map((a) => h('option', { value: a.rewardAddress, selected: a.rewardAddress === state.own }, `${a.name} (${ada(a.lovelace)})`)));
      fill(toSlot, ownSelect, h('span.hint', accounts.length > 1 ? 'It goes to that account’s next address. Only the network fee leaves you.' : 'You have one account. Add a wallet on Wallets to move money between accounts.'));
    } else {
      toHint.textContent = hintFor(state.to);
      fill(toSlot, toBox, toHint, h('span.hint.sr-to-help', 'A @name, an email, or a Cardano address.'));
      paintTo();
    }
  }

  // --- how much of what ---
  function unitButton(row) {
    const wrap = h('div.sr-combo');
    const menu = h('div.listbox.sr-pop', { role: 'listbox', hidden: true });
    // Tokens that share a ticker are told apart by a piece of their policy id (or their full name).
    const apart = tellApart(heldUnits().filter((u) => u !== 'lovelace').map((u) => ({ unit: u, ...book.get(u) })));
    const markOf = (unit) => coinMark(unit === 'lovelace' ? 'lovelace' : { unit, ...book.get(unit) }, { sm: true });
    const label = (unit) => [markOf(unit), h('span.what', h('b', unitName(unit), apart.get(unit) ? h('span.apart', apart.get(unit)) : null), h('span.sr-can-menu', `You can send ${numberOf(unit, canSendAll(pool(), unit))}`))];
    const button = h('button.sr-unit', { type: 'button', 'aria-haspopup': 'listbox', 'aria-expanded': 'false', 'aria-label': `Coin or token: ${unitName(row.unit)}` }, markOf(row.unit), h('b.clip', unitName(row.unit), apart.get(row.unit) ? h('span.apart', apart.get(row.unit)) : null));
    const close = () => { menu.hidden = true; button.setAttribute('aria-expanded', 'false'); };
    button.addEventListener('click', () => {
      if (!menu.hidden) return close();
      const free = heldUnits().filter((u) => u === row.unit || !state.rows.some((r) => r.unit === u));
      fill(menu, free.map((u) => h('button', { type: 'button', role: 'option', 'aria-selected': String(u === row.unit), onclick: () => { row.unit = u; row.max = false; close(); drawRows(); drawFrom(); } }, label(u))));
      menu.hidden = false;
      button.setAttribute('aria-expanded', 'true');
    });
    wrap.addEventListener('focusout', (e) => { if (!wrap.contains(e.relatedTarget)) close(); });
    wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') { close(); button.focus(); } });
    wrap.append(button, menu);
    return wrap;
  }

  function drawRows() {
    // A unit nobody holds (an old link): fall back to ADA.
    for (const r of state.rows) if (!heldUnits().includes(r.unit)) r.unit = 'lovelace';
    fill(rowsBox, state.rows.map((row, i) => {
      const amount = h('input.sr-amount', { value: row.value, placeholder: '0', inputMode: 'decimal', autocomplete: 'off', 'aria-label': `Amount of ${unitName(row.unit)}` });
      const kept = h('span.hint', { hidden: !(row.max && row.unit === 'lovelace') }, 'All of it goes, less the network fee. The next step shows the exact amount.');
      const worth = h('span.num', { 'aria-live': 'off' });
      const paintWorth = () => {
        const q = row.unit === 'lovelace' ? toSmallest(row.value, 6) : null;
        worth.textContent = q && BigInt(q) > 0n ? approx(app.fiat(q)) : '';
      };
      paintWorth();
      amount.addEventListener('input', () => { row.value = amount.value; row.max = false; kept.hidden = true; paintWorth(); drawFrom(); });
      const max = h('button.btn.sr-max', { type: 'button', 'aria-label': `Max: all the ${unitName(row.unit)} you can send`, onclick: () => {
        let all = canSendAll(pool(), row.unit);
        if (row.unit === 'lovelace') all = all > FEE_ROOM ? all - FEE_ROOM : 0n;
        row.value = plainNumber(row.unit, all, book);
        row.max = all > 0n;
        amount.value = row.value;
        paintWorth();
        // Nothing to send: say why here, where Max was pressed.
        kept.textContent = all > 0n ? 'All of it goes, less the network fee. The next step shows the exact amount.'
          : row.unit !== 'lovelace' ? `You hold no ${unitName(row.unit)}.`
            : pool().some((a) => BigInt(a.lovelace) > 0n) ? 'There is no ADA to send: what you have has to stay with your tokens, or is less than the network fee.' : 'You have no ADA yet.';
        kept.hidden = row.unit !== 'lovelace' && all > 0n;
        drawFrom();
      } }, 'Max');
      return h('div.sr-row-amount', { dataset: { unit: row.unit } },
        h('div.sr-amount-row', h('div.sr-amount-box', amount, unitButton(row)), max),
        h('div.sr-under', worth, h('span.sr-can', 'You can send ', h('span.num', row.unit === 'lovelace' ? ada(canSendAll(pool(), row.unit)) : numberOf(row.unit, canSendAll(pool(), row.unit))),
          i > 0 ? [' · ', h('button.linkbtn', { type: 'button', 'aria-label': `Remove ${unitName(row.unit)}`, onclick: () => { state.rows.splice(i, 1); drawRows(); drawFrom(); } }, 'Remove')] : null)),
        kept);
    }));
    addLink.hidden = heldUnits().every((u) => state.rows.some((r) => r.unit === u));
  }
  const addLink = h('button.linkbtn.sr-link', { type: 'button', id: 'add-token', onclick: () => {
    const next = heldUnits().find((u) => !state.rows.some((r) => r.unit === u));
    if (!next) return;
    state.rows.push({ unit: next, value: '', max: false });
    drawRows();
    rowsBox.lastElementChild?.querySelector('input')?.focus();
  } }, '+ Add a token');

  // --- From ---
  function drawFrom() {
    error.textContent = '';
    const all = candidates();
    const picked = sources();
    const first = state.rows[0].unit;
    const line = (a, control) => h('label.sr-acct', control, h('span.clip', a.name), h('span.num.muted', state.rows.map((r) => (r.unit === 'lovelace' ? ada(a.spendable) : amountText(r.unit, a.holdings.get(r.unit)?.quantity ?? 0, book))).filter((t, i, l) => l.indexOf(t) === i).join(' + ')));
    const got = amountsNow({ strict: false });
    let body;
    if (state.open) {
      const ticked = new Set(picked.map((a) => a.rewardAddress));
      body = h('div.sr-accts', { id: 'accounts', role: 'group', 'aria-label': 'Accounts it comes out of' }, all.map((a) => line(a, h('input', { type: 'checkbox', checked: ticked.has(a.rewardAddress), value: a.rewardAddress, onchange: (e) => {
        state.manual = new Set(state.manual ?? ticked);
        if (e.target.checked) state.manual.add(a.rewardAddress); else state.manual.delete(a.rewardAddress);
        drawRows();
        drawFrom();
        // The list was drawn again: the tick box keeps the keyboard.
        fromBox.querySelector(`input[value="${a.rewardAddress}"]`)?.focus();
      } }))));
    } else if (picked.length > 1 && (got.amounts || state.manual)) {
      // One account is named in the line above; several are listed, each with what it holds.
      body = h('div.sr-accts.closed', { id: 'accounts' }, picked.map((a) => line(a, h('i.dot.accent', { 'aria-hidden': 'true' }))));
    } else if (got.amounts && !state.manual && all.length) {
      const short = Object.keys(got.amounts).find((u) => BigInt(got.amounts[u]) > canSendAll(all, u));
      // Enough of what was asked for, but not the ADA that has to go with it: Review says exactly what is short.
      body = short === undefined ? null
        : canSendAll(all, short) === 0n && short === 'lovelace' ? h('p.err', all.some((a) => BigInt(a.lovelace) > 0n) ? 'The ADA you have has to stay with your tokens, so there is none to send.' : 'You have no ADA yet.')
          : h('p.err', `You do not have that much ${unitName(short)} in all your accounts together.`);
    }
    const names = picked.length ? picked.map((a) => a.name).join(', ') : all.length === 1 ? all[0].name : '';
    fill(fromBox,
      h('div.sr-from-line',
        // With one account there is nothing to tick or to choose.
        h('div.sr-from-who', all.length ? (names ? h('b', names) : h('span.muted', 'Chosen when you type an amount')) : h('span', 'No wallet to pay from yet. ', h('a', { href: '/' }, 'Add one on Home')), picked.length === 1 ? h('span.muted.small.num', ` ${ada(picked[0].spendable)}`) : null, state.manual ? h('span.muted.small', ' · chosen by you') : all.length > 1 && names ? h('span.muted.small', ' · chosen for you') : null),
        all.length > 1 ? h('span.row',
          state.manual ? h('button.linkbtn.sr-link', { type: 'button', onclick: () => { state.manual = null; state.open = false; drawRows(); drawFrom(); } }, 'Let cardafin choose') : null,
          h('button.linkbtn.sr-link', { type: 'button', id: 'choose-accounts', 'aria-expanded': String(state.open), onclick: () => { state.open = !state.open; drawFrom(); } }, state.open ? 'Done' : 'Change')) : null),
      body);
    drawInk();
  }

  // --- the summary box, while the form is being filled in ---
  function drawInk() {
    const got = amountsNow({ strict: false });
    const own = state.mode === 'own';
    const who = own ? 'Your account' : state.to?.username ? (state.to.displayName?.split(' ')[0] || `@${state.to.username}`) : state.to?.email ? state.to.email : state.to?.address ? short(state.to.address, 10, 6) : 'They';
    const lines = got.amounts ? unitsOf(got.amounts).map((u) => amountText(u, got.amounts[u], book)) : [];
    fill(ink,
      h('div.box-head', h('h2', 'Summary'), helpLink('send', { about: 'How paying works, and what “You pay” means' })),
      h('div.pairs',
        h('div', h('span', `${who} get${who === 'They' ? '' : 's'}`), h('span.num', lines.length ? lines.map((t) => h('div', t)) : '–')),
        h('div', h('span', 'Network fee'), h('span.muted', lines.length ? 'usually under ₳0.20' : '–'))),
      h('div.pay-row', h('span', 'You pay'),
        h('span', h('span', { id: 'you-pay' }, lines[0] ?? '₳0.00'), lines.slice(1).map((t) => h('small.sr-also', `+ ${t}`)), lines.length ? h('small', '+ fee') : null)));
    fill(under, notice('accent', own ? 'Only the network fee leaves you. ' : 'Arrives in about 20 seconds. ', 'Nothing leaves until your wallet says yes.'));
  }

  // --- note, review ---
  const note = h('input.input', { id: 'note', value: state.note, maxLength: 280, autocomplete: 'off', oninput: (e) => { state.note = e.target.value; } });
  const noteHint = h('span.hint');
  const paintNote = () => { noteHint.textContent = state.mode === 'own' ? 'Only you see it.' : 'You and who you pay see it.'; };
  paintNote();
  const review = h('button.btn.primary', { type: 'submit', id: 'review' }, 'Check it');

  const form = h('form.box.sr-form', { id: 'send-form', novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    let to;
    if (state.mode === 'own') {
      if (!state.own || accounts.length < 2) { error.textContent = 'Choose which of your accounts it goes to.'; return; }
      to = { account: state.own };
    } else {
      const typed = state.to ?? recipientOf(state.toText);
      if (!typed) {
        const text = state.toText.trim();
        error.textContent = !text ? 'Say who it goes to: an @username, an email or a Cardano address.'
          : /^stake(_test)?1/.test(text) ? STAKE_ADDRESS
            : 'That is not an @username, an email or a Cardano address.';
        input.focus();
        return;
      }
      to = typed.username ? { username: typed.username } : typed.email ? { email: typed.email } : { address: typed.address };
    }
    const got = amountsNow();
    if (got.error) { error.textContent = got.error; return; }
    const from = sources();
    if (!from.length) { error.textContent = state.manual ? 'Tick at least one account it comes out of.' : 'You do not have that much in all your accounts together.'; return; }
    review.disabled = true;
    review.textContent = 'Working it out…';
    // Max on ADA: the server sends everything those accounts hold less the fee, to the lovelace.
    const all = state.rows.some((r) => r.max && r.unit === 'lovelace');
    const body = { to, amounts: got.amounts, payFrom: from.map((a) => a.rewardAddress), ...(state.note.trim() ? { note: state.note.trim() } : {}), ...(all ? { all: true } : {}), ...(state.request && state.mode !== 'own' ? { request: state.request } : {}) };
    try {
      let quote;
      try {
        quote = await api('/v1/accounts/send/quote', { method: 'POST', body });
      } catch (err) {
        // An account cardafin has no key for: its wallet says where the change goes.
        if (err?.details?.reason !== 'need-change-address') throw err;
        // The wallet that is (or was last) on one of those accounts, not just the first one found.
        const wallet = chooseWallet({ rewardAddresses: body.payFrom, signers: await browserSigners().catch(() => []) });
        if (!wallet) throw err;
        const connected = await enableWallet(wallet);
        // The wallet may have moved to another account since it was last asked: its address would be the wrong account's.
        const now = await rewardAddressesOf(connected.api);
        if (now.length && !body.payFrom.some((r) => now.includes(r))) throw new Error(`${connected.label} is on another account. Switch it to the account this comes out of, then review again.`);
        body.changeAddress = await addressOfWallet(connected.api, connected.label);
        quote = await api('/v1/accounts/send/quote', { method: 'POST', body });
      }
      // To an email nobody on cardafin has: they are invited, and there is nothing to sign.
      if (quote.status === 'emailed') { drawEmailed(quote, to); return; }
      drawReview(quote);
    } catch (err) {
      const text = plainError(err, { to: state.mode === 'own' ? 'that account' : state.toText.trim(), book, network: app.network.chain, whose: state.manual ? 'the accounts ticked' : 'your accounts', tokensOnly: !Object.keys(got.amounts).includes('lovelace') });
      error.textContent = text;
      if (['WRONG_NETWORK', 'INVALID_ADDRESS'].includes(err?.code) || ['not-found', 'cannot-receive', 'not-accepted', 'not-taking-payments', 'self'].includes(err?.details?.reason)) {
        toHint.textContent = text;
        toHint.classList.add('err');
      }
      review.disabled = false;
      review.textContent = 'Check it';
    }
  } },
    h('div.box-head', h('h1', 'New payment'), mode),
    h('div.box-body.sr-fields',
      h('div.field', h('label', { id: 'to-label', for: 'to' }, 'To'), toSlot),
      h('div.field', h('span.label', 'Amount'), rowsBox, addLink),
      h('div.sr-two',
        h('div.field.sr-from', h('span.label', 'From'), fromBox),
        h('div.field', h('label', { for: 'note' }, 'Note ', h('span.opt', '(optional)')), note, noteHint)),
      error),
    h('div.box-foot', h('a.btn', { href: '/' }, 'Cancel'), review));

  steps.set(0);
  ink.parentElement.classList.remove('lead');
  fill(top);
  ink.hidden = false;
  fill(formPane, form);
  drawTo();
  drawRows();
  drawFrom();
  // Who sees the note follows the mode.
  mode.addEventListener('click', paintNote);
}

// ---- to an email nobody has on cardafin: they are invited, nothing is signed ----

function drawEmailed(quote, to) {
  steps.set(3);
  fill(top);
  fill(ink);
  ink.hidden = true;
  fill(under);
  fill(formPane, h('section.box', { id: 'emailed' },
    h('div.box-head', h('h1', 'Invitation sent'), pill('Nothing was paid', 'warn')),
    h('div.box-body',
      h('p', { id: 'emailed-message' }, quote.message ?? 'We emailed them an invitation. Nothing has been sent. You can pay them once they accept.'),
      h('p.muted', 'To ', h('b', quote.to?.label ?? to?.email ?? ''))),
    h('div.box-foot', h('a.btn.primary', { href: '/', id: 'emailed-done' }, 'Done'))));
}

// ---- review, sign --------------------------------------------------------------

let clock;

/** The wallet app ("Lace", "Eternl") a wallet of yours was added with, if known. */
const appOf = (walletId) => (app.wallets?.wallets ?? []).find((w) => w.id === walletId)?.label ?? undefined;

/** The wallets (of yours) whose accounts a quote comes out of: [{ walletId, walletName, rewards }]. */
function walletsOf(quote) {
  const out = [];
  for (const f of quote.summary.from) {
    let w = out.find((x) => x.walletId === f.walletId);
    if (!w) out.push(w = { walletId: f.walletId, walletName: f.walletName, rewards: [] });
    w.rewards.push(f.rewardAddress);
  }
  // The account payments to you land in is never the one a wallet is "on": the wallet that shared
  // it signs for it from any of its accounts. So that wallet, on any account it proved, will do.
  for (const w of out) {
    const mine = (app.wallets?.wallets ?? []).find((x) => x.id === w.walletId)?.stakeAccounts ?? [];
    if (!mine.some((s) => s.inbox && w.rewards.includes(s.rewardAddress))) continue;
    for (const s of mine) if (s.linked && !w.rewards.includes(s.rewardAddress)) w.rewards.push(s.rewardAddress);
  }
  return out;
}

const sumText = (assets, extraLovelace = 0n) => {
  const lovelace = BigInt(assets.lovelace ?? 0) + extraLovelace;
  return [lovelace !== 0n ? ada(lovelace, { full: lovelace % 10_000n !== 0n }) : null, ...unitsOf(assets).filter((u) => u !== 'lovelace').map((u) => amountText(u, assets[u], book))].filter(Boolean).join(' + ');
};

/** The receipt's parts for a quote, before (review) and after (sent). */
function quoteParts(quote, { note }) {
  const s = quote.summary;
  book.learn(s.assets);
  const own = s.to.via === 'self';
  const units = unitsOf(s.sends);
  const onlyTravels = BigInt(s.minAdaAdded) > 0n && BigInt(s.sends.lovelace ?? 0) === BigInt(s.minAdaAdded);
  const lines = [];
  let first = true;
  for (const u of units) {
    if (u === 'lovelace' && onlyTravels) continue;
    lines.push([first ? (note || (own ? 'Moved' : 'Payment')) : book.get(u).name, amountText(u, s.sends[u], book)]);
    first = false;
  }
  const withTokens = units.some((u) => u !== 'lovelace');
  if (onlyTravels) lines.push(['ADA that travels with the tokens', ada(s.minAdaAdded, { full: true })]);
  else if (BigInt(s.minAdaAdded) > 0n) lines.push([withTokens ? 'Of that, ADA added so the tokens can travel' : 'Of that, added: the least an address can receive', ada(s.minAdaAdded, { full: true })]);
  lines.push(['Network fee', ada(s.fee, { full: true })]);
  if (BigInt(s.feeLeftover ?? 0) > 0n) lines.push(['Of that, a leftover too small to keep', ada(s.feeLeftover, { full: true })]);
  const to = own ? [moveLabel(s.to.label), 'Your own account'] : s.to.via === 'address' ? [short(s.to.label, 14, 8)] : [s.to.label, s.to.displayName];
  return {
    from: [me, s.from.map((f) => accountName(f.walletName, f.accountIndex)).join(', ')],
    to,
    lines,
    total: [s.from.length > 1 ? 'Leaves your accounts' : 'Leaves your account', sumText(s.sends, BigInt(s.fee))],
    split: { title: 'Comes out of', lines: s.from.map((f) => [accountName(f.walletName, f.accountIndex), sumText(f.leaves)]) },
  };
}

function drawReview(quote) {
  const s = quote.summary;
  const own = s.to.via === 'self';
  const note = state.note.trim();
  const groups = walletsOf(quote);
  const signed = new Map(); // walletId → witness set hex
  const error = h('p.err', { id: 'sign-error', role: 'alert' });
  const status = h('p.muted.small', { id: 'sign-status' });
  const left = h('span.num');
  const sign = h('button.btn.primary.block', { type: 'button', id: 'sign' }, 'Approve in your wallet');
  const back = h('button.btn.block', { type: 'button', id: 'back' }, 'Change something');
  /** "Sign another way" is for people who asked for details, and for anyone whose wallet here cannot sign. */
  const needElsewhere = (need) => { elsewhere.classList.toggle('adv', !need); if (need) elsewhere.open = true; };

  const parts = quoteParts(quote, { note });
  const details = [];
  // An address you gave a name in People is shown by that name too.
  const named = s.to.via === 'address' ? labelled.find((l) => l.address === state.to?.address || l.address === state.toText.trim()) : null;
  if (named) details.push(['In People', named.name]);
  if (s.to.via === 'address') details.push(['To address', h('span.addr', s.to.label)]);
  if (app.convert) details.push(['Comes to, today', app.fiat(BigInt(s.sends.lovelace ?? 0) + BigInt(s.fee))]);
  details.push(['Sign within', left]);
  const notes = [];
  if (s.to.oneTime) notes.push(h('p.muted', 'It lands at an address made for this one payment, so nobody can tie it to their other money.'));
  // Less ADA than the network lets an address receive: more goes than was typed. Say so before anything is signed.
  if (s.raisedToMinimum) {
    notes.unshift(h('p.note.warn', { id: 'min-note', role: 'alert' }, h('b', `${ada(s.raisedToMinimum.sends, { full: true })} will be sent, not ${ada(s.raisedToMinimum.asked, { full: true })}. `), 'The network does not carry less than that to this address. Go back to change it.'));
  } else if (BigInt(s.minAdaAdded) > 0n && !unitsOf(s.sends).some((u) => u !== 'lovelace')) {
    notes.push(h('p.note.warn', { id: 'min-note' }, `You asked to send ${ada(BigInt(s.sends.lovelace) - BigInt(s.minAdaAdded), { full: true })}. The network does not let an address receive less than ${ada(s.sends.lovelace, { full: true })}, so that is what goes. Go back to change it.`));
  }
  // The account paid from is visible to whoever is paid: say so when it holds far more than this payment.
  if (s.warning) notes.push(h('p.note.warn', `This comes out of an account that holds ${ada(s.payFrom.lovelace)}, and whoever you pay can see that. Paying out of a smaller account keeps your savings out of sight.`));

  // Development only: the built-in test wallet signs as whichever test person is chosen.
  const devBox = h('div.sr-dev', { hidden: true });
  async function drawDev() {
    if (!dev) return;
    const people = await dev.people();
    const wanted = groups.find((g) => !signed.has(g.walletId));
    const match = wanted && people.find((p) => p.name === wanted.walletName);
    if (match && !match.active && !devBox.dataset.touched) { await dev.use(match.id); for (const p of people) p.active = p.id === match.id; }
    fill(devBox, h('span.tag.warn', 'Development only'), h('label', { for: 'dev-signer' }, 'The built-in test wallet signs as'),
      h('select.select.auto', { id: 'dev-signer', onchange: async (e) => { devBox.dataset.touched = '1'; await dev.use(e.target.value); await describe(); } }, people.map((p) => h('option', { value: p.id, selected: p.active }, p.name))));
    devBox.hidden = false;
  }

  /** Which wallet signs next, and whether the one in this browser is on it. */
  async function describe() {
    const next = groups.find((g) => !signed.has(g.walletId));
    if (!next) return;
    const step = groups.length > 1 ? `Signature ${signed.size + 1} of ${groups.length}: ${next.walletName}. ` : '';
    const here = await browserSigners().catch(() => []);
    const ask = signerFor(next.rewards, here, { app: appOf(next.walletId) });
    const again = h('button.linkbtn', { type: 'button', onclick: describe }, 'Check again');
    needElsewhere(!ask.known && !ask.wallet);
    if (ask.known) fill(status, `${step}Your wallet (${next.walletName}) signs this. Nothing leaves until it does.`);
    else if (!discoverWallets(window.cardano).length) fill(status, `${step}There is no wallet in this browser. Open this page in the browser that has ${next.walletName}, or sign another way. `, again);
    // A wallet that has not been asked on this page (Lace, after every reload) is still there to sign.
    else if (ask.wallet) fill(status, `${step}Your wallet will ask before it signs. It needs to be on ${next.walletName}.`);
    else fill(status, `${step}${otherAccountText(here, next.walletName, next.rewards, { again: false })} `, again);
    sign.textContent = groups.length > 1 ? `Sign with ${next.walletName}` : 'Approve in your wallet';
  }

  async function finish(witnesses) {
    // The version says which start of the payment was signed: one started again since is told so, not refused as a bad signature.
    const body = { id: quote.id, witnessSetHex: witnesses.length === 1 ? witnesses[0] : witnesses, ...(quote.version ? { version: quote.version } : {}) };
    let txHash;
    // Sending the same thing twice answers with the same hash. "submitting": it is on its way in; ask again in a moment.
    for (let tries = 0; txHash === undefined; tries += 1) {
      try {
        ({ txHash } = await api('/v1/accounts/send/submit', { method: 'POST', body }));
      } catch (err) {
        if (err?.details?.reason !== 'submitting' || tries >= 5) throw err;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
    clearInterval(clock);
    await drawDone(quote, txHash, note);
  }

  sign.addEventListener('click', async () => {
    error.textContent = '';
    sign.disabled = true;
    back.disabled = true;
    steps.set(2);
    const next = groups.find((g) => !signed.has(g.walletId));
    try {
      // Before the wallet is asked: is this still the payment to sign? Another tab may have started a newer one.
      if (quote.version) {
        const now = await api(`/v1/accounts/send/status?id=${encodeURIComponent(quote.id)}&version=${quote.version}`).catch(() => null);
        if (now && now.status !== 'open') throw new Error(now.message ?? 'This payment is no longer open. Go back and start it again.');
      }
      const here = await browserSigners().catch(() => []);
      const { wallet } = signerFor(next.rewards, here, { app: appOf(next.walletId) });
      if (!wallet) {
        throw new Error(here.length
          ? otherAccountText(here, next.walletName, next.rewards)
          : `There is no wallet in this browser to sign with. Open this page in the browser that has ${next.walletName}, or sign another way.`);
      }
      let hex;
      try {
        // Paid by @username or email: cardafin knows who that is, and tells the wallet so it can say so beside the address.
        const payee = ['username', 'email'].includes(s.to.via) ? { name: s.to.label } : undefined;
        hex = await signTxWith(wallet, quote.txHex, { network: app.network.chain, rewardAddresses: next.rewards, payee });
      } catch (err) {
        // An Error with a `reason` came from connecting (wallet.mjs); anything with a code is the wallet's own answer.
        throw new Error(err?.code === undefined && err instanceof Error
          ? (err.reason === 'declined' ? 'You did not let the wallet connect, so nothing was sent.'
            : err.reason === 'locked' ? `${walletLabel(wallet)} is locked, so nothing was sent. Unlock it, then sign again.`
              : err.reason ? err.message.replace(/try again\.?$/, 'sign again.') : err.message)
          : walletError(err, next.walletName, walletLabel(wallet)));
      }
      signed.set(next.walletId, hex);
      if (groups.some((g) => !signed.has(g.walletId))) {
        await drawDev();
        await describe();
      } else {
        sign.textContent = 'Sending…';
        await finish(groups.map((g) => signed.get(g.walletId)));
        return;
      }
    } catch (err) {
      error.textContent = err?.code ? plainError(err, { book, network: app.network.chain }) : err.message;
      // The wallet here could not do it: the other way to sign is shown, whatever "Show details" says.
      if (!err?.code) needElsewhere(true);
      await describe().catch(() => {});
    }
    steps.set(1);
    sign.disabled = false;
    back.disabled = false;
  });

  back.addEventListener('click', async () => {
    clearInterval(clock);
    await api('/v1/accounts/send/cancel', { method: 'POST', body: { id: quote.id } }).catch(() => {});
    drawForm();
  });

  // Sign another way: any tool that signs Cardano transactions.
  const pasted = h('textarea.input.mono', { rows: 3, placeholder: 'Paste what it gives back: the witness set or the signed transaction (hex)', 'aria-label': 'The witness set or the signed transaction' });
  const elsewhere = h('details.sr-elsewhere.adv',
    h('summary', 'Sign another way'),
    h('p.muted', 'For a wallet that is not in this browser: copy the transaction, sign it there, and paste back what it gives you.'),
    h('div.row',
      h('button.btn.sm', { type: 'button', onclick: (e) => copyText(quote.txHex, e.currentTarget) }, 'Copy the transaction'),
      h('button.btn.sm', { type: 'button', onclick: async () => {
        const hex = pasted.value.trim().replace(/\s+/g, '').toLowerCase();
        if (!/^([0-9a-f]{2})+$/.test(hex)) { error.textContent = 'That is not what a wallet gives back. Paste the witness set or the signed transaction, as hex.'; return; }
        error.textContent = '';
        try { await finish([...signed.values(), hex]); } catch (err) { error.textContent = plainError(err, { book }); }
      } }, 'Send what I pasted')),
    pasted);

  const tick = () => {
    const ms = Math.max(0, quote.expiresAt - Date.now());
    left.textContent = `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`;
    if (ms === 0) {
      clearInterval(clock);
      sign.disabled = true;
      error.textContent = 'That took longer than 15 minutes, so it was called off. Nothing was sent. Go back and review it again.';
    }
  };
  clearInterval(clock);
  clock = setInterval(tick, 1000);
  tick();

  const who = own ? 'Your account' : s.to.via === 'address' ? short(s.to.label, 10, 6) : s.to.label;
  const gets = unitsOf(s.sends).map((u) => (u === 'lovelace' ? ada(s.sends[u], { full: BigInt(s.sends[u]) % 10_000n !== 0n }) : amountText(u, s.sends[u], book)));
  const payAda = BigInt(s.sends.lovelace ?? 0) + BigInt(s.fee);
  const payRest = unitsOf(s.sends).filter((u) => u !== 'lovelace').map((u) => amountText(u, s.sends[u], book));
  steps.set(1);
  ink.parentElement.classList.add('lead');
  fill(top);
  fill(formPane, h('div.sr-check', { id: 'review-step' },
    receipt({ title: own ? 'Check this move' : 'Check this payment', status: ['warn', 'Not sent yet'], ...parts, details, notes }),
    devBox, elsewhere));
  fill(ink,
    h('div.box-head', h('h2', 'Summary'), helpLink('send', { about: 'How paying works, and what “You pay” means' })),
    h('div.pairs',
      h('div', h('span', `${who} gets`), h('span.num', gets.map((t) => h('div', t)))),
      h('div', h('span', 'Network fee'), h('span.num', ada(s.fee, { full: true })))),
    h('div.pay-row', h('span', 'You pay'),
      h('span', h('span', { id: 'you-pay' }, ada(payAda, { full: payAda % 10_000n !== 0n })), payRest.map((t) => h('small.sr-also', `+ ${t}`)))));
  fill(under,
    h('div.sr-go', error, sign, back, status),
    notice('accent', own ? 'Only the fee leaves you. ' : 'Arrives in about 20 seconds. ', SAFE));
  sign.focus();
  drawDev().then(describe);
}

async function drawDone(quote, txHash, note) {
  const s = quote.summary;
  const own = s.to.via === 'self';
  const title = own ? 'Moved' : 'Sent';
  const parts = quoteParts(quote, { note });
  const at = Date.now();
  const text = () => [`cardafin receipt ${receiptNo(txHash)}`, `${title}: ${parts.total[1]}`, `From: ${parts.from.filter(Boolean).join(', ')}`, `To: ${own || s.to.via !== 'address' ? parts.to.filter(Boolean).join(', ') : s.to.label}`,
    ...parts.lines.map(([a, b]) => `${a}: ${b}`), ...parts.split.lines.map(([a, b]) => `Out of ${a}: ${b}`), `Date: ${dateTime(at)}`, `Transaction: ${txHash}`].join('\n');
  const sentence = own ? `You moved ${parts.lines[0]?.[1] ?? ''} to ${parts.to[0]}.` : `You sent ${sumText(s.sends)} to ${parts.to[0]}.`;
  steps.set(3);
  fill(top, h('section.box.sr-done-lead', h('div.box-body',
    h('div', pill(title, 'good')),
    h('div.sr-sentence', { id: 'done-lead' }, sentence),
    h('div.muted', own ? 'It is on its way to your other account, and shows there as soon as the network has it.' : 'It is on its way, and shows for them as soon as the network has it.'))));
  fill(ink);
  ink.hidden = true;
  fill(under);
  fill(formPane, h('div.sr-check', { id: 'done' },
    receipt({
      title, no: receiptNo(txHash), status: ['', title], ...parts,
      details: [['Date', dateTime(at)], ['Transaction', h('a', { href: `/explorer?tx=${txHash}`, title: txHash }, short(txHash, 10, 8))]],
      buttons: [h('a.btn.sm', { href: `/explorer?tx=${txHash}`, id: 'receipt-link' }, 'Show in the explorer'), h('button.btn.sm', { type: 'button', onclick: () => saveFile(`cardafin-receipt-${receiptNo(txHash)}.txt`, text()) }, 'Save receipt')],
    }),
    h('div.row', h('button.btn.primary', { type: 'button', id: 'again', onclick: () => { Object.assign(state, { toText: '', to: null, rows: [{ unit: 'lovelace', value: '', max: false }], manual: null, open: false, note: '' }); ink.hidden = false; drawForm(); } }, 'Send another'),
      h('a.btn', { href: '/activity' }, 'See it in Activity'), h('a.btn', { href: '/' }, 'Home'))));
  // What you hold changed: ask again, quietly.
  await Promise.all([load().then(drawSide).then(loadKnown), app.reload()]).catch(() => {});
}

// ---- start -----------------------------------------------------------------------

fill(formPane, h('div.box', h('div.box-head', h('h1', 'New payment')), h('div.box-body', skeleton(), skeleton('num'), skeleton())));
side.hidden = true;
try {
  await load();
  if (state.toText && state.mode === 'someone') state.to = recipientOf(state.toText) ?? null;
  // "Send" on an account's page: it comes out of that account, until you choose otherwise.
  const asked = query.get('from');
  if (asked && accounts.some((a) => a.rewardAddress === asked)) state.manual = new Set([asked]);
  drawSide();
  drawForm();
  loadKnown();
} catch (error) {
  fill(formPane, h('p.note.bad', plainError(error)));
}
