# Cardafin Web Wallet: how it is built

One Chrome (MV3) extension, version 1.1.0. `THREAT-MODEL.md` says what it defends against and
what it cannot; this page says how it is put together, and lists **every call the wallet's
screens can make, with what each takes and returns** (§ The service API). The screens are built
from that list.

## Rules

- **Plain ES modules, no build step, no npm packages, no third-party code.** Everything here runs
  as shipped.
- **`lib/` never touches `chrome.*`.** It is given a `storage`, a `session`, a `fetch` and a
  `clock`, so `node --test` runs it offline. Only `background.js`, `content/*` and `ui/*` touch
  browser APIs.
- **Two doors.** `service.ui()` for the wallet's own pages, `service.page()` for websites.
  `background.js` picks the door from the sender Chrome reports (`lib/messages.js senderOf`) and
  checks every message for what it is (`checkUiCall`, `checkPageCall`) before the rules see it.
- **A secret is in clear in two places only:** inside `lib/wallets.js withKeys()` for the length
  of one signature, and in `revealWords` / `exportBackup`, which ask for the password again.
- **A locked wallet knows nothing.** Everything that says something about the person is in one
  encrypted record. `store.read()` while locked gives no wallets, no sites, no activity.
- **Only `lib/providers/*` talks to the network** (and one call in `lib/features.js` for a token
  picture, when the person turned pictures on). `test/network.test.mjs` follows every request
  the wallet can make to its host.

## Layout

```
manifest.json          MV3. permissions: storage, alarms, idle. optional_host_permissions, asked one host at a time.
background.js          service worker: chrome.* wiring around lib/service.js; the locks; message checks
content/inject.js      page world: window.cardano.cardafin (+ the cardafinweb alias); a relay, nothing more
content/bridge.js      isolated world: checks each call, relays page <-> background over a MessageChannel
lib/
  service.js           the rules: wallets, the lock, mainnet, sites, every CIP-30 / 95 / 103 method
  features.js          what the wallet does by itself: receive, coins, pay, stake, offline signing, book, history, backup, watch-only, providers
  storage.js           the stored state (schema 3), its migrations, and the store that encrypts the private part
  vault.js             password -> key; seal / open secrets, the state record, backups
  wallets.js           wallet records (public) and payloads (secret); withKeys() signs; watch-only; the passphrase
  xpub.js              public derivation from an account key; addresses; curve arithmetic
  verify.js            checking an Ed25519 signature (for signatures brought in from another computer)
  permissions.js       which sites were let in: the account, the level, the idle time, the daily limit
  origins.js           what can be said of a site's name: punycode, look-alikes, first time
  messages.js          what may cross each hop; who sent it
  approvals.js         the queue of requests waiting for the person, one window at a time
  explain.js           a request -> the words the window shows
  governance.js        votes, DRep certificates, combined delegations, read for the window
  cip30.js             CIP-30 errors, CBOR values and UTxOs, pagination, `analyseTx`
  coins.js             clusters of addresses, choosing coins, what spending them together shows
  build.js             payments, staking changes and tidy-ups, built on vendor/core/tx-build.js
  scan.js              gap-limit scanning that names as few addresses as it can
  airgap.js            frames (QR / file) for carrying a transaction between two computers
  history.js           history rows and the CSV
  clipboard.js         copy, then clear after a minute (imported by the pages; the worker has no clipboard)
  cardafin-message.js  reading cardafin's sign-in message (no network)
  assets.js            asset names, CIP-25 / CIP-68 metadata, number formatting
  providers/           chain data: dev.js, local.js (Yaci), koios.js, blockfrost.js (Blockfrost or your own server), http.js, index.js
  cardafin.js, tx.js   from earlier versions; not loaded by the wallet (a test checks cardafin.js is unreachable)
vendor/core/           generated from src/core by scripts/vendor-core.mjs: never edited by hand
vendor/keys/           the key code: the same files as test-wallet/lib (BIP-39, BIP32-Ed25519, CIP-1852, Ed25519, CIP-8)
ui/                    the wallet's pages: popup.html (the toolbar popup, and the same page in a tab with ?tab=1), approve.html
  app.js               what the popup's screens share: state, where the person is, what was read, "Show details"
  screens/             first.js (password, unlock, add a wallet), home.js, send.js, confirm.js, settings.js, more.js, advanced.js
  view.js              one request drawn: the approval window and the wallet's own confirm screen use the same function
  logic.js, dom.js     what the pages decide before they draw (tested in ui/test/); elements and the parts of the look
  cds/                 the Cardafin Design System, copied in by its sync.mjs and never edited here (VERSION says which):
                       tokens.css, cds.css and fonts/ are loaded; cds.js and theme.js are not, and do not ship
  wallet.css           the few parts that are the wallet's own; popup.css and approve.css are the layout of each page
test/                  node --test; harness.mjs is a service with fakes; fixtures/ holds old stored states
```

## Storage

`chrome.storage.local`, key `wallet`, schema 3. **In clear:**

```js
{
  v: 3,
  vault: null | { v: 2, id: '<32 hex>', kdf: { name: 'PBKDF2', hash: 'SHA-256', norm: 'NFKC', iterations, salt }, check: { iv, ct } },
  box: { iv, ct },          // the private part, AES-256-GCM, written whole on every change with a new nonce
  network: 'dev' | 'local' | 'preprod' | 'preview' | 'mainnet',
  settings: { autoLockMinutes, devServer, localNode, lockOnSystemLock, keepKey, siteIdleDays, loadTokenPictures, ipfsGateway },
  tries: { failed, notBefore },     // wrong passwords
}
```

**Private** (inside `box` once there is a password):

```js
{
  wallets: [{
    id, name, kind: 'hd' | 'key' | 'stake', source: 'phrase' | 'root' | 'account' | 'key' | 'watch',
    secret: { iv, ct },               // the payload, sealed again by itself: opened only to sign. Absent: watch-only.
    watch: true, passphrase: true, builtin: 'erin', testOnly: true,
    accounts: [{ index, xpubHex, stakeKeyHashHex, paymentKeyHashHex }], activeAccount, next, more,   // hd. next / more: accounts past the ones in use (`found`: 'paid' | 'used'; `inbox`: the origin it is the receiving account of)
    publicKeyHex, keyHashHex, keyFormat,                                                             // key
    stakeKeyHashHex, script,                                                                          // stake (a watched stake address)
  }],
  activeWalletId,
  sites: { '<origin>': { wallets: { '<walletId>': { at, used, networks, account, level, keys, limit, spent, fresh, inbox } } } },   // inbox: index of the receiving account the site was given
  activity: [{ at, origin, kind, outcome, detail }],          // newest first, 20 at most
  data: {
    book: [{ id, name, address, note, verified, at }],
    labels: { coins: { '<tx>#<i>': text }, addresses: { '<address>': text } },
    frozen: ['<tx>#<i>'],
    receive: { '<walletId>/<account>': { issued: [{ role, index, kind: 'base' | 'private', at, label }] } },
    paidTo: { '<address>': { count, last } },
    providers: { '<network>': { kind: 'koios' | 'blockfrost' | 'custom', url?, projectId? } },
    seen: { '<origin>': firstAskedMs },
    shared: [],                                             // shared wallets: specified below, not built
  },
}
```

A payload is `{ entropyHex, passphrase? }`, `{ rootHex }`, `{ accountXprvHex, accountOnly }` or
`{ key }`.

`chrome.storage.session`: `session` = `{ key: '<64 hex>', until }` while unlocked (unless
`keepKey: 'memory'`), and `asks` (how often each site asked, for the rate limit).

**Migrations** (`lib/storage.js`): schema 1 (the 0.1 wallet) → 2 → 3. Step 2 → 3 gives each site
the account that was in use. The encryption itself happens at the first unlock, when the key is
at hand: the vault is made again in format 2 (new id, new salt, more rounds if this computer now
gives more), every secret is sealed again under it, and the private part goes into `box`.
`test/migration.test.mjs` runs this over states written by 1.0.0 and in the shape of 0.1
(`test/fixtures/`).

## The vault (`lib/vault.js`)

password → PBKDF2-HMAC-SHA256 (NFKC-normalised password, random 16-byte salt, rounds from
`calibrate()`: about 500 ms here, never under 600,000, stored in `vault.kdf`) → 32 bytes →
AES-256-GCM. Every record has a random 12-byte nonce and additional data
`"cardafin-vault\n2\n<vault id>\n<purpose>"`, purpose `check`, `secret:<wallet id>` or `state`.
A stored vault claiming under 100,000 or over 20,000,000 rounds is refused.

A backup (`sealBackup`) is the same under a password and salt of its own; its format, version
and KDF parameters are readable and bound into the encryption.

## The lock

`locked` / `unlocked` (`open` only for a state an early version left without a password).
Unlocking derives the key and keeps its bytes until the lock: in the session store, or with
`keepKey: 'memory'` in the worker only (then a stopped worker is a locked wallet). It locks on
the timer (`autoLockMinutes`), `service.lockNow()` (the browser starting, the keyboard command),
`service.systemState('locked')` (the screen locked; `lockOnSystemLock`), and `ui('lock')`.
Locking drops drafts, cached chain data and the decrypted state; `lockNow` also drops requests
waiting for an answer.

While locked: `ui` answers only `state`, `unlock`, `lock`, `approval`, `answer`, `backupInfo`,
`passwordStrength`. A site gets `isEnabled() === false` and "the wallet is locked" for everything
else — the same for a connected site as for a stranger. `enable()` opens the unlock window; after
it, a site that was connected carries on and one that was not gets the connect window.

## Sites (`lib/permissions.js`, `lib/origins.js`)

A permission is for one origin, one wallet, **one account**, the networks it was approved on, at
one **level**:

| level | may call |
|---|---|
| `addresses` | `getNetworkId`, `getExtensions`, `getUsedAddresses`, `getUnusedAddresses`, `getChangeAddress`, `getRewardAddresses`, `getPubDRepKey`, `get(Un)RegisteredPubStakeKeys`, `experimental.getAccountIndex`, `getWalletName` |
| `balance` | also `getBalance`, `getUtxos`, `getCollateral` |
| `sign` (default) | also `signTx`, `signTxs`, `signData`, `submitTx`, `experimental.getAccountPub(s)` — each signature asks |

The site sees the account it was given whatever account is in use in the popup. Using another
*wallet* in the popup still means `isEnabled()` is false until that wallet is connected too.
`getRewardAddresses()` is that one account's stake address; `signData` for an address of another
account answers as for a stranger's. `keys: true` (CIP-104, asked with
`enable({ extensions: [{ cip: 104 }] })`) is the one way a site sees every account.

**A receiving account for a site ("Private payments to your @name").** A site that asks for
account keys (CIP-104) is offered one thing short of them: the public key of ONE account past
the ones in use, kept for that site alone (`lib/wallets.js reserveInbox`; the spare is marked
`inbox: '<origin>'` for good). With it the site derives a new address for each payer, so no
payer sees what the person holds. On in the connect window for cardafin's own site (its real
name, or on Dev the server the wallet is pointed at: `isOwnSite`), off and under "More choices"
for any other. The site then gets `getExtensions()` with `{ cip: 104 }` and
`experimental.getAccountPubs()` → `[{ index, publicKeyHex, rewardAddress: null, receiving: true }]`
with no window: that one key, no other account's, and `getRewardAddresses()` stays its one
account. No other site is ever given that account (not even one given every account's keys),
"Add account" and "a new account for this site" pass over it, a backup carries it, and the
wallet counts what lands there (`paid`) and signs for it like any coin of its own.

Frozen coins and private addresses are not shown to sites. A permission unused for
`siteIdleDays` has run out. `limit.dailyLovelace` makes `signTx` refuse past it.

## Signing a transaction

`prepareSign` (lib/service.js) works everything out before the person is asked: `analyseTx`
reads the body as sent (hash, inputs, collateral, required signers, stake and DRep credentials);
the coins are looked up now (`coinsSpent`: by reference where the provider can, then on address
lists asked afresh, private addresses included); whose key a coin needs is found by derivation
(`keyOf`: stake key, DRep key, 200 keys of each chain, every account). It refuses, before any
window: another network's transaction, a frozen coin, no key of ours, a watch-only wallet,
mainnet when sending is off. `txFacts` + `readGovernance` + `explain` make the window's words.
`signPrepared` is the yes: everything is checked again, then `withKeys` derives exactly the keys
found and signs the body hash.

The wallet's own payments (`lib/features.js`) go through the same two functions, so they are
shown in the same words.

Mainnet: `signTx`, `submitTx`, `confirmDraft`, `signImported` and `submitDraft` are refused
unless the service was built with `mainnetSending: true` (default off).

## Privacy in the wallet's own payments (`lib/coins.js`, `lib/features.js`)

- Addresses that share a stake key are one **cluster**; a private address is its own.
- `chooseCoins` pays out of one cluster when one can pay; when it must merge, the draft's
  `links` says which addresses the payment shows to belong together.
- Change goes to a new change address of the account — or to a new **private** change address
  when every coin spent was private.
- An index handed out as a private address is never used for an ordinary one (the two would
  carry the same key hash).
- `receiveAddress` hands out a new address each time, up to 20 past the last used one.

## For a site

`window.cardano.cardafin` (and the non-enumerable alias `cardafinweb`): `name`, `icon`,
`apiVersion` `"1.0.0"`, `supportedExtensions` `[{ cip: 95 }, { cip: 103 }, { cip: 104 }]`,
`isEnabled()`, `enable({ extensions })`. The API object: CIP-30's methods; `cip95.{ getPubDRepKey,
getRegisteredPubStakeKeys, getUnregisteredPubStakeKeys }`; `cip103.signTxs([{ cbor, partialSign }])`;
and `experimental.{ getAccountPub, getAccountPubs, getAccountIndex, getWalletName, signTxSaying }`.
Nothing else is put on the page.

`signTx` signs governance too: a vote or a DRep certificate naming this account's DRep key
(`m/1852'/1815'/account'/3/0`) is signed with it, and the window says which way the vote goes.
`signData` takes a payment or stake address of the site's account (CIP-8). A governance
*proposal* is shown as "cannot read fully".

---

# The service API

Every call is `chrome.runtime.sendMessage({ type: 'ui', method, params })` → `{ ok: true, value }`
or `{ ok: false, error: { code, message } }`. `message` is a sentence for the person.

Codes: `LOCKED`, `BAD_PASSWORD`, `NEEDS_PASSWORD`, `PASSWORD_REQUIRED`, `TOO_MANY_TRIES`,
`TOO_SOON`, `NOT_FOUND`, `INVALID`, `NETWORK`, `REFUSED`, `MAINNET`, `WATCH_ONLY`,
`INSUFFICIENT_FUNDS`.

Amounts are strings of whole base units (`lovelace`, or a token's smallest unit). A `ref` is
`'<64-hex tx id>#<index>'`. `walletId` / `account` left out mean the ones in use.

```js
/** @typedef {{ text: string, mono?: boolean, full?: string, detail?: string, tone?: 'amount' | 'warning', strong?: boolean, pre?: boolean, wrap?: boolean, said?: boolean, book?: boolean, verified?: boolean, suspicious?: boolean }} Line */
/** @typedef {{ label: string, lead?: boolean, collateral?: boolean, lines: Line[] }} Row */
/**
 * What a window or a confirm screen shows.
 * @typedef {{
 *   title: string, lead: string, rows: Row[], warnings: string[], notes: string[],
 *   action: string,            // the word on the yes button
 *   risky: boolean,            // draw the yes button as a warning
 *   blocked?: string,          // do not offer yes at all; show this
 *   readyAfterMs: number,      // keep yes inert this long after first paint (approval windows)
 *   links?: { clusters: number, addresses: string[], text: string }[],   // signTx / drafts: what this shows about the wallet
 *   limit?: { limit: string, spent: string, after: string | null, over: boolean },   // a site's daily limit
 *   collateralAtRisk?: object | null, suspiciousTokens?: string[],
 *   // connect only:
 *   site?: { host: string, firstTime: boolean, local: boolean, suspicious: boolean, idn: { unicode: string, ascii: string } | null, lookalike: { of: string, distance: number, why: 'homograph' | 'edit' | 'borrowed' } | null },
 *   access?: { choices: { id: 'addresses' | 'balance' | 'sign', label: string, hint: string }[], default: 'sign' },
 *   freshAccount?: { label: string, hint: string, checked: false } | null,
 *   shareKeys?: { label: string, hint: string, checked: false, advanced: true } | null,
 *   inbox?: { label: string, hint: string, checked: boolean, advanced: boolean } | null,   // "Private payments": checked for cardafin's own site
 *   // signTxs only:
 *   items?: View[],
 * }} View
 */
```

## State, password, lock

| call | params | returns |
|---|---|---|
| `state` | — | `State` (below). Restarts the lock timer. |
| `passwordStrength` | `{ password }` | `{ score: 0…4, words }` — a hint; only the length (8) is enforced |
| `setPassword` | `{ password }` | `State` |
| `changePassword` | `{ oldPassword, password }` | `State` |
| `unlock` | `{ password }` | `State`. `BAD_PASSWORD`, `TOO_MANY_TRIES` (`state.unlockNotBefore`) |
| `lock` | — | `State` |
| `setSettings` | any of `{ autoLockMinutes, devServer, localNode, lockOnSystemLock: boolean, keepKey: 'session' \| 'memory', siteIdleDays: 0 \| 1 \| 7 \| 30 \| 90, loadTokenPictures: boolean, ipfsGateway: 'https://…' }` | `State` |
| `setNetwork` | `{ network }` | `State` |
| `clearActivity` | — | `State` |

```js
/**
 * @typedef {{
 *   name, version, status: 'open' | 'locked' | 'unlocked', hasPassword, passwordRequired, needsPassword,
 *   unlockNotBefore: number | null,
 *   network, networkName, networkId, testNetwork, networks: { id, name, test }[],
 *   mainnetSending: boolean,                       // false: on mainnet "Send" and "Sign" are not offered
 *   screenLock: 'yes' | 'no' | 'unsure',           // does this browser say when the computer's screen locks (background.js); not 'yes': Settings say so
 *   settings: { autoLockMinutes, autoLockChoices, devServer, localNode, lockOnSystemLock, keepKey, keepKeyChoices, siteIdleDays, siteIdleChoices, loadTokenPictures, ipfsGateway },
 *   phraseLengths: [12, 15, 24],
 *   siteLevels: { id, label, hint }[],
 *   activeWalletId: string | null,
 *   wallets: {
 *     id, name, kind: 'hd' | 'key' | 'stake', source, sourceLabel, watch: boolean, passphrase: boolean,
 *     builtin, testOnly, needsPassword, unusable: string | null, canAddAccount, hasWords,
 *     activeAccount: number | null,
 *     accounts: { index: number | null, path: string | null, stakeAddress: string, paymentAddress: string | null }[],
 *   }[],
 *   testWallets: { id, name, accounts, description, here }[],
 *   sites: {
 *     origin, shown, connected: boolean, walletIds: string[], sees: string, at: number,
 *     grants: { walletId, walletName, account: number | null, level, keys: boolean, inbox: number | null, networks: string[], fresh: boolean, used: number, expiresAt: number | null, dailyLimit: string | null, spentToday: string }[],
 *   }[],
 *   activity: { at, origin, shown, kind, outcome, detail }[],
 * }} State   // locked: wallets, sites and activity are empty and activeWalletId is null
 */
```

## Wallets

| call | params | returns |
|---|---|---|
| `newPhrase` | `{ words?: 12 \| 15 \| 24 }` | `{ words: string[] }` — nothing is stored |
| `createWallet` | `{ name, words, password?, passphrase? }` | `{ walletId, state }` |
| `identify` | `{ text }` | `{ type: 'phrase' \| 'root' \| 'account' \| 'key', label }` |
| `importWallet` | `{ text, name, password?, passphrase? }` | `{ walletId, state }` |
| `identifyWatch` | `{ text }` | `{ label }` |
| `watchWallet` | `{ text, name }` — `acct_xvk1…`, 128 hex, or a stake address | `{ walletId, state }` |
| `addTestWallets` | `{ password? }` | `{ added, state }` |
| `renameWallet` | `{ walletId, name }` | `State` |
| `removeWallet` | `{ walletId }` | `State` |
| `revealWords` | `{ walletId, password }` | `{ words: string[], passphrase: string \| null }` |
| `useAccount` | `{ walletId, account }` | `State` |
| `addAccount` | `{ walletId }` | `State` |
| `accountKey` | `{ walletId, account }` | `{ account, path, acctXvk, hex }` |
| `paid` | `{ walletId }` | `{ account, lovelace, tokens, known }` |

`password` on `createWallet` / `importWallet` / `addTestWallets` / `importBackup`: only when none
is set yet; it is set in the same write.

## Receive, addresses, coins, tokens

| call | params | returns |
|---|---|---|
| `receiveAddress` | `{ walletId?, account?, private?: boolean, label? }` | `{ address, index, private, path, reused: boolean, gapLeft: number, label, warnings: string[] }` |
| `addresses` | `{ walletId?, account? }` | `{ stakeAddress, known: boolean, addresses: { address, kind: 'base' \| 'private', role, index, used: boolean \| null, label, issuedAt }[] }` |
| `findPrivateCoins` | `{ walletId?, account? }` | `{ found, asked }` — after restoring from words, not from a backup |
| `coins` | `{ walletId?, account? }` | `{ coins: Coin[], total: { lovelace, frozenLovelace }, clusters: number }` |
| `labelCoin` | `{ ref, label }` (empty removes) | `{ ref, label }` |
| `labelAddress` | `{ address, label }` | `{ address, label }` |
| `freezeCoin` | `{ ref, frozen?: boolean }` | `{ ref, frozen }` |
| `assets` | `{ walletId?, account? }` | `{ loadTokenPictures, assets: Asset[] }` |
| `tokenPicture` | `{ unit }` | `{ url: 'data:image/…' }` or `{ url: null, reason: 'off' \| 'none' \| 'not-ipfs' \| 'not-a-picture' \| 'too-large' \| 'network' }` |

```js
/** @typedef {{ ref, txHash, outputIndex, address, lovelace, tokens: { unit, quantity }[], label, addressLabel, frozen: boolean, private: boolean, cluster: string, datum: boolean }} Coin */
/** @typedef {{ unit, name, ticker, decimals, quantity, text, isNft, suspicious, policyId, assetName?, description?, picture: { kind: 'none' } | { kind: 'inline', url } | { kind: 'remote' } }} Asset */
```

`picture.kind === 'remote'`: there is one and it was **not** loaded. Call `tokenPicture` only when
`loadTokenPictures` is on. The pages' CSP allows `img-src 'self' data:` only.

## Paying, staking, tidying up

Each `quote…` builds and **shows**; nothing is signed or sent until `confirmDraft`.

| call | params | returns |
|---|---|---|
| `checkRecipient` | `{ address, walletId? }` | `Recipient` |
| `quoteSend` | `{ walletId?, account?, recipients: { address, lovelace?, assets?: { unit, quantity }[] }[], sendAll?: boolean, coins?: ref[] }` | `Draft` (`kind: 'send'`) |
| `quoteStake` | `{ walletId?, account?, action: 'delegate' \| 'withdraw' \| 'stop' \| 'vote', poolId?, drep? }` — `drep`: `'abstain'`, `'noConfidence'`, or a `drep1…` id | `Draft` (`kind: 'stake'`) + `{ action, governance }` |
| `quoteSweep` | `{ walletId?, account?, coins?: ref[], maxAda?: number }` | `Draft` (`kind: 'sweep'`) |
| `confirmDraft` | `{ draftId }` | `{ txHash }` |
| `discardDraft` | `{ draftId }` | `{}` |
| `stakingInfo` | `{ walletId?, account? }` | `{ stakeAddress, registered, poolId, rewards, drep, deposit, known }` |
| `pools` | `{ query? }` | `{ pools: { id, ticker, name, saturation, margin, fixedCost, pledge, liveStake, delegators, retiringEpoch }[] }` |

```js
/** @typedef {{ address, valid: boolean, reason?: string, own: boolean, contract: boolean, book: { id, name, verified } | null, paidBefore: { count, last } | null, lookalike: { of, name } | null, warnings: string[] }} Recipient */
/**
 * @typedef {{
 *   draftId, kind: 'send' | 'stake' | 'sweep', view: View, txHash, fee, inputs: ref[],
 *   change: { address, assets }[], minAdaAdded, deposit, refund, withdrawn,
 *   links: { clusters, addresses, text }[],      // show `text` before the yes when not empty
 *   recipients: Recipient[],
 *   canSign: boolean,                             // false: offer "Sign on another computer" (watch-only), or nothing (mainnet, sending off)
 *   watchOnly: boolean, expiresAt: number,
 * }} Draft   // a draft lives 30 minutes, in memory, and is gone at the lock
 */
```

## Signing on another computer

Online, watch-only: `quoteSend` → `exportDraft` → (carry) → `importSignature` → `submitDraft`.
Offline, with the keys: `importTransaction` → `signImported` → (carry back).

| call | params | returns |
|---|---|---|
| `exportDraft` | `{ draftId }` | `{ txHex, frames: string[], txHash }` — show `frames` as QR codes in turn, or save as a file |
| `importTransaction` | `{ frames?: string[], text?, walletId? }` | `{ done: false, have: number[], parts }` or `{ done: true, draftId, kind: 'imported', view: View, txHash, canSign }` |
| `signImported` | `{ draftId }` | `{ witnessHex, frames: string[], txHash, keys }` — nothing is sent |
| `importSignature` | `{ draftId, frames?, text? }` | `{ done: false, have, parts }` or `{ done: true, added, missing, complete }` |
| `submitDraft` | `{ draftId }` | `{ txHash }` |

A frame is `cardafin:<tx|sig>:<part>/<parts>:<check>:<base64url>` (`lib/airgap.js`). A camera
reads frames in any order and many times: pass all read so far. Plain hex is taken too.

## History, address book

| call | params | returns |
|---|---|---|
| `history` | `{ walletId?, account?, before?, limit? }` | `{ rows: HistoryRow[], more: number \| null }` — pass `more` as `before` for the next page |
| `historyCsv` | `{ walletId?, account?, limit? }` | `{ filename, csv, rows }` |
| `contacts` | — | `{ contacts: { id, name, address, note, verified, at, paid: { count, last } \| null }[] }` |
| `saveContact` | `{ id?, name, address, note? }` | `{ contact }` — a changed address is unchecked again |
| `verifyContact` | `{ id, verified?: boolean }` | `{ contact }` |
| `removeContact` | `{ id }` | `{}` |

```js
/** @typedef {{ hash, at, block, kind: 'received' | 'sent' | 'self' | 'staking' | 'other', lovelace: string (signed), fee, feePaid: boolean, tokens: { unit, quantity (signed) }[], counterparties: string[], labels: (string | null)[], certs: { type, poolId }[], withdrawn }} HistoryRow */
```

## Sites, providers, backup

| call | params | returns |
|---|---|---|
| `disconnectSite` | `{ origin }` | `State` |
| `setSiteAccess` | `{ origin, walletId?, level?, account?, dailyAda?: number \| null }` | `State` |
| `providerInfo` | — | `{ network, current: Provider, networks: Provider[] }` |
| `setProvider` | `{ network, kind: 'koios' }` \| `{ network, kind: 'blockfrost', projectId }` \| `{ network, kind: 'custom', url, projectId? }` | as `providerInfo`, plus `permission: '<origin>/*'` |
| `exportBackup` | `{ password, backupPassword? }` | `{ filename, file }` |
| `backupInfo` | `{ file }` (works locked) | `{ version, iterations }` |
| `importBackup` | `{ file, backupPassword, password? }` | `{ added, skipped, state }` |

```js
/** @typedef {{ id, name, kind: 'dev' | 'local' | 'koios' | 'blockfrost' | 'custom', host, url, hasKey: boolean, chosen: boolean, learns: string, choices: string[] }} Provider */
```

After `setProvider`, in the same click: `chrome.permissions.request({ origins: [permission] })`.

## Approval windows

| call | params | returns |
|---|---|---|
| `approval` | `{ id }` | `{ id, kind, origin, status, networkName, testNetwork, mainnetSending, queue: { position, total }, readyAfterMs, unlockNotBefore, locked: true }` or the same with `locked: false, view: View` |
| `answer` | `{ id, approve: boolean, shareKeys?: boolean, inbox?: boolean, level?: 'addresses' \| 'balance' \| 'sign', freshAccount?: boolean }` | `{}`. `TOO_SOON` for a yes inside `readyAfterMs`. |

`kind`: `connect`, `unlock`, `accountKeys`, `signData`, `signTx`, `signTxs`.

---

# The screens

All built (`ui/screens/`). Each with its call and what it draws. The popup shows five places in
its tab row (Home, Receive, Send, Activity, Settings) and the rest behind "More"; the ones an
advanced person wants (Coins, Addresses, Staking and vote, Tidy up, Sign for another computer,
Watch a wallet, and the fields marked so below) appear with "Show details" on (`ui/logic.js
MORE`). The home balance is the `assets` call.

**Changed**

1. **Connect window** — `view.site` (first time; `idn`: show `unicode` and `ascii`; `lookalike` /
   `suspicious`: draw as a warning, button `view.action`); a radio group from `view.access`
   (default `sign`) → `answer.level`; a tick box from `view.freshAccount` → `answer.freshAccount`;
   `view.shareKeys` as before (hide it when the fresh-account box is ticked or the level is not
   `sign`: it is ignored then).
2. **Sign window** — `view.links` and `view.limit` rows are in `rows` / `notes` already; honour
   `view.blocked`. New kind `signTxs`: `view.rows` (the total), then each of `view.items` as a
   collapsible transaction drawn exactly like a `signTx` view.
3. **Unlock window** — any site may now cause it. Its words say so.
4. **Create / import** — phrase length (12 / 15 / 24, `state.phraseLengths`) → `newPhrase({ words })`;
   an optional passphrase field on both → `passphrase`. Show `revealWords().passphrase` under the
   words. **No copy button for the words.**
5. **Wallet list** — badges from `wallet.watch`, `wallet.passphrase`; kind `stake` has no account
   index and `paymentAddress: null`.
6. **Websites** — per site and wallet (`site.grants`): the account, a level selector
   (`setSiteAccess`), a daily limit field, "expires" from `expiresAt`, "new account" from `fresh`,
   Disconnect.
7. **Set password** — strength line from `passwordStrength`.
8. **Settings** — `lockOnSystemLock`; `keepKey` ("stay unlocked while Chrome sleeps the wallet" /
   "forget the key when it does"); `siteIdleDays`; `loadTokenPictures` + `ipfsGateway`. The lock
   shortcut is `chrome://extensions/shortcuts`.

**New**

9. **Receive** — `receiveAddress`: the address, a QR, "New address", a "Private address" switch
   (show `warnings`), a label field; `reused` / `gapLeft`. Copy with `lib/clipboard.js copyThenClear`.
10. **Addresses** — `addresses`; label each (`labelAddress`).
11. **Coins** — `coins`: list with label (`labelCoin`), freeze (`freezeCoin`), a "private" mark,
    select for a payment (→ `quoteSend.coins`) or to tidy up (→ `quoteSweep.coins`).
12. **Send** — recipients (one or more rows; ADA and tokens per row), `checkRecipient` as the
    address is typed (its `warnings`; `book`; `lookalike`), "Send everything", optional coin
    choice → `quoteSend` → a confirm screen drawn from `draft.view` (the same component as the
    sign window) → `confirmDraft`, or, when `draft.watchOnly`, "Sign on another computer".
13. **Sign on another computer** — `exportDraft`: cycle `frames` as QR codes, or save a file;
    then "Bring the signature back": camera or paste → `importSignature` (progress from `have` /
    `parts`) → `submitDraft`.
14. **Sign for another computer** — camera or paste → `importTransaction` → the confirm component
    with `view` → `signImported` → show `frames` as QR codes or save.
15. **Tokens** — `assets`: name, amount, `suspicious` mark, picture by `picture.kind`
    (`remote` → placeholder, and `tokenPicture` only if pictures are on).
16. **Staking** — `stakingInfo`, `pools` → `quoteStake` (`delegate` / `withdraw` / `stop`) and
    "Your vote" (`vote`: abstain / no confidence / a DRep id) → confirm.
17. **Tidy up** — `quoteSweep` → confirm; show `links[].text` first when not empty.
18. **History** — `history` (paged with `more`), "Save as CSV" → `historyCsv`.
19. **Address book** — `contacts`, `saveContact`, `verifyContact` ("I checked this address with
    them"), `removeContact`.
20. **Chain data** — `providerInfo`: per network the host and `learns`; choose Koios / Blockfrost
    (key) / your own server (URL) → `setProvider`, then `chrome.permissions.request`.
21. **Backup** — `exportBackup` (wallet password again; a password for the file) → save;
    restore: pick a file → `backupInfo` → `importBackup`.
22. **Watch a wallet** — paste → `identifyWatch` → `watchWallet`.

---

# Specified, not built

**Hide the wallet from sites until clicked.** Setting `hideUntilClicked`. `content/inject.js`
would define nothing until `content/bridge.js` says so; the bridge asks the worker
(`{ type: 'reveal?' }`, answered from the origin Chrome reports: yes when the site is connected
and the wallet unlocked) or is told by the popup's "Show the wallet to this site" (a
`chrome.tabs.sendMessage` to the active tab; no new permission). Cost: the object appears after
page scripts may have looked, so the person may need to reload; and a locked wallet cannot say
who is connected, so nothing shows until it is unlocked. Not built because that timing change
must be tried in a browser against real dApps, which this pass could not do.

**Shared wallets (M-of-N native scripts).** `data.shared: [{ id, name, required, participants:
[{ name, paymentKeyHashHex, stakeKeyHashHex }], scriptHex }]`. Each participant gives the public
keys at CIP-1854's path (`m/1854'/1815'/account'`); the address is the script hash of
`atLeast(required, [sig…])` (`vendor/core/tx.js policyIdOf` gives the hash). Building needs
`buildTx` to spend script inputs with a native-script witness and to count N witnesses in the
fee — **a change in `src/core/tx-build.ts`**. Partial signing and combining witnesses are already
here (`signImported`, `importSignature`).

**Burning tokens.** `buildTx` takes `mint` with negative amounts and `nativeScripts`; the wallet
does not keep policy scripts. Needs: an import of the policy script, a check that the wallet
holds its keys and that it is still open (`vendor/core/native-script.js`), and `quoteBurn`.

**Ledger.** Over WebHID from one of the wallet's own pages (`navigator.hid`, vendor id `0x2c97`;
the browser's own device prompt; a full tab rather than the popup, which closes when the prompt
takes focus). APDU frames of 64 bytes (channel `0x0101`,
tag `0x05`, sequence, length). The Cardano app (CLA `0xd7`): `0x00` version, `0x10` extended
public key (→ a wallet record with `source: 'ledger'` and no secret, like watch-only), `0x11`
derive address (shown on the device), `0x21` sign transaction — which is not "sign this hash":
the transaction is streamed field by field in the app's own order, so it needs a serialiser for
every body field the wallet builds, kept in step with the app's versions. That serialiser, tested
against the app's published vectors and a device, is the work; it is not a small file, and it
was not written blind.
