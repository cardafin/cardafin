// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// One whole Sell contract, on whatever network a lucid provider reaches: a
// token is made, put into the contract by a seller, and bought by a buyer.
// A proof run, not part of the server: scripts/contracts-devnet.mjs runs it
// against a devnet, and sell-life.test.ts against lucid's Emulator, so the
// very code a devnet is asked to prove has been seen to work before.
//
// The two people are recovery phrases MADE FOR THE RUN by whoever calls
// this. It is never to be given a phrase that holds anything real, and it
// refuses Mainnet by having no way to be told it.
//
// It goes the way the server goes: the contracts module plans each step,
// PlutusContractChain builds the unsigned transaction, a wallet (here: lucid
// holding the made-up phrase, standing in for a CIP-30 wallet) signs it, and
// the signatures are put to the built transaction and submitted.

import { getAddressDetails, Lucid, mintingPolicyToId, scriptFromNative } from "@lucid-evolution/lucid";
import type { LucidEvolution, Provider } from "@lucid-evolution/lucid";

import type { Instance, Me } from "../../capabilities/contracts/kind.ts";
import { kindById } from "../../capabilities/contracts/kinds/index.ts";
import { valueOf } from "../../capabilities/contracts/ledger.ts";
import { scripts } from "../../capabilities/contracts/scripts.ts";
import { planOf } from "../../capabilities/contracts/service.ts";
import type { Utxo } from "../../core/types.ts";
import type { BuiltContractTx } from "../../ports/contracts.ts";
import type { SlotConfig } from "./chain.ts";
import { PlutusContractChain } from "./chain.ts";

export type SellLifeDeps = {
  readonly provider: Provider;
  readonly network: "Preview" | "Preprod" | "Custom";
  /** For "Custom" with anything but the Emulator: the network's own slots. */
  readonly slotConfig?: SlotConfig;
  /** How far ahead the network can tell the time (PlutusChainConfig.horizonMs). */
  readonly horizonMs?: number;
  /** Recovery phrases made for this run. Each account needs ADA already: the seller about 10, the buyer the price and about 10. */
  readonly seller: string;
  readonly buyer: string;
  /** The price, in lovelace. */
  readonly price: bigint;
  /** The network's time now, in milliseconds. */
  now(): number;
  /** Resolves once the network has this transaction in a block. */
  landed(txHash: string): Promise<void>;
  say?(line: string): void;
};

export type SellLifeReport = {
  readonly script: { readonly hash: string; readonly address: string };
  readonly token: string;
  readonly minted: string;
  readonly opened: { readonly txHash: string; readonly fee: string; readonly holds: Readonly<Record<string, string>> };
  readonly bought: { readonly txHash: string; readonly fee: string; readonly mem: string; readonly steps: string };
  readonly after: { readonly contractSpent: boolean; readonly buyerHoldsToken: boolean; readonly sellerPaid: string };
};

const SEA_ATLAS_NAME = "5365612061746c6173";
const HOUR = 3_600_000;

function meOf(address: string): Me {
  const d = getAddressDetails(address);
  if (!d.paymentCredential || !d.stakeCredential) throw new Error("the made-up wallet has no base address");
  return { key: d.paymentCredential.hash, address: { payment: { kind: "key", hash: d.paymentCredential.hash }, stake: { kind: "key", hash: d.stakeCredential.hash } } };
}

const coinsOf = async (wallet: LucidEvolution): Promise<Utxo[]> => (await wallet.wallet().getUtxos()).map((u) => ({ txHash: u.txHash, outputIndex: u.outputIndex, address: u.address, assets: { ...u.assets } }));

export async function sellLife(deps: SellLifeDeps): Promise<SellLifeReport> {
  const say = deps.say ?? (() => {});
  const options = deps.slotConfig ? { slotConfig: { ...deps.slotConfig } } : undefined;
  const chain = new PlutusContractChain({ provider: deps.provider, network: deps.network, ...(deps.slotConfig ? { slotConfig: deps.slotConfig } : {}), ...(deps.horizonMs !== undefined ? { horizonMs: deps.horizonMs } : {}) });
  const seller = await Lucid(deps.provider, deps.network, options);
  seller.selectWallet.fromSeed(deps.seller);
  const buyer = await Lucid(deps.provider, deps.network, options);
  buyer.selectWallet.fromSeed(deps.buyer);
  const sellerAt = await seller.wallet().address();
  const buyerAt = await buyer.wallet().address();
  const [sellerMe, buyerMe] = [meOf(sellerAt), meOf(buyerAt)];

  const kind = kindById("sell")!;
  const script = scripts().byModule.get(kind.module)!;
  // The contracts module writes test-network addresses the same for every test network.
  const plans = "Preprod" as const;

  /** As the server does it: build without a key, let the wallet sign, put the signatures to what was built, send. */
  const signAndSend = async (wallet: LucidEvolution, built: BuiltContractTx): Promise<string> => {
    const witness = await wallet.fromTx(built.txHex).partialSign.withWallet();
    const sent = await chain.submit(built.txHex, witness);
    if (!sent.ok) throw sent.error;
    await deps.landed(sent.value.txHash);
    return sent.value.txHash;
  };

  // 1. Something to sell: one token, made by the seller under a policy of their own key.
  const policy = scriptFromNative({ type: "sig", keyHash: sellerMe.key });
  const token = `${mintingPolicyToId(policy)}${SEA_ATLAS_NAME}`;
  const mint = await seller.newTx().mintAssets({ [token]: 1n }).attach.MintingPolicy(policy).complete();
  const minted = await (await mint.sign.withWallet().complete()).submit();
  await deps.landed(minted);
  say(`a token to sell is made: ${minted}`);

  // 2. The seller puts it into the contract.
  const openedAt = await chain.slotStart(deps.now());
  const made = kind.open({ thing: { unit: token, quantity: "1" }, price: { unit: "lovelace", quantity: deps.price.toString() }, lasts: 2 * HOUR }, sellerMe, openedAt);
  const openPlan = planOf(kind, script, plans, { opened: made });
  const opening = await chain.build(openPlan, { utxos: await coinsOf(seller), change: sellerAt });
  if (!opening.ok) throw opening.error;
  const openTx = await signAndSend(seller, opening.value);
  const lies = opening.value.outputs[0]!;
  say(`it lies in the contract: ${openTx} (fee ${opening.value.fee})`);
  const inst: Instance<unknown> = { own: { txId: openTx, index: lies.index }, script: { payment: { kind: "script", hash: script.hash }, stake: null }, datum: made.datum, value: valueOf(Object.fromEntries(Object.entries(lies.assets).map(([u, q]) => [u, BigInt(q)]))) };

  // 3. The buyer pays the price and takes it, in one transaction. The script runs on it before the buyer signs.
  const sellerBefore = (await deps.provider.getUtxos(sellerAt)).reduce((sum, u) => sum + (u.assets.lovelace ?? 0n), 0n);
  const boughtAt = await chain.slotStart(deps.now());
  const move = kind.actions.find((a) => a.name === "buy")!.move(inst, buyerMe, boughtAt, {});
  const buying = await chain.build(planOf(kind, script, plans, { inst, move }), { utxos: await coinsOf(buyer), change: buyerAt });
  if (!buying.ok) throw buying.error;
  const buyTx = await signAndSend(buyer, buying.value);
  say(`it is bought: ${buyTx} (fee ${buying.value.fee}, the script took ${buying.value.units?.mem} mem and ${buying.value.units?.steps} steps)`);

  // 4. What the network says now.
  // What lies at the contract's address now: asking for the output by its transaction would show it spent or not.
  const left = (await deps.provider.getUtxos(openPlan.script.address)).filter((u) => u.txHash === openTx && u.outputIndex === lies.index);
  const buyerHas = (await deps.provider.getUtxos(buyerAt)).reduce((sum, u) => sum + (u.assets[token] ?? 0n), 0n);
  const sellerAfter = (await deps.provider.getUtxos(sellerAt)).reduce((sum, u) => sum + (u.assets.lovelace ?? 0n), 0n);
  return {
    script: { hash: script.hash, address: openPlan.script.address },
    token,
    minted,
    opened: { txHash: openTx, fee: opening.value.fee, holds: lies.assets },
    bought: { txHash: buyTx, fee: buying.value.fee, mem: buying.value.units?.mem ?? "0", steps: buying.value.units?.steps ?? "0" },
    after: { contractSpent: left.length === 0, buyerHoldsToken: buyerHas === 1n, sellerPaid: (sellerAfter - sellerBefore).toString() },
  };
}
