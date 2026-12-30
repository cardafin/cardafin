// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Making your own tokens and NFTs — and burning them — from your own
// wallet. cardafin builds the transaction; the person's wallet signs it;
// nobody else's key is involved, cardafin's included.
//
//   * The policy is a native script locked to a payment key of the account
//     that pays (m/1852'/1815'/a'/0/0 when its key is known): `sig` alone —
//     you may mint more and burn for as long as you keep that wallet — or
//     `all [sig, before slot]` — nothing can be minted or burned under it
//     after that slot, so the supply is fixed for good. An NFT is one token
//     under a locked policy.
//   * The policy id is blake2b-224 of the script; the asset is policy id +
//     name. The script is kept (`token_policies`): it is the only way to mint
//     or burn under that policy again.
//   * CIP-25 metadata (label 721, version 1.0) names the token and carries an
//     NFT's picture. Ticker and decimals go in it too, for wallets and
//     indexers that read them there; the official home of a fungible token's
//     ticker and decimals is the Cardano Token Registry (CIP-26), which is a
//     separate, off-chain submission.
//   * Every transaction is time-limited (two hours, or the policy's lock if
//     sooner); an unsigned one expires after 15 minutes.

import type { Assets } from "../../core/assets.ts";
import { assetNameToHex, bytesToHex, hexToAssetName, hexToBytes, LOVELACE } from "../../core/assets.ts";
import { fail } from "../../core/errors.ts";
import { unitFingerprint } from "../../core/fingerprint.ts";
import type { Json } from "../../core/metadata.ts";
import { toMetadatum } from "../../core/metadata.ts";
import type { NativeScript } from "../../core/native-script.ts";
import { earliestBeforeSlot } from "../../core/native-script.ts";
import type { Result } from "../../core/result.ts";
import { ok } from "../../core/result.ts";
import type { Cip25Item, PolicyRule } from "../../core/token-meta.ts";
import { cip25Payload, cip68NameOf, cleanTokenDetails, DETAILS_LIMITS, isPicture, policyTerms } from "../../core/token-meta.ts";
import { encodeAuxiliaryData, encodeTx, policyIdOf, unsignedKeysOf, witnessesFrom } from "../../core/tx.ts";
import { badSignaturesOf } from "../../services/witnesses.ts";
import { buildTx } from "../../core/tx-build.ts";
import type { Utxo } from "../../core/types.ts";
import type { ChainPorts } from "../types.ts";
import type { Clock } from "../../ports/clock.ts";
import { changeOf, coinsOf, offers, payerOf, returnsOf } from "../../services/lending.ts";
import { plainRefusal, shortWhileHeld } from "../../services/pending-spends.ts";
import type { ExplorerAsset } from "../../ports/explorer.ts";
import type { AccountFunds } from "../../ports/funds.ts";
import type { PeopleDirectory } from "../../ports/people.ts";
import type { Session } from "../../ports/sessions.ts";
import type { MintItem, MintRecord, PolicyRecord, SqlTokenStore, TokenDetails } from "./store.ts";

/** An unsigned mint is kept this long, then dropped. */
export const MINT_OPEN_FOR_MS = 15 * 60 * 1000;
/** A mint must be on chain within this many slots of being built. */
export const TX_VALID_SLOTS = 2 * 3600;
/** At most this many mints waiting for a signature per person. */
export const MAX_OPEN_MINTS = 5;
/** The longest lock that can be set: ten years. */
export const MAX_LOCK_MS = 10 * 365 * 24 * 3600 * 1000;
/** A picture carried in the metadata itself: kept small, since every byte costs a fee. */
export const MAX_INLINE_IMAGE = 6_000;
export const MAX_DESCRIPTION = 300;
/** The most NFTs one transaction makes. */
export const MAX_COLLECTION = 20;
/** Metadata beyond this leaves too little room in a transaction for the rest of it. */
export const MAX_METADATA_BYTES = 11_000;

export type TokensDeps = {
  store: SqlTokenStore;
  funds: AccountFunds;
  chain: ChainPorts;
  clock: Clock;
  /** To say who made a token, by username. */
  people?: PeopleDirectory;
};

export type MintInput = {
  payFrom: string;
  /** A coin (an amount of one thing), one NFT, or several NFTs made together under one policy. */
  kind: "token" | "nft" | "collection";
  /** The token's name; for a collection, the collection's. */
  name: string;
  /** In the smallest unit, as a decimal string. An NFT is always 1. */
  quantity: string;
  ticker?: string;
  decimals?: number;
  description?: string;
  image?: string;
  /** A link about the token (https). */
  url?: string;
  /** A collection's NFTs. */
  items?: { name: string; description?: string; image?: string }[];
  /**
   * Mint under a policy of yours, or make a new one: `{ open: true }` (more can be made later),
   * or locked after a moment (ms). `{ lockAfter: null }` is open for a coin, and an hour for an NFT.
   */
  policy: { id: string } | { lockAfter: number | null } | { open: true };
  changeAddress?: string;
};

export type MintQuote = {
  id: string;
  txHex: string;
  expiresAt: number;
  summary: {
    action: "mint" | "burn";
    unit: string;
    fingerprint: string;
    policyId: string;
    name: string;
    ticker: string | null;
    decimals: number;
    kind: "token" | "nft";
    quantity: string;
    fee: string;
    /** Ada that travels with the new tokens (their min-ada), back to your own account. */
    minAda: string;
    lockedAfter: number | null;
    newPolicy: boolean;
    /** Everything this transaction makes: one entry, or a collection's NFTs. */
    items: { unit: string; fingerprint: string; name: string; quantity: string; image: string | null }[];
    /** The collection's name, when several NFTs are made together. */
    collection: string | null;
    /** Bytes of metadata written on chain. */
    metadataBytes: number;
    /** The stake address of another account of the same wallet whose ADA pays the fee, when the account itself is short of it. Null: it pays for itself. */
    feeFrom: string | null;
  };
};

export type TokenView = {
  unit: string;
  fingerprint: string;
  policyId: string;
  name: string;
  ticker: string | null;
  decimals: number;
  kind: "token" | "nft";
  /** Minted less burned, through cardafin. */
  supply: string;
  mints: number;
  burns: number;
  lastTxHash: string | null;
  lockedAfter: number | null;
  /** Whether more can be minted (or any burned) now. */
  open: boolean;
  payFrom: string;
  /** "open": more can be made later. "dated": until `lockedAfter`, then never. */
  rule: PolicyRule;
  /** Closed for good: nothing can be made or destroyed under its policy any more. */
  locked: boolean;
  description: string | null;
  image: string | null;
  url: string | null;
  collection: string | null;
  /** Whether its details can be changed here: a coin's are kept by cardafin; an NFT's are written on chain. */
  editable: boolean;
  createdAt: number;
};

/** A policy, as far as cardafin can tell what it allows. Known for tokens made here: the script is kept. */
export type PolicyView = {
  policyId: string;
  rule: PolicyRule;
  keys: string[];
  keysNeeded: number | null;
  /** When it closes (ms), if it does. */
  lockedAfter: number | null;
  open: boolean;
  locked: boolean;
  script: NativeScript;
};

export type TokenInfo = {
  unit: string;
  fingerprint: string;
  policyId: string;
  assetNameHex: string;
  name: string;
  ticker: string | null;
  decimals: number;
  kind: "token" | "nft" | "unknown";
  image: string | null;
  description: string | null;
  url: string | null;
  collection: string | null;
  /** Made through cardafin on this network: its details are kept here, registry-style. */
  madeHere: boolean;
  madeBy: { username: string; displayName: string | null } | null;
  /** Null when cardafin never saw the policy's script: it cannot say what it allows. */
  policy: PolicyView | null;
  /** From the chain, when the server reads one. */
  chain: Pick<ExplorerAsset, "supply" | "holderCount" | "mints" | "txs" | "txCount"> | null;
  /** Named the CIP-68 way: which kind, and what its reference token says, when the chain reader knows it. */
  cip68: { label: number; kind: string; referenceUnit: string; reference: { name: string | null; description: string | null; image: string | null; ticker: string | null; decimals: number } | null } | null;
};

const NAME_RE = /^[\x20-\x7e]{1,32}$/;

/** A small picture for an NFT given none: its initials on a colour, as an SVG data URI. */
export function generatedImage(name: string): string {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const initials = name.replace(/[^A-Za-z0-9 ]/g, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join("") || "#";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue} 70% 62%)"/><stop offset="1" stop-color="hsl(${(hue + 60) % 360} 60% 32%)"/></linearGradient></defs><rect width="96" height="96" rx="14" fill="url(#g)"/><text x="48" y="60" font-family="sans-serif" font-size="30" font-weight="700" text-anchor="middle" fill="#fff">${initials}</text></svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

/** Can this picture be written into a transaction's metadata? A link, or a data URI small enough. */
const fitsOnChain = (image: string): boolean => !image.startsWith("data:") || image.length <= MAX_INLINE_IMAGE;

type Made = { unit: string; name: string; quantity: bigint; description: string | null; image: string | null; url: string | null; collection: string | null };

export class TokensService {
  readonly #d: TokensDeps;

  constructor(deps: TokensDeps) {
    this.#d = deps;
  }

  #now(): number {
    return this.#d.clock.now();
  }

  async #slot(): Promise<Result<number>> {
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    return ok(await this.#d.chain.submitter.currentSlot());
  }

  #policyView(p: PolicyRecord, slot: number | null): PolicyView {
    const terms = policyTerms(p.script, slot ?? 0);
    const open = slot === null ? terms.closesAtSlot === null : terms.openNow;
    return { policyId: p.policyId, rule: terms.rule, keys: terms.keys, keysNeeded: terms.keysNeeded, lockedAfter: p.lockedAfterAt, open, locked: slot !== null && terms.lockedForGood, script: p.script };
  }

  /** Your tokens: everything minted through cardafin, by unit, with what is left of it. */
  async list(session: Session): Promise<{ tokens: TokenView[]; shelf: Record<string, boolean> }> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    const policies = new Map((await this.#d.store.policies(owner)).map((p) => [p.policyId, p]));
    const details = new Map((await this.#d.store.detailsOf(owner)).map((d) => [d.unit, d]));
    const slot = this.#d.chain.submitter ? await this.#d.chain.submitter.currentSlot() : null;
    const byUnit = new Map<string, TokenView>();
    for (const m of await this.#d.store.mints(owner)) {
      if (m.status !== "minted") continue;
      const p = policies.get(m.policyId);
      const view = p ? this.#policyView(p, slot) : null;
      const lock = p?.lockedAfterSlot ?? null;
      const made = m.quantity > 0n && m.items?.length ? m.items.map((i) => ({ unit: i.unit, name: i.name, quantity: BigInt(i.quantity) })) : [{ unit: m.unit, name: m.name, quantity: m.quantity }];
      for (const one of made) {
        const d = details.get(one.unit);
        const t = byUnit.get(one.unit) ?? {
          unit: one.unit,
          fingerprint: unitFingerprint(one.unit),
          policyId: m.policyId,
          name: one.name,
          ticker: d?.ticker ?? m.ticker,
          decimals: m.decimals,
          kind: m.kind,
          supply: "0",
          mints: 0,
          burns: 0,
          lastTxHash: null,
          lockedAfter: p?.lockedAfterAt ?? null,
          open: lock === null || (slot !== null && slot < lock),
          payFrom: p?.payFrom ?? m.payFrom,
          rule: view?.rule ?? "other",
          locked: view?.locked ?? false,
          description: d?.description ?? null,
          image: d?.image ?? null,
          url: d?.url ?? null,
          collection: d?.collection ?? null,
          editable: m.kind === "token",
          createdAt: m.createdAt,
        };
        t.supply = (BigInt(t.supply) + one.quantity).toString();
        if (one.quantity > 0n) t.mints += 1;
        else t.burns += 1;
        t.lastTxHash = m.txHash;
        byUnit.set(one.unit, t);
      }
    }
    return { tokens: [...byUnit.values()], shelf: Object.fromEntries(await this.#d.store.shelf(owner)) };
  }

  /** Build a mint: a new token, an NFT or a collection of them, or more of one of yours. */
  async quoteMint(session: Session, input: MintInput): Promise<Result<MintQuote>> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    if ((await this.#d.store.openCount(owner)) >= MAX_OPEN_MINTS) return fail("RATE_LIMITED", "you have several mints waiting for your signature: finish or cancel one first");
    const name = input.name.trim();
    const collection = input.kind === "collection";
    if (collection ? name.length < 1 || name.length > 50 : !NAME_RE.test(name)) return fail("INVALID_REQUEST", "a token's name is 1–32 plain characters (letters, digits, spaces, punctuation)", { field: "name" });
    const kind = input.kind === "token" ? "token" : "nft";
    const cleaned = cleanTokenDetails({ ticker: kind === "token" ? (input.ticker ?? null) : null, decimals: kind === "nft" ? 0 : (input.decimals ?? 0), url: input.url ?? null });
    if (!cleaned.ok) return cleaned;
    const { ticker, decimals, url } = cleaned.value;
    if (decimals > 12) return fail("INVALID_REQUEST", "decimals is a whole number 0–12", { field: "decimals" });
    if (!/^[0-9]{1,20}$/.test(input.quantity)) return fail("INVALID_AMOUNT", "the amount is a whole number of the smallest unit", { field: "quantity" });
    const quantity = kind === "nft" ? 1n : BigInt(input.quantity);
    if (quantity <= 0n || quantity > 2n ** 63n - 1n) return fail("INVALID_AMOUNT", "mint at least one, and at most 2^63 − 1, of the smallest unit", { field: "quantity" });

    // What is being made: one thing, or each NFT of a collection.
    const wanted = collection ? (input.items ?? []) : [{ name, ...(input.description !== undefined ? { description: input.description } : {}), ...(input.image !== undefined ? { image: input.image } : {}) }];
    if (collection && (wanted.length < 1 || wanted.length > MAX_COLLECTION)) return fail("INVALID_REQUEST", `a collection is made 1 to ${MAX_COLLECTION} tokens at a time: make the rest under the same policy afterwards`, { field: "items" });
    const parts: { name: string; description: string; image: string | null }[] = [];
    for (const [i, w] of wanted.entries()) {
      const itemName = String(w.name ?? "").trim();
      if (!NAME_RE.test(itemName)) return fail("INVALID_REQUEST", "a token's name is 1–32 plain characters (letters, digits, spaces, punctuation)", { field: collection ? `items.${i}.name` : "name" });
      if (parts.some((p) => p.name === itemName)) return fail("INVALID_REQUEST", `two tokens cannot share a name: ${itemName}`, { field: `items.${i}.name` });
      const description = w.description?.trim() ?? "";
      if (description.length > MAX_DESCRIPTION) return fail("INVALID_REQUEST", `a description is at most ${MAX_DESCRIPTION} characters`, { field: collection ? `items.${i}.description` : "description" });
      let image = w.image?.trim() || null;
      // An NFT's picture lives on chain, so it must be a link or tiny; a coin's logo is kept by cardafin and may be bigger.
      const limit = kind === "nft" ? MAX_INLINE_IMAGE : DETAILS_LIMITS.logoChars;
      if (image !== null && !isPicture(image, limit)) {
        return fail("INVALID_REQUEST", `a picture is an https:// or ipfs:// link, or a small data:image/… (at most ${limit} characters)`, { field: collection ? `items.${i}.image` : "image" });
      }
      if (kind === "nft" && image === null) image = generatedImage(itemName);
      parts.push({ name: itemName, description, image });
    }

    const slot = await this.#slot();
    if (!slot.ok) return slot;
    const funds = await this.#d.funds.fundsOf(owner, input.payFrom, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!funds.ok) return funds;
    if (!funds.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    if (!funds.value.signingKeyHash) return fail("INVALID_REQUEST", "this account has no coins and shared no key: add ada to it, or connect its wallet again", { reason: "no-key" });

    // The policy: one of yours, or a new one locked to this account's key.
    let script: NativeScript;
    let newPolicy = false;
    let lockedAfter: number | null = null;
    if ("id" in input.policy) {
      const p = await this.#d.store.policy(input.policy.id);
      if (!p || p.ownerId !== owner) return fail("INVALID_REQUEST", "that is not a policy of yours", { field: "policy" });
      if (p.lockedAfterSlot !== null && slot.value >= p.lockedAfterSlot) return fail("INVALID_REQUEST", "this policy is locked: nothing more can be minted under it, ever", { reason: "locked" });
      script = p.script;
      lockedAfter = p.lockedAfterAt;
    } else {
      const sig: NativeScript = { type: "sig", keyHash: funds.value.signingKeyHash };
      const lock = "open" in input.policy ? null : kind === "nft" && input.policy.lockAfter === null ? this.#now() + 3600 * 1000 : input.policy.lockAfter;
      if (lock === null) script = sig;
      else {
        if (lock < this.#now() + 10 * 60 * 1000 || lock > this.#now() + MAX_LOCK_MS) return fail("INVALID_REQUEST", "a lock is at least 10 minutes and at most ten years from now", { field: "policy" });
        const lockSlot = slot.value + Math.floor((lock - this.#now()) / 1000);
        script = { type: "all", scripts: [sig, { type: "before", slot: lockSlot }] };
        lockedAfter = lock;
      }
      newPolicy = true;
    }
    const policyId = policyIdOf(script);

    const made: Made[] = [];
    for (const part of parts) {
      const nameHex = assetNameToHex(part.name);
      if (!nameHex.ok) return nameHex;
      const unit = policyId + nameHex.value;
      if (kind === "nft" && (await this.#supplyOf(owner, unit)) > 0n) return fail("INVALID_REQUEST", `this token exists only once: ${collection ? part.name : "this one"} already exists`, { reason: "exists" });
      made.push({ unit, name: part.name, quantity, description: part.description || null, image: part.image, url, collection: collection ? name : null });
    }

    // More of a coin you made: what was said about it stands (and can be edited), so say it again on chain.
    const kept = !collection && !newPolicy ? await this.#d.store.details(made[0]!.unit) : undefined;
    const said = kept && kept.ownerId === owner ? { ticker: kept.ticker, decimals: kept.decimals, description: kept.description, image: kept.image, url: kept.url } : { ticker, decimals, description: made[0]!.description, image: made[0]!.image, url };
    if (kept && kept.ownerId === owner && kept.decimals !== decimals && input.decimals !== undefined) return fail("INVALID_REQUEST", `this token has ${kept.decimals} decimals: that cannot change`, { field: "decimals" });

    // CIP-25 metadata: what each thing is called, and an NFT's picture.
    const entries: Cip25Item[] = made.map((m) => {
      const description = collection ? m.description : said.description;
      const image = collection ? m.image : said.image;
      const extra: { [k: string]: Json } = {};
      if (said.ticker) extra["ticker"] = said.ticker;
      if (said.decimals) extra["decimals"] = said.decimals;
      if (said.url) extra["url"] = said.url;
      if (m.collection) extra["collection"] = m.collection;
      return { assetName: m.name, name: m.name, ...(description ? { description } : {}), ...(image && fitsOnChain(image) ? { image } : {}), extra };
    });
    const payload = cip25Payload(policyId, entries);
    if (!payload.ok) return payload;
    const metadatum = toMetadatum(payload.value);
    if (!metadatum.ok) return metadatum;
    const auxData = encodeAuxiliaryData([{ label: 721, value: metadatum.value }]);
    if (auxData.length > MAX_METADATA_BYTES) return fail("INVALID_REQUEST", "that is too much to write in one transaction: make fewer at a time, or link the pictures (ipfs://…) rather than putting them in", { reason: "too-big", bytes: auxData.length });

    const to = funds.value.receiveAddress ?? funds.value.changeAddress;
    return this.#build(session, {
      action: "mint",
      script,
      policyId,
      made,
      kind,
      ticker: said.ticker,
      decimals: said.decimals,
      payFrom: input.payFrom,
      lockedAfter,
      newPolicy,
      slot: slot.value,
      utxos: funds.value.utxos,
      held: funds.value.held ?? 0,
      changeAddress: funds.value.changeAddress,
      outputs: [{ address: to, assets: Object.fromEntries(made.map((m) => [m.unit, m.quantity])) }],
      auxData,
    });
  }

  /** Build a burn: destroy some of a token of yours, held in the account you pay from. */
  async quoteBurn(session: Session, input: { unit: string; quantity: string; payFrom: string; changeAddress?: string }): Promise<Result<MintQuote>> {
    const owner = session.accountId;
    await this.#d.store.expireStale(this.#now());
    if ((await this.#d.store.openCount(owner)) >= MAX_OPEN_MINTS) return fail("RATE_LIMITED", "you have several mints waiting for your signature: finish or cancel one first");
    if (!/^[0-9a-f]{56,120}$/.test(input.unit)) return fail("INVALID_REQUEST", "unit is a policy id and an asset name, hex", { field: "unit" });
    if (!/^[0-9]{1,20}$/.test(input.quantity) || BigInt(input.quantity) <= 0n) return fail("INVALID_AMOUNT", "burn at least one of the smallest unit", { field: "quantity" });
    const quantity = BigInt(input.quantity);
    const policy = await this.#d.store.policy(input.unit.slice(0, 56));
    if (!policy || policy.ownerId !== owner) return fail("INVALID_REQUEST", "only tokens you made here can be burned here: their policy is yours", { field: "unit" });
    const slot = await this.#slot();
    if (!slot.ok) return slot;
    if (policy.lockedAfterSlot !== null && slot.value >= policy.lockedAfterSlot) return fail("INVALID_REQUEST", "this policy is locked: its tokens can no longer be minted or burned", { reason: "locked" });
    const funds = await this.#d.funds.fundsOf(owner, input.payFrom, input.changeAddress ? { changeAddress: input.changeAddress } : {});
    if (!funds.ok) return funds;
    if (!funds.value.changeAddress) return fail("INVALID_REQUEST", "cardafin does not know an address of this account for the change yet: your wallet can give one", { reason: "need-change-address" });
    const held = funds.value.utxos.reduce((n, u) => n + (u.assets[input.unit] ?? 0n), 0n);
    if (held < quantity) return fail("INSUFFICIENT_FUNDS", `this account holds ${held} of it: burn at most that, from the account that holds it`, { held: held.toString() });
    const last = (await this.#d.store.mints(owner)).filter((m) => m.status === "minted" && (m.unit === input.unit || m.items?.some((i) => i.unit === input.unit))).at(-1);
    const kept = await this.#d.store.details(input.unit);
    return this.#build(session, {
      action: "burn",
      script: policy.script,
      policyId: policy.policyId,
      made: [{ unit: input.unit, name: last?.items?.find((i) => i.unit === input.unit)?.name ?? (last?.unit === input.unit ? last.name : hexToAssetName(input.unit.slice(56))), quantity: -quantity, description: null, image: null, url: null, collection: null }],
      kind: last?.kind ?? "token",
      ticker: kept?.ticker ?? last?.ticker ?? null,
      decimals: last?.decimals ?? 0,
      payFrom: input.payFrom,
      lockedAfter: policy.lockedAfterAt,
      newPolicy: false,
      slot: slot.value,
      utxos: funds.value.utxos,
      held: funds.value.held ?? 0,
      changeAddress: funds.value.changeAddress,
      outputs: [],
      auxData: null,
    });
  }

  /** Minted less burned through cardafin, of one unit. */
  async #supplyOf(owner: string, unit: string): Promise<bigint> {
    let n = 0n;
    for (const m of await this.#d.store.mints(owner)) {
      if (m.status !== "minted") continue;
      const item = m.quantity > 0n ? m.items?.find((i) => i.unit === unit) : undefined;
      if (item) n += BigInt(item.quantity);
      else if (m.unit === unit && !(m.quantity > 0n && m.items?.length)) n += m.quantity;
    }
    return n;
  }

  async #build(
    session: Session,
    b: {
      action: "mint" | "burn";
      script: NativeScript;
      policyId: string;
      made: Made[];
      kind: "token" | "nft";
      ticker: string | null;
      decimals: number;
      payFrom: string;
      lockedAfter: number | null;
      newPolicy: boolean;
      slot: number;
      utxos: readonly Utxo[];
      /** Coins left out of `utxos` because a transaction just sent is spending them. */
      held: number;
      changeAddress: string;
      outputs: { address: string; assets: Assets }[];
      auxData: Uint8Array | null;
    },
  ): Promise<Result<MintQuote>> {
    const lockSlot = earliestBeforeSlot(b.script);
    const ttl = Math.min(b.slot + TX_VALID_SLOTS, lockSlot ?? Number.MAX_SAFE_INTEGER);
    const keyHash = keyOf(b.script);
    const first = b.made[0]!;
    const make = (utxos: readonly Utxo[], outputs: readonly { address: string; assets: Assets }[], changeAddress: string) =>
      buildTx({
        utxos,
        outputs,
        changeAddress,
        mint: Object.fromEntries(b.made.map((m) => [m.unit, m.quantity])),
        nativeScripts: [b.script],
        extraSigners: keyHash ? [keyHash] : [],
        ttl,
        ...(b.auxData ? { auxData: b.auxData } : {}),
      });
    let built = make(b.utxos, b.outputs, b.changeAddress);
    /** The account whose ADA pays instead, when the one the tokens are in is short of it. */
    let feeFrom: string | null = null;
    if (!built.ok && built.error.code === "INSUFFICIENT_FUNDS" && (built.error.details as { unit?: string } | undefined)?.unit === undefined) {
      // The account holds too little ADA (the one payments to a username land in holds hardly any): another account
      // of the same wallet pays, when that wallet signs for all of its accounts at once. Of this account only the
      // coins that hold what is burned go in, and what stays of them goes back to it; the rest of the change is the payer's.
      // The lenders' plain ADA first; then, as few as it takes, coins of theirs that hold tokens too, whose tokens go
      // straight back to the account they came out of (src/services/lending.ts).
      const lending = offers((await this.#d.funds.lendersOf?.(session.accountId, b.payFrom)) ?? []);
      if (lending.length > 0) {
        const burned = b.made.filter((m) => m.quantity < 0n).map((m) => [m.unit, -m.quantity] as const);
        const pool = [...b.utxos];
        const own: Utxo[] = [];
        for (const [unit, q] of burned) {
          while (own.reduce((n, u) => n + (u.assets[unit] ?? 0n), 0n) < q) {
            const next = pool.filter((u) => (u.assets[unit] ?? 0n) > 0n).sort((x, y) => ((y.assets[unit] ?? 0n) > (x.assets[unit] ?? 0n) ? 1 : -1))[0];
            if (!next) break;
            own.push(next);
            pool.splice(pool.indexOf(next), 1);
          }
        }
        const left: Assets = {};
        for (const u of own) for (const [unit, q] of Object.entries(u.assets)) left[unit] = (left[unit] ?? 0n) + q;
        for (const [unit, q] of burned) {
          if ((left[unit] ?? 0n) - q > 0n) left[unit] = left[unit]! - q;
          else delete left[unit];
        }
        const staying = Object.keys(left).some((unit) => unit !== LOVELACE) ? [{ address: b.changeAddress, assets: left }] : [];
        for (const offer of lending) {
          const again = make([...own, ...coinsOf(offer)], [...b.outputs, ...staying, ...returnsOf(offer)], changeOf(offer));
          if (again.ok) {
            built = again;
            feeFrom = payerOf(offer, again.value.inputs);
            break;
          }
          if (again.error.code !== "INSUFFICIENT_FUNDS") break;
        }
      }
    }
    if (!built.ok) return shortWhileHeld(built, b.held);
    const now = this.#now();
    const items: MintItem[] | null =
      b.action === "mint"
        ? b.made.map((m) => ({ unit: m.unit, name: m.name, quantity: m.quantity.toString(), ...(m.description ? { description: m.description } : {}), ...(m.image ? { image: m.image } : {}), ...(m.url ? { url: m.url } : {}), ...(m.collection ? { collection: m.collection } : {}) }))
        : null;
    const record: MintRecord = {
      id: this.#d.store.newId(),
      ownerId: session.accountId,
      policyId: b.policyId,
      script: b.script,
      unit: first.unit,
      quantity: first.quantity,
      kind: b.kind,
      name: first.name,
      ticker: b.ticker,
      decimals: b.decimals,
      payFrom: b.payFrom,
      status: "open",
      bodyHex: bytesToHex(built.value.bodyBytes),
      auxHex: b.auxData ? bytesToHex(b.auxData) : null,
      fee: built.value.fee,
      txHash: null,
      createdAt: now,
      expiresAt: now + MINT_OPEN_FOR_MS,
      items,
    };
    await this.#d.store.insertMint(record);
    const txHex = bytesToHex(encodeTx(built.value.bodyBytes, [], { nativeScripts: [b.script], ...(b.auxData ? { auxData: b.auxData } : {}) }));
    const minAda = b.outputs.length ? (built.value.outputs[0]?.assets[LOVELACE] ?? 0n) : 0n;
    return ok({
      id: record.id,
      txHex,
      expiresAt: record.expiresAt,
      summary: {
        action: b.action,
        unit: first.unit,
        fingerprint: unitFingerprint(first.unit),
        policyId: b.policyId,
        name: first.name,
        ticker: b.ticker,
        decimals: b.decimals,
        kind: b.kind,
        quantity: (first.quantity < 0n ? -first.quantity : first.quantity).toString(),
        fee: built.value.fee.toString(),
        minAda: minAda.toString(),
        lockedAfter: b.lockedAfter,
        newPolicy: b.newPolicy,
        items: b.made.map((m) => ({ unit: m.unit, fingerprint: unitFingerprint(m.unit), name: m.name, quantity: (m.quantity < 0n ? -m.quantity : m.quantity).toString(), image: m.image })),
        collection: first.collection,
        metadataBytes: b.auxData?.length ?? 0,
        feeFrom,
      },
    });
  }

  /** The wallet signed: add its witnesses to the transaction, with the policy and metadata, and submit. */
  async submit(session: Session, input: { id: string; witnessSetHex: string }): Promise<Result<{ txHash: string; unit: string; units: string[] }>> {
    await this.#d.store.expireStale(this.#now());
    const m = await this.#d.store.mint(input.id);
    if (!m || m.ownerId !== session.accountId) return fail("INVALID_REQUEST", "no such mint", { field: "id" });
    if (m.status === "expired") return fail("INVALID_REQUEST", "this ran out of time: start it again", { reason: "expired" });
    if (m.status !== "open") return fail("INVALID_REQUEST", `this is ${m.status}`, { reason: m.status });
    if (!this.#d.chain.submitter) return fail("NOT_CONFIGURED", "this server cannot submit transactions to a network yet");
    let witnessBytes: Uint8Array;
    try {
      witnessBytes = hexToBytes(input.witnessSetHex);
    } catch {
      return fail("INVALID_REQUEST", "witnessSetHex must be hex", { field: "witnessSetHex" });
    }
    const witnesses = witnessesFrom(witnessBytes);
    if (!witnesses.ok) return witnesses;
    // A wallet asked to sign what it can may have left a key out: say so here, rather than let the network refuse it.
    const unsigned = unsignedKeysOf(hexToBytes(m.bodyHex), witnesses.value);
    if (!unsigned.ok) return unsigned;
    if (unsigned.value.length > 0) {
      return fail("INVALID_REQUEST", "the wallet did not sign for every key this needs, so nothing was sent", { reason: "missing-signatures", missing: unsigned.value.length });
    }
    // Every signature must be over the very transaction this server built and showed.
    if (badSignaturesOf(hexToBytes(m.bodyHex), witnesses.value) > 0) {
      return fail("INVALID_SIGNATURE", "a signature is not over this transaction, so nothing was sent", { reason: "wrong-signature" });
    }
    const tx = encodeTx(hexToBytes(m.bodyHex), witnesses.value, { nativeScripts: [m.script], ...(m.auxHex ? { auxData: hexToBytes(m.auxHex) } : {}) });
    const submitted = await this.#d.chain.submitter.submitTx(tx);
    // "Inputs are spent" is the person's own last transaction still on its way, and is said so.
    if (!submitted.ok) return plainRefusal(submitted);
    // Its coins are on their way out: nothing is built on them until the chain shows them gone.
    this.#d.funds.submitted?.(tx);
    await this.#d.store.setStatus(m.id, "minted", submitted.value.txHash);
    const lockSlot = earliestBeforeSlot(m.script) ?? null;
    const slot = await this.#d.chain.submitter.currentSlot();
    const policy: PolicyRecord = {
      policyId: m.policyId,
      ownerId: m.ownerId,
      script: m.script,
      keyHash: keyOf(m.script) ?? "",
      lockedAfterSlot: lockSlot,
      lockedAfterAt: lockSlot === null ? null : this.#now() + (lockSlot - slot) * 1000,
      payFrom: m.payFrom,
      createdAt: this.#now(),
    };
    await this.#d.store.savePolicy(policy);
    // What was typed about each new thing is kept, registry-style; the first word stands until its maker edits it.
    for (const item of m.quantity > 0n ? (m.items ?? []) : []) {
      await this.#d.store.saveDetailsOnce({
        unit: item.unit,
        ownerId: m.ownerId,
        policyId: m.policyId,
        kind: m.kind,
        name: item.name,
        ticker: m.ticker,
        decimals: m.decimals,
        description: item.description ?? null,
        image: item.image ?? null,
        url: item.url ?? null,
        collection: item.collection ?? null,
        createdAt: this.#now(),
        updatedAt: this.#now(),
      });
    }
    return ok({ txHash: submitted.value.txHash, unit: m.unit, units: m.items?.map((i) => i.unit) ?? [m.unit] });
  }

  async cancel(session: Session, id: string): Promise<Result<true>> {
    const m = await this.#d.store.mint(id);
    if (!m || m.ownerId !== session.accountId) return fail("INVALID_REQUEST", "no such mint", { field: "id" });
    if (m.status !== "open") return fail("INVALID_REQUEST", `this is ${m.status}`);
    await this.#d.store.setStatus(id, "cancelled");
    return ok(true);
  }

  /**
   * Change a coin's details: ticker, description, picture, link. They are kept
   * by cardafin (as the token registry keeps them), so nothing is signed. An
   * NFT's details are written on chain with it, and stay as they were made.
   */
  async editDetails(session: Session, input: { unit: string; ticker?: string | null; description?: string | null; image?: string | null; url?: string | null }): Promise<Result<TokenDetails>> {
    const owner = session.accountId;
    let d = await this.#d.store.details(input.unit);
    if (!d) {
      // Made here before details were kept: start from what its mint said.
      const m = (await this.#d.store.mints(owner)).find((x) => x.status === "minted" && x.unit === input.unit && x.quantity > 0n);
      if (m) {
        await this.#d.store.saveDetailsOnce({ unit: m.unit, ownerId: owner, policyId: m.policyId, kind: m.kind, name: m.name, ticker: m.ticker, decimals: m.decimals, description: null, image: null, url: null, collection: null, createdAt: m.createdAt, updatedAt: m.createdAt });
        d = await this.#d.store.details(input.unit);
      }
    }
    if (!d || d.ownerId !== owner) return fail("INVALID_REQUEST", "only the details of a token you made here can be changed here", { field: "unit" });
    if (d.kind === "nft") return fail("INVALID_REQUEST", "the details of a token that exists only once are written on chain with it, and stay as they were made", { reason: "fixed" });
    const cleaned = cleanTokenDetails({
      ticker: input.ticker === undefined ? d.ticker : input.ticker,
      decimals: d.decimals,
      description: input.description === undefined ? d.description : input.description,
      url: input.url === undefined ? d.url : input.url,
      logo: input.image === undefined ? d.image : input.image,
    });
    if (!cleaned.ok) return cleaned;
    await this.#d.store.updateDetails(owner, d.unit, { ticker: cleaned.value.ticker, description: cleaned.value.description, image: cleaned.value.logo, url: cleaned.value.url }, this.#now());
    return ok((await this.#d.store.details(d.unit))!);
  }

  /** Put a token aside ("came unasked"), or keep it with your coins. Your own sorting; nothing on chain. */
  async setShelf(session: Session, unit: string, aside: boolean): Promise<Result<true>> {
    if (!/^[0-9a-f]{56,120}$/.test(unit)) return fail("INVALID_REQUEST", "unit is a policy id and an asset name, hex", { field: "unit" });
    await this.#d.store.setShelf(session.accountId, unit, aside, this.#now());
    return ok(true);
  }

  /**
   * One token, for anyone: what the chain says of it, what its maker keeps
   * here about it, what its policy allows (when it was made here, so the
   * script is known), and what its CIP-68 reference token says.
   */
  async info(unit: string): Promise<TokenInfo | null> {
    const explorer = this.#d.chain.explorer;
    const onChain = explorer ? await explorer.assetDetail(unit, 12) : null;
    const d = await this.#d.store.details(unit);
    const p = await this.#d.store.policy(unit.slice(0, 56));
    if (!onChain && !d) return null;
    const slot = this.#d.chain.submitter ? await this.#d.chain.submitter.currentSlot() : null;
    const described = (await this.#d.chain.assets.describe([unit])).get(unit);
    const named = cip68NameOf(unit);
    let cip68: TokenInfo["cip68"] = null;
    if (named) {
      const ref = named.kind === "reference" ? undefined : (await this.#d.chain.assets.describe([named.referenceUnit])).get(named.referenceUnit);
      cip68 = { label: named.label, kind: named.kind, referenceUnit: named.referenceUnit, reference: ref ? { name: ref.name, description: ref.description, image: ref.image, ticker: ref.ticker, decimals: ref.decimals } : null };
    }
    const ref = cip68?.reference ?? null;
    const maker = d && this.#d.people ? await this.#d.people.get(d.ownerId) : undefined;
    const assetNameHex = unit.slice(56);
    return {
      unit,
      fingerprint: unitFingerprint(unit),
      policyId: unit.slice(0, 56),
      assetNameHex,
      name: d?.name ?? ref?.name ?? onChain?.name ?? described?.name ?? hexToAssetName(named ? named.nameHex : assetNameHex),
      ticker: d ? d.ticker : (ref?.ticker ?? onChain?.ticker ?? described?.ticker ?? null),
      decimals: d?.decimals ?? onChain?.decimals ?? ref?.decimals ?? described?.decimals ?? 0,
      kind: d?.kind ?? onChain?.kind ?? described?.kind ?? "unknown",
      image: d?.image ?? ref?.image ?? onChain?.image ?? described?.image ?? null,
      description: d ? d.description : (ref?.description ?? onChain?.description ?? described?.description ?? null),
      url: d?.url ?? null,
      collection: d?.collection ?? null,
      madeHere: Boolean(d),
      madeBy: maker ? { username: maker.username, displayName: maker.displayName } : null,
      policy: p ? this.#policyView(p, slot) : null,
      chain: onChain ? { supply: onChain.supply, holderCount: onChain.holderCount, mints: onChain.mints, txs: onChain.txs, txCount: onChain.txCount } : null,
      cip68,
    };
  }
}

/** The one key a cardafin policy is locked to. */
function keyOf(script: NativeScript): string | undefined {
  if (script.type === "sig") return script.keyHash;
  if (script.type === "all" || script.type === "any") return script.scripts.map(keyOf).find((k) => k !== undefined);
  return undefined;
}
