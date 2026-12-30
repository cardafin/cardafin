#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Measure the contrast of every text-on-ground pair of web/app.css, light and
// dark (WCAG 2.1): 4.5:1 for text, 3:1 for large text and for lines that
// carry meaning (the edge of a field, a switch, a dot, a drawing's lines).
//   node e2e/contrast.mjs          prints every pair; exits 1 if one is under its floor

import { readFileSync } from 'node:fs';
import process from 'node:process';

const css = readFileSync(new URL('../web/app.css', import.meta.url), 'utf8');
const block = (start) => { const i = css.indexOf(start); return css.slice(i, css.indexOf('}', i)); };
const tokens = (text) => Object.fromEntries([...text.matchAll(/(--[\w-]+):\s*(#[0-9A-Fa-f]{6})\b/g)].map((m) => [m[1], m[2]]));
const light = tokens(block(':root {'));
const dark = { ...light, ...tokens(block(':root[data-theme="dark"] {')) };

const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// [what is drawn, what it is drawn on, floor, where it is used]
const TEXT = 4.5, UI = 3;
const PAIRS = [
  ['--fg', '--bg', TEXT, 'text on the page'], ['--fg', '--surface', TEXT, 'text in a box'], ['--fg', '--surface-2', TEXT, 'text on a box header'],
  ['--fg', '--accent-tint', TEXT, 'text on a selected row, the short answer'], ['--fg', '--btn', TEXT, 'a button'], ['--fg', '--btn-hover', TEXT, 'a button, hovered'],
  ['--muted', '--bg', TEXT, 'quiet text on the page'], ['--muted', '--surface', TEXT, 'quiet text in a box'], ['--muted', '--surface-2', TEXT, 'quiet text on a box header'],
  ['--muted', '--accent-tint', TEXT, 'quiet text on a selected row'],
  ['--link', '--bg', TEXT, 'a link on the page'], ['--link', '--surface', TEXT, 'a link in a box'], ['--link', '--surface-2', TEXT, 'a link on a box header'], ['--link', '--accent-tint', TEXT, 'a link or blue pill on the blue ground'],
  ['--link', '--btn-hover', TEXT, 'a quiet button, hovered'], ['--link-hover', '--surface', TEXT, 'a link, hovered'],
  ['--on-accent', '--accent', TEXT, 'the primary button'], ['--on-accent', '--accent-hover', TEXT, 'the primary button, hovered'],
  ['--pos', '--surface', TEXT, 'money in'], ['--pos', '--surface-2', TEXT, 'money in, on a header'], ['--pos', '--pos-soft', TEXT, 'the green pill and notice'],
  ['--fg', '--pos-soft', TEXT, 'text of the green notice'],
  ['--warn-fg', '--warn-bg', TEXT, 'the amber pill and notice'],
  ['--neg', '--surface', TEXT, 'an error under a field'], ['--neg', '--neg-soft', TEXT, 'the red pill and notice'], ['--neg', '--btn', TEXT, 'a danger button'],
  ['--mark-fg', '--mark-bg', TEXT, 'a token mark, an avatar'],
  ['--dk-fg', '--dk', TEXT, 'the rail, “You pay”'], ['--dk-soft', '--dk', TEXT, 'a place in the rail'], ['--dk-soft', '--dk-2', TEXT, 'a place in the rail, hovered'],
  ['--dk-muted', '--dk', TEXT, 'quiet text in the rail'], ['--dk-muted', '--dk-2', TEXT, 'quiet text on the network button'], ['--dk-fg', '--dk-2', TEXT, 'the network button'],
  // large text and lines that carry meaning
  ['--line-strong', '--surface', UI, 'the edge of a field, a switch that is off, a box in a drawing'], ['--line-strong', '--surface-2', UI, 'the edge of the search field'],
  ['--line-strong', '--bg', UI, 'the edge of a field on the page'],
  ['--accent-ui', '--surface', UI, 'a switch that is on, the mark of the selected row, a tab'], ['--accent-ui', '--accent-tint', UI, 'the mark of the selected row, on its blue ground'], ['--accent-line', '--surface', UI, 'the focus ring'], ['--accent-line', '--bg', UI, 'the focus ring on the page'],
  ['--accent-line', '--surface-2', UI, 'the focus ring on a header'], ['--dk-accent', '--dk', UI, 'the focus ring in the rail'],
  ['--link', '--surface-2', UI, 'the active path of a drawing'], ['--muted', '--surface-2', UI, 'an arrow of a drawing'],
  ['--warn-dot', '--surface', UI, 'the amber dot'], ['--warn-dot', '--warn-bg', UI, 'the edge of a warning box in a drawing'], ['--pos', '--surface', UI, 'the green dot'], ['--neg', '--surface-2', UI, 'the × of a drawing'],
  ['--dk-pos', '--dk', UI, 'the block dot in the rail'], ['--dk-warn', '--dk-2', UI, 'the test network dot'],
];
// Colours written straight into app.css, on the token they sit on.
const FIXED = [
  ['#FFFFFF', '--accent', TEXT, 'the ADA mark, a step number'], ['#FFFFFF', '--dk', TEXT, 'white on the rail'], ['#A9C1F5', '--dk', TEXT, 'a link on a dark panel'],
  ['#FFA198', '--dk', TEXT, 'an error on a dark panel'], ['#FFFFFF', '#A40E26', TEXT, 'the red toast'],
];

let bad = 0;
for (const [name, set] of [['light', light], ['dark', dark]]) {
  console.log(`\n${name}`);
  const hover = name === 'light' ? ['#FFFFFF', '--neg', TEXT, 'a danger button, hovered'] : ['#1C2128', '--neg', TEXT, 'a danger button, hovered'];
  for (const [fg, bg, floor, where] of [...PAIRS, ...FIXED, hover]) {
    const a = set[fg] ?? fg, b = set[bg] ?? bg;
    const r = ratio(a, b);
    const ok = r >= floor;
    if (!ok) bad += 1;
    console.log(`${ok ? '  ok ' : ' LOW '} ${r.toFixed(2).padStart(5)}  (needs ${floor})  ${fg} ${a} on ${bg} ${b}  ${where}`);
  }
}
console.log(bad ? `\n${bad} under their floor` : '\nall at or over their floor');
process.exit(bad ? 1 : 0);
