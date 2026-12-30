# Why joining slowed as officers were added (30 December 2026)

*Why this exists: `2026-12-30-officers-passing-records-on.md` ended with a voter taking about 0.9 s to
join with 32 officers against 0.2 s with 16, untraced.*

The work was on the voter's own device, which checks the network's setup records as it joins. Three
causes, all fixed.

- **The joiner did not know the keys that invitations carry.** It set aside every officer's acceptance
  as written by an unknown author. The change that seats an officer waits for that acceptance, so all
  of them waited until the join was over, and were then checked a second time by the arrival door.
- **Each arriving record had every waiting record checked again.** A generation of officers has one
  stamp, so its records arrive in no useful order, and most wait for one other record. A record that
  waits for one it names is now checked again only once that one is held.
- **Each of those checks read every record held** to find a generation's officers. It now reads an index.

A voter also sent the officer back everything it had just received, at its first push. It no longer does.

## One voter joining

The founder only, with the other officers offline once seated, in one process:

| Officers | Setup records | Before | After |
| ---: | ---: | ---: | ---: |
| 32 | 765 | 0.53 s | 0.10 s |
| 64 | 2,541 | 3.6 s | 0.35 s |
| 100 | 5,763 | not run | 0.8 to 0.9 s |

## 256 voters joining, eight at once

Each officer in its own process, and every voter in one:

| Officers | Before | After |
| ---: | ---: | ---: |
| 16 | 230 ms a voter | 122 ms a voter |
| 32 | 802 ms a voter | 197 ms a voter |

All officers ended with the same shared records in every run.

## What is left

**The setup records themselves grow with the square of the officers.** Adding an officer writes the
whole administration again, one record for each officer in it, and the bench adds them one at a time:
5,763 records for 100 officers. A joiner reads all of them, about 0.15 ms each. Seating several officers in one
change would write far fewer. A phone is slower than the machine measured here.

## Limits

One run of each on four cores. Every voter shares one process, so part of the time a voter takes with
eight joining at once is waiting for the others.

## Running it

```bash
npx tsx scripts/network-bench.ts --mode inproc --officers-away --offline --officers 64 --max 5 --budget-mb 13500
npx tsx scripts/network-bench.ts --mode inproc --officer-procs --offline --budget-mb 13500 --parallel 8 --officers 32 --max 256 --every 128
```

`VT_JOIN_TIMING=<file>` writes each join's own times, which the first table uses.
