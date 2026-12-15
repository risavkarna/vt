import { schnorr, secp256k1 } from '@noble/curves/secp256k1.js';

import { randomBytes } from './entropy';

/**
 * BIP-340 Schnorr signatures over secp256k1, for Nostr events (founder, 2026-10-24; ADR-03's
 * primitive table, ADR-22 §5 as amended). Nothing else in the apps signs with this curve: a
 * record row, a frame and an identity are Ed25519, and stay so.
 *
 * Keys are 32 bytes and public keys are x-only, 32 bytes, as BIP-340 and NIP-01 define them.
 * The signing randomness comes from this package's CSPRNG and is passed in, because `@noble`
 * left to itself reaches for `globalThis.crypto`, which Hermes does not have.
 *
 * @module
 */

/** Whether 32 bytes are a usable secp256k1 secret key: not zero, and below the group order. */
export function isSchnorrSecretKey(secretKey: Uint8Array): boolean {
  return secretKey.length === 32 && secp256k1.utils.isValidSecretKey(secretKey);
}

/** The x-only public key for a secret key. */
export function schnorrPublicKey(secretKey: Uint8Array): Uint8Array {
  return schnorr.getPublicKey(secretKey);
}

/**
 * A 64-byte BIP-340 signature over `message`, which for Nostr is the 32-byte event id.
 * `auxRand` is for the BIP-340 test vectors; a caller leaves it out.
 */
export function schnorrSign(
  message: Uint8Array,
  secretKey: Uint8Array,
  auxRand: Uint8Array = randomBytes(32),
): Uint8Array {
  return schnorr.sign(message, secretKey, auxRand);
}

/** Whether `signature` is `publicKey`'s BIP-340 signature over `message`. Never throws. */
export function schnorrVerify(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  try {
    return schnorr.verify(signature, message, publicKey);
  } catch {
    return false;
  }
}
