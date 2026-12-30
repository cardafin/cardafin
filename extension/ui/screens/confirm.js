// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The yes before anything the wallet itself builds is signed: a payment, a
// staking change, a tidy-up. It is drawn by the same function as a website's
// request (ui/view.js), from the wallet's own reading of the transaction it
// built, so "You pay" means the same in both places.
//
// And the two halves of signing where the keys are not: showing a transaction
// as QR codes or a file to carry to the computer that holds the keys, and
// taking back what was carried.

import { box, call, copyButton, fileButton, h, inTab, notice, openTab, qr, row, saveFile, short } from '../dom.js';
import { approvalModel, carried, partsWords } from '../logic.js';
import { requestBody } from '../view.js';
import { cleanup, draw, forget, go, prefs, run, says, ui } from '../app.js';

/** Open the confirm screen for a draft. `back`: what `go()` gets when the person turns back or is done. */
export function review(draft, { back, done = back, kind = draft.kind } = {}) {
  go({ confirm: { draft, back, done, kind, carry: null, sent: null, sig: null } });
}

/** A transaction or a signature as QR codes, one after another, with a file to save instead. */
export function frameShow(frames, { id, filename, what }) {
  let i = 0;
  let playing = frames.length > 1;
  const holder = h('div.qr-wrap.big', { id });
  const count = h('span.small.muted.mono', { id: `${id}-part` });
  const show = () => {
    holder.replaceChildren(qr(frames[i], { class: 'qr big', 'data-frame': frames[i] }, { ecl: 'L', label: `QR code, part ${i + 1} of ${frames.length}` }));
    count.textContent = frames.length > 1 ? `Part ${i + 1} of ${frames.length}` : 'One code';
  };
  const step = (by) => { i = (i + by + frames.length) % frames.length; show(); };
  show();
  const pause = h('button.btn.sm', { type: 'button', onclick: () => { playing = !playing; pause.textContent = playing ? 'Pause' : 'Play'; } }, 'Pause');
  if (frames.length > 1) {
    const timer = setInterval(() => { if (playing) step(1); }, 900);
    cleanup.push(() => clearInterval(timer));
  }
  return [
    holder,
    h('div.item', {}, count,
      h('div.row', {},
        frames.length > 1 ? [h('button.btn.sm', { type: 'button', 'aria-label': 'Previous part', onclick: () => { playing = false; pause.textContent = 'Play'; step(-1); } }, 'Back'), pause, h('button.btn.sm', { type: 'button', 'aria-label': 'Next part', onclick: () => { playing = false; pause.textContent = 'Play'; step(1); } }, 'Next')] : null,
        h('button.btn.sm', { type: 'button', id: `${id}-save`, onclick: () => saveFile(filename, `${frames.join('\n')}\n`) }, 'Save as a file'))),
    h('p.box-note', {}, what),
  ];
}

/** A camera that reads QR codes, where the browser can (a full tab, and a browser with a barcode reader built in). */
function cameraButton(onFrame) {
  if (!inTab() || typeof globalThis.BarcodeDetector !== 'function' || !navigator.mediaDevices?.getUserMedia) return null;
  const video = h('video.cam', { muted: true, playsinline: true, hidden: true });
  let stream = null;
  let timer = null;
  const stop = () => {
    clearInterval(timer);
    for (const track of stream?.getTracks() ?? []) track.stop();
    stream = null;
    video.hidden = true;
    button.textContent = 'Use the camera';
  };
  const start = async () => {
    if (stream) { stop(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch {
      button.textContent = 'The camera is not allowed';
      return;
    }
    video.srcObject = stream;
    video.hidden = false;
    await video.play().catch(() => {});
    button.textContent = 'Stop the camera';
    const detector = new globalThis.BarcodeDetector({ formats: ['qr_code'] });
    timer = setInterval(async () => {
      try {
        for (const code of await detector.detect(video)) if (String(code.rawValue).startsWith('cardafin:')) onFrame(code.rawValue);
      } catch {
        // A frame that could not be read: the next one will be.
      }
    }, 250);
  };
  const button = h('button.btn', { type: 'button', id: 'camera', onclick: start }, 'Use the camera');
  cleanup.push(stop);
  return { button, video };
}

/**
 * Take in what was carried from the other computer: pasted, from a file, or by camera.
 * `take({ frames } | { text })` is called with everything read so far and answers what the wallet said.
 */
export function carryIn({ id, label, hint, take, progress }) {
  const store = (ui.p[`carry-${id}`] ??= { frames: [] });
  const say = h('span.hint', { id: `${id}-progress` }, progress ?? hint);
  const give = async (input) => {
    const got = carried(input);
    let ask = got;
    if (got.frames) {
      for (const f of got.frames) if (!store.frames.includes(f)) store.frames.push(f);
      ask = { frames: store.frames };
    }
    const out = await take(ask);
    if (out?.done === false) { say.textContent = partsWords(out); say.className = 'hint'; return; }
    // Read whole, or refused: what was gathered is let go, so a wrong paste does not spoil the right one after it.
    store.frames.length = 0;
    if (out?.done) delete ui.p[`carry-${id}`];
  };
  const cam = cameraButton((frame) => { if (!store.frames.includes(frame)) give(frame); });
  return h('div.box-body', {},
    h('div.field', {}, h('label', { for: `${id}-text` }, label),
      h('textarea.input.num', { id: `${id}-text`, autocomplete: 'off', spellcheck: 'false', placeholder: 'cardafin:… or hex' }), say),
    cam?.video ?? null,
    h('div.row.end', {},
      cam?.button ?? null,
      inTab()
        ? fileButton('Choose a file', (text) => { if (text) give(text); }, { id: `${id}-file` })
        : h('button.btn', { type: 'button', id: `${id}-tab`, title: 'Choosing a file would close this small window', onclick: () => openTab(ui.tab) }, 'Open in a tab for a file or camera'),
      h('button.btn.primary', { type: 'button', id: `${id}-read`, onclick: () => give(document.getElementById(`${id}-text`).value) }, 'Read it')));
}

function sentScreen(c) {
  const finish = () => { forget(); go({ ...c.done, said: '' }); };
  return [
    h('h1', {}, 'Sent'),
    notice('good', { id: 'sent', role: 'status' }, 'It is on its way. The network takes a moment to show it.'),
    box({}, h('div.item', {}, h('span.muted', {}, 'Transaction'), h('span.addr.grow.clip.at-end', { id: 'txid', title: c.sent.txHash }, short(c.sent.txHash, 14, 10)), copyButton(c.sent.txHash))),
    h('div.row.end', {}, h('button.btn.primary', { type: 'button', id: 'done', autofocus: true, onclick: finish }, 'Done')),
  ];
}

/** The watch-only way: show the transaction to carry away, take the signature back, send. */
function carryScreen(c) {
  const d = c.draft;
  const took = async (ask) => {
    const out = await run('importSignature', { draftId: d.draftId, ...ask });
    if (out?.done) { c.sig = out; ui.said = ''; draw(); }
    return out;
  };
  const submit = async (e) => {
    const out = await run('submitDraft', { draftId: d.draftId }, { button: e.currentTarget });
    if (out) { c.sent = out; ui.focus = true; draw(); }
  };
  return [
    h('h1', {}, 'Sign on another computer'),
    says(),
    box({ title: '1. Carry this to the computer that holds the keys', id: 'carry-out' },
      frameShow(c.carry.frames, { id: 'carry-qr', filename: `cardafin-unsigned-${c.carry.txHash.slice(0, 8)}.txt`, what: 'There, open the wallet, More, "Sign for another computer". It holds no key and no secret: what it shows is what will be on the chain.' })),
    box({ title: '2. Bring the signature back', id: 'carry-back' },
      c.sig?.complete
        ? [h('p.box-body.pos', { id: 'sig-ok' }, 'The signature fits this payment.'), h('div.box-body', {}, h('div.row.end', {}, h('button.btn.primary', { type: 'button', id: 'submit-draft', onclick: submit }, 'Send')))]
        : carryIn({ id: 'sig', label: 'The signature', hint: c.sig ? `${c.sig.missing} more ${c.sig.missing === 1 ? 'signature is' : 'signatures are'} needed.` : 'Paste it, or read its QR codes or its file.', take: took })),
    h('div.row.end', {}, h('button.btn', { type: 'button', id: 'confirm-back', onclick: () => { c.carry = null; c.sig = null; draw(); } }, 'Back')),
  ];
}

/** What a confirm screen draws for the draft in `ui.confirm`. */
export function confirmScreen() {
  const c = ui.confirm;
  const s = ui.state;
  if (c.sent) return sentScreen(c);
  if (c.carry) return carryScreen(c);
  const d = c.draft;
  const m = approvalModel({ kind: 'signTx', origin: '', testNetwork: s.testNetwork, mainnetSending: s.mainnetSending, view: d.view });
  const leave = async () => { await call('discardDraft', { draftId: d.draftId }).catch(() => {}); go(c.back); };
  const yes = async (e) => {
    const out = await run('confirmDraft', { draftId: d.draftId }, { button: e.currentTarget });
    if (out) { c.sent = out; ui.focus = true; draw(); }
  };
  const carry = async (e) => {
    const out = await run('exportDraft', { draftId: d.draftId }, { button: e.currentTarget });
    if (out) { c.carry = out; ui.focus = true; draw(); }
  };
  const canSend = d.canSign && m.canApprove;
  return [
    h('h1', { id: 'title' }, m.title),
    says(),
    requestBody(m),
    d.watchOnly ? notice('accent', { id: 'watch-say' }, 'This wallet is watch-only: it holds no key. Carry the payment to the computer that does, sign it there, and bring the signature back.') : null,
    prefs.details ? box({ id: 'draft-detail' },
      row('Coins spent', h('span.mono', {}, String((d.inputs ?? []).length))),
      row('Transaction', h('span.addr', { title: d.txHash }, short(d.txHash, 14, 10)))) : null,
    h('div.row.end', {},
      h('button.btn', { type: 'button', id: 'confirm-back', onclick: leave }, 'Back'),
      d.watchOnly || (prefs.details && c.kind === 'send') ? h(`button.btn${d.watchOnly ? '.primary' : ''}`, { type: 'button', id: 'carry', onclick: carry }, 'Sign on another computer') : null,
      canSend ? h(`button.btn.${m.risky ? 'danger.fill' : 'primary'}`, { type: 'button', id: 'confirm', onclick: yes }, m.action) : null),
  ];
}
