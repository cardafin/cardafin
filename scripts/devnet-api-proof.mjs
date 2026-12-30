#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// cardafin's own API against a real ledger: the devnet of scripts/devnet.mjs.
// Two people (Alice and Bob, public test wallets) sign in to a cardafin
// server that reads the devnet, and everything they do goes the way the
// website does it: the server builds the transaction (/v1/…/quote), a test
// key signs it here, the server hands it to the node (/v1/…/submit). After
// each one the node itself is asked (the devnet's own cardano-cli) and
// cardafin's balances and history must say the same.
//
//   node --experimental-strip-types --disable-warning=ExperimentalWarning scripts/devnet-api-proof.mjs [--base http://localhost:8840] [--keep-staked] [--wait-rewards <seconds>] [--only 8|9|11]
//
// Without --base it starts a server of its own (in-memory database) against
// the devnet and stops it at the end. It prints one JSON line per step and
// exits 1 if a step that must work did not. See docs/DEVNET.md.

import process from "node:process";

import { parseAddress } from "../src/core/address.ts";
import { bytesToHex, hexToBytes } from "../src/core/assets.ts";
import { DAY } from "../src/capabilities/contracts/kind.ts";
import { addVkeyWitnesses, encodeWitnessSet, inspectTx } from "../src/core/tx.ts";
import { TEST_WALLETS } from "../test-wallet/fixtures/test-wallets.js";
import { mnemonicToEntropy } from "../test-wallet/lib/bip39.js";
import { addressOf, bech32Address, createHdWallet } from "../test-wallet/lib/cip30.js";
import { signExtended } from "../test-wallet/lib/ed25519.js";
import { ROLE, hdAccount } from "../test-wallet/lib/hd.js";
import { ADMIN_URL, nodeQuery, startCardafin } from "./devnet.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const json = (value) => JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? `${v}` : v));
let failed = 0;
const say = (step, result) => process.stdout.write(`${json({ step, ...result })}\n`);
const ADA = 1_000_000n;
/**
 * The least fee the ledger takes for a transaction of `size` bytes as sent: it weighs every byte but
 * the one-byte is_valid flag (src/core/fees.ts). cardafin pays exactly this. If the node ever refuses a
 * transaction here with "FeeTooSmallUTxO", that rule is wrong for this node: put the byte back there.
 */
const leastFee = (size) => 155381n + 44n * BigInt(size - 1);

// --- the node, asked directly ---------------------------------------------------------------------

// cardano-cli against the devnet's own node (the native devnet's, or the container's): scripts/devnet.mjs.
const node = nodeQuery;
/** What the node's own ledger holds at these addresses, added up: { lovelace, <unit>: … }. */
function nodeHoldings(addresses) {
  const total = { lovelace: 0n };
  for (let i = 0; i < addresses.length; i += 40) {
    const utxos = node(["query", "utxo", ...addresses.slice(i, i + 40).flatMap((a) => ["--address", a])]);
    for (const u of Object.values(utxos)) {
      for (const [policy, v] of Object.entries(u.value)) {
        if (policy === "lovelace") total.lovelace += BigInt(v);
        else for (const [name, q] of Object.entries(v)) total[policy + name] = (total[policy + name] ?? 0n) + BigInt(q);
      }
    }
  }
  return total;
}
/** Is this transaction's output in the node's ledger (so: the transaction is in a block of the node's)? */
const nodeHasTx = (hash) => Object.keys(node(["query", "utxo", "--tx-in", `${hash}#0`])).length > 0;
const nodeTip = () => node(["query", "tip"]);

async function faucet(address, ada) {
  const res = await fetch(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, adaAmount: ada }) });
  if (!res.ok) throw new Error(`the faucet refused (${res.status}): ${await res.text()}`);
}

// --- a person: a session, and a test wallet's keys ------------------------------------------------

/** `count`: how many accounts of the wallet are shared with cardafin (and can sign here). The fixture's own number unless said. */
async function person(base, id, email, username, count) {
  const fixture = TEST_WALLETS.find((w) => w.id === id);
  const entropy = await mnemonicToEntropy(fixture.mnemonic);
  let cookie = "";
  const call = async (p, body) => {
    const res = await fetch(`${base}${p}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    for (const c of res.headers.getSetCookie?.() ?? []) if (c.startsWith("cardafin_session=")) cookie = c.split(";")[0];
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error?.message ?? `${p} answered ${res.status}`), { code: data.error?.code, status: res.status, details: data.error?.details });
    return data;
  };
  // Every key of the wallet, by its hash, and every address it may hold coins at.
  const keys = new Map();
  const accounts = [];
  for (let index = 0; index < Math.max(1, count ?? fixture.accounts); index++) {
    const account = await hdAccount(entropy, index);
    const stake = await account.stakeKey();
    keys.set(bytesToHex(stake.keyHash), stake);
    const addresses = { [ROLE.external]: [], [ROLE.internal]: [] };
    for (const role of [ROLE.external, ROLE.internal]) {
      // Every payment takes the next change address, and a devnet keeps its ledger between runs: after a few runs a
      // wallet's coins lie past the first 25. 80 is as far as cardafin itself follows an account.
      for (let i = 0; i < 80; i++) {
        const key = await account.key(role, i);
        keys.set(bytesToHex(key.keyHash), key);
        addresses[role].push(bech32Address(addressOf.base(0, key.keyHash, stake.keyHash)));
      }
    }
    // The one-time addresses payments to a username land at: the same keys, with no stake part.
    const oneTime = [];
    for (let i = 0; i < 20; i++) oneTime.push(bech32Address(addressOf.enterprise(0, (await account.key(ROLE.external, i)).keyHash)));
    accounts.push({ index, publicKeyHex: account.publicKeyHex, reward: bech32Address(addressOf.reward(0, stake.keyHash)), external: addresses[ROLE.external], internal: addresses[ROLE.internal], oneTime });
  }
  const everyAddress = accounts.flatMap((a) => [...a.external, ...a.internal, ...a.oneTime]);

  // Sign in by email (the code from the test inbox), link the wallet with its stake key, share its account keys.
  const domain = new URL(base).host;
  await call("/v1/sessions/email/start", { email });
  const mail = ((await call("/dev/inbox")).messages ?? []).filter((m) => String(m.to).toLowerCase() === email).pop();
  const code = mail && String(mail.text ?? mail.subject).match(/(\d{3}) ?(\d{3})/)?.slice(1).join("");
  if (!code) throw new Error(`no sign-in code for ${email} in the test inbox`);
  await call("/v1/sessions/email/verify", { email, code });
  const wallet = await createHdWallet(entropy, 0, 0);
  const challenge = await call("/v1/identity/challenge", { domain, purpose: "link" });
  const signature = await wallet.signData(wallet.rewardAddressHex, Buffer.from(challenge.message, "utf8").toString("hex"));
  await call("/v1/sessions/link/wallet", { nonce: challenge.nonce, domain, signature, label: "Cardafin Web Wallet" });
  await call("/v1/accounts/wallets/connect", { rewardAddress: wallet.rewardAddress, walletName: fixture.name, walletApp: "Cardafin Web Wallet", accounts: accounts.map((a) => ({ index: a.index, publicKeyHex: a.publicKeyHex })) });
  await call("/v1/profiles/username", { username });

  return {
    id,
    name: fixture.name,
    username,
    call,
    accounts,
    everyAddress,
    /** What CIP-30 signTx answers: a witness set with a signature for every key the body names that is this wallet's. */
    async sign(txHex) {
      const tx = inspectTx(hexToBytes(txHex));
      if (!tx.ok) throw new Error(`the quote's transaction does not read: ${tx.error.message}`);
      const witnesses = [];
      for (const hash of tx.value.requiredSigners) {
        const key = keys.get(hash);
        if (key) witnesses.push({ vkey: bytesToHex(key.publicKey), signature: bytesToHex(await signExtended(key.extended, hexToBytes(tx.value.hash))) });
      }
      // The size the node will weigh: the transaction with these signatures in it (when no other wallet has to sign too).
      const whole = addVkeyWitnesses(hexToBytes(txHex), witnesses);
      return { witnessSetHex: bytesToHex(encodeWitnessSet(witnesses)), witnesses, tx: tx.value, signed: witnesses.length, size: whole.ok ? whole.value.length : null };
    },
    /**
     * The same for a transaction that does not name the keys of its coins (a contract's, built by lucid): the key of
     * every coin it spends or puts up as collateral that is this wallet's, found by asking the node where the coin lies.
     */
    async signCoins(txHex) {
      const tx = inspectTx(hexToBytes(txHex));
      if (!tx.ok) throw new Error(`the transaction does not read: ${tx.error.message}`);
      const hashes = new Set(tx.value.requiredSigners);
      for (const input of [...tx.value.inputs, ...tx.value.collateral]) {
        const ref = `${input.txHash}#${input.outputIndex}`;
        const at = parseAddress(String(node(["query", "utxo", "--tx-in", ref])[ref]?.address ?? ""));
        if (at.ok && at.value.paymentCredentialHex) hashes.add(at.value.paymentCredentialHex);
      }
      const witnesses = [];
      for (const hash of hashes) {
        const key = keys.get(hash);
        if (key) witnesses.push({ vkey: bytesToHex(key.publicKey), signature: bytesToHex(await signExtended(key.extended, hexToBytes(tx.value.hash))) });
      }
      return { witnessSetHex: bytesToHex(encodeWitnessSet(witnesses)), tx: tx.value, signed: witnesses.length };
    },
    /** cardafin's word on what this person holds: every wallet's ada and tokens, added up. */
    async holdings() {
      const total = { lovelace: 0n };
      for (const w of (await call("/v1/accounts/wallets")).wallets ?? []) {
        total.lovelace += BigInt(w.portfolio?.lovelace ?? 0);
        for (const t of w.portfolio?.tokens ?? w.portfolio?.assets ?? []) total[t.unit] = (total[t.unit] ?? 0n) + BigInt(t.quantity ?? t.amount ?? 0);
      }
      return total;
    },
    nodeHoldings: () => nodeHoldings(everyAddress),
  };
}

async function waitFor(what, check, seconds = 90) {
  for (let i = 0; i < seconds; i++) {
    const got = await check();
    if (got) return got;
    await sleep(1000);
  }
  throw new Error(`${what}: not seen within ${seconds} s`);
}

const same = (a, b) => {
  const units = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...units].every((u) => (a[u] ?? 0n) === (b[u] ?? 0n));
};

/** Wait until cardafin's balance for each person is the node's, and say both. */
async function agree(step, people) {
  const out = {};
  for (const p of people) {
    let ours;
    let theirs;
    try {
      await waitFor(`${p.name}'s balance`, async () => {
        theirs = p.nodeHoldings();
        ours = await p.holdings();
        return same(ours, theirs);
      }, 60);
      out[p.name] = { agrees: true, cardafin: ours, node: theirs };
    } catch {
      failed += 1;
      out[p.name] = { agrees: false, cardafin: ours, node: theirs };
    }
  }
  say(`${step}: balances, cardafin and the node`, out);
}

/** Is the transaction in this person's history, as cardafin tells it? */
async function inHistory(step, p, hash) {
  try {
    const item = await waitFor(`${hash} in ${p.name}'s history`, async () => {
      const h = await p.call("/v1/accounts/history");
      return (h.items ?? h.history ?? h.entries ?? []).find((e) => JSON.stringify(e).includes(hash));
    }, 60);
    say(`${step}: in ${p.name}'s history`, { ok: true, item: { kind: item.kind, direction: item.direction, amounts: item.amounts ?? item.assets ?? item.net, fee: item.fee, with: item.counterparty?.label ?? item.who ?? undefined, block: item.block } });
  } catch (error) {
    failed += 1;
    say(`${step}: in ${p.name}'s history`, { ok: false, error: error.message });
  }
}

/** quote → sign → submit, through the API; then wait until the node has it. */
async function send(step, p, quotePath, submitPath, body) {
  let quote;
  try {
    quote = await p.call(quotePath, body);
  } catch (error) {
    failed += 1;
    say(step, { ok: false, at: "quote", code: error.code, message: error.message, details: error.details });
    return undefined;
  }
  const signed = await p.sign(quote.txHex);
  let sent;
  try {
    sent = await p.call(submitPath, { id: quote.id, witnessSetHex: signed.witnessSetHex });
  } catch (error) {
    failed += 1;
    say(step, { ok: false, at: "submit", refusedBy: error.code === "TX_REJECTED" || /ledger|node|network/i.test(error.message) ? "the node" : "cardafin", code: error.code, message: error.message, details: error.details, txHex: quote.txHex });
    return undefined;
  }
  try {
    await waitFor(`${sent.txHash} in the node's ledger`, () => nodeHasTx(sent.txHash), 60);
  } catch (error) {
    failed += 1;
    say(step, { ok: false, at: "the node's ledger", txHash: sent.txHash, error: error.message });
    return undefined;
  }
  const tip = nodeTip();
  say(step, { ok: true, acceptedByNode: true, txHash: sent.txHash, sameAsBuilt: sent.txHash === signed.tx.hash, fee: quote.summary?.fee ?? String(signed.tx.fee), size: signed.size, leastFeeForThatSize: signed.size === null ? null : String(leastFee(signed.size)), feeIsTheLeast: signed.size === null ? null : BigInt(quote.summary?.fee ?? signed.tx.fee) === leastFee(signed.size), inputs: signed.tx.inputs.length, outputs: signed.tx.outputs.length, signatures: signed.signed, nodeTipWhenSeen: { block: tip.block, slot: tip.slot } });
  return { ...sent, quote };
}

/** A request that must be refused: say who refused it, and in what words. */
async function refused(step, fn, pattern) {
  try {
    const answer = await fn();
    failed += 1;
    say(step, { ok: false, error: "it was not refused", answer });
  } catch (error) {
    const ok = pattern.test(error.message);
    if (!ok) failed += 1;
    say(step, { ok, refusedWith: { status: error.status, code: error.code, message: error.message, details: error.details } });
  }
}

// --- staking ----------------------------------------------------------------------------------------

/** The node's own word on a stake address: { registered, poolId, rewards, deposit, vote, raw }. Field names differ between cardano-cli versions. */
function nodeStake(rewardAddress) {
  const rows = node(["query", "stake-address-info", "--address", rewardAddress]);
  const row = Array.isArray(rows) ? rows[0] : rows;
  if (!row) return { registered: false, poolId: null, rewards: 0n, deposit: null, vote: null, raw: rows };
  return {
    registered: true,
    // cardano-cli 11 answers { stakePoolBech32, stakePoolHex }; older ones the pool id itself.
    poolId: (typeof (row.stakeDelegation ?? row.delegation) === "object" ? (row.stakeDelegation ?? row.delegation)?.stakePoolBech32 : (row.stakeDelegation ?? row.delegation)) ?? null,
    rewards: BigInt(row.rewardAccountBalance ?? 0),
    deposit: row.stakeRegistrationDeposit ?? row.delegationDeposit ?? null,
    vote: row.voteDelegation ?? null,
    raw: row,
  };
}

/** cardafin's word on the same account. */
async function ourStake(p, rewardAddress) {
  for (const w of (await p.call("/v1/accounts/wallets")).wallets ?? []) {
    const view = await p.call(`/v1/accounts/wallet?id=${encodeURIComponent(w.id)}`);
    const a = (view.stakeAccounts ?? []).find((x) => x.rewardAddress === rewardAddress);
    if (a) return { registered: a.stake.registered, poolId: a.stake.pool?.poolId ?? null, rewards: BigInt(a.stake.rewardsLovelace ?? 0) };
  }
  return undefined;
}

/** A staking transaction through the API, then: what the node says of the stake address, what cardafin says, and the fee. */
async function stakeStep(step, p, rewardAddress, body, expect) {
  const sent = await send(step, p, "/v1/accounts/stake", "/v1/accounts/send/submit", { rewardAddress, ...body });
  if (!sent) return undefined;
  const s = sent.quote.summary;
  let nodeSays;
  let weSay;
  try {
    await waitFor(`${step}: the node's ledger and cardafin`, async () => {
      nodeSays = nodeStake(rewardAddress);
      weSay = await ourStake(p, rewardAddress);
      return expect(nodeSays) && weSay !== undefined && weSay.registered === nodeSays.registered && (weSay.poolId ?? null) === (nodeSays.poolId ?? null);
    }, 90);
    say(`${step}: the stake address, the node and cardafin`, { ok: true, summary: s, node: nodeSays, cardafin: weSay });
  } catch (error) {
    failed += 1;
    say(`${step}: the stake address, the node and cardafin`, { ok: false, error: error.message, summary: s, node: nodeSays, cardafin: weSay });
  }
  const size = (await p.sign(sent.quote.txHex)).size;
  const exact = BigInt(s.fee) === leastFee(size);
  if (!exact) failed += 1;
  say(`${step}: fee`, { ok: exact, fee: s.fee, leastFeeForThatSize: String(leastFee(size)), deposit: s.deposit, refund: s.refund, withdrawn: s.withdrawn });
  await agree(step, [p]);
  await inHistory(step, p, sent.txHash);
  return sent;
}

/**
 * The staking steps, for one person's first account. They start from wherever the account is (a devnet
 * keeps its ledger between runs): `--keep-staked` leaves it staked at the end, so that a later run finds
 * rewards to take; `--wait-rewards <seconds>` waits for some in this run.
 */
async function staking(p) {
  const reward = p.accounts[0].reward;
  const pools = (await p.call("/v1/accounts/pools")).pools ?? [];
  let start = nodeStake(reward);
  say("9. staking: where it starts", { stakeAddress: reward, node: start, cardafin: await ourStake(p, reward), pools: pools.map((x) => ({ poolId: x.poolId, ticker: x.ticker })) });
  if (pools.length === 0) {
    failed += 1;
    say("9. staking", { ok: false, error: "cardafin lists no stake pool on this network, so there is nothing to delegate to" });
    return;
  }
  const first = pools.find((x) => x.poolId !== start.poolId) ?? pools[0];

  // 9a. The first pool: registration (2 ada set aside), delegation, and abstaining from votes, in one transaction.
  if (!start.registered) {
    await stakeStep(`9a. ${p.name} chooses a pool for the first time (${first.ticker || first.poolId})`, p, reward, { action: "delegate", poolId: first.poolId }, (n) => n.registered && n.poolId === first.poolId);
  } else {
    say("9a. the first pool", { ok: true, skipped: true, note: "the stake address is registered already on this devnet (an earlier run): nothing to register" });
  }

  // 9b. Another pool: one certificate, no deposit.
  const now = nodeStake(reward);
  const second = pools.find((x) => x.poolId !== now.poolId);
  if (second && now.registered) {
    await stakeStep(`9b. ${p.name} changes pool (${second.ticker || second.poolId})`, p, reward, { action: "delegate", poolId: second.poolId }, (n) => n.registered && n.poolId === second.poolId);
  } else {
    say("9b. change pool", { ok: true, skipped: true, note: "this devnet has one stake pool: there is no other to change to" });
  }

  // 9c. Take the rewards. A devnet pays them a few epochs after the delegation.
  const wait = Number(arg("wait-rewards", "0"));
  let rewards = nodeStake(reward).rewards;
  for (let i = 0; rewards === 0n && i < wait; i += 5) {
    await sleep(5000);
    rewards = nodeStake(reward).rewards;
  }
  if (rewards > 0n) {
    await stakeStep(`9c. ${p.name} takes ${Number(rewards) / 1e6} ada of rewards`, p, reward, { action: "withdraw" }, (n) => n.registered && n.rewards === 0n);
  } else {
    await refused("9c. rewards: none yet, and cardafin says so instead of building a transaction", () => p.call("/v1/accounts/stake", { rewardAddress: reward, action: "withdraw" }), /no rewards/i);
    say("9c. take rewards", { ok: true, skipped: true, note: "no rewards on this stake address yet. Run again with --keep-staked now and --wait-rewards 1800 (or simply later) to prove the withdrawal" });
  }

  // 9d. Stop: the deposit comes back (with any rewards that arrived meanwhile).
  if (process.argv.includes("--keep-staked")) {
    say("9d. stop staking", { ok: true, skipped: true, note: "--keep-staked: left staked, so a later run finds rewards" });
  } else {
    await stakeStep(`9d. ${p.name} stops staking`, p, reward, { action: "stop" }, (n) => !n.registered);
  }
}

/**
 * 9e. Choosing a pool for an account that holds nothing: the deposit and the fee come out of another
 * account of the same wallet, which signs too (one wallet, one signing). Erin's first account is given
 * ada; her next one (/1, the one cardafin offers a wallet after the ones in use) never holds a coin.
 */
async function stakingOnBorrowedAda(base, stamp) {
  const erin = await person(base, "erin", `erin-${stamp}@example.com`, `erin_${stamp}`);
  const empty = erin.accounts[1];
  const lender = erin.accounts[0];
  const held = (account) => nodeHoldings([...account.external, ...account.internal]).lovelace;
  if (held(empty) !== 0n) {
    failed += 1;
    return say("9e. an empty account", { ok: false, error: `Erin's account /${empty.index} holds ${held(empty)} lovelace on this devnet: it is not empty` });
  }
  if (held(lender) < 20n * ADA) {
    const had = held(lender);
    await faucet(lender.external[0], 40);
    await waitFor("the faucet's coin", () => held(lender) >= had + 40n * ADA);
  }
  // cardafin offers the wallet's next account and lists it when the person says so (Wallets, "Add account").
  await erin.call("/v1/accounts/stake-accounts/activate", { rewardAddress: empty.reward });
  await agree("9e. after the faucet", [erin]);
  const pools = (await erin.call("/v1/accounts/pools")).pools ?? [];
  const start = nodeStake(empty.reward);
  const pool = pools.find((x) => x.poolId !== start.poolId) ?? pools[0];
  const lenderBefore = held(lender);
  const sent = await stakeStep(`9e. Erin chooses a pool for her empty account /${empty.index}, with ada of her account /${lender.index}`, erin, empty.reward, { action: "delegate", poolId: pool.poolId }, (n) => n.registered && n.poolId === pool.poolId);
  if (!sent) return;
  const s = sent.quote.summary;
  const paid = lenderBefore - held(lender);
  const ok = s.feeFrom === lender.reward && held(empty) === 0n && paid === BigInt(s.fee) + BigInt(s.deposit);
  if (!ok) failed += 1;
  say("9e. who paid", { ok, feeFrom: s.feeFrom, lender: lender.reward, registers: s.registers, deposit: s.deposit, fee: s.fee, leftTheLender: String(paid), theEmptyAccountHolds: String(held(empty)), signatures: (await erin.sign(sent.quote.txHex)).signed });
}

// --- borrowing ada from an account whose ada all lies beside tokens -------------------------------

/** The coins the node holds at these addresses: [{ ref, address, lovelace, tokens: { unit: n } }]. */
function nodeCoins(addresses) {
  const out = [];
  for (let i = 0; i < addresses.length; i += 40) {
    for (const [ref, u] of Object.entries(node(["query", "utxo", ...addresses.slice(i, i + 40).flatMap((a) => ["--address", a])]))) {
      const tokens = {};
      for (const [policy, v] of Object.entries(u.value)) if (policy !== "lovelace") for (const [name, q] of Object.entries(v)) tokens[policy + name] = BigInt(q);
      out.push({ ref, address: u.address, lovelace: BigInt(u.value.lovelace), tokens });
    }
  }
  return out;
}

/**
 * 10. Found on this devnet and left open until now: a person acts from the account their username is paid into
 * (a token and about one ada), and the ada for the fee comes from their main account. cardafin lent only coins of
 * ada and nothing else, so a main account whose ada all lay in coins that hold tokens too lent nothing, and a burn
 * was refused ("not enough ada to send your remaining tokens back to you").
 *
 * Grace's main account /0 is given exactly that: one coin, ada and `kept` (a token of Alice's) together. From her
 * paid-into account she makes a token, sends some, burns some, and buys from a contract (a script runs: the coin
 * with the tokens stands as collateral, with a collateral return). Before each, the node is asked that /0 holds no
 * coin of ada alone; after each, that /0 holds every one of its tokens still.
 */
async function borrowingBesideTokens(base, stamp, alice, bob, kept) {
  const grace = await person(base, "grace", `grace-${stamp}@example.com`, `grace_${stamp}`, 2);
  const main = grace.accounts[0];
  const mainAddresses = [...main.external, ...main.internal];
  const mainCoins = () => nodeCoins(mainAddresses);
  const keptInMain = () => mainCoins().reduce((n, c) => n + (c.tokens[kept] ?? 0n), 0n);
  const hash = {};

  // Where payments to @grace land: the paid-into account. It must hold next to nothing, or it pays for itself.
  const receiving = await grace.call("/v1/accounts/receiving");
  const side = grace.accounts.find((a) => a.reward === receiving.inbox?.rewardAddress);
  if (!side) {
    failed += 1;
    return say("10. borrowing beside tokens", { ok: false, error: "cardafin gave Grace no account for one-time addresses: her account /1 has been used on this devnet. Run on a new one (npm run devnet -- reset).", receiving });
  }
  const sideAddresses = [...side.external, ...side.internal, ...side.oneTime];
  const sideHolds = () => nodeHoldings(sideAddresses);
  // cardafin lists the paid-into account once something is paid into it, or when the person says so (Wallets, "Add account").
  await grace.call("/v1/accounts/stake-accounts/activate", { rewardAddress: side.reward });
  if (sideHolds().lovelace > 3n * ADA) {
    failed += 1;
    return say("10. borrowing beside tokens", { ok: false, error: `Grace's paid-into account /${side.index} holds ${sideHolds().lovelace} lovelace on this devnet: enough to pay for itself, so this proves nothing here. Run on a new devnet (npm run devnet -- reset).` });
  }

  // Everything of /0 in one coin that holds tokens: Alice pays an address of it ada and `kept` in one output. What /0
  // held before (an earlier run on this devnet) is put together with it below.
  const had = keptInMain();
  const gift = await send("10. Alice pays an address of Grace /0 45 ada and 60 of her token, in one coin", alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { address: main.external[0] }, amounts: { lovelace: String(45n * ADA), [kept]: "60" }, payFrom: alice.accounts[0].reward });
  if (!gift) return undefined;
  await waitFor("the coin in Grace /0", () => keptInMain() === had + 60n);
  await agree("10. after the gift", [grace]);

  /** Put all of /0 into one coin, ada and tokens together (its own "send everything" to an address of its own). */
  const together = async (step) => {
    const coins = mainCoins();
    if (coins.length === 1 && Object.keys(coins[0].tokens).length > 0) return true;
    const tokens = {};
    for (const c of coins) for (const [unit, q] of Object.entries(c.tokens)) tokens[unit] = (tokens[unit] ?? 0n) + q;
    // An address of /0 that holds nothing now.
    const to = main.external.find((a, i) => i > 0 && !coins.some((c) => c.address === a));
    const moved = await send(`${step}: Grace /0 puts its ada and its tokens into one coin again`, grace, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { address: to }, amounts: { lovelace: "1", ...Object.fromEntries(Object.entries(tokens).map(([u, q]) => [u, String(q)])) }, payFrom: main.reward, all: true });
    if (!moved) return false;
    await waitFor("one coin in Grace /0", () => mainCoins().length === 1);
    await agree(step, [grace]);
    return true;
  };
  /** The node's word that /0 has no coin of ada alone, and what it has. */
  const onlyBesideTokens = (step) => {
    const coins = mainCoins();
    const plain = coins.filter((c) => Object.keys(c.tokens).length === 0);
    const ok = coins.length > 0 && plain.length === 0;
    if (!ok) failed += 1;
    say(`${step}: Grace /0 before, asked of the node`, { ok, coins: coins.map((c) => ({ ref: c.ref, lovelace: c.lovelace, tokens: c.tokens })), coinsOfAdaAlone: plain.length });
    return ok;
  };
  /** After a step: /0 still holds every `kept` token, and what it paid. */
  const after = (step, sent, mainBefore, expectFeeFrom = true) => {
    const coins = mainCoins();
    const lovelace = coins.reduce((n, c) => n + c.lovelace, 0n);
    const ok = keptInMain() === had + 60n && lovelace < mainBefore && (!expectFeeFrom || sent.quote.summary.feeFrom === main.reward);
    if (!ok) failed += 1;
    say(`${step}: Grace /0 after, asked of the node`, { ok, tokenStillThere: String(keptInMain()), paidByMain: String(mainBefore - lovelace), feeFrom: sent.quote.summary?.feeFrom, coins: coins.map((c) => ({ ref: c.ref, lovelace: c.lovelace, tokens: c.tokens })) });
  };
  const mainAda = () => mainCoins().reduce((n, c) => n + c.lovelace, 0n);

  // 10a. Make a token in the paid-into account, which holds nothing (or next to nothing).
  if (!(await together("10a")) || !onlyBesideTokens("10a")) return undefined;
  let before = mainAda();
  const made = await send("10a. Grace makes 300 of a token in her paid-into account, with ada of the coin in /0 that holds tokens", grace, "/v1/assets/mint", "/v1/assets/submit", { payFrom: side.reward, kind: "token", name: `Beside ${stamp}`, ticker: "BESID", quantity: "300", decimals: 0, description: "Made with ada that lay beside tokens", policy: { open: true } });
  if (!made) return undefined;
  hash.mint = made.txHash;
  const own = made.quote.summary.unit;
  await waitFor("the new token in the paid-into account", () => (sideHolds()[own] ?? 0n) === 300n);
  after("10a", made, before);
  await agree("10a", [grace]);

  // 10b. Send some of it on, by username.
  if (!(await together("10b")) || !onlyBesideTokens("10b")) return undefined;
  before = mainAda();
  const sent = await send("10b. Grace sends @bob 100 of it out of her paid-into account, with ada of the coin in /0 that holds tokens", grace, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: bob.username }, amounts: { [own]: "100" }, payFrom: side.reward });
  if (!sent) return undefined;
  hash.send = sent.txHash;
  await waitFor("200 left in the paid-into account", () => (sideHolds()[own] ?? 0n) === 200n);
  const from = sent.quote.summary.from ?? [];
  const both = from.some((f) => f.rewardAddress === main.reward) && from.some((f) => f.rewardAddress === side.reward && f.leaves[own] === "100");
  if (!both) failed += 1;
  say("10b. who gave what", { ok: both, from });
  after("10b", sent, before, false);
  await agree("10b", [grace, bob]);

  // 10c. Burn some: the step that was refused.
  if (!(await together("10c")) || !onlyBesideTokens("10c")) return undefined;
  const sideAda = sideHolds().lovelace;
  before = mainAda();
  const burnt = await send(`10c. Grace burns 50 of it in her paid-into account (which holds ${Number(sideAda) / 1e6} ada), with ada of the coin in /0 that holds tokens`, grace, "/v1/assets/burn", "/v1/assets/submit", { unit: own, quantity: "50", payFrom: side.reward });
  if (!burnt) return undefined;
  hash.burn = burnt.txHash;
  await waitFor("150 left in the paid-into account", () => (sideHolds()[own] ?? 0n) === 150n);
  after("10c", burnt, before);
  await agree("10c", [grace]);

  // 10d. A contract step, with a script: Alice sells 10 of her token for 3 ada; Grace buys from her paid-into account.
  const contract = async (step, p, path, body, sign) => {
    try {
      const built = await p.call(path, body);
      const signed = await sign(built.sign.txHex);
      const done = await p.call("/v1/contracts/submit", { id: built.sign.id, witnessSetHex: signed.witnessSetHex });
      const txHash = built.sign.id;
      await waitFor(`${txHash} in the node's ledger`, () => nodeHasTx(txHash), 90);
      const tip = nodeTip();
      say(step, { ok: true, acceptedByNode: true, txHash, fee: built.sign.fee, inputs: signed.tx.inputs.length, collateralInputs: signed.tx.collateral.length, collateralReturn: signed.tx.collateralReturn, totalCollateral: signed.tx.totalCollateral ?? undefined, outputs: signed.tx.outputs.length, signatures: signed.signed, nodeTipWhenSeen: { block: tip.block, slot: tip.slot } });
      return { txHash, built, signed, contract: done.contract };
    } catch (error) {
      failed += 1;
      say(step, { ok: false, code: error.code, message: error.message, details: error.details });
      return undefined;
    }
  };
  const opened = await contract("10d. Alice puts 10 of her token up for sale, for 3 ada", alice, "/v1/contracts/open", { kind: "sell", wallet: alice.accounts[0].reward, terms: { thing: { unit: kept, quantity: "10" }, price: { unit: "lovelace", quantity: String(3n * ADA) }, lasts: DAY } }, (hex) => alice.signCoins(hex));
  if (!opened) return undefined;
  hash.open = opened.txHash;
  const id = opened.contract.id;
  // cardafin offers "buy" once it has seen the contract in a block.
  await waitFor("the contract open, as cardafin tells it", async () => {
    const c = (await grace.call(`/v1/contracts/one?id=${encodeURIComponent(id)}&wallets=${side.reward}`)).contract;
    return c.status === "open" && !c.waiting;
  }, 90);
  if (!(await together("10d")) || !onlyBesideTokens("10d")) return undefined;
  before = mainAda();
  const coinBefore = mainCoins()[0];
  const sideKept = sideHolds()[kept] ?? 0n;
  const bought = await contract("10d. Grace buys it from her paid-into account: the coin in /0 that holds tokens pays, and stands as collateral", grace, "/v1/contracts/act", { id, wallet: side.reward, action: "buy", input: {} }, (hex) => grace.signCoins(hex));
  if (!bought) return undefined;
  hash.buy = bought.txHash;
  const tx = bought.signed.tx;
  const collateralIsTheCoin = tx.collateral.length === 1 && `${tx.collateral[0].txHash}#${tx.collateral[0].outputIndex}` === coinBefore.ref;
  const returnsTokens = BigInt(tx.collateralReturn?.assets?.[kept] ?? 0) === coinBefore.tokens[kept];
  const okCollateral = collateralIsTheCoin && returnsTokens;
  if (!okCollateral) failed += 1;
  say("10d. the collateral", { ok: okCollateral, theCoinWithTheTokens: coinBefore.ref, collateral: tx.collateral, collateralReturn: tx.collateralReturn, totalCollateral: tx.totalCollateral ?? null });
  await waitFor("the 10 bought, in Grace's paid-into account", () => (sideHolds()[kept] ?? 0n) === sideKept + 10n, 90);
  const lovelace = mainAda();
  // The price is 3 ada; the paid-into account's own coin gives a little of it, the fee comes on top.
  const okAfter = keptInMain() === had + 60n && before - lovelace > 1n * ADA && before - lovelace < 8n * ADA;
  if (!okAfter) failed += 1;
  say("10d: Grace /0 after, asked of the node", { ok: okAfter, tokenStillThere: String(keptInMain()), paidByMain: String(before - lovelace), coins: mainCoins().map((c) => ({ ref: c.ref, lovelace: c.lovelace, tokens: c.tokens })) });
  await agree("10d", [grace, alice]);
  say("10. borrowing beside tokens: the transactions", hash);
  return hash;
}

/**
 * 11. A profile made anew with a wallet whose next account was used on the chain before. Frank's account /1 is
 * given ada first (the phrase was used elsewhere). His wallet shares /0, /1 and /2: cardafin must list /1 as his,
 * have payments to @frank land on a one-time address of /2 (a key his wallet holds), and build a payment out of
 * that money which the node takes. (That the Web Wallet itself shares /2 is e2e/devnet-journey.mjs.)
 */
async function usedNextAccount(base, stamp, alice) {
  // Before he has a profile: his account /1 holds ada (given now, unless an earlier run on this devnet left some).
  const entropy = await mnemonicToEntropy(TEST_WALLETS.find((w) => w.id === "frank").mnemonic);
  const second = await hdAccount(entropy, 1);
  const usedAt = bech32Address(addressOf.base(0, (await second.key(ROLE.external, 0)).keyHash, (await second.stakeKey()).keyHash));
  if (nodeHoldings([usedAt]).lovelace < 20n * ADA) {
    const had = nodeHoldings([usedAt]).lovelace;
    await faucet(usedAt, 30);
    await waitFor("the faucet's coin in Frank /1", () => nodeHoldings([usedAt]).lovelace >= had + 30n * ADA);
  }
  // His wallet shares the accounts in use, the ones after them that were used, and the first unused one. Here: six
  // keys, so that on a devnet this has run on before there is still an unused one among them.
  const frank = await person(base, "frank", `frank-${stamp}@example.com`, `frank_${stamp}`, 6);
  const addressesOf = (a) => [...a.external, ...a.internal, ...a.oneTime];
  const wallets = (await frank.call("/v1/accounts/wallets")).wallets ?? [];
  const listed = wallets.flatMap((w) => w.stakeAccounts.map((a) => ({ account: a.accountIndex, yours: a.yours, lovelace: String(a.lovelace) })));
  const available = wallets.flatMap((w) => (w.available ?? []).map((a) => a.accountIndex));
  const receiving = await frank.call("/v1/accounts/receiving");
  const inbox = frank.accounts.find((a) => a.reward === receiving.inbox?.rewardAddress);
  const one = listed.find((a) => a.account === 1);
  const unusedOnTheNode = inbox ? nodeCoins(addressesOf(inbox)).length === 0 : false;
  const okListed = Boolean(one?.yours) && BigInt(one?.lovelace ?? 0) >= 20n * ADA && Boolean(inbox) && inbox.index >= 2 && available.includes(inbox.index) && unusedOnTheNode && receiving.receiveInto?.private === true;
  if (!okListed) failed += 1;
  say("11. Frank's wallet shared an account /1 that was used before", { ok: okListed, listedAsHis: listed, offeredAsTheNext: available, paidInto: receiving.inbox ? { account: receiving.inbox.accountIndex, rewardAddress: receiving.inbox.rewardAddress } : null, private: receiving.receiveInto?.private, thatAccountHoldsNothingOnTheNode: unusedOnTheNode });
  if (!okListed) return undefined;

  const paid = await send(`11a. Alice pays @${frank.username} 12 ada`, alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: frank.username }, amounts: { lovelace: String(12n * ADA) }, payFrom: alice.accounts.map((a) => a.reward) });
  if (!paid) return undefined;
  const landed = inspectTx(hexToBytes(paid.quote.txHex)).value.outputs[0].address;
  const slot = inbox.oneTime.indexOf(landed);
  const okLanded = paid.quote.summary.to.oneTime === true && slot >= 0 && nodeHoldings([landed]).lovelace === 12n * ADA;
  if (!okLanded) failed += 1;
  say("11a. where it landed", { ok: okLanded, oneTime: paid.quote.summary.to.oneTime, address: landed, account: inbox.index, oneTimeAddressNumber: slot, theNodeHoldsThere: nodeHoldings([landed]) });
  await agree("11a", [alice, frank]);
  await inHistory("11a", frank, paid.txHash);

  // The money can be spent: a key of the wallet signs for the one-time address, and the node takes it.
  // (Ten of the twelve: what is left is enough to come back as change. All but a crumb would hand the crumb to the fee.)
  const spent = await send(`11b. Frank pays an address of Alice's 10 ada out of account /${inbox.index}, where he was paid`, frank, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { address: alice.accounts[0].external[4] }, amounts: { lovelace: String(10n * ADA) }, payFrom: inbox.reward });
  if (!spent) return undefined;
  const spentIt = inspectTx(hexToBytes(spent.quote.txHex)).value.inputs.some((i) => i.txHash === paid.txHash);
  const okSpent = spentIt && nodeHoldings([landed]).lovelace === 0n && BigInt(spent.quote.summary.fee) < 200_000n;
  if (!okSpent) failed += 1;
  say("11b. the coin he was paid is spent", { ok: okSpent, spendsThePayment: spentIt, leftAtTheOneTimeAddress: nodeHoldings([landed]).lovelace });
  await agree("11b", [alice, frank]);

  // A second payment lands in the same account, at the next one-time address: where he is paid does not move.
  const again = await send(`11c. Alice pays @${frank.username} 5 ada more`, alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: frank.username }, amounts: { lovelace: String(5n * ADA) }, payFrom: alice.accounts.map((a) => a.reward) });
  if (!again) return undefined;
  const landedAgain = inspectTx(hexToBytes(again.quote.txHex)).value.outputs[0].address;
  const okAgain = inbox.oneTime.indexOf(landedAgain) > slot && (await frank.call("/v1/accounts/receiving")).inbox?.rewardAddress === inbox.reward;
  if (!okAgain) failed += 1;
  say("11c. the same account, the next one-time address", { ok: okAgain, address: landedAgain, account: inbox.index, oneTimeAddressNumber: inbox.oneTime.indexOf(landedAgain) });
  await agree("11c", [alice, frank]);
  return { paid: paid.txHash, spent: spent.txHash, again: again.txHash };
}

// --- the proof ------------------------------------------------------------------------------------

const server = await startCardafin(arg("base", ""));
try {
  const base = server.base;
  const networks = await (await fetch(`${base}/v1/networks`)).json();
  const health = await (await fetch(`${base}/v1/health`)).json();
  say("the server", { base, network: networks.current, realMoney: networks.realMoney, chain: health.chain, nodeTip: nodeTip() });
  if (networks.current !== "Local") throw new Error(`this server is on ${networks.current}, not on the devnet ("Local")`);

  const stamp = Date.now().toString(36);
  const alice = await person(base, "alice", `alice-${stamp}@example.com`, `alice_${stamp}`);
  const bob = await person(base, "bob", `bob-${stamp}@example.com`, `bob_${stamp}`);
  say("people", { alice: { username: alice.username, accounts: alice.accounts.map((a) => a.reward) }, bob: { username: bob.username, accounts: bob.accounts.map((a) => a.reward) } });

  // Alice's money is spread on purpose: three receive addresses of her first account and one of her second.
  const of = (account) => nodeHoldings([...account.external, ...account.internal]).lovelace;
  const before = alice.nodeHoldings();
  let asked = 0n;
  if (of(alice.accounts[0]) < 170n * ADA) {
    for (const i of [0, 1, 2]) await faucet(alice.accounts[0].external[i], 60);
    asked += 180n;
  }
  if (of(alice.accounts[1]) < 150n * ADA) {
    await faucet(alice.accounts[1].external[0], 200);
    asked += 200n;
  }
  if (asked > 0n) await waitFor("the faucet's coins", () => alice.nodeHoldings().lovelace >= before.lovelace + asked * ADA);
  say("funded", { alice: alice.nodeHoldings(), bob: bob.nodeHoldings() });
  await agree("after the faucet", [alice, bob]);
  // `--only 11`: that step alone (it can be made again on a devnet the rest has run on).
  if (arg("only", "") === "11") {
    await usedNextAccount(base, stamp, alice);
    throw Object.assign(new Error("--only 11: the other steps were not made"), { only: true });
  }
  // `--only 9`: Bob's staking alone (with --wait-rewards, once rewards are due). `--only 8`: the refusals alone.
  if (arg("only", "") === "9") {
    await staking(bob);
    throw Object.assign(new Error("--only 9: the other steps were not made"), { only: true });
  }
  if (arg("only", "") !== "8") {

  // 1. An ada payment, to a username.
  const pay = await send("1. Alice pays @bob 25 ada", alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: bob.username }, amounts: { lovelace: String(25n * ADA) }, payFrom: alice.accounts[0].reward, note: "Lunch" });
  if (pay) {
    await agree("1", [alice, bob]);
    await inHistory("1", alice, pay.txHash);
    await inHistory("1", bob, pay.txHash);
  }

  // 2. More than any one coin holds: several coins at several addresses go in, and change comes back.
  const big = await send("2. Alice pays @bob 100 ada out of several addresses, with change", alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: bob.username }, amounts: { lovelace: String(100n * ADA) }, payFrom: alice.accounts[0].reward });
  if (big) {
    if (big.quote && inspectTx(hexToBytes(big.quote.txHex)).value.inputs.length < 2) say("2. note", { note: "one coin was enough: not a several-coin payment this time" });
    await agree("2", [alice, bob]);
    await inHistory("2", bob, big.txHash);
  }

  // 4. Make a token (CIP-25 metadata travels in the transaction).
  const mint = await send("4. Alice makes 1,000 PROOF (with CIP-25 metadata)", alice, "/v1/assets/mint", "/v1/assets/submit", { payFrom: alice.accounts[0].reward, kind: "token", name: "Proof", ticker: "PROOF", quantity: "1000", decimals: 0, description: "Made on the local devnet", policy: { open: true } });
  const unit = mint?.unit ?? mint?.quote?.summary?.unit;
  if (mint) {
    await agree("4", [alice]);
    const info = await alice.call(`/v1/assets/info?unit=${unit}`).catch((e) => ({ error: e.message }));
    say("4. the token, as cardafin tells it", { unit, info });
  }

  if (unit) {
    // 5. Send some of the token.
    const token = await send("5. Alice sends @bob 250 PROOF", alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: bob.username }, amounts: { [unit]: "250" }, payFrom: alice.accounts[0].reward });
    if (token) {
      say("5. min-ada", { travelsWithTheToken: token.quote.summary?.minAdaAdded, sends: token.quote.summary?.sends });
      await agree("5", [alice, bob]);
      await inHistory("5", bob, token.txHash);
    }
    // 6. …and Bob sends some back, with ada in the same payment.
    const back = await send("6. Bob sends @alice 100 PROOF and 3 ada back", bob, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: alice.username }, amounts: { [unit]: "100", lovelace: String(3n * ADA) }, payFrom: bob.accounts[0].reward });
    if (back) await agree("6", [alice, bob]);
    // 7. Burn.
    const burn = await send("7. Alice burns 500 PROOF", alice, "/v1/assets/burn", "/v1/assets/submit", { unit, quantity: "500", payFrom: alice.accounts[0].reward });
    if (burn) await agree("7", [alice, bob]);
  }

  // 10, 11. The two faults found on this devnet (see each): done while Alice's first account still has its ada.
  if (unit) await borrowingBesideTokens(base, stamp, alice, bob, unit);
  await usedNextAccount(base, stamp, alice);

  // 3. Out of two accounts at once (two stake keys), to an address rather than a person.
  // All of the first account's ada and 40 of the second's: the first is left with a crumb, which must not become fee.
  const firstHas = of(alice.accounts[0]);
  const two = await send(`3. Alice pays an address of Bob's ${Number(firstHas + 40n * ADA) / 1e6} ada out of two of her accounts`, alice, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { address: bob.accounts[0].external[3] }, amounts: { lovelace: String(firstHas + 40n * ADA) }, payFrom: alice.accounts.map((a) => a.reward) });
  if (two) {
    if (BigInt(two.quote.summary.fee) !== leastFee((await alice.sign(two.quote.txHex)).size)) {
      failed += 1;
      say("3. fee", { ok: false, error: "more fee than the size asks for", fee: two.quote.summary.fee });
    }
    await agree("3", [alice, bob]);
  }

  // 3b. The case that overpaid before it was fixed: the first account can give all but a crumb (less than an
  // output may hold). The crumb must come back with the second account's change, not be paid as fee.
  const judy = await person(base, "judy", `judy-${stamp}@example.com`, `judy_${stamp}`);
  const judyHad = judy.nodeHoldings().lovelace;
  await faucet(judy.accounts[0].external[0], 30);
  await faucet(judy.accounts[1].external[0], 100);
  await waitFor("the faucet's coins", () => judy.nodeHoldings().lovelace >= judyHad + 130n * ADA);
  await agree("3b. after the faucet", [judy]);
  const crumb = await send("3b. Judy pays @bob 60 ada: all but a crumb of her first account, the rest from her second", judy, "/v1/accounts/send/quote", "/v1/accounts/send/submit", { to: { username: bob.username }, amounts: { lovelace: String(60n * ADA) }, payFrom: judy.accounts.map((a) => a.reward) });
  if (crumb) {
    const size = (await judy.sign(crumb.quote.txHex)).size;
    const exact = BigInt(crumb.quote.summary.fee) === leastFee(size);
    if (!exact) failed += 1;
    say("3b. fee", { ok: exact, fee: crumb.quote.summary.fee, leastFeeForThatSize: String(leastFee(size)), from: crumb.quote.summary.from });
    await agree("3b", [judy, bob]);
  }

  // 9. Staking, as transactions the wallet signs: choose a pool (registration, its deposit, delegation), change
  // pool, take rewards, stop (the deposit back). After each the node's own ledger is asked about the stake address.
  await staking(bob);
  await stakingOnBorrowedAda(base, stamp);
  }

  // 8. Refusals: cardafin's own words, before anything reaches the node.
  await refused("8a. more ada than Bob has", () => bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(5_000_000n * ADA) }, payFrom: bob.accounts[0].reward }), /not enough|more .* than|insufficient/i);
  await refused("8b. a token Bob does not have", () => bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { ["ab".repeat(28) + "00"]: "5" }, payFrom: bob.accounts[0].reward }), /not enough|does not have|do not have|insufficient|no such/i);
  // …and the node's: the same signed payment handed in twice. The second spends coins that are gone.
  const again = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(2n * ADA) }, payFrom: bob.accounts[0].reward });
  const signedAgain = await bob.sign(again.txHex);
  const first = await bob.call("/v1/accounts/send/submit", { id: again.id, witnessSetHex: signedAgain.witnessSetHex });
  await waitFor("the payment in the node's ledger", () => nodeHasTx(first.txHash));
  // Handed in a second time (a double click, a retry after a lost answer): cardafin answers as it did the first
  // time and sends nothing twice. Bob's ledger, asked of the node, is what it was after the first.
  const afterFirst = json(bob.nodeHoldings());
  const second = await bob.call("/v1/accounts/send/submit", { id: again.id, witnessSetHex: signedAgain.witnessSetHex }).catch((e) => ({ refused: { code: e.code, message: e.message, details: e.details } }));
  await sleep(4000);
  const sameAnswer = second.txHash === first.txHash && json(bob.nodeHoldings()) === afterFirst;
  if (!sameAnswer) failed += 1;
  say("8c. the same payment handed in a second time: the same answer, and nothing sent twice", { ok: sameAnswer, first: first.txHash, second });
  // A payment to the same person started again is a new version of the same payment: a signature over the
  // version before it is told "replaced", and nothing reaches the node.
  const v1 = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(2n * ADA) }, payFrom: bob.accounts[0].reward });
  const v1Signed = await bob.sign(v1.txHex);
  const v2 = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(3n * ADA) }, payFrom: bob.accounts[0].reward }).catch((e) => ({ refused: { code: e.code, message: e.message, details: e.details } }));
  if (v2.refused) say("8g. a payment started again", { ok: true, skipped: true, note: "cardafin would not build the second version yet", refusedWith: v2.refused });
  else {
    await refused("8g. a payment started again: the signature over the version before it", () => bob.call("/v1/accounts/send/submit", { id: v1.id, witnessSetHex: v1Signed.witnessSetHex, version: v1.version }), /replaced by a newer one/);
    const sentV2 = await bob.call("/v1/accounts/send/submit", { id: v2.id, witnessSetHex: (await bob.sign(v2.txHex)).witnessSetHex, version: v2.version });
    await waitFor("the newest version in the node's ledger", () => nodeHasTx(sentV2.txHash));
    say("8g. the newest version is the one that is sent", { ok: true, txHash: sentV2.txHash, versions: [v1.version, v2.version], sameId: v1.id === v2.id });
  }
  // Two payments built out of the same coins: the node takes the first and must refuse the second. (To two
  // people: one person has one open payment to another, so a second to the same person would replace the first.)
  const heidi = await person(base, "heidi", `heidi-${stamp}@example.com`, `heidi_${stamp}`);
  const one = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(2n * ADA) }, payFrom: bob.accounts[0].reward });
  const other = await bob.call("/v1/accounts/send/quote", { to: { username: heidi.username }, amounts: { lovelace: String(4n * ADA) }, payFrom: bob.accounts[0].reward }).catch((e) => ({ refused: { code: e.code, message: e.message, details: e.details } }));
  if (other.refused) say("8e. a second payment out of coins a first one is waiting on", { ok: true, note: "cardafin would not build it", refusedWith: other.refused });
  else {
    const sameCoins = inspectTx(hexToBytes(one.txHex)).value.inputs.some((i) => inspectTx(hexToBytes(other.txHex)).value.inputs.some((j) => i.txHash === j.txHash && i.outputIndex === j.outputIndex));
    const sentOne = await bob.call("/v1/accounts/send/submit", { id: one.id, witnessSetHex: (await bob.sign(one.txHex)).witnessSetHex });
    await waitFor("the payment in the node's ledger", () => nodeHasTx(sentOne.txHash));
    if (sameCoins) await refused("8e. a second payment that spends the coins the first one spent (the node's refusal)", async () => bob.call("/v1/accounts/send/submit", { id: other.id, witnessSetHex: (await bob.sign(other.txHex)).witnessSetHex }), /./);
    else say("8e. a second payment out of the same account", { ok: true, note: "cardafin built it out of other coins, so there was nothing for the node to refuse" });
  }
  // A signature that does not verify, from the right key: the node's refusal, unless cardafin catches it first.
  const forged = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(2n * ADA) }, payFrom: bob.accounts[0].reward });
  const forgedSigned = await bob.sign(forged.txHex);
  const spoiled = forgedSigned.witnesses.map((w) => ({ vkey: w.vkey, signature: (w.signature[0] === "0" ? "1" : "0") + w.signature.slice(1) }));
  await refused("8f. a signature that does not verify", () => bob.call("/v1/accounts/send/submit", { id: forged.id, witnessSetHex: bytesToHex(encodeWitnessSet(spoiled)) }), /./);
  // A signature that is not the key's: cardafin must not hand it on, or the node must refuse it.
  const bad = await bob.call("/v1/accounts/send/quote", { to: { username: alice.username }, amounts: { lovelace: String(2n * ADA) }, payFrom: bob.accounts[0].reward });
  const signedBad = await alice.sign(bad.txHex);
  await refused("8d. signed by the wrong wallet", () => bob.call("/v1/accounts/send/submit", { id: bad.id, witnessSetHex: signedBad.witnessSetHex }), /sign/i);
  await agree("at the end", [alice, bob]);
} catch (error) {
  if (!error?.only) failed += 1;
  say("stopped", { ok: Boolean(error?.only), error: error instanceof Error ? error.message : String(error), details: error?.details });
} finally {
  await server.stop();
}
say("done", { failed });
process.exitCode = failed > 0 ? 1 : 0;
