// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The test inbox (/inbox): what would have been emailed, newest first.
// Development only. Drawn with the same parts as every other page.

import { shell } from '/shell.mjs';
import { h, fill, box, pill, notice, copyButton, timeOf, toast } from '/kit.mjs';

const app = await shell('inbox', { open: true, slim: true });
document.title = 'Test inbox · cardafin';
const list = h('div.items', { id: 'mails' });
const clear = h('button.btn.sm', { type: 'button', id: 'clear' }, 'Empty the inbox');
const view = h('div.view',
  box({ title: h('h1', 'Test inbox ', pill('Development only', 'warn')), tools: clear }, list),
  h('p.muted.small', 'Nothing is really sent. Every email the server would have sent lands here instead.'));
app.main.append(view);

const seen = new Set();
let first = true;
let drawn = '';

async function refresh() {
  const res = await fetch('/dev/inbox', { cache: 'no-store' }).catch(() => null);
  if (!res?.ok) { fill(list, h('div.box-body', notice('warn', 'The test inbox is only served by ', h('code', 'npm run console'), '.'))); return; }
  const { messages } = await res.json();
  // Drawn again only when something changed, so an opened email stays open.
  const key = messages.map((m) => m.id).join(',');
  if (key === drawn && !first) return;
  drawn = key;
  if (messages.length === 0) {
    fill(list, h('div.empty', h('h3', 'No emails yet'), h('p', 'Sign in with an email and the code arrives here.'), h('div.row', h('a.btn.primary', { href: '/signin' }, 'Go to sign in'))));
  } else {
    fill(list, messages.map((m) => {
      const code = /(\d{3}) (\d{3})/.exec(m.subject)?.slice(1, 3).join('') ?? '';
      const fresh = !first && !seen.has(m.id);
      seen.add(m.id);
      return h('article.item.mail', { 'aria-current': fresh ? 'true' : undefined },
        h('div.what',
          h('b', `To ${m.to}`),
          h('span', `${m.subject} · ${timeOf(m.at)}`),
          h('details', h('summary', 'Show the email'), h('pre', m.text))),
        code ? h('div.amt', h('span.num-lg.mail-code', code), copyButton(code, 'Copy code', 'btn.sm')) : null);
    }));
  }
  first = false;
}

clear.addEventListener('click', async () => {
  await fetch('/dev/inbox', { method: 'POST' });
  seen.clear();
  drawn = '';
  toast('The inbox is empty');
  refresh();
});
await refresh();
setInterval(refresh, 2000);
