/-
  Secrecy and the private draft (laws F2 and T9): the model and its laws.
  `npm run vt:lean` compiles every model in this directory with warnings as errors, so a `sorry`
  fails it. These are laws of the model, not of the code: F2 and T9 are kept in `docs/spec/laws.md`
  by the seeded tests in `test/laws/secrecy.test.ts`.
-/

namespace Secrecy

/-- One pool entry before the block is written: a voter and the sealed vote it cast. -/
structure Entry where
  voter : Nat
  vote  : Nat
  deriving DecidableEq, Repr

/-- What a block publishes: the votes and the voters, each as its own list. -/
structure Body where
  votes  : List Nat
  voters : List Nat
  deriving DecidableEq, Repr

/-- The body a block publishes from its entries: the pairing is dropped. -/
def body (entries : List Entry) : Body :=
  { votes := entries.map Entry.vote, voters := entries.map Entry.voter }

/-- F2: two assignments with the same entries, in any order, publish the same multisets of votes
    and voters. No position, and so no pairing, survives into the body. -/
theorem body_perm {es es' : List Entry} (h : es.Perm es') :
    (body es).votes.Perm (body es').votes ∧
      (body es).voters.Perm (body es').voters := by
  constructor
  · exact h.map Entry.vote
  · exact h.map Entry.voter

/-- A vote version on a voter's device: its value, and whether it is the final version. -/
structure Version where
  value : Nat
  final : Bool
  deriving DecidableEq, Repr

/-- What leaves the device: the value of a final version, and nothing for a draft. -/
def leaves (v : Version) : Option Nat :=
  if v.final then some v.value else none

/-- T9: a draft never leaves the voter's device. -/
theorem draft_never_leaves (v : Version) (h : v.final = false) : leaves v = none := by
  simp [leaves, h]

/-- T9: a version that leaves is the final one. -/
theorem leaves_is_final (v : Version) (x : Nat) (h : leaves v = some x) : v.final = true := by
  unfold leaves at h
  split at h
  · assumption
  · contradiction

end Secrecy
