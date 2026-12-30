// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The site against wallets that are not ours. Each fake below does what the
// real wallet was read (and, where the test says so, seen) to do: Lace 2.5.3
// and Eternl 2.3.5, from their Chrome extensions. The stricter, signing
// stand-ins live in e2e/wallets/; these are the rules in miniature.

import assert from 'node:assert/strict';
import test from 'node:test';

const REWARD_HEX = 'e0a0dd1780412a292335a11286589e765ad77471006048a15e0181bb12';
const REWARD = 'stake_test1uzsd69uqgy4zjge45yfgvky7weddwar3qpsy3g27qxqmkyske02er';
const OTHER_HEX = `e0${'11'.repeat(28)}`;

function memoryStorage() {
  const items = new Map();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => { items.set(k, String(v)); }, removeItem: (k) => { items.delete(k); } };
}

/** CIP-30 errors as real wallets throw them: an Error subclass carrying code and info. */
class WalletError extends Error {
  constructor(code, info) {
    super(info);
    this.code = code;
    this.info = info;
  }
}

const api = (over = {}) => ({
  async getNetworkId() { return 0; },
  async getRewardAddresses() { return [REWARD_HEX]; },
  async signTx() { return 'a100818258200000'; },
  ...over,
});

/** Lace: named "lace", no extensions asked or given, and "not enabled" on every fresh page. */
function lace(over = {}) {
  const calls = [];
  return {
    calls,
    name: 'lace',
    apiVersion: '1.0.0',
    icon: 'data:image/svg+xml;base64,AAAA',
    supportedExtensions: [{ cip: 95 }, { cip: 142 }],
    async isEnabled() { return false; },
    async enable(options) { calls.push(options); return api(over); },
  };
}

/** Eternl: named "eternl"; an extension it does not know makes enable() throw InternalError. */
function eternl({ extensions = [30, 95, 103, 104, 142], accountPub, ...over } = {}) {
  const calls = [];
  return {
    calls,
    name: 'eternl',
    apiVersion: '0.1.0',
    icon: 'data:image/png;base64,AAAA',
    supportedExtensions: extensions.map((cip) => ({ cip })),
    async isEnabled() { return true; },
    async enable(options) {
      const list = options?.extensions ?? [];
      // Eternl adds CIP-30 to the list it was handed.
      if (!list.some((e) => e.cip === 30)) list.unshift({ cip: 30 });
      calls.push(list.map((e) => e.cip));
      for (const e of list) if (!extensions.includes(e.cip)) throw new WalletError(-2, `extension missing: ${JSON.stringify(e)}`);
      return { ...api(over), ...(list.some((e) => e.cip === 104) ? { cip104: { async getAccountPub() { return accountPub; } } } : {}) };
    },
  };
}

test('wallets are listed once each, ours first, under the names their makers use', async () => {
  const { discoverWallets, walletLabel, walletIcon, walletKey } = await import('./wallet.mjs');
  const e = eternl();
  const typhon = { name: 'Typhon Wallet', apiVersion: '1', icon: 'https://example.com/x.png', async enable() { return api(); } };
  const begin = { name: 'Begin Wallet', apiVersion: '0.1.0', async enable() { return api(); } };
  const cardano = {
    lace: lace(),
    eternl: e,
    ccvault: e, // an old name some wallets keep, for the same wallet
    typhon,
    typhoncip30: { ...typhon },
    cardafin: { name: 'Cardafin Web Wallet', apiVersion: '1.0.0', async enable() { return api(); } },
    begin,
    nami: { ...begin, name: 'Nami' }, // Begin 2.6.3 also puts a copy of itself here, renamed
    enable() {}, // what an old wallet left at the top level
    version: '1',
    broken: null,
  };
  const found = discoverWallets(cardano);
  assert.deepEqual(found.map(walletLabel), ['Cardafin Web Wallet', 'Begin', 'Eternl', 'Lace', 'Typhon']);
  assert.deepEqual(found.map(walletKey), ['cardafin', 'begin', 'eternl', 'lace', 'typhoncip30'], 'of two keys with one name, the one marked CIP-30 is asked');
  assert.equal(walletIcon(e), 'data:image/png;base64,AAAA');
  assert.equal(walletIcon(typhon), null, 'only a data: image is shown; a page never loads a picture from elsewhere');
  assert.equal(walletLabel({ name: 'begin' }), 'Begin');
  assert.equal(walletLabel({ name: 'SomeNewWallet' }), 'SomeNewWallet');
  assert.equal(walletLabel({ name: 'Cardafin Wallet' }), 'Cardafin Web Wallet');
  assert.deepEqual(discoverWallets(undefined), []);
  assert.deepEqual(discoverWallets(new Proxy({}, { ownKeys() { throw new Error('no'); } })), []);
});

test('account keys are asked only of a wallet that lists the extension; Lace is asked plainly', async () => {
  const { enableWallet } = await import('./wallet.mjs');
  const l = lace();
  const connected = await enableWallet(l, { accountKeys: true });
  assert.deepEqual(l.calls, [undefined]);
  assert.equal(connected.label, 'Lace');
  assert.equal(connected.networkId, 0);

  const e = eternl({ accountPub: 'ab'.repeat(64) });
  const withKeys = await enableWallet(e, { accountKeys: true });
  assert.deepEqual(e.calls, [[30, 104]]);
  assert.equal(typeof withKeys.api.cip104.getAccountPub, 'function');
});

test('a wallet that turns the extension down after all is asked again, plainly; a "no" is not', async () => {
  const { enableWallet } = await import('./wallet.mjs');
  // It lists 104 but its enable() refuses it (as Eternl does for any extension it has no API for).
  const e = eternl();
  e.supportedExtensions = [{ cip: 104 }];
  const real = e.enable;
  e.enable = async (options) => {
    if (options?.extensions?.some((x) => x.cip === 104)) { e.calls.push('with-104'); throw new WalletError(-2, 'extension missing: {"cip":104}'); }
    return real(options);
  };
  const connected = await enableWallet(e, { accountKeys: true });
  assert.deepEqual(e.calls, ['with-104', [30]]);
  assert.equal(connected.api.cip104, undefined);

  // A person's no takes as long as reading a window does (a refusal at once is the wallet's own: see below).
  let asked = 0;
  const no = { name: 'eternl', apiVersion: '0.1.0', supportedExtensions: [{ cip: 104 }], async enable() { asked += 1; await new Promise((resolve) => setTimeout(resolve, 320)); throw new WalletError(-3, 'user canceled connection'); } };
  await assert.rejects(enableWallet(no, { accountKeys: true }), (error) => error.reason === 'declined' && /Connection was declined/.test(error.message));
  assert.equal(asked, 1, 'a person who said no is not asked a second time');
});

test('the list of extensions handed to a wallet is never one it can change under us', async () => {
  const { enableWallet } = await import('./wallet.mjs');
  const e = eternl({ accountPub: 'ab'.repeat(64) });
  await enableWallet(e, { accountKeys: true });
  await enableWallet(e, { accountKeys: true });
  assert.deepEqual(e.calls, [[30, 104], [30, 104]], 'Eternl unshifts { cip: 30 } into the list: a shared list would grow');
});

test('an account change is asked once more; other failures say what the wallet said', async () => {
  const { enableWallet, walletProblem } = await import('./wallet.mjs');
  let n = 0;
  const moved = { name: 'lace', apiVersion: '1.0.0', async enable() { n += 1; if (n === 1) throw new WalletError(-4, 'account changed'); return api(); } };
  assert.equal((await enableWallet(moved)).networkId, 0);
  assert.equal(n, 2);

  const empty = { name: 'lace', apiVersion: '1.0.0', async enable() { throw new WalletError(-2, 'No Cardano wallet available. Please create or restore a wallet first.'); } };
  await assert.rejects(enableWallet(empty), (error) => error.reason === 'empty' && /Lace has no wallet set up for websites yet/.test(error.message));

  assert.equal(walletProblem({ code: -3, info: 'Access to wallet API denied' }).reason, 'declined');
  assert.equal(walletProblem('user rejected').reason, 'declined', 'a bare string, as some wallets throw');
  assert.equal(walletProblem(new WalletError(-2, 'Eternl API bridge request timed out'), 'Eternl').reason, 'silent');
  assert.equal(walletProblem(new WalletError(-2, 'wallet is locked'), 'Eternl').reason, 'locked');
  // Our own wallet, locked and left locked in its window: a refusal by its code (-3), but not the person saying no to the site.
  assert.deepEqual(walletProblem({ code: -3, info: 'the wallet stayed locked' }, 'Cardafin Web Wallet'), { reason: 'locked', text: 'Could not connect. Cardafin Web Wallet is locked. Unlock it and try again.' });
  assert.match(walletProblem(new WalletError(-2, 'something odd'), 'Eternl').text, /Could not connect\. .*\(Eternl said: something odd\.\)/);
  assert.match(walletProblem(undefined).text, /^Could not connect\. Unlock your wallet and try again\.$/);
  // The Cardafin Web Wallet refusing a site that asked more than ten times in a minute (seen on the devnet, where one
  // browser signs up four people): nobody said no, and the page must not say somebody did.
  const often = { code: -3, info: 'this site asked the wallet too many times; it is refused for a minute' };
  assert.deepEqual(walletProblem(often, 'Cardafin Web Wallet'), { reason: 'often', text: 'Cardafin Web Wallet is not answering this site for a minute, because it was asked too many times. Nothing was shared or sent. Wait a minute, then try again.' });
  assert.equal(walletProblem({ code: -3, info: 'too many requests are already waiting for an answer in the wallet' }).reason, 'often');
  const { signTxProblem } = await import('./wallet.mjs');
  assert.equal(signTxProblem(often, 'Cardafin Web Wallet'), 'Cardafin Web Wallet is not answering this site for a minute, because it was asked too many times. Nothing was sent. Wait a minute, then sign again.');
  assert.equal(signTxProblem({ code: -3, info: 'the connection was declined' }), 'You did not let the wallet connect, so nothing was sent.');

  // (A wallet that answers with nothing at all is taken for a no: see the test of that name below.)
  const notAWallet = { name: 'odd', apiVersion: '1', async enable() { return { something: 'else' }; } };
  await assert.rejects(enableWallet(notAWallet), /did not answer the way a Cardano wallet does/);
});

test('stake addresses are read in hex or bech32; a script stake address is nobody\'s', async () => {
  const { rewardBech32, rewardAddressesOf } = await import('./wallet.mjs');
  assert.equal(rewardBech32(REWARD_HEX), REWARD);
  assert.equal(rewardBech32(REWARD_HEX.toUpperCase()), REWARD);
  assert.equal(rewardBech32(REWARD), REWARD);
  assert.equal(rewardBech32(`f0${'11'.repeat(28)}`), null);
  assert.equal(rewardBech32('e0aa'), null);
  assert.equal(rewardBech32(undefined), null);
  assert.deepEqual(await rewardAddressesOf(api()), [REWARD]);
  assert.deepEqual(await rewardAddressesOf(api({ async getRewardAddresses() { return undefined; } })), []);
  assert.deepEqual(await rewardAddressesOf(api({ async getRewardAddresses() { throw new WalletError(-2, 'no'); } })), []);
});

test('the wallet asked is the one on that account, not the first one found', async () => {
  const { chooseWallet, rememberWallet, rememberedRewards, discoverWallets } = await import('./wallet.mjs');
  const cardano = { eternl: eternl(), lace: lace() };
  const storage = memoryStorage();
  discoverWallets(cardano);
  assert.equal(chooseWallet({ rewardAddresses: [REWARD], cardano, storage }).name, 'eternl', 'nothing known: the first');

  rememberWallet(cardano.lace, [REWARD], storage);
  assert.deepEqual(rememberedRewards(cardano.lace, storage), [REWARD]);
  assert.equal(chooseWallet({ rewardAddresses: [REWARD], cardano, storage }).name, 'lace', 'Lace was on it last time');
  assert.equal(chooseWallet({ rewardAddresses: ['stake_test1other'], app: 'Lace', cardano, storage }).name, 'lace', 'the wallet it was added with');
  assert.equal(chooseWallet({ rewardAddresses: ['stake_test1other'], cardano, storage }).name, 'eternl');

  const signers = [{ wallet: cardano.eternl, rewardAddresses: [REWARD] }];
  assert.equal(chooseWallet({ rewardAddresses: [REWARD], signers, cardano, storage }).name, 'eternl', 'one connected on it now wins over memory');
  assert.equal(chooseWallet({ cardano: {}, storage }), undefined);

  // Broken storage (a private window) remembers nothing and breaks nothing.
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  rememberWallet(cardano.lace, [REWARD], broken);
  assert.deepEqual(rememberedRewards(cardano.lace, broken), []);
});

test('Lace says "not enabled" on a fresh page: it is still offered to sign, from memory, with no window opened', async (t) => {
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  t.after(() => { delete globalThis.localStorage; });
  const { enableWallet, discoverWallets } = await import('./wallet.mjs');
  const { browserSigners, signState } = await import('./signer.mjs');
  const l = lace();
  const cardano = { lace: l, eternl: eternl({ async getRewardAddresses() { return [OTHER_HEX]; } }) };
  discoverWallets(cardano);

  assert.deepEqual((await browserSigners(cardano)).map((s) => s.name), ['Eternl'], 'Eternl says it is enabled; Lace was never let in');
  await enableWallet(l);
  l.calls.length = 0;

  const signers = await browserSigners(cardano);
  assert.deepEqual(signers.map((s) => [s.name, Boolean(s.remembered)]), [['Eternl', false], ['Lace', true]]);
  assert.deepEqual(l.calls, [], 'finding out opened nothing');
  const state = signState({ rewardAddress: REWARD, linked: true, walletName: 'Lace' }, signers);
  assert.equal(state.state, 'now');
  assert.equal(state.signer.wallet, l);
  assert.match(state.text, /Lace signs for it\. It will ask you first\./);
});

test('signing checks the network and the account first, and that what came back is hex', async () => {
  const { signTxWith } = await import('./wallet.mjs');
  let signed = 0;
  const count = { async signTx() { signed += 1; return 'A100D90102'; } };
  assert.equal(await signTxWith(lace(count), '84a0', { network: 'Preview', rewardAddresses: [REWARD] }), 'a100d90102');
  assert.equal(signed, 1);

  await assert.rejects(signTxWith(lace({ ...count, async getNetworkId() { return 1; } }), '84a0', { network: 'Preview' }), /Lace is on Mainnet, and cardafin here runs on Preview/);
  await assert.rejects(signTxWith(lace({ ...count, async getRewardAddresses() { return [OTHER_HEX]; } }), '84a0', { network: 'Preview', rewardAddresses: [REWARD] }), (error) => error.code === 1);
  assert.equal(signed, 1, 'neither was asked to sign');

  await assert.rejects(signTxWith(lace({ async signTx() { return undefined; } }), '84a0'), /not a signature/);
  // Who is paid, when cardafin knows: said to a wallet that can show it, and to no other.
  const said = [];
  const ours = lace({ async signTx() { said.push('plain'); return 'a100'; }, experimental: { async signTxSaying(tx, partial, says) { said.push([tx, partial, says]); return 'a100'; } } });
  await signTxWith(ours, '84a0', { network: 'Preview', payee: { name: '@ben' } });
  await signTxWith(ours, '84a0', { network: 'Preview' });
  await signTxWith(lace({ async signTx() { said.push('cip-30'); return 'a100'; } }), '84a0', { network: 'Preview', payee: { name: '@ben' } });
  assert.deepEqual(said, [['84a0', true, { payee: { name: '@ben' } }], 'plain', 'cip-30']);
  await assert.rejects(signTxWith(lace({ async signTx() { throw new WalletError(2, 'user declined signing'); } }), '84a0'), (error) => error.code === 2, 'the wallet\'s own answer passes through');
});

test('an account key comes from CIP-104 where a wallet has it, bare or CBOR-wrapped; most wallets have none', async () => {
  const { accountKeyOf, accountKeysOf, accountKeyHex } = await import('./auth.mjs');
  const key = 'ab'.repeat(64);
  assert.equal(accountKeyHex(key.toUpperCase()), key);
  assert.equal(accountKeyHex(`5840${key}`), key);
  assert.equal(accountKeyHex('abcd'), undefined);

  assert.deepEqual(await accountKeysOf({ cip104: { async getAccountPub() { return `5840${key}`; } } }), [{ publicKeyHex: key }]);
  assert.deepEqual(await accountKeysOf({ experimental: { async getAccountPub() { return key; }, async getAccountIndex() { return 2; } } }), [{ publicKeyHex: key, index: 2 }]);
  assert.equal(await accountKeyOf(api()), undefined, 'Lace: no account key, so the account is known by its stake address');
  assert.deepEqual(await accountKeysOf({ cip104: { async getAccountPub() { throw new WalletError(-3, 'declined'); } } }), []);
});

test('why a wallet did not sign a message is said in words a person can act on', async () => {
  const { signDataProblem } = await import('./auth.mjs');
  assert.equal(signDataProblem(new WalletError(3, 'user declined signing')), 'You declined in the wallet, so nothing was signed.');
  assert.equal(signDataProblem({ code: -3, info: 'refused' }), 'You declined in the wallet, so nothing was signed.');
  assert.equal(signDataProblem('User rejected'), 'You declined in the wallet, so nothing was signed.');
  // A device that cannot sign messages at all (a Trezor behind Lace): said plainly, with what can be done.
  assert.match(signDataProblem(new WalletError(1, 'Trezor: message signing not supported'), 'Lace'), /^Lace cannot sign a message with this account: the device that holds its keys does not do that\. .* cannot sign in or be added as yours\. Sign in with your email and another wallet\. .*Only watch an account\.$/);
  assert.match(signDataProblem(new WalletError(-2, 'signData is not implemented for this wallet type'), 'Eternl'), /^Eternl cannot sign a message with this account/);
  // The wallet's refusal (1, 2) is not the person's no (3).
  assert.match(signDataProblem(new WalletError(1, 'Ledger device: app too old'), 'Lace'), /^Lace refused to sign the message, so nothing was signed\. It did not ask you\. .* It said: Ledger device: app too old\.$/);
  assert.match(signDataProblem(new WalletError(1, 'user declined')), /refused to sign the message/, 'the code says who it was, whatever the words');
  assert.match(signDataProblem(new WalletError(2, 'address not a P2PK address'), 'Lace'), /^Lace refused: it holds no key for this account's stake address/);
  assert.match(signDataProblem(new WalletError(-2, 'wallet is locked'), 'Eternl'), /Eternl is locked/);
  assert.match(signDataProblem(new Error('this wallet exposes no reward address, so it cannot sign a login'), 'Typhon'), /Typhon gave no stake address/);
  assert.equal(signDataProblem(undefined), 'The wallet could not sign.');
});

test('signing in passes the wallet\'s label, and tells the caller which account signed without posting it', async (t) => {
  globalThis.location = { host: 'localhost:8787' };
  const posted = [];
  globalThis.fetch = async (path, init = {}) => {
    posted.push({ path, body: init.body ? JSON.parse(init.body) : undefined });
    const body = path === '/v1/health' ? { network: 'Preview' } : { nonce: 'a'.repeat(64), message: 'sign me' };
    return { ok: true, status: 200, async json() { return body; } };
  };
  t.after(() => { delete globalThis.fetch; delete globalThis.location; });
  const { walletProof } = await import('./auth.mjs');
  const seen = [];
  const proof = await walletProof(lace({ async signData(address, payload) { seen.push(address, payload); return { signature: '84AA', key: 'A4BB' }; } }), 'login');
  assert.deepEqual(seen, [REWARD_HEX, '7369676e206d65'], 'the address goes back exactly as the wallet gave it');
  assert.deepEqual(JSON.parse(JSON.stringify(proof)), { nonce: 'a'.repeat(64), domain: 'localhost:8787', signature: { signature: '84aa', key: 'a4bb' }, label: 'Lace' });
  assert.equal(proof.rewardAddress, REWARD);
});

test('any CIP-30 wallet is listed, named or not, and ours is one wallet under both of its names', async () => {
  const { discoverWallets, walletLabel, walletKey } = await import('./wallet.mjs');
  const cardano = {
    cardafinweb: { name: 'Cardafin Wallet', apiVersion: '1.0.0', async enable() { return api(); } }, // the earlier name, an older build
    cardafin: { name: 'Cardafin Web Wallet', apiVersion: '1.0.0', async enable() { return api(); } },
    vespr: { name: 'VESPR', apiVersion: '0.1.0', async enable() { return api(); } },
    nufi: { name: 'NuFi', apiVersion: '0.1.0', async enable() { return api(); } },
    yoroi: { name: 'yoroi', apiVersion: '0.3.0', async enable() { return api(); } },
    gerowallet: { name: 'GeroWallet', apiVersion: '0.1.0', async enable() { return api(); } },
    tomorrow: { apiVersion: '1', async enable() { return api(); } }, // a wallet nobody has heard of, with no name of its own
    numbered: { name: 'Odd', apiVersion: 1, async enable() { return api(); } },
    notAWallet: { name: 'Thing', apiVersion: '1' },
  };
  const found = discoverWallets(cardano);
  assert.deepEqual(found.map(walletLabel), ['Cardafin Web Wallet', 'GeroWallet', 'NuFi', 'Odd', 'Tomorrow', 'VESPR', 'Yoroi']);
  assert.equal(walletKey(found[0]), 'cardafin', 'of our two names, the current one is asked');
});

test('a no that comes back at once is the wallet\'s own: it is asked once more after a moment', async () => {
  const { enableWallet } = await import('./wallet.mjs');
  // Real Lace (2.5.3): for about a second after its connect window is declined, enable() is refused in
  // about 50 ms with no window, on that page and on a reloaded one; after that it opens its window again.
  let refusingUntil = 0;
  const asked = [];
  const real = {
    name: 'lace', apiVersion: '0.1.0', answer: 'no',
    async enable() {
      if (Date.now() < refusingUntil) { asked.push('refused at once'); throw new WalletError(-3, 'Access to wallet API denied'); }
      asked.push('window');
      await new Promise((resolve) => setTimeout(resolve, 320)); // a person reads the window
      if (real.answer === 'no') { refusingUntil = Date.now() + 150; throw new WalletError(-3, 'Access to wallet API denied'); }
      return api();
    },
  };
  await assert.rejects(enableWallet(real, { askAgainMs: 200 }), (error) => error.reason === 'declined' && error.message === 'Connection was declined, so nothing was shared.');
  // Chosen again straight away: Lace refuses without asking; a moment later it asks, and the person says yes.
  real.answer = 'yes';
  assert.equal((await enableWallet(real, { askAgainMs: 200 })).networkId, 0);
  assert.deepEqual(asked, ['window', 'refused at once', 'window'], 'the person saw one window per choice, and no message about reloading');
  // The same on a fresh page (nothing remembered of the no), and the person says no again: a plain decline.
  real.answer = 'no';
  refusingUntil = Date.now() + 150;
  asked.length = 0;
  await assert.rejects(enableWallet({ name: 'lace', apiVersion: '0.1.0', enable: real.enable }, { askAgainMs: 200 }), (error) => error.reason === 'declined');
  assert.deepEqual(asked, ['refused at once', 'window']);

  // A wallet that goes on refusing at once, after a no on this page: only then is a reload the way on.
  let calls = 0;
  const l = { name: 'lace', apiVersion: '1.0.0', async enable() { calls += 1; if (calls === 1) await new Promise((resolve) => setTimeout(resolve, 320)); throw new WalletError(-3, 'Access to wallet API denied'); } };
  await assert.rejects(enableWallet(l, { askAgainMs: 5 }), (error) => error.reason === 'declined' && error.message === 'Connection was declined, so nothing was shared.');
  await assert.rejects(enableWallet(l, { askAgainMs: 5 }), (error) => error.reason === 'blocked' && error.message === 'Lace does not ask again on this page after a no. Reload the page, then connect again.');
  assert.equal(calls, 3, 'the no in its window, then asked twice, a moment apart');
  // A wallet that refuses at once with nobody having said no: nobody was asked, and that is what is said.
  // Real NuFi (37.0.0) with no wallet set up: the bare object { code: -3, info: "User denied" } in 8 ms, no window.
  let asks = 0;
  const nufi = { name: 'NUFI', apiVersion: '1.1.0', async enable() { asks += 1; throw { code: -3, info: 'User denied' }; } }; // eslint-disable-line no-throw-literal
  for (let i = 0; i < 2; i += 1) {
    await assert.rejects(enableWallet(nufi, { askAgainMs: 5 }), (error) => error.reason === 'refused' && error.message === 'NuFi refused without asking you. Open NuFi, check that it is unlocked and has a wallet set up, then choose it again.');
  }
  assert.equal(asks, 4, 'each choice asked twice, a moment apart; and never "reload": nobody said no on this page');
  // A person who says no twice took their time: that is two plain declines.
  const slow = { name: 'eternl', apiVersion: '0.1.0', async enable() { await new Promise((resolve) => setTimeout(resolve, 350)); throw new WalletError(-3, 'user canceled connection'); } };
  await assert.rejects(enableWallet(slow), (error) => error.reason === 'declined');
  await assert.rejects(enableWallet(slow), (error) => error.reason === 'declined');
  // Eternl's window, left unanswered for 30 seconds.
  let waits = 0;
  const silent = { name: 'eternl', apiVersion: '0.1.0', supportedExtensions: [{ cip: 104 }], async enable() { waits += 1; throw new WalletError(-2, 'Eternl API bridge request timed out'); } };
  await assert.rejects(enableWallet(silent, { accountKeys: true }), (error) => error.reason === 'silent' && /^Eternl waited for an answer in its window and gave up, so it is not connected\. Choose it again, and answer in its window\.$/.test(error.message));
  assert.equal(waits, 1, 'not asked again plainly: that would wait another 30 seconds on the same window (the real wallet took 60 s to say so)');
});

test('an address is found in a wallet nobody has paid yet, and in one that gives bech32', async () => {
  const { addressOfWallet } = await import('./wallet.mjs');
  const hex = `00${'22'.repeat(28)}${'a0dd1780412a292335a11286589e765ad77471006048a15e0181bb12'}`;
  const change = await addressOfWallet({ async getChangeAddress() { return hex; } });
  assert.match(change, /^addr_test1q/);
  const fresh = { async getChangeAddress() { throw new WalletError(-2, 'no change address'); }, async getUsedAddresses() { return []; }, async getUnusedAddresses() { return [hex]; } };
  assert.equal(await addressOfWallet(fresh), change, 'used addresses are an empty list in a new wallet: an unused one will do');
  assert.equal(await addressOfWallet({ async getChangeAddress() { return change; } }), change, 'bech32 is taken as it is');
  await assert.rejects(addressOfWallet({ async getChangeAddress() { return ''; }, async getUsedAddresses() { return []; }, async getUnusedAddresses() { return []; } }, 'Lace'), /^Error: Lace gave no address\./);
});

test('a wallet that has not been asked on this page is still asked to sign; one connected elsewhere is not', async (t) => {
  const storage = memoryStorage();
  globalThis.localStorage = storage;
  t.after(() => { delete globalThis.localStorage; });
  const { discoverWallets } = await import('./wallet.mjs');
  const { browserSigners, signerFor } = await import('./signer.mjs');
  // Eternl is connected, on another account. Lace says "not enabled", and nothing is remembered of it.
  const l = lace();
  const e = eternl({ async getRewardAddresses() { return [OTHER_HEX]; } });
  const cardano = { eternl: e, lace: l };
  discoverWallets(cardano);
  const signers = await browserSigners(cardano);
  assert.deepEqual(signers.map((s) => s.name), ['Eternl']);
  assert.deepEqual(signerFor([REWARD], signers, { cardano }), { wallet: l, known: false }, 'Lace is installed: it only needs enable() again');
  assert.deepEqual(signerFor([REWARD], signers, { cardano: { eternl: e } }), { wallet: null, known: false }, 'the only wallet here is on another account');
  assert.deepEqual(signerFor([REWARD], [], { cardano, app: 'Lace' }), { wallet: l, known: false }, 'nothing known: the wallet the account was added with');
  const other = (await browserSigners({ eternl: eternl() }))[0];
  assert.equal(signerFor([REWARD], [other], { cardano: { eternl: other.wallet, lace: l } }).known, true);
});

test('a wallet is always asked to sign what it can; a refusal by the wallet is not the person\'s no', async () => {
  const { signTxWith, signTxProblem } = await import('./wallet.mjs');
  const asked = [];
  await signTxWith(lace({ async signTx(tx, partial) { asked.push(partial); return 'a100'; } }), '84a0', { network: 'Preview' });
  assert.deepEqual(asked, [true], 'Lace refuses partialSign = false when it cannot find every input itself');
  assert.equal(signTxProblem(new WalletError(2, 'user declined signing tx'), 'Lace'), 'You said no in the wallet, so nothing was sent.');
  assert.equal(signTxProblem(new WalletError(1, 'The wallet does not have the secret key associated with some of the inputs or certificates.'), 'Lace'),
    'Lace refused to sign this, so nothing was sent. It did not ask you. It said: The wallet does not have the secret key associated with some of the inputs or certificates.');
  assert.match(signTxProblem(new WalletError(1, 'user declined'), 'Lace'), /^Lace refused to sign this/, 'the code says who it was');
  assert.equal(signTxProblem('User rejected the request'), 'You said no in the wallet, so nothing was sent.');
  assert.equal(signTxProblem(new WalletError(-2, 'wallet is locked'), 'Eternl'), 'Eternl is locked. Unlock it, then sign again.');
  assert.equal(signTxProblem(undefined), 'Your wallet could not sign, so nothing was sent.');
  // Real Eternl (2.3.5), asked to sign a payment on the dev console's network: its own words are not shown.
  assert.equal(signTxProblem(new WalletError(-2, `ErrorSignTx.txCborInvalid;Could not resolve transaction input UTxOs: ${'47'.repeat(32)}#0`), 'Eternl'),
    'Eternl did not sign, so nothing was sent. It could not find the coins this spends: it looks them up on its own servers. If they only just arrived, wait a minute and sign again. On a test network that only cardafin runs, Eternl cannot sign.');
});

test('another wallet app is not asked in place of the one an account was added with', async () => {
  const { discoverWallets } = await import('./wallet.mjs');
  const { browserSigners, signerFor } = await import('./signer.mjs');
  // The account was added with Eternl, which is here and on another account. Lace has never been asked.
  const l = lace();
  const e = eternl({ async getRewardAddresses() { return [OTHER_HEX]; } });
  const cardano = { eternl: e, lace: l };
  discoverWallets(cardano);
  const signers = await browserSigners(cardano);
  assert.deepEqual(signerFor([REWARD], signers, { cardano, app: 'Eternl' }), { wallet: null, known: false }, 'Eternl has to be switched; Lace is not asked instead');
  assert.equal(signerFor([REWARD], signers, { cardano, app: 'Typhon' }).wallet, l, 'the app it was added with is not in this browser: any wallet may hold it');
});

test('a wallet that says its account keys were not shared is not asked for them again while connecting', async () => {
  const { accountKeysOf, keysShared } = await import('./auth.mjs');
  const key = 'ab'.repeat(64);
  let asked = 0;
  // Our own wallet: asking for the keys opens a window of its own unless they were shared when connecting.
  const ours = (granted) => ({
    async getExtensions() { return granted ? [{ cip: 95 }, { cip: 104 }] : [{ cip: 95 }]; },
    experimental: { async getAccountPubs() { asked += 1; return [{ index: 0, publicKeyHex: key }]; }, async getAccountPub() { asked += 1; return key; } },
  });
  assert.equal(await keysShared(ours(false)), false);
  assert.equal(await keysShared(ours(true)), true);
  assert.equal(await keysShared({}), undefined, 'a wallet that does not say');
  assert.equal(await keysShared({ async getExtensions() { throw new Error('no'); } }), undefined);

  assert.deepEqual(await accountKeysOf(ours(false)), [], 'the box was left unticked: one account, by its stake address');
  assert.equal(asked, 0, 'and the wallet was not asked, so no second window opened');
  assert.deepEqual(await accountKeysOf(ours(true)), [{ publicKeyHex: key, index: 0 }]);
  assert.equal(asked, 1);
  // "Share your other accounts" on the wallet page: the person asks for it, so the wallet may ask them.
  assert.deepEqual(await accountKeysOf(ours(false), { ask: true }), [{ publicKeyHex: key, index: 0 }]);
  assert.equal(asked, 2);
  // Eternl hands the key over under cip104 once its extension is enabled; what getExtensions says does not gate it.
  assert.deepEqual(await accountKeysOf({ async getExtensions() { return []; }, cip104: { async getAccountPub() { return key; } } }), [{ publicKeyHex: key }]);
});

// What follows was read in the wallets' own injected scripts (Begin 2.6.3, GeroWallet 2.8.4, Typhon 3.2.38,
// SecondFi/Yoroi 10.4.35), not seen with the wallets running.

test('a wallet\'s picture is shown whether it is base64 or the SVG itself; one a page may not load is left out', async () => {
  const { walletIcon } = await import('./wallet.mjs');
  assert.equal(walletIcon({ icon: 'data:image/png;base64,AAAA' }), 'data:image/png;base64,AAAA');
  // Begin and GeroWallet: the SVG, percent-encoded, with no ";base64".
  const svg = "data:image/svg+xml,%3Csvg width='27' height='26' xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E";
  assert.equal(walletIcon({ icon: svg }), svg);
  assert.equal(walletIcon({ icon: 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>' }), 'data:image/svg+xml;utf8,<svg xmlns="http://www.w3.org/2000/svg"/>');
  // Typhon: an address inside the extension, which this site's pages may not load (img-src 'self' data:).
  assert.equal(walletIcon({ icon: 'chrome-extension://abcdefghijklmnop/assets/typhon.png' }), null);
  assert.equal(walletIcon({ icon: 'https://example.com/wallet.png' }), null);
  assert.equal(walletIcon({ icon: 'data:text/html,<script>alert(1)</script>' }), null);
  assert.equal(walletIcon({ icon: 'data:image/svg+xmlish,' }), null);
  assert.equal(walletIcon({}), null);
});

test('a wallet that answers a no with nothing (null, or an empty object) instead of throwing is said to be not connected', async () => {
  const { enableWallet } = await import('./wallet.mjs');
  for (const [name, nothing] of [['GeroWallet', null], ['Begin Wallet', {}], ['somewallet', undefined]]) {
    const wallet = { name, apiVersion: '2.0.0', async enable() { return nothing; } };
    const label = name === 'Begin Wallet' ? 'Begin' : name === 'somewallet' ? 'Somewallet' : name;
    await assert.rejects(enableWallet(wallet, { askAgainMs: 1 }), (error) => {
      assert.equal(error.message, `${label} did not connect, so nothing was shared. If you said no in its window, choose it again when you are ready.`);
      assert.equal(error.reason, 'declined');
      return true;
    });
  }
  // Something that is there but is not a wallet's API is still a fault, in other words.
  await assert.rejects(enableWallet({ name: 'odd', apiVersion: '1', async enable() { return { hello: 1 }; } }, { askAgainMs: 1 }), /Could not connect\. Odd did not answer the way a Cardano wallet does\./);
});

test('wallets that say nothing about extensions, or throw bare objects, are known by their stake address and read all the same', async () => {
  const { accountKeysOf, keysShared } = await import('./auth.mjs');
  const { enableWallet, walletProblem, isRefusal, signTxProblem } = await import('./wallet.mjs');
  // Begin: its API has no getExtensions at all, and the wallet no supportedExtensions.
  const begin = { name: 'Begin Wallet', apiVersion: '2.6.3', icon: 'data:image/svg+xml,%3Csvg%3E', async isEnabled() { return true; }, async enable() { return { ...api(), async getChangeAddress() { return ''; }, experimental: { on() {}, off() {}, async getCollateral() { return []; } } }; } };
  const connected = await enableWallet(begin, { accountKeys: true });
  assert.equal(connected.label, 'Begin');
  assert.equal(await keysShared(connected.api), undefined);
  assert.deepEqual(await accountKeysOf(connected.api), []);
  // Eternl (seen, 2.3.5.0): once a site was granted CIP-104, getExtensions() lists it even on an API object
  // from a plain enable(), which has no `cip104`. No key, no window, no error.
  assert.deepEqual(await accountKeysOf({ async getExtensions() { return [{ cip: 30 }, { cip: 104 }]; }, experimental: { appVersion: {}, async getCollateral() { return []; } } }), []);
  // GeroWallet: getExtensions lists what was attached; asked plainly, nothing.
  assert.deepEqual(await accountKeysOf({ async getExtensions() { return []; } }), []);
  // Typhon: enable() refused is the bare object { code: -3 }, with no words at all; AccountChange is { code: -4, info }.
  assert.equal(isRefusal({ code: -3 }), true);
  assert.deepEqual(walletProblem({ code: -3 }, 'Typhon'), { reason: 'declined', text: 'Connection was declined, so nothing was shared.' });
  assert.equal(walletProblem({ code: -4, info: 'Account changed' }, 'Typhon').reason, 'account');
  // SecondFi (Yoroi): Error subclasses; its own five-minute timeout is APIError -2 "Request timed out".
  assert.equal(walletProblem(Object.assign(new Error('Request timed out'), { code: -2, info: 'Request timed out' }), 'SecondFi').reason, 'silent');
  assert.equal(signTxProblem({ code: 2, info: undefined }, 'Typhon'), 'You said no in the wallet, so nothing was sent.');
  assert.equal(signTxProblem({ code: undefined }, 'Typhon'), 'Typhon could not sign, so nothing was sent.');
});

test('an experimental method that answers at once, or throws, costs a wallet nothing', async () => {
  const { accountKeyOf } = await import('./auth.mjs');
  const key = 'cd'.repeat(64);
  // Not a promise: `.catch` on the answer would have thrown, and the account key would have been lost with it.
  assert.deepEqual(await accountKeyOf({ cip104: { async getAccountPub() { return key; } }, experimental: { getAccountIndex() { return 3; } } }), { publicKeyHex: key, index: 3 });
  assert.deepEqual(await accountKeyOf({ cip104: { async getAccountPub() { return key; } }, experimental: { getAccountIndex() { throw new Error('no'); } } }), { publicKeyHex: key, index: undefined });
});
