// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import { toMetadatum } from "./metadata.ts";
import type { NativeScript } from "./native-script.ts";
import { decodeAuxiliaryData, encodeAuxiliaryData } from "./tx.ts";
import { cip25Payload, cip68NameOf, cleanTokenDetails, mediaTypeOfDataUri, metadataText, policyTerms, readCip25 } from "./token-meta.ts";

const POLICY = "ab".repeat(28);
const KEY = "cd".repeat(28);
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

test("CIP-25: a collection is one 721 entry per asset under the policy, version 1.0", () => {
  const long = `data:image/svg+xml;base64,${"A".repeat(200)}`;
  const payload = cip25Payload(POLICY, [
    { assetName: "Harbour 01", name: "Harbour 01", description: "First light", image: "ipfs://bafyexamplecid0001" },
    { assetName: "Harbour 02", name: "Harbour 02", image: long, extra: { collection: "Harbour" } },
  ]);
  assert.ok(payload.ok);
  assert.deepEqual(payload.value, {
    [POLICY]: {
      "Harbour 01": { name: "Harbour 01", description: "First light", image: "ipfs://bafyexamplecid0001" },
      "Harbour 02": { collection: "Harbour", name: "Harbour 02", image: long, mediaType: "image/svg+xml" },
    },
    version: "1.0",
  });
});

test("CIP-25: survives the chain — long strings are split on the way in and joined on the way out", () => {
  const long = `data:image/png;base64,${"B".repeat(300)}`;
  const payload = cip25Payload(POLICY, [{ assetName: "One", name: "One", image: long, extra: { decimals: 2 } }]);
  assert.ok(payload.ok);
  const metadatum = toMetadatum(payload.value);
  assert.ok(metadatum.ok);
  const decoded = decodeAuxiliaryData(encodeAuxiliaryData([{ label: 721, value: metadatum.value }]));
  assert.ok(decoded.ok);
  const read = readCip25(decoded.value.get(721), POLICY, hex("One"), "One");
  assert.equal(read?.name, "One");
  assert.equal(read?.image, long);
  assert.equal(read?.mediaType, "image/png");
  assert.equal(read?.fields["decimals"], "2");
  assert.equal(readCip25(decoded.value.get(721), POLICY, hex("Two"), "Two"), null);
  assert.equal(readCip25(decoded.value.get(721), "ef".repeat(28), hex("One"), "One"), null);
});

test("CIP-25: version 2 entries (keyed by hex) are read too; an unsafe picture is dropped", () => {
  const read = readCip25({ [POLICY]: { [hex("Art")]: { name: "Art", image: "javascript:alert(1)" } } }, POLICY, hex("Art"), "Art");
  assert.equal(read?.name, "Art");
  assert.equal(read?.image, null);
});

test("CIP-25: refuses two entries with one name, a name too long, an empty mint", () => {
  assert.equal(cip25Payload(POLICY, [{ assetName: "A", name: "A" }, { assetName: "A", name: "A again" }]).ok, false);
  assert.equal(cip25Payload(POLICY, [{ assetName: "x".repeat(33), name: "x" }]).ok, false);
  assert.equal(cip25Payload(POLICY, []).ok, false);
  assert.equal(cip25Payload("nope", [{ assetName: "A", name: "A" }]).ok, false);
});

test("metadataText and mediaTypeOfDataUri", () => {
  assert.equal(metadataText(["ab", "cd"]), "abcd");
  assert.equal(metadataText("ab"), "ab");
  assert.equal(metadataText([1n]), null);
  assert.equal(mediaTypeOfDataUri("data:image/svg+xml;base64,AAAA"), "image/svg+xml");
  assert.equal(mediaTypeOfDataUri("https://example.com/a.png"), null);
});

test("CIP-68: the four labels are told apart and each points at its reference token", () => {
  const name = hex("Plot7");
  assert.deepEqual(cip68NameOf(`${POLICY}000de140${name}`), { label: 222, kind: "nft", nameHex: name, referenceUnit: `${POLICY}000643b0${name}` });
  assert.equal(cip68NameOf(`${POLICY}0014df10${name}`)?.kind, "coin");
  assert.equal(cip68NameOf(`${POLICY}001bc280${name}`)?.kind, "rich-coin");
  const ref = cip68NameOf(`${POLICY}000643b0${name}`);
  assert.equal(ref?.kind, "reference");
  assert.equal(ref?.referenceUnit, `${POLICY}000643b0${name}`);
  assert.equal(cip68NameOf(`${POLICY}${name}`), null);
  assert.equal(cip68NameOf(POLICY), null);
});

test("coin details: cleaned to the registry's rules", () => {
  const good = cleanTokenDetails({ ticker: " hrbr ", decimals: 6, description: "  Harbour points ", url: "https://example.com/hrbr", logo: "data:image/png;base64,AAAA" });
  assert.ok(good.ok);
  assert.deepEqual(good.value, { ticker: "HRBR", decimals: 6, description: "Harbour points", url: "https://example.com/hrbr", logo: "data:image/png;base64,AAAA" });
  const none = cleanTokenDetails({});
  assert.deepEqual(none.ok && none.value, { ticker: null, decimals: 0, description: null, url: null, logo: null });
  for (const bad of [{ ticker: "TOOLONGTICKER" }, { ticker: "a b" }, { decimals: 20 }, { decimals: 1.5 }, { description: "x".repeat(501) }, { url: "http://example.com" }, { url: "https://nodot" }, { logo: "data:text/html;base64,AAAA" }, { logo: `data:image/png;base64,${"A".repeat(60_000)}` }]) {
    assert.equal(cleanTokenDetails(bad).ok, false, JSON.stringify(bad).slice(0, 60));
  }
});

test("a policy in plain terms: open, dated, and anything else", () => {
  const sig: NativeScript = { type: "sig", keyHash: KEY };
  assert.deepEqual(policyTerms(sig, 100), { rule: "open", keys: [KEY], keysNeeded: 1, closesAtSlot: null, openNow: true, lockedForGood: false });
  const dated: NativeScript = { type: "all", scripts: [sig, { type: "before", slot: 500 }] };
  assert.deepEqual(policyTerms(dated, 499), { rule: "dated", keys: [KEY], keysNeeded: 1, closesAtSlot: 500, openNow: true, lockedForGood: false });
  assert.deepEqual(policyTerms(dated, 500), { rule: "dated", keys: [KEY], keysNeeded: 1, closesAtSlot: 500, openNow: false, lockedForGood: true });
  const two: NativeScript = { type: "atLeast", required: 2, scripts: [sig, { type: "sig", keyHash: "ef".repeat(28) }, { type: "sig", keyHash: "01".repeat(28) }] };
  const t = policyTerms(two, 1);
  assert.deepEqual([t.rule, t.keys.length, t.keysNeeded, t.closesAtSlot, t.lockedForGood], ["other", 3, 2, null, false]);
  // A deadline on one branch of "any" does not close the policy: the other branch stays.
  const either: NativeScript = { type: "any", scripts: [sig, { type: "before", slot: 10 }] };
  assert.deepEqual([policyTerms(either, 50).closesAtSlot, policyTerms(either, 50).openNow, policyTerms(either, 50).lockedForGood, policyTerms(either, 50).keysNeeded], [null, true, false, null]);
  // Not open yet is not locked for good.
  const later: NativeScript = { type: "all", scripts: [sig, { type: "after", slot: 900 }] };
  assert.deepEqual([policyTerms(later, 10).rule, policyTerms(later, 10).openNow, policyTerms(later, 10).lockedForGood], ["other", false, false]);
});
