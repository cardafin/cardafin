# accounts

Wallet management: stake accounts, addresses by derivation path, gap-limit discovery, delegation and portfolio.

## Status

Built. On the profile, every **stake account is its own entry, under the wallet it came
from**, labelled by kind (phone, browser, hardware, watch-only, or your own), and either
**yours** or **only watched**. One rule decides, and every page uses it (`isYours` in
`service.ts`): an account is yours when its stake key signed a link message, or when cardafin
holds its account key and another account of the same wallet signed one (the wallet shared
those keys in the connection in which it signed). Anything else (a pasted key) is only
watched: shown apart, in no total, not in History, never offered to pay from.

Each wallet page is **Simple** until its owner turns **Advanced** on, in that wallet
(remembered per wallet): Simple shows the balance of accounts proven yours, staking in plain
words, funds found further down, where to receive (the next unused receive address), each
account with its pool — choose or change it right there — and what the wallet holds, with
Cardano's own words and help links. Advanced adds the tabs, paths, tracking numbers, tables,
key details and every menu. Looking is **automatic** for everyone (the 20-address rule);
numbers up to 100 are Advanced. Each wallet has
a page (`/wallet?id=…`): every address by CIP-1852 path up to the account's **tracking
numbers**, what was found further down, where each account stakes, and the account key's
details. `/tracked` lists every tracked address of the profile, filterable, exportable as CSV
or JSON. Runs against the test network in development (`src/adapters/testnet/`); a
real-network adapter for the same ports is still to do, so on `npm run serve` these routes
answer 503 for now.

## What cardafin can know, and from what

| It was given | cardafin can show |
|---|---|
| a stake address (a linked wallet) | its delegation; every **base** address on chain carrying its stake key, at any index — one query |
| the **account public key** (shared on connect, or pasted) | every address of the account by path — receive, change, enterprise receive and change — including unused ones, and **enterprise** addresses, which carry no stake key and cannot be found any other way |

The account public key (public key ‖ chain code, CIP-104 style) is public: it derives
addresses, never signatures. A key shared for a linked stake address must derive exactly it.
cardafin never asks for, sees or handles a recovery phrase or private key; a pasted one is
refused before it is read (`src/core/account-key.ts`).

## Wallets, stake accounts, and how cardafin knows them

A **wallet** (a `wallet_groups` row) is what the person thinks of as one wallet — "Frank",
"Cold storage" — with an optional **kind**: `phone`, `browser`, `hardware`, `watch`, or
`custom` with its own label. It holds **stake accounts** (CIP-1852 accounts 0, 1, 2 …). Each
row is one profile's view of one stake address (key: owner + stake address), so two profiles
may watch the same account.

- **Linked** — its stake key signed a `link` message (the sessions module's credential): it
  signs in to the profile. Otherwise it is **watch-only**: everything visible, no way in.
- **Source** — `link` (signature only, no key), `connect` (the wallet shared the key when
  connecting), `paste` (the person pasted an exported key: `acct_xvk1…`, `xpub1…`, 128 hex).
- **Available** — a wallet shared it, nothing has used it yet: shown, not counted; listed by
  itself once it is used, or when the person adds it.
- **Only what is certain.** Nothing can prove two accounts share a recovery phrase, so
  cardafin never claims it and nobody can group accounts by hand. A wallet is the accounts
  one wallet app shared in one connection — a fact cardafin saw ("shared together by
  Eternl"). A later connection joins that wallet only if it shares an account already in it
  (the same stake address). A pasted key always stands alone. An account that shared no key
  and only signed sits in a wallet of its own until a connection shares its key alongside
  others.
- **Yours** (`yours` on every account view): its stake key signed a `link` message (it can
  also sign in), or it is another account of a wallet that proved one and cardafin has its key.
  Counted in every total, read into History, offered to pay from. **Only watched**: a pasted
  key. Visible in full, never counted, never a source; "Prove it is yours" on its wallet page
  links it with a signature.
- **Lending ADA** (`lenders`, `SIGNS_EVERY_ACCOUNT`): when an account holds a token and too
  little ADA to move it (the one payments to a username land in), the other accounts of the
  same wallet give the ADA for the fee and what travels with the token, in the same
  transaction. Only for a wallet app that signs for all of its accounts in one window (the
  Cardafin Web Wallet); for any other, nothing changes. Used by send (token-only payments),
  mint and burn, choosing a pool, and contracts. What is lent, and in what order
  (`src/services/lending.ts`): the lenders' coins of ADA alone first; only when those are not
  enough, coins that hold tokens too, the ones with the most ADA to spare first and as few as it
  takes (1, 2, 4, … at most 16). Such a coin goes in whole and its tokens go straight back to the
  account it came out of: with that account's change in a payment, in an output of their own
  with the least ADA they may lie with in a mint, a burn, a staking transaction or a contract
  step. A lending account never gives a token to what is sent, even one of the same kind.

**Connecting** (`POST /v1/accounts/wallets/connect`): the wallet connects and, in the same
window (CIP-30 `enable({ extensions: [{ cip: 104 }] })`), shares the keys of all its
accounts; the active account signs a `link` message. The signed account always joins; of the
others, the used ones are listed and the first unused one is offered as available — as a
wallet discovering accounts stops at the first unused one.

**Adding a wallet can move payments by name, and the answer says so.** With no wallet chosen on
Receive (`receiveRewardAddress`), payments to a name go to the account with the lowest account
number that signs in, and an account whose number is not known (a wallet that shared no key)
counts as last. So a second wallet that shares its keys takes over from a first one that
shared none; two wallets that both shared account 0 do not change anything (the one added
first stays). The answer's `receiving` names the wallet paid now, `moved` and `was`; the pages
say it and offer to switch back (`POST /v1/accounts/receiving { receiveRewardAddress }`).

**Used** (`#isUsed`) means: its stake key is registered or has rewards, an address with its
stake key is on chain, or (cardafin having its key) something ever happened at one of its
first 20 one-time addresses. The last is how an account an earlier profile was paid into, and
emptied, is told from a new one: those addresses carry no stake key. A look at them costs 20
requests on a real network, so "untouched" is believed for ten minutes and "used" for good.

**A wallet whose next account was used before.** The Cardafin Web Wallet shares the accounts
in use, then the accounts after them one by one until the first that is unused on the network
(`lookFurther` in `extension/lib/service.js`, at most 20), and signs for all of them. So a
person whose phrase was used elsewhere, or with an earlier profile, sees those accounts
listed as theirs, and is paid on one-time addresses of the first unused one. Nothing is paid
into an account the wallet did not share, and with no unused account among those shared,
payments land at an ordinary address of the account that signs in. The account a profile is
paid into is stored with it (`receive_settings.inbox_reward_address`), and stays the one while it has
one-time addresses left, however used it is by then and whatever the wallet shares later.

## Tracking numbers: how far to look

Per stake account and chain — receive `…/0/i`, change `…/1/i`, enterprise receive `…/0/i`
and enterprise change `…/1/i` (no stake part) — 20 by default, presets 20 / 50 / 100, your own
up to **100** (`TRACK_MAX`, `discover.ts`). 20 is automatic — what every wallet does — and the
only thing Simple mode uses; the numbers are shown in Advanced. Decided in
`web/drafts/wallets-next.html`.

- **Base chains** are found whole through the stake key, at any index: the number is how many
  are *listed*. Used ones further down show under **Found outside what you track**, with their
  path (placed by deriving up to 100), and count in every total.
- **Enterprise chains** are looked up one by one: the number is how far cardafin *looks* —
  then on past it by the 20-address rule while used ones turn up (a gap of 19 is crossed, 20
  is not), never past 100. 0 means not looked at. Each lookup is a request on a real network.
- "Used" means ever used (`AccountReader.isUsed`): a used-then-emptied address keeps a look
  going, and shows as *used · empty*.
- **Furthest used** per chain is in the key details: past the number you track means raise it.

## Payments

`payments.ts` and `payments-store.ts`; the transaction maths is in `src/core/tx.ts` and
`src/core/tx-build.ts`.

- **Find** (`GET /v1/accounts/payees?q=` answers `{ known, others, people, you, limited }`).
  *People you know* — in your People, paid by you or paying you — match on any part of their
  username, the name they show, or your own name and note for them, any case, spaces and all,
  from two letters, eight at most. *Others* only by how their username begins, from three
  letters (or the whole username, typed exactly), five at most; the hidden and anyone blocked
  either way are passed over before the five are counted (up to 200 names are read), never
  after. Each person says `canPay` and, if not, `why`. Your own name answers `you` ("That is
  you…") and you are never offered. A look among strangers is counted: 30 a minute, 300 an hour
  per profile, then `429 RATE_LIMITED` "You are searching very fast. Wait a minute, then try
  again." (with people you know still answered, and `limited` set, when there are any). An email
  is never looked up while typing; an address is only checked.
- **Who can see a name** (`visibility.ts`, one rule for every route). "Find me by username" off
  means: never in search, no public profile, and to a stranger every answer about that name —
  paying, blocking, adding to People, asking for a payment, a wallet's `pay-address` — is the
  answer for a name nobody has. People who already deal with the person (a paid payment either
  way, or kept in the person's own People) can still pay them by name.
- **Nothing to set up.** Payments to a person go to the account they chose last ("receive
  into"), else their main account. Private when that wallet shared a spare account (below);
  otherwise the account's next address — or, for an account cardafin has no key for, an
  address its wallet gave (CIP-30 `getChangeAddress`, checked to carry that stake key) or one
  it already uses. Paying works the same way for any account: without its key, its coins are
  found by stake key and change goes to the address its wallet gives. The account paid from
  last is offered next. Coins can be picked by hand (`coins`).
- **Where it lands, privately** (`receive_settings.mode`: `inbox`, the default, or `open`). The inbox is
  an account of the recipient's used for nothing else — never one that signs them in — and each
  payment gets the next one-time **enterprise** address of it (no stake part, a fresh payment
  key): no payer sees their other money, and no two payments can be linked. An inbox hands out
  `INBOX_SIZE` (100) addresses, then the next unused account with a key takes over (a
  connection always shares one spare). Every slot handed out is recorded in `payments`, unique
  per (inbox account, index), and the account view always looks that far — nothing handed out
  is ever lost.
- **Against harvesting**: the address appears only inside the transaction built for a
  signed-in payer whose account holds the amount (checked before a slot is taken); a payment
  not signed within 15 minutes expires and its address is never used again; a payer has at most
  5 payments open, a person at most 20 unfinished to them; the recipient sees how many were
  started and dropped today.
- **Only people who can receive**, and only into accounts that are theirs (`yoursRecords`: an
  account that is only watched is never paid into). Somebody with no wallet "has not added a
  wallet"; somebody whose wallet only signed and has given no address is told apart ("their
  wallet has not given cardafin an address"), and a wallet may hand one over when it connects
  (`address` on `wallets/connect`, or `receiveAddress` on `receiving`). A wallet that shares the
  key of a receiving account and nothing else (the Web Wallet's "private payments to your
  @name") is paid at once, at one-time addresses of that account.
- **Paying an email** the payer does not already know holds nothing and promises nothing:
  `{ status: "emailed", message: "We emailed them an invitation. Nothing has been sent. You can
  pay them once they accept." }`. What they wanted to send (amount, note) is kept with the
  invitation for the payer alone (`book_invitations.want_assets`, `want_note`); when the person
  accepts, the payer's email names it and links to Send filled in.
- **Paused, or blocked: one answer.** `whoCanPay: "nobody"` (`POST /v1/accounts/receiving/pause`)
  and a block both answer `400` reason `not-taking-payments`, "@name is not taking payments
  right now". Somebody blocked is not offered in search or listed in People.
- **Private or not, said to the owner** (`receiving: { private, why, fix }` on
  `GET /v1/accounts/receiving`). Private = a one-time address per payment (the wallet shared a
  spare account). Otherwise the payer can see the balance; the object says why and what to do.
  When it turns from private to not, the owner gets one notice (`account_notices`, kind
  `privacy`). A payer is told nothing of it. For an account with a key and no spare, each payer
  with a payment open gets an address of their own (`addressesHeldFor`), and the one they were
  shown before when they start again.
- **A payment started again** is a new `version` of the same payment (often the same `id`). The
  quote carries `version`; `GET /v1/accounts/send/status?id=&version=` says `replaced` before
  anything is signed; `send/submit` (with `version`, or with a signature that fits the
  transaction it was before) answers `409 CONFLICT` reason `replaced`: "This payment was
  replaced by a newer one. Use the newest window."
- **Less than the network carries** (asking ₳0.5): the quote's `summary.raisedToMinimum`
  `{ asked, sends, message }` says what will really go; the payment is recorded as that.
- **Not enough ADA** says what the account tried holds, what is needed and what all the person's
  accounts hold (`details.haveLovelace`, `needLovelace`, `allLovelace`, reason
  `other-accounts-have-it` or `not-enough`). When no account was picked by hand and the wallet
  signs for all its accounts, its other accounts are drawn on automatically.
- **Payment requests** (`requests.ts`, `requests-store.ts`): see Routes. A request holds
  nothing; paying it is `send/quote` with `request: <id>` (who and how much come from the
  request), and when that payment is sent the request is `paid` and each names the other
  (`payments.request_id`, `payment_requests.payment_id`/`tx_hash`).
- **Stop payments to a wallet** (`stopPreview`, `stopPayments`): the one way a wallet that signs
  in leaves a profile. The preview says where payments to the name go afterwards and whether
  that is private, what is tied to the wallet (addresses given out, open contracts — through the
  `ContractTies` port), and that what is in it stays and is not cardafin's to recover. The
  wallet is kept, marked (`wallet_groups.removed_at`): not counted, not paid into or from, not
  watched; linking or connecting it again brings it back. The only wallet that signs in cannot
  go: pausing is offered instead.
- **Signing**: cardafin builds the transaction from the pay-from account's coins (found through
  its key), with the payment key hashes as required signers; the payer's wallet signs it
  (CIP-30 `signTx`, witnesses only) and cardafin submits it through the `TxSubmitter` port.
  Notes stay off chain; the recipient gets an email.
- **Out of several accounts**: `payFrom` may list accounts. One wallet signs for all of its
  accounts at once; accounts of several wallets need each wallet's signature (CIP-30 `signTx`
  with `partialSign`), handed in together. The Send page chooses the accounts (one if one
  holds it all, else as few as it takes, inside one wallet when it can) and the person can
  change that.
- **An address for someone in particular**: a `receive` record with the label in `note` and
  the account in `pay_from`; nothing new in the store.
- **Moving** between one's own accounts (`POST /v1/accounts/move`): the inbox drain and the
  tidy-up for an account grown big — everything to another account's next receive address, at
  most 60 coins per transaction.
- **A wallet paying by name** (`POST /v1/accounts/pay-address`, used by the Cardafin Wallet
  extension, which builds and signs its own transactions): the address is made exactly as a
  quote makes it — the inbox's next one-time address, else the account's own — and recorded as
  `given`. cardafin never sees that transaction, so a given address is never expired (money may
  still arrive) and is not activity; the inbox always looks that far, as for every slot. This
  relaxes one rule above: the payer's funds cannot be checked first (no amount is sent). In its
  place: a signed-in session, 10 asks per session per 10 minutes (refused ones count), the
  per-recipient cap counting given addresses of the last 15 minutes, and every refusal —
  unknown, hidden, no wallet, only-paid-before — the same words (`cannot-pay`).
- **Notifications** (`GET /v1/accounts/notifications` → `{ items, cursor }`): one line per
  payment to you since the cursor; payment requests (somebody asks you; yours was declined; a
  payment that answers yours reads "@x paid what you asked for"); notices about your own setup.
  Nothing is ever "waiting to be moved": money at a one-time address is spent where it lies by
  the wallet that shared that account. Money is written one way everywhere
  (`src/services/money-text.ts`): "₳12.00", "250 STALL", "1 Stall Poster No 7"; the ADA that
  only travels with a token is left out of the line and said apart in the receipt (`carried`).
- Paying from an account holding more than ten times the payment (and over 1,000 ₳) warns:
  the payee can see the account paid from.

## History

Also in every item: `addressLabel` (the label of the address of yours it came to, when you made
that address for someone), `requestId`, and `contractId`. A payment somebody made through
cardafin to an address you gave them shows their name and their note (it was written for you),
and `madeWith: "cardafin"`; so do mints, staking and contract steps made here (`made_here`).
Steps of contracts cardafin keeps itself (the Dev network's stand-ins) are rows of kind
`contract`, from the `ContractTies` port.

`history.ts`. `GET /v1/accounts/history` is everything that happened to the profile's accounts,
as a person reads it, newest first; `GET /v1/accounts/history/item?id=` is one of them (by its
id, a transaction hash or a payment id) with what its receipt needs. Three sources, joined:

- **The chain**, through the explorer port: every transaction that touched an account (base
  addresses through the stake key, used enterprise addresses one by one), so payments made
  with any app show. Read from the owner's side (`readTx`): received, sent, between your own
  accounts, tokens made or burned, a change of pool, test money.
- **cardafin's payment records**, by transaction hash: who the other side is on cardafin, the
  note (notes stay off chain), what was asked for (the ADA that had to go along with a token is
  said apart, `carried`), how the payer found you (`cameBy`), and payments still waiting for a
  signature.
- **The address book**: your own names for people and for addresses.

Every item has a **receipt number** (`receiptNumber`): the first eight characters of the
transaction hash, "9E08-C610", the same for both sides of a payment (a payment not on chain yet:
from its id).

**Staking rewards** are not transactions, and the chain ports only say what an account's
rewards stand at now. Each time History is read, every account's figure is marked for the
current epoch (`reward_marks`); the difference between two marks is what was earned in between,
one row per epoch seen. The first mark is everything earned before cardafin started looking:
one row, with no count of payouts claimed (`times: null`). A balance that went down was
withdrawn. Nothing is estimated.

At most `HISTORY_MAX` (1000) transactions, `HISTORY_PER_ACCOUNT` (500) per account or
address; `more` says when there are more. On a real network each transaction is a request to
the indexer: paging belongs here before mainnet.

## Address book

`book.ts`, `book-store.ts`, `book-migrations.ts` (applied after the wallet tables).

- **People on cardafin.** Anyone you paid, or who paid you, through cardafin is kept (once);
  anyone can be added by username. A person keeps the handle they were saved under ("@nadia")
  until you give them a name of your own; if they change what they call themselves, the book
  says so (`nowCalled`) and changes nothing. Removing someone keeps a `removed` row, so the next
  payment does not quietly put them back.
- **Labels.** A name (and a note) for a plain address of this network. History and receipts use
  it in place of the address.
- **Invitations by email.** `ctx.mailer` sends a link (`<siteUrl>/address-book?invite=<token>`;
  only the token's hash is stored; "New link" kills the old one, at most one a minute; twenty
  may wait). The answer is the same whoever the email belongs to, so inviting never tells who is
  a member: the inviter learns a username only when the invited person **accepts** — by the
  link (whatever email they signed in with), or from their own address book, where an
  invitation sent to one of their emails is waiting. Accepting puts each in the other's book.
  Declining tells the inviter nothing: to them it still waits. Without `ctx.siteUrl` the email
  carries no link and says where the invitation waits.

## Delegation

Staking is changed by a **transaction the wallet signs**, on every network.
`POST /v1/accounts/stake` (`payments.ts`, `stake()`) builds it unsigned from the account's own
coins; the wallet signs it (the stake key and the keys of the coins that pay the fee) and
`POST /v1/accounts/send/submit` sends it, like a payment:

- `delegate` with a `poolId`: an account that never staked is registered (Conway `reg_cert`, the
  2 ADA key deposit), delegated, and set to abstain from votes, in one transaction; a registered
  one gets the delegation certificate alone.
- `withdraw`: the whole reward balance into the account, as the ledger requires.
- `stop`: deregistration (the deposit comes back); rewards still there are taken out in the same
  transaction, because the ledger refuses to deregister with any left.

Voting: since the Conway rules came fully into force, rewards leave only an account that has said
who votes for it. So a new account abstains from the start; one registered elsewhere is set to
abstain when rewards are taken only if the chain reader says it chose nobody
(`StakeAccountState.drepId === null`) or the request says `vote: "abstain"`. A choice already
made is never changed.

The record is a `payments` row of kind `stake` (built, signed and sent the same way; it is not
activity and History reads the transaction from the chain). Tests, signed with real keys and
applied by the test network: `test-wallet/test/staking.test.mjs`.

`POST /v1/accounts/delegation` is the older, Dev-network-only way (a `proof-of-holding`
signature, applied directly by the test network's `StakeDelegator`); on a real network it
answers `NOT_IMPLEMENTED`. The wallet page falls back to it only for the test wallet built into
the dev console, which cannot sign certificates.

## Coins on their way out

What the server reads of a wallet can be a few seconds behind the node. So the inputs of
every transaction this server submits (payments, moves, staking here; mints and contract
steps through the `AccountFunds` port's `submitted`) are remembered for 90 seconds
(`src/services/pending-spends.ts`, one per chain), and `spendable` leaves them out of coin
selection: a second action right after a first is not built on coins the first already
spent. The first one's change is used once the reader lists it, which is when it is on
chain. Short of funds only because coins are held back, or refused by the node for spent
inputs all the same, the answer is `CONFLICT` with "Your last payment is still on its way.
Try again in a few seconds." (reasons `coins-on-their-way`, `inputs-spent`), never the
node's own words. Tests: `pending.test.ts`.

A coin that carries an inline datum (a contract's pay-out is marked with one) is a `Utxo`
like any other, with `inlineDatum`: counted in the balance and spent by an ordinary payment.

## Portfolio

`portfolio.ts` folds UTxOs into ADA, tokens (by policy, with names and decimals from
`AssetInfoReader`) and NFTs, and works out how much ADA is **locked** as min-ADA beside
tokens — the "spendable" figure is honest.

## Insight: the balance graph and "Needs a look"

`insight.ts` (pure) and `insight-service.ts` (reads the chain for it). Nothing is stored.

- **Balance history.** An account's balance at a past moment is what it holds now, less the net
  of every transaction since (`ChainExplorer.stakeDetail` for the base addresses, `addressDetail`
  for each used enterprise address). At most `HISTORY_TXS` transactions are read per account;
  with more than that the series starts at the oldest one read and `complete` is false.
- **Needs a look.** Accounts whose pool is over 100% full or has said it will close, ADA of
  100 or more in an account that is not staked, and one-time addresses taken to share that
  nothing has reached yet.
- **Came unasked.** A token held now, every arrival of which was a transaction that took no
  ADA from you (so you did not sign it), was not the test network's faucet, and was not a
  payment made to you through cardafin. The page keeps those apart from your tokens.

## Routes

| Route | Access | |
|---|---|---|
| `GET /v1/accounts/wallets` | session | every wallet on the profile: its stake accounts (proven or watched), available ones; `portfolio` (proven) and `watching` |
| `GET /v1/accounts/wallet?id=` | session | one wallet: every stake account in full, with key details |
| `GET /v1/accounts/tracked` | session | every tracked address of the profile, one row each (the `/tracked` page exports it) |
| `POST /v1/accounts/wallets/connect` | session | `{ rewardAddress, accounts: [{ publicKeyHex, index? }], walletName?, walletApp? }` → `{ wallet, listed, available, receiving }`; `receiving: { walletId, walletName, rewardAddress, accountIndex, moved, was } \| null` is the wallet payments to the person's name go to now, and `moved` (with `was`) says that adding this wallet changed it |
| `POST /v1/accounts/keys` | session | `{ key, accountIndex?, walletName? }` — a pasted account key, on its own |
| `POST /v1/accounts/stake-accounts` | session | `{ rewardAddress, accountPublicKeyHex?, accountIndex?, walletName? }` — one account |
| `POST /v1/accounts/stake-accounts/activate` | session | `{ rewardAddress }` — an available account, listed from now on |
| `POST /v1/accounts/stake-accounts/forget-key` | session | `{ rewardAddress }` — a linked account falls back to its stake address; a watch-only one goes |
| `POST /v1/accounts/stake-accounts/remove` | session | `{ rewardAddress }` — watch-only or available; a wallet that signs in leaves by `wallet/stop-payments` |
| `POST /v1/accounts/settings` | session | `{ rewardAddress, track: { external, internal, enterprise, enterpriseInternal } }`, each 0–100 |
| `POST /v1/accounts/wallet/rename` | session | `{ id, name }` |
| `POST /v1/accounts/wallet/mode` | session | `{ id, advanced: boolean }` — Simple or Advanced, for that wallet |
| `POST /v1/accounts/wallet/kind` | session | `{ id, kind: phone \| browser \| hardware \| watch \| custom \| null, label? }` |
| `GET /v1/accounts/balance-history?wallet=&days=&units=` | session | what a wallet (or, without `wallet`, everything proven yours) held each day of the last `days` (1–366): `{ from, to, complete, units, points: [{ at, assets }] }`. ADA always; up to 12 token `units`. Worked out from now, less what each transaction did (`insight.ts`); needs the chain explorer port, else 503 |
| `GET /v1/accounts/look` | session | `{ items, unasked }`: what "Needs a look" lists (accounts in a pool that is too full or closing, one-time addresses nothing has reached, ADA not staked), and the units of tokens that arrived without you putting anything into the transaction |
| `GET /v1/accounts/payees?q=` | session | `{ kind, known, others, people, you, limited }`: who a payer can pay, each with `canPay` and `why` (see Payments, Find) |
| `GET /v1/accounts/send/status?id=&version=` | session | `{ status: open \| sending \| paid \| replaced \| expired \| cancelled, version, message }`: ask before the wallet signs |
| `GET /v1/accounts/wallet/stop-payments?id=` | session | what stopping payments to that wallet will do (`StopPreview`): changes nothing |
| `POST /v1/accounts/wallet/stop-payments` | session | `{ id, confirm: true }` → the same, with `stopped: true`; `409` reason `last-wallet` for the only wallet that signs in |
| `GET /v1/accounts/wallets/removed` | session | the wallets taken off the profile |
| `POST /v1/accounts/receiving/pause` | session | `{ paused }` → `{ paused, says }` |
| `GET /v1/accounts/requests` | session | `{ asked, toYou }`: what you asked for and its state; what you are asked for |
| `POST /v1/accounts/requests` | session | `{ to?: { username } \| { email }, amounts, note?, days? }` (no `to`: anyone with the link) → `{ request }` with its `link` (`/pay?r=<id>`). 30 a day; one open per person from a stranger; five open from strangers to one person |
| `GET /v1/accounts/requests/one?id=` | public | the request, for anyone holding its link; `forYou`/`yours` say what the viewer may do |
| `POST /v1/accounts/requests/decline` | session | `{ id }` — the person asked |
| `POST /v1/accounts/requests/cancel` | session | `{ id }` — the asker |
| `GET /v1/accounts/receiving` | session | how you receive: inbox, who can find and pay you, pay-from default, attempts today |
| `POST /v1/accounts/receiving` | session | `{ receiveRewardAddress?, receiveAddress?, mode?, findByUsername?, findByEmail?, whoCanPay?, payFromRewardAddress?, inboxRewardAddress? }` |
| `POST /v1/accounts/receiving/address` | session | `{ rewardAddress?, walletAddress?, label?, reuse? }` → an address to share: one-time when private, else the account's own. `reuse: true` (the Receive page) gives the same one-time address again until something comes to it. `label` makes an address for someone in particular: its own address (a one-time one, or without a spare account the account's next receive address nobody else was given), remembered with the label, which only you see |
| `GET /v1/accounts/receiving/addresses` | session | `{ addresses }`: the labelled addresses you gave out, each `waiting` or `received` with what came and when (read from the explorer port when there is one, else from what sits there now) |
| `POST /v1/accounts/pay-address` | session (cookie or app bearer) | `{ to: "@username" \| email }` → `{ display, displayName, address, oneTime, expiresAt }`: where a payment to that person lands, for a wallet that builds its own transaction; one answer (`cannot-pay`) for anyone who cannot be paid; 10 per session per 10 minutes |
| `GET /v1/accounts/notifications?since=` | session (cookie or app bearer) | `{ items, cursor, waiting }`: payments to you paid since the cursor, and money waiting on your one-time addresses |
| `GET /v1/accounts/coins?rewardAddress=` | session | an account's coins, for choosing them by hand |
| `POST /v1/accounts/send/quote` | session | `{ to: { username \| email \| address \| account }, amounts: { lovelace?, <unit>? }, payFrom?, note?, changeAddress?, coins? }` → the transaction to sign; refused (`not-found`, `cannot-receive`) for someone who cannot be paid. `payFrom` is one stake address or a list (at most 60): each gives what it can of what is still missing, in the order listed, and takes its own change back (`partsOf`): nothing but the payment moves between accounts, the first one that gives pays the fee, and `summary.from` says exactly what leaves each account (they add up to what is sent and the fee) |
| `POST /v1/accounts/send/submit` | session | `{ id, witnessSetHex }` → `{ txHash }`; `witnessSetHex` may be a list, one from each wallet whose accounts the payment comes out of |
| `POST /v1/accounts/send/cancel` | session | `{ id }` |
| `GET /v1/accounts/activity` | session | payments sent, received and moved |
| `POST /v1/accounts/move` | session | `{ fromAccount, toAccount }` → the transaction to sign |
| `GET /v1/accounts/history` | session | `{ items, assets, accounts, you, more }`: everything that happened, newest first |
| `GET /v1/accounts/history/item?id=` | session | `{ item, assets, you }` for one: a history id, a transaction hash or a payment id; 404 if none |
| `GET /v1/accounts/book` | session | `{ people, invited, asked, labels }`: the address book |
| `POST /v1/accounts/book/people` | session | `{ username }` — keep someone |
| `POST /v1/accounts/book/people/update` | session | `{ username, name?, note? }` — your own name and note; empty clears |
| `POST /v1/accounts/book/people/remove` | session | `{ username }` |
| `POST /v1/accounts/book/labels` | session | `{ address, name, note? }` — name an address (again: rename) |
| `POST /v1/accounts/book/labels/update` | session | `{ id, name, note? }` |
| `POST /v1/accounts/book/labels/remove` | session | `{ id }` |
| `POST /v1/accounts/book/invitations` | session | `{ email, name? }` — emails an invitation; the same email again sends a new link |
| `POST /v1/accounts/book/invitations/renew` | session | `{ id }` — a new link, the old one dead; one a minute |
| `POST /v1/accounts/book/invitations/cancel` | session | `{ id }` |
| `POST /v1/accounts/book/invitations/accept` | session | `{ token }` from the link, or `{ id }` of one sent to your email → `{ from }` |
| `POST /v1/accounts/book/invitations/decline` | session | `{ token }` or `{ id }` |
| `GET /v1/accounts/pools` | public | pools and the current epoch |
| `POST /v1/accounts/stake` | session | `{ rewardAddress, action: delegate \| withdraw \| stop, poolId?, changeAddress?, vote?: "abstain" }` → `{ id, txHex, expiresAt, summary: { registers, deposit, refund, withdrawn, fee, abstains, … } }`: the staking transaction to sign; hand the signature to `/v1/accounts/send/submit` |
| `POST /v1/accounts/delegation` | session | `{ rewardAddress, poolId \| null, nonce, domain, signature }` (Dev network only) |

## Tests

`discover.test.ts` (tracking numbers and the gap edges), `portfolio.test.ts`, `insight.test.ts`
(the balance history, needs a look, unasked tokens: pure, and on the seeded test network),
`store.contract.ts` on SQLite and Postgres (including the migration from before tracking
numbers), and `service.test.ts` — each test wallet's scenario on the seeded test network,
connecting, pasting, watching, proving, forgetting; `payments.test.ts` and
`payments-store.contract.ts` (SQLite and Postgres, including two payers racing for a slot);
`test-wallet/test/payments.test.mjs` — a payment signed by the test wallet's real keys and
applied by the test network. `src/core/account-key.test.ts` for pasted
keys, `src/core/tx.test.ts` and `interop/tx.interop.mjs` (against CML) for transactions,
`web/tracked.test.mjs` for the exports. History and the address book: `history.test.ts` (reading a
transaction, rewards from marks, the whole view on the seeded network), `book.test.ts` (naming,
labels, invitations and what they do not tell), `book-store.contract.ts` on SQLite (Postgres: add it
to `stores.pg-test.ts`), `web/receipt.test.mjs` and `web/pages/history-logic.test.mjs`. In a browser: `e2e/wallets.e2e.mjs`,
`e2e/payments.e2e.mjs`.

## Done when

`npm run check` passes with the tests you add under
`src/capabilities/accounts/`, and `npm run console:probe` shows every `accounts`
route answering 200 instead of 501.


See `../README.md` for the rules every module keeps.
