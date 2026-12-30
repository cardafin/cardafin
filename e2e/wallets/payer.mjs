// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Somebody else, without a browser: a profile on the dev console holding one
// of the test wallets, who pays people through cardafin's own API the way
// the Send page does (quote, sign, submit). The journeys use it for "someone
// pays you": the payer is not the point, where the money lands is.
//
// The keys are the test wallets' throwaway ones; the signature is real.

import { analyseTx } from '../../extension/lib/cip30.js';
import { inspectTx } from '../../extension/vendor/core/tx.js';
import { mnemonicToEntropy } from '../../extension/vendor/keys/bip39.js';
import { fromHex, toHex } from '../../extension/vendor/keys/bytes.js';
import { encode as encodeCbor } from '../../extension/vendor/keys/cbor.js';
import { createHdWallet } from '../../extension/vendor/keys/cip30.js';
import { signExtended } from '../../extension/vendor/keys/ed25519.js';
import { hdAccount, ROLE } from '../../extension/vendor/keys/hd.js';
import { TEST_WALLETS } from '../../extension/vendor/keys/test-wallets.js';

const CODE = '111111';

/**
 * @param {string} base the dev console
 * @param {{ walletId: string, email: string, username: string }} who
 */
export async function createPayer(base, { walletId, email, username }) {
  const entropy = await mnemonicToEntropy(TEST_WALLETS.find((t) => t.id === walletId).mnemonic);
  let cookie = '';
  const call = async (path, body) => {
    const res = await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(cookie ? { cookie } : {}), origin: base },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith('cardafin_session=')) cookie = c.split(';')[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`${path}: ${data.error?.code ?? res.status} ${data.error?.message ?? ''}`), { code: data.error?.code, details: data.error?.details });
    return data;
  };

  // Sign in by email, link the wallet with its stake key, share its first account's key, take a username.
  const domain = new URL(base).host;
  await call('/v1/sessions/email/start', { email });
  await call('/v1/sessions/email/verify', { email, code: CODE });
  const wallet = await createHdWallet(entropy, 0, 0);
  const account = await hdAccount(entropy, 0);
  const challenge = await call('/v1/identity/challenge', { domain, purpose: 'link' });
  const signature = await wallet.signData(wallet.rewardAddressHex, Buffer.from(challenge.message, 'utf8').toString('hex'));
  await call('/v1/sessions/link/wallet', { nonce: challenge.nonce, domain, signature, label: 'Cardafin Web Wallet' });
  await call('/v1/accounts/wallets/connect', { rewardAddress: wallet.rewardAddress, walletName: 'Payer', walletApp: 'Cardafin Web Wallet', accounts: [{ index: 0, publicKeyHex: account.publicKeyHex }] });
  await call('/v1/profiles/username', { username });

  // Every key of that account a coin may sit behind, by its hash.
  const keys = new Map();
  for (const role of [ROLE.external, ROLE.internal]) {
    for (let i = 0; i < 120; i += 1) {
      const key = await account.key(role, i);
      keys.set(toHex(key.keyHash), key);
    }
  }

  return {
    username,
    call,
    /**
     * Pay `to` ({ username } | { email } | { address }) some ADA. Returns
     * `{ txHash, address, oneTime }`: the transaction, and where the money
     * landed (the first output of the transaction cardafin built).
     */
    async pay(to, ada) {
      const quote = await call('/v1/accounts/send/quote', { to, amounts: { lovelace: String(BigInt(Math.round(ada * 1_000_000))) }, payFrom: wallet.rewardAddress });
      const shape = analyseTx(quote.txHex);
      const witnesses = [];
      for (const hash of shape.requiredSigners) {
        const key = keys.get(hash);
        if (!key) throw new Error(`the payer holds no key ${hash}`);
        witnesses.push([key.publicKey, await signExtended(key.extended, fromHex(shape.hash))]);
      }
      const { txHash } = await call('/v1/accounts/send/submit', { id: quote.id, witnessSetHex: toHex(encodeCbor(new Map([[0, witnesses]]))) });
      const built = inspectTx(fromHex(quote.txHex));
      return { txHash, oneTime: quote.summary.to.oneTime, address: built.value.outputs[0].address };
    },
  };
}
