// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import assert from "node:assert/strict";
import { test } from "node:test";

import { CoinGeckoRates, parseCoinGecko } from "./rates.ts";

const answer = { cardano: { usd: 0.41, eur: 0.38, inr: 34.2, bogus: "x" } };

test("a CoinGecko answer becomes rates per ADA, upper-case currencies, junk dropped", () => {
  assert.deepEqual(parseCoinGecko(answer, 5), { source: "CoinGecko", at: 5, ada: { USD: 0.41, EUR: 0.38, INR: 34.2 }, tokens: {} });
  assert.equal(parseCoinGecko({}, 5), undefined);
  assert.equal(parseCoinGecko({ cardano: { usd: 0 } }, 5), undefined);
});

test("rates are read once, reused for five minutes, and survive one failed read for an hour", async () => {
  let now = 1_000;
  let calls = 0;
  let fail = false;
  const fetcher = (async () => {
    calls += 1;
    if (fail) return new Response("no", { status: 500 });
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as typeof fetch;
  const rates = new CoinGeckoRates({ clock: { now: () => now }, fetch: fetcher });

  assert.equal((await rates.current()).ada["USD"], 0.41);
  await rates.current();
  assert.equal(calls, 1);

  now += 6 * 60_000;
  fail = true;
  assert.equal((await rates.current()).ada["USD"], 0.41, "the last good rates, while the source is down");
  assert.equal(calls, 2);

  now += 60 * 60_000;
  await assert.rejects(() => rates.current(), /500/);
});
