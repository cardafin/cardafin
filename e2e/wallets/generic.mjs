// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A wallet nobody has heard of. Not a copy of any real one: it is what the
// CIP-30 text alone describes, with the ways the other wallets on the market
// were read to differ from Lace and Eternl (their injected scripts: Begin
// 2.6.3, GeroWallet 2.8.4, Typhon 3.2.38, SecondFi/Yoroi 10.4.35; NuFi and
// VESPR reach the site the same way). So the site is seen to work with a
// wallet that is on no list of ours.
//
// What it is strict about, and how it differs from the Lace and Eternl
// stand-ins:
//   * it is `window.cardano.tomorrow`, named "tomorrow": a name in no table;
//   * no extensions at all: no `supportedExtensions`, no account key, and
//     enable() takes no notice of what it is passed;
//   * its API has no `getExtensions` (Begin's has none either);
//   * its picture is an SVG written out in the address, percent-encoded, not
//     base64 (as Begin's and GeroWallet's are);
//   * errors are the bare `{ code, info }` objects CIP-30 describes, not
//     Error subclasses (Typhon and GeroWallet throw those);
//   * its CIP-8 signature is a tagged COSE_Sign1 (tag 18) with no `hashed`
//     header at all, and its witness set has its list under CBOR tag 258
//     (as a Conway-era library writes a set; Lace and Eternl gave plain arrays);
//   * it makes `window.cardano` a property that cannot be written again, as
//     Typhon does: a page or wallet that assigns to it afterwards throws;
//   * isEnabled() tells the truth;
//   * `ctl.answer.connect = 'nothing'`: a no is answered with null instead of
//     an error (GeroWallet answers null, Begin an empty object);
//   * `ctl.bech32 = true`: it gives its addresses as bech32 text, not hex
//     (CIP-30 says hex; a few wallets have given bech32).

import { eternl } from './eternl.mjs';

// Percent-encoded, with no ";base64": the form Begin and GeroWallet give theirs in.
const ICON = "data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2024%2024%22%3E%3Crect%20width%3D%2224%22%20height%3D%2224%22%20fill%3D%22%230a7a5a%22%2F%3E%3Cpath%20d%3D%22M5%207h14M12%207v12%22%20stroke%3D%22%23fff%22%20stroke-width%3D%222.4%22%2F%3E%3C%2Fsvg%3E";

export const generic = {
  ...eternl,
  id: 'generic',
  label: 'Tomorrow',
  sharesAccountKey: false,
  locks: false,
  hardware: [],

  words: { notAuthorised: 'not connected' },

  page: {
    key: 'tomorrow',
    name: 'tomorrow',
    apiVersion: '1.0.0',
    icon: ICON,
    supportedExtensions: null,
    isEnabled: 'asks-wallet',
    enable: 'plain',
    frozen: false,
    plainErrors: true,
    /** `window.cardano` made unwritable, as Typhon makes it. */
    lockedCardano: true,
    api: ['getNetworkId', 'getUsedAddresses', 'getUnusedAddresses', 'getRewardAddresses', 'getChangeAddress', 'getBalance', 'getUtxos', 'getCollateral', 'signTx', 'signData', 'submitTx'],
  },

  methods(core) {
    const { ctl } = core;
    const base = eternl.methods.call(this, core);
    const read = (fn) => async (origin, ...args) => {
      core.requireAccess(origin);
      return fn(...args);
    };
    const text = async (hexOf, bech32Of) => { const v = await core.view(); return ctl.bech32 ? bech32Of(v) : core.hex(hexOf(v)); };
    return {
      ...base,
      // Hex, as CIP-30 says; or bech32 text when the test says this wallet is one of the few that give that.
      getRewardAddresses: read(async () => [await text((v) => v.reward, (v) => v.rewardBech32)]),
      getChangeAddress: read(async () => text((v) => v.first, (v) => v.firstBech32)),
      getUsedAddresses: read(async () => (ctl.bech32 ? core.usedAddresses() : (await core.usedAddresses()).map((a) => core.addressHex(a)))),
      getUnusedAddresses: read(async () => ((await core.usedAddresses()).includes((await core.view()).firstBech32) ? [] : [await text((v) => v.first, (v) => v.firstBech32)])),
    };
  },

  cose: { tagged: true, protected: ['alg', 'address'], hashed: undefined, key: ['kty', 'alg', 'crv', 'x'] },
  witnessTag258: true,
};
