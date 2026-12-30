# Cardafin Web Wallet

A Cardano wallet in a Chrome extension. It holds your keys and signs. A website asks; the
wallet shows you, in plain words, what will happen; you say yes or no. The cardafin website
never sees a recovery phrase or a private key, and neither does any other site.

Version 1.1.0. `THREAT-MODEL.md` says what it defends against and what it cannot;
`ARCHITECTURE.md` says how it is built and lists every call its screens make.

**Test money for now.** It starts on the Dev network with made-up money. The signing code is
BigInt arithmetic, not constant-time, and nobody outside has reviewed it: do not put real funds
in it yet. On mainnet it reads and shows, and does not sign or send a payment (a build option,
off).

## Load it

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. **Load unpacked**, and choose this `extension/` folder.
4. Pin it from the puzzle-piece menu so its icon stays in the toolbar.

After the files change (a `git pull`), press **Reload** on it in `chrome://extensions`.
Chrome 111 or newer.

Then, with a cardafin server running (`npm run console`, http://localhost:8787): open the
wallet, choose a password, and make a wallet — or **Settings → Add a wallet → Test wallets** for
the ten that have made-up money on Dev. If your server is on another port, set it in
**Settings → Dev server**.

A keyboard shortcut can lock the wallet. Chrome does not always give it one by itself: set it at
`chrome://extensions/shortcuts` (the wallet's Settings, with "Show details" on, says whether one
is set).

### Other browsers

`npm run wallet:package` (from the repository root) writes one package per browser store into
`dist/wallet/`: Chrome, Edge, Firefox (its own manifest: an event page, an add-on id, Firefox
142 or newer) and a folder for Apple's Safari converter. `docs/PUBLISHING.md` says what to do
with each, and which browsers the wallet has actually been run in: so far, Chromium only. The
code is the same everywhere; where a browser cannot do something the wallet relies on (Safari
does not say when the screen locks), Settings say so in that browser, and
`THREAT-MODEL.md` lists it.

## What it does

For everyone, in five places and a short "More" list:

- **Home.** What the account holds — ADA and each token as equal rows — with Receive and Send,
  and what happened lately. The bar at the bottom always names the server the wallet reads the
  chain from.
- **Receive.** A new address each time, with its QR code.
- **Send.** One person or several, ADA and tokens together, or everything. It says when an
  address was paid before, is in your address book, or only looks like one you know. Then one
  screen shows "You pay", the fee and where it goes, in the same words a website's request is
  shown in, and nothing is signed before your yes there.
- **Activity.** The account's history, saved as a CSV file on this computer if you like; and
  the last 20 things websites asked, with what you answered.
- **Settings.** The network, the lock, the password, the wallets held here, what the wallet may
  fetch.
- **More.** Tokens, an address book, the websites that are connected, who is asked about the
  chain, and a backup: everything in one encrypted file.

**"Show details"** (Settings, off at first) brings out the rest. Nothing is lost with it off.

- **Coins.** Each coin with a label of yours; freeze one so it is never spent or shown to a
  site; choose by hand which coins pay.
- **Addresses.** Every address of the account, its path, your labels.
- **Private addresses.** An address with no stake key in it: nothing on the chain ties it to
  your account. It earns no rewards, and only this wallet (or its backup) lists it.
- **Staking and vote.** Stake, move, collect, stop; give your vote to a representative, or set it
  to abstain or no confidence.
- **Tidy up.** Small coins into one, after it says what that shows about you.
- **Sign on another computer / for another computer.** Build a payment where there are no keys,
  carry it as QR codes or a file to a computer that is never online, sign it there, carry the
  signature back.
- **Watch a wallet.** Add one by its account public key or stake address: it shows everything
  and signs nothing.
- **Per website:** what it may do, which account it sees, a daily limit, when the connection
  runs out.
- 12, 15 or 24 words, and an optional **passphrase** (an extra word that makes a different
  wallet; forget it and the money is gone).

A long task can be opened in a full tab (More → "Open the wallet in a tab"). Choosing a file
always happens there: a file dialog would close the small window.

### Websites

**Private payments to your @name.** On cardafin, people pay you by your name. So that no payer
can see what you hold, each payment lands on a new address of an account the wallet keeps for
cardafin alone. For that the connect window gives cardafin one public key — of that account,
not of your others — and says so in one line; it is on already for cardafin's own site, and you
can untick it (payments then land on an ordinary address of your account). What you were paid
shows on Home as "Paid to you on cardafin", and the wallet signs for it like any of your money.
No other site is ever given that account.

A site connects to **one account** and sees only that one. In the connect window you choose
what it may do — see addresses, also the balance, or also ask you to sign — and can give it a
new account of its own. The window says when a site is new to this wallet and when its name
looks like one you use, or like cardafin's. Every signature opens a window that says who gets
what, the fee, tokens made or destroyed, a contract being used, the message being signed, and
which site asks. Several transactions asked at once are listed in one window, each with what it
takes. A transaction the wallet cannot read is shown as exactly that. A site unused for 30 days
(you choose) is no longer connected. If the wallet is locked, any site's request first asks for
your password, and the site learns nothing from that.

## What it promises

- **Keys stay here.** No key, recovery phrase or password is sent anywhere, shown to a site, or
  put on the clipboard. The words are shown again only after your password, and have no copy
  button.
- **Nothing is signed that you did not read.** What a window says a transaction does is the
  wallet's own reading of the bytes it will sign.
- **Locked, it knows nothing.** Everything about you — names, addresses, sites, contacts,
  labels — is one encrypted record. A copy of the browser profile shows that a wallet exists and
  no more.
- **It tells nobody anything by itself.** Its pages load nothing from outside the package. The
  only requests are to the one server you chose for chain data — and, if you turn token
  pictures on, to the one picture server you chose.
- **It locks**: after the time you choose, when the browser starts, when the computer's screen
  locks (in Chrome and browsers built on it; Settings say when a browser cannot tell the wallet),
  and on a keyboard shortcut.

## What it cannot do

- Stop you approving something bad that is described truthfully.
- Hide what is on the chain: every payment is public for good, and all ordinary addresses of an
  account can be shown to belong together.
- Hide your addresses from the server it asks about them. That server can tell they are one
  wallet, and sees where you connect from. Only a server of your own avoids that.
- Defend against malware on this computer while the wallet is unlocked. There is no hardware
  wallet support yet.
- Resist a weak password, if someone has a copy of your browser profile.
- Bring a wallet back without its words (and passphrase, if it has one), the key you imported,
  or a backup. Cardafin cannot reset a password.

### Mainnet

A password is required. Without one the wallet refuses to switch to mainnet, to create or
import a wallet there, and to sign there. Test wallets cannot be used on mainnet at all (their
words are public), and neither can a wallet whose key was ever kept without a password: make a
new one after setting the password. On mainnet the wallet does not sign a transaction it
cannot read.

## What it stores, and where

Everything is in this browser profile. Nothing is sent to cardafin or anyone else.

| Where | What | Notes |
|---|---|---|
| `chrome.storage.local`, key `wallet`, in clear | The vault's parameters (never a key), the network, the lock time and a few settings, how many wrong passwords were tried | What someone with a copy of the profile can read: that a wallet exists |
| same, `box` | **Everything else**, as one encrypted record: each wallet's name, public keys and (encrypted again) its secret; which is in use; the sites let in and what each may do; the last 20 requests; labels, the address book, frozen coins, the addresses handed out, who was paid, provider choices and keys | PBKDF2-HMAC-SHA256 with as many rounds as take about half a second on this computer (never under 600,000), a random salt, then AES-256-GCM with a new nonce on every write, bound to this vault |
| `chrome.storage.session` | While unlocked: the 32 bytes of the vault key, and when to lock. How often each site asked. | Memory only, never on disk, readable only by the wallet's own pages; gone when you lock, when the time runs out, or when the browser closes. In Settings you can keep the key in the wallet's own memory instead: then it is also gone whenever Chrome puts the wallet to sleep |
| The wallet pages' own `localStorage` | Whether "Show details" is on | It says nothing about the wallet or about you |

It never stores your password, and never stores a private key derived from a wallet's
secret: one is derived for a signature and dropped.

What leaves the browser: to the chain data source for the network in use (your Dev server, the
devnet on this computer on Local, and on Preprod, Preview and Mainnet whichever you chose:
[Koios](https://koios.rest) unless you change it), the addresses it asks about and the signed
transactions you send. To a site you connected: the addresses of the one account it was given,
its balance if you allowed that, the account public keys if you ticked that, and the signatures
you approved. If you turn token pictures on: requests for those pictures to the one IPFS gateway
you chose. Nothing else: no statistics, no prices, no update checks
(`test/network.test.mjs` follows every request the wallet can make).

Removing the extension removes all of it. Without the words (and the passphrase, if there is
one), the key you imported, or a backup, a wallet cannot be brought back.

## Permissions

`storage`, `alarms` (the lock timer) and `idle` (to lock when the computer's screen locks). No
host is granted at install; when you choose a chain data source the wallet asks Chrome for that
one host. The content scripts run on https pages and on localhost, in the top frame, and do
nothing but check and pass calls to the wallet. The pages' content security policy allows
scripts, styles and fonts from the package only. There is no remote code. The wallet is not
available in private windows.

## For a site: the CIP-30 provider

`window.cardano.cardafin` (and `window.cardano.cardafinweb`, the same object under its
earlier name; not enumerable, so a site listing wallets sees one).

`name`, `icon`, `apiVersion` `"1.0.0"`, `supportedExtensions`
`[{ cip: 95 }, { cip: 103 }, { cip: 104 }]`, `isEnabled()`, `enable({ extensions })`, and on the
API: `getNetworkId`, `getUsedAddresses`, `getUnusedAddresses`, `getChangeAddress`,
`getRewardAddresses`, `getBalance`, `getUtxos`, `getCollateral`, `getExtensions`,
`signTx(tx, partialSign)`, `signData(address, payload)` (CIP-8), `submitTx`;
`cip95.{ getPubDRepKey, getRegisteredPubStakeKeys, getUnregisteredPubStakeKeys }`;
`cip103.signTxs([{ cbor, partialSign }])`; and `experimental.{ getAccountPub, getAccountPubs,
getAccountIndex, getWalletName, signTxSaying }`.

- A site has **one account**, the one named in the connect window. It keeps it whatever account
  is in use in the wallet. What it may call depends on what the person allowed: addresses only;
  also `getBalance`, `getUtxos`, `getCollateral`; also the calls that ask for a signature. A
  call past that is `{ code: -3 }`.
- **CIP-95**: public keys only, of that account. `signTx` signs a vote or a DRep certificate that
  names its DRep key (`m/1852'/1815'/account'/3/0`), and the window says which way the vote goes.
- **CIP-103**: `signTxs` shows every transaction in one window; one yes signs them all, and one
  that could not be signed alone stops them all before any window.

- `enable({ extensions: [{ cip: 104 }] })` adds two choices to the connect window.
  **"Private payments to your @name"** (on for cardafin's own site, off under "More choices" for
  any other): `getExtensions()` then lists `{ cip: 104 }`, and `experimental.getAccountPubs()`
  answers, with no window, `[{ index, publicKeyHex, rewardAddress: null, receiving: true }]` —
  the one public key of an account kept for this site, to derive one-time addresses from
  (enterprise addresses of its receive chain). Nothing of any other account.
  **"Also let it see every account"** (always off, under "More choices"): yes there means
  `getAccountPubs()` answers with every account, with no second window:
  `[{ index, publicKeyHex, rewardAddress }]`, the accounts in use and the next one. When
  the next one was used on the network before (another wallet with the same phrase, or an
  earlier cardafin profile was paid into it), the wallet looks on, one account at a time and
  at most 20, to the first that is unused: the used ones are shared with their stake address,
  as the person's own, and the unused one last (`rewardAddress: null`). The wallet keeps the
  record of each (`next`, `more` on the wallet's record) and signs for all of them from then
  on; `getRewardAddresses()` lists them after the accounts in use.
- With neither ticked, `getExtensions()` has no `{ cip: 104 }`: a site should look there first
  and not ask. If it calls `getAccountPubs()` all the same, the wallet opens its own question
  ("Let … see all of …?"), and a no is `{ code: -3, info: 'the person declined to share the
  account public keys' }`.
- `getRewardAddresses()` is the site's one account. Only a site that was given every account's
  keys (CIP-104) gets the wallet's other accounts after it.
- A locked wallet answers `isEnabled()` with false and everything else with `{ code: -3 }`,
  to a connected site as to any other. `enable()` asks the person to unlock.
- `getUsedAddresses()` always starts with the account's first address. The rest, and
  balances and coins, come from the chain; if it cannot be reached, addresses still answer
  and `getBalance` / `getUtxos` / `getCollateral` fail with `{ code: -2 }` rather than say zero.
- `signTx` signs with the keys the body names (required signers), the keys of this account's
  coins among the inputs, and this wallet's stake keys where a certificate or a withdrawal
  needs one, found in any account of the wallet in use.
- Errors are CIP-30's `{ code, info }`: `-3` refused or locked, `-1` a bad request, `-2`
  could not answer, `-4` the wallet changed; `signTx` `1` no key, `2` declined; `signData`
  `1` no key, `2` a script address, `3` declined; `submitTx` `1` refused by the network, `2`
  could not be sent.

## Tests

```sh

node --test extension/test/*.mjs extension/ui/test/*.mjs       # offline, nothing installed

# the real extension in Chromium, clicked through (needs Playwright; each file starts a dev
# server of its own, or uses WALLET_E2E_BASE):
node --test --test-concurrency=1 extension/e2e/wallet.e2e.mjs
node --test --test-concurrency=1 extension/e2e/features.e2e.mjs

# the same wallet on a real ledger: the local devnet (npm run devnet -- up), no cardafin server:
node --test --test-concurrency=1 extension/e2e/devnet.e2e.mjs

# pictures of every screen, light and dark (needs a dev server):
CARDAFIN_HTTP_PORT=8799 CARDAFIN_DEV_DB=:memory: npm run console
node extension/e2e/shots.mjs
```

The offline suite checks the wallet's CIP-30 answers against `test/vectors.mjs`: addresses,
account keys, CIP-8 signatures, transaction witnesses and CBOR values produced by CML and
Emurgo's cardano-message-signing for a public test phrase (`test/make-vectors.mjs` writes it);
the root key against CIP-3's published vectors; signature checking against RFC 8032's. It
carries stored states of earlier versions over (`test/fixtures/`), throws thousands of damaged
transactions and made-up messages at the readers (`fuzz.test.mjs`, `messages.test.mjs`), and
follows every request the wallet can make to its host (`network.test.mjs`). `ui/test/` covers
what the pages decide before they draw.

`e2e/wallet.e2e.mjs` is a new install to a signed payment: the first run, what is on disk, the
locks, a site connecting, signing, limits and the queue. `e2e/features.e2e.mjs` is what the
wallet does by itself: Send, coins, staking, a watch-only wallet, signing for another computer
between two installs, a backup taken and brought back. Both record every request the wallet's
pages and background make, and fail if one goes anywhere it should not.
`e2e/devnet.e2e.mjs` is those features on "Local", against a real cardano-node
(`docs/DEVNET.md`): after each transaction the node is asked, and the fee the block carries
must be the fee the review showed.

## `test-wallet/`

The older copy of this wallet is still in `test-wallet/`, unchanged: scripts, the interop
tests and the repo's e2e harness import its `lib/` and fixtures. This extension's key code
(`vendor/keys/`) is those same files, and a test fails if they drift. An unpacked extension
cannot load files from outside its own folder, so `test-wallet/` could not be turned into a
re-export of this one. Both can be installed at once; the older one then keeps the name
`cardafinweb`.
