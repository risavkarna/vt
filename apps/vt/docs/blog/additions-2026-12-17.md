<!-- Paste the two sections below before "## Conclusion". Then add the last paragraph as the Conclusion's final paragraph. The whole post in one file is vt.md beside this one. -->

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

<!-- Last paragraph of the Conclusion: -->

Two more changes came out of the comparison. Each party receives what its own views read, which keeps a join at 64 voters to 17 records and `11 ms`, and the election counts its votes once while each voter holds only its own block. On one laptop a 1,024-voter election runs in `15 s` in one process, and a voter's store holds 37 records whatever the size of the electorate.
