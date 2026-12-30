#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One whole Sell contract on the local devnet (npm run devnet): a token is
// made, the seller puts it into the contract, the buyer pays and takes it.
// Real Plutus V3 transactions, built by src/adapters/plutus/ exactly as the
// server builds them, checked by a real node.
//
//   npm run devnet -- up            # once: the devnet
//   npm run contracts:devnet        # this
//
//   node --experimental-strip-types scripts/contracts-devnet.mjs [--url <Blockfrost-style API>] [--faucet <Yaci admin API>] [--price <ada>]
//
// The two people are recovery phrases made here, for this run, and funded
// by the devnet's faucet. Nothing is read from the environment or from any
// file, no phrase of yours is asked for, and it refuses any network that is
// not a private devnet (its genesis says which it is).
//
// The same run is made against lucid's Emulator by
// src/adapters/plutus/sell-life.test.ts. What only this run shows: that a
// node takes these transactions (phase 2: the script, by the node's own
// evaluator; the fee, collateral, the least ADA of an output, the script data
// hash), and that lucid's Blockfrost provider gets on with Yaci Store.

import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { ADMIN_URL, NETWORK_MAGIC, STORE_URL } from "./devnet.mjs";

const PUBLIC_MAGICS = new Map([[764824073, "Mainnet"], [1, "Preprod"], [2, "Preview"]]);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

async function getJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = text;
  }
  if (!response.ok) throw new Error(`${url} answered ${response.status}: ${typeof body === "string" ? body.slice(0, 300) : JSON.stringify(body).slice(0, 300)}`);
  return body;
}

async function main() {
  const url = arg("url", STORE_URL).replace(/\/+$/, "");
  const faucet = arg("faucet", ADMIN_URL).replace(/\/+$/, "");
  const price = BigInt(Math.round(Number(arg("price", "25")) * 1_000_000));
  const say = (line) => process.stderr.write(`${line}\n`);

  // Which network is this? Only a private devnet will do.
  const genesis = await getJson(`${url}/genesis`).catch((error) => {
    throw new Error(`the devnet's API is not there (${url}): ${error.message}\nStart it with: npm run devnet -- up`);
  });
  if (PUBLIC_MAGICS.has(genesis.network_magic)) throw new Error(`this is ${PUBLIC_MAGICS.get(genesis.network_magic)} (magic ${genesis.network_magic}), not a private devnet. Nothing was done.`);
  if (genesis.network_magic !== NETWORK_MAGIC) say(`note: this network's magic is ${genesis.network_magic}, not the ${NETWORK_MAGIC} of npm run devnet`);

  // Loaded only now: they are heavy, and a wrong network should be refused before anything else happens.
  const { Blockfrost, generateSeedPhrase, Lucid } = await import("@lucid-evolution/lucid");
  const { horizonOf, slotsOf } = await import("../src/adapters/plutus/lazy.ts");
  const { sellLife } = await import("../src/adapters/plutus/sell-life.ts");

  const slots = slotsOf(genesis, await getJson(`${url}/blocks/latest`));
  if (!slots.ok) throw slots.error;
  say(`devnet at ${url}: magic ${genesis.network_magic}, slot 0 began ${new Date(slots.value.zeroTime).toISOString()}, a slot lasts ${slots.value.slotLength} ms`);

  const provider = new Blockfrost(url);
  const people = { seller: generateSeedPhrase(), buyer: generateSeedPhrase() };
  const addresses = {};
  for (const [who, phrase] of Object.entries(people)) {
    const wallet = await Lucid(provider, "Custom", { slotConfig: { ...slots.value } });
    wallet.selectWallet.fromSeed(phrase);
    addresses[who] = await wallet.wallet().address();
  }

  // The faucet: a large coin each, and a small one of plain ADA to stand as collateral.
  const fund = async (who, ada) => {
    await getJson(`${faucet}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address: addresses[who], adaAmount: ada }) });
  };
  const coins = async (who) => {
    const response = await fetch(`${url}/addresses/${addresses[who]}/utxos`);
    return response.ok ? response.json() : [];
  };
  for (const who of ["seller", "buyer"]) {
    await fund(who, who === "buyer" ? Number(price / 1_000_000n) + 50 : 50);
    await fund(who, 10);
    for (let i = 0; (await coins(who)).length < 2; i++) {
      if (i >= 60) throw new Error(`the faucet took the request, but the ${who}'s coins did not show up within 60 s`);
      await sleep(1000);
    }
    say(`the ${who} (made for this run) is funded: ${addresses[who]}`);
  }

  const landed = async (txHash) => {
    for (let i = 0; i < 120; i++) {
      const response = await fetch(`${url}/txs/${txHash}`);
      if (response.ok) {
        // In a block; give the indexer a moment to show what it made at the addresses too.
        await sleep(1500);
        return;
      }
      await sleep(1000);
    }
    throw new Error(`${txHash} was sent, but is in no block after 120 s`);
  };

  const report = await sellLife({ provider, network: "Custom", slotConfig: slots.value, horizonMs: horizonOf(genesis, slots.value), seller: people.seller, buyer: people.buyer, price, now: () => Date.now(), landed, say });
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  const good = report.after.contractSpent && report.after.buyerHoldsToken && BigInt(report.after.sellerPaid) >= price;
  say(good ? "\nIt went through on a real node: the token is the buyer's, the price is the seller's, the contract is empty." : "\nThe transactions were taken, but what the network shows afterwards is not what was expected. See `after` above.");
  if (!good) process.exitCode = 1;
}

main().catch((error) => {
  const details = error?.details ? `\n${JSON.stringify(error.details, null, 2)}` : "";
  process.stderr.write(`\nerror: ${error?.code ? `${error.code} ` : ""}${error?.message ?? String(error)}${details}\n`);
  process.stderr.write(
    [
      "",
      "If a transaction was refused, what the node said is above. What to look for:",
      "  ExUnitsTooBigUTxO / the script's cost    the devnet's limits are lower than the public networks'",
      "  PPViewHashesDontMatch                    the devnet's cost models are not what its API reports",
      "  OutsideForecast / TimeTranslationPastHorizon   a time limit lies past what the devnet can turn into a time (short epochs)",
      "  OutsideValidityIntervalUTxO              this machine's clock and the devnet's slots disagree",
      "  BabbageOutputTooSmallUTxO                the devnet asks for more ADA in an output than its API's parameters say",
      "",
    ].join("\n"),
  );
  process.exitCode = 1;
});
