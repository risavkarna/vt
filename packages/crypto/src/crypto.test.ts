import { describe, expect, it, vi } from 'vitest';

import { constantTimeEqual } from './compare';
import { DecryptionError, open, seal, tryOpen } from './cipher';
import { createSha256Stream, sha256Bytes, sha256Hex } from './hash';
import { deriveKey, deriveKeySync } from './kdf';
import {
  DEFAULT_ARGON2ID_PARAMS,
  InvalidParametersError,
  assertArgon2idParams,
  KEY_BYTES,
  NONCE_BYTES,
  SALT_BYTES,
} from './params';
import { randomKey, randomNonce, randomSalt } from './random';

const utf8 = (value: string) => new TextEncoder().encode(value);

/** Cheap parameters. Cost is a device measurement (ADR-03 §4), not a unit-test concern. */
const FAST = { params: { m: 256, t: 1, p: 1 } } as const;

describe('Argon2id (ADR-03)', () => {
  it('is deterministic for a passphrase and salt', async () => {
    const salt = randomSalt();
    const first = await deriveKey('correct horse battery staple', salt, FAST);
    const second = await deriveKey('correct horse battery staple', salt, FAST);
    expect(first).toEqual(second);
    expect(first).toHaveLength(KEY_BYTES);
  });

  it('gives a different key for a different salt — which is what the salt is for', async () => {
    const passphrase = 'correct horse battery staple';
    const a = await deriveKey(passphrase, randomSalt(), FAST);
    const b = await deriveKey(passphrase, randomSalt(), FAST);
    expect(a).not.toEqual(b);
  });

  it('gives a different key for different parameters, which is why they are in the manifest', async () => {
    const salt = randomSalt();
    const a = await deriveKey('pass', salt, { params: { m: 256, t: 1, p: 1 } });
    const b = await deriveKey('pass', salt, { params: { m: 256, t: 2, p: 1 } });
    expect(a).not.toEqual(b);
  });

  it('agrees with its synchronous twin', async () => {
    const salt = randomSalt();
    expect(await deriveKey('pass', salt, FAST)).toEqual(deriveKeySync('pass', salt, FAST));
  });

  it('reports progress, so a three-second derivation is not a frozen screen', async () => {
    const onProgress = vi.fn();
    await deriveKey('pass', randomSalt(), { params: { m: 1024, t: 2, p: 1 }, onProgress });
    expect(onProgress).toHaveBeenCalled();
    const fractions = onProgress.mock.calls.map(([value]) => value as number);
    expect(Math.min(...fractions)).toBeGreaterThan(0);
    expect(Math.max(...fractions)).toBeCloseTo(1, 5);
  });

  it('refuses a salt too short to be one', async () => {
    await expect(deriveKey('pass', new Uint8Array(4), FAST)).rejects.toThrow(TypeError);
  });

  /**
   * §3: restore reads parameters out of the file it is restoring. A backup file is
   * untrusted input, so the parameters in it are validated before they are honoured.
   */
  describe('parameters read from a manifest', () => {
    it('accepts the ADR default', () => {
      expect(() => assertArgon2idParams(DEFAULT_ARGON2ID_PARAMS)).not.toThrow();
      expect(DEFAULT_ARGON2ID_PARAMS).toEqual({ m: 32 * 1024, t: 3, p: 1 });
    });

    it('refuses a memory cost that would take down a 4 GB phone', () => {
      expect(() => assertArgon2idParams({ m: 4 * 1024 * 1024, t: 3, p: 1 })).toThrow(
        InvalidParametersError,
      );
    });

    it('refuses parameters that are not Argon2id at all', () => {
      expect(() => assertArgon2idParams({ m: 32 * 1024, t: 0, p: 1 })).toThrow();
      expect(() => assertArgon2idParams({ m: 32 * 1024, t: 3, p: 0 })).toThrow();
      expect(() => assertArgon2idParams({ m: 1.5, t: 3, p: 1 })).toThrow();
    });

    it('names the parameter and the bound, so the failure is actionable', () => {
      expect(() => assertArgon2idParams({ m: 1, t: 3, p: 1 })).toThrow(/parameter m .*\[8, /);
    });
  });
});

describe('XChaCha20-Poly1305 (ADR-03)', () => {
  const key = randomKey();
  const nonce = randomNonce();
  const plaintext = utf8('entries.jsonl line 1\nentries.jsonl line 2');

  it('round-trips', () => {
    expect(open(key, nonce, seal(key, nonce, plaintext))).toEqual(plaintext);
  });

  it('is an AEAD: a flipped byte fails rather than decrypting to nonsense', () => {
    const sealed = seal(key, nonce, plaintext);
    sealed[3] = (sealed[3] ?? 0) ^ 0x01;
    expect(() => open(key, nonce, sealed)).toThrow(DecryptionError);
    expect(tryOpen(key, nonce, sealed)).toBeNull();
  });

  it('fails on the wrong key and on the wrong nonce', () => {
    const sealed = seal(key, nonce, plaintext);
    expect(tryOpen(randomKey(), nonce, sealed)).toBeNull();
    expect(tryOpen(key, randomNonce(), sealed)).toBeNull();
  });

  it('authenticates associated data, so an edited manifest will not open its own file', () => {
    const manifest = utf8('{"m":32768,"t":3,"p":1}');
    const tampered = utf8('{"m":8,"t":1,"p":1}');
    const sealed = seal(key, nonce, plaintext, manifest);
    expect(open(key, nonce, sealed, manifest)).toEqual(plaintext);
    expect(tryOpen(key, nonce, sealed, tampered)).toBeNull();
  });

  it('says nothing about why it failed', () => {
    // A wrong passphrase and a corrupt file are the same event to the patient, and
    // distinguishing them only helps someone testing passphrases (§6).
    const sealed = seal(key, nonce, plaintext);
    expect(() => open(randomKey(), nonce, sealed)).toThrow('the container could not be decrypted');
  });

  it('rejects a key or nonce of the wrong width as a programming error, not a decrypt failure', () => {
    expect(() => seal(new Uint8Array(16), nonce, plaintext)).toThrow(TypeError);
    expect(() => seal(key, new Uint8Array(12), plaintext)).toThrow(TypeError);
  });

  it('adds exactly the Poly1305 tag to the length', () => {
    expect(seal(key, nonce, plaintext).length).toBe(plaintext.length + 16);
  });
});

describe('streaming SHA-256 (ADR-03)', () => {
  const data = utf8('the quick brown fox jumps over the lazy dog');

  it('matches the one-shot hash however the chunks fall', () => {
    const expected = sha256Hex(data);
    for (const size of [1, 3, 7, 16, data.length]) {
      const stream = createSha256Stream();
      for (let offset = 0; offset < data.length; offset += size) {
        stream.update(data.subarray(offset, offset + size));
      }
      expect(stream.hex()).toBe(expected);
    }
  });

  it('matches the published vector for the empty input', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
  });

  it('is chainable, which is what a chunked file read wants', () => {
    const stream = createSha256Stream();
    expect(stream.update(data.subarray(0, 4)).update(data.subarray(4)).hex()).toBe(sha256Hex(data));
  });

  it('refuses to be used after it has been finished', () => {
    const stream = createSha256Stream();
    stream.digest();
    expect(() => stream.update(data)).toThrow(/already finished/);
    expect(() => stream.digest()).toThrow(/already finished/);
  });

  it('returns raw bytes as well as hex', () => {
    expect(sha256Bytes(data)).toHaveLength(32);
  });
});

describe('constant-time compare (ADR-03 §5)', () => {
  it('is true for equal bytes and false for a single differing byte', () => {
    const a = Uint8Array.from([1, 2, 3, 4]);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3, 4]))).toBe(true);
    expect(constantTimeEqual(a, Uint8Array.from([1, 2, 3, 5]))).toBe(false);
  });

  it('is false for different lengths — length is not secret', () => {
    expect(constantTimeEqual(Uint8Array.from([1]), Uint8Array.from([1, 2]))).toBe(false);
  });

  it('does not compare references, which `===` would', () => {
    const a = Uint8Array.from([9, 9]);
    const b = Uint8Array.from([9, 9]);
    expect(a === b).toBe(false);
    expect(constantTimeEqual(a, b)).toBe(true);
  });
});

describe('entropy (ADR-03)', () => {
  it('produces the widths the primitives require', () => {
    expect(randomKey()).toHaveLength(KEY_BYTES);
    expect(randomNonce()).toHaveLength(NONCE_BYTES);
    expect(randomSalt()).toHaveLength(SALT_BYTES);
  });

  it('does not repeat', () => {
    const seen = new Set(Array.from({ length: 64 }, () => randomKey().join(',')));
    expect(seen.size).toBe(64);
  });
});
