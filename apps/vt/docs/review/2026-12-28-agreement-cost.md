# What agreement alone costs a write (28 December 2026)

*Why this exists: the Sereus team's review of 24 December asks how much dropping agreement saves when
indexing, crypto and filters are equal on both sides. No earlier experiment of ours isolated it.*

`scripts/agreement-bench.ts` runs four real Optimystic nodes (`@optimystic/db-p2p` 1.32.0, cohort of
four) and delays every connection between them. The nodes, connections, signed 1 KB rows and copies a
write waits for (three of four) are the same in every arm. Only the way a row is written changes:

- **shared**: Optimystic's `Diary`, one log that every writer appends to.
- **own**: one `Diary` per writer, so writers never want the same position.
- **rounds**: agreement at its least, written for this test: one round of signed promises for a
  position, then one round to store.
- **receipts**: one round to check and store, answered with signed receipts. Nothing is agreed.

Mean time for one write, in ms. Each figure is the median of three runs of ten rows a writer (eight at
300 ms).

| Round trip | Writers | receipts | rounds | own | shared |
| --- | --- | --- | --- | --- | --- |
| 50 ms | 1 | 114 | 231 | 450 | 462 |
| 50 ms | 4 | 140 | 257 | 598 | 1,325 |
| 150 ms | 1 | 315 | 627 | 1,000 | 999 |
| 150 ms | 4 | 331 | 638 | 1,168 | 2,274 |
| 300 ms | 1 | 612 | 1,222 | 1,884 | 1,883 |

Rows a second for all writers together, at 150 ms:

| Writers | receipts | rounds | own | shared |
| --- | --- | --- | --- | --- |
| 1 | 3.2 | 1.6 | 1.0 | 1.0 |
| 2 | 6.3 | 3.2 | 1.7 | 1.0 |
| 4 | 11.9 | 6.2 | 3.2 | 0.9 |

## Reading it

- **Agreement itself doubles a write.** `rounds` less `receipts` is one more exchange, 312 ms at a
  150 ms round trip.
- **Optimystic's commit costs about as much again** beyond two bare rounds, 374 ms there. This part
  could shrink without giving up agreement.
- **Contention is separate, and grows with writers.** With one writer, `shared` and `own` are equal.
  With four, `shared` takes twice as long on average, its 95th percentile is 12 s against 1.3 s, and
  adding writers adds no throughput. Two of its 120 writes gave up after ten retries.
- **Together, at four writers and 150 ms**, receipts write 13 times as many rows a second as one
  shared log: 3.5 times from separate logs, and 3.7 times more from dropping agreement.

## Limits

One process, memory storage, a fixed delay and no loss. With no delay the figures measure this
machine's processor and vary too much between runs to quote. An exchange here is two round trips,
because libp2p opens a stream for each; an open stream would halve `receipts` and `rounds` alike.
Optimystic 1.36 may differ from the 1.32 tested. The receiving nodes check each row's signature in
`receipts` and `rounds`; in the Optimystic arms only the writer does. Receipts give no order and
refuse no duplicate, so this is the saving for rows that need neither. It says nothing about a whole
election, where most time is voting windows.
