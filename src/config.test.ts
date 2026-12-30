// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { isCardafinError } from "./core/errors.ts";
import type { Config } from "./config.ts";
import {
  DEFAULT_HTTP_PORT,
  MAINNET_CONFIRM_TOKEN,
  MAX_PORT,
  MNEMONIC_WORD_COUNTS,
  PLACEHOLDER_PROJECT_ID,
  assertMainnetAllowed,
  loadConfig,
  secretsOf,
} from "./config.ts";

// The public BIP-39 test vector. Throwaway: it has never held funds and must
// never hold funds. docs/ARCHITECTURE.md §7.
const THROWAWAY_MNEMONIC = `${"abandon ".repeat(23)}art`;
const FAKE_PROJECT_ID = "obviously_fake_key_1";

function env(extra: Record<string, string | undefined> = {}): Record<string, string | undefined> {
  return {
    BLOCKFROST_PROJECT_ID: FAKE_PROJECT_ID,
    CARDAFIN_MNEMONIC: THROWAWAY_MNEMONIC,
    ...extra,
  };
}

function expectOk(e: Record<string, string | undefined>): Config {
  const result = loadConfig(e);
  if (!result.ok) {
    assert.fail(`loadConfig failed: ${result.error.code} ${result.error.message}`);
  }
  return result.value;
}

function expectErr(e: Record<string, string | undefined>, code: string, re?: RegExp): void {
  const result = loadConfig(e);
  assert.equal(result.ok, false, "expected loadConfig to fail");
  if (result.ok) {
    return;
  }
  assert.ok(isCardafinError(result.error));
  assert.equal(result.error.code, code, result.error.message);
  if (re) {
    assert.match(result.error.message, re);
  }
}

test("config.ts never reads process.env", async () => {
  // The whole point of taking the environment as an argument. A reference to
  // `process.env` anywhere in this module would make the rules untestable.
  const source = await readFile("src/config.ts", "utf8");
  assert.equal(/process\s*\.\s*env/.test(source), false);
  assert.equal(source.includes("node:process"), false);
});

test("defaults: Preview, port 8787, no api keys, derived Blockfrost URL", () => {
  const config = expectOk(env());
  assert.equal(config.network, "Preview");
  assert.equal(config.blockfrostUrl, "https://cardano-preview.blockfrost.io/api/v0");
  assert.equal(config.httpPort, DEFAULT_HTTP_PORT);
  assert.deepEqual(config.apiKeys, []);
  assert.equal(config.mainnetConfirmed, false);
  assert.equal(config.mnemonic, THROWAWAY_MNEMONIC);
  assert.equal(config.blockfrostProjectId, FAKE_PROJECT_ID);
});

test("CARDAFIN_NETWORK is parsed by core and the URL follows it", () => {
  assert.equal(expectOk(env({ CARDAFIN_NETWORK: "Preprod" })).network, "Preprod");
  assert.equal(
    expectOk(env({ CARDAFIN_NETWORK: "Preprod" })).blockfrostUrl,
    "https://cardano-preprod.blockfrost.io/api/v0",
  );
  // Blank is the same as absent.
  assert.equal(expectOk(env({ CARDAFIN_NETWORK: "   " })).network, "Preview");
  expectErr(env({ CARDAFIN_NETWORK: "Testnet" }), "INVALID_REQUEST");
  expectErr(env({ CARDAFIN_NETWORK: "preview" }), "INVALID_REQUEST");
});

test("BLOCKFROST_PROJECT_ID is required, and the placeholder is refused by name", () => {
  expectErr(env({ BLOCKFROST_PROJECT_ID: undefined }), "INVALID_REQUEST", /BLOCKFROST_PROJECT_ID/);
  expectErr(env({ BLOCKFROST_PROJECT_ID: "" }), "INVALID_REQUEST", /BLOCKFROST_PROJECT_ID/);
  expectErr(env({ BLOCKFROST_PROJECT_ID: "   " }), "INVALID_REQUEST", /BLOCKFROST_PROJECT_ID/);
  expectErr(
    env({ BLOCKFROST_PROJECT_ID: PLACEHOLDER_PROJECT_ID }),
    "INVALID_REQUEST",
    /still the placeholder .* from \.env\.example/,
  );
  // Quotes that survived the env file are stripped.
  assert.equal(
    expectOk(env({ BLOCKFROST_PROJECT_ID: `"${FAKE_PROJECT_ID}"` })).blockfrostProjectId,
    FAKE_PROJECT_ID,
  );
});

test("CARDAFIN_MNEMONIC: required, trimmed, unquoted, 12/15/18/21/24 words", () => {
  expectErr(env({ CARDAFIN_MNEMONIC: undefined }), "INVALID_REQUEST", /CARDAFIN_MNEMONIC/);
  expectErr(env({ CARDAFIN_MNEMONIC: "  " }), "INVALID_REQUEST", /CARDAFIN_MNEMONIC/);

  assert.deepEqual([...MNEMONIC_WORD_COUNTS], [12, 15, 18, 21, 24]);
  for (const count of MNEMONIC_WORD_COUNTS) {
    const phrase = Array.from({ length: count }, () => "abandon").join(" ");
    assert.equal(expectOk(env({ CARDAFIN_MNEMONIC: phrase })).mnemonic, phrase);
  }
  for (const count of [1, 11, 13, 23, 25]) {
    const phrase = Array.from({ length: count }, () => "abandon").join(" ");
    expectErr(env({ CARDAFIN_MNEMONIC: phrase }), "INVALID_REQUEST", /must be 12, 15/);
  }

  // Quotes stripped, surrounding whitespace trimmed, inner spacing untouched.
  assert.equal(
    expectOk(env({ CARDAFIN_MNEMONIC: `  "${THROWAWAY_MNEMONIC}"  ` })).mnemonic,
    THROWAWAY_MNEMONIC,
  );
  assert.equal(
    expectOk(env({ CARDAFIN_MNEMONIC: `'${THROWAWAY_MNEMONIC}'` })).mnemonic,
    THROWAWAY_MNEMONIC,
  );
  // Word *validity* is the KeyPort's job, not config's: 24 nonsense words load.
  const nonsense = Array.from({ length: 24 }, (_v, i) => `zzz${i}`).join(" ");
  assert.equal(expectOk(env({ CARDAFIN_MNEMONIC: nonsense })).mnemonic, nonsense);
});

test("Mainnet needs the confirm token spelled exactly", () => {
  assert.equal(MAINNET_CONFIRM_TOKEN, "I_UNDERSTAND_REAL_FUNDS");
  expectErr(
    env({ CARDAFIN_NETWORK: "Mainnet" }),
    "MAINNET_NOT_CONFIRMED",
    /CARDAFIN_MAINNET_CONFIRM=I_UNDERSTAND_REAL_FUNDS/,
  );
  expectErr(
    env({ CARDAFIN_NETWORK: "Mainnet", CARDAFIN_MAINNET_CONFIRM: "yes" }),
    "MAINNET_NOT_CONFIRMED",
  );
  expectErr(
    env({ CARDAFIN_NETWORK: "Mainnet", CARDAFIN_MAINNET_CONFIRM: "i_understand_real_funds" }),
    "MAINNET_NOT_CONFIRMED",
  );

  const confirmed = expectOk(
    env({ CARDAFIN_NETWORK: "Mainnet", CARDAFIN_MAINNET_CONFIRM: MAINNET_CONFIRM_TOKEN }),
  );
  assert.equal(confirmed.network, "Mainnet");
  assert.equal(confirmed.mainnetConfirmed, true);

  // The token is recorded on a testnet config too, harmlessly.
  assert.equal(
    expectOk(env({ CARDAFIN_MAINNET_CONFIRM: MAINNET_CONFIRM_TOKEN })).mainnetConfirmed,
    true,
  );
});

test("CARDAFIN_HTTP_PORT must be a whole number in 1..65535", () => {
  assert.equal(expectOk(env({ CARDAFIN_HTTP_PORT: "3000" })).httpPort, 3000);
  assert.equal(expectOk(env({ CARDAFIN_HTTP_PORT: " 1 " })).httpPort, 1);
  assert.equal(expectOk(env({ CARDAFIN_HTTP_PORT: String(MAX_PORT) })).httpPort, MAX_PORT);
  assert.equal(expectOk(env({ CARDAFIN_HTTP_PORT: "" })).httpPort, DEFAULT_HTTP_PORT);

  for (const bad of ["0", "-1", "65536", "80.5", "80abc", "abc", "1e4", "0x50"]) {
    expectErr(env({ CARDAFIN_HTTP_PORT: bad }), "INVALID_REQUEST", /CARDAFIN_HTTP_PORT/);
  }
});

test("CARDAFIN_API_KEYS splits on commas, trims and drops empties", () => {
  assert.deepEqual(expectOk(env({ CARDAFIN_API_KEYS: "a,b,c" })).apiKeys, ["a", "b", "c"]);
  assert.deepEqual(expectOk(env({ CARDAFIN_API_KEYS: " a , , b ," })).apiKeys, ["a", "b"]);
  assert.deepEqual(expectOk(env({ CARDAFIN_API_KEYS: ",,," })).apiKeys, []);
  assert.deepEqual(expectOk(env({ CARDAFIN_API_KEYS: "" })).apiKeys, []);
});

test("secretsOf is exactly what the logger must scrub", () => {
  const config = expectOk(env());
  assert.deepEqual(secretsOf(config), [THROWAWAY_MNEMONIC, FAKE_PROJECT_ID]);
  // API keys are bearer tokens for inbound requests, not outbound secrets, so
  // they are deliberately absent; nothing logs them.
  assert.equal(secretsOf({ ...config, mnemonic: "", blockfrostProjectId: "" }).length, 0);
});

test("assertMainnetAllowed is the second gate, for configs built in code", () => {
  const preview = expectOk(env());
  assert.doesNotThrow(() => assertMainnetAllowed(preview));

  const confirmed = expectOk(
    env({ CARDAFIN_NETWORK: "Mainnet", CARDAFIN_MAINNET_CONFIRM: MAINNET_CONFIRM_TOKEN }),
  );
  assert.doesNotThrow(() => assertMainnetAllowed(confirmed));

  // loadConfig can never produce this, but a hand-built Config can.
  assert.throws(
    () => assertMainnetAllowed({ ...confirmed, mainnetConfirmed: false }),
    (e: unknown) => {
      assert.ok(isCardafinError(e));
      assert.equal(e.code, "MAINNET_NOT_CONFIRMED");
      return true;
    },
  );
});

test("profiles: DATABASE_URL, SMTP_URL and MAIL_FROM come together, or not at all", () => {
  assert.equal(expectOk(env()).profiles, undefined);
  const full = expectOk(env({
    DATABASE_URL: "postgresql://cardafin:pw@db.example.com/cardafin",
    SMTP_URL: "smtps://mailer:pw@smtp.example.com:465",
    MAIL_FROM: "cardafin <no-reply@example.com>",
  }));
  assert.deepEqual(full.profiles, {
    databaseUrl: "postgresql://cardafin:pw@db.example.com/cardafin",
    smtpUrl: "smtps://mailer:pw@smtp.example.com:465",
    mailFrom: "cardafin <no-reply@example.com>",
  });
  assert.ok(secretsOf(full).includes("smtps://mailer:pw@smtp.example.com:465"), "URLs with passwords are scrubbed from logs");
  assert.ok(secretsOf(full).includes("postgresql://cardafin:pw@db.example.com/cardafin"));

  const partial = loadConfig(env({ DATABASE_URL: "postgresql://db.example.com/x" }));
  assert.equal(partial.ok, false);
  assert.match(partial.ok ? "" : partial.error.message, /missing SMTP_URL, MAIL_FROM/);
  const wrongDb = loadConfig(env({ DATABASE_URL: "mysql://x", SMTP_URL: "smtp://x", MAIL_FROM: "a@example.com" }));
  assert.match(wrongDb.ok ? "" : wrongDb.error.message, /postgres/);
  const wrongSmtp = loadConfig(env({ DATABASE_URL: "postgres://x", SMTP_URL: "http://x", MAIL_FROM: "a@example.com" }));
  assert.match(wrongSmtp.ok ? "" : wrongSmtp.error.message, /smtp/);
});

test("session cookies are Secure unless turned off on purpose", () => {
  assert.equal(expectOk(env()).secureCookies, true);
  assert.equal(expectOk(env({ CARDAFIN_COOKIE_SECURE: "false" })).secureCookies, false);
  assert.equal(loadConfig(env({ CARDAFIN_COOKIE_SECURE: "nope" })).ok, false);
});

test("google: client id, secret and redirect URL come together, or not at all", () => {
  assert.equal(expectOk(env()).google, undefined, "off by default: the routes say it is not configured");
  const vars = {
    GOOGLE_CLIENT_ID: "0000000000-example.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "not-a-real-google-secret",
    GOOGLE_REDIRECT_URL: "https://cardafin.example.com/v1/sessions/google/callback",
  };
  const full = expectOk(env(vars));
  assert.deepEqual(full.google, {
    clientId: vars.GOOGLE_CLIENT_ID,
    clientSecret: vars.GOOGLE_CLIENT_SECRET,
    redirectUrl: vars.GOOGLE_REDIRECT_URL,
  });
  assert.ok(secretsOf(full).includes("not-a-real-google-secret"), "the client secret is scrubbed from logs");

  const partial = loadConfig(env({ GOOGLE_CLIENT_ID: vars.GOOGLE_CLIENT_ID }));
  assert.match(partial.ok ? "" : partial.error.message, /missing GOOGLE_CLIENT_SECRET, GOOGLE_REDIRECT_URL/);
  const plainHttp = loadConfig(env({ ...vars, GOOGLE_REDIRECT_URL: "http://cardafin.example.com/v1/sessions/google/callback" }));
  assert.equal(plainHttp.ok, false, "https only, except on localhost");
  assert.ok(expectOk(env({ ...vars, GOOGLE_REDIRECT_URL: "http://localhost:8787/v1/sessions/google/callback" })).google);
  const wrongPath = loadConfig(env({ ...vars, GOOGLE_REDIRECT_URL: "https://cardafin.example.com/callback" }));
  assert.match(wrongPath.ok ? "" : wrongPath.error.message, /\/v1\/sessions\/google\/callback/);
});

// --- the hosted server's config (`npm run serve`) -----------------------------------------

import { DEFAULT_CHAIN_RPS, DEFAULT_CONFIRMATIONS, DEFAULT_MAIL_FROM, loadServerConfig, serverSecretsOf } from "./config.ts";
import type { ServerConfig } from "./config.ts";

/** Thirty-two obviously made-up bytes, in base64: a key for these tests and for nothing else. */
const TEST_SECRET_KEY = Buffer.from("cardafin-test-secret-key-0123456").toString("base64");

/**
 * What every server needs before anything else is looked at: the key that seals stored secrets,
 * and a way for email to go somewhere (kept in a file here, unless the test sets SMTP itself).
 */
function needed(e: Record<string, string | undefined>): Record<string, string | undefined> {
  return { CARDAFIN_SECRET_KEY: TEST_SECRET_KEY, ...("SMTP_URL" in e ? {} : { CARDAFIN_DEV_MAIL: "inbox" }), ...e };
}

function serverOk(e: Record<string, string | undefined>): ServerConfig {
  const result = loadServerConfig(needed(e));
  if (!result.ok) assert.fail(`loadServerConfig failed: ${result.error.code} ${result.error.message}`);
  return result.value;
}

function serverErr(e: Record<string, string | undefined>, code: string, re: RegExp): void {
  const result = loadServerConfig(needed(e));
  assert.equal(result.ok, false, "expected loadServerConfig to fail");
  if (result.ok) return;
  assert.equal(result.error.code, code, result.error.message);
  assert.match(result.error.message, re);
}

const MAINNET_MAIL = { CARDAFIN_NETWORK: "Mainnet", SMTP_URL: "smtps://user:hunter2hunter2@mail.example:465", MAIL_FROM: "cardafin <no-reply@cardafin.example>", CARDAFIN_PUBLIC_URL: "https://cardafin.example" };

test("server: with only what it must have it is Preprod, on a SQLite file under .data, with no wallet key of any kind", () => {
  const c = serverOk({});
  assert.deepEqual(c, {
    network: "Preprod",
    httpPort: DEFAULT_HTTP_PORT,
    host: undefined,
    trustProxy: 0,
    database: { kind: "sqlite", file: ".data/cardafin.sqlite" },
    dataDir: ".data",
    chain: undefined,
    smtp: undefined,
    devMail: "inbox",
    secretKey: { current: { id: c.secretKey.current.id, key: Buffer.from("cardafin-test-secret-key-0123456") }, old: [], raw: [TEST_SECRET_KEY] },
    mailFrom: DEFAULT_MAIL_FROM,
    devTools: false,
    publicUrl: undefined,
    walletStores: { links: { chrome: null, edge: null, firefox: null, safari: null }, ignored: [] },
    sites: [],
    sending: true,
    secureCookies: true,
    apiKeys: [],
    google: undefined,
    watcher: { enabled: true, intervalMs: 20_000, maxIdleMs: 300_000, confirmations: DEFAULT_CONFIRMATIONS },
    logLevel: "info",
  });
  // The hosted server holds no wallet: a recovery phrase in its environment is not read, and so not kept.
  const withPhrase = serverOk({ CARDAFIN_MNEMONIC: THROWAWAY_MNEMONIC });
  assert.equal(JSON.stringify(withPhrase).includes("abandon"), false);
});

test("server: the database is a SQLite file, or Postgres when DATABASE_URL says so", () => {
  assert.deepEqual(serverOk({ DATABASE_URL: "sqlite:./data/cardafin.sqlite" }).database, { kind: "sqlite", file: "./data/cardafin.sqlite" });
  assert.deepEqual(serverOk({ DATABASE_URL: "sqlite:/var/lib/cardafin/db.sqlite" }).database, { kind: "sqlite", file: "/var/lib/cardafin/db.sqlite" });
  assert.deepEqual(serverOk({ DATABASE_URL: "sqlite::memory:" }).database, { kind: "sqlite", file: ":memory:" });
  assert.deepEqual(serverOk({ CARDAFIN_DATA_DIR: "/data/" }).database, { kind: "sqlite", file: "/data/cardafin.sqlite" });
  assert.deepEqual(serverOk({ DATABASE_URL: '"postgres://cardafin:pw@db:5432/cardafin"' }).database, { kind: "postgres", url: "postgres://cardafin:pw@db:5432/cardafin" });
  assert.deepEqual(serverOk({ DATABASE_URL: "postgresql://localhost/cardafin" }).database.kind, "postgres");
  serverErr({ DATABASE_URL: "mysql://localhost/cardafin" }, "INVALID_REQUEST", /sqlite:<file> or postgres:\/\//);
  serverErr({ DATABASE_URL: "sqlite:" }, "INVALID_REQUEST", /needs a file path/);
  serverErr({ ...MAINNET_MAIL, DATABASE_URL: "sqlite::memory:" }, "INVALID_REQUEST", /forgets everything/);
});

test("server: the chain reader is Blockfrost's for the network, or any Blockfrost-style URL — Demeter's, a Dolos or Yaci of your own", () => {
  assert.deepEqual(serverOk({ BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000" }).chain, { url: "https://cardano-preprod.blockfrost.io/api/v0", projectId: "preprodObviouslyFakeProjectId0000", requestsPerSecond: DEFAULT_CHAIN_RPS });
  assert.equal(serverOk({ CARDAFIN_NETWORK: "Preview", BLOCKFROST_PROJECT_ID: "previewObviouslyFakeProjectId0000" }).chain?.url, "https://cardano-preview.blockfrost.io/api/v0");
  // Demeter: its own URL, its own kind of key, five requests a second on the free tier.
  assert.deepEqual(serverOk({ BLOCKFROST_URL: "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/", BLOCKFROST_PROJECT_ID: "dmtr_obviously_fake_key_5", BLOCKFROST_RPS: "5" }).chain, {
    url: "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0",
    projectId: "dmtr_obviously_fake_key_5",
    requestsPerSecond: 5,
  });
  // A reader of one's own needs no key at all.
  assert.deepEqual(serverOk({ BLOCKFROST_URL: "http://127.0.0.1:3000" }).chain, { url: "http://127.0.0.1:3000", projectId: "", requestsPerSecond: DEFAULT_CHAIN_RPS });
  serverErr({ BLOCKFROST_PROJECT_ID: PLACEHOLDER_PROJECT_ID }, "INVALID_REQUEST", /still the placeholder/);
  serverErr({ BLOCKFROST_URL: "ftp://example.com" }, "INVALID_REQUEST", /http\(s\) URL/);
  serverErr({ BLOCKFROST_RPS: "0" }, "INVALID_REQUEST", /between 1 and 500/);
  serverErr({ BLOCKFROST_RPS: "fast" }, "INVALID_REQUEST", /whole number/);
});

test("server: a Blockfrost key for another network is refused before a single request — above all a mainnet key on a test server, and the reverse", () => {
  serverErr({ CARDAFIN_NETWORK: "Preprod", BLOCKFROST_PROJECT_ID: "mainnetObviouslyFakeProjectId0000" }, "WRONG_NETWORK", /is a mainnet key, but CARDAFIN_NETWORK is Preprod/);
  serverErr({ ...MAINNET_MAIL, BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000" }, "WRONG_NETWORK", /is a preprod key, but CARDAFIN_NETWORK is Mainnet/);
  serverErr({ CARDAFIN_NETWORK: "Preview", BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000" }, "WRONG_NETWORK", /preprod key/);
});

test("server: email is SMTP when set; Mainnet requires it", () => {
  assert.equal(serverOk({}).smtp, undefined);
  const c = serverOk({ SMTP_URL: "smtp://user:pw@mail.example:587", MAIL_FROM: "cardafin <no-reply@cardafin.example>" });
  assert.deepEqual([c.smtp, c.mailFrom], [{ url: "smtp://user:pw@mail.example:587" }, "cardafin <no-reply@cardafin.example>"]);
  serverErr({ SMTP_URL: "smtp://mail.example" }, "INVALID_REQUEST", /MAIL_FROM is needed too/);
  serverErr({ SMTP_URL: "mail.example:25", MAIL_FROM: "x@example.com" }, "INVALID_REQUEST", /smtp:\/\/ or smtps:\/\//);
  serverErr({ CARDAFIN_NETWORK: "Mainnet" }, "INVALID_REQUEST", /Mainnet needs SMTP_URL and MAIL_FROM/);
});

test("server: Mainnet is read-only unless told otherwise in exactly the words; test networks always send", () => {
  assert.equal(serverOk(MAINNET_MAIL).sending, false);
  assert.equal(serverOk({ ...MAINNET_MAIL, CARDAFIN_MAINNET_SENDING: MAINNET_CONFIRM_TOKEN }).sending, true);
  serverErr({ ...MAINNET_MAIL, CARDAFIN_MAINNET_SENDING: "yes" }, "MAINNET_NOT_CONFIRMED", /must be exactly I_UNDERSTAND_REAL_FUNDS/);
  serverErr({ ...MAINNET_MAIL, CARDAFIN_MAINNET_SENDING: "i_understand_real_funds" }, "MAINNET_NOT_CONFIRMED", /exactly/);
  assert.equal(serverOk({ CARDAFIN_NETWORK: "Preprod" }).sending, true);
  assert.equal(serverOk({ CARDAFIN_NETWORK: "Preview" }).sending, true);
  // Reading Mainnet needs no confirmation: there is nothing to confirm.
  assert.equal(serverOk(MAINNET_MAIL).network, "Mainnet");
});

test("server: the development conveniences are for test networks only", () => {
  assert.equal(serverOk({ CARDAFIN_DEV_TOOLS: "1" }).devTools, true);
  assert.equal(serverOk({ CARDAFIN_DEV_TOOLS: "0" }).devTools, false);
  serverErr({ ...MAINNET_MAIL, CARDAFIN_DEV_TOOLS: "1" }, "INVALID_REQUEST", /never on Mainnet/);
  serverErr({ CARDAFIN_DEV_TOOLS: "maybe" }, "INVALID_REQUEST", /1 or 0/);
  assert.equal(serverOk({ CARDAFIN_COOKIE_SECURE: "false" }).secureCookies, false);
  serverErr({ ...MAINNET_MAIL, CARDAFIN_COOKIE_SECURE: "false" }, "INVALID_REQUEST", /never on Mainnet/);
});

test("server: the sites for the network switch, and this site's own address from them or on its own", () => {
  const c = serverOk({ CARDAFIN_NETWORK: "Preprod", CARDAFIN_SITES: "Preprod=https://preprod.cardafin.com, Mainnet=https://cardafin.com/" });
  assert.deepEqual(c.sites, [{ name: "Preprod", url: "https://preprod.cardafin.com" }, { name: "Mainnet", url: "https://cardafin.com" }]);
  assert.equal(c.publicUrl, "https://preprod.cardafin.com", "this network's own entry");
  assert.equal(serverOk({ CARDAFIN_SITES: "Mainnet=https://cardafin.com", CARDAFIN_PUBLIC_URL: "http://localhost:8787/" }).publicUrl, "http://localhost:8787");
  assert.equal(serverOk({ CARDAFIN_SITES: "Mainnet=https://cardafin.com" }).publicUrl, undefined);
  serverErr({ CARDAFIN_SITES: "Preprod" }, "INVALID_REQUEST", /not a name and a URL/);
  serverErr({ CARDAFIN_SITES: "Preprod=javascript:alert(1)" }, "INVALID_REQUEST", /not a name and a URL/);
  serverErr({ CARDAFIN_SITES: "A=https://a.example,A=https://b.example" }, "INVALID_REQUEST", /twice/);
  serverErr({ CARDAFIN_PUBLIC_URL: "cardafin.com" }, "INVALID_REQUEST", /own http\(s\) address/);
});

test("server: the port, the proxy count, the watcher's pace and the log level are checked, not guessed", () => {
  const c = serverOk({ CARDAFIN_HTTP_PORT: "8810", CARDAFIN_HOST: "127.0.0.1", CARDAFIN_TRUST_PROXY: "1", CARDAFIN_WATCH_INTERVAL_SECONDS: "60", CARDAFIN_WATCH_IDLE_SECONDS: "900", CARDAFIN_CONFIRMATIONS: "3", CARDAFIN_WATCHER: "off", CARDAFIN_LOG_LEVEL: "DEBUG", CARDAFIN_API_KEYS: " a_key_one_long , ,another_key_long " });
  assert.deepEqual([c.httpPort, c.host, c.trustProxy, c.watcher, c.logLevel, c.apiKeys], [8810, "127.0.0.1", 1, { enabled: false, intervalMs: 60_000, maxIdleMs: 900_000, confirmations: 3 }, "debug", ["a_key_one_long", "another_key_long"]]);
  serverErr({ CARDAFIN_HTTP_PORT: "80abc" }, "INVALID_REQUEST", /CARDAFIN_HTTP_PORT/);
  serverErr({ CARDAFIN_HTTP_PORT: "70000" }, "INVALID_REQUEST", /between 1 and 65535/);
  serverErr({ CARDAFIN_TRUST_PROXY: "-1" }, "INVALID_REQUEST", /CARDAFIN_TRUST_PROXY/);
  serverErr({ CARDAFIN_WATCH_INTERVAL_SECONDS: "0" }, "INVALID_REQUEST", /between 1 and 3600/);
  serverErr({ CARDAFIN_WATCH_INTERVAL_SECONDS: "60", CARDAFIN_WATCH_IDLE_SECONDS: "30" }, "INVALID_REQUEST", /CARDAFIN_WATCH_IDLE_SECONDS must be a whole number between 60 and/);
  // An interval longer than the usual idle pace: idle is never faster than busy.
  assert.equal(serverOk({ CARDAFIN_WATCH_INTERVAL_SECONDS: "600" }).watcher.maxIdleMs, 600_000);
  serverErr({ CARDAFIN_LOG_LEVEL: "loud" }, "INVALID_REQUEST", /debug, info, warn or error/);
  serverErr({ CARDAFIN_NETWORK: "Dev" }, "INVALID_REQUEST", /unknown network/);
  serverErr({ GOOGLE_CLIENT_ID: "id-only" }, "INVALID_REQUEST", /GOOGLE_CLIENT_SECRET/);
});

test("server: everything secret is scrubbed from logs — the key, both URLs and the passwords inside them, the Google secret, the API keys", () => {
  const c = serverOk({
    BLOCKFROST_PROJECT_ID: "preprodObviouslyFakeProjectId0000",
    DATABASE_URL: "postgres://cardafin:db-pass%40word-1@db.example:5432/cardafin",
    SMTP_URL: "smtps://mailer:smtp-password-2@mail.example:465",
    MAIL_FROM: "cardafin <no-reply@cardafin.example>",
    GOOGLE_CLIENT_ID: "client-id",
    GOOGLE_CLIENT_SECRET: "google-secret-value-3",
    GOOGLE_REDIRECT_URL: "https://preprod.cardafin.example/v1/sessions/google/callback",
    CARDAFIN_API_KEYS: "obviously_fake_key_6",
  });
  assert.deepEqual(serverSecretsOf(c).sort(), [
    "preprodObviouslyFakeProjectId0000",
    "postgres://cardafin:db-pass%40word-1@db.example:5432/cardafin",
    "db-pass@word-1",
    "smtps://mailer:smtp-password-2@mail.example:465",
    "smtp-password-2",
    "google-secret-value-3",
    "obviously_fake_key_6",
    TEST_SECRET_KEY,
  ].sort());
  assert.deepEqual(serverSecretsOf(serverOk({})), [TEST_SECRET_KEY]);
  // A named key and an old one: the whole value as typed, and the key on its own.
  const named = serverOk({ CARDAFIN_SECRET_KEY: `2026b:${TEST_SECRET_KEY}`, CARDAFIN_SECRET_KEYS_OLD: `2026a:${OLD_SECRET_KEY}` });
  assert.deepEqual(serverSecretsOf(named).sort(), [`2026b:${TEST_SECRET_KEY}`, TEST_SECRET_KEY, `2026a:${OLD_SECRET_KEY}`, OLD_SECRET_KEY].sort());
});

test("server: every setting the server reads is in .env.example, and .env.example names no setting the server does not read", async () => {
  const source = await readFile("src/config.ts", "utf8");
  const server = source.slice(source.indexOf("export function loadServerConfig"));
  const read = new Set([...server.matchAll(/"((?:CARDAFIN|BLOCKFROST|SMTP|MAIL|DATABASE|GOOGLE)_[A-Z_]+)"/g)].map((m) => m[1]!));
  const example = await readFile(".env.example", "utf8");
  const documented = new Set([...example.matchAll(/^#?((?:CARDAFIN|BLOCKFROST|SMTP|MAIL|DATABASE|GOOGLE)_[A-Z_]+)=/gm)].map((m) => m[1]!));
  // Used by docker-compose.yml only, to choose the published port: not a server setting.
  documented.delete("CARDAFIN_PUBLISH_PORT");
  assert.deepEqual([...read].filter((name) => !documented.has(name)), [], "read by the server, missing from .env.example");
  assert.deepEqual([...documented].filter((name) => !read.has(name)), [], "in .env.example, not read by the server");
  assert.ok(read.size >= 20);
  // The example itself must be refused as it stands (the placeholder key), so nobody runs on it by accident.
  const env = Object.fromEntries([...example.matchAll(/^([A-Z_]+)=(.*)$/gm)].map((m) => [m[1]!, m[2]!]));
  const loaded = loadServerConfig(env);
  assert.equal(loaded.ok, false);
  assert.match(loaded.ok ? "" : loaded.error.message, /still the placeholder/);
  delete env["BLOCKFROST_PROJECT_ID"];
  // With that line removed it still does not start: it has no way to send a sign-in code, and no key to seal with.
  const noMail = loadServerConfig(env);
  assert.match(noMail.ok ? "" : noMail.error.message, /no SMTP_URL/);
  env["CARDAFIN_DEV_MAIL"] = "inbox";
  const noKey = loadServerConfig(env);
  assert.match(noKey.ok ? "" : noKey.error.message, /CARDAFIN_SECRET_KEY is needed/);
  env["CARDAFIN_SECRET_KEY"] = TEST_SECRET_KEY;
  assert.equal(loadServerConfig(env).ok, true, "and with those two said, it starts: Preprod, SQLite, emails kept in a file");
});

const OLD_SECRET_KEY = Buffer.from("cardafin-test-secret-key-OLDOLD!").toString("base64");

test("server: the key that seals stored secrets is required, is 32 bytes, and is never defaulted", () => {
  const without = loadServerConfig({ CARDAFIN_DEV_MAIL: "inbox" });
  assert.equal(without.ok, false);
  assert.match(without.ok ? "" : without.error.message, /CARDAFIN_SECRET_KEY is needed.*openssl rand -base64 32/);
  serverErr({ CARDAFIN_SECRET_KEY: "changeme" }, "INVALID_REQUEST", /32 random bytes in base64/);
  serverErr({ CARDAFIN_SECRET_KEY: Buffer.alloc(32).toString("base64") }, "INVALID_REQUEST", /is a placeholder, not a key/);
  serverErr({ CARDAFIN_SECRET_KEY: Buffer.from("too short").toString("base64") }, "INVALID_REQUEST", /CARDAFIN_SECRET_KEY/);
  // The message never repeats what was typed.
  const typed = "this-is-not-a-key-but-it-is-long-enough-to-notice";
  const bad = loadServerConfig(needed({ CARDAFIN_SECRET_KEY: typed }));
  assert.equal(bad.ok ? "" : bad.error.message.includes(typed), false);

  const c = serverOk({});
  assert.match(c.secretKey.current.id, /^k[0-9a-f]{8}$/, "an id worked out from the key");
  assert.equal(c.secretKey.current.key.length, 32);
  assert.equal(serverOk({ CARDAFIN_SECRET_KEY: `2026b:${TEST_SECRET_KEY}` }).secretKey.current.id, "2026b");
  assert.equal(serverOk({ CARDAFIN_SECRET_KEY: `"${TEST_SECRET_KEY}"` }).secretKey.current.id, c.secretKey.current.id, "quotes from a .env file are dropped");
});

test("server: older keys still open what they sealed; two keys may not share a name", () => {
  const c = serverOk({ CARDAFIN_SECRET_KEY: `b:${TEST_SECRET_KEY}`, CARDAFIN_SECRET_KEYS_OLD: ` a:${OLD_SECRET_KEY} , ` });
  assert.deepEqual(c.secretKey.old.map((k) => k.id), ["a"]);
  assert.deepEqual(c.secretKey.raw, [`b:${TEST_SECRET_KEY}`, `a:${OLD_SECRET_KEY}`]);
  serverErr({ CARDAFIN_SECRET_KEY: `a:${TEST_SECRET_KEY}`, CARDAFIN_SECRET_KEYS_OLD: `a:${OLD_SECRET_KEY}` }, "INVALID_REQUEST", /called "a"/);
  serverErr({ CARDAFIN_SECRET_KEYS_OLD: "nonsense" }, "INVALID_REQUEST", /CARDAFIN_SECRET_KEYS_OLD/);
  // The same key listed as old as well: harmless.
  assert.equal(serverOk({ CARDAFIN_SECRET_KEYS_OLD: TEST_SECRET_KEY }).secretKey.old.length, 1);
});

test("server: with no SMTP it starts only when told to keep emails instead — by name, on a test network", () => {
  const silent = loadServerConfig({ CARDAFIN_SECRET_KEY: TEST_SECRET_KEY });
  assert.equal(silent.ok, false);
  assert.match(silent.ok ? "" : silent.error.message, /no SMTP_URL: sign-in codes could not be sent.*CARDAFIN_DEV_MAIL=inbox/);
  assert.equal(serverOk({ CARDAFIN_DEV_MAIL: "inbox" }).devMail, "inbox");
  assert.equal(serverOk({ CARDAFIN_DEV_MAIL: "INBOX" }).devMail, "inbox");
  assert.equal(serverOk({ SMTP_URL: "smtp://user:pw@mail.example:587", MAIL_FROM: "x@example.com" }).devMail, undefined);
  serverErr({ CARDAFIN_DEV_MAIL: "console" }, "INVALID_REQUEST", /must be inbox, or unset/);
  serverErr({ CARDAFIN_DEV_MAIL: "1" }, "INVALID_REQUEST", /must be inbox, or unset/);
  serverErr({ ...MAINNET_MAIL, CARDAFIN_DEV_MAIL: "inbox" }, "INVALID_REQUEST", /never on Mainnet/);
  serverErr({ SMTP_URL: "smtp://user:pw@mail.example:587", MAIL_FROM: "x@example.com", CARDAFIN_DEV_MAIL: "inbox" }, "INVALID_REQUEST", /choose one/);
  // The dev tools alone do not turn it on: showing an inbox is not the same as deciding not to send.
  const tools = loadServerConfig({ CARDAFIN_SECRET_KEY: TEST_SECRET_KEY, CARDAFIN_DEV_TOOLS: "1" });
  assert.equal(tools.ok, false);
});

test("server: Mainnet must know its own https address", () => {
  const { CARDAFIN_PUBLIC_URL: _url, ...noUrl } = MAINNET_MAIL;
  serverErr(noUrl, "INVALID_REQUEST", /Mainnet needs CARDAFIN_PUBLIC_URL/);
  serverErr({ ...noUrl, CARDAFIN_PUBLIC_URL: "http://cardafin.example" }, "INVALID_REQUEST", /Mainnet needs CARDAFIN_PUBLIC_URL/);
  assert.equal(serverOk({ ...noUrl, CARDAFIN_SITES: "Mainnet=https://cardafin.example" }).publicUrl, "https://cardafin.example", "or its entry in CARDAFIN_SITES");
  assert.equal(serverOk({ CARDAFIN_NETWORK: "Preprod" }).publicUrl, undefined, "a test network may go without");
});

test("server: a private devnet is named by its magic, on a test network, with a reader of its own", () => {
  const devnet = { CARDAFIN_NETWORK: "Preview", CARDAFIN_DEVNET_MAGIC: "42", BLOCKFROST_URL: "http://127.0.0.1:18080/api/v1" };
  const c = serverOk(devnet);
  assert.deepEqual(c.devnet, { magic: 42 });
  assert.equal(c.network, "Preview");
  assert.deepEqual(c.chain, { url: "http://127.0.0.1:18080/api/v1", projectId: "", requestsPerSecond: 8 });
  assert.equal(c.sending, true);
  // Not set: not a devnet, and the key is absent rather than undefined.
  assert.equal("devnet" in serverOk({ CARDAFIN_NETWORK: "Preview" }), false);
  assert.equal("devnet" in serverOk({ CARDAFIN_NETWORK: "Preview", CARDAFIN_DEVNET_MAGIC: "  " }), false);

  serverErr({ ...MAINNET_MAIL, CARDAFIN_DEVNET_MAGIC: "42", BLOCKFROST_URL: "http://127.0.0.1:18080/api/v1" }, "INVALID_REQUEST", /never with CARDAFIN_NETWORK=Mainnet/);
  for (const magic of ["764824073", "1", "2", "4"]) serverErr({ ...devnet, CARDAFIN_DEVNET_MAGIC: magic }, "INVALID_REQUEST", /is a public network's magic/);
  for (const bad of ["forty-two", "-1", "4.2", "0x2a", "99999999999"]) serverErr({ ...devnet, CARDAFIN_DEVNET_MAGIC: bad }, "INVALID_REQUEST", /CARDAFIN_DEVNET_MAGIC must be a whole number/);
  // A devnet has no hosted Blockfrost to fall back on: its own API must be named.
  serverErr({ CARDAFIN_NETWORK: "Preview", CARDAFIN_DEVNET_MAGIC: "42" }, "INVALID_REQUEST", /CARDAFIN_DEVNET_MAGIC needs BLOCKFROST_URL/);
  serverErr({ CARDAFIN_NETWORK: "Preview", CARDAFIN_DEVNET_MAGIC: "42", BLOCKFROST_PROJECT_ID: "previewObviouslyFakeProjectId00000" }, "INVALID_REQUEST", /CARDAFIN_DEVNET_MAGIC needs BLOCKFROST_URL/);
});
