<!-- The whole post: the live article with its added sections before the Conclusion and the sentences appended to it. Cover: img/vt-cover.png (1600 x 840). Three body images already point at their Hashnode uploads; img/vt-stacks.png is new and needs uploading, as does the cover. Charts are made by charts.py. -->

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

*One run per cell ($n=1$); treat differences under \~20% as noise. Upstream "before" spawned a new Node process per call (\~1.7 s CLI startup); "after" and risav.dev vt called the CLI in-process. Upstream "after" ran commit* `084749ab` *plus* `perf/vt-lessons` *(thin client, incremental officer sync, in-process bench caller); risav.dev vt numbers are from the morning run.*

A few numbers from that sweep stand out:

- The "160x" figure is a single-hop micro-benchmark comparing one 1 KB message send over an in-process hub (`0.0043 ms`) against libp2p (`0.69 ms`), with no election work involved.
- On active work time, risav.dev vt is 7–9× faster after upstream's fixes, down from 14–17× before upstream cut its 1.7 s per-call process start.
- On the closest like-for-like networked step (pool send), upstream is 2–3× slower inside the daemon: `4.9–5.9 s` after fixes against risav.dev vt's `2.1–2.7 s` (median). Profiling showed a fixed \~2.0 s waste at the end of every upstream send where the agent waits for an open long poll to time out after commit.
- Both implementations slow down as elections grow. In upstream's 12-voter run, voter ceremonies still climb from `28 s` for the first joiner to `49–51 s` for the last two, and incremental officer sync spends 92–95% of its time in cohort writes rather than reads. In risav.dev vt, ceremonies climb from `0.67 s` to `2.19 s` at 12 voters because `admit()` sends the entire shared log to each new joiner, making total work roughly quadratic in voter count.

### 2\. `risav.dev vt CLI` internal stacks (15 December 2026, default vs. Sereus bridge)

Everything above the storage and courier boxes is identical code. Comparing the default stack (SQLite + loopback TCP relay) against the bridge stack (Quereus + libp2p) isolates the box overhead:

| Measurement | Default stack | Bridge (Sereus) stack | Difference |
| --- | --- | --- | --- |
| Daemon election wall (`pooled`, 99 steps) | 671.8 s | 673.8 s | +2.0 s (+0.3%, hidden by \~670 s wait floor) |
| In-process election, median `run()` (66 steps) | 0.83 s memory, 0.82 s SQLite | 1.38 s | +66% (\~1.7× per step) |
| Slowest verb group, DKG | 346–349 ms | 554 ms | \~1.6× |
| Approve steps | 83–85 ms | 152 ms | \~1.8× |
| Register steps | 54 ms | 103 ms | \~1.9× |
| Courier send, 1 KB, sequential | 0.0043 ms (in-process hub) | 0.69 ms (libp2p) | \~160× per hop |
| End to end through CLI (with \~0.5 s `tsx` start) | 2.2 s | 3.0 s | +0.8 s |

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
| `PenLog.of` over 8,000 records | 2,270 ms (14 Dec) | \~1 ms (0.74–1.32 ms, 15 Dec) |
| `PenLog.asOf` over 8,000 records | 470 ms | 0.7 ms |
| Storage `log()` over 8,000 records (200 B bodies) | \~1,950 ms (both boxes) | 11 ms (memory), 9 ms (SQLite) |
| Storage `view()` over 8,000 records | \~1,930 ms (both boxes) | 11 ms (memory), 8 ms (SQLite) |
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
| ---: | ---: | ---: | ---: | ---: |
| 3 | 60 | 0.85 | 0.35 | 2.4× |
| 16 | 138 | 2.89 | 0.68 | 4.3× |
| 32 | 234 | 7.25 | 1.21 | 6.0× |
| 64 | 426 | 22.75 | 2.34 | 9.7× |
| 128 | 810 | 90.21 | 4.98 | 18.1× |
| 256 | 1,578 | 420.20 | 12.28 | 34.2× |

![risav.dev vt CLI, whole election in one process, before and after the fix, 3 to 256 voters on log scales](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/393f4497-da15-4213-af43-b31d8f16fb06.png)

The before column runs 6 to 15% faster on this laptop than the reviewer's Mac did in section 3, so the two machines agree on the shape. From 16 voters on, each doubling of voters costs 1.8 to 2.5 times after the change, against 2.5 to 4.7 times before. The curve keeps a quadratic term, because every voter's records reach every party. Each size has one refused step, the script's own probe of a keyholder releasing before polls close.

## What the canonical vt CLI took from the comparison

I asked my inspirions team to take the 16 December findings back to the canonical vt CLI. Their afternoon rerun, on the same Mac and script, carries three changes. The CLI loads daemon and run code only when a command needs them, so `vt --help` went from 1.75 s to 0.05 s, and a call to a running daemon loads 18 modules where it loaded 5,801. Officer peer-sync keeps a cursor per staging table and reads only new rows, with a full re-read every eighth sync as a safety net. And the bench calls their CLI inside its own process, as it already called ours.

The median call fell from 2.0–2.2 s to 0.30–0.36 s. Summed call time fell from 240, 412 and 865 s to 126, 223 and 444 s at 3, 6 and 12 voters, and the pool phase from 26, 53 and 110 s to 5.9, 6.7 and 10.8 s. Whole-election time stayed at 748, 1,022 and 1,565 s, because both CLIs wait on the same scripted windows.

![Summed call time and pool phase at 3, 6 and 12 voters: canonical vt CLI before and after, against risav.dev vt CLI default](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/d34c69a7-715b-4f49-93d9-652f9bf97bcd.png)

![Mean voter ceremony and pool send inside the daemon at 3, 6 and 12 voters: canonical vt CLI before and after, against risav.dev vt CLI default](https://cdn.hashnode.com/uploads/covers/5e12c7f4490269cb3022a50c/bcf63dc1-b2f7-4601-9c18-f0b9f77d2c89.png)

Their profile also shows where the remaining time goes. Officer sync spends 92 to 95% of its time on cohort writes, each of which waits on every cohort member, and at 12 voters the last joiners' ceremonies take about twice as long as the first (49 to 51 s against 28 s). One approve makes about nine commits at about 0.25 s each, and agreement is paid on every write whether or not the write could conflict. The team's audit lists five writes that could move off agreement, the smallest being a shared ID counter at about three commits per approve. It keeps agreement for one vote per registrant, decision changes, the keyholder set and election key, and tally and certification. Those are the facts this post puts behind seals.

## A note on the pool send figures

Voters refused at join never reached the pool. In the 16 December sweep, risav.dev vt CLI's pool send therefore came from 3, 5 and 9 senders at 3, 6 and 12 voters, against VoteTorrent's 3, 6 and 12. At 3 voters, where both sides had every sender, the medians inside the daemon were 2.09 s for risav.dev vt CLI, and 4.27 s for VoteTorrent before its changes and 4.90 s after.

## The bridge stack at scale

Section 2 measured the bridge at 3 voters, where the scripted clock hides it, and on a 66-step script, where 1.7 times per step looks like a constant. Running the widened script from section 3 on both stacks told a different story. On one laptop on 17 December, the bridge took 0.81 s at 3 voters and 104.50 s at 256, against 0.36 s and 12.27 s on the default stack.

Timing every storage call put nearly all of that in appends. Every record lands in every party's store, so the number of appends grows with the square of the voters on both stacks: 16,488 at 64 voters, 57,800 at 128 and 215,688 at 256. A memory append on the default costs about 0.003 ms, small enough to hide that term. A bridge append cost about 0.4 ms at every size, because it looked up the record's id with a `select` before each insert, and Quereus planned both statements from their SQL text on every call.

The bridge box keeps the set of ids it has written, including those replayed from its SQLite file, so a new id goes straight to the insert. An id it has seen reads its row as before, to answer `held` or `id-held`. The insert and the lookup are prepared once per box. On the same script the bridge takes 0.46 s at 3 voters and 21.21 s at 256, against 0.35 s and 12.40 s on the default, and an append costs about 0.04 ms. What remains at 256 voters is almost all Quereus inserts.

![risav.dev vt CLI default and Sereus bridge stacks, whole election in one process, 3 to 256 voters on log scales, the bridge before and after its append fix](img/vt-stacks.png)

## One SQLite seam behind the bridge stack

The bridge stack keeps a local SQLite mirror under Quereus. It opens through `openSqliteMirror` in `boxes/sqlite.ts`, beside the default stack's SQLite box, and prepares its statements through the same `penGuard`. `bridge/quereus-storage.ts` does not import `better-sqlite3` itself, so every SQLite file in risav.dev vt CLI is opened in that one module.


## Joins that stay flat (17 December 2026)

A joining voter used to be sent every shared record the officer held, and the officer pushed every later record to every member. At 64 voters, 12,288 of the 14,656 records in the voters' stores were other voters' registration requests and the officers' decisions on them. No voter view reads those records, and each join carried more of them than the one before.

Each party now receives what its own views read, plus the records its door needs to check them:

- Officers, and any party that joins with `--audit true`, receive every shared record.
- A voter receives the public records and its own registration paperwork. When another registrant's device signed a record the voter receives, that registrant's paperwork arrives first, because the door checks the device's signature against it.
- Keyholders and time-stamping authorities receive no registration paperwork.

Every record that arrives passes the door as before. The rule that decides who receives a record reads only records and grows with the sender's log, so it needs no coordination.

A voter that asks again for missing records sends a summary by id range, a count and a digest for each range, and the officer resends only the ranges that differ. In a test where a joiner lost 66 of 322 records, it was resent 129 instead of 322.

The door's signature check runs on Node's OpenSSL, at 89 µs per record against 990 µs on the noble library. OpenSSL checks Ed25519 by RFC 8032, which is stricter than the ZIP 215 rule noble uses, so every signature OpenSSL accepts, noble accepts too. A law test checks both directions on honest and tampered signatures.

One join at 64 voters, with in-process daemons over one hub:

| | Before | After |
| --- | ---: | ---: |
| Records sent | 647 | 17 |
| Transfer | 9.2 ms | 3.8 ms |
| Door checks | 8.0 ms | 0.4 ms |
| Join verb | 165 ms | 11 ms |

These daemons share one process and its signature cache, and the hub is in memory, so the figures leave out connection setup. On a real network, setup is likely most of a join's time.

## Toward millions of voters (17 December 2026)

Our elections need millions of participants, so we ran the whole election with the widened script at 256, 512 and 1,024 voters. With joins flat, two costs grew with the electorate.

Every read that needed the count counted from the start. Publishing, certifying and reading results each opened every vote again with the released election key, and found each block's time-stamps with a pass over the whole log. At 1,024 voters one publish took 3.9 s, about 3.8 ms per voter.

Every voter also held every vote block. A block holds up to sixteen votes, so a voter's store grew by one block for every sixteen voters, about 62,500 blocks per voter at a million.

We changed both:

- **Count once.** A block's votes are opened once, and every later read reuses them. The reuse is keyed on a digest of the election secret, the votes, the election and the ballot, so a reused answer is exactly what opening again would give. A tally reads all block time-stamps in one pass. Opening a vote does its curve step on OpenSSL, 313 µs against 1.85 ms, and any key or point OpenSSL refuses goes to the original code unchanged.
- **Voter blocks.** A voter receives its own vote block, its consent and the time-stamps on its block, and no other voter's. Its results read recounts, as the canonical CLI's does, so it first fetches the election's blocks, consents and time-stamps from an officer, and each one passes its door. The officer answers only the party it admitted that member from, and a member that already holds the whole set is sent only a count and a digest. Keyholders and time-stamping authorities receive every block, because they check and stamp them.

Whole election in one Node process, in-memory storage, the same laptop, one run per size:

| Voters | Before (s) | After (s) | A voter's store (records) |
| ---: | ---: | ---: | ---: |
| 256 | 7.7 | 2.4 | 52 → 37 |
| 512 | 16.2 | 5.1 | 68 → 37 |
| 1,024 | 38.2 | 15.0 | 100 → 37 |

The before column includes the join changes above. At 256 voters the run took 12.28 s without them and 2.4 s with both. One publish went from 967 ms to 10.5 ms at 256 voters and from 3,887 ms to 29 ms at 1,024. A voter's store holds the same 37 records at every size, and a voter that never reads results never holds another voter's block.

Two costs grow with the electorate after this. Approving a voter reads the log for that voter's paperwork, at 1.0 ms per call at 256 voters and 3.3 ms at 1,024; indexed reads fix that. And one officer peer relays every record to every member, which a tree of peers has to replace at a million members. Optimystic's cohorts are built for that.

## How many nodes one laptop simulates (17 December 2026)

Our elections need millions of participants, and a simulation is where we find what breaks before an election does. So we measured how many voters one laptop with 32 GB holds, in one process and over a network.

**In one process.** The whole widened election, every party in one Node process with in-memory storage:

| Voters | Time | Live heap | Resident memory |
| ---: | ---: | ---: | ---: |
| 512 | 5 s | 67 MB | 0.3 GB |
| 1,024 | 14 s | 111 MB | 0.4 GB |
| 2,048 | 44 s | 349 MB | 0.6 GB |
| 4,096 | 179 s | 599 MB | 1.3 GB |
| 8,192 | 861 s | 1.97 GB | 3.8 GB |

Every size counted every vote. A voter costs 150 to 250 KB. Between heap snapshots at 256 and 512 voters, 53% of the growth is strings, 28% arrays and 13% plain objects: the records themselves, about 600 bytes each as JSON. The simulation keeps two copies of each party's log, its store and a working copy, and 80% of all records are the voters' own, because every simulated phone lives in the one process. The officer holds about three records per voter. Time sets the limit here, not memory: each doubling costs four to five times more.

**Over a network.** Each voter is a daemon with its own SQLite store, and every daemon reaches the others through our relay over TCP. Each voter joins, registers, runs the association ceremony and is approved. A daemon in its own process takes about 300 MB, mostly Node itself, so a laptop holds a few dozen. Daemons that share one process take about 2 MB each, and 500 voters were online at once in 1.2 GB.

Memory was not the limit there either. A join took 0.45 s with one voter and about 4 s with 470 online. A profile of one join at 256 voters showed where the time went: 1.7 s of 2.2 s was the officer's replicator. After every write it went through every member it had ever admitted and filtered the whole log for each one, so the cost of a join grew with the square of the network. The officer's sync did the same for each association request, the registrations list checked every request for every row, and every read of the store parsed every SQLite row again.

We changed all four:

- **The store reads its table once.** It keeps the log beside the table as it appends, and hands out the same frozen records until the next write.
- **Sync and the list read an index.** One pass over the log gives each request's decision, each association's latest step and each challenge's answer.
- **The replicator hands what is new.** It keeps an interest index that grows with the log. A member that holds everything its interest names is checked against the records new since the last push, plus those a grown entitlement reaches, such as a new name it goes by or a new signer of its blocks. A law checks that this hands each party exactly its interest in the whole log, for any split of the log into batches.
- **An unreachable member waits.** The officer tries a member it cannot reach again after a second, doubling to a minute, rather than on every push.

Milliseconds per join with voters going offline once registered, each figure the average over the window that ends at that size:

| Voters | Before | After |
| ---: | ---: | ---: |
| 64 | 557 | 447 |
| 128 | 739 | 845 |
| 256 | 1,767 | 717 |
| 512 | | 598 |
| 768 | | 877 |

The before run has the store and index changes already, so the difference is the replicator's. The laptop was running other work during both runs, and a window can be off by a third, as at 128.

A join now costs about 0.6 ms more for each voter already in the network. At a million voters that adds up to minutes per join, so the officer's sync and approval go to indexes that grow as records arrive, as the replicator's did, and a push stops walking every member.

## Officers that share the work (18 December 2026)

With joins flat, the officer's side of each new voter grew with the network: about 0.6 ms more for each voter already in it, and 770 ms a join at 2,048 voters. A profile of the officer put the growth in reads that went over the whole log. Its sync listed every request to find the unanswered ones, approval scanned the log for one voter's paperwork, and each arrival rebuilt the door's account of what the store holds.

Those reads now use indexes that grow as records arrive:

- **A ceremony index per peer.** It keeps each request's decision, each association's latest step, each challenge and its answer, and the key each request carries. Sync, the registrations list and approval read it. A law test checks that it gives the same answers as a pass over the log, for any order of the same records.
- **One log per door.** The store tells its readers what it added, so the arrival door, the officer's sync and the verbs that read the held log advance one copy instead of reading the store again.
- **Records by concept.** The log keeps an index by concept, and 84 reads that filtered the whole log for one kind of record use it.

One officer, one voter at a time, voters going offline once registered, each figure the average over the window that ends at that size:

| Voters | ms a join |
| ---: | ---: |
| 4 | 422 |
| 1,024 | 466 |
| 2,048 | 443 |
| 4,096 | 472 |

A join now takes about the same time at 4 voters as at 4,096. The officer's processor is busy for about 80 ms of it, and the rest is the two daemons waiting for each other's messages. The officer's process grew from 310 MB to 487 MB over the run, about 43 KB a voter, which would come to about 43 GB at a million.

One officer handles one voter's paperwork at a time, so a network that registers millions has several. Each officer mints its own voter code and reads the requests sealed to its own intake key, and every officer holds every shared record. Our first run with four officers, each in its own process and eight voters joining at once, was slower than one officer and stopped past 500 voters. We found and fixed six faults:

- An officer's door did not know the other officers' voters by the key their requests carry, so their paperwork waited at the door and every arrival checked the whole wait again. A request sealed to another officer's key is now known by its key; one sealed to the officer's own key waits for its sync, as the canonical CLI reads it.
- Two officers waited on each other. An officer passes a voter's records on before it acknowledges them, and each treated the other as a voter, until the relay gave up after ten seconds. The courier now says who sent a record, and an officer waits only on a voter's records.
- A send that failed was tried again only when the sender wrote something else. The replicator now tries again when the wait is over.
- A record that arrived before the record naming its author was refused for good. With several senders that happens during setup, when an officer's acceptance arrives before the founder's invitation does. Such a record now waits for its author's key and passes every check when the key arrives.
- The door's account of what it holds was rebuilt from the whole log whenever a record arrived out of order, and with four senders most do. Order matters there only when two records give the same name a key, so a record that keys only new names is taken in any order.
- An officer acknowledged a join request only after sending the joiner every record its interest names. A transfer longer than the relay's ten seconds read as unreachable although the voter was admitted. The request is now acknowledged on arrival, and the joiner waits for the answer under its own deadline.

Four officers, eight voters joining at once, each figure the average over the window that ends at that size:

| Voters | ms a voter |
| ---: | ---: |
| 256 | 143 |
| 1,024 | 196 |
| 2,048 | 269 |
| 3,072 | 304 |
| 3,584 | 430 |
| 4,096 | 333 |

Before the fixes the same run took 2,240 ms a voter at 256 voters. The four officers registered 4,096 voters in 1,111 s, about 3.7 a second, where one officer working one voter at a time manages about 2.2. Each voter's own path takes about 2.7 s with eight in flight. The officer's sync is the cost that grows, from 0.8 s a call early on to 1.3 s at 4,096 voters, and each officer's process held 510 MB at the end. Other builds were running on the laptop during some windows, which is why 3,584 voters came out slower than 4,096.

## Two more faults, and a flat line for four officers (18 December 2026)

The four-officer run above slowed from 143 ms a voter at 256 voters to 333 ms at 4,096, and now and then a voter waited a full minute for a challenge that never came. Two more faults explained both.

- **Two syncs at once.** An officer with two voters in flight ran two syncs together. One took a voter's registration request from the mailbox while the other, holding the same voter's association request, read the index before the first had stored the voter's key, and refused the request for good. A peer's syncs now run one at a time, which also stops one sync from dropping the records another left waiting.
- **The last record of each turn.** The door tells the code that keeps its account of the log about each record it adds, at that code's next check. The last record of every turn went untold, so the next turn found the log one record longer than its account and rebuilt the account from the whole log, a few times for every voter. On four officers to 2,048 voters that was 121 s of the 280 s they were busy. The door now reports that record as the turn ends, and each daemon builds its account once.

Four officers, eight voters joining at once, each officer in its own process, each figure the average over the window that ends at that size:

| Voters | ms a voter |
| ---: | ---: |
| 512 | 151 |
| 1,024 | 153 |
| 2,048 | 149 |
| 3,072 | 156 |
| 4,096 | 162 |

The four officers registered 4,096 voters in 710 s, about 5.8 a second. The officers' processors are idle most of the run, so each voter's path is mostly the daemons waiting on one another's messages.

## How long a voter waits to vote (18 December 2026)

What a voter feels is the wait to join and the wait to vote. Officers run storage nodes of their own, so an officer's memory is a separate question.

The network bench now runs a vote. Two keyholders make the election key before voters join. Once voting opens, each registered voter's daemon comes back online, casts and sends, four at a time through each officer, because a pool needs three voters to form a block. A voter's wait runs from coming online to its vote being sent. One second of it is the quiet a pool waits for before it closes, so the voters who send together land in one block.

| Registered voters | Voted | Median wait | 95th percentile | Longest | Not sent |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 128 | 128 | 2.0 s | 2.6 s | 2.8 s | 0 |
| 1,024 | 128 | 2.1 s | 3.3 s | 3.7 s | 0 |
| 1,024 | 385 | 1.8 s | 5.6 s | 7.7 s | 0 |

The 1,024-voter run shared the laptop with other builds, which put the load average near 50 at times. That shows in the 95th percentile, and the median held at about two seconds. Past 385 votes in that run, one voter's probe of its officer's rendezvous went unanswered within the five seconds the bench gave it, and a vote in its pool was not sent. A phone gives the probe twenty seconds, upstream's default, and the bench now does too. The officers were idle 97% of the time while voters voted. Nothing a returning voter takes in grows with the electorate: it receives the election's public records, its own paperwork and the paperwork of the voters in its pool.

The vote runs found one fault. A pool request starts its wait before its send, and on a loaded machine a send took longer than the wait. The wait then rejected the answer before anything awaited it, and the unhandled rejection ended the process, which in the bench held every voter's daemon. The rejection is now handled where it is made and reaches the voter as an unanswered request, and a voter whose vote is not sent sends it again with the next group, since the vote stays saved on the phone.

## The same waits in the canonical vt CLI (19 December 2026)

My inspirions team is bringing these fixes to the canonical vt CLI. To set its waits beside mine, I ran the canonical CLI on the same laptop with its own election runner, `vt run election`, on its own loopback relay. It ran from the team's `perf/vt-lessons` branch, which carries their 16 December speedups. A voter's join wait runs from its join call to its being associated and eligible. A vote runs from its cast to its send's answer, with the voter's daemon already online. Each figure is the median over the election's voters, with the range beside it.

| Voters | Canonical join | Canonical vote |
| ---: | ---: | ---: |
| 3 | 26.6 s (21.4 to 26.9 s) | 20.6 s (20.4 to 20.7 s) |
| 6 | 66.0 s (14.6 to 87.7 s) | 23.8 s (23.7 to 24.1 s) |

On the risav.dev vt CLI on the same laptop, a join took 0.42 to 0.47 s from 1 voter to 4,096, and a vote 2.0 s at 128 registered voters and 2.1 s at 1,024. That vote time includes starting the voter's daemon.

Between 3 and 6 voters, each voter added about 13 s to a canonical join and about 1 s to a canonical vote. A straight line through those two sizes reaches about five months to join and twelve days to vote at a million voters. Two sizes make a thin base for a line that long, so those two figures show the direction more than the size. The runner takes at most nine voters.

![Median wait to join and to vote, 1 to 1,000,000 voters: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI measured from 1 to 4,096, each extended as a dashed line](img/vt-waits-canon.png)

I also ran the canonical CLI through relay.sereus.org, which is about 280 ms from this laptop. Its keyholders took 94 and 121 s to join, against about 3 s on the local relay, and creating the election took 205 s against 3.4 s. The three voters' joins were refused after six to seven minutes, each voter failing to catch up from the other peers within the runner's time limits, so the election missed its voting window. A 1 MiB transfer between two of my own nodes through the same relay arrived whole, so the relay carries the data. What costs is the round trip: every write that waits for agreement pays the distance to the relay several times. A phone far from its relay pays the same.

## Voting at 4,096 and 8,192 voters (19 December 2026)

I ran the same voting test at 4,096 and 8,192 registered voters on a quiet laptop. The voters register and go offline. When voting opens, they come back four at a time for each of four officers, cast and send. At 4,096 voters every vote was sent, none needed a second try, and the median wait was 2.3 s; by window the 95th percentile ran from 3.3 to 8.5 s, and the longest wait was 14.6 s. At 8,192 I stopped the run after 5,121 votes so the canonical CLI's nine-voter run could go first. Over those votes the median wait was 4.6 s and the longest 51 s, and none failed.

| Registered voters | Median wait to vote |
| ---: | ---: |
| 128 | 2.0 s |
| 1,024 | 2.1 s |
| 4,096 | 2.3 s |
| 8,192 (first 5,121 votes) | 4.6 s |

The wait stayed flat up to 4,096 voters and then grew, so something in voting grows with the votes already cast. A straight line through these four sizes gives a voter at a million about five minutes. A straight line through the canonical CLI's two sizes gives twelve days. Joining held its shape: the officers took in all 8,192 voters at a steady 0.16 to 0.18 s each, eight joins at a time.

![Median wait to join and to vote, 1 to 1,000,000 voters: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI's joins from 1 to 4,096 and its votes from 128 to 8,192, each extended as a dashed straight line](img/vt-waits-8192.png)

## What changed in the code, the protocol and the schema (19 December 2026)

I wrote up every change behind these numbers for my inspirions team, who are carrying them into the canonical vt CLI: [What changed in the risav.dev vt CLI: code, protocol and schema](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/blog/vt-changes-2026-12-19.pdf). In the code, each whole-log read on a join's path works from an index kept up to date as records arrive, and signatures are checked on Node's OpenSSL. On the wire, each peer receives what its own views read, a join's answer carries a count and digest the joiner checks, and every officer takes intake for the voters it admits. Three record shapes changed: the registrant, the cadre's member file and the voter code. No SQL table changed, and every record goes through the door as before.

## Conclusion

Dropping cluster-wide consensus on ordinary log appends cuts out the heaviest coordination overhead in the election flow: active call time on the 16 December sweep dropped from `240.3–864.7 s` (and `125.5–444.3 s` after upstream's fixes) down to `17.4–50.1 s` on risav.dev vt, pool send inside the daemon fell from `4.9–5.9 s` to `2.1–2.7 s` (median), `PenLog.of` over 8,000 records fell from `2,270 ms` to about `1 ms`, and `PenLog.asOf` dropped from `470 ms` to `0.7 ms`.

*Collaboration Is Composition* gives the composable Mealy-machine and bisimulation model that lets peers exchange signed records over mailboxes and swap implementations or storage boxes without breaking behavior, while *What Absence Costs*, grounded in CALMness, separates monotone existence facts (which converge locally by set union without agreement rounds) from non-monotone absence and quorum facts (closing windows, enforcing one vote per registrant, and releasing threshold keys), which earn explicit seals and scoped coordination instead of paying a global consensus tax on every write.

The lost voters came from a join that checked its anchor before the transfer had finished. After the fix, a join arrives in bundles checked against a count and digest, arrivals pass the door as batches with the same per-record checks, and on one laptop the widened 256-voter election went from `420.20 s` to `12.28 s`, with each doubling of voters costing 1.8 to 2.5 times instead of 2.5 to 4.7. On the canonical vt CLI, our inspirions team's audit keeps agreement for those same facts and lists the writes that could leave it. On the bridge stack, skipping a lookup per append and preparing its statements brought the 256-voter run from `104.50 s` to `21.21 s`, against `12.40 s` on the default.

Two more changes came out of the comparison. Each party receives what its own views read, which keeps a join at 64 voters to 17 records and `11 ms`, and the election counts its votes once while each voter holds only its own block. On one laptop a 1,024-voter election runs in `15 s` in one process, and a voter's store holds 37 records whatever the size of the electorate.

On one laptop the simulation holds an 8,192-voter election in one process, and 500 networked daemons online at once in 1.2 GB. Profiling a join found the officer filtering its whole log for every member on every write. Handing each member only what is new took a join at 256 voters from `1.77 s` to `0.72 s`.

One officer now registers a voter in about 0.47 s whether the network holds 4 voters or 4,096. Four officers sharing the work registered 4,096 voters on one laptop in 18.5 minutes.

Two more fixes made that line flat: four officers held about 0.16 s a voter from 512 voters to 4,096 and registered all of them in under 12 minutes.

A voter waits about two seconds from coming online to its vote being sent, with 128 voters registered and with 1,024.

On the same laptop the canonical vt CLI made a voter wait 26.6 s to join and 20.6 s to vote at 3 voters, and 66.0 s and 23.8 s at 6; the fixes in this post are the ones my inspirions team is carrying across.

At a million voters, straight lines through what I measured give a voter about 3 s to join and five minutes to vote on the risav.dev vt CLI, against five months and twelve days on the canonical vt CLI.

## References

- Upstream VoteTorrent: [gotchoices/votetorrent](https://github.com/gotchoices/votetorrent) / [inspirions/votetorrent](https://github.com/inspirions/votetorrent) (`feat/VoterConnectNetwork` at `a8b3835`; `feat/vote-integrity` at `d57a31a1`).
- [Collaboration Is Composition: Mealy Machines over Signed Records in Poly and Org](https://doi.org/10.5281/zenodo.24026645), preprint, 2026.
- [What Absence Costs](https://doi.org/10.5281/zenodo.24978085), preprint, 2026.
- [Towards A Compositional Data Architecture](https://risav.dev/databases), part 1; [Pens Without Erasers](https://risav.dev/pens), part 2; [Tables in Ink, Data in Tiles](https://risav.dev/db), part 3.
- [Specs as Laws](https://risav.dev/specs-as-laws), risav.dev.
- Head-to-head benchmark reports (16 Dec 2026): `vt-cli-benchmark-2026-12-16.pdf` and `vt-cli-benchmark-after-2026-12-16.pdf`.
- Code, protocol and schema changes (19 Dec 2026): `vt-changes-2026-12-19.pdf`.
