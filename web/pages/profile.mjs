// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /profile: one column of boxes. You, Emails, Wallets, Display, Payment
// emails, Blocked people, Security. The list on the left scrolls to each.
//
// The rules are the server's (a profile keeps its last email and its last
// wallet; turning the authenticator app off needs a code). This page asks,
// shows the answer, and says why when something is refused.

import { stopPaymentsWindow } from '/stop-payments.mjs';
import { api } from '/api.mjs';
import {
  changeUsername, checkUsername, describeUserAgent, googleConfig, googleErrorMessage, googleStartUrl, proveAccount, removePassword,
  revokeSession, sessionList, setDisplayName, setPassword, shortAddress, signInMethods, signOut, signOutOthers, startEmailLink,
  totpDisable, totpEnable, totpSetup, unlinkEmail, unlinkGoogle, unlinkWallet, usernameRules, verifyEmailLink,
} from '/auth.mjs';
import { h, fill, modal, toast, confirmBox, copyButton, saveFile, seg, prefs, detail } from '/kit.mjs';
import { shell } from '/shell.mjs';
import { addWallet, receivingNote, walletPicker, walletsHere } from '/pages/wallet-pick.mjs';
import { chooseWallet } from '/wallet.mjs';
import { notifySettings } from '/notify-settings.mjs';

const app = await shell('profile');
document.body.classList.add('profile-page');

const CURRENCY_NAMES = { USD: 'US Dollar', EUR: 'Euro', GBP: 'British Pound', INR: 'Indian Rupee', JPY: 'Japanese Yen', AUD: 'Australian Dollar', CAD: 'Canadian Dollar' };
const day = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const sentence = (error) => {
  const text = String(error?.message ?? error);
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.');
};

let profile = app.profile;
let methods = { emails: [], password: { set: false }, totp: { enabled: false, recoveryCodesLeft: 0 }, google: { linked: false }, wallets: [] };
let sessions = [];
// Where payments to the @name go (GET /v1/accounts/receiving), and what was said when a wallet was last added here.
let receiving = null;
let addedNote = null;
let googleOn = false;

// What the address says just happened (back from Google), read once and cleared.
const params = new URLSearchParams(location.search);
const arrived = { google: params.get('google') === 'connected', error: googleErrorMessage(params.get('error')) };
if (params.size) history.replaceState(null, '', `/profile${location.hash}`);

// ---- small parts ----------------------------------------------------------------

const ICONS = {
  email: ['M3.5 6.5h17v11h-17z', 'm3.5 7 8.5 6 8.5-6'],
  password: ['M6 11h12v8.5H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  phone: ['M8 3.5h8v17H8z', 'M11 17.5h2'],
};
function tile(kind, letter) {
  if (!ICONS[kind]) return h('span.m-tile', letter);
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ICONS[kind]) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.append(p);
  }
  return h('span.m-tile', svg);
}

/** A row of a card: tile, name over a quiet line, then tags and buttons. */
const method = ({ kind, letter, title, sub, tag, actions = [], more, id }) => about(title, h('div.m-row', { id },
  kind === 'plain' ? null : tile(kind, letter),
  h('div.m-text', h('b', title), h('span.muted', sub), more),
  h('div.m-acts', [tag].flat().filter(Boolean).map((t) => h(`span.tag.${t.tone ?? 'accent'}`, { title: t.title }, t.text)), actions)));

/** "Heidi, account 1": which account a button in the list under a wallet is about. */
const accountName = (w, a) => `${w.name}${a.accountIndex === null || a.accountIndex === undefined ? '' : `, account ${a.accountIndex}`}`;

/** Three rows each with "Disconnect" sound the same to a screen reader: each button is named with what it acts on. */
function about(title, row) {
  if (typeof title !== 'string') return row;
  for (const act of row.querySelectorAll('.m-acts :is(button, a)')) {
    const says = act.textContent.trim();
    if (!act.hasAttribute('aria-label') && !says.toLowerCase().includes(title.toLowerCase())) act.setAttribute('aria-label', `${says}: ${title}`);
  }
  return row;
}

const button = (label, onclick, cls = 'btn') => h(`button.${cls}`, { type: 'button', onclick }, label);

/**
 * A window with a form. `fields(close)` returns the form's children; `submit`
 * does the work and may throw, and the message shows above the buttons.
 */
function formWindow({ title, fields, action, submit, wide = false, cancel = 'Cancel' }) {
  const error = h('span.err', { role: 'alert' });
  const go = h('button.btn.primary', { type: 'submit' }, action);
  const form = h('form.stack');
  const m = modal({ title, wide, body: [form] });
  form.append(...[fields(m)].flat().filter(Boolean), error, h('div.row.end', cancel ? button(cancel, () => m.close()) : null, go));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    go.disabled = true;
    try {
      await submit(m, { go, form });
    } catch (problem) {
      error.textContent = sentence(problem);
    } finally {
      go.disabled = false;
    }
  });
  setTimeout(() => form.querySelector('input:not([disabled]), select')?.focus(), 0);
  return { ...m, form, go, error };
}

/** "This stays": why something cannot be removed, and what to do first. */
function staysWindow({ title, reason, then }) {
  const m = modal({
    title,
    body: [h('p', reason)],
    foot: [button('Close', () => m.close()), then ? button(then.label, () => { m.close(); then.run(); }, 'btn.primary') : null],
  });
}

// ---- card 1: who you are ----------------------------------------------------------

const identity = h('section.card', { id: 'profile' });

function drawIdentity() {
  const name = profile.username ?? '';
  const shown = profile.displayName ?? `@${name}`;
  const currency = profile.currency ?? app.currency;
  fill(identity,
    h('div.id-head',
      h('span.avatar.lg.id-avatar', (profile.displayName ?? name).charAt(0).toUpperCase() || '·'),
      h('div.id-name', h('b', shown), profile.displayName ? h('span.muted', `@${name}`) : null),
      button(profile.displayName ? 'Edit name' : 'Add a name', editName)),
    h('div.id-row', h('span.muted', 'Username'), h('span', `@${name}`), h('button.linkbtn', { type: 'button', 'aria-label': 'Change username', onclick: editUsername }, 'Change')),
    h('div.id-row', h('span.muted', 'Public page'), h('span', `/@${name}`), h('a', { href: `/@${name}` }, 'View')),
    h('div.id-row', h('span.muted', 'Member since'), h('span', day(profile.createdAt)), h('span')),
    h('div.id-row', h('span.muted', 'Another profile'), h('span.muted', 'A second username with its own money, people and history. Nobody is told both are yours.'), button('Add a profile', addProfile, 'linkbtn')));
  currencyText.textContent = `${currency}${CURRENCY_NAMES[currency] ? `, ${CURRENCY_NAMES[currency]}` : ''}`;
  currencyHint.textContent = `Lead with it on every page: ${app.convert ? 'on' : 'off'} now (the menu under your initial).`;
}
const currencyText = h('span');
const currencyHint = h('span.muted.small');
app.onChange(drawIdentity);

// How cardafin looks and how much it shows, kept in this browser (the same two settings as the menu under your initial).
const themeChoice = seg([{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], prefs.theme, (v) => { prefs.theme = v; }, { label: 'Theme' });
const detailsChoice = h('input.switch', { type: 'checkbox', id: 'profile-details', checked: prefs.details, onchange: (e) => { prefs.details = e.target.checked; } });
prefs.onChange(() => { themeChoice.set(prefs.theme); detailsChoice.checked = prefs.details; });
const display = h('section.card', { id: 'display' },
  h('div.card-head', h('div', h('h2', 'Display'), h('span.muted', 'Theme and details are kept in this browser.'))),
  h('div.id-row', h('span.muted', 'Theme'), h('span.muted', 'System follows your device.'), themeChoice),
  h('label.id-row', { for: 'profile-details' }, h('span.muted', 'Show details'), h('span.muted', 'Addresses, keys, policy ids and coin lists. Off keeps to names and amounts.'), detailsChoice),
  h('div.id-row', h('span.muted', 'Currency'), h('div.id-two', currencyText, currencyHint), h('button.linkbtn', { type: 'button', 'aria-label': 'Change currency', onclick: () => editCurrency() }, 'Change')));

function editName() {
  const input = h('input.input', { id: 'display-name', maxlength: 50, autocomplete: 'name', value: profile.displayName ?? '', placeholder: 'Ajay George' });
  formWindow({
    title: profile.displayName ? 'Edit name' : 'Add a name',
    action: 'Save',
    fields: () => h('div.field', h('label', { for: 'display-name' }, 'Name'), input, h('span.hint', 'Shown with your username, to people who pay you. Leave it empty to show the username alone.')),
    submit: async (m) => {
      profile = await setDisplayName(input.value);
      m.close();
      drawIdentity();
      toast('Saved');
    },
  });
}

function editUsername() {
  const input = h('input.input.grow', { id: 'new-username', maxlength: 30, autocomplete: 'off', autocapitalize: 'none', spellcheck: false, value: profile.username ?? '' });
  const state = h('span.hint', 'That is your username now.');
  let seq = 0;
  input.addEventListener('input', async () => {
    const value = input.value.trim();
    const mine = ++seq;
    state.className = 'hint';
    if (!Object.values(usernameRules(value)).every(Boolean)) { state.textContent = '3 to 30 letters, numbers or underscores. It starts with a letter.'; return; }
    if (value.toLowerCase() === profile.username) { state.textContent = 'That is your username now.'; return; }
    const result = await checkUsername(value).catch(() => null);
    if (mine !== seq || !result) return;
    state.textContent = result.available ? `@${result.username} is free.` : (result.message ?? 'That username is not available.');
    state.className = result.available ? 'hint up' : 'err';
  });
  formWindow({
    title: 'Change username',
    action: 'Change',
    fields: () => [
      h('div.field', h('label', { for: 'new-username' }, 'Username'), h('div.row', h('b.muted', '@'), input), state),
      h('p.note', `@${profile.username} is free for anyone to take as soon as you change it. People who saved it would then reach whoever takes it.`),
    ],
    submit: async (m) => {
      profile = await changeUsername(input.value.trim());
      m.close();
      drawIdentity();
      await app.reload();
      toast(`You are @${profile.username} now`);
    },
  });
}

function editCurrency() {
  const codes = Object.keys(app.rates.ada);
  const current = profile.currency ?? app.currency;
  const select = h('select.select', { id: 'currency' }, codes.map((c) => h('option', { value: c, selected: c === current }, `${c}${CURRENCY_NAMES[c] ? `, ${CURRENCY_NAMES[c]}` : ''}`)));
  formWindow({
    title: 'Profile currency',
    action: 'Save',
    fields: () => h('div.field', h('label', { for: 'currency' }, 'Currency'), select, h('span.hint', 'What approximate values are shown in. Nothing is exchanged.')),
    submit: async (m) => {
      profile = await api('/v1/profiles/me', { method: 'POST', body: { currency: select.value } });
      // The rail keeps this browser's choice; make it the profile's.
      try { localStorage.setItem('cardafin:currency', profile.currency); } catch { /* private window */ }
      app.currency = profile.currency;
      m.close();
      await app.reload();
      drawIdentity();
      toast('Saved');
    },
  });
}

// ---- another profile ------------------------------------------------------------------

function addProfile() {
  const m = modal({
    title: 'Add a profile',
    body: [
      h('p', 'A profile has its own email and its own wallet, so a second one needs a second email and a wallet (or an account of a wallet) that is not on this one.'),
      h('p.muted', 'You are signed out of this profile here, and make the new one on the sign-in page. To come back, sign in with this profile\'s email or wallet.'),
    ],
    foot: [button('Cancel', () => m.close()), button('Sign out and make it', async () => { await signOut().catch(() => undefined); location.assign('/signin'); }, 'btn.primary')],
  });
}

// ---- emails, wallets, security: every way into the profile ---------------------------

const emailsCard = h('section.card', { id: 'emails' });
const walletsCard = h('section.card', { id: 'wallets' });
const methodsCard = h('section.card', { id: 'sign-in' });

/** The profile's wallets as the Wallets page knows them, each with its accounts and which of them sign in. */
function walletRows() {
  const linkedAt = new Map(methods.wallets.map((w) => [w.rewardAddress, w]));
  const seen = new Set();
  const rows = [];
  for (const w of app.wallets?.wallets ?? []) {
    const accounts = w.stakeAccounts.map((a) => ({ ...a, credential: linkedAt.get(a.rewardAddress) }));
    const signing = accounts.filter((a) => a.credential);
    if (!signing.length) continue;
    for (const a of signing) seen.add(a.rewardAddress);
    rows.push({ id: w.id, name: w.name, app: w.label ?? signing[0].credential.label ?? 'Wallet', accounts, signing });
  }
  // A wallet that signs in but is not listed yet (it was just added): still a way in, so still shown.
  for (const c of methods.wallets) {
    if (seen.has(c.rewardAddress)) continue;
    const account = { rewardAddress: c.rewardAddress, accountIndex: null, credential: c };
    rows.push({ id: null, name: c.label ?? 'Wallet', app: c.label ?? 'Wallet', accounts: [account], signing: [account] });
  }
  return rows;
}

function walletMethod(w) {
  const n = w.accounts.length;
  const k = w.signing.length;
  const who = n === 1 ? 'its account signs you in' : k === n ? `any of its ${n} accounts signs you in` : `${k} of its ${n} accounts sign${k === 1 ? 's' : ''} you in`;
  const used = Math.max(0, ...w.signing.map((a) => a.credential.lastUsedAt ?? 0));
  const added = Math.min(...w.signing.map((a) => a.credential.linkedAt));
  const others = methods.wallets.length - k;
  // The one wallet payments to the @name go to: said on its row, and on the account they go into.
  const paid = receiving?.receiveInto?.rewardAddress;
  const name = profile?.username ? `@${profile.username}` : 'your name';
  const getsPaid = paid !== undefined && w.accounts.some((a) => a.rewardAddress === paid);
  const each = h('details.each',
    h('summary', 'Each account'),
    h('div.each-list', w.accounts.map((a) => h('div.each-row',
      h('span.num', a.accountIndex === null || a.accountIndex === undefined ? '·' : `/${a.accountIndex}`),
      detail(h('span.num.clip', { title: a.rewardAddress }, shortAddress(a.rewardAddress, 16, 6))),
      a.credential
        ? h('span.muted', `${a.credential.lastUsedAt ? `Signs you in · last used ${day(a.credential.lastUsedAt)}` : 'Signs you in'}${a.rewardAddress === paid ? ` · gets payments to ${name}` : ''}`)
        : h('span.muted', 'Shown only'),
      a.credential
        ? (k > 1 ? h('button.linkbtn', { type: 'button', 'aria-label': `Stop: ${accountName(w, a)}`, onclick: () => stopAccount(w, a) }, 'Stop') : null)
        : h('button.linkbtn', { type: 'button', 'aria-label': `Let it sign in: ${accountName(w, a)}`, onclick: (e) => letSignIn(a, e.currentTarget) }, 'Let it sign in')))));
  return method({
    letter: w.name.charAt(0).toUpperCase(),
    title: w.name,
    sub: `${w.app && w.app !== w.name ? `${w.app} · ` : ''}${who} · ${used ? `last used ${day(used)}` : `added ${day(added)}`}`,
    tag: [getsPaid ? { text: `Gets payments to ${name}`, tone: 'accent', title: `Payments to ${name} go to this wallet. Change it on Receive.` } : null, { text: 'Linked', tone: 'good' }],
    actions: [button('Disconnect', () => disconnect(w, others), 'btn.sm')],
    id: w.id ? `wallet-${w.id}` : undefined,
    more: each,
  });
}

function drawMethods() {
  fill(emailsCard,
    h('div.card-head', h('div', h('h2', 'Emails'), h('span.muted', 'A code sent to one signs you in, and payment notices go there. An email cannot bring back a wallet or its money. The profile keeps at least one.')), button('Add an email', () => emailWindow(), 'btn.sm')),
    methods.emails.map((e) => method({
      kind: 'email', title: e.email, sub: 'Signs you in with a code', tag: { text: 'Verified', tone: 'good' },
      actions: [button('Change', () => emailWindow({ replace: e.email }), 'btn.sm'), button('Remove', () => removeEmail(e), 'btn.sm')],
    })));
  fill(walletsCard,
    h('div.card-head', h('div', h('h2', 'Wallets'), h('span.muted', 'A wallet signs a message to sign you in. Lost a wallet? Remove it here, and payments to your @name stop going to it. The profile keeps at least one.')), button('Add a wallet', walletWindow, 'btn.sm')),
    addedNote ? h('div.m-row', addedNote) : null,
    walletRows().map(walletMethod));
  const rows = [];
  if (googleOn || methods.google.linked) {
    const g = methods.google;
    rows.push(method({
      letter: 'G', title: 'Google', sub: g.linked ? (g.email ?? 'Connected') : 'Not connected', tag: g.linked ? { text: 'Linked' } : null,
      actions: [g.linked
        ? button('Disconnect', async () => {
          if (!g.removable) return staysWindow({ title: 'Google stays for now', reason: g.reason });
          if (await confirmBox({ title: 'Disconnect Google?', text: 'You can no longer sign in with it. Sessions it opened end.', yes: 'Disconnect', danger: true })) await act(unlinkGoogle, 'Google disconnected');
        })
        : h('a.btn.sm', { href: googleStartUrl('link') }, 'Connect')],
    }));
  }
  const pw = methods.password;
  rows.push(method({
    kind: 'password', title: 'Password', sub: pw.set ? `Set ${day(pw.updatedAt)} · with your email` : 'Not set',
    actions: pw.set
      ? [button('Change', () => passwordWindow(true)), button('Remove', async () => {
        if (await confirmBox({ title: 'Remove your password?', text: 'You will sign in with an email code or a wallet.', yes: 'Remove', danger: true })) await act(removePassword, 'Password removed');
      })]
      : [button('Set password', () => passwordWindow(false))],
  }));
  const t = methods.totp;
  rows.push(method({
    kind: 'phone', title: 'Authenticator app',
    sub: t.enabled ? `On. ${t.recoveryCodesLeft} recovery code${t.recoveryCodesLeft === 1 ? '' : 's'} left` : 'Off. It asks for a code from your phone too when you sign in by email',
    tag: t.enabled ? { text: 'On', tone: 'good' } : null,
    actions: [t.enabled ? button('Turn off', totpOffWindow) : button('Set up', totpWindow)],
  }));

  for (const row of rows) for (const b of row.querySelectorAll('.m-acts .btn')) b.classList.add('sm');
  const others = sessions.filter((x) => !x.current).length;
  fill(methodsCard,
    h('div.card-head', h('div', h('h2', 'Security'), h('span.muted', 'More ways to keep the profile yours, and where you are signed in.'))),
    rows,
    h('div.m-band', { id: 'sessions' }, h('span', 'Signed in on'), others ? button('Sign out everywhere else', async () => {
      await act(async () => { const { revoked } = await signOutOthers(); toast(`Signed out of ${revoked} other session${revoked === 1 ? '' : 's'}`); });
    }, 'linkbtn') : null),
    sessions.map((x) => method({
      kind: 'plain',
      title: x.client === 'app' ? 'cardafin app' : describeUserAgent(x.userAgent),
      sub: `Signed in with ${signedInWith(x)}${x.current ? '' : ` · active ${day(x.lastSeenAt)}`}`,
      tag: x.current ? { text: 'This device' } : null,
      actions: [x.current ? button('Sign out', () => leave(signOut), 'btn.sm') : button('Sign out', () => act(() => revokeSession(x.id), 'Signed out there'), 'btn.sm')],
    })));
}

/** Do one thing to the profile, then show it as it is now. */
async function act(fn, done) {
  try {
    await fn();
    if (done) toast(done);
  } catch (error) {
    toast(sentence(error), { bad: true });
  }
  await refresh();
}

// email: change it, add one, remove one

function emailWindow({ replace } = {}) {
  let pending = '';
  const address = h('input.input', { id: 'new-email', type: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com' });
  const code = h('input.input.num', { id: 'new-email-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '000000' });
  const sentTo = h('b');
  const codeField = h('div.field', { hidden: true }, h('label', { for: 'new-email-code' }, 'Code'), code, h('span.hint', 'We sent a 6-digit code to ', sentTo, '.'));
  formWindow({
    title: replace ? 'Change email' : 'Add an email',
    action: 'Send a code',
    fields: () => [
      replace ? h('p.muted', `${replace} comes off once the new one is verified.`) : h('p.muted', 'Either email then signs you in.'),
      h('div.field', h('label', { for: 'new-email' }, replace ? 'New email' : 'Email'), address),
      codeField,
    ],
    submit: async (m, { go }) => {
      if (!pending) {
        const sent = await startEmailLink(address.value.trim());
        pending = address.value.trim();
        sentTo.textContent = sent.sentTo;
        address.disabled = true;
        codeField.hidden = false;
        code.required = true;
        setTimeout(() => { go.textContent = replace ? 'Verify and change' : 'Verify and add'; code.focus(); }, 0);
        return;
      }
      await verifyEmailLink(pending, code.value.replace(/\D/g, ''), replace);
      m.close();
      toast(replace ? 'Email changed' : 'Email added');
      await refresh();
    },
  });
}

async function removeEmail(e) {
  if (!e.removable) {
    return staysWindow({ title: 'This email stays', reason: `${e.reason} Add another email first, or change this one.`, then: { label: 'Add an email', run: () => emailWindow() } });
  }
  if (await confirmBox({ title: 'Remove this email?', text: `You can no longer sign in with ${e.email}. Sessions it opened end.`, yes: 'Remove', danger: true })) {
    await act(() => unlinkEmail(e.email), 'Email removed');
  }
}

// password

function passwordWindow(change) {
  const current = h('input.input', { id: 'current-password', type: 'password', autocomplete: 'current-password', required: change });
  const next = h('input.input', { id: 'new-password', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
  formWindow({
    title: change ? 'Change password' : 'Set a password',
    action: change ? 'Change' : 'Set password',
    fields: () => [
      change ? h('div.field', h('label', { for: 'current-password' }, 'Current password'), current) : null,
      h('div.field', h('label', { for: 'new-password' }, change ? 'New password' : 'Password'), next, h('span.hint', 'At least 8 characters. You sign in with it and your email.')),
    ],
    submit: async (m) => {
      await setPassword(next.value, change ? current.value : undefined);
      m.close();
      toast(change ? 'Password changed' : 'Password set');
      await refresh();
    },
  });
}

// authenticator app

async function qrOf(text) {
  try {
    const qr = await import('/qr.mjs');
    const box = h('div.qr-box');
    // toSvg builds its markup from numbers only (and an escaped label).
    box.innerHTML = qr.toSvg(qr.encode(text, { ecl: 'M' }), { border: 2, dark: '#111418', label: 'QR code for your authenticator app' });
    return box;
  } catch {
    return null;
  }
}

async function totpWindow() {
  let setup;
  try {
    setup = await totpSetup();
  } catch (error) {
    toast(sentence(error), { bad: true });
    return;
  }
  const code = h('input.input.num', { id: 'totp-code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 6, required: true, placeholder: '000000' });
  code.addEventListener('input', () => { code.value = code.value.replace(/\D/g, '').slice(0, 6); });
  const secret = setup.secret.replace(/(.{4})/g, '$1 ').trim();
  const picture = await qrOf(setup.uri);
  const w = formWindow({
    title: 'Set up an authenticator app',
    action: 'Turn on',
    fields: () => [
      h('ol.steps',
        h('li', h('div', h('b', 'Scan this with the app on your phone'),
          h('div.totp-scan', picture, h('div.stack.tight', h('span.muted', 'Or type this key into the app:'), h('code.totp-key', secret), copyButton(setup.secret, 'Copy key')))),
        ),
        h('li', h('div', h('b', 'Type the 6-digit code it shows'), h('div.field', h('label.sr-only', { for: 'totp-code' }, 'Code'), code)))),
    ],
    submit: async (m) => {
      const { recoveryCodes } = await totpEnable(code.value);
      m.close();
      await refresh();
      recoveryWindow(recoveryCodes);
    },
  });
  w.form.classList.add('totp-form');
}

function recoveryWindow(codes) {
  const text = codes.join('\n');
  const m = modal({
    title: 'Save your recovery codes',
    body: [
      h('p', h('b', 'The authenticator app is on.'), ' If you lose your phone, each of these codes signs you in once instead. They are shown only now.'),
      h('div.recovery', codes.map((c) => h('code', c))),
      h('div.row', copyButton(text, 'Copy'), button('Save as a file', () => saveFile('cardafin-recovery-codes.txt', `cardafin recovery codes for @${profile.username}\nEach works once.\n\n${text}\n`), 'btn.sm')),
    ],
    foot: [button('I saved them', () => m.close(), 'btn.primary')],
  });
}

function totpOffWindow() {
  const code = h('input.input.num', { id: 'totp-off', autocomplete: 'one-time-code', required: true, placeholder: '000000' });
  formWindow({
    title: 'Turn off the authenticator app',
    action: 'Turn off',
    fields: () => h('div.field', h('label', { for: 'totp-off' }, 'A code from the app, or a recovery code'), code),
    submit: async (m) => {
      await totpDisable(code.value.trim());
      m.close();
      toast('The authenticator app is off');
      await refresh();
    },
  });
}

// wallets

function walletWindow() {
  const m = modal({
    title: 'Add a wallet',
    body: [
      h('p.muted', 'Your wallet signs a short message to show it is yours. It is free, and nothing moves. To add another account of a wallet, switch to it in the wallet first.'),
      walletPicker({
        verb: 'Add',
        onPick: async (wallet) => {
          const added = await addWallet(wallet);
          m.close();
          toast('Wallet added');
          // Adding a wallet can change which one is paid by @name: say which it is now, here, until the page is left.
          addedNote = receivingNote(added, profile?.username, { onChange: refresh });
          await refresh();
        },
        onError: (error) => (error?.details?.reason === 'linked-elsewhere'
          ? h('p.note.warn', h('b', 'That account is already on another profile.'), ' A wallet account signs in to one profile only.')
          : null),
      }),
    ],
  });
}

async function disconnect(w, others) {
  if (others < 1 && !w.id) {
    return staysWindow({
      title: 'This wallet stays',
      reason: 'A profile keeps at least one wallet. Add another wallet first, then disconnect this one.',
      then: { label: 'Add a wallet', run: walletWindow },
    });
  }
  // A wallet cardafin lists by its id leaves by "Stop payments to this wallet", which says first what that will do.
  // The window itself says what was done (stopped, or only paused, in the server's words): nothing is said over it here.
  if (w.id) return stopPaymentsWindow({ id: w.id, name: w.name, onDone: () => act(async () => {}) });
  const ok = await confirmBox({
    title: `Disconnect ${w.name}?`,
    text: 'It can no longer sign you in, and sessions it opened end. Its money stays where it is.',
    yes: 'Disconnect', danger: true,
  });
  if (!ok) return;
  await act(async () => { for (const a of w.signing) await unlinkWallet(a.rewardAddress); }, `${w.name} disconnected`);
}

async function stopAccount(w, a) {
  const label = a.accountIndex === null || a.accountIndex === undefined ? 'this account' : `account /${a.accountIndex}`;
  if (await confirmBox({ title: `Stop ${label} signing you in?`, text: `Other accounts of ${w.name} still do. Sessions this one opened end.`, yes: 'Stop', danger: true })) {
    await act(() => unlinkWallet(a.rewardAddress), 'Done');
  }
}

async function letSignIn(a, el) {
  const { wallets } = await walletsHere();
  // The wallet that is (or was last) on that account; else the first there is.
  const wallet = wallets.length ? chooseWallet({ rewardAddresses: [a.rewardAddress] }) : undefined;
  if (!wallet) { toast('No wallet found in this browser', { bad: true }); return; }
  el.disabled = true;
  await act(() => proveAccount(wallet, a.rewardAddress), 'That account signs you in now');
  el.disabled = false;
}

// ---- sessions: drawn inside Security ---------------------------------------------------

const VIA = { 'email-code': 'email code', password: 'password', google: 'Google', wallet: 'a wallet' };

function signedInWith(s) {
  if (s.signedInWith.kind !== 'wallet') return VIA[s.method] ?? s.method ?? 'email code';
  for (const w of app.wallets?.wallets ?? []) {
    const a = w.stakeAccounts.find((x) => x.rewardAddress === s.signedInWith.value);
    if (a) return `${w.name}${a.accountIndex === null || a.accountIndex === undefined ? '' : ` /${a.accountIndex}`}`;
  }
  return s.signedInWith.label ?? 'a wallet';
}

async function leave(fn) {
  await fn().catch(() => undefined);
  location.assign('/');
}

// ---- blocked people, and invitations by email -----------------------------------------------

const blockedCard = h('section.card', { id: 'blocked' });
const BLOCK_TEXT = 'They will not be able to pay you, get an address of yours, or invite you. They are not told.';
let blocked = [];
let invitations = 'allowed';

async function loadBlocked() {
  const [list, setting] = await Promise.all([
    api('/v1/accounts/blocked').catch(() => ({ blocked: [] })),
    api('/v1/accounts/book/invitations/setting').catch(() => null),
  ]);
  blocked = list.blocked ?? [];
  if (setting?.invitations) invitations = setting.invitations;
  drawBlocked();
}

function drawBlocked() {
  const error = h('span.err', { role: 'alert' });
  const who = h('input.input', { id: 'block-name', placeholder: '@name', autocomplete: 'off', autocapitalize: 'none', spellcheck: false, maxLength: 31, 'aria-label': 'The @name of somebody to block' });
  const go = h('button.btn', { type: 'submit' }, 'Block');
  const form = h('form.bl-add', { novalidate: true, onsubmit: async (e) => {
    e.preventDefault();
    error.textContent = '';
    const username = who.value.trim().replace(/^@/, '');
    if (!username) { who.focus(); return; }
    if (!(await confirmBox({ title: `Block @${username}?`, text: BLOCK_TEXT, yes: `Block @${username}`, danger: true }))) return;
    go.disabled = true;
    try {
      await api('/v1/accounts/blocked', { method: 'POST', body: { username } });
      toast(`@${username} is blocked`);
      await loadBlocked();
    } catch (problem) {
      error.textContent = problem?.status === 429 ? 'Too many tries. Wait a minute.' : problem?.status === 404 || problem?.details?.reason === 'not-found' ? `Nobody on cardafin is called @${username}.` : sentence(problem);
      go.disabled = false;
    }
  } }, who, go);
  const allow = h('input.switch', { type: 'checkbox', id: 'allow-invitations', checked: invitations !== 'stopped', onchange: async (e) => {
    const on = e.target.checked;
    e.target.disabled = true;
    try {
      const answer = await api(`/v1/accounts/book/invitations/${on ? 'allow' : 'stop'}`, { method: 'POST', body: {} });
      invitations = answer.invitations ?? (on ? 'allowed' : 'stopped');
      toast(on ? 'People can invite you by email' : 'No more invitations by email');
    } catch (problem) {
      e.target.checked = !on;
      toast(problem?.status === 429 ? 'Too many tries. Wait a minute.' : sentence(problem), { bad: true });
    } finally {
      e.target.disabled = false;
    }
  } });
  fill(blockedCard,
    h('div.card-head', h('div', h('h2', 'Blocked people'), h('span.muted', 'Who cannot pay you, get an address of yours, or invite you. They are not told.'))),
    blocked.length
      ? blocked.map((b) => method({
        letter: b.username.charAt(0).toUpperCase(), title: `@${b.username}`, sub: [b.displayName, b.blockedAt ? `blocked ${day(b.blockedAt)}` : null].filter(Boolean).join(' · '),
        actions: [button('Unblock', async () => {
          try {
            await api('/v1/accounts/blocked/remove', { method: 'POST', body: { username: b.username } });
            toast(`@${b.username} is unblocked`);
            await loadBlocked();
          } catch (problem) { toast(sentence(problem), { bad: true }); }
        }, 'btn.sm')],
      }))
      : h('div.m-row.bl-none', h('span.muted', 'Nobody is blocked.')),
    h('div.m-row.bl-row', h('div.m-text', h('b', 'Block someone'), h('span.muted', 'By their @name.'), error), form),
    h('label.id-row', { for: 'allow-invitations' }, h('span.muted', 'Invitations'), h('span', 'Let people invite me by email', h('span.muted.small.id-under', 'Off: cardafin never emails you an invitation. People you already know can still pay you.')), allow));
}

// ---- the list on the left ---------------------------------------------------------------

const PARTS = [['profile', 'You'], ['emails', 'Emails'], ['wallets', 'Wallets'], ['display', 'Display'], ['notifications', 'Payment emails'], ['blocked', 'Blocked people'], ['sign-in', 'Security']];
const side = h('nav.side', { 'aria-label': 'Parts of this page' }, PARTS.map(([id, label]) => h('a', { href: `#${id}`, dataset: { part: id } }, label)));

function markPart() {
  // The part whose top has passed the upper third of the window; at the very bottom, the last that fits.
  const line = innerHeight / 3;
  let current = PARTS[0][0];
  for (const [id] of PARTS) { const el = document.getElementById(id); if (el && el.getBoundingClientRect().top <= line) current = id; }
  if (innerHeight + scrollY >= document.documentElement.scrollHeight - 4) current = PARTS.at(-1)[0];
  for (const a of side.children) a.dataset.part === current ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current');
}
side.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a) return;
  e.preventDefault();
  document.getElementById(a.dataset.part).scrollIntoView({ behavior: 'smooth', block: 'start' });
  history.replaceState(null, '', `#${a.dataset.part}`);
});
addEventListener('scroll', markPart, { passive: true });
addEventListener('resize', markPart);

// ---- start ----------------------------------------------------------------------------------

async function refresh() {
  const [me, m, s, r] = await Promise.all([
    api('/v1/profiles/me').catch(() => null),
    signInMethods(),
    sessionList().catch(() => ({ sessions: [] })),
    api('/v1/accounts/receiving').catch(() => null),
    app.reload(),
  ]);
  if (!me) { location.replace('/signin?next=/profile'); return; }
  profile = me;
  methods = m;
  sessions = s.sessions;
  receiving = r;
  drawIdentity();
  drawMethods();
  markPart();
}

const notice = h('div');
app.main.append(h('div.profile', side, h('div.cards', notice, identity, emailsCard, walletsCard, display, notifySettings(app), blockedCard, methodsCard,
  h('div.bl-out', button('Sign out', () => leave(signOut))))));
drawIdentity();
drawBlocked();
loadBlocked();
googleOn = await googleConfig().then((c) => c.configured).catch(() => false);
await refresh();
if (arrived.error) fill(notice, h('p.note.bad', { role: 'alert' }, arrived.error));
else if (arrived.google) toast('Google connected');
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
markPart();
