// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { notificationStoreContract } from "./store.contract.ts";

notificationStoreContract("notification store on sqlite", async () => new SqliteDatabase(":memory:"));
