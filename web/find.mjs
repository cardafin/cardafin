// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What the "Pay or find" field in the header offers for what was typed, in
// groups: an address or an email to pay, people you know, others on cardafin,
// tokens you hold, pages, and the network. No page and no network in here:
// who you know and how others are looked up are handed in, so it can be tested.
//
// The rule for people is the server's (GET /v1/accounts/payees answers in two
// groups, `known` and `others`), and this only shows it honestly:
//   * people you know (in People, or paid or been paid by) are found by any
//     part of their @name, of the name they show, or of your own name and
//     note for them — spaces and all. From the first letter here, from what
//     this page already holds; from two letters the server's list takes over;
//   * anybody else is found by how their @name begins, from three letters
//     (or by the whole @name), five at most, and only if they let themselves
//     be found. Somebody who does not reads as nobody.
//   * each says whether it can be paid now; one that cannot says why.

export const ADDRESS = /^addr(_test)?1[0-9a-z]{20,}$/;
export const STAKE = /^stake(_test)?1[0-9a-z]{20,}$/;
export const HASH = /^[0-9a-f]{64}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const NAME = /^[a-z0-9_]+$/;

/** "@ben 25" → { who: '@ben', amount: '25' }; "@ben" → { who: '@ben' }. */
export function readPay(text) {
  const m = /^(\S+)\s+([0-9][0-9,]*(?:\.[0-9]{1,6})?)$/.exec(text.trim());
  return m ? { who: m[1], amount: m[2].replace(/,/g, '') } : { who: text.trim() };
}

/** People you know whose @name or name has `part` in it; those that begin with it first. */
export function matchKnown(known, part) {
  if (!part) return [];
  const has = (p) => [p.username, p.name, p.displayName].filter(Boolean).map((s) => String(s).toLowerCase());
  return known
    .filter((p) => has(p).some((s) => s.includes(part)))
    .sort((a, b) => Number(has(b).some((s) => s.startsWith(part))) - Number(has(a).some((s) => s.startsWith(part))));
}

/**
 * @param {string} text what was typed
 * @param {{ signedIn: boolean, known?: object[], payees?: (q: string) => Promise<{ people: object[] }>,
 *           tokens?: object[], adaText?: string, places?: { label: string, href: string }[] }} ctx
 * @returns {Promise<{ group: string, note?: boolean, avatar?: string, coin?: boolean, title: string, sub?: string, go?: string, href?: string }[]>}
 */
export async function findResults(text, ctx) {
  const typed = String(text ?? '').trim();
  if (!typed) return [];
  const { signedIn, known = [], payees = async () => ({ people: [] }), tokens = [], adaText = '', places = [] } = ctx;
  const out = [];
  const { who, amount } = readPay(typed);
  const sendTo = (to) => `/send?to=${encodeURIComponent(to)}${amount ? `&amount=${encodeURIComponent(amount)}` : ''}`;
  const explore = `/explorer?q=${encodeURIComponent(who)}`;
  const lower = who.toLowerCase();
  const pay = (name) => (amount ? `Pay ₳${amount} to ${name}` : `Pay ${name}`);

  if (ADDRESS.test(who)) {
    if (signedIn) out.push({ group: 'This address', avatar: '→', title: amount ? `Pay ₳${amount} to this address` : 'Pay this address', sub: who, go: 'Send', href: sendTo(who) });
    out.push({ group: 'This address', avatar: '#', title: 'See this address on the network', sub: who, go: 'Explorer', href: explore });
    return out;
  }
  if (STAKE.test(who) || HASH.test(lower)) {
    return [{ group: 'On the network', avatar: '#', title: HASH.test(lower) ? 'Look up this transaction' : 'Look up this account', sub: who, go: 'Explorer', href: explore }];
  }
  if (/^(addr|stake)(_test)?1/.test(lower)) {
    return [{ group: 'This address', note: true, title: 'That is the start of an address. Paste the whole address to pay it or to look it up.' }];
  }
  if (EMAIL.test(who)) {
    if (signedIn) out.push({ group: 'Pay by email', avatar: '@', title: pay(who), sub: 'If you already know them here, it is paid. If not, they get an invitation and nothing is sent.', go: 'Send', href: sendTo(who) });
    else out.push({ group: 'Pay by email', note: true, title: 'Sign in to pay somebody by email.' });
    return out;
  }

  const asked = who.startsWith('@');          // "@…" means a person and nothing else
  const part = lower.replace(/^@/, '');
  // People may be typed with spaces ("Ben Okafor"); an amount at the end was read off already.
  const words = lower.replace(/^@/, '').replace(/\s+/g, ' ');

  // ---- people ----
  let people = 0;
  let said = null;
  if (signedIn) {
    // Somebody who cannot be paid right now is shown with the reason, and is not a link to Send.
    const row = (group, p, sub) => (p.canPay === false
      ? { group, note: true, title: p.why ?? `@${p.username} cannot be paid right now` }
      : { group, avatar: p.username.charAt(0).toUpperCase(), title: pay(`@${p.username}`), sub, go: 'Send', href: sendTo(`@${p.username}`) });
    // From two letters the server says who is known and who else there is; before that (and offline), what this page holds.
    const found = words.length >= 2 ? await payees(words).catch(() => null) : null;
    const grouped = found && Array.isArray(found.known) && Array.isArray(found.others);
    const mine = (grouped ? found.known : who.includes(' ') ? [] : matchKnown(known, part)).slice(0, 6);
    for (const p of mine) out.push(row('People you know', p, p.name || p.displayName || 'You know them'));
    const others = (grouped ? found.others : (found?.people ?? [])).filter((p) => !mine.some((k) => k.username === p.username) && (grouped || !known.some((k) => k.username === p.username))).slice(0, 5);
    for (const p of others) out.push(row('Others on cardafin', p, p.displayName || 'On cardafin'));
    people = mine.length + others.length;
    if (found?.you) said = found.you.message;
    else if (found?.limited) said = found.limited;
  }

  // ---- tokens you hold, and ADA: the equal of any of them ----
  let rest = 0;
  if (signedIn && !asked && part.length >= 2) {
    if ('ada'.startsWith(part) || 'cardano'.startsWith(part)) { out.push({ group: 'Tokens', avatar: '₳', coin: true, title: 'ADA', sub: adaText ? `You have ${adaText}` : 'Cardano', go: 'Send', href: '/send' }); rest += 1; }
    let n = 0;
    for (const t of tokens) {
      if (![t.ticker, t.name, t.label].filter(Boolean).some((s) => String(s).toLowerCase().includes(part))) continue;
      out.push({ group: 'Tokens', avatar: String(t.label ?? t.ticker ?? t.name ?? '?').charAt(0).toUpperCase(), coin: true, token: true, title: t.label ?? t.ticker ?? t.name, sub: t.name && t.name !== (t.label ?? t.ticker) ? t.name : 'A token you hold', go: 'Send', href: `/send?unit=${encodeURIComponent(t.unit)}` });
      rest += 1;
      if (++n >= 4) break;
    }
  }

  // ---- pages ----
  if (!asked && part.length >= 2) {
    for (const place of places) {
      const label = place.label.toLowerCase();
      if (!(label.startsWith(part) || (part.length >= 3 && label.includes(part)))) continue;
      out.push({ group: 'Pages', avatar: place.label.charAt(0), title: place.label, sub: 'Go to this page', go: 'Open', href: place.href });
      rest += 1;
    }
  }

  // ---- nobody: say so, and say how names are found ----
  if (signedIn && said) out.unshift({ group: 'People', note: true, title: said });
  else if (signedIn && people === 0 && !who.includes(' ') && (asked || rest === 0)) {
    const say = part.length === 0 ? 'Type a @name. People you know are found from the first letter.'
      : part.length < 3 ? 'Keep typing. Others on cardafin are found from three letters of their @name.'
        : !NAME.test(part) ? 'A @name has only letters, numbers and underscores.'
          : `No one called @${part} on cardafin. Names are found by how they begin: type the whole @name, or pay by email or address.`;
    out.unshift({ group: 'People', note: true, title: say });
  }

  // ---- anything else may be on the network: a token, a pool, a block ----
  if (!asked && typed.length >= 3) {
    out.push({ group: 'On the network', avatar: '#', title: `Search the network for “${typed.length > 28 ? `${typed.slice(0, 28)}…` : typed}”`, sub: 'Tokens, pools, blocks, transactions', go: 'Explorer', href: `/explorer?q=${encodeURIComponent(typed)}` });
  }
  if (!signedIn && out.length === 0) out.push({ group: 'On the network', note: true, title: 'Paste an address or a transaction, or type three letters of a token or a pool.' });
  return out;
}
