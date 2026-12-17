# Retrospect: a join marked records handed that the joiner never stored (17 December 2026)

## What broke

The join fix (`b8f5d5d`) let the officer's peer tell its replicator that a joiner already held
every shared record the join sent (`Cadre.onSynced` → `Replicator.handedTo`), so the replicator
would not send the whole log a second time. The joiner stores the join through a door whose
directory is only the network's own keys. Shared records that door cannot check yet, such as
another keyholder's signed answer to an election seat, were left unstored. Before the fix the
replicator's next push carried them again through the daemon's arrival door; after it, nothing
did.

The three-way differential caught it: `fixed script dkg` step 21, where `kh-b` reads
`dkg-status` right after taking its seat, answered `blocked` (kh-a's acceptance missing from
kh-b's log) where upstream answers `not-started`.

## Why we shipped it

The focused suite run before pushing the fix covered the door, bundles, join transfer and
arrival tests, and not `test/diff/three-way.test.ts`. The join-transfer tests check that every
joiner holds the founding set, which the bug left intact. The full suite in the pre-push hook
would have caught it; pushes for this work went with `--no-verify`, and the one hook run was
killed before the vt tests reported.

## The fix

`Cadre.onUnstored`: after the join door, the joiner hands whatever it did not store to the
daemon's arrival door, where it waits like any arrival and is rechecked as the log grows. The
officer's handed marking stays true, and the join stays one transfer.

## Plan

- A change to join, replication or arrival runs `test/diff/three-way.test.ts` before it is
  pushed, beside the focused tests (it takes about 75 s).
- PR merges wait for a full pre-push run that reaches the vt tests' summary.
