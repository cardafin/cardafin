// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the wallet's pages decide before they draw, as pure functions (no DOM,
// no chrome.*), so each has a test (ui/test/logic.test.mjs): how an approval
// request is laid out, when its yes button may come alive, the wait after
// wrong passwords, the three words asked back from a new recovery phrase, how
// strong a password looks, and which host the wallet reads the chain from.

import { assetChoices, formatQuantity } from '../lib/assets.js';
import { ada, clipOrigin, siteName } from '../lib/explain.js';

// --- passwords ----------------------------------------------------------------------------------

export const MIN_PASSWORD = 8;

/**
 * A hint, not a verdict: { level: 0 | 1 | 2 | 3, label, ok }. `ok` is only
 * "long enough for the wallet to take it" (the wallet checks again itself).
 */
export function passwordStrength(password) {
  const p = String(password ?? '');
  if (p.length === 0) return { level: 0, label: '', ok: false };
  if (p.length < MIN_PASSWORD) return { level: 0, label: `Too short: at least ${MIN_PASSWORD} characters`, ok: false };
  const kinds = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((re) => re.test(p)).length;
  const repeats = new Set(p).size <= Math.max(3, p.length / 4);
  let level = 1;
  if (!repeats && (p.length >= 16 || (p.length >= 12 && kinds >= 2))) level = 2;
  if (!repeats && (p.length >= 20 || (p.length >= 16 && kinds >= 3))) level = 3;
  return { level, label: ['', 'Weak: make it longer', 'Fair', 'Strong'][level], ok: true };
}

/** Seconds still to wait before the next try at the password (0: none). `notBefore` is a time in ms, or null. */
export function waitLeft(notBefore, now) {
  const ms = Number(notBefore ?? 0) - now;
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}

/** "Try again in 15 s", "Try again in 3 min". */
export function waitWords(seconds) {
  if (seconds <= 0) return '';
  return seconds < 90 ? `Try again in ${seconds} s` : `Try again in ${Math.ceil(seconds / 60)} min`;
}

// --- a new recovery phrase ----------------------------------------------------------------------

/**
 * Three places in a phrase to ask back, picked at random, in order.
 * `random(n)` gives an integer in [0, n); the pages pass one built on crypto.getRandomValues.
 */
export function pickPositions(count, random, howMany = 3) {
  const left = Array.from({ length: count }, (_, i) => i);
  const picked = [];
  while (picked.length < Math.min(howMany, count)) picked.push(left.splice(random(left.length), 1)[0]);
  return picked.sort((a, b) => a - b);
}

/** Were the words at those places typed back? Case and spaces around do not matter. */
export function wordsMatch(words, positions, given) {
  return positions.length > 0 && positions.every((p, i) => String(given[i] ?? '').trim().toLowerCase() === words[p]);
}

// --- where the wallet reads the chain from ------------------------------------------------------

/** "localhost:8787" from "http://localhost:8787/api/v1"; '' when it is not an address. */
export function hostOf(url) {
  try {
    return new URL(String(url)).host;
  } catch {
    return '';
  }
}

/** A Local node address is only ever on this computer. */
/**
 * How much of an asset an account holds, as its row shows it. ADA always with its two decimals ("757.00", as
 * every amount of ADA in the wallet is written); a token as it is counted.
 */
export function holdingText(a) {
  if (a?.unit !== 'lovelace') return String(a?.text ?? '');
  const [whole, frac = ''] = String(a.text ?? '0').split('.');
  return `${whole}.${frac.padEnd(2, '0')}`;
}

// What each asset is called where several are listed (Send's list here, the approval window in lib/explain.js):
// tokens that share a name get the start of their policy too. One rule, kept in lib/assets.js.
export { assetChoices };

/**
 * How an account's vote is cast, in a word, from what `stakingInfo` answered: "Abstain", "No confidence", a
 * representative's id cut short by `short`, or "Not set". Null while the network has not answered, or could not:
 * then the row says nothing rather than "Not set", which would be a guess.
 */
export function voteWords(info, short = (id) => id) {
  if (!info || info.known === false) return null;
  if (info.drep === 'abstain' || info.drep === 'drep_always_abstain') return 'Abstain';
  if (info.drep === 'noConfidence' || info.drep === 'drep_always_no_confidence') return 'No confidence';
  return info.drep ? short(String(info.drep)) : 'Not set';
}

export function isLocalAddress(text) {
  try {
    const url = new URL(String(text).trim());
    return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * The host the wallet talks to for chain data on a network:
 * { host, here }. `here` is true when it is on this computer.
 * `koios`: the hosted source's addresses by network (lib/providers KOIOS_URLS).
 */
export function dataSource(network, settings = {}, koios = {}) {
  const url = network === 'dev' ? settings.devServer : network === 'local' ? settings.localNode : koios[network];
  const host = hostOf(url);
  return { host, here: /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) };
}

// --- the approval window ------------------------------------------------------------------------

const LONG = 30;

/** Does a row need the whole width (label above, text below)? Amounts and addresses do not; sentences and messages do. */
function stacked(lines) {
  return lines.some((l) => l.pre || l.wrap || (l.tone !== 'amount' && !l.full && String(l.text ?? '').length > LONG));
}

/** "1 of 3" when more than one request waits; null otherwise. The model says how many (`queue: { position, total }`). */
export function queueLabel(queue) {
  const total = Number(queue?.total ?? queue?.waiting ?? 0);
  if (!Number.isInteger(total) || total < 2) return null;
  const position = Number.isInteger(queue.position) && queue.position >= 1 && queue.position <= total ? queue.position : 1;
  return `${position} of ${total}`;
}

/** Sending with real money is off in this version, unless the wallet itself says it is on. */
export const MAINNET_OFF = 'Sending on Mainnet is turned off in this version.';

/**
 * How one request (what `approval` answers, unlocked) is laid out:
 *
 *   site        the asking site, cut in the middle if long (never the raw origin)
 *   queue       "1 of 3" or null
 *   title, lead (lead is null when it would only repeat "Request from …")
 *   danger      [text]   red notices: the reason nothing can be approved, then the model's warnings
 *   money       [{ label, kind: 'pay' | 'get' | 'plain', lines }]   You pay, You get, Network fee
 *   collateral  null | { label, lines, wording }   its own box, apart from "You pay"
 *   details     [{ label, lines, stack }]
 *   said        [text]   amber: a name that is the site's word, not the wallet's
 *   links       [text]   amber: which of the wallet's addresses this shows to belong together
 *   notes       [text]   blue
 *   shareKeys   null | { label, hint, checked }
 *   action, risky, canApprove, readyAfterMs
 */
export function approvalModel(request) {
  const v = request?.view ?? {};
  const origin = siteName(request?.origin);
  const site = request?.site?.shown ?? clipOrigin(request?.origin);
  const mainnetOff = request?.testNetwork === false && (request?.kind === 'signTx' || request?.kind === 'signTxs') && request?.mainnetSending !== true;
  const blocked = v.blocked ?? null;

  const money = [];
  const details = [];
  const said = [];
  let collateral = null;
  for (const r of v.rows ?? []) {
    const lines = (r.lines ?? []).filter((l) => !l.said);
    if ((r.lines ?? []).some((l) => l.said)) {
      const name = String(r.label ?? '').replace(/^To /, '');
      said.push(`The name ${name} comes from ${site}. Your wallet shows the address it pays; it cannot check the name.`);
    }
    if (r.collateral) {
      const wording = v.collateralAtRisk?.wording ?? null;
      collateral = { label: r.label, lines: lines.filter((l) => l.tone === 'amount'), wording: wording ?? lines.filter((l) => l.tone !== 'amount').map((l) => l.text).join(' ') };
    } else if (r.lead) {
      money.push({ label: r.label, kind: /^You get/.test(r.label) ? 'get' : 'pay', lines });
    } else if (r.label === 'Network fee') {
      money.push({ label: r.label, kind: 'plain', lines });
    } else {
      details.push({ label: r.label, lines, stack: stacked(lines) });
    }
  }
  const links = (v.links ?? []).map((l) => l?.text).filter((text) => typeof text === 'string' && text !== '');
  // Only the first "You pay" is the dark row; a model with no lead row has no dark row at all.
  const lead = v.lead && v.lead !== `${origin} asks you to sign this transaction.` ? v.lead : null;
  return {
    site,
    queue: queueLabel(request?.queue),
    title: v.title ?? '',
    lead,
    danger: [...(mainnetOff ? [MAINNET_OFF] : []), ...(blocked ? [blocked] : []), ...(v.warnings ?? [])],
    money,
    collateral,
    details,
    said,
    // What the payment shows the world about the wallet (addresses now tied together): said in amber, apart from the small print.
    links,
    // "First time here" is a mark beside the name: the sentence that says the same is not said twice.
    notes: (v.notes ?? []).filter((text) => !links.includes(text) && !(v.site?.firstTime && /^This is the first time this site asks/.test(text))),
    shareKeys: v.shareKeys ? { label: v.shareKeys.label, hint: v.shareKeys.hint, checked: v.shareKeys.checked === true, advanced: v.shareKeys.advanced === true } : null,
    // Connect only: one receiving account's public key, so payments by name each get a new address ("Private payments").
    inbox: v.inbox ? { label: v.inbox.label, hint: v.inbox.hint, checked: v.inbox.checked === true, advanced: v.inbox.advanced === true } : null,
    // Connect only: what is known of the site's name, what it may be allowed, and an account of its own.
    siteMarks: siteMarks(v.site),
    access: accessOf(v.access),
    freshAccount: v.freshAccount ? { label: v.freshAccount.label, hint: v.freshAccount.hint, checked: v.freshAccount.checked === true } : null,
    // signTxs only: each transaction, laid out like a request of its own.
    items: Array.isArray(v.items) ? v.items.map((view, i) => ({ n: i + 1, ...approvalModel({ ...request, kind: 'signTx', queue: null, view: { ...view, readyAfterMs: 0 } }) })) : [],
    action: v.action ?? 'Approve',
    risky: v.risky === true,
    canApprove: !blocked && !mainnetOff,
    readyAfterMs: Number.isFinite(v.readyAfterMs) ? v.readyAfterMs : Number.isFinite(request?.readyAfterMs) ? request.readyAfterMs : 600,
  };
}

/** The marks a connect window puts beside a site's name: [{ tone: 'plain' | 'warn', text }]. `site` is `view.site`. */
export function siteMarks(site) {
  if (!site) return [];
  const marks = [];
  if (site.suspicious || site.lookalike) marks.push({ tone: 'warn', text: site.lookalike?.of ? `Looks like ${site.lookalike.of}` : 'Check this name' });
  if (site.idn?.ascii) marks.push({ tone: 'warn', text: `Really ${site.idn.ascii}` });
  if (site.firstTime) marks.push({ tone: 'plain', text: 'First time here' });
  if (site.local) marks.push({ tone: 'plain', text: 'This computer' });
  return marks;
}

/** The choice of what a site may do: { choices: [{ id, label, hint }], chosen } or null. */
export function accessOf(access) {
  const choices = (access?.choices ?? []).filter((c) => c && typeof c.id === 'string').map((c) => ({ id: c.id, label: String(c.label ?? c.id), hint: String(c.hint ?? '') }));
  if (choices.length === 0) return null;
  const chosen = choices.some((c) => c.id === access.default) ? access.default : choices[choices.length - 1].id;
  return { choices, chosen };
}

/** Sharing every account's keys is offered only with the fullest access and never beside an account made for the site. */
export const mayShareKeys = ({ level, fresh }) => level === 'sign' && fresh !== true;
/** A receiving account for the site goes with any account, a new one too — but only where the site may ask for signatures. */
export const mayHaveInbox = ({ level }) => level === 'sign';

/**
 * When the yes button may be pressed: the window has focus, and has had it
 * (with the request drawn) for `readyAfterMs`. `since` is when the later of
 * "drawn" and "focus came back" happened; null while there is no focus.
 */
export function approveReady({ focused, since, now, readyAfterMs }) {
  return focused === true && since !== null && since !== undefined && now - since >= readyAfterMs;
}

/** Errors after which the request is still there: draw it again, never "This request is over". */
export const STILL_WAITING = new Set(['LOCKED', 'BAD_PASSWORD', 'TOO_SOON', 'TOO_MANY_TRIES']);

// --- the popup ----------------------------------------------------------------------------------

export const AUTO_LOCK_LABEL = { 5: 'After 5 minutes', 15: 'After 15 minutes', 60: 'After an hour', 480: 'After 8 hours', 0: 'Only when the browser closes' };
export const REQUEST_KIND = { connect: 'Connect', accountKeys: 'See all accounts', signData: 'Sign a message', signTx: 'Sign a transaction', signTxs: 'Sign several transactions', unlock: 'Unlock', send: 'Payment from the wallet', stake: 'Staking', sweep: 'Tidy up' };
export const SITE_IDLE_LABEL = { 0: 'Never', 1: 'After a day unused', 7: 'After a week unused', 30: 'After 30 days unused', 90: 'After 90 days unused' };
export const KEEP_KEY_LABEL = { session: 'Stay unlocked while the browser sleeps the wallet', memory: 'Forget the key when it does' };
/** What Settings says where the browser does not (or may not) tell the wallet that the computer's screen locked. */
export const SCREEN_LOCK_WORDS = {
  no: 'This browser does not tell the wallet when the computer’s screen locks. The timer above still locks it, and so does “Lock now”.',
  unsure: 'This browser may not tell the wallet when the screen locks. The timer above locks it either way.',
};
/** Where a person sets the keyboard shortcut, in the browser the wallet runs in. */
export function shortcutPlace(userAgent) {
  const ua = String(userAgent ?? '');
  if (/Firefox\//.test(ua)) return 'about:addons (the gear, “Manage Extension Shortcuts”)';
  if (/Edg\//.test(ua)) return 'edge://extensions/shortcuts';
  if (/Chrome\//.test(ua)) return 'chrome://extensions/shortcuts';
  return 'the browser’s settings for extensions';
}

/** What the first screen is: 'locked' | 'password' (none yet: it comes before any wallet) | 'add' (a password, no wallet) | 'home'. */
export function firstScreen(state) {
  if (state.status === 'locked') return 'locked';
  if ((state.wallets ?? []).length === 0) return state.passwordRequired ? 'password' : 'add';
  return 'home';
}

/**
 * Balance rows, ADA and tokens alike: [{ name, amount, sub }]. `balance` is
 * what the wallet answers ({ lovelace, tokens: [{ unit, quantity, name, decimals }] }).
 */
export function balanceRows(balance, format = formatQuantity) {
  if (!balance) return [];
  const rows = [{ name: 'ADA', amount: ada(BigInt(balance.lovelace ?? 0)), sub: null }];
  for (const t of balance.tokens ?? []) {
    const decimals = Number.isInteger(t.decimals) && t.decimals >= 0 && t.decimals <= 19 ? t.decimals : 0;
    const unit = String(t.unit ?? '');
    rows.push({ name: String(t.name ?? '') || `token ${unit.slice(0, 8)}…`, amount: format(BigInt(t.quantity ?? 0), decimals), sub: unit ? `policy ${unit.slice(0, 8)}…${unit.slice(50, 56)}` : null });
  }
  return rows;
}

// --- places -------------------------------------------------------------------------------------

/** The five places in the tab row. */
export const TABS = [['home', 'Home'], ['receive', 'Receive'], ['send', 'Send'], ['activity', 'Activity'], ['settings', 'Settings']];

/**
 * Everything else, behind "More": [{ id, name, say, advanced }]. The advanced ones are listed only
 * with "Show details" on; nothing is lost with it off, and nothing advanced is in a beginner's way.
 */
export const MORE = [
  { id: 'tokens', name: 'Tokens', say: 'What this account holds', advanced: false },
  { id: 'book', name: 'Address book', say: 'People and places you pay', advanced: false },
  { id: 'sites', name: 'Websites', say: 'Which sites are connected, and what each may do', advanced: false },
  { id: 'chain', name: 'Chain data', say: 'Which server your wallet reads the chain from', advanced: false },
  { id: 'backup', name: 'Backup', say: 'Everything in one encrypted file', advanced: false },
  { id: 'staking', name: 'Staking and vote', say: 'Earn rewards, and say how your vote is cast', advanced: true },
  { id: 'coins', name: 'Coins', say: 'Label, freeze, and choose which coins pay', advanced: true },
  { id: 'addresses', name: 'Addresses', say: 'Every address of this account, with your labels', advanced: true },
  { id: 'tidy', name: 'Tidy up', say: 'Put small coins together into one', advanced: true },
  { id: 'offline', name: 'Sign for another computer', say: 'Sign a payment made where there are no keys', advanced: true },
  { id: 'watch', name: 'Watch a wallet', say: 'See a wallet without its keys', advanced: true },
];

export const moreList = (details) => MORE.filter((p) => details || !p.advanced);
/** The place to show: an advanced one asked for with details off falls back to the More list. */
export function placeOf(id, details) {
  if (TABS.some(([t]) => t === id) || id === 'more') return id;
  const place = MORE.find((p) => p.id === id);
  if (!place) return 'home';
  return place.advanced && !details ? 'more' : id;
}
export const tabOf = (place) => (TABS.some(([t]) => t === place) ? place : 'more');

// --- amounts ------------------------------------------------------------------------------------

/**
 * What a person typed as an amount ("12.5", "1,000", ".25") in whole base units, as a string; null
 * when it is not an amount above zero or has more decimals than the asset has.
 */
export function toUnits(typed, decimals = 0) {
  const t = String(typed ?? '').trim().replace(/[\s,_]/g, '');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const [whole, frac = ''] = t.split('.');
  if (frac.length > decimals) {
    if (/[1-9]/.test(frac.slice(decimals))) return null;
  }
  const units = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((frac.slice(0, decimals) || '').padEnd(decimals, '0') || '0');
  return units > 0n ? String(units) : null;
}

/**
 * The rows of a Send form as `quoteSend` wants them, or the first thing wrong:
 * { recipients } | { error }. `rows`: [{ address, amounts: [{ unit, typed }] }]; `assets`: what `assets` answered.
 * With `sendAll` the one row needs only its address.
 */
export function sendRequest(rows, assets, { sendAll = false } = {}) {
  const info = new Map((assets ?? []).map((a) => [a.unit, a]));
  const recipients = [];
  const list = sendAll ? rows.slice(0, 1) : rows;
  for (const [i, row] of list.entries()) {
    const which = list.length > 1 ? `Recipient ${i + 1}: ` : '';
    const address = String(row.address ?? '').trim();
    if (!address) return { error: `${which}paste an address.` };
    if (sendAll) { recipients.push({ address }); continue; }
    const out = { address, assets: [] };
    const seen = new Set();
    for (const a of row.amounts ?? []) {
      if (String(a.typed ?? '').trim() === '') continue;
      const asset = info.get(a.unit);
      const name = asset?.name ?? 'that token';
      if (seen.has(a.unit)) return { error: `${which}${name} is there twice.` };
      seen.add(a.unit);
      const units = toUnits(a.typed, asset?.decimals ?? 0);
      if (units === null) return { error: `${which}${String(a.typed).trim()} is not an amount of ${name}.` };
      if (a.unit === 'lovelace') out.lovelace = units;
      else out.assets.push({ unit: a.unit, quantity: units });
    }
    if (out.lovelace === undefined && out.assets.length === 0) return { error: `${which}type an amount.` };
    if (out.assets.length === 0) delete out.assets;
    recipients.push(out);
  }
  if (recipients.length === 0) return { error: 'Add someone to pay.' };
  return { recipients };
}

// --- history ------------------------------------------------------------------------------------

const HISTORY_KIND = { received: 'Received', sent: 'Sent', self: 'Moved within the wallet', staking: 'Staking', other: 'Other' };

/**
 * One history row in words: { title, amount, tone: 'in' | 'out' | 'none', tokens: [{ unit, quantity }], withWhom, fee }.
 * `names`: unit -> { name, decimals } for the tokens the account holds (others show by their policy).
 */
export function historyWords(row, names = {}, format = formatQuantity) {
  const lovelace = BigInt(row.lovelace ?? 0);
  const tokens = (row.tokens ?? []).map((t) => {
    const q = BigInt(t.quantity);
    const n = names[t.unit];
    const text = `${q > 0n ? '+' : '−'}${format(q < 0n ? -q : q, n?.decimals ?? 0)} ${n?.name ?? `token ${String(t.unit).slice(0, 8)}…`}`;
    return { unit: t.unit, text };
  });
  const who = (row.counterparties ?? []).map((address, i) => row.labels?.[i] || address);
  return {
    title: HISTORY_KIND[row.kind] ?? 'Other',
    amount: lovelace === 0n ? null : `${lovelace > 0n ? '+' : '−'}${ada(lovelace < 0n ? -lovelace : lovelace)}`,
    tone: lovelace > 0n ? 'in' : lovelace < 0n ? 'out' : 'none',
    tokens,
    withWhom: who.length === 0 ? null : who.length === 1 ? who[0] : `${who[0]} and ${who.length - 1} more`,
    labelled: Boolean(row.labels?.[0]),
    fee: row.feePaid && BigInt(row.fee ?? 0) > 0n ? ada(BigInt(row.fee)) : null,
  };
}

// --- carrying a transaction between two computers -----------------------------------------------

/**
 * What was pasted or read from a file, as `importTransaction` / `importSignature` take it:
 * { frames } when it holds cardafin frames (one per line or run together with spaces), else { text }.
 */
export function carried(input) {
  const t = String(input ?? '').trim();
  const frames = t.split(/\s+/).filter((part) => part.startsWith('cardafin:'));
  return frames.length ? { frames } : { text: t };
}

/** "2 of 5 parts read" while frames are still missing. */
export const partsWords = (out) => (out?.done === false ? `${(out.have ?? []).length} of ${out.parts} parts read` : '');

// --- passwords, as the wallet scores them -------------------------------------------------------

/** How the wallet's `passwordStrength` answer is drawn: { bars: 0…4, tone: 'bad' | 'mid' | 'good' }. */
export function strengthMeter(score) {
  const n = Number.isInteger(score) ? Math.max(0, Math.min(4, score)) : 0;
  return { bars: n, tone: n <= 1 ? 'bad' : n === 2 ? 'mid' : 'good' };
}

// --- sites --------------------------------------------------------------------------------------

/** "Runs out 12 Jan if not used" / "Does not run out". */
export function expiryWords(expiresAt, now, date = (ms) => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })) {
  if (!Number.isFinite(expiresAt) || expiresAt === null) return 'Does not run out';
  if (expiresAt <= now) return 'Has run out';
  return `Runs out ${date(expiresAt)} if not used`;
}

/** A daily limit typed in ADA: { ok: true, value: number | null } (empty: no limit) or { ok: false }. */
export function limitTyped(typed) {
  const t = String(typed ?? '').trim().replace(/,/g, '');
  if (t === '') return { ok: true, value: null };
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 45_000_000_000 && /^\d+(\.\d{1,6})?$/.test(t) ? { ok: true, value: n } : { ok: false };
}

/** Pool figures for a row: "1% + ₳340 an epoch · 58% full". */
export function poolWords(pool) {
  const pct = (x) => `${Math.round(Number(x) * 1000) / 10}%`;
  const parts = [];
  if (Number.isFinite(Number(pool.margin))) parts.push(`${pct(pool.margin)} of rewards${pool.fixedCost ? ` + ${ada(BigInt(pool.fixedCost))} an epoch` : ''}`);
  if (Number.isFinite(Number(pool.saturation))) parts.push(`${pct(pool.saturation)} full`);
  if (pool.retiringEpoch !== null && pool.retiringEpoch !== undefined) parts.push(`closing in epoch ${pool.retiringEpoch}`);
  return parts.join(' · ');
}
