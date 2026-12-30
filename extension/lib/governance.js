// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// The governance parts of a Conway transaction, read for the approval
// window: votes (body field 19), the certificates that register, change or
// retire a representative (DRep; 16, 17, 18) and the combined delegation
// certificates (10 to 13), which the vendored transaction reader leaves as
// "a certificate this wallet does not read".
//
// It reads; it never guesses. Anything in these parts that is not exactly
// the shape the ledger's CDDL gives — and any governance proposal (field
// 20), which this wallet does not explain — makes `complete` false, and the
// window then says it reads the transaction only in part (lib/explain.js).
//
//   readGovernance(txHex) -> {
//     complete,                         every governance part of it was read
//     proposals,                        how many proposals it makes (not explained: never `complete` with any)
//     votes: [{ voter: { role: 'drep' | 'committee' | 'pool', kind: 'key' | 'script', hash },
//               action: { txHash, index }, vote: 'yes' | 'no' | 'abstain', anchorUrl }],
//     certs: [{ at, code, type, credential: { kind, hash }, … }]      `at`: its place in the certificate list
//   }
// Certificate types: 'drepRegistration' { deposit, anchorUrl }, 'drepRetirement' { refund },
// 'drepUpdate' { anchorUrl }, and the combined ones 'stakeVoteDelegation' { poolKeyHash, drep },
// 'stakeRegistrationDelegation' { poolKeyHash, deposit }, 'voteRegistrationDelegation' { drep, deposit },
// 'stakeVoteRegistrationDelegation' { poolKeyHash, drep, deposit }.

import { fromHex, toHex } from '../vendor/keys/bytes.js';
import { isMap, mapGet, readCbor, setItems } from './cip30.js';

const VOTER = { 0: ['committee', 'key'], 1: ['committee', 'script'], 2: ['drep', 'key'], 3: ['drep', 'script'], 4: ['pool', 'key'] };
const VOTE = { 0: 'no', 1: 'yes', 2: 'abstain' };

const hash28 = (v) => (v instanceof Uint8Array && v.length === 28 ? toHex(v) : undefined);

function credential(v) {
  if (!Array.isArray(v) || v.length !== 2 || (v[0] !== 0n && v[0] !== 1n)) return undefined;
  const hash = hash28(v[1]);
  return hash ? { kind: v[0] === 0n ? 'key' : 'script', hash } : undefined;
}

function drep(v) {
  if (Array.isArray(v) && v.length === 1 && v[0] === 2n) return { kind: 'abstain' };
  if (Array.isArray(v) && v.length === 1 && v[0] === 3n) return { kind: 'noConfidence' };
  return credential(v);
}

const coin = (v) => (typeof v === 'bigint' && v >= 0n ? v.toString() : undefined);

/** An anchor is [url, 32-byte hash] or null. Returns the URL (text, at most 128 bytes by the ledger's rule), null, or undefined when malformed. */
function anchorUrl(v) {
  if (v === null) return null;
  if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'string' || !(v[1] instanceof Uint8Array) || v[1].length !== 32) return undefined;
  return v[0].slice(0, 128);
}

function readCert(cert, at) {
  if (!Array.isArray(cert) || typeof cert[0] !== 'bigint') return undefined;
  const code = Number(cert[0]);
  const cred = credential(cert[1]);
  if (!cred) return undefined;
  const base = { at, code, credential: cred };
  switch (code) {
    case 10: {
      const pool = hash28(cert[2]);
      const d = drep(cert[3]);
      return cert.length === 4 && pool && d ? { ...base, type: 'stakeVoteDelegation', poolKeyHash: pool, drep: d } : undefined;
    }
    case 11: {
      const pool = hash28(cert[2]);
      const deposit = coin(cert[3]);
      return cert.length === 4 && pool && deposit !== undefined ? { ...base, type: 'stakeRegistrationDelegation', poolKeyHash: pool, deposit } : undefined;
    }
    case 12: {
      const d = drep(cert[2]);
      const deposit = coin(cert[3]);
      return cert.length === 4 && d && deposit !== undefined ? { ...base, type: 'voteRegistrationDelegation', drep: d, deposit } : undefined;
    }
    case 13: {
      const pool = hash28(cert[2]);
      const d = drep(cert[3]);
      const deposit = coin(cert[4]);
      return cert.length === 5 && pool && d && deposit !== undefined ? { ...base, type: 'stakeVoteRegistrationDelegation', poolKeyHash: pool, drep: d, deposit } : undefined;
    }
    case 16: {
      const deposit = coin(cert[2]);
      const url = anchorUrl(cert[3]);
      return cert.length === 4 && deposit !== undefined && url !== undefined ? { ...base, type: 'drepRegistration', deposit, anchorUrl: url } : undefined;
    }
    case 17: {
      const refund = coin(cert[2]);
      return cert.length === 3 && refund !== undefined ? { ...base, type: 'drepRetirement', refund } : undefined;
    }
    case 18: {
      const url = anchorUrl(cert[2]);
      return cert.length === 3 && url !== undefined ? { ...base, type: 'drepUpdate', anchorUrl: url } : undefined;
    }
    default:
      return undefined;
  }
}

/** The certificate codes this file reads. */
export const GOVERNANCE_CERTS = [10, 11, 12, 13, 16, 17, 18];

/** Reads the governance parts of a transaction. Never throws: what does not decode is `complete: false`. */
export function readGovernance(txHex) {
  const out = { complete: true, proposals: 0, votes: [], certs: [] };
  let body;
  try {
    const bytes = fromHex(String(txHex));
    const head = bytes[0];
    const first = head === 0x9f || (head >= 0x80 && head <= 0x97) ? 1 : head === 0x98 ? 2 : head === 0x99 ? 3 : head === 0x9a ? 5 : head === 0x9b ? 9 : 0;
    if (first === 0) return { ...out, complete: false };
    body = readCbor(bytes, first).value;
  } catch {
    return { ...out, complete: false };
  }
  if (!isMap(body)) return { ...out, complete: false };

  setItems(mapGet(body, 4)).forEach((cert, at) => {
    const code = Array.isArray(cert) && typeof cert[0] === 'bigint' ? Number(cert[0]) : -1;
    if (!GOVERNANCE_CERTS.includes(code)) return;
    const read = readCert(cert, at);
    if (read) out.certs.push(read);
    else out.complete = false;
  });

  const procedures = mapGet(body, 19);
  if (procedures !== undefined) {
    if (!isMap(procedures) || procedures.map.length === 0) out.complete = false;
    else {
      for (const [voterCbor, actions] of procedures.map) {
        const kind = Array.isArray(voterCbor) && voterCbor.length === 2 && typeof voterCbor[0] === 'bigint' ? VOTER[Number(voterCbor[0])] : undefined;
        const hash = kind ? hash28(voterCbor[1]) : undefined;
        if (!kind || !hash || !isMap(actions) || actions.map.length === 0) {
          out.complete = false;
          continue;
        }
        for (const [actionId, procedure] of actions.map) {
          const ok = Array.isArray(actionId) && actionId.length === 2 && actionId[0] instanceof Uint8Array && actionId[0].length === 32 && typeof actionId[1] === 'bigint' && actionId[1] >= 0n && actionId[1] < 65536n
            && Array.isArray(procedure) && procedure.length === 2 && typeof procedure[0] === 'bigint' && Object.hasOwn(VOTE, Number(procedure[0])) && procedure[0] >= 0n;
          const url = ok ? anchorUrl(procedure[1]) : undefined;
          if (!ok || url === undefined) {
            out.complete = false;
            continue;
          }
          out.votes.push({ voter: { role: kind[0], kind: kind[1], hash }, action: { txHash: toHex(actionId[0]), index: Number(actionId[1]) }, vote: VOTE[Number(procedure[0])], anchorUrl: url });
        }
      }
    }
  }

  const proposals = mapGet(body, 20);
  if (proposals !== undefined) {
    out.proposals = setItems(proposals).length || 1;
    out.complete = false;
  }
  return out;
}
