/-
  Correctness of an opened vote (law F9): the model and its law.
  `npm run vt:lean` compiles every model in this directory with warnings as errors, so a `sorry`
  fails it. F9 is kept in `docs/spec/laws.md` by the seeded tests in `test/laws/tally.test.ts`;
  this is the law of the entry count.
-/

namespace Tally

/-- How many times `x` occurs in a list of vote entries. -/
def occurrences (x : Nat) : List Nat → Nat
  | [] => 0
  | y :: ys => (if x = y then 1 else 0) + occurrences x ys

/-- An entry absent from the list occurs no times. -/
theorem occurrences_eq_zero {x : Nat} {l : List Nat} (h : x ∉ l) : occurrences x l = 0 := by
  induction l with
  | nil => rfl
  | cons y ys ih =>
    simp only [occurrences]
    have hxy : x ≠ y := by
      intro e
      exact h (by simp [e])
    have hys : x ∉ ys := by
      intro hm
      exact h (by simp [hm])
    simp [hxy, ih hys]

/-- F9: a voter's entry occurs exactly once in a list that holds it and has no duplicate. -/
theorem occurrences_eq_one {x : Nat} {l : List Nat} (h : l.Nodup) (hm : x ∈ l) :
    occurrences x l = 1 := by
  induction l with
  | nil => cases hm
  | cons y ys ih =>
    simp only [List.nodup_cons] at h
    obtain ⟨hy, hys⟩ := h
    simp only [occurrences]
    by_cases hxy : x = y
    · have hyx : y = x := hxy.symm
      rw [hyx] at hy ⊢
      have hzero : occurrences x ys = 0 := occurrences_eq_zero hy
      simp [hzero]
    · have hmys : x ∈ ys := by
        rcases List.mem_cons.mp hm with hxy' | hmem
        · exact absurd hxy' hxy
        · exact hmem
      simp [hxy, ih hys hmys]

end Tally
