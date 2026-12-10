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
