// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The rate limiter on a real Postgres: `npm run test:postgres`.

import { migrate } from "../../services/migrations.ts";
import { openTestSchema } from "../postgres/testing.ts";
import { rateLimiterContract } from "./rate-limiter.contract.ts";
import { RATE_LIMIT_MIGRATIONS, SqlRateLimiter } from "./rate-limiter.ts";

rateLimiterContract("rate limiter on postgres", async () => {
  const db = await openTestSchema();
  await migrate(db, RATE_LIMIT_MIGRATIONS);
  return { limits: new SqlRateLimiter(db), close: () => db.close() };
});
