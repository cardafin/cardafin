// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /invitations/stop?token=… — the link at the bottom of every invitation
// email. Opening the page changes nothing (mail scanners open links): only
// pressing the button sends the token. The answer reads the same for any
// token, as the server answers the same for any.

import { api } from '../api.mjs';
import { shell, footer } from '../shell.mjs';
import { h, fill } from '../kit.mjs';

const app = await shell('invitations-stop', { open: true, slim: true });
document.title = 'Stop invitations · cardafin';
const token = new URLSearchParams(location.search).get('token') ?? '';

const root = h('section.box.pp', { id: 'stop-invitations' });
app.main.append(root, footer(app));

function done() {
  fill(root,
    h('div.box-head', h('h1', 'Invitations stopped')),
    h('div.box-body', h('p', { id: 'stop-done', role: 'status' }, 'Done. No more invitations will be sent to this address.')),
    h('div.box-foot', h('a.btn', { href: '/' }, 'To cardafin')));
}

function ask() {
  const error = h('p.err', { role: 'alert' });
  const stop = h('button.btn.primary', { type: 'button', id: 'stop' }, 'Stop invitations');
  stop.addEventListener('click', async () => {
    error.textContent = '';
    stop.disabled = true;
    try {
      await api('/v1/accounts/book/invitations/stop', { method: 'POST', body: { token } });
      done();
    } catch (problem) {
      // The same words for any token; only "slow down" and "cannot reach" are told apart.
      if (problem?.status === 429) error.textContent = 'Too many tries. Wait a minute.';
      else if (problem instanceof TypeError) error.textContent = 'Could not reach cardafin. Check your connection and try again.';
      else { done(); return; }
      stop.disabled = false;
    }
  });
  fill(root,
    h('div.box-head', h('h1', 'Stop invitations to this address?')),
    h('div.box-body',
      h('p', 'cardafin will not email this address again when someone invites it. People you already know can still pay you.'),
      error),
    h('div.box-foot', h('a.btn', { href: '/' }, 'Not now'), stop));
}

if (token) ask();
else {
  fill(root,
    h('div.box-head', h('h1', 'Stop invitations')),
    h('div.box-body', h('p', 'This page needs the link from an invitation email. Open that link again, or sign in and turn off “Let people invite me by email” on your profile.')),
    h('div.box-foot', h('a.btn', { href: '/profile#blocked' }, 'Go to Profile')));
}
