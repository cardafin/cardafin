# assets

Your own tokens and NFTs: minted — and burned — from your own wallet, under a policy only your
key can use. cardafin builds the transaction; the person's wallet shows what it mints and signs
it. No key of cardafin's is involved.

## Status

Built: coins (name, ticker, decimals, amount, description, link, logo), NFTs (one of a kind, a
picture — drawn from the name when none is given) and **collections** (up to 20 NFTs in one
transaction, one policy, one CIP-25 entry each); three rules — *more can be made later* (open),
*fixed for good after …* (dated), *no more can ever be made* (dated, 30 minutes out); making
more, destroying, the list of what you made; **registry-style details** of a coin kept in
cardafin's database, edited without a transaction, and laid over holdings and the explorer
(`kept-info.ts`); a public **token info** route that says what a policy allows; **CIP-68**
names recognised when reading. The page is `/tokens` (`web/pages/tokens.mjs`); a token's public
page is `/tokens?token=<unit>`. Runs against the test network in development, which checks every
mint as the ledger would.

Not here: policies of more than one key (multisig) are read and described but not made; CIP-68
*minting* (it needs a validator to update the reference datum — see "The boundary"); submitting
a coin to the Cardano Token Registry (CIP-26) itself — the details kept here have its fields and
limits, so they can be submitted as they are; the operator API's policy store.

### "Lock for good"

A native-script policy cannot be locked after the fact: the policy id *is* the hash of the
script, so a different rule is a different token. A token locks only if it was made with an end
date (`all [sig, before slot]`); then it locks itself, and anyone can check it. So the page
offers the choice when the token is made, shows "locks itself on …" for a dated policy, and says
plainly that an open one can never be locked. Locking an open supply early would take a Plutus
minting policy (for instance one that needs a one-shot UTxO): not built.

## How a mint is made

1. **The policy** — a native script locked to a payment key of the account that pays: the key
   at `m/1852'/1815'/a'/0/0` when the account key is known, else the key of an address it
   uses. `sig` alone is **open** (mint more and burn while you keep the wallet);
   `all [sig, before slot]` is **fixed** (nothing can be minted or burned after that slot,
   ever). The policy id is blake2b-224 of `0x00 ‖ script CBOR` (`core/tx.ts` `policyIdOf`).
2. **The metadata** — CIP-25 (label 721, version 1.0), built by `core/token-meta.ts`
   `cip25Payload`: `{ policy: { name: { name, description, image, mediaType, ticker, decimals,
   url, collection } } }`, one entry per thing made, strings over 64 bytes split into lists.
   Ticker, decimals and url are not CIP-25 fields: wallets take a coin's from the Token Registry
   (CIP-26). They are written anyway (indexers read them) and kept in `token_details`. An NFT's
   picture is a link, or a data URI of at most 6,000 characters written into the transaction; a
   coin's logo may be up to 48,000 characters and then stays in `token_details` only. Making
   more of a coin writes its *current* details again, so the chain's own word keeps up with
   edits (CIP-25: the latest mint's metadata stands).
3. **The transaction** (`core/tx-build.ts`) — the mint (a burn is negative), the script in the
   witness set, the metadata's hash in the body and its bytes at the end, the policy key as a
   required signer, a time limit (two hours, or the lock if sooner — a `before` clause only
   passes when the transaction's `ttl` is set and no later than the lock), exact fee and
   min-ADA. The new tokens go to the account's next receive address.
4. **Signing and submitting** — the wallet signs (CIP-30 `signTx`); cardafin adds the script
   and metadata back around the witnesses and submits through `TxSubmitter`. Unsigned mints
   expire after 15 minutes; at most 5 wait at once.
5. **Keeping the script** — `token_policies`: the script is the only way to ever mint or burn
   under that policy again.

It pays through the `AccountFunds` port (`ports/funds.ts`), implemented by `accounts`: this
module never learns how wallets are kept.

## Routes

| Route | Access | |
|---|---|---|
| `GET /v1/assets/mine` | session | `{ tokens, shelf }`: what you made — supply (made less destroyed), rule (`open` / `dated`), `open`, `locked`, details — and your own sorting |
| `POST /v1/assets/mint` | session | `{ payFrom, kind: token \| nft \| collection, name, quantity, ticker?, decimals?, description?, image?, url?, items?: [{ name, description?, image? }], policy: { id } \| { open: true } \| { lockAfter: ms \| null }, changeAddress? }` → the transaction to sign, and a summary (`items`, fee, min-ADA, policy id, fingerprints) |
| `POST /v1/assets/burn` | session | `{ unit, quantity, payFrom, changeAddress? }` → the transaction to sign |
| `POST /v1/assets/submit` | session | `{ id, witnessSetHex }` → `{ txHash, unit, units }` |
| `POST /v1/assets/cancel` | session | `{ id }` |
| `POST /v1/assets/details` | session | `{ unit, ticker?, description?, image?, url? }` (null clears): a coin's kept details. No transaction. An NFT's are on chain: refused, `reason: fixed` |
| `POST /v1/assets/shelf` | session | `{ unit, aside }`: put a token aside, or keep it with your coins (not yet used by the page: see below) |
| `GET /v1/assets/info?unit=` | public | one token: the chain's word, its maker's details, `madeBy`, `policy` (`rule`, `keys`, `keysNeeded`, `lockedAfter`, `open`, `locked`, `script` — only for policies made here), `chain` (supply, holders, mints, recent transactions), `cip68` |
| `GET /v1/assets/fingerprint?unit=` | public | `{ unit, fingerprint }` (CIP-14) |

`{ lockAfter: null }` keeps its old meaning (open for a coin, an hour for an NFT); `{ open: true }`
is open for anything.

## Details, and who shows them

`token_details` holds, per token made here: ticker, decimals, description, picture, link,
collection. `kept-info.ts` `withKeptDetails(chain, db)` wraps the chain ports once, in
`http/services.ts`: `AssetInfoReader.describe` (holdings, the rail) and the explorer's
`assetDetail` / `assetList` answer with those details laid over the chain's. For an NFT the
chain's own picture and words stand. On a real network this is what makes a coin made here show
its ticker and decimals at all, since nothing on chain carries them.

`token_shelf` is a person's own sorting ("came unasked" / "keep it with my coins"), ready on the
server. The pages keep that choice in the browser today (`web/token-window.mjs`, shared with
Wallets and the Token window), and take "came unasked" from `/v1/accounts/look`.

## CIP-68

Read, not made. `core/token-meta.ts` `cip68NameOf` recognises the four labels at the front of an
asset name (100 reference, 222 NFT, 333 coin, 444 rich coin) and names the reference token;
`info` asks the chain's `AssetInfoReader` for that reference token and, if it is known, shows
its name, picture and description as the token's own. The chain ports carry no datums, so this
is as far as reading goes until a reader hands them over.

## Tests

`test-wallet/test/mint.test.mjs` — a token, more of it, a burn, an NFT and a locked policy,
signed by the test wallet's real keys and checked by the test network.
`test-wallet/test/tokens-flow.test.mjs` — details kept, edited and laid over the explorer; a
collection in one transaction; a dated policy locking; token info for anyone; CIP-68 reading;
the shelf. `src/core/token-meta.test.ts` (CIP-25 payloads and reading, CIP-68 names, registry
limits, policy terms), `src/core/tx.test.ts`, `store.contract.ts`,
`web/pages/tokens-parts.test.mjs`, and in a browser `node e2e/tokens-page.mjs` against a running
dev console (the whole page, signed by the built-in test wallet).

## Cost

Fees are not the dominant cost — **min-ADA** is: every output holding tokens carries about
1.2 ₳ that stays with the tokens (in your account). An NFT's picture in the metadata costs
fee bytes: an `ipfs://` link is cheapest. Metadata over 11,000 bytes is refused (`too-big`): a
transaction is 16 KB at most.

## The boundary, still

Minting a CIP-68 reference/user token pair works under a native script; *updating* the
reference datum afterwards needs a Plutus validator. Not built here.

See `../README.md` for the rules every module keeps.
