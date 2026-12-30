// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { txHash } from "../core/tx.ts";
import { badSignaturesOf } from "./witnesses.ts";

test("a witness is checked against the body it claims to sign: one over another transaction, or made up, is counted bad", async () => {
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const pair = generateKeyPairSync("ed25519");
  const vkey = Buffer.from((pair.publicKey.export({ format: "jwk" }) as { x: string }).x, "base64url").toString("hex");
  const signOver = (hashHex: string) => sign(null, Buffer.from(hashHex, "hex"), pair.privateKey).toString("hex");
  const body = Uint8Array.from([0xa1, 0x02, 0x1a, 0x00, 0x02, 0x9f, 0x05]); // { 2: 171781 }: any bytes do, it is the hash that is signed
  const otherBody = Uint8Array.from([0xa1, 0x02, 0x1a, 0x00, 0x02, 0x9f, 0x06]);

  const good = { vkey, signature: signOver(txHash(body)) };
  assert.equal(badSignaturesOf(body, [good]), 0);
  assert.equal(badSignaturesOf(body, []), 0, "nothing to check is nothing bad (missing signers are another check)");
  // The same signature on a body that differs by one byte: the amount was changed after signing.
  assert.equal(badSignaturesOf(otherBody, [good]), 1);
  // Signed over something else entirely, zeroes, and another key's signature under this key.
  assert.equal(badSignaturesOf(body, [{ vkey, signature: signOver(txHash(otherBody)) }]), 1);
  assert.equal(badSignaturesOf(body, [{ vkey, signature: "00".repeat(64) }]), 1);
  const stranger = generateKeyPairSync("ed25519");
  assert.equal(badSignaturesOf(body, [{ vkey, signature: sign(null, Buffer.from(txHash(body), "hex"), stranger.privateKey).toString("hex") }]), 1);
  assert.equal(badSignaturesOf(body, [good, { vkey: "ab".repeat(32), signature: "cd".repeat(64) }, { vkey: "zz", signature: "zz" }]), 2, "each is counted; nonsense is bad, not a crash");
});
