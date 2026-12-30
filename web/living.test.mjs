// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The living pictures of Help and Contracts (/living-world.mjs, /living.css):
// each one builds and says what it shows to somebody who cannot see it;
// nothing carries an inline style (the site's Content-Security-Policy would
// block it); and the rule that keeps them smooth holds: whatever moves is a
// layer of its own, moved by transform and opacity only, never a part of an
// <svg>.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { CONTRACT_IDS, LINES, PICTURES, beats, contractHtml, livingCss, pictureHtml } from './living-world.mjs';

const css = await readFile(new URL('./living.css', import.meta.url), 'utf8');
const everything = () => [
  ...PICTURES.map((id) => [id, pictureHtml(id)]),
  ...CONTRACT_IDS.map((id) => [`contract ${id}`, contractHtml(id)]),
  ...CONTRACT_IDS.flatMap((id) => [0, 1, 2, 3].map((at) => [`contract ${id} at ${at}`, contractHtml(id, at)])),
];
const tags = (html) => [...html.matchAll(/<([a-zA-Z]+)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*\/?>/g)].map((m) => ({ tag: m[1], attrs: m[2], classes: (/\sclass="([^"]*)"/.exec(m[2])?.[1] ?? '').split(/\s+/).filter(Boolean) }));

test('living.css is what living-world.mjs writes (run node scripts/living-css.mjs after changing a picture)', () => {
  assert.equal(css, livingCss());
});

test('every picture is an image that says what it shows, with no inline style and no script', () => {
  assert.deepEqual([...PICTURES], ['who', 'words', 'paid', 'pay', 'tokens', 'contract', 'safe', 'stake', 'change', 'locked', 'missing', 'practice', 'lost', 'watched']);
  assert.deepEqual([...CONTRACT_IDS], ['sell', 'parts', 'overtime', 'borrow', 'switch', 'auction']);
  const labels = new Set();
  for (const [what, html] of everything()) {
    assert.match(html, /^<div class="lv lv-s(640|320) lv-(play|still)[^"]*" data-d="[\d.]+" role="img" aria-label="[A-Z][^"]{40,}\.">/, `${what}: an image with a sentence for a name`);
    assert.doesNotMatch(html, /\sstyle=|<style|<script|\son\w+=|javascript:/i, `${what}: nothing the Content-Security-Policy refuses`);
    assert.doesNotMatch(html, /undefined|NaN|\bNFTs?\b/, what);
    for (const t of tags(html)) for (const c of t.classes) assert.ok(c === 'lv' || c.startsWith('lv-'), `${what}: class ${c} carries the prefix`);
    labels.add(/aria-label="([^"]*)"/.exec(html)[1]);
  }
  assert.equal(labels.size, PICTURES.length - 1 + CONTRACT_IDS.length, 'each says something of its own (the tour’s contract is “Sell for a price”)');
  assert.equal(pictureHtml('no-such'), '');
  assert.equal(contractHtml('no-such'), '');
  for (const id of CONTRACT_IDS) assert.ok(/aria-label="([^":]+): /.test(contractHtml(id)), `${id}: its name comes first`);
});

test('whatever moves is a layer of its own: nothing is animated inside an <svg>', () => {
  const animated = new Set([...css.matchAll(/(?:^|\})\.(lv-[\w-]+)\{[^}]*animation:/gm)].map((m) => m[1]));
  assert.ok(animated.size > 100, `${animated.size} moving layers`);
  for (const [what, html] of everything()) {
    for (const t of tags(html)) {
      const moves = t.classes.filter((c) => animated.has(c));
      if (moves.length) assert.equal(t.tag, 'div', `${what}: ${moves[0]} moves, so it is a <div> layer, not <${t.tag}>`);
    }
  }
  // …and every layer of a picture that plays is placed and moved by the stylesheet.
  for (const [what, html] of everything()) {
    for (const t of tags(html)) {
      if (!t.classes.includes('lv-mv')) continue;
      const own = t.classes.find((c) => c !== 'lv-mv');
      assert.ok(css.includes(`.${own}{transform:`), `${what}: .${own} is placed`);
      assert.ok(css.includes(`.${own} svg{left:`), `${what}: .${own} has its box`);
    }
  }
});

test('a contract standing still is one flat drawing: no layers, nothing to animate', () => {
  for (const id of CONTRACT_IDS) {
    assert.match(contractHtml(id), /lv-mv/, `${id} plays on layers`);
    const seen = new Set();
    for (const at of [0, 1, 2, 3]) {
      const html = contractHtml(id, at);
      assert.doesNotMatch(html, /lv-mv|lv-am|lv-blink/, `${id} at ${at}`);
      assert.equal((html.match(/<svg/g) ?? []).length, 1, `${id} at ${at}: one drawing`);
      seen.add(html);
    }
    assert.ok(seen.size >= 3, `${id}: its stages look different`);
    assert.equal(contractHtml(id, 9), contractHtml(id, 3), 'a stage past the last is the last');
  }
});

test('living.css: a @keyframes for every name, movement by transform and opacity only', () => {
  const frames = new Map([...css.matchAll(/@keyframes ([\w-]+)\{((?:[^{}]*\{[^{}]*\})*)\}/g)].map((m) => [m[1], m[2]]));
  const used = new Set([...css.matchAll(/animation:\s*([\w-]+)/g)].map((m) => m[1]));
  assert.ok(frames.size > 100, `${frames.size} animations`);
  for (const name of used) assert.ok(frames.has(name), `animation ${name} has its @keyframes`);
  for (const name of frames.keys()) assert.ok(used.has(name), `@keyframes ${name} is used`);
  for (const [name, body] of frames) {
    for (const [, prop] of body.matchAll(/[{;]\s*([a-z-]+)\s*:/g)) assert.ok(['transform', 'opacity', 'animation-timing-function'].includes(prop), `${name} animates ${prop}`);
    const at = [...body.matchAll(/(?:^|\})([\d.,%\s]+)\{/g)].flatMap((m) => m[1].split(',').map((v) => parseFloat(v)));
    for (const v of at) assert.ok(v >= 0 && v <= 100, `${name}: ${v}% is inside the loop`);
  }
  assert.doesNotMatch(css, /\bNFT\b/i);
});

test('the line under a big picture: three lines in step with it, the last one showing when nothing may move', () => {
  for (const id of Object.keys(LINES)) {
    const { lines, dots } = beats(id);
    assert.equal((lines.match(/<span /g) ?? []).length, 3, id);
    assert.equal((dots.match(/<i /g) ?? []).length, 3, id);
    for (const i of [0, 1, 2]) assert.ok(css.includes(`.lv-bt-${id}${i}{opacity:${i === 2 ? 1 : 0};`), `${id}: line ${i + 1}`);
  }
});
