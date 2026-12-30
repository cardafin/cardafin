#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// A private Cardano network on this machine, with a real node: Yaci DevKit
// (bloxbean). One cardano-node making a block a second, a faucet, and Yaci
// Store's Blockfrost-style API, which is what cardafin's chain adapter reads.
// How to use it: docs/DEVNET.md.
//
//   npm run devnet -- up                    start it (or leave it running) and wait until it answers
//   npm run devnet -- status                what is running, the newest block, the network's rules, memory
//   npm run devnet -- fund <address> <ada>  give an address test ada from the faucet
//   npm run devnet -- env                   the settings that start cardafin against it
//   npm run devnet -- down                  stop it and throw the chain away
//   npm run devnet -- reset                 down, then up: a new chain from its genesis
//
// Two ways to run the same DevKit, on the same ports:
//
//   native (the default)   Yaci DevKit's own programs as ordinary processes of this machine, no
//                          Docker: yaci-cli, cardano-node, cardano-submit-api, Ogmios, Yaci Store.
//                          Everything is under .tools/devnet-native/ (the downloads, pinned by
//                          sha256 below; the chain; the logs; the pid file). `down` stops exactly
//                          the processes `up` started (their process group), nothing else.
//   --docker               (or CARDAFIN_DEVNET=docker) the same DevKit as one container. Its files
//                          are under .tools/devnet/, its chain in a Docker volume.
//
// A devnet is disposable: Yaci DevKit makes a new chain from genesis at every
// start, so a chain does not outlive `down`, which removes it and says so.
// Wallets must be funded again after a reset.

import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, ".tools", "devnet");
/** The native devnet: programs, chain, logs and pid file. Nothing of it is anywhere else on the machine. */
export const NATIVE_DIR = path.join(ROOT, ".tools", "devnet-native");

/** Yaci DevKit's own image; the version is pinned so that a devnet is the same on every machine. */
export const IMAGE = "bloxbean/yaci-cli:0.12.0";
export const PROJECT = "cardafin-devnet";
export const CONTAINER = "cardafin-devnet";
export const VOLUME = "cardafin-devnet-chain";
/** Yaci DevKit's own default. */
export const NETWORK_MAGIC = 42;

/** On this machine only (127.0.0.1), and clear of cardafin's own 8787–8831. */
export const PORTS = {
  /** Yaci Store: the Blockfrost-style API, under /api/v1. */
  store: 18080,
  /** Yaci's admin API: the faucet. Swagger at /swagger-ui.html. */
  admin: 18000,
  /** Ogmios (WebSocket): evaluating scripts. */
  ogmios: 18337,
  /** cardano-submit-api. */
  submit: 18090,
  /** The node, node-to-node. */
  node: 18301,
  /** The node's socket over TCP (socat), for a cardano-cli outside the container. Docker only. */
  socket: 18333,
  /** Native only, and only on 127.0.0.1: the node's Prometheus numbers. */
  prometheus: 18798,
  /** Native only, for the first seconds of a start: Yano, which makes the chain's first blocks and then stops. */
  yano: 18447,
  yanoHttp: 18060,
};

export const STORE_URL = `http://127.0.0.1:${PORTS.store}/api/v1`;
export const ADMIN_URL = `http://127.0.0.1:${PORTS.admin}`;

/**
 * The genesis, said out loud although every value is Yaci's default: these
 * are the numbers cardafin's transaction builder works from
 * (src/core/fees.ts), and the server refuses a devnet where they differ. A
 * slot is one second because cardafin counts one slot a second.
 */
export const NODE_PROPERTIES = `# Written by scripts/devnet.mjs. Change it there, then: npm run devnet -- reset
nodeMode=companion
minFeeA=44
minFeeB=155381
maxTxSize=16384
maxValueSize=5000
keyDeposit=2000000
poolDeposit=500000000
`;

/** What cardafin is started with to use this devnet (docs/DEVNET.md). */
export function devnetEnv() {
  return {
    CARDAFIN_NETWORK: "Preview",
    CARDAFIN_DEVNET_MAGIC: String(NETWORK_MAGIC),
    BLOCKFROST_URL: STORE_URL,
    BLOCKFROST_PROJECT_ID: "",
    BLOCKFROST_RPS: "50",
    CARDAFIN_CONFIRMATIONS: "2",
    CARDAFIN_COOKIE_SECURE: "false",
    CARDAFIN_DEV_TOOLS: "1",
    // No SMTP on a devnet: emails are kept for /dev/inbox, by name (the server refuses to guess).
    CARDAFIN_DEV_MAIL: "inbox",
    // The key that seals stored secrets. A throwaway one a run, unless the caller has its own: the database is thrown away with it.
    CARDAFIN_SECRET_KEY: process.env.CARDAFIN_SECRET_KEY || randomBytes(32).toString("base64"),
  };
}

/**
 * A cardafin server (`npm run serve`) of its own against this devnet, for a proof or a journey: a
 * child process on a free port, over an in-memory database, with the test inbox on (/dev/inbox),
 * stopped by `stop()`. Given a server that is already running, it uses that one and starts nothing.
 *
 * @param {string | undefined | null} given
 * @param {Record<string, string>} [env] settings on top of `devnetEnv()`
 * @returns {Promise<{ base: string, stop: () => Promise<void>, log: () => string }>}
 */
export async function startCardafin(given, env = {}) {
  if (given) return { base: String(given).replace(/\/$/, ""), stop: async () => {}, log: () => "" };
  const port = await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port: p } = probe.address();
      probe.close(() => resolve(p));
    });
  });
  const dataDir = mkdtempSync(path.join(tmpdir(), "cardafin-devnet-"));
  const base = `http://localhost:${port}`;
  const child = spawn(process.execPath, ["--experimental-strip-types", "--disable-warning=ExperimentalWarning", "src/http/server.ts"], {
    cwd: ROOT,
    env: { ...process.env, ...devnetEnv(), CARDAFIN_HTTP_PORT: String(port), CARDAFIN_HOST: "127.0.0.1", DATABASE_URL: "sqlite::memory:", CARDAFIN_DATA_DIR: dataDir, CARDAFIN_PUBLIC_URL: base, CARDAFIN_WATCH_INTERVAL_SECONDS: "5", ...env },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-200_000);
  });
  const stop = () =>
    new Promise((resolve) => {
      rmSync(dataDir, { recursive: true, force: true });
      if (child.exitCode !== null) return resolve();
      child.once("exit", () => resolve());
      child.kill();
    });
  // If the caller dies, the server must not outlive it.
  process.once("exit", () => child.kill());
  for (let i = 0; i < 120; i++) {
    if (child.exitCode !== null) throw new Error(`the server stopped as it started:\n${stderr.slice(-4000)}`);
    const res = await fetch(`${base}/v1/health`).catch(() => undefined);
    if (res?.ok) return { base, stop, log: () => stderr };
    await sleep(250);
  }
  await stop();
  throw new Error(`the server did not answer on ${base}:\n${stderr.slice(-4000)}`);
}

export function composeFile() {
  const p = (host, inside) => `      - "127.0.0.1:${host}:${inside}"`;
  return `# Written by scripts/devnet.mjs: do not edit; change the script.
name: ${PROJECT}
services:
  yaci:
    image: ${IMAGE}
    container_name: ${CONTAINER}
    # An init process: the node, the submit API, Ogmios and Yaci Store are children that must be reaped.
    init: true
    # The image's own entrypoint is an interactive shell; "up" is its one-shot form.
    entrypoint: ["/app/yaci-cli"]
    command: ["up", "--enable-yaci-store"]
    environment:
      yaci_store_enabled: "true"
      ogmios_enabled: "true"
      kupo_enabled: "false"
      yaci_cli_mode: native
      yaci_store_mode: native
      # Asks Yaci Store to keep each transaction's own bytes (cardafin's explorer would read sizes from them).
      # DevKit 0.12.0's Store is a native image and does not take the setting: there the explorer works
      # from Yaci's lists instead and shows no size. Left in for a version that does.
      STORE_TRANSACTION_SAVECBOR: "true"
      STORE_TRANSACTION_SAVE_CBOR: "true"
      SPRING_APPLICATION_JSON: '{"store.transaction.save-cbor":true,"store.blocks.save-cbor":true}'
    ports:
${[p(PORTS.store, 8080), p(PORTS.admin, 10000), p(PORTS.ogmios, 1337), p(PORTS.submit, 8090), p(PORTS.node, 3001), p(PORTS.socket, 3333)].join("\n")}
    volumes:
      - chain:/clusters
      - ./node.properties:/app/config/node.properties:ro
    stop_grace_period: 20s
volumes:
  chain:
    name: ${VOLUME}
`;
}

// --- docker ------------------------------------------------------------------------------------

function docker(args, { quiet = false } = {}) {
  const r = spawnSync("docker", args, { cwd: DIR, encoding: "utf8", stdio: quiet ? ["ignore", "pipe", "pipe"] : ["ignore", "inherit", "inherit"] });
  if (r.error) throw new Error(`docker could not be run: ${r.error.message}. Is Docker Desktop running?`);
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function writeFiles() {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(path.join(DIR, "docker-compose.yml"), composeFile());
  writeFileSync(path.join(DIR, "node.properties"), NODE_PROPERTIES);
}

const compose = (args, opts) => docker(["compose", "-f", path.join(DIR, "docker-compose.yml"), ...args], opts);

function containerState() {
  const r = docker(["inspect", "-f", "{{.State.Status}}", CONTAINER], { quiet: true });
  return r.status === 0 ? r.stdout.trim() : "absent";
}

// --- native: the same DevKit as processes of this machine ---------------------------------------

/**
 * What the native devnet is made of. Each archive comes from its project's own GitHub release page
 * over https and is checked against the sha256 here before it is unpacked (the hashes are also what
 * GitHub's release API reports for the files; cardano-node's is in IntersectMBO's own
 * cardano-node-11.0.1-sha256sums.txt). The versions are the ones Yaci DevKit 0.12.0 names in its
 * download.properties, which is what its Docker image carries too.
 */
export const NATIVE_COMPONENTS = [
  { name: "yaci-cli", version: "0.12.0", url: "https://github.com/bloxbean/yaci-devkit/releases/download/v0.12.0/yaci-cli-0.12.0-macos-ARM64.zip", sha256: "2b26260c01d4744802e7d4bb29ec9eaf344cd1342344412cd47e74c1139a350b" },
  { name: "cardano-node", version: "11.0.1", url: "https://github.com/IntersectMBO/cardano-node/releases/download/11.0.1/cardano-node-11.0.1-macos-arm64.tar.gz", sha256: "dc7d0a6366181561fd1f5c50ed9c20e3959254e6e767cd9ed3556a3013317071" },
  { name: "ogmios", version: "7.0.0", url: "https://github.com/CardanoSolutions/ogmios/releases/download/v7.0.0/ogmios-v7.0.0-aarch64-macos.zip", sha256: "b3e5bfc1bd04d923a91f05371378ce98c918ee6c3b0f0e74bdbcf81f8be2f510" },
  { name: "yaci-store", version: "2.0.7 (n2c)", url: "https://github.com/bloxbean/yaci-store/releases/download/rel-native-2.0.7/yaci-store-2.0.7-macos-arm64-n2c.zip", sha256: "1f77cfc2e493de4bbd0ab1ec541c150f3d4e2a9db280e524e76265487d7402f4" },
  { name: "yano", version: "0.1.0-pre17", url: "https://github.com/bloxbean/yano/releases/download/v0.1.0-pre17/yano-native-0.1.0-pre17-macos-arm64.zip", sha256: "2b8297d39cf56354a010ee34169621a97e0714450d7ee78c249d5db194740f03" },
];

const N = {
  downloads: path.join(NATIVE_DIR, "downloads"),
  /** yaci-cli's "home": where it looks for the programs it starts. */
  home: path.join(NATIVE_DIR, "home"),
  yaciCli: path.join(NATIVE_DIR, "yaci-cli", "yaci-cli-0.12.0", "yaci-cli"),
  yaciConfig: path.join(NATIVE_DIR, "yaci-cli", "yaci-cli-0.12.0", "config"),
  nodeBin: path.join(NATIVE_DIR, "home", "cardano-node", "bin"),
  ogmios: path.join(NATIVE_DIR, "home", "components", "ogmios", "bin", "ogmios"),
  store: path.join(NATIVE_DIR, "home", "components", "store", "yaci-store-n2c"),
  yano: path.join(NATIVE_DIR, "home", "components", "yano", "yano"),
  /** Small scripts in front of the node's programs and Ogmios that make them listen on 127.0.0.1 only. */
  wrapBin: path.join(NATIVE_DIR, "bin"),
  wrapOgmios: path.join(NATIVE_DIR, "ogmios"),
  /** The chain. A short name: a unix socket's path may be 103 characters at most on macOS. */
  chain: path.join(NATIVE_DIR, "c"),
  run: path.join(NATIVE_DIR, "run"),
  pidFile: path.join(NATIVE_DIR, "run", "devnet.pid"),
  log: path.join(NATIVE_DIR, "run", "yaci-cli.log"),
};
/** The node's socket, for cardano-cli. */
export const NATIVE_SOCKET = path.join(N.chain, "default", "node", "node.sock");
export const NATIVE_CARDANO_CLI = path.join(N.nodeBin, "cardano-cli");

function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", ...options });
  if (r.error || r.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${r.error?.message ?? r.stderr?.slice(-600) ?? `exit ${r.status}`}`);
  return r.stdout ?? "";
}

async function sha256Of(file) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

/** The archive, downloaded if it is not there yet, and in any case the bytes the hash above names. */
async function fetched(component) {
  if (!component.url.startsWith("https://github.com/")) throw new Error(`${component.name}: not a GitHub release address`);
  mkdirSync(N.downloads, { recursive: true });
  const file = path.join(N.downloads, path.basename(component.url));
  if (!existsSync(file)) {
    process.stderr.write(`downloading ${component.name} ${component.version}: ${component.url}\n`);
    const res = await fetch(component.url, { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`${component.name}: the download answered ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), createWriteStream(`${file}.part`));
    renameSync(`${file}.part`, file);
  }
  const hash = await sha256Of(file);
  if (hash !== component.sha256) throw new Error(`${component.name}: ${file} has sha256 ${hash}, not the ${component.sha256} this script expects. It was not unpacked; look at it, then delete it by hand.`);
  return file;
}

/** A fresh, empty folder to unpack an archive into. */
function emptyFolder(name) {
  const dir = path.join(NATIVE_DIR, "unpack", name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Downloads and unpacks whatever is missing. Does nothing, and reads nothing from the network, when it is all there. */
async function installNative() {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error(`the native devnet is set up for macOS on Apple Silicon only (this is ${process.platform} ${process.arch}). Use Docker: npm run devnet -- up --docker`);
  }
  if (Buffer.byteLength(NATIVE_SOCKET) > 103) {
    throw new Error(`the node's socket would be at ${NATIVE_SOCKET}: ${Buffer.byteLength(NATIVE_SOCKET)} characters, and macOS takes 103. Keep the project in a folder with a shorter path, or use Docker: npm run devnet -- up --docker`);
  }
  const [yaciCli, node, ogmios, store, yano] = NATIVE_COMPONENTS;
  if (!existsSync(N.yaciCli)) {
    const dir = emptyFolder("yaci-cli");
    run("unzip", ["-q", await fetched(yaciCli), "-d", dir]);
    rmSync(path.join(NATIVE_DIR, "yaci-cli"), { recursive: true, force: true });
    renameSync(dir, path.join(NATIVE_DIR, "yaci-cli"));
  }
  if (!existsSync(path.join(N.nodeBin, "cardano-node"))) {
    const dir = emptyFolder("cardano-node");
    run("tar", ["-xzf", await fetched(node), "-C", dir]);
    // IntersectMBO's macOS arm64 programs carry a signature that macOS finds broken, and it kills them as
    // they start (exit 137). Signing them again here, with no identity ("ad hoc"), is what lets them run;
    // it changes the signature, not the program.
    for (const name of ["cardano-node", "cardano-cli", "cardano-submit-api"]) run("codesign", ["--force", "--sign", "-", path.join(dir, "bin", name)]);
    // A devnet never needs mainnet's settings; they are not kept.
    rmSync(path.join(dir, "share", "mainnet"), { recursive: true, force: true });
    mkdirSync(N.home, { recursive: true });
    renameSync(dir, path.join(N.home, "cardano-node"));
  }
  if (!existsSync(N.ogmios)) {
    const dir = emptyFolder("ogmios");
    run("unzip", ["-q", await fetched(ogmios), "-d", dir]);
    mkdirSync(path.dirname(N.ogmios), { recursive: true });
    renameSync(path.join(dir, "v7.0.0", "bin", "ogmios"), N.ogmios);
    chmodSync(N.ogmios, 0o755);
  }
  if (!existsSync(N.store)) {
    const dir = emptyFolder("yaci-store");
    run("unzip", ["-q", await fetched(store), "-d", dir]);
    mkdirSync(path.dirname(N.store), { recursive: true });
    renameSync(path.join(dir, "yaci-store-2.0.7-n2c", "yaci-store"), N.store);
    chmodSync(N.store, 0o755);
  }
  if (!existsSync(N.yano)) {
    const dir = emptyFolder("yano");
    run("unzip", ["-q", await fetched(yano), "-d", dir]);
    rmSync(path.dirname(N.yano), { recursive: true, force: true });
    mkdirSync(path.dirname(path.dirname(N.yano)), { recursive: true });
    renameSync(path.join(dir, "yano-native-0.1.0-pre17-macos-arm64"), path.dirname(N.yano));
    chmodSync(N.yano, 0o755);
  }
  rmSync(path.join(NATIVE_DIR, "unpack"), { recursive: true, force: true });
}

/** yaci-cli's settings: every port ours, every path under .tools/devnet-native, nothing read from the home folder. */
export function nativeApplicationProperties() {
  return `# Written by scripts/devnet.mjs: do not edit; change the script.
spring.config.import=optional:file:./config/node.properties,optional:file:./config/download.properties
server.port=${PORTS.admin}
server.address=127.0.0.1
yaci.cli.home=${N.home}
local.cluster.home=${N.chain}
cardano.cli.path=${N.wrapBin}
ogmios.folder=${N.wrapOgmios}
yaci.cli.plutus-costmodels-path=${N.yaciConfig}
yaci.store.enabled=true
yaci.store.mode=native
yaci.store.port=${PORTS.store}
ogmios.enabled=true
ogmios.port=${PORTS.ogmios}
kupo.enabled=false
socat.enabled=false
bp.create.enabled=true
prometheus.port=${PORTS.prometheus}
yano.server.port=${PORTS.yano}
yano.http.port=${PORTS.yanoHttp}
`;
}

function writeNativeFiles() {
  const config = path.join(N.run, "config");
  mkdirSync(config, { recursive: true });
  writeFileSync(path.join(config, "application.properties"), nativeApplicationProperties());
  writeFileSync(path.join(config, "node.properties"), NODE_PROPERTIES);
  // What yaci-cli would download if asked to; it is not asked (`create-node`, not `up`), and finds everything in place.
  writeFileSync(path.join(config, "download.properties"), readFileSync(path.join(N.yaciConfig, "download.properties")));
  // yaci-cli starts the node, the submit API and Ogmios listening on every network interface of the
  // machine. These stand in front of them and make it 127.0.0.1.
  const loopback = `for a in "$@"; do shift; [ "$a" = "0.0.0.0" ] && a=127.0.0.1; set -- "$@" "$a"; done\n`;
  const wrapper = (file, target, body) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\n# Written by scripts/devnet.mjs.\n${body.replaceAll("TARGET", `"${target}"`)}`);
    chmodSync(file, 0o755);
  };
  wrapper(path.join(N.wrapBin, "cardano-node"), path.join(N.nodeBin, "cardano-node"), `if [ "$1" = "run" ]; then exec TARGET "$@" --host-addr 127.0.0.1; fi\nexec TARGET "$@"\n`);
  wrapper(path.join(N.wrapBin, "cardano-cli"), NATIVE_CARDANO_CLI, `exec TARGET "$@"\n`);
  wrapper(path.join(N.wrapBin, "cardano-submit-api"), path.join(N.nodeBin, "cardano-submit-api"), `${loopback}exec TARGET "$@"\n`);
  wrapper(path.join(N.wrapOgmios, "bin", "ogmios"), N.ogmios, `${loopback}exec TARGET "$@"\n`);
}

/** Every process on the machine: pid, parent, group, memory in MB, CPU %, and its command line. */
function processes() {
  const out = spawnSync("ps", ["-axo", "pid=,ppid=,pgid=,rss=,%cpu=,command="], { encoding: "utf8" }).stdout ?? "";
  return out
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/.exec(line))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), rssMb: Math.round(Number(m[4]) / 1024), cpu: Number(m[5]), command: m[6] }));
}

/** The pid `up` wrote down: yaci-cli's, which is also the id of the process group it and its children are in. */
function nativePid() {
  try {
    const pid = Number(JSON.parse(readFileSync(N.pidFile, "utf8")).pid);
    return Number.isInteger(pid) && pid > 1 ? pid : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The devnet's own processes, and no others: the members of the process group `up` started, and
 * whatever else runs a program out of .tools/devnet-native (a child that outlived a yaci-cli that
 * was killed). A process is told by where its program is, never by its name alone.
 */
function nativeProcesses() {
  const group = nativePid();
  const ours = (p) => (group !== undefined && p.pgid === group && (p.command.includes(NATIVE_DIR) || /^sh (node|node-relay|node-bp|submit-api|ogmios)\.sh$/.test(p.command))) || p.command.startsWith(`${NATIVE_DIR}/`);
  return processes()
    .filter(ours)
    .map((p) => ({ ...p, name: /^sh /.test(p.command) ? p.command : path.basename(p.command.split(" ")[0]) }));
}

const nativeRunning = () => nativeProcesses().some((p) => p.name === "yaci-cli");

async function portTaken(port) {
  const { connect } = await import("node:net");
  return new Promise((resolve) => {
    const socket = connect({ host: "127.0.0.1", port });
    socket.once("connect", () => (socket.destroy(), resolve(true)));
    socket.once("error", () => resolve(false));
    socket.setTimeout(1000, () => (socket.destroy(), resolve(false)));
  });
}

async function nativeUp() {
  if (nativeRunning() && (await ready())) {
    process.stderr.write("the devnet is already running\n\n");
    return printEnv();
  }
  if (nativeProcesses().length > 0) throw new Error("a devnet of this project is half running: npm run devnet -- down, then up");
  await installNative();
  for (const [name, port] of Object.entries(PORTS)) {
    if (name !== "socket" && (await portTaken(port))) throw new Error(`port ${port} (${name}) is in use by another program on this machine; the devnet was not started`);
  }
  writeNativeFiles();
  // In a process group of its own: `down` stops that group, and so exactly what was started here.
  const log = openSync(N.log, "w");
  const child = spawn(N.yaciCli, ["create-node", "-o", "--start", "--port", String(PORTS.node), "--submit-api-port", String(PORTS.submit)], {
    cwd: N.run,
    detached: true,
    stdio: ["ignore", log, log],
    // SERVER_ADDRESS: Yaci Store (a Spring program yaci-cli starts) listens on 127.0.0.1 only.
    env: { ...process.env, SERVER_ADDRESS: "127.0.0.1" },
  });
  closeSync(log);
  if (child.pid === undefined) throw new Error("yaci-cli could not be started");
  writeFileSync(N.pidFile, `${JSON.stringify({ pid: child.pid, started: new Date().toISOString() })}\n`);
  child.unref();
  process.stderr.write(`waiting for the node and the indexer (about half a minute); the log is ${path.relative(ROOT, N.log)}\n`);
  const { tip } = await waitUntilReady(600, () => {
    if (!nativeRunning()) throw new Error(`the devnet stopped as it started; see ${N.log}`);
  });
  // The indexer answers while it is still reading the chain's first, back-dated blocks: wait for one made now.
  for (let i = 0; i < 120; i++) {
    const now = await quietly(`${STORE_URL}/blocks/latest`);
    if (now && Date.now() / 1000 - now.time < 15) break;
    await sleep(1000);
  }
  process.stderr.write(`the devnet is up: block ${tip.height}, slot ${tip.slot}\n\nStart cardafin against it with:\n\n`);
  printEnv();
}

async function nativeDown() {
  const group = nativePid();
  const alive = () => nativeProcesses();
  const signal = (name) => {
    for (const p of alive()) {
      try {
        process.kill(p.pid, name);
      } catch {
        // gone meanwhile
      }
    }
  };
  if (alive().length === 0) {
    process.stderr.write(group === undefined ? "no native devnet was started from here\n" : "the devnet's processes are gone already\n");
  } else {
    signal("SIGTERM");
    for (let i = 0; i < 40 && alive().length > 0; i++) await sleep(250);
    if (alive().length > 0) signal("SIGKILL");
    for (let i = 0; i < 20 && alive().length > 0; i++) await sleep(250);
    const left = alive();
    if (left.length > 0) throw new Error(`could not stop: ${left.map((p) => `${p.pid} ${p.name}`).join(", ")}`);
  }
  rmSync(N.pidFile, { force: true });
  // The next start makes a new chain whatever is left behind.
  rmSync(N.chain, { recursive: true, force: true });
  process.stderr.write("the devnet is stopped and its chain is gone; `up` starts a new one from genesis\n");
}

/**
 * cardano-cli against the devnet's node, answered as JSON: `nodeQuery(["query", "utxo", "--address", a])`.
 * The native devnet's own cardano-cli when that devnet is the one running, the container's otherwise.
 */
export function nodeQuery(args) {
  const magic = ["--testnet-magic", String(NETWORK_MAGIC)];
  if (currentMode() === "native") {
    return JSON.parse(execFileSync(NATIVE_CARDANO_CLI, [...args, ...magic, "--socket-path", NATIVE_SOCKET, "--output-json"], { encoding: "utf8" }));
  }
  const docker = process.env.DOCKER ?? "docker";
  return JSON.parse(
    execFileSync(docker, ["exec", CONTAINER, "/app/cardano-bin/cardano-cli", ...args, ...magic, "--socket-path", "/clusters/nodes/default/node/node.sock", "--output-json"], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${process.env.PATH}:/Applications/Docker.app/Contents/Resources/bin` },
    }),
  );
}

/** "native" unless Docker was asked for: `--docker` on the command line, or CARDAFIN_DEVNET=docker. */
let chosenMode = process.env.CARDAFIN_DEVNET === "docker" ? "docker" : "native";
export const currentMode = () => chosenMode;

// --- the devnet's APIs ---------------------------------------------------------------------------

async function getJson(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  let body;
  try {
    body = text === "" ? null : JSON.parse(text);
  } catch {
    body = text;
  }
  return { status: res.status, ok: res.ok, body };
}

async function quietly(url) {
  try {
    const r = await getJson(url);
    return r.ok ? r.body : undefined;
  } catch {
    return undefined;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Ready: the indexer has a block of the node's, and knows the protocol parameters. */
async function ready() {
  const tip = await quietly(`${STORE_URL}/blocks/latest`);
  if (!tip || !(tip.height > 0)) return undefined;
  const params = await quietly(`${STORE_URL}/epochs/latest/parameters`);
  if (!params || params.min_fee_a === undefined) return undefined;
  return { tip, params };
}

function containerAlive() {
  const state = containerState();
  if (state !== "running" && state !== "created" && state !== "restarting") throw new Error(`the devnet's container is ${state}: docker logs ${CONTAINER}`);
}

async function waitUntilReady(seconds, alive = containerAlive) {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    alive();
    const r = await ready();
    if (r) return r;
    await sleep(2000);
  }
  throw new Error(`the devnet did not answer within ${seconds} s${alive === containerAlive ? `: docker logs ${CONTAINER}` : `; see ${N.log}`}`);
}

// --- commands ----------------------------------------------------------------------------------

function printEnv() {
  for (const [name, value] of Object.entries(devnetEnv())) process.stdout.write(`${name}=${value}\n`);
}

const up = () => (currentMode() === "native" ? nativeUp() : dockerUp());
const down = () => (currentMode() === "native" ? nativeDown() : dockerDown());

async function dockerUp() {
  if (containerState() === "running" && (await ready())) {
    process.stderr.write("the devnet is already running\n\n");
    return printEnv();
  }
  writeFiles();
  const r = compose(["up", "-d"]);
  if (r.status !== 0) throw new Error("docker compose could not start the devnet");
  process.stderr.write("waiting for the node and the indexer (a minute or two; up to ten on a busy machine)…\n");
  const { tip } = await waitUntilReady(900);
  process.stderr.write(`the devnet is up: block ${tip.height}, slot ${tip.slot}\n\nStart cardafin against it with:\n\n`);
  printEnv();
}

function dockerDown() {
  writeFiles();
  // With its volume: the next start makes a new chain whatever is left behind.
  const r = compose(["down", "-v"]);
  if (r.status !== 0) throw new Error("docker compose could not stop the devnet");
  process.stderr.write("the devnet is stopped and its chain is gone; `up` starts a new one from genesis\n");
}

async function status() {
  const native = currentMode() === "native";
  const mine = native ? nativeProcesses() : [];
  const state = native ? (mine.some((p) => p.name === "yaci-cli") ? "running" : mine.length > 0 ? "half running" : "absent") : containerState();
  const out = native
    ? {
        mode: "native",
        state,
        versions: Object.fromEntries(NATIVE_COMPONENTS.map((c) => [c.name, c.version])),
        ports: PORTS,
        api: STORE_URL,
        // Memory is what each process holds now (resident), CPU its share of one core as `ps` averages it.
        processes: mine.filter((p) => !/^sh /.test(p.name)).map((p) => ({ pid: p.pid, name: p.name, memoryMb: p.rssMb, cpuPercent: p.cpu })),
        memoryMb: mine.reduce((sum, p) => sum + p.rssMb, 0),
        cpuPercent: Math.round(mine.reduce((sum, p) => sum + p.cpu, 0) * 10) / 10,
      }
    : { mode: "docker", container: state, image: IMAGE, ports: PORTS, api: STORE_URL };
  if (state === "running") {
    const [tip, genesis, params] = await Promise.all([quietly(`${STORE_URL}/blocks/latest`), quietly(`${STORE_URL}/genesis`), quietly(`${STORE_URL}/epochs/latest/parameters`)]);
    out.tip = tip ? { block: tip.height, slot: tip.slot, epoch: tip.epoch, time: new Date(tip.time * 1000).toISOString() } : null;
    out.genesis = genesis ? { networkMagic: genesis.network_magic, systemStart: new Date(genesis.system_start * 1000).toISOString(), slotLength: genesis.slot_length, epochLength: genesis.epoch_length } : null;
    out.parameters = params
      ? { protocolVersion: `${params.protocol_major_ver}.${params.protocol_minor_ver}`, minFeeA: params.min_fee_a, minFeeB: params.min_fee_b, coinsPerUtxoByte: Number(params.coins_per_utxo_size), maxTxSize: params.max_tx_size, keyDeposit: Number(params.key_deposit) }
      : null;
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);
  if (state !== "running") process.exitCode = 1;
}

async function fund(address, ada, { quiet = false } = {}) {
  const amount = Number(ada);
  if (typeof address !== "string" || !/^addr_test1[0-9a-z]{50,}$/.test(address)) throw new Error("fund <address> <ada>: the address must be a test address (addr_test1…)");
  if (!Number.isFinite(amount) || amount <= 0 || amount > 1_000_000) throw new Error("fund <address> <ada>: the amount is ada, between 0 and 1,000,000");
  const before = (await quietly(`${STORE_URL}/addresses/${address}/utxos`)) ?? [];
  const r = await getJson(`${ADMIN_URL}/local-cluster/api/addresses/topup`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ address, adaAmount: amount }) });
  if (!r.ok) throw new Error(`the faucet refused (${r.status}): ${typeof r.body === "string" ? r.body : JSON.stringify(r.body)}`);
  // The faucet answers when the node has taken the transaction; wait until the indexer shows the coin too.
  const seen = new Set(before.map((u) => `${u.tx_hash}#${u.output_index}`));
  for (let i = 0; i < 30; i++) {
    const now = (await quietly(`${STORE_URL}/addresses/${address}/utxos`)) ?? [];
    const fresh = now.find((u) => !seen.has(`${u.tx_hash}#${u.output_index}`));
    if (fresh) {
      if (!quiet) process.stdout.write(`${JSON.stringify({ address, ada: amount, txHash: fresh.tx_hash, outputIndex: fresh.output_index })}\n`);
      return;
    }
    await sleep(1000);
  }
  throw new Error("the faucet took the request, but the coin did not show up within 30 s");
}

/**
 * A second stake pool on the native devnet, so that "change pool" has somewhere to go (DevKit starts
 * with one). Registered with cardano-cli and keys made for the occasion, which are thrown away with
 * the chain; it makes no blocks, which a delegation does not need. Says the pool's id.
 */
async function secondPool() {
  if (currentMode() !== "native") throw new Error("pool: on the native devnet only");
  if (!nativeRunning() || !(await ready())) throw new Error("the devnet is not running: npm run devnet -- up");
  const dir = path.join(N.chain, "second-pool");
  const magic = ["--testnet-magic", String(NETWORK_MAGIC)];
  const cli = (args) => run(NATIVE_CARDANO_CLI, args, { cwd: dir, env: { ...process.env, CARDANO_NODE_SOCKET_PATH: NATIVE_SOCKET } }).trim();
  const pools = () => nodeQuery(["query", "stake-pools"]);
  if (existsSync(path.join(dir, "pool.id"))) {
    const poolId = readFileSync(path.join(dir, "pool.id"), "utf8").trim();
    if (pools().includes(poolId)) return void process.stdout.write(`${JSON.stringify({ poolId, already: true })}\n`);
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  cli(["address", "key-gen", "--verification-key-file", "pay.vkey", "--signing-key-file", "pay.skey"]);
  cli(["latest", "stake-address", "key-gen", "--verification-key-file", "stake.vkey", "--signing-key-file", "stake.skey"]);
  cli(["node", "key-gen", "--cold-verification-key-file", "cold.vkey", "--cold-signing-key-file", "cold.skey", "--operational-certificate-issue-counter-file", "opcert.counter"]);
  cli(["node", "key-gen-VRF", "--verification-key-file", "vrf.vkey", "--signing-key-file", "vrf.skey"]);
  const address = cli(["address", "build", "--payment-verification-key-file", "pay.vkey", ...magic]);
  const poolId = cli(["latest", "stake-pool", "id", "--cold-verification-key-file", "cold.vkey"]);
  cli(["latest", "stake-pool", "registration-certificate", "--cold-verification-key-file", "cold.vkey", "--vrf-verification-key-file", "vrf.vkey", "--pool-pledge", "0", "--pool-cost", "340000000", "--pool-margin", "0.05", "--pool-reward-account-verification-key-file", "stake.vkey", "--pool-owner-stake-verification-key-file", "stake.vkey", ...magic, "--out-file", "pool.cert"]);
  // The deposit is 500 ada (NODE_PROPERTIES), from the faucet.
  await fund(address, 600, { quiet: true });
  const coin = Object.keys(nodeQuery(["query", "utxo", "--address", address]))[0];
  cli(["latest", "transaction", "build", ...magic, "--tx-in", coin, "--change-address", address, "--certificate-file", "pool.cert", "--witness-override", "3", "--out-file", "tx.raw"]);
  cli(["latest", "transaction", "sign", "--tx-body-file", "tx.raw", "--signing-key-file", "pay.skey", "--signing-key-file", "cold.skey", "--signing-key-file", "stake.skey", ...magic, "--out-file", "tx.signed"]);
  cli(["latest", "transaction", "submit", "--tx-file", "tx.signed", ...magic]);
  for (let i = 0; i < 30 && !pools().includes(poolId); i++) await sleep(1000);
  if (!pools().includes(poolId)) throw new Error(`the node took the registration, but ${poolId} is not among its pools after 30 s`);
  writeFileSync(path.join(dir, "pool.id"), `${poolId}\n`);
  process.stdout.write(`${JSON.stringify({ poolId })}\n`);
}

const USAGE = `usage: node scripts/devnet.mjs <command>

  up                     start the devnet and wait until it answers
  status                 what is running, the newest block, the network's rules, memory
  fund <address> <ada>   give an address test ada from the faucet
  env                    the settings that start cardafin against it
  down                   stop it and throw the chain away
  reset                  down, then up: a new chain from its genesis
  pool                   (native) register a second stake pool, for "change pool"

  --native               (the default) Yaci DevKit's programs as processes of this machine, under .tools/devnet-native
  --docker               the same DevKit in a Docker container (also: CARDAFIN_DEVNET=docker)
`;

async function main(argv) {
  if (argv.includes("--docker")) chosenMode = "docker";
  if (argv.includes("--native")) chosenMode = "native";
  const [command, ...rest] = argv.filter((a) => a !== "--docker" && a !== "--native");
  switch (command) {
    case "up":
      return up();
    case "down":
      return down();
    case "reset":
      await down();
      return up();
    case "status":
      return status();
    case "fund":
      return fund(rest[0], rest[1]);
    case "env":
      return printEnv();
    case "pool":
      return secondPool();
    default:
      process.stderr.write(USAGE);
      process.exitCode = command === undefined || command === "help" || command === "--help" ? 0 : 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
