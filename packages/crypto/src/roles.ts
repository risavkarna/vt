/**
 * **Keys by role** (ADR-03, ADR-12 §M; the design page's §3.4, PLAN M30-4 (b)). Nearly twenty kinds
 * of key in `@cosys/peer`, `@cosys/crypto` and the apps are 32 bytes each, and a comment is all
 * that said the telemetry key is never the peer identity. A phantom brand says it to the type
 * checker instead, at no runtime cost:
 *
 * - **`Key<R>`** is what the function that makes or loads a key of role `R` returns.
 * - **`KeyFor<R>`** is what a parameter or a field that holds a key of role `R` takes: a `Key<R>`,
 *   or bytes nobody has branded yet; **a key of another role does not fit**. So the brand is
 *   adopted where keys are made, without every caller changing at once, and the one mistake it
 *   exists for, a key of one role passed where another belongs, stops compiling.
 *
 * The brand is only ever given by {@link asKey}, called where a key is derived, generated or read
 * back from storage. Widening a key to a plain `Uint8Array` (a primitive's parameter) drops the
 * brand, as it should: `sign` does not care whose key it is; the code that chose the key does.
 */

/** The roles a key may have. */
export type KeyRole =
  /** The device's Ed25519 identity (ADR-03): its seed and public key. */
  | 'identity'
  /** The telemetry signing key (ADR-12 §M1): never the identity, never the device id. */
  | 'telemetry'
  /** The static X25519 mailbox key a device derives from its identity (`@cosys/peer`'s mailbox). */
  | 'mailbox';

/** A key made for `R`. */
export type Key<R extends KeyRole> = Uint8Array & { readonly __keyRole: R };

/** Where a key for `R` is held or taken: a `Key<R>`, or bytes not yet branded; never another role's. */
export type KeyFor<R extends KeyRole> = Uint8Array & { readonly __keyRole?: R };

/** Brands `bytes` as a key of `role`. Only for the function that derives, generates or loads it. */
export function asKey<R extends KeyRole>(role: R, bytes: Uint8Array): Key<R> {
  void role;
  return bytes as Key<R>;
}
