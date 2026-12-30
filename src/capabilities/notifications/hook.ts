// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Where the rest of this process hears about payments.
//
//   const stop = onPayment((event) => { … });     // `onPayment`, exported below
//
// A module that may not import this folder (one capability never imports
// another) gets the same thing as a port: `ctx.paymentFeed.onPayment(…)`.
//
// Listeners are called in the order they subscribed, each on its own: one
// that throws, or whose promise rejects, is logged and does not stop the
// others or the watcher. They are not awaited — a slow listener must not
// hold up the next payment — so a listener that must not lose an event
// should write it down before doing anything slow.

import type { Logger } from "../../ports/logger.ts";
import type { PaymentEvent, PaymentFeed, PaymentListener } from "../../ports/payment-events.ts";

export class PaymentHub implements PaymentFeed {
  readonly #listeners = new Set<PaymentListener>();
  #log: Logger | undefined;

  /** Where a listener's failure is reported. */
  useLogger(log: Logger): void {
    this.#log = log;
  }

  onPayment(listener: PaymentListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get listeners(): number {
    return this.#listeners.size;
  }

  /** Tell everyone. Resolves when every listener has returned or failed (the watcher does not wait for it; tests do). */
  async emit(event: PaymentEvent): Promise<void> {
    await Promise.all(
      [...this.#listeners].map(async (listener) => {
        try {
          await listener(event);
        } catch (error) {
          this.#log?.warn("a payment listener failed", { event: event.id, phase: event.phase, reason: error instanceof Error ? error.message : String(error) });
        }
      }),
    );
  }
}

/** The process's one hub: the watcher emits here, and `onPayment` subscribes here. */
export const paymentHub = new PaymentHub();

/** Call `listener` for every payment event from now on. Returns how to stop. */
export function onPayment(listener: PaymentListener): () => void {
  return paymentHub.onPayment(listener);
}
