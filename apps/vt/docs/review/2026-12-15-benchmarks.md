# Benchmarks: complete election runs, upstream vt and risav.dev vt CLI

*Started 15 December 2026, updated 17 December 2026. Upstream numbers are reported traces from
VoteTorrent's own status deck of 14 December (`votetorrent-status-2026-12-14-2.pdf`) and the
10 December baseline in `docs/baseline.md`; they are labelled reported, not re-measured here.
risav.dev vt CLI numbers were measured on the development laptop (Node 24, `tsx`), with the
commands given in each row. On 16 December a reviewer ran both command lines at 3, 6 and 12
voters and widened our in-process runner to 256 voters; "The 16 December review" below gives the
findings, the fixes and a fresh run from 17 December. The two harnesses are not the same shape,
and the tables say so where it matters.*

## What this is

VoteTorrent has two `vt` CLI implementations in this comparison. Upstream `vt` (gotchoices,
also carried at inspirions) is the original: officer, keyholder and voter daemons over libp2p,
Sereus cadre strands, Optimystic commits, Quereus storage. risav.dev vt CLI is an alternative
implementation, written from upstream's published schemas and specs and checked against
upstream's observed behaviour. Its records are signed and immutable, validation happens per
record at the door, and there is no consensus step.

The two are held to a bisimulation (ADR-0009 in the vt repo): the same seeded script of verb
calls runs through both, each over its own loopback setup, and the answers are compared after
every call once normalised. Normalisation removes what neither side chooses, such as random
ids and bookkeeping times. Sync and pool timers inside a run stay silent. A difference that
stays goes into a deviation register with its kind and with what the checker compares instead;
a difference with no row in the register counts as a bug in risav.dev vt CLI. The upstream
answers behind the comparison were recorded at one pinned commit (`a8b3835`) in a transcript
that names the full commit, the normaliser version and a hash of every script, and replay
refuses anything else.

The method is written up on risav.dev, including [Specs as Laws](https://risav.dev/specs-as-laws),
the article behind the law catalogue in this note: a spec written as a law, with the people
and cases it holds for stated in the open. The laws section below is that catalogue in short
form (61 laws, 42 kept by a test, a fence, or a model-plus-test pair).

The timings below are complete election runs on both implementations: upstream's reported
rehearsal traces, and risav.dev vt CLI's daemon election measured on 15 December 2026. The
harnesses differ in shape, and each table row says what ran.

## Three CLIs, time taken

The same complete election, timed three ways. The harnesses differ in shape, so read each time
with its row.

| CLI | Run measured | Time taken | Result |
| --- | --- | --- | --- |
| gotchoices `vt` (upstream VoteTorrent) | `vt run election` rehearsal on its loopback relay: 1 officer, 2 keyholders, 3 voters, default timings (10 December baseline, reported) | 1,432 s wall | `SUMMARY PASS`, 157 checks. A separately profiled run on the inspiringlab relay spent 585 s of step time (see below). |
| risav.dev vt CLI, default stack | The `pooled` election script through process daemons on the loopback relay: 1 officer, 2 keyholders, 3 voters as separate processes, real signing and transport (measured 15 December) | 671.8 s wall, 99 steps | Completes. The only failed steps are the refusals the script probes for on purpose (steps 16 to 20, 62 to 65, 82 to 84). Most of the wall is the scripted election timeline, which carries 975 s of scheduled pauses counted from step 4. |
| risav.dev vt CLI, bridge (Sereus) stack | The same `pooled` daemon script with `--stack bridge` (Quereus storage, libp2p courier between processes) (measured 15 December, after two fixes described below) | 673.8 s wall, 99 steps | Completes, with exactly the default stack's failed steps (the scripted probes at 16 to 20, 62 to 65, 82 to 84). Getting it there took two fixes that day: a founding now lists the bridge node's own listen address (a bridge daemon supplied no relays, so `found` refused it), and bridge mailboxes are now file-backed in the shared stack directory (in-memory per-process mailboxes stranded every deposited registration request in the voter's own process, so the officer quarantined them `unknown author` and `peer-sync` imported 0; see the registration retrospect). |

For the bridge stack, the per-step timings are in-process, where the same 66-step election
script runs with no processes and no transport waits: 1.38 s median `run()` time on the bridge
stack against 0.83 s (memory storage) and 0.82 s (SQLite) (fresh store per run,
median of 3, process startup excluded). Per send, the libp2p bridge courier measured 0.69 ms
for a 1 KB body against 0.0043 ms for the in-process hub (200 sequential sends). So on the work
itself the bridge stack pays about 1.7 times per step, all of it in box calls into Quereus. The
two daemon walls are 2.0 s apart because both runs wait on the same scripted timeline (the last
pause alone floors a run at about 670 s), so they hide the per-step difference. Read the
per-step cost in the in-process numbers.

## Complete election runs

| Run | What it is | Wall time | Notes |
| --- | --- | --- | --- |
| Upstream `vt run election`, loopback relay (10 Dec baseline, reported) | Host election rehearsal, 1 officer, 2 keyholders, 3 voters, default timings | 1,432 s, `SUMMARY PASS`, 157 checks | Includes the election timeline waits. |
| Upstream profiled host run I, inspiringlab relay (14 Dec deck, reported) | Same rehearsal profiled (`vt run --profile`), 585 s of step time | 585 s of steps; profiling adds 1.7% on this relay, 1.4% on the Mac relay | Where the time went is below. |
| Upstream Saturday phone run J (12 Dec, reported) | 3 phones and 5 Mac peers, humans approving | 20:10 to 22:44 wall, certified 22:43, 4 of 5 votes counted | Human prompt time dominates; per-step times in the deck. |
| risav.dev vt CLI, in-process script runner (`scenarios/full-election.json`) | One process, in-process world, virtual stamps, no network waits | 2.46 s median of 3 runs (66 steps, 3 expected refusals; about 0.5 s is `tsx` startup) | Same election logic and cryptography, no processes, consensus, or timeline waits. |
| risav.dev vt CLI, daemon election (`pooled` script through process daemons and the loopback relay) | 1 officer, 2 keyholders, 3 voters as separate processes, real signing and transport | 671.8 s wall measured 15 December (99 steps; the scripted refusals at steps 16 to 20, 62 to 65 and 82 to 84 are the probes the script makes on purpose) | The script carries 975 s of scheduled timeline pauses by design, so wall time is mostly waiting for the election clock, as upstream's rehearsal waits too. |
| risav.dev vt CLI, daemon election on the bridge stack (same `pooled` script, `--stack bridge`) | Same processes, Quereus storage and libp2p courier between them (measured 15 December, after the founding-relay and file-backed mailbox fixes) | 673.8 s wall (99 steps; failed steps are the script's own probes, the same set as the default stack) | Completes once deposits cross processes (see "Three CLIs, time taken" above and the registration retrospect). |

Where upstream's profiled run spent its step time (run I, inspiringlab relay): cluster
consensus including waiting on peers 30%, reads from peers 23%, cadre (strand, control, join)
20%, vote pool waiting for other voters 12%, SQL run and planning 5%, cryptography 1.4%. Per
step, the Mac relay against inspiringlab: voter join 12.5 s against 28 to 49 s, officer join
12.2 s against 41.8 s, create election 3.8 s against 11.5 s.

Our daemon run uses separate processes, a real relay, and a signature on every record. It has
no consensus step: records are immutable, so validation is per record.

## The 16 December review: slower as it grows and lost voters

On 16 December a reviewer ran the same election script against both command lines at 3, 6 and 12
voters, on one Mac over a loopback relay, and widened our in-process runner from 3 to 256 voters.
Three findings mattered.

- **Wall time is the clock, not either engine.** The six daemon runs finished close to the
  scripted floor: 732 s against 754 s at 3 voters, 1,001 s against 1,029 s at 6, and 1,542 s
  against 1,576 s at 12 (risav.dev vt CLI first, VoteTorrent second; the floor was 730, 1,000
  and 1,540 s). Active call time was 17.4 s, 24.8 s and 50.1 s against 240.3 s, 412.1 s and
  864.7 s. The "160x" headline is one courier hop (0.69 ms over libp2p against 0.0043 ms on the
  in-process hub), not a whole election.
- **Our joins lost voters.** The reviewer saw one of six voters refused at 6 voters and three of
  twelve refused at 12, each with `join-anchor-mismatch`. A voter refused at join cannot
  register, cast or send for the rest of the run.
- **Our runner grew faster than the voter count.** The widened in-process election took 0.97 s,
  3.26 s, 8.56 s, 26.24 s, 98.45 s and 445.00 s at 3, 16, 32, 64, 128 and 256 voters (60, 138,
  234, 426, 810 and 1,578 steps). From 16 voters on, each doubling multiplied the time by 2.6 to
  4.5. Per-voter ceremony time rose from 0.67 s to 2.19 s inside the 12-voter run, and officer
  approve from 74 ms to 201 ms.

The cause was the same in both places. When an officer admitted a voter, it sent the voter the
whole shared log, so every join cost more than the last. The voter resolved its join on the
officer's first answer and checked the founding records before all of them had arrived. The
receiver also read its whole store for each record and checked waiting records one at a time.

We fixed the join and the batch path together:

- a join transfer is split into bundles of at most 256 records, and the officer's answer carries
  the nonce, count and digest of the whole shared set;
- the joiner verifies the digest, appends the verified set in one door call, asks again for
  missing records up to four rounds, and refuses as `join-incomplete` rather than
  `join-anchor-mismatch` when no bundle arrives;
- `Door.arriveMany` validates a batch incrementally against one held log, with the same verdicts
  and quarantine as one-at-a-time arrivals; the daemon's `arrivalDoor` carries its directory
  forward between records; `PenLog` caches sorted order and can append a batch in place; the
  world and replicator cache held logs and mark records handed over only after a batch arrives;
  signature verification is cached by key, signature and record id.

### After the fixes (17 December)

Both columns ran on this laptop on 17 December (Node 24.21, one process, in-memory storage,
in-process hub, one run per size) with `npm run growth-bench -w vt -- 3 16 32 64 128 256`: before
on `72be34e`, the code the reviewer cloned, with the same `growth-bench.ts` copied in; after on
`30f2973`. The before column runs 6 to 15% faster here than the reviewer's Mac (0.97, 3.26, 8.56,
26.24, 98.45 and 445.00 s), so the two machines agree on the shape.

| Voters | Steps | Before | After | Speed-up |
| --- | --- | --- | --- | --- |
| 3 | 60 | 0.85 s | 0.35 s | 2.4x |
| 16 | 138 | 2.89 s | 0.68 s | 4.3x |
| 32 | 234 | 7.25 s | 1.21 s | 6.0x |
| 64 | 426 | 22.75 s | 2.34 s | 9.7x |
| 128 | 810 | 90.21 s | 4.98 s | 18.1x |
| 256 | 1,578 | 420.20 s | 12.28 s | 34.2x |

From 16 voters on, each doubling costs 1.8 to 2.5 times after the change, against 2.5 to 4.7
times before. This script has no join step: its parties exist from the start and records move
over the in-process hub, so the drop comes from the receiving side. A batch of arrivals takes
one store read and goes through `Door.arriveMany` against one held log, `PenLog` appends in
place, the world caches each party's log and hands out read-only snapshots, and verified
signatures are cached. Every voter's records reach every party, so the curve keeps a quadratic
term. The join transfer fix (bundles with a count and digest, a joiner that asks again for what
it lacks) is what the daemon sweep's lost voters needed; its tests cover a join whose first
bundle is dropped, a join that receives no bundle (refused as incomplete with an empty voter
store), twelve voters joining through one code and each holding the same founding set, batched
`Door.arriveMany` against sequential arrivals, and batched `arrivalDoor` against one record at a
time.

Two costs on VoteTorrent's side from the review stand as separate work. Its CLI process start
through a new Node process measured 1.7 s against 1.0 s for risav.dev vt CLI through `tsx`, and
its pool send inside the daemon measured 2 to 3 times slower (4.3 s, 6.0 s and 7.1 s against
2.1 s, 2.1 s and 2.7 s). Neither is a join cost. Our pool send in that sweep came from 3, 5 and 9 senders at 3, 6
and 12 voters, since refused voters never reached the pool; at 3 voters, with every sender on
both sides, the medians were 2.09 s and 4.27 s.

### Same election script on three stacks (measured 15 December)

The 66-step in-process election above, timed per step inside the runner (median of 3 runs,
fresh store per run; process startup excluded):

| Stack | Median `run()` time | Slowest steps | By verb |
| --- | --- | --- | --- |
| risav.dev vt CLI, memory storage | 0.83 s | keyholder DKG rounds, about 34 ms each | dkg 346 ms, approve 85 ms, publish 58 ms, stamp 57 ms, register 54 ms |
| risav.dev vt CLI, SQLite storage (`--store`) | 0.82 s | keyholder DKG rounds, about 34 ms each | dkg 349 ms, approve 83 ms, publish 57 ms, stamp 56 ms, register 54 ms |
| Bridge, Quereus storage (`--stack bridge`) | 1.38 s | keyholder DKG rounds, about 44 to 56 ms each | dkg 554 ms, approve 152 ms, register 103 ms, stamp 101 ms, publish 79 ms |

Memory and SQLite tie on the default stack (0.83 s and 0.82 s), and DKG signatures dominate
both. The bridge stack pays roughly 1.7 times per step for the same script, all of it in box
calls into Quereus. Through the CLI, end to end, the same runs measure 2.2 s (memory) to
3.0 s (bridge), including about half a second of `tsx` startup.

Transport, as it runs on 15 December. A default-stack daemon dials vt's own loopback relay (TCP, one
JSON object per line; the relay forwards addressed sends and holds mailboxes in memory),
unless a caller injects another courier. On the bridge stack each daemon joins a libp2p node,
finds peers through a file directory in the party's stack directory, opens one stream per
send, and keeps waiting mail as files in that same directory. In-process worlds and tests use
the memory hub. The iroh direct courier with CouchDB mailboxes is implemented and passes the
courier conformance suite, and no daemon path selects it; ADR-0010 names it the product
default and the daemon wiring is separate work. Records move only when addressed to a party, and
no step waits on consensus.

## Micro-benchmarks (measured 15 December unless dated)

| Operation | Before | Now |
| --- | --- | --- |
| `PenLog.of` over 8,000 records (14 Dec measurement, pre-fix) | 2,270 ms | about 1 ms (0.74 to 1.32 ms over 3 runs, today) |
| `PenLog.asOf` over 8,000 records | 470 ms | 0.7 ms |
| Storage `log()` over 8,000 records, 200-byte bodies | about 1,950 ms on both boxes | 11 ms (memory box), 9 ms (SQLite box) |
| Storage `view()` over 8,000 records | about 1,930 ms on both boxes | 11 ms (memory), 8 ms (SQLite) |
| Courier `send`, 1 KB bodies, 200 sequential sends (today) | 0.0056 ms hub / 0.74 ms libp2p (14 Dec) | 0.0043 ms in-process hub / 0.69 ms libp2p bridge courier |
| CLI process start through `tsx` (14 Dec) | 0.52 to 0.68 s end to end | unchanged; daemons stay up and avoid it |

Reproduce ours: `npm run read-cost -w vt` for the storage rows, and
`npm run script -w vt -- scenarios/full-election.json` for the in-process election.

## Laws this implementation maintains

42 of the 61 catalogue laws are kept by a seeded test, a fence, or a model-plus-test pair
(`docs/spec/laws.md`, ratchet block). By group:

- Records: A1 deterministic encoding, A3 signatures bind kind and content, A4 pen-only logs.
- Merges: B3 tally fold ignores order and duplicates.
- Models and doors: C3 doors give the same records by every door, C5 validation before any
  view, C6 replication converges.
- Wiring and seals: D1 pairing stands at send time, D4 admin changes take effect no sooner
  than 300 s after signing, E2 the sealed roll is final, E3 one counted vote per registrant
  per ballot, E4 counted votes are witnessed before close, E5 one sealed tally per revision,
  E6 quorum is monotone.
- Voting: F1 block members are on the sealed roll, F2 secrecy, F3 votes equal voters in a
  block, F4 receipt, F5 tally equals the sum of opened votes in any block order, F6 shares
  release only after the polls-closed seal, F7 the election key needs agreement and no
  dissent, F8 threshold release, F9 each voter's own entry opens exactly once.
- Natural transformations: G2 handler independence (the three storage boxes agree; the
  three-way differential is its end-to-end form).
- Fences: H1 agents never sign reserved kinds, H2 no pool message in a durable store, H3
  no undeclared kind admitted, H4 no unvalidated row in a view, H5 no seal on the writer's
  clock alone, H6 counted votes signed by an associated device key, H7 no secret in any
  answer, record or script line, H8 RFC 3161 time only from verified tokens.
- Time-based vote: T1 logs only grow, T3 strike-outs only before the sealed close, T4
  live version by stamp order, T5 live version stable after the seal, T6 windows close on a
  witness quorum, T8 one final vote, T9 non-final versions never leave the voter's log.
- Stacks: K1 the two storage boxes agree, K2 delivery equivalence of the couriers, K3 no
  write overwrites or deletes a fact record.

## Laws to add next

19 laws remain on the ratchet. In the order the plan takes them:

- Translation: G3 (views commute with translation) once the translation covers every table
  a read verb shows, then A2 (round-trip through translation) and G1/G4 (composition and
  handler movement, proved on models in plan P.3, code tests to write).
- Proved laws awaiting code tests: B1 (join commutativity), B2 (vote-set monoid), C2
  (view monotonicity), C4 (congruence), E7 (sealed claims are positive), T7 (one concept for
  open and sealed states).
- Seeded-test laws: B4 (chain arrows), B5 (ephemeral kinds fenced in a durable store),
  C1 (box state is a fold), T2 (strike-outs name one earlier version).
- Architectural: E1 (every absence step names a seal rule), D2 (composite facades:
  ElectionKey and VoteBlock beside the kept AdminSignature), D3 (pairing registry
  composition), E8 (a validation record for every pass and fail).
- Blocked on upstream shape: A5 (the authority signature binds all three registrant
  tiers) waits for the pin to move (plan 0.7); the registration schema split is on
  `feat/vote-integrity` at `d57a31a1`, pushed on both remotes, and our pinned copies carry
  it as a separated `registration.qsql`.

## Stack contrast: Sereus, Optimystic and Quereus against vt's two stacks

| Layer | VoteTorrent upstream | risav.dev vt CLI, default stack | risav.dev vt CLI, bridge stack |
| --- | --- | --- | --- |
| Storage | Quereus over LevelDB (one open LevelDB per table on a join), inside Optimystic blocks; Quereus 5.10 patched at the `a8b3835` pin, 6.2 on `d57a31a1` and the reviewer build, with a 224-line local Quereus patch | SQLite append-only tables behind `penGuard`, triggers refuse UPDATE and DELETE in the database (better-sqlite3) | Quereus 6.1.1 (pinned) tables, SQLite-backed per peer; same box interface |
| Replication and ordering | Sereus cadre strands and control groups, Optimystic cohort commits with optimistic concurrency; read-only members patched out of write groups (1,364-line cadre-core patch) | No consensus: immutable records converge by set union (`PenLog` join) after per-record validation at the door; an officer peer hands records onward | Same convergence rule over the libp2p courier; Optimystic underneath is a later layer |
| Transport and discovery | libp2p everywhere: relay reservations (fan-out costed in the deck: connections per relay about clients times strand nodes, and a 16-connection cap stopped the 14 Dec run), FRET, websockets with local patches | Daemon default is vt's own loopback relay (TCP, JSON lines, hub-and-spoke through the relay process, mailboxes in relay memory); iroh direct with CouchDB mailboxes is implemented and conformance-tested, and the daemon does not select it | libp2p courier on Optimystic's node (one stream per send), file peer directory between processes, mailboxes as files in the stack directory |
| Query and views | Quereus SQL in the engine (5% of profiled run time), patched for nullable context and datetime CHECKs | Folds in TypeScript per view, plus DataFusion SQL views through vt's own addon over projected tables (SQL text in, record batches out). Substrait produce and consume landed in December in `@cosys/datafusion` and the Flight core in cosys-work/cosys; vt's vendored crates do not carry it | Quereus SQL through the same box interface (G2/K1 agreement tests); the daemon election on this stack completes the `pooled` script in 673.8 s wall against the default stack's 671.8 s (see above) |
| Time and seals | CHECKs trust `context.now` in places (the schema says so); seals are signed rows | Witnessed time only from need-th earliest declared TSA stamps (H5); seals are records needing quorum or witness | Same rules; the stack under them changes nothing a view can see |
| Versions and patches | At `d57a31a1` (schema v6, the reviewer build): Sereus 2.4.0, Optimystic 1.33.0, Quereus 6.2.0, libp2p 3.5.4 pinned; at the `a8b3835` pin: Sereus 2.1.0, Optimystic 1.31.0, Quereus 5.10.0; yarn patches remade per bump (224-line Quereus patch; 1,364-line cadre patch at `d57a31a1`, 1,193 at the pin) | No patches; pins are exact and few (better-sqlite3, noble crypto behind `@cosys/crypto`) | Quereus 6.1.1, Optimystic 1.32.0 and Sereus 2.3.0 pinned in this repo's bridge, unpatched; drift against upstream 6.2/1.33/2.4 is a recorded gap, fenced by `test/bridge/fence.test.ts` |

Upstream's run time goes mostly to waiting on peers inside its consensus and cadre machinery,
which it patches to keep correct at phone scale. risav.dev vt CLI spends its run time in local folds
and signatures, and pays per addressed record: through the loopback relay on the default
stack, one libp2p stream per send on the bridge stack, direct calls in-process. The bridge
stack is there to check that the two risav.dev vt CLI stacks agree (K1, K2, G2).
