// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A strict stand-in for somebody else's wallet, for Playwright.
//
// The site was built against our own wallet, which is lenient and has
// extras. These stand-ins are the opposite: each answers a page exactly the
// way the real wallet was seen (or read) to answer, quirks included, and
// nothing more. What differs between wallets is in the personalities
// (lace.mjs, eternl.mjs, and generic.mjs for a wallet nobody has heard of);
// what they share is here.
//
// The keys are real: the wallet's own key code (extension/vendor/keys) signs,
// so a signature from a stand-in verifies, or fails, like one from the real
// wallet. The coins are the dev console's test network, read through the
// wallet's own dev provider. Only the test wallets' throwaway phrases are
// ever used.
//
// Two halves:
//   * here, in Node: the keys, the chain, what the "person" answers;
//   * page.js, in every page: window.cardano.<key>, which forwards each call
//     to this half over a Playwright binding and rebuilds the wallet's own
//     error objects in the page.

import { analyseTx, encodeUtxo, encodeValue, selectUtxos } from '../../extension/lib/cip30.js';
import { createProvider } from '../../extension/lib/providers/index.js';
import { blake2b224 } from '../../extension/vendor/keys/blake2b.js';
import { mnemonicToEntropy } from '../../extension/vendor/keys/bip39.js';
import { fromHex, toHex } from '../../extension/vendor/keys/bytes.js';
import { encode as encodeCbor } from '../../extension/vendor/keys/cbor.js';
import { addressBytes, addressOf, bech32Address } from '../../extension/vendor/keys/cip30.js';
import { signExtended } from '../../extension/vendor/keys/ed25519.js';
import { hdAccount, ROLE } from '../../extension/vendor/keys/hd.js';
import { TEST_WALLETS } from '../../extension/vendor/keys/test-wallets.js';
import { pageScript } from './page.js';

export const phraseOf = (id) => TEST_WALLETS.find((t) => t.id === id).mnemonic;

/** How far the stand-in looks for its own payment keys. The test wallets' coins sit well inside this. */
const KEY_WINDOW = 30;

/** What a page call failed with, before a personality turns it into its own error object. */
export class StandInError extends Error {
  constructor(kind, code, info, extra = {}) {
    super(info);
    this.kind = kind; // 'api' | 'data' | 'tx' | 'send' | 'paginate'
    this.code = code;
    this.info = info;
    Object.assign(this, extra);
  }
}

const api = (code, info) => new StandInError('api', code, info);

/**
 * @param {{
 *   personality: object,                 lace.mjs or eternl.mjs
 *   baseUrl: string,                     the dev console the coins live on
 *   walletId?: string,                   one of the test wallets
 *   phrase?: string,                     or any test phrase
 * }} options
 */
export async function createStandIn({ personality, baseUrl, walletId, phrase = phraseOf(walletId) }) {
  const entropy = await mnemonicToEntropy(phrase);
  const provider = createProvider({ network: 'dev', devServer: baseUrl });
  const accounts = new Map();

  /** What the "person" does and what state the wallet is in. A test changes these. */
  const ctl = {
    /** 0 a testnet, 1 mainnet: what the wallet says its network is. */
    networkId: 0,
    /** Which CIP-1852 account the wallet is on. */
    account: 0,
    locked: false,
    /**
     * What holds the keys. null: the wallet itself. 'ledger': a Ledger behind
     * the wallet, which signs blake2b-224 of a message and says so
     * (`hashed: true`), as real Lace and Eternl answered for such accounts.
     * 'trezor': a Trezor, which cannot sign a message at all.
     */
    device: null,
    /** Sites let in, and remembered (as the real wallets remember them). */
    authorised: new Set(),
    /**
     * The answer to the next window of each kind: 'approve' | 'decline' | 'close'. Stays until changed.
     * For the connect window also 'timeout' (Eternl: left unanswered) and 'nothing' (generic.mjs: a no
     * answered with null).
     */
    answer: { connect: 'approve', signData: 'approve', signTx: 'approve', unlock: 'approve' },
    /** Every window the wallet "opened": { kind, origin, … }. */
    windows: [],
    /** Every call a page made: { method, args, origin }. */
    calls: [],
    /** Forget every site (the person removed them in the wallet). */
    forgetSites() { ctl.authorised.clear(); ctl.granted?.clear(); },
  };

  async function account(index = ctl.account) {
    if (!accounts.has(index)) {
      const hd = await hdAccount(entropy, index);
      const stake = await hd.stakeKey();
      const byHash = new Map([[toHex(stake.keyHash), stake]]);
      const external = [];
      const internal = [];
      for (let i = 0; i < KEY_WINDOW; i += 1) {
        const e = await hd.key(ROLE.external, i);
        const c = await hd.key(ROLE.internal, i);
        external.push(e);
        internal.push(c);
        byHash.set(toHex(e.keyHash), e);
        byHash.set(toHex(c.keyHash), c);
      }
      accounts.set(index, { hd, stake, external, internal, byHash });
    }
    return accounts.get(index);
  }

  /** The account as the wallet shows it on the network it is on now. */
  async function view() {
    const a = await account();
    const net = ctl.networkId;
    const base = (key) => addressOf.base(net, key.keyHash, a.stake.keyHash);
    const reward = addressOf.reward(net, a.stake.keyHash);
    return {
      ...a,
      net,
      reward,
      rewardBech32: bech32Address(reward),
      first: base(a.external[0]),
      firstBech32: bech32Address(base(a.external[0])),
      /** Every address this account could have coins on, as bech32. */
      candidates: [...a.external, ...a.internal].flatMap((k) => [bech32Address(base(k)), bech32Address(addressOf.enterprise(net, k.keyHash))]),
      accountPublicKeyHex: a.hd.publicKeyHex,
    };
  }

  /** The key that signs for an address of this account, with what kind of address it is. */
  async function keyFor(address) {
    const v = await view();
    let bytes;
    try {
      bytes = addressBytes(address);
    } catch {
      return undefined;
    }
    if ((bytes[0] & 0x0f) !== v.net) return undefined;
    const type = bytes[0] >> 4;
    if (type === 0x0e && bytes.length === 29) return toHex(bytes.subarray(1)) === toHex(v.stake.keyHash) ? { kind: 'stake', bytes, key: v.stake } : undefined;
    if ((type === 0x0 && bytes.length === 57) || (type === 0x6 && bytes.length === 29)) {
      const key = v.byHash.get(toHex(bytes.subarray(1, 29)));
      return key ? { kind: 'payment', bytes, key } : undefined;
    }
    return undefined;
  }

  // A stand-in on "mainnet" has no coins anywhere: the dev network is a testnet.
  const onChain = () => ctl.networkId === 0;

  async function utxos() {
    if (!onChain()) return [];
    const v = await view();
    return provider.utxos(v.candidates);
  }

  async function usedAddresses() {
    if (!onChain()) return [];
    const v = await view();
    const known = await provider.accountAddresses(v.rewardBech32).catch(() => []);
    const mine = new Set(v.candidates);
    return known.filter((a) => mine.has(a));
  }

  /** A window the person answers. Resolves on approve; throws what `declined` makes otherwise. */
  async function ask(kind, details, declined) {
    const answer = ctl.answer[kind] ?? 'approve';
    ctl.windows.push({ kind, answer, ...details });
    // A person takes a moment; a page must not rely on an instant answer. Reading a window and
    // saying no takes longer than any refusal a wallet makes on its own.
    await new Promise((resolve) => setTimeout(resolve, answer === 'approve' ? 30 : 400));
    if (answer !== 'approve') throw declined(answer);
  }

  const core = {
    ctl,
    provider,
    view,
    keyFor,
    utxos,
    usedAddresses,
    ask,
    encodeUtxo,
    encodeValue,
    selectUtxos,
    hex: (bytes) => toHex(bytes),
    /** A bech32 address as the hex bytes CIP-30 hands a page. */
    addressHex: (bech32) => toHex(addressBytes(bech32)),

    /** Has this site been let in (and not forgotten)? */
    authorised: (origin) => ctl.authorised.has(origin),

    /** Every read and every signature needs the site let in first: CIP-30's Refused otherwise. */
    requireAccess(origin) {
      if (!ctl.authorised.has(origin)) throw api(-3, personality.words.notAuthorised);
    },

    /**
     * CIP-8 over `payload` with the key of `address`: the COSE_Sign1 and COSE_Key
     * exactly as the personality lays them out. Returns { signature, key } as hex.
     */
    async coseSign(address, payloadHex, shape) {
      const found = await keyFor(address);
      if (!found) return undefined;
      // A Ledger cannot show a long message: it signs the blake2b-224 hash of it, and the header says so.
      const hashed = ctl.device === 'ledger';
      const payload = hashed ? blake2b224(fromHex(payloadHex)) : fromHex(payloadHex);
      const protectedMap = new Map();
      for (const field of shape.protected) {
        if (field === 'alg') protectedMap.set(1, -8);
        else if (field === 'kid') protectedMap.set(4, found.key.publicKey);
        else if (field === 'address') protectedMap.set('address', found.bytes);
      }
      const protectedBytes = encodeCbor(protectedMap);
      const signature = await signExtended(found.key.extended, encodeCbor(['Signature1', protectedBytes, new Uint8Array(0), payload]));
      const unprotected = hashed ? new Map([['hashed', true]]) : shape.hashed === undefined ? new Map() : new Map([['hashed', shape.hashed]]);
      const sign1 = encodeCbor([protectedBytes, unprotected, payload, signature]);
      const keyMap = new Map();
      for (const field of shape.key) {
        if (field === 'kty') keyMap.set(1, 1);
        else if (field === 'kid') keyMap.set(2, found.key.publicKey);
        else if (field === 'alg') keyMap.set(3, -8);
        else if (field === 'crv') keyMap.set(-1, 6);
        else if (field === 'x') keyMap.set(-2, found.key.publicKey);
      }
      // Tag 18 (COSE_Sign1_Tagged) is one byte, 0xd2, before the array.
      return { signature: (shape.tagged ? 'd2' : '') + toHex(sign1), key: toHex(encodeCbor(keyMap)), kind: found.kind };
    },

    /**
     * The witnesses this account can add to a transaction: for its own coins
     * among the inputs and collateral, the signers the body requires, and its
     * stake key where a certificate or withdrawal names it. Returns
     * { witnesses: [[publicKey, signature]], missing: number, hash }.
     */
    async witnessesFor(txHex) {
      const shape = analyseTx(txHex);
      const v = await view();
      const needed = new Set(shape.requiredSigners);
      for (const h of shape.stakeHashes) if (h === toHex(v.stake.keyHash)) needed.add(h);
      const own = new Map((await utxos()).map((u) => [`${u.txHash}#${u.outputIndex}`, u.address]));
      let foreign = 0;
      for (const input of [...shape.inputs, ...shape.collateral]) {
        const address = own.get(`${input.txHash}#${input.outputIndex}`);
        if (!address) {
          foreign += 1;
          continue;
        }
        needed.add(toHex(addressBytes(address).subarray(1, 29)));
      }
      const witnesses = [];
      let missing = foreign;
      for (const hash of needed) {
        const key = v.byHash.get(hash);
        if (!key) {
          missing += 1;
          continue;
        }
        witnesses.push([key.publicKey, await signExtended(key.extended, fromHex(shape.hash))]);
      }
      return { witnesses, missing, hash: shape.hash, shape };
    },

    /** A witness set: { 0: [[vkey, signature]] }, the list under CBOR tag 258 (a Conway set) or bare. */
    encodeWitnessSet(witnesses, { tag258 }) {
      const bare = toHex(encodeCbor(new Map([[0, witnesses]])));
      // a1 00 <array…>  →  a1 00 d9 0102 <array…>
      return tag258 ? `${bare.slice(0, 4)}d90102${bare.slice(4)}` : bare;
    },

    keyHashHex: (publicKey) => toHex(blake2b224(publicKey)),
  };

  const methods = personality.methods(core);
  // Deriving an account's keys takes a moment; a real wallet has them ready before any page asks.
  await account(0);

  /** One call from a page: what it resolves with, or the error fields the page rebuilds. */
  async function handle(origin, method, args) {
    ctl.calls.push({ origin, method, args });
    const fn = Object.hasOwn(methods, method) ? methods[method] : undefined;
    try {
      if (!fn) throw api(-2, `${method} is not a method of this wallet`);
      return { ok: true, value: await fn(origin, ...args) };
    } catch (error) {
      if (error instanceof StandInError) return { ok: false, error: { kind: error.kind, code: error.code, info: error.info, maxSize: error.maxSize } };
      return { ok: false, error: { kind: 'api', code: -2, info: String(error?.message ?? error) } };
    }
  }

  return {
    ctl,
    personality,
    /** Move the wallet to another of its accounts, as a person does in the wallet. */
    async useAccount(index) {
      await account(index);
      ctl.account = index;
    },
    /** The account's public facts on the network it is on now, for a test to compare with. */
    async facts() {
      const v = await view();
      return { rewardAddress: v.rewardBech32, rewardAddressHex: toHex(v.reward), address: v.firstBech32, addressHex: toHex(v.first), accountPublicKeyHex: v.accountPublicKeyHex, stakePublicKeyHex: toHex(v.stake.publicKey) };
    },
    /** Put the wallet into every page of this browser context, before any page script runs. */
    async install(context) {
      const binding = `__standin_${personality.page.key}`;
      await context.exposeBinding(binding, async ({ frame }, method, args) => handle(new URL(frame.url()).origin, method, Array.isArray(args) ? args : []));
      await context.addInitScript(pageScript, { ...personality.page, binding });
    },
    /** For a unit test: call it as a page at `origin` would, without a browser. */
    call: (origin, method, ...args) => handle(origin, method, args),
  };
}
