// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /get-wallet: add the Cardafin Web Wallet to this browser. Open to anyone,
// signed in or not; other pages link here. The box itself is /wallet-get.mjs.

import { footer, shell } from '../shell.mjs';
import { box, h } from '../kit.mjs';
import { helpLink } from '../help-sheet.mjs';
import { walletGet } from '../wallet-get.mjs';

const app = await shell('get-wallet', { open: true, slim: 'signed-out', width: 'task' });
document.title = 'Get the wallet · cardafin';
app.crumb?.({ label: 'Home', href: '/' }, 'Get the wallet');

const next = h('p.getw-next', { hidden: true }, h('a.btn.primary.sm', { href: app.signedIn ? '/' : '/signin' }, app.signedIn ? 'Go to Home' : 'Sign in with it'));

app.main.append(h('div.view.getw-page',
  h('h1', 'Get the wallet'),
  h('p.muted', 'A wallet is the app that holds your money. The Cardafin Web Wallet is ours. It lives in your browser and asks you before it signs anything.'),
  box({ title: 'Cardafin Web Wallet', id: 'get-wallet' },
    h('div.box-body', walletGet({ onInstalled: () => { next.hidden = false; } }), next)),
  box({ title: 'Good to know' },
    h('div.box-body',
      h('p', 'The wallet shows a recovery phrase once. Write it on paper. It is the only way back to the wallet, and it is never typed into a website. ', helpLink('phrase', { text: 'What is a recovery phrase?' })),
      h('p', 'Your email signs you in to cardafin. It cannot bring back a wallet.'),
      h('p', 'Other Cardano wallets work here too: Lace, Eternl, and others that websites can connect to. ', helpLink('which-wallets', { text: 'Which wallets work?' }))))),
footer(app));
if (document.querySelector('.getw[data-state="installed"]')) next.hidden = false;
