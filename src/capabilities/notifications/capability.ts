// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// notifications: hearing about a payment. The watcher (watcher.ts) looks at
// every address of every wallet and records each payment once; this module
// keeps how each profile wants to be told, and tells them. See README.md.

import type { CapabilityModule } from "../types.ts";
import { NOTIFICATIONS_MIGRATIONS } from "./migrations.ts";
import { notificationsRoutes } from "./routes.ts";

export { onPayment, paymentHub } from "./hook.ts";

export const notificationsCapability: CapabilityModule = {
  name: "notifications",
  summary: "Payment notifications: every address of every wallet is watched, and a payment is reported once — in the app, by email, and to subscribers.",
  routes: (ctx) => notificationsRoutes(ctx),
  migrations: NOTIFICATIONS_MIGRATIONS,
};
