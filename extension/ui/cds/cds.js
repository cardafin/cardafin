// SPDX-License-Identifier: Apache-2.0
// Cardafin Design System: what the parts do.
//
// Load it once, anywhere: <script src="cds.js" defer></script>. Nothing has to
// be started. It listens on the document, so what is drawn later works too.
// (Two things are set once, when the page is ready: which tab's panel shows, and
// what the theme buttons and Show details say. After drawing tabs, theme buttons,
// a wide table or a grouped address late, call CDS.refresh().)
//
// By markup alone:
//   <button data-open="id">            opens <dialog class="modal" id="id">
//   <button data-close>                closes the dialog it is in
//   <dialog class="modal" data-locked> cannot be closed by Escape, the × or a click outside (while a payment is sending)
//   <button data-menu="id">            opens <div class="menu" role="menu" id="id" hidden>
//   <div role="tablist"> <button role="tab" aria-controls="panel-id">
//   <div class="seg"> <button aria-pressed>      one of a few; fires "cds:change"
//   <th aria-sort="none"><button class="sort">   a column that sorts; fires "cds:change" with detail.direction
//   <button class="info" data-tip="…">  a line of explanation, on a press
//   <button data-copy="text">  or  data-copy-from="#id"
//   <button data-show="id">            shows and hides <ol class="words" id="id" aria-hidden="true">, or a password field
//   <ol class="words" data-phrase>     a recovery phrase typed in: a pasted phrase is split across the cells
//   <div class="seg" data-phrase-for="id">       how many words: its buttons carry value="12", "15", "24"
//   <span class="addr groups" data-groups>       a whole address, cut into fours
//   <button class="rail-menu">         shows the rail on a narrow screen
//   <button data-theme-set="dark">     and  <input type="checkbox" data-details>
//
// "cds:change" bubbles from the thing that changed. detail.value is the button's value
// attribute, or its data-value, or else: for a tab its id, for one of a few its own words
// (without any .count in it).
//
// By a call:
//   CDS.toast('Copied')                 CDS.toast('Nothing was sent.', { bad: true })
//   CDS.confirm({ title, text, yes, no, danger })      → Promise<boolean>
//   CDS.dialog({ title, body, foot, side, wide, dismissable, onClose })  → { el, body, close, lock }
//   CDS.menu(button, items)             items: [{ label, onclick, href, danger, disabled }] or a function
//   CDS.combobox(input, { source, onPick, empty, failed })   → { close, destroy }
//                                       source gives [{ label, sub, group, avatar, coin, disabled, value }]
//   CDS.phrase(ol, { valid })           → { words, clear, count }   valid(word) marks each cell
//   CDS.copy(text, button)              → Promise<boolean>; the button says "Copied" for a moment
//   CDS.announce('3 results')           says it to a screen reader, shows nothing
//   CDS.refresh()                       after drawing parts late: see above
(function () {
  'use strict';
  const CDS = (window.CDS = window.CDS || {});
  if (CDS.dialog) return; // loaded twice: the first is already listening
  const doc = document;
  let count = 0;
  const idOf = (el, kind) => el.id || (el.id = `cds-${kind}-${++count}`);
  const make = (tag, attrs = {}, ...children) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') el.className = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else el.setAttribute(k, v === true ? '' : v);
    }
    el.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return el;
  };
  const fire = (el, value, more = {}) => el.dispatchEvent(new CustomEvent('cds:change', { bubbles: true, detail: { value, ...more } }));
  // what a button is called: its own words, without a count that sits in it
  const wordsOf = (el) => { const c = el.cloneNode(true); for (const n of c.querySelectorAll('.count, .sr-only')) n.remove(); return c.textContent.trim(); };
  const valueOf = (el, otherwise) => el.getAttribute('value') || el.dataset.value || otherwise;

  // A busy button does nothing when pressed again, by pointer or by key: Send cannot go twice.
  doc.addEventListener('click', (e) => {
    if (e.target.closest?.('button[aria-busy="true"], a[aria-busy="true"]')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  const ready = (fn) => (doc.readyState === 'loading' ? doc.addEventListener('DOMContentLoaded', fn, { once: true }) : fn());

  // ---- saying things to a screen reader --------------------------------
  // Two regions that are always there, so what is put in them is read out.
  const regions = {};
  const region = (kind) => {
    if (!regions[kind]) {
      regions[kind] = make('div', { class: 'sr-only', role: kind === 'alert' ? 'alert' : 'status', 'aria-live': kind === 'alert' ? 'assertive' : 'polite', 'aria-atomic': 'true' });
      doc.body.append(regions[kind]);
    }
    return regions[kind];
  };
  CDS.announce = (message, { urgent = false } = {}) => {
    const el = region(urgent ? 'alert' : 'status');
    el.textContent = '';
    setTimeout(() => { el.textContent = message; }, 30); // a change, even when the words are the same as last time
  };
  ready(() => { region('status'); region('alert'); });

  // ---- toast -----------------------------------------------------------
  let toastEl, toastTimer;
  CDS.toast = (message, { bad = false } = {}) => {
    toastEl?.remove();
    clearTimeout(toastTimer);
    toastEl = make('div', { class: `toast${bad ? ' bad' : ''}`, 'aria-hidden': 'true', popover: 'manual' }, String(message));
    doc.body.append(toastEl);
    // Over everything, an open window too: the browser's top layer. (Where there is none, it is drawn in the page.)
    try { toastEl.showPopover(); } catch (err) { toastEl.removeAttribute('popover'); }
    CDS.announce(String(message), { urgent: bad });
    const mine = toastEl;
    toastTimer = setTimeout(() => mine.remove(), bad ? 8000 : 4000);
    return mine;
  };
  // A window opened after a toast would lie over it: put the toast back on top.
  const raiseToast = () => {
    try { if (toastEl?.isConnected && toastEl.matches(':popover-open')) { toastEl.hidePopover(); toastEl.showPopover(); } } catch (err) { /* no top layer here */ }
  };
  doc.addEventListener('toggle', (e) => { if (e.target instanceof HTMLDialogElement && e.newState === 'open') raiseToast(); }, true);
  // The page behind an open window does not scroll (cds.css). Where the scrollbar takes room,
  // that room is kept while the window is open, so the page does not jump sideways.
  const root = doc.documentElement;
  function hold(d) {
    if (!root.dataset.cdsGutter && window.innerWidth > root.clientWidth) { root.dataset.cdsGutter = '1'; root.style.scrollbarGutter = 'stable'; }
    d.addEventListener('close', () => {
      if (root.dataset.cdsGutter && !doc.querySelector('dialog.modal[open]')) { delete root.dataset.cdsGutter; root.style.scrollbarGutter = ''; }
    }, { once: true });
  }

  // ---- windows: the browser's own <dialog> -------------------------------
  // It keeps Tab inside, closes on Escape and gives the focus back by itself.
  let pressedOn = null; // a click closes a window only if it began on the veil too
  let tipClosedAt = -1e9; // when Escape last put a tip away: that Escape is not also for the window
  const locked = (d) => d.hasAttribute('data-locked');
  // When a window closes, the focus goes back to what opened it. Opened from a menu, that is the
  // menu's button: the item itself is gone by then, and the browser would leave the focus on <body>.
  function opened(d, opener) {
    const back = openMenu?.button ?? opener ?? doc.activeElement;
    hold(d);
    d.addEventListener('close', () => { if (back && back !== doc.body && back.isConnected && !d.contains(back)) back.focus(); }, { once: true });
    raiseToast();
  }
  doc.addEventListener('mousedown', (e) => { pressedOn = e.target; });
  doc.addEventListener('click', (e) => {
    const opener = e.target.closest?.('[data-open]');
    if (opener) { const d = doc.getElementById(opener.dataset.open); if (d?.showModal && !d.open) { const back = openMenu?.button ?? opener; d.showModal(); opened(d, back); } return; }
    const closer = e.target.closest?.('[data-close]');
    if (closer) { const d = closer.closest('dialog'); if (d && !locked(d)) d.close(closer.value || ''); return; }
    if (e.target instanceof HTMLDialogElement && e.target === pressedOn && e.target.classList.contains('modal') && !locked(e.target)) e.target.close('');
  });
  // Escape does not close a locked window, nor one whose tip it has just put away.
  doc.addEventListener('cancel', (e) => {
    if (e.target instanceof HTMLDialogElement && (locked(e.target) || performance.now() - tipClosedAt < 200)) e.preventDefault();
  }, true);
  doc.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    const d = doc.activeElement?.closest?.('dialog[open]') ?? [...doc.querySelectorAll('dialog[open]')].at(-1);
    if (d && locked(d)) e.preventDefault();
  });

  /**
   * A window made in script. body and foot: a node, a string, or a list of them.
   * dismissable: false, or lock() on what comes back, keeps it open until close() is called:
   * Escape, the × and a click outside do nothing. For the moment a payment is being sent.
   */
  CDS.dialog = ({ title, body = [], foot, side = false, wide = false, dismissable = true, onClose } = {}) => {
    const heading = make('h2', {}, title ?? '');
    const bodyEl = make('div', { class: 'modal-body' }, body);
    const x = make('button', { class: 'close', type: 'button', 'aria-label': 'Close', 'data-close': true }, '\u00d7');
    const el = make('dialog', { class: `modal${side ? ' side' : ''}${wide ? ' wide' : ''}`, 'aria-labelledby': idOf(heading, 'title') },
      make('div', { class: 'modal-head' }, heading, x),
      bodyEl,
      foot ? make('div', { class: 'modal-foot' }, foot) : null);
    const lock = (on = true) => {
      el.toggleAttribute('data-locked', on);
      if (on) el.setAttribute('closedby', 'none'); else el.removeAttribute('closedby');
      x.disabled = on;
    };
    const back = openMenu?.button ?? doc.activeElement;
    el.addEventListener('close', () => { el.remove(); onClose?.(el.returnValue); }, { once: true });
    doc.body.append(el);
    if (!dismissable) lock(true);
    el.showModal();
    opened(el, back);
    (el.querySelector('[autofocus]') ?? bodyEl.querySelector('input, select, textarea, button') ?? el.querySelector('.modal-foot .btn') ?? (dismissable ? x : el)).focus();
    return { el, body: bodyEl, close: (value = '') => { if (el.open) el.close(value); }, lock };
  };

  /** Ask before doing something. Resolves true only when the person says yes. */
  CDS.confirm = ({ title, text, yes = 'Yes', no = 'Cancel', danger = false } = {}) => new Promise((resolve) => {
    CDS.dialog({
      title,
      body: [make('p', {}, text ?? '')],
      foot: [
        make('button', { class: 'btn', type: 'button', 'data-close': true, value: 'no', autofocus: danger }, no),
        make('button', { class: `btn ${danger ? 'danger fill' : 'primary'}`, type: 'button', 'data-close': true, value: 'yes', autofocus: !danger }, yes),
      ],
      onClose: (value) => resolve(value === 'yes'),
    });
  });

  // ---- menu ------------------------------------------------------------
  let openMenu = null; // { button, menu, built }
  let openTip = null; // { button, tip }
  // role="menu": arrow keys move between its items. Without the role it is a small panel
  // (a head, links, a switch): Tab moves through it as through any part of the page.
  const isMenu = (menu) => menu.getAttribute('role') === 'menu';
  const itemsOf = (menu) => [...menu.querySelectorAll(isMenu(menu) ? '[role="menuitem"]:not([disabled])' : 'a[href], button:not([disabled]), input:not([disabled])')];
  function place(el, anchor, gap = 2) {
    const scrolled = el.scrollTop; // measuring lets it grow for a moment, which would lose its place
    el.style.position = 'fixed';
    el.style.top = '0px'; el.style.left = '0px'; el.style.maxHeight = '';
    const a = anchor.getBoundingClientRect(), w = el.offsetWidth, hgt = el.offsetHeight;
    const under = window.innerHeight - a.bottom - gap - 8, over = a.top - gap - 8;
    const below = hgt <= under || under >= over;
    const room = Math.max(below ? under : over, 96);
    if (hgt > room) el.style.maxHeight = `${room}px`; // a long menu scrolls inside the room there is
    el.style.top = `${Math.max(8, below ? a.bottom + gap : a.top - gap - Math.min(hgt, room))}px`;
    el.style.left = `${Math.max(8, Math.min(a.left, window.innerWidth - w - 8))}px`;
    if (scrolled) el.scrollTop = scrolled;
  }
  function closeMenu({ focus = false } = {}) {
    if (!openMenu) return;
    const { button, menu, built } = openMenu;
    openMenu = null;
    button.setAttribute('aria-expanded', 'false');
    if (built) menu.remove(); else menu.hidden = true;
    if (focus) button.focus();
  }
  function showMenu(button, menu, { built = false, at = 'first' } = {}) {
    closeMenu();
    for (const item of menu.querySelectorAll('[role="menuitem"]')) item.tabIndex = -1;
    menu.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-controls', idOf(menu, 'menu'));
    place(menu, button);
    openMenu = { button, menu, built };
    const items = itemsOf(menu);
    (at === 'last' ? items.at(-1) : items[0])?.focus();
  }
  const menuFor = (button) => {
    if (button._cdsItems) {
      const list = typeof button._cdsItems === 'function' ? button._cdsItems() : button._cdsItems;
      const menu = make('div', { class: 'menu', role: 'menu', 'aria-label': button.textContent.trim() }, list.map((it) => (it === '-' ? make('hr', {})
        : it.href ? make('a', { role: 'menuitem', href: it.href, class: it.danger ? 'danger' : null }, it.label)
          : make('button', { type: 'button', role: 'menuitem', class: it.danger ? 'danger' : null, disabled: it.disabled, onclick: it.onclick }, it.label))));
      button.after(menu);
      return { menu, built: true };
    }
    return { menu: doc.getElementById(button.dataset.menu), built: false };
  };
  /** A menu under a button, made in script. */
  CDS.menu = (button, items) => {
    button._cdsItems = items;
    button.setAttribute('data-menu', '');
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-expanded', 'false');
    return button;
  };
  doc.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-menu]');
    if (button) {
      if (openMenu?.button === button) { closeMenu(); return; }
      const { menu, built } = menuFor(button);
      if (menu) showMenu(button, menu, { built });
      return;
    }
    if (openMenu && (!openMenu.menu.contains(e.target) || e.target.closest('[role="menuitem"], a[href]'))) closeMenu({ focus: openMenu.menu.contains(e.target) && !e.target.closest('a[href]') });
  });
  doc.addEventListener('keydown', (e) => {
    const button = e.target.closest?.('[data-menu]');
    if (button && !openMenu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const { menu, built } = menuFor(button);
      if (menu) showMenu(button, menu, { built, at: e.key === 'ArrowUp' ? 'last' : 'first' });
      return;
    }
    if (!openMenu) return;
    const items = itemsOf(openMenu.menu);
    const at = items.indexOf(doc.activeElement);
    const go = (i) => { e.preventDefault(); items[(i + items.length) % items.length]?.focus(); };
    if (e.key === 'Escape') { e.preventDefault(); closeMenu({ focus: true }); }
    else if (!isMenu(openMenu.menu)) return;
    else if (e.key === 'Tab') closeMenu();
    else if (e.key === 'ArrowDown') go(at + 1);
    else if (e.key === 'ArrowUp') go(at < 0 ? -1 : at - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key.length === 1 && /\S/.test(e.key)) { // the first letter of an item goes to it
      const next = [...items.slice(at + 1), ...items.slice(0, at + 1)].find((it) => it.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      if (next) { e.preventDefault(); next.focus(); }
    }
  });
  doc.addEventListener('focusin', (e) => { if (openMenu && !isMenu(openMenu.menu) && !openMenu.menu.contains(e.target) && e.target !== openMenu.button) closeMenu(); });
  // The page scrolled or changed size: the menu and the tip go with their button. A long menu
  // scrolling inside itself is not the page moving, and placing it again would undo that scroll.
  const follow = (e) => {
    if (e?.type === 'scroll' && e.target instanceof Element && (openMenu?.menu.contains(e.target) || openTip?.tip.contains(e.target))) return;
    if (openMenu) place(openMenu.menu, openMenu.button);
    if (openTip) place(openTip.tip, openTip.button, 6);
  };
  window.addEventListener('resize', follow);
  doc.addEventListener('scroll', follow, true);

  // ---- tabs ------------------------------------------------------------
  const tabsOf = (list) => [...list.querySelectorAll('[role="tab"]')].filter((t) => t.closest('[role="tablist"]') === list);
  function selectTab(tab, { focus = false } = {}) {
    const list = tab.closest('[role="tablist"]');
    for (const t of tabsOf(list)) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      const panel = t.getAttribute('aria-controls') && doc.getElementById(t.getAttribute('aria-controls'));
      if (panel) panel.hidden = !on;
    }
    if (focus) tab.focus();
    fire(tab, valueOf(tab, tab.id));
  }
  doc.addEventListener('click', (e) => {
    const tab = e.target.closest?.('[role="tab"]');
    if (tab && tab.closest('[role="tablist"]') && tab.getAttribute('aria-selected') !== 'true' && !tab.disabled && tab.getAttribute('aria-disabled') !== 'true') selectTab(tab);
  });
  doc.addEventListener('keydown', (e) => {
    const tab = e.target.closest?.('[role="tab"]');
    const list = tab?.closest('[role="tablist"]');
    if (!list) return;
    const tabs = tabsOf(list).filter((x) => x === tab || (!x.disabled && x.getAttribute('aria-disabled') !== 'true')), at = tabs.indexOf(tab);
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    selectTab(tabs[(to + tabs.length) % tabs.length], { focus: true });
  });

  // ---- one of a few (a segmented control) --------------------------------
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('.seg > [aria-pressed]');
    if (!b || b.hasAttribute('data-theme-set') || b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-disabled') === 'true') return;
    for (const sib of b.parentElement.children) if (sib.hasAttribute('aria-pressed')) sib.setAttribute('aria-pressed', String(sib === b));
    fire(b, valueOf(b, wordsOf(b)));
  });

  // ---- a column that sorts ----------------------------------------------
  // The script says which way (aria-sort on the th) and tells the page; the page puts the rows in order.
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('th .sort');
    const th = b?.closest('th');
    if (!th) return;
    const direction = th.getAttribute('aria-sort') === 'ascending' ? 'descending' : 'ascending';
    for (const other of th.parentElement.children) if (other.hasAttribute('aria-sort')) other.setAttribute('aria-sort', 'none');
    th.setAttribute('aria-sort', direction);
    CDS.announce(`${wordsOf(b)}, ${direction}`);
    fire(b, valueOf(b, wordsOf(b)), { direction });
  });

  // ---- a line of explanation, on a press ---------------------------------
  function closeTip() {
    if (!openTip) return;
    openTip.tip.remove();
    openTip.button.setAttribute('aria-expanded', 'false');
    openTip.button.removeAttribute('aria-describedby');
    openTip = null;
  }
  doc.addEventListener('click', (e) => {
    const button = e.target.closest?.('[data-tip]');
    const was = openTip?.button;
    if (openTip && !openTip.tip.contains(e.target)) closeTip();
    if (!button || was === button) return;
    const tip = make('div', { class: 'tip', role: 'tooltip' }, button.dataset.tip);
    button.after(tip); // beside its button, so it is in the same part of the page for a screen reader
    place(tip, button, 6);
    button.setAttribute('aria-expanded', 'true');
    button.setAttribute('aria-describedby', idOf(tip, 'tip'));
    CDS.announce(button.dataset.tip);
    openTip = { button, tip };
  });
  // Escape puts the tip away, and only the tip: not the window it is in.
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && openTip) { e.stopPropagation(); e.preventDefault(); tipClosedAt = performance.now(); closeTip(); } }, true);
  doc.addEventListener('focusout', (e) => { if (openTip && e.target === openTip.button) closeTip(); });

  // ---- a field that suggests (combobox) ----------------------------------
  /**
   * source(text) returns, or resolves to, a list of { label, sub, group, avatar, coin, disabled, value }.
   * avatar and coin are the letter in a person's circle or a token's square; a disabled one is shown
   * (its `sub` says why) and cannot be chosen. onPick(option) is called with the one chosen.
   * `empty` is said when the list is empty, `failed` when source throws or rejects.
   * The input must sit in a <div class="combo">.
   */
  CDS.combobox = (input, { source, onPick, empty = 'Nothing found', failed = 'Could not look that up. Try again.', label } = {}) => {
    const holder = input.closest('.combo') ?? input.parentElement;
    const list = make('ul', { class: 'listbox', role: 'listbox', hidden: true, 'aria-label': label ?? input.getAttribute('aria-label') ?? 'Suggestions' });
    holder.append(list);
    const SET = { role: 'combobox', 'aria-autocomplete': 'list', 'aria-expanded': 'false', 'aria-controls': idOf(list, 'list'), autocomplete: 'off' };
    const was = Object.fromEntries(Object.keys(SET).map((k) => [k, input.getAttribute(k)]));
    for (const [k, v] of Object.entries(SET)) input.setAttribute(k, v);
    let options = [], active = -1, turn = 0;
    const els = () => [...list.querySelectorAll('[role="option"]')];
    const mark = (i) => {
      active = i;
      els().forEach((el, n) => el.setAttribute('aria-selected', String(n === i)));
      const el = els()[i];
      if (el) { input.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } else input.removeAttribute('aria-activedescendant');
    };
    // turn++: an answer still on its way belongs to a list that has been closed, and is dropped
    const close = () => { turn++; list.hidden = true; input.setAttribute('aria-expanded', 'false'); mark(-1); };
    const pick = (i) => { const o = options[i]; if (!o || o.disabled) return; close(); onPick?.(o); };
    const show = async () => {
      const mine = ++turn;
      let found = [], broke = false;
      try { found = (await source(input.value)) ?? []; } catch (err) { broke = true; }
      if (mine !== turn || doc.activeElement !== input) return; // a newer keystroke has asked since, or the field was left
      options = found;
      list.textContent = '';
      let group;
      found.forEach((o, i) => {
        if (o.group && o.group !== group) { group = o.group; list.append(make('li', { class: 'listbox-group', role: 'presentation' }, group)); }
        const el = make('li', { role: 'option', id: `${list.id}-${i}`, 'aria-selected': 'false', 'aria-disabled': o.disabled ? 'true' : null },
          o.avatar ? make('span', { class: 'avatar', 'aria-hidden': 'true' }, o.avatar) : null,
          o.coin ? make('span', { class: 'coin token', 'aria-hidden': 'true' }, o.coin) : null,
          make('span', { class: 'what' }, make('span', {}, o.label), o.sub ? make('span', {}, o.sub) : null));
        el.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps the focus
        el.addEventListener('click', () => pick(i));
        list.append(el);
      });
      const none = broke ? failed : empty;
      if (!found.length) list.append(make('li', { class: 'listbox-none', role: 'presentation' }, none));
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mark(-1);
      CDS.announce(found.length ? `${found.length} ${found.length === 1 ? 'suggestion' : 'suggestions'}` : none, { urgent: broke });
    };
    const onInput = () => { if (input.value.trim()) show(); else close(); };
    const step = (by) => { // the next one that can be chosen, going round
      let i = active;
      for (let n = 0; n < options.length; n++) {
        i = i < 0 ? (by > 0 ? 0 : options.length - 1) : (i + by + options.length) % options.length;
        if (!options[i].disabled) return i;
      }
      return -1;
    };
    const onKey = (e) => {
      const open = !list.hidden;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!open) { show(); return; }
        if (!options.length) return;
        mark(step(e.key === 'ArrowDown' ? 1 : -1));
      } else if (e.key === 'Enter' && open && active >= 0) { e.preventDefault(); pick(active); }
      else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close(); }
    };
    const onBlur = () => { turn++; setTimeout(close, 0); };
    input.addEventListener('input', onInput);
    input.addEventListener('keydown', onKey);
    input.addEventListener('blur', onBlur);
    return {
      close, list,
      destroy() {
        turn++;
        input.removeEventListener('input', onInput); input.removeEventListener('keydown', onKey); input.removeEventListener('blur', onBlur);
        list.remove();
        input.removeAttribute('aria-activedescendant');
        for (const [k, v] of Object.entries(was)) { if (v === null) input.removeAttribute(k); else input.setAttribute(k, v); }
      },
    };
  };

  // ---- copy ------------------------------------------------------------
  CDS.copy = async (text, button) => {
    try {
      await navigator.clipboard.writeText(text);
      if (button && !button.children.length) {
        button.dataset.cdsLabel ??= button.textContent; // pressed again while it says "Copied": the real label is still kept
        button.textContent = 'Copied';
        CDS.announce('Copied');
        clearTimeout(button._cdsCopied);
        button._cdsCopied = setTimeout(() => { if ('cdsLabel' in button.dataset) { button.textContent = button.dataset.cdsLabel; delete button.dataset.cdsLabel; } }, 1400);
      } else CDS.toast('Copied');
      return true;
    } catch (err) {
      CDS.toast('Could not copy. Select it and copy by hand.', { bad: true });
      return false;
    }
  };
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-copy], [data-copy-from]');
    if (!b) return;
    const text = b.hasAttribute('data-copy') ? b.dataset.copy : doc.querySelector(b.dataset.copyFrom)?.textContent ?? '';
    CDS.copy(text.trim(), b);
  });

  // ---- shown only when asked: a recovery phrase, a password ----------------
  // <button data-show="id">Show</button> uncovers <ol class="words" id="id" aria-hidden="true">, or
  // turns <input type="password" id="id"> into words that can be read. Both are covered again when
  // the window is left: a phrase must not stay on a screen nobody is watching.
  const shown = new Set(); // the buttons whose thing is showing now
  function setShown(button, on) {
    const el = doc.getElementById(button.dataset.show);
    if (!el) return;
    if (el instanceof HTMLInputElement) el.type = on ? 'text' : 'password';
    else if (on) el.removeAttribute('aria-hidden'); else el.setAttribute('aria-hidden', 'true');
    if (!button.children.length) button.textContent = on ? (button.dataset.labelHide ?? 'Hide') : (button.dataset.labelShow ?? 'Show');
    if (on) shown.add(button); else shown.delete(button);
  }
  const isShown = (button) => { const el = doc.getElementById(button.dataset.show); return el instanceof HTMLInputElement ? el.type !== 'password' : el?.getAttribute('aria-hidden') !== 'true'; };
  const coverAll = () => { for (const b of [...shown]) if (b.isConnected) setShown(b, false); else shown.delete(b); };
  doc.addEventListener('click', (e) => {
    const b = e.target.closest?.('[data-show]');
    if (!b) return;
    const on = !isShown(b);
    setShown(b, on);
    CDS.announce(on ? 'Shown' : 'Hidden');
  });
  window.addEventListener('blur', coverAll);
  window.addEventListener('pagehide', coverAll);
  doc.addEventListener('visibilitychange', () => { if (doc.hidden) coverAll(); });

  // ---- a recovery phrase, typed in ----------------------------------------
  // <ol class="words" data-phrase> with an <input> in each <li>. A phrase pasted into any cell is
  // split across the cells; Space or Enter goes to the next one. Nothing typed here is kept, logged
  // or put in an event by this script: a page reads the words when it needs them, from the fields
  // or with CDS.phrase(ol).words(), and clears them when it is done.
  const phraseOf = (el) => el?.closest?.('.words[data-phrase]');
  const cellsOf = (ol) => [...ol.querySelectorAll('li > input')];
  // words apart: by spaces, new lines or commas; the numbers of a numbered list ("1. this 2) is") are dropped
  const split = (text) => text.toLowerCase().replace(/(^|\s)\d+[.):]?(?=\s|$)/g, ' ').split(/[\s,;]+/).filter(Boolean);
  function newCell(n) {
    return make('li', {}, make('input', { type: 'text', 'aria-label': `Word ${n}`, autocomplete: 'off', autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false' }));
  }
  function setCount(ol, n) {
    const cells = cellsOf(ol);
    for (let i = cells.length; i < n; i++) ol.append(newCell(i + 1));
    for (const input of cells.slice(n)) input.closest('li').remove();
    for (const b of doc.querySelectorAll(`[data-phrase-for="${ol.id}"] > [aria-pressed]`)) b.setAttribute('aria-pressed', String(Number(b.getAttribute('value')) === n));
  }
  function checkCell(ol, input) {
    const word = input.value.trim().toLowerCase();
    const bad = Boolean(word) && typeof ol._cdsValid === 'function' && !ol._cdsValid(word);
    if (bad) { input.setAttribute('aria-invalid', 'true'); if (ol.getAttribute('aria-describedby')) input.setAttribute('aria-describedby', ol.getAttribute('aria-describedby')); }
    else if (typeof ol._cdsValid === 'function') { input.removeAttribute('aria-invalid'); input.removeAttribute('aria-describedby'); }
  }
  // tells the page how far it has got: how many cells, how many filled, which are wrong. Never the words.
  function tellPhrase(ol) {
    const cells = cellsOf(ol);
    const filled = cells.filter((c) => c.value.trim()).length;
    const invalid = cells.flatMap((c, i) => (c.getAttribute('aria-invalid') === 'true' ? [i + 1] : []));
    fire(ol, filled, { count: cells.length, complete: filled === cells.length && !invalid.length, invalid });
  }
  function fillPhrase(ol, words, from) {
    const choices = [...doc.querySelectorAll(`[data-phrase-for="${ol.id}"] > [aria-pressed]`)].map((b) => Number(b.getAttribute('value')));
    if (choices.includes(words.length) && words.length !== cellsOf(ol).length) setCount(ol, words.length); // a whole phrase of another length
    const cells = cellsOf(ol);
    const start = words.length >= cells.length ? 0 : Math.min(from, cells.length - words.length); // a whole phrase starts at the first cell
    words.slice(0, cells.length - start).forEach((w, i) => { cells[start + i].value = w; checkCell(ol, cells[start + i]); });
    (cells.find((c) => !c.value.trim()) ?? cells[Math.min(start + words.length, cells.length) - 1]).focus();
    tellPhrase(ol);
  }
  doc.addEventListener('paste', (e) => {
    const ol = phraseOf(e.target);
    if (!ol || !(e.target instanceof HTMLInputElement)) return;
    const words = split(e.clipboardData?.getData('text') ?? '');
    if (words.length < 2) return; // one word: the browser pastes it as it would anywhere
    e.preventDefault();
    fillPhrase(ol, words, cellsOf(ol).indexOf(e.target));
  });
  doc.addEventListener('input', (e) => {
    const ol = phraseOf(e.target);
    if (!ol) return;
    const words = split(e.target.value);
    if (words.length > 1) { e.target.value = ''; fillPhrase(ol, words, cellsOf(ol).indexOf(e.target)); } // dictated or filled in as one
    else tellPhrase(ol);
  });
  doc.addEventListener('focusout', (e) => { const ol = phraseOf(e.target); if (ol && e.target instanceof HTMLInputElement) { checkCell(ol, e.target); tellPhrase(ol); } });
  doc.addEventListener('keydown', (e) => {
    const ol = phraseOf(e.target);
    if (!ol || !(e.target instanceof HTMLInputElement)) return;
    const cells = cellsOf(ol), at = cells.indexOf(e.target);
    if ((e.key === ' ' || e.key === 'Enter') && at < cells.length - 1) { e.preventDefault(); cells[at + 1].focus(); cells[at + 1].select(); }
    else if (e.key === ' ') e.preventDefault();
    else if (e.key === 'Backspace' && !e.target.value && at > 0) { e.preventDefault(); cells[at - 1].focus(); }
  });
  doc.addEventListener('cds:change', (e) => {
    const id = e.target.closest?.('[data-phrase-for]')?.dataset.phraseFor;
    const ol = id && doc.getElementById(id);
    if (ol && Number(e.detail.value) > 0) { setCount(ol, Number(e.detail.value)); tellPhrase(ol); }
  });
  /** valid(word) says whether a word is one of the list: each cell is marked aria-invalid as it is left. */
  CDS.phrase = (ol, { valid } = {}) => {
    if (valid) ol._cdsValid = valid;
    return {
      words: () => cellsOf(ol).map((c) => c.value.trim().toLowerCase()),
      clear: () => { for (const c of cellsOf(ol)) { c.value = ''; c.removeAttribute('aria-invalid'); c.removeAttribute('aria-describedby'); } tellPhrase(ol); },
      count: (n) => { setCount(ol, n); tellPhrase(ol); },
    };
  };

  // ---- a whole address, in fours -------------------------------------------
  // The first three groups and the last two stand out: the same letters the short form keeps.
  function groups() {
    for (const el of doc.querySelectorAll('.addr[data-groups]')) {
      if (el.children.length) continue;
      const parts = el.textContent.trim().match(/.{1,4}/g);
      if (!parts) continue;
      el.textContent = '';
      el.append(...parts.map((part, i) => make(i < 3 || i >= parts.length - 2 ? 'b' : 'span', {}, part)));
    }
  }

  // ---- the rail on a narrow screen, the theme, Show details ---------------
  const shutRail = (rail, { focus = false } = {}) => {
    const menu = rail.querySelector('.rail-menu');
    menu?.setAttribute('aria-expanded', 'false');
    if (focus) menu?.focus();
  };
  doc.addEventListener('click', (e) => {
    const menu = e.target.closest?.('.rail-menu');
    if (menu) { menu.setAttribute('aria-expanded', String(menu.getAttribute('aria-expanded') !== 'true')); return; } // the rail opens on that attribute alone
    const went = e.target.closest?.('.rail:has(.rail-menu[aria-expanded="true"]) nav a'); // a place was chosen: the rail has done its work
    if (went) shutRail(went.closest('.rail'));
    const theme = e.target.closest?.('[data-theme-set]');
    if (theme && 'theme' in CDS) { CDS.theme = theme.dataset.themeSet; CDS.refresh(); fire(theme, CDS.theme); }
  });
  doc.addEventListener('keydown', (e) => {
    // Escape shuts the open rail wherever the focus is (Safari's Tab passes over links), unless it was for something over the page
    const rail = e.key === 'Escape' && !e.defaultPrevented && !openMenu && !openTip && !doc.querySelector('dialog[open]') && doc.querySelector('.rail:has(.rail-menu[aria-expanded="true"])');
    if (rail) shutRail(rail, { focus: true });
  });
  doc.addEventListener('change', (e) => {
    if (e.target.matches?.('input[data-details]') && 'details' in CDS) { CDS.details = e.target.checked; CDS.refresh(); }
  });
  /** Make the theme buttons and the Show details switches say what is so. Call it after drawing them late. */
  CDS.refresh = () => {
    if ('theme' in CDS) for (const b of doc.querySelectorAll('[data-theme-set]')) b.setAttribute('aria-pressed', String(b.dataset.themeSet === CDS.theme));
    if ('details' in CDS) for (const i of doc.querySelectorAll('input[data-details]')) i.checked = CDS.details;
    groups();
    scrollers();
    for (const list of doc.querySelectorAll('[role="tablist"]')) {
      const tabs = tabsOf(list);
      const on = tabs.find((t) => t.getAttribute('aria-selected') === 'true') ?? tabs[0];
      for (const t of tabs) {
        t.tabIndex = t === on ? 0 : -1;
        const panel = t.getAttribute('aria-controls') && doc.getElementById(t.getAttribute('aria-controls'));
        if (panel) panel.hidden = t !== on;
      }
    }
  };
  // something that scrolls sideways can be reached and scrolled with the keyboard
  function scrollers() {
    for (const el of doc.querySelectorAll('.scroll, pre')) {
      const scrolls = el.scrollWidth > el.clientWidth + 1;
      if (scrolls && !el.hasAttribute('tabindex')) { el.tabIndex = 0; el.dataset.cdsScroll = ''; }
      else if (!scrolls && 'cdsScroll' in el.dataset) { el.removeAttribute('tabindex'); delete el.dataset.cdsScroll; }
    }
  }
  window.addEventListener('resize', scrollers);
  ready(CDS.refresh);
})();
