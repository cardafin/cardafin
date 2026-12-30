// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Payments the wallet builds itself, so it works without any website: send
// (one or many recipients, ADA and tokens together), send everything,
// tidy up small coins, and every staking change — each as an unsigned
// transaction whose fee and min-ADA are exact to the ledger.
//
// The arithmetic is not here. `vendor/core/tx-build.js` (generated from the
// site's src/core, where it was proved against a real node) computes
// min-ADA from each output's real CBOR size and the fee from the real size
// of the transaction. This file decides WHICH coins it is given
// (lib/coins.js: out of one cluster of addresses when one can pay, so a
// payment does not tie addresses together that nothing tied before), where
// the change goes, and turns what the person typed into what the core takes.
//
//   buildPayment({ utxos, recipients, changeAddress, params, ttl, frozen, coins, sendAll, privateChange })
//   buildStaking({ utxos, changeAddress, params, ttl, frozen, account, action, poolId, drep })
//   buildSweep({ utxos, toAddress, params, ttl, frozen, coins, maxLovelace })
//   -> { txHex, hash, fee, inputs: [ref…], coins, outputs, change, minAdaAdded, deposit, refund, withdrawn, links, merged, size }
//
// Quantities in are strings or bigints of base units; out, strings.
// Errors are WalletError: INVALID (with a sentence for the person) or INSUFFICIENT_FUNDS.

import { parseAddress } from '../vendor/core/address.js';
import { bytesToHex } from '../vendor/core/assets.js';
import { SWEEP_BATCH, buildTx } from '../vendor/core/tx-build.js';
import { encodeTx, poolKeyHashOf } from '../vendor/core/tx.js';
import { decode as decodeBech32 } from '../vendor/keys/bech32.js';
import { toHex } from '../vendor/keys/bytes.js';
import { chooseCoins, linksOf, refOf } from './coins.js';
import { fail } from './storage.js';

/** The most recipients one payment may have. */
export const MAX_RECIPIENTS = 40;
/** How long a built transaction stays valid: two hours of slots. */
export const TTL_SLOTS = 7200;

const UNIT = /^[0-9a-f]{56}([0-9a-f]{2}){0,32}$/;

export function coreParams(p) {
  const n = (v, what) => {
    const x = Number(v);
    if (!Number.isFinite(x) || x < 0) throw fail('NETWORK', `The network did not say its ${what}.`);
    return x;
  };
  return { minFeeA: n(p?.minFeeA, 'fee'), minFeeB: n(p?.minFeeB, 'fee'), coinsPerUtxoByte: n(p?.coinsPerUtxoByte, 'minimum for a coin'), maxTxSize: n(p?.maxTxSize, 'size limit'), maxValSize: Number(p?.maxValSize ?? 5000) };
}

function quantity(value, what) {
  let q;
  try {
    q = typeof value === 'bigint' ? value : BigInt(String(value));
  } catch {
    throw fail('INVALID', `${what} is a whole number of base units.`);
  }
  if (q < 0n) throw fail('INVALID', `${what} cannot be less than nothing.`);
  return q;
}

/** A payment address of this network, as bech32; INVALID with why otherwise. */
export function checkPayAddress(address, networkId) {
  const parsed = parseAddress(String(address ?? '').trim());
  if (!parsed.ok) throw fail('INVALID', 'That is not a Cardano address.');
  if (parsed.value.kind === 'reward') throw fail('INVALID', 'That is a stake address. Pay to a payment address (addr…).');
  if (parsed.value.networkId !== networkId) throw fail('INVALID', 'That address is for another network.');
  return parsed.value.bech32;
}

/** What one recipient gets, as core Assets. `assets`: [{ unit, quantity }]; `lovelace` may be given by itself. */
function valueOf(recipient, i) {
  const value = {};
  if (recipient?.lovelace !== undefined && recipient.lovelace !== null && recipient.lovelace !== '') value.lovelace = quantity(recipient.lovelace, 'An amount');
  for (const a of Array.isArray(recipient?.assets) ? recipient.assets : []) {
    const unit = a?.unit === 'lovelace' ? 'lovelace' : String(a?.unit ?? '').toLowerCase();
    if (unit !== 'lovelace' && !UNIT.test(unit)) throw fail('INVALID', `Recipient ${i + 1}: that is not a token this wallet knows how to send.`);
    const q = quantity(a.quantity, 'An amount');
    if (q === 0n) continue;
    value[unit] = (value[unit] ?? 0n) + q;
  }
  for (const [unit, q] of Object.entries(value)) if (q === 0n) delete value[unit];
  return value;
}

const strings = (assets) => Object.fromEntries(Object.entries(assets ?? {}).map(([k, v]) => [k, String(v)]));

function fromCore(result) {
  if (result.ok) return result.value;
  if (result.error.code === 'INSUFFICIENT_FUNDS') return null;
  throw fail('INVALID', sentence(result.error.message));
}

const sentence = (text) => {
  const s = String(text ?? 'that cannot be built');
  return s.charAt(0).toUpperCase() + s.slice(1) + (/[.!?]$/.test(s) ? '' : '.');
};

function finish(picked, extra = {}) {
  const { built, coins } = picked;
  return {
    txHex: bytesToHex(encodeTx(built.bodyBytes, [])),
    hash: built.hash,
    fee: String(built.fee),
    inputs: coins.map(refOf),
    coins,
    outputs: built.outputs.map((o) => ({ address: o.address, assets: strings(o.assets) })),
    change: built.change.map((o) => ({ address: o.address, assets: strings(o.assets) })),
    minAdaAdded: String(built.minAdaAdded),
    deposit: String(built.deposit),
    refund: String(built.refund),
    withdrawn: String(built.withdrawn),
    size: built.size,
    links: picked.links,
    merged: picked.merged,
    ...extra,
  };
}

const NOT_ENOUGH = 'There is not enough in this account for that and its fee.';

/**
 * A payment to one or more recipients.
 *   recipients     [{ address, lovelace?, assets?: [{ unit, quantity }] }] — each gets at least the ADA a coin must carry (`minAdaAdded` says how much was added)
 *   changeAddress  where what is left goes: `(coins) => address`, so change from private coins can go to a private address
 *   coins          refs chosen by hand (coin control); left out, chosen for privacy (lib/coins.js)
 *   sendAll        everything spendable goes to the ONE recipient (who then pays the fee out of it); `coins` narrows "everything"
 */
export function buildPayment({ utxos, recipients, changeAddress, params, ttl, networkId, frozen = [], coins = null, sendAll = false }) {
  if (!Array.isArray(recipients) || recipients.length === 0) throw fail('INVALID', 'Say who to pay.');
  if (recipients.length > MAX_RECIPIENTS) throw fail('INVALID', `One payment goes to at most ${MAX_RECIPIENTS} addresses.`);
  const core = coreParams(params);
  const changeFor = typeof changeAddress === 'function' ? changeAddress : () => changeAddress;
  const frozenSet = new Set(frozen);

  if (sendAll) {
    if (recipients.length !== 1) throw fail('INVALID', 'Sending everything goes to one address.');
    const to = checkPayAddress(recipients[0].address, networkId);
    const wanted = Array.isArray(coins) ? new Set(coins) : null;
    const all = utxos.filter((u) => !frozenSet.has(refOf(u)) && (!wanted || wanted.has(refOf(u))));
    if (all.length === 0) throw fail('INSUFFICIENT_FUNDS', 'There is nothing here to send.');
    if (all.length > SWEEP_BATCH) throw fail('INVALID', `That is ${all.length} coins: more than one transaction can carry. Tidy up first (it moves ${SWEEP_BATCH} at a time), or choose the coins to send.`);
    const built = fromCore(buildTx({ utxos: all, outputs: [], changeAddress: to, params: core, spendAll: true, ...(ttl !== undefined ? { ttl } : {}) }));
    if (!built || built.change.length === 0) throw fail('INSUFFICIENT_FUNDS', 'There is too little here to send: it would all go to the fee.');
    // Everything left after the fee is the payment itself.
    const links = linksOf(all.map((u) => u.address));
    return finish({ built: { ...built, outputs: built.change, change: [] }, coins: all, links, merged: links.length > 0 }, { sendAll: true });
  }

  const outputs = recipients.map((r, i) => {
    const address = checkPayAddress(r?.address, networkId);
    const assets = valueOf(r, i);
    if (Object.keys(assets).length === 0) throw fail('INVALID', `Recipient ${i + 1}: say how much.`);
    return { address, assets };
  });
  const units = [...new Set(outputs.flatMap((o) => Object.keys(o.assets)))].filter((u) => u !== 'lovelace');
  const tryBuild = (chosen) => fromCore(buildTx({ utxos: chosen, outputs, changeAddress: changeFor(chosen), params: core, spendAll: true, ...(ttl !== undefined ? { ttl } : {}) }));
  const picked = chooseCoins({ utxos, units, frozen, manual: coins, tryBuild });
  if (!picked) throw fail('INSUFFICIENT_FUNDS', Array.isArray(coins) ? 'The coins you chose do not cover that and its fee.' : NOT_ENOUGH);
  return finish(picked);
}

/**
 * A staking change for one account. `account`: { stakeKeyHashHex, stakeAddress, registered, rewards, poolId, drep, deposit }.
 *   'delegate'   stake with `poolId` (registering first if the account is not registered)
 *   'withdraw'   collect the rewards
 *   'stop'       collect what is left, deregister, get the deposit back
 *   'vote'       hand the account's vote to `drep`: { kind: 'abstain' | 'noConfidence' } or { kind: 'key' | 'script', hash } or a "drep1…" id
 * Conway does not pay out rewards to an account that has not said how its vote is cast: a withdrawal for such an
 * account also sets it to abstain, and `governance` says so.
 */
export function buildStaking({ utxos, changeAddress, params, ttl, frozen = [], coins = null, account, action, poolId, drep }) {
  const core = coreParams(params);
  const keyDeposit = BigInt(params?.keyDeposit ?? 2_000_000);
  const hash = String(account?.stakeKeyHashHex ?? '').toLowerCase();
  if (!/^[0-9a-f]{56}$/.test(hash)) throw fail('INVALID', 'This account has no stake key.');
  const cred = { kind: 'key', hash };
  const rewards = BigInt(account.rewards ?? 0);
  const certificates = [];
  const withdrawals = [];
  let governance = null;
  const needVote = () => {
    if (!account.drep) {
      certificates.push({ type: 'voteDelegation', credential: cred, drep: { kind: 'abstain' } });
      governance = 'abstain';
    }
  };
  if (action === 'delegate') {
    let poolKeyHash;
    try {
      poolKeyHash = poolKeyHashOf(String(poolId ?? ''));
    } catch {
      throw fail('INVALID', 'That is not a pool id.');
    }
    if (account.registered && account.poolId && poolKeyHashSafe(account.poolId) === poolKeyHash) throw fail('INVALID', 'This account already stakes with that pool.');
    if (!account.registered) certificates.push({ type: 'stakeRegistration', credential: cred, deposit: keyDeposit });
    certificates.push({ type: 'stakeDelegation', credential: cred, poolKeyHash });
  } else if (action === 'withdraw') {
    if (!account.registered || rewards === 0n) throw fail('INVALID', 'There are no rewards to collect.');
    needVote();
    withdrawals.push({ rewardAddress: account.stakeAddress, amount: rewards });
  } else if (action === 'stop') {
    if (!account.registered) throw fail('INVALID', 'This account is not staking.');
    if (rewards > 0n) {
      needVote();
      withdrawals.push({ rewardAddress: account.stakeAddress, amount: rewards });
    }
    const refund = account.deposit !== undefined && account.deposit !== null && BigInt(account.deposit) > 0n ? BigInt(account.deposit) : keyDeposit;
    certificates.push({ type: 'stakeDeregistration', credential: cred, refund });
  } else if (action === 'vote') {
    const to = drepOf(drep);
    if (!account.registered) certificates.push({ type: 'stakeRegistration', credential: cred, deposit: keyDeposit });
    certificates.push({ type: 'voteDelegation', credential: cred, drep: to });
    governance = to.kind === 'key' || to.kind === 'script' ? to.hash : to.kind;
  } else {
    throw fail('INVALID', 'That is not a staking change this wallet makes.');
  }
  const tryBuild = (chosen) => fromCore(buildTx({ utxos: chosen, outputs: [], changeAddress: typeof changeAddress === 'function' ? changeAddress(chosen) : changeAddress, params: core, certificates, withdrawals, keyDeposit, spendAll: true, ...(ttl !== undefined ? { ttl } : {}) }));
  const picked = chooseCoins({ utxos, frozen, manual: coins, tryBuild });
  if (!picked) throw fail('INSUFFICIENT_FUNDS', 'There is not enough in this account for the fee (and the deposit, when staking starts).');
  return finish(picked, { action, governance });
}

function poolKeyHashSafe(poolId) {
  try {
    return poolKeyHashOf(poolId);
  } catch {
    return undefined;
  }
}

/**
 * Who a vote is handed to, as the core takes it. A DRep id is "drep1…":
 * 28 bytes (CIP-105, a key), or 29 with CIP-129's header byte (0x22 key,
 * 0x23 script); "drep_script1…" is a script.
 */
export function drepOf(drep) {
  if (drep?.kind === 'abstain' || drep === 'abstain') return { kind: 'abstain' };
  if (drep?.kind === 'noConfidence' || drep === 'noConfidence') return { kind: 'noConfidence' };
  if ((drep?.kind === 'key' || drep?.kind === 'script') && /^[0-9a-f]{56}$/i.test(String(drep.hash))) return { kind: drep.kind, hash: String(drep.hash).toLowerCase() };
  const text = String(typeof drep === 'string' ? drep : drep?.id ?? '').trim();
  if (/^[0-9a-f]{56}$/i.test(text)) return { kind: 'key', hash: text.toLowerCase() };
  let decoded;
  try {
    decoded = decodeBech32(text);
  } catch {
    throw fail('INVALID', 'That is not a representative (DRep) id.');
  }
  const { hrp, bytes } = decoded;
  if ((hrp === 'drep' || hrp === 'drep_vkh') && bytes.length === 28) return { kind: 'key', hash: toHex(bytes) };
  if (hrp === 'drep_script' && bytes.length === 28) return { kind: 'script', hash: toHex(bytes) };
  if (hrp === 'drep' && bytes.length === 29 && (bytes[0] === 0x22 || bytes[0] === 0x23)) return { kind: bytes[0] === 0x22 ? 'key' : 'script', hash: toHex(bytes.subarray(1)) };
  throw fail('INVALID', 'That is not a representative (DRep) id.');
}

/**
 * Tidy up: many small coins into one, at one of the wallet's own addresses.
 * `coins`: the ones to merge (by hand); left out, every coin holding at most
 * `maxLovelace` and no tokens ("dust"), up to SWEEP_BATCH of them.
 * Merging coins ties their addresses together for good: `links` says which,
 * and the screen must show it before the person agrees.
 */
export function buildSweep({ utxos, toAddress, params, ttl, frozen = [], coins = null, maxLovelace = 5_000_000n }) {
  const core = coreParams(params);
  const frozenSet = new Set(frozen);
  let chosen;
  if (Array.isArray(coins)) {
    const wanted = new Set(coins);
    chosen = utxos.filter((u) => wanted.has(refOf(u)));
    if (chosen.length !== wanted.size) throw fail('INVALID', 'One of those coins is not in this account any more.');
  } else {
    const limit = BigInt(maxLovelace);
    chosen = utxos
      .filter((u) => !frozenSet.has(refOf(u)) && BigInt(u.assets?.lovelace ?? 0) <= limit && Object.entries(u.assets ?? {}).every(([unit, q]) => unit === 'lovelace' || BigInt(q) === 0n))
      .sort((a, b) => (BigInt(a.assets.lovelace) > BigInt(b.assets.lovelace) ? 1 : -1))
      .slice(0, SWEEP_BATCH);
  }
  if (chosen.some((u) => frozenSet.has(refOf(u)))) throw fail('INVALID', 'One of those coins is frozen. Unfreeze it first.');
  if (chosen.length < 2) throw fail('INVALID', 'There is nothing to tidy up: it takes at least two coins.');
  if (chosen.length > SWEEP_BATCH) throw fail('INVALID', `One transaction tidies up at most ${SWEEP_BATCH} coins.`);
  const built = fromCore(buildTx({ utxos: chosen, outputs: [], changeAddress: typeof toAddress === 'function' ? toAddress(chosen) : toAddress, params: core, spendAll: true, ...(ttl !== undefined ? { ttl } : {}) }));
  if (!built || built.change.length === 0) throw fail('INSUFFICIENT_FUNDS', 'These coins are too small to be worth moving: the fee would take all of them.');
  const links = linksOf(chosen.map((u) => u.address));
  return finish({ built, coins: chosen, links, merged: links.length > 0 }, { sweep: true });
}
