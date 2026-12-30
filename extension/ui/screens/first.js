// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The first screens: choose a password (before any wallet exists), unlock,
// and add a wallet — a new one (12, 15 or 24 words, shown once and three of
// them typed back), one from a phrase or key, one from a backup file, or the
// test wallets. A recovery phrase is never copied anywhere by these screens:
// it is shown, to be written down.

import { box, call, fileButton, h, holdUntil, inTab, notice, openTab, passwordField, row, strengthLine } from '../dom.js';
import { pickPositions, wordsMatch } from '../logic.js';
import { apply, draw, load, random, run, says, ui } from '../app.js';

function steps(names, current) {
  return h('ol.stepper', { 'aria-label': 'Steps' }, names.map((name, i) => h('li', { 'data-state': i < current ? 'done' : undefined, 'aria-current': i === current ? 'step' : undefined }, h('span', {}, name))));
}

const STEPS = ['Password', 'Recovery phrase', 'Name'];

/** A "new password" field that asks the wallet how strong it is as it is typed. */
export function newPasswordField(id, label, { autofocus = false, strengthId = 'strength' } = {}) {
  const line = strengthLine(strengthId);
  let last = 0;
  const typed = async (e) => {
    const password = e.currentTarget.value;
    const mine = (last += 1);
    if (password === '') { line.set(null); return; }
    try {
      const answer = await call('passwordStrength', { password });
      if (mine === last) line.set(answer);
    } catch {
      // The hint is only a hint.
    }
  };
  return h('div.field', {}, h('label', { for: id }, label), h('input.input', { id, type: 'password', autocomplete: 'off', autofocus, oninput: typed }), line.node);
}

/** Step 1 of a new install: the password, before any wallet exists. */
export function passwordScreen() {
  const submit = async (event) => {
    event.preventDefault();
    const password = document.getElementById('new-password').value;
    if (password.length < 8) { ui.error = 'Use a password of at least 8 characters.'; draw(); return; }
    if (password !== document.getElementById('confirm-password').value) { ui.error = 'The two passwords are not the same.'; draw(); return; }
    const state = await run('setPassword', { password }, { button: event.submitter });
    if (state) { ui.focus = true; apply(state); }
  };
  return [
    steps(STEPS, 0),
    h('h1', {}, 'Choose a password'),
    says(),
    box({}, h('form.box-body', { id: 'password-form', onsubmit: submit },
      newPasswordField('new-password', 'Password', { autofocus: true }),
      passwordField('confirm-password', 'Password again'),
      h('div.row.end', {}, h('button.btn.primary', { type: 'submit', id: 'password-next' }, 'Continue')))),
    notice('accent', {}, h('p', {}, 'It locks every key in this browser. A wallet cannot be made without it.'), h('p', {}, 'Cardafin cannot reset it. If you forget it, only a recovery phrase brings a wallet back.')),
  ];
}

export function lockedScreen() {
  const wait = h('span.hint', { id: 'wait', hidden: true });
  const unlock = h('button.btn.primary', { type: 'submit', id: 'unlock-button' }, 'Unlock');
  const submit = async (event) => {
    event.preventDefault();
    ui.error = '';
    unlock.disabled = true;
    try {
      const state = await call('unlock', { password: document.getElementById('pw').value });
      ui.focus = true;
      apply(state);
    } catch (e) {
      ui.error = e?.code === 'TOO_MANY_TRIES' ? 'Too many wrong passwords.' : e?.message ?? 'That did not work.';
      ui.focus = true;
      await load();
    }
  };
  return {
    nodes: [
      h('h1', {}, 'Unlock your wallet'),
      says(),
      box({}, h('form.box-body', { id: 'unlock', onsubmit: submit },
        h('div.field', {}, h('label', { for: 'pw' }, 'Password'), h('input.input', { id: 'pw', type: 'password', autocomplete: 'off', autofocus: true }), wait),
        h('div.row.end', {}, unlock))),
      notice('accent', {}, 'Locked: nothing can be seen or signed until you unlock.'),
    ],
    after: () => holdUntil(ui.state.unlockNotBefore, unlock, wait),
  };
}

// ---- adding a wallet -------------------------------------------------------------------------

export function startFlow(path, { count } = {}) {
  const words = count ?? ui.flow?.count ?? 24;
  ui.flow = { path, step: path === 'create' ? 'words' : path === 'import' ? 'secret' : path, words: null, asked: null, text: '', count: words, type: null, file: null };
  Object.assign(ui, { error: '', said: '', focus: true, form: null, confirm: null });
  draw();
  if (path !== 'create') return;
  run('newPhrase', { words }).then((out) => {
    if (!out || ui.flow?.path !== 'create') return;
    ui.flow.words = out.words;
    ui.flow.asked = pickPositions(out.words.length, random);
    draw();
  });
}

const endFlow = () => { ui.flow = null; ui.error = ''; ui.focus = true; draw(); };

/** An optional passphrase, folded away: most people never open it. Returns { node, read() -> { ok, passphrase } }. */
function passphraseFold(creating) {
  const node = h('details.fold', { id: 'passphrase-fold' },
    h('summary', {}, creating ? 'Add a passphrase (optional)' : 'This phrase has a passphrase'),
    h('div.stack', {},
      h('div.field', {}, h('label', { for: 'passphrase' }, 'Passphrase'), h('input.input', { id: 'passphrase', type: 'password', autocomplete: 'off' })),
      creating ? h('div.field', {}, h('label', { for: 'passphrase2' }, 'Passphrase again'), h('input.input', { id: 'passphrase2', type: 'password', autocomplete: 'off' })) : null,
      notice('warn', {}, creating
        ? 'An extra word that makes a different wallet. Forget it and the money is gone: the words alone will not bring this wallet back.'
        : 'The same words with a different passphrase are a different wallet. A wrong one opens an empty wallet, with no error.')));
  return {
    node,
    read() {
      const passphrase = node.querySelector('#passphrase').value;
      if (creating && passphrase !== node.querySelector('#passphrase2').value) return { ok: false };
      return { ok: true, passphrase: passphrase === '' ? undefined : passphrase };
    },
  };
}

/** Bring a backup file back: choose it (in a full tab, where a file dialog does not close the page), see what it is, give its password. */
export function restoreForm({ onDone, cancel = null }) {
  const f = (ui.p.restore ??= { file: null, name: '', info: null, bad: '' });
  const took = async (text, name) => {
    Object.assign(f, { file: null, info: null, bad: '', name: name ?? '' });
    if (!text) { f.bad = 'That file is too large to be a backup.'; draw(); return; }
    try {
      f.info = await call('backupInfo', { file: text });
      f.file = text;
    } catch (e) {
      f.bad = e?.message ?? 'That is not a cardafin backup.';
    }
    ui.focus = true;
    draw();
  };
  const submit = async (event) => {
    event.preventDefault();
    const out = await run('importBackup', { file: f.file, backupPassword: document.getElementById('backup-password').value }, { button: event.submitter });
    if (out) { delete ui.p.restore; onDone(out); }
  };
  const choose = inTab()
    ? fileButton('Choose the backup file', took, { id: 'backup-file' })
    : h('button.btn', { type: 'button', id: 'backup-open-tab', onclick: () => openTab(ui.state.wallets.length ? 'backup' : 'home', ui.state.wallets.length ? {} : { flow: 'backup' }) }, 'Choose the backup file');
  return [
    box({ title: 'Restore from a backup', id: 'restore' },
      h('div.box-body', {},
        h('div.row', {}, choose, f.name ? h('span.small.muted.clip', { id: 'backup-name' }, f.name) : null),
        inTab() ? null : h('span.hint', {}, 'Opens the wallet in a tab: choosing a file would close this small window.'),
        f.bad ? h('span.err', { id: 'backup-bad' }, f.bad) : null),
      f.info ? [
        row('What it is', `A cardafin backup, format ${f.info.version}`, '', { id: 'backup-info' }),
        row('Locked with', h('span.mono', {}, `${Number(f.info.iterations).toLocaleString('en-US')} rounds`)),
        h('form.box-body', { id: 'restore-form', onsubmit: submit },
          passwordField('backup-password', 'The backup’s password', { autofocus: true, hint: 'The one chosen when the backup was made.' }),
          h('div.row.end', {}, cancel, h('button.btn.primary', { type: 'submit', id: 'restore-go' }, 'Restore'))),
      ] : cancel ? h('div.box-body', {}, h('div.row.end', {}, cancel)) : null),
    notice('accent', {}, 'Wallets already here are left as they are. Labels and the address book are added to what is here.'),
  ];
}

export function addScreen() {
  const s = ui.state;
  const f = ui.flow;
  const first = s.wallets.length === 0;
  const names = first ? STEPS : STEPS.slice(1);
  const at = (n) => (first ? n : n - 1);
  const paths = [['create', 'New wallet'], ['import', 'Phrase or key'], ['backup', 'Backup file'], ...(s.testNetwork ? [['test', 'Test wallets']] : [])];
  const choose = h('div.seg', { role: 'tablist', 'aria-label': 'How to add a wallet' }, paths.map(([id, label]) => h('button', { type: 'button', role: 'tab', id: `path-${id}`, 'aria-selected': String(f.path === id), onclick: () => startFlow(id) }, label)));
  const cancel = first ? null : h('button.btn', { type: 'button', id: 'cancel', onclick: endFlow }, 'Cancel');
  const head = (title, step) => [f.path === 'test' || f.path === 'backup' ? null : steps(names, at(step)), h('h1', {}, title), says()];

  if (f.step === 'test') {
    const missing = s.testWallets.filter((t) => !t.here).length;
    const add = async (event) => {
      const out = await run('addTestWallets', {}, { button: event.currentTarget });
      if (out) { ui.flow = null; ui.tab = 'home'; ui.said = out.added ? `Added ${out.added} test wallets.` : ''; apply(out.state); }
    };
    return [
      h('h1', {}, 'Add a wallet'), says(), choose,
      box({ title: 'Ten test wallets' }, s.testWallets.map((t) => row(t.name, t.here ? 'Here' : `${t.accounts} ${t.accounts === 1 ? 'account' : 'accounts'}`))),
      notice('warn', {}, 'Made-up money, for trying things out. Their recovery phrases are public: never send real money to them.'),
      h('div.row.end', {}, cancel, h('button.btn.primary', { type: 'button', id: 'add-test', disabled: missing === 0, onclick: add }, missing === 0 ? 'All ten are here' : missing === 10 ? 'Add the ten test wallets' : `Add the ${missing} that are missing`)),
    ];
  }

  if (f.step === 'backup') {
    const done = (out) => { ui.flow = null; ui.tab = 'home'; ui.said = `Restored: ${out.added} added${out.skipped ? `, ${out.skipped} already here` : ''}.`; apply(out.state); };
    return [h('h1', {}, 'Add a wallet'), says(), choose, restoreForm({ onDone: done, cancel })];
  }

  if (f.step === 'secret') {
    const found = h('span.hint', { id: 'found' }, 'Nothing pasted yet.');
    const next = h('button.btn.primary', { type: 'submit', id: 'secret-next', disabled: true }, 'Continue');
    let timer;
    const identify = (text) => {
      clearTimeout(timer);
      next.disabled = true;
      timer = setTimeout(async () => {
        if (!text.trim()) { found.className = 'hint'; found.textContent = 'Nothing pasted yet.'; return; }
        try {
          const out = await call('identify', { text });
          f.type = out.type;
          found.className = 'small pos';
          found.textContent = `This is a ${out.label}.`;
          next.disabled = false;
        } catch (error) {
          found.className = 'err';
          found.textContent = error?.message ?? 'This wallet cannot use that.';
        }
      }, 200);
    };
    const submit = (event) => {
      event.preventDefault();
      f.text = document.getElementById('secret').value;
      f.step = 'name';
      ui.error = '';
      ui.focus = true;
      draw();
    };
    queueMicrotask(() => { if (f.text) identify(f.text); });
    return [
      ...head('Add a wallet', 1), choose,
      box({}, h('form.box-body', { id: 'secret-form', onsubmit: submit },
        h('div.field', {}, h('label', { for: 'secret' }, 'Recovery phrase or key'),
          h('textarea.input.num', { id: 'secret', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', autofocus: true, placeholder: '12 to 24 words, a root key, an account key or a signing key', oninput: (e) => identify(e.currentTarget.value) }, f.text),
          found),
        h('div.row.end', {}, cancel, next))),
      notice('accent', {}, 'What you paste stays in this browser, encrypted with your password. It is sent nowhere.'),
    ];
  }

  if (f.step === 'words') {
    const n = f.count;
    const count = h('select.select.auto', { id: 'word-count', 'aria-label': 'How many words', onchange: (e) => startFlow('create', { count: Number(e.currentTarget.value) }) },
      s.phraseLengths.map((len) => h('option', { value: len, selected: len === n }, `${len} words`)));
    return [
      ...head('Write down your recovery phrase', 1), choose,
      f.words ? h('ol.words', { id: 'words' }, f.words.map((word) => h('li', {}, word))) : h('p.muted', {}, `Making ${n} words…`),
      notice('warn', {}, h('p', {}, `These ${n} words are the wallet. Anyone who has them can take everything in it.`), h('p', {}, 'Write them on paper, in order. They are shown once, and are never sent anywhere.')),
      h('div.row.spread', {}, count, h('div.row.end', {}, cancel, h('button.btn.primary', { type: 'button', id: 'words-next', disabled: !f.words, onclick: () => { f.step = 'check'; ui.error = ''; ui.focus = true; draw(); } }, 'I wrote it down'))),
    ];
  }

  if (f.step === 'check') {
    const submit = (event) => {
      event.preventDefault();
      const given = f.asked.map((i) => document.getElementById(`w${i}`).value);
      if (!wordsMatch(f.words, f.asked, given)) { ui.error = 'Those are not the words at those places. Look at your paper again, or go back to the words.'; ui.focus = true; draw(); return; }
      f.step = 'name';
      ui.error = '';
      ui.focus = true;
      draw();
    };
    return [
      ...head('Check your paper', 1),
      box({}, h('form.box-body', { id: 'check-form', onsubmit: submit },
        h('p.muted', {}, 'Type these three words from it.'),
        h('div.three', {}, f.asked.map((i, k) => h('div.field', {}, h('label', { for: `w${i}` }, `Word ${i + 1}`), h('input.input.num', { id: `w${i}`, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', autofocus: k === 0 })))),
        h('div.row.end', {},
          h('button.btn', { type: 'button', id: 'words-back', onclick: () => { f.step = 'words'; ui.error = ''; draw(); } }, 'Back to the words'),
          h('button.btn.primary', { type: 'submit', id: 'check-next' }, 'Continue')))),
    ];
  }

  // The name: the last step of both paths. The wallet exists only after this.
  const creating = f.path === 'create';
  const fold = creating || f.type === 'phrase' ? passphraseFold(creating) : null;
  const submit = async (event) => {
    event.preventDefault();
    const name = document.getElementById('name').value;
    const extra = fold ? fold.read() : { ok: true };
    if (!extra.ok) { ui.error = 'The two passphrases are not the same.'; draw(); return; }
    const out = creating
      ? await run('createWallet', { name, words: f.words, passphrase: extra.passphrase }, { button: event.submitter })
      : await run('importWallet', { name, text: f.text, passphrase: extra.passphrase }, { button: event.submitter });
    if (out) {
      ui.flow = null;
      ui.tab = 'home';
      ui.said = creating ? 'Wallet created.' : 'Wallet added.';
      apply(out.state);
    }
  };
  return [
    ...head('Name the wallet', 2),
    box({}, h('form.box-body', { id: 'name-form', onsubmit: submit },
      h('div.field', {}, h('label', { for: 'name' }, 'Name'), h('input.input', { id: 'name', maxlength: 40, autocomplete: 'off', autofocus: true, placeholder: creating ? 'My wallet' : 'Restored wallet' }), h('span.hint', {}, 'Only you see it. You can change it later.')),
      fold?.node ?? null,
      h('div.row.end', {},
        h('button.btn', { type: 'button', id: 'name-back', onclick: () => { f.step = creating ? 'check' : 'secret'; ui.error = ''; ui.focus = true; draw(); } }, 'Back'),
        h('button.btn.primary', { type: 'submit', id: 'finish' }, creating ? 'Create wallet' : 'Add wallet')))),
  ];
}
