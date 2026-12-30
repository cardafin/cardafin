// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The small "?" at a point of confusion. It opens the matching Help answer in
// a sheet at the side, over the page, so the person does not lose their
// place (what they typed stays where it is). Help itself is loaded only when
// somebody asks.
//
//   helpLink('send')                              a round "?"
//   helpLink('phrase', { text: 'What is that?' }) the words, as a link

import { h, sheet } from './kit.mjs';

let open; // the sheet that is showing, if any

/** Open the answer `id` (an id or older anchor of /pages/help.mjs) in the side sheet. */
export async function openHelp(id) {
  const { answer, topicFor } = await import('./pages/help.mjs');
  const topic = topicFor(id);
  if (!topic) { location.href = '/help'; return; }
  open?.close();
  const body = answer(topic, { level: null, inSheet: true });
  // A link to another answer opens it here; the page underneath stays as it is.
  body.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="/help#"]');
    if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    e.preventDefault();
    openHelp(a.getAttribute('href').slice('/help#'.length));
  });
  const mine = sheet({
    title: topic.q,
    body: [body],
    foot: [
      h('a.btn', { href: `/help#${topic.id}`, target: '_blank', rel: 'noopener' }, 'Open in Help'),
      h('button.btn.primary', { type: 'button', onclick: () => mine.close() }, 'Back to what I was doing'),
    ],
    onClose: () => { document.removeEventListener('keydown', keys, true); if (open === mine) open = undefined; },
  });
  // Over another window (adding a wallet): Escape and Tab are this sheet's alone, so the window underneath stays open.
  const keys = (e) => {
    if (!mine.el.isConnected) { document.removeEventListener('keydown', keys, true); return; }
    if (e.key === 'Escape') { e.stopImmediatePropagation(); e.preventDefault(); mine.close(); return; }
    if (e.key !== 'Tab') return;
    e.stopImmediatePropagation();
    const stops = [...mine.el.querySelectorAll('a[href], button:not([disabled]), summary')].filter((n) => n.offsetParent !== null);
    const first = stops[0], last = stops.at(-1);
    if (!mine.el.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
    else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };
  document.addEventListener('keydown', keys, true);
  mine.el.classList.add('help-sheet');
  mine.el.dataset.topic = topic.id;
  open = mine;
}

/** The "?" (or, with `text`, a link in words) that opens the answer `id`. `about` says what it explains, for a screen reader. */
export function helpLink(id, { text, about } = {}) {
  const label = about ?? text ?? 'What is this?';
  const onclick = (e) => { e.preventDefault(); e.stopPropagation(); openHelp(id); };
  return text
    ? h('button.linkbtn.help-ask', { type: 'button', dataset: { help: id }, onclick }, text)
    : h('button.info.help-mark', { type: 'button', dataset: { help: id }, 'aria-label': `Help: ${label}`, title: label, onclick }, '?');
}
