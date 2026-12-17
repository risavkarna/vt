# Comparing an implementation with VoteTorrent: verbs, laws and the read path

A note to n8allan, from the team behind CoSys TApp's VoteTorrent-compatible app, `vt`.

`vt` implements the VoteTorrent read surface on a different stack: SQLite or Quereus for storage, an
in-process hub or libp2p for transport. We set out to answer one question. Does `vt` behave the same
as upstream VoteTorrent?

We answered it three ways: a differential runner that replays scripts and compares answers, a law
ratchet that holds the code to the specification, and five small Lean models. Each found something.
The verb comparison says yes almost everywhere. The laws say the comparison cannot see the parts
that matter most. The numbers say the read path, not the store, is where the time goes.

## The verb surface

`vt` serves 132 upstream verbs. Our table marks 130 as bisimilar and leaves two as todo,
`replace-signing-key` and `remove-owner`.

The runner replays seeded scripts and written-out scripts through both systems and compares
normalised answers. Of the 24 read-verb scripts, 23 compare and agree. The 24th does not reach the
comparison: the recorded script has 95 steps and the current script has 99. The extra four are a
certification flow added after the recording was taken. The runner stops at the mismatch, which is
the right behaviour, and the recording needs to be taken again against the pinned upstream commit.

The differential runner found real divergence while it was being built: a generation collision in
the administration tour, and the revoked-key and recovery-key cases. That is the strongest argument
for it. It is cheap to run, and it catches defects that prose review did not.

Two caveats matter. The word bisimilar in our table is hand-written. The ratchet checks that a marked
verb has one successful recorded answer and was marked on the base commit; it does not check refusal
paths or state effects. And the comparison is only as good as the normaliser. Every key turned into
`<time>`, `<measure>`, `<instant>` or `<slot>` is a policy choice. Names such as `expiresAt`,
`votingStartsAt`, `closedAt` and `date` deserve a written justification against the rule that chosen
times compare exactly. We have started that audit.

## What the verb comparison cannot see

At the start of this work, 37 of the specification's laws had no seeded test holding `vt` to them.
Verb equality does not imply any of them. A CLI answer can look identical while the code leaks a
choice, counts a non-registrant, accepts a vote from a device that is not associated with its voter,
counts two votes for one registrant, or closes on the writer's clock.

We took the secrecy and integrity laws first, then the witnessed close, then the tally. Fifteen now
have `keeps` tests that run the code, not just a scan of test source:

- `F2`, `T9`, `H2`: a block keeps votes and voters as separate lists, drafts and strike-outs stay on
  the voter's devices, and the pool's rendezvous is memory only. Only a block and its consents become
  records.
- `E3`, `H6`, `F1`: at most one counted vote per registrant and ballot, a consent only from the voter
  or a device the log associates with them, and every member of a counted block active on the sealed
  roll.
- `F5`, `F9`: the tally is the sum of the opened votes whatever order the blocks arrive in, and each
  voter's own sealed entry appears exactly once and opens to the choice it carried.
- `T3`, `T5`, `T6`, `T8`, `E4`: a strike-out after the witnessed close is refused, a later draft from
  a second device changes nothing, a window closes at the need-th earliest witness, a registrant has
  one final vote, and a block stamped after the witnessed close is not counted.
- `K1`, `K2`: the SQLite and Quereus storage boxes return the same log, view and every as-of cut over
  seeded records, and the same send scripts end with the same holdings over the hub and the libp2p
  courier.

Twenty-two laws remain. The large groups are the algebraic laws, the translation laws, and `H5`,
which asks that no seal rest on the writer's clock alone. The translation laws move only as far as a
translation exists, and the current slice covers the network and admin tables. `H5` is the one I
would take next: it is the premise under `T5` and under the close.

One limit on the ratchet is worth saying plainly. It scans test source for `keeps('ID'`. A skipped
or empty test still satisfies it. The next hardening step is a vacuity check, and until that lands
the ratchet is a floor rather than a ceiling.

## Formal proofs

We added five small Lean models. They compile with warnings treated as errors, and the check rejects
`sorry`, declared axioms, `native_decide` and any declaration that uses `implemented_by` or `extern`.
Every declaration rests only on `propext`, `Classical.choice` and `Quot.sound`.

`VoteTime.lean` proves `live_perm` (the live version does not depend on arrival order),
`live_stable_after_seal` and `live_stable_of_distinct_ids` for `T5`, and `one_final` for `T8`.
`Quorum.lean` proves `quorum_monotone` and `sealed_of_same_signers`. `Secrecy.lean` proves that a
block's body is a pair of multisets, one of votes and one of voters, so no pairing survives into it,
and that a draft never leaves the device. `Once.lean` proves a counted list stays free of duplicates
as blocks are added. `Tally.lean` proves an entry occurs exactly once in a duplicate-free list that
holds it.

The model earned its keep with a negative result. `T5` is false when ids are not distinct: two
different versions with one id and one stamp tie, and the fold keeps whichever arrived first. Without
distinct ids, a later copy of a version inside the cut can change the live version. Content ids
therefore carry part of the law, and the paper statement did not say so. `live_perm_needs_ids_name`
records the counterexample.

A proof on the model does not move the ratchet. `T4` and `E6` left the list earlier because a code
test holds them. `T5` and `T8` were proved on the model before this work and stayed on the list until
the seeded tests above. The separation is deliberate: one is a law of the model, the other is a
statement about the code.

## Where the time goes

We ran the real `StorageBox` and `CourierBox` interfaces, in one process on a development laptop,
Node 24. These are first numbers, not a deployment benchmark.

Storage, 200-byte records:

| Operation | SQLite | Quereus bridge box | Ratio |
| --- | --- | --- | --- |
| append, median per record at 8k | 0.0046 ms | 0.43 ms | about 90x |
| `log()` over 8k | 1,948 ms | 1,991 ms | about equal |
| `view()` over 8k | 1,924 ms | 1,986 ms | about equal |

Courier, 200 sequential sends of a 1 KB body:

| Operation | In-process hub | libp2p bridge |
| --- | --- | --- |
| send | 0.0056 ms | 0.74 ms |
| join two peers | not measured | 38.7 ms total |

The read numbers are the useful finding, and they are not about Quereus. Both boxes rebuild a
`PenLog` on every `log()` and `view()` call, and `PenLog.of` copies the whole map on every append, so
building a log of n records is O(n²). Directly, `PenLog.of` on 8,000 records takes 2.27 s and `asOf`
takes 0.47 s. That cost dominates both stores and swamps the append difference in any read path. The
fix is a single-pass builder in the metadata package, then a remeasure.

The libp2p number is a stream per send on loopback TCP, about 130 times the hub's cost. In absolute
terms 0.74 ms per record is small beside signing, so this is not the place to optimise first.

CLI start through `tsx` is 0.52 to 0.68 s end to end. Most of that is Node plus TypeScript
transpilation, and it is the same whichever stack sits underneath. A daemon stays up and avoids it.

What these numbers do not cover: the bridge slice runs Quereus in its memory module, with no
Optimystic persistence, no Sereus strand, no block replication and no FRET routing. The stores run in
memory, there is no disk I/O and no concurrency, and the bridge boxes are not selectable from the
daemon or the CLI, so an end-to-end comparison of the stacks has not run. A full election rehearsal
is dominated by protocol waits (about 24 minutes on the default timings), so timing it would not
separate the stacks either.

## Two defects the law tests found

The law work paid for itself twice in our own code.

`formBlocks` kept the last of two different final votes for one registrant on one ballot. A voter
with two devices that both finalised, with different choices, was counted once with whichever
arrived last. It now refuses both, and the tally records the voter as disputed rather than choosing
for them.

`tally` excluded blocks by the election's own `castingCloses` deadline and did not look at the
witnessed close. A block stamped between the witness and the deadline counted. `tally` now takes the
earlier of the two, and it also refuses a block that names one voter twice. The first is the code
side of `E4`; the second closes a double-count path that the validation door already refused but the
count path did not.

## One finding for Quereus

Under the bridge storage box, Quereus 6.1.1 refuses `UPDATE` and `DELETE` through the
`check on update, delete` constraints on both tables, which is what we want for an append-only log.
`INSERT OR REPLACE` replaces a row, so the database alone does not stop that path; our `penGuard`
rejects the statement before Quereus sees it.

The test that records this is written so it notices when a Quereus release closes the gap, and the
comment in the box can then say when the guard stops carrying that case alone. If blocking
`INSERT OR REPLACE` through a constraint is intended, a `check` that the primary key is not already
present, or a `before insert` trigger, would close it. If it is not intended, we would rather know
than keep a guard that looks redundant.

## What I would fix next

Upstream-facing:

1. Give the transcript a commit hash, a normaliser version and a hash of each script, and verify all
   three on replay. Refuse to record from a dirty upstream clone.
2. Re-record the `pooled` script against the pinned commit, and add an always-run test that compares
   every script argument list with the recording, so drift costs milliseconds instead of ten
   minutes.
3. Decide what `remove-owner` is. Upstream's own removal does not complete, so the verb is marked
   todo for a reason that is not a missing capability. A registered deviation with a refusal test
   would be clearer.
4. Implement `replace-signing-key` or register it as a capability gap. The current todo hides the
   difference between "we have not built this" and "upstream does not finish it".
5. Publish the normaliser's exemptions with a row each, so every placeholder has a reason.

Ours:

6. Replace the O(n²) log construction, then remeasure.
7. Add a stack selector to the daemon and script runner, then run the three-way differential.
8. Add a vacuity check so a `keeps` call cannot be an empty assertion.
9. Take `H5` and the four seal models, then `F4` and the translation laws.

## Reproducing

The ratchet and added-verbs checks run in seconds. The recorded differential run takes about ten
minutes. The Lean check is `npm run vt:lean` from the repository root. The box measurements used
`openSqliteStorage(':memory:')`, `openQuereusStorage()`, `MemoryHub` and `joinLibp2p` with a memory
directory, 200-byte record bodies for storage and 1 KB for sends, all sequential.

## Since writing this

I worked through the list above in the vt fork. What changed, in your order:

1 and 2. Done. The recorded transcript now names the full upstream commit
(`a8b383517f05eae0b6556ae531320da9432f8324`), the normaliser version, and a hash of each
script. Replay refuses a transcript that does not match, a live run refuses a clone with
uncommitted changes or one that has moved off the recorded commit, and an always-run test
checks the recording against today's scripts in milliseconds. The `pooled` script is
re-recorded against the pin.
3. Decided by evidence. At the pinned commit a well-formed removal is refused upstream with
`remove-owner-failed`: the cadre removal throws, and `cadre-owners.ts` maps that to `failed`.
vt completes the removal, as upstream does at `1261a4c`. I registered that as a deviation at
the pin, with a daemon test as its coverage, rather than leaving the verb marked todo. Is the
failure at the pin known on your side, and is the fix the one that lands by `1261a4c`?
4. Registered as a gap. vt derives a user id from its signing key, so a replacement key would
be a different user. The verb is refused with a reason that says so, and nothing changes when
it refuses.
5. Done. Every exemption the normaliser sets aside now has its own row with a reason, printed
in ADR-0009 of the fork and checked by a test against the code.
6. Done on our side. Building a log is now a single pass: 8,000 records went from about
2.27 seconds to about a millisecond, and a full `log()` or `view()` over 8,000 records takes
about 10 ms on either storage box.
7. Done, with limits stated. The daemon and the script runner take a stack selector, and the
same scripts now run three ways: vt on the CoSys stack, vt on the bridge stack, and upstream's
recorded answers. Scripts that restart a peer or wait on pauses are excluded by a stated rule,
because a restarted bridge daemon reads an empty store in the current Quereus slice.
8. Done. A law test that asserts nothing and runs no property now fails.
9. Partly done, and I would rather say which part. `H5`, `F4` and `G2` are kept by seeded
tests, and the four seals now have Lean models that compile with no `sorry`. The translation
law `G3` stays open: its network and admin reads commute with the translation in tests, but
the translation does not yet cover every table a read verb shows, so I have not moved it.
`G1` and `G4` rest on model proofs with no code test yet.
