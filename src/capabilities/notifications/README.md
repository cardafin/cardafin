# notifications

Hearing about a payment. cardafin watches **every address of every account of every wallet**
on a profile, not one address, and when money arrives it

1. records the payment, once per transaction per profile (`notify_events`, key `(owner_id, tx_hash)`);
2. shows it in the app (`GET /v1/accounts/notifications` includes it; `GET /v1/notifications/events` is the same list on its own);
3. emails the profile's email, if the person wants that: "You received ₳42.44 from @nadia in web wallet 2 /0", with the receipt link;
4. tells whoever subscribed in this process (`onPayment`): the Websites area turns it into webhooks.

It is reported twice, with the same id: `seen` when the transaction is first found in a block,
`confirmed` once `CARDAFIN_CONFIRMATIONS` blocks are on top of it. The email goes at `seen`.

## Subscribing

```ts
import { onPayment } from "../notifications/hook.ts";        // from the composition root
const stop = onPayment((event) => { /* PaymentEvent, src/ports/payment-events.ts */ });

ctx.paymentFeed?.onPayment((event) => { … });                // from another capability: the same hub, as a port
```

The event type is `PaymentEvent` in `src/ports/payment-events.ts`: a contract — fields are added, never
renamed. `event.id` (`<tx hash>:<profile id>`) is the same for both phases: de-duplicate on `id` + `phase`.
`event.quiet` is true when the person's own settings say not to tell *them*; listeners still hear it.
Listeners are not awaited beyond a moment, and one that throws is logged and skipped.

## Routes

| | |
|---|---|
| `GET /v1/notifications/settings` | `{ settings: { email, minLovelace, wallets }, emailTo, watching, canEmail }` |
| `POST /v1/notifications/settings` | any of `email` (true/false), `minLovelace` (a string), `wallets` (`"all"` or wallet ids) |
| `GET /v1/notifications/events?since=` | the payments recorded for you, newest first, and a cursor |

Settings, per profile: emails on or off (on by default), a minimum amount (ADA-only payments under it are
not mentioned; a payment carrying a token always is), and which wallets to tell about (all by default).
The settings block for the Profile page is `web/notify-settings.mjs`: `notifySettings(app)` → an element.

## The watcher (`watcher.ts`)

Started by `src/http/server.ts` and by the dev server. Per round, per stake account:

- **base addresses** — every address carrying the account's stake key, at any index, found by one
  question about the stake address (`AccountReader.getStakeUtxos` where the reader has it; otherwise
  `getAccountAddresses` + `getUtxosBatch`). New addresses the wallet starts using are covered without
  anything being told;
- **enterprise addresses** (no stake key; the one-time inbox addresses are these) — derived from the
  account key by the accounts module, as far as the account is tracked and as far as inbox addresses
  were handed out. Those handed out in the last day and those holding coins are looked at every round,
  the rest a few a round in turn (`apartPerRound`), all of them the first time;
- a transaction not seen before is read once (`ChainExplorer.txDetail`): who paid, which block. If any
  input belongs to the same profile it is their own change or a move between their accounts — not a payment.

The **cursor** (`notify_cursors`) is the set of transactions that held coins on the account when it was
last looked at. The first look at an account is the baseline for everything that was there before the
account came onto the profile, so linking a wallet never reports its history. What arrived after that
moment and before the first look (up to half a minute on a real network) is told: at the first look each
transaction with coins there is asked its time once (`WatchedAccount.since`; at most `FIRST_LOOK_MAX`
transactions, and only within `FIRST_LOOK_WINDOW_MS`, a day, of the account being added). After a restart the worker reads the cursor back; a payment made while it was down is found on
the next round, and one already recorded cannot be recorded again (the row's key), nor emailed again
(`claimEmail` gives the right to send to one caller, once).

Pace: accounts are looked at one after another, so the watcher never asks faster than the chain reader's
limiter allows. An idle account is looked at less often, up to `maxIdleMs`; one that received, or expects
to, every `intervalMs`. On the Dev network (in memory) everything is looked at every second.

What it does not do: it does not see a payment that arrives and is spent again between two looks, and a
payment to an enterprise address that was never handed out can take a few rounds to be noticed.

## Done when

node --experimental-strip-types --disable-warning=ExperimentalWarning --test 'src/capabilities/notifications/*.test.ts'
npm run test:postgres
