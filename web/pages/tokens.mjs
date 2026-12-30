// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// /tokens — everything you hold besides (and beside) ADA, the tokens you
// made, and making one. A box with the list on the left, a box about one
// token on the right. ADA is a row like any other.
//
//   /tokens                    what you hold
//   /tokens?view=made          tokens you made: make more, destroy some, edit
//   /tokens?new=1              make a token (a coin, an NFT, a collection)
//   /tokens?token=<unit>       one token; signed out, this is its public page
//
// Every mint and burn is a transaction cardafin builds and the person's own
// wallet signs (CIP-30 signTx). No key ever comes near this page.

import { shell, footer } from '/shell.mjs';
import { api, messageOf } from '/api.mjs';
import { signAndSubmit, submitSigned, walletAddressOf } from '/auth.mjs';
import { installDevWallet } from '/dev-wallet.mjs';
import { h, fill, ada, qty, short, dateTime, modal, toast, seg, info, copyButton, copyText, coinMark, query, unitsOf, approx, box, pill, stepper, notice, skeleton, detail as adv } from '/kit.mjs';
import { browserSigners, otherAccountText, signerFor } from '/signer.mjs';
import { isCoin, isKept, setKept, setWithCoins } from '/token-window.mjs';
import { chooseWallet } from '/wallet.mjs';
import { gather, heldIn, localInputValue, LOCK_NOW_MS, LOGO_CHARS, matches, MAX_COLLECTION, mintBody, NFT_PICTURE_CHARS, ruleWords, shareText, sortInto } from './tokens-parts.mjs';

const start = new URLSearchParams(location.search);
const app = await shell('tokens', { open: Boolean(start.get('token')) });
const dev = app.signedIn && app.network.dev ? await installDevWallet().catch(() => undefined) : undefined;
const quiet = (promise, fallback = null) => promise.catch(() => fallback);
const ADA = 'lovelace';

const state = {
  view: start.get('new') ? 'make' : start.get('view') === 'made' ? 'made' : 'hold',
  tab: 'coins',
  q: '',
  sel: start.get('token') || null,
  made: [],            // /v1/assets/mine
  unasked: new Set(),  // /v1/accounts/look
  info: new Map(),     // unit → /v1/assets/info (a promise)
  walletViews: new Map(),
};

// ---- what is known ---------------------------------------------------------

const walletsList = () => app.wallets?.wallets ?? [];
/** What you have: only what is in wallets cardafin has proof of. A wallet that is only watched is in no total here either. */
const holdings = () => gather(walletsList().filter((w) => (w.stakeAccounts ?? []).some((a) => a.yours ?? a.linked)));
const madeUnits = () => new Set(state.made.map((t) => t.unit));
const madeOf = (unit) => state.made.find((t) => t.unit === unit);
const amountOf = (t) => (t.kind === 'nft' && BigInt(t.quantity) === 1n ? '1' : qty(t.quantity, t.decimals));
const nameOf = (t) => t.ticker ?? t.name ?? short(t.unit, 8, 6);

/** Every account that can pay, richest first: a mint needs a little ADA. */
function accounts() {
  const out = [];
  for (const w of walletsList()) {
    for (const s of w.stakeAccounts ?? []) {
      // Never an account that is only watched: its wallet has not proved it is yours.
      if (!(s.yours ?? s.linked)) continue;
      out.push({ rewardAddress: s.rewardAddress, walletName: w.name, app: w.label ?? undefined, accountIndex: s.accountIndex, lovelace: BigInt(s.lovelace ?? 0), linked: s.linked, label: `${w.name}${s.accountIndex === null || s.accountIndex === undefined ? '' : ` /${s.accountIndex}`}` });
    }
  }
  return out.sort((a, b) => (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0));
}
const accountLabel = (rewardAddress) => accounts().find((a) => a.rewardAddress === rewardAddress)?.label ?? short(rewardAddress, 12, 6);

async function loadMine() {
  if (!app.signedIn) return;
  const [mine, look] = await Promise.all([quiet(api('/v1/assets/mine'), { tokens: [] }), quiet(api('/v1/accounts/look'), null)]);
  state.made = mine.tokens ?? [];
  state.unasked = new Set(look?.unasked ?? []);
}

function infoOf(unit, { fresh = false } = {}) {
  if (fresh) state.info.delete(unit);
  if (!state.info.has(unit)) state.info.set(unit, quiet(api(`/v1/assets/info?unit=${encodeURIComponent(unit)}`)));
  return state.info.get(unit);
}

/** A token's short checksummed name (CIP-14), asked once per token. */
const fingerprints = new Map();
function fingerprintInto(el, unit) {
  if (!fingerprints.has(unit)) fingerprints.set(unit, quiet(api(`/v1/assets/fingerprint?unit=${encodeURIComponent(unit)}`)).then((r) => r?.fingerprint ?? ''));
  fingerprints.get(unit).then((fp) => { el.textContent = fp ? short(fp, 12, 6) : ''; el.title = fp; });
  return el;
}

function walletView(id) {
  if (!state.walletViews.has(id)) state.walletViews.set(id, quiet(api(`/v1/accounts/wallet?id=${encodeURIComponent(id)}`)));
  return state.walletViews.get(id);
}

/** After something was made or destroyed: ask again, redraw the rail and the page. */
async function refresh(unit) {
  state.walletViews.clear();
  if (unit) state.info.delete(unit); else state.info.clear();
  await Promise.all([app.reload(), loadMine()]);
  draw();
}

// ---- small parts -----------------------------------------------------------

/** The square mark of a coin or a token: its picture, or its first letter. ADA and tokens share it. */
function mark(t, size = '') {
  const el = coinMark(t === ADA || t.unit === ADA ? ADA : t, { lg: size === 'lg' });
  const img = el.querySelector('img');
  img?.addEventListener('error', () => { img.remove(); el.textContent = String(t.ticker ?? t.name ?? '?').charAt(0).toUpperCase(); });
  return el;
}

/** One row of facts: a label (with its (i) when it needs a sentence), then the value on the right. */
const kvRow = (label, value, extra) => h('div', h('span', label, extra ? [' ', extra] : null), h('span', value));
const copyable = (text, head = 10, tail = 6) => h('span.copy', h('span.mono', { title: text }, short(text, head, tail)), copyButton(text, 'Copy', 'linkbtn'));
const sendHref = (unit) => `/send?unit=${encodeURIComponent(unit)}`;
const explorerHref = (unit) => (unit === ADA ? '/explorer' : `/explorer?token=${encodeURIComponent(unit)}`);
const publicHref = (unit) => `/tokens?token=${encodeURIComponent(unit)}`;
/** What a holding is worth, "≈ $12.30", when the rates know the token. */
const worthOf = (t) => { const l = app.tokenLovelace(t.unit, t.quantity); return l > 0n ? approx(app.fiat(l)) : null; };
const oneOfAKind = (t) => t.kind === 'nft';
/** Nothing: a token that exists once says so by its balance, 1. (Kept as a place for a quiet note.) */
const kindPill = () => null;

function go(values) {
  query.set(values);
  const q = new URLSearchParams(location.search);
  state.view = q.get('new') ? 'make' : q.get('view') === 'made' ? 'made' : 'hold';
  state.sel = q.get('token') || null;
  draw();
}
window.addEventListener('popstate', () => go({}));

// ---- signing ---------------------------------------------------------------

/** Ask for a quote; an account cardafin has no key for needs an address from its wallet first. */
async function ask(path, body) {
  try {
    return await api(path, { method: 'POST', body });
  } catch (error) {
    if (error?.details?.reason !== 'need-change-address') throw error;
    const wallet = chooseWallet({ rewardAddresses: body.payFrom ? [body.payFrom] : [], signers: await browserSigners().catch(() => []) });
    if (!wallet) throw error;
    return api(path, { method: 'POST', body: { ...body, changeAddress: await walletAddressOf(wallet) } });
  }
}

function walletSays(error, walletName) {
  const text = error?.message ?? String(error);
  if (/does not hold every key|cannot sign for this account/i.test(text)) return `The wallet in this browser is not on ${walletName}. Open ${walletName} in your wallet, then sign again.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The part that signs: "Sign in your wallet", and "Sign another way" for a
 * wallet that is not in this browser. `onDone({ txHash, unit, units })`.
 * `back`: a button to stand beside it (Back).
 */
function signPanel(quote, payFrom, onDone, { label = 'Sign in your wallet', back } = {}) {
  const account = accounts().find((a) => a.rewardAddress === payFrom);
  const walletName = account?.walletName ?? 'that wallet';
  const status = h('p.tk-status', { role: 'alert' });
  const devBox = h('div.tk-dev', { hidden: true });
  let touched = false;
  (async () => {
    if (!dev) return;
    const people = await dev.people();
    const match = people.find((p) => p.name === walletName);
    if (match && !match.active && !touched) { await dev.use(match.id); for (const p of people) p.active = p.id === match.id; }
    fill(devBox, pill('Development only', 'warn'), h('label', { for: 'tk-dev-signer' }, 'The built-in test wallet signs as'),
      h('select.select.sm.auto', { id: 'tk-dev-signer', onchange: async (e) => { touched = true; await dev.use(e.target.value); } }, people.map((p) => h('option', { value: p.id, selected: p.active }, p.name))));
    devBox.hidden = false;
  })();

  const button = h('button.btn.primary', { type: 'button' }, label);
  button.addEventListener('click', async () => {
    status.textContent = '';
    status.classList.remove('bad');
    button.disabled = true;
    try {
      const here = await browserSigners().catch(() => []);
      const { wallet } = signerFor([payFrom], here, { app: account?.app });
      if (!wallet) throw new Error(here.length ? otherAccountText(here, walletName, [payFrom]) : `There is no wallet in this browser. Open this page in the browser that has ${walletName}, or sign another way.`);
      status.textContent = 'Check your wallet: it shows what will be made, and asks you.';
      onDone(await signAndSubmit(wallet, quote, '/v1/assets/submit', { rewardAddresses: [payFrom] }));
    } catch (error) {
      status.textContent = walletSays(error, walletName);
      status.classList.add('bad');
      button.disabled = false;
    }
  });

  const pasted = h('textarea.input.mono', { rows: 3, placeholder: 'Paste the witness set or the signed transaction (hex)', 'aria-label': 'The witness set or the signed transaction' });
  const submit = h('button.btn.sm', { type: 'button' }, 'Submit what was signed');
  submit.addEventListener('click', async () => {
    const hex = pasted.value.trim().replace(/\s+/g, '').toLowerCase();
    if (!/^([0-9a-f]{2})+$/.test(hex)) { status.textContent = 'Paste hex: the witness set, or the whole signed transaction.'; status.classList.add('bad'); return; }
    submit.disabled = true;
    try {
      onDone(await submitSigned(quote.id, hex, '/v1/assets/submit'));
    } catch (error) {
      status.textContent = walletSays(error, walletName);
      status.classList.add('bad');
      submit.disabled = false;
    }
  });
  const elsewhere = h('details.tk-elsewhere',
    h('summary', 'Sign another way'),
    h('p.muted', 'Sign this transaction in any wallet or tool that signs Cardano transactions, then paste back what it gives you.'),
    h('textarea.input.mono', { rows: 3, readOnly: true, value: quote.txHex, 'aria-label': 'The transaction to sign' }),
    h('div.row', copyButton(quote.txHex, 'Copy the transaction')),
    pasted, h('div.row', submit));
  return h('div.tk-sign', devBox, h('div.row', button, back ?? null), status, elsewhere);
}

/** A quote as a receipt: what will exist, under which rule, and what it costs. */
function receipt(quote, payFrom, { title }) {
  const s = quote.summary;
  const burn = s.action === 'burn';
  const rule = ruleWords({ rule: s.lockedAfter ? 'dated' : 'open', open: true, locked: false, lockedAfter: s.lockedAfter });
  const things = s.items.map((it) => h('div.line.tk-thing',
    h('span.asset', mark({ ...it, kind: s.kind, ticker: s.ticker }), h('b', s.kind === 'nft' ? it.name : (s.ticker ?? it.name))),
    h('span.num', `${burn ? '-' : '+'}${s.kind === 'nft' ? '1' : qty(it.quantity, s.decimals)}`)));
  return h('div.receipt',
    h('div.row.spread', h('div.stack.tight', h('b', title), h('span.muted.small', s.collection ? `${s.items.length} tokens in ${s.collection}` : s.kind === 'nft' ? 'One token, 1 only' : `${s.name}${s.ticker ? `, ${s.ticker}` : ''}`)), h('span.status', h('i.dot.warn'), 'Not signed yet')),
    h('div', h('div.lbl.tk-cap', burn ? 'What will be destroyed' : 'What will exist'), things),
    h('div',
      h('div.line', h('span', 'Can more be made'), h('span.tk-right', rule.answer)),
      s.kind === 'nft' ? null : h('div.line', h('span', 'Can be split'), h('span', s.decimals ? `Yes, to ${s.decimals} decimal${s.decimals === 1 ? '' : 's'}` : 'No, whole ones only')),
      h('div.line', h('span', burn ? 'Taken from' : s.feeFrom ? 'Lands in' : 'Paid from, and lands in'), h('span', accountLabel(payFrom))),
      // That account is short of ADA: another account of the same wallet pays, in the same signing.
      s.feeFrom ? h('div.line', h('span', 'The ADA comes out of'), h('span', accountLabel(s.feeFrom))) : null,
      adv(h('div.line', h('span', s.newPolicy ? 'Policy id, new' : 'Policy id', ' ', info('The id of the rule this token is made under. Two tokens can share a name; they never share this.')), copyable(s.policyId))),
      s.items.length === 1 ? adv(h('div.line', h('span', 'Fingerprint', ' ', info('A short id for this one token. Wallets and explorers find it by this.')), copyable(s.fingerprint, 12, 6))) : null),
    h('div',
      h('div.line', h('span', 'Network fee'), h('span.num', ada(s.fee, { full: true }))),
      burn ? null : h('div.line', h('span', 'ADA that travels with them'), h('span.num', ada(s.minAda, { full: true }))),
      burn ? null : h('p.muted.small', 'That ADA stays yours, and moves with the tokens.'),
      h('div.line.total', h('span', 'It costs you'), h('span.num', ada(s.fee, { full: true })))),
    h('div', h('p.muted.small', `Sign before ${new Date(quote.expiresAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}. ${s.newPolicy ? 'Only the wallet that signs this can ever make more or destroy any.' : 'Under the rule this token was made with.'}`)));
}

// ---- the list --------------------------------------------------------------

/** What makes a table row something to pick: a click, Enter or Space, and whether it is the one open. */
const picks = (unit, label) => ({
  tabIndex: 0, 'aria-current': state.sel === unit ? 'true' : undefined, 'aria-label': label,
  onclick: (e) => { if (!e.target.closest('button, a')) go({ token: unit, new: null }); },
  onkeydown: (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); go({ token: unit, new: null }); } },
});
const noPrice = () => h('span.muted.tk-none', 'no price');

function adaRow() {
  const p = app.wallets?.portfolio;
  if (!p) return null;
  const n = walletsList().length;
  return h('tr.tk-row.click', picks(ADA, `ADA, ${ada(p.lovelace)}`),
    h('td', h('span.asset', mark(ADA), h('span.tk-name', h('b', 'ADA'), h('span.muted', 'Cardano')))),
    h('td.muted.tk-in', `${n} wallet${n === 1 ? '' : 's'}`),
    h('td.num.tk-amt', ada(p.lovelace).slice(1)),
    h('td.num.tk-val', approx(app.fiat(p.lovelace))),
    adv(h('td.mono.tk-pol')), adv(h('td.mono.tk-fp')));
}

function holdRow(t) {
  const name = nameOf(t);
  return h(`tr.tk-row.click${oneOfAKind(t) ? '.tk-card' : ''}`, picks(t.unit, `${name}, ${amountOf(t)}`),
    h('td', h('span.asset', mark(t), h('span.tk-name',
      h('b', oneOfAKind(t) ? (t.name ?? name) : name),
      !oneOfAKind(t) && t.ticker && t.name !== t.ticker ? h('span.muted', t.name) : null,
      kindPill(t),
      madeUnits().has(t.unit) ? pill('You made it', 'accent') : null))),
    h('td.muted.tk-in', heldIn(t.holders)),
    h('td.num.tk-amt', amountOf(t)),
    h('td.num.tk-val', worthOf(t) ?? noPrice()),
    adv(h('td.mono.tk-pol', { title: t.policyId }, `${t.policyId.slice(0, 10)}…`)),
    fingerprintInto(adv(h('td.mono.tk-fp')), t.unit));
}

const holdTable = (rows, last = 'Value') => h('div.scroll', h('table.tk-table',
  h('thead', h('tr', h('th', 'Asset'), h('th.tk-in', 'Held in'), h('th.at-end', 'Balance'), h('th.at-end.tk-val', last), h('th.adv', 'Policy'), h('th.adv', 'Fingerprint'))),
  h('tbody', rows)));

function holdList() {
  const sorted = sortInto(holdings().filter((t) => matches(t, state.q)), { unasked: state.unasked, mine: madeUnits(), isCoin, isKept });
  const showAda = matches({ name: 'ADA Cardano', ticker: 'ADA' }, state.q);
  // Coins on top (ADA, and every token that is an amount), the other tokens under them, and last what came unasked.
  // Second-level headings under the page's own, drawn as the small day labels are.
  const head = (id, text, n) => h('h3.day.tk-sec', { id, 'aria-level': '2' }, text, ' ', h('span.count', String(n)));
  const coins = showAda || sorted.coins.length
    ? holdTable([showAda ? adaRow() : null, sorted.coins.map(holdRow)])
    : h('p.none', 'No coin by that name.');
  const tokens = sorted.tokens.length
    ? holdTable(sorted.tokens.map(holdRow))
    : h('p.none', state.q ? 'No token by that name.' : 'No other tokens yet. One you make, or are sent by someone you paid, shows here.');
  const apart = sorted.apart.length ? [
    head('tk-apart', 'Came unasked', sorted.apart.length),
    h('p.tk-warn', 'These reached your wallets in transactions you had no part in. Some of it is bait: do not follow links in their names.'),
    h('div.scroll', h('table.tk-table',
      h('thead', h('tr', h('th', 'Asset'), h('th.tk-in', 'Held in'), h('th.at-end', 'Balance'), h('th.at-end', h('span.sr-only', 'Keep it')))),
      h('tbody', sorted.apart.map((t) => h('tr.tk-row.tk-apart.click', picks(t.unit, `${nameOf(t)}, ${amountOf(t)}`),
        h('td', h('span.asset', mark(t), h('span.tk-name', h('b', nameOf(t))))),
        h('td.muted.tk-in', heldIn(t.holders)),
        h('td.num.tk-amt', amountOf(t)),
        h('td.at-end', h('button.btn.sm', { type: 'button', onclick: () => { setKept(t.unit, true); toast('Kept. It is with your tokens now.'); drawList(); } }, 'Keep'))))))),
  ] : null;
  return [
    head('tk-coins', 'Coins', sorted.coins.length + (showAda ? 1 : 0)), coins,
    head('tk-tokens', 'Tokens', sorted.tokens.length), tokens,
    apart];
}

function madeList() {
  const list = state.made.filter((t) => matches(t, state.q)).slice().reverse();
  if (!state.made.length) {
    return h('div.empty',
      h('p', h('b', 'You have not made a token yet.')),
      h('p', 'Points for a shop, a share in something, a ticket, a picture. It is made from your own wallet, and only your wallet can ever make more.'),
      h('div.row', h('button.btn.primary', { type: 'button', onclick: () => go({ new: '1', token: null }) }, 'Make a token')));
  }
  if (!list.length) return h('p.none', 'None by that name.');
  return h('div.scroll', h('table.tk-table',
    h('thead', h('tr', h('th', 'Asset'), h('th.at-end', 'In existence'), h('th', 'Can more be made'))),
    h('tbody', list.map((t) => {
      const rule = ruleWords(t);
      const gone = BigInt(t.supply) === 0n;
      const name = t.kind === 'nft' ? t.name : nameOf(t);
      return h('tr.tk-row.made.click', picks(t.unit, name),
        h('td', h('span.asset', mark(t), h('span.tk-name', h('b', name), h('span.muted', t.kind === 'nft' ? (t.collection ?? '') : (t.ticker ? t.name : '')), kindPill(t)))),
        h('td.num.tk-amt', gone ? h('span.muted.tk-none', 'None left') : t.kind === 'nft' ? '1' : qty(t.supply, t.decimals)),
        h('td.tk-rule', h('span.status', h(`i.dot${rule.can ? '' : '.off'}`), rule.short)));
    }))));
}

// ---- one token -------------------------------------------------------------

/** The header bar of the box about one token: its mark, its name, what kind of thing it is. */
const detailHead = (t, title, aside, tag) => h('div.box-head',
  h('div.tk-top', mark(t), h('h2', title), aside ? h('span.muted', aside) : null),
  tag ? h('div.tools', tag) : null);

function adaDetail() {
  const p = app.wallets.portfolio;
  const usable = BigInt(p.lovelace) - BigInt(p.lockedLovelace ?? 0);
  return h('section.box.tk-detail',
    detailHead(ADA, 'ADA', 'Cardano', pill('Coin')),
    h('div.pairs',
      kvRow('You have', h('b.num', ada(p.lovelace))),
      walletsList().length > 1 ? walletsList().map((w) => h('div.tk-sub', h('span', w.name), h('span.num', ada(w.portfolio.lovelace)))) : null,
      kvRow('You can send', h('span.num', ada(usable))),
      kvRow('Stays with tokens', h('span.num', ada(p.lockedLovelace ?? 0)), info('A little ADA has to stay with tokens. It is still yours, and moves with them.')),
      kvRow('Worth', h('span.num', approx(app.fiat(p.lovelace)))),
      kvRow('What it is for', 'Fees, and staking')),
    h('div.box-foot',
      h('a.btn', { href: '/explorer' }, 'Explorer'),
      h('a.btn', { href: '/receive' }, 'Receive'),
      h('a.btn.primary', { href: '/send' }, 'Send')));
}

/** Which accounts hold it, asked wallet by wallet once the detail is open. `put(rows)` places them. */
function whereHeld(t, put) {
  if (!t.holders?.length) return;
  Promise.all(t.holders.slice(0, 6).map((x) => walletView(x.walletId))).then((views) => {
    const rows = [];
    for (const v of views) {
      for (const a of v?.stakeAccounts ?? []) {
        const got = [...(a.portfolio?.tokens ?? []), ...(a.portfolio?.nfts ?? [])].find((x) => x.unit === t.unit);
        if (got) rows.push(h('div.tk-sub', h('span', `${v.name}${a.accountIndex === null || a.accountIndex === undefined ? '' : ` /${a.accountIndex}`}`), h('span.num', t.kind === 'nft' && got.quantity === '1' ? '1' : qty(got.quantity, t.decimals))));
      }
    }
    if (rows.length) put(rows);
  });
}

function detail(unit) {
  if (unit === ADA) return app.signedIn ? adaDetail() : h('section.box.tk-detail', h('p.none', 'ADA is Cardano\'s own coin.'));
  const held = holdings().find((t) => t.unit === unit);
  const made = madeOf(unit);
  const el = h('section.box.tk-detail', h('div.box-body', skeleton(), skeleton('num'), skeleton()));
  infoOf(unit).then((i) => {
    if (state.sel !== unit) return;
    if (!i && !held && !made) {
      fill(el, h('div.empty', h('p', h('b', 'No such token')), h('p', 'Nothing by that id exists on this network.'), h('div.row', h('a.btn', { href: '/explorer?view=tokens' }, 'Every token in the explorer'))));
      return;
    }
    const t = { unit, policyId: unit.slice(0, 56), decimals: 0, kind: 'token', ...(held ?? {}), ...(i ?? {}), ...(made ? { collection: made.collection } : {}) };
    if (held) { t.quantity = held.quantity; t.holders = held.holders; }
    const policy = made ? { rule: made.rule, open: made.open, locked: made.locked, lockedAfter: made.lockedAfter, keys: i?.policy?.keys ?? [] } : (i?.policy ?? null);
    const rule = ruleWords(policy);
    const supply = i?.chain?.supply ?? made?.supply ?? null;
    const title = t.kind === 'nft' ? t.name : (t.name ?? nameOf(t));
    const mints = new Map((i?.chain?.mints ?? []).map((m) => [m.txHash, BigInt(m.quantity)]));
    const moves = (i?.chain?.txs ?? []).slice(0, 4).map((x) => {
      const minted = mints.get(x.hash);
      const what = minted === undefined ? (BigInt(x.moved) > 0n ? 'Changed hands' : 'Moved, same holder') : minted > 0n ? 'Made' : 'Destroyed';
      const n = minted === undefined ? BigInt(x.moved) : minted < 0n ? -minted : minted;
      return h('a.item', { href: `/explorer?tx=${x.hash}` }, h('span.what', h('span', what), h('span', dateTime(x.at))), h('span.amt', n > 0n ? qty(n, t.decimals) : ''));
    });

    const mineActions = made ? h('div.box-body.tk-mine',
      h('div.row.spread', h('b', 'You made this'), h('span.status', h(`i.dot${rule.can ? '' : '.off'}`), rule.short)),
      h('div.row',
        made.kind === 'token' && rule.can ? h('button.btn.sm', { type: 'button', onclick: () => amountWindow(made, 'more') }, 'Make more') : null,
        made.kind === 'nft' && rule.can ? h('button.btn.sm', { type: 'button', onclick: () => go({ new: '1', token: null, policy: made.policyId }) }, 'Add a token under this rule') : null,
        rule.can && BigInt(made.supply) > 0n ? h('button.btn.sm', { type: 'button', onclick: () => amountWindow(made, 'destroy') }, made.kind === 'nft' ? 'Destroy it' : 'Destroy some') : null,
        !made.locked ? h('button.btn.sm', { type: 'button', onclick: () => lockWindow(made) }, 'Lock for good') : null,
        h('button.btn.sm', { type: 'button', onclick: () => editWindow(made, t) }, 'Edit details'))) : null;

    const coins = seg([{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], isCoin(t) ? 'yes' : 'no', (v) => { setWithCoins(unit, v === 'yes'); drawList(); }, { label: 'Show it with your coins' });
    const youHave = app.signedIn ? kvRow('You have', held ? (t.kind === 'nft' && held.quantity === 1n && supply !== null && BigInt(supply) === 1n ? h('b', 'The only one') : h('b.num', amountOf({ ...t, quantity: held.quantity }))) : h('b', 'None')) : null;
    const art = t.kind === 'nft' && t.image && /^(data:image\/|https:\/\/|\/)/.test(t.image) ? h('img.tk-art', { src: t.image, alt: '' }) : null;
    art?.addEventListener('error', () => art.remove());
    const about = [art, t.description ? h('p', t.description) : null, t.url ? h('a.small', { href: t.url, rel: 'noopener noreferrer nofollow', target: '_blank' }, t.url.replace(/^https:\/\//, '')) : null].filter(Boolean);
    fill(el,
      detailHead(t, title, t.ticker && t.ticker !== title ? t.ticker : null, pill(isCoin(t) ? 'Coin' : 'Token')),
      about.length ? h('div.box-body.tk-about', about) : null,
      mineActions,
      h('div.pairs',
        youHave,
        supply !== null ? kvRow('In existence', h('span.num', qty(supply, t.decimals))) : null,
        app.signedIn && held && supply !== null && BigInt(supply) > 1n ? kvRow('Your share', shareText(held.quantity, supply)) : null,
        app.signedIn && held && worthOf(t) ? kvRow('Worth', h('span.num', worthOf(t))) : null,
        i?.chain ? kvRow('Held by', `${i.chain.holderCount} address${i.chain.holderCount === 1 ? '' : 'es'}`) : null,
        kvRow('Can more be made', rule.answer, info(rule.why)),
        policy?.keys?.length
          ? (rule.can
            ? kvRow('Who can make more', [policy.keys.length === 1 ? 'The holder of one key' : `${policy.keysNeeded ?? 'Some'} of ${policy.keys.length} keys`, adv(h('span.mono.tk-key', { title: policy.keys.join('\n') }, ` ${short(policy.keys[0], 8, 6)}`))])
            : kvRow('Who can make more', 'Nobody, any more'))
          : null,
        i?.madeBy ? kvRow('Made by', h('a', { href: `/@${i.madeBy.username}` }, `@${i.madeBy.username}`)) : null,
        t.collection ? kvRow('Collection', t.collection) : null,
        kvRow('Can be split', t.kind === 'nft' ? 'No' : t.decimals ? `Yes, to ${t.decimals} decimal${t.decimals === 1 ? '' : 's'}` : 'No'),
        app.signedIn && held ? kvRow('Show it with your coins', coins, info('Your own sorting, kept in this browser. It changes nothing about the token.')) : null,
        adv(kvRow('Policy id', copyable(unit.slice(0, 56)))),
        adv(kvRow('Fingerprint', copyable(t.fingerprint ?? '', 12, 6))),
        adv(kvRow('Asset name, hex', h('span.mono', unit.slice(56) || 'none'))),
        i?.cip68 ? adv(kvRow('Standard', `CIP-68, label ${i.cip68.label}`)) : null,
        t.image ? adv(kvRow('Picture', t.image.startsWith('data:') ? `Carried with it, ${Math.round(t.image.length / 1024)} KB` : h('span.mono', t.image))) : null,
        i?.madeHere ? adv(kvRow('Details kept by', t.kind === 'nft' ? 'The chain' : 'cardafin, and the chain')) : null),
      moves.length ? [h('div.day', 'Lately'), h('div.items', moves)] : null,
      h('div.box-foot.row.spread',
        app.signedIn
          ? h('button.linkbtn.small', { type: 'button', onclick: (e) => copyText(new URL(publicHref(unit), location.origin).href, e.currentTarget) }, 'Copy public link')
          : h('span'),
        h('div.row',
          h('a.btn', { href: explorerHref(unit) }, i?.chain && i.chain.txCount > moves.length ? `All ${i.chain.txCount} in the explorer` : 'Explorer'),
          app.signedIn ? (held ? h('a.btn.primary', { href: sendHref(unit) }, 'Send') : null) : h('a.btn.primary', { href: '/signin' }, 'Sign in'))));
    if (held && youHave) whereHeld(t, (rows) => youHave.after(...rows));
    if (new URLSearchParams(location.search).get('token') === unit) crumbs(title);
  });
  return el;
}

// ---- make more, destroy some, lock, edit -----------------------------------

function amountWindow(t, what) {
  const destroy = what === 'destroy';
  const nft = t.kind === 'nft';
  const title = destroy ? (nft ? 'Destroy it' : 'Destroy some') : 'Make more';
  const input = h('input.input.num', { id: 'tk-amount', inputMode: 'decimal', placeholder: t.decimals ? '0.00' : '0', autocomplete: 'off' });
  const err = h('span.err', { role: 'alert' });
  const heldHere = holdings().find((x) => x.unit === t.unit);
  const m = modal({ title, body: [] });
  const first = () => fill(m.body,
    h('div.row.spread', h('span.asset', mark(t), h('b', nft ? t.name : `${t.name}${t.ticker ? `, ${t.ticker}` : ''}`)), h('span.muted.num.small', nft ? '' : `${qty(t.supply, t.decimals)} in existence`)),
    h('p.muted.small', destroy
      ? (nft ? 'It will be gone for good. It has to be in the account that made it.' : 'Destroyed tokens are gone for good. You can only destroy ones you hold, in the account that made them.')
      : 'The new ones land in the account that made the token. Everyone can see that more were made.'),
    nft ? null : h('div.field', h('label', { for: 'tk-amount' }, destroy ? 'How many to destroy' : 'How many more to make'), input,
      h('span.hint', `${t.decimals ? `Up to ${t.decimals} decimal${t.decimals === 1 ? '' : 's'}.` : 'Whole ones only.'}${destroy && heldHere ? ` You hold ${qty(heldHere.quantity, t.decimals)}.` : ''}`), err),
    nft ? err : null,
    h('div.field', h('span.label', destroy ? 'Taken from, and pays the fee' : 'Pays the fee, and receives them'), h('span', accountLabel(t.payFrom))),
    h('div.row.end', h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'), h('button.btn.primary', { type: 'button', onclick: review }, 'Review')));
  async function review(e) {
    err.textContent = '';
    const quantity = nft ? '1' : unitsOf(input.value, t.decimals);
    if (!quantity) { err.textContent = t.decimals ? `Enter an amount, with at most ${t.decimals} decimals.` : 'Enter a whole number.'; return; }
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const quote = destroy
        ? await ask('/v1/assets/burn', { unit: t.unit, quantity, payFrom: t.payFrom })
        : await ask('/v1/assets/mint', { kind: 'token', name: t.name, quantity, payFrom: t.payFrom, policy: { id: t.policyId } });
      const cancel = () => quiet(api('/v1/assets/cancel', { method: 'POST', body: { id: quote.id } }));
      fill(m.body, receipt(quote, t.payFrom, { title }),
        signPanel(quote, t.payFrom, async () => {
          m.close();
          toast(destroy ? 'Destroyed.' : 'Made.');
          await refresh(t.unit);
        }, { back: h('button.btn', { type: 'button', onclick: async () => { await cancel(); first(); } }, 'Back') }));
    } catch (error) {
      err.textContent = sayError(error);
      button.disabled = false;
    }
  }
  first();
  input.focus();
}

function sayError(error) {
  const text = messageOf(error);
  if (error?.code === 'INSUFFICIENT_FUNDS' && error?.details?.held !== undefined) return 'That is more than the account that made it holds. Destroy fewer, or send them back to that account first.';
  if (error?.code === 'INSUFFICIENT_FUNDS') return 'That account does not have enough ADA for the fee and the little ADA that travels with tokens. Add ADA to it, or choose another account.';
  if (error?.details?.reason === 'locked') return 'Its rule has locked: no more can ever be made, and none destroyed.';
  if (error?.details?.reason === 'too-big') return 'That is too much to write in one transaction. Make fewer at a time, or link the pictures (ipfs://…) instead of uploading them.';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * "Lock for good". On Cardano a token's rule is part of its id (the policy
 * id is the hash of the rule), so a rule cannot be changed after the fact:
 * a token locks only if it was made with an end date. This window says so,
 * and says what can be done instead.
 */
function lockWindow(t) {
  const dated = t.rule === 'dated' && t.lockedAfter;
  const m = modal({
    title: 'Lock for good',
    body: dated
      ? [h('p', h('b', `It locks itself on ${dateTime(t.lockedAfter)}.`)),
        h('p', 'You gave it that end date when you made it. From then on nobody can make more or destroy any, not even you. There is nothing to sign, and nothing can bring the date forward or push it back.'),
        h('p.muted.small', 'The date is part of the token\'s own id, which is how anyone can check it.')]
      : [h('p', h('b', 'This token cannot be locked.')),
        h('p', 'You made it with the rule "more can be made later". On Cardano the rule is part of the token\'s own id, so it can never be changed: not by you, not by cardafin, not by anyone.'),
        h('p', 'If you need a number that can never grow, make a new token with the rule "fixed for good after…", and move people over to it.'),
        notice('accent', 'What you can always do is destroy the ones you hold, and never make more. But that is your word, not a lock, and others cannot check it.')],
    foot: [dated ? null : h('button.btn', { type: 'button', onclick: () => { m.close(); go({ new: '1', token: null }); } }, 'Make a token with a fixed number'), h('button.btn.primary', { type: 'button', onclick: () => m.close() }, 'Done')],
  });
}

function editWindow(made, shown) {
  if (made.kind === 'nft') {
    const m = modal({ title: 'Edit details', body: [
      h('p', h('b', 'The details of a token that exists only once cannot be edited.')),
      h('p', 'Its name, picture and description were written into the transaction that made it, and wallets read them from there. They stay as you made them.'),
    ], foot: [h('button.btn.primary', { type: 'button', onclick: () => m.close() }, 'Done')] });
    return;
  }
  const f = { ticker: made.ticker ?? '', description: made.description ?? shown.description ?? '', url: made.url ?? '', image: made.image ?? '' };
  const err = h('span.err', { role: 'alert' });
  const pic = pictureField(f, 'image', { max: LOGO_CHARS, name: () => made.name, kind: 'token' });
  const m = modal({ title: 'Edit details', body: [
    h('p.muted.small', 'Kept by cardafin, the way Cardano\'s token registry keeps them. Changing them needs no transaction. The name and decimals are part of the token and stay.'),
    h('div.field', h('label', { for: 'tk-e-ticker' }, 'Ticker'), h('input.input.num', { id: 'tk-e-ticker', maxLength: 9, value: f.ticker, oninput: (e) => { f.ticker = e.target.value; } })),
    h('div.field', h('label', { for: 'tk-e-desc' }, 'Description'), h('textarea.input', { id: 'tk-e-desc', maxLength: 500, value: f.description, oninput: (e) => { f.description = e.target.value; } })),
    h('div.field', h('label', { for: 'tk-e-url' }, 'Link'), h('input.input', { id: 'tk-e-url', placeholder: 'https://', value: f.url, oninput: (e) => { f.url = e.target.value; } })),
    pic, err,
  ], foot: [
    h('button.btn', { type: 'button', onclick: () => m.close() }, 'Cancel'),
    h('button.btn.primary', { type: 'button', onclick: async (e) => {
      err.textContent = '';
      e.currentTarget.disabled = true;
      try {
        await api('/v1/assets/details', { method: 'POST', body: { unit: made.unit, ticker: f.ticker.trim() || null, description: f.description.trim() || null, url: f.url.trim() || null, image: f.image.trim() || null } });
        m.close();
        toast('Saved.');
        await refresh(made.unit);
      } catch (error) {
        err.textContent = sayError(error);
        e.currentTarget.disabled = false;
      }
    } }, 'Save'),
  ] });
}

// ---- pictures --------------------------------------------------------------

/** A file as a data URI no longer than `max` characters: made smaller until it fits, or null. */
async function shrink(file, max) {
  const raw = await new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(String(r.result)); r.onerror = () => reject(r.error); r.readAsDataURL(file); });
  if (raw.length <= max && /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(raw)) return raw;
  const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error('That file is not a picture this browser can read.')); i.src = raw; });
  for (const side of [256, 160, 128, 96, 64, 48, 32]) {
    const scale = Math.min(1, side / Math.max(img.naturalWidth || side, img.naturalHeight || side));
    const canvas = Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round((img.naturalWidth || side) * scale)), height: Math.max(1, Math.round((img.naturalHeight || side) * scale)) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    for (const [type, quality] of [['image/webp', 0.8], ['image/jpeg', 0.7], ['image/jpeg', 0.45]]) {
      const out = canvas.toDataURL(type, quality);
      if (out.startsWith(`data:${type}`) && out.length <= max) return out;
    }
  }
  return null;
}

/**
 * A picture: a link, or a small image uploaded and kept as the standard
 * allows (in the transaction for an NFT, with cardafin for a coin). Writes
 * `target[key]`; `onChange` is called when it changes.
 */
function pictureField(target, key, { max, name, kind, onChange, label = 'Picture' }) {
  const id = `tk-pic-${Math.random().toString(36).slice(2, 8)}`;
  const preview = h('span.tk-pic-prev');
  const note = h('span.hint');
  const link = h('input.input.grow', { id, placeholder: 'https:// or ipfs://', value: target[key]?.startsWith('data:') ? '' : (target[key] ?? ''), autocomplete: 'off' });
  const file = h('input.sr-only', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml', tabIndex: -1 });
  const paint = () => {
    const value = target[key] ?? '';
    fill(preview, mark({ name: name() || '?', kind, image: /^(data:image\/|https:\/\/)/.test(value) ? value : null }, 'lg'));
    if (value.startsWith('data:')) fill(note, `Uploaded, ${Math.max(1, Math.round(value.length / 1024))} KB. `, h('button.linkbtn', { type: 'button', onclick: () => { target[key] = ''; link.value = ''; paint(); onChange?.(); } }, 'Remove'));
    else if (value) fill(note, kind === 'nft' ? 'The link is written on chain. The picture stays where the link points.' : 'A link to the picture.');
    else fill(note, kind === 'nft' ? 'An upload is written on chain, so it is made tiny (about 4 KB). For a real picture, use a link.' : 'An upload is made small (about 35 KB) and kept by cardafin.');
  };
  link.addEventListener('input', () => { target[key] = link.value.trim(); paint(); onChange?.(); });
  file.addEventListener('change', async () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    try {
      const small = await shrink(chosen, max);
      if (!small) { toast(kind === 'nft' ? 'That picture cannot be made small enough to write on chain. Use a link instead.' : 'That picture cannot be made small enough. Use a link instead.', { bad: true }); return; }
      target[key] = small;
      link.value = '';
      paint();
      onChange?.();
    } catch (error) {
      toast(error.message ?? 'That file could not be read.', { bad: true });
    }
  });
  paint();
  return h('div.field', h('label', { for: id }, label, ' ', h('span.opt', 'optional')), h('div.tk-pic', preview, h('div.row', link, h('button.btn', { type: 'button', onclick: () => file.click() }, 'Upload'), file)), note);
}

// ---- make a token ----------------------------------------------------------

const KINDS = [
  { value: 'coin', label: 'A coin', line: 'Many of the same thing, like points or shares. You choose how many, and how finely each can be split.' },
  { value: 'nft', label: 'One token, 1 only', line: 'One thing, the only one of its kind: a ticket, a deed, a picture.' },
  { value: 'collection', label: 'A collection', line: `Several tokens that each exist only once, made together under one rule, up to ${MAX_COLLECTION} at a time.` },
];

function makeView() {
  const underPolicy = new URLSearchParams(location.search).get('policy');
  const parent = underPolicy ? state.made.find((t) => t.policyId === underPolicy && t.open) : null;
  const list = accounts();
  const form = {
    kind: parent ? 'nft' : 'coin', name: '', ticker: '', decimals: '0', amount: '', description: '', image: '', url: '',
    items: [{ name: '', description: '', image: '' }, { name: '', description: '', image: '' }],
    payFrom: parent?.payFrom ?? list[0]?.rewardAddress ?? '', rule: 'open', lockAt: localInputValue(Date.now() + 7 * 86_400_000), policyId: parent?.policyId ?? null,
  };
  const steps = stepper(['What to make', 'Check it', 'Sign in your wallet'], 0, { label: 'Steps of making a token' });
  const stage = h('div.tk-stage');
  const root = h('div.view.tk-make', steps, stage);
  const leave = () => go({ new: null, policy: null });

  function drawForm(problem) {
    const coin = form.kind === 'coin', set = form.kind === 'collection';
    const errFor = (field) => (problem?.field === field || (field === 'items' && problem?.field?.startsWith('items')) ? h('span.err', { role: 'alert' }, problem.error) : null);
    const text = (key, label, props = {}, hint) => h('div.field', h('label', { for: `tk-${key}` }, label), h('input.input', { id: `tk-${key}`, value: form[key], autocomplete: 'off', oninput: (e) => { form[key] = e.target.value; }, ...props }), hint ? h('span.hint', hint) : null, errFor(key));

    const kind = parent
      ? notice('accent', `Another token under the rule of "${parent.collection ?? parent.name}": same policy id, so wallets show them together.`)
      : h('div.field',
        h('span.label', 'What to make'),
        h('div', seg(KINDS, form.kind, (v) => { form.kind = v; drawForm(); }, { label: 'What to make' })),
        h('span.hint', KINDS.find((k) => k.value === form.kind).line));

    const items = set ? h('div.box-body',
      h('div.row.spread', h('span.label', 'Its tokens'), h('span.hint', `${form.items.length} of up to ${MAX_COLLECTION}`)),
      form.items.map((it, i) => h('div.tk-item',
        h('div.row.spread', h('b', `Token ${i + 1}`), form.items.length > 1 ? h('button.linkbtn.small', { type: 'button', onclick: () => { form.items.splice(i, 1); drawForm(); } }, 'Remove') : null),
        h('div.tk-two',
          h('div.field', h('label', { for: `tk-it-${i}` }, 'Name'), h('input.input', { id: `tk-it-${i}`, maxLength: 32, value: it.name, placeholder: `${form.name || 'Harbour'} ${String(i + 1).padStart(2, '0')}`, oninput: (e) => { it.name = e.target.value; } })),
          h('div.field', h('label', { for: `tk-itd-${i}` }, 'Description, if you like'), h('input.input', { id: `tk-itd-${i}`, maxLength: 300, value: it.description, oninput: (e) => { it.description = e.target.value; } }))),
        pictureField(it, 'image', { max: NFT_PICTURE_CHARS, name: () => it.name, kind: 'nft' }))),
      errFor('items'),
      form.items.length < MAX_COLLECTION ? h('div', h('button.btn.sm', { type: 'button', onclick: () => { form.items.push({ name: '', description: '', image: '' }); drawForm(); } }, 'Add another token')) : null) : null;

    const ruleChoice = (value, title, line, extra) => h('label.tk-choice', { 'aria-checked': String(form.rule === value) },
      h('input', { type: 'radio', name: 'tk-rule', value, checked: form.rule === value, onchange: () => { form.rule = value; drawForm(); } }),
      h('span.tk-choice-text', h('b', title), h('span.hint', line), form.rule === value ? extra : null));
    const rule = parent ? null : h('fieldset.tk-rule-set',
      h('legend.label', 'The rule'),
      h('div.tk-choices',
        ruleChoice('open', 'More can be made later', coin ? 'You can make more, or destroy some, for as long as you keep this wallet. This can never be changed to a fixed number.' : 'You can add more tokens under the same rule later, or destroy one you hold.'),
        ruleChoice('dated', 'Fixed for good after…', 'Until the time you choose you can still make more or destroy some. After it, nobody can, ever.',
          h('div.field.tk-lock', h('label', { for: 'tk-lockAt' }, 'No more after'), h('input.input.auto', { id: 'tk-lockAt', type: 'datetime-local', value: form.lockAt, oninput: (e) => { form.lockAt = e.target.value; } }), errFor('lockAt'))),
        ruleChoice('now', 'No more can ever be made', `Only what you make now will ever exist. The rule closes ${Math.round(LOCK_NOW_MS / 60000)} minutes after you review, which leaves time to sign.`)));

    const error = h('p.tk-status.neg', { role: 'alert' }, problem && !problem.field ? problem.error : '');
    steps.set(0);
    fill(stage, h('div.split',
      box({
        title: parent ? 'Add a token' : 'Make a token', level: 'h1', cls: 'lead.tk-form',
        foot: [h('button.btn', { type: 'button', onclick: leave }, 'Cancel'), h('button.btn.primary', { type: 'button', disabled: !list.length, onclick: review }, 'Review')],
      },
      h('div.box-body',
        kind,
        set
          ? text('name', 'Name of the collection', { maxLength: 50, placeholder: 'Harbour views' }, 'Written into each token, so wallets can group them.')
          : h('div.tk-grid3',
            text('name', 'Name', { maxLength: 32, placeholder: coin ? 'Grace Coin' : 'Grace Art 01' }, 'Up to 32 plain characters. It cannot change later.'),
            coin ? text('ticker', 'Ticker', { maxLength: 9, placeholder: 'GRC', class: 'num' }, 'Its short name. Can change.') : null,
            coin ? text('decimals', 'Decimals', { type: 'number', min: 0, max: 12, class: 'num' }, '0: whole ones only.') : null),
        coin ? text('amount', 'How many to make', { inputMode: 'decimal', placeholder: '1,000,000', class: 'num' }, 'As people will see it, not in smallest units.') : null,
        set ? null : pictureField(form, 'image', { max: coin ? LOGO_CHARS : NFT_PICTURE_CHARS, name: () => form.name, kind: coin ? 'token' : 'nft' }),
        set ? null : errFor('image'),
        set ? null : h('div.field', h('label', { for: 'tk-description' }, 'Description, if you like'), h('textarea.input', { id: 'tk-description', maxLength: 300, value: form.description, oninput: (e) => { form.description = e.target.value; } }), h('span.hint', 'Public, and written on chain.'), errFor('description')),
        text('url', 'Link, if you like', { placeholder: 'https://' })),
      items,
      h('div.box-body',
        list.length
          ? h('div.field', h('label', { for: 'tk-payFrom' }, 'Pays the fee, and receives what is made'),
            h('select.select', { id: 'tk-payFrom', disabled: Boolean(parent), onchange: (e) => { form.payFrom = e.target.value; } }, list.map((a) => h('option', { value: a.rewardAddress, selected: a.rewardAddress === form.payFrom }, `${a.label} (${ada(a.lovelace)})`))),
            h('span.hint', 'Its wallet signs, and its key becomes the only key that can make more.'), errFor('payFrom'))
          : notice('warn', 'Add a wallet first: a token is made from one of your accounts. ', h('a', { href: '/' }, 'Add a wallet')),
        rule),
      problem && !problem.field ? h('div.box-body', error) : null),
      box({ title: 'What it costs', cls: 'side.tk-cost' },
        h('div.pairs',
          h('div', h('span', 'Network fee'), h('span.num', 'about ₳0.2')),
          h('div', h('span', 'Travels with the tokens'), h('span.num', 'about ₳1.2'))),
        h('p.tk-note', 'The ADA that travels with the tokens stays yours. Your wallet shows the transaction and signs it; cardafin never holds a key.'))));
    if (problem?.field) root.querySelector('.err')?.scrollIntoView({ block: 'center' });
  }

  async function review(e) {
    const built = mintBody(form);
    if (built.error) { drawForm(built); return; }
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const quote = await ask('/v1/assets/mint', built.body);
      drawReview(quote);
    } catch (error) {
      const field = String(error?.details?.field ?? '');
      drawForm({ error: sayError(error), ...(field && field !== 'policy' ? { field: field === 'quantity' ? 'amount' : field } : {}) });
    }
  }

  function drawReview(quote) {
    const s = quote.summary;
    const cancel = () => quiet(api('/v1/assets/cancel', { method: 'POST', body: { id: quote.id } }));
    steps.set(1);
    fill(stage, box({ title: 'Check it, then sign', level: 'h1', cls: 'tk-narrow' },
      receipt(quote, form.payFrom, { title: s.collection ? 'Make a collection' : 'Make a token' }),
      h('div.box-body',
        h('p.muted.small', 'Nothing exists yet. Your wallet will show the same thing and ask you once more.'),
        signPanel(quote, form.payFrom, (result) => drawDone(quote, result), { back: h('button.btn', { type: 'button', onclick: async () => { await cancel(); drawForm(); } }, 'Back, change something') }))));
    window.scrollTo(0, 0);
  }

  async function drawDone(quote, result) {
    const s = quote.summary;
    const what = s.collection ? `${s.items.length} tokens in ${s.collection}` : s.kind === 'nft' ? s.name : `${qty(s.quantity, s.decimals)} ${s.ticker ?? s.name}`;
    steps.set(3);
    fill(stage, box({
      title: 'It exists', level: 'h1', cls: 'tk-narrow',
      foot: [
        h('button.linkbtn.small.tk-again', { type: 'button', onclick: () => { query.set({ policy: null }); fill(view, makeView()); } }, 'Make another'),
        h('a.btn', { href: `/explorer?tx=${result.txHash}` }, 'The transaction'),
        h('a.btn', { href: sendHref(s.unit) }, 'Send some'),
        h('a.btn.primary', { href: publicHref(s.unit), onclick: (e) => { e.preventDefault(); go({ new: null, policy: null, view: 'made', token: s.unit }); } }, 'See it here'),
      ],
    },
    h('div.box-body', notice('good', h('b', what), ` ${s.items.length > 1 ? 'are' : s.kind === 'nft' ? 'is' : 'are'} in ${accountLabel(form.payFrom)}.`)),
    h('div.receipt',
      h('div.row.spread', h('div.stack.tight', h('b', 'Made'), h('span.muted.num.small', `No. ${result.txHash.slice(0, 4).toUpperCase()}-${result.txHash.slice(4, 8).toUpperCase()}`)), h('span.status', h('i.dot'), 'On chain')),
      h('div', s.items.map((it) => h('div.line.tk-thing', h('a.asset', { href: publicHref(it.unit) }, mark({ ...it, kind: s.kind, ticker: s.ticker }), h('b', s.kind === 'nft' ? it.name : (s.ticker ?? it.name))), h('span.num', `+${s.kind === 'nft' ? '1' : qty(it.quantity, s.decimals)}`)))),
      h('div',
        h('div.line', h('span', 'Network fee'), h('span.num', ada(s.fee, { full: true }))),
        adv(h('div.line', h('span', 'Policy id'), copyable(s.policyId))),
        adv(h('div.line', h('span', 'Transaction'), copyable(result.txHash)))))));
    window.scrollTo(0, 0);
    state.walletViews.clear();
    state.info.clear();
    await Promise.all([app.reload(), loadMine()]);
  }

  drawForm();
  return root;
}

// ---- the page --------------------------------------------------------------

const view = h('div.view.tk-view');
const listBox = h('section.box.lead.tk-list');
const sideBox = h('aside.side.tk-side');
const search = h('input.input.sm.tk-search', { type: 'search', placeholder: 'Name, ticker or policy', 'aria-label': 'Find a token', autocomplete: 'off', spellcheck: false, oninput: (e) => { state.q = e.target.value; drawList(); } });
const newButton = h('button.btn.primary', { type: 'button', onclick: () => go({ new: '1', token: null }) }, 'Make a token');
const which = seg([{ value: 'hold', label: 'What you hold' }, { value: 'made', label: 'Tokens you made' }], state.view === 'made' ? 'made' : 'hold',
  (v) => go({ view: v === 'made' ? 'made' : null, token: null, new: null }), { label: 'Which tokens' });
const listHead = h('div.box-head', h('h1', 'Tokens'), h('div.tools.tk-tools', which, search));
const listBody = h('div.tk-body');
listBox.append(listHead, listBody);
if (app.signedIn) app.actions.append(newButton);

/** The header bar's breadcrumb: Home / Tokens, and the name of what is open. */
function crumbs(name) {
  const home = { label: 'Home', href: '/' };
  if (!name) app.crumb(home, 'Tokens');
  else app.crumb(home, app.signedIn ? { label: 'Tokens', href: '/tokens' } : { label: 'Tokens', href: '/explorer?view=tokens' }, name);
}

function drawList() {
  const made = which.children[1];
  if (made) fill(made, 'Tokens you made', state.made.length ? [' ', h('span.count', String(state.made.length))] : null);
  if (state.view !== 'make') which.set(state.view);
  const had = listBody.contains(document.activeElement);
  fill(listBody, state.view === 'made' ? madeList() : holdList());
  if (had) listBody.querySelector('tr[aria-current="true"]')?.focus();
}

function drawDetail() {
  fill(sideBox, state.sel ? detail(state.sel) : null);
}

function draw() {
  const opened = new URLSearchParams(location.search).get('token');
  if (!app.signedIn) {
    // Signed out: one token's public page.
    crumbs(state.sel === ADA ? 'ADA' : short(state.sel ?? '', 8, 6));
    fill(view, h('div.tk-public', detail(state.sel)));
    return;
  }
  newButton.hidden = state.view === 'make';
  if (state.view === 'make') {
    crumbs(new URLSearchParams(location.search).get('policy') ? 'Add a token' : 'Make a token');
    fill(view, makeView());
    return;
  }
  // On a wide page something is always open beside the list: ADA, or the token you made last.
  if (!state.sel && window.innerWidth > 900) state.sel = state.view === 'made' ? (state.made.at(-1)?.unit ?? null) : ADA;
  const known = state.sel === ADA ? { ticker: 'ADA' } : holdings().find((t) => t.unit === state.sel) ?? madeOf(state.sel);
  crumbs(opened ? (known ? nameOf(known) : short(opened, 8, 6)) : null);
  drawList();
  drawDetail();
  fill(view, h('div.split', listBox, state.sel ? sideBox : null));
  if (opened && window.innerWidth <= 900) sideBox.scrollIntoView({ block: 'start' });
}

await loadMine();
app.main.append(view, footer(app));
// A token opened by link lands on the tab that shows it.
if (state.sel && state.sel !== ADA && state.view === 'hold') {
  const held = holdings().find((t) => t.unit === state.sel);
  if (held) state.tab = isCoin(held) ? 'coins' : state.unasked.has(held.unit) && !madeUnits().has(held.unit) && !isKept(held.unit) ? 'apart' : 'tokens';
  else if (madeOf(state.sel)) state.view = 'made';
}
draw();
app.onChange(() => { if (state.view !== 'make') draw(); });
document.title = 'Tokens · cardafin';
