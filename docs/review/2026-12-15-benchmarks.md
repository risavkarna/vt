# Benchmarks: complete election runs, upstream vt and CoSys vt

*15 December 2026. Upstream numbers are reported traces from VoteTorrent's own status deck of
14 December (`votetorrent-status-2026-12-14-2.pdf`) and the 10 December baseline in
`docs/baseline.md`; they are labelled reported, not re-measured here. CoSys vt numbers were
measured today on the development laptop (Node 24, `tsx`), with the commands given in each row.
The two harnesses are not the same shape, and the tables say so where it matters.*

## Complete election runs

| Run | What it is | Wall time | Notes |
| --- | --- | --- | --- |
| Upstream `vt run election`, loopback relay (10 Dec baseline, reported) | Host election rehearsal, 1 officer, 2 keyholders, 3 voters, default timings | 1,432 s, `SUMMARY PASS`, 157 checks | Includes the election timeline waits. |
| Upstream profiled host run I, inspiringlab relay (14 Dec deck, reported) | Same rehearsal profiled (`vt run --profile`), 585 s of step time | 585 s of steps; profiling adds 1.7% on this relay, 1.4% on the Mac relay | Where the time went is below. |
| Upstream Saturday phone run J (12 Dec, reported) | 3 phones and 5 Mac peers, humans approving | 20:10 to 22:44 wall, certified 22:43, 4 of 5 votes counted | Human prompt time dominates; per-step times in the deck. |
| CoSys vt, in-process script runner (`scenarios/full-election.json`) | One process, in-process world, virtual stamps, no network waits | 2.46 s median of 3 runs (66 steps, 3 expected refusals; about 0.5 s is `tsx` startup) | Same election logic and cryptography, no processes, consensus, or timeline waits. |
| CoSys vt, daemon election (`pooled` script through process daemons and the loopback relay) | 1 officer, 2 keyholders, 3 voters as separate processes, real signing and transport | 671.8 s wall measured today (99 steps; the scripted refusals at steps 16 to 20, 62 to 65 and 82 to 84 are the probes the script makes on purpose) | The script carries 975 s of scheduled timeline pauses by design, so wall time is mostly waiting for the election clock, as upstream's rehearsal waits too. |

Where upstream's profiled run spent its step time (run I, inspiringlab relay): cluster
consensus including waiting on peers 30%, reads from peers 23%, cadre (strand, control, join)
20%, vote pool waiting for other voters 12%, SQL run and planning 5%, cryptography 1.4%. Per
step, the Mac relay against inspiringlab: voter join 12.5 s against 28 to 49 s, officer join
12.2 s against 41.8 s, create election 3.8 s against 11.5 s. Waiting on peers is most of an
upstream run; cryptography is nearly none of it.

Our daemon run is built the same way up to the waits: separate processes, a real relay, real
signatures per record. What it does not pay is consensus, because records here are immutable
and validation is per record (below).

## Micro-benchmarks (measured today unless dated)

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

- **Records:** A1 deterministic encoding, A3 signatures bind kind and content, A4 pen-only logs.
- **Merges:** B3 tally fold ignores order and duplicates.
- **Models and doors:** C3 doors give the same records by every door, C5 validation before any
  view, C6 replication converges.
- **Wiring and seals:** D1 pairing stands at send time, D4 admin changes take effect no sooner
  than 300 s after signing, E2 the sealed roll is final, E3 one counted vote per registrant
  per ballot, E4 counted votes are witnessed before close, E5 one sealed tally per revision,
  E6 quorum is monotone.
- **Voting:** F1 block members are on the sealed roll, F2 secrecy, F3 votes equal voters in a
  block, F4 receipt, F5 tally equals the sum of opened votes in any block order, F6 shares
  release only after the polls-closed seal, F7 the election key needs agreement and no
  dissent, F8 threshold release, F9 each voter's own entry opens exactly once.
- **Natural transformations:** G2 handler independence (the three storage boxes agree; the
  three-way differential is its end-to-end form).
- **Fences:** H1 agents never sign reserved kinds, H2 no pool message in a durable store, H3
  no undeclared kind admitted, H4 no unvalidated row in a view, H5 no seal on the writer's
  clock alone, H6 counted votes signed by an associated device key, H7 no secret in any
  answer, record or script line, H8 RFC 3161 time only from verified tokens.
- **Time-based vote:** T1 logs only grow, T3 strike-outs only before the sealed close, T4
  live version by stamp order, T5 live version stable after the seal, T6 windows close on a
  witness quorum, T8 one final vote, T9 non-final versions never leave the voter's log.
- **Stacks:** K1 the two storage boxes agree, K2 delivery equivalence of the couriers, K3 no
  write overwrites or deletes a fact record.

## Laws still to add in the coming days

19 laws remain on the ratchet. In the order the plan takes them:

- **Translation:** G3 (views commute with translation) once the translation covers every table
  a read verb shows, then A2 (round-trip through translation) and G1/G4 (composition and
  handler movement, proved on models in plan P.3, code tests to write).
- **Proved laws awaiting code tests:** B1 (join commutativity), B2 (vote-set monoid), C2
  (view monotonicity), C4 (congruence), E7 (sealed claims are positive), T7 (one concept for
  open and sealed states).
- **Seeded-test laws:** B4 (chain arrows), B5 (ephemeral kinds fenced in a durable store),
  C1 (box state is a fold), T2 (strike-outs name one earlier version).
- **Architectural:** E1 (every absence step names a seal rule), D2 (composite facades:
  ElectionKey and VoteBlock beside the kept AdminSignature), D3 (pairing registry
  composition), E8 (a validation record for every pass and fail).
- **Blocked on upstream shape:** A5 (the authority signature binds all three registrant
  tiers) waits for the registration schema split to reach the pinned commit; the split itself
  exists on the device-run branches (`e8db64b0`) and our pinned copies now carry it as a
  separated `registration.qsql`.

## Stack contrast: Sereus, Optimystic and Quereus against vt's two stacks

| Layer | VoteTorrent today (14 Dec deck) | CoSys vt, default stack | CoSys vt, bridge stack |
| --- | --- | --- | --- |
| Storage | Quereus 6.2 over LevelDB (one open LevelDB per table on a join), inside Optimystic blocks; 224 lines of local Quereus patches | SQLite append-only tables behind `penGuard`, triggers refuse UPDATE and DELETE in the database (better-sqlite3) | Quereus 6.1.1 (pinned) tables, SQLite-backed per peer; same box interface |
| Replication and ordering | Sereus cadre strands and control groups, Optimystic cohort commits with optimistic concurrency; read-only members patched out of write groups (1,364-line cadre-core patch) | No consensus: immutable records converge by set union (`PenLog` join) after per-record validation at the door; an officer peer hands records onward | Same convergence rule over the libp2p courier; Optimystic underneath is plan 7.3, not yet landed |
| Transport and discovery | libp2p everywhere: relay reservations (fan-out costed in the deck: connections per relay about clients times strand nodes, and a 16-connection cap stopped the 14 Dec run), FRET, websockets with local patches | Own loopback relay for daemons; product stack is iroh direct with CouchDB mailboxes | libp2p courier on Optimystic's node, file peer directory between processes, mailboxes in memory per process |
| Query and views | Quereus SQL in the engine (5% of profiled run time), patched for nullable context and datetime CHECKs | Folds in TypeScript per view, plus DataFusion SQL views through vt's own addon over projected tables | Quereus SQL through the same box interface (G2/K1 agreement tests) |
| Time and seals | CHECKs trust `context.now` in places (the schema says so); seals are signed rows | Witnessed time only from need-th earliest declared TSA stamps (H5); seals are records needing quorum or witness | Same rules; the stack under them changes nothing a view can see |
| Versions and patches | serfab 2.4.0, Optimystic 1.33.0, Quereus 6.2.0, libp2p 3.5.4 pinned; 5 yarn patches remade per bump | No patches; pins are exact and few (better-sqlite3, noble crypto behind `@cosys/crypto`) | Quereus 6.1.1 and Optimystic 1.32.0 pinned in `src/bridge/` only, unpatched; drift against upstream's 6.2/1.33 is a recorded gap, fenced by `test/bridge/fence.test.ts` |

The short version: upstream spends its run time waiting on peers inside consensus and cadre
machinery, and carries patches to keep that machinery correct at phone scale. vt spends its
time in folds and signatures locally, and pays for transport only where a record actually
moves. The bridge stack exists to prove the two agree (K1, K2, G2), not to adopt the machinery.
