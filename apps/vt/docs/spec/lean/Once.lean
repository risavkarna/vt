/-
  Once per registrant and ballot (law E3): the model and its law.
  `npm run vt:lean` compiles every model in this directory with warnings as errors, so a `sorry`
  fails it. E3 is kept in `docs/spec/laws.md` by the seeded tests in
  `test/laws/counted-votes.test.ts`; this is the law of the counting model.
-/

namespace Once

/-- A block's voters, as the count reads them. -/
structure Block where
  voters : List Nat
  deriving DecidableEq, Repr

/-- Add a voter to the counted list unless it is already there. -/
def add (counted : List Nat) (voter : Nat) : List Nat :=
  if voter ∈ counted then counted else voter :: counted

/-- Adding a voter never makes a counted list hold one twice. -/
theorem add_nodup {counted : List Nat} (h : counted.Nodup) (voter : Nat) :
    (add counted voter).Nodup := by
  unfold add
  split
  · exact h
  · rename_i hnot
    simp [List.nodup_cons, h, hnot]

/-- Add every voter of one block. -/
def addBlock (counted : List Nat) (b : Block) : List Nat :=
  b.voters.foldl add counted

/-- Adding a block's voters keeps the counted list free of duplicates. -/
theorem addBlock_nodup {counted : List Nat} (h : counted.Nodup) (b : Block) :
    (addBlock counted b).Nodup := by
  unfold addBlock
  induction b.voters generalizing counted with
  | nil => simpa using h
  | cons voter voters ih =>
    simp only [List.foldl]
    exact ih (add_nodup h voter)

/-- Count the blocks in order, each voter once. -/
def count (blocks : List Block) (counted : List Nat) : List Nat :=
  blocks.foldl addBlock counted

/-- E3 on the model: no voter is counted twice, whatever the blocks or their order. -/
theorem count_nodup (blocks : List Block) (counted : List Nat) (h : counted.Nodup) :
    (count blocks counted).Nodup := by
  unfold count
  induction blocks generalizing counted with
  | nil => simpa using h
  | cons b blocks ih =>
    simp only [List.foldl]
    exact ih (addBlock counted b) (addBlock_nodup h b)

end Once
