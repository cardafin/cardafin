# Security review

December 2026. A read-only review found six things; they are fixed here, and a deeper pass over
the server and the Web Wallet found more. A second pass the same day closed what the first left
open ("The second pass", below). This page lists every finding: how bad it was, what was done,
and the test that now fails if it comes back. It ends with what was **not** done, and what still
stands between this code and real money.

Nothing here was run against Mainnet, and no real key or recovery phrase was used anywhere.

Severity is the usual four: **High** (someone else's account or funds, with little effort),
**Medium** (a real weakness that needs something else to go wrong, or leaks something private),
**Low** (hardening), **Info**.

Where the tests are:

| Test file | What it is |
|---|---|
| `src/http/security.test.ts` | The hosted server, built from an environment as `npm run serve` builds it, attacked over HTTP |
| `src/http/dev-headers.test.ts` | The dev console sends the same headers |
| `src/capabilities/sessions/hardening.test.ts` | Idle sessions, password change, limits across restarts, sealed authenticator keys |
| `src/capabilities/sessions/store.contract.ts` | Atomic tries and idle expiry, on SQLite and Postgres |
| `src/adapters/sql/rate-limiter.contract.ts` | The limiter, in memory, on SQLite and on Postgres |
| `src/adapters/crypto/secret-box.test.ts` | Sealing: AES-256-GCM, contexts, key change |
| `src/capabilities/identity/store.contract.ts` | Wallet challenges in the database, on SQLite and Postgres |
| `src/capabilities/apps/sender.test.ts` | Callbacks: private addresses, https, the body never read |
| `src/capabilities/accounts/watch.test.ts` | The payer's note goes to the person paid |
| `src/services/witnesses.test.ts`, `src/services/mail-headers.test.ts` | Witness signatures; email headers |
| `extension/test/network-tie.test.mjs` | The Web Wallet signs a transaction only on its own network |
| `src/http/authorization-walk.test.ts` | A second profile reaching for another's wallet, quote, waiting transaction, mint and contract, over HTTP |
| `src/capabilities/sessions/service.test.ts` ("hashed wallet sign-in: …") | A wallet that signed only a hash: the second step, every path |
| `src/capabilities/accounts/payments.test.ts`, `pending.test.ts`, `book.test.ts` | Paying an email, the payment queue, blocking, one submit, invitations |
| `src/capabilities/accounts/payments-store.contract.ts`, `book-store.contract.ts`, `watch.contract.ts` | The same, in the database, on SQLite and Postgres |
| `extension/test/limits.test.mjs`, `approval-model.test.mjs`, `password.test.mjs` | The Web Wallet: queue and flood limits, a yes that came too soon, wrong-password waits, collateral, token names, a password before any wallet |

## The six known findings

### 1. Rate limiters lived in memory — Medium — fixed

Sign-in code requests, wrong passwords, wrong authenticator codes, wrong API keys, token-endpoint
tries and the widgets' request counts were each a `Map` in one process: a restart reset them, and
every extra instance multiplied them. Two services in the *same* process (the JSON routes and the
Google routes) even kept separate counts.

- A port, `src/ports/limits.ts` (`take`, `full`, `sweep`), and a SQL adapter,
  `src/adapters/sql/rate-limiter.ts`: one upsert per hit, so the database decides who is over the
  limit when requests race. Fixed windows; the key is stored as its SHA-256 (it is often an email
  or an address). Table `rate_limits`, migration `core/001-rate-limits`.
- Sessions (`sessions/service.ts`) and the websites module (`apps/service.ts`) count through the
  port. `src/services/rate-limiter.ts` is the in-memory one, for unit tests only.
- New, in the same table: limits on routes anyone may call and on the signed-in routes that touch
  other people (`src/http/route-limits.ts`, enforced by the router, `Retry-After` on a 429), and
  30 wallet challenges a minute per address.
- Guards: the limiter contract on all three stores; "limits are kept in the database: a restart
  does not hand out a fresh allowance"; "limits are counted in the database: a new process…";
  "the routes anyone may call are counted too".

The dev console does not count route limits (every journey comes from 127.0.0.1); it runs the
same code for everything else.

### 2. The callback signing secret was stored in plaintext — High — fixed, and two more like it

Whoever could read the database could sign callbacks as cardafin. Looking for the same mistake
found two more secrets stored as they were: **the private half of the ID-token signing key**
(`apps_signing_keys.private_jwk` — with it, anyone can mint "Sign in with Cardafin" tokens for any
person on any website) and **authenticator-app keys** (`account_totp.secret`, `pending_secret`).

- A port, `src/ports/secrets.ts`, and `src/adapters/crypto/secret-box.ts`: AES-256-GCM, a fresh
  96-bit IV per value, the row it belongs to authenticated with it (a sealed value moved to
  another row does not open). Stored as `sealed:v1:<key id>:<iv>:<ciphertext+tag>` in the same
  TEXT column.
- The key is `CARDAFIN_SECRET_KEY` (32 bytes, base64; an optional name in front). **The hosted
  server refuses to start without it.** `CARDAFIN_SECRET_KEYS_OLD` lists older keys that still
  open what they sealed; at start everything not sealed by the current key is sealed again
  (`sealStoredSecrets` in both stores) — which is also the migration for rows written before
  sealing existed. docs/HOSTING.md, "The secret key", has the procedure.
- A value no key opens is never guessed at: no callback is sent, a new signing key takes over
  (the old public half stays published for its day), and — the one that matters — an unreadable
  authenticator key is an **error (503), never "this account has no second step"**.
- The SMTP password, the Postgres password, the Google client secret and the chain reader's key
  are environment-only and are scrubbed from logs (`serverSecretsOf`, now including the sealing
  keys). Secrets that only need checking were already hashes and stay so: session tokens, API
  keys, website secrets, authorization codes, access tokens, sign-in codes, recovery codes,
  second-step tickets, OAuth state.
- Not sealed, on purpose: `oauth_states.code_verifier` (the PKCE verifier of a Google sign-in in
  flight). It lives ten minutes and is useless without the code Google hands the browser.
- Guards: "secrets the server must read back are sealed in the database; plain ones from before
  are sealed at start; a new key takes over"; "an authenticator key that cannot be opened is an
  error, never 'no second step'"; the secret-box tests; the sealed-key tests in
  `sessions/hardening.test.ts`.

### 3. `style-src 'unsafe-inline'` — Medium — removed

The policy on every page is now

```
default-src 'self'; script-src 'self'; style-src 'self'; style-src-attr 'none';
img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-src 'self';
worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
```

(`SITE_CSP` in `src/http/site.ts`). The consent page and the widget frames (`apps/http.ts`) were
already `style-src 'self'`; they now say `style-src-attr 'none'` too.

**What the stricter CSP blocks** — measured in headless Chromium 161, not taken from memory
(the probe is a page served under each policy; results identical with and without
`style-src-attr 'none'`, which is there to say it by name):

| Way of styling | Under `style-src 'self'` |
|---|---|
| `style="…"` in markup | blocked |
| `<style>` in markup | blocked |
| `el.setAttribute('style', …)` (HTML or SVG) | **blocked** |
| `innerHTML` / `insertAdjacentHTML` with `style="…"` (HTML or SVG) | **blocked** |
| `document.createElement('style')` + text | **blocked** |
| `el.style.left = …`, `Object.assign(el.style, {…})` | allowed |
| `el.style.setProperty('--x', …)` | allowed |
| `el.style.cssText = …` and `el.style = '…'` | **allowed** (it is the CSSOM, not the attribute) |
| `new CSSStyleSheet()` + `adoptedStyleSheets`, `sheet.insertRule` | allowed |
| SVG presentation attributes (`fill`, `stroke`), `hidden`, `width` on `<img>` | allowed |
| Web Animations (`el.animate`) | allowed |
| `cloneNode` of an element styled through the CSSOM | allowed |

So `h('div', { style: '…' })` in `web/kit.mjs` was already safe: `style` is a property of the
element, and assigning text to it sets `cssText`. It now goes through a `setStyle` that says so,
and that also handles custom properties (`{ '--fill': '60%' }`), which plain assignment silently
ignored. That is the one edit made under `web/`.

No published page has a `<style>`, a `style=""`, an inline script or an inline handler today
(the test below reads every one). One call site breaks; see "For the front end" at the end.

- Guards: "every page: scripts and styles from this site's files only…"; "no published page
  carries a `<style>`, a style attribute or a script of its own"; "widgets may be framed where
  they belong…".

### 4. The session cookie had no `__Host-` prefix — Low — fixed

Over https the cookie is `__Host-cardafin_session` (`Secure`, `Path=/`, no `Domain`, `HttpOnly`,
`SameSite=Lax`): the browser itself refuses it from a sibling subdomain or over plain http. The
plain name remains only where cookies are not Secure (the dev console, `CARDAFIN_COOKIE_SECURE=false`).

A session from before the rename keeps working: the old name is still *read* over https, and the
first authenticated answer sets the same token under the new name (for the time it has left) and
clears the old one. When both are present the prefixed one wins, so a planted plain cookie cannot
shadow the real one. Sign-out clears both. The Google sign-in's binding cookie is `__Secure-`
prefixed over https. One function reads the cookie for the router, the consent page and the
Google routes (`readSessionCookie` in `capabilities/types.ts`).

- Guards: "over https the session cookie is `__Host-`, and a session from before the rename is
  moved to it"; "over plain http … a `__Host-` one is not read".

### 5. The dev console served pages without the security headers — Low — fixed

`npm run console` sends the hosted server's headers on pages, on the API and on its own JSON.
What it relaxes is listed in a comment in `src/http/dev-server.ts` and checked by a test to be no
more than that list: no HSTS (plain http); `/testnet` and `/inbox` (previous design) keep their
own `<style>`; `/drafts/*` also keep their inline script. The fake Google page lost its inline
styles. (A malformed `%` in a path used to be an unhandled rejection that stopped the console; it
is a 404 now.)

- Guards: `src/http/dev-headers.test.ts`.

### 6. Sign-in codes in the server log and `mail.jsonl` — Medium — fixed

Without SMTP on a test network the hosted server silently wrote every email's subject — which is
the code — to stderr. Logs are shipped, copied and kept.

- `npm run serve` without `SMTP_URL` now **refuses to start** unless `CARDAFIN_DEV_MAIL=inbox`
  says emails are to be kept instead (refused on Mainnet, and together with `SMTP_URL`). The
  loader refuses, and `createHostedServer` refuses again for a configuration built in code.
- With the opt-in, emails go to `mail.jsonl` (mode 0600) and to `/inbox` when the dev tools are
  on. The log gets "email kept, not sent" and the masked address. `FileInbox` no longer writes to
  the console at all.
- The dev console is unchanged: its inbox is in memory and its code is always `111111`.
- Guards: "with no SMTP the hosted server starts only when told emails are to be kept — and a
  kept code is never in the log"; the config tests for `CARDAFIN_DEV_MAIL`.

## The deeper pass: the server

### 7. A wallet signature was accepted for whatever domain the caller named — High — fixed

The message a wallet signs starts "`<domain>` wants you to sign in…". The server took `<domain>`
from the request body, both when issuing the challenge and when checking the signature. A
phishing site could ask cardafin for a challenge in its **own** name, show the victim's wallet a
message that correctly named the phishing site, and post the signature to `/v1/sessions/wallet`:
a session on cardafin as the victim. (An authenticator app does not help: a wallet signature is
one step.)

- The only domain accepted is this site's own: the host of `CARDAFIN_PUBLIC_URL`
  (`signInDomain`), checked by `requireOwnDomain` on issuing a challenge, wallet sign-in, linking
  a wallet, the consent page's wallet proof and delegation. **Mainnet refuses to start without an
  https `CARDAFIN_PUBLIC_URL`.** On a test network without one, the server falls back to each
  request's Host header and says so at start; that is fine on your own machine only.
- Guard: "a wallet signs in only with a message that names this site".

**The hashed-payload residual (Medium) — closed in the second pass.** CIP-8 lets a wallet sign
the *hash* of a message instead of the message (hardware wallets need it), and says so in a header
the signature does not cover. A site that gets a person to sign 28 opaque bytes could sign in as
them without their wallet ever showing the words.

- The verifier now says whether what was signed was the message or its hash
  (`VerifiedIdentity.hashed`, decided by what actually matched, not by the header).
- **A hashed signature alone never opens a session.** `POST /v1/sessions/wallet` answers
  `{ signedIn: false, needs: "email-code", ticket, expiresAt, sentTo }` and emails a 6-digit code
  to the profile's first email — or `needs: "totp"` if the profile has an authenticator app (no
  email then). `POST /v1/sessions/wallet/code { ticket, code }` (or `/v1/sessions/totp` for an
  authenticator code) finishes it. The code belongs to that one ticket (its hash is over the
  ticket's id), lasts ten minutes, takes five tries counted before the code is looked at, and
  works once; five such codes an hour per profile; the email says someone is signing in with the
  wallet and not to pass the code on.
- A hashed signature from a wallet on no profile, or on a profile with no email, opens nothing
  and starts no profile (`401 INVALID_SIGNATURE`, reason `hashed-needs-email`): the person signs
  in with their email and adds the wallet there.
- A wallet that signs the message itself is unchanged: one step.
- Signed in, a hashed signature is still accepted to add a wallet to that session's profile and
  to prove a wallet already on it (consent page, delegation).
- Guards: "a wallet that signed only the hash of the message is not signed in by that…"
  (`security.test.ts`: the real verifier over HTTP — no cookie, replay, another profile's code,
  an email sign-in code, a burst of wrong codes, a wallet with no profile, the flag lied about
  both ways, linking); the six "hashed wallet sign-in: …" / "hashed link: …" tests in
  `sessions/service.test.ts`; the ticket contract in `sessions/store.contract.ts` on both
  databases.

**What is left of it (Low):** someone tricked into blind-signing the hash of a *link* challenge
can have a wallet that is on no profile yet attached to the attacker's profile. The attacker
cannot sign in with it or spend from it; they can show it as theirs to a website that asks
cardafin for a wallet, and the real owner cannot add it until it is removed. Closing that means
not accepting hashed signatures for linking at all (hardware wallets could then only be added by
a transaction), which was decided against for now.

A hosted server with **no** `CARDAFIN_PUBLIC_URL` (allowed on test networks) took its domain
from the request's Host header, which a caller can write: the attack of this finding, for any
test-network server reachable from outside. It now accepts that fallback only when the Host is
this machine (`localhost`, `127.0.0.1`, `[::1]`); anything else is `WRONG_DOMAIN` until the public
address is configured. Guard: "a hosted server with no public address configured takes its
domain from the request only when that is this machine".

### 8. Sign-in code tries were check-then-count — Medium — fixed

The five-tries rule read the counter, compared the code, then incremented. Guesses sent together
all read "none used yet" and were all compared: thousands of guesses per code instead of five.
The second-step ticket had the same shape.

- A try is now taken in one statement that refuses the sixth (`takeAttempt`), before the code is
  looked at. A burst of 25 guesses compares 5.
- Guards: "a sign-in code gets five tries, however many guesses arrive at once"; the store
  contract's burst tests, on both databases.

### 9. Sessions never ran out idle, and survived a password change — Low — fixed

- A session unused for 14 days is over and deleted (`SESSION_IDLE_MS`), inside its 30-day limit.
- Signing in where a session already is ends that session (email, password, second step, wallet,
  Google). Tokens were already made fresh on every sign-in and stored only as hashes, so there
  was no fixation to fix.
- Changing a password ends every other session of the profile.
- Guards: `sessions/hardening.test.ts`; "signing in again replaces the session that was there".

### 10. Cross-site requests: the check trusted `Origin` alone — Low — tightened

Every state-changing route is a JSON POST checked by the router. The check now also refuses
`Sec-Fetch-Site: cross-site` and `same-site` (a sibling subdomain), an `Origin` on plain http
when the site is https, `Origin: null`, and a content type that merely starts with
`application/json`. There is no CORS on anything private.

- Guards: "every route a browser can POST to refuses another site's page…" walks all of them.

### 11. The payer's name and note went to anyone watching the account — Medium — fixed

Anyone can watch any account by pasting its public key. The payment watcher looked a payment up
by transaction hash alone, so a watcher was emailed "@payer" and the private note along with the
person actually paid. `payerOf` now takes the profile being told and uses cardafin's record only
if the payment was made to that profile.

- Guard: `accounts/watch.test.ts`.

### 12. Witnesses were not verified before submitting — Low — fixed

Payments and mints checked that a witness for each required key was *present*, not that it was a
signature over the body. The network would have refused it; the server should not forward what it
can see is wrong. `badSignaturesOf` (`src/services/witnesses.ts`) checks every witness against the hash of the body
the server built and stored. (The body itself was never the client's to choose: only witnesses are taken
from the request; the contracts module already verified.)

- Guard: "a witness is checked against the body it claims to sign".

### 13. Callbacks (webhooks) — Low — hardened

Already there: the address is on the website's own domain; the host is resolved and private,
loopback and link-local addresses are refused, with the check done inside the connection's own
lookup (no second resolution to race); redirects are not followed; five retries, then given up;
`t=<seconds>,v1=<HMAC-SHA256>` with a timestamp. Added: https only outside the dev console; no
user or password in the URL; IPv4 addresses written as IPv6 hex (`::ffff:7f00:1`), 6to4, Teredo
and site-local ranges are refused; the answer's body is never read and the connection is closed
once the status is known.

### 14. Smaller things — Low — fixed

- **Headers.** HSTS over https (two years, this host only), `Permissions-Policy`,
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin` on
  pages, `nosniff` on everything, a `default-src 'none'` policy and `no-store` on every JSON
  answer. `widgets.js` is the one file marked loadable from elsewhere.
- **JSON.** Bodies nested deeper than 32 levels are refused (64 KB was already the size limit).
- **Email headers.** A token's name comes from the chain and reached the Subject as it was. The
  mailer now sends to exactly one validated address and flattens the subject to one line
  (`headerText`, `singleRecipient` in `src/services/mail-headers.ts`).
- **Errors.** A unique-key conflict no module handled sent the table and column names to the
  client; not any more. Unknown errors were already a bare 500 with no stack.
- **Logs.** `password`, `authorization`, `cookie`, `bearer`, access and session tokens and
  recovery codes are redacted by key name as well.
- **Accounts per profile** are capped at 200 (each is followed by the payment watcher for ever).
- **Wallet challenges** are rows in the database (`identity_challenges`): used once across every
  instance, and no longer an unbounded map swept on every call.
- A 250-character "email" no longer reaches a slow pattern in the pay-by-email route.

### Checked and found sound

- **Who may call what.** 100+ routes: every signed-in route answers 401 to nobody and to a
  made-up cookie; machine routes are closed without a key; nothing answers 500. Every lookup by
  id is scoped to the session's profile or checked by its caller (reviewed route by route; the
  test walks sessions, the address book, notification settings, websites, API keys, callbacks,
  deliveries and payment requests as a second profile).
- **Sign in with Cardafin (OIDC).** Return addresses are compared character for character and
  nothing is redirected until one matches; PKCE (S256) is required of every client, and every
  client also has a secret; a code is single-use, two minutes, bound to client, return address
  and challenge, and showing it twice revokes what it bought; `state` is passed through; `aud` is
  the client; the signing key rotates every 90 days with a day of overlap; consent is stored per
  client and scope and "Stop" revokes tokens and codes. After sign-in, `next` is honoured only if
  it is a path on this site (`web/pages/next.mjs`).
- **Widgets.** A frame is never told who is signed in. The sign-in button may be framed only by
  its own website; the others by anyone. The frame posts to its parent with an explicit target
  origin and listens to nobody; `widgets.js` accepts a message only from the window of the frame
  it made, from cardafin's origin, on a channel it chose. A pay button creates a request on the
  server and opens cardafin's own window on its id: what is paid is what the server stored, and
  "I paid" is believed only against cardafin's own record of the payment.
- **Transactions.** Only a body the server built is ever submitted; quotes belong to a profile
  and expire; amounts are BigInt from digit strings; addresses are checked against the network;
  every route that builds or submits is on the Mainnet read-only list, and the chain port handed
  to modules there cannot submit.
- **Static files.** An allow-list of file types, no dotfiles, no `..`, no tests, no development
  pages, nothing outside `web/` (30 hostile paths in the test).
- **API keys and secrets** are shown once and stored as hashes; comparisons are constant-time.

## The second pass

What the first pass listed as found and not fixed, and what was done about each.

### S1. Paying an email told who is a member — Medium — fixed

A payer who typed an email got a transaction to sign if it was a member's and a refusal if not.

- Paying an email looks nobody up. Unless the payer **already knows** whose it is (they invited
  that address, the person accepted, they are still in the payer's address book, the address is
  still theirs and they still allow being found by email), the answer is always
  `200 { status: "emailed", to: { label, via: "email" }, message: "We will email them. They get
  the money when they open cardafin." }` — and the address is invited, by the address book's own
  rules. Nothing is built, held or recorded as a payment. When the person accepts, the payer is
  emailed that they can be paid now, and pays them by name (or by that email, which now works).
- The same statements run for a member's address as for nobody's (the test counts them), and
  the mail server is not waited for, so neither the answer nor the time it takes says anything.
- The wallet's lookup (`POST /v1/accounts/pay-address`) gives one refusal for every email it
  does not already know, sends nothing and hands out nothing.
- Guards: "paying an email never tells who is a member…" and "pay-address: unknown, hidden,
  walletless, not accepting…" (`payments.test.ts`); "someone who turned 'find me by username'
  off…" (`security.test.ts`, over HTTP).

### S2. One person could fill another's payment queue — Medium — fixed

Every started payment to a person took one of their one-time addresses for good, the cap of 20
counted everyone, and cancelling gave nothing back.

- **A started payment costs the person paid nothing.** A payer who starts again, cancels and
  starts again, or lets one run out, gets the one-time address they were already shown — not
  another. One payer holds at most one unused address of a person, however often they ask
  (the wallet's `pay-address` likewise). Once money has come to it, the next payment gets a new
  one.
- One open payment per payer and person: a new one replaces the last. 60 starts an hour per
  pair. Unsigned payments run out after 15 minutes, as before.
- The cap of 20 unfinished payments to a person counts strangers only: it never counts the
  payer's own, and never keeps out someone the person has paid or keeps in their address book.
- **A person can block a sender** (`GET/POST /v1/accounts/blocked`, `POST …/blocked/remove`,
  by username): the sender's open payments to them are cancelled, and they get no payment, no
  address and no invitation through. The sender is told only "this person does not accept
  payments from you"; an invitation of theirs looks to them like any other.
- Staking and move transactions of one's own, which had no cap, wait at most twenty at a time.
- Guards: "paying @alice_k: … one per payer until it is paid…", "limits: a payer has at most 5
  payments open, and one at a time to any one person…", "a payer's starts to one person are
  counted by the hour; a blocked sender…", "a person's queue: twenty unfinished payments from
  strangers…", "pay-address: a wallet gets … the same one until it is paid to", "staking and
  move transactions of one's own are capped too" (`payments.test.ts`); the pair, given-address
  and block contracts in `payments-store.contract.ts` on both databases.

### S3. Invitations were an email relay — Low–Medium — fixed

- Every invitation has the same subject ("You are invited to cardafin") and carries the
  sender's @username and nothing they wrote: no display name, no name they gave the person.
- Counted in the database, per day: 20 invitation emails per sender; 2 per sender and address
  (the invitation and one new link — cancel-and-invite-again buys nothing); 3 per address from
  everybody together. Past the first two the sender is told (it is their own doing); past the
  third nothing is sent and nobody is told anything different.
- **No more invitations**: every invitation ends with a link carrying its token.
  `POST /v1/accounts/book/invitations/stop { token }` (no sign-in needed) stops all future
  invitation emails to that address from anyone and quietly closes the ones waiting; signed in
  and without a token it stops them for every email on the profile, and
  `POST …/invitations/allow` allows them again. Only a hash of the address is kept. A wrong token
  gets the same answer and does nothing.
- Guards: the four tests under "invitations are an email cardafin sends for a stranger" in
  `book.test.ts`; `book-store.contract.ts`.

### S4. Two submits of one payment at once — Low — fixed

A payment is claimed for submitting in one statement (`open` → `submitting`), so of any number
of submits arriving together one hands it to the network; the others wait for it and get the
same transaction hash, as does any later retry. If the network refuses, the payment is open
again. A claim left by a process that died can be taken over after two minutes.

- Guards: "two submits of one payment at once: the network is handed it once…", "a submit the
  network refuses leaves the payment open…" (`pending.test.ts`); the claim contract in
  `payments-store.contract.ts` on both databases.

### S5. `/v1/profiles/public` ignored "find me by username" — Low — fixed

A profile whose owner turned the setting off reads, to everyone but its owner, exactly as a
username nobody has (`ports/people.ts` `FindSettings`, answered by the accounts module).

- Guard: "someone who turned 'find me by username' off is nobody to everyone but themselves…".

### S6. Who may call what, again — nothing found

The first pass had not exercised wallets, payment quotes, mints or contracts as a second
profile. `src/http/authorization-walk.test.ts` does, on a server wired like the dev console so
that there is real money to reach for: 34 attempts by a signed-in stranger to read, change,
spend from, submit, cancel or act on another profile's wallet, quote, waiting payment, waiting
mint and open contract. Every one is refused with the module's own 4xx, nothing of the owner's
changes, and — so that a refusal for a malformed request cannot pass for one about ownership —
the same requests from the owner are answered. No fix was needed.

### Still open

| | Severity | What |
|---|---|---|
| Hashed *link* signatures | Low | See finding 7, "What is left of it". |
| `connect` marks any shared key as "yours" | Low | A person can paste another wallet's account key beside their own wallet and see it counted as theirs. It cannot be checked without that account's own signature (account keys are hardened children: nothing ties two of them to one wallet). It gives no way to spend, and payments "received into" such an account go to its real owner: self-harm only. The walk test shows it grants nothing on another *profile's* wallet. |
| A username given up is free at once | Info | "@old" typed later pays whoever takes it. A hold period is a product decision. |
| Per-process state | Info | Coins a payment in flight has spent, and the contracts module's waiting transactions, are per process: approximate across several instances. |
| `Number` on a mint's fee column and in two display strings | Info | Exact up to 2^53 lovelace. |

### Dependencies (`npm audit --omit=dev`)

Before the second pass: 1 critical, 1 high, 8 moderate. After: **3 moderate, one advisory.**

| Package | Was | Now |
|---|---|---|
| `nodemailer` | 8.0.11, high (address parsing, DoS, file access through message options) | **10.6.5**, outside every advisory's range. Its breaking changes since 8 are Node 20+ and certificate checks when fetching remote content, neither of which touches `src/adapters/smtp`. 11.x was two days old and changes address parsing again; not taken yet. `npm run test:interop` (SMTP) and `npm run smoke:serve` pass on it. |
| `cross-spawn`, `glob`, `minimatch` | critical / moderate, through `@blockfrost/blockfrost-js` → `@blockfrost/openapi` → `rimraf` 6.0.1 | Gone from the report: an `overrides` entry pins `rimraf` to 6.1.5, whose `glob` is a fixed one and no longer needs `cross-spawn`. `rimraf` is only named in that package's own build scripts and is never loaded here. `@blockfrost/blockfrost-js` itself stays: `src/adapters/lucid/chain.ts` imports it. |
| `@effect/platform` 0.71.7 | moderate | **Still there** (counted three times: it, `@lucid-evolution/provider`, `@lucid-evolution/lucid`). The advisory is cookie-attribute injection in `makeCookie()`, a server-side helper; the lucid provider uses only its HTTP *client*, and cardafin writes its own cookies. The fix npm offers is a major downgrade of lucid; pinning the package 26 minor versions ahead of what lucid was built against could not be tested offline. Leave, and re-check when lucid updates. |

## The deeper pass: the Web Wallet (extension)

Reviewed read-only at first, with fixes in `extension/lib`; the wallet's pages (`extension/ui`) were rebuilt afterwards for version 1.1.0 (section 17).

### 15. A wallet on a test network would sign a transaction valid on mainnet — High — fixed

The same keys sign on every network. The mainnet rules looked only at the network *selected*;
nothing tied the bytes being signed to it. A site connected on a test network could build a
mainnet transaction spending the same keys' real coins, name the person's key as a required
signer, and have it signed under a window that says the money is made up.

- `signTx` now refuses, before any window opens, a transaction that names another network (field
  15), pays to or takes rewards from another network's addresses, or that nothing ties to this
  network (its network id, an address of this network, or a coin it spends that this network
  knows). `analyseTx` also finds the body correctly behind a long array header, so the hash
  signed is always the hash of the body shown.
- Guard: `extension/test/network-tie.test.mjs` (seven tests, including the attack itself). Four
  older tests signed transactions tied to no network; each now names its network.

### 16. The Web Wallet's logic — second pass — fixed in `extension/lib`

| Was | Severity | Now | Guard |
|---|---|---|---|
| The approval queue had no end | Medium | 3 waiting per site, 10 in all; one more is refused at once (CIP-30 Refused) with no window. More than 10 requests a minute from one site: refused for a minute, across worker restarts. | `limits.test.mjs`: "the queue: a fourth request…", "a site that asks more than ten times in a minute…" |
| The approve button was live the moment the window painted | Medium | **In the logic, not only the window:** a yes is refused (`TOO_SOON`) until 600 ms after the window was handed the request to draw, and for a request it never drew; after an unlock inside the window it waits again. A no is always taken. The model carries `readyAfterMs` so the window can show the button inert. | `limits.test.mjs`: "a yes counts only after the window has had the request for 600 ms…", "a yes to a request the window never drew…", "after an unlock inside the window…" |
| A real recovery phrase could be stored unencrypted | Medium | A password is required before any wallet is created or imported, on every network (`PASSWORD_REQUIRED`); the first wallet may bring the password with it. A wallet stored in clear by an earlier version is read-only (`needsPassword`) and signs nothing until a password is set, which encrypts it and removes the clear copy. | `password.test.mjs`: "without a password no wallet is created or imported, on any network…", "with a password, nothing secret is in storage in clear…", "a wallet left in clear by an earlier version…" |
| Collateral at risk was not shown | Medium–Low | The approval model has `collateralAtRisk` (`null`, or the amount the person loses if the script fails, in words) and a "Collateral at risk" row kept out of "You pay"; warnings for a return that goes to a stranger, tokens at risk, and a transaction marked as failing. | `approval-model.test.mjs`: the collateral tests ("no collateral…" to "tokens in your collateral coin…") |
| No delay after wrong passwords | Low | Three free tries, then a wait doubling from 5 s to 15 min, kept in storage (`TOO_MANY_TRIES`); the same gate on unlock, reveal and change password. | `limits.test.mjs`: "wrong passwords: …" |
| A request already waiting survived "disconnect" | Low | Disconnecting drops the site's waiting requests; the permission is checked again at the moment of approval. | `limits.test.mjs`: "disconnecting a site drops what it had waiting", "the permission is checked again…" |
| No size limit on a transaction or message | Low | Transaction 64 KB, message 16 KB, any other argument 131,072 characters: refused before any window. | `limits.test.mjs`: "a transaction or a message that is too long…" |
| Token names and bidi characters in approval text | Low | Invisible and direction-changing characters are removed from names and written out (`⟨U+202E⟩`) in a message, with a warning; a token whose name reads as ADA, ₳, tADA, lovelace or Cardano is shown by its policy and flagged `suspicious`. | `approval-model.test.mjs`: "a token cannot be shown as ADA…", "a message to sign: hidden and direction-changing characters…" |
| "Share every account's keys" pre-ticked | Low | The model's default is off (`view.shareKeys.checked === false`). **The window still has to read it** (below). | — |
| Long origins clipped at the end | Low | `clipOrigin()` cuts in the middle and the state carries `shown`. **The popup still has to use it** (below). | `approval-model.test.mjs`: "a long origin is cut in the middle…" |

The window and the popup (`extension/ui`) have since been rebuilt for 1.1.0 (section 17): the
yes button is made switched off and comes alive only in a focused window after `readyAfterMs`;
the keys box is unticked and folded away; a password comes before the first wallet; origins are
shown cut in the middle with the whole of them in the title.

### 17. Version 1.1.0: what is stored, what a site gets, and the wallet's own pages

1.0.0 encrypted the keys and left everything else readable: wallet names, account public keys,
the sites let in, the activity log. **1.1.0 stores one encrypted record.**

| What | Now | Guard |
|---|---|---|
| What is on disk (`chrome.storage.local`, key `wallet`) | In clear: the schema number, the vault's parameters (KDF name, rounds, salt, a check value — never a key), the network, the settings (lock time, Dev server and Local node addresses, the picture switch and gateway), and the count of wrong passwords. **Everything else is `box`**: one AES-256-GCM record, written whole with a new nonce on every change, bound to the vault and to its purpose. No wallet name, address, stake address, account public key, site, contact, label or provider key is readable. | `extension/test/storage.test.mjs`, `lock.test.mjs` "on disk…"; in the browser, `extension/e2e/wallet.e2e.mjs` reads the raw storage after every step that adds something (a wallet, addresses handed out, a label, a connected site) and while locked, and fails on any name, address, key or origin it knows of, and on any `addr_test1`, `stake_test1`, `acct_xvk`, `xpubHex`, `"wallets"`, `"sites"` or `https://` outside the settings |
| The key derivation | PBKDF2-HMAC-SHA256, NFKC-normalised password, 16-byte random salt, as many rounds as take about half a second on the computer the vault was made on and never under 600,000, stored per vault. A stored vault claiming under 100,000 or over 20,000,000 rounds is refused. Not memory-hard: a long password is the defence (`extension/THREAT-MODEL.md`, "Choices made"). | `vault.test.mjs`; the e2e reads `vault.kdf.iterations >= 600000` from the real storage |
| The key while unlocked | `chrome.storage.session` (memory only, the wallet's own pages only), or — the person's choice — the worker's own memory, where a worker Chrome stops is a locked wallet. | `lock.test.mjs`; in the browser: the worker stopped through the debugger protocol, once in each mode |
| A locked wallet | Its own pages get no wallets, no sites, no activity; every call but `state`, `unlock`, `lock`, `approval`, `answer`, `backupInfo`, `passwordStrength` is refused. A site gets the same answer whether it was connected or not, and `enable()` opens the unlock window for any site, which learns nothing from it. | `lock.test.mjs` "locked, the wallet knows nothing"; e2e "locked: …", "locked, and a site that was never connected…" |
| What locks it | The timer; the browser starting; the computer's screen locking (`chrome.idle`, permission `idle`); the lock command. | `lock.test.mjs` "what locks it"; in the browser the four listeners are registered and each event, sent to them, locks (a headless browser has no screen to lock and no key to press: see "not exercised") |
| A site and its one account | One account per site, three levels (addresses / also balance / may also ask to sign), an account made for the site alone, a daily limit, a permission that runs out unused. | `sites.test.mjs`; e2e "a daily limit…", "an account of its own for a site…" (the site is told no address and no stake key of the account in use) |
| "Private payments to your @name" | A site that asks for account keys is offered ONE public key instead: of a receiving account kept for that site alone. On for cardafin's own site (its real name over https, or on Dev the server the wallet is pointed at), off for any other. It is never given to another site, never becomes an account in use, and survives a backup. "Every account's keys" is a separate choice, always off. | `inbox.test.mjs` (six tests); `extension/e2e/inbox.e2e.mjs` against the real sign-up page |
| Flooding | 3 waiting per site, 10 in all, 10 windows a minute per site then refused for a minute; the window says "1 of 3". | `limits.test.mjs`; e2e "three requests at once…", "a site that asks more than ten times in a minute…" |
| The wallet's own pages | CSP `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:`; no inline script or style, no `innerHTML`, fonts in the package. They make no request but to the background. | Every e2e file records each request a wallet page or the background makes: the pages asked for nothing outside `chrome-extension://<id>/`, the background for nothing but the Dev server on this computer |
| Secrets and the clipboard | The recovery phrase is shown only after the password, has no copy button, and `lib/clipboard.js` refuses anything shaped like a phrase or a private key. A passphrase is shown masked. What is copied (an address, a transaction id, a public key) is cleared after a minute while the page stays open. | `clipboard.test.mjs`; e2e "the recovery phrase again…" |
| Backups | One file, encrypted under a password of its own with the same construction; there is no unencrypted export. Every wallet in a backup is derived again from its key on the way in: nothing public is taken on the file's word. | `backup.test.mjs`; e2e "backup: saved… wiped… brought back" (the file shows no name, address, word or password) |

Found when the 1.1.0 logic first ran in a browser, and fixed:

- The approval window was opened at 440 by 680 for a page drawn for 380 by 600, and the size
  given to Chrome is the window's outer size. It is now opened at 380 wide and puts its page
  area at exactly 380 by 600 once it knows how much the frame takes (measured in the browser:
  inner 380 by 600 on a screen large enough).
- `chrome.permissions.contains` is false for a provider's host until it is asked for, although
  `permissions.getAll()` lists the content scripts' patterns: the request made when a provider is
  chosen is real, not a formality.
- Chrome does not always bind the suggested lock shortcut (in the test browser it was unbound):
  Settings says whether one is set, and where to set it.

Not exercised in a browser (said plainly): Chrome's own permission prompt (a headless browser
cannot press it; the test checks the page asks for exactly the chosen host, in the click that
saves); a real screen lock and a real key press (the events were dispatched to the wallet's
listeners instead); reading QR codes with a camera; any public network.

Checked and sound, as before and still: the origin taken from the browser and never from the
page, top frame only, the page ↔ content ↔ background messages checked twice, approval windows
that show the wallet's own reading of what is signed, signData that cannot double as a
transaction signature, a transaction of another network refused before any window, a manifest
with `storage`, `alarms`, `idle` and no host granted at install, no remote code, no logging of
anything secret. **Not audited by anyone outside**; the signing code is not constant-time.

## What was run

On 24 December 2026, on a development Mac, after the last change of the second pass:

| Check | Result |
|---|---|
| `npm run typecheck` | clean |
| `npm run freeze` | 27 port contracts (`identity.ts` and `people.ts` changed) |
| `npm test` | 1,743 tests, 1,743 pass (1,680 before the second pass) |
| `npm run test:postgres` (Postgres 16) | 96 tests, 96 pass. The watcher's view that failed before (`since`) is now a contract run on both databases (`accounts/watch.contract.ts`), `payerOf` included. |
| `npm run smoke:serve` | passes: `npm run serve` on Postgres and SMTP (nodemailer 10.6.5), the headers, the refusal to start without `CARDAFIN_SECRET_KEY` |
| `npm run test:interop` — the SMTP file only | 2 of 2 pass on nodemailer 10.6.5 |
| The extension's unit tests | 271 pass (included in `npm test`) |
| `node scripts/vendor-core.mjs --check` | exit 0 |
| Journeys, one at a time: `front-signup`, `login`, `send-receive`, `examples/shop/e2e.mjs` | all four pass |
| `npm audit --omit=dev` | 3 moderate (one advisory, `@effect/platform`); see the table above |

Not run: anything against Mainnet, Preprod or a devnet; the journeys that load `extension/`
(`extension/e2e/wallet.e2e.mjs`, `e2e/journey.e2e.mjs`, `e2e/paid-by-username.e2e.mjs`, the two
devnet journeys) — **these create wallets without a password and will fail until they set one**
(see "For the front end"); the remaining journeys in `scripts/e2e.mjs`; the other interop files.

## What remains before a real launch

Plainly: this was two careful passes by the people who built it. It is not an audit, and nothing
here should be read as "safe for real money".

1. **An outside audit of the six smart contracts** (`src/adapters/plutus`,
   `src/capabilities/contracts`) before any of them holds real value. Neither pass looked at the
   validators' logic.
2. **An outside audit of the Web Wallet**: key handling, the approval window, and above all the
   transaction reader (`vendor/core/tx.js`, `lib/explain.js`). What it shows is what a person
   trusts; a reader that mis-describes one transaction shape is a loss of funds. Its signing code
   is not constant-time. The rebuilt window must also be checked against the list below.
3. **An outside review of the transaction builder** (`src/core/tx-build.ts`) and its callers
   before `CARDAFIN_MAINNET_SENDING` is ever set, and **a penetration test** of the hosted site
   as deployed (proxy, TLS, headers, the sign-in and "Sign in with Cardafin" flows, the widgets).
4. **Key management and backups.** `CARDAFIN_SECRET_KEY` is an environment variable: move it to
   the host's secret manager or a KMS (the `SecretBox` port is the seam), decide who can read it,
   rehearse changing it. The ID-token signing key belongs in a KMS/HSM that signs without handing
   the key out. Database backups must be taken, encrypted, and **restored for real, with the
   key**, before they are relied on.
5. **An incident plan**: who is called, how sessions and website tokens are revoked for everyone,
   how sending is switched off (`CARDAFIN_MAINNET_SENDING`), how people are told, where the logs
   are and that their redaction has been checked on real traffic. Alerts on `secretsUnreadable`,
   mailer failures and 5xx.
6. **A bug bounty**, or at least `SECURITY.md` with a contact and a promise, before the first
   person who is not a friend is invited.
7. **Operations**: a WAF or proxy-level rate limit in front (the limits here are per route, per
   profile and per address, not a defence against a flood); dependency updates on a schedule
   (the `@effect/platform` advisory; nodemailer 11); SPF, DKIM and DMARC for the sending domain,
   since sign-in codes — and now the second step of a hardware wallet's sign-in — are only as
   safe as the inbox; a decision on HSTS `includeSubDomains`.
8. **The "Still open" table above**, and the front-end changes below: until the window reads
   the new fields, some of the wallet's protections are in the logic but not in sight.

## For the front end

The rules, and the places that must change. Everything else in `web/` was read and, where it
could be driven, opened in headless Chromium under the new policy.

**Rules**

1. No `style=""`, no `<style>`, no inline `<script>`, no `on…=""` in any served HTML — and none
   in any string handed to `innerHTML` / `insertAdjacentHTML`.
2. Never `setAttribute('style', …)`, on HTML or SVG elements. That includes the generic SVG
   builders that copy an attribute object with `setAttribute` in a loop: do not pass them a
   `style` key (use `stroke`/`fill` attributes, a class, or set `node.style.…` afterwards).
3. Never `document.createElement('style')`. Styles live in `.css` files; a value known only at
   run time is a custom property (`el.style.setProperty('--x', v)`) or a direct `el.style.…`.
4. Fine: classes; `h(…, { style: {…} })` and `h(…, { style: '…' })` (kit applies both through the
   CSSOM, custom properties included); `el.style.x = …`; `el.style.cssText`; `Object.assign(el.style, …)`
   (not for `--custom` names: use `setProperty`); `hidden`; SVG presentation attributes;
   `el.animate`.
5. Everything loads from this origin: no CDN, no external font, image or script; images may be
   `data:` (not `blob:`); `fetch` only to this origin; no frames of other sites; forms post
   nowhere else.
6. A page is never in a frame and shares no window group with another site
   (`Cross-Origin-Opener-Policy: same-origin`): do not design a flow around `window.opener`.
   Camera, microphone, geolocation, payment and USB are off by policy; a QR scanner would need
   the policy changed first.
7. State-changing calls are `fetch` POSTs with `Content-Type: application/json` to this origin.
   Nothing else is accepted.
8. A wallet proof's `domain` must be `location.host`, exactly. Anything else is 401
   `WRONG_DOMAIN`.
9. Expect `429 RATE_LIMITED` (with `Retry-After`) from more routes than before, and expect a
   sign-in to end the session that was there before it.
10. The same rules hold inside the widget frames (`web/embed/*`), whose policy is stricter still
    (`default-src 'none'`: only what is listed loads).

**Places**

| File:line | What | Do |
|---|---|---|
| `web/pages/wallets.mjs:213` (builder at `:203`) | `make('path', { …, style: \`stroke:${s.colour}\` })` — the builder sets every key with `setAttribute`, so this is a blocked inline style: the graph's lines lose their colours. | Pass `stroke: s.colour` (a presentation attribute; CSS `.ln { stroke: … }` would override it, so drop that rule or use `n.style.stroke = s.colour` after creating the node). |
| `web/kit.mjs:390` (`chart`), `web/shell.mjs:47` and `:50` (`svg`), `web/pages/contracts-stage.mjs:15` (`s`), `web/pages/home.mjs:111` (`make`) | The same kind of builder. None is passed a `style` key today. | Keep it that way (rule 2), or make each builder route a `style` key to `node.style.cssText`. |
| `web/widgets.js:156` | `document.createElement('style')` inside the tag's shadow root. It runs on the *other* website's page, under that site's policy: on a site with a strict `style-src` the rule is dropped (the frame still works; the tag loses `display:block` and its max width). | Use a constructed stylesheet (`new CSSStyleSheet()`, `shadowRoot.adoptedStyleSheets`) or set the host's styles through `this.style`. |
| `web/inbox.html:9`, `web/inbox.mjs:17` and `:24`; `web/testnet.html:9` and its eight `style=""`; `web/drafts/*` | Development pages in the previous design. Served under a relaxed policy in dev (and `/inbox` with the dev tools). | Nothing now. If any is ever published, it must follow the rules first. |

Not served, so not listed: the previous design's scripts (`manage.mjs`, `explorer.mjs`,
`tokens.mjs`, `send.mjs`, `profile.mjs`, `wallets.mjs`, `person.mjs`, `tracked.mjs`,
`build.html`). Their `el(…, { style: '…' })` helper assigns the property (allowed) rather than
the attribute, for what it is worth.

### From the second pass

**The website (`web/`)**

| Where | What | Do |
|---|---|---|
| Sign-in with a wallet (`web/auth.mjs` `walletSignIn`, the sign-in page's step after it; today `web/signin.mjs` `afterStep` handles only `needs: 'totp'`) | `POST /v1/sessions/wallet` may answer `200 { signedIn: false, needs: "email-code", ticket, expiresAt, sentTo }` (a hardware wallet that signed only a hash). | Show a code step: heading "Check your email", text "Your wallet signed in without showing you the message, so we sent a code to {sentTo}. Enter it to finish." A 6-digit field, "Sign in", and "Start again". Send `POST /v1/sessions/wallet/code { ticket, code }`; `200 { signedIn: true, … }` sets the cookie. `401 INVALID_CODE` with `details.reason`: `wrong-code` → "That code is not right."; `too-many-attempts`, `expired`, `used` → "That sign-in ran out. Start again." (back to the wallet button). `needs: "totp"` from the same call goes to the existing authenticator step unchanged. |
| The same call | `401 INVALID_SIGNATURE`, `details.reason: "hashed-needs-email"` | Say: "This wallet signs without showing you the message, so it cannot sign in on its own. Sign in with your email, then add the wallet on your profile." and put the email field in focus. |
| Send, to an email (`POST /v1/accounts/send/quote` with `to: { email }`) | May answer `200 { status: "emailed", to: { label, via: "email" }, message }` instead of a quote (`status: "open"`). No `id`, no `txHex`: nothing to sign. | Branch on `status`. For `"emailed"` show, in place of the review step: the `message` exactly ("We will email them. They get the money when they open cardafin."), the address, and "Done". No wallet prompt, no "sent" receipt, nothing added to activity. `429 RATE_LIMITED` with reason `invitations-today`: "You have sent many invitations today. Try again tomorrow." |
| A page at `/invitations/stop?token=…` (new; linked from every invitation email) | The token is in the query. Opening the page must change nothing (mail scanners open links). | Heading "Stop invitations to this address?", text "cardafin will not email this address again when someone invites it. People you already know can still pay you.", a button "Stop invitations" that sends `POST /v1/accounts/book/invitations/stop { token }` (works signed out), then "Done. No more invitations will be sent to this address." Always the same result text: the server answers the same for any token. |
| Address book or settings | New: `POST /v1/accounts/book/invitations/stop {}` (signed in: all my emails) and `POST …/invitations/allow {}`. | A switch "Let people invite me by email". |
| A person's row (address book, activity, a received payment) and settings | New: `GET /v1/accounts/blocked`, `POST /v1/accounts/blocked { username }`, `POST /v1/accounts/blocked/remove { username }`. | "Block @name" with the confirmation "They will not be able to pay you, get an address of yours, or invite you. They are not told." and a "Blocked people" list with "Unblock". |
| Send, to a username | New refusals: `400` reason `not-accepted` "this person does not accept payments from you"; `429` reasons `pair-quotes`, `own-open`. A second quote to the same person replaces the first and may return **the same `id`**. | Show the messages as they come. Do not keep two quotes to one person alive: after re-quoting, drop the old `txHex`. |
| Send, submit (`POST /v1/accounts/send/submit`) | Submitting twice now returns the same `{ txHash }` instead of an error; `409 CONFLICT` reason `retry` or `submitting` is possible. | Treat a repeated `200` as success. On `retry`: "The network did not take it. Try once more."; on `submitting`: wait a moment and ask again. |
| Public profile page | `GET /v1/profiles/public` is `404` for someone who turned "find me by username" off (to everyone but themselves). | Nothing new: the existing not-found state. |

**The Web Wallet's window and popup (`extension/ui/`)**

| Where | Do |
|---|---|
| `ui/approve.js`, the yes button (`#approve`) | Create it `disabled`; enable it `request.view.readyAfterMs` (600) ms after it is drawn **and** once the window has focus; restart on every redraw, including after an unlock. Leave `#reject` live. In `answer()`, treat error code `TOO_SOON` like `LOCKED`: redraw the request, do not show "This request is over". |
| `ui/approve.js`, rows | A row with `collateral: true` ("Collateral at risk") is drawn apart from "You pay", with `view.collateralAtRisk.wording` under it, e.g. "If the contract fails, you lose ₳5.00. If it works, you keep it." |
| `ui/approve.js`, the keys box (line 85 today) | `checked: v.shareKeys.checked` (now `false`), not `checked: true`. |
| `ui/approve.js`, token lines | When `l.suspicious` is true, a warning style; `l.detail` already says why. |
| `ui/approve.js` and `ui/popup.js`, unlock | If `unlockNotBefore` is set, disable Unlock until then; error code `TOO_MANY_TRIES` carries the sentence to show. |
| `ui/popup.js`, adding the first wallet (create, import, the ten test wallets) | When `state.passwordRequired` is true, collect "Password" and "Password again" first (hint "At least 8 characters"; "It locks every key in this wallet. There is no way to reset it: if you forget it, only a wallet's 24 words bring that wallet back.") and send it as `password` with `createWallet` / `importWallet` / `addTestWallets`. Remove the text "For test money only: the keys are kept in this browser without a password…" and the no-password branches. Error code `PASSWORD_REQUIRED`: "Set a password first. A wallet's keys are kept only encrypted under it." |
| `ui/popup.js`, a wallet from before | When `state.needsPassword` (or a wallet's `needsPassword`) is true: "Set a password to keep using this wallet. Its key was stored without one, and nothing is signed until it is set." with a button to the set-password form. |
| `ui/popup.js`, lists of sites (lines 246 and 400 today) | Show `site.shown` / `a.shown`; keep the full origin in `title`; drop the end-clipping style. |

**Journeys and tools that drive `extension/` without a password** (they are refused now):
`e2e/people.mjs` (`createWallet`, `addWallet`; used by `e2e/journey.e2e.mjs`,
`e2e/paid-by-username.e2e.mjs`), `e2e/paid-by-username.e2e.mjs` (its direct `importWallet`),
`e2e/devnet-journey.mjs`, `e2e/contracts-devnet-journey.mjs`, `extension/e2e/wallet.e2e.mjs`
(which also expects the old no-password text). Each must set a password first — through the
popup once it has the step, or right after the popup loads with
`chrome.runtime.sendMessage({ type: 'ui', method: 'setPassword', params: { password } })` — and
must read the request (`approval`) and wait 600 ms before approving. The journeys that use
`test-wallet/` (`login`, `web-wallet`, `install`) and those with no extension are not affected.

## After the reality walk (24 December 2026)

Two weeks of ordinary use were pushed through the API and what did not match expectation was
fixed (`src/http/expectations.test.ts` is the list). Nothing above was loosened. What changed
in words or grew tighter:

- **S1** keeps its property and its test; the answer now reads "We emailed them an invitation.
  Nothing has been sent. You can pay them once they accept." (the old words promised money that
  was never held). The amount and note the payer typed are kept with their invitation, for the
  payer's own email only; an invitation still carries nothing its sender wrote.
- **S2**: a blocked sender is now told "@name is not taking payments right now" (reason
  `not-taking-payments`), the same words a paused person's payers get, so a block cannot be told
  from a pause. Someone blocked is no longer offered in search or People.
- **S5**, extended: a hidden name is indistinguishable from a name nobody has on every route
  that takes a username (paying, `pay-address`, blocking, unblocking, adding to and editing
  People, asking for a payment). People who already deal with the person can still pay them.
- **Search** is tighter: strangers from three letters, five at most, filtered before the limit,
  30 looks a minute and 300 an hour per profile.
- **Finding 11** is kept and extended by one case: the payer and note of a payment made here to
  a plain address are told only to the profile that took that very address to share
  (`watch.contract.ts`), never to a watcher.
- **New surface**: payment requests. A request to a name the asker cannot see answers as for a
  name nobody has; one to an email says the same for a member as for nobody and causes no email
  but the address book's invitation; one from a blocked asker is never shown; askers are
  rationed. Reading a request by its link needs no session: the id is 120 random bits.
- A wallet taken off a profile ends the sessions it opened (`revokeByCredential`), as unlinking
  does.
- The dev console has a clock that can be set back (`/dev/clock`). `server.ts`, `hosted.ts` and
  `router.ts` do not contain the route; `expectations.test.ts` checks that.

