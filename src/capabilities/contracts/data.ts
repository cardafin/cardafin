// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Plutus Data: the one shape everything a contract reads is written in — its
// terms (the datum), what is asked of it (the redeemer) and the transaction
// itself. Here it is built, compared, written as CBOR for the network, and
// written as an Aiken expression so the same value can be handed to the real
// validator in a test.

export type Data =
  | { readonly int: bigint }
  | { readonly bytes: string }
  | { readonly list: readonly Data[] }
  | { readonly map: readonly (readonly [Data, Data])[] }
  | { readonly constr: number; readonly fields: readonly Data[] };

export const int = (n: bigint | number): Data => ({ int: BigInt(n) });
/** Bytes, given as hex. */
export const bytes = (hex: string): Data => ({ bytes: hex.toLowerCase() });
export const list = (items: readonly Data[]): Data => ({ list: items });
export const map = (pairs: readonly (readonly [Data, Data])[]): Data => ({ map: pairs });
export const constr = (index: number, ...fields: Data[]): Data => ({ constr: index, fields });
export const some = (d: Data): Data => constr(0, d);
export const NONE: Data = constr(1);
export const bool = (b: boolean): Data => constr(b ? 1 : 0);
export const option = <T>(value: T | null, to: (v: T) => Data): Data => (value === null ? NONE : some(to(value)));

/** One line of text that is the same for the same Data and for no other. */
export function dataKey(d: Data): string {
  if ("int" in d) return `i${d.int}`;
  if ("bytes" in d) return `b${d.bytes}`;
  if ("list" in d) return `[${d.list.map(dataKey).join(",")}]`;
  if ("map" in d) return `{${d.map.map(([k, v]) => `${dataKey(k)}:${dataKey(v)}`).join(",")}}`;
  return `c${d.constr}(${d.fields.map(dataKey).join(",")})`;
}

export const sameData = (a: Data, b: Data): boolean => dataKey(a) === dataKey(b);

// --- CBOR, as the ledger reads Plutus Data ---------------------------------------------------

function head(major: number, n: bigint): number[] {
  const m = major << 5;
  if (n < 24n) return [m | Number(n)];
  if (n < 0x100n) return [m | 24, Number(n)];
  if (n < 0x10000n) return [m | 25, Number(n >> 8n), Number(n & 0xffn)];
  if (n < 0x100000000n) return [m | 26, ...be(n, 4)];
  return [m | 27, ...be(n, 8)];
}

function be(n: bigint, length: number): number[] {
  const out: number[] = [];
  for (let i = length - 1; i >= 0; i--) out.push(Number((n >> BigInt(8 * i)) & 0xffn));
  return out;
}

function hexBytes(hex: string): number[] {
  if (!/^([0-9a-f]{2})*$/.test(hex)) throw new Error(`not hex: ${hex}`);
  const out: number[] = [];
  for (let i = 0; i < hex.length; i += 2) out.push(Number.parseInt(hex.slice(i, i + 2), 16));
  return out;
}

function magnitude(n: bigint): number[] {
  let hex = n.toString(16);
  if (hex.length % 2) hex = `0${hex}`;
  return hexBytes(hex);
}

/** A byte string: whole up to 64 bytes, in 64-byte pieces beyond, as the ledger asks. */
function byteString(raw: readonly number[]): number[] {
  if (raw.length <= 64) return [...head(2, BigInt(raw.length)), ...raw];
  const out = [0x5f];
  for (let i = 0; i < raw.length; i += 64) {
    const piece = raw.slice(i, i + 64);
    out.push(...head(2, BigInt(piece.length)), ...piece);
  }
  out.push(0xff);
  return out;
}

function items(ds: readonly Data[]): number[] {
  if (ds.length === 0) return [0x80];
  return [0x9f, ...ds.flatMap(write), 0xff];
}

function write(d: Data): number[] {
  if ("int" in d) {
    const n = d.int;
    if (n >= 0n && n < 1n << 64n) return head(0, n);
    if (n < 0n && n >= -(1n << 64n)) return head(1, -1n - n);
    return n >= 0n ? [0xc2, ...byteString(magnitude(n))] : [0xc3, ...byteString(magnitude(-1n - n))];
  }
  if ("bytes" in d) return byteString(hexBytes(d.bytes));
  if ("list" in d) return items(d.list);
  if ("map" in d) return [...head(5, BigInt(d.map.length)), ...d.map.flatMap(([k, v]) => [...write(k), ...write(v)])];
  const i = d.constr;
  if (i < 0 || !Number.isInteger(i)) throw new Error("a constructor index is a whole number, 0 or more");
  if (i <= 6) return [...head(6, BigInt(121 + i)), ...items(d.fields)];
  if (i <= 127) return [...head(6, BigInt(1280 + i - 7)), ...items(d.fields)];
  return [...head(6, 102n), 0x82, ...head(0, BigInt(i)), ...items(d.fields)];
}

export function encodeData(d: Data): Uint8Array {
  return Uint8Array.from(write(d));
}

export function dataHex(d: Data): string {
  return [...encodeData(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The same value as an Aiken expression of type Data, made with the builtins and nothing else. */
export function aikenData(d: Data): string {
  if ("int" in d) return `builtin.i_data(${d.int})`;
  if ("bytes" in d) return `builtin.b_data(#"${d.bytes}")`;
  if ("list" in d) return `builtin.list_data([${d.list.map(aikenData).join(", ")}])`;
  if ("map" in d) return `builtin.map_data([${d.map.map(([k, v]) => `Pair(${aikenData(k)}, ${aikenData(v)})`).join(", ")}])`;
  return `builtin.constr_data(${d.constr}, [${d.fields.map(aikenData).join(", ")}])`;
}
