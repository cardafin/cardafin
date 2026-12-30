// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The `AccountFunds` port, for other modules: what one of a person's
// accounts can spend, where its change goes, and which of its keys a policy
// can be locked to. The composition root hands it to the assets module,
// which mints with it and never learns how wallets are kept.

import type { Network } from "../../core/network.ts";
import { networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import { inspectTx, paymentKeyHashOf } from "../../core/tx.ts";
import type { AccountFunds, AccountFundsView, AccountLender } from "../../ports/funds.ts";
import type { AccountsDeps } from "./service.ts";
import { AccountsService, addressesFor } from "./service.ts";
import { SqlPaymentStore } from "./payments-store.ts";
import { SqlWalletStore } from "./store.ts";

export class AccountsFunds implements AccountFunds {
  readonly #service: AccountsService;
  readonly #network: Network;
  readonly #clock: AccountsDeps["clock"];
  readonly #payments: SqlPaymentStore;

  constructor(deps: Omit<AccountsDeps, "store" | "payments"> & { db: ConstructorParameters<typeof SqlWalletStore>[0] }) {
    const { db, ...rest } = deps;
    this.#payments = new SqlPaymentStore(db);
    this.#service = new AccountsService({ ...rest, store: new SqlWalletStore(db), payments: this.#payments });
    this.#network = deps.network;
    this.#clock = deps.clock;
  }

  submitted(tx: Uint8Array): void {
    this.#service.pending.noteTx(tx, this.#clock.now());
    // A mint, a contract step: made with cardafin, and History says so. (Not waited for: it is a remark, not a rule.)
    const read = inspectTx(tx);
    if (read.ok) void this.#payments.noteMade(read.value.hash, this.#clock.now()).catch(() => {});
  }

  async walletsOf(ownerId: string): Promise<{ yours: string[]; removed: string[] }> {
    return {
      yours: (await this.#service.yoursRecords(ownerId)).filter((r) => r.status === "active").map((r) => r.rewardAddress),
      removed: (await this.#service.removedWallets(ownerId)).flatMap((w) => w.accounts.map((a) => a.rewardAddress)),
    };
  }

  lendersOf(ownerId: string, rewardAddress: string): Promise<AccountLender[]> {
    return this.#service.lenders(ownerId, rewardAddress);
  }

  async fundsOf(ownerId: string, rewardAddress: string, opts: { changeAddress?: string } = {}): Promise<Result<AccountFundsView>> {
    const spend = await this.#service.spendable(ownerId, rewardAddress, opts);
    if (!spend.ok) return spend;
    const { record, utxos, held, changeAddress, nextReceive } = spend.value;
    const signingKeyHash = record.accountKeyHex
      ? addressesFor(record.accountKeyHex, record.accountIndex ?? 0, networkId(this.#network)).paymentKeyHash("external", 0)
      : (utxos.map((u) => paymentKeyHashOf(u.address)).find((h) => h !== undefined) ?? null);
    return ok({ utxos, held, changeAddress, receiveAddress: nextReceive, signingKeyHash });
  }
}
