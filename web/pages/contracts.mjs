// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /contracts — ready-made smart contracts to read, try and use.
//
//   /contracts                       the kinds, each a card with its picture; ?list=yours, ?list=seen
//   /contracts?c=sell                one kind: its picture and steps, and "How it goes" (every ending, played)
//   /contracts?c=sell&tab=who        "Who can do what"
//   /contracts?c=sell&tab=code       "Code": its Aiken source (the script's hash and address with Show details)
//   /contracts?make=sell             the form that makes one: which kind, then its terms
//   /contracts?id=…                  one that somebody made: where it stands, what happened, its terms
//
// Everything shown comes from /v1/contracts (src/capabilities/contracts):
// the words, the endings (each step put to the contract's own rule there),
// the compiled script and its source.
//
// Making and using one. On the Dev network the server keeps a stand-in and
// answers with the contract. On a real network a step is a transaction with
// the script in it: the server answers `{ sign: { id, txHex } }`, the wallet
// in this browser signs it (CIP-30 signTx; no key comes near this page), and
// /v1/contracts/submit sends it and answers with the contract (`settled`).
// Sent is not yet in a block: the contract then says it is on its way
// (`waiting`), and the page asks again every two seconds until it is not.

import { shell } from '../shell.mjs';
import { api } from '../api.mjs';
import { signAndSubmit } from '../auth.mjs';
import { browserSigners, otherAccountText, signerFor } from '../signer.mjs';
import { h, fill, seg, modal, toast, busy, copyButton, query, ada, dateTime, lovelaceOf, unitsOf, box, pill, notice, detail, short, skeleton } from '../kit.mjs';
import { amountText, chip, sourcesFor, stage, tokenName } from './contracts-stage.mjs';
import { contractStage } from '../pictures.mjs';
import { contractFilm, stageFilm } from '../living.mjs';
import { helpLink } from '../help-sheet.mjs';

const app = await shell('contracts', { open: true });
const body = h('div.view.ct-body');
app.main.append(body);

const HOME = { label: 'Home', href: '/' };
const ALL = { label: 'Contracts', href: '/contracts' };
const LISTS = [{ value: 'all', label: 'All' }, { value: 'yours', label: 'Yours' }, { value: 'seen', label: 'Seen recently' }];
const TABS = [{ value: 'how', label: 'How it goes' }, { value: 'who', label: 'Who can do what' }, { value: 'code', label: 'Code' }];
/** What each kind is for, in one plain line. A kind this page does not know says the first sentence of its own summary. */
const FOR = {
  sell: 'Sell a token for a price',
  parts: 'Sell a token to somebody who pays in parts',
  overtime: 'Set money aside for somebody, a part from each day on',
  borrow: 'Borrow money and leave a token for it',
  switch: 'Pass on what you put in when nobody hears from you',
  auction: 'Auction a token to the highest bid',
};
const forLine = (kind) => FOR[kind.id] ?? String(kind.summary ?? '').split('. ')[0].replace(/\.$/, '');
const signInHref = () => `/signin?next=${encodeURIComponent(location.pathname + location.search)}`;

/** Every account of yours a contract could be made from or used with: [{ wallet, name, lovelace }]. */
const accounts = () => (app.wallets?.wallets ?? []).flatMap((w) => w.stakeAccounts
  // The accounts that are yours by the one rule the totals use; the one payments to your username land in is among them.
  // An account that is only watched is never offered.
  .filter((a) => a.yours ?? a.linked)
  .map((a) => ({ wallet: a.rewardAddress, name: w.stakeAccounts.length > 1 ? `${w.name}, account ${a.accountIndex ?? 0}` : w.name, lovelace: a.lovelace ?? '0', app: w.label ?? undefined })));
const walletsQuery = () => `wallets=${accounts().map((a) => encodeURIComponent(a.wallet)).join(',')}`;
const accountName = (wallet) => accounts().find((a) => a.wallet === wallet)?.name ?? 'your wallet';

/**
 * What the server answered to making or using a contract, settled: on Dev it
 * is the contract already; on a real network it is a transaction, which the
 * wallet of that account signs here and the server then sends.
 */
async function settled(answer, wallet) {
  if (!answer.sign) return answer;
  const here = await browserSigners().catch(() => []);
  const { wallet: signer } = signerFor([wallet], here, { app: accounts().find((a) => a.wallet === wallet)?.app });
  if (!signer) throw new Error(here.length ? otherAccountText(here, accountName(wallet), [wallet]) : `There is no wallet in this browser. Open this page in the browser that has ${accountName(wallet)}.`);
  return signAndSubmit(signer, answer.sign, '/v1/contracts/submit', { rewardAddresses: [wallet] });
}

const rich = (parts) => parts.map((p) => (typeof p === 'string' ? p : h('b', p.b)));
const tags = (list) => h('span.ct-tags', list.map((t) => h('span.tag', t)));
const sayTime = (ms) => {
  const units = [[86_400_000, 'day'], [3_600_000, 'hour'], [60_000, 'minute']];
  for (const [size, word] of units) if (ms >= size && ms % size === 0) return `${ms / size} ${word}${ms / size === 1 ? '' : 's'}`;
  return `${Math.round(ms / 60_000)} minutes`;
};
const seen = (what) => { if (app.signedIn) api('/v1/contracts/seen', { method: 'POST', body: what }).catch(() => {}); };
/** Rows that open something: a click anywhere on the row, or Enter on its link. */
const opens = (values) => ({ onclick: (e) => { if (e.target.closest('a, button')) return; to(values); } });
const linkTo = (values, href, ...children) => h('a', { href, onclick: (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); to(values); } }, children);

let playing; // the diagram on the page, so its timers stop when the page changes
let drawn = 0;

async function draw() {
  const mine = ++drawn;
  playing?.stop();
  playing = undefined;
  fill(app.actions);
  const id = query.get('id');
  const c = query.get('c');
  const making = query.get('make');
  try {
    if (id) await drawOne(id, mine);
    else if (making) await drawMake(making, mine);
    else if (c) await drawKind(c, mine);
    else await drawList(mine);
  } catch (error) {
    if (mine !== drawn) return;
    app.crumb(HOME, ALL, 'Not found');
    fill(body, notice('bad', error?.message ?? String(error)), h('div', h('a.btn', { href: '/contracts' }, 'All contracts')));
  }
}

function to(values) {
  query.set(values);
  draw();
}
window.addEventListener('popstate', draw);

// ---- the list ---------------------------------------------------------------------------

/** The kinds, as cards: a picture that plays how it goes, its name, what it is for in one line, and "Make one". */
function kindsGrid(kinds) {
  return h('div.ct-grid', kinds.map((kind) => h('article.ct-card', { dataset: { kind: kind.id }, title: kind.summary, ...opens({ c: kind.id, list: null }) },
    h('div.ct-card-pic', contractFilm(kind.id)),
    h('div.ct-card-body',
      h('h3', linkTo({ c: kind.id, list: null }, `/contracts?c=${kind.id}`, kind.title)),
      h('p.ct-card-for', forLine(kind)),
      h('div.ct-card-foot', tags(kind.tags),
        h('a.btn.sm', { href: `/contracts?make=${kind.id}`, 'aria-label': `Make one: ${kind.title}`, onclick: (e) => { e.preventDefault(); to({ make: kind.id, list: null }); } }, 'Make one'))))));
}

/** Where a contract stands, as a pill. On its way: its last step is sent and not yet in a block. */
function statusOf(c) {
  const [text, kind, key] = c.waiting ? ['On its way', 'warn', 'waiting'] : c.status === 'open' ? ['Open', 'good', 'open'] : ['Over', '', c.status];
  const el = pill(text, kind);
  el.classList.add('status');
  el.dataset.status = key;
  return el;
}

/** The contracts somebody made, as a table: what each is, what is in it, where it stands. */
function contractsTable(contracts) {
  return h('div.scroll', h('table.ct-rows',
    h('thead', h('tr', h('th', 'Contract'), h('th', 'What is in it'), h('th', 'Made'), h('th.at-end', 'Status'))),
    h('tbody', contracts.map((c) => {
      const you = c.parties.filter((p) => p.you).map((p) => p.name.toLowerCase());
      const holds = Object.entries(c.holds).map(([unit, quantity]) => amountText(unit, quantity, c.tokens)).join(', ');
      return h('tr.click', { dataset: { contract: c.id }, ...opens({ id: c.id, list: null }) },
        h('td', linkTo({ id: c.id, list: null }, `/contracts?id=${c.id}`, c.title), you.length ? h('span.muted', ` · you are the ${you.join(' and the ')}`) : null, c.fromRemovedWallet ? h('span.muted', { dataset: { removed: 'true' } }, ' · from a wallet you removed') : null),
        h('td', c.status === 'open' ? `Holds ${holds || 'nothing'}` : (c.outcome ?? 'Nothing is in it any more')),
        h('td.ct-made', dateTime(c.openedAt)),
        h('td.ct-state', statusOf(c)));
    }))));
}

async function drawList(mine) {
  const list = LISTS.some((l) => l.value === query.get('list')) ? query.get('list') : 'all';
  app.crumb(HOME, 'Contracts');
  document.title = 'Contracts · cardafin';
  const tabs = seg(LISTS, list, (v) => to({ list: v === 'all' ? null : v }), { label: 'Which contracts' });
  const title = { all: 'Ready-made contracts', yours: 'Your contracts', seen: 'Seen recently' }[list];
  const frame = (opts, ...inside) => {
    const el = box({ title, tools: tabs, id: 'contracts', ...opts }, ...inside);
    el.querySelector('.box-head').classList.add('ct-head');
    return el;
  };
  const nothing = (head, text, ...buttons) => h('div.empty', h('h3', head), h('p', text), buttons.length ? h('div.row', buttons) : null);
  const seeAll = () => h('button.btn', { type: 'button', onclick: () => to({ list: null }) }, 'See all contracts');
  if (!body.querySelector('#contracts')) fill(body, frame({}, h('div.box-body', skeleton(), skeleton(), skeleton())));
  if (list === 'all') {
    const { kinds } = await api('/v1/contracts/kinds');
    if (mine !== drawn) return;
    fill(body, frame({},
      kindsGrid(kinds),
      h('div.box-foot.ct-about', h('p.ct-intro', 'Agreements that keep themselves. What you put in comes out only as you agreed.'))));
    return;
  }
  if (!app.signedIn) {
    fill(body, frame({}, nothing('Sign in first', list === 'yours' ? 'Sign in to see the contracts you are a party to.' : 'Sign in to see what you opened last.', h('a.btn.primary', { href: signInHref() }, 'Sign in'))));
    return;
  }
  if (list === 'yours') {
    const { contracts, use } = await api(`/v1/contracts/mine?${walletsQuery()}`);
    if (mine !== drawn) return;
    fill(body,
      use.standIn ? notice('warn', use.note) : null,
      frame({}, contracts.length
        ? contractsTable(contracts)
        : nothing('None yet', 'Contracts you made, or that name one of your wallets, are listed here.', seeAll())));
    return;
  }
  const { seen: items } = await api(`/v1/contracts/seen?${walletsQuery()}`);
  if (mine !== drawn) return;
  const kinds = items.filter((s) => s.kind).map((s) => s.kind);
  const made = items.filter((s) => s.contract).map((s) => s.contract);
  fill(body, frame({},
    items.length === 0 ? nothing('Nothing yet', 'What you open is listed here, the newest first.', seeAll()) : null,
    made.length ? contractsTable(made) : null,
    made.length && kinds.length ? h('div.ct-seen-head', 'Kinds you looked at') : null,
    kinds.length ? kindsGrid(kinds) : null));
}

// ---- one kind -----------------------------------------------------------------------------

async function drawKind(c, mine) {
  const kind = await api(`/v1/contracts/kind?c=${encodeURIComponent(c)}`);
  if (mine !== drawn) return;
  seen({ kind: kind.id });
  document.title = `${kind.title} · cardafin`;
  app.crumb(HOME, ALL, kind.title);
  app.actions.append(h('button.btn.primary', { type: 'button', onclick: () => make(kind) }, kind.button));
  const tab = TABS.some((t) => t.value === query.get('tab')) ? query.get('tab') : 'how';
  const tabs = seg(TABS, tab, (v) => to({ tab: v === 'how' ? null : v }), { cls: 'seg.ct-tabs', label: 'About this contract' });
  const lead = box({ title: h('div.ct-title', h('h2', kind.title), tags(kind.tags)), tools: tabs },
    stageFilm(kind.id),
    h('div.box-body', h('p.ct-example', rich(kind.example)), h('p.muted.small', kind.other)));
  lead.querySelector('.box-head').classList.add('ct-head');
  fill(body, lead);
  if (tab === 'who') drawWho(kind);
  else if (tab === 'code') drawCode(kind);
  else {
    playing = stage(kind, { ending: query.get('end'), onEnding: (id) => query.set({ end: id === kind.endings[0].id ? null : id }, { replace: true }) });
    body.append(playing);
  }
}

function drawWho(kind) {
  const cols = ['What', 'Who', 'The contract checks', 'Where it goes'];
  body.append(
    box({ title: 'Who can do what' },
      h('div.scroll', h('table.ct-who-table',
        h('thead', h('tr', cols.map((c) => h('th', c)))),
        h('tbody', kind.who.rows.map((r) => h('tr',
          h('td', r.what),
          h(`td${r.only ? '.only' : ''}`, { 'data-label': 'Who' }, r.who),
          h('td', { 'data-label': 'The contract checks' }, r.checks),
          h('td', { 'data-label': 'Where it goes' }, r.goes)))))),
      h('div.box-foot.ct-about', h('p.ct-say', 'These rules are in the contract on the network, not on this page: somebody with their own software meets the same ones.'))),
    box({ title: 'Good to know' }, h('div.ct-notes', kind.who.notes.map((n) => h('div', h('h3', n.title), h('p', n.text))))));
}

function drawCode(kind) {
  const code = kind.code;
  body.append(
    box({ title: 'The script' },
      h('dl.pairs.ct-facts',
        h('div', h('dt', 'Compiled'), h('dd', h('span', { dataset: { fact: 'compiled' } }, `Plutus ${code.plutus}, ${code.size.toLocaleString('en-US')} bytes`), copyButton(code.compiled))),
        detail(h('div', h('dt', 'Script hash'), h('dd', h('span.mono', { dataset: { fact: 'hash' } }, code.hash), copyButton(code.hash)))),
        detail(h('div', h('dt', 'Its address'), h('dd', h('span.mono', { dataset: { fact: 'address' } }, code.address), copyButton(code.address), h('a', { href: `/explorer?address=${encodeURIComponent(code.address)}` }, 'Show'))))),
      h('div.box-foot.ct-about', h('p.ct-say', `Everybody’s contract of this kind is this one script, at this one address. What differs is the terms that lie beside each. Aiken ${code.aiken} makes the hash out of the code below.`,
        app.signedIn ? h('span.ct-simple', ' Its hash and address show with “Show details” on.') : null))),
    ...code.files.map((f) => h('section.box.ct-file', { dataset: { file: f.name } },
      h('div.box-head.ct-file-head', h('span', h('b', f.name), ' ', f.note), copyButton(f.text)),
      h('pre', f.text))));
}

/** A line the server said, with its moments written in this reader's own time. */
const say = (parts) => (parts ?? []).map((p) => (typeof p === 'string' ? p : dateTime(p.at)));

// ---- making one ---------------------------------------------------------------------------

const SPANS = [{ value: 60_000, label: 'minutes' }, { value: 3_600_000, label: 'hours' }, { value: 86_400_000, label: 'days' }];

/** The form of one field. Returns { el, read() }: read gives what the server wants, or throws what is wrong. */
function fieldOf(field, ctx) {
  const id = `ct-f-${field.name}`;
  const wrap = (...controls) => h('div.field', h('label', { for: id }, field.label, field.optional ? h('span.opt', ' (optional)') : null), ...controls, field.hint ? h('span.hint', field.hint) : null);
  const need = (value, what) => {
    if (value === undefined || value === '') throw new Error(`${field.label}: ${what}`);
    return value;
  };
  const unitSelect = (units, extra = {}) => h('select.select', extra, units.map((u) => h('option', { value: u }, u === 'lovelace' ? 'ADA' : tokenName(u, ctx.tokens))));
  const decimalsOf = (unit) => (unit === 'lovelace' ? 6 : ctx.tokens[unit]?.decimals ?? 0);
  const smallest = (text, unit) => (unit === 'lovelace' ? lovelaceOf(text) : unitsOf(text, decimalsOf(unit)));

  if (field.kind === 'thing') {
    const units = Object.keys(ctx.holds).filter((u) => u !== 'lovelace');
    const which = unitSelect(units, { id });
    const many = h('input.input.num', { inputmode: 'decimal', value: '1', 'aria-label': 'How many' });
    if (units.length === 0) return { el: wrap(h('p.muted.small', 'You hold no token yet. ', h('a', { href: '/tokens?new=1' }, 'Make one'), ', or have one sent to you.')), peek: () => undefined, read: () => { if (field.optional) return undefined; throw new Error('You hold no token to put in.'); } };
    if (field.optional) which.prepend(h('option', { value: '' }, 'Nothing'));
    if (field.optional) which.value = '';
    return {
      el: wrap(h('div.pair', which, many)),
      // What is chosen now, without complaint: the form looks for the account that holds it.
      peek: () => (which.value === '' ? undefined : { unit: which.value, quantity: smallest(many.value, which.value) ?? '1' }),
      read() {
        if (which.value === '') return undefined;
        return { unit: which.value, quantity: need(smallest(many.value, which.value), 'how many?') };
      },
    };
  }
  if (field.kind === 'money') {
    const amount = h('input.input.num', { id, inputmode: 'decimal', placeholder: '0' });
    const which = unitSelect(['lovelace', ...Object.keys(ctx.holds).filter((u) => u !== 'lovelace')], { 'aria-label': 'In what', dataset: { unitOf: field.name } });
    return {
      el: wrap(h('div.pair', amount, which)),
      peek: () => (amount.value.trim() === '' ? undefined : { unit: which.value, quantity: smallest(amount.value, which.value) ?? '0' }),
      read() {
        if (field.optional && amount.value.trim() === '') return undefined;
        return { unit: which.value, quantity: need(smallest(amount.value, which.value), 'how much?') };
      },
    };
  }
  if (field.kind === 'amount') {
    const amount = h('input.input.num', { id, inputmode: 'decimal', placeholder: '0' });
    return { el: wrap(amount), read: (form) => need(smallest(amount.value, form?.querySelector(`[data-unit-of="${field.of}"]`)?.value ?? ctx.unit ?? 'lovelace'), 'how much?') };
  }
  if (field.kind === 'count') {
    const count = h('input.input.num', { id, inputmode: 'numeric', value: String(field.eg ?? 3) });
    return { el: wrap(count), read: () => { if (!/^[0-9]{1,3}$/.test(count.value.trim())) throw new Error(`${field.label}: a whole number`); return Number(count.value); } };
  }
  if (field.kind === 'span') {
    const count = h('input.input.num', { id, inputmode: 'numeric', value: String(field.eg ?? 7) });
    const unit = h('select.select', { 'aria-label': 'Minutes, hours or days' }, SPANS.filter((s) => app.network.test || s.value >= 3_600_000).map((s) => h('option', { value: String(s.value) }, s.label)));
    unit.value = '86400000';
    return { el: wrap(h('div.pair', count, unit)), read: () => { if (!/^[0-9]{1,4}$/.test(count.value.trim()) || Number(count.value) < 1) throw new Error(`${field.label}: a whole number`); return Number(count.value) * Number(unit.value); } };
  }
  // A person: their @username here, or an address.
  const who = h('input.input', { id, placeholder: '@username or an address', autocomplete: 'off', spellcheck: false });
  return {
    el: wrap(who),
    async read() {
      const text = who.value.trim();
      if (text === '') { if (field.optional) return undefined; throw new Error(`${field.label}: a @username or an address`); }
      if (/^addr(_test)?1/.test(text)) return text;
      const found = await api('/v1/accounts/pay-address', { method: 'POST', body: { to: text.startsWith('@') ? text : `@${text}` } });
      const address = found.address ?? found.payAddress ?? found.to?.address;
      if (!address) throw new Error(`${field.label}: ${text} has no address to be paid at yet`);
      return address;
    },
  };
}

/** "Make one": the form is a page of its own, /contracts?make=<kind>. */
function make(kind) {
  to({ make: kind.id, c: null, tab: null, end: null, list: null });
}

/** The form that makes one: WHAT first (which kind), then its terms. */
async function drawMake(id, mine) {
  const [{ kinds }, kind] = await Promise.all([api('/v1/contracts/kinds'), api(`/v1/contracts/kind?c=${encodeURIComponent(id)}`)]);
  if (mine !== drawn) return;
  document.title = `${kind.button} · cardafin`;
  app.crumb(HOME, ALL, 'Make one');
  const back = () => to({ make: null, c: kind.id });
  const cancel = () => h('a.btn', { href: `/contracts?c=${kind.id}`, onclick: (e) => { e.preventDefault(); back(); } }, 'Cancel');
  const what = h('select.select', { id: 'ct-kind', onchange: (e) => { e.stopPropagation(); to({ make: e.target.value }); } }, kinds.map((k) => h('option', { value: k.id, selected: k.id === kind.id }, k.title)));
  const whatField = h('div.field', h('label', { for: 'ct-kind' }, 'What'), what, h('span.hint', `${forLine(kind)}.`));
  const newTitle = () => h('h2', 'New contract', helpLink('contracts', { about: 'What a contract is' }));
  // The picture as it stands before anything is made: nothing is in the contract yet, and step 1 is next.
  const how = stageFilm(kind.id, { at: 0 });
  how?.classList.add('px-over');
  const about = box({ title: 'How it goes', cls: 'side.ct-how' },
    how,
    h('div.box-body', h('p.small', rich(kind.example)),
      h('div.ct-links', linkTo({ make: null, c: kind.id }, `/contracts?c=${kind.id}`, 'Play it first'), linkTo({ make: null, c: kind.id, tab: 'who' }, `/contracts?c=${kind.id}&tab=who`, 'Who can do what'))));
  const cannot = (...say) => fill(body, h('div.split.ct-make',
    box({ title: newTitle(), cls: 'lead', foot: [cancel()] }, h('div.box-body', h('div.ct-fields', whatField, say))), about));

  if (!kind.use.open) { cannot(notice('warn', kind.use.note), h('p.muted.small', '“Play it first” plays every ending, and “Code” is the contract itself.')); return; }
  if (!app.signedIn) { location.href = signInHref(); return; }
  const mineAccounts = accounts();
  if (mineAccounts.length === 0) { cannot(notice('accent', 'A contract is made from one of your wallets, and none is linked yet. ', h('a', { href: '/wallets' }, 'Add a wallet'))); return; }

  // The person says WHAT goes in; the form finds the account that holds it. So: what every account holds, together.
  const fields = h('div.ct-fields');
  const problem = h('p.neg', { role: 'alert' });
  const fromLine = h('p.ct-from', { id: 'ct-from' });
  const go = h('button.btn.primary', { type: 'submit' }, kind.button);
  let controls = [];
  let chosen = null; // an account picked with "Change"; null while the form chooses
  let choosing = false;

  /** The unit that is put in, as the form stands: the token chosen, else the money (ADA when nothing says otherwise). */
  const putIn = () => {
    for (const sort of ['thing', 'money']) {
      for (const c of controls.filter((x) => x.field.kind === sort)) {
        const v = c.peek?.();
        if (v) return v;
      }
      // A kind that takes a token (sell, auction, borrow, pay in parts): its money is a price, not something put in.
      if (sort === 'thing' && kind.fields.some((f) => f.kind === 'thing' && !f.optional)) return undefined;
    }
    return { unit: 'lovelace', quantity: '0' };
  };
  const from = () => {
    const want = putIn();
    const list = sourcesFor(mineAccounts, want?.unit);
    return { want, list, account: list.find((a) => a.wallet === chosen) ?? list[0] };
  };
  const tokensKnown = {};
  const heldText = (a, unit) => (unit === 'lovelace' ? ada(a.holds.lovelace ?? 0) : amountText(unit, a.holds[unit] ?? 0, tokensKnown));
  function drawFrom() {
    const { want, list, account } = from();
    if (!want || !account) { fill(fromLine); return; }
    if (choosing && list.length > 1) {
      const pick = h('select.select.sm.auto', { 'aria-label': 'From which account', onchange: (e) => { e.stopPropagation(); chosen = e.target.value; choosing = false; drawFrom(); } },
        list.map((a) => h('option', { value: a.wallet, selected: a.wallet === account.wallet }, `${a.name} · ${heldText(a, want.unit)}`)));
      fill(fromLine, 'From ', pick);
      return;
    }
    fill(fromLine, 'From ', h('b', account.name), '. ',
      list.length > 1 ? h('button.linkbtn', { type: 'button', onclick: () => { choosing = true; drawFrom(); } }, 'Change') : null);
  }

  const form = box({ tag: 'form', title: newTitle(), cls: 'lead.ct-form', foot: [cancel(), go] },
    h('div.box-body',
      kind.use.standIn ? notice('warn', kind.use.note) : null,
      h('div.ct-fields', whatField, fields, fromLine, problem)));
  form.noValidate = true;
  form.addEventListener('change', drawFrom);
  form.addEventListener('input', drawFrom);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    problem.textContent = '';
    busy(go, async () => {
      const terms = {};
      const { account } = from();
      try {
        for (const c of controls) {
          const value = await c.read(form);
          if (value !== undefined) terms[c.field.name] = value;
        }
        if (!account) throw new Error('None of your accounts holds that.');
        const { contract, txHash } = await settled(await api('/v1/contracts/open', { method: 'POST', body: { kind: kind.id, wallet: account.wallet, terms } }), account.wallet);
        toast(txHash ? 'Sent. Waiting for the network.' : 'It is made');
        to({ id: contract.id, make: null, c: null, tab: null, end: null });
      } catch (error) {
        const d = error?.details;
        // Not enough ADA, with the other accounts of the same wallet counted in: say how much is missing.
        if (error?.code === 'INSUFFICIENT_FUNDS' && d?.unit === 'lovelace' && d.needs) {
          problem.textContent = `This needs ${ada(d.needs, { full: true })}, and ${account.name} has ${ada(d.has ?? 0, { full: true })} to put up. Put some ADA in first.`;
        } else {
          problem.textContent = error?.message ?? String(error);
        }
      }
    });
  });
  fill(body, h('div.split.ct-make', form, about));
  fill(fields, skeleton(), skeleton());
  const looked = await Promise.all(mineAccounts.map((a) => api(`/v1/contracts/holds?wallet=${encodeURIComponent(a.wallet)}`).catch(() => null)));
  if (mine !== drawn) return;
  mineAccounts.forEach((a, i) => { a.holds = looked[i]?.holds ?? {}; Object.assign(tokensKnown, looked[i]?.tokens ?? {}); });
  // Everything in all of them together: that is what there is to choose from.
  const together = {};
  for (const a of mineAccounts) for (const [unit, q] of Object.entries(a.holds)) together[unit] = (BigInt(together[unit] ?? 0) + BigInt(q)).toString();
  controls = kind.fields.map((f) => ({ field: f, ...fieldOf(f, { holds: together, tokens: tokensKnown }) }));
  fill(fields, controls.map((c) => c.el));
  drawFrom();
  fields.querySelector('input, select')?.focus({ preventScroll: true });
}

// ---- one that was made ----------------------------------------------------------------------

async function drawOne(id, mine) {
  const { contract: c } = await api(`/v1/contracts/one?id=${encodeURIComponent(id)}${app.signedIn ? `&${walletsQuery()}` : ''}`);
  if (mine !== drawn) return;
  seen({ id: c.id });
  document.title = `${c.title} · cardafin`;
  app.crumb(HOME, ALL, c.title);
  app.actions.append(copyButton(() => location.href, 'Copy the link', 'btn'));
  if (c.waiting) watch(c, mine);
  const open = c.status === 'open';
  const fact = (f) => h('div', h('dt', f.label), h('dd',
    f.amount ? h('span.num', amountText(f.amount.unit, f.amount.quantity, c.tokens))
      : f.at ? dateTime(f.at)
        : f.span ? sayTime(f.span)
          : f.text));
  const holds = Object.entries(c.holds);
  // Only what this person can do now. What they cannot, and why, is under "Who can do what"; the line at the top says where it stands.
  const able = c.actions.filter((a) => a.wallets.length > 0);
  const act = (a, first) => {
    // The account it is done with: of those that can, the one with the most ADA. Said as a line, with "Change" when there is a choice.
    const can = accounts().filter((x) => a.wallets.includes(x.wallet)).sort((x, y) => (BigInt(y.lovelace) > BigInt(x.lovelace) ? 1 : -1));
    let using = can[0]?.wallet ?? a.wallets[0];
    const withLine = h('span.muted');
    const drawWith = (choosing = false) => {
      if (choosing) {
        fill(withLine, 'with ', h('select.select.auto', { 'aria-label': 'With which account', onchange: (e) => { using = e.target.value; drawWith(); } }, can.map((x) => h('option', { value: x.wallet, selected: x.wallet === using }, `${x.name} · ${ada(x.lovelace)}`))));
        return;
      }
      fill(withLine, `with ${accountName(using)} `, can.length > 1 ? h('button.linkbtn', { type: 'button', onclick: () => drawWith(true) }, 'Change') : null);
    };
    drawWith();
    return h('div.ct-act', h(`button.btn${first ? '.primary' : ''}`, { type: 'button', dataset: { action: a.name }, onclick: (e) => doIt(c, { ...a, wallets: [using] }, e.currentTarget) }, a.label), withLine);
  };
  // What happens, or what has happened, in one sentence.
  const lead = !open
    ? (c.outcome ? h('p.ct-outcome.ct-lead-line', { dataset: { outcome: '' } }, c.outcome)
      : h('p.ct-lead-line', c.waiting ? 'It is ending. Nothing is left in it once this is in a block.' : 'It is over. Nothing is in it any more.'))
    : c.waiting ? h('p.ct-standing.ct-lead-line', 'Waiting for the network.')
      : h('p.ct-standing.ct-lead-line', { dataset: { standing: '' } }, say(c.standing),
        !app.signedIn ? [' ', h('a', { href: signInHref() }, 'Sign in'), ' to do something with it.']
          : able.length === 0 && accounts().length === 0 ? [' ', h('a', { href: '/wallets' }, 'Add a wallet'), ' to do something with it.'] : null);
  // Each step: what it was, who did it and what moved. (A step from before that was kept names only the part they played.)
  const step = (cls, attrs, label, said, when) => h('li', cls === 'now' ? { ...attrs, 'aria-current': 'step' } : { ...attrs, 'data-state': cls }, h('div', h('b', label), said ? h('span.ct-said', said) : null), when ? h('span.when', dateTime(when)) : null);
  const happened = h('ol.timeline', { 'aria-label': 'What happened' },
    c.history.map((line) => step('done', { dataset: { step: line.action } }, line.label, line.said ?? (line.by ? `The ${line.by}` : null), line.at)),
    c.waiting ? step('now', {}, 'Waiting for the network', 'It will be in a block in a few seconds')
      : open ? step('now', {}, 'Open', holds.length ? `Holds ${holds.map(([unit, quantity]) => amountText(unit, quantity, c.tokens)).join(', ')}` : null) : null,
    open ? step('todo', {}, 'Over') : c.waiting ? null : step('done', {}, 'Over', 'Nothing is left in it'));
  // Where it is, drawn: the kind's picture standing at this contract's stage, its steps ticked up to there.
  const main = box({ title: h('div.ct-title', h('h2', c.title), statusOf(c)), cls: 'lead' },
    stageFilm(c.kind, contractStage(c)),
    h('div.box-body',
      lead,
      // On its way: what is shown is the contract as the step leaves it, and it is said so.
      holds.length ? h('div.ct-in', h('span.muted', open ? (c.waiting ? 'Will be in it' : 'In it now') : 'Still in it'), h('span.chips.ct-tags', holds.map(([unit, quantity]) => chip(unit, quantity, c.tokens)))) : null,
      open && able.length && !c.waiting ? h('div.ct-acts', able.map((a, i) => act(a, i === 0))) : null),
    h('div.box-body', happened));
  main.querySelector('.box-head').classList.add('ct-head');
  const terms = box({ title: 'Terms' },
    // What a contract asks for "now" means nothing once it is over.
    h('dl.pairs.ct-facts', c.facts.filter((f) => open || !/ now$/.test(f.label)).map(fact)),
    h('div.day', 'Who'),
    // Once it is over, "nobody yet" would be wrong for a part somebody did take: only those the terms name are listed.
    h('dl.pairs.ct-people', c.parties.filter((p) => open || p.you || p.known).map((p) => h('div', h('dt', p.name), h('dd', p.you ? 'you' : p.known ? (p.who ?? 'somebody else') : 'nobody yet')))),
    detail(h('div.ct-tech',
      h('div.day', 'Details'),
      h('dl.pairs.ct-tech-rows',
        c.address ? h('div', h('dt', 'Contract address'), h('dd', h('span.mono', { title: c.address }, short(c.address, 14, 8)), copyButton(c.address))) : null,
        c.waiting?.txHash ? h('div', h('dt', 'Transaction'), h('dd', h('span.mono', { title: c.waiting.txHash }, short(c.waiting.txHash, 12, 8)), copyButton(c.waiting.txHash))) : null,
        h('div', h('dt', 'Id'), h('dd', h('span.mono', c.id)))))),
    h('div.box-foot.ct-about', h('div.ct-links', h('a', { href: `/contracts?c=${c.kind}` }, 'How this kind goes'), h('a', { href: `/contracts?c=${c.kind}&tab=who` }, 'Who can do what'))));
  fill(body,
    c.standIn ? notice('warn', c.note) : null,
    c.waiting ? h('div.note.accent', { role: 'status', dataset: { waiting: c.waiting.txHash } }, h('b', 'Waiting for the network. '), 'What you just did is sent and will be in a block in a few seconds. This page moves on by itself.') : null,
    h('div.split.ct-one', main, h('div.side', terms)));
}

/**
 * A contract whose last step is on its way: ask every two seconds, and draw
 * the page again when the network has it (or, much later, when it is given
 * up for lost). Stops when the page shows something else.
 */
function watch(c, mine) {
  const again = async () => {
    if (mine !== drawn) return;
    const now = await api(`/v1/contracts/one?id=${encodeURIComponent(c.id)}`).then((r) => r.contract).catch(() => undefined);
    if (mine !== drawn) return;
    if (now && !now.waiting) {
      // Said in place of "Sent. Waiting…", which may still be showing.
      const last = now.history.at(-1);
      if (last?.action === 'lost') toast(last.label, { bad: true });
      else toast('It is in a block.');
      await app.reload().catch(() => {});
      if (mine === drawn) draw();
      return;
    }
    setTimeout(again, 2000);
  };
  setTimeout(again, 2000);
}

/** Do one thing with a contract; ask for what it needs first (a bid's amount). */
async function doIt(c, action, button) {
  const send = async (input) => {
    const { txHash } = await settled(await api('/v1/contracts/act', { method: 'POST', body: { id: c.id, wallet: action.wallets[0], action: action.name, input } }), action.wallets[0]);
    toast(txHash ? 'Sent. Waiting for the network.' : 'Done');
    await app.reload().catch(() => {});
    draw();
  };
  if (action.fields.length === 0) { await busy(button, () => send({})); return; }
  const unit = c.facts.find((f) => f.amount)?.amount.unit ?? 'lovelace';
  const controls = action.fields.map((f) => ({ field: f, ...fieldOf(f, { holds: {}, tokens: c.tokens, unit }) }));
  const problem = h('p.neg', { role: 'alert' });
  const go = h('button.btn.primary', { type: 'submit' }, action.label);
  const hint = c.facts.find((f) => f.label === 'The smallest bid now');
  const form = h('form.ct-form.ct-fields', {
    onsubmit: (e) => {
      e.preventDefault();
      problem.textContent = '';
      busy(go, async () => {
        try {
          const input = {};
          for (const k of controls) input[k.field.name] = await k.read(form);
          await send(input);
          m.close();
        } catch (error) {
          problem.textContent = error?.message ?? String(error);
        }
      });
    },
  },
  hint ? h('p.muted.small', `${hint.label}: `, h('span.num', amountText(hint.amount.unit, hint.amount.quantity, c.tokens))) : null,
  controls.map((k) => k.el), problem,
  h('div.row.end', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), go));
  const m = modal({ title: action.label, body: [form] });
}

await draw();
