import { describe, expect, it } from 'vitest';

import {
  hkdfSha256,
  x25519FromEd25519Public,
  x25519FromEd25519Secret,
  x25519KeyPair,
  x25519PublicKey,
  x25519SharedSecret,
} from './curves';
import { bytesToHex, hexToBytes } from './hash';
import { randomBytes } from './random';
import { sign, signingPublicKey, verifySignature } from './signing';

/**
 * Known-answer tests from the RFCs, because a curve that agrees with itself proves nothing.
 * `packages/peer` reached these primitives straight from `@noble` until 2026-09-24 (ADR-15 §8).
 * Its mailbox and handshake now go through this seam, so the seam gets the vectors.
 */

describe('X25519 (RFC 7748 §6.1)', () => {
  const alice = {
    secret: '77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a',
    public: '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a',
  };
  const bob = {
    secret: '5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb',
    public: 'de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f',
  };
  const shared = '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742';

  it('derives both public keys', () => {
    expect(bytesToHex(x25519PublicKey(hexToBytes(alice.secret)))).toBe(alice.public);
    expect(bytesToHex(x25519PublicKey(hexToBytes(bob.secret)))).toBe(bob.public);
  });

  it('agrees the same shared secret from either side', () => {
    expect(bytesToHex(x25519SharedSecret(hexToBytes(alice.secret), hexToBytes(bob.public)))).toBe(
      shared,
    );
    expect(bytesToHex(x25519SharedSecret(hexToBytes(bob.secret), hexToBytes(alice.public)))).toBe(
      shared,
    );
  });

  it('makes a key pair from a seed, deterministically, whose halves belong together', () => {
    const seed = new Uint8Array(32).fill(9);
    const pair = x25519KeyPair(seed);
    expect(pair.secretKey).toHaveLength(32);
    expect(pair.publicKey).toStrictEqual(x25519PublicKey(pair.secretKey));
    expect(x25519KeyPair(seed)).toStrictEqual(pair);
  });

  it('two fresh pairs agree with each other', () => {
    const a = x25519KeyPair(randomBytes(32));
    const b = x25519KeyPair(randomBytes(32));
    expect(x25519SharedSecret(a.secretKey, b.publicKey)).toStrictEqual(
      x25519SharedSecret(b.secretKey, a.publicKey),
    );
  });

  it('refuses a low-order public key rather than returning an all-zero secret', () => {
    expect(() => x25519SharedSecret(hexToBytes(alice.secret), new Uint8Array(32))).toThrow();
  });
});

describe('an Ed25519 identity as an X25519 key (ADR-24 §2, 2026-11-11)', () => {
  it('maps the public key and the secret key to the same X25519 pair', () => {
    for (let i = 0; i < 8; i += 1) {
      const seed = randomBytes(32);
      const identity = signingPublicKey(seed);
      expect(bytesToHex(x25519PublicKey(x25519FromEd25519Secret(seed)))).toBe(
        bytesToHex(x25519FromEd25519Public(identity)),
      );
    }
  });

  it('lets a sender agree a secret with an identity key that exchanged nothing else', () => {
    const seed = randomBytes(32);
    const ephemeral = x25519KeyPair(randomBytes(32));
    const sent = x25519SharedSecret(
      ephemeral.secretKey,
      x25519FromEd25519Public(signingPublicKey(seed)),
    );
    const opened = x25519SharedSecret(x25519FromEd25519Secret(seed), ephemeral.publicKey);
    expect(bytesToHex(sent)).toBe(bytesToHex(opened));
    const stranger = x25519SharedSecret(
      x25519FromEd25519Secret(randomBytes(32)),
      ephemeral.publicKey,
    );
    expect(bytesToHex(stranger)).not.toBe(bytesToHex(sent));
  });
});

describe('HKDF-SHA-256 (RFC 5869 Appendix A)', () => {
  it('test case 1: salt and info', () => {
    const okm = hkdfSha256(
      new Uint8Array(22).fill(0x0b),
      hexToBytes('000102030405060708090a0b0c'),
      hexToBytes('f0f1f2f3f4f5f6f7f8f9'),
      42,
    );
    expect(bytesToHex(okm)).toBe(
      '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865',
    );
  });

  it('test case 3: no salt and no info', () => {
    const okm = hkdfSha256(new Uint8Array(22).fill(0x0b), undefined, undefined, 42);
    expect(bytesToHex(okm)).toBe(
      '8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8',
    );
  });
});

describe('Ed25519 (RFC 8032 §7.1, test 1)', () => {
  const secret = hexToBytes('9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60');
  const publicKey = 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a';
  const signature =
    'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b';

  it('derives the public key and signs the empty message', () => {
    expect(bytesToHex(signingPublicKey(secret))).toBe(publicKey);
    expect(bytesToHex(sign(new Uint8Array(0), secret))).toBe(signature);
  });

  it('verifies, and says no rather than throwing on a malformed signature', () => {
    expect(verifySignature(hexToBytes(signature), new Uint8Array(0), hexToBytes(publicKey))).toBe(
      true,
    );
    expect(verifySignature(new Uint8Array(3), new Uint8Array(0), hexToBytes(publicKey))).toBe(
      false,
    );
  });
});
