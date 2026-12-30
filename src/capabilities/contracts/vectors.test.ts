// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Aiken tests in contracts/validators/*_test.ak are the ones vectors.ts
// writes today; and, where the project's own copy of Aiken is there, the
// validators agree with every one of them and compile to the blueprint that
// is checked in.

import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { KINDS } from "./kinds/index.ts";
import { CONTRACTS_DIR, loadScripts, scriptAddress } from "./scripts.ts";
import { aikenTests, vectorsOf } from "./vectors.ts";

test("the Aiken tests on disk are the ones the endings make", () => {
  for (const kind of KINDS) {
    const file = path.join(CONTRACTS_DIR, "validators", `${kind.module}_test.ak`);
    assert.ok(existsSync(file), `${file} is missing: npm run contracts:vectors`);
    assert.ok(readFileSync(file, "utf8") === aikenTests(kind), `${file} is stale: npm run contracts:vectors, then npm run contracts:check`);
  }
});

test("every kind is asked things it accepts, things it refuses, and things it stops at", () => {
  let all = 0;
  for (const kind of KINDS) {
    const vectors = vectorsOf(kind);
    all += vectors.length;
    const says = new Set(vectors.map((v) => v.says));
    assert.ok(says.has("yes") && says.has("no"), `${kind.id}: ${[...says].join(", ")}`);
    assert.equal(new Set(vectors.map((v) => v.name)).size, vectors.length, `${kind.id}: two cases with one name`);
    // Each accepted step, with its signature gone or its time moved, is refused at least once.
    assert.ok(vectors.some((v) => v.name.endsWith("_unsigned") && v.says !== "yes"), kind.id);
    assert.ok(vectors.some((v) => v.name.endsWith("_a_year_late") && v.says !== "yes") || vectors.some((v) => v.name.endsWith("_a_year_early") && v.says !== "yes"), kind.id);
  }
  assert.ok(all > 400, `${all} cases`);
});

test("the blueprint: six scripts, each hashed from its own code; Sell is the one in the screenshots", () => {
  const all = loadScripts();
  assert.equal(all.aiken, "1.1.24");
  assert.equal(all.plutus, "V3");
  assert.deepEqual([...all.byModule.keys()].sort(), KINDS.map((k) => k.module).sort());
  const sell = all.byModule.get("sell")!;
  assert.equal(sell.hash, "3463b3bf6a9052125d954938a82656fc7ac8633b6f49f1bfe27c1fd1");
  assert.equal(sell.size, 1619);
  assert.equal(scriptAddress(sell.hash, "Preprod"), "addr_test1wq6x8vald2g9yyjaj4yn32px2m784jrr8dh5nudluf7pl5gw8n0vw");
  assert.ok(scriptAddress(sell.hash, "Mainnet").startsWith("addr1w"));
  assert.ok(sell.source.startsWith("use ledger.{") && sell.source.trimEnd().endsWith("}"));
  assert.ok(all.ledger.startsWith("//// What of the ledger's own types our contracts look at (Plutus V3)"));
  assert.equal(new Set([...all.byModule.values()].map((s) => s.hash)).size, 6);
});

const version = /compiler = "v([^"]+)"/.exec(readFileSync(path.join(CONTRACTS_DIR, "aiken.toml"), "utf8"))![1]!;
const aiken = path.resolve(CONTRACTS_DIR, "..", ".tools", `aiken-${version}`, "aiken");

test("aiken check: the validators say to every case what the TypeScript rules say", { skip: existsSync(aiken) ? false : `no Aiken ${version} in .tools/ (see scripts/contracts.mjs)` }, () => {
  const done = spawnSync(aiken, ["check"], { cwd: CONTRACTS_DIR, encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr.slice(-2000));
  const report = JSON.parse(done.stdout.slice(done.stdout.indexOf("{"))) as { modules: { name: string; summary: { total: number; failed: number } }[] };
  const total = report.modules.reduce((n, m) => n + m.summary.total, 0);
  assert.equal(report.modules.reduce((n, m) => n + m.summary.failed, 0), 0);
  assert.equal(total, KINDS.reduce((n, k) => n + vectorsOf(k).length, 0));
});

test("aiken build: the blueprint that is checked in is what the sources compile to", { skip: existsSync(aiken) ? false : `no Aiken ${version} in .tools/` }, () => {
  const file = path.join(CONTRACTS_DIR, "plutus.json");
  const before = readFileSync(file, "utf8");
  const done = spawnSync(aiken, ["build"], { cwd: CONTRACTS_DIR, encoding: "utf8" });
  assert.equal(done.status, 0, done.stderr.slice(-2000));
  assert.ok(readFileSync(file, "utf8") === before, "contracts/plutus.json changed: commit what `aiken build` wrote");
});
