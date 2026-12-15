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
