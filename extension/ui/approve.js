// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The approval window. The background opens one per request and treats
// closing it as "no". What it shows comes from the background (lib/explain.js
// turns the request into words there), never from the page that asked, so
// what is read here is what will be signed; ui/logic.js `approvalModel` only
// decides where each part of that goes. If the wallet is locked, the password
// comes first: nothing about the request is shown until then.
//
// The yes button is made switched off. It comes alive only when the request
// has been on screen, in a window that has the focus, for as long as the
// model says (`readyAfterMs`); the background refuses an earlier yes too
// (TOO_SOON), and then the request is simply drawn again.

import { box, call, h, holdUntil, net, notice, passwordField, slimbar, tag } from './dom.js';
import { STILL_WAITING, approvalModel, approveReady, mayHaveInbox, mayShareKeys } from './logic.js';
import { requestBody } from './view.js';

const app = document.getElementById('app');
const id = new URLSearchParams(location.search).get('id');
let error = '';
let stopHold = () => {};
/** The yes button of the request on screen, and since when it has been drawn in a focused window (null: no focus). */
const yes = { button: null, since: null, readyAfterMs: 600 };

// Keeps the background worker alive while this window is open.
chrome.runtime.connect({ name: 'approval' });

/** The page is drawn for 380 by 600. The background can only give the window's outer size; the frame's share is known here. */
const PAGE = { width: 380, height: 600 };
async function fitWindow(tries = 6) {
  try {
    const win = await chrome.windows.getCurrent();
    if (win.type !== 'popup') return;
    // How much of the window is frame (a title bar). Until the window has settled this reads as nothing: look again.
    const frame = { width: window.outerWidth - window.innerWidth, height: window.outerHeight - window.innerHeight };
    if (frame.height < 0 || frame.width < 0) return;
    if (window.innerWidth === PAGE.width && window.innerHeight === PAGE.height) return;
    const width = PAGE.width + frame.width;
    const height = Math.min(PAGE.height + frame.height, window.screen?.availHeight || 10_000);
    if (win.width !== width || win.height !== height) await chrome.windows.update(win.id, { width, height });
    if (tries > 1) setTimeout(() => fitWindow(tries - 1), 120);
  } catch {
    // A window that cannot be sized is still a window: the page scrolls.
  }
}
window.addEventListener('load', () => fitWindow());

function refreshYes() {
  if (!yes.button?.isConnected) return;
  yes.button.disabled = !approveReady({ focused: document.hasFocus(), since: yes.since, now: Date.now(), readyAfterMs: yes.readyAfterMs });
}
window.addEventListener('blur', () => { yes.since = null; refreshYes(); });
window.addEventListener('focus', () => { yes.since = Date.now(); refreshYes(); });
setInterval(refreshYes, 100);

function frame(request, body, foot, queue) {
  stopHold();
  app.replaceChildren(
    slimbar(queue ? h('span.queue', { id: 'queue', title: 'Requests waiting for your answer' }, queue) : null, net(request)),
    // (It scrolls when a request is long, so the keyboard can reach it: arrows and Page Down scroll what has the focus.)
    h('main.body', { tabindex: '0' }, body),
    h('footer.answers', {}, h('p.err', { id: 'error', role: 'alert', hidden: !error }, error), foot));
}

function over(message, tone = 'accent') {
  yes.button = null;
  stopHold();
  app.replaceChildren(
    slimbar(),
    h('main.body', {}, h('h1', {}, 'This request is over'), notice(tone, { id: 'over' }, message)),
    h('footer.answers', {}, h('span'), h('div.row', {}, h('button.btn', { type: 'button', id: 'close', onclick: () => window.close() }, 'Close'))));
}

async function answer(approve, extra = {}) {
  if (approve && yes.button && !approveReady({ focused: document.hasFocus(), since: yes.since, now: Date.now(), readyAfterMs: yes.readyAfterMs })) return;
  for (const button of app.querySelectorAll('button')) button.disabled = true;
  yes.button = null;
  try {
    await call('answer', { id, approve, ...extra });
    window.close();
  } catch (e) {
    if (STILL_WAITING.has(e?.code)) {
      // Still there: locked meanwhile, or answered too quickly to have been read. Draw it again.
      error = e.code === 'TOO_SOON' ? 'That was quick. Read it, then answer.' : '';
      await show();
      return;
    }
    over(e?.message ?? 'This request could not be finished.', 'warn');
  }
}

const from = (site, origin) => h('p.from', {}, 'Request from ', h('span.mono', { id: 'origin', title: origin }, site));

function lockedView(request) {
  const model = approvalModel(request);
  const wait = h('span.hint', { id: 'wait', hidden: true });
  const unlock = h('button.btn.primary', { type: 'submit', form: 'unlock', id: 'unlock-button' }, 'Unlock');
  const submit = async (event) => {
    event.preventDefault();
    unlock.disabled = true;
    try {
      await call('unlock', { password: document.getElementById('pw').value });
      error = '';
    } catch (e) {
      error = e?.code === 'TOO_MANY_TRIES' ? 'Too many wrong passwords.' : e?.message ?? 'That did not work.';
    }
    await show();
  };
  frame(request,
    [
      h('div.top', {}, from(model.site, request.origin), h('h1', {}, 'Unlock your wallet')),
      box({}, h('form.box-body', { id: 'unlock', onsubmit: submit }, passwordField('pw', 'Password'), wait)),
      notice('accent', { id: 'locked-say' }, h('p', {}, 'This site asks to use your wallet, and it is locked. Unlock to see what it asks.'), h('p', {}, 'Unlocking approves nothing, and tells the site nothing.')),
    ],
    h('div.row', {}, h('button.btn', { type: 'button', id: 'reject', onclick: () => answer(false) }, 'Not now'), unlock),
    model.queue);
  stopHold = holdUntil(request.unlockNotBefore, unlock, wait);
  document.getElementById('pw').focus();
}

/**
 * The connect window's own choices: what the site may do, an account of its own, "Private payments" (one receiving
 * account's public key), and — folded away under "More choices" — every account's keys.
 */
function connectChoices(m) {
  const chosen = { level: m.access?.chosen ?? 'sign', fresh: false, share: m.shareKeys?.checked === true, inbox: m.inbox?.checked === true };
  const boxes = {};
  const sync = () => {
    if (boxes.share) boxes.share.hidden = !mayShareKeys(chosen);
    if (boxes.inbox) boxes.inbox.hidden = !mayHaveInbox(chosen);
    if (boxes.more) boxes.more.hidden = [...boxes.more.querySelectorAll(':scope > .stack > *')].every((el) => el.hidden);
  };
  const hint = h('p.box-note', { id: 'access-hint' }, m.access?.choices.find((c) => c.id === chosen.level)?.hint ?? '');
  const access = m.access ? box({ title: 'What it may do', id: 'access' },
    m.access.choices.map((c) => h('label.item.radio', {},
      h('input', { type: 'radio', name: 'level', id: `level-${c.id}`, value: c.id, checked: c.id === chosen.level, onchange: () => { chosen.level = c.id; hint.textContent = c.hint; sync(); } }),
      h('span.grow', {}, c.label))),
    hint) : null;
  const tick = (id, model, key) => box({}, h('div.box-body', {}, h('label.check.start', {},
    h('input', { type: 'checkbox', id, checked: chosen[key], onchange: (e) => { chosen[key] = e.currentTarget.checked; sync(); } }),
    h('span.stack.tight', {}, h('span', {}, model.label), h('span.muted.small', {}, model.hint)))));
  const fresh = m.freshAccount ? tick('fresh-account', m.freshAccount, 'fresh') : null;
  if (m.inbox) boxes.inbox = tick('inbox', m.inbox, 'inbox');
  if (m.shareKeys) boxes.share = tick('share-keys', m.shareKeys, 'share');
  const folded = [m.inbox?.advanced ? boxes.inbox : null, m.shareKeys?.advanced ? boxes.share : null].filter(Boolean);
  if (folded.length) boxes.more = h('details.fold', { id: 'more-choices' }, h('summary', {}, 'More choices'), h('div.stack', {}, folded));
  sync();
  return {
    nodes: [access, m.inbox && !m.inbox.advanced ? boxes.inbox : null, fresh, m.shareKeys && !m.shareKeys.advanced ? boxes.share : null, boxes.more ?? null],
    answer: () => ({ level: m.access ? chosen.level : undefined, freshAccount: chosen.fresh, shareKeys: chosen.share && mayShareKeys(chosen), inbox: chosen.inbox && mayHaveInbox(chosen) }),
  };
}

function requestView(request) {
  const m = approvalModel(request);
  const connect = request.kind === 'connect' && m.canApprove ? connectChoices(m) : null;
  // A request to share keys that is not a connect (accountKeys) has only the tick box.
  let share = null;
  const lone = !connect && m.shareKeys ? box({}, h('div.box-body', {}, h('label.check.start', {}, (share = h('input', { type: 'checkbox', id: 'share-keys', checked: m.shareKeys.checked })), h('span.stack.tight', {}, h('span', {}, m.shareKeys.label), h('span.muted.small', {}, m.shareKeys.hint))))) : null;
  const body = [
    h('div.top', {}, from(m.site, request.origin),
      h('h1', { id: 'title' }, m.title),
      m.siteMarks.length ? h('div.marks', { id: 'site-marks' }, m.siteMarks.map((x) => tag(x.text, x.tone === 'warn' ? 'bad' : ''))) : null,
      m.lead ? h('p.lead', { id: 'lead' }, m.lead) : null),
    requestBody(m, [connect?.nodes ?? null, lone]),
  ];
  yes.button = m.canApprove
    ? h(`button.btn.${m.risky ? 'danger.fill' : 'primary'}`, { type: 'button', id: 'approve', disabled: true, onclick: () => answer(true, connect ? connect.answer() : { shareKeys: Boolean(share?.checked) }) }, m.action)
    : null;
  yes.readyAfterMs = m.readyAfterMs;
  yes.since = document.hasFocus() ? Date.now() : null;
  frame(request, body,
    h('div.row', {}, h('button.btn', { type: 'button', id: 'reject', onclick: () => answer(false) }, m.canApprove ? 'Not now' : 'Close'), yes.button),
    m.queue);
}

async function show() {
  let request;
  try {
    request = await call('approval', { id });
  } catch (e) {
    over(e?.code === 'NOT_FOUND' ? 'It was answered, or the site took it back. Nothing more to do here.' : e?.message ?? 'It is no longer waiting.');
    return;
  }
  if (request.locked) lockedView(request);
  else if (request.kind === 'unlock') {
    // "Unlock" asked of a wallet that is already unlocked needs no second press: it is done.
    yes.button = null;
    await answer(true);
  } else requestView(request);
}

show();
