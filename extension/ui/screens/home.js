// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Home (what the account holds, ADA and tokens as equal rows; Receive and
// Send; what happened lately), Receive (a new address each time) and Activity
// (the account's history, and what sites asked).

import { ada } from '../../lib/explain.js';
import { box, copyButton, empty, field, h, notice, qr, row, saveFile, short, tag, toggle } from '../dom.js';
import { REQUEST_KIND, historyWords, holdingText } from '../logic.js';
import { accountOf, active, apply, draw, forget, go, need, pending, prefs, run, source, ui, when } from '../app.js';

/** unit -> { name, decimals } of what the account holds, for naming tokens in the history. */
function namesOf(assets) {
  return Object.fromEntries((assets ?? []).filter((a) => a.unit !== 'lovelace').map((a) => [a.unit, { name: a.name, decimals: a.decimals }]));
}

export function assetRow(a) {
  const name = [h(`span${a.suspicious ? '.sus' : ''}`, {}, a.name), a.suspicious ? h('span.sus-note', {}, ' not ADA: a token that uses its name') : null];
  const sub = a.unit !== 'lovelace' && (prefs.details || a.suspicious) ? h('small.muted', {}, `policy ${a.policyId.slice(0, 8)}…${a.policyId.slice(-6)}`) : null;
  return h('div.item.bal', { 'data-unit': a.unit }, h('span.grow.strong', {}, name), h('span.amt', {}, h('span.mono', {}, holdingText(a)), sub));
}

function balanceBox(w) {
  const assets = need('assets', 'assets');
  const paid = w.kind === 'hd' ? need('paid', 'paid', { walletId: w.id }) : null;
  const p = paid?.value;
  const acts = [
    h('button.btn.sm', { type: 'button', id: 'go-receive', onclick: () => go({ tab: 'receive' }) }, 'Receive'),
    w.kind === 'stake' ? null : h('button.btn.sm.primary', { type: 'button', id: 'go-send', onclick: () => go({ tab: 'send' }) }, 'Send'),
  ];
  return box({ title: 'Balance', id: 'balance', acts },
    pending(assets, { id: 'balance-failed' }) ?? assets.value.assets.map(assetRow),
    p?.known && (BigInt(p.lovelace ?? 0) > 0n || p.tokens)
      ? row('Paid to you on cardafin', [h('span.mono', {}, ada(p.lovelace)), p.tokens ? h('small.muted', {}, `and ${p.tokens} ${p.tokens === 1 ? 'token' : 'tokens'}`) : null], '', { id: 'paid' })
      : null);
}

function historyRow(r, names) {
  const x = historyWords(r, names);
  const who = x.withWhom ? (x.labelled ? x.withWhom : short(x.withWhom, 12, 6)) : null;
  return h('div.item.hist', { 'data-tx': r.hash, title: r.hash },
    h('div.grow', {},
      h('div', {}, x.title, who ? h(`span.small.muted${x.labelled ? '' : '.mono'}`, {}, `  ${who}`) : null),
      h('div.small.muted', {}, h('span.mono', {}, when(r.at)), x.fee ? ` · fee ${x.fee}` : '', prefs.details ? [' · ', h('span.mono', {}, short(r.hash, 8, 6))] : null)),
    h(`div.amt${x.tone === 'in' ? '.pos' : ''}`, {},
      x.amount ? h('span', {}, x.amount) : null,
      x.tokens.map((t) => h('small', {}, t.text))));
}

function recentBox() {
  const hist = need('recent', 'history', { limit: 3 });
  const assets = need('assets', 'assets');
  return box({ title: 'Lately', id: 'recent', acts: h('button.btn.sm', { type: 'button', id: 'all-activity', onclick: () => go({ tab: 'activity' }) }, 'All activity') },
    pending(hist) ?? (hist.value.rows.length === 0
      ? empty('Nothing yet. What you receive and send is listed here.')
      : hist.value.rows.map((r) => historyRow(r, namesOf(assets.value?.assets)))));
}

export function homeTab() {
  const s = ui.state;
  const w = active();
  const use = async (account, button) => {
    const state = await run('useAccount', { walletId: w.id, account }, { button });
    if (state) apply(state);
  };
  const addAccount = async (e) => {
    const state = await run('addAccount', { walletId: w.id }, { button: e.currentTarget });
    if (state) apply(state);
  };
  return [
    s.needsPassword ? notice('warn', { id: 'needs-password' }, h('div.row.spread', {}, h('span.grow', {}, 'A key here was stored without a password. It signs nothing until you set one.'), h('button.btn.sm', { type: 'button', id: 'set-password', onclick: () => go({ tab: 'settings', form: { kind: 'password' } }) }, 'Set a password'))) : null,
    w.unusable ? notice('warn', { id: 'unusable' }, w.unusable) : null,
    w.watch ? notice('accent', { id: 'watch-only' }, 'Watch-only: this wallet shows everything and signs nothing. Its keys are somewhere else.') : null,
    balanceBox(w),
    w.accounts.length > 1 ? box({ title: 'Accounts', id: 'accounts', acts: w.canAddAccount ? h('button.btn.sm', { type: 'button', id: 'add-account', onclick: addAccount }, 'Add account') : null },
      w.accounts.map((x) => {
        const current = x.index === w.activeAccount;
        return h('div.item.acct', { 'aria-current': current ? 'true' : undefined },
          h('span.muted.mono', {}, `/${x.index}`),
          h('span.addr.grow.clip', { title: x.stakeAddress }, short(x.stakeAddress, 17, 6)),
          current ? tag('In use', 'accent') : h('button.btn.sm', { type: 'button', disabled: Boolean(w.unusable), onclick: (e) => use(x.index, e.currentTarget) }, 'Use'));
      })) : null,
    recentBox(),
  ];
}

// ---- receive ---------------------------------------------------------------------------------

export function receiveTab() {
  const w = active();
  const a = accountOf(w);
  const p = (ui.p.receive ??= { private: false, n: 0 });
  // One address per visit; "New address" asks for the next. A private one is asked for only when the switch is on.
  const got = need(`receive:${p.private ? 'p' : 'o'}:${p.n}`, 'receiveAddress', { private: p.private });
  // The chain cannot be reached, so the wallet cannot tell which addresses were used: the account's first address still
  // takes money, and is shown as what it is.
  const offline = Boolean(got.error) && !p.private && a.paymentAddress;
  const out = got.value ?? (offline ? { address: a.paymentAddress, index: 0, private: false, path: a.path ? `${a.path}/0/0` : null, reused: true, gapLeft: 0, label: null, warnings: [`Could not reach ${source().host || 'the network'}, so this is the account’s first address, not a new one. Anyone you gave it to before sees this payment too.`] } : undefined);
  const another = () => { p.n += 1; ui.said = ''; draw(); };
  const setPrivate = (on) => { p.private = on; p.n += 1; draw(); };
  const label = async (event) => {
    event.preventDefault();
    const done = await run('labelAddress', { address: out.address, label: document.getElementById('receive-label').value }, { button: event.submitter });
    if (done) { forget('addresses'); ui.said = done.label ? 'Label saved.' : 'Label removed.'; draw(); }
  };
  const showKey = async (e) => {
    const key = await run('accountKey', { walletId: w.id, account: a.index }, { button: e.currentTarget });
    if (!key) return;
    keyBox.replaceChildren(
      h('div.item', {}, h('span.muted', {}, 'Account key'), h('span.addr.grow.clip.at-end', { title: key.acctXvk }, short(key.acctXvk, 18, 8)), copyButton(key.acctXvk, 'Copy', { id: 'copy-key' })),
      h('p.box-note', {}, `${key.path}. Whoever has it sees every address of the account. It cannot spend.`));
  };
  const keyBox = h('div.items', { id: 'account-key' }, h('div.item', {}, h('span.muted', {}, 'Account key'), h('button.btn.sm', { type: 'button', id: 'show-key', onclick: showKey }, 'Show')));
  const title = a.index === null ? w.name : `${w.name} /${a.index}`;
  return [
    box({ title, id: 'receive-full', acts: w.kind === 'hd' ? h('button.btn.sm', { type: 'button', id: 'new-address', disabled: !out, onclick: another }, offline ? 'Try again' : 'New address') : null },
      (out ? null : pending(got)) ?? [
        h('div.qr-wrap', {}, qr(out.address, { id: 'qr' })),
        h('div.box-body', {},
          h('p.addr.center', { id: 'address-full' }, out.address),
          h('div.row.end', {}, out.private ? tag('Private', 'accent', { id: 'is-private' }) : null, copyButton(out.address, 'Copy address', { id: 'copy-address' }))),
      ]),
    out?.warnings.length ? notice(out.reused ? 'warn' : 'accent', { id: offline ? 'receive-offline' : 'receive-warnings' }, out.warnings.map((text) => h('p', {}, text))) : null,
    !out || out.reused || out.private ? null : notice('accent', { id: 'receive-say' }, 'A new address each time: whoever you give it to sees what arrives at this one address.'),
    prefs.details && out && !offline && w.kind === 'hd' ? box({ title: 'Details', id: 'receive-details' },
      toggle('private', 'Private address', p.private, setPrivate, 'No stake part: nothing on the chain ties it to your account. It earns no rewards, and only this wallet lists it.'),
      row('Path', h('span.mono', { id: 'receive-path' }, out.path ?? 'none')),
      row('New addresses left before one must be paid', h('span.mono', {}, String(out.gapLeft))),
      h('form.box-body', { onsubmit: label }, h('div.field', {}, h('label', { for: 'receive-label' }, 'Label'),
        h('div.row', {}, h('input.input.grow', { id: 'receive-label', value: out.label ?? '', maxlength: 80, autocomplete: 'off', placeholder: 'Who it is for. Only you see it.' }), h('button.btn', { type: 'submit', id: 'receive-label-save' }, 'Save'))))) : null,
    prefs.details ? box({ title: 'Account' },
      h('div.item', {}, h('span.muted', {}, 'Stake address'), h('span.addr.grow.clip.at-end', { title: a.stakeAddress }, short(a.stakeAddress, 17, 6)), copyButton(a.stakeAddress)),
      w.kind === 'hd' ? keyBox : null) : null,
  ];
}

// ---- activity --------------------------------------------------------------------------------

export function activityTab() {
  const list = ui.state.activity;
  const p = (ui.p.activity ??= { rows: null, more: null, loading: false });
  const first = need('history', 'history', { limit: 20 });
  const assets = need('assets', 'assets');
  if (first.value && p.rows === null) { p.rows = first.value.rows; p.more = first.value.more; }
  const more = async (e) => {
    const out = await run('history', { limit: 20, before: p.more }, { button: e.currentTarget });
    if (out) { p.rows = [...p.rows, ...out.rows.filter((r) => !p.rows.some((x) => x.hash === r.hash))]; p.more = out.rows.length ? out.more : null; draw(); }
  };
  const csv = async (e) => {
    const out = await run('historyCsv', { limit: 100 }, { button: e.currentTarget });
    if (out) { saveFile(out.filename, out.csv, 'text/csv'); ui.said = `Saved ${out.rows} rows as ${out.filename}.`; draw(); }
  };
  const clear = async (e) => {
    const state = await run('clearActivity', {}, { button: e.currentTarget });
    if (state) apply(state);
  };
  const rows = p.rows ?? [];
  return [
    box({ title: 'History', id: 'history', acts: rows.length ? h('button.btn.sm', { type: 'button', id: 'save-csv', title: 'A file on this computer. Nothing is sent anywhere.', onclick: csv }, 'Save as CSV') : null },
      pending(first, { id: 'history-failed' }) ?? (rows.length === 0
        ? empty('Nothing yet. What you receive and send is listed here.')
        : [rows.map((r) => historyRow(r, namesOf(assets.value?.assets))),
          p.more ? h('div.item', {}, h('span.small.muted', {}, 'Older ones'), h('button.btn.sm', { type: 'button', id: 'history-more', onclick: more }, 'Show more')) : null])),
    box({ title: 'Requests from sites', id: 'activity', acts: list.length ? h('button.btn.sm', { type: 'button', id: 'clear-activity', onclick: clear }, 'Clear') : null },
      list.length === 0
        ? empty('Nothing yet. What sites ask, and what you answered, is listed here.')
        : list.map((x) => h('div.item.log', {},
          tag(x.outcome === 'approved' ? 'Yes' : 'No', x.outcome === 'approved' ? 'good' : ''),
          h('div.grow', {}, h('div', {}, REQUEST_KIND[x.kind] ?? x.kind), h('div.small.muted.clip', { title: x.detail ?? '' }, h('span.mono', { title: x.origin }, x.shown ?? x.origin), x.detail ? ` · ${x.detail}` : '')),
          h('span.small.muted.mono', {}, when(x.at))))),
    notice('accent', {}, 'History is read from the chain. Requests are kept in this browser only: the last 20, with no message text and no transaction.'),
  ];
}

