// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ajay George

// Verifying a CIP-30 wallet signature.
//
// `sessions` depends on this and on nothing else from `identity`, so the two
// can be built in either order: sessions tests against a fake verifier,
// identity ships the real one.

import type { Network } from "../core/network.ts";
import type { Result } from "../core/result.ts";
import type { ChallengePurpose } from "./challenges.ts";

/** What CIP-30 `signData` hands back, verbatim — nothing is decoded in the
 *  browser. */
export type DataSignature = {
  /**
   * COSE_Sign1, hex CBOR. Carries the payload attached: the message itself,
   * or (unprotected header `hashed: true`, as hardware-wallet accounts in
   * Lace and Eternl answer) the blake2b-224 hash of the message.
   */
  signature: string;
  /** COSE_Key holding the Ed25519 public key, hex CBOR. */
  key: string;
};

export type VerifyRequest = {
  signature: DataSignature;
  /** The origin the challenge was issued for; another domain must not pass. */
  expectedDomain: string;
  network: Network;
  /** Epoch milliseconds, from a `Clock`. Expiry is judged against this. */
  now: number;
  /**
   * The nonce of the challenge the caller says was signed. Needed only for a
   * hashed payload (`hashed: true`): the hash does not show the nonce, so the
   * challenge is looked up by this, and the payload must then equal
   * blake2b-224 of the exact message that challenge issued.
   */
  nonce?: string;
};

export type VerifiedIdentity = {
  /**
   * The bech32 reward (stake) address the wallet bound into the COSE
   * protected header. Wallets sign with the stake credential; an "address"
   * header in any other format is a verification failure, not a fallback.
   */
  rewardAddress: string;
  /** The Ed25519 public key from the COSE_Key, 32 bytes as lowercase hex. */
  publicKeyHex: string;
  network: Network;
  /** The nonce consumed to produce this identity. */
  nonce: string;
  purpose: ChallengePurpose;
  verifiedAt: number;
  /**
   * True when the wallet signed blake2b-224 of the message rather than the
   * message (a hardware-wallet account). The device showed its holder 28
   * opaque bytes, not the words "… wants you to sign in": the signature
   * proves the key, not that its holder knew what it was for. Alone it must
   * never open a session (sessions asks for a second step).
   */
  hashed: boolean;
};

export interface IdentityVerifier {
  /**
   * Decode, verify, consume. Every failure mode — tampered payload, wrong
   * address, unknown or reused nonce, expired challenge, wrong network or
   * domain — comes back as `Err`; untrusted input never throws.
   */
  verify(req: VerifyRequest): Promise<Result<VerifiedIdentity>>;
}
