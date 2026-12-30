// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Looking for a wallet's addresses on the network without telling the
// network more than it must.
//
// Whoever answers "has this address been used?" learns that the asker cares
// about it — and, when several are asked together, that they belong
// together. So the scan asks about as few addresses as can settle the
// question: it walks a chain of addresses in order and stops `gap`
// addresses after the last used one. No address further along than
// (last used + gap) is ever named to anyone.
//
//   gapScan({ addressAt, isUsed, gap, start, max })
//     addressAt(i)        -> the address at index i (derived here, from public keys)
//     isUsed(addresses)   -> the ones among them the network has seen (array or Set)
//   -> { used: [index…], next: the first index after the last used one, asked: how many addresses were named }

export const GAP = 20;

export async function gapScan({ addressAt, isUsed, gap = GAP, start = 0, max = 2000 } = {}) {
  if (!Number.isInteger(gap) || gap < 1) throw new RangeError('gap');
  const used = [];
  let asked = 0;
  let from = start;
  let lastUsed = start - 1;
  while (from < max) {
    // Up to the edge of the gap, and never past it.
    const to = Math.min(max, lastUsed + gap + 1);
    if (to <= from) break;
    const batch = [];
    for (let i = from; i < to; i += 1) batch.push({ i, address: await addressAt(i) });
    asked += batch.length;
    const seen = new Set(await isUsed(batch.map((b) => b.address)));
    for (const b of batch) {
      if (seen.has(b.address)) {
        used.push(b.i);
        lastUsed = b.i;
      }
    }
    from = to;
  }
  return { used, next: lastUsed + 1, asked };
}
