// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The pictures (/pictures.mjs, /pictures.css): each one builds, says what it
// shows to somebody who cannot see it, and carries no inline style (the
// site's Content-Security-Policy would block it). And the stylesheet moves
// things by transform and opacity only, with a @keyframes for every name.

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

// ---- just enough of a page to build on ------------------------------------------------------

class FakeNode {}
class FakeText extends FakeNode {
  constructor(text) { super(); this.textContent = String(text); }
}
let width = 0;
class FakeElement extends FakeNode {
  constructor(tag) {
    super();
    this.tagName = tag;
    this.attrs = new Map();
    this.children = [];
    this.dataset = {};
    this.className = '';
    this.styled = [];
    const styled = this.styled;
    this.style = new Proxy({}, { set: (_, name) => { styled.push(String(name)); return true; }, get: (_, name) => (name === 'setProperty' ? (prop) => styled.push(prop) : undefined) });
    this.classList = {
      add: (...names) => { this.className = [...new Set([...this.classes(), ...names])].join(' '); },
      toggle: () => {},
    };
  }
  classes() { return `${this.className} ${this.attrs.get('class') ?? ''}`.split(/\s+/).filter(Boolean); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  getAttribute(name) { return this.attrs.get(name) ?? null; }
  append(...kids) { for (const kid of kids) this.children.push(kid instanceof FakeNode ? kid : new FakeText(kid)); }
  replaceChildren(...kids) { this.children = []; this.append(...kids); }
  addEventListener() {}
  get clientWidth() { return width; }
  get firstChild() { return this.children[0] ?? null; }
}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  createElementNS: (_, tag) => new FakeElement(tag),
  createTextNode: (text) => new FakeText(text),
};

const { CONTRACTS, CONTRACT_IDS, addressFan, appDemo, contractPicture, contractStage, keysPicture, stageDiagram, stageSteps, tokensPicture, walletsJoin } = await import('./pictures.mjs');

const all = (node, out = []) => { if (node instanceof FakeElement) { out.push(node); for (const kid of node.children) all(kid, out); } return out; };
const textOf = (node) => (node instanceof FakeText ? node.textContent : node.children.map(textOf).join(' '));
const find = (node, pred) => all(node).find(pred);

/** What every picture has to be: an image with a sentence for a name, and nothing styled inline. */
function isPicture(el, what) {
  const img = el.getAttribute('role') === 'img' ? el : find(el, (n) => n.getAttribute('role') === 'img');
  assert.ok(img, `${what}: it is an image (role="img")`);
  const label = img.getAttribute('aria-label') ?? '';
  assert.match(label, /^[A-Z].{30,}\.$/, `${what}: it says what it shows, in a sentence`);
  for (const node of all(el)) {
    assert.equal(node.getAttribute('style'), null, `${what}: no style attribute on <${node.tagName}>`);
    assert.deepEqual(node.styled, [], `${what}: nothing styled from script on <${node.tagName}>`);
  }
  assert.doesNotMatch(`${label} ${textOf(el)}`, /\bNFTs?\b/i, `${what}: the word is "token"`);
  return img;
}

test('each of the six contracts has a picture: playing, standing still at every stage, and small', () => {
  assert.deepEqual(CONTRACT_IDS, ['sell', 'parts', 'overtime', 'borrow', 'switch', 'auction']);
  const labels = new Set();
  for (const id of CONTRACT_IDS) {
    const playing = isPicture(contractPicture(id), `${id}, playing`);
    assert.equal(playing.tagName, 'svg');
    assert.equal(playing.getAttribute('viewBox'), '0 0 320 180', `${id}: 16 by 9`);
    assert.ok(playing.classes().includes('px-play') && playing.classes().includes(`px-${id}`), id);
    assert.ok(all(playing).some((n) => n.classes().includes('px-a')), `${id}: something in it moves`);
    labels.add(playing.getAttribute('aria-label'));
    for (const at of [0, 1, 2, 3]) {
      const still = isPicture(contractPicture(id, { at }), `${id} at ${at}`);
      assert.ok(still.classes().includes('px-still') && !still.classes().includes('px-play'), `${id} at ${at}: it stands still`);
    }
    assert.ok(isPicture(contractPicture(id, { small: true }), `${id}, small`).classes().includes('px-small'));
    assert.equal(CONTRACTS[id].steps.length, 3, `${id}: three steps`);
    for (const step of CONTRACTS[id].steps) assert.ok(step.split(' ').length <= 4, `${id}: “${step}” is a label, not a sentence`);
  }
  assert.equal(labels.size, 6, 'each says something of its own');
  assert.equal(contractPicture('no-such-kind'), null);
  assert.equal(stageDiagram('no-such-kind'), null);
});

test('a contract’s picture shows where the money and the token are at its stage', () => {
  const where = (id, at, cls) => find(contractPicture(id, { at }), (n) => n.children.some((kid) => kid instanceof FakeElement && kid.classes().includes(cls))).getAttribute('transform');
  // Sell: the token is the seller's, then in the box, then the buyer's; the money goes the other way.
  assert.deepEqual([0, 1, 3].map((at) => where('sell', at, 'px-sell-tok')), ['translate(64 78)', 'translate(147 78)', 'translate(256 78)']);
  assert.deepEqual([0, 1, 3].map((at) => where('sell', at, 'px-sell-ada')), ['translate(256 78)', 'translate(256 78)', 'translate(64 78)']);
  // Borrow ends as it began: the token back with the borrower, the money back with the lender.
  assert.equal(where('borrow', 3, 'px-borrow-tok'), where('borrow', 0, 'px-borrow-tok'));
  assert.equal(where('borrow', 2, 'px-borrow-ada'), 'translate(64 78)', 'lent: the money is with the borrower');
  // A playing picture is drawn in its last state: that is what is seen when nothing may move.
  assert.equal(find(contractPicture('sell'), (n) => n.children.some((kid) => kid instanceof FakeElement && kid.classes().includes('px-sell-tok'))).getAttribute('transform'), where('sell', 3, 'px-sell-tok'));
  // The box is lit only while something is in it.
  const lit = (id, at) => all(contractPicture(id, { at })).some((n) => n.classes().includes('px-lit'));
  assert.deepEqual([0, 1, 2, 3].map((at) => lit('parts', at)), [false, true, true, false]);
});

test('where a contract that was made is: steps done, and whether it ended early', () => {
  const c = (kind, status, ...actions) => ({ kind, status, history: actions.map((action) => ({ action })) });
  assert.deepEqual(contractStage(c('sell', 'open', 'open')), { at: 1, ended: false });
  assert.deepEqual(contractStage(c('sell', 'over', 'open', 'buy')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('sell', 'over', 'open', 'take-back')), { at: 1, ended: true });
  assert.deepEqual(contractStage(c('parts', 'open', 'open', 'pay')), { at: 2, ended: false });
  assert.deepEqual(contractStage(c('parts', 'over', 'open', 'pay', 'pay', 'pay')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('parts', 'over', 'open', 'pay', 'undo')), { at: 2, ended: true });
  assert.deepEqual(contractStage(c('overtime', 'open', 'open', 'take')), { at: 2, ended: false });
  assert.deepEqual(contractStage(c('overtime', 'over', 'open', 'take')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('borrow', 'open', 'open', 'lend')), { at: 2, ended: false });
  assert.deepEqual(contractStage(c('borrow', 'over', 'open', 'lend', 'pay-back')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('borrow', 'over', 'open', 'lend', 'keep')), { at: 2, ended: true });
  assert.deepEqual(contractStage(c('switch', 'open', 'open', 'still-here')), { at: 2, ended: false });
  assert.deepEqual(contractStage(c('switch', 'over', 'open', 'pass-on')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('auction', 'open', 'open', 'bid', 'bid')), { at: 2, ended: false });
  assert.deepEqual(contractStage(c('auction', 'over', 'open', 'bid', 'pay-out')), { at: 3, ended: false });
  assert.deepEqual(contractStage(c('auction', 'over', 'open', 'send-back')), { at: 1, ended: true });
  assert.deepEqual(contractStage(c('a-new-kind', 'open', 'open')), { at: 1, ended: false });
});

test('the steps beside a picture: done ones ticked, the one it is at marked', () => {
  const states = (opts) => stageSteps('borrow', opts).children.map((li) => li.className);
  assert.deepEqual(states({}), ['todo', 'todo', 'todo'], 'a kind, not yet a contract: three steps to read');
  assert.deepEqual(states({ at: 0 }), ['now', 'todo', 'todo']);
  assert.deepEqual(states({ at: 2 }), ['done', 'done', 'now']);
  assert.deepEqual(states({ at: 3 }), ['done', 'done', 'done']);
  assert.deepEqual(states({ at: 2, ended: true }), ['done', 'done', 'off'], 'ended early: what did not happen is not "next"');
  const now = stageSteps('borrow', { at: 1 }).children[1];
  assert.equal(now.getAttribute('aria-current'), 'step');
  assert.match(textOf(stageSteps('borrow', { at: 1 }).children[0]), /Token is left\s+\(done\)/);
  const figure = stageDiagram('auction', { at: 2 });
  isPicture(figure, 'the stage diagram');
  assert.equal(figure.dataset.at, 2);
  assert.equal(stageDiagram('auction').dataset.at, 'play');
});

test('the front page’s pictures: the app itself, one name, new addresses, where the money goes, tokens', () => {
  const app = isPicture(appDemo(), 'the app');
  const said = textOf(app);
  for (const must of ['cardafin.com', 'Home', 'Send', 'Receive', 'Activity', 'Tokens', 'Contracts', 'People', 'Home · @maya', '₳1,284.50', 'Maya Points', 'Paid over time']) assert.ok(said.includes(must), `the app shows “${must}”`);
  assert.match(app.getAttribute('aria-label'), /practice money/);
  assert.equal(find(app, (n) => n.classes().includes('ad-all')).getAttribute('aria-hidden'), 'true', 'a screen reader hears the one sentence, not the demo’s made-up rows');
  assert.doesNotMatch(said, /Web Wallet|@ben 25/, 'the wallet is another product, and nobody types a payment here');
  const four = { join: walletsJoin(), fan: addressFan(), keys: keysPicture(), tokens: tokensPicture() };
  for (const [name, el] of Object.entries(four)) {
    const svg = isPicture(el, name);
    assert.equal(svg.getAttribute('viewBox'), '0 0 300 150', name);
    // Nothing is drawn outside its frame.
    for (const node of all(svg)) {
      for (const [attr, limit] of [['x', 300], ['cx', 300], ['y', 150], ['cy', 150]]) {
        const v = node.getAttribute(attr);
        if (v !== null) assert.ok(Number(v) >= -30 && Number(v) <= limit, `${name}: <${node.tagName} ${attr}="${v}"> is inside`);
      }
    }
  }
  assert.equal(new Set(textOf(four.fan).match(/addr…\w{4}/g)).size, 4, 'four payments, four different addresses');
  for (const wallet of ['Lace', 'Eternl', '@maya']) assert.ok(textOf(four.join).includes(wallet), wallet);
  assert.doesNotMatch(textOf(four.join), /Ledger|Trezor/, 'no hardware wallet is named: none is known to work');
  assert.match(four.keys.getAttribute('aria-label'), /never passes through cardafin/);
  // A line starts at the edge of the chip it leaves and ends at the edge of the one it reaches.
  const legs = (svg) => all(svg).filter((n) => n.classes().includes('px-leg')).map((n) => /translate\(([\d.]+) ([\d.]+)\)/.exec(n.getAttribute('transform')).slice(1).map(Number));
  assert.deepEqual(legs(four.join), [[86, 34], [86, 75], [86, 116]], 'the right edge of each wallet chip (20 + 66), at its middle');
  assert.deepEqual(legs(four.fan), [[82, 75], [82, 75], [82, 75], [82, 75]], 'the right edge of the name (16 + 66), at its middle');
});

test('pictures.css: a @keyframes for every name, movement by transform and opacity only, every colour a token', async () => {
  const css = await readFile(new URL('./pictures.css', import.meta.url), 'utf8');
  const frames = new Map([...css.matchAll(/@keyframes ([\w-]+) \{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)].map((m) => [m[1], m[2]]));
  const used = new Set([...css.matchAll(/animation(?:-name)?:\s*([\w-]+)/g)].map((m) => m[1]).filter((n) => !/^(none|infinite|both|linear|paused)$/.test(n) && !/^\d/.test(n)));
  assert.ok(frames.size >= 50, `${frames.size} animations`);
  for (const name of used) assert.ok(frames.has(name), `animation-name ${name} has its @keyframes`);
  for (const name of frames.keys()) assert.ok(used.has(name), `@keyframes ${name} is used`);
  for (const [name, body] of frames) {
    for (const [, prop] of body.matchAll(/([\w-]+)\s*:/g)) assert.ok(['transform', 'opacity', 'animation-timing-function'].includes(prop), `${name} animates ${prop}`);
  }
  // Every class that carries something in a playing picture is named here.
  width = 720;
  const moving = new Set([...CONTRACT_IDS.map((id) => contractPicture(id)), addressFan(), keysPicture(), walletsJoin(), tokensPicture(), appDemo()]
    .flatMap((el) => all(el)).filter((n) => n.classes().includes('px-a') || n.classes().includes('wd-a'))
    .flatMap((n) => n.classes().filter((c) => /^(px-(sell|parts|overtime|borrow|switch|auction|fan|keys|join|tokens)-|ad-(v|n)\d)/.test(c))));
  width = 0;
  for (const cls of moving) assert.ok(css.includes(`.${cls}`), `.${cls} is styled`);
  // White on the dark rail and on a token's picture, in both themes; everything else follows the theme.
  const literal = [...css.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((m) => m[0].toUpperCase());
  for (const colour of literal) assert.equal(colour, '#FFFFFF', `${colour} is written into the stylesheet; use a token`);
  assert.doesNotMatch(css, /\bNFT\b/i);
});
