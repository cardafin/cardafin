// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The pictures of the site: what something is, drawn, where a paragraph used
// to explain it. Every picture is built here from one small set of glyphs
// (an ADA tile, a token tile, a person, the contract's box with its lock, a
// clock), so they read as one family, and styled in /pictures.css, where the
// movement is too (@keyframes; nothing is styled or timed from here).
//
//   appDemo()                          cardafin itself, signed in, small: Home, Tokens, Contracts in turn
//   walletsJoin()                      several wallets under one @name
//   addressFan()                       one @name, a new address for every payment
//   keysPicture()                      cardafin, your wallet and Cardano: where the money goes
//   tokensPicture()                    a coin and three tokens
//   contractPicture(id, { at, small }) one of the six contracts; `at` absent: it plays
//   stageDiagram(id, { at, ended })    the same picture standing still at a stage, with its steps
//   contractStage(contract)            where a contract that was made is: { at, ended }
//
// How a picture moves. Each thing is drawn where it ENDS, and its class in
// pictures.css carries it there from where it starts. So with no animation
// (a device asked for less motion; app.css turns them all off) a picture
// shows its finished state, still. A picture that is off the screen is paused.
//
// The site's Content-Security-Policy is `style-src 'self'`: nothing here
// writes a style attribute. Geometry is SVG attributes; colour is a class.

import { h } from './kit.mjs';

const NS = 'http://www.w3.org/2000/svg';

/** An SVG element: s('rect', { x: 1, class: 'px-box' }, …children). Attributes only, never `style`. */
function s(tag, attrs, ...kids) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs ?? {})) if (v !== undefined && v !== null && v !== false) n.setAttribute(k, String(v));
  for (const kid of kids.flat(Infinity)) {
    if (kid === undefined || kid === null || kid === false) continue;
    n.append(typeof kid === 'string' || typeof kid === 'number' ? document.createTextNode(String(kid)) : kid);
  }
  return n;
}

const round = (v) => Math.round(v * 100) / 100;
const place = (x, y, ...kids) => s('g', { transform: `translate(${x} ${y})` }, kids);
/** Something that moves: put where it ends; `cls` (pictures.css) brings it there. */
const mover = (cls, [x, y], ...glyph) => s('g', { transform: `translate(${x} ${y})` }, s('g', { class: `px-a ${cls}` }, glyph));

// ---- the glyphs --------------------------------------------------------------------------

/** ADA: a blue tile with ₳, as the site marks it everywhere. */
const ada = () => s('g', { class: 'px-tile px-ada' }, s('rect', { x: -9, y: -9, width: 18, height: 18, rx: 4 }), s('text', { y: 4 }, '₳'));
/** A token: a slate tile with a diamond. */
const token = () => s('g', { class: 'px-tile px-tok' }, s('rect', { x: -9, y: -9, width: 18, height: 18, rx: 4 }), s('path', { d: 'M0 -4.5L4.5 0L0 4.5L-4.5 0Z' }));
/** A person: round, with an initial, and what they are under it. */
const person = (x, y, initial, label) => s('g', { class: 'px-person', transform: `translate(${x} ${y})` },
  s('circle', { r: 12 }), s('text', { class: 'px-initial', y: 4 }, initial), label ? s('text', { class: 'px-lbl', y: 29 }, label) : null);
/** A lock. `shackle` is a class for its bow (one that opens it). */
const lock = (shackle = '') => s('g', { class: 'px-lock' },
  s('path', { class: `px-shackle ${shackle}`.trim(), d: 'M-3.5 -3V-6a3.5 3.5 0 0 1 7 0V-3' }), s('rect', { x: -6, y: -3.5, width: 12, height: 9, rx: 2 }));
const clock = (x, y) => s('g', { class: 'px-clock', transform: `translate(${x} ${y})` }, s('circle', { r: 6.5 }), s('path', { d: 'M0 -3.5V0H3' }));
const paper = () => s('g', { class: 'px-paper' }, s('path', { d: 'M-6 -8H2L6 -4V8H-6Z' }), s('path', { d: 'M2 -8V-4H6M-3 0H3M-3 3.5H3' }));
/** The mark of cardafin, for a dark strip. */
const mark = () => s('svg', { class: 'wd-mark', viewBox: '4 4 18 18', 'aria-hidden': 'true' },
  s('path', { d: 'M19 8.2a7.4 7.4 0 1 0 0 9.6', fill: 'none', stroke: '#9FB4E0', 'stroke-width': 2.6 }),
  s('path', { d: 'M15.6 10.6a3.6 3.6 0 1 0 0 4.8', fill: 'none', stroke: '#FFFFFF', 'stroke-width': 2 }));
const check = (cls = 'px-check') => s('svg', { class: cls, viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: 'M3.6 8.4l2.9 2.9 5.9-6.4' }));

/**
 * A straight way from one point to another, with something travelling on it.
 * Inside, the way is always 100 long and lies along x, whatever its length
 * and direction on the page: so one @keyframes moves a thing along any of
 * them. What travels is turned and sized back, so it stays upright.
 */
function leg([x1, y1], [x2, y2], cls, { glyph, head = false, dot = false } = {}) {
  const dx = x2 - x1, dy = y2 - y1;
  const k = Math.hypot(dx, dy) / 100;
  const a = round(Math.atan2(dy, dx) * 180 / Math.PI);
  const back = `scale(${round(1 / k)}) rotate(${-a})`;
  return s('g', { class: `px-leg ${cls}`, transform: `translate(${x1} ${y1}) rotate(${a}) scale(${round(k)})` },
    s('path', { class: 'px-a px-leg-line', d: 'M0 0H100' }),
    head ? s('path', { class: 'px-leg-head', transform: `translate(100 0) scale(${round(1 / k)})`, d: 'M0 0L-7 -3.5L-7 3.5Z' }) : null,
    dot ? s('circle', { class: 'px-a px-leg-go px-leg-dot', r: round(3.5 / k) }) : null,
    glyph ? s('g', { class: 'px-a px-leg-go' }, s('g', { transform: back }, glyph)) : null);
}

// ---- a picture on the page ---------------------------------------------------------------

/** Pause what is off the screen: an animation nobody sees should cost nothing. */
function watch(el) {
  if (typeof IntersectionObserver === 'undefined') return el;
  const seen = new IntersectionObserver((entries) => { for (const e of entries) e.target.classList.toggle('px-paused', !e.isIntersecting); }, { rootMargin: '80px' });
  seen.observe(el);
  return el;
}

// ---- the contracts -----------------------------------------------------------------------

/** The six contracts: their names, the steps of each in a few words, and what its picture shows, in one sentence. */
export const CONTRACTS = Object.freeze({
  sell: { title: 'Sell for a price', steps: ['Token goes in', 'A buyer pays', 'Token and money swap'], alt: 'Sell for a price: a token waits in the contract; the buyer’s money goes in, and the token goes to the buyer as the money goes to the seller.' },
  parts: { title: 'Pay in parts', steps: ['Token is locked', 'Parts are paid', 'Token is released'], alt: 'Pay in parts: a token is locked in the contract while the buyer pays part after part; with the last part it goes to the buyer.' },
  overtime: { title: 'Paid over time', steps: ['Money is set aside', 'A part comes due', 'All is taken'], alt: 'Paid over time: money is set aside in the contract, and a part of it goes to the receiver at each date.' },
  borrow: { title: 'Borrow on a token', steps: ['Token is left', 'Money is lent', 'Paid back, token returns'], alt: 'Borrow on a token: the borrower leaves a token in the contract and gets the lender’s money; when it is paid back, the token returns.' },
  switch: { title: 'Dead man’s switch', steps: ['Put in', 'Owner checks in', 'Silence: heir gets it'], alt: 'Dead man’s switch: a clock runs down, and each time the owner checks in it starts again; when it runs out, what is in the contract goes to the heir.' },
  auction: { title: 'Highest bid wins', steps: ['Token goes in', 'Bids come in', 'Highest bid gets it'], alt: 'Highest bid wins: bids rise while the clock runs; when it ends, the token goes to the highest bid.' },
});
export const CONTRACT_IDS = Object.freeze(Object.keys(CONTRACTS));

// One geometry for all six: 320 by 180, two people on a line with the contract's box between them,
// and under them a strip for what counts time or parts. Everything travels along the line.
const Y = 78;                     // the line
const LEFT = 34, RIGHT = 286;     // the two people
const L1 = 64, L2 = 86, L3 = 108; // what the left one holds, nearest first
const R1 = 256, R2 = 234, R3 = 212;
const MID = 160, IN1 = 147, IN2 = 173; // in the box: alone, or two side by side
const STRIP = 146, S0 = 114, SW = 112; // the strip: its line, where it starts, how long

const wire = (from = 50, to = 270) => s('path', { class: 'px-wire', d: `M${from} ${Y}H${to}` });
/** The contract's box. `lit`: something is in it. In a picture that plays, `cls` lights it at the right moments. */
const vault = (x, { lit = false, cls = '', open = '' } = {}) => s('g', { class: `px-vault${lit ? ' px-lit' : ''}`, transform: `translate(${x} ${Y})` },
  s('rect', { class: 'px-box', x: -42, y: -30, width: 84, height: 60, rx: 6 }),
  s('rect', { class: `px-box-on${cls ? ` px-a ${cls}` : ''}`, x: -42, y: -30, width: 84, height: 60, rx: 6 }),
  place(0, -30, lock(open ? `px-a ${open}` : '')));
const track = () => s('rect', { class: 'px-track', x: S0, y: STRIP - 3, width: SW, height: 6, rx: 3 });
/** The strip as a bar that runs down. Playing, `cls` drains it; standing still, it is `level` full. */
const drain = (cls, level) => [clock(S0 - 14, STRIP), track(),
  cls ? s('rect', { class: `px-fill px-a ${cls}`, x: S0, y: STRIP - 3, width: SW, height: 6, rx: 3 })
    : level > 0 ? s('rect', { class: 'px-fill', x: S0, y: STRIP - 3, width: round(SW * level), height: 6, rx: 3 }) : null];

const DRAW = {
  // Coins: buyer → box → seller. Token: box → buyer.
  sell(k, play) {
    const tok = [L1, IN1, R1, R1][k];
    const coin = [R1, R1, L1, L1][k];
    return place(0, 14, wire(), person(LEFT, Y, 'S', 'Seller'), person(RIGHT, Y, 'B', 'Buyer'),
      vault(MID, { lit: k === 1, cls: play && 'px-sell-lit' }),
      mover('px-sell-ada', [coin, Y], ada()), mover('px-sell-tok', [tok, Y], token()));
  },
  // Three coins pass, buyer → seller, behind the box; a segment fills for each; then the token goes to the buyer.
  parts(k, play) {
    const paid = play ? 3 : [0, 0, 1, 3][k];
    const tok = [L1, MID, MID, R1][k];
    const seg = (i) => { const x = S0 + i * 39; return [s('rect', { class: 'px-seg', x, y: STRIP - 4, width: 34, height: 8, rx: 2 }), i < paid ? s('rect', { class: `px-seg-on px-a px-parts-s${i + 1}`, x, y: STRIP - 4, width: 34, height: 8, rx: 2 }) : null]; };
    return place(0, 6, wire(), person(LEFT, Y, 'S', 'Seller'), person(RIGHT, Y, 'B', 'Buyer'),
      [0, 1, 2].map((i) => (i < paid ? mover(`px-parts-c${i + 1}`, [L1 + i * 6, Y], ada()) : null)),
      vault(MID, { lit: k === 1 || k === 2, cls: play && 'px-parts-lit' }),
      mover('px-parts-tok', [tok, Y], token()),
      seg(0), seg(1), seg(2));
  },
  // Three coins in the pot; at each date on the line one goes to the receiver.
  overtime(k, play) {
    const at = [[L1, L2, L3], [180, MID, 140], [R1, MID, 140], [R1, R2, R3]][k];
    const ticks = [28, 64, 100].map((d) => S0 + d);
    return place(0, 6, wire(), person(LEFT, Y, 'G', 'Giver'), person(RIGHT, Y, 'R', 'Receiver'),
      vault(MID, { lit: k === 1 || k === 2, cls: play && 'px-overtime-lit' }),
      at.map((x, i) => mover(`px-overtime-c${i + 1}`, [x, Y], ada())),
      clock(S0 - 14, STRIP), s('path', { class: 'px-axis', d: `M${S0} ${STRIP}H${S0 + SW}${ticks.map((x) => `M${x} ${STRIP - 4}V${STRIP + 4}`).join('')}` }),
      k === 0 ? null : mover('px-overtime-day', [k === 1 ? S0 : k === 2 ? ticks[0] : ticks[2], STRIP], s('circle', { class: 'px-marker', r: 4 })));
  },
  // Token: borrower → box. Coins: lender → box → borrower, and back; then the token returns.
  borrow(k, play) {
    const tok = [L1, IN1, IN1, L1][k];
    const coin = [R1, R1, L1, R1][k];
    return place(0, 14, wire(), person(LEFT, Y, 'B', 'Borrower'), person(RIGHT, Y, 'L', 'Lender'),
      vault(MID, { lit: k === 1 || k === 2, cls: play && 'px-borrow-lit' }),
      mover('px-borrow-tok', [tok, Y], token()), mover('px-borrow-ada', [coin, Y], ada()));
  },
  // The bar runs down; the owner checks in and it is full again, twice; then it runs out and the box opens to the heir.
  switch(k, play) {
    const tok = [L1, IN1, IN1, R2][k];
    const coin = [L2, IN2, IN2, R1][k];
    return place(0, 6, wire(), person(LEFT, Y, 'O', 'Owner'), person(RIGHT, Y, 'H', 'Heir'),
      play ? s('circle', { class: 'px-ping px-a px-switch-ping', cx: LEFT, cy: Y, r: 12 }) : null,
      vault(MID, { lit: k === 1 || k === 2, cls: play && 'px-switch-lit', open: k === 3 && 'px-switch-open' }),
      mover('px-switch-tok', [tok, Y], token()), mover('px-switch-ada', [coin, Y], ada()),
      drain(play && 'px-switch-bar', [0, 1, 0.6, 0][k]));
  },
  // Three bids, each higher; the clock runs out; the token goes to the highest.
  auction(k, play) {
    const base = 108, bx = 130;
    const bars = [[214, 20], [240, 36], [266, 52]];
    const up = play || k >= 2;
    return place(0, 6, wire(50, bx), person(LEFT, Y, 'S', 'Seller'),
      vault(bx, { lit: k === 1 || k === 2, cls: play && 'px-auction-lit' }),
      s('path', { class: 'px-axis', d: `M200 ${base}H280` }),
      up ? bars.map(([x, tall], i) => [
        s('rect', { class: `px-bar${play ? ` px-a px-auction-b${i + 1}` : i < 2 ? ' px-outbid' : ''}`, x: x - 8, y: base - tall, width: 16, height: tall, rx: 2 }),
        i === 2 ? s('rect', { class: `px-bar-top${play ? ' px-a px-auction-top' : ''}`, x: x - 8, y: base - tall, width: 16, height: tall, rx: 2 }) : null,
      ]) : null,
      s('text', { class: 'px-lbl', x: 240, y: 124 }, 'Bids'),
      mover('px-auction-tok', k === 3 ? [266, base - 52 - 14] : k === 0 ? [L1, Y] : [bx, Y], token()),
      drain(play && 'px-auction-bar', [0, 1, 0.5, 0][k]));
  },
};

/**
 * The picture of a contract kind. With no `at` it plays; with `at` (0 before
 * it is made, then how many of its three steps are done) it stands still
 * there. `small` leaves the words out, for a row of little ones.
 * Returns null for a kind there is no picture of.
 */
export function contractPicture(id, { at, small = false } = {}) {
  const kind = CONTRACTS[id];
  if (!kind) return null;
  const play = at === undefined || at === null;
  const k = play ? 3 : Math.max(0, Math.min(3, Number(at) || 0));
  const svg = s('svg', { class: `px px-${id} ${play ? 'px-play' : 'px-still'}${small ? ' px-small' : ''}`, viewBox: '0 0 320 180', role: 'img', 'aria-label': kind.alt }, DRAW[id](k, play));
  return play ? watch(svg) : svg;
}

/**
 * Where a contract that somebody made is: how many of its three steps are
 * done, and whether it ended without the last (taken back, undone, kept).
 * Reads only what GET /v1/contracts/one answers: kind, status, history.
 */
export function contractStage(contract) {
  const did = (contract?.history ?? []).map((x) => x.action);
  const has = (action) => did.includes(action);
  const over = contract?.status !== 'open';
  const last = did.at(-1);
  const at = {
    sell: () => (has('buy') ? 3 : 1),
    parts: () => (over && last === 'pay' ? 3 : has('pay') ? 2 : 1),
    overtime: () => (over && last === 'take' ? 3 : has('take') ? 2 : 1),
    borrow: () => (has('pay-back') ? 3 : has('lend') ? 2 : 1),
    switch: () => (has('pass-on') ? 3 : has('still-here') ? 2 : 1),
    auction: () => (has('pay-out') && has('bid') ? 3 : has('bid') ? 2 : 1),
  }[contract?.kind]?.() ?? 1;
  return { at, ended: over && at < 3 };
}

/** The steps of a kind as a list: done ones ticked, the one it is at marked, the rest to come (or, once it ended early, left out). */
export function stageSteps(id, { at, ended = false } = {}) {
  const steps = CONTRACTS[id]?.steps ?? [];
  const plain = at === undefined || at === null;
  return h('ol.px-steps', { 'aria-label': 'The steps' }, steps.map((label, i) => {
    const state = plain ? 'todo' : i < at ? 'done' : ended ? 'off' : i === at ? 'now' : 'todo';
    return h(`li.${state}`, state === 'now' ? { 'aria-current': 'step' } : null,
      h('span.px-step-n', { 'aria-hidden': 'true' }, state === 'done' ? check() : String(i + 1)),
      h('span', label, state === 'done' ? h('span.sr-only', ' (done)') : null));
  }));
}

/** The picture of a kind with its steps beside it: playing (no `at`), or standing where a contract is. */
export function stageDiagram(id, { at, ended = false } = {}) {
  const picture = contractPicture(id, { at });
  if (!picture) return null;
  return h('figure.px-stage', { dataset: { kind: id, at: at ?? 'play', ended: String(ended) } }, h('div.px-ground', picture), stageSteps(id, { at, ended }));
}

// ---- the four pictures of what cardafin does: 300 by 150 each --------------------------------------

const scene = (id, alt, ...kids) => watch(s('svg', { class: `px px-scene px-${id} px-play`, viewBox: '0 0 300 150', role: 'img', 'aria-label': alt }, kids));
/** A small labelled box. `name`: the one @name, filled. `mono`: an address. */
const chip = (x, cy, w, label, cls = '') => s('g', { class: `px-chip2 ${cls}`.trim() },
  s('rect', { x, y: cy - 12, width: w, height: 24, rx: 5 }), s('text', { x: x + w / 2, y: cy + 4 }, label));

const JOIN_ALT = 'One name, all your wallets: three wallets (Lace, Eternl and others) all lead to the one name @maya.';
/** Three wallets on the left, one @name on the right; what is in them runs together. */
export function walletsJoin() {
  const ys = [34, 75, 116];
  return scene('join', JOIN_ALT,
    ys.map((y, i) => leg([86, y], [214, 75], `px-join-l${i + 1}`, { dot: true })),
    ['Lace', 'Eternl', 'Others'].map((name, i) => chip(20, ys[i], 66, name)),
    chip(214, 75, 66, '@maya', 'px-name2'));
}

const PAID = ['addr…7k2q', 'addr…m9xd', 'addr…03pf', 'addr…vw5e'];
const FAN_ALT = 'Private by default: four payments to the one name @maya each land at a different address, drawn in one after another.';
/** One @name on the left; each payment draws a new line to a new address. */
export function addressFan() {
  const ys = [26, 59, 92, 125];
  return scene('fan', FAN_ALT,
    ys.map((y, i) => leg([82, 75], [196, y], `px-fan-l${i + 1}`, { dot: true })),
    chip(16, 75, 66, '@maya', 'px-name2'),
    ys.map((y, i) => s('g', { class: `px-a px-fan-r${i + 1}` }, chip(196, y, 90, PAID[i], 'px-addr'))));
}

const KEYS_ALT = 'Your keys stay with you: cardafin prepares a payment and hands it to your wallet as a paper; your wallet sends the money to Cardano. The money never passes through cardafin.';
/** cardafin above, your wallet and Cardano below: a paper goes down to the wallet; the coin goes across, never up. */
export function keysPicture() {
  const node = (x, y, cls, ...lines) => s('g', { class: `px-node ${cls}`.trim() },
    s('rect', { x, y, width: 74, height: 40, rx: 5 }),
    lines.map((line, i) => s('text', { class: 'px-node-t', x: x + 37, y: y + (lines.length === 1 ? 24 : 17 + i * 13) }, line)));
  return scene('keys', KEYS_ALT,
    leg([128, 54], [70, 84], 'px-keys-draft', { glyph: paper() }),
    leg([90, 104], [210, 104], 'px-keys-pay px-keys-c1', { glyph: ada(), head: true }),
    node(113, 14, 'px-quiet', 'cardafin', 'prepares'),
    node(16, 84, '', 'Your', 'wallet'),
    node(210, 84, '', 'Cardano'));
}

const TOKENS_ALT = 'Coins and tokens: a coin of ADA, and beside it three tokens, each one of a kind, rising into place.';
/** A coin, and three tokens rising in. */
export function tokensPicture() {
  return scene('tokens', TOKENS_ALT,
    s('g', { transform: 'translate(47 75) scale(1.7)' }, ada()),
    [86, 144, 202].map((x, i) => s('g', { transform: `translate(${x + 22} 75)` }, s('g', { class: `px-a px-art px-art${i + 1} px-tokens-t${i + 1}` },
      s('rect', { x: -22, y: -27, width: 44, height: 54, rx: 5 }), s('path', { d: 'M0 -9L9 0L0 9L-9 0Z' })))));
}

// ---- cardafin itself, signed in -----------------------------------------------------------------

const APP_ALT = 'The cardafin app, signed in as @maya, shown small with practice money. It goes from Home (a balance of ₳1,284.50, four tokens, three contracts, and the latest payments) to Tokens, to Contracts.';

/**
 * The signed-in app as it looks (app.css, shell.mjs): a browser window, the
 * dark rail with its places, and in turn three of its pages. Everything in it
 * is a demo; nothing can be pressed. Standing still, it shows Home.
 */
export function appDemo() {
  const places = [['Home', 1], ['Send'], ['Receive'], ['Activity'], ['Tokens', 2], ['Contracts', 3], ['People']];
  const tag = (text) => h('span.ad-tag', text);
  const row = (initial, who, note, amount, cls = '') => h('div.ad-row', h(`span.ad-av${cls}`, initial), who, note ? tag(note) : null, h(`span.ad-num${amount.startsWith('+') ? '.ad-pos' : ''}`, amount));
  const deal = (name, note, amount, fill) => h('div.ad-row.ad-deal', h('div', h('b', name), tag(note), h('span.ad-num', amount)), h('div.ad-bar', h(`i.ad-fill${fill}`)));
  const view = (n, title, ...body) => h(`div.ad-view.px-a.ad-v${n}`, h('div.ad-vh', title), body);
  const el = h('div.ad.px-play', { role: 'img', 'aria-label': APP_ALT },
    h('div.ad-all', { 'aria-hidden': 'true' },
      h('div.ad-chrome', h('i'), h('i'), h('i'), h('span', 'cardafin.com')),
      h('div.ad-app',
        h('div.ad-rail',
          h('span.ad-brand', mark(), 'Cardafin'),
          places.map(([name, n]) => h('span.ad-nav', name, n ? h(`b.px-a.ad-n${n}`, name) : null))),
        h('div.ad-stage',
          view(1, 'Home · @maya',
            h('div.ad-box.ad-stats', h('div', h('small', 'Balance'), h('b', '₳1,284.50')), h('div', h('small', 'Tokens'), h('b', '4')), h('div', h('small', 'Contracts'), h('b', '3'))),
            h('div.ad-box',
              row('B', '@ben', 'Dinner', '+₳20.00'), row('D', '@dripcoffee', null, '−₳4.50'), row('N', '@nadia', 'Tickets', '+₳18.00'),
              row('★', 'Staking reward', null, '+₳2.05'), row('O', '@oakstreet', 'Rent', '−₳650.00'))),
          view(2, 'Tokens',
            h('div.ad-box', row('₳', 'ADA', 'Coins', '₳1,284.50', '.ad-gold'), row('M', 'Maya Points', 'Coins', '1,200.00', '.ad-blue')),
            h('div.ad-tiles', [['Sunrise', 1], ['Poster 7', 2], ['Ticket', 3], ['Pass', 4]].map(([name, n]) => h('div.ad-box.ad-tile', h(`i.ad-art${n}`), name)))),
          view(3, 'Contracts',
            h('div.ad-box',
              deal('Paid over time', 'from @dripcoffee', '₳25 of ₳100', '.ad-f25'), deal('Highest bid wins', '2 bids', '₳42.00', '.ad-f70'), deal('Borrow on a token', 'lent by @nadia', '₳60.00', '.ad-f45')))))));
  return watch(el);
}
