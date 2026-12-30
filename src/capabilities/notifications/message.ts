// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// What a payment notification says: one line for the app, and an email in
// plain text and simple HTML. Pure: everything it needs is handed in.
//
// The email names the amount, who it is from as far as cardafin knows, and
// the wallet it arrived in — and nothing else about the person's money. No
// balance, no address of theirs, no key, and never a link that asks them to
// do anything: the one link is to the receipt on this site.

import type { Network } from "../../core/network.ts";
import { isMainnet } from "../../core/network.ts";
import type { AssetInfo } from "../../ports/asset-info.ts";
import type { OutgoingEmail } from "../../ports/mailer.ts";
import type { PaymentEvent, PaymentSender } from "../../ports/payment-events.ts";
import { amountText, carriedText, sentOf } from "../../services/money-text.ts";

export { adaText, amountText, quantityText } from "../../services/money-text.ts";

/** "@nadia", "addr_test1qz…k3f9a" or null: who it is from, as far as cardafin knows. */
export function fromText(from: PaymentSender): string | null {
  if (from.username) return `@${from.username}`;
  if (from.address) return from.address.length > 24 ? `${from.address.slice(0, 14)}…${from.address.slice(-6)}` : from.address;
  return null;
}

/** "web wallet 2 /0": the wallet as the person named it, and which account of it. */
export function walletText(event: Pick<PaymentEvent, "wallet" | "account">): string {
  return event.account.index === null ? event.wallet.name : `${event.wallet.name} /${event.account.index}`;
}

/**
 * What the payment sent: the tokens, and the ADA that was really sent. The ADA an output must hold
 * beside a token only travels with it, and is said apart.
 */
export function sentAmount(event: Pick<PaymentEvent, "assets" | "outputs">): { sent: PaymentEvent["assets"]; carried: bigint } {
  if (event.outputs.length === 0) return { sent: event.assets, carried: 0n };
  return sentOf(event.outputs);
}

/** The line the app shows: "@nadia sent you ₳42.44", "@stall sent you 1 Poster No 7" or "₳42.44 arrived in web wallet 2 /0". */
export function lineText(event: PaymentEvent, info: ReadonlyMap<string, AssetInfo>): string {
  const from = fromText(event.from);
  const amount = amountText(sentAmount(event).sent, info);
  return event.from.username ? `${from} sent you ${amount}` : `${amount} arrived in ${walletText(event)}`;
}

const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/**
 * The email: "You received ₳42.44 from @nadia in web wallet 2 /0", the
 * payer's note if they wrote one, and the receipt link when the site knows
 * its own address.
 */
export function paymentEmail(input: { to: string; event: PaymentEvent; info: ReadonlyMap<string, AssetInfo>; network: Network; siteUrl?: string }): OutgoingEmail {
  const { event, info, network } = input;
  const { sent, carried } = sentAmount(event);
  const amount = amountText(sent, info);
  const travels = carriedText(carried);
  const from = fromText(event.from);
  const headline = `You received ${amount}${from ? ` from ${from}` : ""} in ${walletText(event)}`;
  const site = input.siteUrl?.replace(/\/+$/, "");
  const receipt = site ? `${site}${event.href}` : null;
  const settings = site ? `${site}/profile` : null;
  const test = isMainnet(network) ? null : `This is ${network} test money. It is worth nothing.`;
  const note = event.note ? `Their note: “${event.note}”` : null;
  const why = `cardafin watches every address of your wallets and emails you when a payment arrives.${settings ? ` Turn these emails off on your profile: ${settings}` : " You can turn these emails off on your profile."}`;

  const text = [`${headline}.`, travels ? `${travels[0]!.toUpperCase()}${travels.slice(1)}.` : null, note, receipt ? `Receipt: ${receipt}` : null, test, why].filter((line): line is string => line !== null).join("\n\n");

  const p = (inner: string, style = "") => `<p style="margin:0 0 16px;${style}">${inner}</p>`;
  const html = [
    `<div style="font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.5;color:#111;max-width:520px">`,
    p(`<b>${escapeHtml(headline)}.</b>`),
    note ? p(escapeHtml(note)) : "",
    receipt ? p(`<a href="${escapeHtml(receipt)}" style="color:#1d4ed8">See the receipt</a>`) : "",
    test ? p(escapeHtml(test), "color:#555") : "",
    p(
      settings
        ? `cardafin watches every address of your wallets and emails you when a payment arrives. <a href="${escapeHtml(settings)}" style="color:#1d4ed8">Turn these emails off on your profile</a>.`
        : escapeHtml(why),
      "color:#555;font-size:13px",
    ),
    `</div>`,
  ].join("");

  return { to: input.to, subject: headline, text, html };
}
