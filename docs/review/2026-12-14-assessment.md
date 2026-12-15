# VoteTorrent bisimulation and `vt`: assessment, 2026-12-14

A reference for later sessions. It records what the bisimulation effort built, what was verified on
this date, what the formal proofs cover, what the first performance measurements showed, and which
laws to take next. It is a review note, not an ADR: any decision taken from it goes into the ADR that
owns the topic as a dated amendment.

## Scope reviewed

- `apps/vt/` in tda, in the `tda-report` worktree, with its ADRs, specs, plan, handoff, Lean models,
  box conformance suites, script runner and differential runner.
- The branch commits around this review included `884db1c2` ("vt: mark the eleven compared verbs
  bisimilar"), `71e16731` (PR #839), `2c5bf0bc` and `f74acb57`. Main gained 227 commits touching
  `apps/vt` between 2026-12-09 and 2026-12-14.
- Upstream pinned at `gotchoices/votetorrent`, branch `feat/VoterConnectNetwork`, commit `a8b3835`.

Checks run on this date:

| Check | Result |
| --- | --- |
| `test/ratchet.test.ts` and `test/script/added-verbs.test.ts` | 12 tests pass |
| Full `test/diff/read-verbs.test.ts` against the recording | 23 of 24 pass, one fails before comparing answers |
| `npm run vt:lean` | both models compile clean; proofs rest on Lean's own axioms |

The one failure is `script pooled`: the recorded script has 95 steps and the current `FIXED.pooled`
has 99. The four new steps are `certifications`, a `pause` of 670000 ms since step 4,
`certify-election` and `certifications`, added by `2c5bf0bc` without re-recording
`test/upstream/read-verbs.json`. The pre-push skip for branches that do not touch `apps/vt` is how it
got past. See "Transcript integrity" below.

## Verdict

The implementation track moved very fast. The formalization track has not kept up, and the word
**bisimilar** in `docs/spec/verbs.md` currently claims more than the checker proves.

| Track | State |
| --- | --- |
| Verb surface | 132 upstream verbs; 130 marked `bisimilar`; 2 `todo` (`replace-signing-key`, `remove-owner`) |
| Differential checker | 8 seeded scripts plus written-out scripts, compared against recorded upstream answers at `a8b3835`; live upstream only on demand |
| Relation, ADR-0009 clause 1 | Answers: checked broadly through the scripts |
| Relation, ADR-0009 clause 2 (`T(view(u)) = view(c)`) | Checked only for the `network` and `admin` views; plan 1.4 is a first slice |
| Law ratchet | 37 laws still on the not-yet list: `A2 A5`, `B1 B2 B4 B5`, `C1 C2 C4`, `D2 D3`, `E1 E3 E4 E7 E8`, `F1 F2 F4 F5 F9`, `G1 G2 G3 G4`, `H2 H5 H6`, `T2 T3 T5 T6 T7 T8 T9`, `K1 K2` |
| Lean models | Two: `docs/spec/lean/VoteTime.lean` and `docs/spec/lean/Quorum.lean` |
| Stacks | Conformance suites pass for the CoSys boxes and the first bridge slices; K1, K2 and plan 7.5 are open, and the bridge is not wired into the daemon or CLI |

## What the work achieved

1. **A differential runner with a real normalisation layer.** It gave an executable meaning to "same
   behaviour" and made 130 verbs comparable in a few days. It found real defects, including a
   generation collision in the administration tour and revoked-key and recovery-key cases.
2. **A deviation register that doubles as the comparison contract.** X1 to X10 are concrete, checked
   rules rather than prose wishes.
3. **A law ratchet that only shrinks.** It is the honest scoreboard for what the code actually keeps,
   and it forced each slice to name its law.
4. **A small Lean track that found a real assumption.** T5 is false without distinct version ids, so
   content ids carry part of the law. That is the model doing work prose did not.
5. **Two box interfaces with shared conformance suites**, so the SQLite and Quereus storage boxes and
   the hub, relay, iroh and libp2p couriers are tested against one contract.
6. **A recorded upstream transcript** that makes most differential testing runnable without an
   upstream clone.

## Lessons

1. **A differential runner is the right first move.** It is fast, concrete and finds real divergence.
2. **Observational equality is not semantic correctness.** The code can answer like upstream while
   still leaking a choice (`F2`), counting a non-registrant (`F1`), accepting a vote from a
   non-associated device (`H6`), counting two votes (`E3`) or closing on a writer's clock (`E4`). Most
   of the 37 unkept laws are exactly the safety properties a CLI comparison cannot see.
3. **Normalisation is the real specification.** Every key turned into `<time>`, `<measure>`,
   `<instant>` or `<slot>` in `test/diff/normalise.ts` is a policy choice. Keys such as `expiresAt`,
   `votingStartsAt`, `closedAt` and `date` need a justification against ADR-0009's rule that chosen
   times match exactly.
4. **Status must be derived, not declared.** `bisimilar` in `verbs.md` is hand-edited. The ratchet
   only checks that a `bisimilar` row has one successful recorded answer and was `bisimilar` on the
   base. It does not check coverage of refusals or state effects.
5. **A textual law check is weaker than it looks.** `test/ratchet.test.ts` finds `keeps('A1', ...)`
   in test source. A skipped or vacuous test still satisfies it. Lean proofs and code tests are not
   wired together, and several proved laws still sit on the not-yet list.
6. **Formalization pays where it is small and sharp.** `VoteTime.lean` and `Quorum.lean` are useful.
   The broad ambition, one Lean model per state machine, has produced two small models so far.
7. **The deviation register is overloaded.** It mixes exact comparison rules, presentation notes and
   open capability gaps. ADR-0009 says a capability upstream has and CoSys lacks is a bug, not a
   deviation. Open gaps in prose do not fail CI.
8. **The two `todo` verbs hide two different things.** `replace-signing-key` is a missing capability.
   `remove-owner` is marked `todo` because upstream's own removal fails. The second should be a
   registered fix deviation with a refusal test.
9. **A recording can drift silently.** The `pooled` script failure above is the proof. A mismatch
   between `FIXED` and the recording costs ten minutes in the differential run and is avoided by a
   milliseconds-fast invariant test.

## Formal proofs now

Before this effort `apps/vt` had no Lean models and P.1 was open. The proofs now rest on Lean's own
axioms only; `scripts/lean-check.mjs` compiles with warnings as errors and probes every declaration
for axioms, `sorryAx`, `native_decide` and `implemented_by` or `extern`.

| Proof | Law | Where | Assumption it names |
| --- | --- | --- | --- |
| `live_perm` | T4: the live version does not depend on arrival order | `VoteTime.lean` | version ids are distinct (`Nodup`) |
| `live_stable_after_seal` | T5: after the close, a later version outside the cut changes nothing | `VoteTime.lean` | the later versions are outside the cut |
| `live_stable_of_distinct_ids` | T5 for every extension | `VoteTime.lean` | ids distinct; the cut names only versions held at the seal |
| `one_final` | T8: at most one final vote at the close | `VoteTime.lean` | the close is given |
| `quorum_monotone` | E6: adding signatures never unseals | `Quorum.lean` | signer list grows by inclusion |
| `sealed_of_same_signers` | order and duplicates among signers do not matter | `Quorum.lean` | same signer set on both sides |

The tda model `spec/Macer/Time.lean` (E2, same day) states the stronger forms. It uses `IdsName`
instead of `Nodup`, which allows the same version to be delivered twice, and proves
`live_perm_needs_ids_name`: without ids naming one version, T4 is false because two different
versions with one id and one stamp tie and the fold keeps whichever arrived first. T5 has the same
shape for a later copy of a version inside the cut.

What the proofs do not give:

- They are laws of the model, not of the code. `Quorum.lean` proves monotonicity of the count; a
  seeded test keeps `quorumOf` equal to it. A Lean proof does not move the ratchet. T4 and E6 left
  the not-yet list because tests hold the code to them. T5 and T8 remain on it despite being proved
  on the model.
- No Lean model yet for the four seals (roll, ballot uniqueness, polls closed, result), election
  revision, signing sessions, registration, association, DKG, ballot send or results. That is plan
  P.2.
- No proof of once-per-ballot as a linear resource, handler independence or translation
  functoriality. That is plan P.3, and it is the formal core of the CALM claim.
- No state-level bisimulation proof and no K1 or K2 proof. Those are tests.
- Nothing yet for F1, F2, F4, F5, F9, H2, H5, H6, E3, E4, E8, T2, T3, T6, T7, T9.

## Performance measurements, 2026-12-14

No benchmark existed before this date. The numbers below are the first ones. They compare the
implemented box slices through the real `StorageBox` and `CourierBox` interfaces, in one process on
the development laptop, Node 24 via `tsx`. They are a first look, not a deployment benchmark.

### Storage box (2,000 and 8,000 records, 200-byte body)

| Operation | SQLite box (`:memory:`) | Quereus bridge box (memory module) | Ratio |
| --- | --- | --- | --- |
| `append`, median per record at 2k | 0.0048 ms | 0.48 ms | about 100x |
| `append`, median per record at 8k | 0.0046 ms | about 0.43 ms | about 90x |
| `log()` over 8k | 1,948 ms | 1,991 ms | about equal |
| `view()` over 8k | 1,924 ms | 1,986 ms | about equal |

The read numbers are the important finding, and they have nothing to do with the store. Both boxes
rebuild a `PenLog` from rows on every `log()` and `view()` call. `@cosys/meta`'s `PenLog.of` calls
`appendAll`, which copies the whole `Map` on every record, so building a log of n records is O(n²).
Measured directly, `PenLog.of` on 8,000 records takes about 2.27 s, and `asOf` takes 0.47 s. That
cost dominates both boxes. The same `PenLog` fold is also what `memoryStorage` appends through.

### Courier box (200 sends, 1 KB body, sequential, awaited)

| Operation | In-process hub | libp2p bridge courier |
| --- | --- | --- |
| `send` | 0.0056 ms | 0.74 ms |
| join two peers | not measured | 38.7 ms total, about 19 ms each |

The libp2p courier opens a stream per send on loopback TCP, which is why it is about 130x slower per
message. In absolute terms 0.74 ms per record is still small beside signing and storage. The mailbox
paths share one `Mailboxes` implementation in the current bridge slice, so they were not compared as
if they were different code.

### CLI process start

`tsx src/bin/vt.ts` with no arguments takes about 0.52 to 0.68 s end to end (3 runs); through `npx`
five runs landed between 0.53 and 0.56 s. Most of that is Node plus TypeScript transpilation. It is
the same CLI whichever stack sits underneath, so it is a floor for command invocations, not a stack
difference. Daemons avoid it by staying up.

### Caveats that limit what can be claimed

- Both stores run in memory. The bridge slice has Quereus in its memory module: no Optimystic
  persistence, no Sereus strand, no block replication, and no FRET routing (plan 7.3 and 7.4 are
  open). The SQLite side is not using DataFusion for these views either.
- The bridge boxes are not selectable from the daemon or the CLI. There is no `--stack` flag and no
  bridge import in `src/daemon`, `src/cli` or `src/script`. An end-to-end CLI comparison between the
  stacks cannot be run yet.
- Upstream `vt` was not built for this run, so the three-way differential of plan 7.5 did not happen.
- The measurements are single-host, sequential, one run per point (three trials for 2k, two for 8k,
  three for reads, one for the courier). No concurrency and no disk I/O.
- A full election rehearsal was not timed. `docs/baseline.md` records about 24 minutes on the default
  timings, dominated by protocol waits (DKG rounds, casting window), so it would not separate the
  stacks.

What the measurements support: in the single-node in-memory slice, SQLite appends far faster than
Quereus, libp2p sends slower than the hub, and the read path is bound by a shared `PenLog` bug or
inefficiency rather than by either store. What they do not support: any claim about the full Sereus
stack, about persistence, replication, or about an election end to end.

## Which laws to take next

Ordered by harm avoided per unit of work. The first tier is where a CLI differential check cannot
help and a defect is catastrophic.

### Tier 1, now: secrecy and one-vote integrity

1. **F2 + T9 + H2, ballot secrecy and private drafts.** No record, durable or not, may link a
   registrant to an option; no draft or strike-out may leave the voter's own devices; no pool message
   may remain in a durable store. Currently held "by pool design, not fenced". One seeded
   whole-election test that scans every party's stores, every courier message and every verb answer
   for drafts and choices would keep all three. `@cosys/meta` already has `draftLeak` and
   `publishFinal`; use them.
2. **E3 + H6 + F1, counted-vote integrity.** At most one counted vote per registrant per ballot;
   every counted voter entry signed by a device key associated with that registrant; every member of
   a counted block an active registrant on the sealed roll. Tests: same voter from two devices, a
   duplicate vote block, a block signed by a non-associated key, a vote from an unregistered key.
   H6 is the impersonation door and E3 is the double-count door.

### Tier 2, next: the witnessed close and the proofs already in hand

3. **E4 + T3 + T6 + H5, the witnessed close.** Every counted vote and every strike-out must be before
   a close witnessed by the required TSAs, and no seal may rest on the writer's clock alone. This is
   the core of the time-based vote and the premise of T5. A small Lean model of the close, in the
   style of `Quorum.lean`, would prove T6 and the shape of E4. The code side also needs the close
   record to carry the seal it followed.
4. **T5 + T8, move the existing proofs onto the ratchet.** Both are proved on the model but still
   not kept by a code test. T5: a strike-out stamped after the close, a redelivered record, and a
   record version with an id in the cut are all refused or ignored as the model says. T8: one final
   vote per registrant and ballot at the close, and the anchor hash checked against what was
   published. These are cheap because the model already names the cases.

### Tier 3, then: correctness of the opened tally

5. **F5 + F9.** F5: the tally equals the sum of decrypted votes regardless of block order. F9: each
   voter's own vote entry, nonce included, appears among the opened votes exactly once and unaltered.
   F9 doubles as a receipt check and catches tally corruption that F5 alone might miss.
6. **E8.** A validation record for every pass and fail, readable by every stakeholder. Medium value,
   more work in the log and view design.
7. **A5.** The authority signature binds the digests of all three registrant tiers. It waits on
   upstream's registration schema split (plan 3.6 is blocked), so it cannot be finished now.

### Tier 4, before any stack or translation claim

8. **K1 + K2 + G2 + G4 + G3, the stacks and translation.** Conformance suites exist and G2 is
   claimed, but the differential runner over vt-on-CoSys and vt-on-bridge is plan 7.5. Do not describe
   the stacks as bisimilar until that runs and K1 and K2 are kept. G3 needs the view translation for
   every table a read verb shows.
9. **B1, B2, B4, C1, C2, D2, D3, E1, E7.** Algebraic and model laws. B1, B2 and E7 already have
   proofs elsewhere; they need code tests or statements. E1 (every absence step names a seal rule)
   is architectural and should be taken with the four-seal models. A2, G1 and D3 wait on a
   translation existing at all.

Why not start with the algebraic laws: they are broad, they have no single user-visible failure
mode, and several already have paper or core-model proofs. The secrecy and one-vote laws protect the
promise of the system and are cheap enough to test now.

## Implementation work to do first

1. **Transcript integrity.** Record the upstream commit, the normaliser version and a hash of each
   script in the transcript; replay verifies them. `diff:record` refuses a dirty upstream clone. Add
   an always-run, upstream-free test that compares every entry in `FIXED` and every seeded script
   argument list with the recording; it fails in milliseconds with the first differing step and
   ignores `VT_RECORDING_TESTS=skip`. Re-record `pooled` against the pinned upstream.
2. **Generate `verbs.md` status from the runner.** A verb becomes `bisimilar` only when the runner
   has compared its happy path and at least one refusal, and the artifact names the seed or script
   that covered each. The table becomes a report, not a hand-edited claim.
3. **Audit the normaliser.** For every exempted key, require a deviation row or an ADR sentence.
   Separate chosen times from clock-derived times. Test that a one-hour and a twelve-hour invitation
   remain distinguishable.
4. **A law manifest.** Each law names its intent, claim, Lean theorem or fence, `keeps` test and code
   module; the ratchet checks all links. Add a vacuity or mutation check so a `keeps` call cannot be
   an empty assertion.
5. **Deviations and open gaps as data.** One parsed row per deviation with kind, ADR, verbs,
   comparison rule and test marker. Put open capability gaps on a separate shrink-only list, and
   test that every row has a matching test or marker.
6. **The two `todo` verbs.** Implement `replace-signing-key` or register it as a capability bug. Make
   `remove-owner` a fix deviation with an explicit refusal test and a deviation row.
7. **Close or ratchet every "Open:" item.** Above-threshold `vrg` review, staged bridge imports,
   production token attestation, share wrapping, mid-ceremony secrets, and the untested release/TSA
   path. Each needs a test that fails when a compared script hits the gap, or a known-gap ratchet
   that only shrinks.
8. **Fix the read path before tuning stacks.** Replace the O(n²) `PenLog.of`/`appendAll` construction
   with a single-pass builder (or build directly from rows without per-record `Map` copies) in
   `@cosys/meta`, then remeasure. Keep `memoryStorage` and the boxes on the same path. After that,
   wire a stack selector into daemon and script, run plan 7.5 three ways, and only then make
   performance claims about the full stacks.
9. **Concurrency and failure scripts.** Two devices of one voter, a coordinator that goes silent, a
   restart mid-DKG, out-of-order and duplicate records, a party offline for the whole casting period.
   These exercise the silent steps that weak bisimulation is supposed to abstract.

## Open blockers as of this date

- Plan 3.6: upstream's registration schema split is not landed.
- Plan 7.3 and 7.4: Optimystic underneath Quereus, the Sereus strand, FRET routing and Optimystic
  mailboxes remain open. Plan 7.5 is the three-way differential.
- `pooled` recording is stale and the full differential run fails on it.
- Two verbs remain `todo`: `replace-signing-key`, `remove-owner`.
- Release key mid-ceremony secrets and the RFC 3161 TSA verifier path (ADR-0003) remain open.
- P.2 and P.3 of the formal track remain open.

## How to reproduce

- Ratchet and added-verbs checks: `cd apps/vt && npx vitest run --config vitest.config.mts
  test/ratchet.test.ts test/script/added-verbs.test.ts`.
- Recorded differential run: `npx vitest run --config vitest.config.mts test/diff/read-verbs.test.ts`
  (about 10 minutes; `VT_RECORDING_TESTS=skip` skips it in pre-push for branches that do not touch
  `apps/vt`).
- Lean models: `npm run vt:lean` from the repository root, or `node scripts/lean-check.mjs` in
  `apps/vt`.
- Performance: the box measurements used `openSqliteStorage(':memory:')`,
  `openQuereusStorage()`, `MemoryHub` and `joinLibp2p` with `MemoryDirectory`, 200-byte record bodies
  for storage, 1 KB bodies for courier sends, sequential awaits. The throwaway harness from this date
  lived at `/tmp/opencode/vt-bench/bench.mts` and is not part of the repository.
