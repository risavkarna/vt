# ADR-0001: Pen-only records in every schema

**Status:** Proposed, 2026-12-10. From Risav's review comments of that day ("no pencils and
erasers"; "immutable data structure overall in the db across all schemas").

## Context

vt is written pen only from its first line. This ADR records why, and where upstream VoteTorrent
differs, so the bisimulation (ADR-0009) knows which stored shapes are allowed to differ.

VoteTorrent's schema already marks most tables `NoUpdate`/`NoDelete`. The schema itself notes that
only the separate update and delete forms refuse, and the combined form does not. The engines still
change rows in place. At `a8b3835`:

| Engine (`packages/vote-engine/src/`) | Writes in place |
| --- | --- |
| `registration/registration-engine.ts` | `update Registrant`, `update RegistrationRequest`, `delete from ElectionRegistrant`, `ElectionRegistrationField`, `ElectionDisclosurePolicy`, `insert or replace into ProposedBallot` |
| `association/association-engine.ts` | `update AssociationRequest` (twice), `delete from Association` (twice) |
| `election/election-engine.ts` | `insert or replace into ProposedBallot`, `delete from Keyholder`, `Task`, `BallotSignatureTaskExtension` |
| `keyholder/keyholder-dkg-engine.ts` | `delete from Keyholder` |
| `network/network-engine.ts` | `update Network` |
| `user/user-engine.ts` | `update User`, `delete from UserKey` |
| `authority-config/authority-config-engine.ts` | `delete from AuthorityPeer`, `delete from PollingDevice` |
| `tasks/*-tasks-engine.ts` | `update Task`, `update RegistrationRequest` |

Registration now has its own schema upstream. That push had not reached GitHub on 10 December 2026,
so vt starts without that split and takes it when it lands (plan task 3.6).

## Decision

1. **No store anywhere offers overwrite or delete.** Every table of every schema is append-only. The
   store's write path refuses `UPDATE`, `DELETE`, `REPLACE`, `INSERT OR REPLACE` and upserts on fact
   tables, so the rule is fenced as well as tested.
2. **Transitions become records.** Each guarded `UPDATE ... set Status` becomes a signed transition
   record that names its source (`decides`, `supersedes`). The request row never changes. The current
   state is a fold over the transition records. The guards in today's checks carry over as the
   concept's declared arrows (registration `p→a`, `p→r`; association `p→c→a`, `p→c→r`).
3. **Removal is a record.** A `delete from` becomes a retraction record (`retracts`) that names the
   row. Views leave retracted rows out.
4. **Local working state is declared.** Task queues and device-local caches that are not facts are an
   ephemeral, not-retained concept in a store that is not replicated. The fence lists them by name; an
   unlisted table is a fact table.

## Laws

A4, T1 (`docs/spec/laws.md`). Fenced by the write path; proved on the model (`log_mono`).

## Rejected

- **Keep `UPDATE` for status columns.** A status column is a fold that someone stored. Storing it
  loses the history the seals need.
- **Soft delete with a flag column.** A flag is an update by another name.

## Amendment, 2026-12-11: upstream's tables as vt's concepts

Plan task 1.1 maps each of upstream's 80 tables at `a8b3835` to the concepts that hold its facts, in
`src/schema/upstream-tables.ts`, with the concepts in `src/concepts.ts`. The decisions above become
these rules.

1. **A row upstream changes in place is a record that supersedes the one before**: the network, an
   authority, a user, a registrant's status, an election's revision, a ballot, the per-election
   policies, an intake policy, and every edited proposal.
2. **A row upstream deletes stays, and a `retraction` record names it** (decision 3). The ten tables
   whose rows upstream removes or revokes as a signed act (a user key, an association, a keyholder, a roll
   entry, the three per-election registration policies that can be dropped, an authority peer, a
   polling device and a bridge key) map to `retraction` as well as to their own concept, and a test
   keeps it so.
3. **A proposal and the act that carries it out are records of their own.** A `*_proposal` record
   names what it `revises`; the record that carries it out names it with `enacts`. Upstream's
   AuthorityIntakePolicy, which keeps proposals as negative revisions in the same table, maps to two
   concepts, `intake_policy_proposal` and `intake_policy`.
4. **A table that holds part of one fact maps to that fact's concept**: a ballot's questions and
   options to `ballot`, a proposed administration's officers to `admin_proposal`, every task
   extension to `task`, and the staging tables to the request or answer they carry, since the courier
   box replaces upstream's strand.
5. **What vt can compute from records it keeps is a view, not a record.** AdminSignature (a signing
   session's threshold reached) is a fold over `cosign` records; UserEvent (a user's history) is a view
   over the user's records and their retractions; TidHighWater is a counter vt does not need, since a
   record is named by its content id. Two tables nothing upstream writes, Onboarding and
   ProposedOfficerUser, have no concept either. Each says why in the mapping.
6. **The metatypes are ADR-43's.** An election's records are `electoral`; keys, key shares and the
   key-generation messages are `cryptographic`; the network's governance is `organisational`.
7. **Where a record may be held decides its registry.** The shared registry admits what every party
   replicates. An authority's officers also admit what they hold among themselves (a registrant's
   private and selective details, an association's attestation, access events and attestation
   verdicts). A party's own devices also admit its tasks (decision 4) and, for a voter, the drafts
   (ADR-0005). A final vote is in no registry: it waits in the pool until it is in a block (law T9).
8. **Every door checks the registry** (law H3): `World.publish` refuses, the world's arrival step and
   a daemon's courier door quarantine with the registry's reason. Until plan 1.3 validates arrivals,
   a daemon quarantines a declared record too, as `unvalidated`.

A concept no upstream table holds is vt's own, under its deviation row: `witness_stamp` (X3),
`roll_final` and `result_seal` (X4), and `anchor`, `vote_draft` and `final_vote` (X5). The mapping
test fails on any other.

## Amendment, 2026-12-11: an officer daemon's local working state (plan 2.1)

Under §4, two kinds of file in a peer's directory are local working state, never replicated and
never rewritten: the vault (`vault/token.check`, `vault/officer.key`, `vault/officer.pub`, each
written once) and `recents.log`, an append-only list of the events that order the networks the peer
knows. The recent list is a fold of those events, so nothing in it is updated in place.

## Amendment, 2026-12-11: an election's registration policy (plan track 3)

Upstream deletes and replaces the rows of an election's registration policy
(`ElectionRegistrationField`, `ElectionDisclosurePolicy`, `ElectionAttestationPolicy`). Under
decision 3 vt keeps each record: a removal is a `retraction` naming the record it removes, and the
attestation requirement, one row per election upstream, is a record that `supersedes` the one
before. A change of a question or an audience is upstream's own sequence, a retraction and then a
new record, each signed, so the stored name takes the casing of the latest write and the signature
count matches. The view keeps every record of the election that no retraction names, and a
requirement that a later one superseded stays superseded when that later one is retracted, so
removing the requirement returns to the default as upstream's delete does.

A retraction is valid only of a policy record, by an officer holding `mel` for the election's
authority at its stamp; a retraction of any other concept is refused until the engine that owns
that concept says how it is retracted. Two retractions of one record are both valid: a view reads
a set, so a second changes nothing, and refusing it would make validity depend on arrival order.
Rejected: a `removed: true` field on a superseding record, which upstream's table mapping
(`src/schema/upstream-tables.ts`) already names as `retraction`.

## Amendment, 2026-12-11: an officer's intake keys (plan track 3)

Under §4, an officer's intake keys are local working state as the vault is: each generation is a
write-once secret file and a public-key file written after it (`vault/intake/<n>.key`, `<n>.pub`),
and a newer generation never overwrites an older one. What other parties see is the
`user_encryption_key` record the officer signs; a newer one supersedes it. The intake policy is a
record per revision, each superseding the one before, where upstream inserts numbered rows.
