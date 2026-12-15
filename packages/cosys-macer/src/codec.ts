/**
 * The codec the generated types sit on: a value to a CBOR item of ADR-37 §9a's profile and back,
 * over `@cosys/cbor` (the inlined CBOR.js).
 *
 * `encode` writes CBOR.js's deterministic encoding of the item. `decode` asks CBOR.js for a strict
 * decode, which refuses any encoding that is not deterministic, reads the value, and keeps it only
 * if encoding it again gives the input, as the spec's `decode` does (`spec/Macer/Codec.lean`): an
 * unknown key, a float, a tag or a `null` is refused, because no value of ours encodes to it.
 *
 * @module
 */

import { CBOR, type CborMap, type CborObject } from '@cosys/cbor';

/** Why bytes or JSON were refused. */
export class MacerError extends Error {
  override name = 'MacerError';
}

/** A type of the profile: its item both ways, its validity, and its JSON both ways. */
export interface Codec<T> {
  toItem(value: T): CborObject;
  fromItem(item: CborObject): T;
  valid(value: T): boolean;
  toJson(value: T): unknown;
  fromJson(json: unknown): T;
}

/** A value's bytes. */
export function encode<T>(codec: Codec<T>, value: T): Uint8Array {
  return codec.toItem(value).encode();
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** A value from its bytes, if they are exactly the bytes `encode` writes for it. */
export function decode<T>(codec: Codec<T>, bytes: Uint8Array): T {
  let item: CborObject;
  try {
    item = CBOR.decode(bytes);
  } catch (error) {
    throw new MacerError(`CBOR: ${error instanceof Error ? error.message : String(error)}`);
  }
  const value = codec.fromItem(item);
  if (!same(encode(codec, value), bytes)) throw new MacerError('not the canonical encoding');
  return value;
}

/** A product: its present fields, keyed by number. */
export function product(fields: readonly (readonly [number, CborObject | undefined])[]): CborMap {
  const map = CBOR.Map();
  for (const [key, value] of fields) if (value !== undefined) map.set(CBOR.Int(key), value);
  return map;
}

/** A sum: `[index, { arguments }]`. */
export function sum(index: number, args: readonly (readonly [number, CborObject | undefined])[]): CborObject {
  return CBOR.Array().add(CBOR.Int(index)).add(product(args));
}

/** The map of a product. */
export function asProduct(item: CborObject): CborMap {
  if (!(item instanceof CBOR.Map)) throw new MacerError('expected a map');
  return item;
}

/** The index and the arguments of a sum. */
export function asSum(item: CborObject): readonly [number, CborMap] {
  if (!(item instanceof CBOR.Array) || item.length !== 2) throw new MacerError('expected [index, { arguments }]');
  const index = item.get(0).getUint32();
  return [index, asProduct(item.get(1))];
}

/** A required field. */
export function field<T>(map: CborMap, key: number, codec: Codec<T>): T {
  const k = CBOR.Int(key);
  if (!map.containsKey(k)) throw new MacerError(`missing field ${key}`);
  return codec.fromItem(map.get(k));
}

/** An optional field, spread into the object: absent is no key at all. */
export function optField<K extends string, T>(
  map: CborMap,
  key: number,
  name: K,
  codec: Codec<T>,
): { [P in K]?: T } {
  const k = CBOR.Int(key);
  if (!map.containsKey(k)) return {};
  return { [name]: codec.fromItem(map.get(k)) } as { [P in K]?: T };
}

/** The object a JSON value must be. */
export function asObject(json: unknown): Readonly<Record<string, unknown>> {
  if (typeof json !== 'object' || json === null || Array.isArray(json)) throw new MacerError('expected an object');
  return json as Record<string, unknown>;
}

const hexOf = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

function unhex(json: unknown): Uint8Array {
  if (typeof json !== 'string' || json.length % 2 !== 0 || !/^[0-9a-f]*$/.test(json)) {
    throw new MacerError('expected lowercase hex');
  }
  return Uint8Array.from(json.match(/../g) ?? [], (pair) => parseInt(pair, 16));
}

function number(json: unknown, max: number): number {
  if (typeof json !== 'number' || !Number.isInteger(json) || json < 0 || json > max) {
    throw new MacerError(`expected an integer from 0 to ${max}`);
  }
  return json;
}

function decimal(json: unknown, min: bigint, max: bigint): bigint {
  if (typeof json !== 'string' || !/^-?(0|[1-9][0-9]*)$/.test(json)) throw new MacerError('expected a decimal string');
  const n = BigInt(json);
  if (n < min || n > max) throw new MacerError('out of range');
  return n;
}

const uintCodec = (max: number, read: (item: CborObject) => number): Codec<number> => ({
  toItem: (n) => CBOR.Int(n),
  fromItem: read,
  valid: () => true,
  toJson: (n) => n,
  fromJson: (j) => number(j, max),
});

export const bool: Codec<boolean> = {
  toItem: (b) => CBOR.Boolean(b),
  fromItem: (item) => item.getBoolean(),
  valid: () => true,
  toJson: (b) => b,
  fromJson: (j) => {
    if (typeof j !== 'boolean') throw new MacerError('expected a boolean');
    return j;
  },
};
export const uint8 = uintCodec(0xff, (item) => item.getUint8());
export const uint16 = uintCodec(0xffff, (item) => item.getUint16());
export const uint32 = uintCodec(0xffffffff, (item) => item.getUint32());
export const uint64: Codec<bigint> = {
  toItem: (n) => CBOR.Int(n),
  fromItem: (item) => item.getUint64(),
  valid: () => true,
  toJson: (n) => n.toString(),
  fromJson: (j) => decimal(j, 0n, 0xffffffffffffffffn),
};
export const int64: Codec<bigint> = {
  toItem: (n) => CBOR.Int(n),
  fromItem: (item) => item.getInt64(),
  valid: () => true,
  toJson: (n) => n.toString(),
  fromJson: (j) => decimal(j, -0x8000000000000000n, 0x7fffffffffffffffn),
};
export const text: Codec<string> = {
  toItem: (s) => CBOR.String(s),
  fromItem: (item) => item.getString(),
  valid: () => true,
  toJson: (s) => s,
  fromJson: (j) => {
    if (typeof j !== 'string') throw new MacerError('expected a string');
    return j;
  },
};
export const bytes: Codec<Uint8Array> = {
  toItem: (b) => CBOR.Bytes(b),
  fromItem: (item) => item.getBytes(),
  valid: () => true,
  toJson: hexOf,
  fromJson: unhex,
};

/** A byte string of exactly `size` bytes: a hash, a key. */
export function fixed(size: number): Codec<Uint8Array> {
  const check = (b: Uint8Array) => {
    if (b.length !== size) throw new MacerError(`expected ${size} bytes, found ${b.length}`);
    return b;
  };
  return {
    toItem: (b) => CBOR.Bytes(check(b)),
    fromItem: (item) => check(item.getBytes()),
    valid: () => true,
    toJson: hexOf,
    fromJson: (j) => check(unhex(j)),
  };
}

/** A list of one type. */
export function list<T>(codec: Codec<T>): Codec<readonly T[]> {
  return {
    toItem: (xs) => xs.reduce((array, x) => array.add(codec.toItem(x)), CBOR.Array()),
    fromItem: (item) => {
      if (!(item instanceof CBOR.Array)) throw new MacerError('expected an array');
      return item.toArray().map((x) => codec.fromItem(x));
    },
    valid: () => true,
    toJson: (xs) => xs.map((x) => codec.toJson(x)),
    fromJson: (j) => {
      if (!Array.isArray(j)) throw new MacerError('expected an array');
      return j.map((x) => codec.fromJson(x));
    },
  };
}
