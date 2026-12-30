// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The places behind "More" that everyone has: Tokens, the address book,
// Websites, Chain data and Backup — and Watch a wallet. Each says, where it
// matters, what is revealed and to whom.

import { fingerprintOf } from '../../lib/assets.js';
import { ada } from '../../lib/explain.js';
import { box, call, copyButton, empty, field, h, inTab, notice, openTab, parts, passwordField, row, saveFile, short, tag, toggle } from '../dom.js';
import { expiryWords, holdingText, hostOf, limitTyped, moreList } from '../logic.js';
import { apply, cancelButton, draw, forget, formError, go, need, pending, prefs, run, ui } from '../app.js';
import { newPasswordField, restoreForm } from './first.js';

export function moreTab() {
  const item = (id, name, say, onclick) => h('button.item.place', { type: 'button', id: `more-${id}`, onclick },
    h('span.grow.stack.tight', {}, h('span.strong', {}, name), h('span.small.muted', {}, say)), h('span.chev', { 'aria-hidden': 'true' }));
  return [
    box({ id: 'more-list' }, moreList(prefs.details).map((p) => item(p.id, p.name, p.say, () => go({ tab: p.id })))),
    inTab() ? null : box({}, item('tab', 'Open the wallet in a tab', 'More room, and choosing a file does not close it', () => openTab(ui.tab === 'more' ? 'home' : ui.tab))),
    prefs.details ? null : h('p.small.muted.center', {}, 'Coins, addresses, staking and signing for another computer: turn on ', h('button.linkbtn', { type: 'button', id: 'more-details', onclick: () => go({ tab: 'settings' }) }, 'Show details'), ' in Settings.'),
  ];
}

// ---- tokens ----------------------------------------------------------------------------------

function picture(a, on) {
  const mark = (...inside) => h(`span.coin.lg${a.unit === 'lovelace' ? '' : '.token'}`, { 'aria-hidden': 'true' }, inside);
  const letter = mark(String(a.name ?? '?').slice(0, 1).toUpperCase());
  if (a.picture?.kind === 'inline') return mark(h('img', { src: a.picture.url, alt: '' }));
  if (a.picture?.kind !== 'remote' || !on) return letter;
  const got = need(`picture:${a.unit}`, 'tokenPicture', { unit: a.unit });
  return got.value?.url ? mark(h('img', { src: got.value.url, alt: '' })) : letter;
}

export function tokensPlace() {
  const s = ui.state;
  const got = need('assets', 'assets');
  const on = s.settings.loadTokenPictures === true;
  const set = async (value) => {
    const state = await run('setSettings', { loadTokenPictures: value });
    if (state) { forget('assets', 'picture'); apply(state); }
  };
  const one = (a) => {
    const fingerprint = a.unit === 'lovelace' ? null : fingerprintOf(a.unit);
    return h('div.token', { 'data-unit': a.unit }, parts(
      h('div.item', {}, picture(a, on),
        h('div.grow', {}, h(`div.strong${a.suspicious ? '.sus' : ''}`, {}, a.name, a.isNft ? [' ', tag('One of a kind')] : null),
          a.suspicious ? h('div.sus-note', {}, 'Not ADA: a token that uses its name.') : a.description && prefs.details ? h('div.small.muted', {}, a.description) : null),
        h('span.mono', {}, holdingText(a))),
      prefs.details && a.unit !== 'lovelace' ? h('div.token-detail', {}, parts(
        h('div.item', {}, h('span.muted', {}, 'Policy'), h('span.addr.grow.clip.at-end', { title: a.policyId }, short(a.policyId, 12, 8)), copyButton(a.policyId)),
        h('div.item', {}, h('span.muted', {}, 'Fingerprint'), h('span.addr.grow.clip.at-end', { title: fingerprint }, short(fingerprint, 12, 8)), copyButton(fingerprint)),
        row('Decimals', h('span.mono', {}, String(a.decimals))))) : null));
  };
  return [
    box({ title: 'Tokens', id: 'tokens' }, pending(got, { id: 'tokens-failed' }) ?? got.value.assets.map(one)),
    box({ id: 'pictures-box' }, toggle('token-pictures', 'Token pictures', on, set,
      on ? `On: ${hostOf(s.settings.ipfsGateway)} is asked for each picture, so it learns which tokens you hold.` : 'Off: no picture is fetched. On, one server learns which tokens you hold.')),
  ];
}

// ---- the address book ------------------------------------------------------------------------

export function bookPlace() {
  const got = need('contacts', 'contacts');
  const f = ui.form;
  const reload = (said) => { forget('contacts'); go({ said }); };
  const save = async (event) => {
    event.preventDefault();
    const out = await run('saveContact', { ...(f.id ? { id: f.id } : {}), name: document.getElementById('contact-name').value, address: document.getElementById('contact-address').value.trim(), note: document.getElementById('contact-note').value }, { button: event.submitter });
    if (out) reload(f.id ? 'Saved.' : `${out.contact.name} is in your address book.`);
  };
  const remove = async (c, e) => { if (await run('removeContact', { id: c.id }, { button: e.currentTarget })) reload(`${c.name} was removed.`); };
  const verify = async (c, on, e) => { if (await run('verifyContact', { id: c.id, verified: on }, { button: e.currentTarget })) reload(''); };
  const form = (c) => h('form.box-body.sub', { id: 'contact-form', onsubmit: save },
    field('contact-name', 'Name', { value: c?.name ?? '', maxlength: 40, autofocus: true }),
    field('contact-address', 'Address', { value: c?.address ?? '', mono: true, placeholder: 'addr…' }, c ? 'Change the address and it counts as not checked again.' : null),
    field('contact-note', 'Note', { value: c?.note ?? '', maxlength: 200 }, 'Only you see it.'),
    formError(),
    h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: 'contact-save' }, 'Save')));
  const list = got.value?.contacts ?? [];
  return [
    box({ title: 'Address book', id: 'book', acts: h('button.btn.sm', { type: 'button', id: 'contact-add', onclick: () => go({ form: { kind: 'contact' } }) }, 'Add') },
      f?.kind === 'contact' && !f.id ? form(null) : null,
      pending(got) ?? (list.length === 0 && f?.kind !== 'contact'
        ? empty('Nobody yet. Save an address under a name, and Send will know it.')
        : list.map((c) => [
          h('div.item.contact', { 'data-contact': c.name },
            h('div.grow', {},
              h('div.strong.clip', {}, c.name, ' ', c.verified ? tag('Checked', 'good', { 'data-mark': 'checked' }) : tag('Not checked', '', { 'data-mark': 'unchecked' })),
              h('div.small.muted.clip', {}, h('span.mono', { title: c.address }, short(c.address, 14, 8)), c.paid ? ` · paid ${c.paid.count === 1 ? 'once' : `${c.paid.count} times`}` : '', c.note ? ` · ${c.note}` : '')),
            h('div.row', {},
              // (Send warns about an address that was not checked, so the way to say "I checked" is there for everyone.)
              h('button.btn.sm', { type: 'button', 'data-act': 'verify', title: 'Checked by another way: in person, or on a call', onclick: (e) => verify(c, !c.verified, e) }, c.verified ? 'Uncheck' : 'I checked it'),
              h('button.btn.sm', { type: 'button', 'data-act': 'edit', onclick: () => go({ form: { kind: 'contact', id: c.id } }) }, 'Edit'),
              h('button.btn.sm.danger', { type: 'button', 'data-act': 'remove', onclick: (e) => remove(c, e) }, 'Remove'))),
          f?.kind === 'contact' && f.id === c.id ? form(c) : null,
        ]))),
    notice('accent', {}, 'Kept in this browser only, encrypted. Send warns when an address only looks like one of these.'),
  ];
}

// ---- websites --------------------------------------------------------------------------------

export function sitesPlace() {
  const s = ui.state;
  const sites = s.sites;
  const change = async (origin, walletId, what, button) => {
    const state = await run('setSiteAccess', { origin, walletId, ...what }, { button });
    if (state) { ui.said = 'Saved.'; apply(state); }
  };
  const disconnect = async (origin, button) => {
    const state = await run('disconnectSite', { origin }, { button });
    if (state) apply(state);
  };
  const grantRows = (site, g) => {
    const wallet = s.wallets.find((w) => w.id === g.walletId);
    const id = `${site.origin}|${g.walletId}`;
    const limit = async (event) => {
      event.preventDefault();
      const typed = limitTyped(event.currentTarget.querySelector('input').value);
      if (!typed.ok) { ui.error = 'A daily limit is a number of ADA above zero. Leave it empty for no limit.'; draw(); return; }
      await change(site.origin, g.walletId, { dailyAda: typed.value }, event.submitter);
    };
    return h('div.grant', { 'data-grant': id }, parts(
      h('div.item', {}, h('span.muted', {}, 'Sees'), h('span.grow.at-end', {}, g.account === null ? g.walletName : `${g.walletName} /${g.account}`, g.fresh ? [' ', tag('Its own account', 'accent', { 'data-mark': 'fresh' })] : null, g.keys ? [' ', tag('Every account’s keys', 'warn')] : null)),
      h('div.item', {}, h('label.muted', { for: `level-${id}` }, 'May'),
        h('select.select.auto', { id: `level-${id}`, 'data-act': 'level', onchange: (e) => change(site.origin, g.walletId, { level: e.currentTarget.value }, e.currentTarget) }, s.siteLevels.map((l) => h('option', { value: l.id, selected: l.id === g.level }, l.label)))),
      wallet?.kind === 'hd' && wallet.accounts.length > 1 && !g.keys ? h('div.item', {}, h('label.muted', { for: `account-${id}` }, 'Account'),
        h('select.select.auto', { id: `account-${id}`, 'data-act': 'account', onchange: (e) => change(site.origin, g.walletId, { account: Number(e.currentTarget.value) }, e.currentTarget) }, wallet.accounts.map((a) => h('option', { value: a.index, selected: a.index === g.account }, `/${a.index}`)))) : null,
      h('form.item', { onsubmit: limit }, h('label.muted', { for: `limit-${id}` }, 'Most it may have you sign away in a day'),
        h('div.row', {}, h('input.input.num.limit', { id: `limit-${id}`, 'data-act': 'limit', value: g.dailyLimit === null ? '' : String(Number(g.dailyLimit) / 1e6), inputmode: 'decimal', placeholder: 'No limit', autocomplete: 'off' }), h('span.small.muted', {}, 'ADA'), h('button.btn.sm', { type: 'submit', 'data-act': 'limit-save' }, 'Save'))),
      g.dailyLimit !== null ? row('Signed away today', h('span.mono', {}, `${ada(g.spentToday)} of ${ada(g.dailyLimit)}`)) : null,
      g.inbox !== null ? row('Private payments land in', [`${g.walletName} /${g.inbox}`, h('small.muted', {}, 'an account kept for this site')], '', { 'data-row': 'inbox' }) : null,
      row('Connection', expiryWords(g.expiresAt, Date.now()), '', { 'data-row': 'expires' })));
  };
  return [
    box({ title: 'Connected sites', id: 'sites' },
      sites.length === 0
        ? empty('No site is connected. A site asks before it sees anything.')
        : sites.map((site) => h('div.site-block', { 'data-site': site.origin }, parts(
          h('div.item.site', {},
            h('div.grow', {}, h('div.mono.clip', { title: site.origin }, site.shown ?? site.origin), h('div.small.muted', {}, site.connected ? site.sees : `Not connected to this wallet. ${site.sees}`),
              site.grants.some((g) => g.inbox !== null) ? h('div.small', { 'data-mark': 'inbox' }, tag('Private payments', 'accent'), h('span.muted', {}, ' It gives each payer a new address of an account kept for it.')) : null),
            h('button.btn.sm', { type: 'button', 'data-act': 'disconnect', onclick: (e) => disconnect(site.origin, e.currentTarget) }, 'Disconnect')),
          prefs.details ? site.grants.map((g) => grantRows(site, g)) : null)))),
    notice('accent', {}, 'A site sees one account and nothing else. Every signature still asks you first.'),
  ];
}

// ---- chain data ------------------------------------------------------------------------------

const KIND_WORDS = {
  koios: ['Koios', 'A public service. No key needed.'],
  blockfrost: ['Blockfrost, with your own key', 'A service you have an account with.'],
  custom: ['Your own server', 'A Blockfrost-style server you run. Then nobody else learns your addresses.'],
};

export function chainPlace() {
  const s = ui.state;
  const got = need('provider', 'providerInfo');
  const f = ui.form;
  const info = got.value;
  const save = async (event) => {
    event.preventDefault();
    const kind = f.choice;
    const params = { network: f.network, kind, ...(kind === 'blockfrost' ? { projectId: document.getElementById('provider-key').value.trim() } : {}), ...(kind === 'custom' ? { url: document.getElementById('provider-url').value.trim(), projectId: document.getElementById('provider-key').value.trim() || undefined } : {}) };
    const out = await run('setProvider', params, { button: event.submitter });
    if (!out) return;
    // Asked in the same click: Chrome shows its own question for this one host.
    let allowed = false;
    try {
      allowed = await chrome.permissions.request({ origins: [out.permission] });
    } catch {
      allowed = await chrome.permissions.contains({ origins: [out.permission] }).catch(() => false);
    }
    forget();
    const host = hostOf(out.permission);
    go({ said: allowed ? `Saved. ${host} is now asked about your addresses on ${out.networks.find((n) => n.id === f.network)?.name ?? f.network}.` : '', error: allowed ? '' : `The browser was not given leave for the wallet to reach ${host}, so it may not be able to read from there. Save again to be asked once more.`, p: { ...ui.p, permission: { origin: out.permission, allowed } } });
  };
  const form = (n) => h('form.box-body.sub', { id: 'provider-form', onsubmit: save },
    n.choices.map((kind) => h('label.radio.start', {},
      h('input', { type: 'radio', name: 'provider', id: `provider-${kind}`, value: kind, checked: f.choice === kind, onchange: () => { f.choice = kind; draw(); } }),
      h('span.stack.tight', {}, h('span', {}, KIND_WORDS[kind][0]), h('span.small.muted', {}, KIND_WORDS[kind][1])))),
    f.choice === 'custom' ? field('provider-url', 'Its address', { mono: true, value: n.kind === 'custom' ? n.url : '', placeholder: 'https://node.example/api/v0' }) : null,
    f.choice === 'blockfrost' || f.choice === 'custom' ? field('provider-key', f.choice === 'custom' ? 'Key, if it needs one' : 'Your project key', { mono: true, type: 'password' }, 'Kept encrypted, and sent only to that server.') : null,
    notice('warn', {}, 'Whichever you choose is asked about your addresses: it can tell they belong to one wallet, and sees where you connect from.'),
    formError(),
    h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: 'provider-save' }, 'Save, and let the browser ask')));
  return [
    pending(got) ? box({ title: 'Chain data' }, pending(got)) : [
      box({ title: `On ${info.current.name}, now`, id: 'chain-now' },
        row('Asked', h('span.mono', { id: 'chain-host' }, info.current.host)),
        h('p.box-note', { id: 'chain-learns' }, info.current.learns)),
      box({ title: 'Each network', id: 'chain-networks' },
        info.networks.map((n) => [
          h('div.item', { 'data-network': n.id },
            h('div.grow', {}, h('div', {}, n.name, n.id === s.network ? [' ', tag('In use', 'accent')] : null), h('div.small.muted.mono.clip', {}, n.host)),
            n.choices.length
              ? h('button.btn.sm', { type: 'button', 'data-act': 'change', onclick: () => go({ form: { kind: 'provider', network: n.id, choice: n.kind } }) }, 'Change')
              : h('span.small.muted', {}, 'Set in Settings')),
          f?.kind === 'provider' && f.network === n.id ? form(n) : null,
        ])),
    ],
    notice('accent', {}, 'What is on the chain is public. Which addresses are yours is not, until a server is asked about them together. Only a server of your own keeps that to you.'),
  ];
}

// ---- backup ----------------------------------------------------------------------------------

export function backupPlace() {
  const s = ui.state;
  const save = async (event) => {
    event.preventDefault();
    const backupPassword = document.getElementById('backup-new').value;
    if (backupPassword.length < 8) { ui.error = 'Give the backup a password of at least 8 characters.'; draw(); return; }
    if (backupPassword !== document.getElementById('backup-new2').value) { ui.error = 'The two backup passwords are not the same.'; draw(); return; }
    const out = await run('exportBackup', { password: document.getElementById('backup-wallet-password').value, backupPassword }, { button: event.submitter });
    if (out) { saveFile(out.filename, out.file, 'application/json'); go({ said: `Saved as ${out.filename}. Keep it somewhere that is not this computer.` }); }
  };
  const done = (out) => { forget(); ui.said = `Restored: ${out.added} added${out.skipped ? `, ${out.skipped} already here` : ''}.`; ui.focus = true; apply(out.state); };
  return [
    box({ title: 'Make a backup', id: 'backup-make' },
      ui.form?.kind === 'backup'
        ? h('form.box-body', { id: 'backup-form', onsubmit: save },
          passwordField('backup-wallet-password', 'Your wallet password, again', { autofocus: true }),
          newPasswordField('backup-new', 'A password for the backup file', { strengthId: 'backup-strength' }),
          passwordField('backup-new2', 'That password again', { hint: 'It may be the same as the wallet’s. Without it the file is useless — to you as well.' }),
          formError(),
          h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: 'backup-save' }, 'Save the backup file')))
        : h('div.item', {}, h('span.grow.stack.tight', {}, h('span', {}, 'Every wallet, label and contact, in one encrypted file'), s.wallets.some((w) => w.builtin) ? h('span.small.muted', {}, 'Test wallets are left out: they can be added again.') : null),
          h('button.btn.sm', { type: 'button', id: 'backup-start', onclick: () => go({ form: { kind: 'backup' } }) }, 'Make a backup'))),
    restoreForm({ onDone: done }),
    notice('accent', {}, 'There is no unencrypted export. A recovery phrase on paper brings back the money; a backup also brings back labels, contacts and private addresses.'),
  ];
}

// ---- watch a wallet --------------------------------------------------------------------------

export function watchPlace() {
  const found = h('span.hint', { id: 'watch-found' }, 'Nothing pasted yet.');
  const add = h('button.btn.primary', { type: 'submit', id: 'watch-add', disabled: true }, 'Watch this wallet');
  let timer;
  const identify = (text) => {
    clearTimeout(timer);
    add.disabled = true;
    timer = setTimeout(async () => {
      if (!text.trim()) { found.className = 'hint'; found.textContent = 'Nothing pasted yet.'; return; }
      try {
        const out = await call('identifyWatch', { text });
        found.className = 'small pos';
        found.textContent = `This is ${/^[aeiou]/i.test(out.label) ? 'an' : 'a'} ${out.label}.`;
        add.disabled = false;
      } catch (error) {
        found.className = 'err';
        found.textContent = error?.message ?? 'This wallet cannot watch that.';
      }
    }, 200);
  };
  const submit = async (event) => {
    event.preventDefault();
    const out = await run('watchWallet', { text: document.getElementById('watch-text').value, name: document.getElementById('watch-name').value }, { button: event.submitter });
    if (out) { forget(); ui.p = {}; ui.tab = 'home'; ui.said = 'Watching it. This wallet shows everything and signs nothing.'; ui.focus = true; apply(out.state); }
  };
  return [
    box({ title: 'Watch a wallet', id: 'watch' }, h('form.box-body', { id: 'watch-form', onsubmit: submit },
      h('div.field', {}, h('label', { for: 'watch-text' }, 'Account public key or stake address'),
        h('textarea.input.num', { id: 'watch-text', autocomplete: 'off', spellcheck: 'false', autofocus: true, placeholder: 'acct_xvk1… or stake1…', oninput: (e) => identify(e.currentTarget.value) }), found),
      field('watch-name', 'Name', { maxlength: 40, placeholder: 'Watched wallet' }),
      h('div.row.end', {}, add))),
    notice('accent', {}, 'No key comes in: it can show the wallet and build a payment, and nothing can be signed here. With an account key, payments are signed on the computer that holds the keys.'),
  ];
}

