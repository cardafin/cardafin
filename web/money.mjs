// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Showing and reading amounts. The head counts ADA in lovelace (a millionth
// of one); people read and type ADA.

const MILLION = 1_000_000n;

/** "4500000" lovelace → "4.50". Always two decimals, more only if needed. */
export function adaText(lovelace) {
  const n = BigInt(lovelace);
  const whole = (n / MILLION).toLocaleString('en-US');
  const frac = (n % MILLION).toString().padStart(6, '0').replace(/0{1,4}$/, '');
  return `${whole}.${frac}`;
}

/** An amount of any unit, for display: ADA with its sign, tokens with their name. */
export function amountText(unit, amount) {
  return unit === 'lovelace' ? `${adaText(amount)} ₳` : `${BigInt(amount).toLocaleString('en-US')} ${unit}`;
}

export function unitName(unit) {
  return unit === 'lovelace' ? 'ADA' : unit;
}

/** "4.5" typed by a person → "4500000" lovelace, or undefined if it is not an amount of ADA. */
export function lovelaceOf(text) {
  const m = /^\s*([0-9]{1,12})(?:\.([0-9]{1,6}))?\s*$/.exec(String(text).replace(/,/g, ''));
  if (!m) return undefined;
  const n = BigInt(m[1]) * MILLION + BigInt((m[2] ?? '').padEnd(6, '0'));
  return n > 0n ? n.toString() : undefined;
}

/** A bag of tokens in one line: "3.20 ₳ · 400 DRIP". */
export function valueText(value) {
  const units = Object.keys(value).sort((a, b) => (a === 'lovelace' ? -1 : b === 'lovelace' ? 1 : a.localeCompare(b)));
  return units.length === 0 ? 'nothing' : units.map((u) => amountText(u, value[u])).join(' · ');
}
