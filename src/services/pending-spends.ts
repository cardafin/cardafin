// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Coins on their way out. What the server reads of a wallet can be a few
// seconds behind the node: a transaction it has just handed over is not in
// the reader's view yet, so the coins it spends are still listed. A second
// transaction built right then could pick those same coins, and the node
// would refuse it ("inputs are spent").
//
// So the inputs of every transaction this server submits are remembered
// here (the accounts, assets and contracts modules each say so when the
// network takes one), and the accounts module's `spendable` leaves them out
// of what can be spent —
// for `HOLD_MS`, by when any reader has caught up, or the transaction is
// known not to have arrived and its coins are free again. Once the reader
// shows a coin as spent, leaving it out changes nothing, so nothing has to
// be forgotten sooner. The change of that first transaction is never added
// by hand: it is used when the reader lists it, which is when it is on chain.
//
// The reader can also be between the two: it has dropped the coin that was
// spent and does not list the change yet (seen on a devnet, where a block
// comes every second and the indexer follows a moment later). Nothing is
// held back then, and yet the account looks empty. So the transactions
// themselves are remembered too: whose coins they spend (the accounts module
// says which account each coin it lists is in, `listed`) and the addresses
// they pay. One that spent the account's coins and pays it an output the
// reader does not list is change still to come (`awaited`), and short of
// funds means "wait" then as well. A transaction of someone else's that pays
// the account is not waited for: that is not "your last payment".
//
// Kept in memory, per chain (`pendingFor`): every module that submits for the
// same network shares one, whichever of them asks what an account can spend.

import { CardafinError } from "../core/errors.ts";
import type { Result } from "../core/result.ts";
import { encodeTx, inspectTx } from "../core/tx.ts";
import type { Utxo } from "../core/types.ts";
import { utxoRef } from "../core/types.ts";

/** How long a submitted transaction's inputs are left out of coin selection. */
export const HOLD_MS = 90_000;

/** How long it is remembered which account a listed coin is in: longer than a quote may wait to be signed (15 minutes). */
export const LISTED_MS = 20 * 60_000;

/** What a person is told when a transaction is refused because its coins are already spent. */
export const STILL_ON_ITS_WAY = "Your last payment is still on its way. Try again in a few seconds.";

export class PendingSpends {
  readonly #until = new Map<string, number>();
  /** Transactions handed to the network: how long they are waited for, the accounts whose coins they spend, the addresses they pay. */
  readonly #sent = new Map<string, { until: number; by: string[]; to: string[] }>();
  /** Which account (its stake address) a coin the reader listed is in. */
  readonly #owner = new Map<string, { owner: string; until: number }>();
  #pruned = 0;
  readonly #holdMs: number;

  constructor(holdMs: number = HOLD_MS) {
    this.#holdMs = holdMs;
  }

  #sweep(now: number): void {
    for (const [ref, until] of this.#until) if (until <= now) this.#until.delete(ref);
    for (const [hash, sent] of this.#sent) if (sent.until <= now) this.#sent.delete(hash);
    // The listed coins are many more: looked through once a minute.
    if (now - this.#pruned >= 60_000 || now < this.#pruned) {
      this.#pruned = now;
      for (const [ref, listed] of this.#owner) if (listed.until <= now) this.#owner.delete(ref);
    }
  }

  /** The reader lists these coins for the account `owner` (its stake address): a transaction that spends one is that account's. */
  listed(owner: string, utxos: readonly Utxo[], now: number): void {
    for (const u of utxos) this.#owner.set(utxoRef(u), { owner, until: now + LISTED_MS });
  }

  /** These coins ("<tx>#<index>") were just spent by a transaction handed to the network. */
  note(refs: Iterable<string>, now: number): void {
    this.#sweep(now);
    for (const ref of refs) {
      this.#until.set(ref, now + this.#holdMs);
      // A coin of a transaction that is waited for is being spent: that transaction has arrived.
      this.#sent.delete(ref.slice(0, ref.indexOf("#")));
    }
  }

  /**
   * A transaction that was just accepted for sending: its inputs are held.
   * The whole transaction, or `{ body }` for its body alone. Its collateral
   * is not held: that is spent only if a script fails. What cannot be read
   * holds nothing.
   */
  noteTx(tx: Uint8Array | { body: Uint8Array }, now: number): void {
    const read = inspectTx(tx instanceof Uint8Array ? tx : encodeTx(tx.body, []));
    if (!read.ok) return;
    const refs = read.value.inputs.map((i) => `${i.txHash}#${i.outputIndex}`);
    this.note(refs, now);
    const by = [...new Set(refs.map((ref) => this.#owner.get(ref)).filter((l) => l !== undefined && l.until > now).map((l) => l!.owner))];
    this.#sent.set(read.value.hash, { until: now + this.#holdMs, by, to: read.value.outputs.map((o) => o.address) });
  }

  /**
   * How many transactions on their way spent coins of the account `owner`,
   * pay an address of it (`mine`), and have no output among `utxos`, the
   * account's coins as the reader lists them now: their change is still to
   * come. Once the reader lists a coin of a transaction, or the wait is
   * over, it counts no more.
   */
  awaited(utxos: readonly Utxo[], now: number, owner: string, mine: (address: string) => boolean): number {
    this.#sweep(now);
    if (this.#sent.size === 0) return 0;
    const listed = new Set(utxos.map((u) => u.txHash));
    let count = 0;
    for (const [hash, sent] of this.#sent) if (!listed.has(hash) && sent.by.includes(owner) && sent.to.some(mine)) count += 1;
    return count;
  }

  /** Is this coin being spent by something on its way? */
  holds(ref: string, now: number): boolean {
    const until = this.#until.get(ref);
    return until !== undefined && until > now;
  }

  /** The coins that can be built on: `utxos` without the ones on their way out. `held` is how many were left out. */
  spendable(utxos: readonly Utxo[], now: number): { utxos: Utxo[]; held: number } {
    this.#sweep(now);
    if (this.#until.size === 0) return { utxos: [...utxos], held: 0 };
    const free = utxos.filter((u) => !this.#until.has(utxoRef(u)));
    return { utxos: free, held: utxos.length - free.length };
  }

  get size(): number {
    return this.#until.size;
  }

  /** How many transactions are waited for. */
  get waiting(): number {
    return this.#sent.size;
  }
}

const shared = new WeakMap<object, PendingSpends>();

/**
 * The one `PendingSpends` of a chain: keyed by its account reader, the object
 * every module of one server is handed (ChainPorts.accounts).
 */
export function pendingFor(reader: object): PendingSpends {
  let found = shared.get(reader);
  if (!found) {
    found = new PendingSpends();
    shared.set(reader, found);
  }
  return found;
}

/** The network (the node, an API in front of it, or the test network) saying a transaction's coins are gone. */
export function saysInputsSpent(message: string): boolean {
  return /All inputs are spent|BadInputsUTxO|already been spent|already been included|does not exist,? or was already spent/i.test(message);
}

/**
 * A refused submission, as a person should read it: "inputs are spent" right
 * after one's own transaction is that transaction still on its way, said so;
 * anything else is handed on as it came.
 */
export function plainRefusal<T>(refused: Result<T>): Result<T> {
  if (refused.ok || !saysInputsSpent(refused.error.message)) return refused;
  return { ok: false, error: new CardafinError("CONFLICT", STILL_ON_ITS_WAY, { reason: "inputs-spent", said: refused.error.message.slice(0, 600) }) };
}

/**
 * A refusal for want of funds while coins of the account are on their way
 * out: the change they bring is not there yet, and that is the reason. Any
 * other answer is handed on as it came.
 */
export function shortWhileHeld<T>(result: Result<T>, held: number): Result<T> {
  if (result.ok || held === 0 || result.error.code !== "INSUFFICIENT_FUNDS") return result;
  return { ok: false, error: new CardafinError("CONFLICT", STILL_ON_ITS_WAY, { reason: "coins-on-their-way", held }) };
}

/**
 * The coins a ledger refusal names as gone ("<tx>#<index>"), read out of
 * `BadInputsUTxO (… TxIn (TxId {unTxId = SafeHash "…"}) (TxIx {unTxIx = 0}) …)`.
 * Empty when it names none (another API's words, or another refusal).
 */
export function badInputsNamed(said: string): string[] {
  const at = said.indexOf("BadInputsUTxO");
  if (at < 0) return [];
  const end = said.indexOf("ConwayUtxowFailure", at);
  const part = end < 0 ? said.slice(at) : said.slice(at, end);
  return [...part.matchAll(/SafeHash \\*"([0-9a-f]{64})\\*"\}\) \(TxIx \{unTxIx = (\d+)\}/g)].map((m) => `${m[1]}#${m[2]}`);
}
