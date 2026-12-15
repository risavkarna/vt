import { getRandomBytes, getRandomValues } from 'expo-crypto';

/** Cryptographically secure random bytes. Node tests substitute expo-crypto (vitest.config.mts). */
export function randomBytes(byteCount: number): Uint8Array {
  return getRandomBytes(byteCount);
}

/**
 * Gives `@noble` the OS CSPRNG where the runtime has no Web Crypto (ADR-03).
 *
 * `@noble/curves` 2.x reads `globalThis.crypto.getRandomValues` at call time, and not only for
 * key generation: an Ed25519 `getPublicKey` or `sign` blinds the secret scalar with fresh random
 * bytes. Node has Web Crypto, so every test passed; the first real sync between two handsets
 * threw inside `randomBytes` on a Galaxy M16 (2026-09-23), because Hermes has none.
 *
 * Installed rather than avoided because the blinding is not a call site this repository owns.
 * The source is `expo-crypto`, the same one `randomBytes` above uses, so ADR-03's sentence
 * ("entropy comes from the OS CSPRNG through `expo-crypto`") stays true of every byte `@noble`
 * draws. A runtime that already has `getRandomValues` is left alone.
 *
 * Idempotent, and run when this module is first imported: everything that reaches `@noble`
 * goes through `src/lib/crypto`, which imports this file.
 */
export function installGlobalRandom(): void {
  const holder = globalThis as { crypto?: { getRandomValues?: unknown } };
  if (typeof holder.crypto?.getRandomValues === 'function') return;
  const fill = <T extends ArrayBufferView>(array: T): T => {
    getRandomValues(array as unknown as Uint8Array);
    return array;
  };
  if (holder.crypto === undefined || holder.crypto === null) {
    Object.defineProperty(globalThis, 'crypto', {
      value: { getRandomValues: fill },
      configurable: true,
      writable: true,
    });
  } else {
    holder.crypto.getRandomValues = fill;
  }
}

installGlobalRandom();
