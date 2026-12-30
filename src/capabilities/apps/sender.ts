// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// How a callback leaves the building: one POST, no redirects followed (a 3xx
// is simply an answer that is not 2xx), one time limit for the whole
// exchange, and the answer's body never read: the connection is closed as
// soon as the status is known, so an endless or enormous answer costs nothing.
//
// The address is on the website's own domain (rules.ts), but a domain can
// point anywhere, including at this server's own network. So the address is
// resolved here and a private, loopback or link-local address is refused,
// and the connection is made to exactly the address that was checked (the
// check is the connection's own lookup, so there is no second resolution to
// race). The dev console turns the refusal off: there, the shop is on localhost.

import { lookup as dnsLookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP } from "node:net";

import type { WebhookSender } from "./service.ts";

const PRIVATE = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3],
] as const) PRIVATE.addSubnet(net, bits, "ipv4");
// Loopback and unspecified, unique-local, link-local, multicast, NAT64 (an IPv4 address in disguise), documentation,
// 6to4 and Teredo (both carry an IPv4 address inside), and the old site-local range.
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["fec0::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["64:ff9b:1::", 48], ["2001:db8::", 32], ["2002::", 16], ["2001::", 32]] as const) PRIVATE.addSubnet(net, bits, "ipv6");

/** True for an address no callback should be sent to from a server on the internet. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0) return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  if (mapped) return PRIVATE.check(mapped[1]!, "ipv4");
  // An IPv4 address written as IPv6 in hex ("::ffff:7f00:1", which is what a URL parser makes of "[::ffff:127.0.0.1]").
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(address);
  if (hex) {
    const hi = Number.parseInt(hex[1]!, 16);
    const lo = Number.parseInt(hex[2]!, 16);
    return PRIVATE.check(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`, "ipv4");
  }
  return PRIVATE.check(address, family === 6 ? "ipv6" : "ipv4");
}

export function createWebhookSender(opts: { allowPrivate: boolean }): WebhookSender {
  const allowed = (address: string): boolean => opts.allowPrivate || !isPrivateAddress(address);

  return ({ url, headers, body, timeoutMs }) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      // https, and nothing else, to anywhere a stranger could be listening. (Plain http is for a website on
      // localhost, which rules.ts allows a developer to register and only the dev console will call.)
      if (target.protocol !== "https:" && !(target.protocol === "http:" && opts.allowPrivate)) {
        reject(new Error("refused: callbacks go over https"));
        return;
      }
      if (target.username !== "" || target.password !== "") {
        reject(new Error("refused: a callback address carries no name or password"));
        return;
      }
      const host = target.hostname.replace(/^\[|\]$/g, "");
      if (isIP(host) !== 0 && !allowed(host)) {
        reject(new Error("refused: a private address"));
        return;
      }
      const lib = target.protocol === "https:" ? https : http;
      const request = lib.request(
        target,
        {
          method: "POST",
          agent: false,
          headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
          lookup: (hostname, options, callback) => {
            dnsLookup(hostname, { ...(typeof options === "object" ? options : {}), all: true }, (error, addresses) => {
              const good = ((addresses as LookupAddress[] | undefined) ?? []).filter((a) => allowed(a.address));
              const done = callback as (e: Error | null, address?: string | LookupAddress[], family?: number) => void;
              if (error || good.length === 0) return done(error ?? new Error("refused: a private address"));
              if (typeof options === "object" && options.all) return done(null, good);
              return done(null, good[0]!.address, good[0]!.family);
            });
          },
        },
        (response) => {
          clearTimeout(timer);
          response.on("error", () => {});
          resolve({ status: response.statusCode ?? 0 });
          // The status is all that is wanted: nothing of the body is read, however long it is or however slowly it comes.
          response.destroy();
          request.destroy();
        },
      );
      const timer = setTimeout(() => request.destroy(new Error("no answer in time")), timeoutMs);
      request.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(error.message || "could not connect"));
      });
      request.end(body);
    });
}
