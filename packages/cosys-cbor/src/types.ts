/**
 * The types of the part of CBOR.js (`cbor-core` 1.0.22, upstream commit 513ec6a) that our codecs
 * use. CBOR.js ships no type declarations; its full API is upstream's `npm/README.md`. Add here
 * what a codec comes to need, checked against `upstream/cyberphone/CBOR.js/npm/mjs/index.mjs`.
 *
 * @module
 */

/** Any CBOR item. */
export interface CborObject {
  encode(): Uint8Array;
  getBigInt(): bigint;
  getUint8(): number;
  getUint16(): number;
  getUint32(): number;
  getUint64(): bigint;
  getInt64(): bigint;
  getString(): string;
  getBytes(): Uint8Array;
  getBoolean(): boolean;
  /** Throws if any part of the item was never read: a key the decoder did not look at. */
  checkForUnread(): void;
  /** CBOR diagnostic notation; `prettyPrint` is required (CBOR.js refuses a call without it). */
  toDiagnostic(prettyPrint: boolean): string;
  equals(other: CborObject): boolean;
}

/** An array item. */
export interface CborArray extends CborObject {
  add(item: CborObject): CborArray;
  get(index: number): CborObject;
  toArray(): CborObject[];
  readonly length: number;
}

/** A map item. */
export interface CborMap extends CborObject {
  set(key: CborObject, value: CborObject): CborMap;
  get(key: CborObject): CborObject;
  containsKey(key: CborObject): boolean;
  getKeys(): CborObject[];
  readonly length: number;
}

/**
 * CBOR.js's API, the part our codecs use. Its constructors are called without `new` (its Proxy
 * refuses `new`); `prototype` lets `instanceof` narrow to the item's type.
 */
export interface Cbor {
  Int: { (value: bigint | number): CborObject; prototype: CborObject };
  String: { (value: string): CborObject; prototype: CborObject };
  Bytes: { (value: Uint8Array): CborObject; prototype: CborObject };
  Boolean: { (value: boolean): CborObject; prototype: CborObject };
  Array: { (): CborArray; prototype: CborArray };
  Map: { (): CborMap; prototype: CborMap };
  /** Decodes one item, refusing any encoding that is not deterministic. */
  decode(bytes: Uint8Array): CborObject;
  /** CBOR.js's version. */
  readonly version: string;
}
