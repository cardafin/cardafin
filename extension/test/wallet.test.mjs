// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The wallet by itself, with no website in it: a new address every time,
// its coins and what is written on them, a payment built, shown, signed and
// sent, staking, tidying up, the address book and the history.

import assert from 'node:assert/strict';
import { createPublicKey, verify } from 'node:crypto';
import test from 'node:test';

import { refOf } from '../lib/coins.js';
import { ROLE, accountView, baseAddress, enterpriseAddress } from '../lib/xpub.js';
import { inspectTx, keyHashOf, poolIdOf } from '../vendor/core/tx.js';
import { fromHex } from '../vendor/keys/bytes.js';
import { fakeProvider, harness, PASSWORD } from './harness.mjs';
import { STRANGER } from './txs.mjs';
import { ACCOUNTS, PHRASE } from './vectors.mjs';

const A0 = ACCOUNTS[0].networks[0];
const VIEW = accountView(ACCOUNTS[0].accountPublicKeyHex);
const DRIP = 'ab'.repeat(28) + '44524950';
const coin = (n, address, lovelace, extra = {}) => ({ txHash: n.toString(16).padStart(2, '0').repeat(32), outputIndex: 0, address, assets: { lovelace: BigInt(lovelace), ...extra } });

async function wallet({ utxos = [coin(1, A0.first, 50_000_000)], addresses = [A0.first], account, history, assets, mainnetSending = false } = {}) {
  const provider = fakeProvider({ addresses, utxos, lookup: [], chain: true, account, history, assets });
  const h = await harness({ provider, mainnetSending });
  const { walletId } = await h.ui('importWallet', { text: PHRASE, name: 'Vector' });
  return Object.assign(h, { walletId });
}

/** Every witness of a submitted transaction is a true signature of its body, by a key the body names. */
function checkSigned(hex) {
  const tx = inspectTx(fromHex(hex));
  assert.ok(tx.ok);
  assert.ok(tx.value.witnesses.length > 0);
  for (const w of tx.value.witnesses) {
    const key = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(w.vkey, 'hex')]), format: 'der', type: 'spki' });
    assert.equal(verify(null, Buffer.from(tx.value.hash, 'hex'), key, Buffer.from(w.signature, 'hex')), true, 'a true signature of the body');
  }
  assert.deepEqual(tx.value.witnesses.map((w) => keyHashOf(w.vkey)).sort(), tx.value.requiredSigners.slice().sort(), 'exactly the keys the body names');
  return tx.value;
}

test('receive: a new address every time, never one handed out before; its place in the wallet is said', async () => {
  const h = await wallet();
  const a = await h.ui('receiveAddress', { label: 'rent' });
  const b = await h.ui('receiveAddress', {});
  const c = await h.ui('receiveAddress', {});
  assert.equal(new Set([a.address, b.address, c.address]).size, 3);
  assert.deepEqual([a.index, b.index, c.index], [1, 2, 3], 'the first address has been used: the next three are new');
  assert.equal(a.address, await VIEW.base(0, ROLE.external, 1));
  assert.deepEqual([a.private, a.reused, a.path, a.label, a.gapLeft], [false, false, "m/1852'/1815'/0'/0/1", 'rent', 19]);
  assert.deepEqual(a.warnings, []);
  // What was handed out is remembered across a restart of the worker, and across a lock.
  h.restart();
  assert.equal((await h.ui('receiveAddress', {})).index, 4);
  const listed = await h.ui('addresses', {});
  assert.deepEqual(listed.addresses.map((x) => [x.index, x.kind, x.used, x.label]), [[null, 'base', true, null], [1, 'base', false, 'rent'], [2, 'base', false, null], [3, 'base', false, null], [4, 'base', false, null]]);
  assert.equal(listed.stakeAddress, A0.reward);
});

test('receive: twenty addresses past the last used one is as far as other wallets look; after that the same one is given again, and said', async () => {
  const h = await wallet();
  let last;
  for (let i = 0; i < 20; i += 1) last = await h.ui('receiveAddress', {});
  assert.deepEqual([last.index, last.reused, last.gapLeft], [20, false, 0]);
  const again = await h.ui('receiveAddress', {});
  assert.deepEqual([again.index, again.reused, again.address], [20, true, last.address]);
  assert.match(again.warnings[0], /^20 addresses have been handed out and none of them has been paid yet/);
});

test('a private address has no stake part, shares no key with any ordinary address, and its coin is found again', async () => {
  const h = await wallet();
  const p = await h.ui('receiveAddress', { private: true });
  assert.equal(p.private, true);
  assert.equal(p.address, enterpriseAddress(0, await VIEW.hashAt(ROLE.external, 1)));
  assert.match(p.address, /^addr_test1v/, 'an address with no stake key in it');
  assert.match(p.warnings[0], /nothing ties it to your other addresses\..*earns no staking rewards.*will not list it/s);
  // The ordinary address handed out next does not use the same key: index 1 is taken.
  const next = await h.ui('receiveAddress', {});
  assert.equal(next.index, 2);
  // A site, too, is never offered an "unused" or change address at an index a private address has.
  h.provider.utxoList.push(coin(2, p.address, 9_000_000));
  const coins = await h.ui('coins', {});
  assert.deepEqual(coins.coins.map((c) => [c.lovelace, c.private]), [['50000000', false], ['9000000', true]]);
  assert.equal(coins.clusters, 2);
  assert.equal(coins.total.lovelace, '59000000');
  // A site connected to this account is not shown the private coin or its address: it would spend it with the rest.
  await h.approve('enable');
  const { decodeValue } = await import('../lib/cip30.js');
  assert.equal(decodeValue(await h.page('getBalance')).lovelace, 50_000_000n);
  assert.equal((await h.page('getUtxos')).length, 1);
  const { addressBytes } = await import('../vendor/keys/cip30.js');
  const { toHex } = await import('../vendor/keys/bytes.js');
  const shown = [...(await h.page('getUsedAddresses')), ...(await h.page('getUnusedAddresses')), await h.page('getChangeAddress')];
  assert.ok(!shown.includes(toHex(addressBytes(p.address))));
  assert.ok(!shown.includes(toHex(addressBytes(await VIEW.base(0, ROLE.external, 1)))), 'nor is the same key offered to it as an ordinary "unused" address');
});

test('coins: a label, a frozen mark; a frozen coin is not spent', async () => {
  const a = coin(1, A0.first, 50_000_000);
  const b = coin(2, A0.first, 8_000_000);
  const h = await wallet({ utxos: [a, b] });
  await h.ui('labelCoin', { ref: refOf(a), label: '  salary ‮ December ' });
  await h.ui('labelAddress', { address: A0.first, label: 'main' });
  await h.ui('freezeCoin', { ref: refOf(a) });
  const { coins, total } = await h.ui('coins', {});
  assert.deepEqual(coins.map((c) => [c.ref, c.label, c.addressLabel, c.frozen]), [[refOf(a), 'salary December', 'main', true], [refOf(b), null, 'main', false]], 'the label is kept clean of characters that turn a line round');
  assert.deepEqual(total, { lovelace: '58000000', frozenLovelace: '50000000' });
  await assert.rejects(h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '20000000' }] }), { code: 'INSUFFICIENT_FUNDS' }, 'the frozen coin is not touched');
  const q = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2000000' }] });
  assert.deepEqual(q.inputs, [refOf(b)]);
  await h.ui('labelCoin', { ref: refOf(a), label: '' });
  await h.ui('freezeCoin', { ref: refOf(a), frozen: false });
  assert.deepEqual((await h.ui('coins', {})).coins.map((c) => [c.label, c.frozen]), [[null, false], [null, false]]);
  for (const bad of ['', 'zz#0', `${'11'.repeat(32)}#x`]) await assert.rejects(h.ui('freezeCoin', { ref: bad }), { code: 'INVALID' });
  // Labels and frozen marks are in the encrypted part: nothing of them is readable on disk.
  await h.ui('labelCoin', { ref: refOf(b), label: 'from the garage sale' });
  assert.ok(!JSON.stringify(await h.raw()).includes('garage'));
});

test('pay: put together, shown in the same words a site\'s request would be, signed, sent — and the signatures are true', async () => {
  const h = await wallet();
  const q = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2500000' }] });
  assert.equal(q.kind, 'send');
  assert.equal(q.canSign, true);
  assert.equal(q.view.title, 'Pay ₳2.50');
  assert.equal(q.view.lead, 'Check it, then send.');
  assert.equal(q.view.action, 'Send');
  const pays = q.view.rows.find((r) => r.label === 'You pay').lines[0].text;
  assert.equal(pays, `₳${(2.5 + Number(q.fee) / 1e6).toFixed(6).replace(/0+$/, '').replace(/\.(\d)$/, '.$10')}`);
  assert.equal(q.view.rows.find((r) => r.label === 'To someone else').lines[0].full, STRANGER);
  assert.deepEqual(q.links, []);
  assert.deepEqual(q.recipients.map((r) => [r.valid, r.own, r.paidBefore, r.book]), [[true, false, null, null]]);
  assert.equal(h.provider.submitted.length, 0, 'nothing is sent by asking');

  const { txHash } = await h.ui('confirmDraft', { draftId: q.draftId });
  assert.equal(txHash, 'ab'.repeat(32));
  const tx = checkSigned(h.provider.submitted[0]);
  assert.equal(tx.hash, q.txHash, 'what was signed is what was shown');
  assert.deepEqual(tx.outputs[0], { address: STRANGER, assets: { lovelace: 2_500_000n }, datum: false, scriptRef: false });
  assert.equal(tx.outputs[1].address, await VIEW.base(0, ROLE.internal, 0), 'change to a new change address of the account');
  assert.equal(tx.ttl, 1000 + 7200);
  await assert.rejects(h.ui('confirmDraft', { draftId: q.draftId }), { code: 'NOT_FOUND' }, 'a draft is sent once');
  assert.deepEqual((await h.ui('state')).activity[0].kind, 'send');
});

test('pay: many people at once, ADA and tokens together; send everything; coins picked by hand', async () => {
  const a = coin(1, A0.first, 50_000_000, { [DRIP]: 1000n });
  const b = coin(2, A0.first, 6_000_000);
  const h = await wallet({ utxos: [a, b] });
  const other = enterpriseAddress(0, '7d'.repeat(28));
  const q = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '3000000', assets: [{ unit: DRIP, quantity: '250' }] }, { address: other, assets: [{ unit: DRIP, quantity: '10' }] }] });
  assert.match(q.view.title, /^Pay 2 addresses/);
  assert.equal(q.view.rows.filter((r) => r.label === 'To someone else').length, 2);
  assert.ok(BigInt(q.minAdaAdded) > 1_000_000n);
  assert.match(q.view.notes.join(' '), /ADA was added: every payment that carries tokens must carry at least that much ADA/);
  await h.ui('confirmDraft', { draftId: q.draftId });
  const tx = checkSigned(h.provider.submitted[0]);
  assert.equal(tx.outputs[0].assets[DRIP], 250n);
  assert.equal(tx.outputs[1].assets[DRIP], 10n);

  const all = await h.ui('quoteSend', { recipients: [{ address: STRANGER }], sendAll: true });
  assert.equal(all.inputs.length, 2);
  assert.deepEqual(all.change, []);
  await h.ui('discardDraft', { draftId: all.draftId });
  await assert.rejects(h.ui('confirmDraft', { draftId: all.draftId }), { code: 'NOT_FOUND' });

  const byHand = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '1000000' }], coins: [refOf(b)] });
  assert.deepEqual(byHand.inputs, [refOf(b)]);
  await assert.rejects(h.ui('quoteSend', { recipients: [{ address: 'addr1nonsense', lovelace: '1' }] }), { code: 'INVALID', message: 'That is not a Cardano address.' });
  await assert.rejects(h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '1000000' }, { address: 'x', lovelace: '1' }] }), { code: 'INVALID', message: 'Recipient 2: That is not a Cardano address.' });
});

test('a private coin pays without naming the account: it is spent alone, and its change goes to a new private address that is remembered', async () => {
  const h = await wallet();
  const p = await h.ui('receiveAddress', { private: true });
  h.provider.utxoList.length = 0;
  h.provider.utxoList.push(coin(3, p.address, 20_000_000));
  const q = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '4000000' }] });
  assert.deepEqual(q.links, []);
  assert.match(q.change[0].address, /^addr_test1v/, 'not an address with the stake key in it');
  assert.equal(q.change[0].address, enterpriseAddress(0, await VIEW.hashAt(ROLE.internal, 0)));
  await h.ui('confirmDraft', { draftId: q.draftId });
  checkSigned(h.provider.submitted[0]);
  const listed = (await h.ui('addresses', {})).addresses.filter((a) => a.kind === 'private');
  assert.deepEqual(listed.map((a) => [a.role, a.index, a.label]), [[0, 1, null], [1, 0, 'change']]);
  // Together with an ordinary coin, the payment says what it shows.
  h.provider.utxoList.push(coin(4, A0.first, 5_000_000));
  const merged = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '22000000' }] });
  assert.equal(merged.links.length, 1);
  assert.match(merged.view.notes.join(' '), /This payment shows that addresses .* belong to one wallet/);
});

test('who is paid: an address paid before, one from the address book (checked or not), one that only looks like a friend\'s, a contract, a wrong network', async () => {
  const h = await wallet({ utxos: [coin(1, A0.first, 50_000_000), coin(2, A0.first, 30_000_000)] });
  const first = await h.ui('quoteSend', { recipients: [{ address: STRANGER, lovelace: '2000000' }] });
  assert.deepEqual(first.view.warnings, []);
  await h.ui('confirmDraft', { draftId: first.draftId });
  h.provider.utxoList.shift();
  const again = await h.ui('checkRecipient', { address: STRANGER });
  assert.deepEqual(again.paidBefore, { count: 1, last: h.now() });
  assert.match(again.warnings[0], /You have paid this address once before\. Paying an address again lets anyone see the payments go to the same person\./);

  const ben = enterpriseAddress(0, '5a'.repeat(28));
  const { contact } = await h.ui('saveContact', { name: 'Ben', address: ben, note: 'from the market' });
  assert.equal(contact.verified, false);
  let r = await h.ui('checkRecipient', { address: ben });
  assert.deepEqual(r.book, { id: contact.id, name: 'Ben', verified: false });
  assert.match(r.warnings[0], /“Ben” is in your address book, but you have not checked this address with them\./);
  await h.ui('verifyContact', { id: contact.id });
  r = await h.ui('checkRecipient', { address: ben });
  assert.deepEqual([r.book.verified, r.warnings], [true, []]);
  const q = await h.ui('quoteSend', { recipients: [{ address: ben, lovelace: '1500000' }] });
  const row = q.view.rows.find((x) => x.label === 'To Ben');
  assert.deepEqual(row.lines[0], { text: 'In your address book. You checked this address.', book: true, verified: true });
  assert.equal(row.lines[1].full, ben, 'the address itself stays in sight');

  assert.equal((await h.ui('checkRecipient', { address: A0.first })).own, true);
  const contract = (await import('../vendor/keys/bech32.js')).encode('addr_test', Uint8Array.from([0x70, ...Buffer.alloc(28, 9)]));
  r = await h.ui('checkRecipient', { address: contract });
  assert.equal(r.contract, true);
  assert.match(r.warnings[0], /smart contract's address/);
  const mainnet = enterpriseAddress(1, '5a'.repeat(28));
  assert.deepEqual((({ valid, reason }) => [valid, reason])(await h.ui('checkRecipient', { address: mainnet })), [false, 'That address is for another network.']);
});

test('the look-alike check itself: an address that starts and ends like one in the book, and is not it', async () => {
  const h = await wallet();
  const ben = enterpriseAddress(0, '5a'.repeat(28));
  // Put two addresses in the book state directly that share their first twelve and last six characters with a third.
  const fake = `${ben.slice(0, 12)}${'q'.repeat(ben.length - 18)}${ben.slice(-6)}`;
  const stored = await h.stored();
  stored.data.book.push({ id: 'c-1', name: 'Ben', address: fake, verified: true, note: null, at: 1 });
  await h.storage.set({ wallet: stored });
  h.restart();
  await h.ui('unlock', { password: PASSWORD });
  const r = await h.ui('checkRecipient', { address: ben });
  assert.deepEqual(r.lookalike, { of: fake, name: 'Ben' });
  assert.match(r.warnings[0], /starts or ends like “Ben” in your address book, but it is a different address\. Check every character before you pay\./);
});

const POOL = poolIdOf('77'.repeat(28));

test('staking from the wallet: start, collect, set the vote, stop — each shown before it is signed', async () => {
  const h = await wallet();
  assert.deepEqual(await h.ui('stakingInfo', {}), { stakeAddress: A0.reward, registered: false, poolId: null, rewards: '0', drep: null, deposit: '0', known: true });
  assert.equal((await h.ui('pools', { query: 'test' })).pools[0].ticker, 'TEST');

  const start = await h.ui('quoteStake', { action: 'delegate', poolId: POOL });
  assert.equal(start.view.title, `Stake with the pool ${POOL.slice(0, 12)}…${POOL.slice(-6)}`);
  assert.equal(start.deposit, '2000000');
  assert.equal(start.view.action, 'Stake');
  assert.deepEqual(start.view.rows.find((r) => r.label === 'Staking').lines.map((l) => l.text.slice(0, 30)), ['Registers your account for sta', 'Stakes your account with the p']);
  await h.ui('confirmDraft', { draftId: start.draftId });
  const tx = checkSigned(h.provider.submitted[0]);
  assert.deepEqual(tx.certificates.map((c) => c.type), ['stakeRegistration', 'stakeDelegation']);

  h.provider.account_ = { registered: true, poolId: POOL, rewards: 3_300_000n, controlled: 0n, drep: null, deposit: 2_000_000n };
  const collect = await h.ui('quoteStake', { action: 'withdraw' });
  assert.equal(collect.view.title, 'Collect ₳3.30 of rewards');
  assert.equal(collect.governance, 'abstain');
  assert.match(collect.view.notes.join(' '), /This also sets yours to abstain; you can change it any time\./);
  assert.equal(collect.withdrawn, '3300000');

  const vote = await h.ui('quoteStake', { action: 'vote', drep: 'noConfidence' });
  assert.equal(vote.view.title, 'Choose how your vote is cast');
  assert.match(vote.view.rows.find((r) => r.label === 'Staking').lines[0].text, /Sets the vote of your account to no confidence\./);
  await h.ui('confirmDraft', { draftId: vote.draftId });
  assert.deepEqual(checkSigned(h.provider.submitted[1]).certificates.map((c) => [c.type, c.drep.kind]), [['voteDelegation', 'noConfidence']]);

  const stop = await h.ui('quoteStake', { action: 'stop' });
  assert.equal(stop.view.title, 'Stop staking');
  assert.equal(stop.refund, '2000000');
  await assert.rejects(h.ui('quoteStake', { action: 'delegate', poolId: POOL }), { code: 'INVALID', message: 'This account already stakes with that pool.' });
});

test('tidy up: small coins into one, at a new address of the account, with what it shows said first', async () => {
  const h = await wallet({ utxos: [coin(1, A0.first, 1_500_000), coin(2, A0.first, 1_700_000), coin(3, A0.first, 90_000_000)] });
  const q = await h.ui('quoteSweep', {});
  assert.equal(q.kind, 'sweep');
  assert.equal(q.inputs.length, 2, 'the big coin is not dust');
  assert.equal(q.view.title, 'Move money between your own addresses');
  assert.deepEqual(q.links, [], 'both at one address of the account: nothing new is shown');
  await h.ui('confirmDraft', { draftId: q.draftId });
  assert.equal(checkSigned(h.provider.submitted[0]).outputs.length, 1);
  // With a private coin among them, the warning comes first.
  const p = await h.ui('receiveAddress', { private: true });
  h.provider.utxoList.push(coin(4, p.address, 1_200_000));
  const mixed = await h.ui('quoteSweep', {});
  assert.match(mixed.view.warnings[0], /^Tidying up puts these coins into one\. Anyone can then see that their addresses belong to one wallet\.$/);
  assert.equal(mixed.links.length, 1);
});

test('mainnet: the wallet builds and shows a payment, and does not sign or send it — unless this build turned that on', async () => {
  const mainCoin = coin(1, ACCOUNTS[0].networks[1].first, 50_000_000);
  const to = enterpriseAddress(1, '8e'.repeat(28));
  const h = await wallet({ utxos: [mainCoin], addresses: [mainCoin.address] });
  await h.ui('setNetwork', { network: 'mainnet' });
  await assert.rejects(h.ui('quoteSend', { recipients: [{ address: to, lovelace: '2000000' }] }), { code: 'REFUSED', message: /Mainnet is read-only in this version/ });
  assert.equal(h.provider.submitted.length, 0);
  assert.equal((await h.ui('state')).mainnetSending, false);

  const on = await wallet({ utxos: [mainCoin], addresses: [mainCoin.address], mainnetSending: true });
  await on.ui('setNetwork', { network: 'mainnet' });
  const q = await on.ui('quoteSend', { recipients: [{ address: to, lovelace: '2000000' }] });
  assert.equal(q.canSign, true);
  await on.ui('confirmDraft', { draftId: q.draftId });
  assert.equal(on.provider.submitted.length, 1);
});

test('the address book: add, change, check, remove; an address is in it once; a changed address is unchecked again; all of it encrypted', async () => {
  const h = await wallet();
  const ben = enterpriseAddress(0, '5a'.repeat(28));
  const carol = enterpriseAddress(0, '6b'.repeat(28));
  const { contact } = await h.ui('saveContact', { name: ' Ben​ the baker ', address: ben });
  assert.equal(contact.name, 'Ben the baker');
  await assert.rejects(h.ui('saveContact', { name: 'Ben again', address: ben }), { code: 'INVALID', message: 'That address is already in your address book, as “Ben the baker”.' });
  await assert.rejects(h.ui('saveContact', { name: '', address: carol }), { code: 'INVALID' });
  await assert.rejects(h.ui('saveContact', { name: 'x', address: 'nonsense' }), { code: 'INVALID' });
  await h.ui('verifyContact', { id: contact.id });
  const renamed = (await h.ui('saveContact', { id: contact.id, name: 'Ben', address: ben })).contact;
  assert.deepEqual([renamed.name, renamed.verified], ['Ben', true], 'a new name keeps the check');
  const moved = (await h.ui('saveContact', { id: contact.id, name: 'Ben', address: carol })).contact;
  assert.equal(moved.verified, false, 'a new address has not been checked');
  assert.equal((await h.ui('contacts', {})).contacts.length, 1);
  assert.ok(!JSON.stringify(await h.raw()).includes(carol) && !JSON.stringify(await h.raw()).includes('Ben'));
  await h.ui('removeContact', { id: contact.id });
  assert.deepEqual((await h.ui('contacts', {})).contacts, []);
  await assert.rejects(h.ui('verifyContact', { id: 'c-none' }), { code: 'NOT_FOUND' });
});

test('history: what each transaction meant for the account, names from the address book, and a CSV made here', async () => {
  const ben = enterpriseAddress(0, '5a'.repeat(28));
  const history = [
    { hash: 'aa'.repeat(32), at: Date.UTC(2026, 11, 22, 9), block: 9, fee: 180_000n, inputs: [{ address: A0.first, assets: { lovelace: 10_000_000n } }], outputs: [{ address: ben, assets: { lovelace: 3_000_000n } }, { address: A0.first, assets: { lovelace: 6_820_000n } }], certs: [], withdrawals: [], mint: {} },
    { hash: 'bb'.repeat(32), at: Date.UTC(2026, 11, 21, 9), block: 8, fee: 170_000n, inputs: [{ address: ben, assets: { lovelace: 12_000_000n } }], outputs: [{ address: A0.first, assets: { lovelace: 10_000_000n } }], certs: [], withdrawals: [], mint: {} },
  ];
  const h = await wallet({ history });
  await h.ui('saveContact', { name: 'Ben', address: ben });
  const { rows, more } = await h.ui('history', {});
  assert.deepEqual(rows.map((r) => [r.kind, r.lovelace, r.feePaid, r.counterparties, r.labels]), [['sent', '-3180000', true, [ben], ['Ben']], ['received', '10000000', false, [ben], ['Ben']]]);
  assert.equal(more, null);
  const file = await h.ui('historyCsv', {});
  assert.match(file.filename, /^cardafin-Vector-2026-12-23\.csv$/);
  assert.equal(file.rows, 2);
  const lines = file.csv.split('\r\n');
  assert.equal(lines[1], `2026-12-22 09:00:00,sent,-3.180000,0.180000,,${ben},Ben,${'aa'.repeat(32)}`);
});

test('coins past a long run of emptied addresses are still the account\'s: a reader that names only funded addresses leaves holes longer than the gap', async () => {
  // Seen on the devnet: after a few dozen payments Heidi's newest change lay at change address 30-something, every
  // one before it emptied; Yaci Store names only addresses that hold a coin; the wallet's walk stopped 20 past the
  // last one it knew, and Home showed 3,076 of her 3,691 ada.
  const far = await VIEW.base(0, ROLE.internal, 37);
  const further = await VIEW.base(0, ROLE.external, 64);
  const notOurs = baseAddress(0, '5a'.repeat(28), await VIEW.stakeHash());
  const h = await wallet({ utxos: [coin(1, A0.first, 50_000_000), coin(2, far, 7_000_000), coin(3, further, 3_000_000), coin(4, notOurs, 9_000_000)], addresses: [A0.first, far, further, notOurs] });
  const { assets } = await h.ui('assets', {});
  assert.equal(assets[0].quantity, '60000000', 'all three coins of the account count; the address with our stake key and somebody else\'s payment key does not');
  assert.deepEqual((await h.ui('coins', {})).coins.map((c) => c.address).sort(), [A0.first, far, further].sort());
  // And they can be spent: the wallet finds the key of each.
  const quote = await h.ui('quoteSend', { recipients: [{ address: enterpriseAddress(0, '5b'.repeat(28)), lovelace: '58000000' }] });
  assert.equal(quote.inputs.length, 3);
  assert.equal(quote.canSign, true);
});

test('history: a payment at an address the wallet handed out stays listed after that address is emptied, whatever the reader lists', async () => {
  // Seen on the devnet: Yaci Store lists for a stake key only the addresses that hold a coin now. A payment received
  // at an address handed out on Receive, and spent since, was gone from the wallet's history.
  const ben = enterpriseAddress(0, '5a'.repeat(28));
  const h = await wallet({ history: [] });
  await h.ui('receiveAddress', {});
  const given = await h.ui('receiveAddress', {});
  assert.equal(given.index, 2);
  h.provider.history.push(
    { hash: 'cc'.repeat(32), at: Date.UTC(2026, 11, 22, 9), block: 9, fee: 170_000n, inputs: [{ address: given.address, assets: { lovelace: 7_000_000n } }], outputs: [{ address: ben, assets: { lovelace: 6_830_000n } }], certs: [], withdrawals: [], mint: {} },
    { hash: 'dd'.repeat(32), at: Date.UTC(2026, 11, 21, 9), block: 8, fee: 170_000n, inputs: [{ address: ben, assets: { lovelace: 9_000_000n } }], outputs: [{ address: given.address, assets: { lovelace: 7_000_000n } }], certs: [], withdrawals: [], mint: {} },
  );
  // The reader names only the account's first address: the one that was handed out holds nothing now.
  assert.deepEqual(h.provider.addresses, [A0.first]);
  const { rows } = await h.ui('history', {});
  assert.deepEqual(rows.map((r) => [r.hash.slice(0, 2), r.kind, r.lovelace]), [['cc', 'sent', '-7000000'], ['dd', 'received', '7000000']]);
  assert.equal((await h.ui('historyCsv', {})).rows, 2);
});

test('history with a reader that lists only addresses holding a coin: a change address that was emptied is still asked about', async () => {
  // Seen on the devnet: "move to another pool" came out of a change address and went back to it, the next
  // transaction emptied it, and both were gone from the wallet's history (the other readers list every address used).
  // (The account's first unused change address is always asked about: the emptied one here is the second, the coin lies at the third.)
  const change0 = await VIEW.base(0, ROLE.internal, 1);
  const change1 = await VIEW.base(0, ROLE.internal, 2);
  const history = [
    { hash: 'ee'.repeat(32), at: Date.UTC(2026, 11, 22, 10), block: 10, fee: 170_000n, inputs: [{ address: change0, assets: { lovelace: 9_000_000n } }], outputs: [{ address: change1, assets: { lovelace: 8_830_000n } }], certs: [], withdrawals: [], mint: {} },
    { hash: 'ff'.repeat(32), at: Date.UTC(2026, 11, 22, 9), block: 9, fee: 170_000n, inputs: [{ address: change0, assets: { lovelace: 9_170_000n } }], outputs: [{ address: change0, assets: { lovelace: 9_000_000n } }], certs: [], withdrawals: [], mint: {} },
  ];
  // The coin lies at the later change address now: the earlier one holds nothing, and is not named.
  const h = await wallet({ history, addresses: [change1], utxos: [coin(1, change1, 8_830_000)] });
  assert.deepEqual((await h.ui('history', {})).rows.map((r) => r.hash.slice(0, 2)), ['ee'], 'as any reader is asked: the addresses it names');
  h.provider.listsFundedOnly = true;
  assert.deepEqual((await h.ui('history', {})).rows.map((r) => r.hash.slice(0, 2)), ['ee', 'ff'], 'such a reader is asked about the emptied address too');
});

test('tokens: names from the token\'s own metadata; one that calls itself ADA is shown by its policy; no picture is fetched', async () => {
  const FAKE = 'cd'.repeat(28) + Buffer.from('ADA').toString('hex');
  const assets = { [DRIP]: { name: 'Drip', ticker: 'DRIP', decimals: 2, image: 'https://ipfs.io/ipfs/QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG', isNft: false, description: 'A test token' }, [FAKE]: { name: 'ADA', ticker: 'ADA', decimals: 6, image: 'data:image/png;base64,iVBORw0KGgo=', isNft: false } };
  let fetched = 0;
  const h = await wallet({ utxos: [coin(1, A0.first, 50_000_000, { [DRIP]: 12345n, [FAKE]: 5n })], assets });
  const real = globalThis.fetch;
  globalThis.fetch = async () => { fetched += 1; throw new Error('no network in tests'); };
  try {
    const { assets: list, loadTokenPictures } = await h.ui('assets', {});
    assert.equal(loadTokenPictures, false);
    assert.deepEqual(list.map((a) => [a.name, a.text, a.suspicious, a.picture.kind]), [['ADA', '50', false, 'none'], ['Drip', '123.45', false, 'remote'], [`token ${FAKE.slice(0, 8)}…${FAKE.slice(50, 56)}`, '0.000005', true, 'inline']]);
    assert.equal(list[1].ticker, 'DRIP');
    assert.equal(list[2].ticker, null, 'it does not get to call itself ADA in the ticker either');
    assert.deepEqual(await h.ui('tokenPicture', { unit: DRIP }), { url: null, reason: 'off' });
    assert.equal(fetched, 0, 'nothing was fetched');
  } finally {
    globalThis.fetch = real;
  }
});
