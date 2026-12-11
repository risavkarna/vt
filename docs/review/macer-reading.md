<!-- A copy of the Claude Doc https://claude.ai/artifact/MMdfShQVZUAi2ZqiU9me6b, exported as Markdown on 2026-12-11 (revision 25). The doc is the original; this copy is kept beside the code it informed and is not edited here. Embedded diagrams are not exported. -->

# VoteTorrent through MACER: records, seals and state machines

Dec 10, 2026 · @Risav Karna

VoteTorrent's records already fit MACER closely. Its 80 tables are almost all insert-only and signed, its request lifecycles are guarded transitions, and its officer threshold signatures are a k-of-n seal under a co-signed rule. Three things separate it from MACER: rows that arrive by replication are not re-validated, the clock in its time checks is the writer's own and not a named witness, and the one-vote-per-ballot rule is settled by the strand's commit, a peer majority that MACER does not count as a seal.

This reading is of `gotchoices/votetorrent` at branch `feat/VoterConnectNetwork`, commit `a8b3835` (7 December 2026): the Quereus schema `votetorrent.qsql` (3,774 lines), the `workflows` package the apps and the `vt` command line share, the engine's DKG and key-release evaluators, the pool agent, and the design docs. Where the docs and the code disagree, this follows the code. VoteTorrent's states and checks are quoted as they stand; the MACER side is a proposal.

## At a glance

&#91;embedded content: VoteTorrent as wired boxes · 5 parties, 1 shared log\]

Each party is one box over the same strand. The only wire that carries no record is the pool between voters, whose messages are ephemeral and never retained, which is exactly MACER's not-retained ephemeral class.

## The five levels in VoteTorrent

Each MACER level has a counterpart already in the schema. The one level VoteTorrent lacks is a metatype for the election domain itself.

| MACER level | In VoteTorrent | Where it lives |
| --- | --- | --- |
| Metatype | Temporal (deadlines, the ten-event timeline, ISO-Z stamps), organisational (authority, administration, officer, scope), cadastral-like (district geometry, geohash). No electoral metatype: one vote per registrant per ballot, ballot secrecy and the voting window are written as table checks | `Election`, `ElectionRevision.Timeline`, `Admin`, `Officer`, `view Scope`, `RegistrantPublic.District` |
| Archetype | Implicit. Each table's checks decide how it may change: `NoUpdate`/`NoDelete` (append-only), signed `Status` transitions (categorical), counts against a threshold (monoidal with a bound), Merkle roots and sorted blocks (algebraic), expirations (ephemeral) | `CHECK on insert/update/delete` across the schema |
| Concept | A table with its declared columns, checks and digest. The schema is versioned as a whole (`schema-version`, migrations), not per concept | `packages/vote-core/schema/votetorrent.qsql`, `vote-engine/src/database/migrations` |
| Entity | One row, addressed by a random 32-byte id or by a CID over its digest (`InviteSlot.Cid`, `VoteBlock.Cid`, `RegistrantPublic.Cid`) | every table |
| Relation | Foreign-key checks (`exists (select 1 from ...)`) and digest bindings: a row names its target by id and the signature covers it | e.g. `VoteBlockVoter.BlockCid`, `KeyholderDkgBinding.InviteSlotCid`, `RegistrationDecision.ClosesRequestId` |

The signature is the strongest link to MACER. Almost every row is signed over `Digest('<Kind>', fields...)`, with the kind name as a domain tag, so a signature cannot move to another kind. MACER's "context string plus header and body" is the same idea. The difference is the bytes: VoteTorrent hashes a JSON-tagged digest of SQL values, and MACER signs float-free deterministic CBOR.

## Concepts by archetype

Most of VoteTorrent's state is categorical: requests, invitations, administrations and the election itself move along declared arrows. The tally is the one true monoid, and almost nothing is numerical, because the system records decisions and signatures, not measurements.

| Concept (table) | Archetype | Metatype | Relations (role → target) | Merge, and when it needs a seal |
| --- | --- | --- | --- | --- |
| `Scope`, `ElectionType`, `InviteType`, `QuestionType` | Categorical, discrete (identities only) | Organisational | none | Closed sets; adding a member is a schema change |
| `Authority` → `Admin` → `Officer` | Categorical: delegation paths from the primary authority compose | Organisational | `admin-of` → Authority; `officer-of` → Admin generation | A new generation is an arrow; competing generations need the `rad` quorum |
| `Admin` generation (`EffectiveAt`) and `AdminCancellation` | Categorical chain, with a 300 s pending window | Organisational, temporal | `cancels` → Admin | Cancel against take-effect is decided by `context.now`; see seals |
| `AdminSigning` + `OfficerSignature` + `AdminSignature` | Monoidal (signature count) with a lower bound, then a seal | Organisational | `session-for` → the digest; `signs` → session | Count merges in any order; the threshold rule is the seal rule |
| `InviteSlot` / `InviteResult` / `InviteCancellation` | Ephemeral, retained (expires), plus a categorical answer | Organisational | `answers` → slot; `cancels` → slot | Accept against cancel from one slot needs a seal |
| `Election` | Categorical object; immutable header | Temporal | `created-by` → Authority | Insert-only under a `mel` seal |
| `ElectionRevision` | Categorical chain `Revision n → n+1` | Temporal | `revises` → Election | Updated in place today; MACER writes each revision as a record that `supersedes` the last |
| `Ballot`, `Question`, `Option` | Algebraic (a ballot template with a digest) | Electoral (proposed) | `on` → Election revision | Confirmed under a `mel` seal; withdrawal is a separate arrow |
| `RegistrationRequest` / `RegistrationDecision` | Categorical: `p → a \| r`, plus `d` (closed as duplicate) | Organisational | `decides` → request; `closes-duplicate` → request | Approve against reject needs the `vrg` seal |
| `Registrant` (+ Public, Selective, Private tiers) | Categorical status `over a, s, r with every arrow allowed (the engine dropped its transition guard), and an` expiry renewed by a new date | Organisational; private tier is personal data | `tier` → CID of each payload | Status arrows need the `vrg` seal; tiers are salted commitments, as MACER S06 asks |
| `AssociationRequest` / `AssociationDecision` / `AttestationChallenge` | Categorical: `p → c → a \| r` | Organisational | `for` → Registrant; `revokes` → old DeviceKey | Each arrow needs the `vrg` seal |
| `Association` | Ephemeral, retained (expires); a grant | Organisational | `binds` → Registrant, DeviceKey | A newer association supersedes; `RevokesDeviceKey` retracts |
| `Keyholder`, `KeyholderDkgBinding` | Categorical seat; binding is a self-signed record | Organisational | `seat-of` → ElectionRevision; `via` → InviteSlot | Insert-only |
| `KeyholderDkgMessage` | Algebraic: an append-only transcript keyed by attempt and round | Cryptographic (no MACER metatype) | `round-of` → attempt | Monotone: every node folds the same signed rows to the same verdict |
| `ElectionKey` | Algebraic (group element and commitments) | Cryptographic | `agreed-by` → every Keyholder | Needs every named party (`AllKeyholdersAgree`, `NoDissent`) |
| `KeyholderShareRelease` | Algebraic share; count is monoidal with a bound `≥ k` | Cryptographic, temporal | `releases` → ElectionKey | Shares combine in any order; `k` reached unlocks the tally |
| `VoteBlock` | Algebraic: a set of encrypted entries, sorted by bytes, content-addressed | Electoral | `for` → Ballot, ElectionRevision | Set union; window check is temporal |
| `VoteBlockVoter` | Algebraic set keyed by (election, ballot, registrant) with a uniqueness bound | Electoral | `in-block` → VoteBlock; `voter` → Registrant; `signed-with` → Association | The uniqueness bound is an absence check and needs a seal |
| `ElectionTally` (block root, tally tree) | Monoidal (per-option histograms add up the tree) inside an algebraic Merkle tree | Electoral | `tallies` → ElectionRevision | Counting merges freely; publishing one result per revision needs a seal |
| `ElectionCertificationProposal` / `ElectionCertification` | Categorical: proposed → certified, outcome positive or negative | Electoral, organisational | `certifies` → ElectionTally | Positive against negative needs the `mel` seal |
| Pool messages (`present`, `merge`, `inform`, `form`, `sign`), rendezvous presence | Ephemeral, not retained | none | none | Never stored; only the committed block is a record |
| Directory geohash index and district GeoJSON | Algebraic: tiles on a space-filling curve | Cadastral | `covers` → Authority | This is MACER S18's tiling: geohash is a Z-order flattening, and a prefix is a key range |

## Seals: the steps that depend on an absence

Nine steps in VoteTorrent decide that something did not happen. Five already use a seal MACER recognises. Four rest on the writer's clock or on the strand's commit, and those are where MACER would ask for a named seal.

| Step | The absence it decides | How VoteTorrent decides it | MACER seal | Fit |
| --- | --- | --- | --- | --- |
| Approve or reject a registration, association, registrant status | No other officer decided the other way | `AdminSigning` digest, `OfficerSignature` per officer, `AdminSignature` once the `vrg` threshold in `Admin.ThresholdPolicies` is met | Quorum: `need` of named `parties` under a `seal_rule` the administration co-signed | Same shape |
| Create or revise an election, confirm a ballot, set registration policy, certify | Same, under `mel` | Same machinery, `mel` scope | Quorum `seal_rule` with `step` = that concept | Same shape |
| Change the administration | No other change is pending (D-08) and none was cancelled | `rad` quorum; a 300 s delay before `EffectiveAt`; `AdminCancellation` while `EffectiveAt > context.now` | Quorum for the change; the cancel window is a lease to the `rad` holders until `EffectiveAt` | Shape fits; the window is read from the writer's clock |
| Publish the election key | No keyholder dissents | `ElectionKey` needs a round-4 row from every participant with the same key, and none different | Every named party | Same shape |
| Revise before the deadline | The revision did not come after `RevisionDeadline` | `context.now < RevisionDeadline`, the writer's clock. The design names timestamp authorities (`Network.TimestampAuthorities`, `NumberRequiredTSAs`), but no check reads them | Witness timestamp named in advance | Gap: the witnesses exist in the record but are not checked |
| Cast inside the voting window | The block did not land after `accruingVotes` | `WithinVotingWindow`: `context.NowMs` against the timeline | Witness timestamp | Gap: writer's clock |
| Release a key share in time | No share was released before `releasingKeys` | Release tasks are only seeded once `now >= releasingKeys` (pull-and-seed); an early release is a validation anomaly in the design, not a check | Witness timestamp on the release | Gap: no check |
| One vote per registrant per ballot | No earlier `VoteBlockVoter` for that registrant and ballot | Primary key `(ElectionId, BallotId, RegistrantId)`; the block and its voter rows commit in one strand transaction, approved by the Optimystic cluster (four nodes by default) holding the blocks written | A quorum of named parties, a lease, or a declared path equation (next section) | Gap: a cluster majority is not a named party set |
| Publish one tally per revision | No other tally root was published for this revision | Primary key `(ElectionId, ElectionRevision)`, one officer's signature, the strand's commit | Quorum `seal_rule` over the publishers, or a lease to one officer | Gap: single signer, commit order decides |

Two places in the code already behave the way MACER would want for monotone work. The DKG evaluator folds the same signed rows to the same verdict on every node, whatever the arrival order. The vote sender treats another voter's "you already voted" as a hint and waits for its own `VoteBlockVoter` row before it believes it.

## State machines

Each party in VoteTorrent is a box in the sense of *Collaboration Is Composition*: a Mealy machine `Box R := Mealy R (List R)` whose inputs and outputs are signed records and whose state is a fold over the records it has seen. For each workflow below, the state set is what the fold computes, an input is a record arriving (or a witness tick crossing a timeline event), and the output is the list of records the box then writes. A transition marked **seal** is not monotone: it applies only once the named seal record is present, and until then the projection shows it as pending.

The election is one long chain driven by the timeline. The other machines hang off it: invitations and the DKG before voting opens, registration and association throughout, the ballot send during voting, and results after the keys are released.

&#91;embedded content: election lifecycle · 15 states, 5 sealed arrows, 2 gaps\]

Revisions can also happen before the key is agreed; the loop sits on keyed because each revision past that point needs a new key generation for the new revision.

### 1. Election revision (one per election, driven by the timeline)

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | `ProposedElection` + `ProposedElectionRevision` | proposed | signing task per `mel` officer |  |
| proposed | `AdminSignature` (`mel`) | created, revision 0 | `Election`, `ElectionRevision` | **mel quorum** |
| created | `InviteSlot` (type `k`) per seat | keyholders invited | invitations | `ik` quorum |
| keyholders invited | every `KeyholderDkgBinding` + `ElectionKey` | keyed | election public key | every keyholder |
| keyed, revision n | revision under `mel`, before `RevisionDeadline` | keyed, revision n+1 | new `ElectionRevision` (updated in place today) | **mel quorum**, deadline by writer's clock |
| keyed | tick ≥ `registrationEnds`, then `ballotsFinal` | registration closed, ballots final | none | witness (proposed) |
| ballots final | tick ≥ `votingStarts` | voting | none | witness (proposed) |
| voting | `VoteBlock` + `VoteBlockVoter` rows | voting | none | uniqueness per ballot (see seals) |
| voting | tick ≥ `accruingVotes`, `hashingVotes` | accruing, hashing | none; blocks refused from here | witness (proposed) |
| hashing | tick ≥ `releasingKeys` | releasing | `release-key` task per keyholder (pull-and-seed) |  |
| releasing | `KeyholderShareRelease`, count ≥ k | tallying | none | monoidal bound ≥ k |
| tallying | `ElectionTally` | validation | tally root | single publisher today |
| validation | `ElectionCertification` per authority | certification | outcome p or n | **mel quorum** |
| certification | tick ≥ `closed` | closed | none |  |

The ten timeline events are fixed in order by `resolve-election-timeline.ts`, all defaulting relative to `votingStarts`. A runoff is a new election, not a state of this one.

### 2. Signing session, the seal itself

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | `AdminSigning` (nonce, scope, digest, instigator's signature) | collecting, 1 | `Task` (`signature`) per other officer holding the scope |  |
| collecting, n | `OfficerSignature` over the same digest | collecting, n+1 | none |  |
| collecting, n ≥ threshold for scope | (count reached) | sealed | `AdminSignature` | the threshold is the seal rule |
| sealed | target insert or update naming the nonce | applied | the target row |  |
| collecting | task rejected by an officer | collecting | none; the session never advances on a refusal |  |

This box is MACER's `cosign` plus `seal_rule`, almost field for field. `Admin.ThresholdPolicies` is the rule's terms (`need` per scope), the administration that holds it is co-signed by its `rad` holders, and `AdminSignature` is the seal record. The one difference: the threshold is checked by the producer and bound into the row as `context.IsSignatureValid`, so a replica cannot recount it from the row alone.

### 3. Registration request

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | `RegistrationRequest` (sealed payload, requester's signature) on the staging strand | pending `p` | `registrant` signature task |  |
| `p` | approve, checklist bound into the decision, `vrg` threshold 1 | approved `a` | `Registrant` (+ tiers), `RegistrationDecision` `a`, published to the strand | **vrg quorum** |
| `p` | approve above threshold 1 | awaiting co-signers | session stays open |  |
| `p` | reject (reason) | rejected `r` | `RegistrationDecision` `r`, signed by the officer | **vrg** |
| `p` | another request for the same person approved with `ClosesRequestId` | closed as duplicate `d` | `RegistrationDecision` `d` |  |

`a`, `r` and `d` are terminal: `NoDelete` keeps a rejection as an attributable record, and the only legal update is the signed `p → a | r` step.

### 4. Association request (device binding and re-association)

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | `AssociationRequest` (new device key) | pending `p` | `association` signature task |  |
| `p` | officer approves the device | challenge issued `c` | `AttestationChallenge` (fresh nonce) | **vrg** |
| `c` | platform attestation over the nonce, verdict passes | associated `a` | `Association`, `AssociationDecision` `a` (with `RevokesDeviceKey` and match method `code` or `identity` for a re-association) | **vrg** |
| `c` | attestation fails or officer rejects | rejected `r` | `AssociationDecision` `r` | **vrg** |

The schema refuses a `p → a` skip: without the `c` step no nonce exists, so no attestation could be bound. The old device reads its own retirement from the replicated decisions (`resolveDeviceRetired`).

### 5. Registrant

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | approved registration | active `a` | `Registrant` | **vrg** |
| any of `a`, `s`, `r` | suspend, revoke or reinstate (typed confirmation for suspend and revoke) | `s`, `r` or `a` | `Registrant` with the new status | **vrg** |
| any | renew | same status | new `Expiration` | **vrg** |
| any | tick ≥ `Expiration` | expired (derived) | none |  |

Only an active, unexpired registrant with an unexpired association can sign a `VoteBlockVoter` row or be added to an election (`ElectionRegistrant`).

### 6. Invitation slot (authority, officer, keyholder, registrant)

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | `InviteSlot` (temporary invite key, expiry, admin nonce) | open | private share sent out of band | `iad`, `rad` or `ik` quorum by type |
| open | `InviteResult` accepted, with the digest of what the invitee will create | accepted | none |  |
| accepted | target rows (`Authority` + `Admin` + `Officer`, or `KeyholderDkgBinding`) bound to the slot | used | the new party | the digest binding |
| open | `InviteResult` declined | declined | none |  |
| open | `InviteCancellation` | cancelled | none | accept against cancel: no seal today |
| open | tick ≥ `Expiration` | expired | none |  |
| open | resend | open (new slot) | new `InviteSlot` with `ResendSalt` |  |

A keyholder invitation lasts 1 hour to 7 days, chosen on the first send only. The slot is a retained ephemeral in MACER terms: a grant with a window that stays on record after it lapses.

### 7. Administration change

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| current generation | `ProposedAdmin` + `ProposedOfficer` roster, `EffectiveAt` = now + 300 s | proposed | signing tasks for `rad` | refused while another change is pending |
| proposed | `AdminSignature` (`rad`) | promoted, pending | `Admin` + `Officer` rows | **rad quorum** |
| pending | `AdminCancellation` while `EffectiveAt > now` | cancelled | none | `rad` officer of the current generation |
| pending | tick ≥ `EffectiveAt` | current | `CurrentAdmin` view moves | writer's clock |

The design docs add an expiry: an administration that lapses without renewal can only be replaced by the primary authority. That is a lease in MACER's sense. The schema does not carry the expiry yet.

### 8. Key generation (DKG), one per election revision

&#91;embedded content: key generation per revision · 6 phases, at most 3 attempts\]

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| not started | keyholders bound, threshold in range, no pending invites | in progress, attempt 1, round 0 | own round-0 commit |  |
| not started | a condition above fails | blocked (no revision, no keyholders, threshold out of range, pending invites) | none |  |
| in progress, round r | a valid signed row from every live member for round r | round r+1 | own round r+1 message |  |
| in progress | a fault (malformed round, bad proof, invalid share, false complaint, round-4 mismatch) | restarting, attempt a+1 (cap 3), faulty keyholder disqualified | none |  |
| in progress | roster changed | restarting | none |  |
| round 4 | every member's `ResultKey` equal | complete | `ElectionKey` (any participant publishes) | every keyholder |
| restarting, attempt 3 | another abort, or the live roster below threshold | failed (terminal) | none |  |

This box is monotone: `dkg-evaluator.ts` runs the same pure function over the same signed transcript on every node, so no clock, arrival order or retry count changes a verdict. A round deadline (24 h) only flags overdue keyholders to officers.

### 9. Ballot send (voter device, per ballot)

&#91;embedded content: ballot send per ballot · 8 states, 3 terminal\]

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| (none) | voter submits | saved | vote signed and sealed on the phone ("Vote saved, not sent") |  |
| saved | send, rendezvous reachable, no `VoteBlockVoter` row yet | pooling | vote encrypted to the election key; `present` |  |
| saved | a `VoteBlockVoter` row for this registrant and ballot is already there | done, sent | none |  |
| pooling | `merge` from a better pool | member | `merged`, then `ack` on `inform` |  |
| pooling | pool full (16), quiet 20 s, or 60 s before close, size ≥ 3 | signing | `form` with the block digest |  |
| member | `form` that holds this voter's unaltered entry | signing | consent signature (one prompt, 120 s) |  |
| signing | every member signed | committing | one strand transaction: `VoteBlock` + `VoteBlockVoter` rows | uniqueness (see seals) |
| signing | a refusal or a duplicate | pooling | re-form without them |  |
| committing | commit lands | done, committed | block CID recorded per ballot |  |
| any | voting closes, pool still below 3 | stopped, deadline | vote stays saved on the phone |  |

The pool messages are ephemeral and never stored. Only the committed block and its voter rows are records, and the voter rows carry the device's P-256 signature over the block CID and block id.

### 10. Results and certification

| From | Input | To | Output | Seal |
| --- | --- | --- | --- | --- |
| locked | `KeyholderShareRelease` rows, count < k | locked | none |  |
| locked | count reaches k | unlocked | key rebuilt locally, every block opened, tally tree built, key wiped | monoidal bound |
| unlocked | officer confirms block and vote counts | published | `ElectionTally` (block root, tally root) | single officer today |
| published | any device recounts | compared | match, differs, or invalid |  |
| published | `ElectionCertificationProposal` | proposed | `certification` tasks above `mel` 1 |  |
| proposed | `AdminSignature` (`mel`) | certified | `ElectionCertification`, positive or negative, one per authority | **mel quorum** |

Counting is monoidal: block histograms add up the tree in any order, so every device reaches the same root. Publishing is the only step here that picks one result.

### 11. A vote under time-based MACER (proposed in review)

This machine is not in VoteTorrent today. It is the shape the review settled: pen only, strike-outs inside an edit window, and a close witnessed by the election's TSAs. The state is never stored; it is computed from the records, the seals and the witnessed time.

| From | Arrow (a new record) | To | Guard |
| --- | --- | --- | --- |
| none | cast v1 | Open | Registrant on the sealed roll; stamp inside the voting window |
| Open | strike out vN, cast vN+1 | Open | Names vN; same registrant; witnessed stamp before the window close; no limit on count |
| Open | window close seal | Sealed | Stamps from at least NumberRequiredTSAs declared TSAs |
| Sealed | strike-out | refused | Any stamp after the close |
| Sealed | cast in the common casting period, then counted by everyone | Counted | Only the final version leaves the voter's devices |

```mermaid
stateDiagram-v2
  [*] --> Open: cast v1
  Open --> Open: strike out vN, cast vN+1
  Open --> Sealed: window close, witnessed by TSAs
  Sealed --> Sealed: later strike-out refused
  Sealed --> Cast: final vote enters a pool in the common casting period
  Cast --> Counted: everyone counts together
  Counted --> [*]
```

**Settled (Risav, 10 Dec).** The vote is the last version the voter settles on, and the version graph is private: it lives append-only on the voter's own devices and never reaches pool or block formation. Only the final vote is cast. Every voter casts in one common casting period, so pools form from the whole electorate at once, and everyone in the network takes part in counting. The sealed final set can also be anchored in a blockchain or any durable immutable store. This replaces the pool agent's continuous forming (when full, after 20 s of quiet, or 60 s before close) with forming in the casting period only.

### Sereus terms used above

From `gotchoices/sereus`, `docs/concepts.md`. A **party** runs a **cadre** of nodes that share a private control database. A **strand** is an invitation-only SQL database shared among parties on its own network, running a signed app schema (an **sApp**). Optimystic stores each block on a **cluster** of nodes, four by default, which approves commits to it. That cluster majority is what "strand commit" means in this doc. **Sereus Fabric** is the whole stack. CoSys uses none of it.

## What would change under MACER

1. **Every replica validates what it receives.** VoteTorrent's checks run only when a row is inserted through the peer's own Quereus. The schema says so itself (note 62-48): cadre-core registers no validator for replicated rows, and its pending policy defaults to accept. MACER's insert path verifies the signature, checks the device chain and runs the concept's validator on every arrival, so a row from an old build or a raw client is refused everywhere, not only where it was written.
2. **Transitions become records, not updates.** `RegistrationRequest.Status`, `AssociationRequest.Status`, `ElectionRevision.Revision`, `Registrant.Status` and `Network` change by guarded `UPDATE`. Under MACER each arrow is its own signed record that names its source (`decides`, `supersedes`), the request row never changes, and the current state is a fold over the arrows. The guards carry over unchanged as the concept's declared arrows.
3. **Time checks name their witness.** Revision deadline, voting window, early key release and the admin-change window all read `context.now` from the writer. The network record already names timestamp authorities and a required count. A MACER `seal_rule` of witness kind would make those the only clock a deadline is read against.
4. **One vote per ballot gets a named seal or an equation.** Two ways fit MACER. (a) A `seal_rule` naming the authority's peers (`AuthorityPeer`) as the quorum for the ballot's uniqueness scope, or a lease to one of them per ballot, which is the single-writer home the Durable Objects notes describe. (b) Accept every block as monotone and declare a path equation for duplicates: when two committed blocks hold the same registrant for one ballot, both entries are excluded, or the one with the earlier witness stamp counts. The validation invariants in `doc/election.md` already count duplicates as disputed votes for the runoff margin, so (b) needs no new coordination, at the cost of a wider disputed count.
5. **Tally publication gets a quorum.** Certification already uses a `mel` proposal and co-signatures. Publishing the tally could use the same session, so two officers cannot each publish a root and let commit order choose.
6. **An electoral metatype.** Its invariants would be: one counted vote per registrant per ballot, no link between a vote entry and its voter entry outside the sealed block, and every vote stamped inside the revision's voting window. Adding a metatype is a kernel change with its own ADR.
7. **Cryptographic values need a home.** Keys, shares, commitments and ciphertexts have no MACER metatype. They are algebraic values with group laws; a small cryptographic metatype (curve named, encoding fixed) would stop the `M`/`P` curve fallback the schema now resolves at check time.
8. **Bytes.** JSON-tagged `Digest(...)` over SQL values would become deterministic CBOR, read through a lens per schema version for existing networks, the way ADR-37 §12 treats canonical-JSON rows.
9. **Immutable records in every schema.** No table in any schema, the new registration schema included, takes UPDATE, DELETE or INSERT OR REPLACE. The engine refuses them on fact tables, so immutability is fenced by the store as well as tested. Current state is always a view over the records.
10. **Votes get a temporal edit window.** While the window is open, privately on the voter's own devices and never in a pool, a change is a strike-out, written in pen: a new record that strikes the earlier version and cites it. Nothing is erased; struck versions stay in the log, strike-outs are allowed until the window closes and capped by time, not by count, and the latest unstruck version is the live vote. No pencils and no erasers: no store anywhere offers overwrite or delete. A witness seal at the window's end fixes that version as the immutable vote; later versions are refused. One data model holds across time and states: time-based MACER.
11. **Timestamp authorities wherever the spec asks.** Revisions before the cut-off, key share release, signed tree nodes and anomaly records each carry stamps from the election's declared TSAs, at least NumberRequiredTSAs of them, checked on every replica.
12. **Pool timers are declared.** The pool agent's timers (20 s quiet, 60 s before close, 120 s to sign, 60 s coordinator silence) become an ephemeral concept with its rules stated, so the agent is log-determined apart from that declared part.
13. **One handler behind every door.** The apps, the `vt` CLI and any agent tool call the same workflow handler, and a differential checker runs the same seeded inputs through each door.
14. **Agents draft, people sign.** Votes, seals, certifications and officer signatures are reserved kinds that an agent key alone cannot sign.
15. **Every state machine is a Lean model.** Each of the state machines above becomes an inductive type of states and arrows with its invariants proved (allowed arrows only, fold determinism, seal finality, one counted vote per ballot), and the TypeScript is property-tested against that model. No step ships without its law.

## Sources

VoteTorrent, all at commit `a8b3835` on `feat/VoterConnectNetwork`:

- [votetorrent.qsql](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-core/schema/votetorrent.qsql), the schema and its checks
- [workflows/src/authority](https://github.com/gotchoices/votetorrent/tree/a8b3835/packages/workflows/src/authority) and [workflows/src/voter](https://github.com/gotchoices/votetorrent/tree/a8b3835/packages/workflows/src/voter), the shared app and CLI workflows (registration approval, admin change, registrant lifecycle, continuity, key release, vote sending, timeline)
- [dkg-evaluator.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-engine/src/keyholder/dkg-evaluator.ts), [release-window.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-engine/src/key-release/release-window.ts), [pool-agent.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-engine/src/pool/pool-agent.ts)
- [keyholder/models.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-core/src/keyholder/models.ts) (DKG phases), [election/models.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-core/src/election/models.ts) (timeline events)
- [doc/election.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/election.md), [doc/administration.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/administration.md), [doc/registration.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/registration.md), [doc/votetorrent-status-2026-11-02.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/votetorrent-status-2026-11-02.md), [doc/vt-workflow-coverage.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/vt-workflow-coverage.md)

MACER and the box model, in `cosys-work/tda` at `ccd44c9`: ADR-37 (the records meta-schema, §3 archetypes, §5 categorical, §11 `seal_rule`, §13 Mealy semantics), `spec/Macer/Box.lean`, and *Collaboration Is Composition* (November 2026). The project's MACER handoff note of 24 November 2026.
