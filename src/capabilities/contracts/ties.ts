// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The `ContractTies` port, for the module that knows a person's wallets:
// which open contracts a wallet is part of (asked before it is taken off a
// profile), and the steps of contracts the network never sees (so History
// shows them). The composition root builds it; nobody else imports this.

import type { Network } from "../../core/network.ts";
import type { AssetInfoReader } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { SqlDatabase } from "../../ports/database.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { ContractStep, ContractTies, TiedContract } from "../../ports/ties.ts";
import { ContractsService } from "./service.ts";
import { SqlContractStore } from "./store.ts";

export class ContractsTies implements ContractTies {
  readonly #service: ContractsService;

  constructor(deps: { db: SqlDatabase; network: Network; clock: Clock; standIn: boolean; assets?: AssetInfoReader; people?: Pick<PeopleDirectory, "get"> }) {
    this.#service = new ContractsService({
      network: deps.network,
      clock: deps.clock,
      store: new SqlContractStore(deps.db),
      standIn: deps.standIn,
      ...(deps.assets ? { assets: deps.assets } : {}),
      ...(deps.people ? { people: deps.people } : {}),
    });
  }

  openFor(_ownerId: string, stakeAddresses: readonly string[]): Promise<TiedContract[]> {
    return this.#service.openFor(stakeAddresses);
  }

  standInSteps(_ownerId: string, stakeAddresses: readonly string[], limit: number): Promise<ContractStep[]> {
    return this.#service.standInSteps(stakeAddresses, limit);
  }
}
