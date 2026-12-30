# profiles

The person behind an account: a username, a display name, a currency, and the profile page's view.

An account (sessions) is how someone signs in; a profile is who they are here. This module owns
the `profiles` table and reads the account's sign-in methods through `ports/sessions.ts` —
it never imports sessions or touches its tables.

## Status

Built. Sign up with an email or a wallet → add the other → choose a username → profile page,
at http://localhost:8787/profile.

## What a profile needs

A profile is complete when its account has a verified email, at least one wallet and a
username. `needs` in `GET /v1/profiles/me` names the first of those that is missing, in that
order (`"email"`, `"wallet"`, `"username"`), or is `null`. The website opens the app pages only
when it is `null` (`web/shell.mjs` sends everyone else to `/signin`). `profileNeeds()` in
`service.ts` is the rule.

`currency` is the three-letter code Convert shows money in (`"USD"` until chosen).

## Usernames

The rules are in `core/username.ts` so the browser and the server agree on them:

- 3–30 characters;
- lower-case letters, digits and underscores; starts with a letter; no `__`, no trailing `_`;
- ASCII only, so look-alike letters from other alphabets cannot impersonate anyone;
- case-insensitive: input is lower-cased, `Ajay_George` and `ajay_george` are one name;
- names containing a reserved word (`cardafin`, `administrator`, …) are refused, and so are a
  few short words on their own (`admin`, `root`, `support`, …).

A username is claimed once, then can be changed (`POST /v1/profiles/username/change`); the old one is free again at once — nothing reserves it, so a payer who saved the old name could reach whoever takes it next. Uniqueness is enforced by the
database (`UNIQUE`), so two people claiming one name at the same instant cannot both get it.

## Routes

All but one need a session (a cookie, or `Authorization: Bearer cfs_…` from an app): the whole
profile is only ever shown to its owner. The exception is the public side — username and display
name, what a payer sees anyway.

| Route | What it does |
|---|---|
| `GET /v1/profiles/me` | the profile: username, display name, `needs` (`"email"`, `"wallet"`, `"username"` or `null`), `currency`, emails, wallets, this session |
| `POST /v1/profiles/me` | `{ displayName?, currency? }` — a name of up to 50 characters (`null` or `""` clears it); a currency of three capital letters |
| `GET /v1/profiles/username/check?username=` | `{ username, available, problems, message }` — explains a refusal |
| `POST /v1/profiles/username` | `{ username }` — claim it; 409 if taken or already set |
| `POST /v1/profiles/username/change` | `{ username }` — change a chosen one; 409 if taken |
| `GET /v1/profiles/public?username=` | **public, no session**: `{ username, displayName, memberSince }` — the public profile shown at `/@username`; never emails or wallets; 404 if no one has the username |

## Tests

`store.contract.ts` runs on SQLite (`store.test.ts`) and on Postgres
(`src/adapters/postgres/stores.pg-test.ts`); `service.test.ts` runs against an in-memory
`AccountLinkStore`.

## Done when

`npm run check` passes with the tests you add under
`src/capabilities/profiles/`, and `npm run console:probe` shows every `profiles`
route answering 200 instead of 501.


See `../README.md` for the rules every module keeps.
