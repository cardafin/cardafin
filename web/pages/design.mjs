// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /design — every part of the design system, drawn live from app.css and
// kit.mjs, in the theme you have chosen. Look here before inventing anything.

import { shell, footer } from '/shell.mjs';
import {
  h, box, pill, stepper, notice, codeBox, seg, info, menuButton, coinMark, skeleton, modal, sheet, toast, confirmBox,
  copyButton, prefs, detail, kindPill, approx,
} from '/kit.mjs';

import { diagram } from '/diagram.mjs';
import { DIAGRAMS } from '/diagrams.mjs';
import { helpLink } from '/help-sheet.mjs';
import { CONTRACT_IDS, CONTRACTS, addressFan, appDemo, contractPicture, keysPicture, stageDiagram, tokensPicture, walletsJoin } from '/pictures.mjs';

const app = await shell('design', { open: true });
document.title = 'Design system · cardafin';
app.actions.append(h('a.btn', { href: '/help' }, 'Help'), h('button.btn.primary', { type: 'button', onclick: () => toast('A primary action') }, 'Primary'));

const part = (title, ...body) => box({ title, cls: 'ds-part' }, h('div.box-body', body));
const row = (...nodes) => h('div.ds-row', nodes);
const say = (text) => h('p.muted.small', text);

const COLOURS = [
  ['--bg', 'Ground'], ['--surface', 'Box'], ['--surface-2', 'Box header, subtle'], ['--line', 'Border'], ['--line-soft', 'Row line'],
  ['--fg', 'Text'], ['--muted', 'Quiet text'], ['--accent', 'Steel blue: primary'], ['--accent-tint', 'Information ground'], ['--link', 'Link'],
  ['--pos', 'In, done'], ['--pos-soft', 'Done ground'], ['--warn-soft', 'Test network, take care'], ['--warn-fg', 'Take-care text'],
  ['--neg', 'Went wrong'], ['--neg-soft', 'Went-wrong ground'], ['--dk', 'Rail, “You pay”'], ['--dk-2', 'Rail item, active'],
];

const theme = seg([{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }], prefs.theme, (v) => { prefs.theme = v; }, { label: 'Theme' });
const details = h('input.switch', { type: 'checkbox', id: 'ds-details', checked: prefs.details, onchange: (e) => { prefs.details = e.target.checked; } });

const table = h('div.scroll', h('table',
  h('thead', h('tr', h('th', 'Asset'), h('th', 'Held in'), h('th.at-end', 'Balance'), h('th.at-end', 'Value'))),
  h('tbody',
    h('tr', h('td', h('span.asset', coinMark('lovelace'), h('b', 'ADA'), h('span.muted', 'Cardano'))), h('td.muted', '3 wallets'), h('td.num', '9,932.74'), h('td.num', approx('~$3,781.20'))),
    h('tr.click', h('td', h('span.asset', coinMark({ ticker: 'DRIP' }), h('b', 'DRIP'), h('span.muted', 'Drip Coffee points'), detail(h('span.mono', 'policy 8d6d105f4d…30d5a2')))), h('td.muted', 'Everyday'), h('td.num', '800'), h('td.num', h('span.muted', 'no price'))),
    h('tr', { 'aria-current': 'true' }, h('td', h('span.asset', coinMark({ ticker: 'ATLAS' }), h('b', 'ATLAS #7'))), h('td.muted', 'Savings'), h('td.num', '1'), h('td.num', h('span.muted', 'no price'))))));

app.main.append(h('div.view',
  box({ title: 'Industrial compact', tools: [h('span.ds-set', h('label.small.muted', { for: 'ds-details' }, 'Show details'), details), theme] },
    h('div.box-body',
      h('p', 'A dark slate rail, a slim header bar, white boxes with a 1px border and a grey header bar, dense tables, one steel blue. Controls are 32px high with 14px text and 6px corners, 28px inside a box header, 40px only for an amount. Nothing is bigger.'),
      say('Geist for words, Geist Mono for every number and address. Every colour is a token with a dark twin; never write a colour into a page. No shadows inside content, no gradients, no emoji.'))),

  part('Colour', h('div.ds-swatches', COLOURS.map(([name, use]) => h('div.ds-swatch', h('div.ds-chip', { style: { '--c': `var(${name})` } }), h('b', use), h('span.mono.muted', name))))),

  part('Type',
    h('h1', 'Page or box title in content, 20px (h1)'),
    h('h2', 'Section title, 16px (h2)'),
    h('h3', 'Box title and small heading, 14px semibold (h3, .box-head h2)'),
    h('p', 'Body text, 14px. Sentence case, plain words, “you”.'),
    h('p.muted', 'Quiet text (.muted) for what explains.'),
    h('p.small.muted', 'Small text, 12px (.small): hints, column heads, captions.'),
    h('p', 'Numbers and addresses: ', h('span.num', '₳9,932.74'), ' ', h('span.num.muted', approx('~$3,781.20')), ' ', h('span.addr', 'addr_test1qz8g…rsj8sf')),
    say('An approximate value is always written “≈ $…” (kit approx()).')),

  part('Buttons',
    row(h('button.btn.primary', { type: 'button' }, 'Primary'), h('button.btn', { type: 'button' }, 'Default'), h('button.btn.danger', { type: 'button' }, 'Danger'), h('button.btn.quiet', { type: 'button' }, 'Invisible'), h('button.btn', { type: 'button', disabled: true }, 'Disabled'), h('button.linkbtn', { type: 'button' }, 'A link button')),
    row(h('button.btn.sm.primary', { type: 'button' }, 'Small primary'), h('button.btn.sm', { type: 'button' }, 'Small'), h('button.btn.sm.danger', { type: 'button' }, 'Small danger'), menuButton('Menu', [{ label: 'One thing', onclick: () => toast('One thing') }, { label: 'Another', onclick: () => toast('Another') }]), copyButton('copied text', 'Copy')),
    say('.btn is 32px; .btn.sm is 28px, for box headers and table rows. One primary button per screen. On a phone they grow to 44px.')),

  part('Choices',
    row(seg([{ value: 'all', label: 'All' }, { value: 'coins', label: 'Coins' }, { value: 'tokens', label: 'Tokens' }], 'all', () => {}, { label: 'Example' }), h('span.muted.small', 'Segmented control (kit seg())')),
    h('div.tabs', { role: 'tablist' }, h('button', { type: 'button', role: 'tab', 'aria-selected': 'true' }, 'Your address'), h('button', { type: 'button', role: 'tab', 'aria-selected': 'false' }, 'Request a payment')),
    say('Tabs with an underline (.tabs) switch the whole content of a box.'),
    row(h('label.check', h('input', { type: 'checkbox', checked: true }), 'A tick box'), h('input.switch', { type: 'checkbox', checked: true, 'aria-label': 'A switch' }), h('span.muted.small', 'Switch (.switch)'))),

  part('Fields',
    h('div.cols',
      h('div.field', h('label', { for: 'ds-a' }, 'Label'), h('input.input', { id: 'ds-a', placeholder: 'Placeholder' }), h('span.hint', 'A hint under the field.')),
      h('div.field', h('label', { for: 'ds-b' }, 'Wrong ', h('span.opt', '(optional)')), h('input.input', { id: 'ds-b', value: 'not right' }), h('span.err', 'What is wrong, in plain words.')),
      h('div.field', h('label', { for: 'ds-c' }, 'Select'), h('select.select', { id: 'ds-c' }, h('option', 'Everyday ₳7,079.42'), h('option', 'Savings')))),
    h('div.cols',
      h('div.field', h('label', { for: 'ds-d' }, 'Amount (the one 40px field)'), h('div.group.lg', h('input', { id: 'ds-d', value: '25.00', inputMode: 'decimal' }), h('span.addon', coinMark('lovelace', { sm: true }), 'ADA'))),
      h('div.field', h('label', { for: 'ds-e' }, 'Input group'), h('div.group', h('input', { id: 'ds-e', placeholder: 'name' }), h('button', { type: 'button' }, 'Check'))),
      h('div.field', h('label', { for: 'ds-f' }, 'Small, for box headers'), h('input.input.sm', { id: 'ds-f', placeholder: 'Search' }))),
    row(h('span.muted.small', 'Key hint'), h('kbd', '/'), h('kbd', 'Esc'))),

  part('Steps',
    stepper(['Who and how much', 'Check it', 'Approve in your wallet'], 1),
    say('stepper(labels, at): where you are in a task.'),
    h('ol.timeline', h('li', { 'data-state': 'done' }, h('span', 'Made by @maya'), h('span.when', '22 Dec')), h('li', { 'aria-current': 'step' }, h('span', 'Waiting for the buyer'), h('span.when', 'now')), h('li', { 'data-state': 'todo' }, h('span', 'Money and token change hands'), h('span.when', ''))),
    say('ol.timeline: what happened, in order (data-state="done", aria-current="step", data-state="todo").')),

  part('Labels and notices',
    row(pill('In', 'good'), pill('Out'), pill('Sale', 'accent'), pill('Reward', 'warn'), pill('Failed', 'bad'), kindPill({ kind: 'move' }), h('span.status', h('i.dot'), 'Live'), h('span.status', h('i.dot.warn'), 'Waiting'), info('The small (i): press to read a line of explanation.')),
    notice('accent', 'Arrives in about 20 seconds. Nothing leaves until your wallet says yes.'),
    notice('warn', 'Take care: this is a test network and the money is made up.'),
    notice('good', 'Done. It is on its way.'),
    notice('bad', 'That did not work. Nothing was sent.'),
    h('p.note', 'A neutral note (.note).')),

  part('Marks',
    row(coinMark('lovelace'), coinMark({ ticker: 'DRIP' }), coinMark({ ticker: 'PLOT' }, { lg: true }), h('span.avatar', 'B'), h('span.avatar.sm', 'B'), h('span.avatar.lg', 'M'), h('span.muted.small', 'Coins and tokens are square (ADA blue, tokens slate); people are round.'))),

  h('section.strip', { 'aria-label': 'Stat strip' },
    h('div.lead', h('div.strip-label', 'Total, 3 wallets'), h('div.strip-value', '₳9,932.74'), h('div.strip-note.num', approx('~$3,781.20'))),
    h('div', h('div.strip-label', 'You can send'), h('div.strip-value', '₳9,925.70'), h('div.strip-note', '₳7.04 stays with tokens')),
    h('div', h('div.strip-label', 'Staked'), h('div.strip-value', '100%'), h('div.strip-note', 'Pool GOLD')),
    h('div', h('div.strip-label', 'Rewards'), h('div.strip-value', '₳2.05'), h('a.strip-note', { href: '#strip' }, 'Take rewards'))),

  h('div.split',
    box({ title: 'Box with a table', cls: 'lead', tools: [seg([{ value: 'a', label: 'All' }, { value: 'b', label: 'Coins' }], 'a', () => {}, { label: 'Example' }), h('button.btn.sm', { type: 'button' }, 'Make a token')], foot: [h('button.btn', { type: 'button' }, 'Cancel'), h('button.btn.primary', { type: 'button' }, 'Save')] }, table),
    box({ title: 'Summary', cls: 'side' },
      h('div.pairs', h('div', h('span', 'Ben gets'), h('span.num', '₳25.00')), h('div', h('span', 'Network fee'), h('span.num', '₳0.17'))),
      h('div.pay-row', h('span', 'You pay'), h('span', '₳25.17')))),

  h('div.split',
    box({ title: 'Rows of things', cls: 'lead', tools: h('a', { href: '#rows' }, 'View all') },
      h('div.items',
        h('button.item', { type: 'button' }, pill('In', 'good'), h('span.what', h('span', '@ivan'), h('span', '09:12 · Lunch')), h('span.amt.pos', '+₳14.50')),
        h('button.item', { type: 'button' }, pill('Out'), h('span.what', h('span', '@judy'), h('span', 'Yesterday · Rent share')), h('span.amt', '−₳100.00')))),
    box({ title: 'Nothing yet', cls: 'side' }, h('div.empty', h('h3', 'Nothing here yet'), h('p', 'One line on what will show here, and one thing to do.'), h('div.row', h('button.btn.primary', { type: 'button' }, 'Do it'))))),

  part('Code to copy', codeBox('<script src="https://cardafin.com/widgets.js" async></script>\n<cardafin-pay to="@maya" amount="25"></cardafin-pay>'), say('codeBox(text): a mono box with Copy in its corner.')),

  part('Drawings',
    diagram(DIAGRAMS.payment),
    diagram(DIAGRAMS['contract-sell'], { caption: DIAGRAMS['contract-sell'].caption }),
    say('diagram(spec) from /diagram.mjs; every drawing is data in /diagrams.mjs. 1.5px lines, 6px corners, the blue for the path that matters, mono for amounts. It stacks top to bottom when the room is narrow, and says what it shows to a screen reader. helpLink(id) from /help-sheet.mjs is the small “?” that opens a Help answer beside the page.'),
    row(h('span', 'A point of confusion'), helpLink('send', { about: 'How paying works' }), helpLink('phrase', { text: 'What is a recovery phrase?' }))),
  part('Pictures',
    say('Where a paragraph used to explain something, a picture does (/pictures.mjs, /pictures.css). All of them are built from five glyphs: an ADA tile, a token tile, a person, the contract’s box with its lock, a clock. Each is an image with one sentence for a screen reader. Words in a picture are labels of one to four words.'),
    h('div.ds-pics', CONTRACT_IDS.map((id) => h('figure.ds-pic', h('div.px-ground', contractPicture(id)), h('figcaption.small.muted', `contractPicture('${id}') · ${CONTRACTS[id].title}`)))),
    say('A picture plays slowly and loops; it moves by transform and opacity only, stops while it is off the screen, and stands still in its last frame for whoever asked for less motion. contractPicture(id, { small: true }) leaves the words out, for a row of little ones.'),
    h('div.ds-pics', ['sell', 'borrow', 'auction'].map((id, i) => h('div.ds-pic.box', stageDiagram(id, { at: i + 1, ended: i === 1 })))),
    say('stageDiagram(id, { at, ended }) is the same picture standing still where a contract is, with its three steps: done ones ticked, the one it is at marked. contractStage(contract) reads where that is.'),
    h('div.ds-pics', [walletsJoin(), addressFan(), keysPicture(), tokensPicture()].map((picture) => h('div.ds-pic', h('div.px-lines.ds-scene', picture)))),
    say('walletsJoin(), addressFan(), keysPicture(), tokensPicture(): the front page’s four, 300 by 150 each, on squared paper (.px-lines).'),
    h('div.ds-demo', appDemo()),
    say('appDemo(): cardafin itself, signed in, in a small browser window, going through Home, Tokens and Contracts. A demo: nothing in it can be pressed.')),
  part('Loading', skeleton('num'), skeleton(), skeleton(), say('skeleton(kind) stands where something is still being read.')),

  part('Over the page',
    row(
      h('button.btn', { type: 'button', onclick: () => { const m = modal({ title: 'A window', body: [h('p', 'Escape, the cross and a click outside close it. Tab stays inside.')], foot: [h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), h('button.btn.primary', { type: 'button', onclick: () => m.close() }, 'Save')] }); } }, 'Window'),
      h('button.btn', { type: 'button', onclick: () => sheet({ title: 'Receipt', body: [h('div.pairs', h('div', h('span', 'Lunch'), h('span.num', '₳25.00')), h('div', h('span', 'Network fee'), h('span.num', '₳0.17')))] }) }, 'Side sheet'),
      h('button.btn', { type: 'button', onclick: () => confirmBox({ title: 'Remove it?', text: 'Say what happens, and what does not.', yes: 'Remove', danger: true }) }, 'Ask first'),
      h('button.btn', { type: 'button', onclick: () => toast('Copied') }, 'Toast'),
      h('button.btn', { type: 'button', onclick: () => toast('That did not work.', { bad: true }) }, 'Toast, went wrong'))),

  part('Show details',
    h('p', 'Wrap anything only an advanced person wants in detail(…): paths, account keys, policy ids, fingerprints, coin lists, raw addresses. It shows only with “Show details” on (the menu under your initial), in place, in muted mono.'),
    h('p', 'Policy ', detail(h('span.mono', '8d6d105f4d082313f96af7bf7f9407a1c1f4e2a9'))), ),
  ),
  footer(app));
