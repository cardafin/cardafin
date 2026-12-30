// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every drawing of the site, by name: plain data for web/diagram.mjs.
// Help, the 5-minute tour and the Contracts pages all draw from here, so the
// same thing is the same picture everywhere. `alt` is what a screen reader
// says in place of the picture; `caption` is a line under it.

/** A contract in three boxes: what goes in, what the rule waits for, what comes out. */
const contract = (alt, put, rule, out, caption) => ({
  alt, caption, bw: 152,
  nodes: [
    { id: 'in', at: [0, 0], n: 1, title: put[0], sub: put[1] },
    { id: 'rule', at: [1, 0], n: 2, kind: 'on', title: 'The rule waits for', sub: rule },
    { id: 'out', at: [2, 0], n: 3, title: out[0], sub: out[1] },
  ],
  arrows: [
    { from: 'in', to: 'rule', label: 'goes in' },
    { from: 'rule', to: 'out', label: 'comes out', on: true },
  ],
});

export const DIAGRAMS = {
  // ---- the tour -------------------------------------------------------------------
  'who-holds': {
    alt: 'Who holds what. You decide. Your wallet holds the keys. The Cardano network keeps the record of the money. cardafin stands beside them: it shows what you have and helps you pay, and never holds keys or money.',
    nodes: [
      { id: 'you', at: [0, 0], title: 'You', sub: 'decide and approve' },
      { id: 'wallet', at: [1, 0], kind: 'on', title: 'Your wallet', sub: 'holds the keys' },
      { id: 'net', at: [2, 0], title: 'Cardano network', sub: 'keeps the record of who has what' },
      { id: 'cf', at: [0, 1], span: 3, kind: 'quiet', title: 'cardafin', sub: 'shows what you have and helps you pay. Never holds keys or money.' },
    ],
    arrows: [
      { from: 'you', to: 'wallet', label: 'yes or no', on: true },
      { from: 'wallet', to: 'net', label: 'signed', on: true },
      { from: 'cf', to: 'wallet', label: 'asks', dashed: true },
    ],
  },
  'get-wallet': {
    alt: 'Getting a wallet in three steps: install the Cardafin Web Wallet, choose a password, write down the 24 words on paper.',
    nodes: [
      { id: 'a', at: [0, 0], n: 1, title: 'Install', sub: 'the Cardafin Web Wallet in your browser' },
      { id: 'b', at: [1, 0], n: 2, title: 'Password', sub: 'choose one only you know' },
      { id: 'c', at: [2, 0], n: 3, kind: 'on', title: 'Write down 24 words', sub: 'on paper, in order' },
    ],
    arrows: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c', on: true }],
  },
  'get-paid': {
    alt: 'Getting paid: somebody pays your @name or your address, the network takes about 20 seconds, and the money is in your wallet.',
    nodes: [
      { id: 'them', at: [0, 0], title: 'They pay', sub: 'your @name or your address' },
      { id: 'net', at: [1, 0], title: 'Cardano network', sub: 'about 20 seconds' },
      { id: 'you', at: [2, 0], kind: 'on', title: 'Your wallet', sub: 'the money is yours' },
    ],
    arrows: [{ from: 'them', to: 'net', label: '₳25.00' }, { from: 'net', to: 'you', label: '₳25.00', on: true }],
  },
  'pay-steps': {
    alt: 'Paying in four steps: type a name, check the line “You pay”, approve in your wallet, and it lands.',
    nodes: [
      { id: 'a', at: [0, 0], n: 1, title: 'Type a name', sub: 'and how much' },
      { id: 'b', at: [1, 0], n: 2, title: 'Check “You pay”', sub: 'amount and fee' },
      { id: 'c', at: [2, 0], n: 3, kind: 'on', title: 'Approve', sub: 'in your wallet window' },
      { id: 'd', at: [3, 0], n: 4, title: 'It lands', sub: 'in about 20 seconds' },
    ],
    arrows: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'd', on: true }],
    gap: 28,
  },
  'token-travel': {
    alt: 'A token travels like ADA: from your wallet, through the Cardano network, to their wallet.',
    nodes: [
      { id: 'you', at: [0, 0], title: 'Your wallet', sub: 'ADA and tokens, side by side' },
      { id: 'net', at: [1, 0], title: 'Cardano network', sub: 'the same road for both' },
      { id: 'them', at: [2, 0], kind: 'on', title: 'Their wallet', sub: 'it arrives the same way' },
    ],
    arrows: [{ from: 'you', to: 'net', label: ['₳25.00', '10 DRIP'] }, { from: 'net', to: 'them', label: ['₳25.00', '10 DRIP'], on: true }],
  },
  'contract': contract(
    'A contract in one picture: something is put in, the rule decides, and it comes out to the right person.',
    ['Put in', 'money or a token'], 'what you both agreed', ['Comes out', 'to the right person'],
    'Nobody can take it out any other way. Not the other person, and not cardafin.'),

  // ---- money in and out ---------------------------------------------------------------
  'payment': {
    alt: 'How a payment travels. You type who and how much. Your wallet asks you and you approve. The Cardano network takes about 20 seconds and keeps a fee of about 0.17 ADA. They get the 25 ADA.',
    nodes: [
      { id: 'you', at: [0, 0], title: 'You', sub: 'type who and how much' },
      { id: 'wallet', at: [1, 0], kind: 'on', title: 'Your wallet', sub: 'asks you. You approve.' },
      { id: 'net', at: [2, 0], title: 'Cardano network', sub: 'about 20 seconds' },
      { id: 'them', at: [3, 0], title: 'Them', sub: 'the money arrives' },
      { id: 'fee', at: [2, 1], kind: 'plain', title: 'Fee stays here', sub: 'cardafin takes nothing' },
    ],
    arrows: [
      { from: 'you', to: 'wallet', on: true },
      { from: 'wallet', to: 'net', label: '₳25.17', on: true },
      { from: 'net', to: 'them', label: '₳25.00', on: true },
      { from: 'net', to: 'fee', label: '₳0.17' },
    ],
    gap: 40,
  },
  'locked': {
    alt: 'Why some ADA stays with tokens. Of 100 ADA in a wallet, 98.80 is free to use and 1.20 stays with the tokens. It comes back when the tokens leave.',
    nodes: [
      { id: 'all', at: [0, 0], title: 'Your ADA', amt: '₳100.00' },
      { id: 'free', at: [1, 0], kind: 'on', title: 'You can use', amt: '₳98.80' },
      { id: 'held', at: [1, 1], title: 'Stays with tokens', amt: '₳1.20' },
      { id: 'back', at: [2, 1], kind: 'plain', title: 'Still yours', sub: 'it moves when the tokens move' },
    ],
    arrows: [
      { from: 'all', to: 'free', on: true },
      { from: 'all', to: 'held', route: 'l' },
      { from: 'held', to: 'back', dashed: true },
    ],
  },
  'convert': {
    alt: 'Convert only changes what you read. 25 ADA is shown as about 9 dollars and 50 cents. What moves is still 25 ADA.',
    nodes: [
      { id: 'ada', at: [0, 0], title: 'What you have', amt: '₳25.00' },
      { id: 'shown', at: [1, 0], kind: 'on', title: 'What you read', amt: '≈ $9.50' },
    ],
    arrows: [{ from: 'ada', to: 'shown', label: 'shown as', dashed: true }],
  },

  // ---- your wallet and safety -----------------------------------------------------------
  'phrase': {
    alt: 'What a recovery phrase is. The 24 words make your keys, and the keys make your addresses. Lose the words and you lose the money. cardafin never sees the words or the keys.',
    nodes: [
      { id: 'words', at: [0, 0], kind: 'on', title: '24 words', sub: 'on paper, kept by you' },
      { id: 'keys', at: [1, 0], title: 'Keys', sub: 'approve your payments' },
      { id: 'addr', at: [2, 0], title: 'Addresses', sub: 'where your money sits' },
      { id: 'lose', at: [0, 1], kind: 'warn', title: 'Lose the words', sub: '= lose the money' },
      { id: 'cf', at: [1, 1], kind: 'quiet', title: 'cardafin', sub: 'never sees words or keys' },
    ],
    arrows: [
      { from: 'words', to: 'keys', label: 'make', on: true },
      { from: 'keys', to: 'addr', label: 'make', on: true },
      { from: 'keys', to: 'cf', cross: true, dashed: true, head: 'none' },
    ],
  },
  'safety': {
    alt: 'Staying safe. Your 24 words stay on paper with you. They never go to a website, a message or a person, and cardafin never asks for them.',
    nodes: [
      { id: 'words', at: [0, 0], kind: 'on', title: 'Your 24 words', sub: 'on paper, with you' },
      { id: 'out', at: [1, 0], kind: 'warn', title: 'Never to', sub: 'a website, a message or a person' },
    ],
    arrows: [{ from: 'words', to: 'out', cross: true, dashed: true, label: 'never' }],
    gap: 96,
  },
  'staking': {
    alt: 'Staking. Your ADA stays in your wallet. You point it at a stake pool, and rewards come back to your wallet about every 5 days.',
    nodes: [
      { id: 'wallet', at: [0, 0], kind: 'on', title: 'Your wallet', sub: 'your ADA stays here' },
      { id: 'pool', at: [1, 0], title: 'Stake pool', sub: 'helps run Cardano' },
    ],
    arrows: [
      { from: 'wallet', to: 'pool', label: 'you choose a pool', dashed: true, shift: -9 },
      { from: 'pool', to: 'wallet', label: 'rewards, every 5 days', on: true, shift: 9, side: 'below' },
    ],
  },
  'watched': {
    alt: 'Yours and only watched. An account whose wallet signed for cardafin is yours: it is in your totals and can pay. An account added without that is only watched: you can look, and nothing is paid from it.',
    nodes: [
      { id: 'yours', at: [0, 0], kind: 'on', title: 'Yours', sub: 'its wallet signed for you. In totals. Can pay.' },
      { id: 'watched', at: [1, 0], kind: 'quiet', title: 'Only watched', sub: 'no proof yet. Look only.' },
    ],
    arrows: [{ from: 'watched', to: 'yours', label: 'prove it', dashed: true }],
  },
  'missing': {
    alt: 'Why money can seem missing. A wallet checks its addresses in order and stops after 20 unused ones in a row. Money at an address further along is still yours.',
    nodes: [
      { id: 'a', at: [0, 0], title: 'Addresses 0 to 9', sub: 'used. Checked.' },
      { id: 'b', at: [1, 0], title: 'Next 20', sub: 'never used. The wallet stops here.' },
      { id: 'c', at: [2, 0], kind: 'warn', title: 'Further along', sub: 'money here is yours, but not looked at' },
    ],
    arrows: [{ from: 'a', to: 'b', on: true }, { from: 'b', to: 'c', cross: true, dashed: true }],
  },

  // ---- tokens ------------------------------------------------------------------------
  'token': {
    alt: 'A token is made once, sits in your wallet next to your ADA, and is sent like ADA.',
    nodes: [
      { id: 'made', at: [0, 0], n: 1, title: 'Made once', sub: 'a name and how many' },
      { id: 'held', at: [1, 0], n: 2, kind: 'on', title: 'In your wallet', sub: 'next to your ADA' },
      { id: 'sent', at: [2, 0], n: 3, title: 'Sent like ADA', sub: 'to a name or an address' },
    ],
    arrows: [{ from: 'made', to: 'held' }, { from: 'held', to: 'sent', on: true }],
  },

  // ---- contracts ----------------------------------------------------------------------
  'contract-sell': contract(
    'Sell for a price. The seller puts in a token. The rule waits for a buyer who pays the whole price. Then the token goes to the buyer and the money to the seller, at the same moment.',
    ['Seller puts in', 'a token'], 'a buyer who pays the whole price', ['At the same moment', 'token to the buyer, money to the seller'],
    'Nobody buys in time? The token goes back to the seller.'),
  'contract-parts': contract(
    'Pay in parts. The seller puts in a token. The rule waits for every part, each paid on time. With the last part the token goes to the buyer and the money to the seller.',
    ['Seller puts in', 'a token'], 'every part, each paid on time', ['With the last part', 'token to the buyer, money to the seller'],
    'A part is missed? The token goes back to the seller and the parts paid go back to the buyer.'),
  'contract-overtime': contract(
    'Paid over time. The giver puts in money. The rule waits for the day of each part. From its day on, the receiver can take that part.',
    ['Giver puts in', 'all the money, now'], 'the day of each part', ['From its day on', 'the receiver takes that part'],
    'Once it is made, the giver cannot take it back.'),
  'contract-borrow': contract(
    'Borrow on a token. The borrower puts in a token and gets the money from a lender. The rule waits for the money to be paid back in time. Then the token goes back to the borrower.',
    ['Borrower puts in', 'a token, and gets the loan'], 'the money back, in time', ['Paid back', 'the token returns to the borrower'],
    'Not paid back in time? The lender keeps the token.'),
  'contract-switch': contract(
    'Dead man’s switch. The owner puts in money or a token. The rule waits for the owner to say “I am still here” before each day. If the owner stays silent, it all goes to the person they chose.',
    ['Owner puts in', 'money or a token'], '“I am still here”, before the day', ['If the owner is silent', 'it all goes to the one they chose'],
    'The owner can take it out again at any time.'),
  'contract-auction': contract(
    'Highest bid wins. The seller puts in a token. The rule waits for the time to be over. Then the token goes to the highest bidder and the money to the seller.',
    ['Seller puts in', 'a token'], 'the end of the time', ['When time is over', 'token to the highest bid, money to the seller'],
    'Outbid? Your money comes back at once. No bid at all? The token goes back to the seller.'),

  // ---- for websites --------------------------------------------------------------------
  'sign-in-with': {
    alt: 'Sign in with Cardafin. Another website asks cardafin who you are. cardafin asks you, and your wallet confirms. The website gets your username and nothing else.',
    nodes: [
      { id: 'site', at: [0, 0], title: 'Another website', sub: 'gets your username only' },
      { id: 'cf', at: [1, 0], kind: 'on', title: 'cardafin', sub: 'asks you first' },
      { id: 'wallet', at: [2, 0], title: 'Your wallet', sub: 'proves it is you' },
    ],
    arrows: [
      { from: 'site', to: 'cf', label: 'who is this?', shift: -9 },
      { from: 'cf', to: 'site', label: '@yourname', on: true, shift: 9, side: 'below' },
      { from: 'cf', to: 'wallet', label: 'you say yes', head: 'both' },
    ],
  },
  'widgets': {
    alt: 'cardafin on your own website. Your page shows a cardafin button. A visitor pays with their wallet. cardafin tells your server that the payment arrived.',
    nodes: [
      { id: 'page', at: [0, 0], n: 1, title: 'Your page', sub: 'shows a cardafin button' },
      { id: 'visitor', at: [1, 0], n: 2, kind: 'on', title: 'A visitor', sub: 'pays with their wallet' },
      { id: 'server', at: [2, 0], n: 3, title: 'Your server', sub: 'is told the payment arrived' },
    ],
    arrows: [{ from: 'page', to: 'visitor' }, { from: 'visitor', to: 'server', on: true }],
  },

  // ---- networks -----------------------------------------------------------------------
  'networks': {
    alt: 'Test network and Mainnet. On a test network the money is made up and free to try. On Mainnet the money is real. Money cannot cross from one to the other.',
    nodes: [
      { id: 'test', at: [0, 0], kind: 'warn', title: 'Test network', sub: 'made-up money. Free to try.' },
      { id: 'main', at: [1, 0], title: 'Mainnet', sub: 'real money' },
    ],
    arrows: [{ from: 'test', to: 'main', cross: true, dashed: true, head: 'both', label: 'cannot cross' }],
    gap: 110,
  },

  // ---- advanced -----------------------------------------------------------------------
  'tree': {
    alt: 'A wallet as a tree. One recovery phrase makes the wallet. The wallet has accounts, numbered from 0. Each account has its own receive addresses and change addresses.',
    nodes: [
      { id: 'w', at: [1.5, 0], kind: 'on', title: 'Wallet', sub: 'one recovery phrase' },
      { id: 'a0', at: [0.5, 1], title: 'Account 0', sub: 'its own staking' },
      { id: 'a1', at: [2.5, 1], title: 'Account 1', sub: 'its own staking' },
      { id: 'r0', at: [0, 2], title: 'Receive', sub: 'addresses 0, 1, 2…' },
      { id: 'c0', at: [1, 2], title: 'Change', sub: 'addresses 0, 1, 2…' },
      { id: 'r1', at: [2, 2], title: 'Receive', sub: 'addresses 0, 1, 2…' },
      { id: 'c1', at: [3, 2], title: 'Change', sub: 'addresses 0, 1, 2…' },
    ],
    arrows: [
      { from: 'w', to: 'a0', head: 'none', on: true, route: 'z' }, { from: 'w', to: 'a1', head: 'none', on: true, route: 'z' },
      { from: 'a0', to: 'r0', head: 'none', route: 'z' }, { from: 'a0', to: 'c0', head: 'none', route: 'z' },
      { from: 'a1', to: 'r1', head: 'none', route: 'z' }, { from: 'a1', to: 'c1', head: 'none', route: 'z' },
    ],
    gap: 16, geom: { gapY: 24, sgapX: 16, sgapY: 14, minBw: 92 },
  },
  'change': {
    alt: 'What change is. A coin of 100 ADA is spent whole. 30 ADA goes to the shop, 0.17 ADA is the fee, and 69.83 ADA comes back to you as a new coin.',
    nodes: [
      { id: 'coin', at: [0, 0], title: 'One coin', amt: '₳100.00' },
      { id: 'shop', at: [1, 0], title: 'To the shop', amt: '₳30.00' },
      { id: 'back', at: [1, 1], kind: 'on', title: 'Back to you', amt: '₳69.83' },
      { id: 'fee', at: [2, 1], kind: 'plain', title: 'Fee', amt: '₳0.17' },
    ],
    arrows: [
      { from: 'coin', to: 'shop' },
      { from: 'coin', to: 'back', route: 'l', on: true, label: 'change' },
    ],
  },
  'address': {
    alt: 'The parts of an address. The usual address has a payment part, which says who can spend, and a stake part, which says who earns the rewards.',
    nodes: [
      { id: 'addr', at: [0, 0], kind: 'on', title: 'An address', amt: 'addr1q…' },
      { id: 'pay', at: [1, 0], title: 'Payment part', sub: 'who can spend' },
      { id: 'stake', at: [1, 1], title: 'Stake part', sub: 'who earns rewards' },
    ],
    arrows: [{ from: 'addr', to: 'pay', head: 'none' }, { from: 'addr', to: 'stake', head: 'none', route: 'l' }],
  },
  'privacy': {
    alt: 'Paid by username. Each payment to your username lands at a new address, so the people who pay you cannot add up what you have.',
    nodes: [
      { id: 'a', at: [0, 0], title: 'Ann pays @you', sub: '' },
      { id: 'b', at: [0, 1], title: 'Ben pays @you', sub: '' },
      { id: 'a1', at: [1, 0], kind: 'on', title: 'A new address', sub: 'only Ann sees it' },
      { id: 'b1', at: [1, 1], kind: 'on', title: 'Another new one', sub: 'only Ben sees it' },
    ],
    arrows: [{ from: 'a', to: 'a1', on: true }, { from: 'b', to: 'b1', on: true }],
  },
};

/** The drawing for a contract kind (sell, parts, overtime, borrow, switch, auction), or the general one. */
export const contractDiagram = (kind) => DIAGRAMS[`contract-${kind}`] ?? DIAGRAMS.contract;
