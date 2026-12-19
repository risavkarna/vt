# What changed in the risav.dev vt CLI: code, protocol and schema

_19 December 2026_

Between 16 and 18 December I changed the risav.dev vt CLI so that joining and voting stay quick as an election grows. My inspirions team is carrying the same fixes into the canonical vt CLI, and this is the map for that work. Every record goes through the door as before, and no check was loosened. What changed is how much each step reads, what each peer receives, and how officers share the work.

## The code: the same checks, reading only what is new

A join used to re-read or re-scan the whole log at several points, so each join cost more than the one before it. Each of those reads now works from a structure kept up to date as records arrive.

- **The store.** The SQLite store keeps its records in canonical order in memory as they arrive. It hands out one frozen copy until the next append, instead of parsing every row on each read.
- **Feeds of new records.** `watched` and its `tap` readers pass each new record to the interest index, the arrival door's log, the ceremony index and `held()`, so none of them rebuilds from the whole log.
- **Indexes.** `Interests` (`owed(user)`, `owedSince`, `touchedBy`) says what each party is entitled to receive. `CeremonyIndex` answers every question the ceremony verbs used to scan the log for: requests, decisions, steps, challenges, live associations and directories. `syncIndex` does the same for peer-sync and registrations.
- **Logs.** `PenLog` puts new records beside a base instead of copying the whole map on every append. `ofConcept(c)` replaced 83 whole-log filters in validation and reads.
- **The replicator.** It visits only the parties a batch of new records touches, plus a small sweep. It backs off an unreachable party from 1 s to 60 s, and sends again when a failed send's wait ends.
- **The cadre.** It reads its member files once and keeps its roster as it changes.
- **Arrivals.** The arrival door keeps one log fed by the store. It takes a record without a rebuild when the record keys only names it has not seen, or keys them with the same key. It reports the last record of each turn to its caller; before, that record went unreported, and the door rebuilt itself from the whole log a few times for every voter.
- **Counting.** A block's votes are opened once (`openVotes` is memoised), and its timestamp authority stamps are indexed in one pass (`blockTimes`).
- **Crypto.** Ed25519 verification and the vote's ECDH run on Node's OpenSSL: 89 µs against 990 µs a signature, and 337 µs against 1.86 ms a vote. OpenSSL's check is the stricter of the two, so it can refuse a signature noble would accept and never the reverse; a law test holds it to that. Signing stays in `@cosys/crypto`, the one module that imports noble. Signatures already verified are cached.
- **The bridge.** It remembers the ids it wrote and prepares its statements once. 256 voters in one process went from 104.5 s to 21.2 s.

The larger runs also found three faults, each fixed with a test that fails without the fix:

- A voter code counted its uses against the whole network, so no one could join past 1,000 members. It now counts the members that code admitted.
- Two peer-syncs on one peer raced, and one refused a voter's request for good. A peer's syncs now run one at a time.
- A pool send slower than its wait left a rejection nothing handled, and the process holding every voter ended. The rejection is handled where it is made and reaches the asker.

## The protocol: what goes over the wire, and who receives what

- **Interest sets.** Each party receives what its own views read, with those records' ancestors. Officers and auditors receive everything. A voter receives no other registrant's paperwork, and only its own vote block, consent and stamps. Keyholders and timestamp authorities receive no paperwork. `join --audit true` asks for everything. At 64 voters a join sends 17 records instead of 647.
- **The join handshake.** The officer's answer carries the count and digest of the joiner's set, so the joiner can check it holds all of it. If it asks again, it sends a summary of what it holds by ranges of ids, and the officer resends only the ranges that differ. The officer acknowledges a join request as it arrives, not after the whole transfer.
- **The recount fetch.** A voter's `results` read first fetches the election's counted records from its officer (`Cadre.fetch`), by range summary, each record through the arrival door.
- **Officer cohorts.** Every `vrg` officer takes intake for the voters it admits. A voter seals its requests to its admitting officer's intake key, or else to the officer a hash of the registrant picks; with one officer this matches the canonical CLI. Any `vrg` officer mints voter codes, naming the network's founder; the canonical CLI lets only the founder mint. `officer join --user-name` publishes the device's user and key, so the device can accept an officer invitation.
- **Between officers.** A courier passes on which party sent a push. The relay stamps it from the sender's hello, and it is used for scheduling, never as proof. A hub waits only on a member's push; before, two officers each waited on the other until the relay's 10 s timeout. Invitations go out before acceptances. A record whose author's key has not arrived waits for it (`awaitAuthors`) instead of being refused for good.

## The schema

No SQL table changed and there is no migration. These record and file shapes changed:

- **The registrant.** It carries the digests of its public tier record and of its selective and private details, and its signature covers them. The door admits only the public tier that digest names, and a lifecycle action keeps the same digests.
- **The cadre's member file.** An admission names the admitting officer's user id, and the member keeps `joinedOfficers` beside the parties it joined through.
- **The voter code.** It names the network's founder when another officer mints it.
- **The association door's rule.** An approval or attestation refusal waits for the challenge step held on its request, and an approval also waits for the answer to that step's challenge.

## Where each change is written down

- The departures from the canonical CLI, interest sets (X12) and officer cohorts (X13): `apps/vt/docs/spec/deviations.md`.
- Storage, couriers, interest sets and officer cohorts: `apps/vt/docs/adr/0010-storage-and-courier-boxes.md`, amendments of 17 and 18 December.
- Verification and ECDH on OpenSSL: `apps/vt/docs/adr/0002-validate-every-replica.md`, amendment of 17 December.
- The laws the tests keep: C6, interest sets on any split of the log into batches; F5, each block counted once; and B1, B2, B4, A5, C1, C2, C4, D2, E1, T2 and T7. The full suite passes 424 tests with 3 skipped.

The protocol and schema sections are what the canonical CLI's peers would see change. The code section is internal, and each part of it can be adopted on its own.

The code is at [github.com/risavkarna/vt](https://github.com/risavkarna/vt).
