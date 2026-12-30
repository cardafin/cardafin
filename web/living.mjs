// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A living picture on a page. /living-world.mjs draws them (markup as text,
// and /living.css, which moves them); this puts one on a page: as an
// element, with its stylesheet loaded, standing still while it is off the
// screen, and with a small button that stops them all.
//
//   livingPicture('who')                 a Help picture (PICTURES names them)
//   storyOf('who')                       { lines, dots }: the line under a big picture that changes with it
//   contractFilm('sell')                 a contract, playing
//   contractFilm('sell', { at: 2 })      the same, standing still at a stage (0 to 3)
//   stageFilm('sell', { at, ended })     a contract's picture with its three steps beside it
//
// Only Help and Contracts use these. The other pages stay quiet on purpose.

import { h } from './kit.mjs';
import { CONTRACT_IDS, PICTURES, beats, contractHtml, pictureHtml } from './living-world.mjs';
import { stageSteps } from './pictures.mjs';

export { CONTRACT_IDS, PICTURES };

const KEY = 'cardafin:pictures';
const stored = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
if (typeof document !== 'undefined' && stored() === 'still') document.documentElement.classList.add('lv-paused');

/** Markup of /living-world.mjs (ours, never anything a person typed) as an element. */
function element(html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  return t.content.firstElementChild;
}

/** /living.css, once: a page that shows pictures links it itself; the Help sheet may open on any page. */
function styled() {
  if (document.querySelector('link[href="/living.css"]')) return;
  document.head.append(h('link', { rel: 'stylesheet', href: '/living.css' }));
}

let seen;
/** A picture nobody sees costs nothing: while `el` is off the screen, what is in it stands still. */
export function quietOffScreen(el) {
  if (typeof IntersectionObserver === 'undefined') return el;
  seen ??= new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle('lv-off', !e.isIntersecting); }, { rootMargin: '120px' });
  seen.observe(el);
  return el;
}

const paused = () => document.documentElement.classList.contains('lv-paused');
function setPaused(on) {
  document.documentElement.classList.toggle('lv-paused', on);
  try { if (on) localStorage.setItem(KEY, 'still'); else localStorage.removeItem(KEY); } catch { /* a private window */ }
  for (const b of document.querySelectorAll('.lv-pause')) mark(b);
}
function mark(button) {
  const on = paused();
  button.setAttribute('aria-pressed', String(on));
  button.title = on ? 'Play the pictures' : 'Pause the pictures';
  return button;
}
/** The small button on a picture: it stops, or starts again, every picture, and that is remembered. */
function pauseButton() {
  const icon = (cls, d) => { const svg = element(`<svg class="${cls}" viewBox="0 0 12 12" aria-hidden="true"><path d="${d}"></path></svg>`); return svg; };
  return mark(h('button.lv-pause', { type: 'button', 'aria-label': 'Pause the pictures', onclick: (e) => { e.preventDefault(); e.stopPropagation(); setPaused(!paused()); } },
    icon('lv-stop', 'M2.5 1.5h2.5v9H2.5zM7 1.5h2.5v9H7z'), icon('lv-go', 'M3 1.5l7 4.5-7 4.5z')));
}

/** A picture in its frame. One that plays gets the pause button and stands still off the screen. */
function framed(html, watch = true) {
  if (!html) return null;
  styled();
  const picture = element(html);
  const plays = picture.classList.contains('lv-play');
  const frame = h('div.lv-pic', picture, plays ? pauseButton() : null);
  return plays && watch ? quietOffScreen(frame) : frame;
}

/**
 * A Help picture by name; null when there is none of that name.
 * `watch: false` when what holds it is watched instead (quietOffScreen), so
 * that the picture and the line under it stop and start together.
 */
export const livingPicture = (id, { watch = true } = {}) => framed(pictureHtml(id), watch);

/** The line under a big picture, changing with what happens in it, and its three dots. */
export function storyOf(id) {
  const { lines, dots } = beats(id);
  return { lines: element(lines), dots: element(dots) };
}

/** A contract's picture: playing, or (with `at`, 0 to 3) standing still at that stage. Null for a kind there is no picture of. */
export const contractFilm = (id, { at } = {}) => framed(contractHtml(id, at));

/** A contract's picture with its three steps beside it: playing (no `at`), or standing where a contract is. */
export function stageFilm(id, { at, ended = false } = {}) {
  const picture = contractFilm(id, { at });
  if (!picture) return null;
  return h('figure.px-stage.lv-stage', { dataset: { kind: id, at: at ?? 'play', ended: String(ended) } }, picture, stageSteps(id, { at, ended }));
}
