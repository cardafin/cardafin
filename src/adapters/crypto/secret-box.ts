// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// SecretBox with AES-256-GCM (Node's crypto, nothing else).
//
// A sealed value is text, so it fits the TEXT column the plaintext was in:
//
//   sealed:v1:<key id>:<iv, base64url>:<ciphertext and tag, base64url>
//
// A fresh random 96-bit IV per value; the context (where the value is kept)
// is authenticated with it, so a sealed value moved to another row does not
// open. The key id says which key sealed it: `current` seals, and `current`
// and every key in `old` open — that is how a key is changed.
//
// A key is 32 random bytes, written in base64 (`openssl rand -base64 32`),
// optionally with a name of your own in front: "2026a:<base64>". Without a
// name the id is worked out from the key, so the same key always has the
// same id.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import { fail } from "../../core/errors.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { SecretBox } from "../../ports/secrets.ts";

export type SecretKey = { id: string; key: Buffer };

const PREFIX = "sealed:v1:";
const SEALED = /^sealed:v1:([A-Za-z0-9_-]{1,32}):([A-Za-z0-9_-]{16}):([A-Za-z0-9_-]{22,})$/;
const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/**
 * Read one key as an operator writes it: "<base64>" or "<name>:<base64>"
 * (base64 or base64url, or 64 hex digits). Exactly 32 bytes, and not all one
 * byte: a key of zeros is a placeholder somebody forgot to replace.
 */
export function parseSecretKey(raw: string, variable = "CARDAFIN_SECRET_KEY"): Result<SecretKey> {
  const bad = (message: string) => fail("INVALID_REQUEST", `${variable} ${message}`, { variable });
  const text = raw.trim();
  const colon = text.indexOf(":");
  const name = colon === -1 ? "" : text.slice(0, colon);
  const body = colon === -1 ? text : text.slice(colon + 1);
  if (colon !== -1 && !/^[A-Za-z0-9_-]{1,32}$/.test(name)) return bad("has a key name that is not 1 to 32 letters, digits, - or _");
  let key: Buffer;
  if (/^[0-9a-fA-F]{64}$/.test(body)) key = Buffer.from(body, "hex");
  else if (/^[A-Za-z0-9+/_-]{43}=?$/.test(body)) key = Buffer.from(body.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  else return bad("must be 32 random bytes in base64 (make one with: openssl rand -base64 32)");
  if (key.length !== KEY_BYTES) return bad("must be exactly 32 bytes");
  if (key.every((b) => b === key[0])) return bad("is a placeholder, not a key: make one with: openssl rand -base64 32");
  const id = name !== "" ? name : `k${createHash("sha256").update("cardafin-secret-key-id:").update(key).digest("hex").slice(0, 8)}`;
  return ok({ id, key });
}

/** A new key, as it would be written in the environment. For tests and for the docs' "make one" line. */
export function newSecretKey(): string {
  return randomBytes(KEY_BYTES).toString("base64");
}

export class AesGcmSecretBox implements SecretBox {
  readonly #current: SecretKey;
  readonly #keys = new Map<string, Buffer>();

  /** `current` seals; `current` and `old` open. Two keys with one id and different bytes are a mistake and are refused. */
  constructor(current: SecretKey, old: readonly SecretKey[] = []) {
    this.#current = current;
    for (const k of [current, ...old]) {
      const known = this.#keys.get(k.id);
      if (known && !known.equals(k.key)) throw new Error(`two different secret keys are both called "${k.id}"`);
      this.#keys.set(k.id, k.key);
    }
  }

  /** The id of the key that seals now. Not a secret: it is written in front of every sealed value. */
  get keyId(): string {
    return this.#current.id;
  }

  seal(plaintext: string, context: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv("aes-256-gcm", this.#current.key, iv);
    cipher.setAAD(Buffer.from(context, "utf8"));
    const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
    return `${PREFIX}${this.#current.id}:${iv.toString("base64url")}:${body.toString("base64url")}`;
  }

  open(sealed: string, context: string): string {
    const m = SEALED.exec(sealed);
    if (!m) throw new Error("not a sealed value");
    const key = this.#keys.get(m[1]!);
    // The id is not a secret; the key it names is.
    if (!key) throw new Error(`sealed with a key this server does not have ("${m[1]}"): add it to CARDAFIN_SECRET_KEYS_OLD`);
    const body = Buffer.from(m[3]!, "base64url");
    if (body.length < TAG_BYTES) throw new Error("not a sealed value");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(m[2]!, "base64url"), { authTagLength: TAG_BYTES });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(body.subarray(body.length - TAG_BYTES));
    try {
      return Buffer.concat([decipher.update(body.subarray(0, body.length - TAG_BYTES)), decipher.final()]).toString("utf8");
    } catch {
      // Node's own message names the algorithm and nothing useful; never pass ciphertext on in an error.
      throw new Error("a sealed value could not be opened: it was changed, or it belongs somewhere else");
    }
  }

  isSealed(value: string): boolean {
    return SEALED.test(value);
  }

  isCurrent(value: string): boolean {
    return SEALED.exec(value)?.[1] === this.#current.id;
  }
}

/** The box for a configuration: the key that seals and the older ones that still open. */
export function secretBoxFrom(config: { current: SecretKey; old?: readonly SecretKey[] }): AesGcmSecretBox {
  return new AesGcmSecretBox(config.current, config.old ?? []);
}

/**
 * DEVELOPMENT ONLY: the dev console's key. Not a secret and could not be
 * one — it is written here — so what the console seals is only as private
 * as this file. It exists so that the console runs the same sealing code as
 * the hosted server (and its saved database opens again after a restart).
 * The hosted server never uses it: it refuses to start without a key of its own.
 */
export function devSecretBox(): AesGcmSecretBox {
  return new AesGcmSecretBox({ id: "dev", key: createHash("sha256").update("cardafin dev console: not a real key").digest() });
}
