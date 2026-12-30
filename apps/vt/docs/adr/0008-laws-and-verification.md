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
4. **The ratchet.** `spec/laws.md` lists what does not hold yet. A task closes when its laws pass, and
   the list only shrinks. A test is never skipped or weakened to make a law pass.

## Amendment, 2026-12-30: behaviour models in Spock

*Context.* The Lean models prove laws of folds. How records travel, in which order, and what fair
delivery adds were tested and not modelled.

*Decision.* `spec/spock/` holds small models of behaviours, checked over every state by Spock.
`npm run vt:spock` runs them, with models meant to fail among them, and replays recorded runs of the
code. Spock is a tool on the machine, as Lean is, pinned by `spec/spock/spock-version`; vt does not
depend on it.

*Alternatives.* TLA+ with TLC gave the same answers on the models compared on this date, and has no
static types; replaying a recorded run there takes a trace specification of its own. Spock 0.21.0's
export to TLA+ drops the next-state side of a step property that reads the state through a function
([leostera/spock#112](https://github.com/leostera/spock/issues/112)), so an exported file is no
evidence until those lines are read and corrected by hand.

*Where it stands.* `spec/verification.md` lists the theorems and models with what each assumes.
Decision 1 is met in part: the Lean models cover the vote's versions, the quorum, the seals, the count,
the tally and private drafts, and the other state machines have none yet (plan P.2). The catalogue
called some laws proved whose proof is in the papers or still to be written; its *Kept by* column now
says which.

## Laws

All of them; this ADR is how each is kept.
