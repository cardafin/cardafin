// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the popup and the approval window share: making elements, the parts
// of the look (the dark bar, a box, a row, a notice), and calling the
// background. The parts are the Cardafin Design System's (ui/cds/): this file
// only writes their markup. Text always goes in as text (textContent), never
// as markup, and nothing here loads anything from outside the package.

import { copyThenClear } from '../lib/clipboard.js';
import { strengthMeter, waitLeft, waitWords } from './logic.js';
import { encode, pathOf } from './qr.js';

const SVG = 'http://www.w3.org/2000/svg';

/** h('button.btn.primary', { onclick, disabled }, 'Text', child, …) */
export function h(spec, props = {}, ...children) {
  const [tag, ...classes] = spec.split('.');
  const node = document.createElement(tag || 'div');
  if (classes.length) node.className = classes.join(' ');
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'hidden' || key === 'open' || key === 'selected') node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function svg(viewBox, attrs, ...paths) {
  const node = document.createElementNS(SVG, 'svg');
  node.setAttribute('viewBox', viewBox);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  for (const p of paths) {
    const path = document.createElementNS(SVG, p.tag ?? 'path');
    for (const [k, v] of Object.entries(p)) if (k !== 'tag') path.setAttribute(k, v);
    node.append(path);
  }
  return node;
}

/** The cardafin mark, as it sits on the dark bar: two open rings. */
export function mark() {
  return svg('0 0 26 26', { role: 'img', 'aria-label': 'Cardafin' },
    { d: 'M19 8.2a7.4 7.4 0 1 0 0 9.6', fill: 'none', stroke: '#9FB4E0', 'stroke-width': '2.6' },
    { d: 'M15.6 10.6a3.6 3.6 0 1 0 0 4.8', fill: 'none', stroke: '#FFFFFF', 'stroke-width': '2' });
}

/** Ask the background. Resolves the value; throws { code, message }. */
export async function call(method, params = {}) {
  let answer;
  try {
    answer = await chrome.runtime.sendMessage({ type: 'ui', method, params });
  } catch {
    throw { code: 'INVALID', message: 'The wallet is restarting. Try again.' };
  }
  if (!answer?.ok) throw answer?.error ?? { code: 'INVALID', message: 'The wallet did not answer.' };
  return answer.value;
}

/** addr_test1qzz2qa4ujvwt2kxe…uqr4lhmy */
export function short(text, head = 26, tail = 8) {
  const s = String(text ?? '');
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/**
 * A Copy button for something public (an address, a transaction id, an account public key): copies
 * `text`, says so for a moment, and takes it off the clipboard again after a minute if the page is
 * still open (lib/clipboard.js, which refuses anything that looks like a recovery phrase or a key).
 */
export function copyButton(text, label = 'Copy', props = {}) {
  const button = h('button.btn.sm', { type: 'button', title: 'Copied things are cleared from the clipboard after a minute while this stays open', ...props }, label);
  button.addEventListener('click', async () => {
    try {
      await copyThenClear(typeof text === 'function' ? text() : text);
      button.textContent = 'Copied';
    } catch {
      button.textContent = 'Not copied';
    }
    setTimeout(() => { button.textContent = label; }, 1200);
  });
  return button;
}

/** The network: the system's badge, a dot and its name. Amber on test networks, green on mainnet. */
export function net(state) {
  return h(`span.net${state.testNetwork ? '.test' : ''}`, { id: 'net', title: state.testNetwork ? 'A test network: the money is made up' : 'Mainnet: real money' }, state.networkName);
}

/** The network as a picker, for the popup's dark bar: its dot, then a select. */
export function netPicker(state, onchange) {
  return h('label.netpick', { title: state.testNetwork ? 'A test network: the money is made up' : 'Mainnet: real money' },
    h(`i.dot${state.testNetwork ? '.warn' : ''}`, { 'aria-hidden': 'true' }),
    h('select.select.sm.auto', { id: 'network', 'aria-label': 'Network', onchange: (e) => onchange(e.currentTarget.value) },
      state.networks.map((n) => h('option', { value: n.id, selected: n.id === state.network }, n.name))));
}

/** The dark bar on top: the mark, "Web Wallet", and whatever belongs at the right. */
export function slimbar(...right) {
  return h('header.slimbar', {}, h('div.brand', {}, mark(), h('span', {}, 'Web Wallet')), right);
}

/** The pair rows made by `row`: `parts` puts them in a `.pairs`. */
const PAIRS = new WeakSet();

/**
 * The children of a box (or of anything that holds rows), as the design system has them: a run of pair rows goes in
 * a `.pairs`, a run of `.item` rows in an `.items`, and everything else stays where it is. -> [nodes]
 */
export function parts(...children) {
  const out = [];
  let run = null;
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    const node = child instanceof Node ? child : document.createTextNode(String(child));
    const kind = PAIRS.has(node) ? 'pairs' : node.nodeType === 1 && node.classList.contains('item') ? 'items' : null;
    if (!kind) { run = null; out.push(node); continue; }
    if (run?.kind !== kind) { run = { kind, node: h(`div.${kind}`) }; out.push(run.node); }
    run.node.append(node);
  }
  return out;
}

/** A white box; `title` (with `acts` at its right) gives it a grey head. Its rows are grouped by `parts`. */
export function box({ title, acts, id, cls } = {}, ...children) {
  return h(`section.box${cls ? `.${cls}` : ''}`, { id },
    title ? h('div.box-head', {}, h('h2', {}, title), acts ? h('div.tools', {}, acts) : null) : null,
    parts(children));
}

/** A pair: a muted label at the left, the value at the right (several lines stand one under the other). `cls` 'over': the label over a long value. */
export function row(label, value, cls = '', props = {}) {
  const node = h(`div${cls ? `.${cls}` : ''}`, props, h('span', {}, label), h('span.stack.tight', {}, value));
  PAIRS.add(node);
  return node;
}

/**
 * A tinted, bordered notice: 'accent' (to know), 'warn' (take care), 'bad' (danger), 'good' (done). It is the
 * system's `.note`; `notice` is kept beside it as a name with no style, for the journeys outside this folder that
 * look for `.notice.bad` in an approval window.
 */
export function notice(tone, props, ...children) {
  return h(`div.note.${tone}.notice`, { role: tone === 'bad' ? 'alert' : undefined, ...props }, h('div.stack.tight', {}, children));
}

/** A QR code of `text`, drawn as one path. Dark on white in both themes, so any camera reads it. */
export function qr(text, props = {}, { ecl = 'M', label = 'QR code of the address' } = {}) {
  const { d, size } = pathOf(encode(text, { ecl }));
  const node = svg(`0 0 ${size} ${size}`, { role: 'img', 'aria-label': label, 'shape-rendering': 'crispEdges', class: 'qr', ...props },
    { tag: 'rect', width: String(size), height: String(size), fill: '#FFFFFF' },
    { d, fill: '#1F2328' });
  return node;
}

/**
 * After wrong passwords the next try has to wait. Keeps `button` off and
 * `label` saying "Try again in 15 s" until `notBefore` (ms), then puts the
 * button back. Returns a function that stops it.
 */
export function holdUntil(notBefore, button, label, clock = () => Date.now()) {
  let timer;
  const tick = () => {
    const left = waitLeft(notBefore, clock());
    button.disabled = left > 0;
    label.textContent = waitWords(left);
    label.hidden = left === 0;
    if (left === 0) clearInterval(timer);
  };
  tick();
  if (waitLeft(notBefore, clock()) > 0) timer = setInterval(tick, 250);
  return () => clearInterval(timer);
}

/** A password field: label, input, and a hint under it. */
export function passwordField(id, label, { hint, autofocus } = {}) {
  return h('div.field', {}, h('label', { for: id }, label), h('input.input', { id, type: 'password', autocomplete: 'off', autofocus }), hint ? h('span.hint', {}, hint) : null);
}

/** A switch: on or off, with its words beside it. `say` is one line under the label. */
export function toggle(id, label, checked, onchange, say = null, props = {}) {
  return h('label.item', {},
    h('span.grow.stack.tight', {}, h('span', {}, label), say ? h('span.small.muted', {}, say) : null),
    h('input.switch', { type: 'checkbox', role: 'switch', id, checked: Boolean(checked), onchange: (e) => onchange(e.currentTarget.checked, e.currentTarget), ...props }));
}

/** How strong the wallet finds a password: four bars and its words. Returns { node, set({ score, words }) }. */
export function strengthLine(id = 'strength') {
  const bars = h('span.meter', { 'aria-hidden': 'true' }, [0, 1, 2, 3].map(() => h('i')));
  const words = h('span', { id }, 'At least 8 characters. Longer is stronger.');
  const node = h('span.hint.row', {}, bars, words);
  return {
    node,
    set(answer) {
      const m = strengthMeter(answer?.score);
      bars.dataset.tone = m.tone;
      [...bars.children].forEach((bar, i) => bar.toggleAttribute('data-on', i < m.bars));
      words.textContent = answer?.words ?? 'At least 8 characters. Longer is stronger.';
    },
  };
}

/** Save text as a file on this computer: the browser's own download, of a blob made here. Nothing is sent anywhere. */
export function saveFile(filename, text, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: filename, hidden: true });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A "Choose a file" button: reads the chosen file as text and hands it to `onText(text, name)`. Files over `max` characters are refused. */
export function fileButton(label, onText, { id, accept = '.json,.txt,text/plain,application/json', max = 5_000_000 } = {}) {
  const input = h('input', { type: 'file', id: id ? `${id}-input` : undefined, accept, hidden: true });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > max) { onText(null, file.name); return; }
    onText(await file.text(), file.name);
  });
  return h('span.filepick', {}, input, h('button.btn', { type: 'button', id, onclick: () => input.click() }, label));
}

/** Is this page a full tab (popup.html?tab=1), not the toolbar popup? */
export const inTab = () => new URLSearchParams(location.search).get('tab') === '1';

/** Open a place of the wallet in a full tab: room for a long task, and a file dialog does not close it. */
export function openTab(place, extra = {}) {
  const q = new URLSearchParams({ tab: '1', go: place, ...extra });
  return chrome.tabs.create({ url: chrome.runtime.getURL(`ui/popup.html?${q}`) });
}

/** A text field with its label and a hint under it. */
export function field(id, label, props = {}, hint = null) {
  const spec = props.rows ? 'textarea.input' : `input.input${props.mono ? '.num' : ''}`;
  const { mono: _mono, ...rest } = props;
  return h('div.field', {}, h('label', { for: id }, label), h(spec, { id, autocomplete: 'off', spellcheck: 'false', ...rest }), hint ? (typeof hint === 'string' ? h('span.hint', {}, hint) : hint) : null);
}

/** Nothing here yet: one quiet line in the middle of a box. */
export const empty = (text, props = {}) => h('div.empty', props, h('p', {}, text));

/** A small tag. tone: '' | 'accent' | 'good' | 'warn' | 'bad'. */
export const tag = (text, tone = '', props = {}) => h(`span.tag${tone ? `.${tone}` : ''}`, props, text);
