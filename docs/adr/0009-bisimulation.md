# ADR-0009: Bisimulation with upstream vt, and the deviation register

**Status:** Proposed, 2026-12-10.

## The relation

Let U be upstream `vt` and C be CoSys `vt`. A state of each is the set of records its peers hold.
T is the translation from upstream rows to CoSys records (ADR-0007, plan task 1.4), written from
upstream's schema, a copy of which is in tda at `upstream/gotchoices/votetorrent/` (Risav, 2026-12-10).

States u of U and c of C are related, u R c, when:

1. for every read verb v, `answer_U(v, u)` and `answer_C(v, c)` are equal after normalisation;
2. `T(view(u)) = view(c)` for every view the read verbs show.

R is a **weak bisimulation**: for every verb call x with the same arguments, if u R c and U steps from
u to u′ on x, then C steps from c to some c′ on x, possibly with internal steps (sync, pool timers,
retries) before and after, and u′ R c′; and the same with U and C swapped. Internal steps are silent.

**Normalisation** removes what neither side chooses: random ids are compared up to a bijection fixed
by the first time each is shown; bookkeeping times keep only their order; peer ids are compared by
their last 8 characters, as upstream already shows them. Times a person or script chooses (deadlines,
`--at` arguments) match exactly. Exit codes match.

## Deviations

A deviation is a place where C fixes or improves the core specs, so U and C may disagree. Each one is
a row in `docs/spec/deviations.md` with:

- its kind: **fix** (upstream breaks a law or its own spec), **improvement** (a new guarantee), or
  **presentation** (same meaning, different wording or shape);
- the verbs it touches;
- what the checker compares instead (for example "C answers `pending` where U answers `published`,
  until the result seal").

The relation above is stated modulo exactly these rows. A difference the checker finds that is not
in the register is a bug in C, or a new deviation that needs its ADR first. A capability upstream has
and C lacks is never a deviation: it is a bug.

## How it is checked

A differential runner drives the same seeded script of verb calls through U and C, each over its own
loopback setup, and compares normalised answers after every call. Scripts come from the personas and
generators in `docs/spec/laws.md`. A failure prints the seed and the shortest failing prefix of the
script. The runner reads upstream at a pinned commit, built from a clone outside this repository.

## Laws

C3 (doors), G2 (handler independence), G3 (views commute with translation).

## Amendment, 2026-12-10: what the runner compares, from the first build (plan 0.3)

Written with the first slice of the checker, where it had to decide what this ADR left open.

1. **Host measures keep only their kind**, as bookkeeping times do: memory figures (`rssMb`,
   `heapUsedMb`) depend on the host and the runtime, and neither side chooses them.
2. **`verbs` is compared modulo the verbs still `todo`** in `docs/spec/verbs.md`. Both answers are
   cut to the built verbs of the role, and the ratchet checks separately that C serves exactly its
   built verbs. A `todo` verb is still a capability C lacks, so still a bug; the ratchet keeps that
   list shrinking.
3. **A usage text is presentation**: the help and usage blocks compare as "a usage text", while
   one-line refusals (`vt: bad arguments (positional)`) and exit codes match exactly.
4. **Upstream's answers are recorded.** The runner records U's normalised answers for each seed in
   `test/upstream/`, and the pre-push run compares C with that recording, so it needs no upstream
   build. A live run (`npm run diff:live -w vt`, with `VT_UPSTREAM` naming a built clone) compares
   C with U directly and re-records on request. A recording whose script no longer matches its seed
   fails until it is recorded again, which happens whenever a verb is built.
5. **Internal steps** in the runner are waiting for a started daemon's port file and for a stopped
   daemon's process to exit.

Rejected: comparing `verbs` in full and listing every unbuilt verb as a deviation. A missing verb is
not a deviation, and a register of 130 such rows would hide the real ones.
