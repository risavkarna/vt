# Retrospect: the bridge stack fell behind as elections grew (17 December 2026)

## What we saw

`growth-bench --stack bridge` on the widened in-process election: 0.81 s at 3 voters and 104.50 s
at 256, against 0.36 s and 12.27 s on the default stack. From 16 voters on, each doubling cost
2.1 to 3.5 times on the bridge and 1.8 to 2.5 on the default.

## Where the time went

Timing every storage call: appends are almost all of it. Every record lands in every party's
store, so the number of appends grows with the square of the voters on both stacks (16,488 at 64
voters, 57,800 at 128, 215,688 at 256). On the default a memory append costs about 0.003 ms, which
hides that term. On the bridge each append cost about 0.4 ms, flat across sizes: a `select` of the
record's id before every insert, then the insert, each passed to Quereus as SQL text it planned
again on every call.

## The fix

The Quereus box remembers the ids it wrote (replayed ones included), so a new id goes straight to
the insert; an id it has seen still reads its row to answer `held` or `id-held`, and an insert that
meets a row the box did not write falls back to that lookup. The insert and the lookup are
prepared once per box. Tests cover both new paths.

After it, on the same laptop: 0.46 s at 3 voters and 21.21 s at 256 on the bridge, against 0.35 s
and 12.40 s on the default. An append costs about 0.04 ms at 256 voters.

## Why we did not see it

Every bridge figure until now was a 3-voter daemon run, where the scripted clock hides the box,
or the 66-step in-process script, where 1.7 times per step looked like a constant. Nothing ran
the bridge at more than a handful of voters. `growth-bench` takes `--stack bridge` now.

## Plan

- The remaining gap at 256 voters (about 9 s, nearly all Quereus inserts) is the next cut:
  a batched append on the storage box, so a door batch becomes one Quereus transaction.
- A change to a storage box runs `growth-bench` on both stacks to 128 voters before it is pushed.
