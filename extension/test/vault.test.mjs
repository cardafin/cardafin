// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The password: what is derived, what is stored, and every way of getting it
// wrong — a wrong password, a changed byte, a record moved to another wallet,
// another vault or another purpose, a vault edited to ask for fewer (or
// absurdly many) rounds. And the backup file, which is the same idea with a
// password of its own.

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  BACKUP_FORMAT, ITERATIONS, MAX_ITERATIONS, MIN_ITERATIONS, TARGET_MS, VAULT_VERSION,
  calibrate, checkNewPassword, createVault, deriveRaw, isCurrent, iterationsFor, needsUpgrade, open, openBackup, openState,
  passwordStrength, rawOpens, readBackupHeader, reseal, seal, sealBackup, sealState, unlock,
} from '../lib/vault.js';

const FAST = { iterations: 1000 };
const LOW = { minIterations: 1000 };
const SECRET = { entropyHex: '00'.repeat(32) };
const PW = 'correct horse battery';

test('format 2: PBKDF2-HMAC-SHA256, never under 600,000 rounds, a random salt and id, an AES-GCM check record', async () => {
  assert.equal(ITERATIONS, 600_000);
  assert.ok(MIN_ITERATIONS >= 100_000);
  const { vault, raw } = await createVault(PW);
  assert.equal(vault.v, VAULT_VERSION);
  assert.match(vault.id, /^[0-9a-f]{32}$/);
  assert.deepEqual({ name: vault.kdf.name, hash: vault.kdf.hash, norm: vault.kdf.norm, iterations: vault.kdf.iterations }, { name: 'PBKDF2', hash: 'SHA-256', norm: 'NFKC', iterations: 600_000 });
  assert.match(vault.kdf.salt, /^[0-9a-f]{32}$/);
  assert.match(vault.check.iv, /^[0-9a-f]{24}$/);
  assert.equal(raw.length, 32);
  const other = await createVault(PW, FAST);
  assert.notEqual(other.vault.kdf.salt, vault.kdf.salt);
  assert.notEqual(other.vault.id, vault.id);
  assert.deepEqual(await unlock(vault, PW), raw);
  assert.equal(isCurrent(vault), true);
});

test('known answer: the key is PBKDF2 of the password and salt, nothing else', async () => {
  const kdf = { name: 'PBKDF2', hash: 'SHA-256', iterations: 4096, salt: Buffer.from('salt'.repeat(4)).toString('hex') };
  const { pbkdf2Sync } = await import('node:crypto');
  const expected = pbkdf2Sync('password', Buffer.from('salt'.repeat(4)), 4096, 32, 'sha256');
  assert.deepEqual(Buffer.from(await deriveRaw('password', kdf, { minIterations: 1 })), expected);
});

test('the same password typed as one character or as a letter and an accent is the same password (new vaults); old vaults keep the bytes as typed', async () => {
  const composed = 'pässword-long';
  const decomposed = composed.normalize('NFD');
  assert.notEqual(composed, decomposed);
  const { vault, raw } = await createVault(composed, FAST);
  assert.deepEqual(await unlock(vault, decomposed, LOW), raw);
  // A vault from 1.0.0 has no `norm`: exactly the bytes typed, as it was made.
  const old = { name: 'PBKDF2', hash: 'SHA-256', iterations: 1000, salt: 'ab'.repeat(16) };
  assert.notDeepEqual(await deriveRaw(composed, old, LOW), await deriveRaw(decomposed, old, LOW));
});

test('how many rounds: scaled to about half a second, never under the floor, never absurd', async () => {
  assert.equal(TARGET_MS, 500);
  assert.equal(iterationsFor(20, 200_000), 5_000_000, '200,000 in 20 ms is 5,000,000 in 500 ms');
  assert.equal(iterationsFor(1000, 200_000), ITERATIONS, 'a slow computer still gets the floor');
  assert.equal(iterationsFor(0.5, 200_000), MAX_ITERATIONS / 2, 'and a fast one stops at the cap');
  assert.equal(iterationsFor(33, 200_000) % 100_000, 0);
  const measured = await calibrate();
  assert.ok(measured >= ITERATIONS && measured <= MAX_ITERATIONS / 2 && measured % 100_000 === 0, String(measured));
});

test('a vault is made again at unlock when it is an older format or has too few rounds for today', async () => {
  const { vault } = await createVault(PW, FAST);
  assert.equal(needsUpgrade(vault, FAST), false);
  assert.equal(needsUpgrade(vault, { iterations: 2000 }), true);
  assert.equal(needsUpgrade({ kdf: vault.kdf, check: vault.check }, FAST), true, 'no id, no version: format 1');
  assert.equal(needsUpgrade({ ...vault, check: { ...vault.check, form: 'v1' } }, FAST), true);
});

test('a password must be at least eight characters; the strength hint counts what it is made of', async () => {
  for (const bad of ['', 'short', 1234567890, null]) assert.throws(() => checkNewPassword(bad), { code: 'INVALID' });
  await assert.rejects(createVault('1234567', FAST), { code: 'INVALID' });
  checkNewPassword('12345678');
  assert.equal(passwordStrength('short').score, 0);
  assert.equal(passwordStrength('aaaaaaaa').score, 1);
  assert.ok(passwordStrength('correct horse battery staple').score >= 3);
  assert.ok(passwordStrength('password1234').score < passwordStrength('violet-otter-93-lamp').score);
});

test('round trip; a fresh nonce every time; the stored record holds nothing of the secret', async () => {
  const { vault, raw } = await createVault(PW, FAST);
  const a = await seal(raw, vault, 'w-1', SECRET);
  const b = await seal(raw, vault, 'w-1', SECRET);
  assert.notEqual(a.iv, b.iv);
  assert.notEqual(a.ct, b.ct);
  assert.ok(!JSON.stringify(a).includes(SECRET.entropyHex));
  assert.deepEqual(await open(raw, vault, 'w-1', a), SECRET);
  const nonces = new Set();
  for (let i = 0; i < 200; i += 1) nonces.add((await sealState(raw, vault, { n: i })).iv);
  assert.equal(nonces.size, 200, 'a nonce is never used twice');
});

test('a wrong password is BAD_PASSWORD, an empty one too; neither says more', async () => {
  const { vault } = await createVault(PW, FAST);
  await assert.rejects(unlock(vault, 'correct horse batterz', LOW), { code: 'BAD_PASSWORD', message: 'That password is not right.' });
  await assert.rejects(unlock(vault, '', LOW), { code: 'BAD_PASSWORD' });
  await assert.rejects(unlock(null, 'x'), { code: 'NOT_FOUND' });
});

test('tampering: a changed byte in the ciphertext, the tag or the nonce does not decrypt', async () => {
  const { vault, raw } = await createVault(PW, FAST);
  const box = await seal(raw, vault, 'w-1', SECRET);
  const flip = (hex, at) => hex.slice(0, at) + (hex[at] === '0' ? '1' : '0') + hex.slice(at + 1);
  for (const bad of [{ ...box, ct: flip(box.ct, 0) }, { ...box, ct: flip(box.ct, box.ct.length - 1) }, { ...box, iv: flip(box.iv, 3) }, { ...box, ct: box.ct.slice(2) }, { iv: box.iv }, { ...box, ct: 'zz' }]) {
    await assert.rejects(open(raw, vault, 'w-1', bad), { code: 'INVALID' });
  }
});

test('what a record is bound to: its wallet, its vault, its purpose and the format version', async () => {
  const { vault, raw } = await createVault(PW, FAST);
  const box = await seal(raw, vault, 'w-1', SECRET);
  await assert.rejects(open(raw, vault, 'w-2', box), { code: 'INVALID' }, 'another wallet\'s place');
  await assert.rejects(open(raw, { ...vault, id: 'ff'.repeat(16) }, 'w-1', box), { code: 'INVALID' }, 'the same key under another vault id');
  await assert.rejects(open(raw, { ...vault, v: 3 }, 'w-1', box), { code: 'INVALID' }, 'another format version');
  await assert.rejects(openState(raw, vault, box), { code: 'INVALID' }, 'a secret is not the state record');
  const state = await sealState(raw, vault, { wallets: [], sites: {} });
  await assert.rejects(open(raw, vault, 'w-1', state), { code: 'INVALID' }, 'and the state record is not a secret');
  assert.deepEqual(await openState(raw, vault, state), { wallets: [], sites: {} });
  // The check record cannot stand in for either.
  await assert.rejects(openState(raw, vault, vault.check), { code: 'INVALID' });
});

test('tampering: a vault edited to ask for fewer rounds, or far too many, or with a damaged check record, is refused', async () => {
  const { vault } = await createVault(PW, FAST);
  await assert.rejects(unlock(vault, PW), { code: 'INVALID' }, '1000 rounds is below the floor');
  await assert.rejects(unlock({ ...vault, kdf: { ...vault.kdf, iterations: MAX_ITERATIONS + 1 } }, PW), { code: 'INVALID' }, 'more rounds than any vault of ours has: it would only stall the wallet');
  await assert.rejects(unlock({ ...vault, kdf: { ...vault.kdf, name: 'none' } }, PW, LOW), { code: 'INVALID' });
  await assert.rejects(unlock({ ...vault, kdf: { ...vault.kdf, salt: '' } }, PW, LOW), { code: 'INVALID' });
  await assert.rejects(unlock({ ...vault, kdf: { ...vault.kdf, norm: 'NFC' } }, PW, LOW), { code: 'INVALID' });
  await assert.rejects(unlock({ ...vault, check: { ...vault.check, ct: vault.check.ct.replace(/^../, (b) => (Number.parseInt(b, 16) ^ 0xff).toString(16).padStart(2, '0')) } }, PW, LOW), { code: 'BAD_PASSWORD' });
  // A key from somewhere else does not open it either.
  assert.equal(await rawOpens(vault, new Uint8Array(32)), false);
});

test('without the key bytes nothing opens: LOCKED', async () => {
  const { vault, raw } = await createVault(PW, FAST);
  const box = await seal(raw, vault, 'w-1', SECRET);
  await assert.rejects(open(null, vault, 'w-1', box), { code: 'LOCKED' });
  await assert.rejects(openState(null, vault, await sealState(raw, vault, {})), { code: 'LOCKED' });
});

test('reseal: plain secrets are encrypted for the first time; a new password re-encrypts under a new vault; a watch-only wallet has nothing to encrypt', async () => {
  const plain = [{ id: 'a', name: 'A', secret: { plain: SECRET } }, { id: 'b', name: 'B', secret: { plain: { rootHex: '11'.repeat(96) } } }, { id: 'w', name: 'Watched', watch: true }];
  const first = await reseal(plain, null, null, PW, FAST);
  assert.ok(first.wallets.slice(0, 2).every((w) => !w.secret.plain && w.secret.ct));
  assert.equal(first.wallets[2].secret, undefined);
  assert.ok(!JSON.stringify(first).includes(SECRET.entropyHex) && !JSON.stringify(first).includes('11'.repeat(96)));
  assert.equal(plain[0].secret.plain, SECRET, 'the input is not changed in place');
  const second = await reseal(first.wallets, first.raw, first.vault, 'another long password', FAST);
  assert.notEqual(second.vault.kdf.salt, first.vault.kdf.salt);
  assert.notEqual(second.vault.id, first.vault.id);
  assert.deepEqual(await open(second.raw, second.vault, 'b', second.wallets[1].secret), { rootHex: '11'.repeat(96) });
  await assert.rejects(unlock(second.vault, PW, LOW), { code: 'BAD_PASSWORD' });
  await assert.rejects(open(first.raw, second.vault, 'a', second.wallets[0].secret), { code: 'INVALID' }, 'the old key no longer opens anything');
});

test('a backup: one encrypted text; only the format and the KDF parameters are readable, and changing them breaks it', async () => {
  const content = { wallets: [{ record: { id: 'a' }, payload: SECRET }], data: { book: [{ name: 'Ben' }] } };
  const text = await sealBackup(PW, content, FAST);
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file).sort(), ['ct', 'format', 'iv', 'kdf', 'v']);
  assert.equal(file.format, BACKUP_FORMAT);
  assert.ok(!text.includes(SECRET.entropyHex) && !text.includes('Ben'), 'nothing of it in clear');
  assert.deepEqual(readBackupHeader(text).kdf.iterations, 1000);
  assert.deepEqual(await openBackup(PW, text, LOW), content);
  await assert.rejects(openBackup('not the password', text, LOW), { code: 'BAD_PASSWORD' });
  await assert.rejects(openBackup(PW, text), { code: 'INVALID' }, 'too few rounds for a real backup');
  // Changing the parameters (to make guessing cheaper, say) changes what the encryption was bound to.
  const edited = JSON.stringify({ ...file, kdf: { ...file.kdf, salt: 'ab'.repeat(16) } });
  await assert.rejects(openBackup(PW, edited, LOW), { code: 'BAD_PASSWORD' });
  await assert.rejects(openBackup(PW, JSON.stringify({ ...file, ct: file.ct.slice(0, -2) + '00' }), LOW), { code: 'BAD_PASSWORD' });
  for (const bad of ['', 'not json', '{}', JSON.stringify({ ...file, format: 'something-else' }), JSON.stringify({ ...file, v: 2 }), 'x'.repeat(5_000_000)]) assert.throws(() => readBackupHeader(bad), { code: 'INVALID' });
  await assert.rejects(sealBackup('short', content, FAST), { code: 'INVALID' });
});
