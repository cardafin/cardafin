// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Transactions for tests, built with the vendored core (the same encoder the
// server builds with): a body, wrapped as an unsigned transaction, in hex.

import { encodeCbor } from '../vendor/core/cbor.js';
import { encodeTx, encodeTxBody, txHash } from '../vendor/core/tx.js';
import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { enterpriseAddress } from '../lib/xpub.js';

export const INPUT = { txHash: '11'.repeat(32), outputIndex: 0 };
/** An address of nobody here. */
export const STRANGER = enterpriseAddress(0, '8e'.repeat(28));
export const POLICY = 'ab'.repeat(28);
export const DRIP = `${POLICY}${Buffer.from('DRIP').toString('hex')}`;

/** { hex, hash } for a body in the core's shape; missing parts are filled in. */
export function tx(body) {
  const bodyBytes = encodeTxBody({ inputs: [INPUT], outputs: [], fee: 170000n, requiredSigners: [], ...body });
  return { hex: toHex(encodeTx(bodyBytes, [])), hash: txHash(bodyBytes) };
}

/** A transaction from raw CBOR body entries ([[key, value], …]), for shapes the core's encoder does not write. */
export function rawTx(entries) {
  const body = new Map(entries);
  const bodyBytes = encodeCbor(body);
  return { hex: toHex(encodeCbor([body, new Map(), true, null])), hash: txHash(bodyBytes) };
}

export const bytes = fromHex;
