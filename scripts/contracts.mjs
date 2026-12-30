// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The Aiken side of the contracts, from the project's own copy of the compiler in .tools/.
//
//   node --experimental-strip-types scripts/contracts.mjs vectors   write contracts/validators/*_test.ak from the TypeScript rules
//   node --experimental-strip-types scripts/contracts.mjs check     …then run them, and every other Aiken test, against the validators
//   node --experimental-strip-types scripts/contracts.mjs build     …then compile contracts/plutus.json
//
// Aiken itself is not a dependency: download the release named in contracts/aiken.toml into .tools/aiken-<version>/.

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { KINDS } from '../src/capabilities/contracts/kinds/index.ts';
import { aikenTests } from '../src/capabilities/contracts/vectors.ts';

const root = path.resolve(import.meta.dirname, '..');
const project = path.join(root, 'contracts');
const version = /compiler = "v([^"]+)"/.exec(readFileSync(path.join(project, 'aiken.toml'), 'utf8'))[1];
const aiken = path.join(root, '.tools', `aiken-${version}`, 'aiken');
const what = process.argv[2] ?? 'check';

for (const kind of KINDS) {
  const file = path.join(project, 'validators', `${kind.module}_test.ak`);
  const text = aikenTests(kind);
  if (!existsSync(file) || readFileSync(file, 'utf8') !== text) {
    writeFileSync(file, text);
    console.log(`wrote ${path.relative(root, file)}`);
  }
}
if (what === 'vectors') process.exit(0);

if (!existsSync(aiken)) {
  console.error(`No Aiken ${version} at ${path.relative(root, aiken)}. Get aiken-<your machine>.tar.gz from github.com/aiken-lang/aiken/releases/tag/v${version} and unpack the binary there.`);
  process.exit(1);
}
const run = (...args) => {
  const done = spawnSync(aiken, args, { cwd: project, stdio: 'inherit' });
  if (done.status !== 0) process.exit(done.status ?? 1);
};
run('check');
if (what === 'build') run('build');
