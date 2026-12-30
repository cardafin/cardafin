// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// env → typed Config. Pure: `loadConfig` takes the environment as a plain
// object argument and this module never reaches for the real one, which is
// what makes every rule below testable (and is asserted by config.test.ts).
// See docs/ARCHITECTURE.md §6.

import type { SecretKey } from "./adapters/crypto/secret-box.ts";
import { parseSecretKey } from "./adapters/crypto/secret-box.ts";
import { CardafinError } from "./core/errors.ts";
import { fail } from "./core/errors.ts";
import type { Network } from "./core/network.ts";
import { blockfrostUrl, isMainnet, parseNetwork } from "./core/network.ts";
import type { Result } from "./core/result.ts";
import { ok } from "./core/result.ts";
import type { WalletStoreLinks } from "./http/wallet-stores.ts";
import { walletStoresFrom } from "./http/wallet-stores.ts";

export type Config = {
  network: Network;
  blockfrostProjectId: string;
  /** Derived from the network, never configured: they must not disagree. */
  blockfrostUrl: string;
  mnemonic: string;
  mainnetConfirmed: boolean;
  httpPort: number;
  apiKeys: string[];
  /**
   * Profiles and sign-in: a Postgres database and an SMTP mailer. All three
   * settings or none — without them those routes answer 503.
   */
  profiles?: { databaseUrl: string; smtpUrl: string; mailFrom: string };
  /** Session cookies marked Secure. On unless CARDAFIN_COOKIE_SECURE=false (plain-http testing only). */
  secureCookies: boolean;
  /**
   * "Continue with Google": an OAuth client from the Google Cloud console.
   * All three settings or none — without them the Google routes say it is
   * not configured and the pages show it switched off.
   */
  google?: { clientId: string; clientSecret: string; redirectUrl: string };
};

/** The exact string `CARDAFIN_MAINNET_CONFIRM` must hold to touch Mainnet. */
export const MAINNET_CONFIRM_TOKEN = "I_UNDERSTAND_REAL_FUNDS";

/** The value shipped in `.env.example`; a copied-but-unedited file. */
export const PLACEHOLDER_PROJECT_ID = "YOUR_BLOCKFROST_KEY_HERE";

export const DEFAULT_NETWORK: Network = "Preview";
export const DEFAULT_HTTP_PORT = 8787;
export const MAX_PORT = 65535;

/** BIP-39 phrase lengths. Word *validity* is the KeyPort's business. */
export const MNEMONIC_WORD_COUNTS: readonly number[] = [12, 15, 18, 21, 24];

/**
 * Shell quoting survives `--env-file`: `CARDAFIN_MNEMONIC="abandon … art"`
 * can arrive with the quotes attached. Strip one matching pair.
 */
function stripQuotes(s: string): string {
  if (s.length >= 2) {
    const first = s[0];
    const last = s[s.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      return s.slice(1, -1);
    }
  }
  return s;
}

function countWords(s: string): number {
  return s.split(/\s+/).filter((w) => w !== "").length;
}

export function loadConfig(env: Record<string, string | undefined>): Result<Config> {
  const networkRaw = (env.CARDAFIN_NETWORK ?? "").trim();
  const network = networkRaw === "" ? ok(DEFAULT_NETWORK) : parseNetwork(networkRaw);
  if (!network.ok) {
    return network;
  }

  const projectId = stripQuotes((env.BLOCKFROST_PROJECT_ID ?? "").trim());
  if (projectId === "") {
    return fail(
      "INVALID_REQUEST",
      "BLOCKFROST_PROJECT_ID is required and must not be empty",
      { variable: "BLOCKFROST_PROJECT_ID" },
    );
  }
  if (projectId === PLACEHOLDER_PROJECT_ID) {
    return fail(
      "INVALID_REQUEST",
      `BLOCKFROST_PROJECT_ID is still the placeholder "${PLACEHOLDER_PROJECT_ID}" from .env.example: create a project at blockfrost.io for ${network.value} and paste its id`,
      { variable: "BLOCKFROST_PROJECT_ID" },
    );
  }

  const mnemonic = stripQuotes((env.CARDAFIN_MNEMONIC ?? "").trim()).trim();
  if (mnemonic === "") {
    return fail("INVALID_REQUEST", "CARDAFIN_MNEMONIC is required and must not be empty", {
      variable: "CARDAFIN_MNEMONIC",
    });
  }
  const words = countWords(mnemonic);
  if (!MNEMONIC_WORD_COUNTS.includes(words)) {
    return fail(
      "INVALID_REQUEST",
      `CARDAFIN_MNEMONIC must be ${MNEMONIC_WORD_COUNTS.join(", ")} words, got ${words}`,
      { variable: "CARDAFIN_MNEMONIC", words },
    );
  }

  const mainnetConfirmed =
    (env.CARDAFIN_MAINNET_CONFIRM ?? "").trim() === MAINNET_CONFIRM_TOKEN;
  if (isMainnet(network.value) && !mainnetConfirmed) {
    return fail(
      "MAINNET_NOT_CONFIRMED",
      `CARDAFIN_NETWORK=Mainnet moves real funds: set CARDAFIN_MAINNET_CONFIRM=${MAINNET_CONFIRM_TOKEN} to proceed`,
      { variable: "CARDAFIN_MAINNET_CONFIRM" },
    );
  }

  const portRaw = (env.CARDAFIN_HTTP_PORT ?? "").trim();
  let httpPort = DEFAULT_HTTP_PORT;
  if (portRaw !== "") {
    // Plain digits only. parseInt would read "80abc" as 80, and Number would
    // accept "1e4" and "0x50" — a port typo should be an error, not a guess.
    const parsed = /^\d+$/.test(portRaw) ? Number(portRaw) : Number.NaN;
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_PORT) {
      return fail(
        "INVALID_REQUEST",
        `CARDAFIN_HTTP_PORT must be a whole number between 1 and ${MAX_PORT}, got "${portRaw}"`,
        { variable: "CARDAFIN_HTTP_PORT" },
      );
    }
    httpPort = parsed;
  }

  const profileVars = {
    DATABASE_URL: stripQuotes((env.DATABASE_URL ?? "").trim()),
    SMTP_URL: stripQuotes((env.SMTP_URL ?? "").trim()),
    MAIL_FROM: stripQuotes((env.MAIL_FROM ?? "").trim()),
  };
  const missing = Object.entries(profileVars).filter(([, v]) => v === "").map(([k]) => k);
  if (missing.length > 0 && missing.length < 3) {
    return fail(
      "INVALID_REQUEST",
      `profiles and sign-in need DATABASE_URL, SMTP_URL and MAIL_FROM together; missing ${missing.join(", ")}`,
      { variables: missing },
    );
  }
  if (missing.length === 0 && !/^postgres(ql)?:\/\//.test(profileVars.DATABASE_URL)) {
    return fail("INVALID_REQUEST", "DATABASE_URL must be a postgres:// or postgresql:// URL", { variable: "DATABASE_URL" });
  }
  if (missing.length === 0 && !/^smtps?:\/\//.test(profileVars.SMTP_URL)) {
    return fail("INVALID_REQUEST", "SMTP_URL must be an smtp:// or smtps:// URL", { variable: "SMTP_URL" });
  }

  const cookieSecureRaw = (env.CARDAFIN_COOKIE_SECURE ?? "").trim().toLowerCase();
  if (cookieSecureRaw !== "" && cookieSecureRaw !== "true" && cookieSecureRaw !== "false") {
    return fail("INVALID_REQUEST", "CARDAFIN_COOKIE_SECURE must be true or false", { variable: "CARDAFIN_COOKIE_SECURE" });
  }

  const googleVars = {
    GOOGLE_CLIENT_ID: stripQuotes((env.GOOGLE_CLIENT_ID ?? "").trim()),
    GOOGLE_CLIENT_SECRET: stripQuotes((env.GOOGLE_CLIENT_SECRET ?? "").trim()),
    GOOGLE_REDIRECT_URL: stripQuotes((env.GOOGLE_REDIRECT_URL ?? "").trim()),
  };
  const googleMissing = Object.entries(googleVars).filter(([, v]) => v === "").map(([k]) => k);
  if (googleMissing.length > 0 && googleMissing.length < 3) {
    return fail(
      "INVALID_REQUEST",
      `Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URL together; missing ${googleMissing.join(", ")}`,
      { variables: googleMissing },
    );
  }
  if (googleMissing.length === 0) {
    let redirect: URL | undefined;
    try {
      redirect = new URL(googleVars.GOOGLE_REDIRECT_URL);
    } catch {
      redirect = undefined;
    }
    const local = redirect?.hostname === "localhost" || redirect?.hostname === "127.0.0.1";
    if (!redirect || !(redirect.protocol === "https:" || (redirect.protocol === "http:" && local)) || redirect.pathname !== "/v1/sessions/google/callback") {
      return fail(
        "INVALID_REQUEST",
        "GOOGLE_REDIRECT_URL must be https://<your host>/v1/sessions/google/callback (http only for localhost)",
        { variable: "GOOGLE_REDIRECT_URL" },
      );
    }
  }

  const apiKeys = (env.CARDAFIN_API_KEYS ?? "")
    .split(",")
    .map((k) => k.trim())
    .filter((k) => k !== "");

  return ok({
    network: network.value,
    blockfrostProjectId: projectId,
    blockfrostUrl: blockfrostUrl(network.value),
    mnemonic,
    mainnetConfirmed,
    httpPort,
    apiKeys,
    ...(missing.length === 0
      ? { profiles: { databaseUrl: profileVars.DATABASE_URL, smtpUrl: profileVars.SMTP_URL, mailFrom: profileVars.MAIL_FROM } }
      : {}),
    secureCookies: cookieSecureRaw !== "false",
    ...(googleMissing.length === 0
      ? { google: { clientId: googleVars.GOOGLE_CLIENT_ID, clientSecret: googleVars.GOOGLE_CLIENT_SECRET, redirectUrl: googleVars.GOOGLE_REDIRECT_URL } }
      : {}),
  });
}

/** Everything the logger must scrub. Order is irrelevant; duplicates are not. */
export function secretsOf(config: Config): string[] {
  // The database and SMTP URLs can carry passwords.
  return [config.mnemonic, config.blockfrostProjectId, config.profiles?.databaseUrl ?? "", config.profiles?.smtpUrl ?? "", config.google?.clientSecret ?? ""].filter(
    (s) => typeof s === "string" && s !== "",
  );
}

/**
 * The last gate before anything is submitted. `loadConfig` already refuses an
 * unconfirmed Mainnet, so this only fires for a Config built in code — but
 * every write path calls it anyway, because "real funds" deserves two checks.
 */
export function assertMainnetAllowed(config: Config): void {
  if (isMainnet(config.network) && !config.mainnetConfirmed) {
    throw new CardafinError(
      "MAINNET_NOT_CONFIRMED",
      `refusing to act on Mainnet without CARDAFIN_MAINNET_CONFIRM=${MAINNET_CONFIRM_TOKEN}`,
      { network: config.network },
    );
  }
}

// --- the hosted server (`npm run serve`) ------------------------------------------------
//
// The website and every capability, for real people, on one network. Unlike
// the CLI above it holds no key of any kind: people sign with their own
// wallets. So there is no CARDAFIN_MNEMONIC here, and it would be an error
// to add one.

export type DatabaseConfig = { kind: "sqlite"; file: string } | { kind: "postgres"; url: string };

export type ChainReaderConfig = {
  /** The API's base URL: Blockfrost's for the network unless BLOCKFROST_URL says otherwise (Demeter, a Dolos or Yaci of your own). */
  url: string;
  /** Sent as the `project_id` header. Empty for a reader of your own that needs none. */
  projectId: string;
  requestsPerSecond: number;
};

export type ServerConfig = {
  network: Network;
  /**
   * Set when the chain is a private devnet of your own (Yaci DevKit) standing in for the test
   * network named above: the network magic its genesis must have. Never on Mainnet.
   */
  devnet?: { magic: number };
  httpPort: number;
  /** The address to listen on. Default: every interface. */
  host: string | undefined;
  /** How many proxies in front of this server set X-Forwarded-For. 0: none. */
  trustProxy: number;
  database: DatabaseConfig;
  /** Where the SQLite file and the test-network mail file live. */
  dataDir: string;
  /** Absent: the site starts, but nothing that reads the chain works (health says so). */
  chain: ChainReaderConfig | undefined;
  /** Absent: nothing is sent (see `devMail`). Required on Mainnet. */
  smtp: { url: string } | undefined;
  /**
   * CARDAFIN_DEV_MAIL=inbox: with no SMTP, keep each email in a file in the data folder (and at
   * /inbox with the dev tools) instead of sending it. Said out loud, because a server that
   * silently sends nothing signs nobody in — and one that writes sign-in codes anywhere a person
   * did not ask for is worse. Test networks only.
   */
  devMail: "inbox" | undefined;
  mailFrom: string;
  /**
   * The key that seals stored secrets (CARDAFIN_SECRET_KEY), and older ones that still open what
   * they sealed (CARDAFIN_SECRET_KEYS_OLD). `raw` is what was typed, for the logger to scrub.
   */
  secretKey: { current: SecretKey; old: SecretKey[]; raw: string[] };
  /** The test inbox at /inbox. Test networks only. */
  devTools: boolean;
  /** This site's own address, for links in emails. */
  publicUrl: string | undefined;
  /**
   * Where the Cardafin Web Wallet is listed, per browser store (CARDAFIN_WALLET_STORE_CHROME, _EDGE, _FIREFOX,
   * _SAFARI). `links`: each a checked https link on that store's own host, or null. `ignored`: the settings that
   * were given and are not such a link — left out, and said in the log at start.
   */
  walletStores: { links: WalletStoreLinks; ignored: string[] };
  /** The same site on other networks, for the network switch. */
  sites: { name: string; url: string }[];
  /** False on Mainnet unless CARDAFIN_MAINNET_SENDING says otherwise: every route that builds or submits a transaction is refused. */
  sending: boolean;
  secureCookies: boolean;
  apiKeys: string[];
  google: { clientId: string; clientSecret: string; redirectUrl: string } | undefined;
  watcher: {
    enabled: boolean;
    /** How often an account with something going on is looked at. */
    intervalMs: number;
    /** The slowest an account where nothing happens is looked at. */
    maxIdleMs: number;
    /** Blocks on top of a payment before it is called confirmed. */
    confirmations: number;
  };
  logLevel: "debug" | "info" | "warn" | "error";
};

export const DEFAULT_SERVER_NETWORK: Network = "Preprod";
export const DEFAULT_DATA_DIR = ".data";
export const DEFAULT_MAIL_FROM = "cardafin <no-reply@localhost>";
/** Blockfrost allows 10 a second; Demeter's free tier 5 — set BLOCKFROST_RPS to match yours. */
export const DEFAULT_CHAIN_RPS = 8;
export const DEFAULT_WATCH_INTERVAL_SECONDS = 20;
export const DEFAULT_WATCH_IDLE_SECONDS = 300;
export const DEFAULT_CONFIRMATIONS = 10;
/** The network magics of the public networks: a devnet may have none of them. */
export const PUBLIC_NETWORK_MAGICS: readonly number[] = [764824073, 1, 2, 4];

function clean(env: Record<string, string | undefined>, name: string): string {
  return stripQuotes((env[name] ?? "").trim()).trim();
}

function wholeNumber(env: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): Result<number> {
  const raw = clean(env, name);
  if (raw === "") return ok(fallback);
  const n = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (!Number.isInteger(n) || n < min || n > max) {
    return fail("INVALID_REQUEST", `${name} must be a whole number between ${min} and ${max}, got "${raw}"`, { variable: name });
  }
  return ok(n);
}

function flag(env: Record<string, string | undefined>, name: string, fallback: boolean): Result<boolean> {
  const raw = clean(env, name).toLowerCase();
  if (raw === "") return ok(fallback);
  if (["1", "true", "on", "yes"].includes(raw)) return ok(true);
  if (["0", "false", "off", "no"].includes(raw)) return ok(false);
  return fail("INVALID_REQUEST", `${name} must be 1 or 0 (true or false), got "${raw}"`, { variable: name });
}

function httpUrl(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url : undefined;
  } catch {
    return undefined;
  }
}

/** "Preprod=https://preprod.cardafin.com,Mainnet=https://cardafin.com" */
function parseSites(raw: string): Result<{ name: string; url: string }[]> {
  const sites: { name: string; url: string }[] = [];
  for (const part of raw.split(",").map((p) => p.trim()).filter((p) => p !== "")) {
    const at = part.indexOf("=");
    const name = at === -1 ? "" : part.slice(0, at).trim();
    const url = at === -1 ? undefined : httpUrl(part.slice(at + 1).trim());
    if (name === "" || !/^[A-Za-z][A-Za-z0-9 ]{0,20}$/.test(name) || !url) {
      return fail("INVALID_REQUEST", `CARDAFIN_SITES is a list like "Preprod=https://preprod.cardafin.com,Mainnet=https://cardafin.com"; "${part}" is not a name and a URL`, { variable: "CARDAFIN_SITES" });
    }
    if (sites.some((s) => s.name === name)) return fail("INVALID_REQUEST", `CARDAFIN_SITES names ${name} twice`, { variable: "CARDAFIN_SITES" });
    sites.push({ name, url: url.origin });
  }
  return ok(sites);
}

export function loadServerConfig(env: Record<string, string | undefined>): Result<ServerConfig> {
  const networkRaw = clean(env, "CARDAFIN_NETWORK");
  const network = networkRaw === "" ? ok(DEFAULT_SERVER_NETWORK) : parseNetwork(networkRaw);
  if (!network.ok) return network;
  const mainnet = isMainnet(network.value);

  const port = wholeNumber(env, "CARDAFIN_HTTP_PORT", DEFAULT_HTTP_PORT, 1, MAX_PORT);
  if (!port.ok) return port;
  const host = clean(env, "CARDAFIN_HOST");
  const trustProxy = wholeNumber(env, "CARDAFIN_TRUST_PROXY", 0, 0, 10);
  if (!trustProxy.ok) return trustProxy;

  // The database: a SQLite file unless DATABASE_URL names a Postgres.
  const dataDir = clean(env, "CARDAFIN_DATA_DIR") || DEFAULT_DATA_DIR;
  const dbRaw = clean(env, "DATABASE_URL");
  let database: DatabaseConfig;
  if (dbRaw === "") database = { kind: "sqlite", file: `${dataDir.replace(/\/+$/, "")}/cardafin.sqlite` };
  else if (/^postgres(ql)?:\/\//.test(dbRaw)) database = { kind: "postgres", url: dbRaw };
  else if (/^sqlite:/.test(dbRaw)) {
    const file = dbRaw.slice("sqlite:".length).replace(/^\/\/(?!\/)/, "");
    if (file === "") return fail("INVALID_REQUEST", "DATABASE_URL=sqlite: needs a file path after it, like sqlite:./data/cardafin.sqlite", { variable: "DATABASE_URL" });
    database = { kind: "sqlite", file };
  } else {
    return fail("INVALID_REQUEST", "DATABASE_URL must be sqlite:<file> or postgres://…; leave it unset for a SQLite file under the data folder", { variable: "DATABASE_URL" });
  }
  if (database.kind === "sqlite" && database.file === ":memory:" && mainnet) {
    return fail("INVALID_REQUEST", "DATABASE_URL=sqlite::memory: forgets everything on restart: not on Mainnet", { variable: "DATABASE_URL" });
  }

  // The chain reader: a Blockfrost-style API.
  const projectId = clean(env, "BLOCKFROST_PROJECT_ID");
  if (projectId === PLACEHOLDER_PROJECT_ID) {
    return fail("INVALID_REQUEST", `BLOCKFROST_PROJECT_ID is still the placeholder "${PLACEHOLDER_PROJECT_ID}" from .env.example: paste a project id for ${network.value}, or leave it empty`, { variable: "BLOCKFROST_PROJECT_ID" });
  }
  const chainUrlRaw = clean(env, "BLOCKFROST_URL");
  const chainUrl = chainUrlRaw === "" ? undefined : httpUrl(chainUrlRaw);
  if (chainUrlRaw !== "" && !chainUrl) return fail("INVALID_REQUEST", "BLOCKFROST_URL must be an http(s) URL, like https://cardano-preprod.blockfrost.io/api/v0", { variable: "BLOCKFROST_URL" });
  // Blockfrost's own keys say which network they are for: catch the wrong one before the first request.
  const keyNetwork = /^(mainnet|preprod|preview)[A-Za-z0-9]{20,}$/.exec(projectId)?.[1];
  if (keyNetwork && keyNetwork !== network.value.toLowerCase()) {
    return fail("WRONG_NETWORK", `BLOCKFROST_PROJECT_ID is a ${keyNetwork} key, but CARDAFIN_NETWORK is ${network.value}`, { variable: "BLOCKFROST_PROJECT_ID" });
  }
  const rps = wholeNumber(env, "BLOCKFROST_RPS", DEFAULT_CHAIN_RPS, 1, 500);
  if (!rps.ok) return rps;

  // A private devnet standing in for the test network: named, so that it is never met by accident.
  let devnet: { magic: number } | undefined;
  if (clean(env, "CARDAFIN_DEVNET_MAGIC") !== "") {
    const magic = wholeNumber(env, "CARDAFIN_DEVNET_MAGIC", 0, 0, 4_294_967_295);
    if (!magic.ok) return magic;
    if (mainnet) return fail("INVALID_REQUEST", "CARDAFIN_DEVNET_MAGIC names a private devnet: never with CARDAFIN_NETWORK=Mainnet (use Preview or Preprod)", { variable: "CARDAFIN_DEVNET_MAGIC" });
    if (PUBLIC_NETWORK_MAGICS.includes(magic.value)) return fail("INVALID_REQUEST", `CARDAFIN_DEVNET_MAGIC=${magic.value} is a public network's magic, not a devnet's (Yaci DevKit's is 42)`, { variable: "CARDAFIN_DEVNET_MAGIC" });
    if (!chainUrl) return fail("INVALID_REQUEST", "CARDAFIN_DEVNET_MAGIC needs BLOCKFROST_URL: the devnet's own Blockfrost-style API (Yaci Store), like http://127.0.0.1:18080/api/v1", { variable: "BLOCKFROST_URL" });
    devnet = { magic: magic.value };
  }
  const chain: ChainReaderConfig | undefined =
    projectId !== "" || chainUrl
      ? { url: (chainUrl ? chainUrl.href : blockfrostUrl(network.value)).replace(/\/+$/, ""), projectId, requestsPerSecond: rps.value }
      : undefined;

  // Email.
  const smtpUrl = clean(env, "SMTP_URL");
  if (smtpUrl !== "" && !/^smtps?:\/\//.test(smtpUrl)) return fail("INVALID_REQUEST", "SMTP_URL must be an smtp:// or smtps:// URL", { variable: "SMTP_URL" });
  const mailFromRaw = clean(env, "MAIL_FROM");
  if (smtpUrl !== "" && mailFromRaw === "") return fail("INVALID_REQUEST", 'SMTP_URL is set, so MAIL_FROM is needed too: the address emails come from, like "cardafin <no-reply@cardafin.com>"', { variable: "MAIL_FROM" });
  if (mainnet && smtpUrl === "") return fail("INVALID_REQUEST", "Mainnet needs SMTP_URL and MAIL_FROM: sign-in codes must reach a real inbox, not the server console", { variable: "SMTP_URL" });
  // No SMTP: nothing can be sent. That is fine for trying things out, and only when asked for by name.
  const devMailRaw = clean(env, "CARDAFIN_DEV_MAIL").toLowerCase();
  if (devMailRaw !== "" && devMailRaw !== "inbox") return fail("INVALID_REQUEST", "CARDAFIN_DEV_MAIL must be inbox, or unset", { variable: "CARDAFIN_DEV_MAIL" });
  if (devMailRaw === "inbox" && mainnet) return fail("INVALID_REQUEST", "CARDAFIN_DEV_MAIL keeps emails, sign-in codes included, in a file instead of sending them: never on Mainnet", { variable: "CARDAFIN_DEV_MAIL" });
  if (devMailRaw === "inbox" && smtpUrl !== "") return fail("INVALID_REQUEST", "CARDAFIN_DEV_MAIL=inbox and SMTP_URL are both set: emails are either sent or kept, choose one", { variable: "CARDAFIN_DEV_MAIL" });
  if (smtpUrl === "" && devMailRaw !== "inbox") {
    return fail("INVALID_REQUEST", "no SMTP_URL: sign-in codes could not be sent. Set SMTP_URL and MAIL_FROM — or, to try things out on a test network, CARDAFIN_DEV_MAIL=inbox (emails are then kept in the data folder, not sent)", { variable: "SMTP_URL" });
  }

  // The key that seals what is stored and must be read back. Never in the database, never defaulted.
  const secretRaw = clean(env, "CARDAFIN_SECRET_KEY");
  if (secretRaw === "") {
    return fail("INVALID_REQUEST", "CARDAFIN_SECRET_KEY is needed: it seals the secrets kept in the database (callback signing secrets, the sign-in signing key, authenticator keys). Make one with: openssl rand -base64 32 — and keep it: without it those secrets cannot be read again", { variable: "CARDAFIN_SECRET_KEY" });
  }
  const secretCurrent = parseSecretKey(secretRaw, "CARDAFIN_SECRET_KEY");
  if (!secretCurrent.ok) return secretCurrent;
  const secretOld: SecretKey[] = [];
  const secretOldRaw = clean(env, "CARDAFIN_SECRET_KEYS_OLD").split(",").map((k) => k.trim()).filter((k) => k !== "");
  for (const raw of secretOldRaw) {
    const parsed = parseSecretKey(raw, "CARDAFIN_SECRET_KEYS_OLD");
    if (!parsed.ok) return parsed;
    const clash = [secretCurrent.value, ...secretOld].find((k) => k.id === parsed.value.id && !k.key.equals(parsed.value.key));
    if (clash) return fail("INVALID_REQUEST", `CARDAFIN_SECRET_KEYS_OLD has a key called "${parsed.value.id}", and so has another key: give each its own name ("name:<base64>")`, { variable: "CARDAFIN_SECRET_KEYS_OLD" });
    secretOld.push(parsed.value);
  }

  const devTools = flag(env, "CARDAFIN_DEV_TOOLS", false);
  if (!devTools.ok) return devTools;
  if (devTools.value && mainnet) return fail("INVALID_REQUEST", "CARDAFIN_DEV_TOOLS shows every sign-in code at /inbox: never on Mainnet", { variable: "CARDAFIN_DEV_TOOLS" });

  // Where this site is, and where its siblings are.
  const sites = parseSites(clean(env, "CARDAFIN_SITES"));
  if (!sites.ok) return sites;
  const publicRaw = clean(env, "CARDAFIN_PUBLIC_URL");
  const publicParsed = publicRaw === "" ? undefined : httpUrl(publicRaw);
  if (publicRaw !== "" && !publicParsed) return fail("INVALID_REQUEST", "CARDAFIN_PUBLIC_URL must be this site's own http(s) address, like https://preprod.cardafin.com", { variable: "CARDAFIN_PUBLIC_URL" });
  const publicUrl = publicParsed?.origin ?? sites.value.find((s) => s.name === network.value)?.url;
  // Where the money is real the server must know its own name: a wallet's sign-in signature is only
  // good for this site, and "this site" cannot be whatever a request's Host header claims.
  if (mainnet && (!publicUrl || !publicUrl.startsWith("https://"))) {
    return fail("INVALID_REQUEST", "Mainnet needs CARDAFIN_PUBLIC_URL: this site's own https address, like https://cardafin.com", { variable: "CARDAFIN_PUBLIC_URL" });
  }

  // Mainnet looks; it does not touch — unless told, in these exact words.
  const sendingRaw = clean(env, "CARDAFIN_MAINNET_SENDING");
  if (sendingRaw !== "" && sendingRaw !== MAINNET_CONFIRM_TOKEN) {
    return fail("MAINNET_NOT_CONFIRMED", `CARDAFIN_MAINNET_SENDING must be exactly ${MAINNET_CONFIRM_TOKEN}, or unset`, { variable: "CARDAFIN_MAINNET_SENDING" });
  }
  const sending = !mainnet || sendingRaw === MAINNET_CONFIRM_TOKEN;

  const cookieSecure = flag(env, "CARDAFIN_COOKIE_SECURE", true);
  if (!cookieSecure.ok) return cookieSecure;
  if (!cookieSecure.value && mainnet) return fail("INVALID_REQUEST", "CARDAFIN_COOKIE_SECURE=false sends session cookies over plain http: never on Mainnet", { variable: "CARDAFIN_COOKIE_SECURE" });

  const googleVars = { GOOGLE_CLIENT_ID: clean(env, "GOOGLE_CLIENT_ID"), GOOGLE_CLIENT_SECRET: clean(env, "GOOGLE_CLIENT_SECRET"), GOOGLE_REDIRECT_URL: clean(env, "GOOGLE_REDIRECT_URL") };
  const googleMissing = Object.entries(googleVars).filter(([, v]) => v === "").map(([k]) => k);
  if (googleMissing.length > 0 && googleMissing.length < 3) {
    return fail("INVALID_REQUEST", `Google sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URL together; missing ${googleMissing.join(", ")}`, { variables: googleMissing });
  }
  if (googleMissing.length === 0) {
    const redirect = httpUrl(googleVars.GOOGLE_REDIRECT_URL);
    const local = redirect?.hostname === "localhost" || redirect?.hostname === "127.0.0.1";
    if (!redirect || !(redirect.protocol === "https:" || local) || redirect.pathname !== "/v1/sessions/google/callback") {
      return fail("INVALID_REQUEST", "GOOGLE_REDIRECT_URL must be https://<your host>/v1/sessions/google/callback (http only for localhost)", { variable: "GOOGLE_REDIRECT_URL" });
    }
  }

  const watcherOn = flag(env, "CARDAFIN_WATCHER", true);
  if (!watcherOn.ok) return watcherOn;
  const interval = wholeNumber(env, "CARDAFIN_WATCH_INTERVAL_SECONDS", DEFAULT_WATCH_INTERVAL_SECONDS, 1, 3600);
  if (!interval.ok) return interval;
  const idle = wholeNumber(env, "CARDAFIN_WATCH_IDLE_SECONDS", Math.max(DEFAULT_WATCH_IDLE_SECONDS, interval.value), interval.value, 86_400);
  if (!idle.ok) return idle;
  const confirmations = wholeNumber(env, "CARDAFIN_CONFIRMATIONS", DEFAULT_CONFIRMATIONS, 0, 2160);
  if (!confirmations.ok) return confirmations;

  const levelRaw = clean(env, "CARDAFIN_LOG_LEVEL").toLowerCase();
  if (levelRaw !== "" && !["debug", "info", "warn", "error"].includes(levelRaw)) {
    return fail("INVALID_REQUEST", "CARDAFIN_LOG_LEVEL must be debug, info, warn or error", { variable: "CARDAFIN_LOG_LEVEL" });
  }

  return ok({
    network: network.value,
    ...(devnet ? { devnet } : {}),
    httpPort: port.value,
    host: host === "" ? undefined : host,
    trustProxy: trustProxy.value,
    database,
    dataDir,
    chain,
    smtp: smtpUrl === "" ? undefined : { url: smtpUrl },
    devMail: devMailRaw === "inbox" ? "inbox" : undefined,
    secretKey: { current: secretCurrent.value, old: secretOld, raw: [secretRaw, ...secretOldRaw] },
    mailFrom: mailFromRaw === "" ? DEFAULT_MAIL_FROM : mailFromRaw,
    devTools: devTools.value,
    publicUrl,
    // The wallet's listing in each browser store, for the "Get the wallet" button. Optional; a link that is not
    // https on that store's own host is left out and named in `ignored` (http/wallet-stores.ts).
    walletStores: walletStoresFrom({
      CARDAFIN_WALLET_STORE_CHROME: env["CARDAFIN_WALLET_STORE_CHROME"],
      CARDAFIN_WALLET_STORE_EDGE: env["CARDAFIN_WALLET_STORE_EDGE"],
      CARDAFIN_WALLET_STORE_FIREFOX: env["CARDAFIN_WALLET_STORE_FIREFOX"],
      CARDAFIN_WALLET_STORE_SAFARI: env["CARDAFIN_WALLET_STORE_SAFARI"],
    }),
    sites: sites.value,
    sending,
    secureCookies: cookieSecure.value,
    apiKeys: clean(env, "CARDAFIN_API_KEYS").split(",").map((k) => k.trim()).filter((k) => k !== ""),
    google: googleMissing.length === 0 ? { clientId: googleVars.GOOGLE_CLIENT_ID, clientSecret: googleVars.GOOGLE_CLIENT_SECRET, redirectUrl: googleVars.GOOGLE_REDIRECT_URL } : undefined,
    watcher: { enabled: watcherOn.value, intervalMs: interval.value * 1000, maxIdleMs: idle.value * 1000, confirmations: confirmations.value },
    logLevel: (levelRaw === "" ? "info" : levelRaw) as ServerConfig["logLevel"],
  });
}

/** The password inside a URL (postgres://user:PASSWORD@host, smtp://user:PASSWORD@host), if it has one. */
function passwordIn(url: string): string {
  try {
    return decodeURIComponent(new URL(url).password);
  } catch {
    return "";
  }
}

/**
 * Everything of the hosted server's that the logger must scrub: the chain
 * reader's key, the database and SMTP URLs whole and their passwords on
 * their own (a driver's error message quotes them separately), the Google
 * secret and the API keys.
 */
export function serverSecretsOf(config: ServerConfig): string[] {
  const dbUrl = config.database.kind === "postgres" ? config.database.url : "";
  const smtpUrl = config.smtp?.url ?? "";
  // The sealing keys, as typed and as bare base64 (a name in front is not the secret part).
  const sealing = config.secretKey ? [...config.secretKey.raw, ...config.secretKey.raw.map((raw) => raw.slice(raw.indexOf(":") + 1))] : [];
  const all = [config.chain?.projectId ?? "", dbUrl, passwordIn(dbUrl), smtpUrl, passwordIn(smtpUrl), config.google?.clientSecret ?? "", ...config.apiKeys, ...sealing];
  return [...new Set(all.filter((s) => typeof s === "string" && s !== ""))];
}
