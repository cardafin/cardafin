// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// "Stop payments to this wallet": the one way a wallet leaves a profile.
//
// If a wallet is lost, all cardafin can do is stop sending payments to it,
// and this window says so. Before anything happens it shows what the server
// says will happen (GET /v1/accounts/wallet/stop-payments): where payments to
// your name go instead and whether that is private, what stays tied to the
// wallet, and that what is in it is not lost and not cardafin's to recover.
// With one wallet, which must stay, it offers to pause payments instead.

import { api, messageOf } from './api.mjs';
import { h, fill, modal, toast } from './kit.mjs';
import { helpLink } from './help-sheet.mjs';

/** Open the window for the wallet with this id. `onDone({ stopped, paused })` after something changed. */
export async function stopPaymentsWindow({ id, name, onDone = () => {} }) {
  const body = h('div.stack', { id: 'stop-payments' }, h('p.muted', 'Working out what this will do…'));
  const error = h('p.err', { role: 'alert' });
  const foot = h('div.row');
  const m = modal({ title: `Stop payments to ${name}?`, body: [body, error], foot });
  let preview;
  try {
    preview = await api(`/v1/accounts/wallet/stop-payments?id=${encodeURIComponent(id)}`);
  } catch (err) {
    fill(body, h('p.note.bad', messageOf(err)));
    fill(foot, h('button.btn', { type: 'button', onclick: () => m.close() }, 'Close'));
    return;
  }
  const list = (items, title) => (items.length ? [h('h3.small', title), h('ul.plain', items)] : null);
  fill(body,
    h('ul.plain.stop-says', preview.says.map((line) => h('li', line))),
    list(preview.requests.map((r) => h('li', h('b', r.label), ' · waiting')), 'Addresses you gave out from it'),
    list(preview.contracts.map((c) => h('li', h('a', { href: `/contracts?id=${encodeURIComponent(c.id)}` }, c.title), c.line ? ` · ${c.line}` : '')), 'Open contracts it is part of'),
    h('p.muted.small', 'cardafin never has your recovery phrase, and your email cannot bring a wallet back.', helpLink('pause-payments', { about: 'Stopping and pausing payments' })));
  const pause = h('button.btn', { type: 'button', id: 'pause-payments' }, preview.pause.paused ? 'Take payments again' : preview.pause.says);
  pause.addEventListener('click', async () => {
    pause.disabled = true;
    try {
      const done = await api('/v1/accounts/receiving/pause', { method: 'POST', body: { paused: !preview.pause.paused } });
      toast(done.says);
      m.close();
      await onDone({ stopped: false, paused: done.paused });
    } catch (err) {
      pause.disabled = false;
      error.textContent = messageOf(err);
    }
  });
  const stop = h('button.btn.danger', { type: 'button', id: 'stop-confirm' }, 'Stop payments to this wallet');
  stop.addEventListener('click', async () => {
    stop.disabled = true;
    try {
      await api('/v1/accounts/wallet/stop-payments', { method: 'POST', body: { id, confirm: true } });
      toast(`Payments to ${name} are stopped. You can add it again at any time.`);
      m.close();
      await onDone({ stopped: true, paused: preview.pause.paused });
    } catch (err) {
      stop.disabled = false;
      error.textContent = messageOf(err);
    }
  });
  fill(foot, h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), preview.canStop ? stop : pause);
}
