// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Secrets the server must be able to read back, sealed before they are
// stored: a callback's signing secret, the ID-token signing key, an
// authenticator app's key. (A secret that only ever needs checking — a
// session token, an API key, a website's secret — is stored as a hash and
// never comes near this.)
//
// The key is the operator's (CARDAFIN_SECRET_KEY), never in the database:
// a copy of the database alone holds nothing usable.
//
// A sealed value says which key sealed it, so the key can be changed: the
// new key seals, the old ones still open, and what the old ones sealed is
// sealed again at start.

export interface SecretBox {
  /**
   * Seal `plaintext`. `context` names where it is kept ("apps_clients.webhook_secret:cfw_…"):
   * a sealed value opens only with the context it was sealed with, so one row's secret
   * cannot be moved to another row.
   */
  seal(plaintext: string, context: string): string;
  /** The plaintext. Throws if the value was changed, the context differs, or no key here sealed it. */
  open(sealed: string, context: string): string;
  /** Does this look like something `seal` made (by any key)? */
  isSealed(value: string): boolean;
  /** Was it sealed by the key that seals now? False for plaintext and for an older key's work. */
  isCurrent(value: string): boolean;
}
