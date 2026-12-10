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
