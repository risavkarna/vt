# ADR-0010: Storage and courier boxes: CoSys's stack by default, a bridge to GotChoices, bisimilar

**Status:** Proposed, 2026-12-10. From Risav, that day: "It should also have a bridge to use sereus,
optimystic, quereus, fret based storage boxes and transporter/courier boxes. It should by default use
my stack: sqlite, datafusion, couchdb k3s for mailboxes, iroh. The two storage and networking stack
should also be bisimilar."

## Decision

### §1. Two kinds of box, and nothing else touches storage or the network

vt's workflows reach storage and the network only through two interfaces. Each is a MAVEN handler:
a box whose state is a fold of its log (tda ADR-41 §1).

| Box | What it does | Operations |
| --- | --- | --- |
| **Storage box** | Holds a party's records, pen only, and answers views | `append(record)`, `log(asOf?)`, `view(name, asOf?)`, `quarantine(record, reason)` |
| **Courier box** | Moves records between parties: directly when both are online, by mailbox when not | `send(party, record)`, `deposit(party, record)`, `collect()`, `reachable(party)` |

There is no `update` or `delete` in either interface (ADR-0001). Seals stay records (ADR-0004), so a
stack's own commit or acknowledgement is never read as a seal.

### §2. The default stack is CoSys's

| Box | Default |
| --- | --- |
| Storage | **SQLite**, append-only tables behind `penGuard`; **DataFusion** reads the views over the log |
| Courier, direct | **iroh** between parties' devices |
| Courier, mailbox | **CouchDB on k3s**, one database per party's mailbox, deposit and collect, deleted on collection |

These are the stacks tda already runs (tda ADR-15 for iroh and the CouchDB mailbox). vt adds no host
of its own.

*Added 2026-12-10 (plan 7.1):* the SQLite box runs on Node through **`better-sqlite3` 13**, the
driver tda's `@tapp/data` tests and `@tapp/patient-cli` already use, so vt adds no package to the
tree. Its triggers abort UPDATE and DELETE on both tables, with `recursive_triggers` on: without it,
SQLite's INSERT OR REPLACE removes a held row without firing a delete trigger, which the box's tests
caught. Rejected: Node's built-in `node:sqlite`, which needs no package but is still marked
experimental in Node 22 and would be a second driver beside the one tda tests against.

### §3. A bridge to the GotChoices stack

Two more boxes implement the same interfaces over upstream's stack:

| Box | Over |
| --- | --- |
| Storage | **Quereus** for the schema and SQL, **Optimystic** for blocks, replication and commits, in a **Sereus** strand |
| Courier | **Sereus** cadre and strand networking, with **FRET** (`p2p-fret`, Optimystic's distributed hash table) finding the nodes that hold a block, over libp2p |

The bridge boxes live in their own package (`vt-bridge-gotchoices` when code starts), the one place
in vt where a GotChoices package may be imported. Everything else in vt, and every other CoSys
package, imports none (AGENTS.md rule 4 as amended). The bridge uses upstream's published packages; it
copies no upstream source.

On the bridge, pen only is still vt's rule: the storage box's write path refuses overwrite and delete
before Quereus sees the statement, because a Quereus `NoUpdate`/`NoDelete` constraint refuses only the
separate update and delete forms.

### §4. The two stacks are bisimilar

Swapping one stack for the other is a natural transformation on models: a change of handler that must
keep every view (tda ADR-41 §5).

- **Storage, handler independence.** For every log L, the CoSys storage box and the bridge storage box
  give equal answers to every view and every `asOf` cut. Law G2.
- **Courier, delivery equivalence.** For every script of sends among parties and every pattern of
  parties going offline and coming back, each party ends holding the same set of records over either
  courier. Order and timing are internal steps and are not compared. A weak bisimulation, as in
  ADR-0009.
- **End to end.** The differential runner (ADR-0009) runs vt over the CoSys stack and vt over the
  bridge with the same seeded scripts, and their normalised answers agree. With upstream `vt`, that
  makes three runs that must agree, modulo the deviation register.
- **Conformance suites.** Each interface has one suite every box passes before it is wired in, as tda's
  `BlobStore` has (tda ADR-15).

### §5. What the bridge does not change

The bridge does not bring upstream's behaviour back. The deviations X1 to X7 hold on either stack:
pen only, validation on arrival, witnessed time, named seals, the time-based vote, the metatypes,
agents draft and people sign. Only X8 (cadre and strand verbs) reads differently on the bridge,
because there those verbs reach real cadres and strands.

## Laws

G2, G4, C3, and the new laws:

- **K1.** For every log L and view v, `view_cosys(L, v) = view_bridge(L, v)`.
- **K2.** For every send script and offline pattern, the final holdings per party are equal over both
  couriers.
- **K3.** Never: a write to either storage box that overwrites or deletes a fact record.

## Rejected

- **The bridge as the default.** CoSys does not run the GotChoices stack in its products; the bridge is
  for working with VoteTorrent's networks and for checking vt against them.
- **A bridge at the SQL level only** (Quereus behind vt's own SQL). Storage and transport are tied
  together in Sereus (a strand is both), so the bridge is at the box level.

## Amendment, 2026-12-11: the engine layer, mirrored from upstream

From Risav, that day: "For the rest of the verbs, check how my gotchoices team repo does it and build
up on that. I have an engine layer that holds the db persistence logic. Optimystic handles the courier
part." Asked whether vt should run on upstream's engine or mirror it, Risav chose to mirror it in vt's
own code.

1. **Three layers, as upstream has them.** A verb reads its arguments, calls one engine and shapes the
   answer; it holds no domain logic (upstream: `packages/vote-cli/src/verbs`). An engine holds one
   domain's logic and its persistence rules: what it writes, what it reads and what it checks
   (upstream: `packages/vote-engine`, against the contracts in `packages/vote-core`). Under the
   engines are the two boxes of §1: the storage box where upstream has Quereus over Optimystic, and
   the courier box for what Optimystic does between parties.
2. **One vt engine per upstream engine domain**, with the same operations and meanings, in vt's own
   code: networks and network (founding, joining, founding bundles), authority and authority
   configuration, invitations, users, signing and signature tasks, elections and election,
   registration, association and reassociation, intake, keyholder key generation, keys tasks, key
   release, and results with tally publication. Each lands with the plan task that builds its verbs.
3. **Where a vt engine differs from upstream's, a registered deviation says why**, most often X1 and
   X2: it appends a record where upstream's engine updates or deletes a row (upstream's has 55
   `UPDATE` and 16 `DELETE` statements at `a8b3835`), and it validates on arrival what upstream checks
   in SQL constraints.
4. **Engines import no GotChoices package**, on either stack. Swapping the CoSys boxes for the bridge
   boxes changes what is under the engines, never the engines (§4).
5. **The loopback relay is a courier box.** vt's daemons are separate processes that meet through a
   relay on 127.0.0.1, as upstream's do. The relay forwards a record to a party that is online and
   keeps a mailbox for one that is not, deleted on collection, so it passes the same conformance
   suite as every courier. It is a test courier: it never leaves 127.0.0.1, and the default courier
   stays iroh with CouchDB mailboxes (§2).

Rejected that day: vt's verbs calling `@votetorrent/vote-engine` directly (pen only would not hold,
Quereus would be used outside the bridge, and it reverses ADR-0000 decision 1); and the bridge storage
box wrapping `vote-engine` rather than Quereus and Optimystic (the bridge stays at the box level, §3).

## Amendment, 2026-12-11: the bridge's versions

From Risav, that day: "Also use the latest versions of sereus, quereus, optimystic if not already."
No vt code imports any of them yet; the bridge package starts with plan tasks 7.3 and 7.4. It pins
these exact versions, the latest on npm that day. Sereus publishes under the `@serfab` scope.

| Stack | Packages | Bridge pins | Upstream `vt` at `a8b3835` |
| --- | --- | --- | --- |
| Quereus | `@quereus/quereus`, `@quereus/store`, `@quereus/isolation` | 6.1.1 | 5.10.0, `@quereus/quereus` patched |
| Optimystic | `@optimystic/db-core`, `@optimystic/db-p2p`, `@optimystic/quereus-plugin-optimystic`, `@optimystic/quereus-plugin-crypto` | 1.32.0 | 1.31.0 |
| Sereus | `@serfab/cadre-core`, `@serfab/quereus-plugin-sereus` | 2.3.0 | 2.1.0, `@serfab/cadre-core` patched |
| Sereus | `@serfab/strand-proto` | 0.11.0 | 0.11.0 |
| FRET | `p2p-fret`, through `@optimystic/db-p2p` | 1.3.0 | 1.3.0 |

Each package in a row moves together, as the latest releases depend on each other at those versions
(`@optimystic/quereus-plugin-optimystic` 1.32.0 asks for Quereus 6.1, and `@serfab/cadre-core` 2.3.0
for Optimystic 1.32.0). Moving a row is one commit that updates this table and runs K1 to K3 again.
Upstream `vt`, the reference the differential runner checks against, stays as built at `a8b3835`.

Upstream patches two of these packages in its own build, and neither latest release carries the
patch:

- **Quereus.** Upstream treats a context variable as nullable even when it is declared `not null`,
  so `context.now is not null` is not folded to true when `now` is bound to a JavaScript null (its
  `UserKey.ExpirationFuture` check relies on this), and it has the storage layer coerce a written
  row's values as 4.3.1 did. Quereus 6.1.1 does neither.
- **Sereus.** Upstream's `cadre-core` answers strand-address queries for a node's allow-listed public
  strands without authentication, takes a hook that refuses a control cohort, and dials control
  siblings four at a time. `cadre-core` 2.3.0 has none of these.

Upstream's third patch, to `@libp2p/websockets` 10.1.25 (close the socket an aborted dial opened,
and never send close code 1006), is in the published 10.1.29, which the latest releases resolve to.

The bridge applies no patch: a patched package is upstream source changed in place, and the bridge
copies none (§3). Before the bridge relies on one of the patched behaviours, its conformance suite
shows whether the unpatched release changes a verdict, and any difference that remains is
registered in `spec/deviations.md`, with its ADR, before code depends on it. Whether to raise
the missing patches with their projects is Risav's call; nothing goes to GotChoices from vt's work.

## Amendment, 2026-12-11: CouchDB mailboxes, and iroh through tda's own addon

**Mailboxes.** `src/boxes/couch-mailbox.ts` keeps each party's mailbox as one CouchDB database,
`vt_mbox_` and 40 hex digits of the SHA-256 of the party's address. A record is one document whose
`_id` is the SHA-256 of its wire form, so a record deposited twice is kept once and two records that
claim one id are kept apart, as every courier keeps them. `collect` deletes exactly the documents
it read; the database stays, empty, and an empty one does not count against `MAILBOXES`.
`withMailboxes` puts the store behind any courier's direct path. The courier conformance suite runs
it behind the loopback relay against a CouchDB double (`test/support/couch-double.ts`), and against
a real server when `VT_COUCHDB_URL` is set. The server's credentials never reach an error.

**iroh.** The direct path takes no new dependency: tda already builds `piroh-host` as a Node addon
(`packages/peer-iroh/node`, `npm run iroh:addon`), which the clinic command line loads. vt's iroh
courier calls the same addon through the same `invoke`, loaded the way
`apps/clinic/src/cli/iroh-addon.ts` loads it, and without the addon vt says it has no iroh. The
npm package `@number0/iroh` was not taken: tda ADR-01's 2026-11-24 amendment keeps platform
primitives inlined, and the addon already is.

`src/boxes/iroh-courier.ts` is that courier. Each party binds one endpoint with no relay, its iroh
key fresh per join and separate from its signing key, and announces its dial target in a
`PeerDirectory`; a send is one stream answered `ok` once the receiver's `onArrival` returns. The
first slice rides piroh's `tapp/sync/1`, the only protocol a plain endpoint accepts; vt's own ALPN
is a change to `piroh` and is left open in the plan. With CouchDB mailboxes it passes the courier
conformance suite whenever the addon is built.

## Amendment, 2026-12-11: DataFusion reads the views

`native/views` is DataFusion 55.2.0, the version and features tda's SOMA plans pin (tda ADR-01, as
amended the same day), built as a Node addon (`npm run vt:views-addon`). vt projects the records a
view reads into flat tables (`src/views/views.ts`) and the addon runs the view's SQL over them:
queries only, no DDL, DML or `SET`, no file and no network. Values reach the SQL as rows of a
`params` table, never spliced into its text. Each view has a fold in `src/election/` as its
reference, and the view law checks they agree on every seeded log; the folds stay, since the laws
are stated over them. The log itself stays in the storage box: the addon holds nothing between
calls.

## Amendment, 2026-12-11: the bridge package is `src/bridge/`, and Quereus comes first

The bridge's boxes implement vt's box interfaces and run in vt's conformance suites, so a separate
workspace would import vt and be imported by vt's tests. Instead the bridge package is the folder
`src/bridge/`: the GotChoices packages are vt dependencies at the pinned versions, and
`test/bridge/fence.test.ts` fails if any file outside that folder imports one (rule 4 of vt's
`AGENTS.md`). The folder moves with vt when it gets its own repository, and can become a package of
its own there.

The first slice is `src/bridge/quereus-storage.ts`, the storage box over Quereus 6.1.1 in its memory
module. It passes the storage conformance suite. Quereus has no triggers; a `check on update,
delete (false)` constraint stands in for SQLite's, and it holds for UPDATE and DELETE. Quereus 6.1.1
does not run that check when `INSERT OR REPLACE` removes a held row, so `penGuard`, which reads
every statement the box runs, is the only guard on that path. The test that shows it is kept as it
is, so a Quereus release that closes the gap is noticed. Optimystic underneath and a Sereus strand
around it follow; neither changes the box's interface.

The bridge courier's first slice (same day) is `src/bridge/libp2p-courier.ts`: each party runs the
client node `@optimystic/db-p2p` 1.32.0's `createLibp2pNode` builds, storing no blocks, and speaks
`/cosys-vt/courier/1` on it. It passes the courier conformance suite. It finds a party through the
same `PeerDirectory` as the iroh courier for now; routing through FRET's ring is next. Beside the
pinned row it needs `@multiformats/multiaddr` 13.0.3 (Apache-2.0 OR MIT), which the Optimystic node
already brings, declared so the bridge can name an address; every package the bridge added is MIT,
Apache-2.0, or both.

## Amendment, 2026-12-11: joining a network over the courier

*Context.* Upstream's voter joins a network by redeeming a cadre invitation the founding officer's
node minted, then opening the network's strand and accepting it when its founding rows hash to the
digest the join code carries. vt has no cadre and no strand on the default stack, and a daemon was
on no network until it founded one (plan 2.1).

*Decision.* A peer's membership is its own local state (`src/cadre.ts`, ADR-0001 §4), never
replicated: an officer's peer mints a one-key pass and keeps it as a write-once file; a joining peer
proves it holds the pass by signing a join request with it, sent over the courier box to the
addresses the code names. The officer's peer admits it while the pass runs and has uses left,
writes the member once, and sends the network's shared records over the same courier. The joining
peer stores them through a door whose directory is the network's own keys, and only if the founding
records hash to the code's digest. Requests and answers are courier messages and never reach a
store. Deviation X8 maps `mint` and `join` field by field.

*Rejected.* Signing an invitation record with the officer's key: upstream's mint asks no token, so
the key is sealed when `mint` runs, and a record nobody could sign would have to be a draft. Reusing
the officer invitation records of plan 2.1 (`src/governance/invite.ts`): those are answered once,
and a voter code admits up to a thousand voters.

*Open.* Records written after the join reach the voter only when replication between daemons is
built; until then the voter holds the network as it was when it joined.

## Amendment, 2026-12-11: the registration ceremony over officer mailboxes

*Context.* Upstream's voter stages its registration and association requests on the authority's
strand, and an officer's `peer-sync` imports what is staged there. vt has no strand on the default
stack, and the voter's peer holds no record that names it to the officer: a joining voter is a
member of the officer's cadre (the amendment above), not a user of the network.

*Decision.* The voter signs each request as a record of its own key and deposits it in the courier
mailbox of every officer party it joined through, which the voter's cadre keeps from the join code.
A request carries that key, and its author is the key's user id, so an officer's door can check a
voter it has never seen without trusting the key for any other name. The officer's `peer-sync`
empties its mailbox and takes each record through the arrival door, with the officer's own
directory and those self-carried keys; what waits for a record it names is tried again at the
next sync. The registrant's answers travel sealed to an officer's intake key, so the shared store
holds only the envelope.

*Rejected.* Publishing the voter's `USER` and `USER_KEY` to the network first: upstream's voter is
not a user of the network, and a network user record per voter would grow every party's store.
Sending live to the officer's peer: a request must wait for an officer who is offline, which a
mailbox does and a live send does not.

The officer's decisions, its challenge and its verdict on an answer travel back the same way: the
officer signs each and deposits it in the mailbox of the party the voter was admitted from (the
cadre's member record), and the voter takes its mailbox through its door before it reads them.

*Open.* What waits between syncs is kept in memory, so a restarted officer daemon drops it until
the voter deposits again. Once replication between daemons is built, the voter can read the
officer's import itself, as upstream's voter reads the strand (deviation X8, `read-decision`).

## Amendment, 2026-12-11: the registrant roster

*Context.* Upstream's approval writes the registrant and its three tiers as rows, and its
lifecycle actions update the registrant row. vt is pen only.

*Decision.* An approval signs, with the decision, a `registrant` record (status and expiration)
that enacts it and a `registrant_public` record of the public tier. The private and selective
tiers are not copied out of the request's envelope: the officer opens it with its intake key when
a person asks for a tier, and writes it only to a 0600 file. A lifecycle action is a new
`registrant` record that supersedes the head of its chain; the roster reads the heads. Removing an
attestation challenge is a retraction of the challenge. An officer's read of a private tier is
appended, field names only, to its peer's own `access.log`, because a read takes no token and an
agent does not sign.

*Rejected.* Copying the private tier into a record sealed again to the officers: the envelope
already is that record, and a second copy is a second thing to keep secret. Signing the access
event with a standing peer key: an officer signature is reserved to the person (AGENTS rule 5).

Accepted devices (same day). An officer daemon that accepts token attestations (test posture)
signs, on an answered challenge, an `a` step and an `association` record that enacts it, and
deposits both to the voter, so the voter reads its own registration from what it holds. Removing
an association is a retraction of it, deposited to the voter the same way, as are lifecycle
actions on its registrant.

Re-association (same day). A device that lost its registration asks for it again with a
self-keyed `association_request` naming no registrant, its evidence sealed to an officer's intake
key, deposited as the ceremony's requests are. The officer's `c` step names the registrant it
resolved, and the association the accepted answer enacts supersedes that registrant's live
associations; a superseded association is retired, with no row deleted and no retirement record
beside it. The registration code is sealed into the registration request with the voter's
binding signature, so an officer matches a code without holding the voter's key. Rejected: a
registrant field on the request filled in by the officer later (a record is never changed), and a
separate retirement concept (the supersession already says which device went).

Selective disclosure (same day). No record holds a registrant's selective leaves. The officer
whose intake key opens the registration derives each salt from that key's secret, the registrant
and the field, and commits the leaves to a root at read time; the disclosure it writes to a 0600
file can be checked against that root. Rejected: a sealed `registrant_selective` record at
approval, which only the officers' stores could hold and which would keep salts that the secret
already gives back.

## Amendment, 2026-12-15: Arrow, Parquet and Flight stay an analytics sidecar, sequenced read-only first

*Context.* Issue #852 proposes Apache Arrow, Parquet and Arrow Flight around Quereus and
Optimystic: Parquet virtual tables in Quereus, strand compaction into Parquet snapshots, bulk peer
sync over Arrow IPC, and a desktop Flight SQL server for BI tools. The sketch puts bulk sync
first and carries illustrative code. Read against Quereus 6.1.1 as pinned here, its module sketch
does not match the real contract: planning is module-level (`getBestAccessPlan(db, tableInfo,
request)`), there is no `planData` field to carry a plan (pushed filters arrive in `FilterInfo`
as constraints and args), columns are declared in the DDL, and the result field is `rows`, not
`estimatedRows`.

*Decision.* None of it enters the transactional path. Parquet snapshots are derived, read-only
projections: pen only still holds, a snapshot is never a writable table and never a source of
truth a view must read. The work, when it is taken, runs in this order, each step gated on the
one before:

1. **A read-only Parquet virtual-table module in `src/bridge/`**, behind a narrow
   `ParquetBridge` adapter (schema, projected columns, pushed filters). The first slice proved
   the module contract against Quereus 6.1.1 with a fake bridge in tests. Real Parquet decoding
   then landed the same day as a Rust addon (`native/parquet`, Arrow and Parquet 59.3, the
   versions DataFusion 55.2 already carries), with a committed fixture and a test that skips
   where the addon is not built.
2. **Compaction manifest design before compaction code**: schema version, strand and block range,
   content hash, who signs the manifest, the rollback horizon after which blocks may compact,
   and what retention means once originals are gone. Designed in
   `spec/compaction-manifest.md`; the pure signing, chain and eligibility module
   (`src/bridge/compaction-manifest.ts`) landed with it. Anchoring as a record and dropping
   originals wait on plan 7.3's persistent bridge store and on the finality and retention
   answers recorded there.
3. **Bulk sync protocol**, only after (2): authentication, genesis and schema binding, and CID
   verification before ingest are requirements, not follow-ups. A stream that ingests first and
   verifies later would let a peer rewrite history by sending it. Requirements are written in
   `spec/bulk-sync.md`; no code until (2) has a store to compact.
4. **Flight SQL**, desktop sidecar only, never in a vt daemon or a health app: signed, expiring
   tickets (never the raw SQL unsigned), a streaming executor with cancellation and limits, and
   no token returned to the client. Requirements are written in `spec/flight-sql.md`.

*Decided the same day, after this amendment was written.* The bridge store's backend is SQLite
(a per-peer file beside the peer directory, mirrored and replayed by the Quereus box; when
Optimystic lands underneath in plan 7.3 its backend is SQLite too, not LevelDB or memory). The
Flight sidecar lives in the vt CLI itself (`vt flight serve`, loopback, opt-in), not in a Tauri
app: one binary less to ship, and the operator's token file stays a CLI file. DataFusion in the
sidecar core answers SQL over the snapshot tables, which are projections of `@cosys/macer`
records under electoral concepts; daemon verbs and the schema layer are unchanged by any of
this. Bulk sync (step 3) applies into the same SQLite-backed box through the same door.

Block timestamp tokens landed the same day in the core: witnessed stamps on a block, an
officer-side sweep in the daemon's witness poll for blocks whose voter side fetched none, and
tally judging a block by its token time when a declared quorum stamped it. The upstream
branch's `VoteDispute` table waits for the pin to move to schema version 6: at the pinned
commit the tally's disputed list (flat, per voter) is the recorded shape the differential
compares, and changing it mid-pin would break that comparison for shape alone. The behaviours
underneath already match there: a pool refuses both of two different finals, a resend and a
redelivery are not disputes, and a voter's first counted block stands. *Correction,
2026-12-15:* `feat/vote-integrity` is pushed on both remotes (gotchoices and inspirions) at
`d57a31a1`, carrying schema version 6 (`a95c8249`, merged as `7c1c85fe`) and the per-ballot
disputed counts (`7ab8c9db`, `eda45a6f`, joined by merge `d57a31a1`); verified by `ls-remote`
the same day. The branch is not merged into upstream `main` yet, and pushing it does not move
this repo's pin, which stays at `a8b3835` (schema version 5) until plan task 0.7 moves it and
re-records the transcript there.

*Rejected.* Arrow or Parquet in the core engine: Optimystic's conflict and cohort-commit model
and Quereus's small-row workloads gain nothing from columnar batches, and Flight's gRPC transport
does not run in browsers or on phones as a server. Bulk sync first, as sketched: it spends the
trust budget before the snapshot format it would carry exists. Any `object_store` http/S3 egress
in a health app: rule 2's host list is closed, and a desktop analytics tool is a different app
with its own egress decision.

*Amendment, 2026-12-15 (Substrait).* Substrait produce and consume landed the same day in the
extracted packages in cosys-work/cosys (`@cosys/datafusion` over a new
`cosys-datafusion-core`, and `cosys-flight-core` answering `CommandStatementSubstraitPlan`
tickets alongside SQL tickets; round-trip tests in both cores). The vendoring lag is recorded,
not hidden: vt's vendored crates and loaders still answer SQL text only until that change is
mirrored here, at which point this note is struck. *Amendment, 2026-12-15 (bridge mailboxes).*
Measured the same day, the bridge-stack daemon first could not complete the `pooled` election
script at all, for two reasons in order: a founding supplied no relay addresses, so `found`
refused it; and the libp2p courier's in-memory mailboxes stranded every deposited record in the
depositor's process, so the registration ceremony (which travels by deposit, the officer
learning each voter's key from its deposited request at `peer-sync`) never arrived, and its
live-sent copies were quarantined `unknown author`. Both are fixed: a founding lists the bridge
node's own listen address, and the daemon's bridge opening defaults to file-backed mailboxes in
the shared stack directory. The bridge daemon then completes `pooled` in 673.8 s wall against
the default stack's 671.8 s, failing only the script's own probes. The retrospect and the
remaining plan (process-level bridge differential, conformance without sharing by
construction, ceremony requests travelling twice) are in
`docs/review/2026-12-15-bridge-registration-retrospect.md` and plan 7.4/7.5.

## Amendment, 2026-12-17: interest sets

*Context.* Every shared record reached every party: the in-process world sent each record to every
other party, and an officer's peer sent a joiner the whole shared log and pushed every later record
to every member. Upstream does the same (a cadre member holds the whole strand), and vt copied the
shape to keep the read verbs bisimilar. It was never chosen on cost. On the growth bench at 64
voters, 12,288 of the 14,656 records in the voters' stores were other voters' registration requests
and their officers' decisions, and keyholders and TSAs held the same paperwork; none of their views
reads it. Each join carried the whole log, so each join cost more than the last, and appends grew
with the square of the voters.

*Decision.* A party receives what its views read, plus the ancestors its door needs to check those
records (`src/interest.ts`). Paperwork is one registrant's chain (request, decisions, association
request and steps, challenge, answer, registrant and its tiers, association, and a retraction of
any of them), owned by the author of the request it leads back to.

1. Officers, and any party declared `full` (an auditor), receive everything.
2. A voter receives everything but paperwork, its own paperwork, and the paperwork of a registrant
   whose device signed a block or consent: the door checks a device's signature against that
   registrant's association (`signsFor`), so the chain is the block's ancestor and is sent first.
3. Keyholders and TSAs receive everything but paperwork.
4. The world routes `publish` by interest. An officer's peer sends a joiner its interest, with the
   count and digest of that set, so a complete join is one that holds everything the joiner is
   owed; it pushes members their interest and pushes officer parties everything. A member whose
   user is an officer in the log is treated as an officer.

Validation is unchanged: every record that arrives passes the door as before. The receive rule is a
function of records only and grows with the sender's log, so it is monotone and adds no
coordination. A voter that wants another registrant's public part (intent I7) or the paperwork
behind the roll (I11) joins with `--audit true`: the officer's peer sends it every shared record,
notes it as an auditor, and replicates everything to it from then on, and each record goes through
its doors as any arrival does. In the world, a party declared `full` is the same auditor. Law C6 now reads "every peer holds the shared records its interest names" and is kept on the
world by `test/laws/interest.test.ts`. Deviation X12.

*Measured.* At 64 voters a voter's store holds 40 records instead of 229, and the stores together
3,432 instead of 16,488. From 8 voters to 32 a voter gains one vote block and nothing else. The
three-way differential (17 scripts) passes unchanged: no voter or keyholder read verb in the
scripts answers from another registrant's paperwork.

*Limit on the daemons.* There a device signs every block and every consent for its registrant, so
once casting starts each consent makes its registrant's chain an ancestor, and every voter's peer is
sent every caster's chain. Joins stay flat, since they happen before casting; replication after
casting grows with the square of the casters again, by about the chain's length per caster. The next
step is to send consents to officers and auditors only and let a voter that reads results fetch
them with their chains, through the same door; it waits on a measurement of the daemon sweep.

*Rejected.* Trusting an officer-signed association without its ancestors so voters need no chains
at all: it weakens the door. Sending paperwork on request only, with blocks refused until it comes:
`signsFor` refuses rather than waits, so a block before its chain would be quarantined.

*Range summaries on a re-ask (same day).* A joiner that asks again used to send a count and a
digest, and any mismatch had the officer's peer resend the whole set. It now also sends a summary by
range (`src/ranges.ts`): ids grouped by their leading hex digits, at four or more records to a range
and at most 16³ ranges, each with a count and a digest head, and only the ranges it holds anything
in. The officer's peer sends the ranges whose summary differs from its own, and the whole set when
there is no summary. A summary is only a hint of what to send; what arrives goes through the door as
before, so a wrong or forged summary costs a resend and nothing else. In the lossy join test a
joiner that lost a bundle of 66 of 322 records is resent 129 records instead of 322.

*Measured: a join split (same day).* `scripts/join-bench.ts` runs in-process daemons over one hub:
an officer opens intake and N voters each join, register and pass the association ceremony, so
every earlier voter's paperwork is in the officer's log at each join. The cadre writes one timing
line per join (`VT_JOIN_TIMING`): transfer (request to complete set), door checks, appends, and the
whole join. At 64 voters (657 records in the officer's log):

| | records sent | transfer | door | append | join verb |
| --- | --- | --- | --- | --- | --- |
| whole log (before) | 647 | 9.2 ms | 8.0 ms | 0.4 ms | 165 ms |
| interest sets | 17 | 3.8 ms | 0.4 ms | 0.4 ms | 11 ms |

The door figures are low in both rows because the bench's daemons share one process and its
signature cache; on separate machines each record costs one verification (89 µs now, 990 µs on
noble). Transfer is the in-memory hub's, so a real courier adds its round trips. With 17 records a
join, encoding is not where the time goes, and Parquet for the transfer has nothing to win until a
joiner is sent thousands of records, which interest sets now leave to officers and auditors.
The first run also showed the officer's replication round filtering the log once per member; it now
reads the log once per round (`membersOf`), which brought the join verb at 64 voters from 25 ms to
11 ms.

## Amendment, 2026-12-17 (later): voter blocks, and the count done once

*Context.* Run whole through the world at 256, 512 and 1,024 voters, an election took 7.7 s,
16.2 s and 38.2 s, and two costs grew with the electorate after interest sets. Every voter held
every vote block, its consents and its stamps, one block to sixteen voters, so a voter's store grew
by a block per sixteen voters (62,500 blocks a voter at a million), and on the daemons every
device-signed block or consent made its registrant's chain an ancestor for every voter (the limit
above). And every read that needed the count (`tally`, `publish`, `results`, `certify-election`,
`certifications`) counted from the start: it opened every vote again with the released secret, and
looked up each block's TSA stamps with a pass over the whole log, so `publish` took 3.9 s at 1,024
voters and grew by 3.8 ms a voter.

*Decision, voter blocks.* A vote block, a consent to it and a TSA's stamp on it are the counted
records (`countedFor`). A voter receives one only when it is its own: a block it is among the
voters of, its consent, the stamps on its block. It goes by its own name and by the registrants its
own requests carry (on the daemons a block names registrants). Its ancestry is the registrants
whose devices signed its own blocks, not every caster. Officers and auditors receive every record
as before; so do keyholders and TSAs, which the daemons recognise by what they write (key
ceremony, release and witness records) and by the election's own lists, since a keyholder checks
every block before it releases and a TSA stamps every block. The rule is still a function of
records only and grows with the log.

A voter's receipt reads its own block. Its `results` read recounts, as upstream's does, so it
fetches the election's counted records first (`countSetOf`): in the world from an officer; on the
daemons from the officers it joined through (`Cadre.fetch`), which send the records it lacks by
range summary, each after the paperwork its door checks a device's signature against, and then the
count and digest of the counted set. The records arrive as any pushed record does, through the
arrival door. The request carries no key, so an officer's peer sends only to the party it admitted
that member from, never to a party the request names, and a member that holds the whole set is sent
only the answer. A voter that never reads results never holds another voter's block.

*Decision, count once.* A block's votes are opened once (`openVotes`), memoised on a digest of the
released secret and a digest of the votes with their election and ballot, which is everything
`openVote` reads, so a hit is exactly what opening again gives. A tally reads every block's stamps
in one pass over the log (`blockTimes`). Opening a vote does its ECDH on OpenSSL (ADR-0002,
amendment of the same day), so the first count is about six times faster too.

*Measured*, whole elections in the world, the same scenario as before:

| voters | whole election | a voter's store | all stores | `publish` | `send` |
| --- | --- | --- | --- | --- | --- |
| 256 | 7.7 s → 2.4 s | 52 → 37 | 16,008 → 12,183 | 967 → 10.5 ms | 4.3 → 3.4 ms |
| 512 | 16.2 s → 5.1 s | 68 → 37 | 39,944 → 24,103 | 22 ms | 3.4 ms |
| 1,024 | 38.2 s → 15 s | 100 → 37 | 112,392 → 47,943 | 3,887 → 29 ms | 7.5 → 3.6 ms |

The 512-voter `publish` and `send` were not timed before the change. A voter's store no longer grows
with the electorate. The counting tally at 1,024 voters takes
about 0.35 ms a vote the first time and reuses that after. What still grows is `approve` (1.0 ms
to 3.3 ms a call), which scans the log for the voter's paperwork; indexed reads are its fix.

*Rejected.* A published tally record a voter trusts in place of its recount: upstream's voter
recounts and compares with the published root, and a voter that trusts the officers' tally checks
less. It stays possible as a cheaper read beside the recount. Fetching on the pool channel: it
answers whatever party a request names, so a fetch there could be aimed at anyone. Memoising the
whole tally on the log: a log changes with every record, and the votes are what cost.

## Amendment, 2026-12-18: officer cohorts, and pushes that follow what is new

The network bench (daemons over the TCP relay, one officer) put a join at 0.45 s with one voter and
0.9 s at 2,048, about 0.23 ms more for each voter already in: at a million voters, four minutes a
join and years for the electorate through one officer. Two causes, each changed here.

*Pushes.* After every write the replicator walked every member, and the cadre read every member's
file from disk to list them. The cadre now reads its write-once files once and keeps a roster in
step with each write; the replicator keeps an interest index that grows with the log
(`Interests`), and a push visits only the parties its new records can owe something to
(`touchedBy`), the officers and workers, parties to be checked in full (new, or whose retry wait is
over), and four parties in turn, checked in full. On an officer's store every per-voter record
touches at most two users; only founding and election-wide records touch every member. A law checks
that a user a batch does not touch is owed nothing from it.

*One officer.* Every join went through the founding officer, who alone minted codes and whose
intake key every request was sealed to. Now intake runs on every `vrg` officer, each serving the
voters it admits (deviation X13): any `vrg` officer mints codes, an admission names the officer, the
voter seals its requests to that officer's key, and the officer that decided a registration takes
its association steps. With one officer holding a key, every answer is upstream's. Bringing a
second officer up on daemons also needed its device's user record, which an officer's `join` now
writes (upstream's `ensureAuthorityUser`), and a test-party daemon that admits the short
administration delays its own officer may propose.

Two faults the bench found on the way: a pass counted every member of the network against its
uses, so no network grew past 1,000 voters; and the store re-read and parsed its whole table on
every read.

*Officers as each other's peers.* Four officers taking eight joins at once ran slower than one
officer, and stalled past 500 voters. Three causes. An officer's arrival door did not know a voter
by the key its request carries (its peer-sync does), so the other officers' voters' paperwork
waited at the door, and each arrival rechecked the whole wait. Now an officer's door knows the key
of a request sealed to another officer's intake key; one sealed to its own still waits for its
peer-sync, so what upstream's scripts see of one officer is unchanged. A hub acknowledges a
member's push only after handing it on, and pushes run one at a time; two officers are both hubs,
so each waited on the other until the relay gave up after ten seconds. A courier now names the
party a record came from (the relay from the sender's hello, iroh from the sender's own word, used
only to schedule), and a hub waits only on a member's push. And a failed send was tried again only
by a later push, so a peer with nothing more to write left the party without it: the replicator
now pushes when the soonest wait is over.

With those in, four officers still slowed to two seconds a voter by 256 voters, and a profile put
nearly all of it in the arrival door's recheck. Three more causes. A record whose author the door
did not know yet was refused for good, and with several senders that happens in setup: an
officer's acceptance arrives from the new officer before the founder's invitation does, the
acceptance is set aside, and that officer never learns the new officer's key, so every one of its
voters' requests waits at the door. An arrival door now keeps such a record waiting for its author's
key and checks it in full once the key is held; a replicator also sends invitations before
acceptances, and a join's door admits a test party's short administration delay, as the arrival
door already did. The door's state of what it holds took a record cheaply only when it followed
every held record in canonical order, and with several senders almost none does: each arrival
rebuilt the state from the whole log. Order matters there only where two records key the same
name, since a name keeps its first key, so a record that keys only new names is now taken in any
order. And an officer acknowledged a join request only after sending the joiner everything it is
owed, so a transfer past the relay's ten seconds read as unreachable although the joiner was
admitted; the request is now acknowledged as it arrives, and the joiner waits for the answer under
its own deadline.

At two thousand voters a voter now and then waited a full minute for a challenge that never came.
An officer with two voters in flight ran two syncs at once; one took a voter's registration request
from the mailbox while the other, holding the same voter's association request, read the index
before the first stored the voter's key, and refused the request for good. A peer's syncs now run
one at a time, which also keeps one sync from overwriting the records another left waiting. The
door's any-order rule compares keys, not names: a voter's registration and association requests
give its name the same key, and treating that as a conflict rebuilt the state for every voter.
The door told its caller of each record it appended at the caller's next check, so the last record
of each turn went untold; the next turn found the log one record longer than its account and rebuilt
the account from the whole log, a few times for every voter. The door now tells the caller of that
last record as the turn ends, and the account is built once per daemon.

*Rejected.* Sending to every party of a push at once, sixteen at a time: on the bench each officer
then had sixteen sends in flight to voters whose daemons share one thread, their acknowledgements
fell past the relay's ten seconds, and the senders backed off. On phones each voter has its own
device; the bench cannot show that, so pushes stay one party at a time until a run can.

*Rejected.* A tree of relaying peers below the officers, before cohorts: cohorts split the work that
was serialised (intake) without a new replication shape. Sharding by a hash of the voter alone:
requests would cross officers through the founder for every step. Keeping upstream's founding-only
`mint` and sending every admission through the founder: the founder stays the bottleneck.

## Amendment, 2026-12-26: Substrait plans in the views and the Flight sidecar

*Context.* CoSys's published `@cosys/datafusion` and the Flight core in `cosys-work/cosys` take a
query as a Substrait plan as well as SQL text, since 2026-12-15; vt's own crates did not (Risav,
2026-12-26: "Add Substrait to vt's vendored crates too"). A plan lets a client that builds queries
as plans (a BI tool, another engine) ask the same view without vt parsing its SQL.

*Decision.* `native/views` and `native/flight-core` take Substrait plans, ported from those crates.

- **Two new dependencies** (rule 10): `datafusion-substrait` 55.2.0, DataFusion's own version, in
  both crates, with its default `physical` feature off: vt uses logical plans only, and that
  feature would turn on DataFusion's Parquet in `native/views`, which reads no file. It brings
  the `substrait` protobuf types and, at build time only, the generators that write them.
  `prost` (the version `datafusion-substrait` carries, pinned exactly) in `native/views`, to
  encode a produced plan; `native/flight-core` already depends on it. Neither lockfile moved an
  existing entry.
- **The views addon** exports `querySubstrait` (a plan in, rows out) and `sqlToSubstrait` (SQL in,
  plan bytes out) beside `query`; `src/views/views.ts` offers them as `runSubstrait` and
  `produceSubstrait`, present only where the loaded addon has them.
- **The Flight sidecar** answers `CommandStatementSubstraitPlan`. The plan travels in the same
  HMAC-signed, expiring ticket as SQL, which now says which of the two it carries.
- **Plans are held to the same rules as SQL.** The consumer resolves a read by table name among
  the tables handed in (the views) or the snapshot tables (Flight); a local-files read keeps only
  the file's last name, so it opens no file. Every consumed plan is checked with the read-only
  planner options before it runs, so a plan that would define, write or set anything is refused;
  DataFusion 55.2's consumer has no write relation at all, and the check holds if a later version
  adds one. A plan is produced only from SQL planned read-only. These are vt's additions: the
  published crates run a consumed plan without that check, and produce from SQL planned with
  DataFusion's defaults.

*Laws.* The view law gains its Substrait form: a plan answers the rows of the SQL it was produced
from, for every seeded log (`test/views/views.test.ts`), and plans from a writing statement,
garbage, and plans naming a table not handed in are refused. In Flight, requirement 5 of
`spec/flight-sql.md` covers plans (`substrait_plans_read_only_the_snapshot_tables`: a local-files
read of `/etc/passwd` and an insert are refused, the folder unchanged). Bisimulation is untouched:
no verb, record or replicated byte changes.

*Rejected.* Splitting `native/views` into a plain core and a napi door, as the published crates do,
so a Rust test could reach the views' plan path: the view law already runs through the built addon,
and one crate keeps the build script and the addon's name as they are.

## Amendment, 2026-12-28: `delivered` means kept

*Context.* A record that names one the peer does not hold waits at the door. It waited in memory only,
and its sender was already told `delivered`, so the sender never offered it again. A restart lost it.
Under an unfair schedule the same record is never collected, and convergence (law C6) assumes fair
delivery: every record that waits in a mailbox is collected at least once while it waits. That
assumption is worth nothing if the receiver then forgets what it collected.

*Decision.* A daemon keeps what waits in `waiting.sqlite`, before the arrival is acknowledged. At boot
the door reads it back and checks it again with the first arrival. The table is pen only: a record
that stops waiting gets a second row, and nothing is updated or deleted. No view reads it, and it is
not a storage box, so both stacks use the same one and `STORAGE_OPS` is unchanged.

When an arrival cannot be kept, the door throws `NotKept` and no courier acknowledges it, so the
sender offers it again. Any other error still counts as arrived; otherwise one malformed record would
hold up everything sent after it.

`Replicator.reoffer` hands a party again what it says it lacks, and skips the wait left by an earlier
failure. `send` uses it (ADR-0005, same date).

*Limits.* A door still keeps at most 10,000 waiting records and sets the rest aside in quarantine with
the reason. The boxes that wait inside one verb, such as an officer's `peer-sync`, live as long as the
call and keep nothing. Fair delivery remains an assumption about the network: a party that is never
online while a record waits for it does not receive it.

## Amendment, 2026-12-30: officers pass records on for each other

*Context.* An officer that joins knows only the officer it joined through, so with one founder every
record any officer wrote went to the founder, and from there to each of the others, one at a time,
each waiting for the one before. The founder's work for one record grew with the number of officers,
and it set how fast anyone could join or vote (`docs/review/2026-12-30-voting-wait-traced.md`).

*Decision.* An officer's peer seats the officers it admitted in a tree, itself at the root and at
most four below each (`src/officer-tree.ts`), and tells them the plan. Each hands records only to its
neighbours, all of them at once. A record crosses each branch once, from wherever it was written.
Voters and keyholders are handed records as before. With four other officers or fewer nothing
changes but the sending at once.

- **The plan says where to send, not who may read.** It is a message, never a record. The hub signs it
  with its peer key, which is its courier address, and an officer takes a plan only from a peer it
  joined through. A peer sends to a seat only once its own log holds that seat's user as an officer.
  Which address belongs to which officer is the hub's word, as it already was.
- **Seats are only added**, so a longer plan is a newer one. Each is written once to the peer's
  directory: an officer that starts again must still pass records on.
- **An officer that is away is passed over** after three sends in a row fail. The one above it sends to
  those below it, and they send above it. When the hub is away, those right below it send to each
  other. Until now nothing passed between officers while the founder was away.
- **The hub sends past an officer that has not acknowledged the plan**, so nobody is left out while
  plans travel.
- **Two officers that become neighbours compare first.** One asks what the other holds and is answered
  with range summaries (`src/ranges.ts`), and what differs travels. An officer that starts again does
  the same, where it sent its whole log to every officer.

*Law.* C6 is unchanged: peers that have handed each other everything hold the same shared records. A
law over random trees checks that the peers that are there stay joined whoever is away, and that both
ends of a branch agree on it (`test/boxes/officer-tree.test.ts`).

*Limits.* Every officer still checks every record. A record reaches the furthest of 100 officers in
four steps down the tree, or up to seven from one end to the other. At a million voters the range
summaries are coarse (4,096 ranges), so comparing resends more than what differs. An officer that acts
on a plan judges who is away from its own sends alone. The 2026-12-18 rejection of a tree of relaying
peers *below* the officers stands: these are the officers.
