// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// apps: "Sign in with Cardafin" for other websites (cardafin as an OpenID
// Connect provider), a person's own websites with their keys and callbacks,
// payment requests, and the embeddable widgets. See README.md.

import type { CapabilityModule } from "../types.ts";
import { APPS_MIGRATIONS } from "./migrations.ts";
import { appsRoutes } from "./routes.ts";

export const appsCapability: CapabilityModule = {
  name: "apps",
  summary: "Sign in with Cardafin for other websites, your own websites' keys and callbacks, payment requests and widgets.",
  routes: (ctx) => appsRoutes(ctx),
  migrations: APPS_MIGRATIONS,
};
