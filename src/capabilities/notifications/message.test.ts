// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";

import type { AssetInfo } from "../../ports/asset-info.ts";
import type { PaymentEvent } from "../../ports/payment-events.ts";
import { adaText, amountText, fromText, lineText, paymentEmail, quantityText, walletText } from "./message.ts";

const STAR = `${"a".repeat(56)}53544152`;
const DEED = `${"b".repeat(56)}44656564`;
const info = new Map<string, AssetInfo>([
  [STAR, { unit: STAR, policyId: "a".repeat(56), assetNameHex: "53544152", name: "Star", ticker: "STAR", decimals: 2, kind: "token", image: null, description: null }],
  [DEED, { unit: DEED, policyId: "b".repeat(56), assetNameHex: "44656564", name: "Deed #7", ticker: null, decimals: 0, kind: "nft", image: null, description: null }],
]);

const event = (over: Partial<PaymentEvent> = {}): PaymentEvent => ({
  id: `${"f".repeat(64)}:acct_bob`,
  phase: "seen",
  network: "Preprod",
  accountId: "acct_bob",
  txHash: "f".repeat(64),
  assets: { lovelace: 42_440_000n },
  outputs: [],
  wallet: { id: "wal_1", name: "web wallet 2" },
  account: { rewardAddress: "stake_test1uexample", index: 0 },
  from: { accountId: "acct_nadia", username: "nadia", address: "addr_test1qpsenderaddressthatislongenoughtobeshortened0000" },
  note: null,
  block: 10,
  at: 1,
  seenAt: 2,
  confirmations: 0,
  href: `/history?open=${"f".repeat(64)}`,
  quiet: false,
  ...over,
});

test("ADA is written as the pages write it: two decimals at least, six at most, exact", () => {
  assert.equal(adaText(42_440_000n), "₳42.44");
  assert.equal(adaText(1_000_000n), "₳1.00");
  assert.equal(adaText(1_500_000n), "₳1.50");
  assert.equal(adaText(1n), "₳0.000001");
  assert.equal(adaText(1_234_567_891_234n), "₳1,234,567.891234");
  assert.equal(adaText(45_000_000_000_000_001n), "₳45,000,000,000.000001");
  assert.equal(adaText(0n), "₳0.00");
});

test("token quantities carry their decimals", () => {
  assert.equal(quantityText(12345n, 2), "123.45");
  assert.equal(quantityText(12300n, 2), "123");
  assert.equal(quantityText(5n, 6), "0.000005");
  assert.equal(quantityText(1234567n, 0), "1,234,567");
});

test("ADA and tokens side by side; a one-of-a-kind token counted like any other; an unknown token by the start of its id", () => {
  assert.equal(amountText({ lovelace: 42_440_000n }, info), "₳42.44");
  assert.equal(amountText({ lovelace: 1_200_000n, [STAR]: 25_000n }, info), "₳1.20 + 250 STAR");
  assert.equal(amountText({ lovelace: 1_200_000n, [DEED]: 1n }, info), "₳1.20 + 1 Deed #7");
  assert.equal(amountText({ lovelace: 1_200_000n, [`${"c".repeat(56)}00`]: 3n }, info), "₳1.20 + 3 cccccccc…");
  assert.equal(amountText({}, info), "a payment");
});

test("who it is from: a username, else a shortened address, else nobody", () => {
  assert.equal(fromText(event().from), "@nadia");
  assert.equal(fromText({ accountId: null, username: null, address: "addr_test1qpsenderaddressthatislongenoughtobeshortened0000" }), "addr_test1qpse…ed0000");
  assert.equal(fromText({ accountId: null, username: null, address: null }), null);
  assert.equal(walletText(event()), "web wallet 2 /0");
  assert.equal(walletText(event({ account: { rewardAddress: "stake_test1uexample", index: null } })), "web wallet 2");
});

test("the line in the app", () => {
  assert.equal(lineText(event(), info), "@nadia sent you ₳42.44");
  assert.equal(lineText(event({ from: { accountId: null, username: null, address: "addr_test1qx" } }), info), "₳42.44 arrived in web wallet 2 /0");
});

test("the email: the owner's sentence, the receipt link, plain text and simple HTML", () => {
  const mail = paymentEmail({ to: "bob@example.com", event: event(), info, network: "Preprod", siteUrl: "https://preprod.cardafin.com/" });
  assert.equal(mail.to, "bob@example.com");
  assert.equal(mail.subject, "You received ₳42.44 from @nadia in web wallet 2 /0");
  assert.equal(
    mail.text,
    [
      "You received ₳42.44 from @nadia in web wallet 2 /0.",
      `Receipt: https://preprod.cardafin.com/history?open=${"f".repeat(64)}`,
      "This is Preprod test money. It is worth nothing.",
      "cardafin watches every address of your wallets and emails you when a payment arrives. Turn these emails off on your profile: https://preprod.cardafin.com/profile",
    ].join("\n\n"),
  );
  assert.match(mail.html ?? "", /<b>You received ₳42\.44 from @nadia in web wallet 2 \/0\.<\/b>/);
  assert.match(mail.html ?? "", new RegExp(`href="https://preprod\\.cardafin\\.com/history\\?open=${"f".repeat(64)}"`));
  assert.doesNotMatch(mail.html ?? "", /<script|<img|<style/);
});

test("on mainnet nothing is called test money; with no site address there is no link; a note is quoted, and escaped in the HTML", () => {
  const mail = paymentEmail({
    to: "bob@example.com",
    event: event({ network: "Mainnet", note: 'thanks <b>for</b> "dinner"', from: { accountId: null, username: null, address: null }, assets: { lovelace: 1_200_000n, [STAR]: 25_000n } }),
    info,
    network: "Mainnet",
  });
  assert.equal(mail.subject, "You received ₳1.20 + 250 STAR in web wallet 2 /0");
  assert.doesNotMatch(mail.text, /test money|Receipt:|https?:/);
  assert.match(mail.text, /Their note: “thanks <b>for<\/b> "dinner"”/);
  assert.match(mail.html ?? "", /thanks &lt;b&gt;for&lt;\/b&gt; &quot;dinner&quot;/);
  assert.doesNotMatch(mail.html ?? "", /<a /);
});

test("the email never carries anything of the recipient's but the wallet's name: no address, no stake key, no balance", () => {
  const e = event({ outputs: [{ address: "addr_test1qrecipientsecretaddress", outputIndex: 0, assets: { lovelace: 42_440_000n } }] });
  const mail = paymentEmail({ to: "bob@example.com", event: e, info, network: "Preprod", siteUrl: "https://preprod.cardafin.com" });
  for (const body of [mail.subject, mail.text, mail.html ?? ""]) {
    assert.doesNotMatch(body, /addr_test1qrecipientsecretaddress/);
    assert.doesNotMatch(body, /stake_test1uexample/);
    assert.doesNotMatch(body, /acct_bob|acct_nadia/);
  }
});
