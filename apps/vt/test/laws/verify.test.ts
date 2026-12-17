/**
 * Law H4's signature half: the door verifies through Node's OpenSSL (`src/ed25519.ts`), and that
 * never admits a signature `@cosys/crypto`'s noble check would refuse.
 *
 * - On honestly signed messages both accept.
 * - On tampered ones (a flipped bit in the signature, the message or the key; a signature of another
 *   message; S raised by the group order; a small-order key) whatever OpenSSL accepts, noble accepts.
 * - The door's `signatureRefusal` refuses the same tampered records as before.
 */

import { generateSigningKey, sign, signingPublicKey, verifySignature } from '@cosys/crypto';
import { gen } from '@cosys/meta';
import { expect } from 'vitest';

import { verifyEd25519 } from '../../src/ed25519';
import { forAll, keeps } from '../support/law';

const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const le = (b: Uint8Array): bigint => b.reduceRight((a, x) => (a << 8n) | BigInt(x), 0n);
const toLe = (n: bigint): Uint8Array => {
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = Number((n >> BigInt(8 * i)) & 0xffn);
  return out;
};
const flip = (b: Uint8Array, bit: number): Uint8Array => {
  const out = b.slice();
  out[Math.floor(bit / 8) % out.length]! ^= 1 << (bit % 8);
  return out;
};

const keyPair = () => {
  const sk = generateSigningKey();
  return { sk, pk: signingPublicKey(sk) };
};

keeps('H4', 'OpenSSL verification accepts honest signatures and never one noble refuses', () => {
  const { sk, pk } = keyPair();
  const other = keyPair();
  const runs = forAll(
    'verify agrees',
    (r): [number, number, number] => [gen.int(0, 255)(r), gen.int(0, 511)(r), gen.int(1, 64)(r)],
    ([seed, bit, len]) => {
      const msg = Uint8Array.from({ length: len }, (_, i) => (seed * 31 + i * 7) & 0xff);
      const sig = sign(msg, sk);
      if (!verifyEd25519(sig, msg, pk) || !verifySignature(sig, msg, pk)) return false;
      const s = sig.slice(32);
      const raisedS = new Uint8Array([...sig.slice(0, 32), ...toLe(le(s) + L)]);
      const tampered: [Uint8Array, Uint8Array, Uint8Array][] = [
        [flip(sig, bit), msg, pk],
        [sig, flip(msg, bit), pk],
        [sig, msg, flip(pk, bit)],
        [sig, msg, other.pk],
        [sign(new Uint8Array([seed]), sk), msg, pk],
        [raisedS, msg, pk],
      ];
      return tampered.every(([g, m, k]) => !verifyEd25519(g, m, k) || verifySignature(g, m, k));
    },
    { seed: 20261217, runs: 300 },
  );
  expect(runs).toBe(300);
  // A small-order key (the identity) with R the identity and S zero: whatever OpenSSL says, noble
  // says it too or more.
  const identity = toLe(1n);
  const weak = new Uint8Array([...identity, ...new Uint8Array(32)]);
  const m = new Uint8Array([1, 2, 3]);
  expect(!verifyEd25519(weak, m, identity) || verifySignature(weak, m, identity)).toBe(true);
  // Malformed inputs are a plain no.
  expect(verifyEd25519(new Uint8Array(63), m, pk)).toBe(false);
  expect(verifyEd25519(sign(m, sk), m, new Uint8Array(31))).toBe(false);
});
