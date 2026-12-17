/**
 * Ed25519 verification for vt, through Node's OpenSSL rather than `@cosys/crypto`'s noble curves:
 * the same check, about ten times faster per record (89 µs against 990 µs on the laptop), which is
 * most of what a door spends on a record. vt is a Node command line and runs nowhere else, so the
 * health apps' rule that crypto stays in pure JavaScript behind `@cosys/crypto` (for Hermes) does
 * not bind it; signing stays in `@cosys/crypto`.
 *
 * OpenSSL checks RFC 8032 strictly: S below the group order and the cofactorless equation. noble
 * checks ZIP 215: the cofactored equation, which every cofactorless solution also solves. So what
 * this accepts, noble accepts too; it may refuse a crafted signature noble would take, never the
 * reverse, and validation is never weaker for the change. `test/laws/verify.test.ts` keeps both
 * directions on honest and tampered signatures.
 *
 * @module
 */

import { createPublicKey, verify, type KeyObject } from 'node:crypto';

/** The DER prefix of an Ed25519 SubjectPublicKeyInfo; the 32 key bytes follow it. */
const SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const keys = new Map<string, KeyObject | null>();
const KEYS_MAX = 10_000;

function keyOf(publicKey: Uint8Array): KeyObject | null {
  if (publicKey.length !== 32) return null;
  const hex = Buffer.from(publicKey).toString('hex');
  let k = keys.get(hex);
  if (k === undefined) {
    try {
      k = createPublicKey({
        key: Buffer.concat([SPKI_PREFIX, publicKey]),
        format: 'der',
        type: 'spki',
      });
    } catch {
      k = null;
    }
    if (keys.size >= KEYS_MAX) keys.clear();
    keys.set(hex, k);
  }
  return k;
}

/**
 * Whether `signature` is `publicKey`'s Ed25519 signature of `message`. Returns `false` rather than
 * throwing on a malformed signature or key, as `@cosys/crypto`'s `verifySignature` does.
 */
export function verifyEd25519(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (signature.length !== 64) return false;
  const k = keyOf(publicKey);
  if (!k) return false;
  try {
    return verify(null, message, k, signature);
  } catch {
    return false;
  }
}
