// SPDX-License-Identifier: Apache-2.0
// The front picture moves a little: the wallet signs a payment, the page
// shows it, a payment comes in, a block is made. Nothing here is real, and
// nothing runs for someone who asked for less motion or is not looking.

(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = (n, digits = 2) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const stage = $('.shot');
  const pop = $('[data-pop]');
  const feed = $('[data-feed]');
  if (!stage || !pop || !feed) return;

  const START = { total: 9932.75, locked: 9.97, block: 2163000 };
  const RATE = 3781 / 9932.75;
  let total = START.total;
  let block = START.block;
  const firstFeed = feed.innerHTML;

  function setTotal(next) {
    total = next;
    const write = (sel, text) => all(sel, stage).forEach((el) => { el.textContent = text; el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); });
    write('[data-total]', fmt(total));
    write('[data-usable]', fmt(total - START.locked));
    write('[data-fiat]', fmt(total * RATE, 0));
  }

  function row(tag, tone, who, when, amount, positive) {
    const el = document.createElement('div');
    el.className = 'item is-new';
    el.innerHTML = `<span class="tag ${tone}">${tag}</span><span class="what"><span>${who}</span><span>${when}</span></span><span class="amt ${positive ? 'pos' : ''}">${amount}</span>`;
    feed.prepend(el);
    feed.lastElementChild?.remove();
  }

  function nextBlock() {
    block += 1;
    all('[data-block]').forEach((el) => { el.textContent = block.toLocaleString('en-US'); });
    const list = $('[data-blocks]');
    if (!list) return;
    const ages = ['now', '20 s', '40 s', '1 min'];
    list.innerHTML = ages.map((age, i) => `<li><span class="num">${(block - i).toLocaleString('en-US')}</span><small>${age}</small></li>`).join('');
    list.classList.remove('tick'); void list.offsetWidth; list.classList.add('tick');
  }

  // The story, as [wait before it in ms, what happens].
  const STORY = [
    [2600, () => { pop.dataset.step = 'press'; }],
    [260, () => { pop.dataset.step = 'done'; }],
    [1100, () => { row('Out', '', '@ben', 'Just now · Lunch', '-₳25.17', false); setTotal(total - 25.17); }],
    [1500, () => { pop.dataset.away = ''; }],
    [1800, nextBlock],
    [2200, () => { row('In', 'good', 'Café customer 4', 'Just now', '+₳12.00', true); setTotal(total + 12); }],
    [3000, nextBlock],
    [2400, () => { row('In', 'good', '@ivan', 'Just now · Tickets', '+₳13.17', true); setTotal(total + 13.17); }],
    [3200, () => { feed.innerHTML = firstFeed; delete pop.dataset.step; delete pop.dataset.away; }],
  ];

  let at = 0;
  let timer = 0;
  let seen = false;
  const awake = () => seen && !document.hidden && !still.matches;

  function step() {
    timer = 0;
    if (!awake()) return;
    const [, act] = STORY[at];
    act();
    at = (at + 1) % STORY.length;
    timer = setTimeout(step, STORY[at][0]);
  }
  function wake() { if (!timer && awake()) timer = setTimeout(step, STORY[at][0]); }
  function sleep() { clearTimeout(timer); timer = 0; }

  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; if (seen) wake(); else sleep(); }, { threshold: 0.2 }).observe(stage);
  document.addEventListener('visibilitychange', () => (document.hidden ? sleep() : wake()));
  still.addEventListener('change', () => (still.matches ? sleep() : wake()));
})();
