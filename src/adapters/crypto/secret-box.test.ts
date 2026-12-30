// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { AesGcmSecretBox, devSecretBox, newSecretKey, parseSecretKey } from "./secret-box.ts";

const key = (name?: string) => {
  const parsed = parseSecretKey(`${name ? `${name}:` : ""}${newSecretKey()}`);
  assert.ok(parsed.ok);
  return parsed.value;
};

test("secret box: what is sealed opens again, and is not readable in between", () => {
  const box = new AesGcmSecretBox(key());
  const sealed = box.seal("cfh_a-callback-secret", "apps_clients.webhook_secret:cfw_1");
  assert.match(sealed, /^sealed:v1:k[0-9a-f]{8}:[A-Za-z0-9_-]{16}:[A-Za-z0-9_-]+$/);
  assert.ok(!sealed.includes("cfh_a-callback-secret"));
  assert.equal(box.open(sealed, "apps_clients.webhook_secret:cfw_1"), "cfh_a-callback-secret");
  assert.equal(box.isSealed(sealed), true);
  assert.equal(box.isCurrent(sealed), true);
  assert.equal(box.isSealed("cfh_a-callback-secret"), false);
});

test("secret box: sealing the same thing twice gives two different values (a fresh IV each time)", () => {
  const box = new AesGcmSecretBox(key());
  assert.notEqual(box.seal("same", "ctx"), box.seal("same", "ctx"));
});

test("secret box: empty text, long text and text that is not ASCII all round-trip", () => {
  const box = new AesGcmSecretBox(key());
  for (const text of ["", "x".repeat(10_000), "ключ 🔑 {\"d\":\"…\"}"]) assert.equal(box.open(box.seal(text, "c"), "c"), text);
});

test("secret box: a sealed value does not open in another place", () => {
  const box = new AesGcmSecretBox(key());
  const sealed = box.seal("secret", "apps_clients.webhook_secret:cfw_1");
  assert.throws(() => box.open(sealed, "apps_clients.webhook_secret:cfw_2"), /could not be opened/);
});

test("secret box: a changed value does not open", () => {
  const box = new AesGcmSecretBox(key());
  const sealed = box.seal("secret", "c");
  const parts = sealed.split(":");
  for (const index of [3, 4]) {
    const copy = [...parts];
    const flipped = Buffer.from(copy[index]!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    copy[index] = flipped.toString("base64url");
    assert.throws(() => box.open(copy.join(":"), "c"), /could not be opened/);
  }
  // Cut short: the tag is gone.
  assert.throws(() => box.open(sealed.slice(0, -8), "c"));
  assert.throws(() => box.open("plain text", "c"), /not a sealed value/);
});

test("secret box: another key does not open it, and the error names the key id, never the key", () => {
  const first = key("old1");
  const box = new AesGcmSecretBox(first);
  const sealed = box.seal("secret", "c");
  const other = new AesGcmSecretBox(key("new1"));
  assert.throws(() => other.open(sealed, "c"), /"old1"/);
  // The same id with different bytes: the tag does not match.
  const impostor = new AesGcmSecretBox({ id: "old1", key: randomBytes(32) });
  assert.throws(() => impostor.open(sealed, "c"), /could not be opened/);
});

test("secret box: changing the key — the new one seals, the old one still opens, and old work is not current", () => {
  const old = key("a");
  const next = key("b");
  const before = new AesGcmSecretBox(old).seal("secret", "c");
  const box = new AesGcmSecretBox(next, [old]);
  assert.equal(box.open(before, "c"), "secret");
  assert.equal(box.isSealed(before), true);
  assert.equal(box.isCurrent(before), false);
  const again = box.seal(box.open(before, "c"), "c");
  assert.equal(box.isCurrent(again), true);
  assert.equal(box.keyId, "b");
  // Once everything is sealed again the old key can go.
  assert.equal(new AesGcmSecretBox(next).open(again, "c"), "secret");
});

test("secret box: two different keys under one name are refused", () => {
  assert.throws(() => new AesGcmSecretBox({ id: "a", key: randomBytes(32) }, [{ id: "a", key: randomBytes(32) }]), /both called "a"/);
});

test("parseSecretKey: base64, base64url and hex, with or without a name", () => {
  const bytes = randomBytes(32);
  for (const text of [bytes.toString("base64"), bytes.toString("base64url"), bytes.toString("hex"), ` ${bytes.toString("base64")} `]) {
    const parsed = parseSecretKey(text);
    assert.ok(parsed.ok, text);
    assert.deepEqual(parsed.value.key, bytes);
    assert.match(parsed.value.id, /^k[0-9a-f]{8}$/);
  }
  const named = parseSecretKey(`2026a:${bytes.toString("base64")}`);
  assert.ok(named.ok);
  assert.equal(named.value.id, "2026a");
  // The same key always has the same worked-out id.
  const a = parseSecretKey(bytes.toString("base64"));
  const b = parseSecretKey(bytes.toString("hex"));
  assert.ok(a.ok && b.ok);
  assert.equal(a.value.id, b.value.id);
});

test("parseSecretKey: refuses what is not 32 random bytes, and never repeats the value in the message", () => {
  for (const text of ["", "short", randomBytes(16).toString("base64"), randomBytes(48).toString("base64"), "bad name:" + randomBytes(32).toString("base64"), Buffer.alloc(32).toString("base64"), Buffer.alloc(32, 7).toString("hex")]) {
    const parsed = parseSecretKey(text);
    assert.equal(parsed.ok, false, text);
    if (!parsed.ok && text.length > 8) assert.ok(!parsed.error.message.includes(text));
  }
});

test("the dev console's box works, and says it is the dev key", () => {
  const box = devSecretBox();
  assert.equal(box.keyId, "dev");
  assert.equal(devSecretBox().open(box.seal("x", "c"), "c"), "x");
});
