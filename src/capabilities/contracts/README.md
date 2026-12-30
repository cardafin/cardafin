# contracts

Six ready-made smart contracts people can read, try and use: what each one
does, its endings played step by step, its Aiken source and compiled script,
and making and using one. The page is `/contracts` (`web/pages/contracts.mjs`).

| `c=` | Contract | Validator | Actions (`Action` in the `.ak`) |
|---|---|---|---|
| `sell` | Sell for a price | `contracts/validators/sell.ak` | `Buy`, `TakeBack` |
| `parts` | Pay in parts | `parts.ak` | `Pay`, `TakeBack`, `Undo` |
| `overtime` | Paid over time | `over_time.ak` | `Take(parts)` |
| `borrow` | Borrow on a token | `borrow.ak` | `Lend(lender)`, `PayBack`, `Keep`, `TakeBack` |
| `switch` | Dead man's switch | `switch.ak` | `Owner`, `PassOn` |
| `auction` | Highest bid wins | `auction.ak` | `Place(bid)`, `PayOut`, `TakeBack` |

`sell.ak` and `lib/ledger.ak` are the owner's, unchanged. The other five are
written in the same style on the same `ledger` helpers. No standard library:
`ledger.ak` writes out the Plutus V3 types the contracts look at.

## What is real and what is not

| Built, tested | Not yet |
|---|---|
| Six validators, compiled by Aiken 1.1.24 to Plutus V3; the blueprint `contracts/plutus.json` is checked in | Seen on a public network (Preprod, Preview): only a local devnet's node has judged them. See "On a devnet" |
| The same rules in TypeScript (`ledger.ts`, `kinds/*.ts`), held to the validators by 462 generated Aiken tests | Reading contracts back from a chain: "Yours" lists what this module's store knows |
| Every ending of every contract played and checked (`rules.test.ts`, `e2e/contracts.e2e.mjs`) | Anything on mainnet |
| Making and using a contract on Dev, as a stand-in kept by this module | Funds actually moving on Dev: the test network checks no scripts |
| The real transaction for every step of every kind (`src/adapters/plutus/`): built from this module's plan, the compiled script run on it, signed by a wallet, submitted. Proven on lucid's Emulator, held there to the stand-in, **and taken by a real cardano-node**: all 27 endings on the local devnet, and what the contracts refuse refused by the node itself (`npm run contracts:devnet:all`) | A contract paid in a token, on a node (the Emulator tests cover it; the devnet run pays in ADA) |
| Through the product on the devnet: a whole Sell and a whole Auction on the Contracts page, signed in the Web Wallet's window (`e2e/contracts-devnet-journey.mjs`) | |

## Where the line is

A contract on Cardano is a Plutus script. Using it takes a transaction that
carries the terms (an inline datum), what is asked (a redeemer), collateral,
a validity interval, and the script. `src/core/tx*.ts` builds none of that
and `src/adapters/testnet/` says of itself "Not scripts or validity
intervals". So:

- **Dev (the in-memory test network).** `open` and `act` put every step to
  the rule in `kinds/*.ts` — the validator's checks, again — check that the
  wallet holds what it puts in, and write down who has what, in this
  module's own store. Nothing is signed and **nothing leaves a wallet**.
  The same token can be put into two stand-in contracts. Every answer
  carries `standIn: true` and a sentence saying so, and the page shows it.
- **A real test network (Preprod, Preview, a devnet).** `open` and `act`
  work out the same step and write it down as a plan: the script and its
  address, the datum and redeemer as CBOR, each output (address, assets,
  inline datum), the validity interval and the signers. A `ContractChain`
  (`src/ports/contracts.ts`) turns the plan into an unsigned transaction;
  they answer `{ sign: { id, txHex, fee } }`. The person's wallet signs
  (`signTx(tx, true)`), `POST /v1/contracts/submit` puts the signatures to
  that transaction and sends it, and only then is the contract written down
  here, as the transaction leaves it. See "On a real network".
  Without a `ContractChain` they answer `NOT_IMPLEMENTED` with
  `details.plan`, and the page does not offer "use it".
- **Mainnet.** Nothing can be made. The catalogue, the preview and the code
  are shown.

A module tells Dev from a real network by `ctx.chain.delegator`, which only
the in-memory network has. The builder is `ctx.contracts`: `hosted.ts` gives
one to a server on a test network that may send (never Mainnet), and nothing
of lucid is loaded until somebody makes a contract (`adapters/plutus/lazy.ts`).

## On a real network

No key is on the server. The steps:

1. `open` / `act`: the step is planned as on Dev, but the moment is the
   **start of the network's slot** (`ContractChain.slotStart`): a contract
   reads a transaction's time as the start of its slot, so the rules here
   are asked with that same clock. `cannot` still says in words why somebody
   cannot do a thing. The rule in TypeScript is **not** asked: the script is.
2. `PlutusContractChain.build` (`src/adapters/plutus/chain.ts`) reads the
   contract's own output from the network, adds the script, the redeemer,
   the person's coins, change and collateral, the signers and the validity
   interval, and lets lucid-evolution complete it: the compiled script is
   **run on the finished transaction** (lucid's evaluator, the Aiken UPLC
   machine), which measures what it costs and sets the fee. A script that
   says no is `409 CONFLICT`, `details.reason: "script"`: nobody signs.
   Other refusals: `not-on-chain` (the contract is not in a block yet, or
   somebody used it), `INSUFFICIENT_FUNDS`, `BELOW_MIN_ADA`.
3. The answer is `{ sign: { id, txHex, fee } }`. The transaction and what
   the contract will be after it wait in the server's memory (15 minutes,
   lost on a restart: then it is simply made again).
4. The wallet signs. `submit` takes only the **signatures** out of what
   comes back (a witness set, or a whole signed transaction), checks each is
   over this transaction and that every key the transaction names has signed,
   puts them to the transaction as built — script, redeemer and script data
   hash untouched, and checked to be — and sends it.
5. The contract is saved: its place is the transaction's output, its value
   what that output holds.

**Sent is not in a block.** `submit` hands the transaction to the network
and answers at once. The contract is saved as the transaction will leave it,
marked as on its way (`Held.pending`; in the answers `waiting: { txHash,
since, note }`). While it is, nothing is offered on it and `act` is refused
(`not-on-chain`). Whoever reads the contract next (`one`, `mine`, `seen`,
`act`) has the network asked (`ContractChain.landed`):

- in a block: the mark is taken off, and that is all;
- not yet, and it still can be: it waits. The page shows "Waiting for the
  network", asks again every two seconds, and moves on by itself;
- not there, and its last moment passed `LOST_AFTER` (90 s) ago: it can never
  arrive. The step is undone here: the contract is as it was before it, with
  a line under "What happened" ("… it never reached the network. Nothing
  moved, and it can be done again."), and the step can be made again. A
  contract whose *making* was lost is over, and nothing ever left the wallet;
- the network cannot be asked: nothing is undone on a guess. It waits.

Every transaction has a last moment for this reason, the one that makes a
contract too (ten minutes, or less where the network cannot tell the time
that far ahead: `BuiltContractTx.validTo`). What is not mended: an indexer
that shows a transaction more than 90 s after the block it is in would have
a step undone that did happen; the contract then says `not-on-chain` to
everything, as it did before this was built. Reading contracts back from
the chain is what would mend that too.

**The ADA beside a contract.** The validators hold a contract that goes on
to exactly the ADA it had (`same_ada`), while its terms may grow (a lender,
a bid) and a second token may join the first, and the network asks for more
ADA the longer an output is. So the builder gives a contract's output, when
it is made, the network's least and room for 256 bytes more (about ₳1.1;
measured: the fullest contract grows by 198), and never touches it after.
Payments that would be under the network's least are raised to it, which
the validators allow (`>=`). `BESIDE` (₳2) is what the stand-in shows; on a
network the contract holds what the transaction says, and that is saved.

### The proof, offline

`src/adapters/plutus/*.test.ts` run on lucid's Emulator with keys made for
the run (`npm run test:contracts`; they are part of `npm test`, about 4 s):

- every step of all 27 endings, in real transactions, goes as the stand-in
  says (accepted, refused by the script, or refused because what it spends
  is gone), and afterwards everybody holds what the stand-in shows: every
  token exactly, ADA to within fees and what lies beside tokens;
- around every accepted step the transaction is bent as `vectors.ts` bends
  it (411 bent transactions) and the script says what the rule says;
- every action tried by everybody, an hour in and 400 days in;
- every kind paid in a token instead of ADA, with 32-byte names, both
  orders of policy, and two names under one policy;
- two buyers at once; a transaction that lies about the time; signatures
  missing, from somebody else, or over another transaction;
- the routes end to end (`service.emulator.test.ts`).

What that is worth, exactly. The scripts are the compiled ones from
`plutus.json`, run by lucid's evaluator on the transaction's real script
context when it is **built**. The Emulator itself keeps a ledger (inputs
exist, signatures, validity interval) and does **not** run scripts when a
transaction is submitted: a test pins that down, so it cannot be forgotten.
The tests themselves check fee, size, script budget and least ADA against
the public networks' parameters. A node has not seen any of it.

### On a devnet

```sh
npm run devnet -- up            # Yaci DevKit, Docker (scripts/devnet.mjs)
npm run contracts:devnet        # one Sell contract: a token is made, put in, bought (a minute)
npm run contracts:devnet:all    # every kind, all 27 endings, and what the node must refuse (about ten minutes)
node e2e/contracts-devnet-journey.mjs [--shots <folder>]   # a Sell and an Auction through the site and the Web Wallet
```

Each makes recovery phrases for the run (the journey uses the public test
wallets), funds them from the devnet's faucet, and goes the server's way:
plan, build without a key, sign, put the signatures to it, submit. They read
the devnet's slots from `/genesis` and refuse a public network.

`contracts:devnet:all` (`scripts/contracts-devnet-all.mjs`) goes through
every ending in `kinds/*.ts` on the devnet's own clock, the example's days
brought down to seconds (a devnet cannot be told the time; the shortest span
a contract takes is a minute). For a step the contract takes: built, the
node's own evaluator (Ogmios) asked what it costs, signed, submitted, found
in a block. For a step the contract refuses, and for three bent
transactions around the first step each kind takes: the builder must refuse
it, and then the same transaction is finished **without running the script**
(`planned()` in `chain.ts`; nothing that serves people does that), signed and
submitted, so that it is the node that says no. Such a transaction is in no
block and costs nothing. After every step everybody must hold what the
stand-in's picture shows.

What a real node said, 24 December 2026 (Yaci DevKit 0.12.0, Conway era,
protocol version 11 in its parameters; the answers are kept in `src/adapters/plutus/fixtures/devnet.json`
and held by `devnet.test.ts`):

- **27 of 27 endings went as written; 72 transactions in blocks.** Every
  script's cost as lucid measured it was, to the unit, what the node's
  evaluator measured. Fees ₳0.17 (making one) to ₳0.40 (a second bid); the
  dearest script run 400,563 mem / 170,751,370 steps (limits: 14,000,000 /
  10,000,000,000).
- **25 transactions refused by the node** that the contracts are to refuse:
  `ValidationTagMismatch (IsValid True) (FailedUnexpectedly (PlutusFailure …`
  for a payment left out, halved or not marked, no signature, another
  action, too early, too late, the wrong person; `OutsideValidityIntervalUTxO`
  for a transaction that lies about the time; `BadInputsUTxO` for a second
  bid on a contract already bid on. After each, the contract and the
  sender's coins (the collateral too) were as before.
- Three things the node taught, all in `src/adapters/plutus/`:
  1. *It can tell the time only 3k/f slots ahead* (five minutes on the
     devnet; a day and a half on a public network). A transaction good for
     ten minutes was refused: `TimeTranslationPastHorizon`. The last moment
     is now brought in to four fifths of that (`horizonOf`, `horizonMs`).
  2. *Asked for an output by its transaction, Yaci Store shows it spent or
     not*, and answers 404 without Blockfrost's `error` field for one it
     does not know, which lucid's provider trips over. A contract is now
     looked for among what lies at its address.
  3. *Lucid's own `submit` wants a wallet on its instance*; an instance made
     anew since the transaction was built has none (`MISSING_WALLET`). The
     signatures are put to the transaction with CML and it is handed to the
     provider.
- Not reached: nothing longer than five minutes (the longest ending is a
  loan of 257 s); the public networks' cost models and limits; a contract
  paid in a token.

To use contracts from the site on the devnet, start the server as
docs/DEVNET.md says (`CARDAFIN_DEVNET_MAGIC`, `BLOCKFROST_URL`): the
contracts routes then build real transactions.

## Files

```
contracts/                   the Aiken project (tree root)
  aiken.toml                 compiler = "v1.1.24", plutus = "v3"
  lib/ledger.ak              the ledger's types, and the questions every contract asks
  validators/<name>.ak       one validator each
  validators/<name>_test.ak  generated: see "The tests" below
  plutus.json                the blueprint: compiled code and hashes
src/capabilities/contracts/
  data.ts        Plutus Data: build, compare, write as CBOR, write as an Aiken expression
  ledger.ts      ledger.ak again in TypeScript, function for function
  kind.ts        what a kind has to say about itself; what the builders share
  kinds/*.ts     one per contract: words, the rule, how each transaction is put together, the endings
  preview.ts     plays an ending with made-up people; settles who has what after a move
  vectors.ts     writes the Aiken tests out of the endings
  scripts.ts     reads contracts/plutus.json and the sources; hash and address
  service.ts     catalogue, simulate, and using one (the stand-in; the plan, the transaction to sign, submit)
  store.ts       contracts that were made, parties, "seen": memory or SQL
src/ports/contracts.ts       ContractChain: the plan in, an unsigned transaction out; signatures in, sent
src/adapters/plutus/
  chain.ts       PlutusContractChain: the plan as a Plutus V3 transaction, with lucid-evolution; any lucid provider
  lazy.ts        the one a server is started with: a Blockfrost-style API, made on first use; a devnet's slots and horizon
  fixtures/devnet.json   what the devnet's node and API answered, for devnet.test.ts
  testing.ts     for the tests: lucid's Emulator with made-up people who sign as a wallet does
  sell-life.ts   one whole Sell contract on any provider: the devnet proof, and its test
```

## The tests

The TypeScript rule and the validator must say the same to every
transaction. `vectors.ts` takes every step of every ending (27 endings) and,
around each step the contract accepts, bends the transaction the ways
somebody might try: no signature, a year late, a year early, no time limits,
each output left out, halved, or not marked for this contract, and another
action. Whatever the TypeScript rule says to each — yes, no, or it stops —
is written as an Aiken test that hands the same transaction to the real
validator. 462 cases.

```sh
npm run contracts:vectors   # rewrite contracts/validators/*_test.ak
npm run contracts:check     # …and run aiken check
npm run contracts:build     # …and compile plutus.json
```

`npm test` checks that the files on disk are the ones the endings make, and,
when `.tools/aiken-1.1.24/aiken` is there, runs `aiken check` and confirms
`aiken build` leaves `plutus.json` as it is. Without the binary those two
tests are skipped; get it from
`github.com/aiken-lang/aiken/releases/tag/v1.1.24`.

## Routes

| Route | Access | |
|---|---|---|
| `GET /v1/contracts/kinds` | public | the six, for the cards; and whether one can be made here |
| `GET /v1/contracts/kind?c=` | public | one kind: words, parties, who-can-do-what, form fields, every ending played, the script (hash, address on this network, compiled code) and both source files |
| `POST /v1/contracts/simulate` | public | `{ kind, steps: [{ by, at, act, input?, stale? }] }`: the made-up people, in an order of your own; each step put to the rule. The first step is the opening |
| `GET /v1/contracts/one?id=&wallets=` | public | one made contract; with a session and your wallets, what you can do |
| `GET /v1/contracts/holds?wallet=` | session | what one of your wallets holds, for the form |
| `GET /v1/contracts/mine?wallets=` | session | contracts you are a party to |
| `GET /v1/contracts/seen?wallets=` | session | what you opened last |
| `POST /v1/contracts/seen` | session | `{ kind }` or `{ id }` |
| `POST /v1/contracts/open` | session | `{ kind, wallet, terms }` → `{ contract }` on Dev; `{ sign: { id, txHex, fee } }` on a real network |
| `POST /v1/contracts/act` | session | `{ id, wallet, action, input? }` → the same two answers |
| `POST /v1/contracts/submit` | session | `{ id, witnessSetHex }`: what the wallet gave back for `sign.txHex` → `{ txHash, contract }`, the contract with `waiting` set until the transaction is in a block. Real networks only |

`wallet` is the stake address of one of your accounts; `wallets` is several,
comma-separated. A person is a party when a key of theirs signs in the
contract, or an address of theirs (by its stake part) is paid by it.
Amounts are whole numbers of the smallest unit, as strings; times are
milliseconds.

A made contract also says, for whoever asks (the same on Dev and on a real
network, as both go through `#view` in `service.ts`):

- `standing`, while it is open: one plain line of where it stands for the
  one who looks, as parts (`"Waiting for a buyer, until "`, `{ at }`, …) so
  the page writes moments in the reader's own time. Each kind's `standing`.
- `outcome`, once it is over: what happened, in one line ("You bought 1 BBK
  for ₳5." / "@ben bought it for ₳5. You were paid ₳5." / "Nobody bought it.
  You took it back."). Each kind's `outcome`, one line for every way it can
  end; `outcome.test.ts` walks every ending of every kind.
- `history[].said`: who made the step and what moved ("@ben paid ₳5 to you
  and took out 1 BBK."). Kept with the step when it is made (`who`, `moved`
  on a `HistoryLine`): a username when the person had one then, else a
  short address. Steps written before this was kept have `said: null`.
- `actions[].wallets`: the page shows only the actions with a wallet in
  that list; `cannot` is still there for anybody who wants the reason.

An account short of ADA (the one payments to a username land in) is helped
by the other accounts of the same wallet, when that wallet signs for all of
its accounts at once (`AccountFunds.lendersOf`): `open` and `act` count
their ADA, and on a real network the transaction is built from both, with
the change going back to the main account. Their coins of ADA alone are
offered first; when those are not enough, coins that hold tokens too
(`ContractFunds.lent`): such a coin goes in whole, and its tokens go
straight back to the account it came out of, in an output after the plan's.
Collateral need not be a coin of ADA alone either: lucid names a collateral
return that takes back what the collateral coin holds over the collateral
(seen taken by a node: `scripts/devnet-api-proof.mjs`, step 10d).

## What is assumed, and not checked on a network

- Fees on the stage are estimates from the transaction's size and one run of
  the script (`feeAbout`), shown with "≈". Built transactions carry the real
  fee (`sign.fee`); on the Emulator the dearest was ₳0.42 (a bid in tokens).
- Every output carries about ₳2 beside a token (`BESIDE`). The validators
  do not ask for it; the network's minimum does. On a real network the
  builder works the minimum out (see "The ADA beside a contract").
- A transaction is good for ten minutes (`GOOD_FOR`), or for as far ahead as
  the network can tell the time where that is less (a devnet: four minutes).
- The server's clock is taken for the network's. A clock that runs ahead
  makes transactions the network will not take yet.
- Each transaction carries the whole script (1.0 to 3.6 kB). A reference
  script on the network would make them smaller and cheaper; not built.
- A dead man's switch passes on to one address. `every` is in its terms for
  whoever reads them; the validator does not use it.
- "Paid over time" cannot be taken back by the giver, by design.

## Adding a contract

1. `contracts/validators/<name>.ak`, on `ledger`'s helpers.
2. `kinds/<name>.ts`: a `Kind` — the words, `check` (the validator, again,
   in the same order, throwing `Crash` where it has `expect`), `open`, the
   actions, the endings, and what it says to whoever looks (`standing`,
   `outcome`: add its lines to `outcome.test.ts`). Append it to `KINDS`.
3. `npm run contracts:build`. A test that fails means the two rules
   disagree: read the case, fix whichever is wrong.

## Rules

- Never import another capability.
- Unknown request fields are rejected, not ignored.
- Every example is obviously made up: "Sea atlas", keys of one repeated byte.
