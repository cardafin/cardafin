// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import { SqliteDatabase } from "../../adapters/sqlite/database.ts";
import { bookStoreContract } from "./book-store.contract.ts";

bookStoreContract("book store on sqlite", async () => new SqliteDatabase(":memory:"));
