<!-- Draft for risav.dev/vt, 23 December 2026.
     Paste the sections below, in this order, after "## One SQLite seam behind the bridge stack" and before
     "## Conclusion". The paragraphs at the end go after the last paragraph of the Conclusion.
     Upload img/vt-waits-8192.png from this folder in place of the image path below.
     This replaces additions-2026-12-17-network.md, additions-2026-12-18.md and additions-2026-12-19.md,
     none of which went live: it carries their sections with the final figures, and adds what my
     inspirions team reported on 21 December. -->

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

Every vote in these runs was sent. The wait held at about two seconds up to 4,096 voters and then grew, on a quiet laptop, so something in voting grows with the votes already cast. A straight line through these four sizes gives a voter at a million about five minutes.

The vote runs found one fault. A pool request starts its wait before its send, and on a loaded machine a send took longer than the wait. The wait then rejected the answer before anything awaited it, and the unhandled rejection ended the process, which in the bench held every voter's daemon. The rejection is handled where it is made and reaches the voter as an unanswered request, and a voter whose vote was not sent sends it with the next group, since the vote stays saved on the phone.

## The same waits in the canonical vt CLI (19 December 2026)

To set the canonical CLI's waits beside these, I ran it on the same laptop with its own election runner, `vt run election`, on its own loopback relay, from the team's `perf/vt-lessons` branch, which carries their 16 December speedups. A join runs from the join call to the voter being associated and eligible. A vote runs from its cast to its send's answer, with the voter's daemon already online. Each figure is the median over the election's voters, with the range beside it.

| Voters | Canonical join | Canonical vote |
| ---: | ---: | ---: |
| 3 | 26.6 s (21.4 to 26.9 s) | 20.6 s (20.4 to 20.7 s) |
| 6 | 66.0 s (14.6 to 87.7 s) | 23.8 s (23.7 to 24.1 s) |

Between 3 and 6 voters, each voter added about 13 s to a canonical join and about 1 s to a canonical vote. A straight line through those two sizes reaches about five months to join and twelve days to vote at a million voters. Two sizes make a thin base for a line that long, and the runner takes at most nine voters, so those figures show the direction more than the size.

![Median wait to join and to vote, 1 to 1,000,000 voters on log scales: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI's joins from 1 to 4,096 and its votes from 128 to 8,192, each extended as a dashed straight line](img/vt-waits-8192.png)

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

In the canonical CLI each vote block takes RFC 3161 time-stamp tokens, and when a network requires k authorities, a block counts only if k of them saw it before voting closed. That is the witness rule this post puts behind closing the polls. The officer daemons and the Authority app stamp every block, and the voter asks through each authority's proxy. A network with k = 0 behaves as before. A voter who votes from two devices is reported as disputed: a pool refuses both of the voter's two different votes, a device refused at commit records the dispute, and the results show a disputed count for each ballot.

The runs found that moving to a new device during voting deletes the voter's old association, so at the tally the earlier block, with the other votes pooled in it, is excluded. A deletion is the one write a set of records cannot settle by union, because a later reader cannot tell a deleted association from one that never existed.

<!-- And these paragraphs at the end of the Conclusion: -->

Each party receiving what its own views read keeps a join at 64 voters to 17 records and `11 ms`, and the election counts its votes once while each voter holds only its own block. A 1,024-voter election runs in `15 s` in one process, and a voter's store holds 37 records whatever the size of the electorate.

Over a network, one officer registers a voter in about `0.47 s` whether the network holds 4 voters or 4,096, and four officers sharing the work registered 8,192 voters in `1,389 s`. A voter waits about `2 s` to vote with up to 4,096 registered and `4.6 s` at 8,192. Straight lines through what I measured give a voter at a million about `3 s` to join and five minutes to vote on the risav.dev vt CLI, against five months and twelve days on the canonical vt CLI measured at 3 and 6 voters.

My inspirions team ported the checks, the counting and the indexes into the canonical vt CLI, and two trial changes there took a join at 1,000 voters from `181 s` to `24 s`. On their phones one Ed25519 check took up to `170 ms`, and officer actions spent 75 to 98% of their time in cluster consensus.
