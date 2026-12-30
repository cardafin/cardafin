// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One request of every kind the approval window can be asked to show, as the
// background would hand it over: the request is put through the wallet's own
// lib/explain.js here, so the words in the pictures (extension/e2e/shots.mjs)
// and in the layout tests (extension/ui/test/logic.test.mjs) are the words a
// person would read. The addresses, policies and names are made up.

import { linksOf } from '../lib/coins.js';
import { explain } from '../lib/explain.js';
import { assessSite } from '../lib/origins.js';

export const NOW = Date.UTC(2026, 11, 24, 12);
export const ORIGIN = 'https://cardafin.example';
const SITE = 'cardafin.example';

const ME = 'addr_test1qzz2qa4ujvwt2kxetkvvslxuz762mh2j9azjg2j249yt0jcree97pgauag6elgy5lx4mt7t97jy0sa2gnglhgg7ukcuqr4lhmy';
const BEN = 'addr_test1qz8gq0l4w3s5zkm6c2e9kq7d0v3m5x8n2j4h6f9a1p3r5t7y9w0u2s4d6g8j0l2z4x6c8v0b2n4m6q8e0t2y4u6i8orsj8sf';
const OTHER = 'addr_test1qpx7k3m9v2c4b6n8m0q2w4e6r8t0y2u4i6o8p0a2s4d6f8g0h2j4k6l8z0x2c4v6b8n0m2q4w6e8r0t2y4u6i8o0pq9d3kxa';
const PRIVATE = 'addr_test1vzz2qa4ujvwt2kxetkvvslxuz762mh2j9azjg2j249yt0jcq0hpm6';
const CONTRACT = 'addr_test1wrxvenxvenxvenxvenxvenxvenxvenxvenxvenxvenxvcnsetqy';
const STAKE = 'stake_test1uqpuuj0q5w6w5dvl5z2nn2a4l9jl5jmucz6ymg0vy59mwmqxmfq57';
const STAKE_OTHER = 'stake_test1urxy3u8d5w6w5dvl5z2nn2a4l9jl5jmucz6ymg0vy59mwmqwqdv4r';
const POOL = 'pool1pu5jlj4q9w9jlxeu370a3c9myx47md5j5m2str0naunn2q3lkdy';
const POLICY = 'ab'.repeat(28);
const DRIP = `${POLICY}44524950`;
const ATLAS = `${'cd'.repeat(28)}41544c4153`;
const FAKE_ADA = `${'ef'.repeat(28)}414441`;

const wallet = { name: 'Everyday' };
const account = { index: 0, stakeAddress: STAKE };

const facts = (over = {}) => ({
  readable: true,
  fee: '170000',
  inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '7079420000' } },
  outputs: [],
  mint: [],
  certs: [],
  withdrawals: [],
  scripts: false,
  collateral: 0,
  totalCollateral: null,
  collateralRisk: null,
  otherFields: [],
  governance: false,
  isValid: true,
  metadata: false,
  donation: null,
  signing: { accounts: [0], partial: false, missing: false },
  names: { [DRIP]: { name: 'DRIP', decimals: 0 }, [ATLAS]: { name: 'ATLAS', decimals: 0 } },
  ...over,
});
const back = (lovelace, extra = {}) => ({ address: ME, assets: { lovelace: String(lovelace), ...extra }, yours: true, account: 0 });
const tx = (f, extra = {}) => ({ kind: 'signTx', origin: ORIGIN, wallet, account, facts: facts(f), ...extra });

const message = (purpose, headline, domain = SITE) => [
  `${domain}${headline}`,
  '',
  "Signing proves you hold this wallet's key. It is not a transaction: it moves no funds and costs no fee.",
  '',
  `Domain: ${domain}`,
  'Network: Preprod',
  `Purpose: ${purpose}`,
  `Nonce: ${'5c'.repeat(32)}`,
  'Issued At: 2026-12-24T11:59:00.000Z',
  'Expires At: 2026-12-24T12:09:00.000Z',
].join('\n');
const sign = (text, kind = 'text') => ({ kind: 'signData', origin: ORIGIN, wallet, account, address: STAKE, payload: { kind, text } });

/** name -> the request as the wallet's service holds it (what lib/explain.js is given). */
export const REQUESTS = {
  connect: { kind: 'connect', origin: ORIGIN, wallet, account, networkName: 'Preprod', wantsKeys: false },
  'connect-share-keys': { kind: 'connect', origin: ORIGIN, wallet, account, networkName: 'Preprod', wantsKeys: true },
  'share-account-keys': { kind: 'accountKeys', origin: ORIGIN, wallet, accounts: [{ index: 0, stakeAddress: STAKE }, { index: 1, stakeAddress: STAKE_OTHER, usedBefore: true }, { index: 2, stakeAddress: STAKE, next: true }] },
  'sign-in': sign(message('login', ' wants you to sign in with your Cardano wallet.')),
  'link-wallet': sign(message('link', ' wants you to link your Cardano wallet to your account.')),
  'proof-of-holding': sign(message('proof-of-holding', ' wants you to prove that you hold this Cardano wallet.')),
  'sign-in-other-site': sign(message('login', ' wants you to sign in with your Cardano wallet.', 'bank.example')),
  'sign-message': sign('I agree to the terms of the Drip Coffee loyalty club.'),
  'sign-message-hidden-characters': sign('Pay nothing‮000,1 ADA‬ to continue'),
  'sign-data-not-text': sign('a16568656c6c6fd87980ff00'.repeat(6), 'hex'),
  pay: tx({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }, { said: { payee: { name: '@ben', address: BEN } } }),
  'pay-tokens': tx({
    inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '7079420000', [DRIP]: '800', [ATLAS]: '1' } },
    outputs: [{ address: BEN, assets: { lovelace: '1200000', [DRIP]: '500', [ATLAS]: '1' }, yours: false }, back(7078050000n, { [DRIP]: '300' })],
  }),
  'pay-several-accounts': tx({
    inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '9730340000' } },
    outputs: [{ address: BEN, assets: { lovelace: '8000000000' }, yours: false }, back(1730170000n)],
    signing: { accounts: [0, 1, 2], paidAccount: 2, paidAccounts: [2], passedAccounts: [], partial: false, missing: false },
  }),
  'pay-several-people': tx({ outputs: [{ address: BEN, assets: { lovelace: '5000000' }, yours: false }, { address: OTHER, assets: { lovelace: '7000000' }, yours: false }, back(7067250000n)] }),
  mint: tx({ mint: [{ unit: DRIP, quantity: '1000' }], outputs: [back(7079250000n, { [DRIP]: '1000' })] }),
  burn: tx({ inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '7079420000', [DRIP]: '800' } }, mint: [{ unit: DRIP, quantity: '-200' }], outputs: [back(7079250000n, { [DRIP]: '600' })] }),
  'stake-delegate': tx({ certs: [{ type: 'stakeRegistration', own: true, stakeAddress: STAKE, deposit: '2000000' }, { type: 'stakeDelegation', own: true, stakeAddress: STAKE, poolId: POOL }], outputs: [back(7077250000n)] }),
  'stake-change-pool': tx({ certs: [{ type: 'stakeDelegation', own: true, stakeAddress: STAKE, poolId: POOL }], outputs: [back(7079250000n)] }),
  'stake-take-rewards': tx({ withdrawals: [{ own: true, amount: '2050000', rewardAddress: STAKE }], outputs: [back(7081300000n)] }),
  'stake-stop': tx({ certs: [{ type: 'stakeDeregistration', own: true, stakeAddress: STAKE, refund: '2000000' }], outputs: [back(7081250000n)] }),
  'contract-open': tx({ outputs: [{ address: CONTRACT, assets: { lovelace: '40000000' }, yours: false, contract: true, datum: true }, back(7039250000n)] }),
  'contract-step': tx({
    fee: '300000',
    scripts: true,
    collateral: 1,
    totalCollateral: '5000000',
    collateralRisk: { assets: { lovelace: '5000000' }, unknown: 0, yours: 1, returnYours: true },
    inputs: { others: 0, contract: 1, unknown: 0, yoursAssets: { lovelace: '50000000' } },
    outputs: [{ address: BEN, assets: { lovelace: '40000000' }, yours: false }, back(49700000n)],
  }),
  'contract-step-large-collateral': tx({
    fee: '300000',
    scripts: true,
    collateral: 1,
    totalCollateral: null,
    collateralRisk: { assets: { lovelace: '50000000', [DRIP]: '300' }, unknown: 0, yours: 1, returnYours: false },
    inputs: { others: 0, contract: 1, unknown: 0, yoursAssets: { lovelace: '50000000' } },
    outputs: [{ address: BEN, assets: { lovelace: '40000000' }, yours: false }, back(49700000n)],
  }),
  'shared-transaction': tx({
    inputs: { others: 2, contract: 0, unknown: 0, yoursAssets: { lovelace: '100000000' } },
    outputs: [{ address: OTHER, assets: { lovelace: '250000000' }, yours: false }, back(49830000n)],
    signing: { accounts: [0], partial: true, missing: true },
    metadata: true,
  }),
  'token-named-ada': tx({
    inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '7079420000' } },
    outputs: [{ address: BEN, assets: { lovelace: '1200000' }, yours: false }, back(7078050000n, { [FAKE_ADA]: '25000' })],
    names: { [FAKE_ADA]: { name: 'ADA', decimals: 0 } },
  }),
  'partly-read': tx({ otherFields: [23, 24], governance: true, outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }),
  'cannot-read': tx({ readable: false, raw: '84a400818258203b40265111d8bb3c3c608d95b3a0bf83461ace32d79336579a1939b3aad1c0b700018182583900'.repeat(5), reason: 'the body is not a map' }),
  'unknown-kind': { kind: 'rotateKeys', origin: ORIGIN, wallet },
  'long-origin': { kind: 'connect', origin: 'https://cardafin.io.account-security-check.long-subdomain.attacker.example', wallet, account, networkName: 'Preprod', wantsKeys: false },
  // ---- what version 1.1.0 added to the windows ----
  // Connect as the service asks it now: what is known of the site's name, what it may do, an account of its own.
  'connect-first-time': connectNow(ORIGIN, { known: [] }),
  'connect-known-site': connectNow(ORIGIN, { known: [ORIGIN], seen: { [ORIGIN]: NOW - 86_400_000 }, wantsKeys: true }),
  // cardafin's own site: "Private payments" is on already; any other site that asks for keys has it among "More choices", off.
  'connect-cardafin-private-payments': connectNow('https://cardafin.com', { known: [], wantsKeys: true, ownSite: true }),
  'connect-lookalike': connectNow('https://cardafln.com', { known: [] }),
  'connect-other-alphabet': connectNow('https://xn--mnswap-9va.org', { known: ['https://minswap.org'] }),
  'connect-watch-only': connectNow(ORIGIN, { known: [], canFresh: false, watch: true }),
  // A site's daily limit: under it, and over it (not signed at all).
  'pay-under-daily-limit': tx({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }, { limit: { limit: '100000000', spent: '40000000', after: '65170000', over: false } }),
  'pay-over-daily-limit': tx({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }, { limit: { limit: '50000000', spent: '40000000', after: '65170000', over: true } }),
  // A payment that spends coins of two addresses nothing tied together before.
  'pay-links-addresses': tx({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)], links: linksOf([ME, PRIVATE]) }),
  // CIP-103: several transactions in one window.
  'sign-several': { kind: 'signTxs', origin: ORIGIN, wallet, account, txs: [
    { facts: facts({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }) },
    { facts: facts({ inputs: { others: 0, contract: 0, unknown: 0, yoursAssets: { lovelace: '7079420000', [DRIP]: '800' } }, outputs: [{ address: OTHER, assets: { lovelace: '1200000', [DRIP]: '500' }, yours: false }, back(7078050000n, { [DRIP]: '300' })] }) },
    { facts: facts({ certs: [{ type: 'stakeDelegation', own: true, stakeAddress: STAKE, poolId: POOL }], outputs: [back(7079250000n)] }) },
  ] },
  'sign-several-one-unreadable': { kind: 'signTxs', origin: ORIGIN, wallet, account, txs: [
    { facts: facts({ outputs: [{ address: BEN, assets: { lovelace: '25000000' }, yours: false }, back(7054250000n)] }) },
    { facts: facts({ readable: false, raw: '84a400818258203b40265111d8bb3c3c608d95b3a0bf83461ace32d79336579a1939b3aad1c0b700018182583900'.repeat(3), reason: 'the body is not a map' }) },
  ] },
  unlock: { kind: 'unlock', origin: ORIGIN },
};

/** A connect request with what lib/origins.js says of the site's name, as lib/service.js `enable` builds it. */
function connectNow(origin, { known = [], seen = {}, wantsKeys = false, canFresh = true, watch = false, ownSite = false } = {}) {
  return { kind: 'connect', origin, wallet, account, networkName: 'Preprod', wantsKeys, site: assessSite(origin, { known, seen }), canFresh, canInbox: wantsKeys && canFresh, ownSite, watch };
}

/** What `approval` answers for a request, unlocked: the request's public fields and the view from lib/explain.js. */
export function approvalOf(name, over = {}) {
  const request = REQUESTS[name];
  if (!request) throw new Error(`no fixture called ${name}`);
  return { id: name, kind: request.kind, origin: request.origin, status: 'unlocked', networkName: 'Preprod', testNetwork: true, readyAfterMs: 600, unlockNotBefore: null, locked: false, view: explain(request, NOW), ...over };
}

/** The same request while the wallet is locked: the site and nothing else. */
export function lockedApproval(name, over = {}) {
  const request = REQUESTS[name];
  return { id: name, kind: request.kind, origin: request.origin, status: 'locked', networkName: 'Preprod', testNetwork: true, readyAfterMs: 600, unlockNotBefore: null, locked: true, ...over };
}
