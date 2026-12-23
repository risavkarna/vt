/-
  Time-based MACER for the vote (ADR-0005): the model and its laws.
  Written in the style of cosys-work/tda spec/Macer (Box.lean, AsOf.lean). `npm run vt:lean` compiles
  it with the toolchain `spec/lean/lean-toolchain` pins, warnings as errors, so a `sorry` fails it (plan P.1).
  These are laws of the model, each under the assumption its statement names: `live_perm` (T4)
  for a log whose version ids are distinct, as content ids make them, and the T5 theorems for an
  extension outside the cut. A proof here does not move the ratchet (`spec/laws.md`): T4 is kept
  there by the election core's seeded test, and T5 is not yet kept by a test of vt's code.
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

/-- Two versions of a log whose ids are distinct are equal when their ids are. -/
theorem eq_of_id_eq {l : List Version} (hid : (l.map Version.id).Nodup) {x y : Version}
    (hx : x ∈ l) (hy : y ∈ l) (h : x.id = y.id) : x = y := by
  induction l with
  | nil => cases hx
  | cons a t ih =>
    simp only [List.map_cons, List.nodup_cons, List.mem_map] at hid
    obtain ⟨ha, ht⟩ := hid
    cases List.mem_cons.mp hx with
    | inl hxa =>
      cases List.mem_cons.mp hy with
      | inl hya => rw [hxa, hya]
      | inr hyt => exact absurd ⟨y, hyt, by rw [← h, hxa]⟩ ha
    | inr hxt =>
      cases List.mem_cons.mp hy with
      | inl hya => exact absurd ⟨x, hxt, by rw [h, hya]⟩ ha
      | inr hyt => exact ih ht hxt hyt

theorem counted_sublist (l : List Version) : ∀ c, (counted l c).Sublist l
  | none => List.Sublist.refl l
  | some _ => List.filter_sublist

theorem standing_sublist (vs : List Version) : (standing vs).Sublist vs := List.filter_sublist

theorem counted_perm {l l' : List Version} (h : l.Perm l') : ∀ c, (counted l c).Perm (counted l' c)
  | none => h
  | some _ => h.filter _

theorem standing_perm {vs vs' : List Version} (h : vs.Perm vs') :
    (standing vs).Perm (standing vs') := by
  unfold standing
  have : (fun v : Version => vs.all (fun w => w.strikes ≠ some v.id)) =
      (fun v => vs'.all (fun w => w.strikes ≠ some v.id)) := by
    funext v; exact h.all_eq
  rw [this]
  exact h.filter _

/-- The step `live` folds with: keep the later of the two by (stamp, id). -/
def step : Option Version → Version → Option Version :=
  fun acc v => match acc with
    | none => some v
    | some a => if a.stamp < v.stamp || (a.stamp == v.stamp && a.id < v.id) then some v else some a

theorem live_eq_foldl (l : List Version) (c : Option Close) :
    live l c = (standing (counted l c)).foldl step none := rfl

/-- Two steps over versions with distinct ids commute: the later one wins either way. -/
theorem step_comm (x y : Version) (hne : x.id ≠ y.id) :
    ∀ z, step (step z x) y = step (step z y) x := by
  intro z
  cases z with
  | none =>
    simp only [step]
    split <;> split <;> simp_all <;> omega
  | some a =>
    simp only [step]
    by_cases h1 : (decide (a.stamp < x.stamp) || a.stamp == x.stamp && decide (a.id < x.id)) = true <;>
    by_cases h2 : (decide (a.stamp < y.stamp) || a.stamp == y.stamp && decide (a.id < y.id)) = true <;>
    simp only [h1, h2, ↓reduceIte] <;>
    split <;> split <;> simp_all <;> omega

/-- T4: the live version does not depend on arrival order. -/
theorem live_perm (l l' : List Version) (c : Option Close)
    (h : l.Perm l') (hid : (l.map Version.id).Nodup) :
    live l c = live l' c := by
  rw [live_eq_foldl, live_eq_foldl]
  have hp := standing_perm (counted_perm h c)
  have hsub := (standing_sublist (counted l c)).trans (counted_sublist l c)
  have hnd : ((standing (counted l c)).map Version.id).Nodup := (hsub.map _).nodup hid
  apply hp.foldl_eq'
  intro x hx y hy z
  by_cases hxy : x = y
  · subst hxy; rfl
  exact step_comm x y (fun e => hxy (eq_of_id_eq hnd hx hy e)) z

/-- T5: once sealed, no later version outside the cut changes the live version. -/
theorem live_stable_after_seal (l more : List Version) (c : Close)
    (h : ∀ v ∈ more, v.id ∉ c.cut) :
    live (l ++ more) (some c) = live l (some c) := by
  have hnil : more.filter (fun v => v.id ∈ c.cut) = [] := by
    rw [List.filter_eq_nil_iff]
    intro v hv hin
    exact h v hv (by simpa using hin)
  simp only [live, counted, List.filter_append, hnil, List.append_nil]

/-- T5 for every extension: when ids are distinct and the cut names only versions the log held at
the seal, no later version is in the cut, so none changes the live version. -/
theorem live_stable_of_distinct_ids (l more : List Version) (c : Close)
    (hid : ((l ++ more).map Version.id).Nodup) (hcut : ∀ i ∈ c.cut, ∃ w ∈ l, w.id = i) :
    live (l ++ more) (some c) = live l (some c) := by
  apply live_stable_after_seal
  intro v hv hin
  obtain ⟨w, hw, hwv⟩ := hcut v.id hin
  rw [List.map_append, List.nodup_append] at hid
  exact hid.2.2 w.id (List.mem_map_of_mem hw) v.id (List.mem_map_of_mem hv) hwv

/-- T8, on the model: the final vote is the live version at the close, and there is at most one. -/
theorem one_final (l : List Version) (c : Close) :
    ∀ a b, live l (some c) = some a → live l (some c) = some b → a = b := by
  intro a b ha hb
  rw [ha] at hb
  exact Option.some.inj hb

end VoteTime

