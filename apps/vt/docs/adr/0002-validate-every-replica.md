# ADR-0002: Every replica validates what it receives

**Status:** Proposed, 2026-12-10. From the MACER reading, finding 1.

## Context

VoteTorrent's checks run only when a row is inserted through a peer's own Quereus. The schema's note
62-48 says so: no `createQuereusValidator` is registered in `@serfab/cadre-core`, and
`unvalidatablePendPolicy` defaults to `accept`. Rows from older builds, raw clients or replication can
be non-conforming, and readers such as `readConformingRows` and `readDecisionRows` drop them after the
fact.

## Decision

On every arrival, from any source, a row passes three checks before it enters any view: its
signature, its signer's device chain, and its concept's validator. A row that fails is kept in a
quarantine log with the reason and never enters a view. The same validator code runs on the writer
and on every replica.

## Laws

C5, H4. Tested: a generator writes non-conforming rows through the raw replication path and the law
checks that no view shows them.

## Rejected

- **Reader-side filtering only.** Every new reader must remember to filter, and one that forgets
  shows a bad row.

## Amendment, 2026-12-11 (plan 1.3)

1. **One validator per concept, the same everywhere.** `src/validation.ts` holds a validator for
   each concept an engine writes: the election, registration requests and decisions, the final roll,
   witness stamps, the four key ceremony concepts, vote blocks, the result seal and the anchor. Each
   checks that the body has exactly the fields its concept names, that the election gives the author
   that part, and the entity and relations its engine writes. `World.publish` runs it before the
   writer's own store takes the record, and every door runs it on arrival.
2. **The order of checks.** The registry first (H3), then the directory and the signature (plan 1.5),
   then the validator. A concept with no validator yet is refused, so nothing enters a view
   unchecked while engines are still being written.
3. **Waiting is not entering.** A record that names an election or a record its store does not hold
   yet waits in memory, in no view, and is checked again each time the store takes a record. Past
   10,000 waiting records the next is quarantined instead. Copies of one id that differ wait apart.
4. **A held record again.** A copy with the same content under the same signature changes nothing.
   Any other copy under a held id is validated like a new record, so it is set aside with its
   reason.
5. **One arrival at a time.** A door takes its arrivals in order, each after the last is done, so
   two never read the same store state. Without this, a record could start to wait just after the
   record it waits for was taken, and wait for ever.
6. **The daemons.** Each role's daemon holds the same door with no directory, so it refuses every
   declared record with "this peer is on no network yet" until plan 2.1 gives it one.
7. **The device chain** is checked when pairing comes, in plan 2.1. Until then a record's key is its
   author's key in the directory, and H6 stays on the not-yet list.
8. **Vote blocks.** A block is written by its first voter, in sorted order, as the pooling step
   writes it; another voter of the pool cannot write it again.

## Amendment, 2026-12-17: the signature check runs on Node's OpenSSL

*Context.* A door's cost per record is almost all one Ed25519 verification, and `@cosys/crypto`'s
noble check takes about 990 µs on the laptop. Batch verification would roughly halve that. Node's
own `crypto.verify` over OpenSSL takes 89 µs for the same check (113 µs including a first key
import), so vt verifies through it (`src/ed25519.ts`): the door, TSA stamps, re-association
bindings, founding bundles and compaction manifests all call `verifyEd25519`, and signing stays in
`@cosys/crypto`.

*Why it is no weaker.* OpenSSL checks RFC 8032 strictly: S below the group order, the cofactorless
equation. noble checks ZIP 215: the cofactored equation, which every cofactorless solution also
solves. So every signature OpenSSL accepts, noble accepts; the reverse fails only for crafted ones.
`test/laws/verify.test.ts` checks both directions on honest and tampered signatures (a flipped bit
in signature, message or key, another key, another message, S raised by the group order, a
small-order key). Peers that all run vt agree with one another; a peer on noble could accept a
crafted record a vt peer refuses, and that record is then quarantined here, never let in.

*Scope.* vt is a Node command line and runs nowhere else. The health apps' rule that crypto stays
in pure JavaScript behind `@cosys/crypto` exists for Hermes, and still binds them.

*Rejected.* Batch verification on noble: no batch API, and at best about twice as fast. A native
addon: a build step for what Node already ships. Verifying with both and requiring agreement: it
keeps noble's cost.


## Amendment, 2026-12-17 (later): opening a vote uses OpenSSL's ECDH

*Context.* Counting opens every vote with the released election secret: a secp256k1 ECDH, HKDF and
XChaCha20-Poly1305 (`@cosys/crypto`'s `sealTo` box). On noble the ECDH took about 1.85 ms a vote,
nearly all of a count. Node's `crypto.diffieHellman` over OpenSSL takes 313 µs for the same shared
point from the compressed ephemeral key.

*Decision.* `@cosys/crypto`'s `openWith` takes an optional `sharedX` step, another
implementation of the same ECDH, and `src/ecies.ts` passes OpenSSL's; HKDF and XChaCha20-Poly1305
stay in `@cosys/crypto`, which remains the one module that imports noble (ADR-03 rule 1 in the
monorepo). ECDH is deterministic, so where OpenSSL computes the point it is the point noble
computes; where OpenSSL refuses a key or a point the step answers `null` and `openWith` does it on
noble, so what opens is noble's answer in every case. A first cut imported noble's HKDF and cipher
into vt directly; the monorepo's lint refuses that, rightly, and the seam is the smaller change. `test/laws/count-once.test.ts` compares
both on honest boxes and on a flipped bit in each part, another secret, another domain tag, a point
off the curve, a short key and hex that is not hex. Sealing stays in `@cosys/crypto`; the scope is
the earlier amendment's.

## Amendment, 2026-12-28: what arrives first waits

*Decision.* Three checks no longer depend on which record came first. A vote record signed by a device
is admitted if the device was ever the voter's, and waits if no association is held yet (ADR-0005,
same date). A TSA's stamp on a block waits for the block; before, it was refused for good. An officer
or voter owed a block's stamps receives them even when a stamp was indexed before its block.
