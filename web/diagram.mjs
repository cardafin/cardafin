// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Small line drawings: boxes, arrows between them, a label on an arrow, a
// number on a step. Every drawing on the site (Help, the tour, Contracts) is
// made here, so they share one geometry and one style: 1.5px lines, boxes
// with 6px corners, the steel blue for the path that matters, mono for
// amounts. Colours come from classes in app.css (.dg-…), never from here, so
// a drawing follows the theme.
//
// A drawing is data:
//   { alt: 'what it shows, in words',
//     nodes:  [{ id, at: [col, row], title, sub, amt, kind, n, span }],
//     arrows: [{ from, to, label, on, dashed, head, cross, shift, side, route }] }
//
//   node.kind   undefined | 'on' (the active one) | 'quiet' (dashed: stands by) | 'warn' | 'plain' (words only)
//   node.n      a step number, drawn in a small disc
//   node.span   how many columns wide
//   arrow.head  'end' (default) | 'both' | 'none'
//   arrow.cross true: a line that is NOT crossed (a small × on it)
//   arrow.shift pixels to the side, for two arrows between the same boxes
//   arrow.side  'below' puts the label under the line
//   arrow.route 'z' (down, across, down) or 'l' (down, then into the side) when the boxes are not in line
//
// `layout()` is plain arithmetic (tested in diagram.test.mjs); `diagram()`
// draws it as inline SVG with DOM calls and, when the drawing is wider than
// the room it has, lays it out again top to bottom: columns become rows.

export const GEOM = {
  bw: 136, minBw: 116, maxBw: 220,   // a box: its width, and the limits when it is fitted to a narrow room
  gapX: 56, gapY: 28,                // between columns and rows, side by side
  sgapX: 20, sgapY: 34,              // the same, top to bottom
  pad: 2, r: 6, head: 7,
  padX: 10, padY: 10, lh: 16, minBh: 44, badge: 18,
  titleW: 7.3, subW: 6.4, monoW: 6.7, labelLh: 13,
};

/** Break text into lines of at most `max` characters, at spaces. A word longer than a line stays whole. */
export function wrap(text, max) {
  const lines = [];
  let line = '';
  for (const word of String(text ?? '').split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > max) { lines.push(line); line = word; }
    else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const labelLines = (label) => (label === undefined || label === null ? [] : Array.isArray(label) ? label : [label]);

/**
 * Where everything goes. `stacked` lays the same drawing out top to bottom
 * (a node's column becomes its row), with boxes fitted to `avail` pixels.
 * Returns { width, height, stacked, boxes: [{ id, x, y, w, h, lines }], arrows: [{ points, heads, label, … }] }.
 */
export function layout(spec, { stacked = false, avail = 0 } = {}) {
  const G = { ...GEOM, ...(spec.geom ?? {}) };
  const cell = (n) => {
    const [c, r] = n.at;
    const span = n.span ?? 1;
    return stacked ? { col: r, row: c, cs: 1, rs: span } : { col: c, row: r, cs: span, rs: 1 };
  };
  const cells = new Map(spec.nodes.map((n) => [n.id, cell(n)]));
  const cols = Math.max(...[...cells.values()].map((c) => c.col + c.cs));
  const rows = Math.max(...[...cells.values()].map((c) => c.row + c.rs));
  const arrows = spec.arrows ?? [];
  const inLine = (a) => {
    const A = cells.get(a.from), B = cells.get(a.to);
    return A.row + A.rs / 2 === B.row + B.rs / 2 ? 'h' : 'v';
  };
  const labelWidth = (a) => Math.max(0, ...labelLines(a.label).map((t) => t.length * G.monoW));

  // The gaps: wide enough for the widest label that sits on a line across one.
  let gx = stacked ? G.sgapX : (spec.gap ?? G.gapX);
  let gy = stacked ? G.sgapY : G.gapY;
  for (const a of arrows) {
    if (inLine(a) === 'h') gx = Math.max(gx, Math.ceil(labelWidth(a)) + 18);
    else gy = Math.max(gy, labelLines(a.label).length * G.labelLh + 18);
  }
  let bw = spec.bw ?? G.bw;
  if (stacked && avail > 0) bw = clamp(Math.floor((avail - 2 * G.pad - (cols - 1) * gx) / cols), G.minBw, G.maxBw);

  // The words of each box, wrapped to its width; every box in a drawing is as tall as the tallest needs.
  const texts = new Map();
  let bh = G.minBh;
  for (const n of spec.nodes) {
    const c = cells.get(n.id);
    const w = c.cs * bw + (c.cs - 1) * gx;
    const room = w - 2 * G.padX;
    const lines = [
      ...wrap(n.title, Math.floor(room / G.titleW)).map((text) => ({ text, cls: 't' })),
      ...wrap(n.sub, Math.floor(room / G.subW)).map((text) => ({ text, cls: 's' })),
      ...wrap(n.amt, Math.floor(room / G.monoW)).map((text) => ({ text, cls: 'm' })),
    ];
    texts.set(n.id, lines);
    const need = 2 * G.padY + lines.length * G.lh + (n.n !== undefined ? G.badge + 4 : 0);
    if (c.rs === 1) bh = Math.max(bh, need);
  }

  const boxes = spec.nodes.map((n) => {
    const c = cells.get(n.id);
    return {
      id: n.id, kind: n.kind, n: n.n,
      x: G.pad + c.col * (bw + gx), y: G.pad + c.row * (bh + gy),
      w: c.cs * bw + (c.cs - 1) * gx, h: c.rs * bh + (c.rs - 1) * gy,
      lines: texts.get(n.id),
    };
  });
  const byId = new Map(boxes.map((b) => [b.id, b]));
  let width = G.pad * 2 + cols * bw + (cols - 1) * gx;
  let height = G.pad * 2 + rows * bh + (rows - 1) * gy;
  let minX = 0;

  const routed = arrows.map((a) => {
    const A = byId.get(a.from), B = byId.get(a.to);
    const acx = A.x + A.w / 2, acy = A.y + A.h / 2, bcx = B.x + B.w / 2, bcy = B.y + B.h / 2;
    const shift = a.shift ?? 0;
    let points;
    if (Math.abs(acy - bcy) < 0.5) {
      const right = bcx > acx;
      points = [[right ? A.x + A.w : A.x, acy + shift], [right ? B.x : B.x + B.w, bcy + shift]];
    } else if (Math.abs(acx - bcx) < 0.5 || (A.x < B.x + B.w && B.x < A.x + A.w && !a.route)) {
      // One above the other (or one spans the other): straight, at the middle of the narrower one.
      const x = (A.w <= B.w ? acx : bcx) + shift;
      const down = bcy > acy;
      points = [[x, down ? A.y + A.h : A.y], [x, down ? B.y : B.y + B.h]];
    } else {
      // Not in line. Side by side the first move is down (or up); top to bottom it is sideways.
      const first = stacked ? 'h' : 'v';
      const route = a.route ?? 'z';
      if (first === 'v') {
        const down = bcy > acy;
        const y0 = down ? A.y + A.h : A.y, y1 = down ? B.y : B.y + B.h;
        points = route === 'l'
          ? [[acx, y0], [acx, bcy], [bcx > acx ? B.x : B.x + B.w, bcy]]
          : [[acx, y0], [acx, (y0 + y1) / 2], [bcx, (y0 + y1) / 2], [bcx, y1]];
      } else {
        const right = bcx > acx;
        const x0 = right ? A.x + A.w : A.x, x1 = right ? B.x : B.x + B.w;
        points = route === 'l'
          ? [[x0, acy], [bcx, acy], [bcx, bcy > acy ? B.y : B.y + B.h]]
          : [[x0, acy], [(x0 + x1) / 2, acy], [(x0 + x1) / 2, bcy], [x1, bcy]];
      }
    }
    // The label sits at the middle of the longest stretch: over a line that goes across, beside one that goes down.
    let best = 0, bestLen = -1;
    for (let i = 0; i < points.length - 1; i += 1) {
      const len = Math.abs(points[i + 1][0] - points[i][0]) + Math.abs(points[i + 1][1] - points[i][1]);
      if (len > bestLen) { bestLen = len; best = i; }
    }
    const [p, q] = [points[best], points[best + 1]];
    const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
    const across = Math.abs(p[1] - q[1]) < 0.5;
    const lines = labelLines(a.label);
    let label = null;
    if (lines.length) {
      const w = labelWidth(a);
      if (across) {
        const below = a.side === 'below';
        label = { anchor: 'middle', below, x: mid[0], y: below ? mid[1] + 15 : mid[1] - 7 - (lines.length - 1) * G.labelLh, lines };
        minX = Math.min(minX, mid[0] - w / 2);
        width = Math.max(width, mid[0] + w / 2);
      } else {
        const left = a.side === 'left';
        label = { anchor: left ? 'end' : 'start', x: mid[0] + (left ? -9 : 9), y: mid[1] + 4 - ((lines.length - 1) * G.labelLh) / 2, lines };
        if (left) minX = Math.min(minX, mid[0] - 9 - w);
        else width = Math.max(width, mid[0] + 9 + w + G.pad);
      }
    }
    const heads = [];
    const tip = (at, from) => heads.push({ at, dir: [Math.sign(at[0] - from[0]), Math.sign(at[1] - from[1])] });
    if (a.head !== 'none') tip(points.at(-1), points.at(-2));
    if (a.head === 'both') tip(points[0], points[1]);
    return { from: a.from, to: a.to, on: Boolean(a.on), dashed: Boolean(a.dashed), cross: a.cross ? mid : null, points, heads, label };
  });

  return { width: Math.ceil(width - minX), height: Math.ceil(height), minX: Math.floor(minX), stacked, bw, bh, gx, gy, boxes, arrows: routed, geom: G };
}

/** The layout for a room `avail` pixels wide: side by side when that fits, else top to bottom. */
export function pick(spec, avail) {
  const wide = layout(spec);
  if (!avail || wide.width <= avail) return wide;
  return layout(spec, { stacked: true, avail });
}

/** The three corners of an arrowhead whose tip is at `at`, pointing along `dir`. */
export function headPoints({ at, dir }, size = GEOM.head) {
  const [x, y] = at, [dx, dy] = dir;
  const bx = x - dx * size, by = y - dy * size, half = size * 0.55;
  return [[x, y], [bx - dy * half, by + dx * half], [bx + dy * half, by - dx * half]];
}

// ---- drawing ---------------------------------------------------------------------------

const NS = 'http://www.w3.org/2000/svg';
function el(tag, attrs = {}, text) {
  const n = document.createElementNS(NS, tag);
  // Attributes only; never `style` (the site's Content-Security-Policy forbids it).
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) n.setAttribute(k, String(v));
  if (text !== undefined) n.textContent = text;
  return n;
}
const round = (v) => Math.round(v * 10) / 10;

/** The SVG of one layout. */
export function draw(spec, L) {
  const G = L.geom;
  const svg = el('svg', { class: `dg-svg${L.stacked ? ' stacked' : ''}`, viewBox: `${L.minX} 0 ${L.width} ${L.height}`, width: L.width, height: L.height, role: 'img', 'aria-label': spec.alt });
  for (const a of L.arrows) {
    const cls = `dg-arrow${a.on ? ' on' : ''}${a.dashed ? ' dashed' : ''}`;
    // The line stops where its head begins, so the stroke does not poke out of the tip.
    const pts = a.points.map((p) => [...p]);
    const pull = (i, j) => {
      const dx = Math.sign(pts[j][0] - pts[i][0]), dy = Math.sign(pts[j][1] - pts[i][1]);
      pts[i][0] += dx * (G.head - 1); pts[i][1] += dy * (G.head - 1);
    };
    if (a.heads.some((hd) => hd.at === a.points.at(-1))) pull(pts.length - 1, pts.length - 2);
    if (a.heads.some((hd) => hd.at === a.points[0])) pull(0, 1);
    svg.append(el('path', { class: cls, fill: 'none', d: pts.map((p, i) => `${i ? 'L' : 'M'}${round(p[0])},${round(p[1])}`).join('') }));
    for (const hd of a.heads) svg.append(el('path', { class: `dg-head${a.on ? ' on' : ''}`, d: `${headPoints(hd, G.head).map((p, i) => `${i ? 'L' : 'M'}${round(p[0])},${round(p[1])}`).join('')}Z` }));
    if (a.cross) {
      const [x, y] = a.cross;
      svg.append(el('circle', { class: 'dg-cross-bg', cx: x, cy: y, r: 8 }));
      svg.append(el('path', { class: 'dg-cross', fill: 'none', d: `M${x - 4},${y - 4}L${x + 4},${y + 4}M${x + 4},${y - 4}L${x - 4},${y + 4}` }));
    }
    if (a.label) {
      // Over a line with a × on it, the words sit a little higher, clear of the mark.
      const lift = a.cross && a.label.anchor === 'middle' && !a.label.below ? 5 : 0;
      a.label.lines.forEach((text, i) => svg.append(el('text', { class: `dg-label${a.on ? ' on' : ''}`, x: round(a.label.x), y: round(a.label.y + i * G.labelLh - lift), 'text-anchor': a.label.anchor }, text)));
    }
  }
  for (const b of L.boxes) {
    if (b.kind !== 'plain') svg.append(el('rect', { class: `dg-box${b.kind ? ` ${b.kind}` : ''}`, x: b.x, y: b.y, width: b.w, height: b.h, rx: G.r }));
    const cx = b.x + b.w / 2;
    const badge = b.n !== undefined ? G.badge + 4 : 0;
    let y = b.y + (b.h - (b.lines.length * G.lh + badge)) / 2;
    if (badge) {
      svg.append(el('circle', { class: 'dg-num-bg', cx, cy: y + G.badge / 2, r: G.badge / 2 }));
      svg.append(el('text', { class: 'dg-num', x: cx, y: y + G.badge / 2 + 4, 'text-anchor': 'middle' }, String(b.n)));
      y += badge;
    }
    b.lines.forEach((line, i) => svg.append(el('text', { class: `dg-${line.cls}${b.kind === 'warn' ? ' warn' : ''}`, x: cx, y: round(y + i * G.lh + 12), 'text-anchor': 'middle' }, line.text)));
  }
  return svg;
}

/**
 * A drawing on the page: <figure class="dg"> with the SVG in it. It is laid
 * out for the room it has, and again when that room changes (a phone turned,
 * a side sheet). `spec.alt` is what a screen reader says in its place.
 */
export function diagram(spec, { caption } = {}) {
  const holder = document.createElement('div');
  holder.className = 'dg-holder';
  const figure = document.createElement('figure');
  figure.className = 'dg';
  figure.append(holder);
  if (caption) {
    const cap = document.createElement('figcaption');
    cap.textContent = caption;
    figure.append(cap);
  }
  let shown = '';
  const paint = () => {
    const avail = Math.floor(holder.clientWidth);
    const L = pick(spec, avail);
    const key = `${L.stacked}:${L.bw}`;
    if (key === shown) return;
    shown = key;
    holder.replaceChildren(draw(spec, L));
  };
  paint();
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(paint).observe(holder);
  return figure;
}
