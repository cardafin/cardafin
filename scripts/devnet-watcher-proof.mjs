#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The payment watcher on a real chain reader: the devnet of scripts/devnet.mjs.
// One person (a public test wallet) signs in to a cardafin server that keeps
// its database in a file, and:
//
//   1. a payment that lands seconds after the wallet is linked is announced:
//      in /v1/notifications/events and by email (the test inbox);
//   2. so is one that lands later, when the watcher already knows the account;
//   3. the server is stopped and started again on the same database: nothing
//      is announced a second time (no new event, no email), and
//   4. a payment after the restart is announced, once: the watcher is alive,
//      so its silence in 3 means something.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/devnet-watcher-proof.mjs [--wallet carol]
//
// It starts its own server (and stops it), prints one JSON line per step and
// exits 1 if a step that must work did not. See docs/DEVNET.md.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

import { TEST_WALLETS } from "../test-wallet/fixtures/test-wallets.js";
import { mnemonicToEntropy } from "../test-wallet/lib/bip39.js";
import { addressOf, bech32Address, createHdWallet } from "../test-wallet/lib/cip30.js";
import { ROLE, hdAccount } from "../test-wallet/lib/hd.js";
import { ADMIN_URL, STORE_URL, startCardafin } from "./devnet.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let failed = 0;
const say = (step, result) => {
  if (result.ok === false) failed += 1;
  process.stdout.write(`${JSON.stringify({ step, ...result }, (_k, v) => (typeof v === "bigint" ? `${v}` : v))}\n`);
};

async function waitFor(check, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    const got = await check();
    if (got) return got;
    await sleep(500);
  }
  return undefined;
}

/** Test ada from the devnet's faucet to an address; the hash of the transaction that brought it. */
async function faucet(address, ada) {
  const coins = async () => (await fetch(`${STORE_URL}/addresses/${address}/utxos`).then((r) => (r.ok ? r.json() : []))).map((u) => u.tx_hash);
  const before = new Set(await coins());
  const res = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, adaAmount: ada }) });
  if (!res.ok) throw new Error(`the faucet refused (${res.status}): ${await res.text()}`);
  const hash = await waitFor(async () => (await coins()).find((h) => !before.has(h)), 30);
  if (!hash) throw new Error("the faucet took the request, but the coin did not show up within 30 s");
  return hash;
}

const fixture = TEST_WALLETS.find((w) => w.id === arg("wallet", "carol")) ?? TEST_WALLETS[2];
const stamp = Date.now().toString(36);
const email = `watcher-${stamp}@example.com`;
const data = mkdtempSync(path.join(tmpdir(), "cardafin-watcher-proof-"));
// A file, so that the second server finds what the first one knew. One look every 5 seconds (startCardafin's setting).
const env = { DATABASE_URL: `sqlite:${path.join(data, "cardafin.sqlite")}` };

let cookie = "";
let base = "";
const call = async (p, body) => {
  const res = await fetch(`${base}${p}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith("cardafin_session=")) cookie = c.split(";")[0];
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(answer.error?.message ?? `${p} answered ${res.status}`);
  return answer;
};
const events = async () => (await call("/v1/notifications/events")).items ?? [];
/** The watcher's emails to this person in the server's test inbox (not the sign-in code). */
const mails = async () => ((await call("/dev/inbox")).messages ?? []).filter((m) => String(m.to).toLowerCase() === email && !/sign-in code/i.test(m.subject));

/** A payment from the faucet, and whether the watcher tells it: an event for its transaction, and an email naming the amount. */
async function announced(step, address, ada, since = Date.now()) {
  const txHash = await faucet(address, ada);
  const landed = Date.now();
  const event = await waitFor(async () => (await events()).find((e) => e.txHash === txHash), 90);
  const mail = event ? await waitFor(async () => (await mails()).find((m) => `${m.subject} ${m.text}`.includes(String(ada))), 30) : undefined;
  say(step, {
    ok: Boolean(event && mail),
    txHash,
    secondsFromLinkingToLanding: Math.round((landed - since) / 100) / 10,
    secondsFromLandingToEvent: event ? Math.round((Date.now() - landed) / 100) / 10 : null,
    event: event ? { phase: event.phase, lovelace: event.lovelace, text: event.text } : null,
    email: mail ? mail.subject : null,
  });
  return txHash;
}

let server = await startCardafin("", env);
try {
  base = server.base;
  const networks = await (await fetch(`${base}/v1/networks`)).json();
  if (networks.current !== "Local") throw new Error(`this server is on ${networks.current}, not on the devnet ("Local")`);

  const entropy = await mnemonicToEntropy(fixture.mnemonic);
  const account = await hdAccount(entropy, 0);
  const stake = await account.stakeKey();
  const receive = [];
  for (let i = 0; i < 3; i++) receive.push(bech32Address(addressOf.base(0, (await account.key(ROLE.external, i)).keyHash, stake.keyHash)));

  // Sign in by email (the code from the test inbox), link the wallet with its stake key, share its account key.
  const domain = new URL(base).host;
  await call("/v1/sessions/email/start", { email });
  const codeMail = ((await call("/dev/inbox")).messages ?? []).filter((m) => String(m.to).toLowerCase() === email).pop();
  const code = codeMail && String(codeMail.text ?? codeMail.subject).match(/(\d{3}) ?(\d{3})/)?.slice(1).join("");
  if (!code) throw new Error(`no sign-in code for ${email} in the test inbox`);
  await call("/v1/sessions/email/verify", { email, code });
  const wallet = await createHdWallet(entropy, 0, 0);
  const challenge = await call("/v1/identity/challenge", { domain, purpose: "link" });
  const signature = await wallet.signData(wallet.rewardAddressHex, Buffer.from(challenge.message, "utf8").toString("hex"));
  await call("/v1/sessions/link/wallet", { nonce: challenge.nonce, domain, signature, label: "Cardafin Web Wallet" });
  await call("/v1/accounts/wallets/connect", { rewardAddress: wallet.rewardAddress, walletName: fixture.name, walletApp: "Cardafin Web Wallet", accounts: [{ index: 0, publicKeyHex: account.publicKeyHex }] });
  const linkedAt = Date.now();
  await call("/v1/profiles/username", { username: `watcher_${stamp}` });
  const settings = await call("/v1/notifications/settings");
  say("a person with a wallet, just linked", { ok: settings.watching === true && settings.canEmail === true, wallet: fixture.name, email, settings: settings.settings, watching: settings.watching, canEmail: settings.canEmail, eventsBefore: (await events()).length });

  // 1. Seconds after linking: before the watcher has had its first look at the account, or just after.
  const first = await announced("1. a payment seconds after the wallet was linked is announced", receive[0], 7, linkedAt);
  // 2. Later: the watcher knows the account by now.
  await sleep(12_000);
  const second = await announced("2. a later payment is announced", receive[1], 9, linkedAt);

  // Let "seen" become "confirmed" before the restart, so that the restart has nothing left to say about these.
  await waitFor(async () => (await events()).filter((e) => e.txHash === first || e.txHash === second).every((e) => e.phase === "confirmed"), 60);
  const before = await events();
  const mailsBefore = (await mails()).map((m) => m.subject);

  // 3. Stop, start again on the same database, and let the watcher go round several times.
  await server.stop();
  server = await startCardafin("", env);
  base = server.base;
  await waitFor(async () => (await fetch(`${base}/v1/health`).then((r) => r.json())).watcher?.accounts >= 1, 60);
  await sleep(40_000);
  const after = await events();
  const count = (list, hash) => list.filter((e) => e.txHash === hash).length;
  const mailsAfter = (await mails()).map((m) => m.subject);
  say("3. after a restart nothing is announced a second time", {
    ok: after.length === before.length && count(after, first) === 1 && count(after, second) === 1 && mailsAfter.length === 0,
    watcher: (await fetch(`${base}/v1/health`).then((r) => r.json())).watcher,
    eventsBefore: before.map((e) => ({ txHash: e.txHash, phase: e.phase })),
    eventsAfter: after.map((e) => ({ txHash: e.txHash, phase: e.phase })),
    emailsBeforeTheRestart: mailsBefore,
    // The test inbox is in the server's memory: after a restart it holds only what the new server sent.
    emailsSentByTheNewServer: mailsAfter,
  });

  // 4. And the watcher is alive: a new payment is told, once.
  const third = await announced("4. a payment after the restart is announced", receive[2], 11);
  await sleep(15_000);
  const last = await events();
  const thirdMails = (await mails()).filter((m) => `${m.subject} ${m.text}`.includes("11"));
  say("4. and only once", { ok: count(last, third) === 1 && last.length === before.length + 1 && thirdMails.length === 1, events: last.length, emailsForIt: thirdMails.length });
} catch (error) {
  say("stopped", { ok: false, error: error instanceof Error ? error.message : String(error), serverLog: server.log().slice(-1500) });
} finally {
  await server.stop();
  rmSync(data, { recursive: true, force: true });
}
say("done", { failed });
process.exitCode = failed === 0 ? 0 : 1;
