// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Who may see that a person is on cardafin, by their username.
//
// "Find me by username" off means: never in search, no public profile, and
// to a stranger every answer about that name is the answer for a name nobody
// has. It does not cut off the people the person already deals with:
//
//   * anyone with a payment between the two of them, either way;
//   * anyone the hidden person keeps in their own People.
//
// Those can still pay them by @name, add them, block them. One rule, used by
// paying, the address book, blocking and payment requests alike, so no route
// can be used to tell a hidden name from one that does not exist.

import type { SqlBookStore } from "./book-store.ts";
import type { SqlPaymentStore } from "./payments-store.ts";

export async function visibleTo(stores: { payments: SqlPaymentStore; book?: SqlBookStore | undefined }, viewerId: string, personId: string): Promise<boolean> {
  if (viewerId === personId) return true;
  // The same statements whether or not the person is hidden: the time an answer takes says nothing.
  const [settings, paid, kept] = await Promise.all([
    stores.payments.settings(personId),
    stores.payments.paidEitherWay(viewerId, personId),
    stores.book ? stores.book.contact(personId, viewerId) : Promise.resolve(undefined),
  ]);
  return settings.findByUsername || paid || kept?.status === "saved";
}

/** What a payer is told when a person is not taking their payment: paused, or the payer is blocked. The same words. */
export const notTaking = (label: string): string => `${label} is not taking payments right now`;
