# Changelog

Every `@cosys` package is published at one version (`scripts/stage-packages.mjs`), so a version
here is the release that carries the change.

## Unreleased: the next minor release (breaking, while 0.x)

- **The condenser** (`cond`), MA's first operator: a view as a fold whose values combine by a
  `Merge`. `coordination` reads `free` (a join), `once` (a sum: each record counted once) or
  `sealed` (order-dependent) off the merge; `condenseDeliveries` and `condenseApart` read a stream or
  two parts held apart. `condenserLaws` checks the merge, order and repeats, and that a split
  condensed apart and combined gives the whole.
- **The UDM step** (`effect.ts`): `StepOutcome` is a response, an effect or a `Deferral`, which names
  the operation, its seal kind and what the seal is about. `stepOutcome` defers every sealed
  operation without emitting; `releases` says whether arrived seals release a deferral.
- **Translations as lenses** (ADR-37 §12, L2, on the MACER side). `putLog` writes a target log
  back through a co-signed translation and keeps the source records it does not map
  (`complementOf`), so `getPut` and `putGet` hold on whole logs; `lensLaws` checks both as seeded
  laws. A read-only translation is checked by `injective` and `injectiveLaw`. `bodyLens` hands one
  concept's body map to `@cosys/record`'s lens-law kit in the shape its payload lenses use.
- **A lease's window is read by witnessed time.** `sealCounts`' third argument is now `witnessed`,
  the stamps of a witness rule's witnesses or an epoch seal every party co-signed, in place of
  `signedAt`. A signer could backdate the time it wrote, so a lease no longer counts on it; with no
  witnessed time a lease's seal does not count.
- **`witnessedWithin`**: whether `need` of a witness rule's witnesses stamped inside a window, each
  counted once. Stamps only add, so a seal that fell inside never falls out; on a window with no
  start it agrees with `sealCounts`' sealed time.
- **`witnessedWithin`'s options**: `keeper`, the witness rule's own window, and `parties`, the
  seal's signer and everyone the sealed rule names, whose stamps never count. It is fixed by the
  rule, so a seal that counted never stops counting when a party co-signs later. A lease passes its
  lessee, a caller placing a quorum's seal passes the quorum's parties and the seal's signer, and
  `Witnessed`'s stamps take an optional `keeper`.
- **`Attestation.kind`** (optional, `signed`): what produced a witness's stamp. A trusted timestamp
  (RFC 3161) is a kind to come. The count never reads it.
