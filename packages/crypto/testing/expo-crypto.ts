// Node stand-in for expo-crypto, wired up in vitest.config.ts.
import { randomBytes as nodeRandomBytes } from 'node:crypto';

export function getRandomBytes(byteCount: number): Uint8Array {
  return new Uint8Array(nodeRandomBytes(byteCount));
}

export function getRandomBytesAsync(byteCount: number): Promise<Uint8Array> {
  return Promise.resolve(getRandomBytes(byteCount));
}

export function getRandomValues<T extends ArrayBufferView>(typedArray: T): T {
  const bytes = new Uint8Array(typedArray.buffer, typedArray.byteOffset, typedArray.byteLength);
  bytes.set(nodeRandomBytes(bytes.byteLength));
  return typedArray;
}
