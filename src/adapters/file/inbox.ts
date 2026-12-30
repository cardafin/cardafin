// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A Mailer for a test network with no SMTP server, used only when the
// operator asked for it by name (CARDAFIN_DEV_MAIL=inbox): nothing is sent.
// Each email is appended to a file only the server's own user can read
// (mode 0600), and kept in memory for the /inbox page that
// CARDAFIN_DEV_TOOLS=1 turns on.
//
// It writes nothing to the log. A sign-in email's subject and text are the
// code; a log is copied, shipped and kept in places a code must never be.
// The caller logs that an email was kept, and to whom (masked): no more.
//
// The hosted server refuses to start with this on Mainnet: there, a sign-in
// code must reach a real inbox and nowhere else.

import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";

import type { Mailer, OutgoingEmail } from "../../ports/mailer.ts";
import type { InboxMessage } from "../memory/inbox.ts";
import { TestInbox } from "../memory/inbox.ts";

export type FileInboxOptions = {
  /** Where each email is appended, one JSON object a line. Absent: not written anywhere. */
  file?: string;
  now?: () => number;
};

export class FileInbox implements Mailer {
  readonly #inbox: TestInbox;
  readonly #file: string | undefined;
  readonly #now: () => number;
  #ready: Promise<unknown> | undefined;

  constructor(opts: FileInboxOptions = {}) {
    this.#now = opts.now ?? Date.now;
    this.#inbox = new TestInbox({ now: this.#now });
    this.#file = opts.file;
  }

  async send(email: OutgoingEmail): Promise<void> {
    await this.#inbox.send(email);
    if (this.#file) {
      this.#ready ??= mkdir(path.dirname(this.#file), { recursive: true });
      await this.#ready;
      await appendFile(this.#file, `${JSON.stringify({ at: this.#now(), to: email.to, subject: email.subject, text: email.text })}\n`, { mode: 0o600 });
    }
  }

  /** Newest first: what /inbox shows. */
  list(to?: string): InboxMessage[] {
    return this.#inbox.list(to);
  }

  clear(): void {
    this.#inbox.clear();
  }
}
