// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Reading a cardafin message: the text a cardafin site asks a wallet to sign
// to sign in, to link a wallet, or to prove it holds one. The approval window
// (lib/explain.js) uses this to say "Sign in to <site>" instead of showing
// only raw text — and to warn when a site asks for a signature made for
// another site.
//
// Nothing here talks to anyone. (lib/cardafin.js, which can link a wallet to
// a cardafin profile over the network, is not loaded by the wallet: this
// file was taken out of it so that no code that calls a server is.)

// --- the login message ---------------------------------------------------------------------------
//
// The same text src/capabilities/identity/message.ts composes, read back
// strictly: exactly these ten lines, nothing before, between or after.

const NOTICE = "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.";
// host or host:port — lowercase letters, digits, dots and hyphens (message.ts DOMAIN).
const DOMAIN = /^(?=.{1,253}(:|$))[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const NETWORKS = ['Preview', 'Preprod', 'Mainnet'];

function validDomain(domain) {
  if (!DOMAIN.test(domain)) return false;
  const port = domain.split(':')[1];
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65535);
}

function isoTime(text) {
  if (!ISO.test(text)) return undefined;
  const t = Date.parse(text);
  return Number.isFinite(t) && new Date(t).toISOString() === text ? t : undefined;
}

const PURPOSES = {
  login: ' wants you to sign in with your Cardano wallet.',
  link: ' wants you to link your Cardano wallet to your account.',
  'proof-of-holding': ' wants you to prove that you hold this Cardano wallet.',
};

/**
 * A cardafin message, parsed: `{ purpose, domain, network, nonce, issuedAt, expiresAt }`,
 * or `undefined` for anything else — a purpose cardafin does not have, a headline that
 * does not go with its purpose, a changed or extra line, expired at `now`. The purposes
 * are the server's (src/capabilities/identity/message.ts): `login` (sign in), `link`
 * (add this wallet to a profile) and `proof-of-holding` (prove the wallet is yours:
 * what a website's "Sign in with Cardafin" asks before it is let in).
 */
export function parseCardafinMessage(text, now = Date.now()) {
  if (typeof text !== 'string' || text.length > 2000) return undefined;
  const lines = text.split('\n');
  if (lines.length !== 10) return undefined;
  const [head, blank1, notice, blank2, domainLine, networkLine, purposeLine, nonceLine, issuedLine, expiresLine] = lines;
  const purpose = purposeLine.startsWith('Purpose: ') ? purposeLine.slice('Purpose: '.length) : '';
  if (!Object.hasOwn(PURPOSES, purpose)) return undefined;
  const headline = PURPOSES[purpose];
  if (!head.endsWith(headline) || blank1 !== '' || notice !== NOTICE || blank2 !== '') return undefined;
  const domain = head.slice(0, -headline.length);
  if (!validDomain(domain) || domainLine !== `Domain: ${domain}`) return undefined;
  const network = networkLine.startsWith('Network: ') ? networkLine.slice('Network: '.length) : '';
  if (!NETWORKS.includes(network)) return undefined;
  const nonce = /^Nonce: ([0-9a-f]{64})$/.exec(nonceLine)?.[1];
  if (!nonce) return undefined;
  const issuedAt = issuedLine.startsWith('Issued At: ') ? isoTime(issuedLine.slice('Issued At: '.length)) : undefined;
  const expiresAt = expiresLine.startsWith('Expires At: ') ? isoTime(expiresLine.slice('Expires At: '.length)) : undefined;
  if (issuedAt === undefined || expiresAt === undefined || expiresAt < issuedAt) return undefined;
  if (!(expiresAt > now)) return undefined;
  return { purpose, domain, network, nonce, issuedAt, expiresAt };
}
