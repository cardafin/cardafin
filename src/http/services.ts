// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The composition root for the user-facing modules: one database, one
// mailer, and the stores several modules share — built once, migrated, and
// handed to the router as `services`.
//
// This is the one place that knows which module implements which port:
// identity's verifier and challenge store, sessions' account and session
// stores, profiles' people directory, accounts' funds. Modules themselves only ever see the ports.

import { RATE_LIMIT_MIGRATIONS, SqlRateLimiter } from "../adapters/sql/rate-limiter.ts";
import { AccountsFunds } from "../capabilities/accounts/funds.ts";
import { AccountsFindSettings } from "../capabilities/accounts/find-settings.ts";
import { AccountsWatch } from "../capabilities/accounts/watch.ts";
import { ContractsTies } from "../capabilities/contracts/ties.ts";
import { withKeptDetails } from "../capabilities/assets/kept-info.ts";
import { CoseIdentityVerifier } from "../capabilities/identity/verifier.ts";
import { SqlChallengeStore } from "../capabilities/identity/store.ts";
import { paymentHub } from "../capabilities/notifications/hook.ts";
import { SqlNotificationStore, SqlPaymentEventLog } from "../capabilities/notifications/store.ts";
import type { WatcherOptions } from "../capabilities/notifications/watcher.ts";
import { PaymentWatcher } from "../capabilities/notifications/watcher.ts";
import { SqlPeopleDirectory } from "../capabilities/profiles/directory.ts";
import { SqlAppsStore } from "../capabilities/apps/store.ts";
import { SqlTotpStore } from "../capabilities/sessions/factors.ts";
import { SqlAccountLinkStore, SqlSessionStore } from "../capabilities/sessions/stores.ts";
import type { CapabilityContext, CapabilityModule, ChainPorts } from "../capabilities/types.ts";
import type { Network } from "../core/network.ts";
import type { ContractChain } from "../ports/contracts.ts";
import type { SqlDatabase } from "../ports/database.ts";
import type { Clock } from "../ports/clock.ts";
import type { Logger } from "../ports/logger.ts";
import type { Mailer } from "../ports/mailer.ts";
import type { SecretBox } from "../ports/secrets.ts";
import { migrate } from "../services/migrations.ts";
import { SqlPaymentLookup } from "./payment-lookup.ts";
import { systemClock } from "../services/clock.ts";
import { nullLogger } from "../services/logger.ts";

export type UserServices = Omit<CapabilityContext, "network" | "log" | "clock">;

export async function createUserServices(deps: {
  db: SqlDatabase;
  mailer: Mailer;
  capabilities: readonly CapabilityModule[];
  /** What wallet management reads: the test network in development, a real-network adapter in production. */
  chain?: ChainPorts;
  /** The network the chain is on: needed to derive addresses for paying and minting. */
  network?: Network;
  /** What builds and submits contract transactions on a real network. Without it contracts can be read and tried, not made. */
  contracts?: ContractChain;
  now?: number;
  /** DEVELOPMENT ONLY: the one sign-in code every email gets. Never set by the production server. */
  devEmailCode?: string;
  /** Where the payment watcher reports what it does. Default: nowhere. */
  log?: Logger;
  /** This site's own address, for the receipt link in payment emails. */
  siteUrl?: string;
  /** How the payment watcher paces itself: REAL_NETWORK_WATCH unless told (the dev server passes DEV_NETWORK_WATCH). */
  watch?: Partial<WatcherOptions>;
  /**
   * Seals the secrets the server must read back, before they are stored (a callback's signing
   * secret, the ID-token key, an authenticator's key). The hosted server passes one made from
   * CARDAFIN_SECRET_KEY, the dev console its own; a bare test may pass none, and then they are stored as they are.
   */
  secrets?: SecretBox;
  /** The clock the watcher and the funds port read. The system's, unless the dev console hands in its own (which a seed can set back). */
  clock?: Clock;
}): Promise<{ services: UserServices; applied: string[]; watcher?: PaymentWatcher; sealed: { sealed: number; unreadable: number } }> {
  // The limits' table is nobody's module: it comes first, and every module counts in it through the port.
  const applied = await migrate(deps.db, [...RATE_LIMIT_MIGRATIONS, ...deps.capabilities.flatMap((c) => c.migrations ?? [])], deps.now);
  // Secrets stored before sealing began, or sealed by a key that has since been replaced: sealed now, once, at start.
  const sealed = { sealed: 0, unreadable: 0 };
  if (deps.secrets) {
    const has = (name: string): boolean => deps.capabilities.some((c) => c.name === name);
    const stores = [...(has("apps") ? [new SqlAppsStore(deps.db, deps.secrets)] : []), ...(has("sessions") ? [new SqlTotpStore(deps.db, deps.secrets)] : [])];
    // A failure here stops the start: better than serving with secrets half sealed and nobody told.
    const tables: { sealed: number; unreadable: number }[] = [];
    for (const store of stores) tables.push(await store.sealStoredSecrets());
    for (const t of tables) {
      sealed.sealed += t.sealed;
      sealed.unreadable += t.unreadable;
    }
  }
  // In the database, so a challenge is used once across every instance, and one issued here can be answered there.
  const clock = deps.clock ?? systemClock;
  const challenges = new SqlChallengeStore(deps.db);
  const identity = new CoseIdentityVerifier({ store: challenges });
  const accounts = new SqlAccountLinkStore(deps.db);
  const people = new SqlPeopleDirectory(deps.db);
  // Tokens made here are shown as their maker described them, in holdings and in the explorer.
  const chain = deps.chain ? withKeptDetails(deps.chain, deps.db) : undefined;
  // The payment watcher: built here, started by whoever listens (server.ts, the dev server). It is
  // the one place that knows the accounts module answers "which addresses" and notifications records.
  const log = deps.log ?? nullLogger();
  paymentHub.useLogger(log);
  const watcher =
    chain && deps.network
      ? new PaymentWatcher({
          store: new SqlNotificationStore(deps.db),
          chain,
          source: new AccountsWatch({ db: deps.db, links: accounts, network: deps.network, clock }),
          links: accounts,
          people,
          mailer: deps.mailer,
          hub: paymentHub,
          clock,
          log,
          network: deps.network,
          ...(deps.siteUrl ? { siteUrl: deps.siteUrl } : {}),
          ...(deps.watch ? { options: deps.watch } : {}),
        })
      : undefined;
  return {
    applied,
    sealed,
    ...(watcher ? { watcher } : {}),
    services: {
      db: deps.db,
      mailer: deps.mailer,
      limits: new SqlRateLimiter(deps.db),
      ...(deps.secrets ? { secrets: deps.secrets } : {}),
      ...(deps.devEmailCode !== undefined ? { devEmailCode: deps.devEmailCode } : {}),
      challenges,
      identity,
      accounts,
      sessions: new SqlSessionStore(deps.db),
      people,
      // "Find me by username" is a receiving setting: the public profile asks it before it shows anyone.
      ...(deps.capabilities.some((c) => c.name === "accounts") ? { findable: new AccountsFindSettings(deps.db) } : {}),
      payments: new SqlPaymentLookup(deps.db),
      ...(chain ? { chain } : {}),
      ...(deps.contracts ? { contracts: deps.contracts } : {}),
      ...(deps.siteUrl ? { siteUrl: deps.siteUrl } : {}),
      paymentFeed: paymentHub,
      // With a watcher there is one teller of payments: it records, shows and emails.
      ...(watcher && deps.network ? { paymentEvents: new SqlPaymentEventLog(deps.db, deps.network) } : {}),
      ...(deps.chain && deps.network
        ? { funds: new AccountsFunds({ db: deps.db, links: accounts, chain: deps.chain, identity, network: deps.network, clock }) }
        : {}),
      // What hangs on a wallet in the contracts module, for the accounts module (taking a wallet off; History).
      ...(deps.network && deps.capabilities.some((c) => c.name === "contracts")
        ? { contractTies: new ContractsTies({ db: deps.db, network: deps.network, clock, standIn: deps.chain?.delegator !== undefined && deps.network !== "Mainnet", ...(chain ? { assets: chain.assets } : {}), people }) }
        : {}),
      // A payment request is emailed by the same setting as a payment.
      ...(deps.capabilities.some((c) => c.name === "notifications")
        ? { emailPrefs: { wantsEmail: async (accountId: string) => (await new SqlNotificationStore(deps.db).settings(accountId)).email } }
        : {}),
    },
  };
}
