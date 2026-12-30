// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The parts of /tokens that are plain reckoning, with no page under them:
// what you hold across wallets, the request a form describes, and how a
// policy's rule is said in words. Tested in tokens-parts.test.mjs.

import { unitsOf } from '../kit.mjs';

/** A lock set "from the start" closes this long after review: time enough to sign. */
export const LOCK_NOW_MS = 30 * 60 * 1000;
/** A picture written on chain with an NFT may be at most this many characters as a data URI. */
export const NFT_PICTURE_CHARS = 6000;
/** A coin's logo, kept by cardafin, may be at most this many. */
export const LOGO_CHARS = 48000;
export const MAX_COLLECTION = 20;

/**
 * Everything besides ADA across `wallets` (the /v1/accounts/wallets answer's
 * list), one entry per token: the total, and which wallets hold how much.
 */
export function gather(wallets) {
  const byUnit = new Map();
  for (const w of wallets ?? []) {
    for (const t of [...(w.portfolio?.tokens ?? []), ...(w.portfolio?.nfts ?? [])]) {
      const entry = byUnit.get(t.unit) ?? { ...t, quantity: 0n, holders: [] };
      entry.quantity += BigInt(t.quantity);
      entry.holders.push({ walletId: w.id, walletName: w.name, quantity: BigInt(t.quantity) });
      byUnit.set(t.unit, entry);
    }
  }
  return [...byUnit.values()];
}

/** "Grace", "2 wallets". */
export function heldIn(holders) {
  if (!holders?.length) return '';
  return holders.length === 1 ? holders[0].walletName : `${holders.length} wallets`;
}

/** Does a token match what was typed: name, ticker, policy id, unit or fingerprint? */
export function matches(t, q) {
  const needle = String(q ?? '').trim().toLowerCase();
  if (!needle) return true;
  return [t.name, t.ticker, t.unit, t.policyId, t.fingerprint, t.collection].some((v) => typeof v === 'string' && v.toLowerCase().includes(needle));
}

/**
 * Coins, other tokens, and what came unasked. `tell`: { isCoin(t), isKept(unit) }
 * (your own choices), `unasked`: units the server says nobody asked for,
 * `mine`: units you made yourself (never "unasked").
 */
export function sortInto(list, { unasked = new Set(), mine = new Set(), isCoin, isKept }) {
  const out = { coins: [], tokens: [], apart: [] };
  const name = (t) => String(t.ticker ?? t.name ?? '');
  for (const t of [...list].sort((a, b) => name(a).localeCompare(name(b)))) {
    if (isCoin(t)) out.coins.push(t);
    else if (unasked.has(t.unit) && !mine.has(t.unit) && !isKept(t.unit)) out.apart.push(t);
    else out.tokens.push(t);
  }
  return out;
}

/** Your part of everything in existence: "All of it", "12.5%", "Less than 0.01%". */
export function shareText(yours, supply) {
  const mine = BigInt(yours ?? 0), all = BigInt(supply ?? 0);
  if (all <= 0n || mine <= 0n) return 'None';
  if (mine >= all) return all === 1n ? 'The only one' : 'All of it';
  const hundredths = Number((mine * 10000n) / all);
  if (hundredths === 0) return 'Less than 0.01%';
  return `${(hundredths / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%`;
}

const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

/**
 * "Can more be made", in words. `p`: { rule, open, locked, lockedAfter } (a
 * token you made, or a policy as /v1/assets/info tells it), or null when
 * cardafin never saw the policy.
 *   short: for a list row;  answer + why: for the detail;  can: whether a mint could be built now.
 */
export function ruleWords(p, now = Date.now()) {
  if (!p) return { can: false, short: 'Not known here', answer: 'Not known here', why: 'cardafin did not make this token, so it has not seen the rule it was made under. The explorer shows when it was last made.' };
  if (p.locked || (!p.open && p.rule !== 'other')) {
    const since = p.lockedAfter && p.lockedAfter <= now ? ` Fixed since ${when(p.lockedAfter)}.` : '';
    return { can: false, short: 'No more can ever be made', answer: `No, never.${since}`, why: 'Its rule had an end date, and that date has passed. Nobody can make more or destroy any, not even its maker.' };
  }
  if (p.rule === 'dated' && p.lockedAfter) {
    return { can: true, short: `More can be made until ${when(p.lockedAfter)}`, answer: `Yes, until ${when(p.lockedAfter)}. After that, never.`, why: 'Until then its maker can make more or destroy some, with the key of the account that made it. Then it locks itself for good.' };
  }
  if (p.rule === 'open') {
    return { can: true, short: 'More can be made', answer: 'Yes, at any time.', why: 'Its maker can make more or destroy some for as long as they keep the wallet that made it. This rule has no end date, and it cannot be given one later.' };
  }
  return { can: Boolean(p.open), short: p.open ? 'More can be made' : 'Not now', answer: p.open ? 'Yes, by its own rule.' : 'Not now.', why: 'Its rule is not one of the two cardafin makes: it names several keys or a start date.' };
}

/** What kind of thing, in two words. */
export function kindWords(t) {
  if (t.kind === 'nft') return t.collection ? `A token, 1 only, in ${t.collection}` : 'A token, 1 only';
  if (t.ticker || Number(t.decimals ?? 0) > 0) return 'A coin';
  return 'A token';
}

const NAME = /^[\x20-\x7e]{1,32}$/;
const isLink = (v) => /^(https:\/\/|ipfs:\/\/)\S{3,250}$/.test(v);
const isData = (v, max) => /^data:image\/(png|jpeg|webp|gif|svg\+xml)[;,]/.test(v) && v.length <= max;

function pictureError(value, max, onChain) {
  if (!value) return null;
  if (isLink(value) || isData(value, max)) return null;
  if (/^data:image\//.test(value)) return onChain ? 'That picture is too big to write on chain. Use a link (https:// or ipfs://) or a smaller picture.' : 'That picture is too big. Use a smaller one, or a link.';
  return 'A picture is a link that starts with https:// or ipfs://, or a small image you upload.';
}

/**
 * The mint request a form describes: `{ body }` for POST /v1/assets/mint, or
 * `{ error, field }` in words for the person.
 * form: { kind: 'coin' | 'nft' | 'collection', name, ticker, decimals, amount, description, image, url,
 *         items: [{ name, description, image }], payFrom, rule: 'open' | 'dated' | 'now', lockAt, policyId }
 */
export function mintBody(form, now = Date.now()) {
  const kind = form.kind === 'nft' || form.kind === 'collection' ? form.kind : 'coin';
  const name = String(form.name ?? '').trim();
  if (!name) return { error: kind === 'collection' ? 'Give the collection a name.' : 'Give it a name.', field: 'name' };
  if (kind === 'collection' ? name.length > 50 : !NAME.test(name)) return { error: 'A name is up to 32 plain characters: letters, digits, spaces and punctuation.', field: 'name' };
  if (!form.payFrom) return { error: 'Choose the account that pays.', field: 'payFrom' };
  const body = { payFrom: form.payFrom, kind: kind === 'coin' ? 'token' : kind, name, quantity: '1' };

  if (kind === 'collection') {
    const items = (form.items ?? []).map((it) => ({ name: String(it.name ?? '').trim(), description: String(it.description ?? '').trim(), image: String(it.image ?? '').trim() })).filter((it) => it.name || it.description || it.image);
    if (!items.length) return { error: 'Add at least one token to the collection.', field: 'items' };
    if (items.length > MAX_COLLECTION) return { error: `One transaction makes up to ${MAX_COLLECTION} tokens. Make the rest afterwards, under the same rule.`, field: 'items' };
    const seen = new Set();
    for (const [i, it] of items.entries()) {
      if (!NAME.test(it.name)) return { error: `Token ${i + 1} needs a name of up to 32 plain characters.`, field: `items.${i}.name` };
      if (seen.has(it.name)) return { error: `Two tokens cannot share a name: ${it.name}.`, field: `items.${i}.name` };
      seen.add(it.name);
      if (it.description.length > 300) return { error: `Token ${i + 1}: a description is at most 300 characters.`, field: `items.${i}.description` };
      const bad = pictureError(it.image, NFT_PICTURE_CHARS, true);
      if (bad) return { error: `Token ${i + 1}: ${bad}`, field: `items.${i}.image` };
    }
    body.items = items.map((it) => ({ name: it.name, ...(it.description ? { description: it.description } : {}), ...(it.image ? { image: it.image } : {}) }));
  } else {
    const description = String(form.description ?? '').trim();
    if (description.length > 300) return { error: 'A description is at most 300 characters.', field: 'description' };
    if (description) body.description = description;
    const image = String(form.image ?? '').trim();
    const bad = pictureError(image, kind === 'nft' ? NFT_PICTURE_CHARS : LOGO_CHARS, kind === 'nft');
    if (bad) return { error: bad, field: 'image' };
    if (image) body.image = image;
  }

  if (kind === 'coin') {
    const decimals = Number(form.decimals === '' || form.decimals === undefined ? 0 : form.decimals);
    if (!Number.isInteger(decimals) || decimals < 0 || decimals > 12) return { error: 'Decimals is a whole number from 0 to 12.', field: 'decimals' };
    const quantity = unitsOf(form.amount ?? '', decimals);
    if (!quantity) return { error: decimals ? `Enter how many to make, with at most ${decimals} decimal${decimals === 1 ? '' : 's'}.` : 'Enter how many to make: a whole number.', field: 'amount' };
    if (BigInt(quantity) > 2n ** 63n - 1n) return { error: 'That is more than a token can have. Use fewer decimals or a smaller amount.', field: 'amount' };
    body.quantity = quantity;
    body.decimals = decimals;
    const ticker = String(form.ticker ?? '').trim().toUpperCase();
    if (ticker) {
      if (!/^[A-Z0-9]{1,9}$/.test(ticker)) return { error: 'A ticker is up to 9 letters or digits.', field: 'ticker' };
      body.ticker = ticker;
    }
  }
  const url = String(form.url ?? '').trim();
  if (url) {
    if (!/^https:\/\/[^\s/]+\.[^\s/]+(\/\S*)?$/.test(url) || url.length > 250) return { error: 'A link starts with https://', field: 'url' };
    body.url = url;
  }

  if (form.policyId) body.policy = { id: form.policyId };
  else if (form.rule === 'dated') {
    const at = Date.parse(form.lockAt ?? '');
    if (!Number.isFinite(at)) return { error: 'Choose the day and time after which no more can be made.', field: 'lockAt' };
    if (at < now + 15 * 60 * 1000) return { error: 'Choose a time at least 15 minutes from now, so there is time to sign.', field: 'lockAt' };
    if (at > now + 10 * 365 * 24 * 3600 * 1000) return { error: 'Choose a time within ten years.', field: 'lockAt' };
    body.policy = { lockAfter: at };
  } else if (form.rule === 'now') body.policy = { lockAfter: now + LOCK_NOW_MS };
  else body.policy = { open: true };
  return { body };
}

/** A datetime-local value (local time) for a moment. */
export function localInputValue(ms) {
  const d = new Date(ms);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
