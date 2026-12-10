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
