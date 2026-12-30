# What made the wait to vote grow (30 December 2026)

*Why this exists: `2026-12-29-voting-wait.md` ends with a wait that still grew by 0.33 s over about
4,600 votes, untraced.*

The growth had two sources, and both are fixed. Looking for them also found a cost in joining that
grew with every voter.

## What was found

**Keyholders sorted everything they held each time a vote reached them.** The bench runs its two
keyholders in the same process as every voter, so voters waited behind that work, and more of it with
every vote. A peer that knows one officer checked that officer against its whole log at every push, as
a safety net. An officer paid the same cost, less often. Now each turn checks the next 256 records.
A keyholder also built a list of every voter's device again for each voter's paperwork.

**Officers read every vote again to answer one voter.** Telling a voter that its vote counts, and
finding the blocks to stamp, each read every block, consent, stamp and device held. Officers now keep
an index and judge only what is new (ADR-0005, amendment of 2026-12-30). An officer's own work, in
isolation (`scripts/counting-bench.ts`), for one more block of four votes:

| Votes held | Find blocks to stamp, before | after | Judge the block, before | after |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 | 0.7 ms | 0.02 ms | 2.4 ms | 0.02 ms |
| 4,096 | 1.8 ms | 0.02 ms | 7.6 ms | 0.01 ms |
| 16,384 | 11 ms | 0.02 ms | 42 ms | 0.01 ms |
| 65,536 | 80 ms | 0.02 ms | 258 ms | 0.01 ms |
| 262,144 | 395 ms | 0.03 ms | 1,306 ms | 0.01 ms |

An answer was also reused for five times as long as it took to work out, so a voter could wait that
long again to hear of its own vote.

**Every officer read every past approval again for each new voter.** Checking one voter's approval
read all of them, at every officer. At 2,048 voters it was about 4 ms a voter. It grew in step
with the voters, so on a straight line it reaches almost 3 s a voter at a million, at every officer.

Officers also sent each record back to the peer that had sent it. They no longer do.

## The wait, before and after

Four officers and 2,048 voters, all of whom voted. Median wait in each window:

| Votes | Before | After |
| --- | ---: | ---: |
| 129 to 256 | 2.63 s | 2.64 s |
| 257 to 512 | 2.74 s | 2.63 s |
| 513 to 768 | 2.78 s | 2.65 s |
| 769 to 1,024 | 2.82 s | 2.68 s |
| 1,025 to 1,280 | 2.91 s | 2.67 s |
| 1,281 to 1,536 | 2.83 s | 2.69 s |
| 1,537 to 1,792 | 2.90 s | 2.70 s |
| 1,793 to 2,048 | 2.96 s | 2.65 s |

Joining took 169 ms a voter before and 124 ms after. Every vote was sent and counted in both.
With the officers' index alone, the wait still grew, from 2.75 s to 2.96 s by 1,536 votes, so most of
what a voter saw came from the keyholders.

### 8,192 registered, 5,120 voted

The size published before, with four officers. The run of 29 December was on a faster laptop, so
compare the growth, not the seconds.

| Votes | 29 December | Now |
| --- | ---: | ---: |
| 513 to 1,024 | 2.68 s | 2.69 s |
| 1,025 to 2,048 | 2.79 s | 2.69 s |
| 2,049 to 3,072 | 2.80 s | 2.70 s |
| 3,073 to 4,096 | 2.92 s | 2.69 s |
| 4,097 to 5,120 | 3.01 s | 2.70 s |

Over all 5,120 the median is 2.69 s, the 95th percentile 3.22 s and the longest 3.90 s. Every vote was
sent and counted.

**Joining still crept up at this size**, from 124 ms a voter at 2,048 to 143 ms at 8,192. Part of it was
an officer building the approval index again for each approval of its own. That index is now kept, and
an officer finds a voter's request by name instead of reading them all. A second run, which only
joined voters, went from 127 ms to 135 ms. The test suite ran beside part of the first, so the two are
not a clean comparison. The rest has not been traced.
## Sixteen officers

Each officer and keyholder in its own process, voters coming online at one rate in both runs, about
5.7 votes a second:

| Officers | Voted | Median | 95th percentile | Longest | Joining |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 4 | 960 | 2.66 s | 3.19 s | 3.79 s | 124 ms a voter |
| 16 | 932 | 2.76 s | 3.35 s | 3.72 s | 244 ms a voter |

Neither grew with the votes. Every vote was sent and counted. Eight more voters in the 16-officer run
were left with nobody to pool with, because their officers' last groups had fewer than three. Joining
is slower with sixteen officers because all sixteen check every voter on the same four cores.

**More officers do not raise the total speed.** Processor time each spent on one voter:

| | 4 officers | 16 officers |
| --- | ---: | ---: |
| An officer, for each voter who joins | 14 ms | 12 ms |
| The founding officer, for each voter who joins | 16 ms | 20 ms |
| An officer, for each vote | 3.7 ms | 3.3 ms |
| The founding officer, for each vote | 5.4 ms | 7.9 ms |

Every officer checks every voter and every vote, whoever admitted the voter. The founding officer also
passes each record on to all the others, about 0.5 ms more a voter and 0.2 ms more a vote for each
officer added. An officer's process does this on one core, so the founding officer sets the limit.

## What this says about a million voters

These are straight lines from about a thousand voters, not measurements.

| | 16 officers | 100 officers |
| --- | ---: | ---: |
| The most voters who can join, a second | about 50 | about 16 |
| All of them joining, with the founding officer always busy | about 6 hours | about 17 hours |
| The most votes a second | about 130 | about 40 |
| All of them voting, with the founding officer always busy | about 2 hours | about 7 hours |

- **The wait stays near 3 s only while voters arrive slower than that.** Faster, and a queue forms.
- **Memory comes first.** An officer's process grew by 40 to 50 KB a voter, which is 40 to 50 GB at a
  million. Node's own limit on the test machine, 8.6 GB, would be reached near 200,000 voters.
- **A log cannot pass about 16.7 million records**, the most one JavaScript `Map` holds. A voter who
  joins and votes leaves about 10.5, so that is about 1.6 million voters.
- **The founding officer sends to one peer at a time and waits for each**, and a voter's send waits
  for that round. On loopback this is a few milliseconds. With 50 ms to each of 99 others it would be
  about 5 s.
- **One keyholder that cannot keep up holds up every voter**, for the same reason. In a run where a
  bench setting made both keyholders refuse the added officers, their waiting records piled up and the
  median wait passed 30 s.

## Limits

One run of each, on a cloud machine with four cores and 16 GB, a relay on loopback, and one-second
pool windows (`send` waits ten by default, which adds about 9 s). Officers were profiled while they
ran. The before and after runs of 2,048 are directly comparable. The figures for 16 officers have no
"before".

## Running it

From `apps/vt`:

```bash
A=(--mode inproc --officer-procs --offline --vote --budget-mb 13000 --parallel 8)
npx tsx scripts/network-bench.ts "${A[@]}" --officers 4 --max 2048 --vote-lead-ms 420000 --every 256
npx tsx scripts/network-bench.ts "${A[@]}" --officers 4 --max 8192 --votes 5120 --vote-lead-ms 1260000 --every 1024
npx tsx scripts/network-bench.ts "${A[@]}" --keyholder-procs --officers 16 --max 1024 --votes 976 --vote-lead-ms 330000 --every-ms 11200 --every 256
npx tsx scripts/network-bench.ts "${A[@]}" --keyholder-procs --officers 4 --max 1024 --votes 960 --vote-lead-ms 215000 --every-ms 2800 --every 256
npx tsx scripts/counting-bench.ts 1024 4096 16384 65536 262144
```
