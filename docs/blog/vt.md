<!--
Hashnode publishing notes (delete this comment before importing is not required; Hashnode
markdown import accepts a plain post body):
  Slug: vt            (gives risav.dev/vt on the risav.dev custom domain)
  Subtitle: An alternative implementation of VoteTorrent's vt CLI, checked by bisimulation
            against upstream and timed on both of its stacks
  Tags: distributed-systems, voting, formal-methods, sqlite, peer-to-peer
-->

# Two `vt` CLIs, one complete election

VoteTorrent has two `vt` CLI implementations in this post. Upstream `vt` (gotchoices, also
carried at inspirions) is the original: officer, keyholder and voter daemons over libp2p,
Sereus cadre strands, Optimystic commits, Quereus storage. risav.dev vt CLI is an alternative
implementation I wrote from upstream's published schemas and specs, checked against upstream's
observed behaviour. Its records are signed and immutable, validation happens per record at
the door, and there is no consensus step.

Per record at the door means this: every record is checked as it arrives, one at a time, before it joins the log it entered. Its signature must match a key the receiving party already knows, its id must hash from its content, and its concept must be one that party's role admits. A record that fails is quarantined with the reason and read by no view, and one that names a record not yet held waits and is checked again as the log grows. There is no consensus step because none is needed for records like these: signed and immutable, they converge by set union, so any two parties holding the same records hold the same log in any arrival order. Coordination returns only where a fact depends on an absence, at a seal.

The two are held to a bisimulation: the same seeded script of verb calls runs through both,
each over its own loopback setup, and the answers are compared after every call once
normalised. Normalisation removes what neither side chooses, such as random ids and
bookkeeping times. Sync and pool timers inside a run stay silent. A difference that stays goes
into a deviation register with its kind and with what the checker compares instead; a
difference with no row in the register counts as a bug in risav.dev vt CLI. The upstream
answers behind the comparison were recorded at one pinned commit (`a8b3835`) in a transcript
that names the full commit, the normaliser version and a hash of every script, and replay
refuses anything else.

This post times complete election runs on both implementations. Upstream numbers are reported
traces from VoteTorrent's own status deck (14 December) and its 10 December baseline, labelled
reported where they appear. risav.dev vt CLI numbers were measured on 15 December 2026 on the
development laptop, with the commands in each row. The harnesses differ in shape, and each
table row says what ran.

## The papers behind this

Two preprints carry the model underneath risav.dev vt CLI, and risav.dev vt CLI is one working
instance of that model.

[Collaboration Is Composition: Mealy Machines over Signed Records in Poly and Org](https://cosys.work/papers/collaboration-is-composition)
models each party as a Mealy machine over an append-only log of signed records, wired to other
machines through mailboxes, so a collaboration composes into a larger machine. Three of its
results do daily work here. Bisimilar machines can be swapped for each other inside a wiring
diagram without changing the collaboration, which is the formal root of the bisimulation
comparison above and of the handler-independence law (G2): the storage and courier boxes under
a daemon can be replaced by other boxes passing the same conformance suite, and no verb answer
should move. Monotone machines converge under any fair delivery order, which is why records
here converge by set union with no consensus round. And claims are typed so that only the
right signer can inhabit them, which shows up as the fence that agents never sign reserved
kinds (H1) and signatures binding kind and content (A3).

[What Absence Costs](https://cosys.work/papers/what-absence-costs) asks which social facts need
an authority behind them. A fact that only asks for certain records to exist can be settled by
anyone holding them. A fact that asks for an absence, polls closed, roll complete, no objection
remaining, needs a seal: a signed declaration that a set of records counts as complete for a
question. An election is mostly seals. The roll seal, the polls-closed witness seal, the
result seal and certification are all absence facts, and the laws around them (no seal on the
writer's clock alone, H5; windows close on a witness quorum, T6) are that paper's question
asked of code: who may seal, and with what standing. Keyholder key release is the same shape
from *Collaboration Is Composition*: a claim only a quorum of named keyholders can inhabit.

## The database essays

Three essays on risav.dev work out the storage side of the same argument, and risav.dev vt CLI
reads as a test of them.

[Towards A Compositional Data Architecture](https://risav.dev/databases) (part 1) set the
thesis: SQLite with Substrait and DataFusion carries the rasdaman array architecture across
nodes, plans travel to where the tiles sit, and Optimystic sorts each write into a convergent
lane or a serializable lane by what a late write could overturn. The analytics sidecar in this
work is that thesis at election scale: snapshot tables projected from the record log, carried
as Parquet tiles, queried by plans that arrive at the data (below).

[Pens Without Erasers](https://risav.dev/pens) (part 2) argued the ledger claim: records in
pen converge on every machine, corrections are new entries, and only a step depending on an
absence needs someone to sign for it. The implementation follows it literally. The log type is
`PenLog`, merging is set union by record id, a SQLite box refuses `UPDATE` and `DELETE` in the
database itself, and one row of its coordination table is casting a ballot: a single-owner
commitment the voter makes alone, which is exactly how a cast vote works here.

[Tables in Ink, Data in Tiles](https://risav.dev/db) (part 3) brought the argument down to SQL:
which operators stay monotone over a pen table, and a schema-time classifier that sorts every
statement into a pen lane (runs anywhere) or a commitment lane (names who signs). The election
schema splits the same way. Appends, joins and folds over the log run without coordination;
unique claims, closing windows and picking the one counted vote per registrant sit in the
commitment lane behind seals. Part 3 also expected the array algebra to find its home beside
SQLite and DataFusion, with plans arriving as Substrait. That pairing landed in the packages
behind this work after the essay: Substrait produce and consume in the DataFusion core, and
plan tickets beside SQL tickets in the Flight core. The vt CLI's own vendored crates do not
carry it yet.

## Three CLIs, time taken

| CLI | Run measured | Time taken | Result |
| --- | --- | --- | --- |
| gotchoices `vt` (upstream VoteTorrent) | `vt run election` rehearsal on its loopback relay: 1 officer, 2 keyholders, 3 voters, default timings (10 December baseline, reported) | 1,432 s wall | `SUMMARY PASS`, 157 checks. A separately profiled run on the inspiringlab relay spent 585 s of step time (see below). |
| risav.dev vt CLI, default stack | The `pooled` election script through process daemons on the loopback relay: 1 officer, 2 keyholders, 3 voters as separate processes, real signing and transport (measured today) | 671.8 s wall, 99 steps | Completes. The only failed steps are the refusals the script probes for on purpose (steps 16 to 20, 62 to 65, 82 to 84). Most of the wall is the scripted election timeline, which carries 975 s of scheduled pauses counted from step 4. |
| risav.dev vt CLI, bridge (Sereus) stack | The same `pooled` daemon script with `--stack bridge` (Quereus storage, libp2p courier between processes) (measured today, after two fixes described below) | 673.8 s wall, 99 steps | Completes, with exactly the default stack's failed steps (the scripted probes at 16 to 20, 62 to 65, 82 to 84). Getting it there took two fixes today: a founding now lists the bridge node's own listen address (a bridge daemon supplied no relays, so `found` refused it), and bridge mailboxes are now file-backed in the shared stack directory (in-memory per-process mailboxes stranded every deposited registration request in the voter's own process, so the officer quarantined them `unknown author` and `peer-sync` imported 0; see the registration retrospect). |

The two daemon walls are 2.0 s apart because both runs wait on the same scripted timeline (the
last pause alone floors a run at about 670 s), so they hide the per-step difference. Read the
per-step cost in-process, where the same 66-step election script runs with no processes and no
transport waits: 1.38 s median `run()` time on the bridge stack against 0.83 s (memory storage)
and 0.82 s (SQLite), fresh store per run, median of 3, process startup excluded. Memory storage is the script runner's default box: a log held in process memory, records copied in and out as JSON, nothing on disk, and a fresh empty store for each run. SQLite swaps that box for a per-party file and changes nothing else. The in-process courier hub in the send numbers that follow is a separate component, the transport both stacks share in-process, not a store. Per send, the
libp2p bridge courier measured 0.69 ms for a 1 KB body against 0.0043 ms for the in-process hub
(200 sequential sends). On the work itself the bridge stack pays about 1.7 times per step, all
of it in box calls into Quereus.

## One timeline, two stacks

The bridge stack is about 1.7 times slower on the work itself, and the daemon wall clock almost completely hides that, because both runs spend about 670 of their 672 seconds waiting on the same scripted election timeline.

| Measurement | Default stack | Bridge (Sereus) stack | Difference |
| --- | --- | --- | --- |
| Daemon election wall (`pooled`, 99 steps) | 671.8 s | 673.8 s | +2.0 s (+0.3%) |
| In-process election, median `run()` (66 steps) | 0.83 s memory, 0.82 s SQLite | 1.38 s | +66% (about 1.7x per step) |
| Slowest verb group, DKG | 346-349 ms total | 554 ms | about 1.6x |
| Approve steps | 83-85 ms | 152 ms | about 1.8x |
| Register steps | 54 ms | 103 ms | about 1.9x |
| Courier send, 1 KB, sequential | 0.0043 ms (in-process hub) | 0.69 ms (libp2p) | about 160x per send, tiny in absolute terms |
| End to end through the CLI | 2.2 s | 3.0 s | includes about 0.5 s of `tsx` startup on both |

The stacks differ underneath: SQLite append-only tables behind `penGuard` plus the loopback TCP relay on the default side, against Quereus tables (SQLite-backed per peer) plus a libp2p node per daemon on the bridge side. Everything above the boxes is the same code: same verbs, same door validation, same signing.

## Complete election runs

| Run | What it is | Wall time | Notes |
| --- | --- | --- | --- |
| Upstream `vt run election`, loopback relay (10 Dec baseline, reported) | Host election rehearsal, 1 officer, 2 keyholders, 3 voters, default timings | 1,432 s, `SUMMARY PASS`, 157 checks | Includes the election timeline waits. |
| Upstream profiled host run I, inspiringlab relay (14 Dec deck, reported) | Same rehearsal profiled (`vt run --profile`), 585 s of step time | 585 s of steps; profiling adds 1.7% on this relay, 1.4% on the Mac relay | Where the time went is below. |
| Upstream Saturday phone run J (12 Dec, reported) | 3 phones and 5 Mac peers, humans approving | 20:10 to 22:44 wall, certified 22:43, 4 of 5 votes counted | Human prompt time dominates; per-step times in the deck. |
| risav.dev vt CLI, in-process script runner (`scenarios/full-election.json`) | One process, in-process world, virtual stamps, no network waits | 2.46 s median of 3 runs (66 steps, 3 expected refusals; about 0.5 s is `tsx` startup) | Same election logic and cryptography, no processes, consensus, or timeline waits. |
| risav.dev vt CLI, daemon election (`pooled` script through process daemons and the loopback relay) | 1 officer, 2 keyholders, 3 voters as separate processes, real signing and transport | 671.8 s wall measured today (99 steps; the scripted refusals at steps 16 to 20, 62 to 65 and 82 to 84 are the probes the script makes on purpose) | The script carries 975 s of scheduled timeline pauses by design, so wall time is mostly waiting for the election clock, as upstream's rehearsal waits too. |
| risav.dev vt CLI, daemon election on the bridge stack (same `pooled` script, `--stack bridge`) | Same processes, Quereus storage and libp2p courier between them (measured today, after the founding-relay and file-backed mailbox fixes) | 673.8 s wall (99 steps; failed steps are the script's own probes, the same set as the default stack) | Completes once deposits cross processes (see above). |

Where upstream's profiled run spent its step time (run I, inspiringlab relay): cluster
consensus including waiting on peers 30%, reads from peers 23%, cadre (strand, control, join)
20%, vote pool waiting for other voters 12%, SQL run and planning 5%, cryptography 1.4%. Per
step, the Mac relay against inspiringlab: voter join 12.5 s against 28 to 49 s, officer join
12.2 s against 41.8 s, create election 3.8 s against 11.5 s.

risav.dev vt CLI's daemon run uses separate processes, a real relay, and a signature on every
record. It has no consensus step: records are immutable, so validation is per record.

### Same election script on three stacks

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

Transport, as it runs today. A default-stack daemon dials vt's own loopback relay (TCP, one
JSON object per line; the relay forwards addressed sends and holds mailboxes in memory),
unless a caller injects another courier. On the bridge stack each daemon joins a libp2p node,
finds peers through a file directory in the party's stack directory, opens one stream per
send, and keeps waiting mail as files in that same directory. In-process worlds and tests use
the memory hub. The iroh direct courier with CouchDB mailboxes is implemented and passes the
courier conformance suite, but no daemon path selects it yet. Records move only when addressed
to a party, and no step waits on consensus.

## The deposit that stranded

The bridge daemon election above is worth one paragraph of its own, because it failed in a way
the test suites could not see. Ceremony requests travel by courier deposit: a voter deposits
its registration request in the officer's mailbox, and the officer's `peer-sync` collects it
and learns the voter's key from the request body. Deposits are load-bearing, in both
directions. The bridge courier's default mailboxes were in-memory per process, and each daemon
is its own process, so every deposit landed in the depositor's memory while the officer
collected from a different, empty one. The live-sent copies the replicator also pushes reached
the officer and were quarantined `unknown author`, since the officer cannot know the voter's
key until `peer-sync` collects the deposited request. The courier conformance suite shares one
mailbox instance across parties in a single process, so it proved deposit semantics for a
topology nobody runs.

Mailboxes on the bridge stack are now files in the shared stack directory: one file per held
record, written atomically, deleted on collection, with the usual size limits. A deposit waits
on disk for whichever process collects it, online or not. After the fix, `peer-sync` imports
the same 2 records per voter on the bridge stack as on the default, and the election above
completes. The full retrospect, with the plan it produced, is in the vt repo.

## Micro-benchmarks

| Operation | Before | Now |
| --- | --- | --- |
| `PenLog.of` over 8,000 records (14 Dec measurement, pre-fix) | 2,270 ms | about 1 ms (0.74 to 1.32 ms over 3 runs, today) |
| `PenLog.asOf` over 8,000 records | 470 ms | 0.7 ms |
| Storage `log()` over 8,000 records, 200-byte bodies | about 1,950 ms on both boxes | 11 ms (memory box), 9 ms (SQLite box) |
| Storage `view()` over 8,000 records | about 1,930 ms on both boxes | 11 ms (memory), 8 ms (SQLite) |
| Courier `send`, 1 KB bodies, 200 sequential sends (today) | 0.0056 ms hub / 0.74 ms libp2p (14 Dec) | 0.0043 ms in-process hub / 0.69 ms libp2p bridge courier |
| CLI process start through `tsx` (14 Dec) | 0.52 to 0.68 s end to end | unchanged; daemons stay up and avoid it |

Reproduce the storage rows with `npm run read-cost -w vt`, and the in-process election with
`npm run script -w vt -- scenarios/full-election.json`.

## Laws

42 of the 61 catalogue laws are kept by a seeded test, a fence, or a model-plus-test pair.
The catalogue is the method of [Specs as Laws](https://risav.dev/specs-as-laws) applied to an
election: each law states who it holds for and where it is checked. By group, the kept laws
cover deterministic encoding and signatures binding content (A1, A3, A4), tally folds ignoring
order and duplicates (B3), doors agreeing and validation before views (C3, C5, C6), pairing
and seal rules (D1, D4, E2 to E6), voting secrecy, one counted vote and threshold release (F1
to F9), handler independence across the three storage boxes (G2, with the three-way
differential as its end-to-end form), the fences (H1 to H8, including agents never signing
reserved kinds and no seal on the writer's clock alone), time-based voting (T1, T3 to T6, T8,
T9), and the stack laws (K1 to K3). The other 19 stay on the ratchet: translation laws waiting
on full table coverage, model-proved laws awaiting code tests, and one law blocked on the
pinned upstream shape until the pin moves to schema version 6 (plan task 0.7; the branch
carrying it, `feat/vote-integrity` at `d57a31a1`, is pushed on both remotes).

## Stacks, side by side

| Layer | VoteTorrent today (14 Dec deck) | risav.dev vt CLI, default stack | risav.dev vt CLI, bridge stack |
| --- | --- | --- | --- |
| Storage | Quereus 6.2 over LevelDB (one open LevelDB per table on a join), inside Optimystic blocks; 224 lines of local Quereus patches | SQLite append-only tables behind `penGuard`, triggers refuse UPDATE and DELETE in the database (better-sqlite3) | Quereus 6.1.1 (pinned) tables, SQLite-backed per peer; same box interface |
| Replication and ordering | Sereus cadre strands and control groups, Optimystic cohort commits with optimistic concurrency; read-only members patched out of write groups (1,364-line cadre-core patch) | No consensus: immutable records converge by set union (`PenLog` join) after per-record validation at the door; an officer peer hands records onward | Same convergence rule over the libp2p courier; Optimystic underneath is plan 7.3, not yet landed |
| Transport and discovery | libp2p everywhere: relay reservations (fan-out costed in the deck: connections per relay about clients times strand nodes, and a 16-connection cap stopped the 14 Dec run), FRET, websockets with local patches | Daemon default is vt's own loopback relay (TCP, JSON lines, hub-and-spoke through the relay process, mailboxes in relay memory); iroh direct with CouchDB mailboxes is implemented and conformance-tested but not yet wired into the daemon | libp2p courier on Optimystic's node (one stream per send), file peer directory between processes, mailboxes as files in the stack directory |
| Query and views | Quereus SQL in the engine (5% of profiled run time), patched for nullable context and datetime CHECKs | Folds in TypeScript per view, plus DataFusion SQL views through vt's own addon over projected tables (SQL text in, record batches out). Substrait produce and consume landed today in `@cosys/datafusion` and the Flight core in cosys-work/cosys; vt's vendored crates do not carry it yet | Quereus SQL through the same box interface (G2/K1 agreement tests); the daemon election on this stack completes the `pooled` script in 673.8 s wall against the default stack's 671.8 s (see above) |
| Time and seals | CHECKs trust `context.now` in places (the schema says so); seals are signed rows | Witnessed time only from need-th earliest declared TSA stamps (H5); seals are records needing quorum or witness | Same rules; the stack under them changes nothing a view can see |
| Versions and patches | serfab 2.4.0, Optimystic 1.33.0, Quereus 6.2.0, libp2p 3.5.4 pinned; 5 yarn patches remade per bump | No patches; pins are exact and few (better-sqlite3, noble crypto behind `@cosys/crypto`) | Quereus 6.1.1 and Optimystic 1.32.0 pinned in `src/bridge/` only, unpatched; drift against upstream's 6.2/1.33 is a recorded gap, fenced by `test/bridge/fence.test.ts` |

Upstream's run time goes mostly to waiting on peers inside its consensus and cadre machinery,
which it patches to keep correct at phone scale. risav.dev vt CLI spends its run time in local
folds and signatures, and pays per addressed record: through the loopback relay on the default
stack, one libp2p stream per send on the bridge stack, direct calls in-process. The bridge
stack is there to check that the two risav.dev vt CLI stacks agree (K1, K2, G2).

## References

- Upstream VoteTorrent: [gotchoices/votetorrent](https://github.com/gotchoices/votetorrent),
  also carried at [inspirions/votetorrent](https://github.com/inspirions/votetorrent). The
  comparison pin is `feat/VoterConnectNetwork` at `a8b3835`; `feat/vote-integrity` at
  `d57a31a1` carries schema version 6 and is the target of the planned pin move.
- [Collaboration Is Composition: Mealy Machines over Signed Records in Poly and Org](https://cosys.work/papers/collaboration-is-composition),
  preprint, 2026 (doi:10.5281/zenodo.24026645).
- [What Absence Costs](https://cosys.work/papers/what-absence-costs), preprint, 2026
  (doi:10.5281/zenodo.24978085).
- [Towards A Compositional Data Architecture](https://risav.dev/databases), risav.dev, part 1.
- [Pens Without Erasers](https://risav.dev/pens), risav.dev, part 2.
- [Tables in Ink, Data in Tiles](https://risav.dev/db), risav.dev, part 3.
- [Specs as Laws](https://risav.dev/specs-as-laws), risav.dev.
