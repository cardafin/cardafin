// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Eternl, as a page meets it. From Eternl 2.3.5 for Chrome (extension
// kmhcihpebfmpgmihbkipmjlmmioameka): its injected script app/dom.js, and what
// the real extension answered when driven (e2e/wallets/real-eternl.mjs; the
// captured answers are kept in .tools/wallets/captures/eternl-run.json).
//
// What makes Eternl different from our own wallet, and so what this is strict
// about:
//   * it is `window.cardano.eternl`, named "eternl", apiVersion "0.1.0";
//   * enable({ extensions }) builds the API from the extensions asked for:
//     CIP-30 always, and `cip95`, `cip103`, `cip104`, `cip142` only when
//     named. An extension it has no API for makes enable() throw
//     InternalError "extension missing: …", after the person said yes;
//   * the account key is at `api.cip104.getAccountPub()`, never under
//     `experimental`;
//   * what a site was granted is remembered: a later enable() that asks for
//     an extension not yet granted opens the connect window again;
//     `api.getExtensions()` lists everything granted to the site ([{cip:30}]
//     after a plain connection, [{cip:30},{cip:104}] once CIP-104 was
//     granted), also on an API object that was built without `cip104`;
//   * it adds { cip: 30 } to the caller's own list of extensions;
//   * errors are Error subclasses (ApiError, DataSignError, TxSignError,
//     TxSendError, PaginateError) with `code` and `info`; their `name` stays
//     "Error";
//   * getUtxos(amount) answers undefined, not null, when it cannot cover it;
//   * getUsedAddresses() is an empty list until the account has been paid;
//     its first address is in getUnusedAddresses() until then;
//   * its connect window gives up after about 30 seconds if nobody answers;
//   * signTx() looks up every input on Eternl's own servers before anything
//     is shown: one they do not know ends it with TxSignError -2
//     "ErrorSignTx.txCborInvalid;Could not resolve transaction input UTxOs: …"
//     (`ctl.knowsEveryInput = false`; the journeys leave it true, or nothing
//     on the dev console's network could be signed);
//   * a Ledger account signs blake2b-224 of a message (`hashed: true`).

import { decodeValue } from '../../extension/lib/cip30.js';
import { StandInError } from './standin.mjs';

// Not Eternl's own picture (that is a 256px PNG): a small one of the same kind of thing, a data: image.
const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PHJlY3Qgd2lkdGg9IjI0IiBoZWlnaHQ9IjI0IiBmaWxsPSIjMWMyMDI2Ii8+PHBhdGggZD0iTTYgN2gxMk02IDEyaDlNNiAxN2gxMiIgc3Ryb2tlPSIjZjViOTQyIiBzdHJva2Utd2lkdGg9IjIuNCIvPjwvc3ZnPg==';

const api = (code, info) => new StandInError('api', code, info);

const CIP30 = [
  'getExtensions', 'getNetworkId', 'getUsedAddresses', 'getUnusedAddresses', 'getRewardAddresses', 'getChangeAddress', 'getBalance', 'getUtxos', 'signTx', 'signData', 'submitTx', 'getCollateral',
  { namespace: 'experimental', methods: ['getCollateral', 'getLockedUtxos', 'signTxs', 'syncAccount', 'getForcedUnusedAddresses', 'getConnectedNetworkId'] },
];

export const eternl = {
  id: 'eternl',
  label: 'Eternl',
  /** Eternl shares the account's public key with a site that asks for CIP-104. */
  sharesAccountKey: true,
  /** Accounts on a Ledger can sit behind it. */
  hardware: ['ledger'],

  words: { notAuthorised: 'no account set' },

  page: {
    key: 'eternl',
    name: 'eternl',
    apiVersion: '0.1.0',
    icon: ICON,
    supportedExtensions: [30, 95, 103, 104, 142],
    isEnabled: 'asks-wallet',
    enable: 'builds-from-extensions',
    frozen: false,
    experimentalInitial: { appVersion: { major: 2, minor: 3, patch: 5, build: 0 } },
    extensionApis: {
      30: CIP30,
      95: [{ namespace: 'cip95', methods: ['getPubDRepKey', 'getRegisteredPubStakeKeys', 'getUnregisteredPubStakeKeys', 'signTx', 'signData'] }],
      103: [{ namespace: 'cip103', methods: ['signTxs'] }],
      104: [{ namespace: 'cip104', methods: ['getAccountPub'] }],
      142: [{ namespace: 'cip142', methods: ['getNetworkMagic'] }],
    },
    errors: {
      api: { className: 'ApiError' },
      data: { className: 'DataSignError' },
      tx: { className: 'TxSignError' },
      send: { className: 'TxSendError' },
      paginate: { className: 'PaginateError', info: true },
    },
  },

  methods(core) {
    const { ctl } = core;
    // The personality these methods belong to: this one, or one built on it (generic.mjs).
    const self = this;

    /** Eternl always pages (page 0, no limit, by default); past the end is a PaginateError. */
    const paginate = (items, page) => {
      // Nothing to page through: any page of an empty list is an empty list (the real wallet answered [] for page 9).
      if (items.length === 0) return [];
      const p = page ?? { page: 0, limit: Number.MAX_SAFE_INTEGER };
      const maxSize = Math.max(1, Math.ceil(items.length / p.limit));
      if (p.page >= maxSize) throw new StandInError('paginate', undefined, 'page out of range', { maxSize });
      return items.slice(p.page * p.limit, (p.page + 1) * p.limit);
    };

    const read = (fn) => async (origin, ...args) => {
      core.requireAccess(origin);
      return fn(...args);
    };

    const signTx = async (origin, txHex, partialSign = false) => {
      core.requireAccess(origin);
      if (!txHex) throw api(-1, 'txList missing');
      let found;
      try {
        found = await core.witnessesFor(txHex);
      } catch (error) {
        throw new StandInError('tx', 1, String(error?.info ?? error?.message ?? 'the transaction does not decode'));
      }
      // Eternl looks up every input on its own servers first. One they do not know (the real wallet on Preprod,
      // handed a payment on the dev console's network): its window opens and closes by itself, and this is thrown.
      if (ctl.knowsEveryInput === false) {
        ctl.windows.push({ kind: 'signTx', answer: 'closed by itself', origin, txHash: found.hash, partialSign });
        const input = found.shape?.inputs?.[0];
        throw new StandInError('tx', -2, `ErrorSignTx.txCborInvalid;Could not resolve transaction input UTxOs: ${input ? `${input.txHash}#${input.outputIndex}` : `${'0'.repeat(64)}#0`}`);
      }
      if (found.witnesses.length === 0 || (found.missing > 0 && !partialSign)) throw new StandInError('tx', 1, 'missing signing keys');
      await core.ask('signTx', { origin, txHash: found.hash, partialSign }, () => new StandInError('tx', 2, 'user declined to sign tx'));
      return core.encodeWitnessSet(found.witnesses, { tag258: self.witnessTag258 });
    };

    return {
      isEnabled: async (origin) => core.authorised(origin),

      /** The window asks which account the site gets; the site is remembered after a yes. */
      async enable(origin, options) {
        if (ctl.empty) throw api(-3, 'no account set');
        // What a site was granted is remembered with the site. Asking for an extension it was not granted
        // (CIP-104 after a plain connection, say) opens the window again, to ask for that; asking for less, or
        // for nothing, opens none. Seen with the real wallet (2.3.5.0, 24 Dec 2026).
        ctl.granted ??= new Map();
        const wanted = [30, ...(options?.extensions ?? []).map((e) => Number(e?.cip))].filter((cip, i, all) => all.indexOf(cip) === i);
        const have = core.authorised(origin) ? ctl.granted.get(origin) ?? [30] : null;
        if (have && wanted.every((cip) => have.includes(cip))) return true;
        // 'timeout': the window was left unanswered (about 30 seconds in the real wallet; not waited out here).
        // Code and words as the real wallet gave them (2.3.5.0, 24 Dec 2026: after 30.2 s, with its window still open).
        // 'nothing': not Eternl's; a wallet built on this one (generic.mjs) that answers a no with null.
        await core.ask('connect', { origin }, (answer) => (answer === 'timeout' ? api(-2, 'Eternl API bridge request timed out') : answer === 'nothing' ? new StandInError('nothing', undefined, '') : api(-3, 'user canceled connection')));
        ctl.authorised.add(origin);
        ctl.granted.set(origin, [...(have ?? []), ...wanted].filter((cip, i, all) => all.indexOf(cip) === i));
        return true;
      },

      // Everything this site was ever granted, whatever this enable() asked for: after a connection that asked
      // for CIP-104, a plain enable() gives an API with no `cip104` whose getExtensions() still lists 104.
      getExtensions: async (origin) => {
        core.requireAccess(origin);
        return (ctl.granted?.get(origin) ?? [30]).map((cip) => ({ cip }));
      },
      getNetworkId: read(async () => ctl.networkId),
      getNetworkMagic: read(async () => (ctl.networkId === 1 ? 764824073 : 1)),
      getConnectedNetworkId: read(async () => ctl.networkId),
      syncAccount: read(async () => true),
      getLockedUtxos: read(async () => []),

      // An account nobody has paid yet has no used address: an empty list. Its first address is then the unused one.
      getUsedAddresses: read(async (page) => paginate((await core.usedAddresses()).map((a) => core.addressHex(a)), page)),
      getUnusedAddresses: read(async () => {
        const v = await core.view();
        return (await core.usedAddresses()).includes(v.firstBech32) ? [] : [core.hex(v.first)];
      }),
      getForcedUnusedAddresses: read(async () => {
        const v = await core.view();
        return (await core.usedAddresses()).includes(v.firstBech32) ? [] : [core.hex(v.first)];
      }),
      getChangeAddress: read(async () => core.hex((await core.view()).first)),
      getRewardAddresses: read(async () => [core.hex((await core.view()).reward)]),

      getBalance: read(async () => {
        const total = { lovelace: 0n };
        for (const u of await core.utxos()) for (const [unit, q] of Object.entries(u.assets)) total[unit] = (total[unit] ?? 0n) + BigInt(q);
        return core.encodeValue(total, (await core.view()).firstBech32);
      }),

      /** All of them; or enough for `amount`; or undefined (not CIP-30's null) when it cannot be covered. */
      getUtxos: read(async (amount, page) => {
        if (amount && typeof amount !== 'string') throw api(-1, `invalid amount type: ${typeof amount}`);
        const all = await core.utxos();
        if (!amount) return paginate(all.map(core.encodeUtxo), page);
        let wanted;
        try {
          wanted = decodeValue(amount);
        } catch {
          return undefined;
        }
        const picked = core.selectUtxos(all, wanted);
        return picked ? paginate(picked.map(core.encodeUtxo), page) : undefined;
      }),

      getCollateral: read(async () => []),

      /** CIP-104: the account public key, 64 bytes (public key ‖ chain code), hex. */
      getAccountPub: read(async () => (await core.view()).accountPublicKeyHex),

      getPubDRepKey: read(async () => { throw api(-2, 'not part of this stand-in'); }),
      getRegisteredPubStakeKeys: read(async () => [core.hex((await core.view()).stake.publicKey)]),
      getUnregisteredPubStakeKeys: read(async () => []),

      /** CIP-8, by the stake key or a payment key; the address in hex or bech32. The spending password is asked in its window. */
      async signData(origin, address, payloadHex) {
        core.requireAccess(origin);
        if (!address || typeof payloadHex !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(payloadHex)) throw new StandInError('data', 4, 'invalid format');
        if (!(await core.keyFor(address))) throw new StandInError('data', 1, 'address not owned by account');
        await core.ask('signData', { origin, address, payloadHex }, () => new StandInError('data', 3, 'user declined to sign data'));
        const signed = await core.coseSign(address, payloadHex, self.cose);
        return { signature: signed.signature, key: signed.key };
      },

      signTx,
      /** CIP-103: several at once, each { cbor, partialSign }. */
      async signTxs(origin, list) {
        if (!Array.isArray(list) || list.length === 0) throw api(-1, 'txList missing');
        const out = [];
        for (const item of list) out.push(await signTx(origin, item?.cbor, item?.partialSign));
        return out;
      },

      async submitTx(origin, txHex) {
        core.requireAccess(origin);
        try {
          return await core.provider.submit(txHex);
        } catch (error) {
          throw new StandInError('send', 2, String(error?.message ?? error));
        }
      },
    };
  },

  /** How Eternl lays out a CIP-8 signature. */
  cose: { tagged: false, protected: ['alg', 'address'], hashed: false, key: ['kty', 'alg', 'crv', 'x'] },
  /** The real wallet's witness sets were plain arrays in every capture (a1 00 81…), also for a transaction written with tag 258. */
  witnessTag258: false,
};
