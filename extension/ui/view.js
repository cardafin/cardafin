// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One request, drawn: the dark "You pay" row and the fee, collateral in a box
// of its own, where it goes and who signs, then the notices. The approval
// window draws a website's request with this, and the wallet's own Send,
// Staking and Tidy up draw their confirm screen with the very same function,
// from the same kind of model (ui/logic.js approvalModel over the wallet's own
// lib/explain.js) — so a payment reads the same wherever it was started.

import { box, h, notice, row, short } from './dom.js';

function lineNodes(l) {
  if (l.pre) return h('pre.msg', {}, l.text);
  // (Both are the system's .addr. Raw data shown whole breaks anywhere; an address cut to fit stays in one piece.)
  const cls = [l.wrap ? 'addr' : l.mono ? 'addr.cut' : '', l.tone === 'amount' ? 'mono' : '', l.tone === 'warning' ? 'warn-text' : '', l.strong ? 'strong' : '', l.suspicious ? 'sus' : ''].filter(Boolean).join('.');
  // An address is cut to fit the row, with more of its end in sight than of its start; the whole of it is in the title.
  const node = h(`span${cls ? `.${cls}` : ''}`, { title: l.full ?? undefined }, l.full && l.mono ? short(l.full, 16, 10) : l.text);
  return l.detail ? [node, h(l.suspicious ? 'span.sus-note' : 'small.muted', {}, l.detail)] : node;
}

/** One row of the money box: the first "You pay" is the dark row, "You get" the green one, anything else a pair. */
function moneyRow(r, i) {
  const lines = r.lines.map(lineNodes);
  if (r.kind === 'pay' && i === 0) return h('div.pay-row', {}, h('span', {}, r.label), h('span.stack.tight', {}, lines));
  if (r.kind === 'get') return h('div.get-row', {}, h('span', {}, r.label), h('span.stack.tight', {}, lines));
  return row(r.label, lines);
}

/** The boxes of one request: money, collateral, details. `ids`: give them their ids (one request per page has them). */
function boxes(m, ids = true) {
  return [
    m.money.length ? box({ id: ids ? 'money' : undefined }, m.money.map(moneyRow)) : null,
    m.collateral ? box({ id: ids ? 'collateral' : undefined, cls: 'warn' }, h('div.risk', {},
      h('div.row.spread', {}, h('b', {}, m.collateral.label), h('span.mono', {}, m.collateral.lines.map((l, i) => [i ? h('br') : null, l.text]))),
      h('span', {}, m.collateral.wording))) : null,
    m.details.length ? box({ id: ids ? 'details' : undefined }, m.details.map((r) => row(r.label, r.lines.map(lineNodes), r.stack ? 'over' : ''))) : null,
  ];
}

/** One of several transactions, folded: "1  Pay ₳2.50   ₳2.67"; opened, it is drawn exactly like a request of one. */
function item(m) {
  const pay = m.money.find((r) => r.kind === 'pay');
  return h('details.tx', { 'data-tx': m.n },
    h('summary', {}, h('span.count', {}, m.n), h('span.grow.strong', {}, m.title), pay ? h('span.num.nowrap', {}, pay.lines.filter((l) => l.tone === 'amount').map((l) => l.text).join(', ')) : null),
    h('div.tx-body', {},
      m.danger.length ? notice('bad', {}, m.danger.map((text) => h('p', {}, text))) : null,
      boxes(m, false),
      m.links.length ? notice('warn', {}, m.links.map((text) => h('p', {}, text))) : null,
      m.said.map((text) => notice('warn', {}, text)),
      m.notes.length ? notice('accent', {}, m.notes.map((text) => h('p', {}, text))) : null));
}

/**
 * Everything under the title of a request: -> [nodes]. `m` is an approvalModel.
 * `extra`: nodes that go between the details and the notices (the connect window's choices).
 */
export function requestBody(m, extra = []) {
  return [
    m.danger.length ? notice('bad', { id: m.canApprove ? 'warnings' : 'blocked' }, m.danger.map((text) => h('p', {}, text))) : null,
    boxes(m),
    m.items.length ? h('div.stack', { id: 'items' }, m.items.map(item)) : null,
    extra,
    m.links.length ? notice('warn', { id: 'links' }, m.links.map((text) => h('p', {}, text))) : null,
    m.said.map((text) => notice('warn', { class: 'note warn notice said' }, text)),
    m.notes.length ? notice('accent', { id: 'notes' }, m.notes.map((text) => h('p', {}, text))) : null,
  ];
}
