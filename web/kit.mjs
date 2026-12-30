// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The small parts every page is built from: making elements, showing money
// and time, what you chose (theme, Show details), and the few moving pieces
// (a window over the page, a side sheet, a toast, a segmented choice, copy),
// and the parts of the design: box, pill, stepper, notice, codeBox.
// No framework; plain DOM.
//
// How things look and what the moving pieces do is the Cardafin Design
// System's (web/cds/, a copy: tokens.css, cds.css, cds.js). This file makes
// its markup and hands the behaviour to window.CDS, which every page loads
// with <script src="/cds/cds.js" defer> before its own module.

/** The design system's script. Asked for when it is used, so this file can be read where there is no page (the tests). */
const cds = () => globalThis.CDS;

/** Children as h() takes them (nested lists, text, nothing) → a flat list of nodes, as CDS takes them. */
const nodes = (children) => [children].flat(Infinity)
  .filter((c) => c !== undefined && c !== null && c !== false)
  .map((c) => (c instanceof Node ? c : document.createTextNode(String(c))));

/** h('a.btn.primary', { href: '/send', onclick }, 'Send') */
export function h(spec, props, ...children) {
  if (props !== null && (typeof props !== 'object' || props instanceof Node || Array.isArray(props))) {
    children.unshift(props);
    props = null;
  }
  const [tag, ...classes] = spec.split('.');
  const el = document.createElement(tag || 'div');
  if (classes.length) el.className = classes.join(' ');
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = `${el.className} ${value}`.trim();
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style') setStyle(el, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key in el && !key.startsWith('aria') && key !== 'list' && key !== 'form') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  if (tag === 'input' || tag === 'textarea') plainField(el);
  add(el, children);
  return el;
}

/**
 * A `style` prop, always through the CSSOM (`el.style`), never as a style=""
 * attribute. The site's Content-Security-Policy is `style-src 'self'`: it
 * blocks the attribute (in markup, via setAttribute, via innerHTML) and
 * inline <style>, and does not block what a script does to `el.style`.
 * Text is taken as declarations ("left: 4px; --fill: 60%"); an object is
 * taken key by key, and a custom property ("--fill") or a dashed name
 * ("background-color") goes through setProperty, which plain assignment
 * silently ignores.
 */
function setStyle(el, value) {
  if (typeof value === 'string') {
    el.style.cssText = value;
    return;
  }
  for (const [name, v] of Object.entries(value)) {
    if (v === undefined || v === null || v === false) continue;
    if (name.includes('-')) el.style.setProperty(name, String(v));
    else el.style[name] = v;
  }
}

/** Autocomplete values that mean a real credential or contact field: those keep what they say. */
const MEANT = new Set(['email', 'username', 'current-password', 'new-password', 'one-time-code', 'name', 'tel']);
const NOT_TEXT = new Set(['checkbox', 'radio', 'file', 'date', 'datetime-local', 'time', 'password', 'email', 'hidden', 'range', 'color', 'submit', 'button']);

/**
 * Mark a text field as nothing a browser or a password manager should fill
 * in or offer to save: a search, an amount, a note, a @name to pay. Every
 * such field made with h() gets this by itself; a field that says what it is
 * for (`autocomplete: 'email'`, a password, the 6-digit code) is left alone.
 */
export function plainField(el) {
  if (NOT_TEXT.has(el.type) || MEANT.has(el.getAttribute('autocomplete') ?? '')) return el;
  const set = { autocomplete: 'off', autocorrect: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true', 'data-bwignore': '', 'data-form-type': 'other' };
  for (const [k, v] of Object.entries(set)) el.setAttribute(k, v);
  return el;
}

function add(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Replace what is inside `el`. */
export function fill(el, ...children) {
  el.replaceChildren();
  add(el, children);
  return el;
}

export const $ = (selector, root = document) => root.querySelector(selector);

// ---- what you chose: theme, Show details -------------------------------

const prefListeners = new Set();
const tellPrefs = () => { for (const fn of prefListeners) fn(prefs); };

/** The theme (System, Light, Dark) and "Show details". /cds/theme.js keeps both and applies them before a page draws. */
export const prefs = {
  /** 'system' | 'light' | 'dark' */
  get theme() { return cds()?.theme ?? 'system'; },
  set theme(value) { cds().theme = value; cds().refresh(); tellPrefs(); },
  /** Show details: derivation paths, policy ids, raw addresses, coin lists. Off by default. */
  get details() { return document.documentElement.dataset.details === 'on'; },
  set details(on) { cds().details = Boolean(on); cds().refresh(); tellPrefs(); },
  onChange(fn) { prefListeners.add(fn); return () => prefListeners.delete(fn); },
};
// A theme button (data-theme-set) or a Show details switch (data-details) is the system's own part: it
// changes the choice by itself, and whoever listens here is told all the same.
if (typeof document !== 'undefined') {
  document.addEventListener?.('cds:change', (e) => { if (e.target?.matches?.('[data-theme-set]')) tellPrefs(); });
  document.addEventListener?.('change', (e) => { if (e.target?.matches?.('input[data-details]')) tellPrefs(); });
}

/**
 * Only for people who asked for details (Profile, "Show details"): hidden
 * otherwise, with no branching in the page. One element is marked as it is;
 * text or several nodes are wrapped in a span.
 *   detail(h('div.mono', policyId))     detail('m/1852h/1815h/0h')
 */
export function detail(...children) {
  const flat = children.flat(Infinity).filter((c) => c !== undefined && c !== null && c !== false);
  if (flat.length === 1 && flat[0] instanceof Element) { flat[0].classList.add('adv'); return flat[0]; }
  return h('span.adv.mono', flat);
}

/** A grey block that stands where something is still loading: 'line', 'figure' (a big number) or 'block'. */
export const skeleton = (kind = 'line') => h(`div.skel.${kind === 'num' ? 'figure' : kind}`, { 'aria-hidden': 'true' });

/** An older "~$3,781.20" in the one style: "≈ $3,781.20". (fiatText() already writes it so.) */
export const approx = (text) => String(text ?? '').replace(/^~/, '\u2248 ');

// ---- money -----------------------------------------------------------

const MILLION = 1_000_000n;
const group = (n) => n.toLocaleString('en-US');

/** "4500000" lovelace → "4.50". Two decimals, rounded down. `full` keeps all six when they matter. */
export function adaNumber(lovelace, { full = false } = {}) {
  let n = BigInt(lovelace ?? 0);
  const sign = n < 0n ? '-' : '';
  if (n < 0n) n = -n;
  const whole = group(n / MILLION);
  const frac = (n % MILLION).toString().padStart(6, '0');
  return `${sign}${whole}.${full ? frac.replace(/0{1,4}$/, '') : frac.slice(0, 2)}`;
}

/** "₳4.50", with the sign in front: "+₳4.50", "-₳4.50". */
export function ada(lovelace, { sign = false, full = false } = {}) {
  const text = adaNumber(lovelace, { full });
  const negative = text.startsWith('-');
  const plus = sign && !negative && BigInt(lovelace ?? 0) > 0n ? '+' : '';
  return `${negative ? '-' : plus}₳${negative ? text.slice(1) : text}`;
}

/** A token amount with its decimals: ("123456", 2) → "1,234.56". */
export function qty(quantity, decimals = 0) {
  let n = BigInt(quantity ?? 0);
  const sign = n < 0n ? '-' : '';
  if (n < 0n) n = -n;
  if (!decimals) return sign + group(n);
  const base = 10n ** BigInt(decimals);
  const frac = (n % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${sign}${group(n / base)}${frac ? `.${frac}` : ''}`;
}

/** What a person typed → lovelace as a string, or undefined. */
export function lovelaceOf(text) {
  const m = /^\s*([0-9]{1,12})(?:\.([0-9]{1,6}))?\s*$/.exec(String(text).replace(/,/g, ''));
  if (!m) return undefined;
  const n = BigInt(m[1]) * MILLION + BigInt((m[2] ?? '').padEnd(6, '0'));
  return n > 0n ? n.toString() : undefined;
}

/** What a person typed → the smallest units of a token with `decimals`, or undefined. */
export function unitsOf(text, decimals = 0) {
  const m = new RegExp(`^\\s*([0-9]{1,18})(?:\\.([0-9]{1,${Math.max(decimals, 1)}}))?\\s*$`).exec(String(text).replace(/,/g, ''));
  if (!m || (m[2] && !decimals)) return undefined;
  const n = BigInt(m[1]) * 10n ** BigInt(decimals) + BigInt((m[2] ?? '').padEnd(decimals, '0') || '0');
  return n > 0n ? n.toString() : undefined;
}

const SYMBOLS = { USD: '$', EUR: '€', GBP: '£', INR: '₹', JPY: '¥', AUD: 'A$', CAD: 'C$' };

/** An amount of money in a currency, always marked "about", the one way everywhere: "≈ $27,501", "≈ $5.69". */
export function fiatText(value, currency = 'USD', { sign = false } = {}) {
  if (value === undefined || value === null || Number.isNaN(value)) return '';
  const abs = Math.abs(value);
  const digits = abs >= 1000 ? 0 : 2;
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  const text = abs.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const mark = value < 0 ? '-' : sign && value > 0 ? '+' : '';
  return `\u2248 ${mark}${SYMBOLS[currency] ?? `${currency} `}${text}`;
}

// ---- names and time --------------------------------------------------

/** "addr_test1qz…k3f9" */
export function short(text, head = 12, tail = 6) {
  const s = String(text ?? '');
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

const DAY = 86_400_000;
const startOfDay = (ms) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };

/** "5 min ago", "3 h ago", "2 d ago". */
export function ago(ms, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s} s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/** "Today", "Yesterday", "Sunday, December 20". */
export function dayName(ms, now = Date.now()) {
  const days = Math.round((startOfDay(now) - startOfDay(ms)) / DAY);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(ms).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) });
}

/** "Dec 12" */
export const dateShort = (ms) => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
/** "Dec 21, 2026, 06:06 PM" */
export const dateTime = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** "06:06 PM" */
export const timeOf = (ms) => new Date(ms).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });

/** Group items by the day of `at(item)`: [{ day: 'Today', items }], newest first as given. */
export function byDay(items, at) {
  const out = [];
  for (const item of items) {
    const day = dayName(at(item));
    if (out.at(-1)?.day !== day) out.push({ day, items: [] });
    out.at(-1).items.push(item);
  }
  return out;
}

// ---- moving parts ----------------------------------------------------

/** A line at the bottom of the screen for a few seconds; it is also said to a screen reader. */
export function toast(message, { bad = false } = {}) {
  cds().toast(message, { bad });
}

/** Copy text; the button says "Copied" for a moment. */
export const copyText = (text, button) => cds().copy(text, button);

export const copyButton = (text, label = 'Copy', cls = 'btn.sm') =>
  h(`button.${cls}`, { type: 'button', onclick: (e) => copyText(typeof text === 'function' ? text() : text, e.currentTarget) }, label);

/**
 * A window over the page: the browser's own <dialog>, made by CDS.dialog.
 * Returns { el, body, close }. Escape and a click outside close it; Tab stays
 * inside it; focus goes back where it was.
 * `side: true` makes it a sheet on the right edge (a receipt, a wallet).
 */
export function modal({ title, body = [], foot, wide = false, side = false, onClose } = {}) {
  return cds().dialog({ title, body: nodes(body), foot: foot ? nodes(foot) : undefined, wide, side, onClose: () => onClose?.() });
}

/** A sheet on the right edge of the page: modal({ side: true }). */
export const sheet = (opts = {}) => modal({ ...opts, side: true });

/** Ask before doing something. Resolves true or false. */
export const confirmBox = ({ title, text, yes = 'Yes', no = 'Cancel', danger = false }) => cds().confirm({ title, text, yes, no, danger });

/**
 * A segmented choice. options: [{ value, label }]. Calls onChange(value).
 * Returns the element; el.value reads the choice, el.set(v) changes it quietly.
 */
export function seg(options, value, onChange, { cls = 'seg', label } = {}) {
  const el = h(`div.${cls}`, { role: 'group', 'aria-label': label });
  const paint = () => {
    for (const b of el.children) b.setAttribute('aria-pressed', String(b.dataset.value === String(el.value)));
  };
  el.value = value;
  el.set = (v) => { el.value = v; paint(); };
  for (const o of options) {
    el.append(h('button', { type: 'button', dataset: { value: String(o.value) }, onclick: () => { el.set(o.value); onChange?.(o.value); } }, o.label));
  }
  paint();
  return el;
}

/** The small (i): press it to read `text` (the system shows it, and says it). */
export const info = (text) => h('button.info', { type: 'button', 'aria-label': text, 'data-tip': text }, 'i');

/** A menu under a button. items: [{ label, onclick, href }], or a function that returns them when it opens. */
export function menuButton(label, items, cls = 'btn.sm') {
  return cds().menu(h(`button.${cls}`, { type: 'button' }, label, h('span.caret', { 'aria-hidden': 'true' })), items);
}

// ---- the parts of the industrial design: box, pill, steps, notice, code ----

/**
 * A box: a white panel with a grey header bar.
 *   box({ title: 'Holdings', tools: [seg, button], foot: [...], id, cls: 'lead' }, table)
 * `tools` sit on the right of the header; `foot` is the grey bar at the bottom.
 */
export function box({ title, tools, foot, id, cls = '', tag = 'section', level = 'h2' } = {}, ...body) {
  return h(`${tag}.box${cls ? `.${cls}` : ''}`, { id },
    title || tools ? h('div.box-head', typeof title === 'string' ? h(level, title) : title, tools ? h('div.tools', tools) : null) : null,
    body,
    foot ? h('div.box-foot', foot) : null);
}

/** A small label with a tinted ground: pill('In', 'good'). Kinds: good, accent, warn, bad, or none for grey. */
export const pill = (text, kind = '') => h(`span.tag${kind ? `.${kind}` : ''}`, text);

/** The label of something that happened: In, Out, Moved, Reward, Staking, Made, Burned, Waiting. */
export function kindPill(item) {
  if (item.status === 'waiting') return pill('Waiting', 'warn');
  if (item.kind === 'rewards') return pill('Reward', 'warn');
  if (item.kind === 'move') return pill('Moved');
  if (item.kind === 'staking') return item.status === 'collected' ? pill('Reward', 'warn') : pill('Staking', 'accent');
  if (item.kind === 'mint') return item.status === 'burned' ? pill('Burned') : pill('Made', 'accent');
  if (item.kind === 'contract') return pill('Contract', 'accent');
  if (item.direction === 'in') return pill('In', 'good');
  if (item.direction === 'out') return pill('Out');
  return pill('Other');
}

/** Where you are in something with steps: stepper(['Who and how much', 'Check it', 'Approve in your wallet'], 0). */
export function stepper(labels, at = 0, { label = 'Steps' } = {}) {
  const el = h('ol.stepper', { 'aria-label': label });
  el.set = (n) => fill(el, labels.map((text, i) => h('li', { 'data-state': i < n ? 'done' : undefined, 'aria-current': i === n ? 'step' : undefined }, h('span', text))));
  el.set(at);
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';
/** A small line icon: 'info', 'check', 'alert'. */
export function icon(name) {
  const el = document.createElementNS(SVG, 'svg');
  el.setAttribute('viewBox', '0 0 16 16');
  el.setAttribute('width', '16');
  el.setAttribute('height', '16');
  el.setAttribute('aria-hidden', 'true');
  const parts = {
    info: [['circle', { cx: 8, cy: 8, r: 7 }], ['path', { d: 'M8 7v4M8 4.6v.6' }]],
    check: [['circle', { cx: 8, cy: 8, r: 7 }], ['path', { d: 'M4.8 8.2l2.2 2.2 4.2-4.6' }]],
    alert: [['path', { d: 'M8 1.8l6.6 11.8H1.4z' }], ['path', { d: 'M8 6.4v3.4M8 11.4v.6' }]],
  }[name] ?? [];
  for (const [tag, attrs] of parts) {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries({ fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, ...attrs })) n.setAttribute(k, v);
    el.append(n);
  }
  return el;
}

/** A notice with its icon: notice('accent', 'Arrives in about 20 seconds.'). Kinds: accent (to know), good, warn, bad. */
export function notice(kind, ...children) {
  const name = kind === 'good' ? 'check' : kind === 'warn' || kind === 'bad' ? 'alert' : 'info';
  return h(`div.note${kind ? `.${kind}` : ''}`, { role: kind === 'bad' ? 'alert' : undefined }, icon(name), h('div', children));
}

/** Code to copy: a mono box with a Copy button in its corner. */
export function codeBox(text, { label = 'Copy' } = {}) {
  const pre = h('pre', text);
  return h('div.codebox', pre, h('button.btn.sm', { type: 'button', onclick: (e) => copyText(pre.textContent, e.currentTarget) }, label));
}

/** Ten small blocks filled to `percent` (red past 100). */
export function fillBar(percent) {
  const on = Math.max(0, Math.min(10, Math.round(percent / 10)));
  return h(`span.bar${percent > 100 ? '.over' : ''}`, { 'aria-hidden': 'true' }, Array.from({ length: 10 }, (_, i) => h('i', { 'data-on': i < on ? true : undefined })));
}

/** The round coin or square token mark, with a picture when there is one. */
export function coinMark(asset, { lg = false, sm = false } = {}) {
  const isAda = !asset || asset === 'lovelace' || asset.unit === 'lovelace';
  const el = h(`span.coin${isAda ? '' : '.token'}${lg ? '.lg' : ''}${sm ? '.sm' : ''}`, { 'aria-hidden': 'true' });
  if (isAda) el.textContent = '₳';
  else if (asset.image && /^(data:image\/|https:\/\/|\/)/.test(asset.image)) el.append(h('img', { src: asset.image, alt: '' }));
  else el.textContent = String(asset.ticker ?? asset.name ?? '?').charAt(0).toUpperCase();
  return el;
}

/** A simple line or column chart as inline SVG. points: [{ x: label, y: number }]. */
export function chart(points, { kind = 'line', height = 200, format = (v) => String(Math.round(v)) } = {}) {
  const NS = 'http://www.w3.org/2000/svg';
  const W = 720, H = height, L = 56, B = 22, T = 8, R = 8;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('class', 'chart');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('role', 'img');
  const make = (tag, attrs, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text !== undefined) n.textContent = text;
    svg.append(n);
    return n;
  };
  if (!points.length) return svg;
  const ys = points.map((p) => p.y);
  const max = Math.max(...ys, 0), min = Math.min(...ys, 0);
  const span = max - min || 1;
  const px = (i) => L + (points.length === 1 ? 0 : (i / (points.length - 1)) * (W - L - R));
  const py = (v) => T + (1 - (v - min) / span) * (H - T - B);
  for (const f of [0, .5, 1]) {
    const v = min + span * f;
    make('line', { class: 'axis', x1: L, x2: W - R, y1: py(v), y2: py(v) });
    make('text', { class: 'lbl', x: L - 6, y: py(v) + 4, 'text-anchor': 'end' }, format(v));
  }
  if (kind === 'columns') {
    const w = (W - L - R) / points.length;
    points.forEach((p, i) => make('rect', { class: 'col', x: L + i * w + 1, width: Math.max(1, w - 2), y: py(p.y), height: Math.max(0, py(min) - py(p.y)) }).append(Object.assign(document.createElementNS(NS, 'title'), { textContent: `${p.x}: ${format(p.y)}` })));
  } else {
    // Stepped: a balance stays where it is until something happens.
    let d = '';
    points.forEach((p, i) => { d += i === 0 ? `M${px(i)},${py(p.y)}` : `H${px(i)}V${py(p.y)}`; });
    make('path', { class: 'ar', d: `${d}V${py(min)}H${px(0)}Z` });
    make('path', { class: 'ln', d });
  }
  const marks = points.length <= 6 ? points.map((_, i) => i) : [0, Math.floor((points.length - 1) / 3), Math.floor(((points.length - 1) * 2) / 3), points.length - 1];
  for (const i of marks) make('text', { class: 'lbl', x: px(i), y: H - 6, 'text-anchor': i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle' }, points[i].x);
  return svg;
}

/** Read and write the page's query string without reloading. */
export const query = {
  get: (key) => new URLSearchParams(location.search).get(key),
  set(values, { replace = false } = {}) {
    const q = new URLSearchParams(location.search);
    for (const [k, v] of Object.entries(values)) (v === undefined || v === null || v === '') ? q.delete(k) : q.set(k, v);
    const url = `${location.pathname}${q.size ? `?${q}` : ''}`;
    history[replace ? 'replaceState' : 'pushState'](null, '', url);
  },
};

/** Save text as a file from the browser. */
export function saveFile(name, text, type = 'text/plain') {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}

/** Run `fn` while the button shows it is busy; errors become a toast. */
export async function busy(button, fn) {
  const was = button.textContent;
  button.disabled = true;
  try {
    return await fn();
  } catch (error) {
    const text = error?.message ?? String(error);
    toast(text.charAt(0).toUpperCase() + text.slice(1), { bad: true });
    return undefined;
  } finally {
    button.disabled = false;
    button.textContent = was;
  }
}
