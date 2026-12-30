// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The places shown with "Show details" on: Coins (label, freeze, choose which
// pay), Addresses, Staking and vote, Tidy up, and Sign for another computer.

import { ada } from '../../lib/explain.js';
import { box, copyButton, empty, field, h, notice, row, short, tag } from '../dom.js';
import { approvalModel, poolWords, voteWords } from '../logic.js';
import { requestBody } from '../view.js';
import { active, cancelButton, draw, forget, formError, go, need, pending, run, says, ui } from '../app.js';
import { carryIn, frameShow, review } from './confirm.js';
import { sendForm } from './send.js';

/** A label, edited in place: the row's own small form. */
function labelForm(id, value, onSave) {
  const submit = async (event) => {
    event.preventDefault();
    await onSave(document.getElementById(id).value, event.submitter);
  };
  return h('form.box-body.sub', { onsubmit: submit },
    field(id, 'Label', { value: value ?? '', maxlength: 80, autofocus: true }, 'Only you see it. Empty removes it.'),
    formError(),
    h('div.row.end', {}, cancelButton(), h('button.btn.primary', { type: 'submit', id: `${id}-save` }, 'Save')));
}

// ---- coins -----------------------------------------------------------------------------------

export function coinsPlace() {
  const got = need('coins', 'coins');
  const p = (ui.p.coins ??= { picked: new Set(sendForm().coins ?? []) });
  const f = ui.form;
  const reload = () => { forget('coins'); go({}); };
  const freeze = async (c, e) => { if (await run('freezeCoin', { ref: c.ref, frozen: !c.frozen }, { button: e.currentTarget })) { if (!c.frozen) p.picked.delete(c.ref); reload(); } };
  const label = (c) => async (text, button) => { if (await run('labelCoin', { ref: c.ref, label: text }, { button })) reload(); };
  const pay = () => { sendForm().coins = [...p.picked]; go({ tab: 'send' }); };
  const tidy = async (e) => {
    const draft = await run('quoteSweep', { coins: [...p.picked] }, { button: e.currentTarget });
    if (draft) review(draft, { back: { tab: 'coins' }, done: { tab: 'coins', p: {} } });
  };
  const v = got.value;
  return [
    box({ title: 'Coins', id: 'coins' },
      pending(got) ?? (v.coins.length === 0 ? empty('No coins yet. Each payment you receive is a coin.') : [
        h('div.box-note.row.spread', { id: 'coins-total' }, h('span', {}, `${v.coins.length} ${v.coins.length === 1 ? 'coin' : 'coins'}, `, h('span.mono', {}, ada(v.total.lovelace)), BigInt(v.total.frozenLovelace) > 0n ? [', ', h('span.mono', {}, ada(v.total.frozenLovelace)), ' of it frozen'] : null), h('span', {}, v.clusters === 1 ? 'All at addresses already tied together' : `${v.clusters} groups of addresses not tied to each other`)),
        v.coins.map((c) => [
          h('label.item.check', { 'data-coin': c.ref },
            h('input', { type: 'checkbox', 'data-act': 'pick', 'aria-label': `Choose this coin: ${ada(c.lovelace)}`, checked: p.picked.has(c.ref), disabled: c.frozen, onchange: (e) => { if (e.currentTarget.checked) p.picked.add(c.ref); else p.picked.delete(c.ref); draw(); } }),
            h('div.grow', {},
              h('div', {}, h('span.mono', {}, ada(c.lovelace)), c.tokens.length ? h('span.small.muted', {}, ` and ${c.tokens.length} ${c.tokens.length === 1 ? 'token' : 'tokens'}`) : null,
                c.private ? [' ', tag('Private', 'accent', { 'data-mark': 'private' })] : null, c.frozen ? [' ', tag('Frozen', 'warn', { 'data-mark': 'frozen' })] : null, c.datum ? [' ', tag('Has contract data')] : null),
              h('div.small.muted.clip', {}, c.label ? h('span', { 'data-label': '' }, `${c.label} · `) : null, h('span.mono', { title: c.address }, short(c.address, 12, 6)), c.addressLabel ? ` (${c.addressLabel})` : '')),
            h('div.row', {},
              h('button.btn.sm', { type: 'button', 'data-act': 'label', onclick: (e) => { e.preventDefault(); go({ form: { kind: 'coin-label', ref: c.ref } }); } }, 'Label'),
              h('button.btn.sm', { type: 'button', 'data-act': 'freeze', title: c.frozen ? 'Let it be spent again' : 'Never spend it, and do not show it to sites', onclick: (e) => { e.preventDefault(); freeze(c, e); } }, c.frozen ? 'Unfreeze' : 'Freeze'))),
          f?.kind === 'coin-label' && f.ref === c.ref ? labelForm('coin-label', c.label, label(c)) : null,
        ]),
      ])),
    p.picked.size ? h('div.row.end', { id: 'coins-acts' },
      h('span.small.muted', {}, `${p.picked.size} chosen`),
      h('button.btn', { type: 'button', id: 'coins-tidy', onclick: tidy }, 'Put them together'),
      h('button.btn.primary', { type: 'button', id: 'coins-pay', onclick: pay }, 'Pay with these')) : null,
    notice('accent', {}, 'A frozen coin is never spent and never shown to a site. Coins spent together show everyone that their addresses belong to one wallet.'),
  ];
}

// ---- addresses -------------------------------------------------------------------------------

export function addressesPlace() {
  const got = need('addresses', 'addresses');
  const f = ui.form;
  const label = (a) => async (text, button) => { if (await run('labelAddress', { address: a.address, label: text }, { button })) { forget('addresses', 'coins'); go({}); } };
  const find = async (e) => {
    const out = await run('findPrivateCoins', {}, { button: e.currentTarget });
    if (out) { forget(); go({ said: out.found ? `Found ${out.found} private ${out.found === 1 ? 'address' : 'addresses'} with money on them.` : 'No private address with money was found.' }); }
  };
  const v = got.value;
  const account = active().activeAccount;
  return [
    box({ title: 'Addresses', id: 'addresses' },
      pending(got) ?? [
        h('div.item', {}, h('span.muted', {}, 'Stake address'), h('span.addr.grow.clip.at-end', { title: v.stakeAddress }, short(v.stakeAddress, 17, 6)), copyButton(v.stakeAddress)),
        v.addresses.map((a) => [
          h('div.item.address', { 'data-address': a.address },
            h('div.grow', {},
              h('div.clip', {}, h('span.addr', { title: a.address }, short(a.address, 16, 8)), a.kind === 'private' ? [' ', tag('Private', 'accent')] : null, a.used === true ? [' ', tag('Used')] : a.used === false ? [' ', tag('Not used yet', 'good')] : null),
              h('div.small.muted.clip', {}, a.label ? h('span', { 'data-label': '' }, a.label) : 'No label', a.index !== null && account !== null ? h('span.mono', {}, ` · m/1852'/1815'/${account}'/${a.role ?? 0}/${a.index}`) : null)),
            h('div.row', {},
              h('button.btn.sm', { type: 'button', 'data-act': 'label', onclick: () => go({ form: { kind: 'address-label', address: a.address } }) }, 'Label'),
              copyButton(a.address))),
          f?.kind === 'address-label' && f.address === a.address ? labelForm('address-label', a.label, label(a)) : null,
        ]),
      ]),
    active().kind === 'hd' ? box({}, h('div.item', {}, h('span.grow.stack.tight', {}, h('span', {}, 'Restored from words, not from a backup?'), h('span.small.muted', {}, 'Private addresses are not found by other wallets. This looks for yours, 20 past the last one with money.')),
      h('button.btn.sm', { type: 'button', id: 'find-private', onclick: find }, 'Look for private coins'))) : null,
    notice('accent', {}, 'All ordinary addresses of an account can be shown to belong together. A private address cannot, until its coin is spent with another.'),
  ];
}

// ---- staking and vote ------------------------------------------------------------------------

const VOTES = [
  { id: 'drep', name: 'A representative', say: 'Someone you choose votes on the network’s decisions with the weight of your ADA.' },
  { id: 'abstain', name: 'Abstain', say: 'You take no side. Your ADA still counts as taking part.' },
  { id: 'noConfidence', name: 'No confidence', say: 'Your ADA counts against the committee that oversees the network, on every decision.' },
];

export function stakingPlace() {
  const w = active();
  if (w.kind !== 'hd') return [notice('accent', { id: 'staking-off' }, 'Staking is for a wallet with accounts: one made from a recovery phrase or an account key.')];
  const info = need('staking', 'stakingInfo');
  const p = (ui.p.staking ??= { query: '', vote: 'drep' });
  const pools = need(`pools:${p.query}`, 'pools', { query: p.query });
  const quote = async (params, button) => {
    const draft = await run('quoteStake', params, { button });
    if (draft) review(draft, { back: { tab: 'staking' }, done: { tab: 'staking', p: {} } });
  };
  const v = info.value;
  const mine = v?.poolId ? pools.value?.pools.find((x) => x.id === v.poolId) : null;
  const search = (event) => { event.preventDefault(); p.query = document.getElementById('pool-query').value.trim(); draw(); };
  const vote = (event) => {
    event.preventDefault();
    const drep = p.vote === 'drep' ? document.getElementById('drep-id').value.trim() : p.vote;
    if (!drep) { ui.error = 'Paste the representative’s id (it starts with drep1).'; draw(); return; }
    quote({ action: 'vote', drep }, event.submitter);
  };
  const voteNow = voteWords(v, (id) => short(id, 12, 6));
  return [
    w.watch ? notice('accent', {}, 'Watch-only: a staking change is built here and signed on the computer that holds the keys.') : null,
    box({ title: 'Staking', id: 'staking' },
      pending(info) ?? (v.known === false ? h('p.box-body.muted', { id: 'staking-failed' }, 'The network did not say. Nothing is shown rather than a guess.') : [
        row('Staked with', v.poolId ? [h('span.strong', { id: 'staked-with' }, mine ? `${mine.ticker ?? ''} ${mine.name ?? ''}`.trim() : short(v.poolId, 10, 6)), h('small.muted.mono', {}, short(v.poolId, 10, 6))] : h('span', { id: 'staked-with' }, 'Nobody yet')),
        h('div.item', {}, h('span.muted', {}, 'Rewards to collect'), h('span.mono.grow.at-end', { id: 'rewards' }, ada(v.rewards)),
          h('button.btn.sm', { type: 'button', id: 'collect', disabled: BigInt(v.rewards) === 0n, onclick: (e) => quote({ action: 'withdraw' }, e.currentTarget) }, 'Collect')),
        v.registered ? h('div.item', {}, h('span.grow.stack.tight', {}, h('span', {}, 'Stop staking'), h('span.small.muted', {}, `Gives back the ${ada(v.deposit)} deposit, and collects what is owed.`)),
          h('button.btn.sm.danger', { type: 'button', id: 'stop-staking', onclick: (e) => quote({ action: 'stop' }, e.currentTarget) }, 'Stop')) : null,
      ])),
    box({ title: v?.poolId ? 'Move to another pool' : 'Choose a pool', id: 'pools' },
      h('form.box-body', { onsubmit: search }, h('div.row', {}, h('input.input.grow', { id: 'pool-query', value: p.query, placeholder: 'Name or ticker', autocomplete: 'off', 'aria-label': 'Find a pool' }), h('button.btn', { type: 'submit', id: 'pool-search' }, 'Find'))),
      pending(pools) ?? (pools.value.pools.length === 0 ? empty('No pool by that name. The list comes from the server your wallet reads the chain from.') : pools.value.pools.map((pool) => h('div.item.pool', { 'data-pool': pool.id },
        h('div.grow', {}, h('div.clip', {}, pool.ticker ? h('span.strong.mono', {}, `${pool.ticker} `) : null, pool.name, pool.id === v?.poolId ? [' ', tag('Yours', 'accent')] : null),
          h('div.small.muted', {}, poolWords(pool))),
        pool.id === v?.poolId ? null : h('button.btn.sm', { type: 'button', 'data-act': 'delegate', onclick: (e) => quote({ action: 'delegate', poolId: pool.id }, e.currentTarget) }, v?.poolId ? 'Move here' : 'Stake here'))))),
    box({ title: 'Your vote', id: 'vote' },
      voteNow === null ? null : row('Now', h('span', { id: 'vote-now' }, voteNow)),
      h('form.box-body', { id: 'vote-form', onsubmit: vote },
        VOTES.map((x) => h('label.radio.start', {},
          h('input', { type: 'radio', name: 'vote', id: `vote-${x.id}`, value: x.id, checked: p.vote === x.id, onchange: () => { p.vote = x.id; draw(); } }),
          h('span.stack.tight', {}, h('span', {}, x.name), h('span.small.muted', {}, x.say)))),
        p.vote === 'drep' ? field('drep-id', 'Their id', { mono: true, placeholder: 'drep1…' }) : null,
        h('div.row.end', {}, h('button.btn.primary', { type: 'submit', id: 'vote-set' }, 'Review')))),
    notice('accent', {}, 'Staked ADA stays in your wallet and can be spent any time. Which pool you stake with, and your vote, are public on the chain.'),
  ];
}

// ---- tidy up ---------------------------------------------------------------------------------

export function tidyPlace() {
  const got = need('coins', 'coins');
  const submit = async (event) => {
    event.preventDefault();
    const maxAda = Number(document.getElementById('tidy-max').value);
    if (!Number.isFinite(maxAda) || maxAda < 1) { ui.error = 'Type a number of ADA, 1 or more.'; draw(); return; }
    const draft = await run('quoteSweep', { maxAda }, { button: event.submitter });
    if (draft) review(draft, { back: { tab: 'tidy' }, done: { tab: 'tidy', p: {} } });
  };
  return [
    box({ title: 'Tidy up', id: 'tidy' },
      got.value ? row('Coins in this account', h('span.mono', {}, String(got.value.coins.length))) : null,
      h('form.box-body', { id: 'tidy-form', onsubmit: submit },
        h('div.field', {}, h('label', { for: 'tidy-max' }, 'Put together every coin smaller than'),
          h('div.row', {}, h('input.input.num.limit', { id: 'tidy-max', value: '5', inputmode: 'decimal', autocomplete: 'off' }), h('span.small.muted', {}, 'ADA')),
          h('span.hint', {}, 'Many small coins make payments cost more. This makes one coin of them, at a new address of yours.')),
        h('div.row.end', {}, h('button.btn.primary', { type: 'submit', id: 'tidy-review' }, 'Review')))),
    notice('warn', { id: 'tidy-warning' }, 'Coins put together show everyone that their addresses belong to one wallet. Private coins are best left alone, or chosen by hand in Coins.'),
  ];
}

// ---- sign for another computer ---------------------------------------------------------------

export function offlinePlace() {
  const s = ui.state;
  const p = (ui.p.offline ??= { tx: null, signed: null });
  const took = async (ask) => {
    const out = await run('importTransaction', ask);
    if (out?.done) { p.tx = out; ui.focus = true; draw(); }
    return out;
  };
  const sign = async (e) => {
    const out = await run('signImported', { draftId: p.tx.draftId }, { button: e.currentTarget });
    if (out) { p.signed = out; ui.focus = true; draw(); }
  };
  const again = () => { delete ui.p.offline; go({}); };
  if (p.signed) {
    return [
      h('h1', {}, 'Signed. Nothing was sent.'),
      says(),
      box({ title: 'Carry this signature back', id: 'sig-out' },
        frameShow(p.signed.frames, { id: 'sig-qr', filename: `cardafin-signature-${p.signed.txHash.slice(0, 8)}.txt`, what: `A signature by ${p.signed.keys} ${p.signed.keys === 1 ? 'key' : 'keys'}. It holds no key: it fits this one transaction and nothing else.` })),
      h('div.row.end', {}, h('button.btn.primary', { type: 'button', id: 'offline-again', onclick: again }, 'Done')),
    ];
  }
  if (p.tx) {
    const m = approvalModel({ kind: 'signTx', origin: '', testNetwork: s.testNetwork, mainnetSending: s.mainnetSending, view: p.tx.view });
    return [
      h('h1', { id: 'title' }, m.title),
      says(),
      notice('warn', { id: 'imported-say' }, p.tx.view.lead),
      requestBody(m),
      h('div.row.end', {},
        h('button.btn', { type: 'button', id: 'offline-back', onclick: again }, 'Not this one'),
        p.tx.canSign && m.canApprove ? h(`button.btn.${m.risky ? 'danger.fill' : 'primary'}`, { type: 'button', id: 'offline-sign', onclick: sign }, 'Sign') : null),
    ];
  }
  return [
    box({ title: 'Sign for another computer', id: 'offline' },
      carryIn({ id: 'tx', label: 'The transaction that was carried here', hint: 'Paste it, or read its QR codes or its file.', take: took })),
    notice('accent', {}, 'For a computer that is never online: it shows what the transaction does, signs it, and gives a signature to carry back. Nothing is sent from here.'),
  ];
}
