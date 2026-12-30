// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What an approval window says. Every request a site makes is turned, here,
// into plain words before a person is asked. A transaction leads with what it
// means for this wallet — what leaves you in all, what comes to you, the fee —
// and only then says where things go (a contract, someone else, back to you),
// tokens made or destroyed, staking, and which account signs. Pure functions
// of the request, so each kind of transaction has a test (test/explain.test.mjs).
//
// The rules that matter:
//   * what leaves you and what comes to you is counted from the coins of
//     yours the transaction spends and the outputs that come back to you —
//     never from its outputs alone, which in a contract or a shared
//     transaction hold other people's money too;
//   * a transaction this wallet cannot read, or reads only in part, is shown
//     as exactly that (UNREAD), with the raw facts and a warning — never as
//     "nothing", and never under a friendly title that is a guess.
//
//   explain(request) -> {
//     title, lead,
//     rows: [{ label, lead?, lines: [{ text, mono?, full?, detail?, tone? }] }],   lead: what it means for you, drawn larger
//     warnings: [text], notes: [text],
//     action,            the word on the yes button
//     risky,             true: the yes button is drawn as a warning
//     blocked            a reason the yes button is not offered at all
//     readyAfterMs       how long the yes button stays inert after the window first paints (APPROVE_READY_MS)
//     collateralAtRisk   signTx only: null when it puts up no collateral, else
//                        { known, lovelace, text, tokens: [{ unit, quantity, text }], wording }: what this wallet loses if the contract fails
//     suspiciousTokens   signTx only: units of tokens whose name passes itself off as ADA (shown by policy instead)
//   }
//
// Nothing a page, a token's maker or a network index wrote is shown as it
// came. Token names lose every invisible and direction-changing character,
// are cut to TOKEN_NAME_MAX, and a token that calls itself ADA (or ₳, tADA,
// lovelace) is shown by its policy, marked `suspicious`. A message to sign
// keeps its text, but every hidden character in it is written out (⟨U+202E⟩)
// and the window warns.

import { assetChoices, displayName, formatQuantity } from './assets.js';
import { parseCardafinMessage } from './cardafin-message.js';

/** The title of anything this wallet cannot read, or cannot read all of. */
export const UNREAD = 'A website asks you to sign something cardafin cannot read fully';

/** How long the yes button of an approval window stays inert after it first paints, so a second click meant for the window before does not land on it. */
export const APPROVE_READY_MS = 600;
/** The longest token name shown, in characters. */
export const TOKEN_NAME_MAX = 32;
/** The most of a message to sign that is shown, in characters; of data or a transaction that cannot be read, in hex digits. */
export const MESSAGE_SHOWN_MAX = 4000;
export const HEX_SHOWN_MAX = 2048;

export const siteName = (origin) => String(origin ?? '').replace(/^https?:\/\//, '');

/**
 * An origin for a narrow place (the popup's lists), cut in the middle: the
 * end of the host, where the name that was registered is, always stays in
 * sight. "cardafin.io.some-long-name.attacker.example" cut at the end reads
 * "cardafin.io.…"; cut here it reads "cardafi…-long-name.attacker.example".
 */
export function clipOrigin(origin, max = 40) {
  const s = siteName(origin);
  if (s.length <= max) return s;
  const head = Math.max(4, Math.floor(max / 5));
  return `${s.slice(0, head)}…${s.slice(-(max - head - 1))}`;
}

// --- text that came from somewhere else -------------------------------------------------------

// Controls, formats (the direction overrides and isolates, zero-width characters, the soft hyphen, tags), private-use and
// unassigned code points, lone surrogates, and the line and paragraph separators.
const UNSEEN = /[\p{C}\p{Zl}\p{Zp}]/gu;
const UNSEEN_IN_TEXT = /[\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu;

/** A name for one line: nothing invisible, nothing that turns the line round, no pile of accents, and not long. */
export function cleanText(text, max = TOKEN_NAME_MAX) {
  const s = String(text ?? '').normalize('NFC').replace(UNSEEN, '').replace(/(\p{M}{2})\p{M}+/gu, '$1').replace(/\s+/gu, ' ').trim();
  const chars = [...s];
  return chars.length <= max ? s : `${chars.slice(0, max - 1).join('')}…`;
}

/**
 * A message as it is safe to show: every hidden character written out as
 * ⟨U+XXXX⟩ (so a direction override cannot reorder what is read, and nothing
 * signed is left out of sight), and no more than `max` characters of it.
 * -> { text, hidden: how many were written out, cut: how many characters are not shown }
 */
export function visibleText(text, max = MESSAGE_SHOWN_MAX) {
  let hidden = 0;
  const chars = [...String(text ?? '')];
  const cut = Math.max(0, chars.length - max);
  const shown = (cut ? chars.slice(0, max).join('') : String(text ?? '')).replace(UNSEEN_IN_TEXT, (c) => {
    hidden += 1;
    return `⟨U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')}⟩`;
  });
  // Hidden characters past the cut count too: the warning is about the message, not about what fits.
  if (cut) hidden += (chars.slice(max).join('').match(UNSEEN_IN_TEXT) ?? []).length;
  return { text: cut ? `${shown}…` : shown, hidden, cut };
}

/** Hex for showing: at most `max` digits, and how long it is in all. */
function clipHex(hex, max = HEX_SHOWN_MAX) {
  const s = String(hex ?? '');
  return s.length <= max ? s : `${s.slice(0, max)}… (${s.length / 2} bytes in all; the rest is not shown)`;
}

// Letters of other alphabets that are drawn like the Latin ones in "ADA", "tADA", "lovelace" and "Cardano".
const LOOKALIKE = { а: 'a', α: 'a', ɑ: 'a', ԁ: 'd', ɗ: 'd', е: 'e', ε: 'e', о: 'o', ο: 'o', с: 'c', ϲ: 'c', ѵ: 'v', ν: 'v', ӏ: 'l', і: 'l', ı: 'l', т: 't', τ: 't', г: 'r', п: 'n' };
const MONEY_NAMES = new Set(['ada', 'tada', 'testada', 'lovelace', 'tlovelace', 'cardano']);

/** Does this name pass itself off as the network's own money? ("ADA", "₳", "tADA", "lovelace", however it is spelt.) */
export function looksLikeAda(name) {
  const folded = [...String(name ?? '').normalize('NFKC').toLowerCase()].map((c) => LOOKALIKE[c] ?? c).join('');
  if (folded.includes('₳')) return true;
  return MONEY_NAMES.has(folded.replace(/[^a-z0-9]/g, ''));
}

/** addr_test1qzz2qa4ujvwt2kxe…uqr4lhmy */
export function short(text, head = 26, tail = 8) {
  const s = String(text ?? '');
  return s.length <= head + tail + 1 ? s : `${s.slice(0, head)}…${s.slice(-tail)}`;
}

/** ₳25.00, ₳0.17, ₳1,234.567891: always two decimals, up to six. */
export function ada(lovelace) {
  const text = formatQuantity(lovelace, 6);
  const [whole, frac = ''] = text.split('.');
  return `₳${whole}.${frac.padEnd(2, '0')}`;
}

const policyShort = (unit) => `${unit.slice(0, 8)}…${unit.slice(50, 56)}`;

/**
 * What a token is called in the window: { text, suspicious, claims }. The
 * name its maker (or an index) gave it is cleaned (`cleanText`); one that
 * passes itself off as ADA is not shown as a name at all: the token is named
 * by its policy, and `claims` keeps what it called itself for the small print.
 */
export function tokenLabel(unit, names) {
  const label = plainLabel(unit, names);
  // Told apart from another token that would read the same in this window (namesApart): with the start of its
  // policy. Whatever else is known of it stays: a token that calls itself ADA is still marked suspicious.
  const apart = names?.[unit]?.[APART];
  return apart ? { ...label, text: apart } : label;
}

function plainLabel(unit, names) {
  const known = names?.[unit]?.name;
  const onChain = displayName(String(unit).slice(56));
  const named = known ? cleanText(String(known)) : '';
  const given = named || cleanText(onChain);
  if (looksLikeAda(given) || looksLikeAda(cleanText(onChain))) return { text: `token ${policyShort(unit)}`, suspicious: true, claims: looksLikeAda(given) ? given : cleanText(onChain) };
  if (!given) return { text: `token ${policyShort(unit)}`, suspicious: false };
  return { text: !named && /^[0-9a-f]{12,}$/.test(given) ? `${given.slice(0, 8)}…` : given, suspicious: false };
}

const tokenName = (unit, names) => tokenLabel(unit, names).text;

// Set only here, on a copy of `names`: a Symbol cannot arrive in a message from a page, an index or the background.
const APART = Symbol('told apart');

/**
 * `names` for a window that shows the tokens `units` together: where two or more of them would read the same
 * ("2 ATLAS" and "1 ATLAS", of different policies), each is marked to be written with the start of its policy,
 * "ATLAS (cdcdcd…)" — the rule Send's list already follows (`assetChoices`). The rest is `names` as it came.
 */
export function namesApart(units, names = {}) {
  const tokens = [...new Set(units)].filter((unit) => unit !== 'lovelace');
  const plain = tokens.map((unit) => ({ unit, name: plainLabel(unit, names).text }));
  const out = { ...names };
  assetChoices(plain).forEach((choice, i) => {
    if (choice.label !== plain[i].name) out[choice.unit] = { ...(names?.[choice.unit] ?? {}), [APART]: choice.label };
  });
  return out;
}

/** Every unit a readable transaction shows anywhere in its window. */
function txUnits(f) {
  return [...(f.outputs ?? []).flatMap((o) => Object.keys(o.assets ?? {})), ...(f.mint ?? []).map((m) => m.unit), ...Object.keys(f.inputs?.yoursAssets ?? {}), ...Object.keys(f.collateralRisk?.assets ?? {})];
}

function tokenLine(unit, quantity, names, { sign = false } = {}) {
  const d = names?.[unit]?.decimals;
  const decimals = Number.isInteger(d) && d >= 0 && d <= 19 ? d : 0;
  const q = BigInt(quantity);
  const text = formatQuantity(q < 0n ? -q : q, decimals);
  const label = tokenLabel(unit, names);
  return {
    text: `${sign ? (q < 0n ? '-' : '+') : ''}${text} ${label.text}`,
    detail: label.suspicious ? `Not ADA. This token calls itself “${label.claims}”. Policy ${policyShort(unit)}` : `policy ${policyShort(unit)}`,
    ...(label.suspicious ? { suspicious: true } : {}),
  };
}

/** One line per coin in a value: ADA first, then tokens. */
function valueLines(assets, names) {
  const lines = [];
  const lovelace = BigInt(assets?.lovelace ?? 0);
  if (lovelace > 0n) lines.push({ text: ada(lovelace), tone: 'amount' });
  for (const [unit, q] of Object.entries(assets ?? {})) {
    if (unit !== 'lovelace' && BigInt(q) !== 0n) lines.push({ ...tokenLine(unit, q, names), tone: 'amount' });
  }
  if (lines.length === 0) lines.push({ text: ada(0n), tone: 'amount' });
  return lines;
}

function sum(list) {
  const total = {};
  for (const assets of list) for (const [unit, q] of Object.entries(assets ?? {})) total[unit] = (total[unit] ?? 0n) + BigInt(q);
  return total;
}

function valueWords(assets, names) {
  const parts = valueLines(assets, names).map((l) => l.text);
  if (parts.length <= 2) return parts.join(' and ');
  return `${parts[0]}, ${parts[1]} and ${parts.length - 2} more`;
}

const accountLabel = (walletName, index) => (index === null || index === undefined ? walletName : `${walletName} /${index}`);

// --- connect, unlock, account keys ---------------------------------------------------------------

/** The choices the connect window offers for what the site may do; the fullest is the default (it still asks for every signature). */
const ACCESS = [
  { id: 'addresses', label: 'Addresses only', hint: 'It sees this account\'s addresses. Not what is in them, and it cannot ask you to sign.' },
  { id: 'balance', label: 'Addresses and balance', hint: 'It also sees what is in this account. It cannot ask you to sign.' },
  { id: 'sign', label: 'It may also ask you to sign', hint: 'Every signature opens a window and waits for your yes. Nothing is ever signed by itself.' },
];

function explainConnect(r) {
  const site = siteName(r.origin);
  const rows = [
    { label: 'It will see', lines: [{ text: accountLabel(r.wallet.name, r.account.index), strong: true }, { text: short(r.account.stakeAddress), mono: true, full: r.account.stakeAddress }] },
    { label: 'Network', lines: [{ text: r.networkName }] },
  ];
  const about = r.site ?? null;
  const warnings = [...(about?.warnings ?? [])];
  const notes = [
    'It sees this one account, not your others. It cannot move anything: every signature asks you first.',
    ...(about?.notes ?? []),
    ...(r.watch ? ['This wallet is watch-only: the site can look, and nothing can be signed here.'] : []),
  ];
  return {
    title: `Connect to ${site}?`,
    lead: `${site} asks to connect to your wallet.`,
    rows,
    warnings,
    notes,
    action: about?.suspicious ? 'Connect anyway' : 'Connect',
    risky: Boolean(about?.suspicious),
    // What is known about the name (lib/origins.js): { firstTime, idn, lookalike, suspicious }.
    site: about ? { host: about.host, firstTime: about.firstTime, idn: about.idn, lookalike: about.lookalike, suspicious: about.suspicious, local: about.local } : null,
    // What the site may do: one of these goes back with the answer as `level`. Default: the last.
    access: { choices: ACCESS, default: 'sign' },
    // "Connect with a new account": the site gets an account made for it alone, so it cannot tie you to what you do elsewhere. Goes back as `freshAccount: true`.
    freshAccount: r.canFresh ? { label: 'Use a new account for this site', hint: `A new, empty account of ${r.wallet.name}. This site cannot tell it is yours from anything you did before.`, checked: false } : null,
    // "Private payments": ONE public key, of a receiving account kept for this site alone, so each payer can be given a
    // new address. On already for cardafin's own site (`r.ownSite`), where being paid by @name is what it is for;
    // off, and among the further choices, for any other. Goes back as `inbox: true`.
    inbox: r.canInbox ? { label: 'Private payments to your @name', hint: `Lets ${r.ownSite ? 'cardafin' : site} give each payer a new address, so they cannot see your balance. It cannot spend.`, checked: r.ownSite === true, advanced: r.ownSite !== true } : null,
    // Every account's public keys: far more than most sites need. Always off, and among the further choices.
    shareKeys: r.wantsKeys ? { label: `Also let it see every account of ${r.wallet.name}`, hint: 'Public keys only: it can list all the addresses and what is in them. It cannot spend.', checked: false, advanced: true } : null,
  };
}

function explainUnlock(r) {
  return { title: 'Unlock your wallet', lead: `${siteName(r.origin)} asks to use your wallet. It is locked.`, rows: [], warnings: [], notes: ['Nothing is signed by unlocking, and the site learns nothing until you say so.'], action: 'Unlock', risky: false };
}

function explainAccountKeys(r) {
  const site = siteName(r.origin);
  return {
    title: `Let ${site} see all of ${r.wallet.name}?`,
    lead: `${site} asks for the public keys of this wallet's accounts.`,
    rows: [{ label: 'Accounts', lines: r.accounts.map((a) => ({ text: a.next ? `/${a.index}  the next account, not used yet` : `/${a.index}  ${short(a.stakeAddress, 17, 6)}${a.usedBefore ? '  used before' : ''}`, mono: true })) }],
    warnings: [],
    notes: ['With these it can list every address of these accounts and what is in them. It cannot spend.'],
    action: 'Share the keys',
    risky: false,
  };
}

// --- signData ------------------------------------------------------------------------------------

/** What each cardafin message is for, when the site that asks is the site it names. */
const MESSAGES = {
  login: (site) => ({ title: `Sign in to ${site}`, lead: 'Signing proves this wallet is yours. Nothing moves.', action: 'Sign in' }),
  link: (site) => ({ title: `Link this wallet to ${site}`, lead: `Signing proves this wallet is yours, so ${site} can add it to your profile. Nothing moves.`, action: 'Sign' }),
  'proof-of-holding': (site) => ({ title: 'Prove this wallet is yours', lead: `${site} asks for proof that you hold this wallet, before it goes on with what you asked there. Nothing moves.`, action: 'Sign' }),
};
const MEANT = { login: 'sign in to', link: 'link this wallet at', 'proof-of-holding': 'prove this wallet is yours to' };

function explainSignData(r, now) {
  const site = siteName(r.origin);
  const as = { label: 'As', lines: [{ text: accountLabel(r.wallet.name, r.account.index), strong: true }, { text: short(r.address), mono: true, full: r.address }] };
  if (r.payload.kind !== 'text') {
    return {
      title: UNREAD,
      lead: `${site} asks you to sign data that is not text.`,
      rows: [as, { label: 'Data', lines: [{ text: clipHex(r.payload.text), mono: true, wrap: true }] }],
      warnings: [`This wallet cannot tell you what this means. Sign only if you trust ${site}.`],
      notes: [],
      action: 'Sign anyway',
      risky: true,
    };
  }
  // What is shown is the message with nothing in it out of sight (`visibleText`). A message with hidden characters, or
  // too long to show whole, is never given a friendly title, whatever it parses as.
  const seen = visibleText(r.payload.text);
  const message = { label: 'Message', lines: [{ text: seen.text, pre: true }] };
  if (seen.hidden > 0 || seen.cut > 0) {
    const warnings = [];
    if (seen.hidden > 0) warnings.push(`This message has ${seen.hidden === 1 ? 'a hidden character' : `${seen.hidden} hidden characters`} in it, written out here as ⟨U+…⟩. They can make text read differently from what it says. Sign only if you trust ${site}.`);
    if (seen.cut > 0) warnings.push(`This message is too long to show whole: ${seen.cut} more ${seen.cut === 1 ? 'character is' : 'characters are'} not shown. Sign only if you trust ${site}.`);
    return { title: 'Sign a message', lead: `${site} asks you to sign this message. Read it first: a signature says it came from you.`, rows: [as, message], warnings, notes: ['Signing a message moves no money.'], action: 'Sign anyway', risky: true };
  }
  const known = parseCardafinMessage(r.payload.text, now);
  if (known && known.domain === new URL(r.origin).host) {
    return { ...MESSAGES[known.purpose](site), rows: [as, message], warnings: [], notes: [], risky: false };
  }
  if (known) {
    return {
      title: known.purpose === 'login' ? 'This sign-in is for another site' : 'This message is for another site',
      lead: `${site} asks you to sign a message made for ${known.domain}.`,
      rows: [as, message],
      warnings: [`Do not sign this unless you meant to ${MEANT[known.purpose]} ${known.domain}. A site that asks for another site's signature may be trying to get into your account there.`],
      notes: [],
      action: 'Sign anyway',
      risky: true,
    };
  }
  return { title: 'Sign a message', lead: `${site} asks you to sign this message. Read it first: a signature says it came from you.`, rows: [as, message], warnings: [], notes: ['Signing a message moves no money.'], action: 'Sign', risky: false };
}

// --- signTx --------------------------------------------------------------------------------------

function voteWords(drep, whose) {
  if (drep === 'abstain') return `Sets the vote of ${whose} to abstain`;
  if (drep === 'noConfidence') return `Sets the vote of ${whose} to no confidence`;
  return `Gives the vote of ${whose} to a representative (${short(String(drep), 12, 6)})`;
}

const VOTE_WORD = { yes: 'Yes', no: 'No', abstain: 'Abstain' };
const VOTER_WORD = { drep: 'a representative (DRep)', committee: 'a committee member', pool: 'a stake pool' };

function voteLine(v) {
  const who = v.own ? 'your representative key' : `${VOTER_WORD[v.voter.role]} that is not this wallet's (${short(v.voter.hash, 10, 6)})`;
  return `${VOTE_WORD[v.vote]} on the governance action ${short(v.action.txHash, 10, 6)}#${v.action.index}, as ${who}.`;
}

function certLine(c) {
  const whose = c.own ? 'your account' : `another account (${short(c.stakeAddress ?? 'unknown', 14, 6)})`;
  switch (c.type) {
    case 'stakeRegistration':
      return `Registers ${c.own ? 'your account' : whose} for staking${c.deposit ? `, with a deposit of ${ada(c.deposit)} that comes back when it stops` : ''}.`;
    case 'stakeDeregistration':
      return `Stops staking for ${whose}${c.refund ? ` and returns the deposit of ${ada(c.refund)}` : ''}.`;
    case 'stakeDelegation':
      return `Stakes ${whose} with the pool ${short(c.poolId, 12, 6)}.`;
    case 'voteDelegation':
      return `${voteWords(c.drep, whose)}.`;
    // The combined certificates of the Conway era: two or three of the above in one.
    case 'stakeVoteDelegation':
      return `Stakes ${whose} with the pool ${short(c.poolId, 12, 6)}. ${voteWords(c.drep, whose)}.`;
    case 'stakeRegistrationDelegation':
      return `Registers ${whose} for staking, with a deposit of ${ada(c.deposit)} that comes back when it stops, and stakes it with the pool ${short(c.poolId, 12, 6)}.`;
    case 'voteRegistrationDelegation':
      return `Registers ${whose} for staking, with a deposit of ${ada(c.deposit)} that comes back when it stops. ${voteWords(c.drep, whose)}.`;
    case 'stakeVoteRegistrationDelegation':
      return `Registers ${whose} for staking, with a deposit of ${ada(c.deposit)} that comes back when it stops, and stakes it with the pool ${short(c.poolId, 12, 6)}. ${voteWords(c.drep, whose)}.`;
    case 'drepRegistration':
      return `Registers ${c.own ? 'your account' : `another key (${short(c.drepHash, 10, 6)})`} as a representative (DRep), with a deposit of ${ada(c.deposit)} that comes back when it stops.${c.anchorUrl ? ` It points to ${cleanText(c.anchorUrl, 128)}.` : ''}`;
    case 'drepRetirement':
      return `Stops ${c.own ? 'your account' : `another key (${short(c.drepHash, 10, 6)})`} being a representative (DRep) and returns the deposit of ${ada(c.refund)}.`;
    case 'drepUpdate':
      return `Changes what ${c.own ? 'your account' : `another key (${short(c.drepHash, 10, 6)})`} says about itself as a representative (DRep).${c.anchorUrl ? ` It points to ${cleanText(c.anchorUrl, 128)}.` : ''}`;
    default:
      return `A certificate this wallet does not read (type ${c.code}).`;
  }
}

/** Does it run a contract, or only pay into one? */
const runsContract = (f) => f.scripts || f.collateral > 0 || (f.inputs?.contract ?? 0) > 0;
const touchesContract = (f) => runsContract(f) || f.outputs.some((o) => o.contract || o.datum);
/** Parts this wallet does not read: with any of these, no friendly title. */
const partlyRead = (f) => f.otherFields.length > 0 || (f.governance && !f.gov?.complete) || f.certs.some((c) => c.type === 'other');
/** Is money in it that is not this wallet's (another key's, or a contract's)? */
const shared = (f) => (f.inputs?.others ?? 0) > 0 || (f.inputs?.contract ?? 0) > 0;

/**
 * What it means for this wallet: `leaves` and `comes`, each { unit: bigint > 0 }.
 * Counted from this wallet's own coins going in (and its own rewards, when
 * they are collected) and the outputs coming back to it. Null when the network could not say what every coin it spends is: then
 * nothing is claimed.
 */
export function netEffect(f) {
  if (!f.inputs || f.inputs.unknown > 0 || !f.inputs.yoursAssets) return null;
  const net = {};
  for (const [unit, q] of Object.entries(f.inputs.yoursAssets)) net[unit] = (net[unit] ?? 0n) - BigInt(q);
  // Rewards it collects were yours already (they wait in your stake account): moving them into the wallet is not money coming to you.
  for (const w of f.withdrawals ?? []) if (w.own) net.lovelace = (net.lovelace ?? 0n) - BigInt(w.amount);
  for (const o of f.outputs.filter((x) => x.yours)) for (const [unit, q] of Object.entries(o.assets ?? {})) net[unit] = (net[unit] ?? 0n) + BigInt(q);
  const leaves = {};
  const comes = {};
  for (const [unit, q] of Object.entries(net)) {
    if (q < 0n) leaves[unit] = -q;
    else if (q > 0n) comes[unit] = q;
  }
  return { leaves, comes };
}

const some = (assets) => Object.keys(assets).length > 0;

/**
 * What this wallet loses if the contract fails: null when the transaction
 * puts up no collateral, else
 *   { known, lovelace, text, tokens: [{ unit, quantity, text }], wording }
 * `lovelace` (a string) is this wallet's own collateral coins less what the
 * collateral return gives back to this wallet's own addresses; '0' when the
 * collateral is all somebody else's. `known` is false when the network
 * could not say whose every collateral coin is: `lovelace` is then the most
 * that is known to be at stake (never less than the total the transaction
 * declares), or null when nothing is known at all.
 */
export function collateralAtRisk(f, names = f?.names ?? {}) {
  if (!f?.readable || !(f.collateral > 0)) return null;
  const c = f.collateralRisk;
  const declared = f.totalCollateral === null || f.totalCollateral === undefined ? null : BigInt(f.totalCollateral);
  const assets = Object.fromEntries(Object.entries(c?.assets ?? {}).map(([u, q]) => [u, BigInt(q)]).filter(([, q]) => q > 0n));
  const own = assets.lovelace ?? 0n;
  const tokens = Object.entries(assets).filter(([u]) => u !== 'lovelace').map(([unit, q]) => ({ unit, quantity: String(q), text: tokenLine(unit, q, names).text }));
  const known = Boolean(c) && c.unknown === 0;
  if (!known) {
    const most = declared !== null && declared > own ? declared : own > 0n ? own : declared;
    return {
      known: false,
      lovelace: most === null ? null : String(most),
      text: most === null ? null : ada(most),
      tokens,
      wording: most === null
        ? 'It puts up collateral, and this wallet could not look up whose coins those are. If they are yours and the contract fails, you lose them.'
        : `It puts up collateral, and this wallet could not look up whose coins those are. If they are yours and the contract fails, you lose up to ${ada(most)}.`,
    };
  }
  if (own === 0n && tokens.length === 0) {
    return { known: true, lovelace: '0', text: ada(0n), tokens, wording: c.yours > 0 ? 'Your coin is put up as collateral, and all of it comes back to you even if the contract fails.' : 'The collateral is somebody else\'s. None of yours is at risk.' };
  }
  const what = [...(own > 0n ? [ada(own)] : []), ...tokens.map((t) => t.text)];
  const listed = what.length <= 2 ? what.join(' and ') : `${what[0]}, ${what[1]} and ${what.length - 2} more`;
  return { known: true, lovelace: String(own), text: ada(own), tokens, wording: `If the contract fails, you lose ${listed}. If it works, you keep it.` };
}

/** Collateral above this is more than a contract ordinarily asks for (what getCollateral hands out by default). */
const COLLATERAL_USUAL = 5_000_000n;

function txTitle(f, names, net) {
  if (partlyRead(f)) return UNREAD;
  const foreign = f.outputs.filter((o) => !o.yours);
  const made = f.mint.filter((m) => BigInt(m.quantity) > 0n);
  const burnt = f.mint.filter((m) => BigInt(m.quantity) < 0n);
  if (runsContract(f)) return 'Use a smart contract';
  if (touchesContract(f)) return 'Pay into a smart contract';
  if (made.length && burnt.length) return 'Make and destroy tokens';
  if (made.length) return `Make ${made.length === 1 ? tokenLine(made[0].unit, made[0].quantity, names).text : `${made.length} kinds of token`}`;
  if (burnt.length) return `Destroy ${burnt.length === 1 ? tokenLine(burnt[0].unit, burnt[0].quantity, names).text : `${burnt.length} kinds of token`}`;
  const certs = f.certs.map((c) => c.type);
  const votes = f.gov?.votes ?? [];
  if (votes.length) return votes.length === 1 ? `Vote ${VOTE_WORD[votes[0].vote].toLowerCase()} on a governance action` : `Cast ${votes.length} governance votes`;
  if (certs.includes('drepRetirement')) return 'Stop being a representative (DRep)';
  if (certs.includes('drepRegistration')) return 'Register as a representative (DRep)';
  if (certs.includes('drepUpdate')) return 'Change your representative (DRep) details';
  if (certs.includes('stakeDeregistration')) return 'Stop staking';
  const staked = f.certs.find((c) => c.poolId);
  if (staked) return `Stake with the pool ${short(staked.poolId, 12, 6)}`;
  if (certs.includes('stakeRegistration') || certs.includes('voteRegistrationDelegation')) return 'Register for staking';
  if (f.withdrawals.length) return `Collect ${ada(f.withdrawals.reduce((n, w) => n + BigInt(w.amount), 0n))} of rewards`;
  if (certs.includes('voteDelegation')) return 'Choose how your vote is cast';
  // Other people's coins are in it: what its outputs add up to is not what you pay, so the title does not say a sum.
  if (shared(f)) return net && !some(net.leaves) ? 'Receive from a shared transaction' : 'Sign a shared transaction';
  if (foreign.length === 0) return 'Move money between your own addresses';
  if (foreign.length === 1) return `Pay ${valueWords(foreign[0].assets, names)}`;
  return `Pay ${foreign.length} addresses ${valueWords(sum(foreign.map((o) => o.assets)), names)}`;
}

function explainSignTx(r) {
  // `imported`: the transaction came in as a file or a picture, to be signed for another computer (lib/airgap.js). Nobody vouches for it.
  const site = r.imported ? 'whoever made this file' : siteName(r.origin);
  const f = r.facts;
  const signer = { label: 'Signs with', lines: [{ text: f.signing.accounts.length ? f.signing.accounts.map((a) => (a === f.signing.paidAccount || (f.signing.paidAccounts ?? []).includes(a) ? `${accountLabel(r.wallet.name, a)} (where you were paid)` : (f.signing.passedAccounts ?? []).includes(a) ? `${accountLabel(r.wallet.name, a)} (used before)` : accountLabel(r.wallet.name, a))).join(', ') : r.wallet.name, strong: true }] };
  // A payment the person put together in the wallet itself (`own`): nobody "asks", and the yes sends it.
  const own = r.own === true;
  if (!f.readable) {
    return {
      title: UNREAD,
      lead: `${own ? 'This is' : `${site} asks you to sign`} a transaction this wallet cannot read, so it cannot say what it does.`,
      rows: [signer, { label: 'The transaction', lines: [{ text: clipHex(f.raw, 2 * HEX_SHOWN_MAX), mono: true, wrap: true }] }],
      warnings: [
        `It could move anything in ${r.wallet.name}. Sign only if you trust ${site} completely.`,
        ...(f.reason ? [`Why it cannot be read: ${f.reason}.`] : []),
      ],
      notes: [],
      action: 'Sign without reading',
      risky: true,
      ...(r.mainnet ? { blocked: 'On mainnet this wallet does not sign what it cannot read.' } : {}),
    };
  }
  // Two tokens of one name are told apart by policy everywhere in this window: title, rows, warnings.
  const names = namesApart(txUnits(f), f.names ?? {});
  const rows = [];
  const warnings = [];
  const notes = [];

  // First: what it means for you.
  const net = netEffect(f);
  const fee = BigInt(f.fee);
  if (net) {
    rows.push({ label: 'You pay', lead: true, lines: some(net.leaves) ? valueLines(net.leaves, names) : [{ text: 'Nothing', tone: 'amount' }] });
    if (some(net.comes)) rows.push({ label: 'You get', lead: true, lines: valueLines(net.comes, names) });
  }
  // The fee is yours to pay when every coin in it is yours; in a shared one the wallet cannot say whose coin pays it.
  const feeIsYours = net && !shared(f) && (net.leaves.lovelace ?? 0n) >= fee;
  rows.push({ label: 'Network fee', lines: [{ text: ada(fee), tone: 'amount', ...(feeIsYours ? { detail: 'part of what you pay' } : {}) }] });
  // Collateral is not in "You pay": it is taken only if the contract fails. What of yours is at stake is said here, by itself.
  const atRisk = collateralAtRisk(f, names);
  if (atRisk && (!atRisk.known || BigInt(atRisk.lovelace) > 0n || atRisk.tokens.length > 0)) {
    const lines = [];
    if (atRisk.lovelace !== null && (BigInt(atRisk.lovelace) > 0n || atRisk.tokens.length === 0)) lines.push({ text: atRisk.known ? atRisk.text : `Up to ${atRisk.text}`, tone: 'amount' });
    for (const t of atRisk.tokens) lines.push({ text: t.text, tone: 'amount' });
    lines.push({ text: atRisk.wording });
    rows.push({ label: 'Collateral at risk', collateral: true, lines });
  }
  if (shared(f)) {
    const lines = [];
    if (f.inputs.others > 0) lines.push({ text: 'Other people\'s money is in this too.' });
    if (f.inputs.contract > 0) lines.push({ text: 'Money held by a contract is in this too.' });
    rows.push({ label: 'Not only yours', lines });
  }

  // Then: where things go.
  // The page may say who an address is (a cardafin person). The wallet cannot check that: it shows the name as the
  // site's word, and the address stays in sight.
  const payee = r.said?.payee ?? null;
  for (const o of f.outputs.filter((x) => !x.yours)) {
    const named = payee && !o.contract && o.address === payee.address;
    // An address from the person's own address book is named by what they called it, and whether they checked it.
    const saved = !named && !o.contract && o.book ? { name: cleanText(o.book.name, 40), verified: o.book.verified === true } : null;
    rows.push({
      label: o.contract ? 'To a contract' : named ? `To ${payee.name}` : saved ? `To ${saved.name}` : 'To someone else',
      lines: [
        ...(named ? [{ text: `${site} says this is ${payee.name}.`, said: true }] : []),
        ...(saved ? [{ text: saved.verified ? 'In your address book. You checked this address.' : 'In your address book. You have not checked this address.', book: true, verified: saved.verified }] : []),
        { text: short(o.address), mono: true, full: o.address },
        ...valueLines(o.assets, names),
      ],
    });
  }
  const mine = new Map();
  for (const o of f.outputs.filter((x) => x.yours)) mine.set(o.account ?? null, [...(mine.get(o.account ?? null) ?? []), o.assets]);
  const inUse = r.account?.index ?? null;
  for (const [account, list] of mine) {
    const label = account === inUse || account === null ? 'Back to you' : `To your account /${account}`;
    rows.push({ label, lines: valueLines(sum(list), names) });
  }
  const made = f.mint.filter((m) => BigInt(m.quantity) > 0n);
  const burnt = f.mint.filter((m) => BigInt(m.quantity) < 0n);
  if (made.length) rows.push({ label: 'Makes', lines: made.map((m) => ({ ...tokenLine(m.unit, m.quantity, names, { sign: true }), tone: 'amount' })) });
  if (burnt.length) rows.push({ label: 'Destroys', lines: burnt.map((m) => ({ ...tokenLine(m.unit, m.quantity, names), tone: 'amount' })) });
  const votes = f.gov?.votes ?? [];
  if (votes.length) rows.push({ label: votes.length === 1 ? 'Vote' : 'Votes', lines: votes.map((v) => ({ text: voteLine(v) })) });
  const staking = f.certs.filter((c) => !String(c.type).startsWith('drep'));
  const representative = f.certs.filter((c) => String(c.type).startsWith('drep'));
  if (staking.length) rows.push({ label: 'Staking', lines: staking.map((c) => ({ text: certLine(c) })) });
  if (representative.length) rows.push({ label: 'Representative', lines: representative.map((c) => ({ text: certLine(c) })) });
  if (f.withdrawals.length) {
    rows.push({ label: 'Rewards', lines: f.withdrawals.map((w) => ({ text: w.own ? `Collects ${ada(w.amount)} of your rewards.` : `Takes ${ada(w.amount)} from another account (${short(w.rewardAddress, 14, 6)}).` })) });
  }
  if (touchesContract(f)) {
    const lines = [{ text: runsContract(f) ? 'Runs a smart contract: a program on the network decides what happens to the money in it.' : 'Pays into a smart contract: a program on the network decides what happens to that money next.' }];
    if (f.collateral > 0) lines.push({ text: `Puts up collateral${f.totalCollateral ? ` of ${ada(f.totalCollateral)}` : ''}, taken only if the contract fails.` });
    rows.push({ label: 'Contract', lines });
  }
  if (f.donation) rows.push({ label: 'Gift', lines: [{ text: `Gives ${ada(f.donation)} to the network's treasury.` }] });
  rows.push(signer);

  if (f.certs.some((c) => c.type === 'other')) warnings.push(`It has a certificate this wallet does not read. Sign only if you trust ${site}.`);
  if (f.otherFields.length) warnings.push(`It has parts this wallet does not read (body ${f.otherFields.length === 1 ? 'field' : 'fields'} ${f.otherFields.join(', ')}). Sign only if you trust ${site}.`);
  if (f.governance && !f.gov?.complete) warnings.push(f.gov?.proposals ? 'It makes a governance proposal. This wallet does not show what it proposes.' : 'It casts a governance vote or makes a proposal. This wallet does not show which.');
  if (votes.some((v) => !v.own)) warnings.push('It casts a vote as a voter that is not this wallet\'s.');
  // A site's daily limit (lib/permissions.js): over it, the wallet does not sign at all.
  let blocked;
  if (r.limit) {
    const lim = r.limit;
    rows.push({ label: 'Daily limit for this site', lines: [{ text: lim.after === null ? `${ada(lim.spent)} of ${ada(lim.limit)} used today` : `${ada(lim.spent)} of ${ada(lim.limit)} used today; with this, ${ada(lim.after)}`, tone: lim.over ? 'warning' : undefined }] });
    if (lim.over) {
      warnings.push(lim.after === null ? 'You set a daily limit for this site, and this wallet cannot work out how much this takes. It is not signed.' : `This is more than the daily limit you set for this site (${ada(lim.limit)}). It is not signed.`);
      blocked = 'Over the daily limit you set for this site. Change the limit in the wallet if you mean to sign this.';
    }
  }
  if (!f.isValid) warnings.push('It is marked as failing on purpose: only its collateral would be taken.');
  if (atRisk) {
    const own = atRisk.known ? BigInt(atRisk.lovelace) : 0n;
    if (!f.isValid && (own > 0n || atRisk.tokens.length > 0)) warnings.push(`That collateral is yours: signing this means losing ${atRisk.text}${atRisk.tokens.length ? ' and the tokens listed' : ''}.`);
    if (own > COLLATERAL_USUAL) warnings.push(`The collateral is larger than usual: ${atRisk.text} of yours is taken if the contract fails.`);
    if (atRisk.tokens.length) warnings.push('Tokens of yours are part of the collateral and do not come back to you if the contract fails.');
    if (f.collateralRisk?.yours > 0 && f.collateralRisk.returnYours === false) warnings.push('What is left of your collateral coin goes to an address that is not yours if the contract fails.');
    if (!atRisk.known && atRisk.lovelace === null) warnings.push('This wallet could not look up the collateral, so it cannot say how much you would lose if the contract fails.');
  }
  // A token that calls itself ADA is never shown under that name; the window says so once.
  const units = new Set(txUnits(f));
  units.delete('lovelace');
  const suspiciousTokens = [...units].filter((u) => tokenLabel(u, names).suspicious);
  if (suspiciousTokens.length) warnings.push(`${suspiciousTokens.length === 1 ? 'A token in this calls itself' : `${suspiciousTokens.length} tokens in this call themselves`} ADA. ${suspiciousTokens.length === 1 ? 'It is' : 'They are'} not ADA, and ${suspiciousTokens.length === 1 ? 'is' : 'are'} shown here by policy instead of by name.`);
  if (f.certs.some((c) => !c.own) || f.withdrawals.some((w) => !w.own)) warnings.push('It changes staking or takes rewards for an account that is not this one.');
  if (!net) notes.push('This wallet could not look up every coin this spends, so it shows where the money goes, not what leaves you in all.');
  // What spending these coins together shows the world (lib/coins.js linksOf).
  const links = f.links ?? [];
  for (const link of links) notes.push(link.text);
  if (f.signing.partial) notes.push(f.signing.missing ? 'Your signature is one of several this needs.' : 'Other signatures may be added before this is sent.');
  if (f.metadata) notes.push('It carries a note (metadata) anyone can read.');

  const lead = partlyRead(f)
    ? `${own ? 'This wallet reads only part of this transaction' : `${site} asks you to sign a transaction. This wallet reads only part of it`}: what it could read is below.`
    : own ? 'Check it, then send.' : `${site} asks you to sign this transaction.`;
  return { title: txTitle(f, names, net), lead, rows, warnings, notes, action: own ? r.action ?? 'Send' : 'Sign', risky: warnings.length > 0, collateralAtRisk: atRisk, suspiciousTokens, links, ...(blocked ? { blocked } : {}), ...(r.limit ? { limit: r.limit } : {}) };
}

/**
 * Several transactions in one window (CIP-103): each is explained exactly as
 * it would be alone (`items`), and the window's own words say how many there
 * are and what leaves in all. One yes signs every one of them; anything that
 * would block one blocks them all.
 */
function explainSignTxs(r) {
  const site = siteName(r.origin);
  // Told apart across the whole window: a name two of these transactions use for different tokens is marked in both.
  const names = namesApart(r.txs.flatMap((t) => (t.facts.readable ? txUnits(t.facts) : [])), Object.assign({}, ...r.txs.map((t) => t.facts.names ?? {})));
  const items = r.txs.map((t) => explainSignTx({ ...r, kind: 'signTx', facts: t.facts.readable ? { ...t.facts, names } : t.facts, limit: undefined, said: undefined }));
  const total = {};
  let known = true;
  for (const t of r.txs) {
    const net = t.facts.readable ? netEffect(t.facts) : null;
    if (!net) known = false;
    else for (const [unit, q] of Object.entries(net.leaves)) total[unit] = (total[unit] ?? 0n) + q;
  }
  const rows = [];
  if (known) rows.push({ label: 'You pay in all', lead: true, lines: some(total) ? valueLines(total, names) : [{ text: 'Nothing', tone: 'amount' }] });
  const warnings = [...new Set(items.flatMap((i) => i.warnings))];
  let blocked = items.find((i) => i.blocked)?.blocked;
  if (r.limit) {
    const lim = r.limit;
    rows.push({ label: 'Daily limit for this site', lines: [{ text: lim.after === null ? `${ada(lim.spent)} of ${ada(lim.limit)} used today` : `${ada(lim.spent)} of ${ada(lim.limit)} used today; with these, ${ada(lim.after)}`, tone: lim.over ? 'warning' : undefined }] });
    if (lim.over) {
      warnings.push(`These are more than the daily limit you set for this site (${ada(lim.limit)}), or this wallet cannot work out how much they take. They are not signed.`);
      blocked ??= 'Over the daily limit you set for this site. Change the limit in the wallet if you mean to sign these.';
    }
  }
  const unread = items.some((i) => i.title === UNREAD);
  return {
    title: unread ? UNREAD : `Sign ${items.length} transactions`,
    lead: `${site} asks you to sign ${items.length} transactions at once. Each is shown below: one yes signs them all.`,
    rows,
    items,
    warnings,
    notes: known ? [] : ['This wallet could not look up every coin these spend, so it cannot say what leaves you in all.'],
    action: `Sign all ${items.length}`,
    risky: warnings.length > 0 || items.some((i) => i.risky),
    ...(blocked ? { blocked } : {}),
  };
}

/**
 * Who the page says is paid, kept only as far as the wallet can stand behind
 * showing it: `says` is what the page handed over with the transaction
 * (`{ payee: { name, address? } }`), `facts` what the wallet itself read in
 * it. A name is a cardafin @username or an email, nothing else (never free
 * text a page could dress up as a warning or a bank). It is tied to one
 * address: the one the page names, if the transaction pays it; else the one
 * address of somebody else the transaction pays, when there is exactly one.
 * Returns `{ name, address }`, or null. The wallet cannot check the name,
 * and the window says whose word it is.
 */
export function saidPayee(says, facts) {
  const name = says?.payee?.name;
  if (typeof name !== 'string' || name.length > 100) return null;
  if (!/^@[a-z0-9_]{3,30}$/.test(name) && !/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,80}\.[a-z]{2,}$/i.test(name)) return null;
  if (!facts?.readable) return null;
  const others = [...new Set(facts.outputs.filter((o) => !o.yours && !o.contract && !o.datum).map((o) => o.address))];
  const asked = says.payee.address;
  if (asked !== undefined) return typeof asked === 'string' && others.includes(asked) ? { name, address: asked } : null;
  return others.length === 1 ? { name, address: others[0] } : null;
}

/** The words for one request. `now` is for telling an expired sign-in message from a live one. */
export function explain(request, now = Date.now()) {
  return { ...explainKind(request, now), readyAfterMs: APPROVE_READY_MS };
}

function explainKind(request, now) {
  switch (request?.kind) {
    case 'connect': return explainConnect(request);
    case 'unlock': return explainUnlock(request);
    case 'accountKeys': return explainAccountKeys(request);
    case 'signData': return explainSignData(request, now);
    case 'signTx': return explainSignTx(request);
    case 'signTxs': return explainSignTxs(request);
    default:
      return { title: UNREAD, lead: `${siteName(request?.origin)} asked for something this wallet cannot show.`, rows: [{ label: 'Asked for', lines: [{ text: String(request?.kind ?? 'nothing it names').slice(0, 60), mono: true }] }], warnings: ['Do not approve it.'], notes: [], action: 'Approve', risky: true, blocked: 'This wallet does not approve what it cannot show.' };
  }
}
