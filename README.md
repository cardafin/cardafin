# cardafin

**The financial operating system, built on Cardano.** Every wallet, payment, token and
contract under one name. Your keys stay in your own wallet.

[cardafin.com](https://cardafin.com) · [Download](https://github.com/cardafin/cardafin/releases/latest) · [Run it](#run-it-on-your-computer) · [The Web Wallet](#the-wallet-extension) · [Host it](#hosting-it)

![cardafin's home page, with the Cardafin Web Wallet asking before it signs a payment](docs/cardafin.png)

Self-host it today. **Cardafin Cloud**, the same application run for you at cardafin.com, is
coming soon.

There are two products here:

- **cardafin, the application** (`web/`, served by `src/`). Sign in with an email and a wallet,
  then: see every wallet and account you have as one, send and receive ADA and tokens by
  username or address, look at History and receipts, keep an Address book, make tokens, use
  six ready-made contracts (sell for a price, pay in parts, paid over time, borrow on a token,
  a dead man's switch, an auction), and let other websites "Sign in with Cardafin" or show a
  pay button. There is an explorer for blocks, transactions, addresses, tokens and pools. It
  works with the Cardafin Web Wallet, Lace, Eternl and other Cardano wallets.
- **The Cardafin Web Wallet** (`extension/`). A Chrome extension that holds your keys and
  signs. A site asks; the wallet shows in plain words what will happen; you say yes or no.

Your keys stay in your wallet. The server never sees a recovery phrase or a private key: it
builds a transaction, your wallet signs it, the server submits it. A payment to a username
lands at a new address each time, for extra privacy.

| | |
|---|---|
| Practice network on your computer | Works |
| Preprod test network | Works |
| Mainnet, read-only | Works |
| Mainnet, sending | Not yet: after an outside security review |

**Test money for now.** Everything here runs on test networks with made-up money.
**Mainnet is read-only**: on Mainnet the server shows real wallets and refuses every route that
builds or sends a transaction (`403 MAINNET_READ_ONLY`, `src/http/read-only.ts`). Do not put
real funds in the Web Wallet yet: it has had no outside security review.

## Run it on your computer

Node 24. Nothing else: no account anywhere, no database to set up.

```sh
npm ci
npm run console          # http://localhost:8787
```

This is the **Dev** network: an imitation of Cardano kept in memory, with ten test wallets, two
weeks of history, pools and tokens. The emailed sign-in code is always `111111`, and every email
that would have been sent is at `/inbox`. `CARDAFIN_HTTP_PORT=8790` picks another port;
`CARDAFIN_DEV_DB=:memory:` forgets everything when it stops.

## The wallet extension

1. Open `chrome://extensions` and turn on **Developer mode**.
2. **Load unpacked**, and choose the `extension/` folder. (No clone? Take
   `cardafin-web-wallet-…-chrome.zip` from the
   [latest release](https://github.com/cardafin/cardafin/releases/latest), unzip it, and choose
   that folder.)
3. Open the wallet: **Create** makes a new wallet (24 words, shown once), or
   **+ Add a wallet → Test wallets** adds the ten that already have made-up money on Dev.

Then open http://localhost:8787, press **Sign in or sign up**, and follow it: email, wallet,
username. On Wallets, **Add test money** gives a new wallet something to send.
`extension/README.md` has the rest (password, networks, what each window says).

## Run the tests

```sh
npm run typecheck
npm test                 # about 2,000 tests, offline, a minute or two
npm run e2e              # the browser journeys, one at a time (about 7 minutes)
npm run e2e -- journey   # only the ones whose path has this word
```

The journeys need Playwright once: `npm i --no-save playwright && npx playwright install chromium`.
Each starts its own in-memory server and a headless Chromium, and stops both.

| Journey | What a person does in it |
|---|---|
| `e2e/journey.e2e.mjs` | The whole product as two new people with the real wallet: sign up, test money, send by username and by address, History, Address book, Tokens, Contracts, Websites, Profile, Help, Explorer, sign out and in again. Every number is checked against the chain. |
| `e2e/front-signup.e2e.mjs` | Signing up and signing in: email, wallet, username, password, the refusals |
| `e2e/send-receive.e2e.mjs` | Send and Receive: a labelled address, your own accounts, tokens, every refusal, a phone |
| `e2e/paid-by-username.e2e.mjs` | Being paid by username, then spending, staking and collecting rewards |
| `e2e/tokens-page.e2e.mjs` | Tokens: make, make more, destroy, collections |
| `e2e/contracts.e2e.mjs` | Contracts: every template, open one and act on it |
| `e2e/explorer.e2e.mjs` | The explorer |
| `e2e/pages.e2e.mjs` | Every page at 1440, 1024 and 390 px, signed in and out: no sideways scroll, nothing in the console, sign-in returns you to the page you wanted, the not-found page, clean API errors |
| `e2e/wallets/journeys.e2e.mjs` | The main journeys through wallets that are not ours (stand-ins for Lace and Eternl, and one that only follows the standard) |
| `extension/e2e/wallet.e2e.mjs` | The Web Wallet's own windows |
| `examples/shop/e2e.mjs` | Another website: "Sign in with Cardafin", a pay button, a signed callback |
| `e2e/login.e2e.mjs`, `e2e/web-wallet.e2e.mjs` | The older copy of the wallet (`test-wallet/`) that the dev tools use |
| `e2e/install.e2e.mjs` | Not in `npm run e2e`: it installs that older copy into a browser profile, which current Chromium refuses. The product wallet is `extension/`, loaded with "Load unpacked" |

`JOURNEY_SHOTS=<folder>` keeps a picture of every step of the long journey; `E2E_HEADED=1` shows
the browser. `docs/TESTING.md` says what stands in for what.

## A real node on your computer

Dev imitates the chain. The **Local** devnet is the real thing in small: one `cardano-node`
with the real ledger rules (Yaci DevKit, run as plain processes; `--docker` runs it in Docker instead).

```sh
npm run devnet -- up
env $(npm run -s devnet -- env | xargs) CARDAFIN_HTTP_PORT=8840 DATABASE_URL=sqlite::memory: npm run serve
npm run devnet -- down
```

`docs/DEVNET.md` has funding, the proofs (`npm run devnet:proof`, `npm run devnet:journey`) and
what differs from Dev.

## Hosting it

`npm run serve` is the one real server: the website and the API, on one network, from one
origin, with SQLite or Postgres. It needs a chain reader (a Blockfrost-style API) and, for real
people, SMTP and TLS in front.

```sh
cp .env.example .env     # every setting, with what it does
docker compose up -d --build
```

`docs/HOSTING.md` goes through Preprod step by step, what each chain reader costs, backups, and
the checklist before Mainnet (read-only).

## Where things are

```
web/               the website: plain ES modules, no build step. app.css, kit.mjs, shell.mjs, pages/
extension/         the Cardafin Web Wallet (Chrome, Manifest V3)
src/core/          pure functions: CBOR, addresses, transactions, fees
src/ports/         the interfaces everything else is written against
src/adapters/      memory and the Dev network, SQLite, Postgres, Blockfrost, SMTP, Plutus
src/capabilities/  one folder per server module: accounts, assets, contracts, apps, sessions, profiles…
src/http/          the router, the dev console (npm run console), the hosted server (npm run serve)
contracts/         the contract sources (Aiken)
examples/shop/     a tiny separate website that uses "Sign in with Cardafin" and a pay button
docs/              HOSTING, DEVNET, TESTING, ARCHITECTURE, SECURITY-REVIEW, PUBLISHING
test-wallet/       an older copy of the wallet, used by the dev tools and three journeys
```

`/design` on the dev console shows every part of the design system.

## Licence

Apache 2.0. See `LICENSE`, `NOTICE`, `SECURITY.md` and `CONTRIBUTING.md`.
