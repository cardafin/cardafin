// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The living pictures of Help and Contracts: one small illustrated world (a
// road, coins and tickets with faces, a wallet, a glass box with a lid) that
// shows how something works instead of saying it. This file only draws: it
// returns markup as text and the stylesheet that moves it. It touches no page,
// so it runs under node too (scripts/living-css.mjs writes /living.css from
// it, and living.test.mjs checks the two agree). /living.mjs puts a picture
// on a page.
//
// How a picture is built, and why it stays smooth on a slow computer:
//   - every thing that moves is its own small layer (a <div> holding a small
//     <svg>) and moves by transform and opacity only, so the browser slides
//     it without drawing the picture again;
//   - nothing is ever animated inside an <svg>;
//   - what never moves is flattened into a few full-size <svg> layers;
//   - lengths are in cqw (a picture is a size container), so it scales with
//     its box and needs no script.
// Each thing is drawn where it ENDS, so with no animation (a device asked
// for less motion) a picture shows its finished state, still.
//
// The site's Content-Security-Policy is `style-src 'self'`: nothing here
// writes a style attribute or a <style>. Position is a class in /living.css.

let css = [];
let done = new Set();
let COLLECT = false; // true only while livingCss() gathers the stylesheet
let STILL = null;    // 0..3 while a contract is drawn standing still at a stage
let W = 640, H = 300, CY = 0, PFX = '', q = 0, blinks = 0;
const n3 = (v) => +(+v).toFixed(3);
const u = (v) => `${n3(v * 100 / W)}cqw`;
function stage(w, h, cy, pfx) { W = w; H = h; CY = cy; PFX = pfx; q = 0; blinks = 0; }

const E = { io: 'ease-in-out', o: 'cubic-bezier(.2,.7,.4,1)', i: 'cubic-bezier(.6,0,.8,.3)', l: 'linear' };
/** A transform. R and S: write rotate() and scale() even when they do nothing, so every keyframe of one animation has the same list and turns by number. */
const tf = (x, y, { r = 0, s = 1, sx = s, sy = s } = {}, k = 1, R = false, S = false) => `translate(${u(x)},${u(y - CY)})${R || r ? ` rotate(${r}deg)` : ''}${S || sx * k !== 1 || sy * k !== 1 ? ` scale(${n3(sx * k)},${n3(sy * k)})` : ''}`;
const BOX = [-36, -66, 72, 76], PB = [-22, -96, 44, 100], WB = [-56, -64, 112, 68];
const boxCss = (sel, b) => `${sel}{left:${u(b[0])};top:${u(b[1])};width:${u(b[2])};height:${u(b[3])}}`;

/** Eyes blink on a layer of their own, so that nothing at all animates inside an <svg>. Returns [the rest, the eyes]. */
function splitEyes(svg) {
  let body = '', eyes = '', inEye = 0, has = false;
  for (const m of svg.matchAll(/<(\/?)([a-zA-Z]+)([^>]*?)>|[^<]+/g)) {
    const [tok, close, name, attrs] = m;
    if (name === 'g' && !close) { if (inEye || /class="eye"/.test(attrs)) { inEye++; has = true; eyes += tok; } else { body += tok; eyes += tok; } }
    else if (name === 'g') { if (inEye) { inEye--; eyes += tok; } else { body += tok; eyes += tok; } }
    else if (inEye) eyes += tok; else body += tok;
  }
  return [body, has ? eyes : ''];
}
function layers(box, inner) {
  const [body, eyes] = splitEyes(inner), vb = box.join(' ');
  // The picture as a whole says what it shows (role="img" and its words); its parts say nothing.
  return `<svg viewBox="${vb}" aria-hidden="true">${body}</svg>${eyes ? `<div class="am blink k${blinks++ % 4}"><svg viewBox="${vb}" aria-hidden="true">${eyes}</svg></div>` : ''}`;
}
/** A mover: [t, x, y, {o,s,sx,sy,r,e}] over `dur` seconds; `base` is the finished still. */
function mv(name, dur, pts, base, inner, { box = BOX, at: [ox, oy] = [0, 0], k = 1 } = {}) {
  if (COLLECT && !done.has(name)) {
    done.add(name);
    const P = (x, y) => [ox + k * x, oy + k * y];
    const [bx, by, bo = {}] = base;
    const all = [...pts.map((p) => p[3] ?? {}), bo];
    const R = all.some((o) => o.r), S = all.some((o) => (o.s ?? 1) !== 1 || o.sx !== undefined || o.sy !== undefined);
    const seen = all.some((o) => (o.o ?? 1) !== 1); // opacity is written only where something fades
    const sorted = [...pts].sort((a, b) => a[0] - b[0]).filter((p, i, list) => i === list.length - 1 || list[i + 1][0] !== p[0]);
    const frames = sorted.map(([t, x, y, o = {}]) => `${n3(t)}%{transform:${tf(...P(x, y), o, k, R, S)}${seen ? `;opacity:${o.o ?? 1}` : ''}${(o.e ?? 'io') === 'io' ? '' : `;animation-timing-function:${E[o.e]}`}}`).join('');
    css.push(`@keyframes lv-${name}{${frames}}`, `.lv-${name}{transform:${tf(...P(bx, by), bo, k, R, S)}${seen ? `;opacity:${bo.o ?? 1}` : ''};animation:lv-${name} ${dur}s ease-in-out infinite both}`, boxCss(`.lv-${name} svg`, box));
  }
  return { L: `<div class="mv ${name}">${layers(box, inner)}</div>` };
}
/** The same thing standing still, as plain SVG. */
function still(x, y, o = {}, inner, [ox, oy] = [0, 0], k = 1) {
  if (o.o === 0) return '';
  const sx = (o.sx ?? o.s ?? 1) * k, sy = (o.sy ?? o.s ?? 1) * k;
  return `<g transform="translate(${n3(ox + k * x)} ${n3(oy + k * y)})${o.r ? ` rotate(${o.r})` : ''}${sx !== 1 || sy !== 1 ? ` scale(${n3(sx)} ${n3(sy)})` : ''}"${o.o !== undefined && o.o < 1 ? ` opacity="${o.o}"` : ''}>${inner}</g>`;
}
/** An actor of a contract: it moves when the picture plays; standing still it is where stage 0..3 has it (null: not there). */
function act(name, dur, pts, stages, inner, opts = {}) {
  if (STILL === null) return mv(name, dur, pts, stages[3] ?? pts.at(-1).slice(1), inner, opts);
  const p = stages[STILL];
  return p ? still(p[0], p[1], p[2], inner, opts.at, opts.k) : '';
}
/** Something alive that stays where it is: its own layer, with an ambient class (sway, bob, spin…). */
function put(x, y, inner, { s = 1, amb = '', box = BOX } = {}) {
  if (STILL !== null) return at(x, y, inner, s);
  const name = `${PFX}-q${q++}`;
  if (COLLECT && !done.has(name)) { done.add(name); css.push(`.lv-${name}{transform:${tf(x, y, { s })}}`, boxCss(`.lv-${name} svg`, box)); }
  return { L: `<div class="mv ${name}">${amb ? `<div class="am ${amb}">` : ''}${layers(box, inner)}${amb ? '</div>' : ''}</div>` };
}
function hop(t0, t1, [x0, y0], [x1, y1], n = 3, h = 14, o = {}) {
  const out = [], d = (t1 - t0) / n;
  for (let k = 0; k < n; k++) {
    const a = k / n, m = (k + .5) / n;
    out.push([t0 + k * d, x0 + (x1 - x0) * a, y0 + (y1 - y0) * a, { ...o, sx: 1.08, sy: .92, e: 'o' }]);
    out.push([t0 + (k + .5) * d, x0 + (x1 - x0) * m, y0 + (y1 - y0) * m - h, { ...o, e: 'i' }]);
  }
  out.push([t1, x1, y1, { ...o }]);
  return out;
}
/** Every class gets the prefix lv-, so nothing here meets a class of the site. */
const pre = (html) => html.replace(/class="([^"]*)"/g, (_, c) => `class="${c.split(/\s+/).filter(Boolean).map((t) => `lv-${t}`).join(' ')}"`);
/** One picture: static runs become <svg> layers, movers stay as they are, in paint order. */
function scene(alt, D, parts, cls = '') {
  let out = '', buf = '';
  const flush = () => { if (buf) { out += `<svg class="lay" viewBox="0 ${CY} ${W} ${H - CY}" aria-hidden="true">${buf}</svg>`; buf = ''; } };
  for (const p of parts.flat(Infinity)) { if (!p) continue; if (typeof p === 'string') buf += p; else { flush(); out += p.L; } }
  flush();
  return `<div class="lv ${pre(`class="s${W} ${STILL === null ? 'play' : 'still'}${cls ? ` ${cls}` : ''}"`).slice(7, -1)}" data-d="${D}" role="img" aria-label="${alt}">${pre(out)}</div>`;
}

// ---- glyphs: each stands with its feet at 0,0 -------------------------------------
const at = (x, y, inner, s = 1) => `<g transform="translate(${x} ${y})${s !== 1 ? ` scale(${s})` : ''}">${inner}</g>`;
const eyes = (y, d = 4, r = 1.7) => `<g class="eye"><ellipse class="k" cx="${-d}" cy="${y}" rx="${r}" ry="${n3(r * 1.25)}"/><ellipse class="k" cx="${d}" cy="${y}" rx="${r}" ry="${n3(r * 1.25)}"/></g>`;
const smile = (y, w = 3) => `<path class="ln thin" d="M${-w} ${y}q${w} ${w} ${w * 2} 0"/>`;
const feet = (d = 5) => `<path class="ln" d="M${-d} -4V0h-2M${d} -4V0h2"/>`;
const coin = ({ r = 14, sleep = false } = {}) => `${feet(n3(r * .36))}<circle class="gold o" cy="${-r - 3}" r="${r}"/><circle class="goldring" cy="${-r - 3}" r="${r - 3.2}"/>${sleep ? `<path class="ln thin" d="M-7 ${-r - 3}q2.5 2.5 5 0M2 ${-r - 3}q2.5 2.5 5 0"/>` : eyes(-r - 5, n3(r * .3), n3(r * .125))}${smile(-r, n3(r * .22))}`;
const ticket = () => `${feet(7)}<path class="blue o" d="M-18 -28h36v7a4 4 0 0 0 0 8v9h-36v-9a4 4 0 0 0 0 -8z"/><path class="wl" d="M9 -26v20" stroke-dasharray="2 3"/><g class="wf" transform="translate(-4 0)">${eyes(-18, 4, 1.8)}</g><path class="wl" d="M-7 -12.5q3 3 6 0"/>`;
const star = () => `${feet(5)}<path class="coral o" d="M0 -36l5 10.5 11.5 1.5 -8.5 8 2.2 11.5 -10.2 -5.6 -10.2 5.6 2.2 -11.5 -8.5 -8 11.5 -1.5z"/>${eyes(-19, 3.6, 1.6)}${smile(-14, 2.6)}`;
const art = () => `${feet(7)}<rect class="paper o" x="-16" y="-37" width="32" height="33" rx="3"/><rect class="sky2" x="-12" y="-33" width="24" height="25"/><path class="green" d="M-12 -8v-7l8 -7 7 6 4 -3 5 4v7z"/><circle class="gold" cx="6" cy="-28" r="3"/>${eyes(-19, 4, 1.6)}${smile(-14, 2.6)}`;
const person = (who) => {
  const p = { maya: ['blue', 'skinA', 'hairA'], ben: ['coral', 'skinB', 'hairB'], kit: ['green', 'skinB', 'hairA'], ola: ['gold', 'skinA', 'hairB'] }[who];
  const hair = who === 'maya' || who === 'ola'
    ? `<circle class="${p[2]} o" cx="0" cy="-83" r="6"/><path class="${p[2]} o" d="M-14 -62c-2 -22 30 -22 28 0c-3 -8 -8 -11 -14 -11s-11 3 -14 11z"/>`
    : `<path class="${p[2]} o" d="M-13 -64c-3 -18 28 -20 27 -1c-4 -2 -6 -6 -7 -8c-5 4 -13 4 -20 9z"/>`;
  return `<path class="ln fat" d="M-6 -18V-1h-3M6 -18V-1h3"/><path class="${p[0]} o" d="M-15 -16c0 -22 3 -33 15 -33s15 11 15 33z"/><circle class="${p[1]} o" cy="-62" r="13"/>${hair}${eyes(-61, 4.5, 1.6)}${smile(-56, 3)}`;
};
const wBack = `<path class="blued o" d="M-46 -60h84a8 8 0 0 1 8 8v42h-92z"/>`;
const wFront = (face = true) => `<rect class="blue o" x="-50" y="-46" width="100" height="46" rx="9"/><path class="wl soft" d="M-43 -39h70" stroke-dasharray="4 4"/><path class="blued o" d="M52 -32h-20a8 8 0 0 0 0 17h20z"/><circle class="gold o" cx="34" cy="-23.5" r="4"/>${face ? `<g transform="translate(-12 0)" class="wf">${eyes(-24, 7, 2.2)}<path class="wl" d="M-4 -16q4 4 8 0"/></g>` : ''}`;
const wallet = (face = true) => wBack + wFront(face);
const MARK = `<path d="M6 -6.2a7.4 7.4 0 1 0 0 9.6" class="m1"/><path d="M2.6 -3.8a3.6 3.6 0 1 0 0 4.8" class="m2"/>`;
const screen = (inside = '') => `<path class="ln fat" d="M0 -22V-2M-24 -1h48"/><rect class="dk o" x="-66" y="-112" width="132" height="90" rx="7"/><rect class="paper" x="-59" y="-92" width="118" height="63" rx="2"/><g transform="translate(-52 -101) scale(.62)">${MARK}</g><text class="t w b" x="-42" y="-98" font-size="9">cardafin</text>${inside}`;
const mailbox = (n) => `<path class="ln fat" d="M0 0V-34"/><path class="white o" d="M-20 -34v-16a14 14 0 0 1 14 -14h12a14 14 0 0 1 14 14v16z"/><path class="ln" d="M-11 -46h16"/>${n ? `<text class="t mu" y="-38" font-size="7.5" text-anchor="middle">${n}</text>` : ''}`;
const signpost = (label, w = 74) => `<path class="ln fat" d="M0 0V-46"/><path class="blue o" d="M${-w / 2} -78h${w - 4}l12 14l-12 14h${-w + 4}z"/><text class="t w b" y="-59" font-size="14" text-anchor="middle">${label}</text>`;
const lock = `<path class="ln fat" d="M-6 -10v-6a6 6 0 0 1 12 0v6"/><rect class="gold o" x="-10" y="-11" width="20" height="16" rx="3"/><circle class="k" cy="-4" r="2"/>`;
const vaultBack = `<rect class="glass" x="-60" y="-86" width="120" height="78"/>`;
const vaultFront = `<path class="shine" d="M-44 -34l28 -42M-34 -28l16 -24"/><path class="blued o" d="M-66 -88h10v80h-10zM56 -88h10v80h-10z"/><rect class="blue o" x="-72" y="-16" width="144" height="16" rx="4"/><circle class="gold" cx="-62" cy="-8" r="2.5"/><circle class="gold" cx="62" cy="-8" r="2.5"/>`;
const vaultLid = `<path class="blue o" d="M-72 -86v-10a12 12 0 0 1 12 -12h120a12 12 0 0 1 12 12v10z"/><rect class="k" x="16" y="-105" width="22" height="4" rx="2"/><circle class="gold" cx="-60" cy="-96" r="2.5"/><g transform="translate(-14 -82) scale(1.15)">${lock}</g>`;
const house = (c = 'coral') => `<rect class="white o" x="-26" y="-40" width="52" height="40"/><path class="${c} o" d="M-34 -38L0 -66L34 -38z"/><rect class="blued o" x="-6" y="-22" width="13" height="22"/><rect class="win o" x="-20" y="-30" width="10" height="10"/><rect class="win o" x="12" y="-30" width="9" height="10"/>`;
const tree = `<path class="ln fat" d="M0 0V-20"/><ellipse class="green o" cy="-34" rx="14" ry="18"/>`;
const millBody = `<path class="white o" d="M-12 0L-7 -58h14L12 0z"/><rect class="blued o" x="-4" y="-16" width="8" height="16"/>`;
const blades = `<path class="paper o" d="M-3 -3h6v-32h-9z M3 -3v6h32v-9z M3 3h-6v32h9z M-3 3v-6h-32v9z"/><circle class="gold o" r="4"/>`;
const mill = (x, y, s) => [at(x, y, millBody, s), put(x, y - 56 * s, blades, { s, amb: 'spin', box: [-38, -38, 76, 76] })];
const check = `<circle class="green o" r="10"/><path class="wl2" d="M-4.5 0l3 3.5l6 -7"/>`;
const tag = (x, y, text, cls = '', mono = false) => { const w = Math.round(text.length * (mono ? 6.5 : 6.7) + 16); return `<g class="tag ${cls}" transform="translate(${x} ${y})"><rect x="${-w / 2}" y="-10" width="${w}" height="20" rx="5"/><text y="4" text-anchor="middle" class="${mono ? 'm' : ''}">${text}</text></g>`; };
const adv = (x, y, text) => tag(x, y, text, 'adv', true);
const say = (x, y, text) => tag(x, y, text);
const CLOUD = 'M-23 12a10 10 0 0 1 3 -19a15 15 0 0 1 28 -4a11 11 0 0 1 15 10a7 7 0 0 1 0 13z';
const cloud = (x, y, s, c, dark = '') => put(x, y, `<path class="cl ${dark}" transform="scale(${s})" d="${CLOUD}"/>`, { amb: `drift ${c}`, box: [-34 * s, -18 * s, 68 * s, 34 * s].map(n3) });

/** Sky, then clouds (layers), then hills and ground. */
function land(g, { road = true, quiet = false, sunAt } = {}) {
  const w = W, h = H;
  const stars = [[.12, .12], [.3, .2], [.47, .08], [.62, .17], [.9, .3], [.2, .32], [.74, .06]].map(([a, b]) => `<circle cx="${n3(a * w)}" cy="${n3(b * h + CY * .6)}" r="1.3"/>`).join('');
  return [
    `<rect class="sky" width="${w}" height="${h}"/><g class="stars">${stars}</g><circle class="sun" cx="${n3(w * (sunAt ?? (quiet ? .09 : .9)))}" cy="${n3(h * (w === 640 ? .24 : .19))}" r="${n3(h * .075)}"/>`,
    quiet ? [] : [cloud(w * .2, h * .24, h / 260, 'c1'), cloud(w * .62, h * .26, h / 330, 'c2')],
    `<path class="hill1" d="M0 ${g - h * .1}q${w * .16} ${-h * .25} ${w * .36} ${-h * .05}t${w * .34} ${-h * .04}t${w * .3} ${h * .02}V${h}H0z"/><path class="hill2" d="M0 ${g - h * .03}q${w * .25} ${-h * .13} ${w * .5} ${-h * .02}t${w * .5} ${-h * .03}V${h}H0z"/><rect class="grass" y="${g - 10}" width="${w}" height="${h - g + 10}"/>`
    + (road ? `<rect class="road" y="${g - 4}" width="${w}" height="${n3(h * .1)}"/><path class="roadline" d="M6 ${n3(g - 4 + h * .05)}H${w}"/>` : ''),
  ];
}

// ---- the six big pictures: 640 by 300, shown from y = 36 ---------------------------------
const G = 236;
const big = {
  who() {
    stage(640, 300, 36, 'who'); const D = 9;
    return scene('A coin hops into your wallet. The cardafin screen beside it shows the coin, but the coin stays in the wallet.', D, [
      land(G), at(560, G - 6, tree), at(66, G - 6, tree, .8),
      [0, 1, 2].map((i) => mv(`who-d${i}`, D, [[0, 250, 196, { o: 0 }], [38 + i * 4, 250, 196, { o: 0 }], [40 + i * 4, 256, 194], [54 + i * 4, 372, 176], [56 + i * 4, 378, 175, { o: 0 }], [100, 378, 175, { o: 0 }]], [285 + i * 30, 189 - i * 5], '<circle class="info" r="4"/>', { box: [-6, -6, 12, 12] })),
      at(190, G, wBack, 1.25), put(170, G - 52, coin(), { amb: 'bob b2' }),
      mv('who-c', D, [...hop(0, 24, [-20, G], [112, G], 4, 16), [30, 160, 118, { r: 180, e: 'i' }], [35, 208, 206, { r: 360 }], [94, 208, 206, { r: 360 }], [98, 208, 224, { r: 360, o: 0 }], [100, 208, 224, { r: 360, o: 0 }]], [208, 206], coin()),
      put(190, G, wFront(), { s: 1.25, box: WB }),
      at(450, G, screen(`<text class="t b" x="-50" y="-74" font-size="10">Your money</text><circle class="gold" cx="-44" cy="-58" r="6"/><circle class="gold" cx="-29" cy="-58" r="6"/><rect class="ln0" x="-50" y="-44" width="70" height="5" rx="2.5"/>`), 1.25),
      mv('who-n', D, [[0, -14, -58, { s: 0 }], [60, -14, -58, { s: 0 }], [64, -14, -58, { s: 1.3 }], [67, -14, -58], [96, -14, -58], [100, -14, -58, { s: 0 }]], [-14, -58], '<circle class="gold" r="6"/>', { at: [450, G], k: 1.25, box: [-8, -8, 16, 16] }),
      say(190, 272, 'Your wallet'), say(450, 272, 'cardafin'), adv(190, 128, 'private keys: only here'), adv(330, 158, 'public keys'), adv(450, 80, 'read only'),
    ]);
  },
  words() {
    stage(640, 300, 36, 'wd'); const D = 11, o = { at: [190, G + 4] }, pen = [], lines = [];
    for (let i = 0; i < 12; i++) {
      const x = -46 + (i % 3) * 33, y = -98 + Math.floor(i / 3) * 17, t = 3 + i * 2.6;
      lines.push(mv(`wd-l${i}`, D, [[0, x, y, { sx: 0, sy: 1 }], [t, x, y, { sx: 0, sy: 1 }], [t + 2.4, x, y], [97, x, y], [100, x, y, { sx: 0, sy: 1 }]], [x, y], '<rect class="wordline" width="25" height="6" rx="3"/>', { ...o, box: [-1, -1, 27, 8] }));
      pen.push([t, x, y + 3], [t + 2.2, x + 25, y + 3]);
    }
    return scene('Words are written on a sheet of paper. The wallet breaks and disappears. The words on the paper bring a new wallet back, with the coins in it.', D, [
      land(G), at(330, G - 6, tree, .7),
      at(190, G + 4, `<path class="paper o" d="M-60 -122h104l16 16v106h-120z"/><path class="ln" d="M44 -122v16h16"/>`), lines,
      mv('wd-pen', D, [[0, 60, -60, { o: 0 }], [2, -46, -95, { o: 0 }], ...pen, [37, 70, -40, { o: 0 }], [100, 70, -40, { o: 0 }]], [70, -20, { o: 0 }], '<path class="gold o" d="M0 0l4 -10l22 -22l7 7l-22 22z"/>', { ...o, box: [-2, -34, 36, 36] }),
      [0, 1, 2].map((i) => mv(`wd-s${i}`, D, [[0, 262, 150, { o: 0, s: .4 }], [58 + i * 2, 262, 150, { o: 0, s: .4 }], [60 + i * 2, 280, 150], [70 + i * 2, 400, 170], [72 + i * 2, 420, 175, { o: 0, s: .4 }], [100, 420, 175, { o: 0, s: .4 }]], [300 + i * 34, 160], '<path class="gold o" d="M0 -8l2.2 5.8l5.8 2.2l-5.8 2.2l-2.2 5.8l-2.2 -5.8l-5.8 -2.2l5.8 -2.2z"/>', { box: [-10, -10, 20, 20] })),
      mv('wd-w', D, [[0, 480, G], [40, 480, G], [42, 474, G, { r: -5 }], [44, 486, G, { r: 6 }], [46, 474, G, { r: -7 }], [51, 480, G + 6, { r: 18, s: .6, o: 0 }], [72, 480, G, { s: .2, o: 0 }], [77, 480, G, { s: 1.12 }], [80, 480, G], [100, 480, G]], [480, G], `<g transform="scale(1.2)">${wBack}<g transform="translate(-14 -34) scale(.85)">${coin()}</g><g transform="translate(14 -34) scale(.85)">${coin()}</g>${wFront()}</g>`, { box: [-66, -80, 132, 84] }),
      say(190, 272, '24 words, on paper'), say(480, 272, 'Your wallet'), adv(190, 90, 'every key comes from these'), adv(480, 118, '12 and 15 words work too'),
    ]);
  },
  paid() {
    stage(640, 300, 36, 'pd'); const D = 10, bx = [410, 490, 570];
    const send = (i) => { const t = 2 + i * 22; return mv(`pd-c${i}`, D, [[0, 84, G - 6, { o: 0, s: .3 }], [t, 84, G - 6, { o: 0, s: .3 }], [t + 2, 108, G], ...hop(t + 3, t + 12, [108, G], [256, G], 4, 15), [t + 16, (256 + bx[i]) / 2, 96, { e: 'i' }], [t + 20, bx[i], G - 66], [t + 22.5, bx[i], G - 36], [t + 23, bx[i], G - 36, { o: 0 }], [100, bx[i], G - 36, { o: 0 }]], [bx[i], G - 36, { o: 0 }], coin()); };
    const flag = (i) => { const t = 24 + i * 22; return mv(`pd-f${i}`, D, [[0, 0, 0, { r: 90 }], [t, 0, 0, { r: 90 }], [t + 2, 0, 0, { r: -12 }], [t + 4, 0, 0], [96, 0, 0], [100, 0, 0, { r: 90 }]], [0, 0], '<path class="coral o" d="M0 0v-16h9v7h-6"/>', { at: [bx[i] + 20, G - 46], box: [-19, -19, 38, 38] }); };
    return scene('Somebody pays the one name @maya three times. Each coin passes the sign and drops into a different mailbox, whose flag goes up.', D, [
      land(G), put(66, G, person('ben'), { amb: 'sway', box: PB }), at(270, G - 8, signpost('@maya', 78)),
      [0, 1, 2].map(send), bx.map((x, i) => at(x, G - 2, mailbox(['7k2q', 'm9xd', '03pf'][i]))), [0, 1, 2].map(flag),
      say(66, 272, 'A friend'), say(270, 272, 'Your name'), say(490, 272, 'A new address each time'), adv(436, 76, 'addr_test1v… · no stake part'), adv(270, 134, 'needs private receiving on'),
    ]);
  },
  pay() {
    stage(640, 300, 36, 'py'); const D = 9;
    return scene('You check the amount and say yes in your wallet. The coin sets off along the road and reaches your friend, who jumps.', D, [
      land(G), at(360, G - 6, tree), at(420, G - 6, tree, .7), put(52, G, person('maya'), { box: PB }),
      at(170, G - 24, `<path class="ln fat" d="M0 24V0"/><rect class="paper o" x="-62" y="-122" width="124" height="124" rx="8"/><path class="dk" d="M-61 -100v-14a7 7 0 0 1 7 -7h108a7 7 0 0 1 7 7v14z"/><text class="t w b" x="-52" y="-106" font-size="10">Your wallet asks</text><text class="t mu" x="-50" y="-82" font-size="11">Pay</text><text class="t b" x="50" y="-82" font-size="12" text-anchor="end">@ben</text><text class="t mu" x="-50" y="-60" font-size="11">You pay</text><text class="t b" x="50" y="-60" font-size="13" text-anchor="end">₳25.17</text><rect class="blue" x="-50" y="-42" width="100" height="28" rx="6"/><text class="t w b" y="-24" font-size="12" text-anchor="middle">Yes, pay</text>`),
      mv('py-ok', D, [[0, 0, -28, { sx: 0, sy: 1, o: 0 }], [17, 0, -28, { sx: 0, sy: 1, o: 0 }], [18, 0, -28], [94, 0, -28], [98, 0, -28, { o: 0 }], [100, 0, -28, { o: 0 }]], [0, -28], '<rect class="green" x="-50" y="-14" width="100" height="28" rx="6"/><path class="wl2" d="M-7 0l5 5.5l10 -11"/>', { at: [170, G - 24], box: [-52, -16, 104, 32] }),
      mv('py-cur', D, [[0, 250, 230, { o: 0 }], [5, 240, 220], [14, 188, 192], [16, 188, 192, { s: .82 }], [18, 188, 192], [24, 236, 216, { o: 0 }], [100, 236, 216, { o: 0 }]], [188, 192, { o: 0 }], '<path class="paper o" d="M0 0v18l4.5 -4l3.5 7l4 -2l-3.5 -7h6z"/>', { box: [-2, -2, 20, 26] }),
      mv('py-c', D, [[0, 200, G - 10, { s: .2, o: 0 }], [19, 200, G - 10, { s: .2, o: 0 }], [22, 246, G], ...hop(23, 60, [246, G], [520, G], 7, 17), [94, 520, G], [98, 520, G, { o: 0 }], [100, 520, G, { o: 0 }]], [520, G], coin()),
      mv('py-b', D, [[0, 570, G], [60, 570, G], [63, 570, G - 18, { e: 'i' }], [66, 570, G, { sx: 1.05, sy: .95 }], [69, 570, G - 9, { e: 'i' }], [72, 570, G], [100, 570, G]], [570, G], person('ben'), { box: PB }),
      mv('py-t', D, [[0, 545, 130, { o: 0, s: .5 }], [62, 545, 130, { o: 0, s: .5 }], [66, 545, 122, { s: 1.1 }], [69, 545, 122], [94, 545, 122], [98, 545, 112, { o: 0 }], [100, 545, 112, { o: 0 }]], [545, 122], tag(0, 0, '+₳25.00', 'good'), { box: [-38, -13, 76, 26] }),
      say(52, 272, 'You'), say(570, 272, 'Your friend'), adv(170, 78, 'signTx · in your wallet'), adv(376, 150, 'fee ≈ ₳0.17 · cannot be undone'),
    ]);
  },
  tokens() {
    stage(640, 300, 36, 'tk'); const D = 10, g = [[150, ticket()], [320, star()], [490, art()]];
    return scene('A ticket, a star and a picture walk along the road. Each one holds a small coin by a string.', D, [
      land(G), at(60, G - 6, tree), at(590, G - 6, tree, .8),
      g.map(([x, t], i) => { const s = i * 3; return mv(`tk-${i}`, D, [[0, x - 560, G], ...hop(2 + s, 34 + s, [x - 560, G], [x, G], 8, 13), [50 + s, x, G], [52 + s, x, G - 14, { e: 'i' }], [54 + s, x, G], ...hop(80 + s, 94 + s, [x, G], [x + 560, G], 8, 13), [100, x + 560, G]], [x, G], `<path class="ln thin" d="M20 -14q16 10 30 0"/><g transform="translate(58 0) scale(.72)">${coin()}</g><g transform="scale(1.35)">${t}</g>`, { box: [-34, -56, 110, 60] }); }),
      say(150, 272, 'A ticket'), say(320, 272, 'Points'), say(490, 272, 'A picture'), adv(202, 150, 'keeps ₳1–1.5 with it'), adv(490, 150, 'policy id = who made it'),
    ]);
  },
  contract: () => contracts.sell(),
};

// The line under each big picture changes with what happens in it: [seconds, [cut %, cut %], three lines].
const BEATS = {
  who: [9, [24, 58], ['A coin arrives.', 'It goes into your wallet, and stays there.', 'cardafin shows your money. It cannot move it.']],
  words: [11, [38, 58], ['Write your 24 words on paper.', 'A wallet can break or get lost.', 'The words bring it back. Nobody can replace them.']],
  paid: [10, [18, 64], ['A friend pays your name.', 'Each payment gets a new address.', 'With private receiving, payers never see your balance.']],
  pay: [9, [16, 58], ['Check who and how much.', 'Nothing moves until you say yes.', 'It is there in about 20 seconds.']],
  tokens: [10, [34, 62], ['A ticket, points, a picture: all tokens.', 'Each keeps a little money with it.', 'Tokens are sent like money.']],
  contract: [12, [26, 50], ['A seller locks a ticket in the box.', 'A buyer pays the price into it.', 'The rule is met, so it swaps by itself.']],
};
/** The three lines of a big picture, in order. */
export const LINES = Object.freeze(Object.fromEntries(Object.entries(BEATS).map(([id, [, , lines]]) => [id, lines])));
/** The lines under a big picture and its three step dots, in step with it. With no animation the last line shows. */
export function beats(id) {
  const [D, [a, b], lines] = BEATS[id];
  const k = [`0%,${a}%{opacity:1}${a + 2}%,100%{opacity:0}`, `0%,${a}%{opacity:0}${a + 2}%,${b}%{opacity:1}${b + 2}%,100%{opacity:0}`, `0%,${b}%{opacity:0}${b + 2}%,98%{opacity:1}100%{opacity:0}`];
  k.forEach((f, i) => { const n = `bt-${id}${i}`; if (COLLECT && !done.has(n)) { done.add(n); css.push(`@keyframes lv-${n}{${f}}`, `.lv-${n}{opacity:${i === 2 ? 1 : 0};animation:lv-${n} ${D}s infinite both}`); } });
  return {
    lines: `<p class="lv-beats">${lines.map((t, i) => `<span class="lv-bt lv-bt-${id}${i}">${t}</span>`).join(' ')}</p>`,
    dots: `<span class="lv-dots" aria-hidden="true">${[0, 1, 2].map((i) => `<b><i class="lv-bt-${id}${i}"></i></b>`).join('')}</span>`,
  };
}

// ---- the small pictures: 320 by 180 ------------------------------------------------
const g2 = 142;
const small = (pfx, alt, D, parts, o) => { stage(320, 180, 0, pfx); return scene(alt, D, [land(g2, { quiet: true, ...o }), parts()]); };
const little = {
  safe: () => small('sf', 'A fishing hook comes down for the paper with your words. A shield stops it and it goes away empty.', 7, () => [
    at(160, g2 + 6, `<path class="paper o" d="M-32 -66h54l10 10v56h-64z"/>${[0, 1, 2, 3, 4, 5].map((i) => `<rect class="wordline" x="${-24 + (i % 2) * 26}" y="${-52 + Math.floor(i / 2) * 14}" width="20" height="5" rx="2.5"/>`).join('')}`),
    mv('sf-h', 7, [[0, 200, -60], [30, 178, 18], [42, 172, 28], [50, 172, 28], [54, 186, 8, { r: -14 }], [66, 230, -70, { r: -24 }], [100, 230, -70]], [222, -28, { r: -20 }], '<path class="ln fat" d="M0 -60V32a9 9 0 0 1 -18 0v-5l6 5"/>', { box: [-22, -64, 28, 110] }),
    mv('sf-s', 7, [[0, 160, 116, { s: 0, o: 0 }], [44, 160, 116, { s: 0, o: 0 }], [50, 160, 108, { s: .95 }], [54, 160, 108, { s: .76 }], [90, 160, 108, { s: .76 }], [95, 160, 108, { s: 0, o: 0 }], [100, 160, 108, { s: 0, o: 0 }]], [160, 108, { s: .76 }], `<path class="blue o" d="M0 -30l26 9v17c0 16 -12 26 -26 32c-14 -6 -26 -16 -26 -32v-17z"/><g class="wf">${eyes(-6, 7, 2.2)}</g><path class="wl" d="M-5 5h10"/>`, { box: [-30, -34, 60, 68] }),
  ]),
  stake: () => small('sk', 'Coins sit in your wallet. A windmill turns beside it, and now and then a small new coin drops into the wallet.', 6, () => [
    mill(238, g2, 1.25), at(96, g2, wBack), put(80, g2 - 28, coin({ r: 12 }), { amb: 'bob' }), put(104, g2 - 28, coin({ r: 12 }), { amb: 'bob b2' }),
    mv('sk-c', 6, [[0, 216, 60, { s: 0, o: 0 }], [20, 216, 60, { s: 0, o: 0 }], [26, 212, 52, { s: .55 }], [44, 160, 22, { s: .55, e: 'i' }], [60, 122, g2 - 30, { s: .55 }], [90, 122, g2 - 30, { s: .55 }], [95, 122, g2 - 20, { s: .55, o: 0 }], [100, 122, g2 - 20, { s: .55, o: 0 }]], [122, g2 - 30, { s: .55 }], coin()),
    put(96, g2, wFront(), { box: WB }), adv(106, 40, '≈ 2–3% a year'), adv(150, 166, '₳2 deposit, given back'),
  ]),
  change: () => small('cg', 'A big coin goes to the shop. The shop keeps a part, and a smaller coin comes back to you.', 8, () => [
    at(262, g2, house(), 1.15), put(48, g2, wallet(), { s: .72, box: WB }),
    mv('cg-b', 8, [[0, 92, g2], [6, 92, g2], ...hop(7, 28, [92, g2], [206, g2], 3, 14), [34, 238, g2 - 6, { s: .2, o: 0 }], [97, 92, g2, { s: .2, o: 0 }], [100, 92, g2]], [206, g2, { o: 0 }], coin({ r: 20 }), { box: [-24, -48, 48, 52] }),
    mv('cg-s', 8, [[0, 238, g2 - 6, { s: .2, o: 0 }], [42, 238, g2 - 6, { s: .2, o: 0 }], [46, 206, g2], ...hop(47, 66, [206, g2], [102, g2], 3, 12), [94, 102, g2], [97, 102, g2, { o: 0 }], [100, 102, g2, { o: 0 }]], [102, g2], coin({ r: 15 })),
    mv('cg-k', 8, [[0, 262, 58, { s: 0, o: 0 }], [36, 262, 58, { s: 0, o: 0 }], [40, 262, 52], [92, 262, 52], [96, 262, 52, { o: 0 }], [100, 262, 52, { o: 0 }]], [262, 52], tag(0, 0, '₳30', 'good'), { box: [-24, -13, 48, 26] }),
    adv(118, 40, '30 + 0.17 + 69.83'), adv(110, 166, 'coins = UTxOs'),
  ]),
  locked: () => small('lk', 'A small coin is tied to a ticket by a string. It walks away a little and the string brings it back.', 5, () => [
    put(196, g2, ticket(), { s: 1.7 }), `<path class="ln thin" d="M166 ${g2 - 24}q-24 14 -48 0"/>`,
    mv('lk-c', 5, [[0, 122, g2], [10, 122, g2], ...hop(12, 40, [122, g2], [100, g2], 3, 9), [48, 98, g2, { r: -10 }], [56, 128, g2, { r: 6 }], [62, 122, g2], [100, 122, g2]], [122, g2], coin()),
    adv(160, 40, 'min-ADA ≈ 1–1.5 per token'),
  ]),
  missing: () => small('ms', 'A row of mailboxes. A magnifying glass passes the empty ones and finds a coin in the last one.', 8, () => [
    [40, 92, 144, 196].map((x) => at(x, g2, `<g class="dim">${mailbox()}</g>`)), at(270, g2, mailbox()),
    mv('ms-c', 8, [[0, 270, g2 - 62, { s: 0, o: 0 }], [62, 270, g2 - 62, { s: 0, o: 0 }], [68, 270, g2 - 76, { e: 'i' }], [73, 270, g2 - 62], [95, 270, g2 - 62], [100, 270, g2 - 62, { s: 0, o: 0 }]], [270, g2 - 62], coin({ r: 12 })),
    mv('ms-g', 8, [[0, 40, 96], [6, 40, 96], [14, 92, 96], [20, 92, 96], [28, 144, 96], [34, 144, 96], [42, 196, 96], [50, 196, 96], [60, 270, 96], [92, 270, 96], [100, 40, 96]], [270, 96], '<circle class="lens" r="21"/><path class="ln fatter" d="M15 15l17 18"/>', { box: [-26, -26, 64, 64] }),
    adv(150, 40, 'gap limit: 20 empty in a row'),
  ]),
  practice: () => small('pr', 'On a small island coins jump for practice. The real Cardano, on the other island, is behind a closed gate.', 2.4, () => [
    `<rect class="water" y="${g2 - 12}" width="320" height="60"/><ellipse class="grass" cx="92" cy="${g2 + 8}" rx="82" ry="22"/><ellipse class="grass" cx="262" cy="${g2 + 6}" rx="50" ry="17"/>`, at(44, g2 + 4, tree, .9),
    [0, 1, 2].map((i) => mv(`pr-${i}`, 2.4, [[0, 0, 0, { sx: 1.1, sy: .9 }], [10 + i * 14, 0, 0, { sx: 1.1, sy: .9, e: 'o' }], [30 + i * 14, 0, -26 - i * 4, { e: 'i' }], [50 + i * 14, 0, 0, { sx: 1.1, sy: .9 }], [100, 0, 0]], [0, 0], coin({ r: 11 }), { at: [82 + i * 32, g2 + 8] })),
    at(262, g2 + 2, house('blue'), .8), `<path class="ln fat" d="M220 ${g2 + 8}v-26M304 ${g2 + 8}v-26"/><path class="coral o" d="M218 ${g2 - 14}h88v8h-88z"/>`,
    say(98, 40, 'Practice money'), say(262, 58, 'Real'), adv(98, 64, 'Preprod · addr_test1…'), adv(256, 36, 'Mainnet'),
  ], { road: false }),
  lost: () => small('ls2', 'A wallet is lost and faded. The coin reaches the sign @maya and turns to the other wallet.', 7, () => [
    at(250, 82, `<g class="dim">${wallet(false)}</g><path class="xx" d="M-14 -38l28 28M14 -38l-28 28"/>`, .74), put(250, g2 + 14, wallet(), { s: .8, box: WB }), at(140, g2, signpost('@maya', 66), .9),
    mv('ls-c', 7, [[0, -16, g2], ...hop(2, 36, [-16, g2], [112, g2], 4, 14), [44, 112, g2], ...hop(46, 62, [112, g2], [198, g2 + 14], 3, 12), [93, 198, g2 + 14], [97, 198, g2 + 14, { o: 0 }], [100, 198, g2 + 14, { o: 0 }]], [198, g2 + 14], coin({ r: 12 })),
    adv(130, 40, 'its phrase restores it'),
  ]),
  watched: () => small('wt', 'An eye looks at a wallet from afar. The wallet signs a note, and a tick appears: now it is yours.', 7, () => [
    put(222, g2, wallet(), { s: 1.05, box: WB }), `<path class="ln thin" stroke-dasharray="3 6" d="M114 92L162 104"/>`, at(74, 92, `<path class="paper o" d="M-34 0q34 -36 68 0q-34 36 -68 0z"/>`),
    mv('wt-e', 7, [[0, -8, 0], [20, 10, 0], [34, 10, 0], [44, -6, 0], [56, 10, 0], [100, 10, 0]], [10, 0], '<circle class="blue o" r="12"/><circle class="k" r="5"/><circle class="paper" cx="4" cy="-4" r="2.5"/>', { at: [74, 92], box: [-14, -14, 28, 28] }),
    mv('wt-ok', 7, [[0, 262, 58, { s: 0, o: 0 }], [60, 262, 58, { s: 0, o: 0 }], [66, 262, 58, { s: 1.8 }], [70, 262, 58, { s: 1.4 }], [93, 262, 58, { s: 1.4 }], [97, 262, 58, { s: 0, o: 0 }], [100, 262, 58, { s: 0, o: 0 }]], [262, 58, { s: 1.4 }], check, { box: [-12, -12, 24, 24] }),
    adv(150, 30, 'signData proves the stake key'),
  ]),
};

// ---- the six contracts: 640 by 300, shown from y = 36 ----------------------------------
// Two people, the contract's glass box between them, and what goes in and out of it.
// A contract plays (no stage), or stands still at stage 0 (before it is made) to 3 (all steps done).
const FL = 221, UP = [0, -56, { r: -4 }], DOWN = [0, 0];
const TICKET = `<g transform="scale(1.2)">${ticket()}</g>`;
const ALT = {
  sell: 'Sell for a price: the seller locks a ticket in a glass box and the lid closes. The buyer drops a coin through the slot. The lid lifts by itself: the ticket goes to the buyer and the coin to the seller.',
  parts: 'Pay in parts: a ticket is locked in the box while the buyer pays the seller one coin after another. With the last coin the lid lifts and the ticket goes to the buyer.',
  overtime: 'Paid over time: the giver puts three coins in the box and the lid closes. Each time the clock goes round, one coin comes out to the receiver.',
  borrow: 'Borrow on a token: the borrower leaves a ticket in the box and gets the lender’s coin. When the coin is paid back, the lid lifts and the ticket returns.',
  switch: 'Dead man’s switch: the owner puts a ticket and a coin in the box. Each time the owner says “still here” the clock starts again. When the owner stays silent and the clock runs out, the lid lifts and both go to the heir.',
  auction: 'Highest bid wins: a ticket waits in the box while three people bid, each more than the last. When the clock has gone round, the highest bid is paid to the seller and the ticket goes to that bidder.',
};
const vlid = (n, D, bx, close, open) => act(`${n}-l`, D, [[0, 0, -56, { r: -4 }], [close, 0, -56, { r: -4 }], [close + 4, 0, 0], [open, 0, 0], [open + 4, 0, -56, { r: 4 }], [100, 0, -56, { r: -4 }]], [UP, DOWN, DOWN, UP], vaultLid, { at: [bx, G + 2], k: 1.15, box: [-76, -112, 152, 46] });
const okay = (n, D, x, t0, t1) => act(`${n}-ok`, D, [[0, x, 92, { s: 0, o: 0 }], [t0, x, 92, { s: 0, o: 0 }], [t0 + 3, x, 92, { s: 1.6 }], [t0 + 6, x, 92, { s: 1.2 }], [t1, x, 92, { s: 1.2 }], [t1 + 3, x, 92, { s: 0, o: 0 }], [100, x, 92, { s: 0, o: 0 }]], [null, null, null, [x, 150, { s: 1.5 }]], check, { box: [-12, -12, 24, 24] });
const jump = (t, x) => [[t, x, G], [t + 3, x, G - 15, { e: 'i' }], [t + 6, x, G, { sx: 1.05, sy: .95 }], [t + 8, x, G]];
const body = (n, D, x, who, jumps = []) => act(n, D, [[0, x, G], ...jumps.flatMap((t) => jump(t, x)), [100, x, G]], [[x, G], [x, G], [x, G], [x, G]], person(who), { box: PB });
/** Along the road, in one arc over the closed box, and on to the other side. */
function over(t, x0, x1, bx = 320, dt = 14) {
  const d = x1 > x0 ? 1 : -1, a = bx - d * 110, b = bx + d * 110;
  return [...hop(t, t + dt * .3, [x0, G], [a, G], 2, 13), [t + dt * .5, bx, 58, { e: 'i' }], [t + dt * .7, b, G, { sx: 1.08, sy: .92 }], ...hop(t + dt * .7 + .6, t + dt, [b, G], [x1, G], 2, 13)];
}
const clockAt = (cx) => [at(cx, G - 6, '<path class="ln fat" d="M0 0V-94"/>'), at(cx, 120, '<circle class="paper o" r="17"/><path class="ln thin" d="M0 -13v3M13 0h-3M0 13v-3M-13 0h3"/>')];
/** The clock's hand: [t, degrees, easing]; `st` is where it points at each stage. */
const hand = (n, D, cx, pts, st) => act(`${n}-h`, D, pts.map(([t, r, e]) => [t, 0, 0, { r, e: e ?? 'l' }]), st.map((r) => [0, 0, { r }]), '<path class="ln fat" d="M0 2V-11"/><circle class="k" r="2.2"/>', { at: [cx, 120], box: [-14, -14, 28, 28] });
function contract(id, D, roles, parts, tags = [[118, 62], [516, 62]]) {
  stage(640, 300, 36, `c${id}`);
  return scene(ALT[id], D, [land(G), parts, roles.map(([x, t]) => say(x, 272, t)),
    // What the kind is, for whoever asked for details. Not on a contract that was made: on the Dev network that one is a stand-in.
    STILL === null ? [adv(...tags[0], 'Plutus V3 script'), adv(...tags[1], 'neither side holds it')] : []], `ct ct-${id}`);
}
const PAIR = (a, b) => [[70, a], [320, 'The contract'], [570, b]];

const kinds = {
  // The seller locks the ticket in; the lid closes. The buyer's coin drops through the slot.
  // The rule is met: the lid lifts by itself and the two cross over.
  sell() {
    const D = 12, n = 'cs';
    return contract('sell', D, PAIR('Seller', 'Buyer'), [
      body(`${n}-a`, D, 70, 'maya', [77]), body(`${n}-b`, D, 570, 'ben', [77]), at(320, G + 2, vaultBack, 1.15),
      act(`${n}-t`, D, [[0, 124, G], [4, 124, G], ...hop(5, 13, [124, G], [212, G], 3, 14), [17, 252, 118, { e: 'i' }], [21, 294, FL], [58, 294, FL], [62, 372, 118, { e: 'i' }], [66, 432, G], ...hop(67, 76, [432, G], [518, G], 3, 14), [93, 518, G], [96, 518, G, { o: 0 }], [97, 124, G, { o: 0 }], [100, 124, G]], [[124, G], [294, FL], [294, FL], [518, G]], TICKET),
      act(`${n}-c`, D, [[0, 518, G], [28, 518, G], ...hop(29, 37, [518, G], [430, G], 3, 14), [41, 372, 92, { e: 'i' }], [44, 350, 112], [48, 350, FL], [58, 350, FL], [62, 270, 118, { e: 'i' }], [66, 212, G], ...hop(67, 76, [212, G], [124, G], 3, 14), [93, 124, G], [96, 124, G, { o: 0 }], [97, 518, G, { o: 0 }], [100, 518, G]], [[518, G], [518, G], [350, FL], [124, G]], coin()),
      at(320, G + 2, vaultFront, 1.15), vlid(n, D, 320, 21, 54), okay(n, D, 320, 49, 86),
    ]);
  },
  // The ticket is locked in. Three coins go from the buyer to the seller, one after another, over the box;
  // a light on the box comes on for each. With the third the lid lifts and the ticket goes to the buyer.
  parts() {
    const D = 14, n = 'cp', xs = [518, 492, 466], xd = [124, 150, 176], px = [300, 320, 340], py = G - 7;
    return contract('parts', D, PAIR('Seller', 'Buyer'), [
      body(`${n}-a`, D, 70, 'maya'), body(`${n}-b`, D, 570, 'ben', [88]), at(320, G + 2, vaultBack, 1.15),
      act(`${n}-t`, D, [[0, 124, G], [2, 124, G], ...hop(3, 11, [124, G], [212, G], 3, 14), [15, 252, 118, { e: 'i' }], [19, 320, FL], [70, 320, FL], [74, 372, 118, { e: 'i' }], [78, 432, G], ...hop(79, 88, [432, G], [518, G], 3, 14), [94, 518, G], [96, 518, G, { o: 0 }], [97, 124, G, { o: 0 }], [100, 124, G]], [[124, G], [320, FL], [320, FL], [518, G]], TICKET),
      [0, 1, 2].map((i) => { const t = 26 + i * 13; return act(`${n}-c${i}`, D, [[0, xs[i], G], [t - 1, xs[i], G], ...over(t, xs[i], xd[i], 320, 12), [94, xd[i], G], [96, xd[i], G, { o: 0 }], [97, xs[i], G, { o: 0 }], [100, xs[i], G]], [[xs[i], G], [xs[i], G], [i === 0 ? xd[i] : xs[i], G], [xd[i], G]], coin()); }),
      at(320, G + 2, vaultFront, 1.15), px.map((x) => `<circle class="pip" cx="${x}" cy="${py}" r="4.5"/>`),
      [0, 1, 2].map((i) => { const t = 38 + i * 13, x = px[i]; return act(`${n}-p${i}`, D, [[0, x, py, { s: 0 }], [t, x, py, { s: 0 }], [t + 2, x, py, { s: 1.5 }], [t + 4, x, py], [94, x, py], [97, x, py, { s: 0 }], [100, x, py, { s: 0 }]], [null, null, i === 0 ? [x, py] : null, [x, py]], '<circle class="gold o" r="4.5"/>', { box: [-6, -6, 12, 12] }); }),
      vlid(n, D, 320, 20, 66), okay(n, D, 320, 65, 90),
    ]);
  },
  // Three coins go into the box and the lid closes. Each time the clock goes round, one comes out
  // through the slot to the receiver.
  overtime() {
    const D = 14, n = 'co', xs = [124, 150, 176], inx = [292, 320, 348], xd = [466, 492, 518], cx = 452;
    return contract('overtime', D, PAIR('Giver', 'Receiver'), [
      body(`${n}-a`, D, 70, 'maya'), body(`${n}-b`, D, 570, 'ben', [89]), clockAt(cx), at(320, G + 2, vaultBack, 1.15),
      [0, 1, 2].map((i) => { const te = 2 + (2 - i) * 5, tl = 44 + (2 - i) * 16; return act(`${n}-c${i}`, D, [[0, xs[i], G], [te - 1, xs[i], G], ...hop(te, te + 5, [xs[i], G], [212, G], 2, 13), [te + 8, 252, 118, { e: 'i' }], [te + 11, inx[i], FL], [tl, inx[i], FL, { e: 'o' }], [tl + 3, 350, 112], [tl + 5, 372, 88, { e: 'i' }], [tl + 8, 432, G], ...hop(tl + 8.5, tl + 13, [432, G], [xd[i], G], 2, 13), [95, xd[i], G], [97, xd[i], G, { o: 0 }], [98, xs[i], G, { o: 0 }], [100, xs[i], G]], [[xs[i], G], [inx[i], FL], i === 2 ? [xd[i], G] : [inx[i], FL], [xd[i], G]], coin()); }),
      at(320, G + 2, vaultFront, 1.15), vlid(n, D, 320, 24, 90),
      hand(n, D, cx, [[0, 0], [30, 0], [44, 360], [46, 360], [60, 720], [62, 720], [76, 1080], [100, 1080]], [0, 0, 120, 0]),
      okay(n, D, 320, 88, 95),
    ]);
  },
  // The ticket is left in the box. The lender's coin goes to the borrower; later it goes back,
  // the lid lifts and the ticket returns.
  borrow() {
    const D = 14, n = 'cb';
    return contract('borrow', D, PAIR('Borrower', 'Lender'), [
      body(`${n}-a`, D, 70, 'maya', [40]), body(`${n}-b`, D, 570, 'ben'), at(320, G + 2, vaultBack, 1.15),
      act(`${n}-t`, D, [[0, 124, G], [2, 124, G], ...hop(3, 11, [124, G], [212, G], 3, 14), [15, 252, 118, { e: 'i' }], [19, 320, FL], [72, 320, FL], [76, 270, 118, { e: 'i' }], [80, 212, G], ...hop(81, 90, [212, G], [124, G], 3, 14), [100, 124, G]], [[124, G], [320, FL], [320, FL], [124, G]], TICKET),
      act(`${n}-c`, D, [[0, 518, G], [25, 518, G], ...over(26, 518, 124, 320, 14), [51, 124, G], ...over(52, 124, 518, 320, 14), [100, 518, G]], [[518, G], [518, G], [124, G], [518, G]], coin()),
      at(320, G + 2, vaultFront, 1.15), vlid(n, D, 320, 20, 68), okay(n, D, 320, 66, 92),
    ]);
  },
  // A ticket and a coin are put in. The clock runs; the owner says "still here" and it starts again, twice.
  // Then the owner is gone, the clock runs out, the lid lifts and both go to the heir.
  switch() {
    const D = 15, n = 'cw', cx = 452;
    return contract('switch', D, PAIR('Owner', 'Heir'), [
      act(`${n}-a`, D, [[0, 70, G], [32, 70, G], [34, 70, G - 15, { e: 'i' }], [36, 70, G], [44, 70, G], [46, 70, G - 15, { e: 'i' }], [48, 70, G], [49, 70, G], ...hop(50, 56, [70, G], [-40, G], 4, 10), [57, -40, G, { o: 0 }], [97, 70, G, { o: 0 }], [100, 70, G]], [[70, G], [70, G], [70, G], [70, G, { o: .35 }]], person('maya'), { box: PB }),
      body(`${n}-b`, D, 570, 'ben', [91]), clockAt(cx), at(320, G + 2, vaultBack, 1.15),
      act(`${n}-t`, D, [[0, 124, G], [1, 124, G], ...hop(2, 10, [124, G], [212, G], 3, 14), [14, 252, 118, { e: 'i' }], [18, 294, FL], [75, 294, FL], [79, 372, 118, { e: 'i' }], [83, 432, G], ...hop(84, 91, [432, G], [480, G], 2, 13), [94, 480, G], [96, 480, G, { o: 0 }], [97, 124, G, { o: 0 }], [100, 124, G]], [[124, G], [294, FL], [294, FL], [480, G]], TICKET),
      act(`${n}-c`, D, [[0, 160, G], [7, 160, G], ...hop(8, 13, [160, G], [212, G], 2, 13), [17, 252, 118, { e: 'i' }], [21, 350, FL], [72, 350, FL], [76, 372, 118, { e: 'i' }], [80, 432, G], ...hop(81, 88, [432, G], [518, G], 3, 13), [94, 518, G], [96, 518, G, { o: 0 }], [97, 160, G, { o: 0 }], [100, 160, G]], [[160, G], [350, FL], [350, FL], [518, G]], coin()),
      at(320, G + 2, vaultFront, 1.15), vlid(n, D, 320, 22, 68),
      hand(n, D, cx, [[0, 0], [26, 0], [33, 230, 'o'], [35, 0], [36, 0], [45, 230, 'o'], [47, 0], [50, 0], [68, 360], [100, 360]], [0, 0, 150, 0]),
      act(`${n}-s`, D, [[0, 70, 112, { s: 0, o: 0 }], [31, 70, 112, { s: 0, o: 0 }], [33, 70, 112, { s: 1.1 }], [38, 70, 112], [40, 70, 112, { s: 0, o: 0 }], [43, 70, 112, { s: 0, o: 0 }], [45, 70, 112, { s: 1.1 }], [50, 70, 112], [52, 70, 112, { s: 0, o: 0 }], [100, 70, 112, { s: 0, o: 0 }]], [null, null, [70, 112], null], tag(0, 0, 'Still here', 'good'), { box: [-46, -13, 92, 26] }),
      okay(n, D, 320, 67, 93),
    ]);
  },
  // The ticket goes in. Three people bid, each more than the last, while the clock goes round.
  // Then the highest bid is paid to the seller and the ticket goes to that bidder.
  auction() {
    const D = 14, n = 'ca', bx = 210, cx = 352, B = [[404, 'kit', '₳10'], [470, 'ola', '₳12'], [580, 'ben', '₳15']], tb = [22, 34, 46];
    const dimmed = (i) => (i < 2 ? { o: .4 } : {});
    return contract('auction', D, [[50, 'Seller'], [bx, 'The contract'], [492, 'Bidders']], [
      body(`${n}-a`, D, 50, 'maya', [77]), B.map(([x, who], i) => body(`${n}-b${i}`, D, x, who, i === 2 ? [tb[i], 89] : [tb[i]])), clockAt(cx), at(bx, G + 2, vaultBack, 1.15),
      act(`${n}-t`, D, [[0, 96, G], [3, 96, G, { e: 'o' }], [7, 140, 112, { e: 'i' }], [11, bx, FL], [74, bx, FL], [78, 262, 118, { e: 'i' }], [82, 322, G], ...hop(83, 91, [322, G], [528, G], 4, 13), [93, 528, G], [96, 528, G, { o: 0 }], [97, 96, G, { o: 0 }], [100, 96, G]], [[96, G], [bx, FL], [bx, FL], [528, G]], TICKET),
      act(`${n}-c`, D, [[0, 528, G, { s: 0, o: 0 }], [54, 528, G, { s: 0, o: 0 }], [56, 528, G], ...hop(57, 65, [528, G], [320, G], 4, 13), [69, bx, 58, { e: 'i' }], [73, 100, G, { sx: 1.08, sy: .92 }], [75, 100, G], [93, 100, G], [96, 100, G, { o: 0 }], [100, 100, G, { s: 0, o: 0 }]], [null, null, null, [100, G]], coin()),
      at(bx, G + 2, vaultFront, 1.15), vlid(n, D, bx, 12, 70),
      hand(n, D, cx, [[0, 0], [16, 0], [54, 360], [100, 360]], [0, 0, 200, 0]),
      B.map(([x, , amount], i) => act(`${n}-g${i}`, D, [[0, x, 112, { s: 0, o: 0 }], [tb[i], x, 112, { s: 0, o: 0 }], [tb[i] + 3, x, 112, { s: 1.15 }], [tb[i] + 5, x, 112], ...(i < 2 ? [[tb[i + 1] + 1, x, 112], [tb[i + 1] + 4, x, 112, { o: .4 }]] : []), [92, x, 112, dimmed(i)], [95, x, 112, { s: 0, o: 0 }], [100, x, 112, { s: 0, o: 0 }]], [null, null, [x, 112, dimmed(i)], [x, 112, dimmed(i)]], tag(0, 0, amount, i === 2 ? 'good' : ''), { box: [-24, -13, 48, 26] })),
      okay(n, D, bx, 54, 90),
    ], [[366, 84], [520, 62]]);
  },
};
export const CONTRACT_IDS = Object.freeze(Object.keys(kinds));
/** A contract's picture as markup: playing (no `at`), or standing still at stage 0 to 3. Empty for a kind there is no picture of. */
export function contractHtml(id, at) {
  if (!kinds[id]) return '';
  STILL = at === undefined || at === null ? null : Math.max(0, Math.min(3, Number(at) || 0));
  try { return kinds[id](); } finally { STILL = null; }
}
const contracts = { sell: () => contractHtml('sell') };

/** The names of the Help pictures. */
export const PICTURES = Object.freeze([...Object.keys(big), ...Object.keys(little)]);
/** A Help picture as markup. Empty for a name there is no picture of. */
export const pictureHtml = (id) => (big[id] ?? little[id])?.() ?? '';

// ---- the stylesheet ---------------------------------------------------------------------
const DAY = '--lv-sky:#DCE8FA;--lv-sky2:#EEF4FD;--lv-h1:#C3D4F0;--lv-h2:#A9C4DD;--lv-gr:#BFDCC4;--lv-road:#8F9AA9;--lv-rl:#FFFFFF;--lv-k:#1F242B;--lv-gold:#F2C14E;--lv-goldd:#A87410;--lv-blue:#3A5BA0;--lv-blued:#2B4680;--lv-coral:#E8836B;--lv-green:#4C9B68;--lv-paper:#FFFFFF;--lv-white:#F6F8FA;--lv-dk:#1F242B;--lv-cl:#FFFFFF;--lv-sun:#FFD979;--lv-win:#FFE9A8;--lv-glass:rgba(255,255,255,.55);--lv-water:#9CC3E8;--lv-ln0:#D0D7DE;--lv-stars:0';
const NIGHT = '--lv-sky:#1D2942;--lv-sky2:#2A3A5C;--lv-h1:#2C3C5E;--lv-h2:#263651;--lv-gr:#2B4A3E;--lv-road:#4C5666;--lv-rl:#8C98A8;--lv-k:#0E1217;--lv-blue:#5B7CC4;--lv-blued:#3F5C9C;--lv-coral:#D9765F;--lv-paper:#EDF1F7;--lv-white:#D5DCE6;--lv-dk:#10141A;--lv-cl:#3A4A6B;--lv-sun:#F1F3F8;--lv-win:#FFD979;--lv-glass:rgba(180,205,245,.18);--lv-water:#27466B;--lv-ln0:#AEB9C7;--lv-stars:.8';
const BASE = `/* SPDX-License-Identifier: Apache-2.0 */
/* Copyright 2026 Ajay George */

/* The living pictures of Help and Contracts. WRITTEN BY scripts/living-css.mjs
   from web/living-world.mjs: change that file and run the script, not this one.
   Everything moves by transform and opacity only, on layers of its own. In the
   dark theme it is night. app.css stops every animation for whoever asked for
   less motion; what is then seen is each picture's finished state. */

.lv{${DAY};position:relative;container-type:inline-size;overflow:hidden;--lv-b:.6cqw}
:root[data-theme="dark"] .lv{${NIGHT}}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]) .lv{${NIGHT}}}
.lv-s640{aspect-ratio:640/264}.lv-s320{aspect-ratio:320/180}
.lv-lay{position:absolute;inset:0;width:100%;height:100%;display:block}
.lv-mv,.lv-am{position:absolute;left:0;top:0;width:0;height:0;transform-origin:0 0;will-change:transform}
.lv-mv svg{position:absolute;overflow:visible;display:block;max-width:none;max-height:none}
.lv text{font-family:var(--font-sans)}
.lv-sky{fill:var(--lv-sky)}.lv-sky2{fill:var(--lv-sky2)}.lv-sun{fill:var(--lv-sun)}.lv-cl{fill:var(--lv-cl)}.lv-hill1{fill:var(--lv-h1)}.lv-hill2{fill:var(--lv-h2)}.lv-grass{fill:var(--lv-gr)}.lv-water{fill:var(--lv-water)}
.lv-stars{fill:#FFFFFF;opacity:var(--lv-stars)}
.lv-road{fill:var(--lv-road)}.lv-roadline{stroke:var(--lv-rl);stroke-width:2.5;stroke-dasharray:14 12;fill:none;opacity:.85}
.lv-o{stroke:var(--lv-k);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}
.lv-ln{fill:none;stroke:var(--lv-k);stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.lv-thin{stroke-width:1.6}.lv-fat{stroke-width:3.4}.lv-fatter{stroke-width:6}
.lv-ln0{fill:var(--lv-ln0)}
.lv-k{fill:#1F242B}.lv-gold{fill:var(--lv-gold)}.lv-goldring{fill:none;stroke:var(--lv-goldd);stroke-width:1.2;opacity:.6}
.lv-blue{fill:var(--lv-blue)}.lv-blued{fill:var(--lv-blued)}.lv-coral{fill:var(--lv-coral)}.lv-green{fill:var(--lv-green)}.lv-paper{fill:var(--lv-paper)}.lv-white{fill:var(--lv-white)}.lv-dk{fill:var(--lv-dk)}.lv-win{fill:var(--lv-win)}
.lv-skinA{fill:#D9A074}.lv-skinB{fill:#F0C9A4}.lv-hairA{fill:#3A2A26}.lv-hairB{fill:#8A4B2C}
.lv-wf .lv-k{fill:#FFFFFF}.lv-wl{fill:none;stroke:#FFFFFF;stroke-width:1.6;stroke-linecap:round}.lv-wl.lv-soft{opacity:.5}.lv-wl2{fill:none;stroke:#FFFFFF;stroke-width:2.8;stroke-linecap:round;stroke-linejoin:round}
.lv-m1,.lv-m2{fill:none;stroke:#9FB4E0;stroke-width:2.6}.lv-m2{stroke:#FFFFFF;stroke-width:2}
.lv-glass{fill:var(--lv-glass)}.lv-shine{fill:none;stroke:#FFFFFF;stroke-width:3;stroke-linecap:round;opacity:.7}
.lv-pip{fill:var(--lv-blued);stroke:#FFFFFF;stroke-width:1.2;opacity:.9}
.lv-lens{fill:rgba(255,255,255,.4);stroke:var(--lv-k);stroke-width:4}.lv-info{fill:var(--lv-blue);stroke:#FFFFFF;stroke-width:1.5}.lv-wordline{fill:#8FA5CF}.lv-xx{fill:none;stroke:#CF222E;stroke-width:6;stroke-linecap:round}.lv-dim{opacity:.45}
.lv-t{fill:#1F2328}.lv-t.lv-mu{fill:#59636E}.lv-t.lv-w{fill:#FFFFFF}.lv-t.lv-b{font-weight:600}
.lv-tag rect{fill:var(--surface);stroke:var(--line)}.lv-tag text{fill:var(--fg);font-size:12px;font-weight:500}.lv-tag .lv-m{font-family:var(--font-mono);font-size:10.5px}
.lv-tag.lv-good rect{fill:#1A7F37;stroke:#1A7F37}.lv-tag.lv-good text{fill:#FFFFFF;font-weight:600}
.lv-tag.lv-adv{opacity:0}.lv-tag.lv-adv rect{fill:#1F242B;stroke:#444C56}.lv-tag.lv-adv text{fill:#FFFFFF}
html[data-details="on"] .lv-tag.lv-adv{opacity:1}
.lv-blink{animation:lv-blink 4.6s infinite}.lv-k1{animation-delay:-1.3s}.lv-k2{animation-delay:-2.9s}.lv-k3{animation-delay:-3.7s}
@keyframes lv-blink{0%,94.5%,98.5%,100%{opacity:1}95.5%,97.5%{opacity:0}}
.lv-bob{animation:lv-bob 2.6s infinite ease-in-out}.lv-b2{animation-delay:-1.1s}
@keyframes lv-bob{0%,100%{transform:none}50%{transform:translateY(calc(var(--lv-b) * -1))}}
.lv-sway{animation:lv-sway 3.4s infinite ease-in-out}
@keyframes lv-sway{0%,100%{transform:rotate(-1.4deg)}50%{transform:rotate(1.4deg)}}
.lv-spin{animation:lv-spin 9s infinite linear}
@keyframes lv-spin{to{transform:rotate(360deg)}}
.lv-drift{animation:lv-drift 26s infinite alternate ease-in-out}.lv-c2{animation-duration:34s;animation-direction:alternate-reverse}
@keyframes lv-drift{from{transform:translateX(-2cqw)}to{transform:translateX(6cqw)}}

/* a picture on a page: its frame, and the small button that stops all of them */
.lv-pic{position:relative;overflow:hidden;min-width:0}
.lv-off *,html.lv-paused .lv-pic *,html.lv-paused .lv-bt,html.lv-paused .lv-dots i{animation-play-state:paused!important}
.lv-pause{position:absolute;right:6px;bottom:6px;width:24px;height:24px;padding:0;display:grid;place-items:center;border:1px solid var(--line);border-radius:var(--radius-md);background:var(--surface);color:var(--fg);cursor:pointer;opacity:0;transition:opacity .15s}
.lv-pause svg{width:12px;height:12px;fill:currentColor;display:block}
.lv-pause .lv-go,html.lv-paused .lv-pause .lv-stop{display:none}
html.lv-paused .lv-pause .lv-go{display:block}
.lv-pic:hover .lv-pause,.lv-pause:focus-visible,html.lv-paused .lv-pause{opacity:1}
@media (hover:none){.lv-pause{opacity:1}}
@media (prefers-reduced-motion:reduce){.lv-pause{display:none}}
/* the line under a picture that changes with it, and its three dots */
.lv-beats{display:grid;margin:0;color:var(--muted)}.lv-bt{grid-area:1/1}
.lv-dots{display:inline-flex;gap:5px;margin-left:auto;padding-top:8px;flex:none}
.lv-dots b{position:relative;width:7px;height:7px;border-radius:50%;background:var(--line)}
.lv-dots i{position:absolute;inset:0;border-radius:50%;background:var(--accent-ui)}
/* in an answer of Help, on its page or in the side sheet */
.help-answer > .lv-pic{border:1px solid var(--line);border-radius:var(--radius-md);max-width:640px}
.help-kind > .lv-pic{border:1px solid var(--line);border-radius:var(--radius-md);max-width:560px}
/* beside a contract's steps */
.px-stage.lv-stage{grid-template-columns:minmax(0,3fr) minmax(0,2fr)}
.px-stage.lv-stage.px-over{grid-template-columns:minmax(0,1fr)}
.px-stage.lv-stage > .lv-pic{border-right:1px solid var(--line-soft);align-self:center}
.px-stage.lv-stage.px-over > .lv-pic{border-right:0;border-bottom:1px solid var(--line-soft)}
@media (max-width:640px){.px-stage.lv-stage{grid-template-columns:minmax(0,1fr)}.px-stage.lv-stage > .lv-pic{border-right:0;border-bottom:1px solid var(--line-soft)}}

/* where each thing is, and how it moves */
`;
/** The whole of /living.css: what every picture shares, then each picture's layers and keyframes. */
export function livingCss() {
  css = []; done = new Set(); COLLECT = true;
  try {
    for (const id of Object.keys(big)) { big[id](); beats(id); }
    for (const id of Object.keys(little)) little[id]();
    for (const id of CONTRACT_IDS) kinds[id]();
  } finally { COLLECT = false; }
  const out = `${BASE}${css.join('\n')}\n`;
  css = []; done = new Set();
  return out;
}
