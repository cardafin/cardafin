// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /address-book — the people you pay on cardafin, and the names you gave to
// plain addresses. A person or a label on the left; on the right who they
// are, Pay, your own name and note for them, and the payments between you,
// each opening its receipt in place.
//
// ?who=@name or ?label=<id> picks one; ?tab=labels shows the labels;
// ?invite=<token> is the link in an invitation email: it is accepted here.

import { api, messageOf } from '/api.mjs';
import { shell } from '/shell.mjs';
import { h, fill, short, dateShort, seg, query, modal, confirmBox, toast, busy, copyButton, menuButton } from '/kit.mjs';
import { mainAmount, receiptView } from '/receipt.mjs';

const app = await shell('address-book');

const state = {
  book: { people: [], invited: [], asked: [], labels: [] },
  history: null,       // /v1/accounts/history, for "Between you"
  tab: query.get('tab') === 'labels' || query.get('label') ? 'labels' : 'people',
  who: (query.get('who') ?? '').replace(/^@/, '').toLowerCase() || null,
  label: query.get('label'),
  q: '',
  others: [],          // people on cardafin the search found who are not in the book
  slip: null,          // the payment whose receipt is open under its row
  error: null,
};

const initial = (text) => (String(text ?? '?').replace(/^@/, '').charAt(0) || '?').toUpperCase();
const assets = () => state.history?.assets ?? {};

// ---- the fixed parts ---------------------------------------------------------------------

const tabs = seg([{ value: 'people', label: 'On cardafin' }, { value: 'labels', label: 'Labels' }], state.tab, (v) => { state.tab = v; state.slip = null; remember(); draw(); lookFurther(); }, { label: 'Which list' });
const search = h('input.input.sm.ab-search', { type: 'search', placeholder: 'Name or @username', 'aria-label': 'Search people', autocomplete: 'off', spellcheck: false });
const action = h('button.btn.primary', { type: 'button' }, 'Invite someone');
const list = h('div.items.ab-list');
const detail = h('section.box.lead.ab-detail', { 'aria-live': 'polite' });
app.actions.append(action);

app.main.append(h('div.view',
  h('div.split',
    h('section.box.side.ab-listbox', h('div.box-head.ab-head', tabs, search), list),
    detail)));

// ---- reading -----------------------------------------------------------------------------

async function load() {
  try {
    state.book = await api('/v1/accounts/book');
    state.error = null;
  } catch (error) {
    state.error = messageOf(error);
  }
}

/** Keep the address bar saying what is shown, so a reload or a link comes back to it. */
function remember() {
  query.set({ tab: state.tab === 'labels' ? 'labels' : '', who: state.tab === 'people' && state.who ? `@${state.who}` : '', label: state.tab === 'labels' ? state.label : '' }, { replace: true });
}

const matchesText = (q, ...fields) => !q || fields.some((f) => f && String(f).toLowerCase().includes(q));
const needle = () => state.q.trim().toLowerCase();
const peopleShown = () => state.book.people.filter((p) => matchesText(needle().replace(/^@/, ''), p.shown, p.username, p.displayName, p.note, p.savedAs));
const labelsShown = () => state.book.labels.filter((l) => matchesText(needle(), l.name, l.address, l.note));
const invitedShown = () => state.book.invited.filter((i) => matchesText(needle(), i.shown, i.email));

const person = () => state.book.people.find((p) => p.username === state.who) ?? null;
const label = () => state.book.labels.find((l) => l.id === state.label) ?? null;

/** Someone typed a name that is not in the book: look among people who can be paid. */
let looking = 0;
async function lookFurther() {
  const q = needle().replace(/^@/, '');
  const turn = ++looking;
  if (state.tab !== 'people' || q.length < 2 || !/^[a-z0-9_]+$/.test(q)) {
    if (state.others.length) { state.others = []; drawList(); }
    return;
  }
  const found = await api(`/v1/accounts/payees?q=${encodeURIComponent(q)}`).catch(() => ({ people: [] }));
  if (turn !== looking) return;
  const have = new Set(state.book.people.map((p) => p.username));
  state.others = (found.people ?? []).filter((p) => !have.has(p.username));
  drawList();
}

// ---- the list ----------------------------------------------------------------------------

function pickRow({ selected, mark, title, sub, right, onclick }) {
  return h('button.item.ab-row', { type: 'button', 'aria-current': selected ? 'true' : undefined, onclick },
    h('span.avatar.ab-mark', mark), h('span.what', h('b', title), sub ? h('span', sub) : null), right ? h('span.num.ab-when', right) : null);
}

function drawList() {
  if (state.error) {
    fill(list, h('p.none', state.error));
    return;
  }
  const q = needle();
  if (state.tab === 'labels') {
    const rows = labelsShown();
    fill(list,
      rows.map((l) => pickRow({ selected: l.id === state.label, mark: initial(l.name), title: l.name, sub: short(l.address, 16, 6), right: dateShort(l.createdAt), onclick: () => choose({ label: l.id }) })),
      rows.length === 0 ? h('div.none', h('p', q ? 'No label matches.' : 'No labels yet. Give a name to an address you pay often, and pay it by that name.')) : null);
    return;
  }
  const people = peopleShown();
  const invited = invitedShown();
  fill(list,
    state.book.asked.length ? [
      h('h2.day', 'Invited you'),
      state.book.asked.map((a) => h('div.item.ab-row',
        h('span.avatar.ab-mark', initial(a.from)), h('span.what', h('b', a.from), h('span', a.fromName ? `${a.fromName}, ${dateShort(a.invitedAt)}` : `Invited you ${dateShort(a.invitedAt)}`)),
        h('span.ab-acts',
          h('button.linkbtn', { type: 'button', onclick: (e) => busy(e.currentTarget, () => answer(a, true)) }, 'Add'),
          h('button.linkbtn', { type: 'button', onclick: (e) => busy(e.currentTarget, () => answer(a, false)) }, 'No thanks')))),
    ] : null,
    people.map((p) => pickRow({
      selected: p.username === state.who,
      mark: initial(p.shown),
      title: p.shown,
      sub: p.nowCalled ? `now calls themselves ${p.nowCalled}` : (p.name ? `@${p.username}` : p.displayName),
      right: dateShort(p.lastAt ?? p.addedAt),
      onclick: () => choose({ who: p.username }),
    })),
    people.length === 0 && state.others.length === 0 && !state.book.asked.length
      ? h('div.none', h('p', q ? (/^@?[a-z0-9_]{2,}$/.test(q) ? `No one called @${q.replace(/^@/, '')}, here or on cardafin. Others are found by how their @name begins: type the whole @name.` : 'No one here matches. Others on cardafin are found by their @name, from two letters.') : 'No one here yet. People you pay through cardafin, and people who pay you, are kept here. Or invite someone.'))
      : null,
    state.others.length ? [
      h('h2.day', 'Also on cardafin'),
      state.others.map((p) => h('div.item.ab-row',
        h('span.avatar.ab-mark', initial(p.username)), h('span.what', h('b', `@${p.username}`), p.displayName ? h('span', p.displayName) : null),
        h('span.ab-acts', h('button.linkbtn', { type: 'button', onclick: (e) => busy(e.currentTarget, () => addPerson(p.username)) }, 'Add')))),
    ] : null,
    invited.length ? [
      h('h2.day', 'Invited, not here yet'),
      invited.map((i) => h('div.item.ab-row',
        h('span.avatar.ab-mark.ab-unknown', '?'), h('span.what', h('b', i.shown), h('span', { title: i.email }, `Invited ${dateShort(i.invitedAt)}`)),
        h('span.ab-acts',
          h('button.linkbtn', { type: 'button', onclick: (e) => busy(e.currentTarget, () => renew(i)) }, 'New link'),
          h('button.linkbtn', { type: 'button', onclick: (e) => busy(e.currentTarget, () => cancel(i)) }, 'Cancel')))),
    ] : null);
}

// ---- the detail --------------------------------------------------------------------------

/** The payments between you and one person, or to and from one labelled address. */
function between(test, name) {
  if (!state.history) return h('p.none', 'Reading your payments…');
  const items = state.history.items.filter(test);
  if (items.length === 0) return h('p.none', 'Nothing yet.');
  return h('div.items.ab-between', items.map((item) => {
    const main = mainAmount(item, assets());
    const open = state.slip === item.id;
    const button = h('button.item', { type: 'button', 'aria-expanded': String(open), 'aria-current': open ? 'true' : undefined, onclick: () => { state.slip = open ? null : item.id; drawDetail(); } },
      h('span.what', h('b', name), h('span', [dateShort(item.at), item.status === 'waiting' ? 'not sent yet' : null, item.note].filter(Boolean).join(', '))),
      h(`span.amt${main.incoming ? '.pos' : ''}`, main.text, main.more ? ` +${main.more}` : null));
    return [button, open ? h('div.ab-slip', receiptView(app, item, { assets: assets() })) : null];
  }));
}

function personDetail(p) {
  const text = p.nowCalled
    ? `They now call themselves ${p.nowCalled}. Here they stay ${p.shown} until you give them another name.`
    : p.name ? `You call them ${p.name}. On cardafin they are @${p.username}${p.displayName ? `, ${p.displayName}` : ''}.` : null;
  return [
    h('div.box-head.ab-top', h('div.ab-id', h('span.avatar.ab-big', initial(p.shown)), h('h2.ab-name', p.shown), h('a.ab-profile', { href: `/@${p.username}` }, 'Profile')),
      h('div.tools',
        h('a.btn.sm.primary', { href: `/send?to=${encodeURIComponent(`@${p.username}`)}` }, 'Pay'),
        h('button.btn.sm', { type: 'button', onclick: () => nameAndNote(p) }, 'Name and note'),
        menuButton('More', [
          { label: 'Remove from People', onclick: () => removePerson(p) },
          { label: `Block @${p.username}`, onclick: () => blockPerson(p) },
        ]))),
    text || p.note ? h('div.box-body.ab-about', text ? h('p.ab-text', text) : null, p.note ? h('p.ab-text.ab-note', p.note) : null) : null,
    h('h3.day', 'Between you'),
    between((i) => i.person === p.username, p.shown),
  ];
}

/** Block somebody: they cannot pay you, get an address of yours, or invite you. Undone on Profile. */
async function blockPerson(p) {
  const yes = await confirmBox({ title: `Block @${p.username}?`, text: 'They will not be able to pay you, get an address of yours, or invite you. They are not told.', yes: `Block @${p.username}`, danger: true });
  if (!yes) return;
  try {
    await api('/v1/accounts/blocked', { method: 'POST', body: { username: p.username } });
    toast(`@${p.username} is blocked. Unblock on Profile, under Blocked people.`);
    await refresh();
  } catch (error) {
    toast(error?.status === 429 ? 'Too many tries. Wait a minute.' : messageOf(error), { bad: true });
  }
}

function labelDetail(l) {
  return [
    h('div.box-head.ab-top', h('div.ab-id', h('span.avatar.ab-big', initial(l.name)), h('h2.ab-name', l.name), h('span.muted.small', 'An address you named')),
      h('div.tools',
        h('a.btn.sm.primary', { href: `/send?to=${encodeURIComponent(l.address)}` }, 'Pay'),
        h('button.btn.sm', { type: 'button', onclick: () => labelWindow(l) }, 'Name and note'),
        h('button.btn.sm.danger.ab-remove', { type: 'button', onclick: () => removeLabel(l) }, 'Remove'))),
    h('div.box-body.ab-about', h('div.ab-address', h('span.addr', l.address), copyButton(l.address, 'Copy')),
      l.note ? h('p.ab-text.ab-note', l.note) : null),
    h('h3.day', 'Between you'),
    between((i) => i.label === l.id, l.name),
  ];
}

function drawDetail() {
  const p = state.tab === 'people' ? person() : null;
  const l = state.tab === 'labels' ? label() : null;
  if (p) fill(detail, personDetail(p));
  else if (l) fill(detail, labelDetail(l));
  else fill(detail, h('div.empty', h('h3', state.tab === 'labels' ? 'No label picked' : 'Nobody picked'), h('p', state.tab === 'labels' ? 'Name an address you pay often, and pay it by that name.' : 'People you pay through cardafin, and people who pay you, are kept here.')));
}

function draw() {
  // Someone is always picked when there is someone: the right side is never empty for no reason.
  if (state.tab === 'people' && !person()) state.who = peopleShown()[0]?.username ?? null;
  if (state.tab === 'labels' && !label()) state.label = labelsShown()[0]?.id ?? null;
  action.textContent = state.tab === 'labels' ? 'Label an address' : 'Invite someone';
  search.placeholder = state.tab === 'labels' ? 'Name or address' : 'Name or @username';
  drawList();
  drawDetail();
}

function choose({ who, label: id }) {
  if (who !== undefined) state.who = who;
  if (id !== undefined) state.label = id;
  state.slip = null;
  remember();
  draw();
  if (window.matchMedia('(max-width: 900px)').matches) detail.scrollIntoView({ block: 'start', behavior: 'smooth' });
}

// ---- doing things ------------------------------------------------------------------------

async function refresh() {
  await load();
  draw();
}

async function addPerson(username) {
  await api('/v1/accounts/book/people', { method: 'POST', body: { username } });
  state.who = username;
  state.others = state.others.filter((p) => p.username !== username);
  search.value = '';
  state.q = '';
  remember();
  await refresh();
  toast(`@${username} is saved in People`);
}

async function removePerson(p) {
  const yes = await confirmBox({ title: `Remove ${p.shown}?`, text: 'They leave People, with your name and note for them. Your payments stay in Activity. They are not told.', yes: 'Remove', danger: true });
  if (!yes) return;
  try {
    await api('/v1/accounts/book/people/remove', { method: 'POST', body: { username: p.username } });
    state.who = null;
    remember();
    await refresh();
    toast(`${p.shown} removed`);
  } catch (error) {
    toast(messageOf(error), { bad: true });
  }
}

/** A window with a name and a note to fill in. `save({ name, note })` does the saving. */
function nameWindow({ title, nameLabel, name, namePlaceholder, nameHint, note, extra, save }) {
  const nameInput = h('input.input', { id: 'ab-name', value: name ?? '', placeholder: namePlaceholder ?? '', maxLength: 50, autocomplete: 'off' });
  const noteInput = h('textarea.input', { id: 'ab-note', maxLength: 280 }, note ?? '');
  const error = h('span.err', { role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit', form: 'ab-form' }, 'Save');
  const m = modal({
    title,
    body: [h('form.stack', { id: 'ab-form', onsubmit: (e) => {
      e.preventDefault();
      error.textContent = '';
      busyForm(submit, error, async () => {
        await save({ name: nameInput.value, note: noteInput.value });
        m.close();
      });
    } },
      extra ?? null,
      h('div.field', h('label', { for: 'ab-name' }, nameLabel), nameInput, nameHint ? h('span.hint', nameHint) : null),
      h('div.field', h('label', { for: 'ab-note' }, 'Note'), noteInput, h('span.hint', 'Only you see it.')),
      error)],
    foot: [h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), submit],
  });
  return { m, nameInput };
}

/** Like kit's busy(), but the failure is said in the form, next to what caused it. */
async function busyForm(button, error, fn) {
  button.disabled = true;
  try {
    await fn();
  } catch (e) {
    error.textContent = messageOf(e);
  } finally {
    button.disabled = false;
  }
}

function nameAndNote(p) {
  const w = nameWindow({
    title: 'Name and note',
    nameLabel: 'Your name for them',
    name: p.name,
    namePlaceholder: `@${p.savedAs}`,
    nameHint: p.nowCalled ? null : `Leave it empty and they stay @${p.savedAs}.`,
    note: p.note,
    save: async ({ name, note }) => {
      await api('/v1/accounts/book/people/update', { method: 'POST', body: { username: p.username, name, note } });
      await refresh();
      toast('Saved');
    },
  });
  if (p.nowCalled) {
    w.nameInput.after(h('span.hint', `They now call themselves ${p.nowCalled}. `, h('button.linkbtn', { type: 'button', onclick: () => { w.nameInput.value = p.nowCalled.replace(/^@/, ''); w.nameInput.focus(); } }, 'Use that')));
  }
}

function labelWindow(l) {
  const address = l ? null : h('input.input.mono', { id: 'ab-address', placeholder: app.network.test ? 'addr_test1…' : 'addr1…', autocomplete: 'off', spellcheck: false, required: true });
  nameWindow({
    title: l ? 'Name and note' : 'Label an address',
    nameLabel: 'Name',
    name: l?.name,
    namePlaceholder: 'Landlord',
    note: l?.note,
    extra: address ? h('div.field', h('label', { for: 'ab-address' }, 'Address'), address, h('span.hint', 'A Cardano address you pay or are paid from.')) : null,
    save: async ({ name, note }) => {
      const saved = l
        ? await api('/v1/accounts/book/labels/update', { method: 'POST', body: { id: l.id, name, note } })
        : await api('/v1/accounts/book/labels', { method: 'POST', body: { address: address.value.trim(), name, note } });
      state.tab = 'labels';
      tabs.set('labels');
      state.label = saved.id;
      remember();
      // A new name changes how History calls that address: read it again.
      await Promise.all([refresh(), readHistory()]);
      toast('Saved');
    },
  });
}

async function removeLabel(l) {
  const yes = await confirmBox({ title: `Remove ${l.name}?`, text: 'The address goes back to having no name. Your payments stay in History.', yes: 'Remove', danger: true });
  if (!yes) return;
  try {
    await api('/v1/accounts/book/labels/remove', { method: 'POST', body: { id: l.id } });
    state.label = null;
    remember();
    await refresh();
    toast(`${l.name} removed`);
  } catch (error) {
    toast(messageOf(error), { bad: true });
  }
}

function inviteWindow() {
  const email = h('input.input', { id: 'ab-email', type: 'email', placeholder: 'name@example.com', autocomplete: 'off', required: true, maxLength: 254 });
  const name = h('input.input', { id: 'ab-iname', placeholder: 'What you call them', maxLength: 50, autocomplete: 'off' });
  const error = h('span.err', { role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit', form: 'ab-invite' }, 'Send invitation');
  const m = modal({
    title: 'Invite someone',
    body: [h('form.stack', { id: 'ab-invite', onsubmit: (e) => {
      e.preventDefault();
      error.textContent = '';
      busyForm(submit, error, async () => {
        const sent = await api('/v1/accounts/book/invitations', { method: 'POST', body: { email: email.value.trim(), name: name.value } });
        m.close();
        state.tab = 'people';
        tabs.set('people');
        await refresh();
        toast(`Invitation sent to ${sent.email}`);
      });
    } },
      h('p', 'They get an email with a link. When they accept, you are in each other\'s People and can pay by name.'),
      h('div.field', h('label', { for: 'ab-email' }, 'Their email'), email),
      h('div.field', h('label', { for: 'ab-iname' }, 'Name'), name, h('span.hint', 'Only for you, so you know who you invited.')),
      error)],
    foot: [h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), submit],
  });
}

async function renew(i) {
  await api('/v1/accounts/book/invitations/renew', { method: 'POST', body: { id: i.id } });
  await refresh();
  toast(`A new link is on its way to ${i.email}`);
}

async function cancel(i) {
  await api('/v1/accounts/book/invitations/cancel', { method: 'POST', body: { id: i.id } });
  await refresh();
  toast('Invitation cancelled');
}

async function answer(a, yes) {
  await api(`/v1/accounts/book/invitations/${yes ? 'accept' : 'decline'}`, { method: 'POST', body: { id: a.id } });
  if (yes) state.who = a.from.replace(/^@/, '');
  await refresh();
  if (yes) toast(`You and ${a.from} are in each other's People`);
}

async function readHistory() {
  state.history = await api('/v1/accounts/history').catch(() => ({ items: [], assets: {} }));
  drawDetail();
}

// ---- wiring ------------------------------------------------------------------------------

let typing;
search.addEventListener('input', () => {
  state.q = search.value;
  drawList();
  clearTimeout(typing);
  typing = setTimeout(lookFurther, 250);
});
action.addEventListener('click', () => (state.tab === 'labels' ? labelWindow(null) : inviteWindow()));

// The link in an invitation email lands here: accept it, then show the book.
const invite = query.get('invite');
if (invite) {
  query.set({ invite: '' }, { replace: true });
  try {
    const done = await api('/v1/accounts/book/invitations/accept', { method: 'POST', body: { token: invite } });
    state.tab = 'people';
    tabs.set('people');
    state.who = done.from.replace(/^@/, '');
    toast(`You and ${done.from} are in each other's People`);
  } catch (error) {
    toast(messageOf(error), { bad: true });
  }
}

await load();
draw();
remember();
readHistory();
