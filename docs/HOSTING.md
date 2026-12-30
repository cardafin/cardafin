# Hosting cardafin

How to run cardafin for real people: on Preprod first, on Mainnet later and read-only.

`npm run serve` (`src/http/server.ts`) is the one real server. It serves the whole website and
every capability on one network, from one origin. It holds **no wallet key and no recovery
phrase**: people sign with their own wallets; the server builds a transaction, the wallet signs
it, the server submits it. `npm run console` is the other entry point: everything over an
in-memory test network (the "Dev" network), for development only.

What was checked and how is at the end ("What has been proven").

## What it needs

| | Default | For real |
|---|---|---|
| Node | 24 | the Docker image has it |
| A database | a SQLite file in the data folder | SQLite on a volume, or Postgres |
| A chain reader | none: the site starts, but wallets, sending and the explorer answer 503 | a Blockfrost-style API: see "Where the chain comes from" |
| Email | none on a test network: emails go to the log and a file | SMTP (required on Mainnet) |
| TLS | none | a proxy in front (Caddy, nginx) |

Every setting is in `.env.example`, with its default and what it does. A test
(`src/config.test.ts`) fails if the server reads a setting that file does not list.

## Preprod, step by step

1. **Get a chain reader for Preprod.** The quickest is a free Blockfrost project
   (blockfrost.io → Add project → *Cardano preprod*); copy its project id. The alternatives and
   what each costs are below.
2. **Write `.env`:**

   ```sh
   cp .env.example .env
   ```

   ```ini
   CARDAFIN_NETWORK=Preprod
   CARDAFIN_SECRET_KEY=…                           # openssl rand -base64 32  (see "The secret key")
   BLOCKFROST_PROJECT_ID=preprod…                  # the project id from step 1
   CARDAFIN_PUBLIC_URL=https://preprod.example.com # how people reach the site
   CARDAFIN_TRUST_PROXY=1                          # behind one proxy (step 4)
   SMTP_URL=smtp://user:password@smtp.example.com:587
   MAIL_FROM=cardafin <no-reply@example.com>
   ```

   The server refuses to start without `CARDAFIN_SECRET_KEY`, and without a way to send email.

   No SMTP yet? Leave both mail lines out and add `CARDAFIN_DEV_MAIL=inbox`: nothing is sent, and
   each email (sign-in codes included) is kept in `mail.jsonl` in the data folder, readable by
   the server's own user only. It is never written to the log. `CARDAFIN_DEV_TOOLS=1` also shows
   them at `/inbox` — to anyone who can open the site, so only on a server nobody else uses.
   Both are refused on Mainnet.

   `CARDAFIN_PUBLIC_URL` matters for more than links: it is the only site a wallet's sign-in
   signature is accepted for. Without it the server falls back to the Host of each request,
   which is fine on your own machine and not on a server other people use (it says so at start).
3. **Start it.**

   With Docker:

   ```sh
   docker compose up -d --build
   docker compose logs -f cardafin
   ```

   Without:

   ```sh
   npm ci --omit=dev
   npm run serve
   ```

   The first lines of the log say what was decided: the network, the database, the chain reader's
   host, the mailer, whether sending is on. A setting that is wrong stops it before anything is
   opened, with exit code 2 and one line saying which. A chain reader for the *wrong network*
   (a Mainnet key on a Preprod server, or the reverse) also stops it: that is the one mistake
   that would show real money as test money.
4. **Put TLS in front.** The server speaks plain HTTP on `CARDAFIN_HTTP_PORT` (8787). Session
   cookies are marked `Secure` and named `__Host-cardafin_session`, so sign-in only works over
   https, and every answer carries `Strict-Transport-Security` (two years, this host name only:
   add `includeSubDomains` in the proxy if every subdomain of yours is https). With Caddy:

   ```
   preprod.example.com {
     reverse_proxy 127.0.0.1:8787
   }
   ```

   Set `CARDAFIN_TRUST_PROXY=1` so sign-in limits count the person's address, not the proxy's.
   Leave it at 0 if nothing is in front: a client can otherwise claim any address.
5. **Check it.**

   ```sh
   curl -s https://preprod.example.com/v1/health
   ```

   ```json
   {"ok":true,"network":"Preprod","version":"0.1.0",
    "database":{"ok":true,"kind":"sqlite"},
    "chain":{"ok":true,"configured":true,"host":"cardano-preprod.blockfrost.io","block":5564306,"requests":4},
    "mailer":{"ok":true,"kind":"smtp","sent":0,"failed":0},
    "watcher":{"running":true,"accounts":0,"lastRoundAt":1798043908997,"events":0,"errors":0},
    "sending":true}
   ```

   `ok` is the database: while it answers, the site serves (status 200). A chain reader that is
   down shows as `chain.ok: false` and does not take the site down; a database that is down is a
   503. Then open the site, create a profile, link a wallet set to Preprod, and get test ADA from
   the Cardano testnet faucet.
6. **The network switch.** Run one server per network and tell each about the others:
   `CARDAFIN_SITES=Preprod=https://preprod.example.com,Mainnet=https://example.com`.

To try it on your own machine over plain http, add `CARDAFIN_COOKIE_SECURE=false` and
`CARDAFIN_PUBLIC_URL=http://localhost:8787` (both refused on Mainnet). The session cookie is then
plain `cardafin_session`, and no `Strict-Transport-Security` is sent.

## The secret key

`CARDAFIN_SECRET_KEY` is 32 random bytes in base64:

```sh
openssl rand -base64 32
```

The server holds no wallet key and no recovery phrase, and most of what it stores that is
secret is stored only as a hash (session tokens, API keys, websites' secrets, sign-in codes,
recovery codes): a copy of the database holds none of them. Three things cannot be hashed,
because the server has to use them: the signing secret of each website's callback, the key that
signs "Sign in with Cardafin" tokens, and authenticator-app keys. Those are sealed with
AES-256-GCM under this key before they are written, each bound to the row it belongs to. The
key is never in the database.

- **Keep it** where you keep the database password: your host's secret store, a password
  manager. A database backup without it restores everything *except* those three things:
  websites would have to make new callback secrets, people would have to set their authenticator
  up again (their recovery codes still work), and a new signing key is made on its own.
- **It is not in the backup on purpose.** Do not put it in the data folder.
- A value sealed before sealing existed (an older database) is sealed at the next start; the
  log says how many (`stored secrets sealed with the current secret key`).

**Changing it.** Every sealed value says which key sealed it, so the change needs no downtime
window of its own:

1. Make a new key. Give keys names to tell them apart: `CARDAFIN_SECRET_KEY=2027a:<base64>`.
   (Without a name, the id is worked out from the key.)
2. Put the old one in `CARDAFIN_SECRET_KEYS_OLD` (comma-separated if there are several) and
   restart. The old key still opens what it sealed; at start everything is sealed again with the
   new one, and the log says how many.
3. When a start logs none left to seal (and `/v1/health` is fine), remove
   `CARDAFIN_SECRET_KEYS_OLD`. With several server processes, do step 2 on all of them before
   step 3 on any.

If the server is started with a key that sealed nothing in the database, it says so at start
(`some stored secrets cannot be opened…`), leaves those values as they are, and: callbacks are
not sent (never signed with a guess), a new token-signing key takes over, and sign-in for people
with an authenticator app answers 503 rather than letting a password in on its own. Putting the
right key back (as the key, or in `CARDAFIN_SECRET_KEYS_OLD`) undoes all of it.

## Where the chain comes from

cardafin reads the chain through one adapter (`src/adapters/blockfrost/`) that speaks the
Blockfrost HTTP API. Anything that serves that API works; the URL and the key are settings:

| | `BLOCKFROST_URL` | `BLOCKFROST_PROJECT_ID` | `BLOCKFROST_RPS` |
|---|---|---|---|
| **Blockfrost** (blockfrost.io) | unset (follows the network) | the project id | 8 (the limit is 10/s, burst 500) |
| **Demeter** (demeter.run), Blockfrost port | the port's endpoint, e.g. `https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0` | the port's key (sent as the `project_id` header, which Demeter accepts) | 5 on the free tier, 20 on Flexible |
| **Dolos**, run yourself | `http://127.0.0.1:<port>` (no `/api/v0`) | unset | 20 or more: it is yours |
| **Yaci DevKit**, a local devnet with a real node (`npm run devnet -- up`; see [DEVNET.md](DEVNET.md)) | `http://127.0.0.1:18080/api/v1`, with `CARDAFIN_DEVNET_MAGIC=42` | unset | 50: it is yours |

The adapter keeps inside the limit whatever the site asks of it: a token bucket at
`BLOCKFROST_RPS`, at most six requests in flight, a retry with backoff on 429 and 5xx (a 429
slows every request down, not just the one that got it), and a cache — a wallet's coins for 8
seconds, the pool list for an hour, a transaction's own facts for half an hour.

### What each costs, and what it cannot do

Prices and limits were read on 2026-12-10 (Demeter, see `docs/DATA-SOURCE.md`) and are from
memory for Blockfrost's plans; they move — check before you budget.

| | Hosted Blockfrost | Demeter (Blockfrost port) | Dolos, yourself |
|---|---|---|---|
| Money | free plan: about 50,000 requests a day, one project; paid plans from tens of euros a month for 300,000 and more a day | free tier 5 req/s (apply to the programme within 30 days); then $0.30 per 100,000 requests, no monthly minimum | a small server: under 2 GB RAM; **about 10 GB of disk for Preprod today, growing**; much more for Mainnet |
| Limit | 10 req/s, burst 500; a daily cap by plan | 5, 20, 100 or 300 req/s by tier; 429s have an empty body | none but the machine |
| Uptime | theirs; paid plans have an SLA | 99.9% on paid tiers, none on free | yours |
| Freshness | seconds | cached: addresses and accounts can lag about 20 s | a block behind the tip |
| Who sees what your users look at | Blockfrost | TxPipe | nobody |
| Explorer: transactions, addresses, stake accounts, blocks, pools | all | all (it is Dolos behind it) | all — **but only as far back as it was bootstrapped** (see below) |
| Explorer: token details | name, ticker, decimals, logo from the token registry and the mint | on-chain metadata only (no registry) | on-chain metadata only |
| Explorer: the list of tokens, a token's mint history, a policy's tokens | yes | no (the routes answer 404; the pages show nothing there) | no |
| Explorer: epoch progress | from `/epochs/latest` | from the newest block and the genesis | from the newest block and the genesis |
| Pool list | fast | slow | slow: about 30 s for Preprod's 590 pools — read once at start, in the background, then hourly |
| Submit a transaction | yes | yes | yes: it forwards to the network it follows |

What no Blockfrost-style reader can count, on any of the three: how many transactions or
addresses there have ever been, how many tokens exist, how many accounts are staked, a token's
holders when there are more than a few hundred, a pool's delegators in the pool list. The
explorer port answers `null` for those (never 0, never a guess) and the pages show a dash. The
in-memory Dev network counts all of them, which is why they look complete there.

**History on a Dolos you bootstrap.** A Dolos started from a ledger snapshot knows every coin,
account, pool and token that exists *now*, but its blocks and transactions only from the
snapshot on. On the Preprod instance used to test this, anything before 11 June 2026 answers
404, and an old address's transaction count is too low. Wallet balances, sending and the
payment watcher are unaffected (they read the present); History and the explorer are short for
old wallets. Bootstrapping from genesis (or Mithril, from the start) avoids it at the cost of
time and disk.

**For the long run.** Start on hosted Blockfrost: one setting, complete data, and the free plan
is enough to try Preprod with a handful of people. Its daily cap is the thing to watch, and what
uses it is the payment watcher (next section), not people clicking. When the watcher's budget
passes the plan you are willing to pay for, or when you would rather nobody else saw which
addresses your users look at, run Dolos beside the server and point `BLOCKFROST_URL` at it:
nothing else changes. Keep the Blockfrost project as the fallback for the explorer's token
pages if they matter to you — that is the one place the two differ in what people see.

### What the payment watcher costs the reader

The watcher looks at every address of every account of every wallet on every profile
(`src/capabilities/notifications/README.md`). Per account, per look:

- 1 request for all its base addresses (the whole stake account at once), plus one per further
  100 coins;
- for an account whose key cardafin has: up to 4 more for enterprise addresses in turn, plus
  one for each enterprise address holding coins or handed out as a one-time address in the last
  day; 40 once, the first time;
- 3 to 5 for each payment found.

An account where nothing happens is looked at every `CARDAFIN_WATCH_IDLE_SECONDS` (300); one
that just received, or expects to, every `CARDAFIN_WATCH_INTERVAL_SECONDS` (20). So an idle
account costs at least `86,400 / 300 = 288` requests a day, about 1,400 with an account key:

| Watched accounts | Requests a day, idle (no keys … all with keys) | Fits |
|---|---|---|
| 100 | 29,000 … 144,000 | Blockfrost's free plan only without keys; Demeter free; any Dolos |
| 1,000 | 288,000 … 1.4 million | a paid plan; Demeter about $1–4 a day; any Dolos |
| 10,000 | 2.9 … 14 million | a Dolos of your own |

To spend less: raise `CARDAFIN_WATCH_IDLE_SECONDS` (900 divides the table by three; a payment to
an idle wallet is then noticed within 15 minutes instead of 5). Accounts are looked at one after
another, so the watcher never goes over `BLOCKFROST_RPS` — with more accounts than the rate can
serve in the idle time, looks simply come later. Past a few thousand accounts on a metered
reader, the next step is to follow blocks instead of polling accounts (one request per block
for the addresses it touched, whatever the number of accounts); the watcher's ports leave room
for it and it is not built.

## Email

`SMTP_URL` is one URL: `smtp://user:password@host:587` (STARTTLS) or
`smtps://user:password@host:465` (TLS); `MAIL_FROM` is the address emails come from. At start
the server logs whether the SMTP server takes the login. Sign-in codes and payment
notifications ("You received ₳42.44 from @nadia in web wallet 2 /0", with the receipt link) are
the emails it sends; a payment email goes once per payment per profile, and people turn it off,
set a minimum, or choose wallets on their profile.

## From SQLite to Postgres

SQLite is the default and is enough for one server: a file, `cardafin.sqlite`, in
`CARDAFIN_DATA_DIR`, in WAL mode. Move to Postgres when you want more than one server process,
managed backups, or the database on another machine. The schema is the same on both — one set
of migrations, applied at start, checked on both by the tests (`npm test`, `npm run test:postgres`).

There is no built-in copy tool. The tables hold text and integers only (no booleans, no JSON
columns, no serials), so a table-by-table copy is a plain insert:

1. Start Postgres and let cardafin create the schema in it, once:

   ```sh
   POSTGRES_PASSWORD=… docker compose --profile postgres up -d postgres
   DATABASE_URL=postgres://cardafin:…@127.0.0.1:5432/cardafin npm run serve   # stop it when it says "listening"
   ```
2. Stop the SQLite server (so nothing is written while you copy).
3. For each table in the SQLite file except `schema_migrations` (already filled in step 1), copy
   the rows: `sqlite3 cardafin.sqlite .dump` writes `INSERT` statements that Postgres accepts
   once the `CREATE`, `PRAGMA` and transaction lines are removed, or use `pgloader` with
   `--with "data only"`. Load parents before children (`wallet_groups` before `stake_accounts`).
4. Set `DATABASE_URL=postgres://…` in `.env` and start the server. Its first line says
   `"database":"postgres"` and `"migrationsApplied":0`.
5. Keep the SQLite file until you have seen people sign in and their wallets show.

Sessions survive the move (they are rows). So do wallet sign-in challenges in flight and
every limit's count, if you copy `identity_challenges` and `rate_limits`; leave those two out
and the only cost is that anyone halfway through signing in with a wallet tries again.

**More than one server process** needs Postgres, the same `CARDAFIN_SECRET_KEY` on each, and
the payment watcher in one process only (`CARDAFIN_WATCHER=0` on the others; two watchers cannot
double-notify — the event row's key forbids it — but they would double the chain reader's
bill). Sign-in limits, API limits and wallet sign-in challenges are rows in the database
(`rate_limits`, `identity_challenges`), so they are the same on every process and survive a
restart. Still per process, and so approximate across several: the list of coins a payment in
flight has already spent (`services/pending-spends.ts`), and the contracts module's short memory
of transactions waiting for a signature.

## Backups

What to keep: **the database**, and nothing else. There are no keys on the server to back up.
The chain is the chain; `mail.jsonl` is a log.

- **SQLite:** `sqlite3 /data/cardafin.sqlite ".backup '/backup/cardafin-$(date +%F).sqlite'"`
  makes a consistent copy while the server runs (do not copy the file with `cp` while it is in
  use: the `-wal` file beside it holds the newest writes). With Docker, run that on the host against
  the volume's folder, or stop the container and copy the volume.
- **Postgres:** `pg_dump` daily, or your provider's snapshots.

What a lost database costs: profiles, usernames, which wallets are on which profile, the
address book, payment and notification history, people's own tokens' details. Not money: funds
are in people's wallets and cannot be lost or moved by losing, or stealing, this database. It
does hold emails and account public keys (which show a wallet's whole history to whoever has
them): treat a backup as personal data.

To restore: put the file (or the dump) back and start the server. The payment watcher picks up
from its cursors: payments that arrived while it was down are reported on its first round, and
none is reported twice.

## Running it day to day

- **Health:** `GET /v1/health`, no key needed. The Docker image's own health check calls it.
- **Logs:** one JSON line a record on stderr. Each request is one line (method, path, status,
  milliseconds; never a body, never a query string). The chain reader's key, the database and
  SMTP URLs and their passwords, the Google secret and the API keys are redacted wherever they
  would appear — including in an error message a driver wrote.
- **Stopping:** SIGTERM (what `docker stop` sends). The server stops taking requests, lets the
  ones in flight finish (10 seconds at most), lets the watcher finish the account it is on,
  closes the database, and exits 0.
- **Upgrading:** pull, rebuild, restart. Migrations apply themselves at start, each once, each
  in a transaction. Back up first.
- **The website** is every file in `web/` except the development pages (`/testnet`, `/inbox`,
  `/design`), the drafts and the tests: the deny list is in `src/http/site.ts`, and a test fails
  if a published page needs a file on it.

## Mainnet checklist

Mainnet is **read-only** unless you say otherwise: every route that builds or submits a
transaction (send, move, delegate, mint, burn, contracts) answers `403 MAINNET_READ_ONLY`, and
the chain reader handed to every module has no way to submit. A test walks every registered
route to hold that (`src/http/read-only.test.ts`). People can sign in, link wallets, see what
they hold with real prices (CoinGecko), get payment notifications, and use the explorer.

Before the first Mainnet start:

- [ ] It has run on Preprod, with real people, for long enough to trust it.
- [ ] `CARDAFIN_NETWORK=Mainnet` and a chain reader **for Mainnet** (the server refuses a key or
      a reader for another network).
- [ ] `SMTP_URL` and `MAIL_FROM` set, and a test email arrived (the server refuses to start
      without them: a sign-in code must reach a real inbox).
- [ ] `CARDAFIN_WALLET_STORE_*` set for each browser store the wallet is listed in (`docs/PUBLISHING.md`);
      unset, the "Get the wallet" button says it is not in that store yet.
- [ ] `CARDAFIN_DEV_TOOLS`, `CARDAFIN_DEV_MAIL` and `CARDAFIN_COOKIE_SECURE` unset (all three are
      refused on Mainnet).
- [ ] `CARDAFIN_SECRET_KEY` is a key made for this server (`openssl rand -base64 32`), kept
      somewhere that is not the database's backup, and a restore has been tried *with* it.
- [ ] TLS in front, `CARDAFIN_PUBLIC_URL` is the https address (the server refuses to start on
      Mainnet without it), `CARDAFIN_TRUST_PROXY` matches the proxies in front.
- [ ] docs/SECURITY-REVIEW.md, "What remains before a real launch", has been read and acted on.
- [ ] The database is on a disk that is backed up, a backup has been restored once to prove it,
      and `DATABASE_URL` is not `sqlite::memory:` (refused).
- [ ] The chain reader's plan covers the payment watcher (the table above), or
      `CARDAFIN_WATCH_IDLE_SECONDS` is raised to fit it.
- [ ] `/v1/health` says `"network":"Mainnet"`, `"readOnly":true`, `"sending":false`, and a POST
      to `/v1/accounts/send/quote` answers 403 `MAINNET_READ_ONLY`.
- [ ] `CARDAFIN_MAINNET_SENDING` is **not** set.

Turning sending on (`CARDAFIN_MAINNET_SENDING=I_UNDERSTAND_REAL_FUNDS`, exactly) is a separate
decision, for later. It is not part of this build's checks: nothing here was run against
Mainnet, with sending or without. Before it: an outside review of the transaction builder
(`src/core/tx-build.ts`) and of every module that calls it; the Web Wallet's password; and a
trial with small amounts from a wallet made for it.

## What has been proven

| | How |
|---|---|
| The server starts from an environment and serves `/v1/health`, the front page and the API | `src/http/hosted.test.ts` (in `npm test`); and by hand, on Preprod, with `npm run serve` |
| SQLite and Postgres take the same migrations and stores | `src/http/schema.test.ts`, each store's contract test; `npm run test:postgres` on a real Postgres 16 |
| The chain adapter, each port method | `src/adapters/blockfrost/*.test.ts`: recorded JSON in the documented shapes, a fake `fetch` |
| The chain adapter, for real | read-only, every port method, against a Dolos 1.6.6 following **Preprod** on this machine (no key, no hosted service) |
| The rate limit, retries, cache, paging | `src/adapters/blockfrost/client.test.ts`, with a clock |
| Mainnet is read-only | `src/http/read-only.test.ts` walks every registered route; **nothing was run against Mainnet** |
| The payment watcher: once, across a restart, settings respected | `src/http/payment-watcher.test.ts`, on the in-memory test network |
| Not proven | hosted Blockfrost and Demeter themselves (no key was used); submitting a transaction to a real network; SMTP delivery to a real mailbox; the Docker image on this machine if Docker was not running when you read the build report |
