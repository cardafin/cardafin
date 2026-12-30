// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Mainnet is read-only: cardafin shows real money before it moves any.
//
// On Mainnet, unless the operator has set
// CARDAFIN_MAINNET_SENDING=I_UNDERSTAND_REAL_FUNDS, every route that builds
// or submits a transaction is refused with 403 MAINNET_READ_ONLY. That is
// decided here, in one place, twice over:
//
//   1. The router refuses the routes named below — and any route whose
//      capability marked it `sends: true` — before it reads the body. This
//      is the clear answer a page can show.
//   2. The chain ports handed to every capability have no way to submit
//      (`withoutSending`): a route nobody thought to name here still cannot
//      put a transaction on chain, because the only door is shut.
//
// read-only.test.ts walks every registered route and holds both to it: a
// new POST route in a module that can build or submit fails the test until
// someone decides which list it belongs on.

import type { ChainPorts } from "../capabilities/types.ts";
import { fail } from "../core/errors.ts";

export const MAINNET_READ_ONLY = "MAINNET_READ_ONLY";

export const MAINNET_READ_ONLY_MESSAGE =
  "cardafin on Mainnet is read-only for now: it shows your real wallets, and does not build or send transactions. Use your wallet app to send.";

/** Every route that builds or submits a transaction: "<METHOD> <path under /v1>". */
export const SENDING_ROUTES: ReadonlySet<string> = new Set([
  // Paying and moving: the quote is the transaction, built; submit puts it on chain.
  "POST /accounts/send/quote",
  "POST /accounts/send/submit",
  "POST /accounts/move",
  // Delegating is a certificate, which is a transaction; so are taking rewards and stopping.
  "POST /accounts/delegation",
  "POST /accounts/stake",
  // Minting and burning.
  "POST /assets/mint",
  "POST /assets/burn",
  "POST /assets/submit",
  // Contracts, "use it": opening one and acting on one lock and move funds.
  "POST /contracts/open",
  "POST /contracts/act",
  // The older machine surface (a server-held wallet). The hosted server does not mount it at all.
  "POST /tx/send-ada",
  "POST /tx/send-tokens",
  "POST /tx/mint",
  "POST /policies",
  "POST /wallet/restore",
]);

/**
 * POST routes of the modules that can build or submit, looked at and found
 * to do neither: they change what cardafin remembers, not what is on chain.
 * Only read-only.test.ts reads this; it is here, next to the other list, so
 * the decision for a new route is made in one file.
 */
export const NOT_SENDING_ROUTES: ReadonlySet<string> = new Set([
  "POST /accounts/wallets/connect",
  "POST /accounts/keys",
  "POST /accounts/stake-accounts",
  "POST /accounts/stake-accounts/activate",
  "POST /accounts/stake-accounts/forget-key",
  "POST /accounts/stake-accounts/remove",
  "POST /accounts/wallet/rename",
  "POST /accounts/wallet/kind",
  "POST /accounts/wallet/mode",
  "POST /accounts/settings",
  "POST /accounts/receiving",
  // Hands out an address to be paid on. Receiving is not sending.
  "POST /accounts/receiving/address",
  "POST /accounts/pay-address",
  // Drops a quote that was never signed.
  "POST /accounts/send/cancel",
  "POST /accounts/book/people",
  "POST /accounts/book/people/update",
  "POST /accounts/book/people/remove",
  "POST /accounts/book/labels",
  "POST /accounts/book/labels/update",
  "POST /accounts/book/labels/remove",
  "POST /accounts/book/invitations",
  "POST /accounts/book/invitations/renew",
  "POST /accounts/book/invitations/cancel",
  "POST /accounts/book/invitations/accept",
  "POST /accounts/book/invitations/decline",
  "POST /accounts/book/invitations/stop",
  "POST /accounts/book/invitations/allow",
  "POST /accounts/blocked",
  "POST /accounts/blocked/remove",
  // Taking a wallet off a profile, pausing payments to a name, and payment requests are rows in the database:
  // no transaction is built or sent by any of them (paying a request is /accounts/send/quote, above).
  "POST /accounts/wallet/stop-payments",
  "POST /accounts/receiving/pause",
  "POST /accounts/requests",
  "POST /accounts/requests/decline",
  "POST /accounts/requests/cancel",
  "POST /assets/cancel",
  "POST /assets/details",
  "POST /assets/shelf",
  // Runs a contract kind against made-up players, in memory.
  "POST /contracts/simulate",
  "POST /contracts/seen",
]);

/** Is this route one that builds or submits? `path` is under /v1, as a capability declares it. */
export function isSendingRoute(method: string, path: string, flagged = false): boolean {
  return flagged || SENDING_ROUTES.has(`${method} ${path}`);
}

/**
 * The chain as a read-only server may use it: everything that reads, and
 * nothing that writes. `submitter` stays (modules ask it for the current
 * slot) but refuses every transaction; `delegator` is gone.
 */
export function withoutSending(chain: ChainPorts): ChainPorts {
  const { delegator: _delegator, submitter, ...reads } = chain;
  return {
    ...reads,
    ...(submitter
      ? {
          submitter: {
            currentSlot: () => submitter.currentSlot(),
            submitTx: async () => fail("MAINNET_NOT_CONFIRMED", `${MAINNET_READ_ONLY}: ${MAINNET_READ_ONLY_MESSAGE}`, { reason: MAINNET_READ_ONLY }),
          },
        }
      : {}),
  };
}
