# The local devnet: a real Cardano node on this computer

"Dev" (`npm run console`) is an imitation of the chain kept in memory. The devnet is the real
thing in small: one `cardano-node` making a block a second, with the real ledger rules, a faucet,
and an indexer cardafin can read ([Yaci DevKit](https://devkit.yaci.xyz) 0.12.0). The money is
made up; the verdicts are the ledger's own. In the site and in the Web Wallet it is called
**Local**, never Preview or Preprod.

It runs **without Docker**: DevKit's own programs as ordinary processes of this computer, kept
under `.tools/devnet-native/` (git-ignored). Needs macOS on Apple Silicon and Node 24. The same
DevKit in a Docker container is still there for other machines: add `--docker` to any command
below (or set `CARDAFIN_DEVNET=docker`); see "In Docker" at the end.

## Start, fund, stop

```sh
npm run devnet -- up                          # start it and wait until it answers (about 25 s; the first time it downloads 1 GB)
npm run devnet -- status                      # what runs, its memory, the newest block, the network's rules
npm run devnet -- fund addr_test1… 500        # test ada from the faucet
npm run devnet -- pool                        # a second stake pool, so that "change pool" has somewhere to go
npm run devnet -- down                        # stop it and throw the chain away
npm run devnet -- reset                       # down, then up: a new chain from genesis
```

Five processes: `yaci-cli` (which starts the others and is the faucet), `cardano-node`,
`cardano-submit-api`, `ogmios` and `yaci-store-n2c`. Together they hold about 0.85 GB of memory
when nothing is asked of them (measured after an hour of proofs: yaci-store 310 MB, Ogmios 280,
the node 130, yaci-cli 75, the submit API 60) and use about 3 % of one processor core; `status`
shows the numbers of the moment. On disk: 3.6 GB of programs (2.5 GB of it is the node's archive,
which brings every tool of IntersectMBO's with it), 1 GB of downloads kept beside them, and a few
dozen MB of chain.
`up` starts them in a process group of their own and writes its id to
`.tools/devnet-native/run/devnet.pid`; `down` stops that group and anything else running a program
out of `.tools/devnet-native/`, and nothing else on the machine. The log is
`.tools/devnet-native/run/yaci-cli.log`.

Everything listens on 127.0.0.1 only: 18080 the indexer (Yaci Store, Blockfrost-style, under
`/api/v1`), 18000 the faucet, 18337 Ogmios, 18090 the submit API, 18301 the node, 18798 the
node's own numbers. (For the first ten seconds of a start, Yano, which makes the chain's first
blocks and then stops, listens on 18447 and 18060 on every interface.) The network magic is 42,
the era Conway (protocol version 11), a slot is a second, an epoch ten minutes. A devnet does not
outlive `down`: wallets must be funded again.

### What is downloaded, and from where

The first `up` fetches these from the projects' own GitHub release pages over https, checks each
against the sha256 written in `scripts/devnet.mjs` (`NATIVE_COMPONENTS`; the same hashes GitHub's
release API reports for the files, and for cardano-node the one in IntersectMBO's
`cardano-node-11.0.1-sha256sums.txt`), and unpacks nothing that does not match. The versions are
the ones DevKit 0.12.0 names in its own `download.properties`.

| What | Version | From | sha256 |
| --- | --- | --- | --- |
| Yaci CLI | 0.12.0 | `https://github.com/bloxbean/yaci-devkit/releases/download/v0.12.0/yaci-cli-0.12.0-macos-ARM64.zip` | `2b26260c01d4744802e7d4bb29ec9eaf344cd1342344412cd47e74c1139a350b` |
| cardano-node, cardano-cli, cardano-submit-api | 11.0.1 | `https://github.com/IntersectMBO/cardano-node/releases/download/11.0.1/cardano-node-11.0.1-macos-arm64.tar.gz` | `dc7d0a6366181561fd1f5c50ed9c20e3959254e6e767cd9ed3556a3013317071` |
| Ogmios | 7.0.0 | `https://github.com/CardanoSolutions/ogmios/releases/download/v7.0.0/ogmios-v7.0.0-aarch64-macos.zip` | `b3e5bfc1bd04d923a91f05371378ce98c918ee6c3b0f0e74bdbcf81f8be2f510` |
| Yaci Store (the `n2c` build) | 2.0.7 | `https://github.com/bloxbean/yaci-store/releases/download/rel-native-2.0.7/yaci-store-2.0.7-macos-arm64-n2c.zip` | `1f77cfc2e493de4bbd0ab1ec541c150f3d4e2a9db280e524e76265487d7402f4` |
| Yano | 0.1.0-pre17 | `https://github.com/bloxbean/yano/releases/download/v0.1.0-pre17/yano-native-0.1.0-pre17-macos-arm64.zip` | `2b8297d39cf56354a010ee34169621a97e0714450d7ee78c249d5db194740f03` |

Three things the script does that DevKit's own instructions do not:

- IntersectMBO's macOS arm64 `cardano-node`, `cardano-cli` and `cardano-submit-api` carry a code
  signature macOS finds broken, and it kills them as they start (exit 137; DevKit itself downloads
  the Intel build on a Mac for this reason). The script signs the three again with no identity
  (`codesign --force --sign -`), which changes the signature and not the program.
- DevKit starts the node, the submit API and Ogmios listening on every network interface. Small
  scripts in `.tools/devnet-native/bin` and `.tools/devnet-native/ogmios/bin` stand in front of
  them and make it 127.0.0.1.
- It runs `yaci-cli create-node -o --start`, not `yaci-cli up`: `up` would download by itself,
  unchecked, into `~/.yaci-cli`. Nothing is written outside `.tools/devnet-native/`.

A unix socket's path may be 103 characters at most on macOS, and the node's is under the project
folder (`.tools/devnet-native/c/default/node/node.sock`): `up` says so, and stops, where the
project's own path is too long for that.

## Run cardafin against it

```sh
env $(npm run -s devnet -- env | xargs) CARDAFIN_HTTP_PORT=8840 DATABASE_URL=sqlite::memory: npm run serve
```

`npm run devnet -- env` prints the settings: `CARDAFIN_NETWORK=Preview` (the devnet's addresses are
test addresses), `CARDAFIN_DEVNET_MAGIC=42` (which makes the site say "Local", and makes the server
refuse to start on anything that is not this devnet with the fees it builds for),
`BLOCKFROST_URL=http://127.0.0.1:18080/api/v1`, and the test inbox at `/inbox`.

In the Web Wallet: **Settings → Network → Local**. It reads the devnet itself, at
`http://127.0.0.1:18080/api/v1` (Settings → Local node, if yours is elsewhere on this computer).
Fund a test wallet's address with `npm run devnet -- fund`.

## The proofs

```sh
npm run devnet:proof      # the ledger's verdict on cardafin's transactions (two scripts, below)
npm run devnet:journey    # the website and the Web Wallet extension, as four people, in a headless browser
npm run devnet:payments   # private payments by name, requests, stop and pause: two people, two browsers
npm run devnet:wallet     # the Web Wallet's own features, with no cardafin server
```

- `scripts/devnet-proof.mjs`: the chain adapter and the transaction builder alone. Every reading
  route, then a payment, a mint and a burn, a stake registration with a delegation, and the
  transactions the ledger must refuse: a fee 45 lovelace under ours, an output one lovelace under
  its minimum, a missing signature, coins already spent.
- `scripts/devnet-api-proof.mjs`: the same through the server's API, as two people. The server
  builds, a test key signs, the server submits; after each one the devnet's own `cardano-cli`
  is asked, and cardafin's balances and history must agree with the node. Its steps 10 and 11
  are the two faults found here: ada borrowed from an account whose ada all lies in a coin with
  tokens (a mint, a payment, a burn, and a contract's "buy" with that coin as collateral), and a
  wallet whose next account was used before (`--only 11` makes that one alone, on a devnet the
  rest has run on; step 10 wants a new devnet). Its step 8 is what cardafin itself says before
  anything reaches the node: a payment handed in twice gets the answer it got the first time and
  nothing is sent twice; a payment started again is a new version, and a signature over the one
  before it is told "replaced" (`--only 8`). `--only 9` is the staking alone: run the whole with
  `--keep-staked`, and `--only 9 --wait-rewards 60` forty minutes later takes the rewards and stops.
- `e2e/devnet-journey.mjs` (needs Playwright): three people sign up; ada sent from `/send` and
  approved in the extension's window (which names who is paid: "To @name", "… says this is
  @name."), seen on Wallets, History and Receive; the payment watcher's notice and email; a token
  there and back, spent out of the account it was paid into without "+ Account"; an address given
  out on `/receive`; two payments back to back; a token paid by username sent on, a token made
  and burnt, from an account with one ada in it, each in one window signed with both accounts
  (one of the burns with ada that all lies beside tokens); and a fourth person whose wallet's
  next account was used before he signed up, paid at one-time addresses of the account after it.
  **It wants a new devnet** (`npm run devnet -- reset`): its steps name the account each of the
  first three is paid into (/1), which is the wallet's next account only on a chain where that
  account has never been used.
- `e2e/devnet-payments-journey.mjs` (needs Playwright): two people, each in a browser of their
  own with a wallet made there (a password first, then the words). They connect with "Private
  payments to your @name" and without "every account"; one pays the other by name, which lands on
  a one-time address and is spent in one wallet window; a payment request is paid through Send
  (the request is "Paid", and it and the payment name each other); the review's "leftover too
  small to keep" with the fee the block then carries; a second wallet, "Stop payments to this
  wallet", and the next payment in the second wallet; a pause ("is not taking payments right
  now") and its end. It runs on a devnet anything else has run on. With `--base`, `--mail <the
  server's mail.jsonl>` and `--hosted` it runs against a server started as it is hosted (see
  "As it is hosted", below).
- `extension/e2e/devnet.e2e.mjs` (needs Playwright; `node --test --test-concurrency=1`): the
  wallet's own features with no cardafin server at all, clicked in its own screens on Local: a new
  address each time, Send (one person, several, ADA and a token together, everything), a frozen
  coin, tidy up, staking (choose, move, the vote three ways with a representative it registers
  with the devnet's `cardano-cli`, stop), rewards collected (the test wallet Dave, staked with the
  devnet's own pool by `scripts/devnet-proof.mjs`; `WALLET_DEVNET_WAIT_REWARDS=<seconds>` waits
  for them), the history and its CSV, a payment built by a watch-only wallet and signed by a
  second install that reaches no network, and a backup brought into a new install. After each
  transaction: it is the one the review showed, the node has it, and the block's fee is the fee
  the review showed.
- `scripts/devnet-watcher-proof.mjs`: the payment watcher alone, on a database kept in a file:
  a payment seconds after a wallet is linked, a later one, a restart of the server (nothing is
  told twice), and a payment after the restart.

- Contracts (Plutus V3 scripts) have proofs of their own: `npm run contracts:devnet:all` and
  `e2e/contracts-devnet-journey.mjs` (a Sell, an Auction, and a fourth person with little ada whose
  bid is made of what a Sell paid him; it runs on wallets that have been used, any number of
  times on one devnet). See `src/capabilities/contracts/README.md`, "On a devnet".

Each starts a cardafin server of its own (in-memory database) unless given `--base`.

### As it is hosted

The journeys' own server has the test inbox on (`CARDAFIN_DEV_TOOLS=1`). To run one against the
server as it is hosted — a database in a file, no dev tools, the emails kept in a file:

```sh
DATA=$(mktemp -d)
CARDAFIN_NETWORK=Preview CARDAFIN_DEVNET_MAGIC=42 BLOCKFROST_URL=http://127.0.0.1:18080/api/v1 BLOCKFROST_PROJECT_ID= \
  CARDAFIN_CONFIRMATIONS=2 CARDAFIN_SECRET_KEY=$(openssl rand -base64 32) CARDAFIN_DEV_MAIL=inbox \
  CARDAFIN_HTTP_PORT=8851 CARDAFIN_HOST=127.0.0.1 CARDAFIN_PUBLIC_URL=http://localhost:8851 \
  CARDAFIN_DATA_DIR=$DATA DATABASE_URL=sqlite:$DATA/cardafin.sqlite npm run serve
node e2e/devnet-payments-journey.mjs --base http://localhost:8851 --mail $DATA/mail.jsonl --hosted
```

`--hosted` signs two people up and makes the payments of steps 1 to 4, then walks every page of
the site (each must load with nothing refused by the Content-Security-Policy the server sends),
signs out and in again with the wallet alone, and asks for a sign-in message that names another
site (refused: `WRONG_DOMAIN`).

## What is different on a devnet

Yaci Store answers under Blockfrost's paths but is not Blockfrost. What cardafin knows about that
is in `src/adapters/blockfrost/yaci.ts` (and `extension/lib/providers/local.js` for the wallet):

- It keeps no transaction's bytes (DevKit 0.12.0's Store ignores the setting), so the explorer
  shows no size for a transaction, and reads its stake certificates from the chain's lists.
- It cannot list the addresses of a stake key that are empty now, count a pool's blocks, or list
  every token. The explorer's token list and a search by policy id come back empty.
- A refusal arrives as `cardano-submit-api`'s answer, as text, inside Yaci's own error: cardafin
  digs the ledger's words out ("the network refused the transaction: …FeeTooSmallUTxO…").

- The node can turn a slot into a time only 300 slots (five minutes) past its newest block. A
  transaction with a script that names a later last moment is refused
  ("TimeTranslationPastHorizon"); the contracts builder keeps to four minutes here.
- Asked for a transaction's outputs, it shows them spent or not; what is unspent is what lies at an
  address.

- It lists for a stake key only the addresses that hold a coin now. The Web Wallet's history
  therefore asks it about the account's addresses one by one (both chains, 20 past the last one
  known; `listsFundedOnly` in `extension/lib/providers/local.js`), or a payment at a change
  address that was emptied since would be missing from Activity.
- For the same reason an account that has made a few dozen payments has its newest change past
  more than 20 emptied addresses in a row, where a wallet's walk along the chain of addresses
  stops. The Web Wallet looks for every address the indexer names for the stake key by its key
  (`addressesOf` in `extension/lib/service.js`); before, Home showed less than the account held.
- It does not say how an account's vote is cast on `/accounts/{stake}`: the wallet reads
  `/governance/delegation-votes`.

Things the real ledger taught us:

- The ledger weighs a transaction one byte lighter than it is sent (it leaves the one-byte
  `is_valid` flag out), and cardafin pays exactly that least fee (`minFeeForBytes` in
  `src/core/fees.ts`). Seen on node 11.0.1: a payment of 316 bytes with a fee of 169,241 lovelace
  (155,381 + 44 × 315) is taken, and the same with 45 lovelace less is refused in the node's words
  "FeeTooSmallUTxO … supplied: Coin 169196, expected: Coin 169241". Both proofs assert it for
  every transaction they send (`feeIsTheLeast`). Its least ada for an output is exactly the
  ledger's too.
- The payment watcher tells a payment that lands seconds after a wallet is linked, and tells
  nothing twice after the server is restarted: `scripts/devnet-watcher-proof.mjs`.
- Rewards reach a stake address at the fourth epoch boundary after the delegation (40 minutes
  here at the latest), and only from a pool that makes blocks: DevKit's own pool, not the second
  one `npm run devnet -- pool` registers. `scripts/devnet-api-proof.mjs --keep-staked` now, and
  again with `--wait-rewards <seconds>` later, proves the withdrawal.
- Yaci Store shows a coin as spent a moment before it shows the change of the transaction that
  spent it. A second payment asked for in that moment found the account empty and was told "Not
  enough … your accounts can send ₳0.00". The server now remembers the transactions it has handed
  over and the addresses they pay (`awaited` in `src/services/pending-spends.ts`), and says
  "Your last payment is still on its way. Try again in a few seconds." until the change is listed.
- Another account of a wallet used to lend only coins of ada and nothing else. A first account
  whose ada all lay in coins that hold tokens too could not pay for a burn in the account next to
  it: the site answered "not enough ada to send your remaining tokens back to you". Now such a
  coin is lent when coins of ada alone are not enough: it goes in whole and its tokens go straight
  back to the account it came out of (`src/services/lending.ts`). In a contract step the same coin
  stands as collateral, with a collateral return that names its tokens: node 11.0.1 takes that
  (`scripts/devnet-api-proof.mjs`, step 10: a mint, a payment, a burn and a "buy").
- A profile made anew with a wallet whose next account was used on the chain before had no
  account for one-time addresses: what it was paid by username landed in the account the wallet
  is on. Now the Web Wallet looks past a used next account to the first unused one (at most 20
  on), shares the used ones as the person's own, and signs for all of them; cardafin lists them
  and pays into the unused one (`scripts/devnet-api-proof.mjs`, step 11, for the site;
  `e2e/devnet-journey.mjs`, step 8, with the wallet). Yaci Store lists for a stake key only the
  addresses that hold a coin now, so here an account used and then emptied looks unused to the
  wallet unless something happened at one of its first 20 one-time addresses.
  The product journey still wants a new devnet: its other steps name the account each person
  is paid into (/1).
- `cardano-cli` 11 answers a stake address's pool as `{ stakePoolBech32, stakePoolHex }`, not as
  the pool id itself.
- The Web Wallet on Local did not know how an account's vote is cast (it said "Not set" whatever
  was set), so collecting rewards put the vote back to abstain. It reads the chain's vote
  delegations now, and a withdrawal leaves a vote that is set alone
  (`extension/e2e/devnet.e2e.mjs`: no confidence before, no confidence after).
- A representative can be registered on the devnet with its own `cardano-cli` (a key, the
  500 ada deposit from the faucet, one transaction); the wallet's "A representative" is proved
  against one (`registerDRep` in `extension/e2e/devnet.e2e.mjs`).
- The Web Wallet stops answering a site that asks it more than ten times in a minute, for a
  minute. Four people in one browser do that: the journeys pace themselves (`pacer` in
  `e2e/people.mjs`), and the site now says "… is not answering this site for a minute, because it
  was asked too many times" where it used to say "You did not let the wallet connect".
- A payment out of several accounts takes from each "as if it paid alone", so an account that
  holds about one ada gives nothing. A wallet paid a token in eight accounts held ₳58 and could
  not send ₳55; the answer read "needs about ₳55.00 and these accounts have ₳58.47". It now says
  how much of it can be sent, and why the rest cannot (`shortOfAdaWords` in
  `src/capabilities/accounts/payments.ts`).
- With a block a second, a contract step can be in a block before its page has drawn "Waiting
  for the network": the contracts journey notes which steps showed the wait and which showed
  what came of them at once.
- On Local the wallet does not tick "Private payments to your @name" by itself: it does that for
  `https://cardafin.com`, and for the Dev server on the Dev network. A journey that wants one-time
  addresses on the devnet ticks it (`connectChoices(win, { privatePayments: true })`).

## In Docker

`npm run devnet -- up --docker` (and `status`, `fund`, `down`, `reset` with `--docker`, or with
`CARDAFIN_DEVNET=docker` set) runs the same DevKit as one container, `cardafin-devnet`
(`bloxbean/yaci-cli:0.12.0`, about 1.1 to 1.4 GB of memory, a 3.5 GB image), with its chain in the
volume `cardafin-devnet-chain` and its files under `.tools/devnet/`. Same ports, same network.
Needs Docker Desktop running; on macOS the `docker` command may need
`export PATH=/Applications/Docker.app/Contents/Resources/bin:$PATH`. The proofs and journeys ask
`cardano-cli` inside the container when they are run with `CARDAFIN_DEVNET=docker`. On a Mac with
little memory to spare prefer the native devnet: the container shares Docker's one virtual machine
with every other container on the computer.
