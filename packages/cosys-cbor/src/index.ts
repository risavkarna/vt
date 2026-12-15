/**
 * `@cosys/cbor`: the inlined CBOR.js under our name (ADR-01 §7 as amended 2026-11-24; PLAN M55-1).
 *
 * The code is upstream's, in `upstream/cyberphone/CBOR.js`, never edited here; npm resolves
 * `cbor-core` to that workspace, and this package re-exports it, because npm has no `workspace:`
 * alias. The published copy carries the same code under `vendor/cbor-core/` instead
 * (`scripts/stage-packages.mjs`, `VENDORED`). CBOR.js ships no type declarations, so `types.ts`
 * declares the part of its API our codecs use (`@cosys/macer`, PLAN M56-5).
 *
 * Its encoder writes RFC 8949 §4.2.1's deterministic encoding and its decoder refuses anything
 * else unless asked to be lenient, which is the profile of ADR-37 §9a once floats, tags and
 * `null` are kept out by the codec above it.
 *
 * ```ts
 * import { CBOR } from '@cosys/cbor';
 *
 * const bytes = CBOR.Map().set(CBOR.Int(1), CBOR.String('a')).encode(); // a1 01 61 61
 * CBOR.decode(bytes).toDiagnostic(false); // '{1:"a"}'
 * ```
 *
 * @module
 */

import cborCore from 'cbor-core';

import type { Cbor } from './types';

export type { Cbor, CborArray, CborMap, CborObject } from './types';

/** CBOR.js, typed: its item constructors, and `decode`, which refuses a non-deterministic encoding. */
// Through `unknown`: CBOR.js's own shape (classes behind a Proxy that refuses `new`) is not one a
// checker can relate to the call signatures `Cbor` declares.
export const CBOR: Cbor = cborCore as unknown as Cbor;

/** CBOR.js, typed; the same as `CBOR`. */
export default CBOR;
