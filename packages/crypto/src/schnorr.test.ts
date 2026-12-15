import { describe, expect, it } from 'vitest';

import { bytesToHex, hexToBytes } from './hash';
import { isSchnorrSecretKey, schnorrPublicKey, schnorrSign, schnorrVerify } from './schnorr';

/** BIP-340's test vector 0 (github.com/bitcoin/bips, bip-0340/test-vectors.csv). */
const SECRET = hexToBytes('0000000000000000000000000000000000000000000000000000000000000003');
const PUBLIC = 'f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9';
const AUX = new Uint8Array(32);
const MESSAGE = new Uint8Array(32);
const SIGNATURE =
  'e907831f80848d1069a5371b402410364bdf1c5f8307b0084c55f1cE2dca821525f66a4a85ea8b71e482a74f382d2ce5ebeee8fdb2172f477df4900d310536c0'.toLowerCase();

describe('BIP-340 Schnorr, for Nostr events (ADR-03, 2026-10-24)', () => {
  it('reproduces test vector 0', () => {
    expect(bytesToHex(schnorrPublicKey(SECRET))).toBe(PUBLIC);
    expect(bytesToHex(schnorrSign(MESSAGE, SECRET, AUX))).toBe(SIGNATURE);
    expect(schnorrVerify(hexToBytes(SIGNATURE), MESSAGE, hexToBytes(PUBLIC))).toBe(true);
  });

  it('refuses a signature over another message, by another key, or malformed', () => {
    const other = new Uint8Array(32).fill(1);
    expect(schnorrVerify(hexToBytes(SIGNATURE), other, hexToBytes(PUBLIC))).toBe(false);
    expect(
      schnorrVerify(hexToBytes(SIGNATURE), MESSAGE, schnorrPublicKey(hexToBytes('11'.repeat(32)))),
    ).toBe(false);
    expect(schnorrVerify(new Uint8Array(3), MESSAGE, hexToBytes(PUBLIC))).toBe(false);
  });

  it('signs with fresh randomness by default, and still verifies', () => {
    const a = schnorrSign(MESSAGE, SECRET);
    const b = schnorrSign(MESSAGE, SECRET);
    expect(bytesToHex(a)).not.toBe(bytesToHex(b));
    expect(schnorrVerify(a, MESSAGE, schnorrPublicKey(SECRET))).toBe(true);
  });

  it('tells a usable secret key from zero and from one past the group order', () => {
    expect(isSchnorrSecretKey(SECRET)).toBe(true);
    expect(isSchnorrSecretKey(new Uint8Array(32))).toBe(false);
    expect(isSchnorrSecretKey(new Uint8Array(32).fill(0xff))).toBe(false);
  });
});
