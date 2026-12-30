// SPDX-License-Identifier: Apache-2.0
// The front picture is one payment, over and over: press Send, fill it in,
// approve; the Web Wallet opens and signs; the payment shows as pending in
// recent activity, then a block confirms it. Nothing here is real, and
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
  const cursor = $('[data-cursor]');
  if (!stage || !pop || !feed || !cursor) return;

  const FEE = 0.17;
  const LOCKED = 9.97;
  const RATE = 3781 / 9932.75;
  const PAYMENTS = [
    { who: '@ben', amount: 25, note: 'Lunch', addr: 'addr_test1qz8gq0…6i8orsj8sf', back: 'Café customer 4' },
    { who: '@judy', amount: 100, note: 'Rent share', addr: 'addr_test1qp4m7d…w0c9ye2klt', back: '@ivan' },
    { who: '@ivan', amount: 12.5, note: 'Tickets', addr: 'addr_test1qr9x2v…h3n5ua7mzd', back: 'Café customer 5' },
  ];
  let total = 9932.75;
  let block = 2163000;

  // ---- waiting that stops while nobody is looking ----
  let seen = false;
  let wakers = [];
  const awake = () => seen && !document.hidden && !still.matches;
  const wake = () => { if (awake()) { const w = wakers; wakers = []; w.forEach((go) => go()); } };
  async function wait(ms) {
    await new Promise((go) => setTimeout(go, ms));
    while (!awake()) await new Promise((go) => wakers.push(go));
  }

  // ---- the parts of the picture ----
  function setTotal(next) {
    total = next;
    const write = (sel, text) => all(sel, stage).forEach((el) => { el.textContent = text; el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); });
    write('[data-total]', fmt(total));
    write('[data-usable]', fmt(total - LOCKED));
    write('[data-fiat]', fmt(total * RATE, 0));
  }

  function row(tag, tone, who, when, amount, positive) {
    const el = document.createElement('div');
    el.className = 'item is-new';
    el.innerHTML = `<span class="tag ${tone}">${tag}</span><span class="what"><span>${who}</span><span>${when}</span></span><span class="amt ${positive ? 'pos' : ''}">${amount}</span>`;
    feed.prepend(el);
    feed.lastElementChild?.remove();
    return el;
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

  function show(view) {
    all('[data-view]', stage).forEach((el) => { if (el.dataset.view === view) delete el.dataset.off; else el.dataset.off = ''; });
    all('[data-nav]', stage).forEach((el) => { if (el.dataset.nav === view) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
    $('[data-crumb]', stage).textContent = view === 'send' ? 'Send' : 'Home';
  }

  const field = (name) => $(`[data-f="${name}"]`, stage);
  const visible = (el) => el && el.getClientRects().length > 0;

  /** Move the hand to the middle of something, if it can be seen. */
  async function point(el, { dx = 0.5, dy = 0.6 } = {}) {
    if (!visible(el)) return false;
    const from = stage.getBoundingClientRect();
    const to = el.getBoundingClientRect();
    cursor.style.setProperty('--x', `${to.left - from.left + to.width * dx}px`);
    cursor.style.setProperty('--y', `${to.top - from.top + to.height * dy}px`);
    cursor.dataset.on = '';
    await wait(760);
    return true;
  }
  async function press(el) {
    if (!(await point(el))) return;
    cursor.dataset.click = '';
    el.dataset.pressed = '';
    await wait(180);
    delete el.dataset.pressed;
    await wait(240);
    delete cursor.dataset.click;
  }
  async function type(el, text) {
    await point(el, { dx: 0.12 });
    el.dataset.typing = '';
    for (let i = 1; i <= text.length; i += 1) { el.textContent = text.slice(0, i); await wait(70); }
    await wait(220);
    delete el.dataset.typing;
  }

  // ---- one payment, start to end ----
  async function pay(p) {
    const pays = p.amount + FEE;

    // Home. Press Send.
    await wait(1500);
    await press($('[data-go-send]', stage));
    ['to', 'amount', 'note', 'state'].forEach((f) => { field(f).textContent = ''; });
    field('pay').textContent = '₳0.00';
    show('send');
    await wait(450);

    // Fill it in.
    await type(field('to'), p.who);
    await type(field('amount'), String(p.amount));
    field('pay').textContent = `₳${fmt(pays)}`;
    await type(field('note'), p.note);

    // Approve: the wallet opens with the same payment.
    const approve = $('[data-approve]', stage);
    await press(approve);
    approve.setAttribute('aria-busy', 'true');
    all('[data-p="who"]', pop).forEach((el) => { el.textContent = p.who; });
    all('[data-p="gets"]', pop).forEach((el) => { el.textContent = fmt(p.amount); });
    all('[data-p="pay"]', pop).forEach((el) => { el.textContent = fmt(pays); });
    all('[data-p="addr"]', pop).forEach((el) => { el.textContent = p.addr; });
    delete pop.dataset.step;
    delete pop.dataset.away;
    await wait(1300);

    // Sign.
    await point($('[data-sign]', pop));
    cursor.dataset.click = '';
    pop.dataset.step = 'press';
    await wait(260);
    delete cursor.dataset.click;
    pop.dataset.step = 'done';
    await wait(1200);
    pop.dataset.away = '';
    delete cursor.dataset.on;
    approve.removeAttribute('aria-busy');
    field('state').innerHTML = '<i class="dot"></i>Sent';
    await wait(900);

    // Back home: it is there, pending.
    show('home');
    delete cursor.dataset.on;
    await wait(350);
    const sent = row('Pending', 'warn', p.who, `Just now · ${p.note}`, `-₳${fmt(pays)}`, false);
    await wait(2400);

    // A block is made: confirmed.
    nextBlock();
    const tag = $('.tag', sent);
    tag.className = 'tag';
    tag.textContent = 'Out';
    setTotal(total - pays);
    await wait(2600);

    // And something comes in, so the story can go round for ever.
    nextBlock();
    row('In', 'good', p.back, 'Just now', `+₳${fmt(pays)}`, true);
    setTotal(total + pays);
    await wait(1600);
  }

  async function run() {
    pop.dataset.away = '';
    for (let i = 0; ; i = (i + 1) % PAYMENTS.length) await pay(PAYMENTS[i]);
  }

  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; wake(); }, { threshold: 0.2 }).observe(stage);
  document.addEventListener('visibilitychange', wake);
  still.addEventListener('change', wake);

  // Asked for less motion: the picture stays as it was drawn, wallet open, nothing moving.
  if (!still.matches) run();
})();
