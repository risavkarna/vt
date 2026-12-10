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

*Added 2026-12-10 (plan 0.3, first pass):* **measurements are dropped**: keys ending in `Ms` or `Mb`,
and `ms`, are how long a call took or how much memory a daemon holds, which neither side chooses.
Upstream's `readback` carries `rssMb`, `heapUsedMb` and `uptimeMs`, and its reply envelope carries
`ms`. Bookkeeping times are the keys ending in `At`. Random ids are hex of 32 or more characters,
base58 of 40 or more, and `peerId8`. Rejected: comparing measurements within a tolerance, which
would make the relation depend on the machine.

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
