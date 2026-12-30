# apps

"Sign in with Cardafin" for other websites, a person's own websites with their keys and
callbacks, payment requests, and the embeddable widgets.

## Status

Built. Pages: `/apps` (websites you use), `/apps/yours` and `/apps/yours/<domain>` (your own),
the consent page at `/oauth/authorize`, the pay window `/apps/pay?r=…`, the widget frames under
`/embed/`. An example website that uses all of it: `examples/shop/`.

## Sign in with Cardafin (OpenID Connect)

Authorization-code flow with PKCE (S256 only, required). Scopes: `openid profile email wallet`.

| Endpoint | |
|---|---|
| `GET /.well-known/openid-configuration` | the discovery document |
| `GET /oauth/jwks` | public signing keys |
| `GET /oauth/authorize` | signed out → `/signin?next=…`; else the consent page; a bad request goes back to the website with `error=` |
| `POST /oauth/token` | form-encoded; the website's id and secret by Basic header or in the form; `code`, `redirect_uri`, `code_verifier` |
| `GET /oauth/userinfo` | `Authorization: Bearer cft_…` |

- `sub` is the cardafin account id: stable, never a username (a username can change).
- `profile` → `preferred_username`, `name` (if set), `profile` (the public page). `email` → `email`,
  `email_verified`. `wallet` → `wallet: { stake_address, network, proven_at }` for the wallet the
  person picked on the consent page. Signing in at all requires a profile with a wallet.
- `prove=wallet` on the authorize request (with the `wallet` scope) makes the consent page have
  the chosen wallet sign a fresh `proof-of-holding` challenge; the ID token then carries
  `amr: ["wallet"]` and a `proven_at` of that moment. Without it, `proven_at` is when the wallet
  was linked to the profile (which also took a signature).
- A return address is used only if it equals, character for character, one the owner listed. Until
  the website and its return address are known to be good, nobody is redirected: a page says so.
- A code is 32 random bytes, stored hashed, good for two minutes, once, for the website, return
  address and PKCE challenge it was made for. Shown twice, the access token it bought is deleted.
- ID tokens are RS256, signed with a key pair kept in `apps_signing_keys`: made on first use,
  replaced after 90 days (`AppsService.rotateSigningKey()` does it at once), the old public key
  published for a day more.
- No refresh tokens, no implicit flow, no request objects. `prompt=none` answers
  `login_required` or `interaction_required`: cardafin always shows the consent page.

## Your own websites

A website is its domain (`plotmap.com`; `localhost:8809` for one on your own computer). It gets an
id `cfw_…` and a secret `cfk_…`, stored hashed and shown once. Return addresses must be on that
domain, https (http only on localhost). Setup is finished when somebody has signed in.

**API keys** (`cfa_…`, stored hashed, shown once, revocable) let the website's server call:

| | |
|---|---|
| `GET /api/v1/website` | which website this key is for |
| `GET /api/v1/people/@username` | `{ username, displayName, url }`, or 404 |
| `POST /api/v1/payments` | `{ amount, unit?, note?, reference? }` → a payment request to the website's owner, with `payUrl` |
| `GET /api/v1/payments/<id>` | its status: `open`, `paid`, `confirmed`, `expired` |
| `GET /api/v1/payments?limit=` | the website's own requests, newest first |

**Callbacks**: one URL per website, on its own domain. cardafin POSTs JSON
`{ id, type, created, website, data }` with headers `Cardafin-Event`, `Cardafin-Delivery` and
`Cardafin-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">`, keyed with the
callback's signing secret (`cfh_…`). Anything but a 2xx within 5 seconds is tried again after
30 s, 2 min, 10 min, 1 h and 6 h, then given up. Events: `signin` (somebody signed in),
`payment.received` (a payment for a request was submitted), `payment.confirmed` (its transaction
is in a block), and `ping` (the "Send a test event" button). Redirects are not followed, and a
callback is never sent to a private or loopback address (except on the dev console).

## Payment requests

A request asks for an amount to a @username. It is made by a website's server (API key: always to
the website's owner) or by a pay button (`POST /embed/api/pay`: to the @username on the button).
The person pays in cardafin's own window (`/apps/pay?r=…`) through the ordinary send flow of the
accounts module, so the payee's address stays private as for any payment. The window then names
the payment (`POST /v1/apps/pay/paid`), and the request is marked paid only if cardafin's own
record of that payment (the `PaymentLookup` port) says: submitted, by this person, to that payee,
at least that amount, made after the request, and not counted for another request.

## Widgets

`/widgets.js` defines `<cardafin-pay>`, `<cardafin-contract>`, `<cardafin-token>` and
`<cardafin-signin>`. Each draws a sandboxed iframe on `/embed/<kind>`, sized by `postMessage`, and
reports to the page as DOM events (`cardafin:ready`, `cardafin:pay-opened`, `cardafin:paid`,
`cardafin:confirmed`, `cardafin:signin`, `cardafin:signed-in`, `cardafin:contract-opened`).
Messages are checked both ways: the page accepts only its own frame's window, cardafin's origin
and the channel it made; the frame posts only to the origin it was told and listens to nobody.
Nothing under `/embed` reads the session cookie, so a frame cannot show anything private. Only
`/embed/<kind>` may be framed; a sign-in button only by its own website.

## Routes (cardafin's own pages, under /v1)

| Route | Access | |
|---|---|---|
| `GET /v1/apps/consent?<the authorize query>` | session | what the consent page shows |
| `POST /v1/apps/consent` | session | `{ request, allow, wallet?, proof? }` → `{ redirect }` |
| `GET /v1/apps/used` | session | websites you signed in to, and a count of your own |
| `POST /v1/apps/used/stop` | session | `{ id }`: the permission, its tokens and unused codes go |
| `GET /v1/apps/yours` · `POST` | session | list · `{ address }` → the website and its secret, once |
| `GET /v1/apps/yours/site?domain=` | session | one website: keys, return addresses, callback, API keys |
| `POST /v1/apps/yours/secret` | session | `{ domain }` → a new secret, once |
| `POST /v1/apps/yours/redirects` | session | `{ domain, redirectUris }` |
| `POST /v1/apps/yours/remove` | session | `{ domain }` |
| `POST /v1/apps/yours/keys` · `/keys/revoke` | session | `{ domain, name }` → the key, once · `{ domain, id }` |
| `POST /v1/apps/yours/callback` | session | `{ domain, url, newSecret? }` → the signing secret when new |
| `POST /v1/apps/yours/callback/test` | session | `{ domain }` → the delivery, tried now |
| `GET /v1/apps/yours/deliveries?domain=` | session | the last 30 deliveries |
| `GET /v1/apps/pay?r=` | public | a payment request |
| `POST /v1/apps/pay/paid` | session | `{ request, payment }` |

## Tests

`rules.test.ts`, `crypto.test.ts`, `store.contract.ts` (SQLite here, Postgres in `store.pg-test.ts`),
`sender.test.ts`, and `src/http/apps-flow.test.ts` (the whole sign-in over HTTP with every refusal,
the REST API, payment requests, callbacks with retries, key rotation, the frame headers; it lives
there because it also needs the sessions, profiles and identity modules). In a browser:
`node examples/shop/e2e.mjs --base http://localhost:<port>` against a running dev console.

## Done when

`npm run check` passes with the tests under `src/capabilities/apps/`.

See `../README.md` for the rules every module keeps.
