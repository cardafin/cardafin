// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What an address that is not a page shows: said plainly, in the site's own
// frame, with somewhere to go. Both servers answer it with status 404.

import { shell, footer } from '../shell.mjs';
import { h } from '../kit.mjs';

const app = await shell('not-found', { open: true, slim: 'signed-out' });
app.main.append(
  h('section.box.pp', { id: 'not-found' },
    h('div.empty',
      h('h1', 'Nothing here'),
      h('p', 'There is no page at this address. Check the link, or start from one of these.'),
      h('div.row',
        h('a.btn.primary', { href: '/' }, app.signedIn ? 'Home' : 'Front page'),
        h('a.btn', { href: '/explorer' }, 'Explorer'),
        h('a.btn', { href: '/help' }, 'Help')))),
  footer(app));
