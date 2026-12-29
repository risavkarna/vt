# Deviation register

Where CoSys `vt` (C) fixes or improves VoteTorrent's core specs, so it may differ from upstream `vt`
(U). The bisimulation (ADR-0009) holds modulo exactly these rows. Upstream commit: `a8b3835`.
No row may weaken the voting intent, I1 to I15 in ADR-0000 (amendment of 2026-12-10); each row's
ADR says which intent rows it touches.

| # | Deviation | Kind | ADR | Verbs touched | The checker compares instead |
| --- | --- | --- | --- | --- | --- |
| X1 | Pen only: no stored row is updated or deleted; transitions and removals are records | fix | 0001 | none observable | the views only; stored shapes are not compared |
| X2 | Every replica validates what it receives; bad rows are quarantined | fix | 0002 | reads after a raw replicated row | C never shows a row U's readers would drop; C also lists it under quarantine |
| X3 | Deadlines are witness seals from the declared TSAs, never the writer's clock | fix | 0003 | `revise-election`, `release-window`, `keyholder release`, `voter send` near a deadline; added: `tsa stamp`, served by the TSA doubles | inside the witnessed margin C may answer `waiting for witnesses` where U proceeds |
| X4 | Roll final and result are quorum seals | improvement | 0004 | `publish`, `results`, `certify-election`, registration verbs after the roll closes; added: `officer roll-final` | C answers `pending` until the officer quorum signs where U publishes on one signature |
| X5 | Private drafts, a witnessed close, one common casting period | improvement | 0005 | `voter cast`, `voter send`, `voter receipt`, `results`; added: `voter drafts`, `officer anchor` | `cast` may repeat and each repeat strikes the last draft; `send` is refused outside the casting period; only the final vote is ever sent |
| X6 | Electoral and cryptographic metatypes; CBOR signatures | improvement | 0006 | `export-founding-bundle`, `import-founding-bundle`, `inspect-founding-bundle` | bundles are not exchanged between U and C; each side's own round trip is checked |
| X7 | Agents draft, people sign | improvement | 0007 | reserved verbs called with an agent key | C refuses; U has no agent keys, so the script runs this only against C |
| X8 | Cadre and strand verbs map to CoSys equivalents on the default stack, and reach real cadres and strands on the bridge (ADR-0010) | presentation | 0000, 0010 | `owners`, `add-owner`, `remove-owner`, `owner-key`, `sync-status`, `peer-sync`, `readback`, `mint`, voter, officer and keyholder `join`, the registration ceremony (`register`, `stage-association`, `read-decision`, `answer-challenge`, `registrations`, `association-requests`, `approve`, `refuse`), the registrant roster (`registrants`, `registrant`, `set-registrant-status`, `associations`, `attestation-challenges`, `remove-attestation-challenge`), accepted devices (`remove-association`, voter `registration-code`), re-association (`reassociations`, `reassociation-review`, `approve-reassociation`, `reject-reassociation`, voter `reassociate`, `reassociate-advance`, `reassociation-status`, `device-retired`), `disclosure-preview`, the dashboard pairing (`dashboard-code`, `paired-browsers`, `revoke-browser`) | mapping per verb, written below when each verb is built; `readback`, `mint`, `join`, `peer-sync`, the ceremony and the owners are written, the others are `open` |
| X9 | Upstream's unsigned officer writes are private drafts until a person signs them | improvement | 0007 | `revise-election`, `keyholder-policy` (propose), `withdraw-ballot`, `task-sign --reject`, `resend-invite`, `cancel-invite`, then `elections`, `election`, `tasks`, `task-sign`, `invites` and `accept-invite` on another officer | the writer's own reads compare as upstream's; another officer's reads are compared only after the draft is signed |
| X10 | Invitation keys are Ed25519 (U: secp256k1), and an admin task's key is vt's own hash of its session and officer (U hashes a task row C does not store) | presentation | 0007 (amendments 2026-12-11, 2026-12-12) | `invite-officer`, `invite-authority`, `accept-invite`, `resend-invite`, `invite-keyholder`, keyholder `accept` and `decline`, `tasks`, `task-sign` | a share file is named as `<private file>` and each side accepts only its own shares; a slot is `<slot>` and a task key an id, so neither side's key bytes are compared |
| X11 | A user's id is H16 of its signing key, so replacing the key would make the user another user and orphan every record it wrote. Upstream's user id is a random id with a keyring beside it. `replace-signing-key` is refused, and its answer says why | presentation, open | 0007 (amendment 2026-12-15) | `replace-signing-key` | C answers `signing-key-is-user-id` and changes nothing; U replaces the key under the recovery key |
| X12 | Interest sets: a voter's peer receives the shared records its views read and their ancestors, not every registrant's paperwork; officers and auditors receive everything. A voter receives only its own vote block, consent and block stamps, and its `results` read fetches the election's counted records from an officer before it recounts (later the same day). Upstream's members hold the whole strand | improvement | 0010 (amendment 2026-12-17) | voter and keyholder `join`, and voter `join --audit true` (C only), replication to members; every voter and keyholder read verb | the answers, which the three-way scripts compare unchanged; stored record counts are not compared |
| X13 | Officer cohorts: intake runs on every `vrg` officer, each serving the voters it admits. Any `vrg` officer of the network's authority mints voter codes (upstream: the founding officer only), naming the network's founder in the code; an admission names the admitting officer, and the voter seals its registration and re-association requests to that officer's intake key (else to the officer a hash of the request picks); the officer that decided a registration takes its association steps. An officer's `join` publishes its device's user and key under `--user-name` (upstream's `ensureAuthorityUser`), so the device can accept an officer invitation. A daemon run for a test party admits on arrival the short administration delays its own officers may propose (`Doorway.adminDelayMs`). A pass counts the members it admitted, not every member of the network. An officer's arrival door knows a voter by the key of a request sealed to another officer's intake key, so it takes the other officers' voters' paperwork (a request sealed to its own key still waits for its `peer-sync`, as upstream reads it); a hub waits to hand on only a member's push, not another officer's, and a failed send is tried again when its wait is over. An arrival door keeps a record by an author it does not know yet waiting for the author's key instead of refusing it, and an officer acknowledges a join request before it sends the joiner what it is owed | improvement | 0010 (amendment 2026-12-18) | `mint` by a non-founding `vrg` officer, officer `join` with or without `--user-name`, `register`, `reassociate`, `peer-sync`, replication of a short-delay administration change | with one officer holding an intake key every answer the scripts compare is upstream's; a non-founding officer's `mint` succeeds where U refuses `not-founding-officer` |
| X14 | A vote counts when the declared TSAs stamped its block in time, and `sent` means an officer holds it. Every member of a pool delivers the block; a block that cannot count sends its voters back to pool again. The result seal lists the blocks it counted | fix | 0004, 0005 (amendments 2026-12-28) | `voter send`, `results`, `publish` | C adds `counted` beside a ballot's `sent`, removed before the comparison (`withoutAdded` in `test/diff/read-verbs.test.ts`); C may answer `not-sent` with `undelivered` or `already-voted`, and pool again, where U answers `sent` |
| X15 | A flag's value may start with one dash: `--nonce -abc` reads as `--nonce=-abc`. About one random base64url value in 64 starts so, and was refused as a short option. A dash and one letter (`-n`) is still refused, as is a dash word after a flag that takes no value | fix | 0009 (amendment 2026-12-28) | every verb, at the command line only | nothing: scripts draw no such value, and every argument list they do draw reads as before |
| X16 | Pools while voters keep arriving: besides the quiet rule, the rendezvous forms a pool once nineteen keys are present, or once at least three have been for three quiet windows, and leaves the newest three waiting so that the last to arrive have a pool. A key's quiet window counts up to 60 s. Upstream closes a pool when it is full, after a quiet time, or 60 s before voting closes | improvement | 0005 (second amendment 2026-12-29) | voter `send` | the answers of `send`, which are unchanged; which voters share a pool is not compared |

Registration schema separation is not a deviation: C follows it when upstream lands it.

## X8 per verb

**`owners`, `owner-key`, `add-owner` and `remove-owner`** (written 2026-12-15, plan 2.1). U keeps
the cadre's owner keys in its control database and removes one with `CadreNode.removeOwner`, which
re-vouches the rows the removed key vouched. C keeps the owner set as this peer's own append-only
`owners.log`, as a cadre invitation is (ADR-0001 §4), so a removal is one local entry and there is
nothing to re-vouch. Arguments, the order of checks, refusal codes and the last-owner and self
blocks are U's; `remove-owner` completes the removal as U's does at `1261a4c`.

At the pinned commit `a8b3835` the removal itself does not complete upstream: a well-formed
removal is refused `remove-owner-failed` (the cadre removal throws and
`workflows/src/authority/cadre-owners.ts` maps it to `failed`), where C removes the entry and
answers `removed: true`. So `remove-owner` is a deviation at the pin: served and covered by the
daemon test in `test/verbs/owners.test.ts`, not drawn by differential scripts, and its success is
not compared. The other owner verbs compare as the table below writes them.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `owners`: `key8` | the last 8 of the owner key, in U's base64url | an id |
| `owners`: `label`, `isThisPeer`, `thisPeerIsOwner` | the same as U's | equal |
| `owners`: `removable`, `block` | U's `removalBlock` over C's set: `last-owner`, `self`, `not-an-owner` or null | equal |
| `owner-key`: `keyFile`, `key8` | the 0600 file written and the key's tail | `keyFile` kind only; `key8` as an id |
| `add-owner`: `key8`, `added` | the key's tail and whether the set gained it | `key8` as an id; `added` equal |
| `remove-owner`: `key8`, `removed` | the key's tail and whether the entry went, which U's `removed` answers too | `key8` as an id; `removed` equal |

**`readback`** (written 2026-12-10, plan 0.3). C answers with U's field names and meanings. Where
U reports its libp2p node and cadre, C reports its own link to its relay and its own owner set. Since
plan 0.6 (2026-12-11) the link fields are the courier box's `status()`: the loopback relay's link
here, and on the bridge (ADR-0010) the real libp2p node, as U's are:

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `role`, `label`, `bootN`, `recreated`, `recentCount`, `authPrompts`, `acceptTokenAttestations` | the same as U's | equal |
| `peerId8`, `recent0` | the last 8 characters of the peer id, the first 8 of the latest network hash | ids, by first appearance (ADR-0009) |
| `circuitReady`, `circuitViaRelay` | the link to the relay named in `relay.env` is up, with no direct address | equal |
| `circuitAddrs` | addresses at which other peers reach this one through the relay | one or more on both sides: U shows one per relay transport (two on the loopback relay), C shows one |
| `nonCircuitAddrs` | direct addresses (always 0) | equal |
| `controlConnections` | open connections to the relay: C keeps one link, where U holds one per relay transport and, after a `join`, one to the member it joined through | one or more on both sides (since 2026-12-11, `join`) |
| `ownerSetTag` | the first 8 hex of SHA-256 over the sorted owner keys, one per line, then `:` and their count; `null` on a voter | equal when the set is empty (`e3b0c442:0`); otherwise the hash as an id and the count equal |
| `ownerTrust` | `ok` while every owner key is one the peer pinned; `null` on a voter | equal; other classes come with `owners` |
| `rssMb`, `heapUsedMb`, `uptimeMs` | the same as U's | host measures and bookkeeping time: kind only (ADR-0009) |

**On the bridge stack** (written 2026-12-15, plan 7.5). With `--stack bridge` the link fields read
from the libp2p courier's `status()` instead of a relay's: `circuitViaRelay` false, `circuitAddrs`
and `controlConnections` 0, `nonCircuitAddrs` 1 while the node listens, so the table's `equal`
rows do not hold there and are not claimed to. The three-way differential
(`test/diff/three-way.test.ts`) compares the five link fields as one derived field, `link`: up when
the courier reports any address or connection, on all three runs alike. The default stack's
comparison is unchanged and stays exact in the process differential.

**`dashboard-code`, `paired-browsers` and `revoke-browser`** (written 2026-12-12, track 1). U's
pairing code is a statement the officer signs (network, user, nonce, expiry), a one-use cadre
invitation for the browser's machine, and the founding anchor. C's code (`src/governance/pairing.ts`,
`src/verbs/dashboard.ts`) carries the same parts in its own wire form, `cosyspair1.`: the statement
with the officer's key and signature, and a `cosysjoin2.` join code over a one-use pass that runs 14
minutes, as U's does. The peer keeps each pairing in its own `paired-browsers.log`, as U keeps its
pairing table. A revocation is a `PAIRING_REVOCATION` record the officer signs once, over the user and
the nonce, as U's revocation row is; removal stays `removal-pending` until the browser's machine is
gone, which with no browser connected it never is. Arguments, the order of checks, refusal codes,
prompt counts and the 0600 code file are U's.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `dashboard-code`: `codeFile`, `chars` | the file written, the length of the code in C's wire form | kind only |
| `dashboard-code`: `expiresAt` | the code's expiry, 19 characters, UTC | kind only |
| `paired-browsers`: `nonce`, `label`, `state`, `lastSeenAt` | the same as U's | `nonce` as an id; the others equal |
| `paired-browsers`: `mintedAt` | when the code was minted | kind only |
| `revoke-browser`: every field | the same as U's | equal; `ms` kind only |

**`mint` and voter `join`** (written 2026-12-11, track 3). U's join code is a cadre invitation plus
the network's founding anchor. C's code (`src/governance/join-code.ts`) carries the same parts in its
own wire form, `cosysjoin2.`: the anchor (the network, its founding officer's key, and the digest of
the six founding records), a one-key pass the officer's peer minted and holds (`src/cadre.ts`), and
the addresses that reach that peer through its relay. As U's mint asks no token, the pass is the
peer's own local state, as a cadre invitation is, and no record is signed for it. A voter joins by
sending the officer's peer a request signed with the pass; that peer admits it while the pass runs
and has uses left (U's 1000 uses and 30 days), and sends the network's shared records, which the
voter takes through a door only if the founding ones hash to the code's digest. Arguments, the order
of checks, refusal codes and the 0600 files in a 0700 `secrets` directory are U's.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `mint`: `v`, `memberAddrsCircuitOnly`, `expiresAtPresent`, `fingerprintEqual`, `networkName8` | the same as U's; C's code is version 2 after the U code it stands for | equal |
| `mint`: `codeFile`, `fingerprintFile` | the files written | kind only |
| `mint`: `chars` | the length of the code in C's wire form | kind only |
| `mint`: `members` | addresses of the officer's peer in the code | one or more on both sides |
| `join`: every field | the same as U's (`outcome` `joined` or `already-joined`, `admittedVia` `redeemed` or `already-member`, four steps or three) | equal; `ms` kind only |

**The registration ceremony: `register`, `stage-association`, `read-decision`, `peer-sync`,
`registrations`, `association-requests`** (written 2026-12-11, track 3). U's voter stages its
sealed registration and association requests on the authority's strand, and the officer's
`peer-sync` imports them from it. C's voter signs the same two requests as records
(`src/election/ceremony.ts`) and deposits them in the courier mailbox of each officer party it
joined through; the officer's `peer-sync` empties its mailbox and takes each through the arrival
door, which knows a voter it has never seen by the key the request carries (its author is that
key's user id). U seals the registrant's three tiers to an officer's intake key; C seals the same
tiers to the same key, an X25519 box under HKDF-SHA-256 and XChaCha20-Poly1305. U keeps a device
key and a voting key apart from the voter's identity key; C's device key is the voter's identity
key until voting keys come with the vote track, so `deviceKeyTag` is the tag of that key.
Arguments, the order of checks, refusal codes and the 0600 registrant file are U's.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `registrantId`, `associationRequestId`, `requestId`, `deviceKeyTag`, `deviceKey8` | random ids, and the tag and tail of the device key | ids, by first appearance |
| `receivedAt`, `submittedAt`, `decidedAt` | the request's stamp; `decidedAt` is `null` until a decision | kind only |
| `peer-sync`: `imported`, `pending`, `errors` | records the mailbox held that this sync newly holds, that wait for what they name, and that the door refused | equal |
| `registrations`: `payloadAccess` | `opened` when this officer's intake key opens the envelope, `not-a-recipient` when it holds no such key, `unreadable` when it does not open | equal |
| every other field | the same as U's | equal; `ms` and `detailMs` kind only |

The decisions travel back the same way (written 2026-12-11, the ceremony's second half). U's
officer publishes each decision and challenge on the strand, where the voter's peer polls them;
C's officer signs each as a record (`registration_decision`, `association_decision`,
`attestation_challenge`) and deposits it in the mailbox of the party the voter joined from, and
the voter's `read-decision` and `answer-challenge` take their mailbox through the door before they
read. A refusal's reason stays in the officer's file; the decision carries its SHA-256 only, as U
keeps the reason off argv and out of replies. In production posture both refuse a token
attestation at the next sync (`token-attestation-refused`).

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `approve`: `readMs`, `decideMs`, `publishMs` | finding the request, signing the decision, depositing the notice | kind only |
| `read-decision`: `status` | `pending` once any officer notice on this voter's requests has arrived, `notRegistered` before. U's voter reads the officer's import on the strand, so between an officer's sync and its first decision U shows `pending` where C shows `notRegistered`; the scripts read `status` outside that window | equal |
| `registrations`: `hasPriorRejections` | another request of the same voter was refused | equal |

**The registrant roster** (written 2026-12-11, track 3). U's approval writes a `Registrant` row,
its public, private and selective tier rows and their cids, and each lifecycle action updates the
`Registrant` row under a signed mutation. C's approval signs a `registrant` record (status and
expiration, enacting the decision) and a `registrant_public` record beside the decision; the
private and selective tiers stay in the request's sealed envelope, which the officer opens with
its intake key when `registrant --tier private|selective` writes them to the 0600 file. A
lifecycle action is a new `registrant` record that supersedes the head of its chain, and removing
a challenge is a retraction of it. U records the private field names an officer opened as an
access event signed by the officer; a C signature needs the token, which a read does not take, so
C appends the event, field names only, to the officer peer's own `access.log`, and
`access-history` reads that file back, numbering a registrant's events from 0 as U does. So the
trail is this peer's alone: another officer's reads are not in it. Arguments, the
order of checks, refusal codes and paging are U's: 25 rows a page, ordered by registrant id, the
cursor the last id, and `total` only on a page without a cursor.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `registrant`: `public.cid` | the id of the `registrant_public` record (U: the row's content id) | ids, by first appearance |
| `expiration` | the approval's instant plus 365 days (U's default validity with no policy), or the renewal's date | instants, by first appearance |
| `nonce`, `remove-attestation-challenge`: `removed` | the challenge's nonce, 32 bytes of hex (U: a UUID) | ids, by first appearance |
| `registrant`: `outFile` | the 0600 file written | kind only |
| `associations`: `associations` | associations an accepted attestation enacted; in production posture none is accepted, on either side | equal |
| every other field | the same as U's | equal; `ms` kind only |

**Accepted devices** (written 2026-12-11, track 3). An officer daemon started with
`--accept-token-attestations` (test posture, as U's) accepts a token attestation at its next
sync: it signs an `a` step and an `association` record enacting it (U: the `Association` row and
a `pass` verdict), deposits both to the voter, and the challenge the answer used is no longer
listed, as U's associate consumes it. `remove-association` retracts the association and tells the
voter. The voter's `read-decision` status follows U's `resolveRegistrationStatus` over what the
voter holds: `registered` with a live association to an active registrant, `indeterminate` once
an accepted request has lost its association. `registration-code` derives U's code (the same
domain strings, alphabet and length) from a deterministic signature of the registrant id by the
voter's identity key, which in C is Ed25519 (U: secp256k1), so the two sides' codes differ for
the same registrant; neither is stored, and the file is the only place it goes.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `peer-sync`, `registrations`: `posture` | `token` on a daemon that accepts token attestations, else the start posture | equal |
| `associations`: `verdict` | `pass`: an association is enacted only by an attestation that passed | equal |
| `registration-code`: `codeFile` | the 0600 file written | kind only |
| every other field | the same as U's | equal; `ms` kind only |

**Re-association** (written 2026-12-11, track 3). At `register` the voter now seals its
registration code into the request with its signature binding the code to the registrant id (U's
`registrationCodeBindingDigest`). `reassociate` deposits a self-keyed `association_request` with
U's sentinel registrant, `of` the intake key its evidence is sealed to, to the officer mailboxes,
as the ceremony's requests go. The officer's review opens the evidence: a code matches only where
the binding verifies against the key the approved request carried (U's V-3); identity evidence is
ranked over the approved registrants' public and private fields with U's normalisation.
`approve-reassociation` is a `c` step that names the registrant, with its challenge;
`reject-reassociation` is an `r` step with U's `reassociation-not-approved`. An accepted answer
enacts an `association` that supersedes the registrant's live associations (U deletes their rows
and writes a retirement record); `device-retired` reads that supersession. As in U, the challenge
of a re-association stays listed after its association.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `reassociation-status` | read from what the voter holds, so its own request shows `pending` at once; U's shows `fresh` until an officer imports it | equal after the import; the runner reads it only then |
| every other field | the same as U's | equal; `ms` kind only |

**Selective disclosure** (written 2026-12-11, track 3). U's approval writes a
`RegistrantSelective` row: the selective answers as salted leaves, committed to a root by the
crypto plugin's `setCommit`. C writes no such record. `disclosure-preview` opens the registration
request's envelope with this officer's intake secret and derives each salt from that secret, the
registrant id and the field's name (HKDF-SHA-256), so the same officer gets the same leaves and
root at every read, and an audience can check a disclosure against the root as U's can. The
commitment is C's own (SHA-256 over a domain, the name, the value and the salt; the root over the
sorted leaf digests); C imports nothing from the plugin. A registrant with no selective answer
discloses nothing (`null`), as U's missing row does. The file holds C's leaves, salts and root.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `disclosure-preview`: `outFile` | the 0600 file written; its root and salts are C's | kind only |
| `disclosure-preview`: `fields` | the keys of what was disclosed, as U counts them | equal |

*Rejected.* A sealed `registrant_selective` record at approval: it is an authority-only concept,
so the shared stores that replicate the arrival law's election refuse it, and the salts it would
keep are recoverable from the intake secret anyway.

*Open.* `bridge-sync` is compared against the runner's fake bridges (`test/diff/bridge.ts`): one
that stages nothing and one that fails. A staged request is a document U signed in its own form,
which C's records cannot hold yet, so C counts each one not already held as an error item where U
imports it, and a refusal C posts back carries no reason, since C keeps only its digest. Both are
gaps to close, not deviations. Above a `vrg` threshold of 1, U's approval opens a co-signed review;
C's single officer decides, as everywhere else in track 3 until co-signed sessions reach the intake
verbs.
Voter `eligibility` is compared closed in script `roster` and open in script `voted`, which waits
for a 90 s lead to pass. C's saved vote (`src/election/saved-vote.ts`) is local working state like
U's: sealed under the approval token, one file per version, never a record and never sent. Its
signature is the device key's over C's own digest of the vote, not U's P-256 voter entry digest;
nothing reads it yet, and `send` will settle its form. C's ceremony counts the prompts U's asks
for (`CEREMONY_PROMPTS` in `src/verbs/voter-ceremony.ts`), measured with a readback after each step.
**Officer and keyholder `join`** (written 2026-12-11, tracks 1 and 4). U's `authorityJoin` serves
both roles over the same cadre join as the voter's; C's (`src/verbs/authority-join.ts`) does the
same over the voter's join above. The code, the expected name, the expected fingerprint and the
network hash are checked before anything is touched, a token file is required, and a peer that
founded a network may not join one (U's founder guard, `join-founder-cannot-join`). The keyholder's
verb checks its arguments first, in U's `parseKeyholderArgs` order and codes.

| Field | C's meaning | Compared as |
| --- | --- | --- |
| `steps` | U's join steps, `admitting`, `syncing`, `verifying`, `done` | equal |
| `isJoinedNetwork`, `selfVouched`, `trustSaved`, `ownerTrust` | the peer holds the network and was admitted by its own pass; C has no owner trust store, so these state what a completed join leaves | equal |
| `joinMs` | how long the join took | kind only |
