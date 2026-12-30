// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The contracts, as the routes use them: what each kind is, its endings
// played, its compiled script; and using one.
//
// Where the line is. A contract on Cardano is a Plutus script, and using it
// means a transaction that carries the terms (a datum), what is asked (a
// redeemer), collateral and the script itself. The test network cardafin
// runs in development ("Dev") checks signatures, values and fees, and not
// scripts; and src/core builds no such transaction. So:
//
//   * On Dev, a contract is kept HERE, not on the test network: `open` and
//     `act` put every step to the same rule the validator has (kinds/*.ts,
//     held to the Aiken by vectors.ts), check that the wallet holds what it
//     puts in, and write down who has what. Nothing leaves a wallet and
//     nothing is signed. It is a stand-in and every answer says so.
//   * On a real test network, `open` and `act` work out the same step and
//     write it down as a `Plan`: the script, the datum and redeemer as CBOR,
//     the outputs, the time and the signers. A `ContractChain`
//     (src/ports/contracts.ts; src/adapters/plutus/ implements it) turns the
//     plan into an unsigned transaction, running the real script on it. That
//     is what they answer: `{ sign: { id, txHex } }`. The person's wallet
//     signs, `submit` sends it, and only then is the contract written down
//     here as the transaction leaves it. No key is ever here. Without a
//     `ContractChain` they answer NOT_IMPLEMENTED, with the plan.
//   * On mainnet: nothing.

import { parseAddress, encodeBech32 } from "../../core/address.ts";
import { bytesToHex, hexToBytes, utf8Bytes } from "../../core/assets.ts";
import { blake2b } from "../../core/blake2b.ts";
import { CardafinError } from "../../core/errors.ts";
import type { Network } from "../../core/network.ts";
import { addressPrefix, networkId } from "../../core/network.ts";
import type { Result } from "../../core/result.ts";
import { stakeCredentialOf } from "../../core/tx.ts";
import type { Utxo } from "../../core/types.ts";
import type { BuiltContractTx, ContractChain, ContractPlan } from "../../ports/contracts.ts";
import type { AssetInfoReader } from "../../ports/asset-info.ts";
import type { Clock } from "../../ports/clock.ts";
import type { AccountFunds, AccountLender } from "../../ports/funds.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { ContractStep, TiedContract } from "../../ports/ties.ts";
import { changeOf, coinsOf, lendable, offers } from "../../services/lending.ts";
import { badInputsNamed, shortWhileHeld, STILL_ON_ITS_WAY } from "../../services/pending-spends.ts";
import { dataHex } from "./data.ts";
import type { ActionDef, EndingSpec, Field, Instance, Kind, Me, Move, Say, Teller } from "./kind.ts";
import { BESIDE, DAY, GOOD_FOR } from "./kind.ts";
import { kindById, KINDS } from "./kinds/index.ts";
import { SEA_ATLAS } from "./kinds/common.ts";
import type { Address, Token, Value } from "./ledger.ts";
import { assetsOf, sameAddress, unitOf, valueOf, verdict } from "./ledger.ts";
import type { AskedStep, PlayedEnding } from "./preview.ts";
import { play, settle } from "./preview.ts";
import type { Script } from "./scripts.ts";
import { scriptAddress, scripts } from "./scripts.ts";
import type { ContractStore, Held, HistoryLine, Holder, Pending } from "./store.ts";

export type { ContractChain } from "../../ports/contracts.ts";

/** A wallet somebody looks at a contract with. `removed`: one they took off their profile — it can read, not act. */
type Mine = { readonly wallet: string; readonly me: Me; readonly stake: string; readonly removed?: boolean };

/** What `#view` answers, as far as this file itself reads it back. */
type ContractView = { readonly title: string; readonly standing: Say | null; readonly history: readonly { readonly said: string | null }[]; readonly [more: string]: unknown };

/** What a transaction that uses a contract consists of, for whoever builds it. */
export type Plan = ContractPlan;

export type ServiceDeps = {
  readonly network: Network;
  readonly clock: Clock;
  readonly store: ContractStore;
  readonly funds?: AccountFunds;
  readonly assets?: AssetInfoReader;
  /** Usernames, so that a step can say who made it. Without it people are named by a short address. */
  readonly people?: Pick<PeopleDirectory, "get">;
  /**
   * Who an address belongs to on cardafin, by the stake part of it (a key hash): "@judy", or null when nobody
   * findable. So a contract made for somebody by their address names them, not a key.
   */
  readonly nameOfStake?: (stakeKeyHash: string) => Promise<string | null>;
  /** True on the in-memory test network, where contracts are kept by this module. */
  readonly standIn: boolean;
  readonly chain?: ContractChain;
};

/** A transaction made and not yet signed: what the contract will be once it is sent. */
type Waiting = {
  readonly ownerId: string;
  readonly txHex: string;
  readonly held: Held;
  readonly who: { readonly wallet: string; readonly me: Me; readonly stake: string };
  readonly until: number;
  /** The last moment the transaction can be put in a block, what the step is called, and the contract as it was before it (null: it is being made). */
  readonly validTo: number | null;
  readonly label: string;
  readonly before: Pending["before"];
};

/** How long a made transaction waits for its signature, and how many wait at once. */
const WAITS_FOR = GOOD_FOR + 5 * 60_000;
const WAITING_AT_MOST = 2000;

/**
 * How long after a transaction's last moment the network is given to show
 * it, before it is taken for lost. A transaction in the last block it could
 * be in is shown by an indexer seconds later; this is a good deal more.
 */
export const LOST_AFTER = 90_000;

const WAITING_NOTE = "This is on its way to the network. It is in a block in a few seconds; until then nothing more can be done with it.";

const STAND_IN_NOTE = "A stand-in on the Dev network: the contract's rules decide, but it is kept by cardafin, not by the network, and nothing leaves your wallet.";

function unwrap<T>(result: Result<T>): T {
  if (!result.ok) throw result.error;
  return result.value;
}

/** A transaction's fee, roughly: its size, and the work of running the script once. */
export function feeAbout(script: Script, opening: boolean): bigint {
  const size = opening ? 560 : 420 + script.size;
  return BigInt(155_381 + 44 * size + (opening ? 0 : 20_000));
}

// --- addresses, between what people paste and what a contract reads --------------------------

export function addressFrom(text: unknown, network: Network, field: string): Address {
  const parsed = typeof text === "string" ? parseAddress(text.trim()) : undefined;
  if (!parsed?.ok) throw new CardafinError("INVALID_ADDRESS", `${field} is not an address`, { field });
  const a = parsed.value;
  if (a.networkId !== networkId(network)) throw new CardafinError("WRONG_NETWORK", `${field} is an address of another network`, { field });
  if (a.headerType > 7 || a.headerType === 4 || a.headerType === 5 || a.paymentCredentialHex === undefined) throw new CardafinError("INVALID_ADDRESS", `${field} is not an address somebody can be paid at`, { field });
  return {
    payment: { kind: a.headerType & 1 ? "script" : "key", hash: a.paymentCredentialHex },
    stake: a.headerType < 4 && a.stakeCredentialHex !== undefined ? { kind: a.headerType & 2 ? "script" : "key", hash: a.stakeCredentialHex } : null,
  };
}

export function addressText(a: Address, network: Network): string {
  const type = a.stake === null ? 6 | (a.payment.kind === "script" ? 1 : 0) : (a.payment.kind === "script" ? 1 : 0) | (a.stake.kind === "script" ? 2 : 0);
  return unwrap(encodeBech32(addressPrefix(network), Uint8Array.from([(type << 4) | networkId(network), ...hexToBytes(a.payment.hash), ...(a.stake ? hexToBytes(a.stake.hash) : [])])));
}

const assetsText = (value: Value): Record<string, string> => Object.fromEntries(Object.entries(assetsOf(value)).map(([u, q]) => [u, q.toString()]));
const valueFrom = (assets: Readonly<Record<string, string>>): Value => valueOf(Object.fromEntries(Object.entries(assets).map(([u, q]) => [u, BigInt(q)])));

/**
 * A step, written down for whoever builds its transaction: making a contract
 * (`opened`), or using one (`inst` and `move`).
 */
export function planOf(kind: Kind, script: Script, network: Network, step: { readonly opened: { readonly datum: unknown; readonly value: Value } } | { readonly inst: Instance<unknown>; readonly move: Move<unknown> }): Plan {
  const address = scriptAddress(script.hash, network);
  const about = { hash: script.hash, address, compiled: script.compiled };
  if ("opened" in step) return { script: about, outputs: [{ address, assets: assetsText(step.opened.value), datum: dataHex(kind.datumData(step.opened.datum)) }], validFrom: null, validTo: null, signers: [] };
  const out = (to: Address, value: Value, datum: string | null) => ({ address: to.payment.kind === "script" && to.payment.hash === script.hash ? address : addressText(to, network), assets: assetsText(value), datum });
  return {
    script: about,
    spends: step.inst.own,
    redeemer: dataHex(step.move.action),
    outputs: step.move.tx.outputs.map((o) => out(o.address, o.value, o.datum.kind === "inline" ? dataHex(o.datum.data) : null)),
    validFrom: step.move.tx.from,
    validTo: step.move.tx.to,
    signers: step.move.tx.signatories,
  };
}

// --- who did what, in words ------------------------------------------------------------------------

/** "₳5", "₳5.5", "1 BBK", "25.5 BBK": an amount as a sentence says it. */
export function amountWords(unit: string, quantity: bigint, info: ReadonlyMap<string, { name: string; ticker: string | null; decimals: number }>): string {
  const number = (q: bigint, decimals: number): string => {
    const base = 10n ** BigInt(decimals);
    const whole = (q / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    const frac = decimals ? (q % base).toString().padStart(decimals, "0").replace(/0+$/, "") : "";
    return frac ? `${whole}.${frac}` : whole;
  };
  if (unit === "lovelace") return `₳${number(quantity, 6)}`;
  const known = info.get(unit);
  let name = known?.ticker || known?.name;
  if (!name) {
    const text = new TextDecoder().decode(hexToBytes(unit.slice(56)));
    name = /^[\x20-\x7e]{1,32}$/.test(text) ? text : `${unit.slice(0, 8)}…`;
  }
  return `${number(quantity, known?.decimals ?? 0)} ${name}`;
}

const joined = (parts: readonly string[]): string => (parts.length <= 1 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

const sameHolder = (a: Holder, b: Holder): boolean => (a === "contract" || b === "contract" ? a === b : a.key === b.key && a.stake === b.stake);

/**
 * What a step moved, from whom to whom: the contract before and after it,
 * what each output gave somebody, and the one who made it.
 *
 * What the contract lets go of (it held more before than after) goes to
 * those the outputs name, whoever gets a token first; what is then still
 * missing for them comes from the one who made the step. What the contract
 * holds more of afterwards, that one put in; and where they both put in and
 * paid somebody the same thing (a bid that pays back the bid before it), it
 * is said as it is meant: put in, and out of the contract to the other.
 * The ADA the network wants beside a token travels with it and is not part
 * of the story: it is left out wherever a token goes the same way (`beside`
 * is how much of it lies in this contract).
 */
export function movedIn(actor: Me, was: Value, now: Value, gains: readonly { address: Address; value: Value }[], beside: bigint = BESIDE): NonNullable<HistoryLine["moved"]> {
  const holderOf = (a: Address): Holder => ({ key: a.payment.hash, stake: a.stake?.hash ?? null });
  const me = holderOf(actor.address);
  const mine = (a: Address): boolean => sameAddress(a, actor.address) || (a.stake !== null && actor.address.stake !== null && a.stake.hash === actor.address.stake.hash);
  const before = assetsOf(was);
  const after = assetsOf(now);
  const units = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const free: Record<string, bigint> = {};
  for (const unit of units) if ((before[unit] ?? 0n) > (after[unit] ?? 0n)) free[unit] = before[unit]! - (after[unit] ?? 0n);
  const moved: { unit: string; quantity: bigint; from: Holder; to: Holder }[] = [];
  const move = (unit: string, quantity: bigint, from: Holder, to: Holder): void => {
    if (quantity <= 0n) return;
    const same = moved.find((m) => m.unit === unit && sameHolder(m.from, from) && sameHolder(m.to, to));
    if (same) same.quantity += quantity;
    else moved.push({ unit, quantity, from, to });
  };
  const withToken = (g: { value: Value }): boolean => Object.keys(assetsOf(g.value)).some((u) => u !== "lovelace");
  const order = [...gains].sort((a, b) => Number(withToken(b)) - Number(withToken(a)) || Number(mine(b.address)) - Number(mine(a.address)));
  for (const g of order) {
    const to = mine(g.address) ? me : holderOf(g.address);
    for (const [unit, q] of Object.entries(assetsOf(g.value))) {
      const out = q < (free[unit] ?? 0n) ? q : (free[unit] ?? 0n);
      if (out > 0n) free[unit] = free[unit]! - out;
      move(unit, out, "contract", to);
      // Nobody pays themselves: what the one who made the step gets beyond what the contract gave is their own coming back.
      if (to !== me) move(unit, q - out, me, to);
    }
  }
  for (const unit of units) {
    const grew = (after[unit] ?? 0n) - (before[unit] ?? 0n);
    if (grew <= 0n) continue;
    // Put in, and paid on to somebody in the same step: it went in, and the contract paid it on.
    for (const m of moved.filter((x) => x.unit === unit && x.from !== "contract" && x.to !== "contract")) {
      move(unit, m.quantity, me, "contract");
      m.from = "contract";
    }
    move(unit, grew, me, "contract");
  }
  const out: { unit: string; quantity: string; from: Holder; to: Holder }[] = [];
  for (const m of moved) {
    let q = m.quantity;
    if (m.unit === "lovelace" && moved.some((o) => o.unit !== "lovelace" && sameHolder(o.from, m.from) && sameHolder(o.to, m.to))) q -= m.from === "contract" ? beside : BESIDE;
    if (q > 0n) out.push({ unit: m.unit, quantity: q.toString(), from: m.from, to: m.to });
  }
  // A token before the ADA that goes the same way; otherwise as they came.
  return out.sort((a, b) => Number(a.unit === "lovelace") - Number(b.unit === "lovelace"));
}

export class ContractsService {
  readonly #d: ServiceDeps;
  readonly #waiting = new Map<string, Waiting>();

  constructor(deps: ServiceDeps) {
    this.#d = deps;
  }

  #kind(id: unknown): Kind {
    const kind = typeof id === "string" ? kindById(id) : undefined;
    if (!kind) throw new CardafinError("INVALID_REQUEST", "There is no such kind of contract. Choose one from the Contracts page.", { field: "kind" });
    return kind;
  }

  #script(kind: Kind): Script {
    const script = scripts().byModule.get(kind.module);
    if (!script) throw new CardafinError("NOT_CONFIGURED", `contracts/plutus.json has no "${kind.module}"`);
    return script;
  }

  /** Whether a contract can be made here, and if not, why. */
  #use(): { standIn: boolean; open: boolean; note: string } {
    if (this.#d.standIn) return { standIn: true, open: true, note: STAND_IN_NOTE };
    if (this.#d.network === "Mainnet") return { standIn: false, open: false, note: "Not on mainnet yet. Try one on a test network first." };
    return { standIn: false, open: Boolean(this.#d.chain), note: this.#d.chain ? "" : "You can read and try every contract here. Making one is not turned on for this network." };
  }

  kinds(): unknown {
    return { kinds: KINDS.map((k) => ({ id: k.id, title: k.title, summary: k.summary, tags: k.tags, picture: k.picture, button: k.button })), use: this.#use() };
  }

  #played(kind: Kind, ending: PlayedEnding): unknown {
    const script = this.#script(kind);
    const short = (role: string): string => kind.parties.find((p) => p.role === role)?.short ?? "anybody";
    return {
      id: ending.id,
      label: ending.label,
      start: ending.start,
      tick: ending.tick,
      steps: ending.steps.map(({ asked: _asked, ...step }) => ({ ...step, payer: short(step.by), fee: feeAbout(script, step.act === "open").toString() })),
    };
  }

  kind(id: unknown): unknown {
    const kind = this.#kind(id);
    const script = this.#script(kind);
    const all = scripts();
    return {
      id: kind.id,
      title: kind.title,
      summary: kind.summary,
      tags: kind.tags,
      picture: kind.picture,
      button: kind.button,
      example: kind.example,
      other: kind.other,
      parties: kind.parties,
      who: kind.who,
      fields: kind.fields,
      actions: kind.actions.map((a) => ({ name: a.name, label: a.label, fields: a.fields ?? [] })),
      endings: kind.endings.map((e) => this.#played(kind, play(kind, e))),
      tokens: { [SEA_ATLAS]: { name: "Sea atlas", ticker: null, decimals: 0 } },
      code: {
        aiken: all.aiken,
        compiler: all.compiler,
        plutus: all.plutus,
        hash: script.hash,
        address: scriptAddress(script.hash, this.#d.network),
        size: script.size,
        compiled: script.compiled,
        files: [
          { name: `${kind.module}.ak`, note: kind.codeNote, text: script.source },
          { name: "ledger.ak", note: "The questions it asks of a transaction", text: all.ledger },
        ],
      },
      use: this.#use(),
    };
  }

  /** The same made-up people, in an order of somebody's own: each step put to the rule, as in the endings. */
  simulate(id: unknown, raw: unknown): unknown {
    const kind = this.#kind(id);
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 24) throw new CardafinError("INVALID_REQUEST", "steps is a list of 1 to 24 steps", { field: "steps" });
    const roles = [...kind.parties.map((p) => p.role), "anybody"];
    const steps = raw.map((s: unknown, n): AskedStep => {
      const step = (typeof s === "object" && s !== null ? s : {}) as Record<string, unknown>;
      const act = n === 0 ? "open" : step.act;
      if (typeof step.by !== "string" || !roles.includes(step.by)) throw new CardafinError("INVALID_REQUEST", `steps[${n}].by is one of: ${roles.join(", ")}`, { field: "steps" });
      if (typeof act !== "string" || (act !== "open" && !kind.actions.some((a) => a.name === act)) || (act === "open") !== (n === 0)) {
        throw new CardafinError("INVALID_REQUEST", `steps[${n}].act is ${n === 0 ? '"open"' : `one of: ${kind.actions.map((a) => a.name).join(", ")}`}`, { field: "steps" });
      }
      const at = step.at ?? 0;
      if (typeof at !== "number" || !Number.isSafeInteger(at) || at < 0 || at > 3650 * DAY) throw new CardafinError("INVALID_REQUEST", `steps[${n}].at is milliseconds after the start`, { field: "steps" });
      const input = typeof step.input === "object" && step.input !== null && !Array.isArray(step.input) ? (step.input as Record<string, unknown>) : {};
      return { by: step.by, at, act, input, stale: step.stale === true && n > 1 };
    });
    for (let n = 1; n < steps.length; n++) if (steps[n]!.at < steps[n - 1]!.at) throw new CardafinError("INVALID_REQUEST", "the steps are in the order they happen", { field: "steps" });
    const ending: EndingSpec = {
      id: "asked",
      label: "As you asked",
      // Marked as expected to be refused, so that a refusal is an answer and not a fault; `refused` says what happened.
      steps: steps.map((s) => ({ stop: s.act === "open" ? "Put in" : (kind.actions.find((a) => a.name === s.act)?.label ?? s.act), by: s.by, at: s.at, act: s.act, input: s.input, stale: s.stale, says: "", then: "" })),
    };
    return this.#played(kind, play(kind, ending));
  }

  // --- using one ----------------------------------------------------------------------------

  async #me(ownerId: string, wallet: unknown): Promise<{ me: Me; stake: string; have: Record<string, bigint>; utxos: Utxo[]; change: string; held: number }> {
    if (typeof wallet !== "string" || !/^stake(_test)?1[0-9a-z]{20,120}$/.test(wallet)) throw new CardafinError("INVALID_REQUEST", "wallet is the stake address of one of your wallets", { field: "wallet" });
    if (!this.#d.funds) throw new CardafinError("NOT_CONFIGURED", "contracts need to know your wallets, which this server was started without");
    const funds = unwrap(await this.#d.funds.fundsOf(ownerId, wallet));
    const at = funds.receiveAddress ?? funds.changeAddress;
    if (funds.signingKeyHash === null || at === null) throw new CardafinError("CONFLICT", "this wallet cannot be used for a contract: cardafin does not know a key of it that signs, or an address of it", { field: "wallet" });
    const have: Record<string, bigint> = {};
    for (const u of funds.utxos) for (const [unit, q] of Object.entries(u.assets)) have[unit] = (have[unit] ?? 0n) + q;
    return { me: { key: funds.signingKeyHash, address: addressFrom(at, this.#d.network, "wallet") }, stake: stakeCredentialOf(wallet).hash, have, utxos: funds.utxos, change: funds.changeAddress ?? at, held: funds.held ?? 0 };
  }

  /** What one of your wallets holds, to choose from when making a contract. */
  async holds(ownerId: string, wallet: unknown): Promise<unknown> {
    const { have } = await this.#me(ownerId, wallet);
    const units = Object.keys(have).filter((u) => u !== "lovelace");
    const info = units.length > 0 && this.#d.assets ? await this.#d.assets.describe(units) : new Map();
    return {
      wallet,
      holds: Object.fromEntries(Object.entries(have).map(([u, q]) => [u, q.toString()])),
      tokens: Object.fromEntries([...info].map(([unit, i]) => [unit, { name: i.name, ticker: i.ticker, decimals: i.decimals }])),
    };
  }

  /** `held`: coins of the wallet left out because a transaction just sent is spending them — short of funds then means "wait". */
  #must(have: Readonly<Record<string, bigint>>, needs: Value, held = 0): void {
    for (const [unit, q] of Object.entries(assetsOf(needs))) {
      if (q > (have[unit] ?? 0n) && held > 0) throw new CardafinError("CONFLICT", STILL_ON_ITS_WAY, { reason: "coins-on-their-way", held });
      if (q > (have[unit] ?? 0n)) throw new CardafinError("INSUFFICIENT_FUNDS", unit === "lovelace" ? "This wallet does not hold that much ADA." : "This account does not hold that.", { unit, needs: q.toString(), has: (have[unit] ?? 0n).toString() });
    }
  }

  /**
   * The other accounts of the same wallet that can give the ADA this one is
   * short of (the fee, what lies beside a token, collateral, a price), when
   * that wallet signs for all of its accounts at once. Asked for only when
   * the account itself comes up short.
   */
  async #lenders(ownerId: string, wallet: string): Promise<AccountLender[]> {
    return (await this.#d.funds?.lendersOf?.(ownerId, wallet)) ?? [];
  }

  /** `have`, with the ADA those accounts can lend added (their plain ADA, and what their coins with tokens can spare): what the person can put up for a step made with this account. */
  #with(have: Readonly<Record<string, bigint>>, lenders: readonly AccountLender[]): Record<string, bigint> {
    return { ...have, lovelace: (have.lovelace ?? 0n) + lendable(lenders) };
  }

  /**
   * The transaction for a plan, paid from the account; and when that account
   * is short of ADA, from it and the other accounts of its wallet together.
   * What is over then goes back to the main account.
   */
  async #built(chain: ContractChain, plan: Plan, ownerId: string, wallet: string, own: { utxos: Utxo[]; change: string }, onTheirWay: number): Promise<BuiltContractTx> {
    const first = await chain.build(plan, own);
    if (first.ok || first.error.code !== "INSUFFICIENT_FUNDS") return unwrap(shortWhileHeld(first, onTheirWay));
    // The lenders' plain ADA first; then, as few as it takes, coins of theirs that hold tokens too. Those go in whole
    // and their tokens go straight back to the account they came out of (src/services/lending.ts).
    for (const offer of offers(await this.#lenders(ownerId, wallet))) {
      const lent = offer.lenders.filter((l) => l.mixed.length > 0).map((l) => ({ utxos: l.mixed, address: l.changeAddress }));
      const again = await chain.build(plan, { utxos: [...own.utxos, ...coinsOf(offer)], change: changeOf(offer), ...(lent.length > 0 ? { lent } : {}) });
      if (again.ok) return again.value;
      if (again.error.code !== "INSUFFICIENT_FUNDS") break;
    }
    return unwrap(shortWhileHeld(first, onTheirWay));
  }

  /** Who made a step, for the line that says so. */
  async #who(ownerId: string, me: Me, stake: string): Promise<NonNullable<HistoryLine["who"]>> {
    const username = (await this.#d.people?.get(ownerId).catch(() => undefined))?.username;
    // With its @: the store reads a text of digits and an "n" back as a number, and a username may be just that.
    return { key: me.key, payment: me.address.payment.hash, stake, name: username ? `@${username}` : null };
  }

  /**
   * Which party made a step. Somebody the terms name is that party; somebody they do not name (whoever buys
   * what is for sale, whoever bids) is the party the terms leave open — never nobody.
   */
  #roleOf(kind: Kind, datum: unknown, me: Me, stake: string): string {
    const roles = kind.roles(datum);
    const named = roles.find((r) => r.key === me.key || (r.address?.stake?.hash ?? "") === stake || r.address?.payment.hash === me.key);
    if (named) return named.role;
    const taken = new Set(roles.filter((r) => r.key !== null || r.address !== null).map((r) => r.role));
    return kind.parties.find((p) => !taken.has(p.role))?.role ?? kind.parties.at(-1)?.role ?? "anybody";
  }

  #instance(kind: Kind, held: Held): Instance<unknown> {
    return { own: held.own, script: { payment: { kind: "script", hash: this.#script(kind).hash }, stake: null }, datum: held.datum, value: valueFrom(held.value) };
  }

  #parties(kind: Kind, datum: unknown, more: readonly string[] = []): string[] {
    const who = new Set(more);
    for (const r of kind.roles(datum)) {
      if (r.key) who.add(r.key);
      if (r.address) {
        who.add(r.address.payment.hash);
        if (r.address.stake) who.add(r.address.stake.hash);
      }
    }
    return [...who];
  }

  /** The network's builder, where there is one. Without it a plan is all that can be given. */
  #chain(plan: Plan): ContractChain {
    if (this.#d.network === "Mainnet" || !this.#d.chain) this.#notHere(plan);
    return this.#d.chain;
  }

  /** The moment a step is made, as the contract will read it: on a real network, the start of its slot. */
  async #now(): Promise<number> {
    const now = this.#d.clock.now();
    return this.#d.standIn || this.#d.network === "Mainnet" || !this.#d.chain ? now : this.#d.chain.slotStart(now);
  }

  /** A transaction is made: it waits here for the wallet's signature, and so does what the contract will be after it. */
  #toSign(ownerId: string, built: BuiltContractTx, held: Held, who: Waiting["who"], label: string, before: Pending["before"]): unknown {
    const now = this.#d.clock.now();
    for (const [id, w] of this.#waiting) if (w.until < now) this.#waiting.delete(id);
    while (this.#waiting.size >= WAITING_AT_MOST) this.#waiting.delete(this.#waiting.keys().next().value!);
    this.#waiting.set(built.txId, { ownerId, txHex: built.txHex, held, who, until: now + WAITS_FOR, validTo: built.validTo, label, before });
    return { sign: { id: built.txId, txHex: built.txHex, fee: built.fee } };
  }

  #notHere(plan: Plan): never {
    if (this.#d.network === "Mainnet") throw new CardafinError("NOT_IMPLEMENTED", "Contracts are not open on mainnet.");
    throw new CardafinError("NOT_IMPLEMENTED", "On this network a contract is a real transaction with a script in it, and this server was started without what builds those.", { plan });
  }

  /** Terms as the page sends them: people as addresses in text. */
  #terms(kind: Kind, raw: unknown): Record<string, unknown> {
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new CardafinError("INVALID_REQUEST", "terms is an object", { field: "terms" });
    const terms: Record<string, unknown> = {};
    const known = new Map<string, Field>(kind.fields.map((f) => [f.name, f]));
    for (const [name, value] of Object.entries(raw)) {
      const field = known.get(name);
      if (!field) throw new CardafinError("INVALID_REQUEST", `unknown field "${name}"`, { field: name });
      if (value === undefined || value === null || value === "") continue;
      terms[name] = field.kind === "person" ? addressFrom(value, this.#d.network, name) : value;
    }
    for (const f of kind.fields) if (!f.optional && terms[f.name] === undefined) throw new CardafinError("INVALID_REQUEST", `${f.label}: this is needed`, { field: f.name });
    return terms;
  }

  async open(ownerId: string, body: { kind: unknown; wallet: unknown; terms: unknown }): Promise<unknown> {
    const kind = this.#kind(body.kind);
    const terms = this.#terms(kind, body.terms);
    const now = await this.#now();
    const { me, stake, have: own, utxos, change, held: onTheirWay } = await this.#me(ownerId, body.wallet);
    const opened = kind.open(terms, me, now);
    // Short of ADA in this account: what the other accounts of the same wallet hold counts too.
    const have = (assetsOf(opened.value).lovelace ?? 0n) + feeAbout(this.#script(kind), true) > (own.lovelace ?? 0n) ? this.#with(own, await this.#lenders(ownerId, String(body.wallet))) : own;
    const id = globalThis.crypto.randomUUID();
    // People named in the terms by an address: who they are on cardafin, if they can be found, so the contract
    // says "@judy" and not a key.
    const names: { key: string; stake: string | null; name: string }[] = [];
    for (const f of kind.fields) {
      const a = f.kind === "person" ? (terms[f.name] as Address | undefined) : undefined;
      if (!a?.stake || a.stake.kind !== "key" || !this.#d.nameOfStake) continue;
      const name = await this.#d.nameOfStake(a.stake.hash).catch(() => null);
      if (name) names.push({ key: a.payment.hash, stake: a.stake.hash, name });
    }
    const held: Held = {
      id,
      kind: kind.id,
      status: "open",
      own: { txId: bytesToHex(blake2b(utf8Bytes(id), 32)), index: 0 },
      datum: opened.datum,
      value: assetsText(opened.value),
      parties: this.#parties(kind, opened.datum, [me.key, stake]),
      openedAt: now,
      updatedAt: now,
      history: [{ at: now, by: kind.roles(opened.datum).find((r) => r.key === me.key)?.role ?? kind.parties[0]?.role ?? "", action: "open", label: "Put in", who: await this.#who(ownerId, me, stake), moved: movedIn(me, valueOf({}), opened.value, []) }],
      ...(names.length > 0 ? { names } : {}),
    };
    if (!this.#d.standIn) {
      // Making a contract asks nothing of a script, so its plan names no time. It is given a last moment all the
      // same: a transaction that can wait for ever can also arrive for ever, and nobody could say it was lost.
      const plan: Plan = { ...planOf(kind, this.#script(kind), this.#d.network, { opened }), validTo: now + GOOD_FOR };
      const chain = this.#chain(plan);
      this.#must(have, opened.value, onTheirWay);
      const built = await this.#built(chain, plan, ownerId, String(body.wallet), { utxos, change }, onTheirWay);
      // The contract is what the transaction makes: where it lies, and with the ADA the network asked beside it.
      const lies = built.outputs[0]!;
      // What the network asked beside it, over the ₳2 the terms were worked out with.
      const beside = BESIDE + BigInt(lies.assets.lovelace ?? 0) - (assetsOf(opened.value).lovelace ?? 0n);
      return this.#toSign(ownerId, built, { ...held, own: { txId: built.txId, index: lies.index }, value: lies.assets, beside: (beside > BESIDE ? beside : BESIDE).toString() }, { wallet: String(body.wallet), me, stake }, "Put in", null);
    }
    this.#must(have, opened.value, onTheirWay);
    await this.#d.store.save(held);
    return { contract: await this.#view(kind, held, [{ wallet: String(body.wallet), me, stake }]) };
  }

  async act(ownerId: string, body: { id: unknown; wallet: unknown; action: unknown; input: unknown }): Promise<unknown> {
    const held = typeof body.id === "string" ? await this.#get(body.id) : undefined;
    if (!held) throw new CardafinError("INVALID_REQUEST", "no such contract", { field: "id" });
    const kind = this.#kind(held.kind);
    if (held.pending) throw new CardafinError("CONFLICT", WAITING_NOTE, { reason: "not-on-chain", txHash: held.pending.txId });
    if (held.status !== "open") throw new CardafinError("CONFLICT", "This contract is over. There is nothing in it any more.");
    const action = kind.actions.find((a) => a.name === body.action);
    if (!action) throw new CardafinError("INVALID_REQUEST", `action is one of: ${kind.actions.map((a) => a.name).join(", ")}`, { field: "action" });
    const input = typeof body.input === "object" && body.input !== null && !Array.isArray(body.input) ? (body.input as Record<string, unknown>) : {};
    const now = await this.#now();
    const { me, stake, have: own, utxos, change, held: onTheirWay } = await this.#me(ownerId, body.wallet);
    const inst = this.#instance(kind, held);
    const why = action.cannot(inst, me, now);
    if (why !== null) throw new CardafinError("CONFLICT", why);
    const move = action.move(inst, me, now, input);
    const settled = settle(inst, move);
    // Short of ADA in this account: what the other accounts of the same wallet hold counts too.
    const have = (assetsOf(settled.sender).lovelace ?? 0n) + feeAbout(this.#script(kind), false) > (own.lovelace ?? 0n) ? this.#with(own, await this.#lenders(ownerId, String(body.wallet))) : own;
    const line: HistoryLine = {
      at: now,
      by: this.#roleOf(kind, move.next ? move.next.datum : held.datum, me, stake),
      action: action.name,
      label: action.label,
      who: await this.#who(ownerId, me, stake),
      moved: movedIn(me, inst.value, move.next ? move.next.value : valueOf({}), settled.gains, BigInt(held.beside ?? BESIDE)),
      ...(move.next ? {} : { emptied: held.value }),
    };
    const next: Held = {
      ...held,
      status: move.next ? "open" : "over",
      own: { txId: bytesToHex(blake2b(utf8Bytes(`${held.own.txId}/${held.history.length}`), 32)), index: 0 },
      datum: move.next ? move.next.datum : held.datum,
      value: move.next ? assetsText(move.next.value) : {},
      parties: this.#parties(kind, move.next ? move.next.datum : held.datum, [...held.parties, me.key, stake]),
      updatedAt: now,
      history: [...held.history, line],
    };
    if (!this.#d.standIn) {
      const plan = planOf(kind, this.#script(kind), this.#d.network, { inst, move });
      const chain = this.#chain(plan);
      this.#must(have, settled.sender, onTheirWay);
      // Here the contract itself has the last word: the builder runs the script on the transaction, and a no comes back as a refusal.
      const built = await this.#built(chain, plan, ownerId, String(body.wallet), { utxos, change }, onTheirWay);
      const lies = move.next ? built.outputs.find((o) => o.address === plan.script.address) : undefined;
      if (move.next && !lies) throw new CardafinError("PROVIDER_ERROR", "the transaction that was built does not carry the contract on");
      const before: Pending["before"] = { status: held.status, own: held.own, datum: held.datum, value: held.value, updatedAt: held.updatedAt, history: held.history };
      return this.#toSign(ownerId, built, { ...next, own: { txId: built.txId, index: lies?.index ?? 0 }, value: lies ? lies.assets : {} }, { wallet: String(body.wallet), me, stake }, action.label, before);
    }
    // The rule has the last word, as the validator would on the network.
    if (verdict(() => kind.check(inst.datum, move.action, inst.own, move.tx)) !== "yes") throw new CardafinError("CONFLICT", "The contract refuses this. Nothing has changed.");
    this.#must(have, settled.sender, onTheirWay);
    await this.#d.store.save(next);
    return { contract: await this.#view(kind, next, [{ wallet: String(body.wallet), me, stake }]) };
  }

  /**
   * The wallet signed what `open` or `act` made: the signatures are put to
   * that transaction, it is sent, and the contract is written down as it
   * leaves it. Until then nothing was written down, and nothing is if the
   * network refuses.
   */
  async submit(ownerId: string, body: { id: unknown; witnessSetHex: unknown }): Promise<unknown> {
    if (this.#d.standIn || this.#d.network === "Mainnet" || !this.#d.chain) throw new CardafinError("NOT_IMPLEMENTED", "There is nothing to sign here.");
    if (typeof body.witnessSetHex !== "string" || !/^([0-9a-fA-F]{2}){1,20000}$/.test(body.witnessSetHex)) throw new CardafinError("INVALID_REQUEST", "witnessSetHex is what the wallet gave back, in hex", { field: "witnessSetHex" });
    const waiting = typeof body.id === "string" ? this.#waiting.get(body.id) : undefined;
    if (!waiting || waiting.ownerId !== ownerId || waiting.until < this.#d.clock.now()) throw new CardafinError("CONFLICT", "That is not waiting to be signed any more. Do it again.", { field: "id" });
    const sent = await this.#d.chain.submit(waiting.txHex, body.witnessSetHex.toLowerCase());
    if (!sent.ok) {
      // A signature that is missing or wrong can be made again; anything else, and the transaction is of no use any more.
      if (sent.error.code !== "INVALID_REQUEST" && sent.error.code !== "INVALID_SIGNATURE") this.#waiting.delete(body.id as string);
      // "Something it would spend is gone": the contract itself (somebody was quicker), or a coin of the person's own that
      // their last transaction is still spending. The network names which; only the second is "wait a few seconds".
      const gone = badInputsNamed(String((sent.error.details as { said?: unknown } | undefined)?.said ?? ""));
      const own = waiting.before ? `${waiting.before.own.txId}#${waiting.before.own.index}` : null;
      if (gone.length > 0 && !(own !== null && gone.includes(own))) throw new CardafinError("CONFLICT", STILL_ON_ITS_WAY, { reason: "inputs-spent" });
      throw sent.error;
    }
    this.#waiting.delete(body.id as string);
    // Its coins are on their way out: nothing is built on them until the chain shows them gone.
    this.#d.funds?.submitted?.(hexToBytes(waiting.txHex));
    // Handed over is not in a block. It is written down as on its way, with what to go back to if it never arrives.
    const sentAt = this.#d.clock.now();
    const held: Held = { ...waiting.held, pending: { txId: sent.value.txHash, sentAt, deadAt: (waiting.validTo ?? sentAt + GOOD_FOR) + LOST_AFTER, label: waiting.label, before: waiting.before } };
    await this.#d.store.save(held);
    return { txHash: sent.value.txHash, contract: await this.#view(this.#kind(held.kind), held, [waiting.who]) };
  }

  /**
   * A contract as it is written down, brought up to what the network says of
   * its last step: in a block (then it is simply so), still on its way, or
   * lost — past its last moment and not on the network, where it can never
   * arrive any more. A lost step is undone here: the contract is as it was
   * before it and the step can be made again; a contract whose making was
   * lost is over, and nothing ever left the wallet.
   */
  async #settled(held: Held): Promise<Held> {
    const pending = held.pending;
    if (!pending || this.#d.standIn || !this.#d.chain) return held;
    const landed = await this.#d.chain.landed(pending.txId);
    // The network cannot be asked now: it stays as it is, on its way. Nothing is undone on a guess.
    if (!landed.ok) return held;
    const { pending: _pending, ...rest } = held;
    if (landed.value) {
      await this.#d.store.save(rest);
      return rest;
    }
    const now = this.#d.clock.now();
    if (now <= pending.deadAt) return held;
    const back: Held = pending.before
      ? { ...rest, ...pending.before, updatedAt: now, history: [...pending.before.history, { at: now, by: "", action: "lost", label: `${pending.label}: it never reached the network. Nothing moved, and it can be done again.` }] }
      : { ...rest, status: "over", value: {}, updatedAt: now, history: [...rest.history, { at: now, by: "", action: "lost", label: "It never reached the network. Nothing left the wallet." }] };
    await this.#d.store.save(back);
    return back;
  }

  async #get(id: string): Promise<Held | undefined> {
    const held = await this.#d.store.get(id);
    return held ? this.#settled(held) : undefined;
  }

  /**
   * The wallets somebody looks with. None named: every account that is theirs. And always, to read with
   * only, the accounts of wallets they took off their profile — what those are part of stays visible.
   */
  async #wallets(ownerId: string | undefined, wallets: readonly string[]): Promise<Mine[]> {
    if (!ownerId) return [];
    const all = await this.#d.funds?.walletsOf?.(ownerId).catch(() => undefined);
    const out: Mine[] = [];
    for (const wallet of (wallets.length > 0 ? wallets : (all?.yours ?? [])).slice(0, 20)) {
      try {
        const { me, stake } = await this.#me(ownerId, wallet);
        out.push({ wallet, me, stake });
      } catch {
        // Not theirs, or a wallet cardafin only watches: it is simply not one they can act with.
      }
    }
    for (const wallet of (all?.removed ?? []).slice(0, 40)) {
      try {
        const stake = stakeCredentialOf(wallet).hash;
        // No key of it is known here any more: it is recognised by the stake part of its addresses alone.
        out.push({ wallet, stake, removed: true, me: { key: `removed:${stake}`, address: { payment: { kind: "key", hash: `removed:${stake}` }, stake: { kind: "key", hash: stake } } } });
      } catch {
        // Not a stake address: nothing to recognise it by.
      }
    }
    return out;
  }

  async #view(kind: Kind, held: Held, all: readonly Mine[]): Promise<ContractView> {
    // A contract seen through a wallet still on the profile is seen through that; a removed wallet only when no other is part of it.
    const here = all.filter((m) => !m.removed);
    const there = all.filter((m) => m.removed && held.parties.includes(m.stake));
    const live = here.filter((m) => held.parties.includes(m.me.key) || held.parties.includes(m.stake));
    const mine: readonly Mine[] = live.length > 0 || there.length === 0 ? here : there;
    const inst = this.#instance(kind, held);
    const now = this.#d.clock.now();
    const script = this.#script(kind);
    const roles = kind.roles(inst.datum);
    const isThem = (m: { me: Me; stake: string }, key: string | null, address: Address | null): boolean => (key !== null && m.me.key === key) || (address?.stake != null && address.stake.hash === m.stake) || (address !== null && address.payment.hash === m.me.key);
    const yours = (key: string | null, address: Address | null): boolean => mine.some((m) => isThem(m, key, address));
    // Somebody who is a party acts as that party: they are not offered their own sale to buy with another wallet of theirs.
    const asParty = mine.filter((m) => !m.removed && roles.some((r) => isThem(m, r.key, r.address)));
    const acting = asParty.length > 0 ? asParty : mine.filter((m) => !m.removed);
    const facts = kind.facts(inst).map((f) => ({ ...f, ...(f.amount ? { amount: { unit: f.amount.unit, quantity: f.amount.quantity.toString() } } : {}) }));
    const units = [...new Set([...Object.keys(held.value), ...facts.flatMap((f) => (f.amount ? [f.amount.unit] : [])), ...held.history.flatMap((l) => [...(l.moved ?? []).map((m) => m.unit), ...Object.keys(l.emptied ?? {})])])].filter((u) => u !== "lovelace");
    const info = units.length > 0 && this.#d.assets ? await this.#d.assets.describe(units) : new Map();

    // Who is who, in words. Whoever made a step left their name on its line; anybody else is a short address.
    const made = held.history.flatMap((l) => (l.who ? [l.who] : []));
    const shortOf = (text: string): string => `${text.slice(0, 12)}…${text.slice(-6)}`;
    const keyAddress = (payment: string, stakeHash: string | null): Address => ({ payment: { kind: "key", hash: payment }, stake: stakeHash === null ? null : { kind: "key", hash: stakeHash } });
    const nameOf = (key: string | null, address: Address | null): string => {
      const w = made.find((x) => (key !== null && (x.key === key || x.payment === key)) || (address !== null && ((address.stake !== null && address.stake.hash === x.stake) || address.payment.hash === x.payment || address.payment.hash === x.key)));
      if (w?.name) return w.name;
      // Somebody the terms name by an address, known on cardafin when the contract was made.
      const known = (held.names ?? []).find((n) => (key !== null && n.key === key) || (address !== null && ((address.stake !== null && address.stake.hash === n.stake) || address.payment.hash === n.key)));
      if (known) return known.name;
      if (address) return shortOf(addressText(address, this.#d.network));
      if (w) return shortOf(addressText(keyAddress(w.payment, w.stake), this.#d.network));
      return key === null ? "somebody" : `key ${key.slice(0, 8)}…`;
    };
    const amount = (unit: string, quantity: bigint): string => amountWords(unit, quantity, info);
    const tell: Teller = {
      me: (key, address = null) => yours(key, address),
      name: (key, address = null) => nameOf(key, address),
      amount: (token: Token, quantity) => amount(unitOf(token), quantity),
      things(value) {
        const assets = assetsOf(value);
        const parts = Object.entries(assets).filter(([unit]) => unit !== "lovelace").map(([unit, q]) => amount(unit, q));
        // Beside a token lies the ADA the network wants there; more than that was put in as money.
        const beside = BigInt(held.beside ?? BESIDE);
        const money = (assets.lovelace ?? 0n) - beside;
        if (parts.length === 0 || money > 0n) parts.push(amount("lovelace", money > 0n ? money : (assets.lovelace ?? 0n)));
        return joined(parts);
      },
    };
    /** A step, said to the one who looks: who made it, and what moved. Null for a line that names nobody. */
    const said = (l: HistoryLine): string | null => {
      const by = l.who;
      if (!by) return null;
      const isBy = (hd: Holder): boolean => hd !== "contract" && (hd.key === by.payment || hd.key === by.key || (hd.stake !== null && hd.stake === by.stake));
      const person = (hd: Exclude<Holder, "contract">): string => (yours(null, keyAddress(hd.key, hd.stake)) ? "you" : nameOf(null, keyAddress(hd.key, hd.stake)));
      const put: string[] = [];
      const took: string[] = [];
      const paid = new Map<string, string[]>();
      const went = new Map<string, string[]>();
      // Money put into a contract that holds no token: ₳2 of it is not part of the deal. The contract keeps it
      // for its own use (the network wants some ADA in every output) and it comes back when the contract ends.
      const moves = l.moved ?? [];
      const keeps = l.action === "open" && moves.length > 0 && moves.every((m) => m.unit === "lovelace" && m.to === "contract") ? BigInt(held.beside ?? BESIDE) : 0n;
      let kept = 0n;
      for (const m of moves) {
        let quantity = BigInt(m.quantity);
        if (keeps > 0n && kept === 0n && quantity > keeps) {
          quantity -= keeps;
          kept = keeps;
        }
        const words = amount(m.unit, quantity);
        if (m.from !== "contract" && isBy(m.from)) {
          if (m.to === "contract") put.push(words);
          else paid.set(person(m.to), [...(paid.get(person(m.to)) ?? []), words]);
        } else if (m.from === "contract" && m.to !== "contract") {
          if (isBy(m.to)) took.push(words);
          else went.set(person(m.to), [...(went.get(person(m.to)) ?? []), words]);
        }
      }
      const clauses = [...(put.length ? [`put in ${joined(put)}`] : []), ...[...paid].map(([to, what]) => `paid ${joined(what)} to ${to}`), ...(took.length ? [`took out ${joined(took)}`] : [])];
      const who = yours(by.key, keyAddress(by.payment, by.stake)) ? "You" : nameOf(by.key, keyAddress(by.payment, by.stake));
      // Somebody who moved nothing of their own (they said they are still here, or paid out what others get) is simply named.
      return [
        clauses.length ? `${who} ${joined(clauses)}.` : `By ${who === "You" ? "you" : who}.`,
        ...[...went].map(([to, what]) => `${joined(what)} went to ${to}.`),
        ...(kept > 0n ? [`${amount("lovelace", kept)} more is kept in the contract for its own use. It comes back when the contract ends.`] : []),
      ].join(" ");
    };
    const last = held.history.at(-1);
    let outcome: string | null = null;
    if (held.status === "over" && !held.pending && last) {
      if (last.action === "lost") outcome = last.label;
      else if (last.who && last.emptied) outcome = kind.outcome({ action: last.action, by: { key: last.who.key, address: keyAddress(last.who.payment, last.who.stake) }, datum: inst.datum, value: valueFrom(last.emptied) }, tell);
    }
    const standing: Say | null = held.status === "open" && !held.pending ? kind.standing(inst, tell, now) : null;
    return {
      id: held.id,
      kind: kind.id,
      title: kind.title,
      status: held.status,
      standIn: this.#d.standIn,
      note: this.#d.standIn ? STAND_IN_NOTE : "",
      address: scriptAddress(script.hash, this.#d.network),
      holds: held.value,
      // On its way to a block: the page says so, asks again by itself, and offers nothing meanwhile.
      waiting: held.pending ? { txHash: held.pending.txId, since: held.pending.sentAt, note: WAITING_NOTE } : null,
      facts,
      parties: roles.map((r) => ({ role: r.role, name: kind.parties.find((p) => p.role === r.role)?.name ?? r.role.charAt(0).toUpperCase() + r.role.slice(1), known: r.key !== null || r.address !== null, you: yours(r.key, r.address), who: r.key !== null || r.address !== null ? nameOf(r.key, r.address) : null })),
      // Once it is over: what happened, in one line, for the one who looks. While it is open: where it stands for them.
      outcome,
      standing,
      actions:
        held.status !== "open"
          ? []
          : held.pending
            ? kind.actions.map((a: ActionDef<unknown>) => ({ name: a.name, label: a.label, fields: a.fields ?? [], wallets: [], cannot: "Waiting for the network." }))
            : kind.actions.map((a: ActionDef<unknown>) => {
              const able = acting.filter((m) => a.cannot(inst, m.me, now) === null).map((m) => m.wallet);
              return { name: a.name, label: a.label, fields: a.fields ?? [], wallets: able, cannot: able.length > 0 ? null : acting.length > 0 ? a.cannot(inst, acting[0]!.me, now) : "Sign in to do this." };
            }),
      // Only through a wallet that was taken off the profile: it can be read, and only that wallet can act in it.
      fromRemovedWallet: mine.length > 0 && mine.every((m) => m.removed === true) ,
      history: held.history.map((l) => ({ at: l.at, by: l.by, action: l.action, label: l.label, said: said(l) })),
      tokens: Object.fromEntries([...info].map(([unit, i]) => [unit, { name: i.name, ticker: i.ticker, decimals: i.decimals }])),
      openedAt: held.openedAt,
      updatedAt: held.updatedAt,
    };
  }

  async one(id: unknown, ownerId: string | undefined, wallets: readonly string[]): Promise<unknown> {
    const held = typeof id === "string" ? await this.#get(id) : undefined;
    if (!held) throw new CardafinError("INVALID_REQUEST", "no such contract", { field: "id" });
    return { contract: await this.#view(this.#kind(held.kind), held, await this.#wallets(ownerId, wallets)) };
  }

  /** Contracts you are a party to: one of your keys signs in it, or one of your addresses is paid by it. */
  async mine(ownerId: string, wallets: readonly string[]): Promise<unknown> {
    const mine = await this.#wallets(ownerId, wallets);
    const held = await Promise.all((await this.#d.store.of([...new Set(mine.flatMap((m) => (m.removed ? [m.stake] : [m.me.key, m.stake])))], 100)).map((h) => this.#settled(h)));
    return { contracts: await Promise.all(held.map((h) => this.#view(this.#kind(h.kind), h, mine))), use: this.#use() };
  }

  // --- for the module that knows the wallets (ports/ties.ts) ----------------------------------------

  /** Open contracts any of these stake addresses is a party to. */
  async openFor(stakeAddresses: readonly string[]): Promise<TiedContract[]> {
    const stakes = stakeAddresses.flatMap((a) => { try { return [stakeCredentialOf(a).hash]; } catch { return []; } });
    if (stakes.length === 0) return [];
    const mine: Mine[] = stakes.map((stake, i) => ({ wallet: stakeAddresses[i]!, stake, removed: true, me: { key: `removed:${stake}`, address: { payment: { kind: "key", hash: `removed:${stake}` }, stake: { kind: "key", hash: stake } } } }));
    const out: TiedContract[] = [];
    for (const h of await this.#d.store.of(stakes, 100)) {
      const held = await this.#settled(h);
      if (held.status !== "open") continue;
      const view = await this.#view(this.#kind(held.kind), held, mine);
      const line = view.standing ? view.standing.map((part) => (typeof part === "string" ? part : new Date(part.at).toISOString().slice(0, 10))).join("") : null;
      out.push({ id: held.id, kind: held.kind, title: view.title, status: held.status, line });
    }
    return out;
  }

  /** Steps of contracts kept here (stand-ins) that moved something of these stake addresses. Newest first. */
  async standInSteps(stakeAddresses: readonly string[], limit: number): Promise<ContractStep[]> {
    if (!this.#d.standIn) return [];
    const byStake = new Map<string, string>();
    for (const a of stakeAddresses) { try { byStake.set(stakeCredentialOf(a).hash, a); } catch { /* not a stake address */ } }
    if (byStake.size === 0) return [];
    const mine: Mine[] = [...byStake].map(([stake, wallet]) => ({ wallet, stake, removed: true, me: { key: `removed:${stake}`, address: { payment: { kind: "key", hash: `removed:${stake}` }, stake: { kind: "key", hash: stake } } } }));
    const out: ContractStep[] = [];
    for (const held of await this.#d.store.of([...byStake.keys()], 100)) {
      const kind = this.#kind(held.kind);
      const view = await this.#view(kind, held, mine);
      const beside = BigInt(held.beside ?? BESIDE);
      held.history.forEach((l, step) => {
        const gave: Record<string, bigint> = {};
        const got: Record<string, bigint> = {};
        let wallet: string | null = l.who ? (byStake.get(l.who.stake) ?? null) : null;
        const onlyAda = l.action === "open" && (l.moved ?? []).every((m) => m.unit === "lovelace");
        for (const m of l.moved ?? []) {
          const from = m.from !== "contract" && m.from.stake !== null ? byStake.get(m.from.stake) : undefined;
          const to = m.to !== "contract" && m.to.stake !== null ? byStake.get(m.to.stake) : undefined;
          // The ADA a contract keeps for its own use is not part of what was put in (see `said`).
          const q = BigInt(m.quantity) - (onlyAda && m.to === "contract" && BigInt(m.quantity) > beside ? beside : 0n);
          if (from && !to) gave[m.unit] = (gave[m.unit] ?? 0n) + q;
          if (to && !from) { got[m.unit] = (got[m.unit] ?? 0n) + q; wallet ??= to; }
        }
        if (Object.keys(gave).length === 0 && Object.keys(got).length === 0 && wallet === null) return;
        const text = (v: Record<string, bigint>): Record<string, string> => Object.fromEntries(Object.entries(v).map(([u, q]) => [u, q.toString()]));
        out.push({ contractId: held.id, step, at: l.at, kind: held.kind, title: view.title, label: l.label, said: view.history[step]?.said ?? null, gave: text(gave), got: text(got), wallet });
      });
    }
    return out.sort((a, b) => b.at - a.at).slice(0, limit);
  }

  async see(ownerId: string, what: { kind?: unknown; id?: unknown }): Promise<void> {
    if (typeof what.id === "string" && (await this.#d.store.get(what.id))) return this.#d.store.see(ownerId, `one:${what.id}`, this.#d.clock.now());
    return this.#d.store.see(ownerId, `kind:${this.#kind(what.kind).id}`, this.#d.clock.now());
  }

  /** What you opened last: kinds and contracts, the newest first. */
  async seen(ownerId: string, wallets: readonly string[]): Promise<unknown> {
    const mine = await this.#wallets(ownerId, wallets);
    const out: unknown[] = [];
    for (const s of await this.#d.store.seen(ownerId, 30)) {
      const [sort, id] = [s.what.slice(0, s.what.indexOf(":")), s.what.slice(s.what.indexOf(":") + 1)];
      if (sort === "kind") {
        const k = kindById(id);
        if (k) out.push({ at: s.at, kind: { id: k.id, title: k.title, summary: k.summary, tags: k.tags, picture: k.picture } });
      } else {
        const held = await this.#get(id);
        if (held) out.push({ at: s.at, contract: await this.#view(this.#kind(held.kind), held, mine) });
      }
    }
    return { seen: out };
  }
}
