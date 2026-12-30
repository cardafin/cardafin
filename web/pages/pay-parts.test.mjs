// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  addressSays, exactPerson,
  accountName, amountText, receivingWords, assetBook, canSendAll, moveLabel, partyName, pickAccounts, plainError, plainNumber,
  receiptNo, recipientOf, rowNote, sinceText, toSmallest, unitsOf, usernameFrom, walletError, FEE_ROOM,
} from './pay-parts.mjs';

const DRIP = 'aa'.repeat(28) + '44524950';
const ART = 'bb'.repeat(28) + '417274';
const book = assetBook().learn([{ unit: DRIP, name: 'DRIP', ticker: 'DRIP', decimals: 6, kind: 'token' }, { unit: ART, name: 'IvanArt01', ticker: null, decimals: 0, kind: 'nft' }]);
const account = (name, walletId, ada, tokens = {}) => ({ rewardAddress: `stake_${name}`, walletId, name, spendable: String(BigInt(ada) * 1_000_000n), holdings: new Map(Object.entries(tokens).map(([unit, quantity]) => [unit, { unit, quantity: String(quantity) }])) });

test('names: an account, a move, who a payment was with', () => {
  assert.equal(accountName('Old shop (heavy)', 2), 'Old shop (heavy) /2');
  assert.equal(accountName('Ledger', null), 'Ledger');
  assert.equal(moveLabel('Grace · Account 1'), 'Grace /1');
  assert.equal(moveLabel('Paper · Account ?'), 'Paper');
  assert.equal(partyName({ direction: 'sent', counterpart: '@nadia' }), '@nadia');
  assert.equal(partyName({ direction: 'self', counterpart: 'Old shop (heavy) · Account 0' }), 'Old shop (heavy) /0');
  assert.match(partyName({ direction: 'sent', counterpart: `addr_test1${'q'.repeat(98)}` }), /^addr_test1qqqq…q{6}$/);
});

test('what the To box holds', () => {
  assert.deepEqual(recipientOf(' @Nadia '), { username: 'nadia' });
  assert.deepEqual(recipientOf('nadia'), { username: 'nadia' });
  assert.deepEqual(recipientOf('Nadia@Example.com'), { email: 'nadia@example.com' });
  assert.deepEqual(recipientOf('addr_test1vpjzv4vdu2e3k7'), { address: 'addr_test1vpjzv4vdu2e3k7' });
  assert.equal(recipientOf('no'), null);
  assert.equal(recipientOf('two words'), null);
  assert.equal(usernameFrom('/@Grace_K'), 'grace_k');
  assert.equal(usernameFrom('/person', '?u=@nadia'), 'nadia');
  assert.equal(usernameFrom('/@'), null);
  assert.equal(sinceText(Date.UTC(2026, 10, 15, 12)), 'On cardafin since November 2026');
});

test('amounts: ADA with its sign, a token with its ticker in front, an NFT by its name', () => {
  assert.equal(amountText('lovelace', '4800000', book, { sign: '-' }), '-₳4.80');
  assert.equal(amountText('lovelace', '169285', book), '₳0.169285', 'a fee keeps every decimal');
  assert.equal(amountText(DRIP, '1000000', book, { sign: '-' }), '-DRIP 1');
  assert.equal(amountText(DRIP, '12500000', book), 'DRIP 12.5');
  assert.equal(amountText(ART, '1', book, { sign: '+' }), '+IvanArt01');
  assert.equal(amountText('cc'.repeat(28) + '504c4f54', '3', book), 'PLOT 3', 'a token nobody described: its name from the unit');
  assert.equal(plainNumber('lovelace', '72200930000', book), '72200.93');
  assert.equal(plainNumber(DRIP, '1500000', book), '1.5');
  assert.equal(toSmallest('1,234.5', 6), '1234500000');
  assert.equal(toSmallest('2', 0), '2');
  assert.equal(toSmallest('2.5', 0), null);
  assert.equal(toSmallest('1.2345678', 6), null);
  assert.equal(toSmallest('abc', 6), null);
  assert.deepEqual(unitsOf({ [DRIP]: '1', lovelace: '2' }), ['lovelace', DRIP]);
  assert.equal(rowNote('Dec 12', 'The DRIP I owe you', 1), 'Dec 12, The DRIP I owe you, and 1 more');
  assert.equal(rowNote('Dec 12', null, 0), 'Dec 12');
  assert.equal(receiptNo('9e08c610ffff'), '9E08-C610');
});

test('which accounts it comes out of: one if one holds it, the one used last first, else the smallest; else as few as it takes, in one wallet if it can', () => {
  const everyday = account('everyday', 'w1', 200);
  const savings = account('savings', 'w1', 9000);
  const other = account('other', 'w2', 5000, { [DRIP]: 5_000_000 });
  const all = [savings, everyday, other];
  const names = (list) => list.map((a) => a.name);
  assert.deepEqual(names(pickAccounts(all, { lovelace: '50000000' })), ['everyday'], 'the smallest that covers it: savings stay out of sight');
  assert.deepEqual(names(pickAccounts(all, { lovelace: '50000000' }, 'stake_savings')), ['savings'], 'the one paid from last');
  assert.deepEqual(names(pickAccounts(all, { lovelace: '50000000' }, 'stake_gone')), ['everyday']);
  assert.deepEqual(names(pickAccounts(all, { lovelace: '6000000000' })), ['savings']);
  assert.deepEqual(names(pickAccounts(all, { lovelace: '9100000000' })), ['savings', 'everyday'], 'two accounts of one wallet before two wallets');
  assert.deepEqual(names(pickAccounts(all, { lovelace: '13000000000' })), ['savings', 'other'], 'two wallets when one cannot');
  assert.deepEqual(names(pickAccounts(all, { [DRIP]: '1000000' })), ['other'], 'a token comes out of the account that holds it');
  assert.deepEqual(names(pickAccounts(all, { [DRIP]: '1000000', lovelace: '8000000000' })), ['other', 'savings']);
  assert.deepEqual(pickAccounts(all, { lovelace: '99000000000' }), [], 'more than everything');
  assert.deepEqual(pickAccounts(all, { [DRIP]: '6000000' }), []);
  // All of an account's ADA cannot go: the fee comes out of it too.
  assert.deepEqual(names(pickAccounts([everyday], { lovelace: (200_000_000n - FEE_ROOM).toString() })), ['everyday']);
  assert.deepEqual(pickAccounts([everyday], { lovelace: '200000000' }), []);
  assert.equal(canSendAll(all, 'lovelace'), 14_200_000_000n);
  assert.equal(canSendAll(all, DRIP), 5_000_000n);
});

test('refusals, in plain words', () => {
  const api = (code, message, details) => Object.assign(new Error(message), { code, details, status: 400 });
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough ada for this payment and its fee', { needLovelace: '12669285', haveLovelace: '5000000' })), 'Not enough. With the network fee this takes ₳12.66, and the accounts ticked can send ₳5.00.');
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough of a token to send', { unit: DRIP }), { book }), 'Not enough DRIP in the accounts ticked.');
  // A second payment too soon after the first: never the node's own words.
  assert.equal(plainError(api('CONFLICT', 'Your last payment is still on its way. Try again in a few seconds.', { reason: 'inputs-spent', said: 'the network refused the transaction: ConwayUtxowFailure (UtxoFailure (BadInputsUTxO …' })), 'Your last payment is still on its way. Try again in a few seconds.');
  assert.equal(plainError(api('CONFLICT', 'anything', { reason: 'coins-on-their-way', held: 1 })), 'Your last payment is still on its way. Try again in a few seconds.');
  // A token with too little ADA beside it: the words say what the ADA is for, and what to do.
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough ada for this payment and its fee', { needLovelace: '1320000', haveLovelace: '1150000' }), { whose: 'your accounts', tokensOnly: true }),
    'Not enough ADA to send this. A little ADA has to travel with a token, and there is a network fee: ₳1.32 in all, and your accounts hold ₳1.15. Put some ADA in, then send again.');
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough ada to send your remaining tokens back to you', { needLovelace: '1150000' }), { tokensOnly: true }),
    'Not enough ADA to send this. A little ADA has to travel with a token, and a little has to stay with the tokens you keep. About ₳1.15 more would do. Put some ADA in, then send again.');
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough ada to send your remaining tokens back to you', { needLovelace: '1150000' })), 'Not enough ADA would be left to keep your other tokens in place. Send a little less ADA.');
  assert.equal(plainError(api('INSUFFICIENT_FUNDS', 'not enough ada for this payment and its fee', { needLovelace: '12669285', haveLovelace: '5000000' }), { whose: 'your accounts' }), 'Not enough. With the network fee this takes ₳12.66, and your accounts can send ₳5.00.');
  assert.match(plainError(api('WRONG_NETWORK', 'address is for network id 1, but…', { addressNetworkId: 1, network: 'Preview' })), /^That address is on Mainnet, and this is Preview\. Money sent across would be lost/);
  assert.match(plainError(api('WRONG_NETWORK', '…', { addressNetworkId: 0, network: 'Mainnet' })), /on a test network, and this is Mainnet/);
  assert.match(plainError(api('INVALID_ADDRESS', 'a reward (stake…) address is not a payment address')), /stake address/);
  assert.match(plainError(api('INVALID_ADDRESS', 'bech32 data part is too short')), /not a whole Cardano address/);
  assert.equal(plainError(api('INVALID_REQUEST', 'no one can be paid as @zed', { reason: 'not-found' }), { to: '@zed' }), 'Nobody on cardafin can be paid as @zed. Check the spelling.');
  assert.match(plainError(api('INVALID_REQUEST', 'no one on cardafin can be paid at that email', { reason: 'not-found' })), /at that email/);
  assert.equal(plainError(api('INVALID_REQUEST', '…', { reason: 'cannot-receive' }), { to: '@zed' }), '@zed cannot be paid yet: they have not added a wallet.');
  assert.match(plainError(api('INVALID_REQUEST', '…', { reason: 'self' })), /That is you/);
  assert.match(plainError(api('INVALID_REQUEST', '…', { reason: 'expired' })), /longer than 15 minutes/);
  assert.match(plainError(api('RATE_LIMITED', '…', { reason: 'payer-open' })), /waiting to be signed/);
  assert.equal(plainError(new Error('something else')), 'Something else.');
  assert.equal(walletError({ code: 2, info: 'the person declined to sign the transaction' }, 'Grace'), 'You said no in the wallet, so nothing was sent.');
  assert.equal(walletError({ code: 1, info: 'this wallet does not hold every key this transaction needs' }, 'Grace'), 'The wallet in this browser is not on Grace. Open Grace in your wallet, then sign again.');
  assert.match(walletError({ info: 'the wallet is locked' }, 'Grace'), /Unlock it/);
});

test('an address the server looked at: nothing to say when it can be paid, else what is wrong, in plain words', () => {
  assert.equal(addressSays({ valid: true }, 'Preview'), null);
  assert.equal(addressSays({ valid: false, reason: 'address network id 1 does not match Preview' }, 'Preview'), 'This address is on another network. This is Preview, and money sent across would be lost.');
  assert.equal(addressSays({ valid: false, reason: 'bad checksum' }, 'Preview'), 'This is not a whole Cardano address. Check that nothing was cut off when it was copied.');
  assert.equal(addressSays(undefined, 'Preview'), 'This is not a whole Cardano address. Check that nothing was cut off when it was copied.');
});

test('a whole username is taken as typed; the beginning of one is not', () => {
  const people = [{ username: 'ben', displayName: 'Ben' }, { username: 'benny' }];
  assert.deepEqual(exactPerson('ben', people), { username: 'ben', displayName: 'Ben' });
  assert.equal(exactPerson('be', people), undefined);
  assert.equal(exactPerson('', people), undefined);
  assert.equal(exactPerson('ben', undefined), undefined);
});

test('after adding a wallet: which wallet payments to the name go to, and the way back when they moved', () => {
  const grace = { walletId: 'w2', walletName: 'Grace', rewardAddress: 'stake_test1graceaaaaaaaaaaaaaaaaaa222222', accountIndex: 0 };
  const lace = { walletId: 'w1', walletName: 'Lace', rewardAddress: 'stake_test1laceaaaaaaaaaaaaaaaaaaa111111', accountIndex: null };
  assert.equal(receivingWords({ wallet: { id: 'w2' } }, 'maya'), null, 'an older server says nothing: nothing is claimed');
  assert.equal(receivingWords({ wallet: { id: 'w2' }, receiving: null }, 'maya'), null);
  // Moved: said plainly, with where they went before and the account to switch back to.
  assert.deepEqual(receivingWords({ wallet: { id: 'w2' }, receiving: { ...grace, moved: true, was: lace } }, 'maya'), {
    moved: true,
    text: 'Payments to @maya now go to Grace. Before, they went to Lace.',
    back: { rewardAddress: lace.rewardAddress, label: 'Switch back to Lace' },
  });
  // Not moved: the wallet just added is not the one paid, and that is said too.
  assert.deepEqual(receivingWords({ wallet: { id: 'w2' }, receiving: { ...lace, moved: false, was: null } }, 'maya'), { moved: false, text: 'Payments to @maya still go to Lace.', back: null });
  assert.equal(receivingWords({ wallet: { id: 'w1' }, receiving: { ...lace, moved: false, was: null } }, null).text, 'Payments to your name go to Lace.');
  // Two wallets of one name are told apart; two accounts of one wallet go by their number.
  const twin = receivingWords({ wallet: { id: 'w2' }, receiving: { ...grace, walletName: 'Lace', moved: true, was: lace } }, 'maya');
  assert.equal(twin.text, 'Payments to @maya now go to Lace (stake_test1…222222). Before, they went to Lace (stake_test1…111111).');
  const account = receivingWords({ wallet: { id: 'w2' }, receiving: { ...grace, moved: true, was: { ...grace, accountIndex: 1, rewardAddress: 'stake_test1x' } } }, 'maya');
  assert.equal(account.back.label, 'Switch back to Grace /1');
  assert.equal(/NFT|recover/i.test(JSON.stringify([twin, account])), false);
});
