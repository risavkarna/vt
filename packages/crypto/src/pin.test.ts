import { describe, expect, it, vi } from 'vitest';

import { fromBase64 } from './base64';
import { bytesToHex, hexToBytes, hmacSha256 } from './hash';
import {
  PIN_KEY_BYTES,
  PinKeyUnavailableError,
  createArgon2idPinVerifier,
  createPinVerifier,
  isDeviceBoundVerifier,
  parsePinVerifier,
  verifyPin,
} from './pin';
import { DEFAULT_ARGON2ID_PARAMS, PIN_ARGON2ID_PARAMS, SALT_BYTES } from './params';

/** Cheap parameters for version 1 records; the real cost is a device measurement (ADR-03 §4). */
const FAST = { params: { m: 256, t: 1, p: 1 } } as const;

/** A fixed PIN key. On a phone it is 32 random bytes in the Keystore. */
const KEY = new Uint8Array(PIN_KEY_BYTES).map((_, i) => i + 1);
const OTHER_KEY = new Uint8Array(PIN_KEY_BYTES).map((_, i) => 255 - i);
const WITH_KEY = { pinKey: KEY } as const;
const NO_KEY = { pinKey: null } as const;

describe('HMAC-SHA256 (RFC 4231 known answers)', () => {
  // Test cases 1, 2 and 6 of RFC 4231 §4. Case 6 has a key longer than the block size, which
  // is the branch a hand-rolled HMAC most often gets wrong.
  it('case 1', () => {
    const key = hexToBytes('0b'.repeat(20));
    const data = new TextEncoder().encode('Hi There');
    expect(bytesToHex(hmacSha256(key, data))).toBe(
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    );
  });

  it('case 2', () => {
    const key = new TextEncoder().encode('Jefe');
    const data = new TextEncoder().encode('what do ya want for nothing?');
    expect(bytesToHex(hmacSha256(key, data))).toBe(
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    );
  });

  it('case 6', () => {
    const key = hexToBytes('aa'.repeat(131));
    const data = new TextEncoder().encode('Test Using Larger Than Block-Size Key - Hash Key First');
    expect(bytesToHex(hmacSha256(key, data))).toBe(
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    );
  });
});

describe('the PIN verifier, version 2 (ADR-03 §5, 2026-09-24)', () => {
  it('accepts the right PIN and rejects a wrong one', async () => {
    const verifier = createPinVerifier('4821', KEY);
    expect(verifier.kdf).toBe('hmac-sha256');
    expect(verifier.version).toBe(2);
    expect(await verifyPin('4821', verifier, WITH_KEY)).toBe(true);
    expect(await verifyPin('4822', verifier, WITH_KEY)).toBe(false);
    expect(await verifyPin('', verifier, WITH_KEY)).toBe(false);
  });

  it('is keyed: the same record under another phone’s key accepts nothing', async () => {
    // What a copied database is worth without the Keystore: not even the right PIN.
    const verifier = createPinVerifier('4821', KEY);
    expect(await verifyPin('4821', verifier, { pinKey: OTHER_KEY })).toBe(false);
  });

  it('never accepts a PIN when this phone has no key; it says so instead', async () => {
    const verifier = createPinVerifier('4821', KEY);
    await expect(verifyPin('4821', verifier, NO_KEY)).rejects.toBeInstanceOf(
      PinKeyUnavailableError,
    );
    await expect(verifyPin('0000', verifier, NO_KEY)).rejects.toBeInstanceOf(
      PinKeyUnavailableError,
    );
  });

  it('refuses a key of the wrong width rather than using it', async () => {
    expect(() => createPinVerifier('4821', new Uint8Array(16))).toThrow();
    const verifier = createPinVerifier('4821', KEY);
    await expect(verifyPin('4821', verifier, { pinKey: new Uint8Array(16) })).rejects.toThrow();
  });

  it('gives two patients with the same PIN different verifiers', async () => {
    const a = createPinVerifier('1234', KEY);
    const b = createPinVerifier('1234', KEY);
    expect(a.salt).not.toBe(b.salt);
    expect(a.hash).not.toBe(b.hash);
    expect(await verifyPin('1234', a, WITH_KEY)).toBe(true);
    expect(await verifyPin('1234', b, WITH_KEY)).toBe(true);
  });

  it('never stores the PIN or the key', () => {
    const verifier = createPinVerifier('4821', KEY);
    const json = JSON.stringify(verifier);
    expect(json).not.toContain('4821');
    expect(json).not.toContain(bytesToHex(KEY));
    expect(Object.keys(verifier).sort()).toEqual(['hash', 'kdf', 'salt', 'version']);
    expect(fromBase64(verifier.salt)).toHaveLength(SALT_BYTES);
  });

  it('distinguishes leading zeros and tolerates only surrounding whitespace', async () => {
    const zeros = createPinVerifier('0012', KEY);
    expect(await verifyPin('12', zeros, WITH_KEY)).toBe(false);
    expect(await verifyPin('0012', zeros, WITH_KEY)).toBe(true);
    const plain = createPinVerifier('4821', KEY);
    expect(await verifyPin(' 4821 ', plain, WITH_KEY)).toBe(true);
    expect(await verifyPin('48 21', plain, WITH_KEY)).toBe(false);
  });

  it('is bound to this phone, so it does not travel in a backup', () => {
    expect(isDeviceBoundVerifier(createPinVerifier('4821', KEY))).toBe(true);
  });
});

describe('a version 1 record from before 2026-09-24 still unlocks', () => {
  it('verifies an existing Argon2id PIN after the upgrade, with or without a PIN key', async () => {
    // The founder's own phone holds one of these. The upgrade must not lock them out, and
    // must not depend on a key that did not exist when the PIN was set.
    const existing = await createArgon2idPinVerifier('4821', FAST);
    const stored = parsePinVerifier(JSON.parse(JSON.stringify(existing)));
    expect(stored?.kdf).toBe('argon2id');
    expect(await verifyPin('4821', stored!, NO_KEY)).toBe(true);
    expect(await verifyPin('4821', stored!, WITH_KEY)).toBe(true);
    expect(await verifyPin('4822', stored!, NO_KEY)).toBe(false);
    // It carries no Keystore binding, so an old archive restores it as before.
    expect(isDeviceBoundVerifier(stored!)).toBe(false);
  });

  it('keeps reading its parameters from the record, not from today’s defaults', async () => {
    const heavy = await createArgon2idPinVerifier('4821', { params: { m: 1024, t: 3, p: 1 } });
    expect(heavy.params).toEqual({ m: 1024, t: 3, p: 1 });
    expect(await verifyPin('4821', heavy, NO_KEY)).toBe(true);
    expect(await verifyPin('4822', heavy, NO_KEY)).toBe(false);
  }, 30_000);

  it('defaulted to the PIN parameters, not the backup ones', async () => {
    const onProgress = vi.fn();
    const verifier = await createArgon2idPinVerifier('4821', { onProgress });
    expect(verifier.params).toEqual(PIN_ARGON2ID_PARAMS);
    expect(verifier.params).not.toEqual(DEFAULT_ARGON2ID_PARAMS);
    expect(onProgress).toHaveBeenCalled();
  }, 30_000);
});

describe('reading a stored verifier', () => {
  it('round-trips both versions through JSON', async () => {
    const v2 = createPinVerifier('4821', KEY);
    expect(parsePinVerifier(JSON.parse(JSON.stringify(v2)))).toEqual(v2);
    const v1 = await createArgon2idPinVerifier('4821', FAST);
    expect(parsePinVerifier(JSON.parse(JSON.stringify(v1)))).toEqual(v1);
  });

  it('returns null rather than throwing on anything unexpected', () => {
    expect(parsePinVerifier(null)).toBeNull();
    expect(parsePinVerifier({})).toBeNull();
    expect(parsePinVerifier({ version: 2, kdf: 'argon2id' })).toBeNull();
    // A version and an algorithm that do not belong together.
    expect(parsePinVerifier({ version: 1, kdf: 'hmac-sha256', salt: 'a', hash: 'b' })).toBeNull();
    expect(
      parsePinVerifier({ version: 1, kdf: 'scrypt', params: {}, salt: 'a', hash: 'b' }),
    ).toBeNull();
  });

  it('rejects an extra field, so a hand-edited record does not silently half-apply', () => {
    expect(
      parsePinVerifier({
        version: 1,
        kdf: 'argon2id',
        params: { m: 256, t: 1, p: 1 },
        salt: 'AAAA',
        hash: 'AAAA',
        bypass: true,
      }),
    ).toBeNull();
    expect(
      parsePinVerifier({ version: 2, kdf: 'hmac-sha256', salt: 'AAAA', hash: 'AAAA', key: 'x' }),
    ).toBeNull();
  });
});
