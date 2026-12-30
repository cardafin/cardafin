// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Counting how often something happened lately, as a port: sign-in codes
// asked for, wrong passwords, wrong API keys, requests from one address.
//
// It is a port because the count must outlive the process and be the same
// on every instance: a limit kept in one process's memory is reset by a
// restart and multiplied by the number of servers. The SQL adapter
// (src/adapters/sql/rate-limiter.ts) keeps it in the database; the in-memory
// one (src/services/rate-limiter.ts) is for tests and for a router built
// with no database at all.
//
// A fixed window per key: the first hit opens a window of `windowMs`, hits
// are counted until it closes, and the next hit after that opens a new one.

export interface RateLimiter {
  /**
   * Count one hit against `key`. True if it is within the limit; false if
   * the key already had `limit` hits in its current window. One atomic step:
   * however many callers race, at most `limit` of them get true per window.
   */
  take(key: string, limit: number, windowMs: number, now: number): Promise<boolean>;
  /** True while `key` is at its limit. Counts nothing. */
  full(key: string, limit: number, now: number): Promise<boolean>;
  /** Forget every window that closed before `now`. Returns how many. */
  sweep(now: number): Promise<number>;
}
