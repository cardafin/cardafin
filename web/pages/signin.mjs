// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /signin: signing in, and signing up.
//
// A profile needs an email, at least one wallet and a username. A new person
// starts with either an email (a code is sent to it) or a wallet (it signs a
// message), and is then walked through what is missing, in that order. Only
// when nothing is missing does the page go on to `?next=` (a path on this
// site) or to the wallets page.
//
// Someone coming back signs in with any one thing they have: the email code,
// a password, a wallet, Google where it is set up; then the authenticator
// app's code if they turned that on.

import { api } from '/api.mjs';
import {
  checkUsername, claimUsername, finishTotp, googleConfig, googleErrorMessage, googleStartUrl, passwordSignIn,
  shortAddress, signOut, startEmail, startEmailLink, usernameRules, verifyEmail, verifyEmailLink,
} from '/auth.mjs';
import { h, fill, toast } from '/kit.mjs';
import { shell } from '/shell.mjs';
import { devConfig } from '/dev-config.mjs';
import { helpLink } from '/help-sheet.mjs';
import { AFTER_SIGN_IN, safeNext } from '/pages/next.mjs';
import { addWallet, signInWithWallet, walletPicker, walletTitle } from '/pages/wallet-pick.mjs';

const NEXT_KEY = 'cardafin:next-after-google';
const RESEND_SECONDS = 30;

const app = await shell('signin', { open: true, slim: true, width: 'column' });
document.body.classList.add('signin');

// ---- where to go afterwards ---------------------------------------------------

const keep = {
  get() { try { return sessionStorage.getItem(NEXT_KEY); } catch { return null; } },
  set(v) { try { v ? sessionStorage.setItem(NEXT_KEY, v) : sessionStorage.removeItem(NEXT_KEY); } catch { /* private window */ } },
};
const params = new URLSearchParams(location.search);
// The round trip to Google comes back to /profile, so the place asked for
// before it is remembered across it (and only across it).
const asked = safeNext(params.get('next'));
const next = (asked === null || asked === '/profile' ? safeNext(keep.get()) : null) ?? asked;

function finished() {
  keep.set(null);
  location.replace(next ?? AFTER_SIGN_IN);
}

// ---- the frame: the slim bar, one calm column, and where you are in it ------------

const account = h('span.signin-who');
const col = h('div.signin-col');
const progress = h('ol.stepper.signin-progress', { 'aria-label': 'The three things a profile needs' });
app.main.append(h('div.view.signin-view', progress, col));

const PROGRESS = [['email', 'Email', 'A code is sent to it'], ['wallet', 'Wallet', 'It signs a message. You can start with it too.'], ['username', 'Name', 'People pay you by it']];
/** done: what the profile has; now: the step on the page ('start' while either of the first two will do). */
function drawProgress({ done = {}, now = 'start' } = {}) {
  fill(progress, PROGRESS.map(([id, title, sub], i) => {
    const state = done[id] ? 'done' : (now === id || (now === 'start' && id === 'email')) ? 'now' : 'later';
    void i;
    return h('li', { 'data-state': state, 'aria-current': state === 'now' ? 'step' : undefined, title: done[id] ? 'Done' : sub }, h('b', title));
  }));
}

const dev = await devConfig();
const devCode = typeof dev?.emailCode === 'string' ? dev.emailCode : null;

function show(...nodes) {
  fill(col, nodes);
  scrollTo(0, 0);
  setTimeout(() => col.querySelector('[data-first]')?.focus(), 0);
}

const sentence = (error) => {
  const text = String(error?.message ?? error);
  return text.charAt(0).toUpperCase() + text.slice(1).replace(/([^.!?])$/, '$1.');
};

/** Run a form's work: the button waits, and what goes wrong shows under the form. */
async function attempt(button, errorEl, fn) {
  errorEl.textContent = '';
  button.disabled = true;
  try {
    return await fn();
  } catch (error) {
    errorEl.textContent = error?.status === 429 ? TOO_MANY : sentence(error);
    return undefined;
  } finally {
    button.disabled = false;
  }
}
const TOO_MANY = 'Too many tries. Wait a minute.';

const emailInput = (id, value = '') => h('input.input', { id, type: 'email', name: 'email', autocomplete: 'email', required: true, placeholder: 'you@example.com', value, 'data-first': true });

/** Six digits: typed, pasted with spaces, or filled in by the browser. The sixth sends the form. */
function codeInput(id, form) {
  const input = h('input.input.num.code', { id, name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', maxlength: 7, placeholder: '000000', required: true, 'data-first': true });
  input.addEventListener('input', () => {
    input.value = input.value.replace(/\D/g, '').slice(0, 6);
    if (input.value.length === 6) form().requestSubmit();
  });
  return input;
}

const devHint = () => (devCode ? h('p.hint', h('span.tag.warn', 'Dev'), ` No email is really sent here. The code is always ${devCode}.`) : null);

// ---- 1. not signed in: choose how -------------------------------------------------

async function chooser({ email = '', notice = null } = {}) {
  fill(account);
  let withPassword = false;
  const error = h('span.err', { role: 'alert' });
  const address = emailInput('email', email);
  const password = h('input.input', { id: 'password', type: 'password', name: 'password', autocomplete: 'current-password' });
  const passwordField = h('div.field', { hidden: true }, h('label', { for: 'password' }, 'Password'), password);
  const submit = h('button.btn.primary', { type: 'submit' }, 'Continue');
  const toggle = h('button.linkbtn', { type: 'button' }, 'Use a password instead');
  toggle.addEventListener('click', () => {
    withPassword = !withPassword;
    passwordField.hidden = !withPassword;
    password.required = withPassword;
    submit.textContent = withPassword ? 'Sign in' : 'Continue';
    toggle.textContent = withPassword ? 'Email me a code instead' : 'Use a password instead';
    error.textContent = '';
    (withPassword && address.value ? password : address).focus();
  });
  const form = h('form.stack',
    h('div.field', h('label', { for: 'email' }, 'Email'), address),
    passwordField,
    error,
    h('div.row.spread', submit, toggle));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const to = address.value.trim();
    if (withPassword) {
      const result = await attempt(submit, error, () => passwordSignIn(to, password.value));
      password.value = '';
      if (result) await afterFirstStep(result);
      return;
    }
    const sent = await attempt(submit, error, () => startEmail(to));
    if (sent) codeStep({ email: to, sentTo: sent.sentTo });
  });

  const google = await googleConfig().then((c) => c.configured).catch(() => false);

  drawProgress();
  show(
    h('h1', 'Sign in or sign up'),
    h('p.muted.lede', 'New or coming back, it starts the same way: with your email, or with your wallet.'),
    notice ? h('p.note.warn', { role: 'alert' }, notice) : null,
    h('section.box',
      h('div.box-body',
        h('h2', 'With your email'),
        h('p.muted', 'We send a 6-digit code to it. No password needed.'),
        form),
      h('div.box-body',
        h('h2', 'With your wallet', helpLink('get-wallet', { about: 'What a wallet is, and how to get one' })),
        h('p.muted', 'Your wallet signs a short message to show it is yours. It is free, and nothing moves.'),
        walletPicker({
          verb: 'Sign in',
          onPick: async (wallet) => { await afterFirstStep(await signInWithWallet(wallet)); },
          // A wallet that signs only a hash of the message (some hardware wallets) cannot sign in by itself.
          onError: (error) => {
            if (error?.status === 429) return h('p.err', TOO_MANY);
            if (error?.details?.reason !== 'hashed-needs-email') return null;
            setTimeout(() => address.focus(), 0);
            return h('p.note.warn', { id: 'hashed-needs-email' }, 'This wallet signs without showing you the message, so it cannot sign in on its own. Sign in with your email, then add the wallet on your profile.');
          },
        })),
      google ? h('div.box-body', h('a.btn.block', { href: googleStartUrl('signin'), onclick: () => keep.set(next) }, 'Continue with Google')) : null),
    h('p.small.muted', 'New here? A profile needs an email, a wallet and a name. Whichever you start with, the next step asks for the other. ',
      h('a', { href: '/help#sign-in' }, 'Why both?')));
}

/** Email code, password or Google checked out: in, or one more step (the authenticator app). */
async function afterFirstStep(result) {
  if (result?.signedIn === false && result.needs === 'totp') return totpStep(result.ticket);
  if (result?.signedIn === false && result.needs === 'email-code') return walletCodeStep(result);
  return route();
}

// ---- a wallet that signed without showing the message: a code by email too --------

function walletCodeStep({ ticket, sentTo }) {
  const error = h('span.err', { role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Sign in');
  let form;
  const code = codeInput('wallet-code', () => form);
  const again = () => chooser();
  form = h('form.stack', { id: 'wallet-code-form' },
    h('div.field', h('label', { for: 'wallet-code' }, 'Code'), code),
    error,
    h('div.row.spread', submit, h('button.linkbtn', { type: 'button', onclick: again }, 'Start again')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const result = await api('/v1/sessions/wallet/code', { method: 'POST', body: { ticket, code: code.value } });
      await afterFirstStep(result);
    } catch (problem) {
      const reason = problem?.details?.reason;
      if (problem?.status === 429) error.textContent = TOO_MANY;
      else if (reason === 'wrong-code') { error.textContent = 'That code is not right.'; code.select(); }
      else if (['too-many-attempts', 'expired', 'used'].includes(reason)) { await chooser({ notice: 'That sign-in ran out. Start again.' }); return; }
      else error.textContent = sentence(problem);
    } finally {
      submit.disabled = false;
    }
  });
  drawProgress({ now: 'wallet' });
  show(
    h('h1', 'Check your email'),
    h('p.muted.lede', 'Your wallet signed in without showing you the message, so we sent a code to ', h('b', sentTo ?? 'your email'), '. Enter it to finish.'),
    h('section.box', h('div.box-body', form, devHint())));
}

// ---- 2. the code from the email ---------------------------------------------------

function codeStep({ email, sentTo }) {
  const error = h('span.err', { role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Verify');
  let form;
  const code = codeInput('code', () => form);
  const resend = h('button.linkbtn', { type: 'button' });
  let timer;
  const cooldown = () => {
    let left = RESEND_SECONDS;
    clearInterval(timer);
    resend.disabled = true;
    resend.textContent = `Send a new code (${left}s)`;
    timer = setInterval(() => {
      left -= 1;
      resend.disabled = left > 0;
      resend.textContent = left > 0 ? `Send a new code (${left}s)` : 'Send a new code';
      if (left <= 0) clearInterval(timer);
    }, 1000);
  };
  resend.addEventListener('click', async () => {
    const sent = await attempt(resend, error, () => startEmail(email));
    if (sent) { cooldown(); toast('A new code is on its way'); }
  });
  form = h('form.stack',
    h('div.field', h('label', { for: 'code' }, 'Code'), code),
    error,
    h('div.row.spread', submit, resend));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const result = await attempt(submit, error, () => verifyEmail(email, code.value));
    if (result) { clearInterval(timer); await afterFirstStep(result); } else code.select();
  });
  cooldown();
  drawProgress({ now: 'email' });
  show(
    h('h1', 'Check your email'),
    h('p.muted.lede', 'We sent a 6-digit code to ', h('b', sentTo), '. It works once, for 10 minutes.'),
    h('section.box', h('div.box-body', form, devHint())),
    h('p', h('button.linkbtn', { type: 'button', onclick: () => { clearInterval(timer); chooser({ email }); } }, 'Use another email')));
}

// ---- 3. the authenticator app, when it is on -----------------------------------------

function totpStep(ticket) {
  let recovery = false;
  const error = h('span.err', { role: 'alert' });
  const submit = h('button.btn.primary', { type: 'submit' }, 'Sign in');
  let form;
  const code = codeInput('totp', () => form);
  const spare = h('input.input.num', { id: 'recovery', name: 'recovery', autocomplete: 'off', spellcheck: false, placeholder: 'xxxxx-xxxxx', hidden: true });
  const label = h('label', { for: 'totp' }, 'Code from your authenticator app');
  const toggle = h('button.linkbtn', { type: 'button' }, 'Use a recovery code');
  toggle.addEventListener('click', () => {
    recovery = !recovery;
    code.hidden = recovery;
    code.required = !recovery;
    spare.hidden = !recovery;
    label.htmlFor = recovery ? 'recovery' : 'totp';
    label.textContent = recovery ? 'One of the recovery codes you saved' : 'Code from your authenticator app';
    toggle.textContent = recovery ? 'Use the app instead' : 'Use a recovery code';
    error.textContent = '';
    (recovery ? spare : code).focus();
  });
  form = h('form.stack', h('div.field', label, code, spare), error, h('div.row.spread', submit, toggle));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const typed = (recovery ? spare : code).value.trim();
    const done = await attempt(submit, error, () => finishTotp(ticket, typed));
    if (done) await route(); else (recovery ? spare : code).select();
  });
  fill(progress);
  show(
    h('h1', 'One more step'),
    h('p.muted.lede', 'This profile asks for a code from your phone too.'),
    h('section.box', h('div.box-body', form)),
    h('p', h('button.linkbtn', { type: 'button', onclick: () => chooser() }, 'Start again')));
}

// ---- 4. signed in, and something is missing: email, wallet, username -----------------

const STEPS = [
  { id: 'email', title: 'Your email', why: 'It signs you in to cardafin, and it is where cardafin tells you about payments. It cannot bring back a wallet or its money: only the wallet’s recovery phrase can.', help: 'sign-in' },
  { id: 'wallet', title: 'Your wallet', why: 'The app that holds your money. It signs a message to show it is yours.', help: 'get-wallet' },
  { id: 'username', title: 'Your username', why: 'What people type to pay you. Every payment to it goes to a new address, so people who pay you cannot see your other payments or your balance.', help: 'receive' },
];

/** Sign out of a profile that was started and not finished, and take it away, so its email or wallet is free again. */
async function startOver(then) {
  try {
    await api('/v1/sessions/abandon', { method: 'POST', body: {} });
  } catch {
    await signOut().catch(() => undefined);
  }
  await then();
}

function emailStep() {
  const box = h('div.stack');
  const ask = () => {
    const error = h('span.err', { role: 'alert' });
    const address = emailInput('new-email');
    const submit = h('button.btn.primary', { type: 'submit' }, 'Send me a code');
    const form = h('form.stack', h('div.field', h('label', { for: 'new-email' }, 'Email'), address), error, h('div', submit));
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const to = address.value.trim();
      const sent = await attempt(submit, error, () => startEmailLink(to));
      if (sent) verify(to, sent.sentTo);
    });
    fill(box, form);
    setTimeout(() => address.focus(), 0);
  };
  const verify = (email, sentTo) => {
    const error = h('div', { role: 'alert' });
    const submit = h('button.btn.primary', { type: 'submit' }, 'Verify');
    let form;
    const code = codeInput('new-email-code', () => form);
    form = h('form.stack',
      h('p', 'We sent a 6-digit code to ', h('b', sentTo), '.'),
      h('div.field', h('label', { for: 'new-email-code' }, 'Code'), code),
      error,
      h('div.row.spread', submit, h('button.linkbtn', { type: 'button', onclick: ask }, 'Use another email')),
      devHint());
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      fill(error);
      submit.disabled = true;
      try {
        await verifyEmailLink(email, code.value);
        await route();
      } catch (problem) {
        if (problem?.details?.reason === 'linked-elsewhere') {
          fill(error, h('div.note.warn.stack',
            h('p', h('b', 'That email already has a profile.'), ' Sign in to it with the email, then add this wallet on its Profile page.'),
            h('div.row',
              h('button.btn.sm.primary', { type: 'button', onclick: () => startOver(() => chooser({ email })) }, 'Sign in with that email'),
              h('button.btn.sm', { type: 'button', onclick: ask }, 'Use another email'))));
        } else {
          fill(error, h('span.err', sentence(problem)));
          code.select();
        }
      } finally {
        submit.disabled = false;
      }
    });
    fill(box, form);
    setTimeout(() => code.focus(), 0);
  };
  ask();
  return box;
}

function walletStep() {
  return walletPicker({
    verb: 'Connect',
    onPick: async (wallet) => { await addWallet(wallet); await route(); },
    onError: (error, wallet) => (error?.details?.reason === 'linked-elsewhere'
      ? h('div.note.warn',
        h('p', h('b', `That ${walletTitle(wallet)} account is already on another profile.`), ' Use another wallet or account here, or sign in to that profile instead.'),
        h('div.row', h('button.btn.sm', { type: 'button', onclick: () => startOver(async () => { await signInWithWallet(wallet).catch(() => undefined); await route(); }) }, 'Sign in with that wallet')))
      : null),
  });
}

function usernameStep() {
  const error = h('span.err', { role: 'alert' });
  const state = h('span.hint', '3 to 30 letters, numbers or underscores. It starts with a letter.');
  const input = h('input.input.grow', { id: 'username', name: 'username', autocomplete: 'username', autocapitalize: 'none', spellcheck: false, maxlength: 30, required: true, placeholder: 'yourname', 'data-first': true });
  const submit = h('button.btn.primary', { type: 'submit', disabled: true }, 'Take this username');
  let seq = 0;
  let timer;
  input.addEventListener('input', () => {
    const value = input.value.trim();
    submit.disabled = true;
    error.textContent = '';
    state.className = 'hint';
    clearTimeout(timer);
    const mine = ++seq;
    if (!Object.values(usernameRules(value)).every(Boolean)) {
      state.textContent = '3 to 30 letters, numbers or underscores. It starts with a letter.';
      return;
    }
    state.textContent = 'Checking…';
    timer = setTimeout(async () => {
      const result = await checkUsername(value).catch(() => null);
      if (mine !== seq) return;
      if (!result) { state.textContent = 'Could not check. Try again.'; return; }
      state.textContent = result.available ? `@${result.username} is free.` : (result.message ?? 'That username is not available.');
      state.className = result.available ? 'hint up' : 'err';
      submit.disabled = !result.available;
    }, 250);
  });
  const form = h('form.stack',
    h('div.field', h('label', { for: 'username' }, 'Username'), h('div.row', h('span.at', '@'), input), state),
    error,
    h('div', submit));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const claimed = await attempt(submit, error, () => claimUsername(input.value.trim()));
    if (claimed) await route();
  });
  return form;
}

function walkthrough(profile) {
  const email = profile.emails[0]?.email;
  const wallet = profile.wallets[0];
  const have = {
    email: email ?? null,
    wallet: wallet ? `${wallet.label ?? 'Wallet'} · ${shortAddress(wallet.rewardAddress, 12, 6)}` : null,
    username: profile.username ? `@${profile.username}` : null,
  };
  const body = { email: emailStep, wallet: walletStep, username: usernameStep };
  const signedInWith = profile.session.signedInWith.kind === 'email' ? email : profile.session.signedInWith.kind === 'wallet' ? 'your wallet' : 'Google';
  const unfinished = profile.needs !== 'username' && !profile.username;

  fill(account, h('button.linkbtn', { type: 'button', onclick: async () => { await signOut().catch(() => undefined); keep.set(null); location.assign('/'); } }, 'Sign out'));
  drawProgress({ done: { email: Boolean(have.email), wallet: Boolean(have.wallet), username: Boolean(have.username) }, now: profile.needs });
  show(
    h('h1', profile.needs === 'username' ? 'One last thing' : 'Finish your profile'),
    h('p.muted.lede', have.email && have.wallet ? 'Step 3 of 3. Choose the name people pay you by.' : have.email ? 'Step 2 of 3. You have the email; next is your wallet.' : 'Step 2 of 3. You have the wallet; next is your email.'),
    h('section.box.signin-steps', STEPS.map((step, i) => {
      const done = Boolean(have[step.id]);
      const now = step.id === profile.needs;
      return h(`div.box-body.signin-step${done ? '.done' : now ? '.now' : '.later'}`,
        h('div.signin-step-head', h('span.signin-n.num', { 'aria-hidden': 'true' }, done ? '\u2713' : String(i + 1)), h('h2', step.title, done ? null : helpLink(step.help, { about: step.title })), done ? h('span.muted.clip', have[step.id]) : null),
        done ? null : h('p.muted', step.why),
        now ? body[step.id]() : null);
    })),
    h('p.small.muted', `Signed in with ${signedInWith}. `,
      unfinished ? [h('button.linkbtn', { type: 'button', onclick: () => startOver(() => chooser()) }, 'Start over'), ' · '] : null, account));
}

// ---- which of these to show ---------------------------------------------------------

async function route() {
  const session = await api('/v1/sessions/current').catch(() => ({ signedIn: false }));
  if (!session.signedIn) return chooser();
  let profile;
  try {
    profile = await api('/v1/profiles/me');
  } catch {
    return chooser();
  }
  if (!profile.needs) return finished();
  return walkthrough(profile);
}

// Back from Google: something to say, or the second step's ticket in the fragment.
const googleError = googleErrorMessage(params.get('error'));
const fragment = new URLSearchParams(location.hash.slice(1));
const ticket = fragment.get('totp') ?? '';
if (params.has('error') || fragment.has('totp')) history.replaceState(null, '', '/signin');

if (/^[A-Za-z0-9_-]{20,100}$/.test(ticket)) totpStep(ticket);
else if (googleError) await chooser({ notice: googleError });
else await route();
