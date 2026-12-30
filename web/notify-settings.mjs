// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The "Payment emails" block: how you hear about a payment. Self-contained:
//
//   import { notifySettings } from '/notify-settings.mjs';
//   cards.append(notifySettings(app));        // app is what shell() returns
//
// It returns one element (a card, in the Profile page's own card style), asks
// the server for the settings by itself, and saves every change as it is made.
// Its few styles are in /notify-settings.css, which it links once.

import { api, messageOf } from './api.mjs';
import { h, fill, adaNumber, lovelaceOf, seg, toast } from './kit.mjs';

const STYLE = '/notify-settings.css';

function linkStyle() {
  if (typeof document === 'undefined' || document.querySelector(`link[href="${STYLE}"]`)) return;
  document.head.append(h('link', { rel: 'stylesheet', href: STYLE }));
}

/** What a person typed in "Only above" → lovelace as a string; '' and 0 mean no minimum; undefined is not a number. */
export function minimumOf(text) {
  const t = String(text ?? '').trim();
  if (t === '' || /^0+(\.0{1,6})?$/.test(t)) return '0';
  return lovelaceOf(t);
}

/** Lovelace → what the field shows: "" for none, "5", "2.50". */
export function minimumText(lovelace) {
  const n = BigInt(lovelace ?? 0);
  if (n === 0n) return '';
  return adaNumber(n, { full: true }).replace(/,/g, '').replace(/\.0+$/, '').replace(/(\.\d*[1-9])0+$/, '$1');
}

/** The wallets a "only these" choice starts from: the saved ones that still exist, or all of them. */
export function chosenWallets(saved, wallets) {
  const ids = wallets.map((w) => w.id);
  if (saved === 'all') return ids;
  const kept = saved.filter((id) => ids.includes(id));
  return kept;
}

/**
 * The settings card. `app.wallets` (the /v1/accounts/wallets answer the
 * shell already has) gives the wallets to choose from.
 */
export function notifySettings(app) {
  linkStyle();
  const wallets = (app?.wallets?.wallets ?? []).map((w) => ({ id: w.id, name: w.name }));
  const body = h('div.card-body.ns-body', h('p.muted', 'Loading…'));
  const head = h('div.card-head', h('div', h('h2', 'Payment emails'), h('span.muted', 'When money arrives in a wallet.')));
  const card = h('section.card.ns', { id: 'notifications' }, head, body);
  let settings;
  let saving = Promise.resolve();

  /** Save a change, one after another, and keep what the server kept. */
  const save = (change) => {
    saving = saving
      .then(() => api('/v1/notifications/settings', { method: 'POST', body: change }))
      .then((answer) => {
        settings = answer.settings;
        status.textContent = 'Saved';
        status.hidden = false;
      })
      .catch((error) => {
        toast(messageOf(error), { bad: true });
        return load();
      });
    return saving;
  };
  const status = h('span.ns-status.muted', { role: 'status', hidden: true });

  function draw(answer) {
    settings = answer.settings;
    const onOff = seg([{ value: 'on', label: 'On' }, { value: 'off', label: 'Off' }], settings.email ? 'on' : 'off', (v) => { void save({ email: v === 'on' }).then(() => rest.classList.toggle('ns-off', !settings.email)); }, { cls: 'seg.boxed', label: 'Payment emails' });
    head.querySelector('.seg')?.remove();
    head.append(onOff);

    const to = answer.emailTo
      ? h('p', 'cardafin watches every address of your wallets. When a payment arrives it emails ', h('b', answer.emailTo), '.')
      : h('p', 'cardafin watches every address of your wallets and emails you when a payment arrives.');
    const cannot = !answer.watching
      ? h('div.note.warn', 'This server is not reading the network right now, so no emails go out.')
      : !answer.canEmail
        ? h('div.note.warn', 'This server cannot send email right now.')
        : null;

    // Only above: ADA-only payments under it are not mentioned.
    const amount = h('input.input.num.ns-amount', { id: 'ns-min', inputMode: 'decimal', autocomplete: 'off', placeholder: '0', value: minimumText(settings.minLovelace), 'aria-describedby': 'ns-min-hint' });
    const amountError = h('span.err', { hidden: true }, 'Type an amount of ADA, like 5 or 2.50.');
    amount.addEventListener('change', () => {
      const lovelace = minimumOf(amount.value);
      amountError.hidden = lovelace !== undefined;
      if (lovelace !== undefined && lovelace !== settings.minLovelace) void save({ minLovelace: lovelace });
    });
    const minimum = h('div.field',
      h('label', { for: 'ns-min' }, 'Only above'),
      h('div.ns-ada', h('span.num', '₳'), amount),
      amountError,
      h('span.hint', { id: 'ns-min-hint' }, 'Smaller ADA payments are not mentioned. A payment with a token always is.'));

    // Which wallets.
    const some = settings.wallets !== 'all';
    const boxes = h('div.ns-wallets', { hidden: !some });
    const picked = new Set(chosenWallets(settings.wallets, wallets));
    for (const w of wallets) {
      const box = h('input', { type: 'checkbox', checked: picked.has(w.id) });
      box.addEventListener('change', () => {
        if (box.checked) picked.add(w.id);
        else picked.delete(w.id);
        void save({ wallets: [...picked] });
      });
      boxes.append(h('label.check', box, w.name));
    }
    const which = seg([{ value: 'all', label: 'All wallets' }, { value: 'some', label: 'Only these' }], some ? 'some' : 'all', (v) => {
      boxes.hidden = v !== 'some';
      void save({ wallets: v === 'some' ? [...picked] : 'all' });
    }, { cls: 'seg.boxed', label: 'Which wallets' });
    const whichField = wallets.length > 1 || some
      ? h('div.field', h('span.label', 'Wallets'), h('div', which), boxes, wallets.length === 0 ? h('span.hint', 'You have no wallets on your profile yet.') : null)
      : null;

    const rest = h(`div.ns-rest${settings.email ? '' : '.ns-off'}`, minimum, whichField);
    fill(body, to, cannot, rest, status);
  }

  async function load() {
    try {
      draw(await api('/v1/notifications/settings'));
    } catch (error) {
      fill(body, h('div.note.bad', messageOf(error)), h('div.row', h('button.btn.sm', { type: 'button', onclick: () => { fill(body, h('p.muted', 'Loading…')); void load(); } }, 'Try again')));
    }
  }
  void load();
  return card;
}
