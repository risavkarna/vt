# A new `vt` CLI that scopes consensus to seals

When a group runs an election without a central clerk holding the ledger, the facts it depends on split in two. Some facts ask only for records to exist: a voter registered, a keyholder published a share, a ballot was cast. Anyone holding those records can settle them in any order, and no later message can take them back. Other facts ask for an absence: the roll is complete, the polls have closed, no second ballot was counted for the same voter, no objection remains open. No party can settle an absence from its own log alone, because the missing record might still be in flight.

Most distributed systems put a consensus engine underneath everything and pay for global agreement on every write, as if a single clerk sat in the middle. An alternative is to take the split literally: let signed, immutable records converge by set union, check syntactic and cryptographic admission per record at the door, and defer coordination to the seals and quorum claims where an absence or exclusivity rule has to be closed. Coordination moves to the boundaries that mathematically require it.

If you build a system from those laws instead of a cluster-wide consensus engine, how do you know it behaves like the original? We tested that with bisimulation. If each party is a Mealy machine over its own append-only log of signed records, wired to other parties through mailboxes, then swapping one machine for a bisimilar one must leave the whole collaboration unchanged.

This post compares upstream VoteTorrent (`gotchoices`, also carried at `inspirions`) against `risav.dev vt CLI`, an alternative implementation written from upstream's published schemas and specs. It also adds head-to-head 16 December benchmarks at 3, 6, and 12 voters, plus upstream's follow-up run after six fixes.

## Door validation, seals, and the bisimulation contract

Two preprints carry the formal model underneath `risav.dev vt CLI`:

- [Collaboration Is Composition: Mealy Machines over Signed Records in Poly and Org](https://doi.org/10.5281/zenodo.24026645) models each party as a Mealy machine over an append-only log wired through mailboxes. Three results do daily work in `vt`: bisimilar machines can be swapped without changing the collaboration (handler independence, law G2); monotone machines converge under any fair delivery order; and typed claims bind authority so agents never sign reserved kinds (H1) and signatures bind kind and content (A3).
- [What Absence Costs](https://doi.org/10.5281/zenodo.24978085) applies the CALM theorem to social facts. Existence facts are monotone and settle locally. Absence facts (polls closed, roll complete, no objection remaining) are non-monotone and require a seal, a signed declaration that a set of records counts as complete for a question. No seal rests on the writer's clock alone (H5), and windows close on a witness quorum (T6).

Two layers stay separate here:

1. Per-record validation at the door checks syntactic, cryptographic, and structural admission. As each record arrives, the receiving party verifies that its signature matches a known key, its ID hashes from its content, and its concept is admitted by that party's role. A failing record is quarantined with the reason and read by no view; a record naming a parent not yet held waits until the log grows.
2. Election-level integrity at seals handles non-monotone rules. Door validation alone cannot enforce eligibility, exclude double voting, or close a voting window. A roll seal freezes eligibility, a witness quorum closes polls, a single-owner commitment per registrant prevents double counting, and a threshold quorum of named keyholders releases the election key.

For how this maps from an append-only `PenLog` in SQLite to Parquet tiles queried via Substrait and DataFusion in the analytics sidecar, see the three database essays: [part 1](https://risav.dev/databases), [part 2](https://risav.dev/pens), and [part 3](https://risav.dev/db).

To compare both CLIs, the same seeded script of verb calls (`POOLED`) runs through both over loopback, and outputs are compared after every call once normalized. Normalization strips what neither side chooses (random IDs, bookkeeping times), while sync and pool timers stay silent. Any surviving difference is logged in a deviation register with its kind and what the checker compares instead; an unregistered difference counts as a bug in `risav.dev vt CLI`. The upstream answers are pinned to commit `a8b3835` in a transcript recording the commit, normalizer version, and script hash.

## Where the clock goes: separating waits from work

In an election rehearsal, whole-election wall time is dominated by scheduled timeline pauses (registration lead times, voting windows, tally delays). On the 16 December head-to-head sweep (one Mac, 10 cores, 16 GB, loopback relay, one daemon per party), both CLIs finished within 1–3% of the scripted wait floor at every voter count. Separating active call time from the scripted clock shows where the two architectures actually differ.

### 1\. Head-to-head daemon sweep (16 December 2026)

| Voters | CLI | Wall (s) | Scripted wait floor (s) | Active call time (s) | Median call (s) | Fastest call (s) | Failed steps |
| --: | --- | --: | --: | --: | --: | --: | --- |
| 3 | Upstream `vt` (before) | 754 | 730 | 240.3 | 2.020 | 1.693 | 12 (all expected probes) |
| 3 | Upstream `vt` (after fixes) | 748 | 730 | 125.5 | 0.314 | 0.001 | 12 (all expected probes) |
| 3 | `risav.dev vt` | 732 | 730 | 17.4 | 0.015 | 0.001 | 12 (all expected probes) |
| 6 | Upstream `vt` (before) | 1,029 | 1,000 | 412.1 | 2.136 | 1.703 | 12 (all expected probes) |
| 6 | Upstream `vt` (after fixes) | 1,022 | 1,000 | 223.4 | 0.302 | 0.001 | 12 (all expected probes) |
| 6 | `risav.dev vt` | 1,001 | 1,000 | 24.8 | 0.017 | 0.000 | 24 (12 probes + `v6` not admitted) |
| 12 | Upstream `vt` (before) | 1,576 | 1,540 | 864.7 | 2.235 | 1.672 | 12 (all expected probes) |
| 12 | Upstream `vt` (after fixes) | 1,565 | 1,540 | 444.3 | 0.363 | 0.001 | 12 (all expected probes) |
| 12 | `risav.dev vt` | 1,542 | 1,540 | 50.1 | 0.015 | 0.000 | 48 (12 probes + `v6`, `v8`, `v12` not admitted) |

*One run per cell ($n=1$); treat differences under ~20% as noise. Upstream "before" spawned a new Node process per call (~1.7 s CLI startup); "after" and risav.dev vt called the CLI in-process. Upstream "after" ran commit* `084749ab` *plus* `perf/vt-lessons` *(thin client, incremental officer sync, in-process bench caller); risav.dev vt numbers are from the morning run.*

A few numbers from that sweep stand out:

- The "160x" figure is a single-hop micro-benchmark comparing one 1 KB message send over an in-process hub (`0.0043 ms`) against libp2p (`0.69 ms`), with no election work involved.
- On active work time, risav.dev vt is 7–9× faster after upstream's fixes, down from 14–17× before upstream cut its 1.7 s per-call process start.
- On the closest like-for-like networked step (pool send), upstream is 2–3× slower inside the daemon: `4.9–5.9 s` after fixes against risav.dev vt's `2.1–2.7 s` (median). Profiling showed a fixed ~2.0 s waste at the end of every upstream send where the agent waits for an open long poll to time out after commit.
- Both implementations slow down as elections grow. In upstream's 12-voter run, voter ceremonies still climb from `28 s` for the first joiner to `49–51 s` for the last two, and incremental officer sync spends 92–95% of its time in cohort writes rather than reads. In risav.dev vt, ceremonies climb from `0.67 s` to `2.19 s` at 12 voters because `admit()` sends the entire shared log to each new joiner, making total work roughly quadratic in voter count.

### 2\. `risav.dev vt CLI` internal stacks (15 December 2026, default vs. Sereus bridge)

Everything above the storage and courier boxes is identical code. Comparing the default stack (SQLite + loopback TCP relay) against the bridge stack (Quereus + libp2p) isolates the box overhead:

| Measurement | Default stack | Bridge (Sereus) stack | Difference |
| --- | --- | --- | --- |
| Daemon election wall (`pooled`, 99 steps) | 671.8 s | 673.8 s | +2.0 s (+0.3%, hidden by ~670 s wait floor) |
| In-process election, median `run()` (66 steps) | 0.83 s memory, 0.82 s SQLite | 1.38 s | +66% (~1.7× per step) |
| Slowest verb group, DKG | 346–349 ms | 554 ms | ~1.6× |
| Approve steps | 83–85 ms | 152 ms | ~1.8× |
| Register steps | 54 ms | 103 ms | ~1.9× |
| Courier send, 1 KB, sequential | 0.0043 ms (in-process hub) | 0.69 ms (libp2p) | ~160× per hop |
| End to end through CLI (with ~0.5 s `tsx` start) | 2.2 s | 3.0 s | +0.8 s |

At 3-voter rehearsal scale, the 1.7× Quereus box overhead is masked by the scripted clock. In larger elections or heavier workloads, that per-step penalty compounds on top of the quadratic log-shipping cost.

### 3\. In-process scaling, no network (risav.dev vt only, 16 December 2026)

Running `full-election.json` widened to $N$ voters inside one Node 24 process (in-memory storage, in-process hub, no daemons or network) shows the quadratic curve:

| Voters | Steps | Whole election (s) | Per voter (ms) | Refused steps |
| --: | --: | --: | --: | --: |
| 3 | 60 | 0.97 | 325.0 | 1 |
| 4 | 66 | 1.15 | 286.5 | 1 |
| 8 | 90 | 1.75 | 218.9 | 1 |
| 16 | 138 | 3.26 | 203.9 | 1 |
| 32 | 234 | 8.56 | 267.5 | 1 |
| 64 | 426 | 26.24 | 410.0 | 1 |
| 128 | 810 | 98.45 | 769.2 | 1 |
| 256 | 1,578 | 445.00 | 1,738.3 | 1 |

From 16 voters onward, each doubling multiplies total time by `2.6×`, `3.1×`, `3.75×`, and `4.5×`, tracking and then slightly exceeding quadratic growth (4× per doubling). Separate from these runs, upstream's 10 Dec loopback rehearsal took `1,432 s` wall, and its 14 Dec profiled `inspiringlab` relay run spent `585 s` of step time: 30% cluster consensus, 23% peer reads, 20% cadre, 12% vote pool waits, 5% SQL, and 1.4% crypto.

## Two failures that synthetic tests missed

Running real multi-process elections exposed two bugs that single-process conformance suites did not catch:

1. On the bridge stack (15 December), ceremony requests travel by courier deposit: a voter deposits its registration request in the officer's mailbox, and `peer-sync` collects it to learn the voter's key. The bridge courier defaulted to in-memory per-process mailboxes, so deposits landed in the voter's own memory while the officer polled an empty one. Live-sent copies arrived only to be quarantined as `unknown author`. Switching bridge mailboxes to atomic files in the shared stack directory fixed it so `peer-sync` imports the same 2 records per voter on both stacks.
2. In the 16 December sweep, while upstream admitted every voter in every run, risav.dev vt refused 1 of 6 voters (`v6`) and 3 of 12 (`v6`, `v8`, `v12`) with `join-anchor-mismatch`. A plausible cause (not yet instrumented to confirm) is that `join()` resolves on the officer's first answer without verifying that the voter holds the record count named in that answer; as the shared log grows, the answer is likelier to outrun the founding records. Until that is fixed, risav.dev vt is not a drop-in replacement.

## Micro-benchmarks

At the record-log level, reading and projecting `PenLog` and storage boxes dropped from seconds to milliseconds:

| Operation | Before | Now |
| --- | --- | --- |
| `PenLog.of` over 8,000 records | 2,270 ms (14 Dec) | ~1 ms (0.74–1.32 ms, 15 Dec) |
| `PenLog.asOf` over 8,000 records | 470 ms | 0.7 ms |
| Storage `log()` over 8,000 records (200 B bodies) | ~1,950 ms (both boxes) | 11 ms (memory), 9 ms (SQLite) |
| Storage `view()` over 8,000 records | ~1,930 ms (both boxes) | 11 ms (memory), 8 ms (SQLite) |
| Courier `send`, 1 KB, 200 sequential sends | 0.0056 ms hub / 0.74 ms libp2p | 0.0043 ms hub / 0.69 ms libp2p |
| CLI cold start (`vt --help`) | Upstream: 1.75 s; risav.dev vt (`tsx`): 1.01 s | Upstream (thin client): 0.046 s |

Reproduce the storage rows with `npm run read-cost -w vt`, and the in-process election with `npm run script -w vt -- scenarios/full-election.json`.

## Laws

Applying the method of [Specs as Laws](https://risav.dev/specs-as-laws) to the election, 42 of the 61 catalogue laws are kept by a seeded test, a fence, or a model-plus-test pair: deterministic encoding and bound signatures (A1, A3, A4), order- and duplicate-insensitive tally folds (B3), door agreement and validation before views (C3, C5, C6), pairing and seal rules (D1, D4, E2–E6), voting secrecy, one counted vote, and threshold release (F1–F9), handler independence (G2), fences (H1–H8), time-based voting (T1, T3–T6, T8, T9), and stack laws (K1–K3). The remaining 19 stay on the ratchet: translation laws awaiting full table coverage, model-proved laws awaiting code tests, and one law blocked until the upstream pin moves to schema version 6 (`feat/vote-integrity` at `d57a31a1`).

## Stacks, side by side

| Layer | VoteTorrent today (14 Dec deck) | `risav.dev vt CLI`, default stack | `risav.dev vt CLI`, bridge stack |
| --- | --- | --- | --- |
| Storage | Quereus 6.2 over LevelDB inside Optimystic blocks; 224 lines of local patches | SQLite append-only tables behind `penGuard`, triggers refuse `UPDATE`/`DELETE` (`better-sqlite3`) | Quereus 6.1.1 (pinned) tables, SQLite-backed per peer; same box interface |
| Replication & ordering | Sereus cadre strands and Optimystic cohort commits; read-only members patched out of write groups | No consensus on log appends: immutable records converge by set union (`PenLog` join) after door validation | Same convergence rule over libp2p courier |
| Transport & discovery | libp2p everywhere: relay reservations, FRET, websockets with local patches | Loopback relay (TCP, JSON lines, in-memory mailboxes); iroh direct + CouchDB conformance-tested | libp2p courier on Optimystic's node, file peer directory, file-backed mailboxes |
| Query & views | Quereus SQL in engine (5% of profiled run time), local patches | TypeScript folds per view, plus DataFusion SQL views over projected tables | Quereus SQL through same box interface (G2/K1 agreement tests) |
| Time & seals | CHECKs trust `context.now` in places; seals are signed rows | Witnessed time from need-th earliest declared TSA stamps (H5); seals require quorum or witness | Same rules; underlying stack changes nothing a view can see |
| Versions & patches | `serfab` 2.4.0, Optimystic 1.33.0, Quereus 6.2.0, libp2p 3.5.4; 5 yarn patches | No patches; exact pins (`better-sqlite3` and its own crypto package) | Quereus 6.1.1 & Optimystic 1.32.0 pinned in `src/bridge/` only, unpatched |

## What lost the voters

The join path had the gap described above. A voter joins by sending a signed request to the officers its join code names. Each officer sent back every shared record as its own courier message, then a word that it was done. The voter took the first such word from any officer and checked its founding records against the code's digest using whatever had arrived by then. The longer the shared log, the more records were in flight at that moment, so the voters refused were the later ones in the larger elections: `v6` at 6 voters, and `v6`, `v8` and `v12` at 12.

The join transfer works like this after the fix:

- The officer sends the shared records in bundles of up to 256 per courier message, then an answer carrying the count and digest of the whole shared set.
- Each round of a join carries a fresh nonce, and the voter ignores any answer from an earlier round.
- The voter compares what it holds with that count and digest. When it is short, it asks again with its own count and digest, for up to four rounds inside the admission window.
- A voter that receives no records refuses with `join-incomplete`, which names the cause, and its store stays empty.

Validation is unchanged. Every record in a bundle goes through the door: `Door.arriveMany` checks a batch one record at a time against a single held log, gives the same verdicts and quarantine as single arrivals, and passes to storage only what it admits.

Three regression tests run real voter daemons over an in-process courier. In the first, a join loses its first bundle, asks again and stores the whole network. In the second, a join receives no bundle and is refused with `join-incomplete`. In the third, twelve voters join through one code and each ends up holding the same founding set. Two more tests compare batched arrivals with one-at-a-time arrivals, for the door and for the daemon's arrival path, and require the same result.

## Why each voter cost more than the last

The in-process run in section 3 has no join step. Its parties exist from the start, and records move over the in-process hub. Its quadratic curve came from the receiving side: each arriving record read the whole stored log, the daemon rebuilt its directory of known keys from that log, and records were checked alone. The work for one record grew with the log, and the log grows with the voters.

We changed the receiving side in five places:

- A batch of arrivals takes one store read, and `Door.arriveMany` validates it record by record against one held log.
- `PenLog` keeps its sorted order and appends a batch in place.
- The world caches each party's log and hands out read-only snapshots, refreshed when a record is published or arrives.
- The daemon's arrival path carries its key directory forward from one record to the next.
- A signature verified once in a process is remembered by key, signature and record id.

The replicator also marks records as handed over only once a batch has arrived, so it does not send the same records twice.

## Scaling after the fix (17 December 2026)

We ran the widened script from section 3 twice on one laptop on 17 December: once on the code the reviewer ran, and once with the changes above. Both runs used one Node 24 process, in-memory storage and the in-process hub, with one run per size.

| Voters | Steps | Before (s) | After (s) | Speed-up |
| --: | --: | --: | --: | --: |
| 3 | 60 | 0.85 | 0.35 | 2.4× |
| 16 | 138 | 2.89 | 0.68 | 4.3× |
| 32 | 234 | 7.25 | 1.21 | 6.0× |
| 64 | 426 | 22.75 | 2.34 | 9.7× |
| 128 | 810 | 90.21 | 4.98 | 18.1× |
| 256 | 1,578 | 420.20 | 12.28 | 34.2× |

![risav.dev vt CLI, whole election in one process, before and after the fix, 3 to 256 voters on log scales](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/393f4497-da15-4213-af43-b31d8f16fb06.png align="center")

The before column runs 6 to 15% faster on this laptop than the reviewer's Mac did in section 3, so the two machines agree on the shape. From 16 voters on, each doubling of voters costs 1.8 to 2.5 times after the change, against 2.5 to 4.7 times before. The curve keeps a quadratic term, because every voter's records reach every party. Each size has one refused step, the script's own probe of a keyholder releasing before polls close.

## What the canonical vt CLI took from the comparison

I asked my inspirions team to take the 16 December findings back to the canonical vt CLI. Their afternoon rerun, on the same Mac and script, carries three changes. The CLI loads daemon and run code only when a command needs them, so `vt --help` went from 1.75 s to 0.05 s, and a call to a running daemon loads 18 modules where it loaded 5,801. Officer peer-sync keeps a cursor per staging table and reads only new rows, with a full re-read every eighth sync as a safety net. And the bench calls their CLI inside its own process, as it already called ours.

The median call fell from 2.0–2.2 s to 0.30–0.36 s. Summed call time fell from 240, 412 and 865 s to 126, 223 and 444 s at 3, 6 and 12 voters, and the pool phase from 26, 53 and 110 s to 5.9, 6.7 and 10.8 s. Whole-election time stayed at 748, 1,022 and 1,565 s, because both CLIs wait on the same scripted windows.

![Summed call time and pool phase at 3, 6 and 12 voters: canonical vt CLI before and after, against risav.dev vt CLI default](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/d34c69a7-715b-4f49-93d9-652f9bf97bcd.png align="center")

Their profile also shows where the remaining time goes. Officer sync spends 92 to 95% of its time on cohort writes, each of which waits on every cohort member, and at 12 voters the last joiners' ceremonies take about twice as long as the first (49 to 51 s against 28 s). One approve makes about nine commits at about 0.25 s each, and agreement is paid on every write whether or not the write could conflict. The team's audit lists five writes that could move off agreement, the smallest being a shared ID counter at about three commits per approve. It keeps agreement for one vote per registrant, decision changes, the keyholder set and election key, and tally and certification. Those are the facts this post puts behind seals.

![Mean voter ceremony and pool send inside the daemon at 3, 6 and 12 voters: canonical vt CLI before and after, against risav.dev vt CLI default](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/bcf63dc1-b2f7-4601-9c18-f0b9f77d2c89.png align="center")

## A note on the pool send figures

Voters refused at join never reached the pool. In the 16 December sweep, risav.dev vt CLI's pool send therefore came from 3, 5 and 9 senders at 3, 6 and 12 voters, against VoteTorrent's 3, 6 and 12. At 3 voters, where both sides had every sender, the medians inside the daemon were 2.09 s for risav.dev vt CLI, and 4.27 s for VoteTorrent before its changes and 4.90 s after.

## The bridge stack at scale

Section 2 measured the bridge at 3 voters, where the scripted clock hides it, and on a 66-step script, where 1.7 times per step looks like a constant. Running the widened script from section 3 on both stacks told a different story. On one laptop on 17 December, the bridge took 0.81 s at 3 voters and 104.50 s at 256, against 0.36 s and 12.27 s on the default stack.

Timing every storage call put nearly all of that in appends. Every record lands in every party's store, so the number of appends grows with the square of the voters on both stacks: 16,488 at 64 voters, 57,800 at 128 and 215,688 at 256. A memory append on the default costs about 0.003 ms, small enough to hide that term. A bridge append cost about 0.4 ms at every size, because it looked up the record's id with a `select` before each insert, and Quereus planned both statements from their SQL text on every call.

The bridge box keeps the set of ids it has written, including those replayed from its SQLite file, so a new id goes straight to the insert. An id it has seen reads its row as before, to answer `held` or `id-held`. The insert and the lookup are prepared once per box. On the same script the bridge takes 0.46 s at 3 voters and 21.21 s at 256, against 0.35 s and 12.40 s on the default, and an append costs about 0.04 ms. What remains at 256 voters is almost all Quereus inserts.

![risav.dev vt CLI default and Sereus bridge stacks, whole election in one process, 3 to 256 voters on log scales, the bridge before and after its append fix](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/fd85231c-8905-4157-82d0-d974f8648204.png align="center")

## One SQLite seam behind the bridge stack

The bridge stack keeps a local SQLite mirror under Quereus. It opens through `openSqliteMirror` in `boxes/sqlite.ts`, beside the default stack's SQLite box, and prepares its statements through the same `penGuard`. `bridge/quereus-storage.ts` does not import `better-sqlite3` itself, so every SQLite file in risav.dev vt CLI is opened in that one module.

## Joins that stay flat (17 and 18 December 2026)

After the fix above, a join sent the joiner every shared record the officer held, and the officer pushed every later record to every member. At 64 voters, 12,288 of the 14,656 records in the voters' stores were other voters' registration requests and the officers' decisions on them. No voter view reads those records, and each join carried more of them than the one before.

Each party now receives what its own views read, plus the records its door needs to check them:

- Officers, and any party that joins with `--audit true`, receive every shared record.
- A voter receives the public records and its own registration paperwork. When another registrant's device signed a record the voter receives, that registrant's paperwork arrives first, because the door checks the device's signature against it.
- Keyholders and time-stamping authorities receive no registration paperwork.

Every record that arrives passes the door as before. The rule that decides who receives a record reads only records and grows with the sender's log, so it needs no coordination.

A voter that asks again for missing records sends a count and a digest for each range of ids, and the officer resends only the ranges that differ. In a test where a joiner lost 66 of 322 records, the officer resent 129 instead of 322. The door's signature check moved to Node's OpenSSL, at 89 µs a record against 990 µs on the noble library. OpenSSL checks Ed25519 by RFC 8032, which is stricter than the ZIP 215 rule noble uses, so every signature OpenSSL accepts, noble accepts too. A law test checks that on honest and tampered signatures.

One join at 64 voters, with in-process daemons over one hub:

| | Before | After |
| --- | ---: | ---: |
| Records sent | 647 | 17 |
| Transfer | 9.2 ms | 3.8 ms |
| Door checks | 8.0 ms | 0.4 ms |
| Join verb | 165 ms | 11 ms |

*These daemons share one process and its signature cache, and the hub is in memory, so the figures leave out connection setup.*

Over a network, joins grew again. With each voter a daemon with its own SQLite store, reaching the officer through our relay over TCP, a join took 0.45 s with one voter and about 4 s with 470 online. A profile of one join at 256 voters put 1.7 s of 2.2 s in the officer's replicator, which after every write went through every member it had admitted and filtered the whole log for each one. The officer's sync, its registrations list, its approvals and its arrival door each made a whole-log pass of their own. We gave each of them a structure that grows as records arrive:

- **The store** keeps the log beside its table and hands out the same frozen records until the next write.
- **The replicator** hands each member what is new since the last push, visits only the members a batch touches, and backs off an unreachable member from one second to a minute. A law checks that, for any split of the log into batches, this hands each party exactly its interest in the whole log.
- **A ceremony index** keeps each request's decision, each association's latest step, each challenge and its answer, and the key each request carries. Sync, the registrations list and approval read it. A law test checks that it answers as a pass over the log would, for any order of the same records.
- **One log per door.** The store tells its readers what it added, so the arrival door and the officer's verbs advance one copy instead of reading the store again.
- **Records by concept.** The log keeps an index by concept, and 83 reads that filtered the whole log for one kind of record use it.

One officer, one voter joining at a time, voters going offline once registered:

| Voters | ms a join |
| ---: | ---: |
| 4 | 422 |
| 1,024 | 466 |
| 2,048 | 443 |
| 4,096 | 472 |

*Each figure is the average over the window that ends at that size, one run, one laptop.*

A join takes about the same time at 4 voters as at 4,096. The officer's processor is busy for about 80 ms of it, and the rest is two daemons waiting on each other's messages.

## Counting once, and a voter that holds its own block (17 December 2026)

Our elections need millions of participants, so we ran the whole election at 256, 512 and 1,024 voters. With joins flat, two costs grew with the electorate.

Every read that needed the count counted from the start. Publishing, certifying and reading results each opened every vote again with the released election key, and found each block's time-stamps with a pass over the whole log. At 1,024 voters one publish took 3.9 s, about 3.8 ms a voter.

Every voter also held every vote block. A block holds up to sixteen votes, so a voter's store grew by one block for every sixteen voters, about 62,500 blocks a voter at a million.

We changed both:

- **Count once.** A block's votes are opened once, and every later read reuses them. The reuse is keyed on a digest of the election secret, the votes, the election and the ballot, so a reused answer is exactly what opening again would give. A tally reads all block time-stamps in one pass. Opening a vote does its curve step on OpenSSL, 313 µs against 1.85 ms, and any key or point OpenSSL refuses goes to the original code unchanged.
- **Voter blocks.** A voter receives its own vote block, its consent and the time-stamps on its block, and no other voter's. Its results read recounts, as the canonical CLI's does, so it first fetches the election's blocks, consents and time-stamps from an officer, and each one passes its door. Keyholders and time-stamping authorities receive every block, because they check and stamp them.

Whole election in one Node process, in-memory storage, one laptop, one run per size:

| Voters | Before (s) | After (s) | A voter's store (records) |
| ---: | ---: | ---: | ---: |
| 256 | 7.7 | 2.4 | 52 → 37 |
| 512 | 16.2 | 5.1 | 68 → 37 |
| 1,024 | 38.2 | 15.0 | 100 → 37 |

One publish went from 967 ms to 10.5 ms at 256 voters and from 3,887 ms to 29 ms at 1,024. A voter's store holds the same 37 records at every size, and a voter that never reads results never holds another voter's block.

## How many voters one laptop holds (17 December 2026)

We measured how many voters one laptop with 32 GB holds. With every party in one Node process and in-memory storage:

| Voters | Time | Live heap | Resident memory |
| ---: | ---: | ---: | ---: |
| 512 | 5 s | 67 MB | 0.3 GB |
| 1,024 | 14 s | 111 MB | 0.4 GB |
| 2,048 | 44 s | 349 MB | 0.6 GB |
| 4,096 | 179 s | 599 MB | 1.3 GB |
| 8,192 | 861 s | 1.97 GB | 3.8 GB |

Every size counted every vote. A voter costs 150 to 250 KB, mostly the records themselves at about 600 bytes each as JSON, and 80% of all records are the voters' own, because every simulated phone lives in the one process. Over a network, a daemon in its own process takes about 300 MB, mostly Node itself, so a laptop holds a few dozen. Daemons that share one process take about 2 MB each, and 500 voters were online at once in 1.2 GB.

## Officers that share the work (18 and 19 December 2026)

One officer handles one voter's paperwork at a time, so a network that registers millions has several. Each officer mints its own voter code and reads the requests sealed to its own intake key, and every officer holds every shared record. Our first run with four officers, each in its own process and eight voters joining at once, was slower than one officer and stopped past 500 voters. Profiles of the officers found eight faults:

- An officer's door did not know the other officers' voters by the key their requests carry, so their paperwork waited at the door and every arrival checked the whole wait again.
- Two officers waited on each other. An officer passes a voter's records on before it acknowledges them, and each treated the other as a voter until the relay gave up after ten seconds. The courier now says who sent a record, and an officer waits only on a voter's records.
- A send that failed was tried again only when the sender wrote something else. The replicator now tries again when the wait is over.
- A record that arrived before the record naming its author was refused for good. With several senders that happens during setup, when an officer's acceptance arrives before the founder's invitation. Such a record now waits for its author's key and passes every check when the key arrives.
- The door's account of what it holds was rebuilt from the whole log whenever a record arrived out of order, and with four senders most do. Order matters there only when two records give the same name different keys, so a record that keys only new names, or the same name with the same key, is taken in any order.
- An officer acknowledged a join request only after sending the joiner every record its interest names, so a transfer longer than the relay's ten seconds read as unreachable although the voter was admitted. The request is acknowledged on arrival.
- An officer with two voters in flight ran two syncs together, and one refused a voter's association request for good because the other had not stored the voter's key. A peer's syncs run one at a time.
- The door reported each record it added at the next check, so the last record of every turn went unreported and the next turn rebuilt its account of the log from scratch, a few times for every voter. On four officers to 2,048 voters that was 121 s of the 280 s they were busy. The door reports that record as the turn ends.

Four officers, eight voters joining at once, each officer in its own process, one run to 8,192 voters on a quiet laptop:

| Voters | ms a voter |
| ---: | ---: |
| 512 | 159 |
| 1,024 | 159 |
| 2,048 | 162 |
| 4,096 | 168 |
| 8,192 | 176 |

*Each figure is the average over the window that ends at that size. Before the fixes the same run took 2,240 ms a voter at 256 voters.*

The four officers registered 8,192 voters in 1,389 s, about 5.9 a second. Their processors are idle most of the run, so most of a voter's path is time on the wire. Each officer's process held about 660 MB at the end. Officers run storage nodes of their own, so an officer's memory is a separate question from a voter's wait.

## How long a voter waits to vote (18 and 19 December 2026)

The network bench also times the wait to vote: two keyholders make the election key before voters join, and once voting opens each registered voter's daemon comes back online, casts and sends, four at a time through each of four officers, because a pool needs three voters to form a block. A voter's wait runs from coming online to its vote being sent, and it includes starting the daemon. One second of it is the quiet a pool waits for before it closes, so the voters who send together land in one block.

| Registered voters | Voted | Median wait | 95th percentile | Longest |
| ---: | ---: | ---: | ---: | ---: |
| 128 | 128 | 2.0 s | 2.6 s | 2.8 s |
| 1,024 | 128 | 2.1 s | 3.3 s | 3.7 s |
| 4,096 | 4,096 | 2.3 s | 3.3 to 8.5 s | 14.6 s |
| 8,192 | 5,121 | 4.6 s | 2.8 to 15.8 s | 51.5 s |

*One run per size. The 95th percentile at 4,096 and 8,192 is the range over the run's windows. The 8,192 run stopped after 5,121 votes to give the laptop to the canonical CLI's run below.*

Every vote in these runs was sent. The wait held at about two seconds up to 4,096 voters and then grew, on a quiet laptop, so something in voting grows with the votes already cast. A straight line through these four sizes gives a voter at a million about five minutes. On 29 December I ran the test again and could not reproduce the `4.6 s`, so I no longer rely on that line.

The vote runs found one fault. A pool request starts its wait before its send, and on a loaded machine a send took longer than the wait. The wait then rejected the answer before anything awaited it, and the unhandled rejection ended the process, which in the bench held every voter's daemon. The rejection is handled where it is made and reaches the voter as an unanswered request, and a voter whose vote was not sent sends it with the next group, since the vote stays saved on the phone.

## The voting run repeated on newer code (29 December 2026)

Voting has changed since the runs above. An officer now checks each vote through an index, and pools also form while voters keep arriving. I ran the 8,192-voter test again on two versions of the code, with 5,120 of them voting:

| | Earlier version | Later version |
| --- | ---: | ---: |
| Median wait | 3.1 s | 2.8 s |
| 95th percentile | 4.1 s | 3.5 s |
| Longest | 6.1 s | 4.4 s |
| Officers' processor time | 791 s | 215 s |

*One run each. The two ran at the same time on one laptop, each on three of its cores, while the 19 December run had the laptop to itself.*

The earlier version lacks both changes. With them, the officers do about a quarter of the work, and a voter's median wait is 0.3 s shorter. The wait still grows a little as votes are cast, from a median of 2.7 s around the thousandth vote to 3.0 s over the last thousand. Neither version came near the `4.6 s` of 19 December, and I don't know what made that run slower.

These runs also use a stricter meaning of "sent" than the earlier ones: an officer has confirmed holding the vote. In a separate test, 128 voters arrived one after another over a minute, and their median wait was 4.8 s. The commands and the figures for each window are in [the measurement note](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/review/2026-12-29-voting-wait.md).

## The Sereus team's reading (24 December 2026)

The Sereus team wrote [their own analysis of this post](https://github.com/gotchoices/sereus/blob/master/research/scoped-coordination.md), in database terms and with their stack in mind. They place the gain more exactly than I did. Insert-only storage doesn't bring it by itself, since a log can be insert-only and still be one numbered sequence whose next number the machines must agree on. The gain comes from giving up that single order. Queries survive, because current state can be derived from a set of rows. What a set can't tell you is that nothing is missing, so the operations that depend on that keep agreement or a seal.

They propose making this a choice for each table. A table whose rows can't conflict takes signed rows in any order. Each machine checks a row as it arrives, and the writer waits for receipts instead of votes. A seal then says which rows count for a given question. Names that users choose, sequential numbers and stock limits stay with agreement, or are split into shares in advance.

They also point out that several changes are mixed together in my speedups, and ask what dropping agreement saves alone. I [measured that](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/review/2026-12-28-agreement-cost.md) on four nodes with a simulated 150 ms round trip, keeping the rows, the connections and the number of copies the same. A write answered with signed receipts took 315 ms. With one more round, to agree on the row's position first, it took 627 ms. That is the saving for rows that need no order. Most of an election's length is its voting windows, which this doesn't shorten.

## The same waits in the canonical vt CLI (19 December 2026)

To set the canonical CLI's waits beside these, I ran it on the same laptop with its own election runner, `vt run election`, on its own loopback relay, from the team's `perf/vt-lessons` branch, which carries their 16 December speedups. A join runs from the join call to the voter being associated and eligible. A vote runs from its cast to its send's answer, with the voter's daemon already online. Each figure is the median over the election's voters, with the range beside it.

| Voters | Canonical join | Canonical vote |
| ---: | ---: | ---: |
| 3 | 26.6 s (21.4 to 26.9 s) | 20.6 s (20.4 to 20.7 s) |
| 6 | 66.0 s (14.6 to 87.7 s) | 23.8 s (23.7 to 24.1 s) |

Between 3 and 6 voters, each voter added about 13 s to a canonical join and about 1 s to a canonical vote. A straight line through those two sizes reaches about five months to join and twelve days to vote at a million voters. Two sizes make a thin base for a line that long, and the runner takes at most nine voters, so those figures show the direction more than the size.

![Median wait to join and to vote, 1 to 1,000,000 voters on log scales: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI's joins from 1 to 4,096 and its votes from 128 to 8,192, each extended as a dashed straight line](https://raw.githubusercontent.com/risavkarna/vt/main/apps/vt/docs/blog/img/vt-waits-8192.png align="center")

*The chart uses the 19 December figures, so its voting line includes the `4.6 s`.*

I also ran the canonical CLI through relay.sereus.org, about 280 ms from this laptop. Its keyholders took 94 and 121 s to join, against about 3 s on the local relay, and creating the election took 205 s against 3.4 s. The three voters' joins were refused after six to seven minutes, each failing to catch up from the other peers within the runner's limits, so the election missed its voting window. A 1 MiB transfer between two of my own nodes through the same relay arrived whole, so the relay carries the data. The time goes in round trips: every write that waits for agreement crosses the distance to the relay several times, and a phone far from its relay pays the same.

## What changed in the code, the protocol and the schema (19 December 2026)

I wrote up every change behind these numbers for my inspirions team: [What changed in the risav.dev vt CLI: code, protocol and schema](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/blog/vt-changes-2026-12-19.pdf). In the code, each whole-log read on a join's path works from an index kept up to date as records arrive, and signatures are checked on Node's OpenSSL. On the wire, each peer receives what its own views read, a join's answer carries a count and digest the joiner checks, and every officer takes intake for the voters it admits. Three record shapes changed: the registrant, the cadre's member file and the voter code. No SQL table changed, and every record goes through the door as before.

## What the canonical vt CLI took from the fixes (21 December 2026)

My inspirions team ported these fixes to the canonical vt CLI's engine and to both of its apps, on their `scaling-optimization` branch, and reported the results on 21 December. Signatures are checked on OpenSSL in the CLI and on quick-crypto in the apps, through one shared copy of the code, and the new check refuses every case the old one refused, 2,400 a curve:

| Check | Before (µs) | After (µs) |
| --- | ---: | ---: |
| secp256k1 | 1,364 | 198 |
| P-256 | 2,015 | 65 |
| Ed25519 | 1,435 | 142 |
| Vote ECDH | 2,280 | 771 |

Each vote block is opened once and reused, and the officer's reads go through indexes. One read at 5,000 rows:

| Read | Before (ms) | After (ms) |
| --- | ---: | ---: |
| Officer's intake list | 209 | 9 |
| Its next page | 208 | 8 |
| A voter's own requests | 36 | 6 |
| A user's open tasks | 31 | 5 |

An approval takes one commit with leased ids, where it took nine. Compiled SQL statements are released after use, so the database holds 7 to 10 in all, where it held about 250 a voter. A second officer can mint voter codes, and the CLI and the Authority app send that officer's owner access inside its invitation. Tests and benches can run on a virtual election clock, and at 3, 6 and 12 voters the whole election went from 748, 1,022 and 1,565 s to 108, 173 and 440 s. The engine's suite passes 4,379 tests with none failing, the Authority app's 6,211 and the Voter app's 3,752.

Whole elections in one process on their engine, with no network, counted every vote:

| Voters | Time | Heap at end |
| ---: | ---: | ---: |
| 256 | 304 s | 279 MB |
| 512 | 678 s | 427 MB |
| 1,024 | 1,446 s | 975 MB |
| 2,048 | 3,567 s | 3,061 MB |

*Their Mac and script; the risav.dev vt CLI's own widened script took 44 s at 2,048 voters on my laptop, so the ratio between the two is rough.*

## A join at 1,000 voters (21 December 2026)

On the canonical CLI, on a Mac with the relay on the same machine, a voter joining a network of 1,000 waited three minutes and received 225 MB:

| Voters | Join | Blocks | Data received | On disk |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 4.8 s | 513 | 7 MB | 15 MB |
| 100 | 8.7 s | 876 | 25 MB | 36 MB |
| 300 | 22.5 s | 1,663 | 66 MB | 97 MB |
| 600 | 68.0 s | 2,925 | 131 MB | 196 MB |
| 1,000 | 181 s | 4,544 | 225 MB | 320 MB |

*One run per size; no one voted, and none of it ran on a phone.*

Two things made the joiner take in the whole network. The team's patch to cadre-core switches off two storage services for voters but leaves block transfer on, so the officer pushes its whole store to each new voter. And Optimystic asks for every version of a block from the newest back to the first, so the file store tried about 3,900 names a block. The team trialled two changes: block transfer off for voters, which keeps a voter's disk at 1.4 MB, and a list of the versions that exist, which brings the join to 24 s. With both:

| At 1,000 voters | Before | Both changes |
| --- | ---: | ---: |
| Join | 181 s | 24 s |
| Officer approves one voter | 9 min 1 s | 84.3 s |
| Invitation code to registered | 14 min 55 s | 2 min 18 s |

The risav.dev vt CLI hit the same cost and fixed it with the interest sets above, and one of its voters holds 37 records whatever the size of the electorate.

## Five phone elections (15 to 18 December 2026)

The team ran five elections on phones over the inspiringlab relays, with an iPhone 13 as officer, a Samsung A08 as keyholder, a Redmi 8 as voter, and a Mac as the second keyholder and four more voters. Four were certified, and on 18 December every vote was counted, the Redmi's included.

| Run | Result | What it showed |
| --- | --- | --- |
| 15 Dec | 4 of 5 counted | The Mac's send gate opened before the Redmi's voter tapped Send, so its vote was saved and never sent |
| 16 Dec | Stopped at registration | The relay box went down when its host's nginx crashed |
| 17 Dec | 4 of 5 counted | The Redmi's home reads stalled for minutes, and after a restart it reconnected only after voting closed |
| 17 Dec | 4 of 5 counted | The Redmi's vote waited 77 s for the database lock, held by a 30 s background query fetching from a sleeping Samsung |
| 18 Dec | 5 of 5 counted | No phone slept and no relay was lost; the Redmi was in its pool 10 s after Send |

In the 18 December run the Redmi joined in 4 min 25 s on its first try, cast in 12.0 s, and its vote was sent in 2 min 30 s and counted. The Mac's voters joined in 86.5 to 105.1 s and waited 703 to 906 s from registration to association. In the profile, one Ed25519 check took 21 ms on the iPhone, 50 ms on the Samsung and 170 ms on the Redmi, against 1.6 ms on the Mac. Officer actions (approve, sign, certify, propose) spent 75 to 98% of their time in cluster consensus, the agreement the risav.dev vt CLI keeps for seals. And 2 min 37 s of the Redmi's join went to building strand runtimes in cadre-core. These phone runs came before the port to native checks above.

## Witnessed time on vote blocks (16 to 21 December 2026)

In the canonical CLI each vote block takes RFC 3161 time-stamp tokens, and when a network requires k authorities, a block counts only if k of them saw it before voting closed. That is the witness rule this post puts behind closing the polls. The officer daemons and the Authority app stamp every block, and the voter asks through each authority's proxy. A network with k = 0 behaves as before. In the canonical CLI, a voter who votes from two devices is reported as disputed: a pool refuses both of the voter's two different votes, a device refused at commit records the dispute, and the results show a disputed count for each ballot. The risav.dev vt CLI also reports the voter as disputed, but it counts the voter's first block and leaves out the later one.

The runs found that moving to a new device during voting deletes the voter's old association, so at the tally the earlier block, with the other votes pooled in it, is excluded. A deletion is the one write a set of records cannot settle by union, because a later reader cannot tell a deleted association from one that never existed.

## Conclusion

Dropping cluster-wide consensus on ordinary log appends cuts out the heaviest coordination overhead in the election flow: active call time on the 16 December sweep dropped from `240.3–864.7 s` (and `125.5–444.3 s` after upstream's fixes) down to `17.4–50.1 s` on risav.dev vt, pool send inside the daemon fell from `4.9–5.9 s` to `2.1–2.7 s` (median), `PenLog.of` over 8,000 records fell from `2,270 ms` to about `1 ms`, and `PenLog.asOf` dropped from `470 ms` to `0.7 ms`.

The lost voters came from a join that checked its anchor before the transfer had finished. After the fix, a join arrives in bundles checked against a count and digest, arrivals pass the door as batches with the same per-record checks, and on one laptop the widened 256-voter election went from `420.20 s` to `12.28 s`, with each doubling of voters costing 1.8 to 2.5 times instead of 2.5 to 4.7. On the canonical vt CLI, our inspirions team's audit keeps agreement for those same facts and lists the writes that could leave it. On the bridge stack, skipping a lookup per append and preparing its statements brought the 256-voter run from `104.50 s` to `21.21 s`, against `12.40 s` on the default.

*Collaboration Is Composition* gives the composable Mealy-machine and bisimulation model that lets peers exchange signed records over mailboxes and swap implementations or storage boxes without breaking behavior, while *What Absence Costs*, grounded in CALMness, separates monotone existence facts (which converge locally by set union without agreement rounds) from non-monotone absence and quorum facts (closing windows, enforcing one vote per registrant, and releasing threshold keys), which earn explicit seals and scoped coordination instead of paying a global consensus tax on every write.

Each party receiving what its own views read keeps a join at 64 voters to 17 records and `11 ms`, and the election counts its votes once while each voter holds only its own block. A 1,024-voter election runs in `15 s` in one process, and a voter's store holds 37 records whatever the size of the electorate.

Over a network, one officer registers a voter in about `0.47 s` whether the network holds 4 voters or 4,096, and four officers sharing the work registered 8,192 voters in `1,389 s`. A voter waited about `2 s` to vote with up to 4,096 registered. At 8,192 the median was `4.6 s` on 19 December and `2.8 s` on 29 December, with newer code. A straight line through the joins gives a voter at a million about `3 s` to join on the risav.dev vt CLI. The canonical vt CLI's lines, from 3 and 6 voters, give five months to join and twelve days to vote. I no longer give a figure for voting at a million on the risav.dev vt CLI, because the earlier five minutes rested on the `4.6 s` I couldn't reproduce.

My inspirions team ported the checks, the counting and the indexes into the canonical vt CLI, and two trial changes there took a join at 1,000 voters from `181 s` to `24 s`. On their phones one Ed25519 check took up to `170 ms`, and officer actions spent 75 to 98% of their time in cluster consensus.

## References

- Upstream VoteTorrent: [gotchoices/votetorrent](https://github.com/gotchoices/votetorrent) / [inspirions/votetorrent](https://github.com/inspirions/votetorrent) (`feat/VoterConnectNetwork` at `a8b3835`; `feat/vote-integrity` at `d57a31a1`).
- [Collaboration Is Composition: Mealy Machines over Signed Records in Poly and Org](https://doi.org/10.5281/zenodo.24026645), preprint, 2026.
- [What Absence Costs](https://doi.org/10.5281/zenodo.24978085), preprint, 2026.
- [Towards A Compositional Data Architecture](https://risav.dev/databases), part 1; [Pens Without Erasers](https://risav.dev/pens), part 2; [Tables in Ink, Data in Tiles](https://risav.dev/db), part 3.
- [Specs as Laws](https://risav.dev/specs-as-laws), risav.dev.
- Head-to-head benchmark reports (16 Dec 2026): `vt-cli-benchmark-2026-12-16.pdf` and `vt-cli-benchmark-after-2026-12-16.pdf`.
- [What changed in the risav.dev vt CLI: code, protocol and schema](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/blog/vt-changes-2026-12-19.pdf) (19 Dec 2026).
