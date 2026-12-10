/-
  Time-based MACER for the vote (ADR-0005), statements to prove.
  Written in the style of cosys-work/tda spec/Macer (Box.lean, AsOf.lean). Not yet compiled:
  the session that wrote it could not reach the Lean toolchain host. Each `sorry` is a task in docs/plan.md, and the plan is not done while one remains.
-/

namespace VoteTime

/-- A version of one voter's vote on one ballot. -/
structure Version where
  id     : Nat
  stamp  : Nat
  strikes : Option Nat   -- the id of the version it strikes, if any
  deriving DecidableEq, Repr

/-- A window close: the ids the seal saw, and its witnessed time. -/
structure Close where
  cut : List Nat
  time : Nat

/-- Versions that count: every one before a close, only the cut after it. -/
def counted (log : List Version) : Option Close → List Version
  | none   => log
  | some c => log.filter (fun v => v.id ∈ c.cut)

/-- Versions not struck by a counted version. -/
def standing (vs : List Version) : List Version :=
  vs.filter (fun v => vs.all (fun w => w.strikes ≠ some v.id))

/-- The live version: the latest standing one by (stamp, id). -/
def live (log : List Version) (c : Option Close) : Option Version :=
  (standing (counted log c)).foldl
    (fun acc v => match acc with
      | none => some v
      | some a => if a.stamp < v.stamp || (a.stamp == v.stamp && a.id < v.id) then some v else some a)
    none

/-- T4: the live version does not depend on arrival order. -/
theorem live_perm (l l' : List Version) (c : Option Close)
    (h : l.Perm l') (hid : (l.map Version.id).Nodup) :
    live l c = live l' c := by
  sorry

/-- T5: once sealed, no later version changes the live version. -/
theorem live_stable_after_seal (l more : List Version) (c : Close) :
    live (l ++ more) (some c) = live l (some c) ∨ (∃ v ∈ more, v.id ∈ c.cut) := by
  sorry

/-- T8, on the model: the final vote is the live version at the close, and there is at most one. -/
theorem one_final (l : List Version) (c : Close) :
    ∀ a b, live l (some c) = some a → live l (some c) = some b → a = b := by
  intro a b ha hb
  rw [ha] at hb
  exact Option.some.inj hb

end VoteTime
