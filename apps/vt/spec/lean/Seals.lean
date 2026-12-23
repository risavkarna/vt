/-
  The four seals of an election (plan P.2): the model and their laws.
  `npm run vt:lean` compiles it with the toolchain `spec/lean/lean-toolchain` pins, warnings as errors, so a
  `sorry` fails it.

  A seal in vt's code is a fold: records arrive, and the seal is the first value a rule counts as
  sealed (`finalRoll` and `result` through `sealCounts`' quorum rule in `src/election/`, deadlines
  through its witness rule). These models state the stability each seal's fold relies on. They are
  laws of the models, not of the code tests: H5 is kept by `test/election/seals.test.ts`, E2 by
  `test/election/election.test.ts`, E3 by `test/laws/counted-votes.test.ts`, and the result seal by
  the same election tests; this file is the shape those tests hold the code to.

  The roll seal and the result seal are one machine with two payloads (the voters of the roll, the
  root of the tally): the first officer signature fixes the candidate, later signatures for that
  candidate accumulate, and a signature for another candidate is a step on another machine. What
  makes one candidate final over another is `finalRoll`'s earliest-quorum rule, a fold over stamps;
  the stability proved here is the part the step function decides: a machine's payload never moves.
-/

namespace SealQuorum

/-- One candidate seal: the payload its first signer named, and who has signed it since. -/
structure Machine where
  payload : Nat
  signers : List Nat
  deriving Repr, DecidableEq

/-- Sign `p` as `officer`. The first signature fixes the candidate; signing another payload is no
    step on this machine, signing this one adds the signer. -/
def step (m : Machine) (p officer : Nat) : Machine :=
  if m.signers = [] then ⟨p, [officer]⟩
  else if p = m.payload then ⟨m.payload, officer :: m.signers⟩ else m

/-- A candidate is sealed when `need` signers have signed it, as `sealCounts`' quorum rule counts. -/
def sealed (need : Nat) (m : Machine) : Prop :=
  need ≤ m.signers.length

theorem payload_step {m : Machine} (h : m.signers ≠ []) (p officer : Nat) :
    (step m p officer).payload = m.payload := by
  unfold step
  rw [ite_eq_right h]
  split <;> rfl

theorem signers_step_ne {m : Machine} (h : m.signers ≠ []) (p officer : Nat) :
    (step m p officer).signers ≠ [] := by
  unfold step
  rw [ite_eq_right h]
  split
  · simp
  · exact h

/-- The payload a machine started by a first signature carries: steps never move it. -/
theorem payload_stable (steps : List (Nat × Nat)) (m : Machine) (h : m.signers ≠ []) :
    (steps.foldl (fun acc s => step acc s.1 s.2) m).payload = m.payload := by
  induction steps generalizing m with
  | nil => rfl
  | cons s ss ih =>
    calc ((s :: ss).foldl (fun acc s => step acc s.1 s.2) m).payload
        = (ss.foldl (fun acc s => step acc s.1 s.2) (step m s.1 s.2)).payload := rfl
      _ = (step m s.1 s.2).payload := ih _ (signers_step_ne h _ _)
      _ = m.payload := payload_step h _ _

/-- Signing the candidate never unseals it: the signer list only grows. -/
theorem sealed_mono_step (need : Nat) (m : Machine) (p officer : Nat) (hp : p = m.payload) :
    sealed need m → sealed need (step m p officer) := by
  intro h
  unfold sealed at h ⊢
  unfold step
  by_cases hempty : m.signers = []
  · rw [ite_eq_left hempty]
    rw [hempty] at h
    simp at h ⊢
    omega
  · rw [ite_eq_right hempty, ite_eq_left hp]
    simp
    omega

end SealQuorum

namespace BallotSeal

/-- The ballot seal: the ballots an election was founded with, and the ballots cast against them. -/
structure Machine where
  ballots : List Nat
  votes : List Nat
  deriving Repr, DecidableEq

/-- Cast one vote for ballot `b`: counted only when `b` is one of the sealed ballots. -/
def cast (m : Machine) (b : Nat) : Machine :=
  if b ∈ m.ballots then ⟨m.ballots, b :: m.votes⟩ else m

theorem ballots_cast (m : Machine) (b : Nat) : (cast m b).ballots = m.ballots := by
  unfold cast
  split <;> rfl

/-- Casting never widens the ballot set: it is the founding election record's, fixed. -/
theorem ballots_stable (casts : List Nat) (m : Machine) :
    (casts.foldl cast m).ballots = m.ballots := by
  induction casts generalizing m with
  | nil => rfl
  | cons b bs ih =>
    calc ((b :: bs).foldl cast m).ballots = (bs.foldl cast (cast m b)).ballots := rfl
      _ = (cast m b).ballots := ih (cast m b)
      _ = m.ballots := ballots_cast m b

/-- Every cast vote names a sealed ballot, provided the machine started that way. -/
theorem votes_subset (casts : List Nat) (m : Machine) (h : ∀ v ∈ m.votes, v ∈ m.ballots) :
    ∀ v ∈ (casts.foldl cast m).votes, v ∈ (casts.foldl cast m).ballots := by
  induction casts generalizing m with
  | nil => exact h
  | cons b bs ih =>
    have hcast : ∀ x ∈ (cast m b).votes, x ∈ (cast m b).ballots := by
      intro x hx
      unfold cast at hx ⊢
      by_cases hb : b ∈ m.ballots
      · rw [ite_eq_left hb] at hx ⊢
        simp at hx
        rcases hx with rfl | hx
        · exact hb
        · exact h x hx
      · rw [ite_eq_right hb] at hx ⊢
        exact h x hx
    exact ih (cast m b) hcast

end BallotSeal

namespace RollSeal

/-- The roll seal (payload = a code for the roll's voter list): a started machine's roll never
    moves, and signing it never unseals it. `finalRoll` adds the earliest-quorum choice over
    stamps, which this machine does not model. -/
theorem roll_stable (steps : List (Nat × Nat)) (m : SealQuorum.Machine) (h : m.signers ≠ []) :
    (steps.foldl (fun acc s => SealQuorum.step acc s.1 s.2) m).payload = m.payload :=
  SealQuorum.payload_stable steps m h

theorem roll_sealed_mono (need : Nat) (m : SealQuorum.Machine) (p officer : Nat) (hp : p = m.payload) :
    SealQuorum.sealed need m → SealQuorum.sealed need (SealQuorum.step m p officer) :=
  SealQuorum.sealed_mono_step need m p officer hp

end RollSeal

namespace ResultSeal

/-- The result seal (payload = the tally root's code): as the roll seal, over the root. -/
theorem root_stable (steps : List (Nat × Nat)) (m : SealQuorum.Machine) (h : m.signers ≠ []) :
    (steps.foldl (fun acc s => SealQuorum.step acc s.1 s.2) m).payload = m.payload :=
  SealQuorum.payload_stable steps m h

theorem result_sealed_mono (need : Nat) (m : SealQuorum.Machine) (p officer : Nat) (hp : p = m.payload) :
    SealQuorum.sealed need m → SealQuorum.sealed need (SealQuorum.step m p officer) :=
  SealQuorum.sealed_mono_step need m p officer hp

end ResultSeal

namespace PollsClosedSeal

/-- How many declared witnesses have stamped at or before `t`, each counted once: the count
    `sealCounts`' witness rule takes its need-th earliest from, stated as a threshold count. -/
def atMost (declared : List Nat) (stamps : List (Nat × Nat)) (t : Nat) : Nat :=
  (declared.filter (fun x => stamps.any (fun s => decide (s.1 = x ∧ s.2 ≤ t)))).length

/-- `t` is the witnessed time when `need` declared witnesses stamped by `t` and no earlier time
    already had `need` of them: the need-th earliest stamp, characterised. -/
def Witnessed (declared : List Nat) (need : Nat) (stamps : List (Nat × Nat)) (t : Nat) : Prop :=
  need ≤ atMost declared stamps t ∧ ∀ t' < t, atMost declared stamps t' < need

theorem any_false_of_undeclared {declared : List Nat} {stamps : List (Nat × Nat)} {x : Nat} {t : Nat}
    (h : ∀ s ∈ stamps, s.1 ∉ declared) (hx : x ∈ declared) :
    stamps.any (fun s => decide (s.1 = x ∧ s.2 ≤ t)) = false := by
  induction stamps with
  | nil => rfl
  | cons s ss ih =>
    have hs : decide (s.1 = x ∧ s.2 ≤ t) = false := by
      apply decide_eq_false
      intro hc
      exact h s (by simp) (hc.1 ▸ hx)
    have hss : ss.any (fun s => decide (s.1 = x ∧ s.2 ≤ t)) = false :=
      ih (fun s hs => h s (by simp [hs]))
    rw [List.any_cons, hs, hss]
    rfl

theorem atMost_eq_zero_of_undeclared (declared : List Nat) (stamps : List (Nat × Nat))
    (h : ∀ s ∈ stamps, s.1 ∉ declared) (t : Nat) :
    atMost declared stamps t = 0 := by
  unfold atMost
  have hfilter :
      declared.filter (fun x => stamps.any (fun s => decide (s.1 = x ∧ s.2 ≤ t))) = [] := by
    rw [List.filter_eq_nil_iff]
    intro x hx hxTrue
    rw [any_false_of_undeclared h hx] at hxTrue
    exact Bool.false_ne_true hxTrue
  rw [hfilter]
  simp

/-- H5 for this seal: stamps by undeclared authors alone — the writer's clock among them — witness
    no time, however early they claim to be. -/
theorem writer_alone {declared : List Nat} {need : Nat} (hneed : 0 < need)
    {stamps : List (Nat × Nat)} (h : ∀ s ∈ stamps, s.1 ∉ declared) (t : Nat) :
    ¬ Witnessed declared need stamps t := by
  intro hw
  have hz := atMost_eq_zero_of_undeclared declared stamps h t
  have hle := hw.1
  omega

/-- Stamps by undeclared authors change no count: appending them leaves every witnessed time. -/
theorem atMost_append_undeclared {declared : List Nat} {stamps extra : List (Nat × Nat)}
    (h : ∀ s ∈ extra, s.1 ∉ declared) (t : Nat) :
    atMost declared (stamps ++ extra) t = atMost declared stamps t := by
  unfold atMost
  congr 1
  apply List.filter_congr
  intro x hx
  rw [List.any_append, any_false_of_undeclared h hx]
  simp

/-- A witnessed time is unique when it exists: the need-th earliest stamp is one time. -/
theorem witnessed_unique {declared : List Nat} {need : Nat} {stamps : List (Nat × Nat)}
    {t₁ t₂ : Nat} (h₁ : Witnessed declared need stamps t₁) (h₂ : Witnessed declared need stamps t₂) :
    t₁ = t₂ := by
  by_cases heq : t₁ = t₂
  · exact heq
  · exfalso
    by_cases hlt : t₁ < t₂
    · have h2lt := h₂.2 t₁ hlt
      have h1le := h₁.1
      omega
    · by_cases hgt : t₂ < t₁
      · have h1lt := h₁.2 t₂ hgt
        have h2le := h₂.1
        omega
      · apply heq
        omega

end PollsClosedSeal
