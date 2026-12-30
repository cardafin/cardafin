// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Settings: "Show details", the network, the lock, the password, the wallets
// held here, what the wallet may fetch, and what version this is.

import { box, h, notice, passwordField, row, tag, toggle } from '../dom.js';
import { AUTO_LOCK_LABEL, KEEP_KEY_LABEL, SCREEN_LOCK_WORDS, SITE_IDLE_LABEL, hostOf, isLocalAddress, shortcutPlace } from '../logic.js';
import { apply, cancelButton, draw, forget, formError, go, need, prefs, run, ui } from '../app.js';
import { newPasswordField, startFlow } from './first.js';

export async function setNetwork(network) {
  const state = await run('setNetwork', { network });
  if (state) { forget(); ui.p = {}; ui.confirm = null; apply(state); } else draw();
}

function detailsBox() {
  return box({ id: 'details-box' },
    toggle('show-details', 'Show details', prefs.details, (on) => { prefs.details = on; draw(); }, 'Coins, addresses, staking, paths and limits. Off: only what most people need.'));
}

function networkBox() {
  const s = ui.state;
  const info = need('provider', 'providerInfo');
  const hostFor = (id) => info.value?.networks.find((n) => n.id === id)?.host ?? (id === 'dev' ? hostOf(s.settings.devServer) : id === 'local' ? hostOf(s.settings.localNode) : '');
  const address = (key, id, label, hint, check) => {
    const submit = async (event) => {
      event.preventDefault();
      const value = document.getElementById(id).value.trim();
      if (check && !check(value)) { ui.error = 'The Local node is on this computer: an http address at 127.0.0.1 or localhost.'; draw(); return; }
      const state = await run('setSettings', { [key]: value }, { button: event.submitter });
      if (state) { forget(); ui.said = 'Saved.'; apply(state); }
    };
    return h('form.box-body', { onsubmit: submit }, h('div.field', {}, h('label', { for: id }, label),
      h('div.row', {}, h('input.input.num.grow', { id, value: s.settings[key], spellcheck: 'false', autocomplete: 'off' }), h('button.btn', { type: 'submit', id: `${id}-save` }, 'Save')),
      h('span.hint', {}, hint)));
  };
  return box({ title: 'Network', id: 'networks', acts: h('button.btn.sm', { type: 'button', id: 'to-chain', onclick: () => go({ tab: 'chain' }) }, 'Chain data') },
    s.networks.map((n) => h('label.item.radio', {},
      h('input', { type: 'radio', name: 'network', value: n.id, checked: n.id === s.network, onchange: () => setNetwork(n.id) }),
      h('span.grow', {}, n.name, ' ', h('span.small.muted', {}, n.test ? 'made-up money' : s.mainnetSending ? 'real money' : 'real money, read-only')),
      h('span.addr.muted', { title: 'Where the wallet reads the chain from' }, hostFor(n.id)))),
    s.network === 'dev' ? address('devServer', 'dev', 'Dev server', 'A cardafin server on this computer.') : null,
    s.network === 'local' ? address('localNode', 'local', 'Local node', 'Only 127.0.0.1 or localhost: a node anywhere else is somebody else saying what you hold.', isLocalAddress) : null,
    s.network === 'mainnet' && !s.mainnetSending ? h('div.box-body', {}, notice('bad', {}, 'Sending on Mainnet is turned off in this version. The wallet shows what is there and signs you in.')) : null);
}

/** The keyboard shortcut that locks the wallet, as Chrome has it: undefined until asked, '' when none is set. */
let lockShortcut;
function shortcutWords() {
  if (lockShortcut === undefined) {
    lockShortcut = null;
    chrome.commands?.getAll?.().then((all) => { lockShortcut = all.find((c) => c.name === 'lock-now')?.shortcut ?? ''; draw(); }, () => { lockShortcut = ''; });
  }
  return h('p.box-note', { id: 'lock-shortcut' }, lockShortcut ? ['The keyboard shortcut ', h('span.mono', {}, lockShortcut), ' locks it too.'] : ['No keyboard shortcut locks it yet. Set one at ', h('span.mono', {}, shortcutPlace(navigator.userAgent)), '.']);
}

function lockBox() {
  const s = ui.state;
  if (!s.hasPassword) return null;
  const set = async (change) => {
    const state = await run('setSettings', change);
    if (state) apply(state);
  };
  const lock = async () => {
    const state = await run('lock');
    if (state) { Object.assign(ui, { tab: 'home', form: null, said: '', p: {}, confirm: null }); forget(); apply(state); }
  };
  return box({ title: 'Lock', id: 'lock-box' },
    h('div.item', {}, h('label.muted', { for: 'autolock' }, 'Lock by itself'),
      h('select.select.auto', { id: 'autolock', onchange: (e) => set({ autoLockMinutes: Number(e.currentTarget.value) }) }, s.settings.autoLockChoices.map((m) => h('option', { value: m, selected: m === s.settings.autoLockMinutes }, AUTO_LOCK_LABEL[m] ?? `After ${m} minutes`)))),
    s.screenLock === 'no'
      ? notice('warn', { id: 'no-screen-lock' }, SCREEN_LOCK_WORDS.no)
      : toggle('lock-with-screen', 'Lock when the computer’s screen locks', s.settings.lockOnSystemLock !== false, (on) => set({ lockOnSystemLock: on }), s.screenLock === 'unsure' ? SCREEN_LOCK_WORDS.unsure : null),
    prefs.details ? h('div.item', {}, h('label.muted', { for: 'keep-key' }, 'While unlocked'),
      h('select.select.auto', { id: 'keep-key', onchange: (e) => set({ keepKey: e.currentTarget.value }) }, s.settings.keepKeyChoices.map((k) => h('option', { value: k, selected: k === s.settings.keepKey }, KEEP_KEY_LABEL[k] ?? k)))) : null,
    prefs.details ? shortcutWords() : null,
    h('div.item', {}, h('span.muted', {}, 'Lock the wallet now'), h('button.btn.sm', { type: 'button', id: 'lock', onclick: lock }, 'Lock now')));
}

function passwordBox() {
  const s = ui.state;
  if (ui.form?.kind !== 'password') {
    return box({ title: 'Password', id: 'password-box' },
      h('div.item', {}, h('span.muted', {}, s.hasPassword ? 'Everything here is encrypted with it' : 'None yet. Nothing can be signed without one'),
        h(`button.btn.sm${s.hasPassword ? '' : '.primary'}`, { type: 'button', id: s.hasPassword ? 'change-password' : 'set-password', onclick: () => go({ form: { kind: 'password' } }) }, s.hasPassword ? 'Change password' : 'Set a password')));
  }
  const submit = async (event) => {
    event.preventDefault();
    const password = document.getElementById('pw1').value;
    if (password !== document.getElementById('pw2').value) { ui.error = 'The two passwords are not the same.'; draw(); return; }
    const state = s.hasPassword
      ? await run('changePassword', { oldPassword: document.getElementById('pw0').value, password }, { button: event.submitter })
      : await run('setPassword', { password }, { button: event.submitter });
    if (state) { ui.form = null; ui.said = s.hasPassword ? 'Password changed.' : 'Password set. Every key is encrypted with it now.'; ui.focus = true; apply(state); }
  };
  return box({ title: s.hasPassword ? 'Change password' : 'Set a password', id: 'password-box' },
    h('form.box-body', { id: 'password-form', onsubmit: submit },
      s.hasPassword ? passwordField('pw0', 'Password now', { autofocus: true }) : null,
      newPasswordField('pw1', s.hasPassword ? 'New password' : 'Password', { autofocus: !s.hasPassword }),
      passwordField('pw2', 'New password again'),
      notice('accent', {}, 'Cardafin cannot reset it. If you forget it, only a recovery phrase brings a wallet back.'),
      formError(),
      h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: 'password-save' }, s.hasPassword ? 'Change password' : 'Set password'))));
}

function walletForm(w) {
  const f = ui.form;
  if (f.kind === 'rename') {
    const submit = async (event) => {
      event.preventDefault();
      const state = await run('renameWallet', { walletId: w.id, name: document.getElementById('rename').value }, { button: event.submitter });
      if (state) { ui.form = null; ui.focus = true; apply(state); }
    };
    return h('form.box-body.sub', { onsubmit: submit },
      h('div.field', {}, h('label', { for: 'rename' }, 'Name'), h('input.input', { id: 'rename', value: w.name, maxlength: 40, autocomplete: 'off', autofocus: true })),
      formError(),
      h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: 'rename-save' }, 'Save')));
  }
  if (f.kind === 'words') {
    if (!ui.state.hasPassword) {
      return h('div.box-body.sub', {}, notice('warn', {}, 'A recovery phrase is shown only after your password, and there is none yet.'),
        h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'button', onclick: () => go({ form: { kind: 'password' } }) }, 'Set a password')));
    }
    const submit = async (event) => {
      event.preventDefault();
      const out = await run('revealWords', { walletId: w.id, password: document.getElementById('pw').value }, { button: event.submitter });
      if (out) { ui.form = { kind: 'shown', walletId: w.id, words: out.words, passphrase: out.passphrase ?? null, seePass: false }; ui.focus = true; draw(); }
    };
    return h('form.box-body.sub', { onsubmit: submit },
      notice('bad', {}, 'Anyone who sees the recovery phrase can take everything in this wallet. Make sure nobody is looking, and never type it into a website.'),
      passwordField('pw', 'Your password, again', { autofocus: true }),
      formError(),
      h('div.row.end', {}, cancelButton(), h('button.btn.danger', { type: 'submit', id: 'reveal' }, 'Show recovery phrase')));
  }
  if (f.kind === 'shown') {
    return h('div.box-body.sub', {},
      h('ol.words', { id: 'words' }, f.words.map((word) => h('li', {}, word))),
      f.passphrase !== null ? h('div.row', {}, h('span.muted', {}, 'Passphrase'),
        h('span.mono.grow.at-end', { id: 'shown-passphrase' }, f.seePass ? f.passphrase : '••••••••'),
        h('button.btn.sm', { type: 'button', id: 'see-passphrase', onclick: () => { f.seePass = !f.seePass; draw(); } }, f.seePass ? 'Hide' : 'Show')) : null,
      notice('warn', {}, f.passphrase !== null ? 'On paper only, and the passphrase with them: the words alone do not bring this wallet back.' : 'On paper only. Not in a file, a photo or a message.'),
      h('div.row.end', {}, cancelButton('Done')));
  }
  if (f.kind === 'remove') {
    const button = h('button.btn.danger.fill', { type: 'submit', id: 'remove', disabled: true }, 'Remove wallet');
    const submit = async (event) => {
      event.preventDefault();
      if (document.getElementById('confirm-name').value.trim() !== w.name) return;
      const state = await run('removeWallet', { walletId: w.id }, { button });
      if (state) { ui.form = null; ui.said = `${w.name} was removed from this browser.`; forget(); ui.focus = true; apply(state); }
    };
    return h('form.box-body.sub', { onsubmit: submit },
      notice('bad', {}, w.builtin
        ? 'A test wallet: it can be added again from Test wallets.'
        : w.watch ? 'A watched wallet holds no key: it can be added again any time.'
          : w.hasWords ? 'Its money stays on the network. Only its recovery phrase brings the wallet back: if it is not written down, do not remove it.'
            : 'Its money stays on the network. Only the key you imported brings the wallet back: if you do not have it, do not remove it.'),
      h('div.field', {}, h('label', { for: 'confirm-name' }, 'Type the wallet’s name to confirm: ', h('span.mono', {}, w.name)),
        h('input.input', { id: 'confirm-name', autocomplete: 'off', autofocus: true, oninput: (e) => { button.disabled = e.currentTarget.value.trim() !== w.name; } })),
      formError(),
      h('div.row.end', {}, cancelButton(), button));
  }
  return null;
}

/** The marks a wallet carries in lists: watch-only, a passphrase, a key stored without a password. */
export function walletBadges(w) {
  return [
    w.watch ? tag('Watch-only', '', { 'data-badge': 'watch' }) : null,
    w.passphrase ? tag('Passphrase', '', { 'data-badge': 'passphrase' }) : null,
    w.needsPassword ? tag('Needs a password', 'warn', { 'data-badge': 'needs-password' }) : null,
  ];
}

function walletsBox() {
  const s = ui.state;
  const open = (kind, w) => go({ form: { kind, walletId: w.id } });
  const addAccount = async (w, e) => {
    const state = await run('addAccount', { walletId: w.id }, { button: e.currentTarget });
    if (state) { ui.said = `${w.name} has a new account, now in use.`; forget(); apply(state); }
  };
  return box({ title: 'Wallets', id: 'wallets', acts: h('button.btn.sm', { type: 'button', id: 'add-wallet', onclick: () => startFlow('create') }, 'Add a wallet') },
    s.wallets.map((w) => [
      h('div.item.wrow', { 'data-wallet': w.id },
        h('div.grow', {}, h('div.strong.clip', {}, w.name, w.id === s.activeWalletId ? [' ', tag('In use', 'accent')] : null, walletBadges(w).map((b) => (b ? [' ', b] : null))),
          h('div.small.muted', {}, `${w.kind === 'hd' ? `${w.accounts.length} ${w.accounts.length === 1 ? 'account' : 'accounts'}, ` : ''}${w.sourceLabel}`)),
        h('div.row', {},
          h('button.btn.sm', { type: 'button', 'data-act': 'rename', onclick: () => open('rename', w) }, 'Rename'),
          w.canAddAccount && !w.unusable && prefs.details ? h('button.btn.sm', { type: 'button', 'data-act': 'add-account', onclick: (e) => addAccount(w, e) }, 'Add account') : null,
          w.hasWords && !w.watch ? h('button.btn.sm', { type: 'button', 'data-act': 'words', onclick: () => open('words', w) }, 'Recovery phrase') : null,
          h('button.btn.sm.danger', { type: 'button', 'data-act': 'remove', onclick: () => open('remove', w) }, 'Remove'))),
      ui.form?.walletId === w.id ? walletForm(w) : null,
    ]));
}

function privacyBox() {
  const s = ui.state;
  const set = async (change, said) => {
    const state = await run('setSettings', change);
    if (state) { forget('assets', 'picture'); if (said) ui.said = said; apply(state); }
  };
  const gateway = async (event) => {
    event.preventDefault();
    await set({ ipfsGateway: document.getElementById('gateway').value.trim() }, 'Saved.');
  };
  const host = hostOf(s.settings.ipfsGateway);
  return box({ title: 'Privacy', id: 'privacy-box' },
    h('div.item', {}, h('label.muted', { for: 'site-idle' }, 'A site you stop using is disconnected'),
      h('select.select.auto', { id: 'site-idle', onchange: (e) => set({ siteIdleDays: Number(e.currentTarget.value) }) }, s.settings.siteIdleChoices.map((d) => h('option', { value: d, selected: d === s.settings.siteIdleDays }, SITE_IDLE_LABEL[d] ?? `After ${d} days unused`)))),
    toggle('token-pictures', 'Token pictures', s.settings.loadTokenPictures === true, (on) => set({ loadTokenPictures: on }),
      s.settings.loadTokenPictures ? `On: ${host} is asked for each picture, so it learns which tokens you look at.` : 'Off: no picture is fetched. On, one server learns which tokens you look at.'),
    s.settings.loadTokenPictures ? h('form.box-body', { onsubmit: gateway }, h('div.field', {}, h('label', { for: 'gateway' }, 'Picture server (an IPFS gateway)'),
      h('div.row', {}, h('input.input.num.grow', { id: 'gateway', value: s.settings.ipfsGateway, spellcheck: 'false', autocomplete: 'off' }), h('button.btn', { type: 'submit', id: 'gateway-save' }, 'Save')))) : null);
}

export function settingsTab() {
  const s = ui.state;
  return [
    detailsBox(),
    networkBox(),
    lockBox(),
    passwordBox(),
    walletsBox(),
    privacyBox(),
    box({ title: 'About', id: 'about' },
      row('Version', h('span.mono', { id: 'version' }, s.version)),
      row('Keys', 'Kept in this browser only, encrypted'),
      row('Wallet pages', 'Load nothing from the internet')),
  ];
}
