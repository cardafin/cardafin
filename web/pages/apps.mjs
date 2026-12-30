// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /apps — Developers: the websites you signed in to with cardafin, what each
// one can see, when it was last used, and "Stop"; beside the list, the three
// steps of signing in. "Your own websites" (the keys, the code, the widgets)
// is one press away, in the header.

import { shell, mark } from '/shell.mjs';
import { api } from '/api.mjs';
import { h, fill, ago, short, busy, confirmBox, toast, box, pill, skeleton } from '/kit.mjs';
import { seesText } from '/pages/apps-parts.mjs';

const app = await shell('apps');
document.title = 'Developers · cardafin';
const me = app.profile?.username ? `@${app.profile.username}` : 'you';

const own = h('a.btn', { href: '/apps/yours' }, 'Your own websites');
app.actions.append(own);
const used = box({ title: 'Websites you use', id: 'used', cls: 'lead' }, h('div.box-body', skeleton(), skeleton()));
const how = box({ title: 'Sign in with Cardafin', id: 'how', cls: 'side' },
  h('div.box-body',
    h('ol.steps',
      h('li', h('div', h('b', 'Press it'), h('span.muted.small', 'On a website that has it.'), h('div', h('span.with-cardafin', mark(), 'Sign in with Cardafin')))),
      h('li', h('div', h('b', 'Say yes here'), h('span.muted.small', 'You see what it gets before you do.'))),
      h('li', h('div', h('b', 'You are signed in'), h('span.muted.small', 'It is listed on this page, and you can stop it.'))))),
  h('div.box-foot.ap-about', 'One profile for every website that has the button. No new password.'));
app.main.append(h('div.view', h('div.split', used, how)));

/** The names of your wallets by stake address, so a website's line can say which one it sees. */
function walletNames() {
  const names = new Map();
  for (const w of app.wallets?.wallets ?? []) for (const s of w.stakeAccounts ?? []) names.set(s.rewardAddress, w.name);
  return names;
}

async function draw() {
  const data = await api('/v1/apps/used');
  const names = walletNames();

  fill(own, 'Your own websites', data.yours.unfinished > 0 ? pill(`${data.yours.unfinished} not finished`, 'warn') : null);

  const rows = data.websites.map((w) => {
    const stop = h('button.btn.sm', { type: 'button', 'aria-label': `Stop ${w.domain}` }, 'Stop');
    stop.addEventListener('click', async () => {
      const yes = await confirmBox({ title: `Stop ${w.domain}?`, text: `${w.domain} can no longer ask cardafin who you are. What it already learned, it keeps. You can sign in there again any time.`, yes: 'Stop' });
      if (!yes) return;
      await busy(stop, async () => {
        await api('/v1/apps/used/stop', { method: 'POST', body: { id: w.id } });
        toast(`Stopped ${w.domain}`);
        await draw();
      });
    });
    const wallet = w.wallet ? (names.get(w.wallet) ?? short(w.wallet, 14, 6)) : null;
    return h('tr',
      h('td', h('span.asset', h('span.avatar', { 'aria-hidden': 'true' }, w.domain.charAt(0).toUpperCase()), h('b', w.domain))),
      h('td.ap-sees', seesText(w.scopes, { username: me, wallet })),
      h('td.ap-when', { title: new Date(w.lastUsedAt).toLocaleString('en-US') }, ago(w.lastUsedAt)),
      h('td.at-end', stop));
  });
  fill(used,
    h('div.box-head', h('h2', 'Websites you use'), rows.length ? h('div.tools', h('span.muted.small', `${rows.length} ${rows.length === 1 ? 'website' : 'websites'}`)) : null),
    rows.length
      ? h('div.scroll', h('table.ap-table.ap-used',
        h('thead', h('tr', h('th', 'Website'), h('th', 'What it sees'), h('th', 'Last used'), h('th.at-end', h('span.sr-only', 'Stop')))),
        h('tbody', rows)))
      : h('div.empty', h('h3', 'None yet'), h('p', 'Press “Sign in with Cardafin” on a website, and it knows you by your username. No website sees your wallets or balances unless you let it.')),
    rows.length ? h('div.box-foot.ap-about', 'Each one knows you by your username. A website sees a wallet only if you let it.') : null);
}

await draw();
