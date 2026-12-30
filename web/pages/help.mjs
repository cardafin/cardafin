// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What Help says. /help starts with "The 5-minute tour": six living pictures
// (/living.mjs), then eight small ones. Every other answer has the same shape, so it can be read at
// a glance and by anybody:
//
//   { id, also, q, short, diagram, points, more, go, words }
//
//   short    the answer in one sentence (the highlighted box)
//   diagram  the name of a drawing in /diagrams.mjs, where one helps
//   points   at most three short points, in plain words
//   more     "More detail", folded away: [[heading, text], …] for the advanced
//            reader. Technical words (UTxO, policy id, epoch…) live only here.
//   go       ['Do it now', '/send']: one link into the product
//   words    more words the search finds it by
//
// Text is a string, or a list of strings and links ([label, href]).
// /help#change opens an answer; the older anchors other pages still link to
// are kept in `also`. This file only says and draws; it starts no page, so
// any page can open an answer in a side sheet (/help-sheet.mjs). The page
// itself is /pages/help-page.mjs.

import { h } from '../kit.mjs';
import { diagram } from '../diagram.mjs';
import { contractFilm, livingPicture, quietOffScreen, storyOf } from '../living.mjs';
import { DIAGRAMS } from '../diagrams.mjs';
import { walletGet } from '../wallet-get.mjs';

/**
 * The 5-minute tour: six living pictures (/living.mjs). Each has a name, the
 * picture, one thing to do and the answer behind it. What a picture says is
 * the three short lines under it, which change as it plays: LINES[pic].
 */
export const TOUR = [
  { title: 'Your wallet keeps it', pic: 'who', go: ['Make a profile', '/signin'], more: 'begin' },
  { title: '24 words bring it back', pic: 'words', go: ['Get the wallet', '/get-wallet'], more: 'phrase' },
  { title: 'Get paid by name', pic: 'paid', go: ['Open Receive', '/receive'], more: 'receive' },
  { title: 'Pay someone', pic: 'pay', go: ['Open Send', '/send'], more: 'send' },
  { title: 'Tokens travel too', pic: 'tokens', go: ['See your tokens', '/tokens'], more: 'tokens' },
  { title: 'A box with a rule', pic: 'contract', go: ['See the ready-made contracts', '/contracts'], more: 'contracts' },
];

/** "Good to know", under the tour: a small picture, a few words, and the answer it opens. */
export const KNOW = [
  { pic: 'safe', to: 'safety', title: 'Stay safe', line: 'Nobody needs your 24 words.' },
  { pic: 'practice', to: 'networks', title: 'Is this real money?', line: 'Not yet. It is all practice.' },
  { pic: 'lost', to: 'pause-payments', title: 'I lost a wallet', line: 'Stop payments to it. Only its 24 words open it.' },
  { pic: 'missing', to: 'missing', title: 'Where is my money?', line: 'Look a little further.' },
  { pic: 'stake', to: 'staking', title: 'What is staking?', line: 'It stays yours and earns a little.' },
  { pic: 'change', to: 'change', title: 'What is change?', line: 'Pay with a big coin, get one back.' },
  { pic: 'locked', to: 'locked', title: 'Why can’t I spend it all?', line: 'A little stays with each token.' },
  { pic: 'watched', to: 'watched', title: 'Only watched?', line: 'Prove it is yours with your wallet.' },
];

/** The answers that open with a living picture: the answer's id, and the picture's name. */
export const PICS = Object.freeze({
  begin: 'who', phrase: 'words', receive: 'paid', send: 'pay', tokens: 'tokens', contracts: 'contract',
  ...Object.fromEntries(KNOW.map((k) => [k.to, k.pic])),
});

/** The six ready-made contracts, as Help lists them: the id is the kind's id on /contracts. */
export const CONTRACT_KINDS = [
  { kind: 'sell', title: 'Sell for a price' },
  { kind: 'parts', title: 'Pay in parts' },
  { kind: 'overtime', title: 'Paid over time' },
  { kind: 'borrow', title: 'Borrow on a token' },
  { kind: 'switch', title: 'Dead man’s switch' },
  { kind: 'auction', title: 'Highest bid wins' },
];

export const GROUPS = [
  { label: 'Start here', topics: [
    { id: 'begin', q: 'What is all this, and where do I begin?', diagram: 'who-holds', words: 'cardano ada start new first',
      short: 'cardafin shows your money and helps you pay, while your wallet keeps it.',
      points: [
        'Cardano is a network that moves money. Its own money is called ADA.',
        'A wallet is an app that holds your money. Only your wallet can pay, and it asks you each time.',
        'To begin, make a profile with your email and your wallet.',
      ],
      go: ['Make a profile', '/signin'],
      more: [
        ['Nobody runs Cardano alone', 'Many computers keep the same list of who paid whom. No bank is in the middle.'],
        ['You approve everything in your wallet', 'Your wallet opens a window that says what is asked. Read it, and press yes or no there. A payment that went out cannot be taken back.'],
        ['A payment costs a little', 'The network takes a fee, mostly about 0.17 ADA. You see it before you say yes. cardafin takes nothing.'],
        ['It is all for trying, for now', 'cardafin runs on a test network. The ADA and the tokens on it are made up and worth nothing, so a mistake costs nothing.'],
      ] },
    { id: 'get-wallet', also: ['which-wallets'], q: 'How do I get a wallet?', diagram: 'get-wallet', words: 'install extension chrome lace eternl password',
      short: 'Add the Cardafin Web Wallet to your browser, or use a Cardano wallet you already have.',
      install: true,
      points: [
        'Add it, choose a password, and write down the 24 words it shows you.',
        ['Keep the 24 words on paper. Never type them into a website. ', ['What are the 24 words?', '/help#phrase']],
        'Then come back here and pick your wallet on the sign-in page.',
      ],
      go: ['Get the wallet', '/get-wallet'],
      more: [
        ['The Cardafin Web Wallet', 'It is a browser extension. It makes your recovery phrase, keeps your keys on your computer, and asks you before it signs anything.'],
        ['Which browsers', 'It is made for Chrome, Edge, Firefox and Safari on a computer. Brave, Opera, Vivaldi and Arc use the Chrome one. The button above says whether it is in your browser’s store yet. A website cannot add it for you: your browser does, from its own store. It does not work on a phone yet.'],
        ['Other wallets work too', 'Lace, Eternl and other Cardano wallets that live in the browser (CIP-30 wallets) can sign in and pay here.'],
        ['Connecting', 'The first time, your wallet asks whether this website may connect. It then signs one short message. Nothing moves and it costs nothing.'],
        ['Sharing your other accounts', 'The connect window has a box “share account keys”. Leave it off and cardafin sees the one account you signed in with. You can share the others later, from the wallet’s page.'],
      ] },
    { id: 'sign-in', q: 'How do I sign in, and why does it ask for a wallet?', words: 'email code login password profile',
      short: 'A profile has an email and at least one wallet, and you can start with either.',
      points: [
        'With your email: you get a 6-digit code and type it back. The email cannot bring back a lost wallet.',
        'With your wallet: it signs a short message that says who you are. Nothing moves.',
        'After the first time, any one of them is enough to get in.',
      ],
      go: ['Sign in', '/signin'],
      more: [
        ['Why both', 'The email signs you in to cardafin, and it is where cardafin tells you about payments. The wallet is what holds money. So “Sign in with Cardafin” on another website always means a person with a wallet.'],
        ['What the email cannot do', 'It cannot bring back a wallet or its money. Only the wallet’s recovery phrase can do that. cardafin cannot either.'],
        ['If a wallet is lost', 'Sign in with your email and remove that wallet from your profile. Payments to your @name then stop going to it, and go to another wallet of yours.'],
        ['Coming back', 'You sign in with the email code, a password if you set one, or any wallet on your profile.'],
        ['The last one stays', 'You can add and remove emails and wallets on your Profile page. The last email and the last wallet cannot be removed.'],
      ] },
    { id: 'networks', q: 'Is this real money? Test network and Mainnet', diagram: 'networks', words: 'dev preprod mainnet testnet fake made up real',
      short: 'Not yet: cardafin runs on a test network, where all the money is made up.',
      points: [
        'On a test network you can try everything. A mistake costs nothing.',
        'Mainnet is the real Cardano, with real money.',
        'The badge at the bottom left always says which network you are on.',
      ],
      more: [
        ['Dev', 'A test network that runs inside cardafin. Everything on it is made up. It is the fastest place to try things.'],
        ['Preprod', 'Cardano’s public test network. Other wallets and websites are on it too. Its ADA is free and worth nothing.'],
        ['Mainnet', 'The real one. For now cardafin only shows what you have there. It does not send.'],
        ['Switching', 'Where the badge is, pick another network. Your profile is the same. What you see is that network’s money.'],
        ['Money cannot cross', 'Addresses on a test network start with addr_test. Money sent between a test network and Mainnet does not arrive.'],
      ] },
  ] },
  { label: 'Money in and out', topics: [
    { id: 'receive', q: 'How do I get paid?', diagram: 'get-paid', words: 'receive address qr username name request',
      short: 'Share your @name, or an address from the Receive page.',
      points: [
        'Your @name is the easiest. People type it and pay.',
        'Every payment to your @name goes to a new address. So people who pay you cannot see your other payments or your balance.',
        'An address or its square code works with any Cardano wallet. The money shows about 20 seconds after it is sent.',
      ],
      go: ['Open Receive', '/receive'],
      more: [
        ['Why a new address each time', 'The network is public: anyone can look at an address and see everything paid to it. A new address for each payment gives you extra privacy. Your wallet still holds them all.'],
        ['An address or its QR code', 'Receive shows the next unused address of the account you pick. Anyone, with any wallet, can pay it.'],
        ['Which account it goes into', 'You choose on the Receive page. You can change it any time.'],
        ['Asking for an amount', 'Under “Request a payment” you make a link that already says how much. The person who opens it only has to approve.'],
      ] },
    { id: 'send', q: 'How do I pay someone?', diagram: 'payment', words: 'send pay fee transfer you pay approve undo cancel',
      short: 'On Send, type who and how much, check “You pay”, and say yes in your wallet.',
      points: [
        'Pay a @name, an email or an address. A @name is the easiest.',
        '“You pay” is the amount plus a small network fee, about 0.17 ADA.',
        'Nothing moves until you say yes in your wallet. After that it cannot be undone.',
      ],
      go: ['Open Send', '/send'],
      more: [
        ['ADA or a token', 'Pick what to send. Wherever ADA can go, a token can too.'],
        ['Check the address in your wallet', 'Your wallet window shows the address the money goes to. That window is what counts, not the name on the page.'],
        ['“Try again in a moment”', 'If two payments are started at once, the second one waits for the first. Give it a few seconds and press Send again.'],
        ['Fees are counted apart', 'Activity adds up In, Out and Fees. In, less Out, less Fees is how much your ADA changed.'],
        ['It cannot be taken back', 'Once a payment is in a block, only the person you paid can send it back.'],
      ] },
    { id: 'notifications', q: 'How do I hear about a payment?', words: 'email notify alert arrived',
      short: 'cardafin can email you when money arrives in a wallet.',
      points: [
        'Turn it on or off for each wallet.',
        'The email says how much arrived and where.',
        'It never asks you to click to “claim” money. A message that does is not from cardafin.',
      ],
      go: ['Open your profile', '/profile'],
      more: [
        ['It watches every address', 'Not only the one you shared last: every address of the wallet, change addresses too.'],
        ['It goes to your profile email', 'You choose which email on your Profile page.'],
      ] },
    { id: 'payment-requests', also: ['ask'], q: 'How do I ask somebody to pay me?', words: 'request ask invoice bill link owe decline',
      short: 'Ask a person or make a link, and you see when it is paid.',
      points: [
        'Ask by @name or by email, or make a link that anyone can pay.',
        'The person sees it in Activity, with Pay and Decline.',
        'Nothing is held: you are paid when they pay.',
      ],
      go: ['Ask to be paid', '/pay'],
      more: [
        ['Who sees a request', 'The person you asked, and anyone who has its link. Somebody you blocked cannot put a request in front of you.'],
        ['Asking by email', 'They see it when they sign in with that email. cardafin never tells you whether an email is on cardafin.'],
        ['Requests end', 'A request waits thirty days. After that it is closed, and nothing needs to be paid.'],
      ] },
    { id: 'pause-payments', also: ['stop-payments', 'lost-wallet'], q: 'How do I stop payments to a wallet, or pause them?', words: 'lost wallet stolen remove pause stop disable not taking payments',
      short: 'If a wallet is lost, all cardafin can do is stop sending payments to it.',
      points: [
        'On the wallet, choose “Stop payments to this wallet”: it says what will happen first.',
        'What is in the lost wallet stays there, and only its recovery phrase reaches it.',
        'With one wallet, you pause payments to your @name instead.',
      ],
      go: ['Open your wallets', '/wallets'],
      more: [
        ['Where payments go afterwards', 'Payments to your @name go to another wallet of yours, and you are told whether that is private.'],
        ['cardafin cannot recover a wallet', 'It never has your recovery phrase, and your email cannot bring a wallet back.'],
        ['What people see while you pause', '“@name is not taking payments right now.” They see the same words if you block them.'],
        ['It can be undone', 'Add the wallet again and its history and contracts come back. Turn a pause off on the Receive page.'],
      ] },
    { id: 'private-receiving', q: 'Can people who pay me see my balance?', diagram: 'privacy', words: 'private receiving new address balance hide spare account one-time',
      short: 'Not when your wallet allows private receiving, and the Receive page says which it is.',
      points: [
        'Private: every payment to your @name goes to a new address, so payers cannot see your other payments or balance.',
        'Not private: they pay an address that shows what the wallet holds.',
        'To fix it, connect the Cardafin Web Wallet and allow private receiving.',
      ],
      go: ['Open Receive', '/receive'],
      more: [
        ['How it works', 'The wallet shares one spare account with cardafin. Each payment gets its own address from it, with no stake part.'],
        ['You are told if it changes', 'If payments to your name stop being private, cardafin tells you, and says why.'],
        ['The money needs no moving', 'It is in your wallet as soon as it arrives, and you can spend it from there.'],
        ['One thing it costs', 'The wallet keeps one account aside for these payments. An account you add later comes after it, with a gap. Another wallet app, restoring the same recovery phrase, may not find that later account by itself.'],
      ] },
    { id: 'convert', q: 'What does Convert do?', diagram: 'convert', words: 'dollars rupees currency rate price fiat',
      short: 'It shows your money in a currency you know, and nothing is exchanged.',
      points: [
        'Amounts marked “≈” are about what your money is worth.',
        'You still pay in ADA or a token.',
        'On a test network the rates are made up.',
      ],
      more: [
        ['One switch, every page', 'Turn Convert on in the menu under your initial. Every amount is then shown in your profile currency.'],
        ['Your profile currency', 'Choose it on your Profile page. A wallet can also be shown in a currency of its own.'],
        ['Where the rates come from', 'On a test network the rates are made up, and the page says so. On Mainnet they are real exchange rates.'],
      ] },
    { id: 'locked', q: 'Why can I not use all of my ADA?', diagram: 'locked', words: 'stays with tokens locked min max you can send deposit',
      short: 'A little of your ADA stays with your tokens, and it is still yours.',
      points: [
        'Every token keeps about 1 to 1.5 ADA with it.',
        'That ADA moves when the token moves. It is not gone.',
        '“You can send” on a page has already taken it away.',
      ],
      more: [
        ['Why tokens keep ADA', 'On Cardano a coin that carries tokens (a UTxO) must hold a minimum of ADA. The network sets how much.'],
        ['The staking deposit', 'Staking takes a 2 ADA deposit. You get it back when you stop.'],
        ['The fee', 'Sending everything still costs the network fee, so “Max” is a little less than your balance.'],
      ] },
  ] },
  { label: 'Your wallet and safety', topics: [
    { id: 'safety', q: 'How do I stay safe?', diagram: 'safety', words: 'scam steal secure phishing words phrase never share undo',
      short: 'Never share your 24 words: whoever has them has your money.',
      points: [
        'cardafin never asks for your 24 words. Anyone who asks is trying to steal from you.',
        'Before you approve, check the address in your wallet window, not the name on the page.',
        'A payment cannot be undone. On a test network the money is made up, so practise there.',
      ],
      more: [
        ['Where the words belong', 'On paper, in a place only you know. Not in a photo, an email or a notes app.'],
        ['Where you type them', 'Only into a wallet app, and only to get your wallet back. Never into a website, a form or a chat.'],
        ['Messages that promise money', 'cardafin never asks you to click a link to “claim” a payment. Money that was sent to you is already in your wallet.'],
        ['Your wallet window is the truth', 'A page can show any name. Your wallet shows what will really be signed: the address and the amount. Read it every time.'],
        ['What cardafin can see', 'Public keys only: enough to show what you have, never enough to spend it.'],
      ] },
    { id: 'phrase', q: 'What is a recovery phrase?', diagram: 'phrase', words: '24 words seed mnemonic backup paper lost',
      short: 'Your recovery phrase is 24 words that are your wallet.',
      points: [
        'Whoever has the words has your money. Keep them on paper.',
        'Lose the words and nobody can get your money back.',
        'cardafin never sees them and never asks for them.',
      ],
      more: [
        ['Every key comes from it', 'Your wallet works out all your keys and addresses from these words, in the same order every time. Type them into a new wallet app and everything is back.'],
        ['12, 15 or 24', 'Some wallets use 12 or 15 words. They work the same way. The Cardafin Web Wallet makes 24.'],
        ['The password is not the phrase', 'The password only opens the wallet on this computer. On another computer you need the words.'],
        ['I lost my phrase', 'While the wallet still opens, move everything to a new wallet whose phrase you wrote down. Nobody can recover a phrase for you.'],
      ] },
    { id: 'missing', also: ['twenty'], q: 'Why is some of my money missing?', diagram: 'missing', words: 'gone lost balance wrong not showing gap',
      short: 'It is almost never gone: your wallet has just not looked far enough.',
      points: [
        'A wallet stops looking after 20 addresses in a row that were never used.',
        'Money further along is still yours. cardafin can look further for you.',
        'It may also sit in another account of the same wallet.',
      ],
      go: ['Open your wallets', '/wallets'],
      more: [
        ['The rule of 20', 'A wallet checks its addresses in order. It stops when it finds 20 in a row that were never used (the “gap limit”). cardafin looks the same way, and you can tell it to look further on the wallet’s page.'],
        ['Another account', 'Money in account 1 does not show while the wallet is on account 0. Add the other account to see both.'],
        ['It may be holding a token', ['ADA that travels with a token is yours, but cannot be spent on its own. ', ['Why can I not use all of my ADA?', '/help#locked']]],
        ['It may not have arrived yet', 'A payment shows once it is in a block, usually within a minute.'],
      ] },
    { id: 'watched', also: ['only-watched'], q: 'What does “Only watched” mean?', diagram: 'watched', words: 'prove yours watch account',
      short: 'cardafin can see that account, but has no proof that it is yours.',
      points: [
        'It is in no total, and nothing is paid from it.',
        'To make it yours, press “Prove it is yours” on the wallet’s page.',
        'Your wallet then signs one message. Nothing moves, and it costs nothing.',
      ],
      go: ['Open your wallets', '/wallets'],
      more: [
        ['What counts as yours', 'An account whose wallet signed a message for cardafin, and the other accounts that same wallet showed it then. The same accounts everywhere: your totals, Send, Activity, Tokens and Contracts.'],
        ['What is only watched', 'An account added by its public key alone. You see what is in it. cardafin cannot know whose it is.'],
      ] },
    { id: 'staking', also: ['stake'], q: 'What is staking?', diagram: 'staking', words: 'pool delegate earn rewards interest',
      short: 'You point your ADA at a pool and earn a little, while it stays in your wallet.',
      points: [
        'Nothing is locked. You can spend any time.',
        'You cannot lose ADA by staking.',
        'Rewards come about every 5 days.',
      ],
      go: ['Open your wallets', '/wallets'],
      more: [
        ['Pools run the network', 'Cardano has no miners. Stake pools add the blocks, and a pool’s turn comes up in step with the ADA staked with it.'],
        ['A 2 ADA deposit', 'Taken when you start, given back when you stop.'],
        ['Choosing a pool', 'A low cost and a low margin leave more for you. A pool that is over 100% full pays everyone in it less. cardafin shows both when you choose.'],
        ['Each account stakes on its own', 'Accounts in one wallet can be with different pools, or with none.'],
      ] },
    { id: 'rewards', q: 'Where do the rewards come from?', words: 'staking interest percent epoch withdraw',
      short: 'From ADA set aside when Cardano began, and from the fees people pay.',
      points: [
        'It is not interest. Nobody borrows your ADA.',
        'Today it is roughly 2 to 3% a year.',
        'The first rewards take about 15 to 20 days. After that, every 5 days.',
      ],
      more: [
        ['A little is released every five days', 'Five days is one “epoch”. The reserve shrinks, so rewards slowly fall.'],
        ['The pool takes its cost first', 'A fixed cost and a small margin. The rest is shared among everyone staked with it, by how much they staked.'],
        ['They wait for you', 'Rewards collect on your stake address and count in your balance. You withdraw them when you like.'],
      ] },
  ] },
  { label: 'Tokens', topics: [
    { id: 'tokens', q: 'What is a token?', diagram: 'token', words: 'nft points tickets asset one of a kind',
      short: 'A token is anything on Cardano that is not ADA, such as points or tickets.',
      points: [
        'It sits in your wallet next to your ADA, and you send it the same way.',
        'Anyone can make one, so a name proves nothing. Check who made it.',
        'A token has no price by itself. cardafin says “no price” when it knows none.',
      ],
      go: ['See your tokens', '/tokens'],
      more: [
        ['Tokens that exist only once', 'Some tokens exist only once: a ticket, a deed, a picture. Elsewhere these are called NFTs.'],
        ['It keeps a little ADA with it', ['About 1 to 1.5 ADA travels with a token. ', ['Why can I not use all of my ADA?', '/help#locked']]],
        ['Telling two tokens apart', 'Two tokens can have the same name. What tells them apart is the policy id: a long code that says who made it. It shows with “Show details” on.'],
        ['A token paid to your @name', 'It lands in an account of its own, with hardly any ADA. With the Cardafin Web Wallet you can still send or sell it at once. Another account of the same wallet pays the ADA, and you approve once.'],
      ] },
    { id: 'make-token', q: 'How do I make my own token?', diagram: 'token', words: 'mint create new token destroy burn lock make more',
      short: 'On the Tokens page, give it a name, say how many, and approve in your wallet.',
      points: [
        'You choose a name, a short ticker and how many there are.',
        'It costs the network fee, plus the little ADA that stays with the new tokens.',
        'They arrive in your wallet. From there you send them like anything else.',
      ],
      go: ['Make a token', '/tokens?new=1'],
      more: [
        ['Make more, destroy, lock', 'A token you made has three buttons. “Make more” adds to it. “Destroy” removes some that you hold. “Lock” means nobody can ever make more, you included. A lock cannot be undone.'],
        ['What “made” means on the network', 'Making is called minting and destroying is called burning. Both are transactions that your wallet signs.'],
        ['Try it here first', 'On a test network a token costs made-up ADA. It is the place to get it right.'],
      ] },
  ] },
  { label: 'Contracts', topics: [
    { id: 'contracts', q: 'What is a contract?', diagram: 'contract', words: 'smart contract escrow agreement rule held',
      short: 'A contract holds money or a token until its rule is met, then pays out by itself.',
      points: [
        'What you put in lies on the network. Not with the other person, and not with cardafin.',
        'It comes out only the way the rule says.',
        'You pick a ready-made one and fill in the blanks.',
      ],
      go: ['See the ready-made contracts', '/contracts'],
      more: [
        ['See how it goes first', 'Each kind plays its steps: who can do what, and what happens when time runs out. You can read its code too.'],
        ['You fill in the blanks', 'What goes in, the price, the other person, the last day. cardafin finds the account that holds it. Then you approve it in your wallet like a payment.'],
        ['“On its way”', 'After you approve, the step is sent and waits for the network. The page says “On its way” for a few seconds and moves on by itself.'],
        ['What is held is not lost', 'While a contract holds something, it shows on your pages as held. It comes out the way the rules say, to you or to the other side.'],
        ['Under the hood', 'A contract is a small program (a Plutus script) at an address of its own. Everybody’s contract of one kind is the same script. What differs is the terms beside each.'],
      ] },
    { id: 'contract-kinds', q: 'Which contracts are there?', kinds: true, words: 'sell auction loan borrow instalments salary vesting inheritance will bid escrow swap',
      short: 'There are six ready-made contracts, and each is three steps.',
      points: [
        'Somebody puts something in.',
        'The rule waits for one thing.',
        'It comes out to the right person.',
      ],
      go: ['See the ready-made contracts', '/contracts'],
      more: [
        ['Every ending is played for you', 'Open a kind on the Contracts page and press an ending. You see each step, who pays the fee, and what the rule refuses.'],
        ['The same rule for everyone', 'The rules are in the contract on the network, not on this page. Somebody with their own software meets the same ones.'],
      ] },
  ] },
  { label: 'For websites', topics: [
    { id: 'websites', q: 'What is “Sign in with Cardafin”?', diagram: 'sign-in-with', words: 'oauth login other site connected apps remove',
      short: 'It is a button on other websites that tells them your username, and nothing else.',
      points: [
        'The first time, cardafin shows what the website will learn. You say yes or no.',
        'The website never gets your email, your 24 words or the power to pay.',
        'You can take it back any time, under Developers.',
      ],
      go: ['See your connected websites', '/apps'],
      more: [
        ['Paying on a website', 'If it asks for a payment, your wallet opens and asks you, the same as here.'],
        ['Take it back', 'Developers lists every website you signed in to. Remove one and it is signed out.'],
        ['For the curious', 'It works like other “Sign in with…” buttons (OAuth). The website gets a code, and swaps it for your username.'],
      ] },
    { id: 'widgets', q: 'How do I put cardafin on my own website?', diagram: 'widgets', words: 'developer api key callback webhook embed button widget',
      short: 'Add your website under Developers, and paste the few lines it gives you.',
      points: [
        'Your visitors can sign in with their cardafin profile.',
        'A pay button lets them pay you with their wallet.',
        'Try it on the test network first. Everything there is made up.',
      ],
      go: ['Open Developers', '/apps'],
      more: [
        ['The two keys', 'One is public and goes in your page. The other is secret: keep it on your server and never in a page.'],
        ['Callbacks', 'cardafin can call an address on your server when a payment to you arrives (a webhook). Your website then knows without asking.'],
        ['Widgets', 'Ready-made parts, such as a pay button, that you paste into your page.'],
      ] },
  ] },
  { label: 'Advanced', topics: [
    { id: 'inside', also: ['tree'], q: 'What is inside a wallet?', diagram: 'tree', words: 'accounts addresses derivation path tree stake key',
      short: 'One recovery phrase, then accounts, and in each account many addresses.',
      points: [
        'Accounts are numbered from 0. They share the 24 words and nothing else.',
        'Receive addresses are the ones you give to people who pay you.',
        ['Change addresses are where your own money comes back to. ', ['What is change?', '/help#change']],
      ],
      more: [
        ['One stake key per account', 'It picks the stake pool, collects the rewards, and is what signs you in here.'],
        ['Coins, not a running total', 'Your ADA sits at addresses as separate coins (UTxOs). Your balance is all of them added up.'],
        ['The paths', 'Each key has a derivation path, such as m/1852h/1815h/0h/0/3: account 0, receive, address 3. Paths show with “Show details” on.'],
        ['Every address', ['The wallet page can list every address of an account, with its path and what is at it. ', ['Open the list', '/wallets?show=addresses']]],
      ] },
    { id: 'balance', q: 'How is my balance added up?', words: 'total sum rewards enterprise',
      short: 'It is everything at your addresses, plus your staking rewards.',
      points: [
        'Money at receive and change addresses counts.',
        'Rewards count from the start, before you withdraw them.',
        'The total on Home adds up every wallet on your profile.',
      ],
      more: [
        ['Receive and change', 'Coins at your receive and change addresses are found together, through the account’s stake key.'],
        ['Addresses with no stake part', 'These have nothing that ties them to the account, so each one is checked on its own.'],
        ['Rewards', 'Staking rewards wait on the stake address until you withdraw them.'],
      ] },
    { id: 'change', q: 'What is change?', diagram: 'change', words: 'utxo coin comes back',
      short: 'A coin is spent whole, and what you do not pay comes back to you.',
      points: [
        'It is like paying with a banknote and getting coins back.',
        'Change is in your balance straight away.',
        'You never have to do anything about it.',
      ],
      more: [
        ['You hold one coin', '100 ADA arrived at your receive address 0. It is one coin (one UTxO).'],
        ['You pay a shop 30 ADA', 'The whole 100 ADA coin is spent. 30 goes to the shop and 0.17 is the fee. 69.83 comes back to your change address 0 as a new coin.'],
        ['You pay again', 'The change coin is spent like any other. 10 ADA to a café, 0.17 fee, 59.66 back to change address 1.'],
      ] },
    { id: 'addresses', also: ['base', 'enterprise'], q: 'Why do addresses look different?', diagram: 'address', words: 'addr1 stake1 addr_test prefix kind',
      short: 'The first letters of an address tell you which kind it is.',
      points: [
        'The usual one has two parts: one to pay with and one that earns rewards.',
        'Some have only the paying part. Money there is yours, but earns nothing.',
        'Test network addresses start with addr_test.',
      ],
      more: [
        ['addr1q…, the usual one', 'A payment part and a stake part (a base address). This is what your wallet hands out, for receiving and for change.'],
        ['addr1v…, payment part only', 'An enterprise address. Some exchanges and apps use these. Money here can be spent, but it is not staked.'],
        ['stake1u…, stake part only', 'One per account. You cannot send money to it. It holds your rewards, picks your pool, and signs you in here.'],
        ['addr_test… and stake_test…', 'The same three kinds on a test network.'],
      ] },
    { id: 'privacy', q: 'Who can see what I have?', diagram: 'privacy', words: 'public private anonymous see balance',
      short: 'The network is public: anyone can look at any address, but nobody can spend from it.',
      points: [
        'It is safe to share an address. Looking is not spending.',
        'Paying your @name hides your other addresses from the person who pays.',
        'Your public page shows your username and name. Never your email or balance.',
      ],
      more: [
        ['Addresses with the same stake part belong together', 'Anyone who sees one of your usual addresses can find the others of that account, and add them up.'],
        ['Being paid by username hides that', 'The money lands at a new address with no stake part, so nobody can add up what you have.'],
      ] },
    { id: 'faq', q: 'Quick answers', words: 'cost free two profiles lost wallet',
      short: 'Eight short questions, one line each.',
      points: [],
      more: [
        ['Does cardafin hold my money?', 'No. It is in your wallet. cardafin shows it, and only your wallet can move it.'],
        ['Will anyone ever ask for my recovery phrase?', 'No. Anyone who asks is trying to steal from you.'],
        ['What does cardafin cost?', 'Nothing. You pay only the network fee, to the network.'],
        ['I sent money to an address with no stake part. Is it lost?', 'No. It is yours and can be spent. It just earns no rewards there.'],
        ['Is it safe to share an address?', ['Yes. Anyone can look, nobody can spend. ', ['Who can see what I have?', '/help#privacy']]],
        ['Can I have two profiles?', 'Yes, each with its own email and wallet. Other people are not told that both are yours.'],
        ['I lost my wallet. Now what?', 'Only its recovery phrase brings it back: type the words into a new wallet app. Your email cannot, and cardafin cannot. Without the words, remove the wallet from your profile, so payments to your @name stop going to it.'],
        ['I lost my recovery phrase. Now what?', 'While the wallet still opens, move everything to a new wallet whose phrase you wrote down. Nobody can recover a phrase for you.'],
      ],
      open: true },
  ] },
];

export const TOPICS = GROUPS.flatMap((g) => g.topics);

/** The answer an anchor means: its id or an older anchor it still answers to. Nothing for the start page. */
export function topicFor(anchor) {
  const key = String(anchor ?? '').replace(/^#/, '');
  return TOPICS.find((t) => t.id === key || t.also?.includes(key));
}

const plain = (value) => (Array.isArray(value) ? value.map((part) => (Array.isArray(part) ? part[0] : part)).join('') : String(value ?? ''));

/** Everything an answer says, as one lower-case line: what the search looks through. */
export function haystack(topic) {
  return [topic.q, topic.short, topic.words, ...(topic.points ?? []).map(plain), ...(topic.more ?? []).flatMap(([a, b]) => [a, plain(b)])].join(' ').toLowerCase();
}

/**
 * The questions that match what was typed: every word must be found. The
 * ones that have it in the question itself come first. Nothing typed: all.
 */
export function search(text) {
  const words = String(text ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return TOPICS;
  const scored = [];
  for (const t of TOPICS) {
    const hay = haystack(t);
    if (!words.every((w) => hay.includes(w))) continue;
    const q = `${t.q} ${t.words ?? ''}`.toLowerCase();
    scored.push({ t, score: words.filter((w) => q.includes(w)).length });
  }
  return scored.sort((a, b) => b.score - a.score).map((s) => s.t);
}

// ---- drawing an answer ----------------------------------------------------------------

const text = (value) => (Array.isArray(value)
  ? value.map((part) => (Array.isArray(part) ? h('a', { href: part[1] }, part[0]) : part))
  : value);

const picture = (name) => (DIAGRAMS[name] ? diagram(DIAGRAMS[name], { caption: DIAGRAMS[name].caption }) : null);

/**
 * One answer: the short answer in a box, a picture, up to three points, one
 * thing to do, and "More detail" folded away. `level` is the heading the
 * question gets ('h1' on the page, none in a side sheet, whose title says it).
 * `inSheet`: it is shown over another page, so it has no "do it now" button
 * and a link out of Help opens in a new tab: the person keeps their place.
 */
export function answer(topic, { level = 'h1', inSheet = false } = {}) {
  // A living picture where there is one; the drawing it replaces is then kept under "More detail".
  const film = livingPicture(PICS[topic.id]);
  const el = h('div.help-answer', { dataset: { topic: topic.id } },
    level ? h(level, topic.q) : null,
    h('p.help-short', topic.short),
    film ?? picture(topic.diagram),
    // "How do I get a wallet?": the button for this browser's store, right in the answer.
    topic.install ? walletGet() : null,
    topic.points?.length ? h('ul.help-points', topic.points.map((p) => h('li', text(p)))) : null,
    topic.kinds ? h('div.help-kinds', CONTRACT_KINDS.map((k) => h('section.help-kind',
      h('h2', h('a', { href: `/contracts?c=${k.kind}` }, k.title)),
      contractFilm(k.kind)))) : null,
    topic.go && !inSheet ? h('p.help-go', h('a.btn.primary', { href: topic.go[1] }, topic.go[0])) : null,
    topic.more?.length ? h('details.help-more', { open: Boolean(topic.open) },
      h('summary', topic.open ? 'The answers' : 'More detail'),
      h('div.help-more-body', film ? picture(topic.diagram) : null, topic.more.map(([heading, body]) => h('section', h('h3', heading), h('p', text(body)))))) : null);
  if (inSheet) for (const a of el.querySelectorAll('a[href]:not([href^="/help#"])')) { a.target = '_blank'; a.rel = 'noopener'; }
  return el;
}

/** The 5-minute tour: six living pictures, each with the line that tells it and one thing to do; then eight small ones. */
export function tour() {
  return h('div.help-tour',
    h('div.help-tour-head', h('h1', 'The 5-minute tour'), h('p.muted', 'Six small pictures. Watch them and you know how it all works.')),
    h('ol.help-films', TOUR.map((step, i) => {
      const story = storyOf(step.pic);
      // The picture and its line stop and start together, so the card is what is watched.
      return quietOffScreen(h('li.help-film',
        livingPicture(step.pic, { watch: false }),
        h('div.help-film-cap', h('span.help-step-n', { 'aria-hidden': 'true' }, String(i + 1)), h('div.help-film-text', h('h2', step.title), story.lines), story.dots),
        h('p.help-go', h('a.btn.sm.primary', { href: step.go[1] }, step.go[0]), h('a.help-more-link', { href: `/help#${step.more}`, 'aria-label': `Tell me more: ${step.title}` }, 'Tell me more'))));
    })),
    h('h2.help-sec', 'Good to know'),
    h('ul.help-know', KNOW.map((k) => h('li.help-little',
      livingPicture(k.pic),
      h('div.help-little-cap', h('h3', h('a', { href: `/help#${k.to}` }, k.title)), h('p', k.line))))),
    h('p.help-after', 'Still unsure about something? Type a word in the search box, or pick a question from the list.'));
}
