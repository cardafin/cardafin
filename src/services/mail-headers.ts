// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What may become an email header. A subject can carry a token's name (which
// its maker wrote on the chain) or a display name (which a stranger typed);
// a recipient is an address somebody gave. Neither is trusted to be one line.

import { MAX_EMAIL_LENGTH, parseEmail } from "../core/email.ts";

/**
 * Text that is about to become an email header (a subject, a display name):
 * one line, no control characters, no direction overrides, and not long.
 * A line break in it would start a header of the sender's choosing.
 */
export function headerText(input: string, max = 200): string {
  // eslint-disable-next-line no-control-regex
  const flat = input.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]+/g, " ").replace(/ {2,}/g, " ").trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : flat;
}

/**
 * Exactly one address to send to, or undefined: no list, no display name,
 * no line break. What is stored was parsed by `parseEmail`; this is the
 * check at the door of the mailer, whatever the caller did.
 */
export function singleRecipient(to: string): string | undefined {
  const email = to.trim();
  if (email.length > MAX_EMAIL_LENGTH) return undefined;
  const parsed = parseEmail(email);
  return parsed.ok && parsed.value === email.toLowerCase() ? email : undefined;
}
