// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Expectation and reality.
//
// In December 2026 two weeks of ordinary use were pushed through the API as
// eight people, and every place where cardafin did not behave as a
// reasonable person expects was written down. Each was fixed; this file is
// the list, kept true. It runs the demo seed (scripts/demo-seed.mjs) against
// the dev console in this process — the same people, the same fortnight —
// and then asks what a person would ask. One test per expectation, in the
// order of the list.
//
// TEST WALLETS ONLY. Nothing here leaves the process.

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFile } from "node:fs/promises";

import { TestInbox } from "../adapters/memory/inbox.ts";
import { hexToBytes } from "../core/assets.ts";
import { inspectTx } from "../core/tx.ts";
import { createDevHandler } from "./dev-server.ts";

type Call = (path: string, body?: unknown) => Promise<any>;
type Person = { call: Call; handle: string; username: string; email: string; sign: (txHex: string) => Promise<string>; reward: (wallet?: string, index?: number) => string; keys: Map<string, unknown> };

const inbox = new TestInbox();
// The watcher is left off (it would keep the process alive); what it adds is tested in payment-watcher.test.ts and watch.contract.ts.
const handler = createDevHandler("Preview", { logSink: () => {}, inbox, watch: false });
const server = createServer((req, res) => void handler(req, res));
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
test.after(() => server.close());

// The seed is a plain script (it signs with the test wallet's own code): loaded as it is.
const { seedDemo } = (await import(new URL("../../scripts/demo-seed.mjs", import.meta.url).href)) as { seedDemo: (o: { base: string; say: (line: string) => void }) => Promise<{ who: Record<string, Person>; failures: { label: string; error: string }[]; addWallet: (p: Person, spec: unknown) => Promise<unknown>; oldPhone: unknown }> };
const report: string[] = [];
const seeded = await seedDemo({ base, say: (line) => report.push(line) });
const { maya, ben, nadia, drip, stall, kai, sam, lucky, oak } = seeded.who as { [name in "maya" | "ben" | "nadia" | "drip" | "stall" | "kai" | "sam" | "lucky" | "oak"]: Person };

/** A call that answers the error instead of throwing: { status, code, message, reason }. */
const tried = async (p: Person, path: string, body?: unknown): Promise<any> => {
  try {
    return await p.call(path, body);
  } catch (e) {
    const err = e as { status?: number; code?: string; message: string; details?: { reason?: string } };
    return { refused: true, status: err.status, code: err.code, message: err.message.replace(/^\S+: \d+ \S+ /, ""), reason: err.details?.reason, details: err.details };
  }
};
const anyone = async (path: string): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${base}${path}`);
  return { status: res.status, body: await res.json().catch(() => ({})) };
};
const search = async (p: Person, q: string): Promise<{ known: string[]; others: string[]; all: any[]; you: any; raw: any }> => {
  const r = await tried(p, `/v1/accounts/payees?q=${encodeURIComponent(q)}`);
  return { known: (r.known ?? []).map((x: any) => x.username), others: (r.others ?? []).map((x: any) => x.username), all: r.people ?? [], you: r.you ?? null, raw: r };
};
const ADA = (n: number): string => String(Math.round(n * 1_000_000));

test("the seed itself: everything is made, through the API, and spread over two weeks by the dev console's clock", async () => {
  assert.deepEqual(seeded.failures, [], report.join("\n"));
  const history = await maya.call("/v1/accounts/history");
  const days = new Set(history.items.filter((i: any) => i.madeWith === "cardafin").map((i: any) => new Date(i.at).toISOString().slice(0, 10)));
  assert.ok(days.size >= 10, `what was made with cardafin falls on ${days.size} different days`);
  assert.equal((await anyone("/dev/clock")).body.offsetMs, 0, "the clock is the real time again when the seed is done");
  // The route is the dev console's alone: the hosted server's files do not know it.
  for (const file of ["server.ts", "hosted.ts", "router.ts"]) assert.equal((await readFile(new URL(`./${file}`, import.meta.url), "utf8")).includes("/dev/clock"), false, `${file} has no clock route`);
});

test("1. finding people: those you know by any part of a name, strangers by the start of a username — few, payable or told why, never the hidden or the blocked", async () => {
  assert.deepEqual((await search(maya, "Ben Okafor")).known, ["ben"], "a display name, with its space");
  assert.deepEqual((await search(maya, "OKAFOR")).known, ["ben"], "any case, any part");
  assert.deepEqual((await search(maya, "coffee")).known, ["dripcoffee"], "the middle of a username");
  assert.deepEqual((await search(maya, "landlord")).known, ["oakstreet"], "your own name for them");
  assert.deepEqual((await search(maya, "closed on mondays")).known, ["dripcoffee"], "your own note about them");
  const me = await search(maya, "@maya");
  assert.deepEqual([me.known, me.others, me.you?.message], [[], [], "That is you. To move money between your own accounts, use Move."]);
  assert.ok((await search(maya, "ma")).all.every((p: any) => p.username !== "maya"), "never offered yourself");

  // Strangers: Sam knows only Maya.
  assert.deepEqual((await search(sam, "to")).others, [], "two letters do not look among strangers");
  assert.deepEqual((await search(sam, "tok")).others, ["tokenstall"], "three do, by how the username begins");
  assert.deepEqual((await search(sam, "stall")).others, [], "not by the middle of it");
  assert.deepEqual((await search(sam, "Token Stall")).others, [], "nor by the name they show");
  assert.deepEqual((await search(sam, "@ben")).others, ["ben"], "the whole username, typed exactly, finds its owner");
  assert.deepEqual((await search(sam, "kai")).all, [], "somebody hidden is not found");
  assert.deepEqual((await search(sam, "@kai_quiet")).all, [], "not even by the whole name");
  assert.deepEqual((await search(maya, "@kai")).known, ["kai_quiet"], "but people he deals with still find him");
  assert.deepEqual((await search(maya, "lucky")).all, [], "somebody you blocked is not offered");
  // Somebody who paid her knows her name already: they still see it, with the words a paused person's payers get. The block is not told.
  assert.deepEqual((await search(lucky, "@maya")).all.map((p: any) => [p.canPay, p.why]), [[false, "@maya is not taking payments right now"]]);
  for (const p of (await search(maya, "@ben")).all) assert.deepEqual([typeof p.canPay, p.canPay ? p.why : typeof p.why], [p.canPay ? "boolean" : "boolean", p.canPay ? null : "string"], "each says whether it can be paid, and if not why");

  // Hidden names are passed over before the five are counted, not after.
  const names = Array.from({ length: 7 }, (_, i) => `zed${i}`);
  // (made straight in the directory: seven sign-ups add nothing to what is tested)
  const made: Person[] = [];
  for (const [i, name] of names.entries()) {
    const email = `${name}@example.com`;
    let cookie = "";
    const call: Call = async (path, body) => {
      const res = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      for (const c of res.headers.getSetCookie()) if (c.startsWith("cardafin_session=")) cookie = c.split(";")[0]!;
      return res.json();
    };
    await call("/v1/sessions/email/start", { email });
    await call("/v1/sessions/email/verify", { email, code: "111111" });
    await call("/v1/profiles/username", { username: name });
    if (i < 5) await call("/v1/accounts/receiving", { findByUsername: false });
    made.push({ call } as Person);
  }
  const zeds = await search(sam, "zed");
  assert.deepEqual(zeds.others, ["zed5", "zed6"], "five hidden names in front do not hide the two that can be found");
  assert.ok(zeds.all.every((p: any) => p.canPay === false && /they have not added a wallet$/.test(p.why)), "and each says why it cannot be paid yet");

  // The directory cannot be walked: a plain refusal after a minute's worth.
  let last: any;
  for (let i = 0; i < 40; i++) last = await tried(sam, `/v1/accounts/payees?q=qq${String.fromCharCode(97 + (i % 26))}${i}`);
  assert.deepEqual([last.status, last.code, last.message], [429, "RATE_LIMITED", "You are searching very fast. Wait a minute, then try again."]);
  assert.deepEqual((await search(maya, "Ben Okafor")).known, ["ben"], "somebody else is not slowed by it");
});

test("2. paying an email promises nothing: an invitation, no money held — and the payer's own reminder of what they wanted to send", async () => {
  const answer = await maya.call("/v1/accounts/send/quote", { to: { email: "someone-new@example.com" }, amounts: { lovelace: ADA(5) }, note: "Hello" });
  assert.deepEqual(answer, { status: "emailed", to: { label: "someone-new@example.com", via: "email" }, message: "We emailed them an invitation. Nothing has been sent. You can pay them once they accept." });
  const member = await maya.call("/v1/accounts/send/quote", { to: { email: oak.email }, amounts: { lovelace: ADA(5) } });
  assert.equal(member.message, answer.message, "a member's address gets the very same answer");
  const activity = JSON.stringify(await maya.call("/v1/accounts/activity"));
  assert.equal(activity.includes("someone-new@example.com"), false, "nothing is recorded as a payment");

  const mails = inbox.list().map((m) => ({ to: m.to, subject: m.subject, text: m.text }));
  for (const m of mails) assert.doesNotMatch(`${m.subject} ${m.text}`, /get the money|will arrive|is waiting for you|held for you/i, "no email promises money");
  const invitation = mails.find((m) => m.to === "theo@example.com");
  assert.ok(invitation && !/15|Bike parts/.test(invitation.text), "the invitation carries nothing its sender wrote: no amount, no note");
  const accepted = mails.find((m) => m.to === maya.email && /Someone you wanted to pay/.test(m.subject));
  assert.ok(accepted, "the payer is emailed when the person accepts");
  assert.match(accepted.text, /You had wanted to send ₳18\.00, with the note “Yoga class, four sessions”\./);
  assert.match(accepted.text, /Nothing has been sent yet\./);
  assert.match(accepted.text, /\/send\?to=%40nadia&amount=18&note=Yoga\+class%2C\+four\+sessions/, "and a link that opens Send filled in");
});

test("3. 'find me by username' off: a stranger gets, on every route, the answer for a name nobody has; people he already deals with can still pay him", async () => {
  const same = (hidden: any, nobody: any, what: string) => assert.deepEqual({ ...hidden, message: hidden.message.replace("kai_quiet", "X") }, { ...nobody, message: nobody.message.replace("nobody_zz", "X") }, what);
  for (const [what, path, body] of [
    ["paying", "/v1/accounts/send/quote", (username: string) => ({ to: { username }, amounts: { lovelace: ADA(2) } })],
    ["blocking", "/v1/accounts/blocked", (username: string) => ({ username })],
    ["unblocking", "/v1/accounts/blocked/remove", (username: string) => ({ username })],
    ["adding to People", "/v1/accounts/book/people", (username: string) => ({ username })],
    ["naming in People", "/v1/accounts/book/people/update", (username: string) => ({ username, name: "K" })],
    ["removing from People", "/v1/accounts/book/people/remove", (username: string) => ({ username })],
    ["asking for a payment", "/v1/accounts/requests", (username: string) => ({ to: { username }, amounts: { lovelace: ADA(2) } })],
    ["a wallet asking where to pay", "/v1/accounts/pay-address", (username: string) => ({ to: `@${username}` })],
  ] as const) {
    const hidden = await tried(ben, path, body("kai_quiet"));
    const nobody = await tried(ben, path, body("nobody_zz"));
    assert.equal(hidden.refused, true, `${what}: refused`);
    same(hidden, nobody, `${what}: the same answer as for a name nobody has`);
  }
  assert.equal((await anyone("/v1/profiles/public?u=kai_quiet")).status, (await anyone("/v1/profiles/public?u=nobody_zz")).status, "no public profile");
  // Kai paid Maya (and she paid him): she can still pay him by name, and block him if she must.
  const quote = await maya.call("/v1/accounts/send/quote", { to: { username: "kai_quiet" }, amounts: { lovelace: ADA(3) }, payFrom: maya.reward("heidi", 0) });
  assert.equal(quote.summary.to.label, "@kai_quiet");
  await maya.call("/v1/accounts/send/cancel", { id: quote.id });
  // And somebody he added to his own People can, too.
  assert.equal((await tried(nadia, "/v1/accounts/send/quote", { to: { username: "kai_quiet" }, amounts: { lovelace: ADA(2) } })).reason, "not-found");
  await kai.call("/v1/accounts/book/people", { username: "nadia" });
  const now = await nadia.call("/v1/accounts/send/quote", { to: { username: "kai_quiet" }, amounts: { lovelace: ADA(2) } });
  assert.equal(now.status, "open");
  await nadia.call("/v1/accounts/send/cancel", { id: now.id });
});

test("4. stop payments to a wallet: said in full before, exactly true after, undone by adding the wallet again — and with one wallet, pause", async () => {
  // What the seed did to "Old phone".
  const removed = (await maya.call("/v1/accounts/wallets/removed")).wallets;
  assert.deepEqual(removed.map((w: any) => w.name), ["Old phone"]);
  const wallets = (await maya.call("/v1/accounts/wallets")).wallets;
  assert.equal(wallets.some((w: any) => w.name === "Old phone"), false, "it is off the profile");
  const given = (await maya.call("/v1/accounts/receiving/addresses")).addresses;
  assert.deepEqual(given.filter((a: any) => a.fromRemovedWallet).map((a: any) => [a.label, a.status]), [["Theo: deposit for the van", "waiting"]], "the address given from it stays listed, marked");
  const contracts = (await maya.call("/v1/contracts/mine")).contracts;
  assert.equal(contracts.filter((c: any) => c.fromRemovedWallet && c.status === "open").length, 1, "the open contract it is part of stays in Yours, marked");
  assert.equal(contracts.length, 7, "and no other contract went missing");
  assert.equal((await maya.call("/v1/accounts/receiving")).receiveInto.walletName, "Grace", "payments to @maya still go where they went");

  // Before confirming: everything that will happen, in sentences, with no path in them.
  const grace = wallets.find((w: any) => w.name === "Grace");
  const preview = await maya.call(`/v1/accounts/wallet/stop-payments?id=${grace.id}`);
  assert.equal(preview.canStop, true);
  assert.deepEqual([preview.now.walletName, preview.now.receiving.private, preview.after.walletName, preview.after.receiving.private, preview.changes], ["Grace", true, "Heidi", false, true]);
  assert.ok(preview.after.receiving.why && preview.after.receiving.fix, "why it will not be private, and what to do");
  assert.ok(preview.contracts.length >= 3 && preview.requests.length >= 1, "what hangs on it is listed");
  const said = preview.says.join(" ");
  assert.match(said, /Payments to @maya will go to Heidi/);
  assert.match(said, /They will not be private\./);
  assert.match(said, /is not lost and does not move/);
  assert.match(said, /Whoever holds its recovery phrase can reach it\. cardafin cannot recover it\./);
  assert.match(said, /You can add the wallet again at any time\./);
  assert.doesNotMatch(said, /\/v1\/|POST |GET |unlink/i);
  assert.equal((await tried(maya, "/v1/accounts/wallet/stop-payments", { id: grace.id })).refused, true, "nothing happens without a confirmation");
  assert.equal((await maya.call("/v1/accounts/wallets")).wallets.length, wallets.length, "and the preview changed nothing");

  // Adding the wallet again: it is back, with what hung on it.
  assert.ok(await seeded.addWallet(maya, seeded.oldPhone), "the wallet signs a link message again");
  assert.deepEqual((await maya.call("/v1/accounts/wallets/removed")).wallets, []);
  assert.ok((await maya.call("/v1/accounts/wallets")).wallets.some((w: any) => w.name === "Old phone"), "under its own name");
  assert.equal((await maya.call("/v1/accounts/receiving/addresses")).addresses.some((a: any) => a.fromRemovedWallet), false);
  assert.equal((await maya.call("/v1/contracts/mine")).contracts.some((c: any) => c.fromRemovedWallet), false);

  // One wallet: it cannot go, and pausing is offered instead.
  const only = (await ben.call("/v1/accounts/wallets")).wallets[0];
  const one = await ben.call(`/v1/accounts/wallet/stop-payments?id=${only.id}`);
  assert.deepEqual([one.canStop, one.pause.offered, one.pause.says], [false, true, "Pause payments to my @ben"]);
  const refused = await tried(ben, "/v1/accounts/wallet/stop-payments", { id: only.id, confirm: true });
  assert.deepEqual([refused.status, refused.reason], [409, "last-wallet"]);
  assert.doesNotMatch(refused.message, /\/v1\//);
  assert.deepEqual(await ben.call("/v1/accounts/receiving/pause", { paused: true }), { paused: true, says: "Payments to your name are paused. People who try are told you are not taking payments right now." });
  const told = await tried(maya, "/v1/accounts/send/quote", { to: { username: "ben" }, amounts: { lovelace: ADA(2) } });
  assert.deepEqual([told.reason, told.message], ["not-taking-payments", "@ben is not taking payments right now"]);
  const found = (await search(maya, "@ben")).all[0];
  assert.deepEqual([found.canPay, found.why], [false, "@ben is not taking payments right now"]);
  assert.equal((await ben.call("/v1/accounts/receiving")).paused, true);
  await ben.call("/v1/accounts/receiving/pause", { paused: false });
  assert.equal((await search(maya, "@ben")).all[0].canPay, true, "and taken up again any time");

  // The message that used to carry an API path.
  const linked = await tried(ben, "/v1/accounts/stake-accounts/remove", { rewardAddress: ben.reward() });
  assert.equal(linked.message, "This account signs you in, so it cannot simply be taken off. Open its wallet and choose Stop payments to this wallet.");
});

test("5. whether payments by name are private is said to the owner, truthfully, and they are told when it stops; two payers never share an address", async () => {
  const mine = (await maya.call("/v1/accounts/receiving")).receiving;
  assert.deepEqual(mine, { private: true, why: "Every payment to your name goes to a new address. People who pay you cannot see your other payments or your balance.", fix: null });
  const shop = (await stall.call("/v1/accounts/receiving")).receiving;
  assert.deepEqual(shop, { private: false, why: "People who pay you can see this wallet's balance. The wallet has no spare account for private payments.", fix: "Connect the Cardafin Web Wallet and allow private receiving to hide it." });
  const one = (await sam.call("/v1/accounts/receiving")).receiving;
  assert.deepEqual([one.private, one.why], [false, "People who pay you get the same address every time and can see this wallet's balance."]);

  // A payer is told nothing of this.
  const q1 = await ben.call("/v1/accounts/send/quote", { to: { username: "tokenstall" }, amounts: { lovelace: ADA(2) } });
  assert.equal(/private|balance|spare/i.test(JSON.stringify(q1.summary)), false);
  // Two payers, each with a payment waiting for a signature, to someone with keys and no spare account: an address each.
  const q2 = await nadia.call("/v1/accounts/send/quote", { to: { username: "tokenstall" }, amounts: { lovelace: ADA(2) } });
  const landsAt = (q: any): string => {
    const tx = inspectTx(hexToBytes(q.txHex));
    assert.ok(tx.ok);
    return tx.value.outputs[0]!.address;
  };
  assert.notEqual(landsAt(q1), landsAt(q2), "each open payment has its own address");
  const again = await ben.call("/v1/accounts/send/quote", { to: { username: "tokenstall" }, amounts: { lovelace: ADA(3) } });
  assert.equal(landsAt(again), landsAt(q1), "and starting again keeps the one you were shown");
  await ben.call("/v1/accounts/send/cancel", { id: again.id });
  await nadia.call("/v1/accounts/send/cancel", { id: q2.id });

  // Private, then not: one notice, once.
  assert.equal((await nadia.call("/v1/accounts/receiving")).receiving.private, true);
  const before = (await nadia.call("/v1/accounts/notifications")).cursor;
  await nadia.call("/v1/accounts/receiving", { mode: "open" });
  const news = (await nadia.call(`/v1/accounts/notifications?since=${before}`)).items.filter((i: any) => i.kind === "notice");
  assert.deepEqual(news.map((i: any) => i.text), ["Payments to your name are no longer private. People who pay you can see this wallet's balance. You turned private receiving off."]);
  assert.equal((await nadia.call("/v1/accounts/notifications")).items.filter((i: any) => i.kind === "notice").length, 1, "told once");
  await nadia.call("/v1/accounts/receiving", { mode: "inbox" });
});

test("6. paying a labelled address keeps the payer's name, the address's label and the note", async () => {
  const history = await maya.call("/v1/accounts/history");
  const bike = history.items.find((i: any) => i.note === "Bike repair");
  assert.ok(bike, "it is in History with its note");
  assert.deepEqual([bike.from.name, bike.person, bike.addressLabel, bike.note, bike.madeWith, bike.cameBy, bike.amounts], ["@sam", "sam", "Sam: bike repair", "Bike repair", "cardafin", "address", { lovelace: ADA(14) }]);
  const receipt = await maya.call(`/v1/accounts/history/item?id=${bike.txHash}`);
  assert.deepEqual([receipt.item.from.name, receipt.item.addressLabel, receipt.item.note], ["@sam", "Sam: bike repair", "Bike repair"], "the receipt agrees");
  // The payer's side: an address is an address. Paying one does not tell whose it is.
  const sams = (await sam.call("/v1/accounts/history")).items.find((i: any) => i.note === "Bike repair");
  assert.deepEqual([sams.person, sams.to.name], [null, null], "the payer is not told who owns the address");
});

test("7. 'ask to be paid' is a real request: kept, shown to whoever is asked, paid by a payment that names it, and seen by anyone with its link", async () => {
  const mine = await maya.call("/v1/accounts/requests");
  const state = (note: string) => mine.asked.find((r: any) => r.note === note);
  assert.deepEqual(mine.asked.map((r: any) => [r.to, r.status]).sort(), [["@ben", "declined"], ["@dripcoffee", "paid"], ["@nadia", "open"], ["Anyone with the link", "open"]]);
  assert.deepEqual(mine.toYou.map((r: any) => r.text).sort(), ["@ben asks you for ₳20.00 — Dinner on Saturday", "@oakstreet asks you for ₳650.00 — Rent, January"], "what she is asked for — and never the one from somebody she blocked");
  assert.equal((await lucky.call("/v1/accounts/requests")).asked[0].status, "open", "to the one she blocked, their request looks like any other");

  // Paid: the request and the payment point at each other.
  const paid = state("Refund for the cold latte");
  assert.ok(paid.txHash && paid.paymentId && paid.paidBy === "@dripcoffee");
  const item = (await maya.call("/v1/accounts/history")).items.find((i: any) => i.txHash === paid.txHash);
  assert.deepEqual([item.requestId, item.amounts, item.person], [paid.id, { lovelace: ADA(3.5) }, "dripcoffee"]);
  const again = await tried(drip, "/v1/accounts/send/quote", { request: paid.id, amounts: {} });
  assert.deepEqual([again.reason, again.message], ["request-paid", "This request has been paid already."]);

  // The link: for anyone, signed out too.
  const raffle = state("Raffle ticket for the street party");
  assert.match(raffle.link, /\/pay\?r=req_/);
  const open = await anyone(`/v1/accounts/requests/one?id=${raffle.id}`);
  assert.deepEqual([open.status, open.body.request.from, open.body.request.text, open.body.request.status, open.body.request.forYou], [200, "@maya", "@maya asks for ₳10.00 — Raffle ticket for the street party", "open", false]);
  assert.equal((await anyone("/v1/accounts/requests/one?id=req_nothing_here_0000")).status, 400);
  assert.equal((await sam.call(`/v1/accounts/requests/one?id=${raffle.id}`)).request.forYou, true, "signed in, anyone may pay one made for anyone");

  // Paying one through the ordinary Send: who and how much come from the request.
  const dinner = (await maya.call("/v1/accounts/requests")).toYou.find((r: any) => r.note === "Dinner on Saturday");
  const quote = await maya.call("/v1/accounts/send/quote", { request: dinner.id, amounts: {}, payFrom: maya.reward("heidi", 0) });
  assert.deepEqual([quote.summary.to.label, quote.summary.sends, quote.summary.request], ["@ben", { lovelace: ADA(20) }, dinner.id]);
  const sent = await maya.call("/v1/accounts/send/submit", { id: quote.id, version: quote.version, witnessSetHex: await maya.sign(quote.txHex) });
  const bens = (await ben.call("/v1/accounts/requests")).asked.find((r: any) => r.id === dinner.id);
  assert.deepEqual([bens.status, bens.txHash, bens.paidBy], ["paid", sent.txHash, "@maya"]);
  const told = (await ben.call("/v1/accounts/notifications")).items.filter((i: any) => i.txHash === sent.txHash);
  assert.deepEqual(told.map((i: any) => i.text), ["@maya paid what you asked for: ₳20.00"], "one line for it, not two");

  // The rules it keeps.
  assert.equal((await tried(maya, "/v1/accounts/requests/decline", { id: mine.asked[0].id })).refused, true, "only the one asked declines");
  assert.equal((await tried(ben, "/v1/accounts/requests/cancel", { id: raffle.id })).refused, true, "only the asker cancels");
  assert.equal((await tried(maya, "/v1/accounts/send/quote", { request: raffle.id, amounts: {} })).reason, "self", "nobody pays their own");
  const second = await tried(sam, "/v1/accounts/requests", { to: { username: "nadia" }, amounts: { lovelace: ADA(1) }, note: "one" });
  assert.equal(second.request?.status, "open");
  assert.equal((await tried(sam, "/v1/accounts/requests", { to: { username: "nadia" }, amounts: { lovelace: ADA(1) }, note: "two" })).reason, "request-waiting", "a stranger has one request waiting for a person at a time");
  assert.equal((await tried(sam, "/v1/accounts/requests", { to: { username: "sam" }, amounts: { lovelace: ADA(1) } })).reason, "self");
  const byEmail = await sam.call("/v1/accounts/requests", { to: { email: oak.email }, amounts: { lovelace: ADA(4) }, note: "by email" });
  const nobodys = await sam.call("/v1/accounts/requests", { to: { email: "nobody-at-all@example.com" }, amounts: { lovelace: ADA(4) }, note: "by email 2" });
  assert.deepEqual(Object.keys(byEmail.request), Object.keys(nobodys.request), "asking an email says the same for a member as for nobody");
  assert.ok((await oak.call("/v1/accounts/requests")).toYou.some((r: any) => r.note === "by email"), "and whoever signs in with that address sees it");
  await sam.call("/v1/accounts/requests/cancel", { id: second.request.id });
});

test("8. a payment that was replaced says so — before signing, and at signing — instead of failing on its signature", async () => {
  const first = await maya.call("/v1/accounts/send/quote", { to: { username: "nadia" }, amounts: { lovelace: ADA(4) }, payFrom: maya.reward("heidi", 0) });
  const signedFirst = await maya.sign(first.txHex);
  assert.equal((await maya.call(`/v1/accounts/send/status?id=${first.id}&version=${first.version}`)).status, "open");
  const second = await maya.call("/v1/accounts/send/quote", { to: { username: "nadia" }, amounts: { lovelace: ADA(6) }, payFrom: maya.reward("heidi", 0) });
  assert.ok(second.id !== first.id || second.version > first.version, "the newer one is told apart from the older");
  const status = await maya.call(`/v1/accounts/send/status?id=${first.id}&version=${first.version}`);
  assert.deepEqual([status.status, status.message], ["replaced", "This payment was replaced by a newer one. Use the newest window."], "the first window can know before it asks the wallet");
  for (const body of [{ id: first.id, version: first.version, witnessSetHex: signedFirst }, { id: first.id, witnessSetHex: signedFirst }]) {
    const refused = await tried(maya, "/v1/accounts/send/submit", body);
    assert.deepEqual([refused.status, refused.code, refused.reason, refused.message], [409, "CONFLICT", "replaced", "This payment was replaced by a newer one. Use the newest window."], "with the version or without it");
  }
  const sent = await maya.call("/v1/accounts/send/submit", { id: second.id, version: second.version, witnessSetHex: await maya.sign(second.txHex) });
  assert.match(sent.txHash, /^[0-9a-f]{64}$/, "and the newest one goes through");
});

test("9. notifications: one per payment, one money format, tokens as tokens, and nothing 'waiting to be moved'", async () => {
  const news = await maya.call("/v1/accounts/notifications");
  assert.equal("waiting" in news, false);
  const texts: string[] = news.items.map((i: any) => i.text);
  assert.equal(texts.some((t) => /waiting to be moved/.test(t)), false);
  const perTx = new Map<string, number>();
  for (const i of news.items) if (i.txHash) perTx.set(i.txHash, (perTx.get(i.txHash) ?? 0) + 1);
  assert.deepEqual([...perTx.values()].filter((n) => n > 1), [], "no payment is told twice");
  assert.ok(texts.includes("@ben sent you ₳12.00"));
  assert.ok(texts.includes("@tokenstall sent you 1 Stall Poster No 7"), "a token is what was sent; the ADA that travels with it is not");
  assert.ok(texts.includes("@tokenstall sent you 250 STALL"));
  for (const t of texts) assert.doesNotMatch(t, /[0-9] ₳|NFT/, `one way of writing money, and no jargon: ${t}`);
  const poster = (await maya.call("/v1/accounts/history")).items.find((i: any) => i.note === "Your poster, number seven");
  assert.ok(BigInt(poster.carried) > 1_000_000n && Object.keys(poster.amounts).every((u) => u !== "lovelace"), "the receipt says the travelling ADA apart");
});

test("10. smaller things", async (t) => {
  const history = await maya.call("/v1/accounts/history");
  await t.test("what was made with cardafin says so: mints, staking, contract steps", () => {
    const made = (kind: string) => history.items.filter((i: any) => i.kind === kind && i.madeWith === "cardafin").length;
    assert.ok(made("mint") >= 2, "her two tokens");
    assert.ok(made("staking") >= 2, "the pool she chose, the rewards she took");
    assert.ok(made("contract") >= 8, "contracts kept by cardafin leave rows in Activity");
    const taken = history.items.find((i: any) => i.kind === "contract" && /You took out ₳25/.test(i.note));
    assert.deepEqual([taken.direction, taken.amounts, taken.from.name, typeof taken.contractId], ["in", { lovelace: ADA(25) }, "Paid over time", "string"]);
  });
  await t.test("a wallet that only signed and was never used is not said to be missing, and is found", async () => {
    // Zed6 gets a wallet that shares no key and has never been used on the chain.
    let cookie = "";
    const call: Call = async (path, body) => {
      const res = await fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST", headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), origin: base }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      for (const c of res.headers.getSetCookie()) if (c.startsWith("cardafin_session=")) cookie = c.split(";")[0]!;
      const data = (await res.json()) as any;
      if (!res.ok) throw Object.assign(new Error(`${path}: ${res.status} ${data.error?.code} ${data.error?.message}`), { status: res.status, details: data.error?.details });
      return data;
    };
    await call("/v1/sessions/email/start", { email: "zed6@example.com" });
    await call("/v1/sessions/email/verify", { email: "zed6@example.com", code: "111111" });
    const zed = { call, keys: new Map() } as unknown as Person;
    const account = (await seeded.addWallet(zed, { id: "alice", sign: 9, share: null, app: "Eternl" })) as { reward: string; external: string[] };
    const looked = await search(maya, "@zed6");
    const found = looked.all[0];
    assert.ok(found, JSON.stringify(looked.raw));
    assert.deepEqual([found.username, found.canPay, found.why], ["zed6", false, "@zed6 cannot be paid yet: their wallet has not given cardafin an address. They can fix it by opening Receive."]);
    const mine = (await call("/v1/accounts/receiving")).receiving;
    assert.deepEqual([mine.private, mine.fix], [false, "Open Receive and connect your wallet."]);
    // The wallet gives an address when it connects: from then on they can be paid.
    await call("/v1/accounts/wallets/connect", { rewardAddress: account.reward, accounts: [], address: account.external[0], walletApp: "Eternl" });
    assert.equal((await search(maya, "@zed6")).all[0].canPay, true);
  });
  await t.test("not enough ADA says how much there is, here and in all, and draws on the wallet's other accounts by itself", async () => {
    const short = await tried(sam, "/v1/accounts/send/quote", { to: { username: "maya" }, amounts: { lovelace: ADA(900) } });
    assert.equal(short.code, "INSUFFICIENT_FUNDS");
    assert.match(short.message, /^Not enough ADA: this payment needs about ₳900\.\d+ and this account has ₳1\d\d\.\d+\.$/);
    // Maya pays from Heidi by default now (the account paid from last), which holds far less than she does in all.
    const heidi = BigInt((await maya.call(`/v1/accounts/coins?rewardAddress=${maya.reward("heidi", 0)}`)).coins.reduce((n: bigint, c: any) => n + BigInt(c.lovelace), 0n));
    const elsewhere = await tried(maya, "/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: (heidi + 50_000_000n).toString() } });
    assert.deepEqual([elsewhere.code, elsewhere.reason], ["INSUFFICIENT_FUNDS", "other-accounts-have-it"]);
    assert.match(elsewhere.message, /^This account has ₳[\d,.]+ and this payment needs about ₳[\d,.]+\. All your accounts together have ₳[\d,.]+: choose another account to pay from, or several\.$/);
    // Ben's wallet signs for all its accounts: money in his second account is drawn on without his choosing it.
    const book = await ben.call("/v1/accounts/wallets");
    const main = BigInt(book.wallets[0].stakeAccounts.find((a: any) => a.rewardAddress === ben.reward()).lovelace);
    const other = book.wallets[0].stakeAccounts.find((a: any) => a.rewardAddress !== ben.reward() && BigInt(a.lovelace) > 5_000_000n);
    assert.ok(other, "he holds money in another account of the same wallet (what he was paid by name)");
    const both = await ben.call("/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: (main + 3_000_000n).toString() } });
    assert.equal(both.summary.from.length, 2, "it comes out of both accounts");
    await ben.call("/v1/accounts/send/cancel", { id: both.id });
  });
  await t.test("asking for less than the network carries is flagged, with both figures", async () => {
    const quote = await maya.call("/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: ADA(0.5) }, payFrom: maya.reward("grace", 0) });
    const raised = quote.summary.raisedToMinimum;
    assert.equal(raised.asked, ADA(0.5));
    assert.equal(raised.sends, quote.summary.sends.lovelace);
    assert.ok(BigInt(raised.sends) > 800_000n);
    assert.match(raised.message, /^The network does not carry less than ₳0\.\d+ to this address\. ₳0\.\d+ will be sent, not ₳0\.50\.$/);
    await maya.call("/v1/accounts/send/cancel", { id: quote.id });
    const enough = await maya.call("/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: ADA(5) }, payFrom: maya.reward("grace", 0) });
    assert.equal(enough.summary.raisedToMinimum, null);
    await maya.call("/v1/accounts/send/cancel", { id: enough.id });
  });
  await t.test("a blocked sender is told only what a paused person's payers are told", async () => {
    const blocked = await tried(lucky, "/v1/accounts/send/quote", { to: { username: "maya" }, amounts: { lovelace: ADA(2) } });
    assert.deepEqual([blocked.reason, blocked.message], ["not-taking-payments", "@maya is not taking payments right now"]);
    assert.equal(JSON.stringify((await maya.call("/v1/accounts/book")).people).includes("luckyspin"), false, "and is not among her People");
    assert.deepEqual((await maya.call("/v1/accounts/blocked")).blocked.map((b: any) => b.username), ["luckyspin"]);
  });
  await t.test("contracts: Yours needs no wallet named, every step has its maker, and money put in is told apart from what the contract keeps", async () => {
    const all = (await maya.call("/v1/contracts/mine")).contracts;
    const named = (await maya.call(`/v1/contracts/mine?wallets=${["grace", "heidi", "ivan"].map((w) => maya.reward(w, 0)).join(",")}`)).contracts;
    assert.ok(all.length >= 7 && all.length >= named.length, "all of them, with no wallets in the question");
    for (const c of all) for (const step of c.history) assert.notEqual(step.by, "", `${c.title}: ${step.label} has its maker`);
    const sold = all.find((c: any) => c.kind === "sell" && c.status === "over");
    assert.deepEqual(sold.history.map((s: any) => s.by), ["seller", "buyer"]);
    const stream = all.find((c: any) => c.kind === "overtime");
    assert.equal(stream.history[0].said, "@dripcoffee put in ₳100. ₳2 more is kept in the contract for its own use. It comes back when the contract ends.");
    assert.equal(stream.parties.find((p: any) => p.you).who.startsWith("key "), false, "a party is a name or an address, never a key");
  });
  await t.test("attempts today counts payments people walked away from, not ones they cancelled or started again", async () => {
    const before = (await oak.call("/v1/accounts/receiving")).attemptsToday;
    const q = await sam.call("/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: ADA(2) } });
    await sam.call("/v1/accounts/send/quote", { to: { username: "oakstreet" }, amounts: { lovelace: ADA(3) } }).then((again) => sam.call("/v1/accounts/send/cancel", { id: again.id }));
    assert.ok(q.id);
    assert.equal((await oak.call("/v1/accounts/receiving")).attemptsToday, before);
  });
  await t.test("the two notification answers write money the same way", async () => {
    const a = (await maya.call("/v1/accounts/notifications")).items.map((i: any) => i.text);
    const b = ((await maya.call("/v1/notifications/events")).items ?? []).map((i: any) => i.text);
    for (const text of [...a, ...b]) assert.doesNotMatch(text, /[0-9] ₳/);
  });
  await t.test("no message a person reads names an API path", async () => {
    const files = ["../capabilities/accounts/service.ts", "../capabilities/accounts/payments.ts", "../capabilities/accounts/book.ts", "../capabilities/accounts/requests.ts", "../capabilities/accounts/routes.ts", "../capabilities/contracts/service.ts"];
    for (const file of files) {
      const source = await readFile(new URL(file, import.meta.url), "utf8");
      const messages = [...source.matchAll(/(?:fail|new CardafinError)\(\s*"[A-Z_]+",\s*(["`])((?:\\.|(?!\1).)*)\1/g)].map((m) => m[2]!);
      assert.ok(messages.length > 5, `${file}: messages were found to check`);
      for (const m of messages) assert.doesNotMatch(m, /\/v1\/|POST |GET \//, `${file}: "${m}"`);
    }
  });
});
