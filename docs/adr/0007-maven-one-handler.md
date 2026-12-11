# ADR-0007: MAVEN in VoteTorrent: one handler behind every door

**Status:** Proposed, 2026-12-10. From the composition doc and CoSys ADR-41.

## Context

MAVEN is the behaviour side of MACER: Models (a box, a Mealy machine whose state is a fold of its
log), Actions (an input record), Views (a fold of the log), Effects (algebraic: operations with their
equations), Natural transformations (maps that keep views, on records and on handlers). VoteTorrent's
apps and the `vt` command line already share `packages/workflows`.

## Decision

1. **One handler behind every door.** The apps, `vt` and any agent tool call the same workflow
   handler. A differential checker runs the same seeded inputs through each door and compares the
   records written. Bookkeeping times keep only their order; chosen times match exactly.
2. **The effect signature.** Every verb VoteTorrent supports is an operation in one signature with
   its equations and the seal it waits for: register, approve, cosign, seal, vote, strike out,
   publish, check freshness, let a deadline pass, report, notify, infer, answer.
3. **Agents draft, people sign.** Vote, seal, certification and officer signature are reserved
   operations. The signing API refuses them for an agent key alone.
4. **Pool timers are declared.** The pool agent's timers (20 s quiet, 60 s before close, 120 s to
   sign, 60 s coordinator silence) become an ephemeral concept with its rules stated, so the agent is
   determined by its log apart from that declared part.
5. **Translations.** A translation between VoteTorrent's records and CoSys records commutes with
   views, and a co-signed one round-trips.

## Laws

C1 to C4, D1 to D4, G1 to G4, H1 to H3.

## Amendment, 2026-12-11: how T reads upstream's rows (plan 1.4, first slice)

Written with T for the network and its governance (`src/translation/`), where it had to decide what
item 5 left open.

1. **Upstream's rows are records too.** A row is a record of the concept `upstream/<Table>@1`, with
   the row's columns as its body, exactly as upstream's engines write them, and its foreign keys as
   refs named by the relation vt gives them. Such records are never signed, stored or sent. T is
   then a `@cosys/meta` `Translation` like any other, and `roundTrips`, `commutes` and `translateLog`
   check it.
2. **A translated record keeps the row record's id, entity and refs**, so a relation lands on the
   record it named (G1). Its entity comes from the row's primary key. Its body carries the columns
   the back-map needs, the primary key included, so each record can be read alone.
3. **Values change form only where vt's records need it.** A `null` column leaves its field out. A
   JSON column becomes the value it holds. A canonical datetime becomes milliseconds since the
   epoch. A column vt computes (`Network.Hash`, which is `H16(Id)`) is left out and computed by the
   back-map.
4. **A2 is stated for the rows upstream writes**: JSON columns as `JSON.stringify` writes them,
   datetimes to the second, `Hash` equal to `H16(Id)`. A row outside that set is one no engine of
   upstream's writes, and T may refuse it.
5. **Upstream's reads are written from its engines' selects**, in `src/translation/upstream.ts`, so
   G3 compares vt's read of T of a state with upstream's read of the state itself. They are not
   upstream's code. The differential runner still compares the verbs' answers with upstream's own.
6. **Where upstream's read is fixed by its code, not its data, vt says so instead of copying it.**
   Upstream's engine lists no signers for a proposed network revision, so the `network` verb always
   shows `signers: 0`. vt's read leaves the count out, and G3 compares without it, until the signing
   sessions of plan 2.1; a count that differs from upstream's then needs its row in `deviations.md`.
7. **A replica can hold a row before the row it names.** Upstream's `network` read refuses a network
   whose primary authority it does not hold yet, and vt's does too; the generators draw such states.
8. **A2, G1 and G3 stay on the ratchet** until T covers every table a read verb shows. Their tests
   are seeded but are not `keeps` tests until then.
