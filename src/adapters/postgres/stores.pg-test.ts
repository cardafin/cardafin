// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Every module store contract, on a real Postgres. `npm run test:postgres`.

import { bookStoreContract } from "../../capabilities/accounts/book-store.contract.ts";
import { CONTRACTS_MIGRATIONS } from "../../capabilities/contracts/migrations.ts";
import { contractStoreContract } from "../../capabilities/contracts/store.contract.ts";
import { SqlContractStore } from "../../capabilities/contracts/store.ts";
import { migrate } from "../../services/migrations.ts";
import { paymentStoreContract } from "../../capabilities/accounts/payments-store.contract.ts";
import { requestStoreContract } from "../../capabilities/accounts/requests-store.contract.ts";
import { tokenStoreContract } from "../../capabilities/assets/store.contract.ts";
import { notificationStoreContract } from "../../capabilities/notifications/store.contract.ts";
import { walletStoreContract } from "../../capabilities/accounts/store.contract.ts";
import { profileStoreContract } from "../../capabilities/profiles/store.contract.ts";
import { sessionStoresContract } from "../../capabilities/sessions/store.contract.ts";
import { openTestSchema } from "./testing.ts";

sessionStoresContract("sessions stores on postgres", openTestSchema);
profileStoreContract("profile store on postgres", openTestSchema);
walletStoreContract("wallet store on postgres", openTestSchema);
paymentStoreContract("payment store on postgres", openTestSchema);
requestStoreContract("request store on postgres", openTestSchema);
tokenStoreContract("token store on postgres", openTestSchema);
notificationStoreContract("notification store on postgres", openTestSchema);
bookStoreContract("book store on postgres", openTestSchema);
contractStoreContract("contract store on postgres", async () => {
  const db = await openTestSchema();
  await migrate(db, CONTRACTS_MIGRATIONS);
  return new SqlContractStore(db);
});
