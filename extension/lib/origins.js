// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Who is asking: a web origin as Chrome reported it, and what can be said
// about it before a person is asked to trust it. No network, no lists
// fetched from anywhere: everything here is worked out from the name itself
// and from what this wallet already knows (the sites the person connected,
// and cardafin's own address).
//
//   normaliseOrigin(origin)   https://host[:port], or http on this computer only; else undefined
//   assessSite(origin, known) what the connect window says about the name:
//                             first time here, a name written in another
//                             alphabet (IDN / punycode), a name one or two
//                             letters from a site the person uses or from
//                             cardafin's own (`suspicious`).
//
// What this cannot do: it does not know every bank or every dApp, so a
// phishing copy of a site the person has never connected to is, to this
// file, simply a first-time site. The window says "first time" for that
// reason, every time.

/** cardafin's own sites. A name that looks like one of these and is not one is flagged. */
export const OWN_DOMAINS = Object.freeze(['cardafin.com']);

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/** A web origin as the background sees it (scheme://host[:port]); undefined if it is not one the wallet talks to. */
export function normaliseOrigin(origin) {
  let url;
  try {
    url = new URL(String(origin));
  } catch {
    return undefined;
  }
  if (url.username || url.password) return undefined;
  if (url.protocol === 'https:') return url.origin;
  // Plain http can be rewritten by anyone on the way: taken only from this computer (a developer's own server).
  if (url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)) return url.origin;
  return undefined;
}

export const isLocalOrigin = (origin) => {
  try {
    return LOCAL_HOSTS.has(new URL(origin).hostname);
  } catch {
    return false;
  }
};

// --- punycode (RFC 3492), decoding only ----------------------------------------------------------

const BASE = 36;
const T_MIN = 1;
const T_MAX = 26;
const SKEW = 38;
const DAMP = 700;

function adapt(delta, points, first) {
  let d = first ? Math.floor(delta / DAMP) : delta >> 1;
  d += Math.floor(d / points);
  let k = 0;
  while (d > ((BASE - T_MIN) * T_MAX) >> 1) {
    d = Math.floor(d / (BASE - T_MIN));
    k += BASE;
  }
  return k + Math.floor(((BASE - T_MIN + 1) * d) / (d + SKEW));
}

const digitOf = (c) => (c >= 48 && c <= 57 ? c - 22 : c >= 65 && c <= 90 ? c - 65 : c >= 97 && c <= 122 ? c - 97 : BASE);

/** The Unicode text of one punycode label (without its "xn--"), or undefined if it is not punycode. */
export function punycodeDecode(input) {
  const text = String(input);
  const out = [];
  const cut = text.lastIndexOf('-');
  for (let i = 0; i < Math.max(cut, 0); i += 1) {
    const c = text.charCodeAt(i);
    if (c >= 0x80) return undefined;
    out.push(c);
  }
  let n = 128;
  let bias = 72;
  let i = 0;
  for (let pos = cut > 0 ? cut + 1 : 0; pos < text.length; ) {
    const old = i;
    let w = 1;
    for (let k = BASE; ; k += BASE) {
      if (pos >= text.length) return undefined;
      const digit = digitOf(text.charCodeAt(pos++));
      if (digit >= BASE) return undefined;
      i += digit * w;
      if (i > 0x7fffffff) return undefined;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (digit < t) break;
      w *= BASE - t;
      if (w > 0x7fffffff) return undefined;
    }
    bias = adapt(i - old, out.length + 1, old === 0);
    n += Math.floor(i / (out.length + 1));
    if (n > 0x10ffff) return undefined;
    i %= out.length + 1;
    out.splice(i, 0, n);
    i += 1;
  }
  try {
    return String.fromCodePoint(...out);
  } catch {
    return undefined;
  }
}

/** A host as it would be drawn: every "xn--" label decoded. `idn` is true when any label was one. */
export function unicodeHost(host) {
  let idn = false;
  const labels = String(host).toLowerCase().split('.').map((label) => {
    if (!label.startsWith('xn--')) return label;
    idn = true;
    return punycodeDecode(label.slice(4)) ?? label;
  });
  return { unicode: labels.join('.'), idn };
}

// --- look-alikes ---------------------------------------------------------------------------------

// Letters of other alphabets (and a few Latin ones) that are drawn like plain Latin letters or digits.
const CONFUSABLE = {
  а: 'a', α: 'a', ɑ: 'a', ạ: 'a', ä: 'a', á: 'a', à: 'a', â: 'a', ã: 'a', å: 'a', ā: 'a',
  Ь: 'b', ь: 'b', ḅ: 'b', с: 'c', ϲ: 'c', ç: 'c', ć: 'c', ċ: 'c', ԁ: 'd', ɗ: 'd', ḍ: 'd',
  е: 'e', ε: 'e', ё: 'e', é: 'e', è: 'e', ê: 'e', ë: 'e', ē: 'e', ẹ: 'e', ƒ: 'f', ḟ: 'f', ɡ: 'g', ġ: 'g', һ: 'h', ḥ: 'h',
  і: 'i', ı: 'i', ɩ: 'i', í: 'i', ì: 'i', ï: 'i', î: 'i', ị: 'i', ј: 'j', к: 'k', κ: 'k', ḳ: 'k', ӏ: 'l', ḷ: 'l', ł: 'l',
  м: 'm', ṃ: 'm', п: 'n', ո: 'n', ñ: 'n', ń: 'n', ṇ: 'n', о: 'o', ο: 'o', ö: 'o', ó: 'o', ò: 'o', ô: 'o', õ: 'o', ọ: 'o', օ: 'o', ø: 'o',
  р: 'p', ρ: 'p', ԛ: 'q', г: 'r', ṛ: 'r', ѕ: 's', ṣ: 's', ś: 's', š: 's', т: 't', τ: 't', ṭ: 't', υ: 'u', ս: 'u', ü: 'u', ú: 'u', ù: 'u', û: 'u', ụ: 'u',
  ѵ: 'v', ν: 'v', ѡ: 'w', ա: 'w', ẉ: 'w', х: 'x', χ: 'x', у: 'y', γ: 'y', ý: 'y', ÿ: 'y', ẓ: 'z', ż: 'z', ž: 'z',
};

/** A name with every look-alike letter folded to the Latin one it is drawn like: "саrdаfin" and "cardafin" are the same here. */
export function skeleton(text) {
  return [...String(text).normalize('NFKC').toLowerCase()].map((c) => CONFUSABLE[c] ?? c).join('').replace(/0/g, 'o').replace(/1/g, 'l').replace(/rn/g, 'm').replace(/vv/g, 'w');
}

/** How many single-letter edits (add, drop, change, swap two neighbours) turn `a` into `b`; `max + 1` when it is more than `max`. */
export function editDistance(a, b, max = 2) {
  const s = String(a);
  const t = String(b);
  if (Math.abs(s.length - t.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i += 1) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      row.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = row;
  }
  return Math.min(prev[t.length], max + 1);
}

const hostOf = (origin) => {
  try {
    return new URL(origin).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return String(origin ?? '').toLowerCase();
  }
};
const bare = (host) => host.replace(/^www\./, '');
/** The part of a name a person reads as "the site": its last two labels. (No public-suffix list is shipped: "a.co.uk" is read as "co.uk", so the whole host is always compared too.) */
const lastTwo = (host) => host.split('.').slice(-2).join('.');

/**
 * Is `host` a look-alike of `real`? null, or { of, distance, why }:
 *   'homograph'  the same letters to the eye, written with other characters
 *   'edit'       one or two letters away
 *   'borrowed'   the real name used as part of another name (cardafin.com.pay.example, cardafin-com.app)
 * A subdomain of the real site is the real site.
 */
export function lookalikeOf(host, real) {
  const h = bare(unicodeHost(host).unicode);
  const r = bare(String(real).toLowerCase());
  if (h === r || h.endsWith(`.${r}`)) return null;
  const pairs = [[h, r], [lastTwo(h), lastTwo(r)]];
  for (const [a, b] of pairs) {
    if (a === b) continue;
    if (skeleton(a) === skeleton(b)) return { of: real, distance: 0, why: 'homograph' };
  }
  for (const [a, b] of pairs) {
    if (a === b) continue;
    // Short names are one letter from many others: a name must be long enough for "one letter off" to mean something.
    const longest = Math.max(...b.split('.').map((label) => label.length));
    const max = longest >= 8 ? 2 : longest >= 5 ? 1 : 0;
    const d = max > 0 ? editDistance(skeleton(a), skeleton(b), max) : max + 1;
    if (d >= 1 && d <= max) return { of: real, distance: d, why: 'edit' };
  }
  const name = r.split('.')[0];
  if (name.length >= 6 && lastTwo(h) !== lastTwo(r) && skeleton(h).replace(/[^a-z0-9]/g, '').includes(skeleton(r).replace(/[^a-z0-9]/g, ''))) return { of: real, distance: 0, why: 'borrowed' };
  return null;
}

/**
 * What the wallet can say about a site before the person lets it in.
 *   known   origins the person has connected (any wallet)
 *   seen    { origin: firstTimeMs } of sites that asked before
 * -> { origin, host, local, firstTime, idn: null | { unicode, ascii }, lookalike: null | { of, distance, why },
 *      suspicious, warnings: [text], notes: [text] }
 */
export function assessSite(origin, { known = [], seen = {}, own = OWN_DOMAINS } = {}) {
  const host = hostOf(origin);
  const local = isLocalOrigin(origin);
  const { unicode, idn } = unicodeHost(host);
  const firstTime = !known.includes(origin) && !Object.hasOwn(seen, origin);
  const warnings = [];
  const notes = [];
  let lookalike = null;
  if (!local) {
    for (const real of [...own, ...known.filter((o) => o !== origin && !isLocalOrigin(o)).map(hostOf)]) {
      lookalike = lookalikeOf(host, real);
      if (lookalike) break;
    }
  }
  if (lookalike) {
    const why = lookalike.why === 'homograph'
      ? `This address looks the same as ${lookalike.of} but is written with different letters. It is not ${lookalike.of}.`
      : lookalike.why === 'borrowed'
        ? `This address has “${lookalike.of}” in it but is not ${lookalike.of}.`
        : `This address is ${lookalike.distance === 1 ? 'one letter' : 'two letters'} away from ${lookalike.of}${own.includes(lookalike.of) ? '' : ', a site you use'}. It is not that site.`;
    warnings.push(`${why} Check the address bar before you go on.`);
  }
  if (idn) notes.push(`This address is written in letters that are not all plain Latin: “${unicode}”. Its plain form is ${host}.`);
  if (firstTime && !local) notes.push('This is the first time this site asks to connect to this wallet.');
  return { origin, host, local, firstTime, idn: idn ? { unicode, ascii: host } : null, lookalike, suspicious: Boolean(lookalike), warnings, notes };
}
