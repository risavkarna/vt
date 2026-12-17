<!-- Paste the section below before "## Conclusion". Then add the last paragraph as the Conclusion's final paragraph. The whole post in one file is vt.md beside this one. -->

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

<!-- Last paragraph of the Conclusion: -->

On one laptop the simulation holds an 8,192-voter election in one process, and 500 networked daemons online at once in 1.2 GB. Profiling a join found the officer filtering its whole log for every member on every write. Handing each member only what is new took a join at 256 voters from `1.77 s` to `0.72 s`.
