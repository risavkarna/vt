# ADR-0008: Laws, proofs and the ratchet

**Status:** Proposed, 2026-12-10. From Risav's review comment ("we will be formally verifying and
proving each step") and the specs-as-laws method.

## Decision

1. **Every state machine is a Lean model.** Each machine of the MACER reading (election revision,
   signing session, registration, association, registrant, invitation slot, administration change,
   DKG, ballot send, results, and the time-based vote) becomes an inductive type of states and arrows,
   with its invariants proved: allowed arrows only, fold determinism, seal finality, one counted vote
   per ballot.
2. **The code is tested against the model.** Laws are `forAll(gen, law, { seed, runs })` with a
   Mulberry32 generator over small sets (3 voters, 2 ballots, 4 stamps, 2 devices per voter), so
   collisions are common and a failure replays from its seed. CoSys's `@cosys/meta` has a law kit of
   this shape, with no dependencies, and is a dependency of vt or vendored into it.
3. **Never-laws are fenced.** A forbidden path is made impossible to write: an append-only store API,
   a signing API that refuses agent keys for reserved kinds, a seal API that takes witnesses, a closed
   check of admitted concepts at every door.
4. **The ratchet.** `docs/spec/laws.md` lists what does not hold yet. A task closes when its laws pass, and
   the list only shrinks. A test is never skipped or weakened to make a law pass.

## Laws

All of them; this ADR is how each is kept.
