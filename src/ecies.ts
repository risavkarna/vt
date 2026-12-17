/**
 * Opening a sealed vote for the count, with the curve step through Node's OpenSSL rather than
 * noble: the same box, about six times faster per vote (313 µs against 1.85 ms on the laptop),
 * which was nearly all a count spends. vt is a Node command line, as `ed25519.ts` says, so the rule
 * that crypto stays in pure JavaScript (for Hermes) does not bind it. HKDF and XChaCha20-Poly1305
 * stay in `@cosys/crypto`, the one noble seam: `openWith` takes this ECDH as its `sharedX` step.
 *
 * ECDH is deterministic, so where OpenSSL computes the shared x it is the x noble computes. Where
 * OpenSSL refuses a key or a point this answers `null` and `openWith` does the step on noble, so
 * what opens and what does not is noble's answer in every case. `test/laws/count-once.test.ts`
 * checks this against `openWith` alone.
 *
 * @module
 */

import { createPrivateKey, createPublicKey, diffieHellman, type KeyObject } from 'node:crypto';

import { openWith, type SealedBox } from '@cosys/crypto';

/** The DER prefix of a secp256k1 SubjectPublicKeyInfo holding a compressed point (33 bytes). */
const SPKI_PREFIX = Buffer.from('3036301006072a8648ce3d020106052b8104000a032200', 'hex');
/** A SEC 1 secp256k1 private key: this prefix, the 32 secret bytes, then the curve's name. */
const SEC1_HEAD = Buffer.from('302e0201010420', 'hex');
const SEC1_TAIL = Buffer.from('a00706052b8104000a', 'hex');

/** The election secret as a key object, kept for the secret most recently used. */
let held: { hex: string; key: KeyObject | null } | null = null;

function privateKeyOf(secret: Uint8Array): KeyObject | null {
  const hex = Buffer.from(secret).toString('hex');
  if (held?.hex === hex) return held.key;
  let key: KeyObject | null = null;
  if (secret.length === 32) {
    try {
      key = createPrivateKey({
        key: Buffer.concat([SEC1_HEAD, secret, SEC1_TAIL]),
        format: 'der',
        type: 'sec1',
      });
    } catch {
      key = null;
    }
  }
  held = { hex, key };
  return key;
}

/** The shared x coordinate of `secret` and the compressed point `epk`, or `null` where OpenSSL refuses. */
function sharedX(secret: Uint8Array, epk: Uint8Array): Uint8Array | null {
  const privateKey = privateKeyOf(secret);
  if (privateKey === null || epk.length !== 33) return null;
  try {
    const publicKey = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, epk]),
      format: 'der',
      type: 'spki',
    });
    return new Uint8Array(diffieHellman({ privateKey, publicKey }));
  } catch {
    return null;
  }
}

/** `openWith(secret, box, info)`, with the ECDH through OpenSSL where it takes the key and point. */
export const openSealed = (secret: Uint8Array, box: SealedBox, info: string): Uint8Array | null =>
  openWith(secret, box, info, sharedX);
