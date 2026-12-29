# The wait to vote, measured again (29 December 2026)

*Why this exists: the Sereus team's review of 24 December asks why voting slows down as votes are
cast. The run published on 19 December had a median wait of 4.6 s at 8,192 registered voters.*

`scripts/network-bench.ts` registers voters who then go offline. When voting opens, they come back in
groups, start a daemon, cast and send. A wait runs from coming online to the vote being sent, which
since 28 December means that an officer has confirmed holding it.

- **Before** is `9cd81fb`, with the newer bench script copied in.
- **After** is `8d5b3fc`. The door checks a vote through an index, and pools also form while voters
  keep arriving (ADR-0005, second amendment of 29 December).

## A crowd when voting opens

Four officers, one run each.

| Registered, voted | Version | Median | 95th percentile | Longest | Officers' processor time |
| --- | --- | ---: | ---: | ---: | ---: |
| 4,096, 2,048 | before | 2.82 s | 3.43 s | 4.16 s | 153 s |
| 4,096, 2,048 | after | 2.74 s | 3.32 s | 3.64 s | 57 s |
| 8,192, 5,120 | before | 3.12 s | 4.14 s | 6.10 s | 791 s |
| 8,192, 5,120 | after | 2.84 s | 3.50 s | 4.42 s | 215 s |

Median wait in each window of the 8,192 run:

| Votes | Before | After |
| --- | ---: | ---: |
| 513 to 1,024 | 2.89 s | 2.68 s |
| 1,025 to 2,048 | 3.09 s | 2.79 s |
| 2,049 to 3,072 | 3.09 s | 2.80 s |
| 3,073 to 4,096 | 3.20 s | 2.92 s |
| 4,097 to 5,120 | 3.36 s | 3.01 s |

Every vote was sent and counted.

## Voters arriving steadily

One officer, 128 voters arriving evenly over a minute, one run of "after": a median of 4.8 s, a 95th
percentile of 6.2 s, and 6.7 s at the longest.

## Reading it

- **The officers do about a quarter of the work** at 8,192 voters, and the median wait falls by 0.3 s.
- **The wait still grows as votes are cast**, by 0.33 s across the windows above, against 0.47 s
  before. What remains has not been traced.
- **The published 4.6 s did not come back.** "Before", itself newer than the published version, had a
  median of 3.1 s. What made the difference is not known.

## Limits

One laptop (Core i7-14700HX) with a relay on loopback, and one run of each. The two versions ran at
the same time, each held to three performance cores (six hardware threads), so they shared memory
bandwidth and heat. The run published on 19 December had the laptop to itself. "After" holds both
changes, so the gain is not the index's alone. The 8,192 runs stopped at 5,120 votes, where the
published one stopped at 5,121.

## Running it

From `apps/vt`, with voting opening late enough for everyone to have registered:

```bash
A=(--mode inproc --officer-procs --offline --vote --budget-mb 8000 --parallel 8)
npx tsx scripts/network-bench.ts "${A[@]}" --officers 4 --max 4096 --votes 2048 --vote-lead-ms 800000 --every 512
npx tsx scripts/network-bench.ts "${A[@]}" --officers 4 --max 8192 --votes 5120 --vote-lead-ms 1900000 --every 1024
npx tsx scripts/network-bench.ts "${A[@]}" --officers 1 --max 128 --group 128 --spread-ms 60000 --vote-lead-ms 120000
```
