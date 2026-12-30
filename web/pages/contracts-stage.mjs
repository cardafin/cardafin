// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The diagram of /contracts: a light line drawing a contract's endings are
// played on (who holds what, and the contract between them), beside a small
// timeline of the steps. Drawn here with plain HTML and CSS; what moves moves
// gently, and stands still for whoever asked their device for less motion.
// What is played comes from the server, where every step was put to the
// contract's own rule (GET /v1/contracts/kind): this file only shows it.

import { h, fill, detail } from '../kit.mjs';

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

// ---- words and numbers ----------------------------------------------------------------

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n) => String(n).padStart(2, '0');

/** "22 Dec, 18:00:00", on the network's clock (UTC). */
export function stamp(ms) {
  const d = new Date(ms);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}`;
}

/** Lovelace → "240", "0.18", "1,250.5": no more decimals than there are. */
export function adaShort(lovelace) {
  const n = BigInt(lovelace);
  const whole = (n / 1_000_000n).toLocaleString('en-US');
  const frac = (n % 1_000_000n).toString().padStart(6, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

/** A token quantity with its decimals. */
export function tokenShort(quantity, decimals = 0) {
  const n = BigInt(quantity);
  if (!decimals) return n.toLocaleString('en-US');
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${(n / base).toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}

/** The name of a token: what the network calls it, else what its name spells, else the start of its id. */
export function tokenName(unit, tokens = {}) {
  const known = tokens[unit];
  if (known?.name) return known.name;
  const hex = unit.slice(56);
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(hex.match(/../g) ?? [], (b) => Number.parseInt(b, 16)));
    if (/^[\x20-\x7e]{1,32}$/.test(text)) return text;
  } catch { /* not text */ }
  return `${unit.slice(0, 8)}…`;
}

/** "₳240", "Sea atlas", "25 DRIP". */
export function amountText(unit, quantity, tokens = {}) {
  if (unit === 'lovelace') return `₳${adaShort(quantity)}`;
  const info = tokens[unit];
  const name = info?.ticker || tokenName(unit, tokens);
  return BigInt(quantity) === 1n && !(info?.decimals > 0) ? name : `${tokenShort(quantity, info?.decimals ?? 0)} ${name}`;
}

/**
 * The accounts something can come out of: those that hold the unit, the one
 * that holds the most first. For ADA every account will do (the others of
 * its wallet help it out when it is short), the richest first.
 * `accounts`: [{ wallet, holds: { unit: quantity } }].
 */
export function sourcesFor(accounts, unit) {
  if (!unit) return [];
  const has = (a) => BigInt(a.holds?.[unit] ?? 0);
  return accounts.filter((a) => unit === 'lovelace' || has(a) > 0n).sort((a, b) => (has(b) > has(a) ? 1 : has(b) < has(a) ? -1 : 0));
}

export function chip(unit, quantity, tokens) {
  return h('span.chip.ct-chip', { dataset: { unit } }, h(unit === 'lovelace' ? 'i' : 'i.token', { 'aria-hidden': 'true' }), amountText(unit, quantity, tokens));
}

/** "17,000 blocks" between two stops; nothing when they are close. */
export function blocksBetween(a, b) {
  const thousands = Math.floor((b - a) / 1000);
  return thousands >= 1 ? `${(thousands * 1000).toLocaleString('en-US')} blocks` : '';
}

/** Chips as { unit: quantity }. */
const asMap = (chips) => Object.fromEntries((chips ?? []).map((c) => [c.unit, BigInt(c.quantity)]));
const asChips = (map) => Object.entries(map).filter(([, q]) => q > 0n).map(([unit, q]) => ({ unit, quantity: q.toString() }));

/**
 * Who holds what at each moment of an ending. For step n: `before` it, `waiting`
 * (sent, in nobody's hands yet: gone from where it was, not yet where it goes) and `after`.
 */
export function pictures(ending, roles) {
  const holders = [...roles, 'contract'];
  const read = (step) => Object.fromEntries(holders.map((r) => [r, asMap(r === 'contract' ? step.contract : step.holdings[r])]));
  const shift = (pic, moved, both) => {
    const out = Object.fromEntries(holders.map((r) => [r, { ...pic[r] }]));
    for (const m of moved) {
      const q = BigInt(m.quantity);
      if (out[m.from]) out[m.from][m.unit] = (out[m.from][m.unit] ?? 0n) - q;
      if (both && out[m.to]) out[m.to][m.unit] = (out[m.to][m.unit] ?? 0n) + q;
    }
    return out;
  };
  const back = (pic, moved) => shift(pic, moved.map((m) => ({ ...m, from: m.to, to: m.from })), true);
  return ending.steps.map((step, n) => {
    const after = read(step);
    const before = n === 0 ? back(after, step.moved) : read(ending.steps[n - 1]);
    const there = (pic, on) => Object.fromEntries(holders.map((r) => [r, r === 'contract' && !on ? null : asChips(pic[r])]));
    const wasThere = n === 0 ? false : ending.steps[n - 1].contract !== null;
    return { before: there(before, wasThere), waiting: there(shift(before, step.moved, false), wasThere), after: there(after, step.contract !== null) };
  });
}

// ---- the stage ------------------------------------------------------------------------

const WAITS = 2800;
const LANDS = 3800;

/**
 * kind: the answer of GET /v1/contracts/kind. Returns the element, a box of
 * its own ("How it goes", the endings to choose from in its header);
 * `el.play(id)` starts an ending. onEnding(id) is called when the person picks one.
 */
export function stage(kind, { ending: first, onEnding } = {}) {
  const roles = kind.parties.map((p) => p.role);
  const tokens = kind.tokens ?? {};
  let ending = kind.endings.find((e) => e.id === first) ?? kind.endings[0];
  let pics = pictures(ending, roles);
  let at = 0;
  let landed = false;
  let timer;

  const el = h('section.box.ct-stage', { 'aria-label': `${kind.title}: how it goes` });
  const picker = h('div.seg.ct-endings', { role: 'tablist', 'aria-label': 'Endings' });
  const cards = new Map();
  const sides = { left: h('div.ct-side.left'), right: h('div.ct-side.right') };
  for (const p of kind.parties) {
    const holds = h('div.ct-holds');
    const card = h('div.ct-party', { dataset: { role: p.role } }, h('div.ct-name', h('span.avatar.sm', { 'aria-hidden': 'true' }, p.initial), h('b', p.name)), holds);
    cards.set(p.role, { card, holds });
    sides[p.side === 'right' ? 'right' : 'left'].append(card);
  }
  const ringHolds = h('div.ct-ring-holds');
  const ring = h('div.ct-ring', { dataset: { role: 'contract' } }, h('span.ct-ring-label', 'The contract'), ringHolds);
  const flights = h('div.ct-flights', { 'aria-hidden': 'true' });
  const table = h('div.ct-table', sides.left, h('div.ct-mid', ring), sides.right, flights);
  const status = h('p.ct-status');
  const line = h('div.ct-line');
  const caption = h('p.ct-caption', { 'aria-live': 'polite' });
  el.append(
    h('div.box-head', h('h2', 'How it goes'), h('div.tools', h('span.muted.small.ct-top-say', 'A preview. Nothing real happens.'), picker)),
    h('div.ct-play', h('div.ct-draw', table, status, caption), line));

  for (const e of kind.endings) {
    picker.append(h('button', { type: 'button', role: 'tab', dataset: { ending: e.id }, onclick: () => { el.play(e.id); onEnding?.(e.id); } }, e.label));
  }

  function drawLine() {
    const stops = h('ol.timeline.ct-stops', { 'aria-label': 'The steps of this ending' });
    ending.steps.forEach((step, i) => {
      stops.append(h('li.ct-stop', { dataset: { step: String(i) } },
        h('div.ct-stop-what',
          h('button.linkbtn.ct-stop-name', { type: 'button', onclick: () => go(i, true, false) }, step.stop),
          h('div.ct-when',
            // A person reads the day and the time; the block number is for whoever asked for details.
            h('span.ct-at', stamp(step.at).replace(/:\d\d$/, '')), ' · ',
            detail(h('span.ct-block', `Block ${step.block.toLocaleString('en-US')} · `)),
            step.clock ? [h('span', step.clock), ' · '] : null,
            h('span.ct-fee', `${step.payer} pays \u2248 \u20b3${(Number(step.fee) / 1e6).toFixed(2)}`)))));
      const next = ending.steps[i + 1];
      const tick = next && ending.tick && ending.tick.at >= step.at && ending.tick.at < next.at ? ending.tick : null;
      if (tick) stops.append(h('li.ct-tick', h('span', tick.label), h('span.when', stamp(tick.at).replace(/:\d\d$/, ''))));
    });
    fill(line, stops);
  }

  function holdings(pic) {
    for (const [role, { holds }] of cards) fill(holds, pic[role].length ? pic[role].map((c) => chip(c.unit, c.quantity, tokens)) : h('span.ct-nothing', 'Nothing'));
    const inside = pic.contract;
    fill(ringHolds, (inside ?? []).map((c) => chip(c.unit, c.quantity, tokens)));
    ring.classList.toggle('lit', Boolean(inside?.length));
    ring.classList.toggle('gone', inside === null);
  }

  /** One tile per thing on its way, from where it was to where it goes. */
  function fly(step) {
    fill(flights);
    if (still() || step.refused) return;
    // Measured a frame later: by then the stage is on the page and laid out.
    requestAnimationFrame(() => {
      const t = table.getBoundingClientRect();
      const centre = (node) => {
        const r = node.getBoundingClientRect();
        return { x: r.left - t.left + r.width / 2, y: r.top - t.top + r.height / 2 };
      };
      const place = (holder) => (holder === 'contract' ? ring : cards.get(holder)?.card);
      step.moved.forEach((m, k) => {
        const from = place(m.from);
        const to = place(m.to);
        if (!from || !to || t.width === 0) return;
        const a = centre(from);
        const b = centre(to);
        const lift = (k - (step.moved.length - 1) / 2) * 26;
        const tile = h(`span.ct-tile${m.unit === 'lovelace' ? '.ada' : ''}`, { style: { left: `${a.x}px`, top: `${a.y + lift}px` } }, m.unit === 'lovelace' ? '₳' : tokenName(m.unit, tokens).charAt(0).toUpperCase());
        flights.append(tile);
        // And one more, so it is drawn where it starts before it is told where to go.
        requestAnimationFrame(() => { tile.style.transform = `translate(${b.x - a.x}px, ${b.y - a.y - lift}px)`; });
      });
    });
  }

  function paint(flying) {
    const step = ending.steps[at];
    const n = ending.steps.length;
    el.dataset.ending = ending.id;
    el.dataset.step = String(at);
    el.dataset.phase = landed ? 'block' : 'mempool';
    el.dataset.done = String(landed && at === n - 1);
    el.dataset.refused = String(step.refused);
    for (const b of picker.children) b.setAttribute('aria-selected', String(b.dataset.ending === ending.id));
    holdings(landed ? pics[at].after : pics[at].waiting);
    for (const [role, { card }] of cards) card.classList.toggle('on', role === step.by);
    if (!landed && flying) fly(step);
    else fill(flights);
    fill(status, !landed ? ['Sent. Waiting for the network', h('span.adv', ' (in the mempool)')]
      : step.refused ? (step.verdict === 'stale' ? 'Refused by the network' : 'Refused by the contract')
        : [`Done on ${stamp(step.at).replace(/:\d\d$/, '')}`, h('span.adv', ` · block ${step.block.toLocaleString('en-US')}`)]);
    status.classList.toggle('no', landed && step.refused);
    // "It is in block 41,200." means nothing to most people: the block number is for whoever asked for details.
    const said = landed ? step.then : step.says;
    const inBlock = /^(It is in block [\d,]+\. )(.+)$/s.exec(said);
    fill(caption, inBlock ? [h('span.adv', inBlock[1]), inBlock[2]] : said);
    for (const stop of line.querySelectorAll('.ct-stop')) {
      const i = Number(stop.dataset.step);
      stop.classList.toggle('done', i < at);
      stop.classList.toggle('now', i === at);
      stop.classList.toggle('todo', i > at);
      stop.classList.toggle('no', i <= at && ending.steps[i].refused && (i < at || landed));
      if (i === at) stop.setAttribute('aria-current', 'step'); else stop.removeAttribute('aria-current');
    }
  }

  /** Show step `i`: waiting for its block, or in it. `run` goes on by itself from there. */
  function go(i, inBlock, run) {
    clearTimeout(timer);
    at = Math.max(0, Math.min(i, ending.steps.length - 1));
    landed = inBlock;
    paint(run);
    if (!run) return;
    if (!landed) timer = setTimeout(() => go(at, true, true), WAITS);
    else if (at < ending.steps.length - 1) timer = setTimeout(() => go(at + 1, false, true), LANDS);
  }

  el.play = (id) => {
    ending = kind.endings.find((e) => e.id === id) ?? ending;
    pics = pictures(ending, roles);
    drawLine();
    // Whoever asked for less motion steps through it themselves, by the names on the line.
    if (still()) go(0, true, false);
    else go(0, false, true);
  };
  el.stop = () => clearTimeout(timer);
  el.play(ending.id);
  return el;
}
