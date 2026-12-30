// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { accountsWatchContract } from "./watch.contract.ts";

accountsWatchContract("the payment watcher's view on sqlite", async () => new SqliteDatabase(":memory:"));
