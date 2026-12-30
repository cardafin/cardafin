// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /@username — what anyone may see of a person: the username, the name they
// chose to show, since when, and a way to pay them. Never their emails or
// wallets. This is the page "Copy link" on Receive points at.

import { shell, footer } from '../shell.mjs';
import { api } from '../api.mjs';
import { h, fill, copyButton } from '../kit.mjs';
import { plainError, sinceText, usernameFrom } from './pay-parts.mjs';

const app = await shell('person', { open: true, slim: 'signed-out' });
const root = h('section.box.pp', { id: 'person' });
app.main.append(root, footer(app));

const nobody = (title, text) => fill(root, h('div.empty', h('h1', title), h('p', text)));

async function draw() {
  const username = usernameFrom(location.pathname, location.search);
  if (!username) return nobody('No one here', 'A profile lives at /@username.');
  let person;
  try {
    person = await api(`/v1/profiles/public?username=${encodeURIComponent(username)}`);
  } catch (error) {
    return error?.status === 404
      ? nobody(`No one is @${username}`, 'Check the spelling. A username is 3 to 30 letters, digits and underscores.')
      : nobody('Could not show this profile', plainError(error));
  }
  const handle = `@${person.username}`;
  document.title = `${person.displayName ?? handle} · cardafin`;
  const sendTo = `/send?to=${encodeURIComponent(handle)}`;
  const line = (text, action) => h('div.box-body', h('div.pp-line', h('p', text), action));

  let pay;
  if (app.profile?.username === person.username) {
    pay = line([h('b', 'This is you. '), 'This is all anyone sees of you.'], h('a.btn', { href: '/profile' }, 'Change it'));
  } else if (!app.signedIn) {
    pay = line([h('b', `Pay ${handle}. `), 'Sign in, and their username is all you need.'], h('a.btn.primary', { href: `/signin?next=${encodeURIComponent(sendTo)}`, id: 'pay' }, 'Sign in to pay'));
  } else {
    // Only someone who can be paid is offered: the same search Send uses.
    const found = await api(`/v1/accounts/payees?q=${encodeURIComponent(person.username)}`).catch(() => ({ people: [] }));
    const them = (found.people ?? []).find((p) => p.username === person.username);
    pay = them && them.canPay !== false
      ? line([h('b', `Pay ${handle}. `), 'ADA or any token. You check it and your wallet signs before anything leaves.'], h('a.btn.primary', { href: sendTo, id: 'pay' }, 'Pay'))
      : line([h('b', `${handle} cannot be paid right now. `), them?.why ? `${them.why.replace(/^@\S+ /, 'They ').replace(/^They cannot be paid yet: /, '')}.`.replace(/\.\.$/, '.') : 'They have no wallet here, or do not take payments by username.'], null);
  }

  fill(root,
    h('div.box-head.pp-head',
      h('span.avatar.lg', (person.displayName ?? person.username).charAt(0).toUpperCase()),
      h('div.pp-who',
        h('h1', person.displayName ?? handle),
        person.displayName ? h('span.muted.small', handle) : null,
        h('span.muted.small', sinceText(person.memberSince))),
      copyButton(`${location.origin}/${handle}`, 'Copy link', 'btn.sm')),
    pay);
}

await draw();
