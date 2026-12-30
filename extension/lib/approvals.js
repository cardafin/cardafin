// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Requests waiting for the person: connect, unlock, account keys, signData,
// signTx. A queue, shown one at a time: the first gets a window
// (`openWindow(id)` -> windowId, which the background implements as
// ui/approve.html?id=…); when it is settled the next one opens.
//
// request(fields, onApprove) returns a promise for what onApprove(answer)
// returns. Approving runs onApprove — it signs, or records the connection —
// and if that throws because the wallet is locked, the error goes back to the
// approve page and the request stays open: the person unlocks there and
// presses again. Any other error ends the request. Rejecting, or closing the
// window, rejects the promise with Declined.
//
// The queue has an end. A page can ask as often as it likes, and every window
// it gets opened is one more thing between the person and what they meant to
// do, so at most MAX_WAITING_PER_ORIGIN requests of one site wait at a time
// and MAX_WAITING in all. One more is refused at once (TooMany), with no
// window. (How often a site may ask at all is lib/service.js `ask`.)

import { fail } from './storage.js';

export class Declined extends Error {
  constructor(message = 'the person declined') {
    super(message);
    this.name = 'Declined';
    this.declined = true;
  }
}

/** How many requests may wait at once: from one site, and in all. */
export const MAX_WAITING_PER_ORIGIN = 3;
export const MAX_WAITING = 10;

/** Refused before it was queued: too many are waiting already. No window was opened. */
export class TooMany extends Error {
  constructor(message = 'too many requests are waiting for an answer') {
    super(message);
    this.name = 'TooMany';
    this.tooMany = true;
  }
}

/** Errors the person can put right in the window: the request waits. */
const RETRY = new Set(['LOCKED', 'BAD_PASSWORD']);

export function createApprovals({ openWindow = async () => undefined, closeWindow = async () => {}, newId = () => globalThis.crypto.randomUUID(), maxWaiting = MAX_WAITING, maxPerOrigin = MAX_WAITING_PER_ORIGIN } = {}) {
  const queue = []; // entries in arrival order; queue[0] is the one showing
  const byId = new Map();

  async function showNext() {
    const head = queue[0];
    if (!head || head.shown) return;
    head.shown = true;
    try {
      head.windowId = await openWindow(head.id);
    } catch {
      settle(head, { error: new Declined('the approval window could not open') });
    }
  }

  function settle(entry, outcome) {
    if (entry.settled) return;
    entry.settled = true;
    byId.delete(entry.id);
    const i = queue.indexOf(entry);
    if (i >= 0) queue.splice(i, 1);
    if ('error' in outcome) entry.reject(outcome.error);
    else entry.resolve(outcome.value);
    if (outcome.close && entry.windowId !== undefined) Promise.resolve(closeWindow(entry.windowId)).catch(() => {});
    void showNext();
  }

  function entryOf(id) {
    const entry = byId.get(id);
    if (!entry) throw fail('NOT_FOUND', 'This request is no longer waiting.');
    return entry;
  }

  /** Is there room for one more request from this origin? */
  const room = (origin) => queue.length < maxWaiting && queue.filter((e) => e.fields.origin === origin).length < maxPerOrigin;

  return {
    room,

    /** Queue a request. Resolves to onApprove's result; rejects with Declined, or with TooMany when the queue is full. */
    request(fields, onApprove) {
      if (!room(fields?.origin)) return Promise.reject(new TooMany());
      const id = newId();
      return new Promise((resolve, reject) => {
        const entry = { fields: structuredClone(fields), id, onApprove, resolve, reject, shown: false, settled: false, busy: false, windowId: undefined };
        queue.push(entry);
        byId.set(id, entry);
        void showNext();
      });
    },

    /** What was asked: the fields the request was queued with, and its id. Never the callback. */
    current(id) {
      return { id, ...structuredClone(entryOf(id).fields) };
    },

    /**
     * The window has just drawn this request's yes button (first paint, or first paint after an
     * unlock): from `at`, a yes counts. Set once per drawing: asking again does not move it.
     */
    painted(id, at, { again = false } = {}) {
      const entry = entryOf(id);
      if (entry.readyAt === undefined || again) entry.readyAt = at;
      return entry.readyAt;
    },

    /** When a yes to this request starts to count; undefined while the window has not drawn it. */
    readyAt(id) {
      return entryOf(id).readyAt;
    },

    /** The person's answer. `answer` is what the window collected (a tick box, say). */
    async resolve(id, { approve, ...answer } = {}) {
      const entry = entryOf(id);
      if (!approve) {
        settle(entry, { error: new Declined(), close: true });
        return {};
      }
      if (entry.busy) throw fail('INVALID', 'This request is already being approved.');
      entry.busy = true;
      try {
        const value = await entry.onApprove(answer);
        settle(entry, { value, close: true });
        return {};
      } catch (error) {
        if (!RETRY.has(error?.code)) settle(entry, { error, close: true });
        throw error;
      } finally {
        entry.busy = false;
      }
    },

    /** The window closed: a reject, unless the request was already settled. */
    windowClosed(windowId) {
      for (const entry of [...queue]) {
        if (entry.windowId === windowId && !entry.busy) settle(entry, { error: new Declined('the approval window was closed') });
      }
    },

    /** Reject everything waiting (the network changed, say). */
    rejectAll(reason = 'cancelled') {
      for (const entry of [...queue]) settle(entry, { error: new Declined(reason), close: true });
    },

    /** Reject everything one site has waiting (it was disconnected). */
    rejectOrigin(origin, reason = 'the site was disconnected') {
      for (const entry of [...queue]) if (entry.fields.origin === origin && !entry.busy) settle(entry, { error: new Declined(reason), close: true });
    },

    /** Where a request stands among those waiting: { position (from 1), total }. The window says "1 of 3" from it. */
    place(id) {
      const entry = entryOf(id);
      return { position: queue.indexOf(entry) + 1, total: queue.length };
    },

    pending: () => queue.map((e) => ({ id: e.id, ...structuredClone(e.fields) })),
  };
}
