// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Send: one person or several, ADA and tokens together, or everything. Each
// address is checked as it is typed (paid before, in the address book, a
// look-alike). "Review" builds the payment and shows it; nothing is signed
// until the yes on that screen (screens/confirm.js).

import { box, call, h, notice, tag, toggle } from '../dom.js';
import { MAINNET_OFF, assetChoices, sendRequest } from '../logic.js';
import { active, draw, go, need, pending, prefs, run, ui } from '../app.js';
import { review } from './confirm.js';

const blank = () => ({ address: '', amounts: [{ unit: 'lovelace', typed: '' }] });
/** The payment being typed. It is kept while the popup is open, so a look at Coins or the address book does not lose it. */
export const sendForm = () => (ui.p.send ??= { rows: [blank()], sendAll: false, coins: null });

function recipientHint(node, out) {
  node.replaceChildren();
  if (!out) { node.className = 'hint'; return; }
  if (!out.valid) { node.className = 'err'; node.textContent = out.reason ?? 'That is not an address.'; return; }
  node.className = 'hint';
  const marks = [];
  if (out.own) marks.push(tag('Your own address', 'accent'));
  if (out.book) marks.push(tag(out.book.name, out.book.verified ? 'good' : ''));
  node.append(...marks.filter(Boolean), ...out.warnings.map((text) => h('span.warn-line', {}, text)));
  if (marks.length === 0 && out.warnings.length === 0) node.textContent = 'A new address for this wallet.';
}

function recipientBox(form, r, i, assets, contacts) {
  const many = form.rows.length > 1;
  const hint = h('span.hint', { id: `to-${i}-hint` });
  let timer;
  const check = (address) => {
    clearTimeout(timer);
    if (!address.trim()) { recipientHint(hint, null); return; }
    timer = setTimeout(async () => {
      try {
        const out = await call('checkRecipient', { address: address.trim() });
        if (r.address.trim() === address.trim()) recipientHint(hint, out);
      } catch {
        // The check is a help; the payment is checked again when it is built.
      }
    }, 250);
  };
  queueMicrotask(() => check(r.address));
  const tokens = assets.filter((a) => a.unit !== 'lovelace');
  const free = () => assets.find((a) => !r.amounts.some((x) => x.unit === a.unit));
  return box({ title: many ? `Person ${i + 1}` : 'To', id: `recipient-${i}`, acts: many ? h('button.btn.sm', { type: 'button', id: `remove-${i}`, onclick: () => { form.rows.splice(i, 1); draw(); } }, 'Remove') : null },
    h('div.box-body', {},
      h('div.field', {}, h('label', { for: `to-${i}` }, 'Address'),
        h('input.input.num', { id: `to-${i}`, 'data-model': '1', value: r.address, autocomplete: 'off', spellcheck: 'false', autofocus: i === form.rows.length - 1 && !r.address, placeholder: 'addr…', oninput: (e) => { r.address = e.currentTarget.value; check(r.address); } }),
        hint),
      contacts.length ? h('div.field', {}, h('label', { for: `book-${i}` }, 'Or from your address book'),
        h('select.select', { id: `book-${i}`, onchange: (e) => { const c = contacts.find((x) => x.id === e.currentTarget.value); if (c) { r.address = c.address; draw(); } } },
          h('option', { value: '' }, 'Choose a name'),
          contacts.map((c) => h('option', { value: c.id, selected: c.address === r.address.trim() }, c.name)))) : null),
    form.sendAll ? null : h('div.box-body', {},
      r.amounts.map((a, k) => {
        const info = assets.find((x) => x.unit === a.unit);
        return h('div.field', {}, h('label', { for: `amount-${i}-${k}` }, k === 0 ? 'Amount' : 'And'),
          h('div.row', {},
            h('input.input.num.grow', { id: `amount-${i}-${k}`, 'data-model': '1', value: a.typed, inputmode: 'decimal', autocomplete: 'off', placeholder: '0', oninput: (e) => { a.typed = e.currentTarget.value; } }),
            h('select.select.auto.asset', { id: `asset-${i}-${k}`, 'aria-label': 'Of what', onchange: (e) => { a.unit = e.currentTarget.value; draw(); } },
              assetChoices(assets).map((x) => h('option', { value: x.unit, selected: x.unit === a.unit }, x.label))),
            r.amounts.length > 1 ? h('button.btn', { type: 'button', 'aria-label': `Remove amount ${k + 1}${many ? ` of person ${i + 1}` : ''}`, onclick: () => { r.amounts.splice(k, 1); draw(); } }, 'Remove') : null),
          info ? h('span.hint', {}, 'You have ', h('span.mono', {}, info.text), info.suspicious ? h('span.sus-note', {}, ' — not ADA: a token that uses its name') : null) : null);
      }),
      tokens.length && free() ? h('div', {}, h('button.linkbtn', { type: 'button', id: `add-asset-${i}`, onclick: () => { r.amounts.push({ unit: (free().unit === 'lovelace' ? tokens.find((t) => !r.amounts.some((x) => x.unit === t.unit)) ?? free() : free()).unit, typed: '' }); draw(); } }, 'Add a token to this payment')) : null));
}

export function sendTab() {
  const s = ui.state;
  const w = active();
  if (!s.testNetwork && !s.mainnetSending) return [notice('bad', { id: 'send-off' }, MAINNET_OFF)];
  if (w.kind === 'stake') return [notice('accent', { id: 'send-off' }, 'This wallet only watches a stake address. It cannot build a payment.')];
  const form = sendForm();
  const got = need('assets', 'assets');
  const book = need('contacts', 'contacts');
  const assets = got.value?.assets ?? [{ unit: 'lovelace', name: 'ADA', decimals: 6, text: '' }];
  const contacts = book.value?.contacts ?? [];
  const submit = async (event) => {
    event.preventDefault();
    const req = sendRequest(form.rows, assets, { sendAll: form.sendAll });
    if (req.error) { ui.error = req.error.charAt(0).toUpperCase() + req.error.slice(1); draw(); return; }
    const draft = await run('quoteSend', { recipients: req.recipients, sendAll: form.sendAll, ...(form.coins?.length ? { coins: form.coins } : {}) }, { button: event.submitter });
    if (draft) review(draft, { back: { tab: 'send' }, done: { tab: 'home', p: {} } });
  };
  return [
    w.watch ? notice('accent', { id: 'watch-say' }, 'Watch-only: the payment is built here and signed on the computer that holds the keys.') : null,
    pending(got, { id: 'send-failed' }),
    h('form.stack', { id: 'send-form', onsubmit: submit },
      form.rows.map((r, i) => recipientBox(form, r, i, assets, contacts)),
      box({ id: 'send-options' },
        form.rows.length === 1 ? toggle('send-all', 'Send everything', form.sendAll, (on) => { form.sendAll = on; draw(); }, form.coins?.length ? 'Every coin you chose, less the fee.' : 'All the ADA and tokens of this account, less the fee.') : null,
        form.sendAll ? null : h('div.item', {}, h('span.muted', {}, 'Pay several people at once'), h('button.btn.sm', { type: 'button', id: 'add-recipient', onclick: () => { form.rows.push(blank()); ui.focus = true; draw(); } }, 'Add a person')),
        prefs.details ? h('div.item', { id: 'coin-choice' },
          h('span.grow.stack.tight', {}, h('span.muted', {}, 'Coins that pay'), h('span.small.muted', {}, form.coins?.length ? 'Only the coins you chose are spent.' : 'The wallet chooses, from addresses already tied together when it can.')),
          form.coins?.length ? tag(`${form.coins.length} chosen`, 'accent', { id: 'coins-chosen' }) : null,
          form.coins?.length ? h('button.btn.sm', { type: 'button', id: 'coins-clear', onclick: () => { form.coins = null; draw(); } }, 'Let the wallet choose') : null,
          h('button.btn.sm', { type: 'button', id: 'coins-choose', onclick: () => go({ tab: 'coins' }) }, 'Choose')) : null),
      h('div.row.end', {},
        h('button.btn', { type: 'button', id: 'send-clear', onclick: () => { delete ui.p.send; go({}); } }, 'Clear'),
        h('button.btn.primary', { type: 'submit', id: 'review', disabled: !got.value }, 'Review'))),
  ];
}

