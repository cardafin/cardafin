// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Telling tokens apart where they are listed. A ticker is only a word its
// maker chose: anybody can make another token called ATLAS. What makes a
// token itself is its policy id. So wherever tokens are listed by their short
// name (the rail, the send picker, a wallet's coins), two that would read the
// same get a few muted characters after the name: their full names when
// those differ, else a piece of the policy id.
//
//   const hint = tellApart(tokens);        // Map unit -> '' | 'Atlas of the Sea' | 'ab12cd34…'
//   h('span', listName(t), hint.get(t.unit) ? h('span.muted', hint.get(t.unit)) : null)
//
// No imports: the rail, the pages and the tests all use it.

const policyOf = (t) => String(t.policyId ?? String(t.unit ?? '').slice(0, 56));

/** The short name a token is listed by: its ticker, else its name, else a piece of its unit. */
export const listName = (t) => t.ticker ?? t.name ?? `${String(t.unit ?? '').slice(0, 8)}…`;

/** A piece of a policy id, enough to tell two apart by eye: "ab12cd34…". */
export const policyPiece = (t) => `${policyOf(t).slice(0, 8)}…`;

/**
 * What to write, muted, after each token's short name so that no two rows of
 * a list read the same: Map unit -> text, '' for a name that is alone.
 */
export function tellApart(tokens) {
  const out = new Map();
  const groups = new Map();
  for (const t of tokens ?? []) {
    if (!t || typeof t.unit !== 'string' || t.unit === 'lovelace') continue;
    out.set(t.unit, '');
    const key = String(listName(t)).trim().toLowerCase();
    groups.set(key, [...(groups.get(key) ?? []), t]);
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const names = group.map((t) => String(t.name ?? '').trim());
    const namesTell = names.every((n) => n !== '' && n.toLowerCase() !== String(listName(group[0])).trim().toLowerCase()) && new Set(names.map((n) => n.toLowerCase())).size === names.length;
    if (namesTell) {
      group.forEach((t, i) => out.set(t.unit, names[i]));
      continue;
    }
    const pieces = group.map(policyPiece);
    const policiesTell = new Set(pieces).size === pieces.length;
    // The same policy too (two names on chain that read alike): the end of the unit tells them apart.
    group.forEach((t, i) => out.set(t.unit, policiesTell ? pieces[i] : `${pieces[i]}${t.unit.slice(-6)}`));
  }
  return out;
}
