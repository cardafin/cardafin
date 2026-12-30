// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { requestStoreContract } from "./requests-store.contract.ts";

requestStoreContract("request store on sqlite", async () => new SqliteDatabase(":memory:"));
