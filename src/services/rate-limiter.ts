// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// RateLimiter in process memory: for tests, and for a router put together
// with no database. The hosted server and the dev console use the SQL one
// (src/adapters/sql/rate-limiter.ts), which survives a restart and is shared
// by every instance; this one does neither, which is why it is not used there.

import type { RateLimiter } from "../ports/limits.ts";

export class MemoryRateLimiter implements RateLimiter {
  readonly #windows = new Map<string, { hits: number; expiresAt: number }>();

  async take(key: string, limit: number, windowMs: number, now: number): Promise<boolean> {
    const open = this.#windows.get(key);
    if (!open || open.expiresAt <= now) {
      // Now and then, so a long-lived process does not keep every key it ever saw.
      if (this.#windows.size > 5000) await this.sweep(now);
      this.#windows.set(key, { hits: 1, expiresAt: now + windowMs });
      return 1 <= limit;
    }
    open.hits += 1;
    return open.hits <= limit;
  }

  async full(key: string, limit: number, now: number): Promise<boolean> {
    const open = this.#windows.get(key);
    return open !== undefined && open.expiresAt > now && open.hits >= limit;
  }

  async sweep(now: number): Promise<number> {
    let removed = 0;
    for (const [key, window] of this.#windows) {
      if (window.expiresAt <= now) {
        this.#windows.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
}
