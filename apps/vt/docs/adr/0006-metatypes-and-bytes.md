# ADR-0006: An electoral metatype, a cryptographic metatype, and the bytes

**Status:** Proposed, 2026-12-10. From the MACER reading, changes 6 to 8.

*Amended 2026-12-11:* decisions 1 and 2 are now MACER's, by the founder's call that day (add both
to MACER, not to vt alone). The platform's ADR-43 (`docs/adr/ADR-43-electoral-and-cryptographic-metatypes.md`)
states their rules and adds them to the Lean spec, `@cosys/macer` and `@cosys/meta`. Decision 3,
the bytes, stays here and stays last.

## Decision

1. **Electoral metatype.** Its invariants: one counted vote per registrant per ballot; no link
   between a vote entry and its voter entry outside the sealed block; every vote stamped inside the
   revision's voting window. Today these are table checks scattered across the schema.
2. **Cryptographic metatype.** Keys, shares, commitments and ciphertexts are algebraic values with
   group laws. The metatype names the curve and fixes the encoding, which ends the curve fallback
   the schema resolves at check time.
3. **Bytes.** Signatures move from JSON-tagged `Digest(...)` over SQL values to float-free
   deterministic CBOR. Existing networks are read through a lens per schema version and never
   rewritten. This is the last change in the plan, because it touches every signature.

## Laws

A1 to A3, F1 to F3, G1.
