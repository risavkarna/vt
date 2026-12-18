<!-- Paste the section below before "## Conclusion". Then add the last paragraph as the Conclusion's final paragraph. The whole post in one file is vt.md beside this one. -->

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

<!-- Then the section below, also before "## Conclusion". -->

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

<!-- Then the section below, also before "## Conclusion". -->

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

<!-- The last three paragraphs of the Conclusion: -->

One officer now registers a voter in about 0.47 s whether the network holds 4 voters or 4,096. Four officers sharing the work registered 4,096 voters on one laptop in 18.5 minutes.

Two more fixes made that line flat: four officers held about 0.16 s a voter from 512 voters to 4,096 and registered all of them in under 12 minutes.

A voter waits about two seconds from coming online to its vote being sent, with 128 voters registered and with 1,024.
