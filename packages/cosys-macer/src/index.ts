/**
 * `@cosys/macer`: the MACER records in TypeScript (ADR-37 §9, as amended 2026-11-25; PLAN M56-5).
 *
 * The types, their codecs and their validity are `generated.ts`, which the Lean emitter in `spec/`
 * writes from the same declarations as `spec/out/Codec.lean`, `records.cddl` and `nep-record`'s
 * Rust; this package adds the runtime under them (`codec`, `check`). `vectors.test.ts` reproduces
 * `spec/out/vectors.json` byte for byte, both ways.
 *
 * @module
 */

export * from './generated';
export { type Codec, decode, encode, MacerError } from './codec';
