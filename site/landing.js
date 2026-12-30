// SPDX-License-Identifier: Apache-2.0
// The front picture is cardafin at work, in four short scenes that go round:
// send a payment, receive one, open a contract, make a token. In each, a hand
// does what a person would do; where a signature is needed the Web Wallet
// opens and signs; the result shows as pending in recent activity, and a
// block confirms it. Nothing here is real, and nothing runs for someone who
// asked for less motion or is not looking. The names above the picture say
// which scene is on, and pressing one goes to it.

(() => {
  'use strict';
  const $ = (s, root = document) => root.querySelector(s);
  const all = (s, root = document) => [...root.querySelectorAll(s)];
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const fmt = (n, digits = 2) => n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const stage = $('.shot');
  const pop = $('[data-pop]');
  const cursor = $('[data-cursor]');
  const tabs = $('[data-scenes]');
  const home = $('[data-view="home"]', stage);
  if (!stage || !pop || !cursor || !home) return;

  const LOCKED = 9.97;
  const RATE = 3781 / 9932.75;
  const START = { total: 9932.75, usdm: 1250, block: 2163000, home: home.innerHTML };
  let total = START.total;
  let usdm = START.usdm;
  let block = START.block;

  // ---- waiting: it stops while nobody is looking, and ends a scene that was left ----
  const LEFT = Symbol('left');
  let turn = 0;          // goes up each time a scene is chosen by hand
  let seen = false;
  let wakers = [];
  const awake = () => seen && !document.hidden && !still.matches;
  const wake = () => { if (awake()) { const w = wakers; wakers = []; w.forEach((go) => go()); } };
  async function wait(ms) {
    const mine = turn;
    await new Promise((go) => setTimeout(go, ms));
    while (!awake() && mine === turn) await new Promise((go) => wakers.push(go));
    if (mine !== turn) throw LEFT;
  }

  // ---- the parts of the picture ----
  const flash = (el) => { el.classList.remove('tick'); void el.offsetWidth; el.classList.add('tick'); };
  const write = (sel, text) => all(sel, stage).forEach((el) => { el.textContent = text; flash(el); });
  function setTotal(next) {
    total = next;
    write('[data-total]', fmt(total));
    write('[data-usable]', fmt(total - LOCKED));
    write('[data-fiat]', fmt(total * RATE, 0));
  }
  function setUsdm(next) {
    usdm = next;
    write('[data-usdm]', fmt(usdm));
    write('[data-usdm-fiat]', fmt(usdm, 0));
  }

  function row(tag, tone, who, when, amount, positive) {
    const feed = $('[data-feed]', stage);
    const el = document.createElement('div');
    el.className = 'item is-new';
    el.innerHTML = `<span class="tag ${tone}">${tag}</span><span class="what"><span>${who}</span><span>${when}</span></span><span class="amt ${positive ? 'pos' : ''}">${amount}</span>`;
    feed.prepend(el);
    feed.lastElementChild?.remove();
    return el;
  }
  function settle(el, tag, tone = '') {
    const t = $('.tag', el);
    t.className = `tag ${tone}`;
    t.textContent = tag;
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

  const TITLES = { home: 'Home', send: 'Send', receive: 'Receive', contracts: 'Contracts', tokens: 'Tokens' };
  function show(view) {
    all('[data-view]', stage).forEach((el) => { if (el.dataset.view === view) delete el.dataset.off; else el.dataset.off = ''; });
    all('[data-nav]', stage).forEach((el) => { if (el.dataset.nav === view) el.setAttribute('aria-current', 'page'); else el.removeAttribute('aria-current'); });
    $('[data-crumb]', stage).textContent = TITLES[view];
  }

  const field = (name) => $(`[data-f="${name}"]`, stage);
  const clear = (...names) => names.forEach((n) => { field(n).textContent = ''; });
  const visible = (el) => el && el.getClientRects().length > 0;

  /** Move the hand to something, if it can be seen. */
  async function point(el, { dx = 0.5, dy = 0.6 } = {}) {
    if (!visible(el)) return false;
    const from = stage.getBoundingClientRect();
    const to = el.getBoundingClientRect();
    cursor.style.setProperty('--x', `${to.left - from.left + to.width * dx}px`);
    cursor.style.setProperty('--y', `${to.top - from.top + to.height * dy}px`);
    cursor.dataset.on = '';
    await wait(720);
    return true;
  }
  async function press(el) {
    if (!(await point(el))) return;
    cursor.dataset.click = '';
    el.dataset.pressed = '';
    await wait(170);
    delete el.dataset.pressed;
    await wait(220);
    delete cursor.dataset.click;
  }
  async function type(el, text) {
    await point(el, { dx: 0.12 });
    el.dataset.typing = '';
    for (let i = 1; i <= text.length; i += 1) { el.textContent = text.slice(0, i); await wait(60); }
    await wait(200);
    delete el.dataset.typing;
  }
  /** Go to a page the way a person would: the rail if it is there, else the button in the bar. */
  async function go(view) {
    const link = [$(`[data-nav="${view}"]`, stage), $(`[data-go="${view}"]`, stage)].find(visible);
    if (link) await press(link);
    show(view);
    await wait(420);
  }

  /** The Web Wallet opens with a request, and signs it. */
  async function sign(button, ask) {
    await press(button);
    button.setAttribute('aria-busy', 'true');
    $('[data-p="title"]', pop).textContent = ask.title;
    $('[data-p="label"]', pop).textContent = ask.label;
    $('[data-p="value"]', pop).textContent = ask.value;
    $('[data-p="fee"]', pop).textContent = `₳${fmt(ask.fee)}`;
    $('[data-p="rows"]', pop).innerHTML = ask.rows.map(([k, v, small]) => `<div><span>${k}</span><span class="num">${v}${small ? `<small class="addr">${small}</small>` : ''}</span></div>`).join('')
      + '<div><span>Signs with</span><span><b>Everyday /0</b></span></div>';
    delete pop.dataset.step;
    delete pop.dataset.away;
    await wait(1250);
    await point($('[data-sign]', pop));
    cursor.dataset.click = '';
    pop.dataset.step = 'press';
    await wait(250);
    delete cursor.dataset.click;
    pop.dataset.step = 'done';
    await wait(1100);
    pop.dataset.away = '';
    delete cursor.dataset.on;
    button.removeAttribute('aria-busy');
  }

  /** Back home: it is there, pending; then a block is made and it is confirmed. */
  async function land(state, pending, then) {
    state.innerHTML = '<i class="dot"></i>Sent';
    await wait(800);
    show('home');
    await wait(350);
    const el = row('Pending', 'warn', ...pending);
    await wait(2100);
    nextBlock();
    then(el);
    await wait(2300);
  }

  // A drawing that looks like a QR code: the three corner squares, and dots that come from the address.
  function qr(text) {
    const N = 21;
    let seed = 7;
    for (const ch of text) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const corner = (x, y) => (x < 7 && y < 7) || (x >= N - 7 && y < 7) || (x < 7 && y >= N - 7);
    const inCorner = (x, y) => { const cx = x >= N - 7 ? x - (N - 7) : x; const cy = y >= N - 7 ? y - (N - 7) : y; return cx === 0 || cx === 6 || cy === 0 || cy === 6 || (cx > 1 && cx < 5 && cy > 1 && cy < 5); };
    let d = '';
    for (let y = 0; y < N; y += 1) for (let x = 0; x < N; x += 1) if (corner(x, y) ? inCorner(x, y) : rand() < 0.48) d += `M${x} ${y}h1v1h-1z`;
    return `<svg viewBox="0 0 ${N} ${N}"><path d="${d}"/></svg>`;
  }

  // ---- the four scenes ----
  const SCENES = {
    async send() {
      clear('send-to', 'send-amount', 'send-note', 'send-state');
      field('send-pay').textContent = '0.00 USDM';
      await go('send');
      await type(field('send-to'), '@ben');
      await type(field('send-amount'), '25');
      field('send-pay').textContent = '25.00 USDM';
      await type(field('send-note'), 'Lunch');
      await sign($('[data-act="send"]', stage), { title: 'Pay 25.00 USDM', label: 'You pay', value: '25.00 USDM', fee: 0.17, rows: [['To @ben', '25.00 USDM', 'addr_test1qz8gq0…6i8orsj8sf']] });
      await land(field('send-state'), ['@ben', 'Just now · Lunch', '-25.00 USDM', false], (el) => { settle(el, 'Out'); setUsdm(usdm - 25); setTotal(total - 0.17); });
    },

    async receive() {
      const address = `addr_test1q${['q7k2m…v9d3xw5f0p', 'r4h8c…n2e6ty1j7s', 'p9w3d…k5a0zu8m4g'][block % 3]}`;
      const state = field('recv-state');
      field('recv-addr').textContent = address;
      $('[data-qr]', stage).innerHTML = qr(address + block);
      delete state.dataset.paid;
      state.innerHTML = '<i class="dot warn"></i>Waiting for a payment';
      await go('receive');
      await point($('[data-qr]', stage), { dx: 0.8, dy: 0.8 });
      await wait(1700);
      state.dataset.paid = '';
      state.innerHTML = '<i class="dot"></i>+40.00 USDM from @ivan';
      delete cursor.dataset.on;
      await wait(1500);
      show('home');
      await wait(350);
      const el = row('Pending', 'warn', '@ivan', 'Just now · Tickets', '+40.00 USDM', true);
      await wait(2100);
      nextBlock();
      settle(el, 'In', 'good');
      setUsdm(usdm + 40);
      await wait(2300);
    },

    async contract() {
      clear('con-token', 'con-price', 'con-state');
      const kind = $('[data-kind="sell"]', stage);
      delete kind.dataset.on;
      await go('contracts');
      await press(kind);
      kind.dataset.on = '';
      await type(field('con-token'), 'ATLAS #7');
      await type(field('con-price'), '₳250');
      await sign($('[data-act="contract"]', stage), { title: 'Open a contract', label: 'You put in', value: 'ATLAS #7', fee: 0.31, rows: [['Sell for a price', '₳250.00', 'held until a buyer pays']] });
      await land(field('con-state'), ['Sell for a price', 'Just now · ATLAS #7 for ₳250', '-₳0.31', false], (el) => {
        settle(el, 'Contract', 'accent');
        const where = $('[data-atlas-where]', stage);
        if (where) { where.innerHTML = '<span class="tag accent">For sale</span>'; $('[data-atlas]', stage)?.classList.add('is-new'); }
        setTotal(total - 0.31);
      });
    },

    async token() {
      clear('tok-name', 'tok-amount', 'tok-state');
      await go('tokens');
      await type(field('tok-name'), 'YOURS');
      await type(field('tok-amount'), '1,000,000');
      await sign($('[data-act="token"]', stage), { title: 'Make a token', label: 'You get', value: '1,000,000 YOURS', fee: 0.19, rows: [['Made in', 'Everyday']] });
      await land(field('tok-state'), ['YOURS', 'Just now · New token', '+1,000,000', true], (el) => {
        settle(el, 'Made', 'good');
        const tr = document.createElement('tr');
        tr.className = 'is-new';
        tr.innerHTML = '<td><span class="asset"><span class="coin token">Y</span><b>YOURS</b><span class="tag good">New</span></span></td><td class="muted">Everyday</td><td class="num">1,000,000</td><td class="num muted">no price</td>';
        $('[data-holdings]', stage)?.append(tr);
        setTotal(total - 0.19);
      });
    },
  };
  const ORDER = ['send', 'receive', 'contract', 'token'];
  const LENGTH = { send: 13600, receive: 10400, contract: 14200, token: 12400 }; // about how long each takes, for the line under its name

  function mark(name) {
    all('[data-scene]', tabs).forEach((b) => {
      b.setAttribute('aria-pressed', String(b.dataset.scene === name));
      b.style.setProperty('--scene-ms', `${LENGTH[b.dataset.scene]}ms`);
    });
  }

  /** As it was at the start, so a round can begin again. */
  function fresh() {
    home.innerHTML = START.home;
    total = START.total;
    usdm = START.usdm;
  }

  async function run(from) {
    const mine = turn;
    pop.dataset.away = '';
    delete cursor.dataset.on;
    all('[aria-busy]', stage).forEach((el) => el.removeAttribute('aria-busy'));
    all('[data-typing]', stage).forEach((el) => { delete el.dataset.typing; });
    show('home');
    try {
      for (let i = ORDER.indexOf(from); ; i = (i + 1) % ORDER.length) {
        if (i === 0) fresh();
        mark(ORDER[i]);
        await wait(900);
        await SCENES[ORDER[i]]();
      }
    } catch (why) {
      if (why !== LEFT) throw why;
      if (mine === turn) return;
    }
  }

  tabs?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-scene]');
    if (!b || still.matches) return;
    turn += 1;
    wake();
    const w = wakers; wakers = []; w.forEach((go) => go());
    fresh();
    setTimeout(() => run(b.dataset.scene), 0);
  });

  new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; wake(); }, { threshold: 0.2 }).observe(stage);
  document.addEventListener('visibilitychange', wake);
  still.addEventListener('change', wake);

  // Asked for less motion: the picture stays as it was drawn, wallet open, nothing moving.
  if (!still.matches) run('send');
})();
