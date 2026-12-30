// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The six, in the order the page shows them.

import type { Kind } from "../kind.ts";
import { auction } from "./auction.ts";
import { borrow } from "./borrow.ts";
import { overtime } from "./overtime.ts";
import { parts } from "./parts.ts";
import { sell } from "./sell.ts";
import { deadSwitch } from "./switch.ts";

export const KINDS: readonly Kind[] = [sell, parts, overtime, borrow, deadSwitch, auction] as unknown as readonly Kind[];

export const kindById = (id: string): Kind | undefined => KINDS.find((k) => k.id === id);
