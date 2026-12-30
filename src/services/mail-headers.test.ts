// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { maskEmail, parseEmail } from "../core/email.ts";
import { headerText, singleRecipient } from "./mail-headers.ts";

test("text that becomes an email header is one line, with nothing a mail server would read as a new header", () => {
  assert.equal(headerText("You received ₳42.44 from @nadia"), "You received ₳42.44 from @nadia");
  // A token named by a stranger, on the chain.
  assert.equal(headerText("STAR\r\nBcc: everyone@example.com"), "STAR Bcc: everyone@example.com");
  assert.equal(headerText("a\nb\rc\td\u0000e f g"), "a b c d e f g");
  assert.equal(headerText("‮evil‬ name﻿"), "evil name".replace("evil", "evil"), "direction overrides are dropped");
  assert.equal(/[\r\n\u0000-\u001f‪-‮⁦-⁩]/.test(headerText("x‮y⁦z\r\n")), false);
  assert.equal(headerText("  spaced   out  "), "spaced out");
  assert.equal([...headerText("x".repeat(500))].length, 200);
  assert.equal(headerText("🎉".repeat(60), 40), `${"🎉".repeat(39)}…`, "counted in characters, not halves of one");
  assert.equal(headerText(""), "");
});

test("mail goes to exactly one address, or not at all", () => {
  assert.equal(singleRecipient("ajay@example.com"), "ajay@example.com");
  assert.equal(singleRecipient(" ajay@example.com "), "ajay@example.com");
  for (const bad of ["", "a@example.com, b@example.com", "a@example.com\r\nBcc: b@example.com", "Ajay <ajay@example.com>", "a@example.com;b@example.com", "a@b", "a b@example.com", `${"x".repeat(250)}@example.com`, "a@example.com\u0000"]) {
    assert.equal(singleRecipient(bad), undefined, JSON.stringify(bad));
  }
});

test("an address is checked and masked the same as ever", () => {
  assert.deepEqual(parseEmail(" Ajay@Example.COM "), { ok: true, value: "ajay@example.com" });
  assert.equal(parseEmail("a@example.com\nBcc: b@example.com").ok, false);
  assert.equal(maskEmail("ajay@example.com"), "aj…@example.com");
});
