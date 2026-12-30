# Officers pass records on for each other: what it changes (30 December 2026)

*Why this exists: `2026-12-30-voting-wait-traced.md` found that the founding officer, who handed every
record to every other officer in turn, set how fast everyone could join and vote. ADR-0010 (amendment
of 2026-12-30) has officers share that work.*

- **Before** is `af2ee37`, with the newer bench script and relay copied in. **After** is this change.
- Each officer and keyholder ran in its own process, voters came online at about 5.7 a second, and
  every run ended with all officers holding the same shared records.

## With a network between them

Sixteen officers. The relay held each record, and each answer to a send, for 25 ms, so a send took
50 ms there and back.

| | Before | After |
| --- | ---: | ---: |
| Median wait for a vote | 9.50 s | 4.83 s |
| 95th percentile | 15.57 s | 6.09 s |
| Longest | 16.89 s | 7.69 s |
| Joining, eight at once | 1,066 ms a voter | 293 ms a voter |
| Votes cast and counted | 251 | 256 |

The joining figures are for the last window of each run.

## With no delay

| Officers | | Votes | Median wait | 95th percentile |
| ---: | --- | ---: | ---: | ---: |
| 16 | before | 256 | 2.87 s | 3.39 s |
| 16 | after | 256 | 2.77 s | 3.37 s |
| 32 | before | 128 | 3.01 s | 3.79 s |
| 32 | after | 131 | 2.93 s | 3.58 s |

## The founding officer's work

Processor time for one voter who joins, and for one vote. "Others" is the average of the other
officers, and "busiest" the most any of them used.

| | Founder, join | Others | Busiest | Founder, vote | Others | Busiest |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 16 officers, before | 19.6 ms | 11.1 ms | 12.5 ms | 10.9 ms | 4.8 ms | 5.1 ms |
| 16 officers, after | 15.8 ms | 12.9 ms | 16.0 ms | 7.4 ms | 4.9 ms | 5.1 ms |
| 32 officers, before | 24.6 ms | 14.4 ms | 15.7 ms | 14.8 ms | 8.4 ms | 10.2 ms |
| 32 officers, after | 16.5 ms | 16.0 ms | 18.8 ms | 10.7 ms | 8.5 ms | 10.7 ms |

For joining, the founder's work grew by 5.0 ms from 16 officers to 32 before, and by 0.7 ms now. A
vote costs more here than in the longer runs of the other note, as these include each process's idle
work over few votes. The founder still hands every vote to both keyholders.

## What this says about a million voters

Straight lines from these runs, not measurements. A hundred officers have not been run.

| | 16 officers | 100 officers |
| --- | ---: | ---: |
| All of them joining, with the busiest officer always at work | about 5 hours, was 6 | about 5 hours, was 17 |
| All of them voting, with the busiest officer always at work | about 1.5 hours, was 2 | about 1.5 hours, was 7 |

Joining takes the busiest officer's 16 ms or so a voter. Voting takes the founder's 7.9 ms a vote from
the other note, less the third this change took off it. The number of officers hardly matters now, as
each hands records to at most five others. What is left is that every officer checks every record, so
more officers still do not make it faster. Memory is unchanged as a limit: 40 to 50 GB an officer.

## Limits

- One run of each, on four cores shared by up to 35 processes, with 251 to 256 votes for 16 officers.
- **The 32-officer runs are short.** Registration closed at 192 and 193 voters, and about 60 voters in
  each run, before and after alike, were left with too few others to pool with.
- **A voter took about 0.9 s to join with 32 officers**, before and after. Nearly all of it is the
  voter's own peer checking the network's setup, and the bench runs every voter in one process. It was
  about 0.2 s with 16 officers, so it grows faster than their number. Traced and
  fixed since: `2026-12-30-joining-with-many-officers.md`.
- With 25 ms each way the wait is still 2 s longer than with none, as a vote takes many round trips.

## Running it

From `apps/vt`, with `N` officers and `L` milliseconds of lead (200,000 for 16, 330,000 for 16 with a
delay, 320,000 for 32), pacing groups at `700 × N` milliseconds:

```bash
npx tsx scripts/network-bench.ts --mode inproc --officer-procs --keyholder-procs --offline --vote --budget-mb 13500 --parallel 8 --officers N --max 256 --votes 256 --vote-lead-ms L --every-ms $((700 * N)) --every 128 --delay-ms 25
```
