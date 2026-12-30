// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Mailer over SMTP, through nodemailer: the production mailer.
//
// Configured by one URL — smtp://user:pass@host:587 (STARTTLS) or
// smtps://user:pass@host:465 (TLS) — and a From address. Like the other
// npm-backed adapters, nothing in the offline suite imports it; it is tested
// against a real SMTP conversation by `npm run test:interop`.

import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";

import type { Mailer, OutgoingEmail } from "../../ports/mailer.ts";
import { headerText, singleRecipient } from "../../services/mail-headers.ts";

export class SmtpMailer implements Mailer {
  readonly #transport: Transporter;
  readonly #from: string;

  constructor(opts: { url: string; from: string }) {
    this.#transport = nodemailer.createTransport(opts.url);
    this.#from = opts.from;
  }

  async send(email: OutgoingEmail): Promise<void> {
    // One recipient, one line of subject: nothing a stranger typed (or minted) becomes a header of its own.
    const to = singleRecipient(email.to);
    if (to === undefined) throw new Error("refused to send: the recipient is not a single email address");
    await this.#transport.sendMail({
      from: this.#from,
      to,
      subject: headerText(email.subject),
      text: email.text,
      ...(email.html ? { html: email.html } : {}),
    });
  }

  /** Can the server be reached and does it take the login? Rejects with the server's reason. */
  async verify(): Promise<void> {
    await this.#transport.verify();
  }

  close(): void {
    this.#transport.close();
  }
}
