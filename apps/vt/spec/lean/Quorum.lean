/-
  The officer quorum of an administration change (plan 2.1, law E6): the model and its law.
  `npm run vt:lean` compiles it with the toolchain `spec/lean/lean-toolchain` pins, warnings as errors, so a
  `sorry` fails it. The code's quorum (`quorumOf` in `src/governance/admin.ts`) counts the same thing:
  the distinct holders of a scope, in the administration current when the change was signed, among
  the users who signed it. E6 is kept in `spec/laws.md` by the seeded test of that code; this is
  the law of the model.
-/

namespace Quorum

/-- How many of `holders` are among `signers`. A holder listed twice counts twice, as in the code a
    holder is listed once. -/
def count (holders signers : List Nat) : Nat :=
  (holders.filter (fun h => decide (h ∈ signers))).length

/-- A change is sealed when enough holders signed it. -/
def sealed (holders : List Nat) (need : Nat) (signers : List Nat) : Prop :=
  need ≤ count holders signers

/-- A filter by a weaker test keeps at least as many. -/
theorem filter_length_mono {p q : Nat → Bool} (h : ∀ x, p x = true → q x = true) :
    ∀ l : List Nat, (l.filter p).length ≤ (l.filter q).length
  | [] => by simp
  | x :: xs => by
    have ih := filter_length_mono h xs
    cases hp : p x
    · cases hq : q x <;> simp [List.filter, hp, hq] <;> omega
    · have hq : q x = true := h x hp
      simp [List.filter, hp, hq]
      omega

/-- More signers never count fewer holders. -/
theorem count_mono (holders : List Nat) {s t : List Nat} (sub : ∀ x, x ∈ s → x ∈ t) :
    count holders s ≤ count holders t :=
  filter_length_mono (fun x hx => by simp at hx ⊢; exact sub x hx) holders

/-- E6: adding signatures never unseals. -/
theorem quorum_monotone (holders : List Nat) (need : Nat) {s t : List Nat}
    (sub : ∀ x, x ∈ s → x ∈ t) : sealed holders need s → sealed holders need t :=
  fun h => Nat.le_trans h (count_mono holders sub)

/-- Signatures added in any order, or twice, seal the same: only the set of signers counts. -/
theorem sealed_of_same_signers (holders : List Nat) (need : Nat) {s t : List Nat}
    (same : ∀ x, x ∈ s ↔ x ∈ t) : sealed holders need s ↔ sealed holders need t :=
  ⟨quorum_monotone holders need (fun x hx => (same x).1 hx),
   quorum_monotone holders need (fun x hx => (same x).2 hx)⟩

end Quorum
