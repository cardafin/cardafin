// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The websites store on a real Postgres: `npm run test:postgres`.

import { openTestSchema } from "../../adapters/postgres/testing.ts";
import { appsStoreContract } from "./store.contract.ts";

appsStoreContract("websites store on postgres", openTestSchema);
