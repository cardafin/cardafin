// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Lace, as a page meets it. From Lace 2.5.3 for Chrome (extension
// gafhhkghbfjjkeiendhlofajokpaflmk): its injected script, and what the real
// extension answered when driven (e2e/wallets/real-lace.mjs; the captured
// answers are kept in .tools/wallets/captures/lace.json and lace-journey.json).
//
// What makes Lace different from our own wallet, and so what this is strict
// about:
//   * it is `window.cardano.lace`, named "lace", apiVersion "0.1.0", frozen;
//   * enable() ignores whatever it is passed: no extension is negotiated,
//     and there is no CIP-104, so no account key ever reaches a site;
//   * isEnabled() is false on every fresh page until enable() succeeds there,
//     though the wallet itself remembers the site and opens no window;
//   * supportedExtensions is [{cip:95},{cip:142}], whose methods sit on the
//     API under `cip95` and `cip142`; `experimental` has getCollateral only;
//   * errors are Error subclasses named APIError, DataSignError, TxSignError,
//     TxSendError and PaginateError, carrying `code` and `info`;
//   * a witness set comes back with its list as a plain array (no CBOR tag
//     258), for a transaction whose own sets are plain arrays;
//   * one address per account: used, unused and change are the same one, and
//     both lists hold it from the start, before anything was ever paid to it;
//   * its connect window does not give up by itself (left open 40 seconds,
//     nothing came back); closed without an answer, enable() is refused like
//     a no (APIError -3);
//   * for about a second after the person declines the connect window, every
//     enable() is refused at once (about 50 ms), with no window, on that
//     page and on a reloaded one alike; after that it asks again, with no
//     reload needed (measured: .tools/wallets/captures/lace-declines.json);
//   * signTx(tx, false) is refused (TxSignError 1) whenever Lace cannot find
//     every input in its own view of the chain, which lags; signTx(tx, true)
//     signs with the keys it has. A payment went through only that way;
//   * a Ledger account signs blake2b-224 of a message (`hashed: true`); a
//     Trezor account cannot sign a message at all.

import { StandInError } from './standin.mjs';

const ICON = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTEiIGZpbGw9IiNmZjkyZTEiLz48Y2lyY2xlIGN4PSIxMiIgY3k9IjEyIiByPSI1IiBmaWxsPSIjZmRjMzAwIi8+PC9zdmc+';

const api = (code, info) => new StandInError('api', code, info);

export const lace = {
  id: 'lace',
  label: 'Lace',
  /** Lace shares no account key: a site knows an account by its stake address alone. */
  sharesAccountKey: false,
  /** Lace locks; a site that connects while it is locked makes it ask for the password first. */
  locks: true,
  /** Accounts on a Ledger or a Trezor can sit behind it. */
  hardware: ['ledger', 'trezor'],

  words: { notAuthorised: 'Access to wallet API denied' },

  page: {
    key: 'lace',
    name: 'lace',
    apiVersion: '0.1.0',
    icon: ICON,
    supportedExtensions: [95, 142],
    isEnabled: 'this-page',
    enable: 'ignores-options',
    /** After a declined connect window it refuses without asking, for about this long (see enable below). */
    refusesAfterDeclineMs: 1000,
    frozen: true,
    api: [
      'getNetworkId', 'getUtxos', 'getCollateral', 'getBalance', 'getUsedAddresses', 'getUnusedAddresses', 'getChangeAddress', 'getRewardAddresses', 'getExtensions', 'signTx', 'signData', 'submitTx',
      { namespace: 'cip95', methods: ['getPubDRepKey', 'getRegisteredPubStakeKeys', 'getUnregisteredPubStakeKeys', 'signData'] },
      { namespace: 'cip142', methods: ['getNetworkMagic'] },
      { namespace: 'experimental', methods: ['getCollateral'] },
    ],
    errors: {
      api: { className: 'APIError', name: 'APIError' },
      data: { className: 'DataSignError', name: 'DataSignError' },
      tx: { className: 'TxSignError', name: 'TxSignError' },
      send: { className: 'TxSendError', name: 'TxSendError' },
      paginate: { className: 'PaginateError', name: 'PaginateError', message: 'Paginate request out of range; maxSize: {maxSize}' },
    },
  },

  methods(core) {
    const { ctl } = core;
    // Lace's own view of the chain is behind the site's: it cannot vouch for every input.
    ctl.resolvesEveryInput ??= false;

    /** CIP-30 Paginate: a slice; past the end, PaginateError with the number of pages. */
    const paginate = (items, page) => {
      if (page === undefined || page === null) return items;
      const maxSize = Math.ceil(items.length / page.limit);
      if (page.page > 0 && page.page >= maxSize) throw new StandInError('paginate', undefined, 'page out of range', { maxSize });
      return items.slice(page.page * page.limit, (page.page + 1) * page.limit);
    };

    const read = (fn) => async (origin, ...args) => {
      core.requireAccess(origin);
      return fn(...args);
    };

    return {
      /** The person is asked once per site; after that Lace answers without a window. Locked: it asks to be unlocked first. */
      async enable(origin) {
        if (ctl.empty) throw api(-2, 'No Cardano wallet available. Please create or restore a wallet first.');
        if (ctl.locked) {
          await core.ask('unlock', { origin }, () => api(-3, 'Access to wallet API denied'));
          ctl.locked = false;
        }
        if (core.authorised(origin)) return true;
        // Just declined: refused at once, with no window. This is the wallet's state, not the page's: a reload changes nothing.
        if (Date.now() < (ctl.refusingUntil ?? 0)) {
          ctl.refusedAtOnce = (ctl.refusedAtOnce ?? 0) + 1;
          throw api(-3, 'Access to wallet API denied');
        }
        try {
          await core.ask('connect', { origin }, () => api(-3, 'Access to wallet API denied'));
        } catch (error) {
          ctl.refusingUntil = Date.now() + lace.page.refusesAfterDeclineMs;
          throw error;
        }
        ctl.authorised.add(origin);
        return true;
      },

      getExtensions: read(async () => [{ cip: 95 }, { cip: 142 }]),
      getNetworkId: read(async () => ctl.networkId),
      getNetworkMagic: read(async () => (ctl.networkId === 1 ? 764824073 : 1)),

      // One address per account, given as used and as unused alike, paid to or not (the real wallet, never
      // paid on its network, answered with it in both lists).
      getUsedAddresses: read(async (page) => paginate([core.hex((await core.view()).first)], page)),
      getUnusedAddresses: read(async () => [core.hex((await core.view()).first)]),
      getChangeAddress: read(async () => core.hex((await core.view()).first)),
      getRewardAddresses: read(async () => [core.hex((await core.view()).reward)]),

      getBalance: read(async () => {
        const total = { lovelace: 0n };
        for (const u of await core.utxos()) for (const [unit, q] of Object.entries(u.assets)) total[unit] = (total[unit] ?? 0n) + BigInt(q);
        return core.encodeValue(total, (await core.view()).firstBech32);
      }),

      /** All of them; or enough for `amount`, or null when the wallet cannot cover it (CIP-30). */
      getUtxos: read(async (amount, page) => {
        const all = await core.utxos();
        if (amount === undefined || amount === null) return paginate(all.map(core.encodeUtxo), page);
        const { decodeValue } = await import('../../extension/lib/cip30.js');
        const picked = core.selectUtxos(all, decodeValue(amount));
        return picked ? paginate(picked.map(core.encodeUtxo), page) : null;
      }),

      /** Lace keeps no collateral aside unless the person set one: none here. */
      getCollateral: read(async () => []),

      getPubDRepKey: read(async () => { throw api(-2, 'not part of this stand-in'); }),
      getRegisteredPubStakeKeys: read(async () => [core.hex((await core.view()).stake.publicKey)]),
      getUnregisteredPubStakeKeys: read(async () => []),

      /** CIP-8, by the stake key or a payment key; the address in hex or bech32. */
      async signData(origin, address, payloadHex) {
        core.requireAccess(origin);
        if (typeof payloadHex !== 'string' || !/^([0-9a-fA-F]{2})*$/.test(payloadHex)) throw new StandInError('data', 1, 'the payload is not hex');
        if (!(await core.keyFor(address))) throw new StandInError('data', 1, 'Unknown address');
        // The words are this stand-in's guess at a "not supported" answer; the real one is still to be captured.
        if (ctl.device === 'trezor') throw new StandInError('data', 1, 'Trezor does not support message signing');
        await core.ask('signData', { origin, address, payloadHex }, () => new StandInError('data', 3, 'user declined signing'));
        const signed = await core.coseSign(address, payloadHex, lace.cose);
        return { signature: signed.signature, key: signed.key };
      },

      /** Only its own witnesses, as a witness set. Keys it lacks are an error unless `partialSign`. */
      async signTx(origin, txHex, partialSign = false) {
        core.requireAccess(origin);
        let found;
        try {
          found = await core.witnessesFor(txHex);
        } catch (error) {
          throw api(-1, String(error?.info ?? error?.message ?? 'the transaction does not decode'));
        }
        // The strict form is refused at once, with no window. Asked to sign what it can and holding none of the
        // keys, the real wallet opened its window and then answered with the second sentence (lace.json, signTx).
        if ((found.missing > 0 || !ctl.resolvesEveryInput) && !partialSign) {
          throw new StandInError('tx', 1, 'The wallet does not have the secret key associated with some of the inputs or certificates.');
        }
        if (found.witnesses.length === 0) {
          ctl.windows.push({ kind: 'signTx', answer: 'refused by the wallet', origin, txHash: found.hash, partialSign });
          throw new StandInError('tx', 1, 'The wallet does not have the secret key associated with any of the inputs and certificates.');
        }
        await core.ask('signTx', { origin, txHash: found.hash, partialSign }, () => new StandInError('tx', 2, 'user declined signing tx'));
        return core.encodeWitnessSet(found.witnesses, { tag258: false });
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

  /** How Lace lays out a CIP-8 signature. */
  cose: { tagged: false, protected: ['alg', 'kid', 'address'], hashed: false, key: ['kty', 'kid', 'alg', 'crv', 'x'] },
};
