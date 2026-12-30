// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The arithmetic of the drawings: where boxes and arrows go, side by side and
// stacked, and that every drawing of the site is sound.

import assert from 'node:assert/strict';
import test from 'node:test';

import { GEOM, headPoints, layout, pick, wrap } from './diagram.mjs';
import { DIAGRAMS, contractDiagram } from './diagrams.mjs';

const three = {
  alt: 'a, then b, then c',
  nodes: [{ id: 'a', at: [0, 0], title: 'A' }, { id: 'b', at: [1, 0], title: 'B' }, { id: 'c', at: [2, 0], title: 'C' }],
  arrows: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c', label: '₳25.00' }],
};
const overlap = (p, q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;

test('words wrap at spaces, and a long word stays whole', () => {
  assert.deepEqual(wrap('keeps the record of who has what', 16), ['keeps the record', 'of who has what']);
  assert.deepEqual(wrap('addr_test1qzverylongword ok', 8), ['addr_test1qzverylongword', 'ok']);
  assert.deepEqual(wrap('', 10), []);
  assert.deepEqual(wrap(undefined, 10), []);
});

test('side by side: boxes sit in a row, the same size, a gap apart, and an arrow runs from edge to edge', () => {
  const L = layout(three);
  const [a, b, c] = L.boxes;
  assert.equal(L.stacked, false);
  assert.equal(a.y, b.y);
  assert.equal(b.y, c.y);
  assert.equal(a.w, GEOM.bw);
  assert.equal(b.x - (a.x + a.w), L.gx);
  assert.equal(c.x - (b.x + b.w), L.gx);
  assert.equal(L.width, GEOM.pad * 2 + 3 * GEOM.bw + 2 * L.gx);
  assert.deepEqual(L.arrows[0].points, [[a.x + a.w, a.y + a.h / 2], [b.x, b.y + b.h / 2]]);
  assert.deepEqual(L.arrows[0].heads, [{ at: [b.x, b.y + b.h / 2], dir: [1, 0] }]);
  // The label sits over the middle of its arrow.
  assert.equal(L.arrows[1].label.x, (b.x + b.w + c.x) / 2);
  assert.ok(L.arrows[1].label.y < b.y + b.h / 2);
});

test('the gap grows to hold the widest label on it', () => {
  const wide = layout({ ...three, arrows: [{ from: 'a', to: 'b', label: 'rewards, every 5 days' }] });
  assert.ok(wide.gx >= 'rewards, every 5 days'.length * GEOM.monoW + 18);
  assert.equal(layout({ ...three, arrows: [] }).gx, GEOM.gapX);
});

test('stacked: columns become rows, boxes are fitted to the room, arrows run down', () => {
  const L = layout(three, { stacked: true, avail: 311 });
  const [a, b] = L.boxes;
  assert.equal(L.stacked, true);
  assert.equal(a.x, b.x);
  assert.ok(b.y > a.y + a.h);
  assert.ok(a.w <= GEOM.maxBw && a.w >= GEOM.minBw);
  assert.deepEqual(L.arrows[0].points, [[a.x + a.w / 2, a.y + a.h], [b.x + b.w / 2, b.y]]);
  assert.deepEqual(L.arrows[0].heads[0].dir, [0, 1]);
  // Beside the line, not on it.
  assert.equal(L.arrows[1].label.anchor, 'start');
  assert.ok(L.arrows[1].label.x > b.x + b.w / 2);
});

test('pick: side by side when it fits, stacked when it does not', () => {
  const natural = layout(three).width;
  assert.equal(pick(three, natural).stacked, false);
  assert.equal(pick(three, natural - 1).stacked, true);
  assert.equal(pick(three, 0).stacked, false, 'not on the page yet: drawn wide');
});

test('boxes not in line are joined by a bent line with square corners', () => {
  const spec = { alt: 'x', nodes: [{ id: 'a', at: [0, 0], title: 'A' }, { id: 'b', at: [1, 1], title: 'B' }], arrows: [{ from: 'a', to: 'b', route: 'l' }, { from: 'a', to: 'b', route: 'z' }] };
  for (const stacked of [false, true]) {
    const L = layout(spec, { stacked, avail: 300 });
    for (const arrow of L.arrows) {
      for (let i = 0; i < arrow.points.length - 1; i += 1) {
        const [p, q] = [arrow.points[i], arrow.points[i + 1]];
        assert.ok(p[0] === q[0] || p[1] === q[1], 'every stretch is level or upright');
      }
    }
    const [a, b] = L.boxes;
    const l = L.arrows[0].points;
    assert.equal(l.length, 3);
    // It leaves the middle of an edge of A and ends on an edge of B.
    if (!stacked) { assert.deepEqual(l[0], [a.x + a.w / 2, a.y + a.h]); assert.deepEqual(l[2], [b.x, b.y + b.h / 2]); }
    else { assert.deepEqual(l[0], [a.x + a.w, a.y + a.h / 2]); assert.deepEqual(l[2], [b.x + b.w / 2, b.y]); }
    assert.equal(L.arrows[1].points.length, 4);
  }
});

test('two arrows between the same boxes are moved apart', () => {
  const L = layout({ alt: 'x', nodes: three.nodes.slice(0, 2), arrows: [{ from: 'a', to: 'b', shift: -9 }, { from: 'b', to: 'a', shift: 9, label: 'back', side: 'below' }] });
  const [up, down] = L.arrows;
  assert.equal(down.points[0][1] - up.points[0][1], 18);
  assert.deepEqual(down.heads[0].dir, [-1, 0]);
  assert.ok(down.label.y > down.points[0][1], 'the lower label is under its line');
});

test('a box that spans columns is as wide as they are, gaps included', () => {
  const L = layout(DIAGRAMS['who-holds']);
  const cf = L.boxes.find((b) => b.id === 'cf');
  assert.equal(cf.w, 3 * L.bw + 2 * L.gx);
  const stacked = layout(DIAGRAMS['who-holds'], { stacked: true, avail: 311 });
  const tall = stacked.boxes.find((b) => b.id === 'cf');
  assert.equal(tall.h, 3 * stacked.bh + 2 * stacked.gy);
});

test('an arrowhead is a triangle whose tip is on the box', () => {
  const pts = headPoints({ at: [100, 50], dir: [1, 0] }, 7);
  assert.deepEqual(pts[0], [100, 50]);
  assert.equal(pts[1][0], 93);
  assert.equal(pts[2][0], 93);
  assert.equal(pts[1][1] + pts[2][1], 100);
});

test('every drawing of the site: it says what it shows, its arrows join boxes that exist, and nothing overlaps, wide or stacked', () => {
  for (const [name, spec] of Object.entries(DIAGRAMS)) {
    assert.ok(spec.alt && spec.alt.length > 30, `${name} says what it shows`);
    const ids = new Set(spec.nodes.map((n) => n.id));
    assert.equal(ids.size, spec.nodes.length, `${name}: one id per box`);
    for (const a of spec.arrows) assert.ok(ids.has(a.from) && ids.has(a.to), `${name}: ${a.from} → ${a.to}`);
    for (const L of [layout(spec), layout(spec, { stacked: true, avail: 311 }), layout(spec, { stacked: true, avail: 420 })]) {
      for (const [i, p] of L.boxes.entries()) for (const q of L.boxes.slice(i + 1)) assert.ok(!overlap(p, q), `${name}${L.stacked ? ' (stacked)' : ''}: ${p.id} and ${q.id} overlap`);
      for (const b of L.boxes) {
        assert.ok(b.x >= 0 && b.x + b.w <= L.minX + L.width + 0.5 && b.y + b.h <= L.height + 0.5, `${name}: ${b.id} is inside the picture`);
        assert.ok(b.lines.length * GEOM.lh + (b.n !== undefined ? GEOM.badge + 4 : 0) <= b.h, `${name}${L.stacked ? ' (stacked)' : ''}: the words of ${b.id} fit its box`);
      }
      // An arrow never runs through a box it does not join.
      for (const a of L.arrows) {
        for (let i = 0; i < a.points.length - 1; i += 1) {
          const [p, q] = [a.points[i], a.points[i + 1]];
          const seg = { x: Math.min(p[0], q[0]) + 0.5, y: Math.min(p[1], q[1]) + 0.5, w: Math.abs(p[0] - q[0]) - 1, h: Math.abs(p[1] - q[1]) - 1 };
          for (const b of L.boxes) if (b.id !== a.from && b.id !== a.to) assert.ok(!overlap({ ...seg, w: Math.max(seg.w, 0.1), h: Math.max(seg.h, 0.1) }, b), `${name}${L.stacked ? ' (stacked)' : ''}: ${a.from} → ${a.to} runs through ${b.id}`);
        }
      }
    }
  }
  assert.ok(pick(DIAGRAMS.payment, 730).stacked === false, 'the payment picture fits a page');
});

test('each of the six contracts has its own three boxes, and an unknown kind gets the general picture', () => {
  for (const kind of ['sell', 'parts', 'overtime', 'borrow', 'switch', 'auction']) {
    const d = contractDiagram(kind);
    assert.notEqual(d, DIAGRAMS.contract);
    assert.equal(d.nodes.length, 3);
    assert.ok(d.caption);
  }
  assert.equal(contractDiagram('nope'), DIAGRAMS.contract);
});
