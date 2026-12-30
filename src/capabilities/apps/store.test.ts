// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { appsStoreContract } from "./store.contract.ts";

appsStoreContract("websites store on sqlite", async () => new SqliteDatabase(":memory:"));
