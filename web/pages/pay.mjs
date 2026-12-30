// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /pay — asking to be paid.
//
//   /pay                            ask: whom (a @name, an email, or anyone with the link), how much, what for
//   /pay?r=req_…                    one request, for anyone holding its link, signed in or not
//   /pay?to=carol&amount=4.5        the older kind of link (only a link: nothing is kept): still opens
//   /pay?to=carol&amount=4.5&note=Tickets
//
// A request is kept by cardafin (/v1/accounts/requests): whoever is asked sees
// it in Activity, and you see whether it was paid. Nothing is paid on this
// page, and nothing is held. "Pay" goes to Send with who, how much and the note
// filled in; there you check it and your wallet signs.

import { shell, footer } from '../shell.mjs';
import { api } from '../api.mjs';
import { h, fill, ada, copyButton, lovelaceOf, toast } from '../kit.mjs';
import { plainError, qrBox, usernameFrom } from './pay-parts.mjs';

const app = await shell('pay', { open: true, slim: 'signed-out' });
const root = h('section.box.pp', { id: 'pay' });
app.main.append(root, footer(app));

const params = new URLSearchParams(location.search);
const askedBy = usernameFrom('', `?u=${encodeURIComponent(params.get('to') ?? '')}`);
const askedLovelace = lovelaceOf(params.get('amount') ?? '');
const askedNote = (params.get('note') ?? '').trim().slice(0, 280);
const mine = app.profile?.username ?? null;

/** Someone asks to be paid. */
async function drawAsked() {
  let person;
  try {
    person = await api(`/v1/profiles/public?username=${encodeURIComponent(askedBy)}`);
  } catch (error) {
    fill(root, h('div.empty', h('h1', error?.status === 404 ? `No one is @${askedBy}` : 'Could not open this link'), h('p', error?.status === 404 ? 'Check the link with who sent it to you.' : plainError(error))));
    return;
  }
  const handle = `@${person.username}`;
  const name = person.displayName ?? handle;
  document.title = `Pay ${name} · cardafin`;
  const amount = askedLovelace ? ada(askedLovelace, { full: BigInt(askedLovelace) % 10_000n !== 0n }) : null;
  const send = `/send?to=${encodeURIComponent(handle)}${askedLovelace ? `&amount=${encodeURIComponent(params.get('amount').trim())}` : ''}${askedNote ? `&note=${encodeURIComponent(askedNote)}` : ''}`;
  let action;
  if (mine === person.username) {
    action = h('div.box-body', h('div.pp-line', h('p', h('b', 'This is your own link. '), 'Send it to who should pay you.'), copyButton(location.href, 'Copy link', 'btn.primary')));
  } else if (!app.signedIn) {
    action = [h('div.box-body', h('p.muted.small', 'You pay from your own wallet. You check it first, and your wallet signs before anything leaves.')),
      h('div.box-foot', h('a.btn.primary', { href: `/signin?next=${encodeURIComponent(send)}`, id: 'pay-go' }, 'Sign in to pay'))];
  } else {
    action = [h('div.box-body', h('p.muted.small', 'On the next page you check it, and your wallet signs before anything leaves. You can change the amount there.')),
      h('div.box-foot', h('a.btn.primary', { href: send, id: 'pay-go' }, amount ? `Pay ${amount}` : `Pay ${handle}`))];
  }
  fill(root,
    h('div.box-head.pp-head', h('span.avatar.lg', name.charAt(0).toUpperCase()),
      h('div.pp-who', h('h1', name), h('span.muted.small', person.displayName ? handle : 'On cardafin'))),
    h('div.pay-row.pp-asks', h('span', amount ? 'Asks you for' : 'Asks to be paid'), amount ? h('span', { id: 'asked-amount' }, amount) : h('span.pp-any', 'any amount')),
    askedNote ? h('div.pairs', h('div', h('span', 'For'), h('span', askedNote))) : null,
    action);
}

/** What a request asks for, in words: "₳20.00", "250 STALL". */
function askedText(r) {
  const info = new Map((r.assets ?? []).map((a) => [a.unit, a]));
  return Object.entries(r.amounts).map(([unit, q]) => {
    if (unit === 'lovelace') return ada(q, { full: BigInt(q) % 10_000n !== 0n });
    const a = info.get(unit);
    const n = a?.decimals ? Number(q) / 10 ** a.decimals : Number(q);
    return `${n.toLocaleString('en-US', { maximumFractionDigits: a?.decimals ?? 0 })} ${a?.ticker ?? a?.name ?? 'of a token'}`;
  }).join(' + ');
}
const STATE = { open: 'Waiting', paid: 'Paid', declined: 'Declined', cancelled: 'Cancelled', expired: 'Ran out' };

/** One request, by its link. Anyone may read it; only who it is for may answer it. */
async function drawRequest(id) {
  let r;
  try {
    ({ request: r } = await api(`/v1/accounts/requests/one?id=${encodeURIComponent(id)}`));
  } catch (error) {
    fill(root, h('div.empty', h('h1', 'No such request'), h('p', error?.details?.reason === 'not-found' ? 'Check the link with who sent it to you, or ask for a new one.' : plainError(error))));
    return;
  }
  const amount = askedText(r);
  document.title = `${r.from} asks for ${amount} · cardafin`;
  // Send, filled in. Who is paid and how much come from the request itself, whatever the page shows.
  const units = Object.keys(r.amounts);
  const one = units.length === 1 ? units[0] : null;
  const decimals = one && one !== 'lovelace' ? (r.assets.find((a) => a.unit === one)?.decimals ?? 0) : 6;
  const send = `/send?request=${encodeURIComponent(r.id)}&to=${encodeURIComponent(r.from)}${one ? `&unit=${encodeURIComponent(one)}&amount=${Number(r.amounts[one]) / 10 ** decimals}` : ''}${r.note ? `&note=${encodeURIComponent(r.note)}` : ''}`;
  const again = () => drawRequest(id);
  const act = (path, done) => async (e) => {
    e.target.disabled = true;
    try {
      await api(path, { method: 'POST', body: { id: r.id } });
      toast(done);
      await again();
    } catch (error) {
      e.target.disabled = false;
      toast(error?.message ?? plainError(error));
    }
  };
  let action;
  if (r.status !== 'open') {
    action = h('div.box-body', h('p', { id: 'request-state' }, h('b', `${STATE[r.status]}. `), r.status === 'paid' ? 'Nothing more needs to be paid.' : 'Nothing needs to be paid.'),
      r.txHash ? h('p', h('a', { href: `/history?tx=${r.txHash}` }, 'See the payment')) : null);
  } else if (r.yours) {
    action = [h('div.box-body', h('p', { id: 'request-state' }, h('b', 'Waiting. '), 'Send this link to who should pay you. You are told when it is paid.'), h('div.addr.rv-addr', { id: 'ask-link' }, location.href)),
      h('div.box-foot', copyButton(location.href, 'Copy link', 'btn.primary'), h('button.btn', { type: 'button', id: 'request-cancel', onclick: act('/v1/accounts/requests/cancel', 'Cancelled.') }, 'Cancel request'))];
  } else if (!app.signedIn) {
    action = [h('div.box-body', h('p.muted.small', 'You pay from your own wallet. You check it first, and your wallet signs before anything leaves.')),
      h('div.box-foot', h('a.btn.primary', { href: `/signin?next=${encodeURIComponent(location.pathname + location.search)}`, id: 'pay-go' }, 'Sign in to pay'))];
  } else if (!r.forYou) {
    action = h('div.box-body', h('p', { id: 'request-state' }, 'This request is for somebody else.'));
  } else {
    action = [h('div.box-body', h('p.muted.small', 'Nothing is taken from you. On the next page you check it, and your wallet signs before anything leaves.')),
      h('div.box-foot', h('a.btn.primary', { href: send, id: 'pay-go' }, `Pay ${amount}`), h('button.btn', { type: 'button', id: 'request-decline', onclick: act('/v1/accounts/requests/decline', 'Declined. They are told.') }, 'Decline'))];
  }
  fill(root,
    h('div.box-head.pp-head', h('span.avatar.lg', (r.fromName ?? r.from.replace(/^@/, '')).charAt(0).toUpperCase()),
      h('div.pp-who', h('h1', r.fromName ?? r.from), h('span.muted.small', r.fromName ? r.from : 'On cardafin'))),
    h('div.pay-row.pp-asks', h('span', r.yours ? 'You ask for' : r.forYou ? 'Asks you for' : 'Asks for'), h('span', { id: 'asked-amount' }, amount)),
    r.note ? h('div.pairs', h('div', h('span', 'For'), h('span', { id: 'asked-note' }, r.note))) : null,
    action);
}

/** Ask to be paid: a request cardafin keeps, with a link to it. */
async function drawAsk() {
  if (!app.signedIn) {
    fill(root, h('div.box-head', h('h1', 'Request a payment')), h('div.box-body', h('p.muted', 'Ask one person, or make a link anyone can pay. They pay from their own wallet.')), h('div.box-foot', h('a.btn.primary', { href: '/signin?next=%2Fpay' }, 'Sign in to ask')));
    return;
  }
  if (!mine) {
    fill(root, h('div.box-head', h('h1', 'Request a payment')), h('div.box-body', h('p', 'Choose a username first. It is how they see who is asking.')), h('div.box-foot', h('a.btn.primary', { href: '/profile' }, 'Go to Profile')));
    return;
  }
  const held = [...(app.wallets?.portfolio?.tokens ?? []), ...(app.wallets?.portfolio?.nfts ?? [])];
  const who = h('input.input', { id: 'ask-who', placeholder: '@name or email. Empty: anyone with the link', autocomplete: 'off', value: params.get('from') ?? '' });
  const amount = h('input', { id: 'ask-amount', placeholder: '0.00', inputMode: 'decimal', autocomplete: 'off', 'aria-label': 'Amount' });
  const unit = h('select.input', { id: 'ask-unit', 'aria-label': 'ADA or a token' }, h('option', { value: 'lovelace' }, 'ADA'), held.map((t) => h('option', { value: t.unit }, t.ticker ?? t.name)));
  const note = h('input.input', { id: 'ask-note', maxLength: 280, autocomplete: 'off' });
  const error = h('p.err', { id: 'ask-error', role: 'alert' });
  const out = h('div.stack', { id: 'ask-out' });
  const list = h('div.stack', { id: 'ask-list' });
  const go = h('button.btn.primary', { type: 'button', id: 'ask-go' }, 'Ask');

  async function drawList() {
    const { asked } = await api('/v1/accounts/requests').catch(() => ({ asked: [] }));
    fill(list, asked.length ? h('h2.small', 'You asked') : null, asked.slice(0, 20).map((r) =>
      h('a.item', { href: `/pay?r=${encodeURIComponent(r.id)}`, dataset: { request: r.status } },
        h('span.what', h('b', `${askedText(r)} · ${r.to}`), h('span.muted.small', r.note ?? '')),
        h(`span.tag${r.status === 'paid' ? '.good' : r.status === 'open' ? '.warn' : ''}`, STATE[r.status]))));
  }
  go.addEventListener('click', async () => {
    error.textContent = '';
    const to = who.value.trim();
    const decimals = unit.value === 'lovelace' ? 6 : (held.find((t) => t.unit === unit.value)?.decimals ?? 0);
    const typed = amount.value.trim().replace(/,/g, '');
    if (!/^[0-9]+(\.[0-9]+)?$/.test(typed) || Number(typed) <= 0 || (typed.split('.')[1] ?? '').length > decimals) {
      error.textContent = decimals ? `Write the amount like 4.50 (at most ${decimals} decimals).` : 'Write a whole number.';
      return;
    }
    const [whole, frac = ''] = typed.split('.');
    const quantity = (BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0')).toString();
    go.disabled = true;
    try {
      const { request } = await api('/v1/accounts/requests', { method: 'POST', body: {
        ...(to ? { to: to.includes('@') && !to.startsWith('@') ? { email: to } : { username: to } } : {}),
        amounts: { [unit.value]: quantity },
        ...(note.value.trim() ? { note: note.value.trim() } : {}),
      } });
      const full = `${location.origin}/pay?r=${encodeURIComponent(request.id)}`;
      fill(out, h('p.note.good', { id: 'ask-done' }, h('b', 'Asked. '), request.toKind === 'username' ? `${request.to} sees it in Activity. ` : request.toKind === 'email' ? 'They see it when they sign in with that email. ' : '', 'Anyone with this link can open it. Nothing is held: you are paid when they pay.'),
        await qrBox(full, 'QR code of the link'), h('div.addr.rv-addr', { id: 'ask-link' }, full), h('div.row', copyButton(full, 'Copy link', 'btn.primary'), h('a.btn', { href: full }, 'See what they see')));
      amount.value = '';
      note.value = '';
      await drawList();
    } catch (err) {
      error.textContent = err?.message ? `${err.message.charAt(0).toUpperCase()}${err.message.slice(1)}${/[.!?]$/.test(err.message) ? '' : '.'}` : plainError(err);
    } finally {
      go.disabled = false;
    }
  });
  fill(root,
    h('div.box-head', h('h1', 'Request a payment')),
    h('div.box-body',
      h('p.muted.small', 'Ask one person, or make a link anyone can pay. They pay from their own wallet. You see here when it is paid.'),
      h('div.field', h('label', { for: 'ask-who' }, 'Who ', h('span.opt', '(optional)')), who),
      h('div.field', h('label', { for: 'ask-amount' }, 'Amount'), h('div.pp-sum', amount, unit)),
      h('div.field', h('label', { for: 'ask-note' }, 'What for ', h('span.opt', '(they see it)')), note),
      error,
      h('div.row', go),
      out,
      h('p.muted.small', 'Paid into the account chosen on ', h('a', { href: '/receive' }, 'Receive'), '.')),
    h('div.box-body', list));
  await drawList();
}

try {
  if (/^req_[A-Za-z0-9_-]{10,40}$/.test(params.get('r') ?? '')) await drawRequest(params.get('r'));
  else if (params.has('r')) fill(root, h('div.empty', h('h1', 'No such request'), h('p', 'Check the link with who sent it to you, or ask for a new one.')));
  else if (askedBy) await drawAsked();
  else await drawAsk();
} catch (error) {
  fill(root, h('div.box-body', h('p.note.bad', plainError(error))));
}
