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

## Amendment, 2026-12-11: founding a network on an officer's daemon (plan 2.1, first slice)

The officer daemon serves `found`, `authority-id`, `network` and `admin` through the one handler,
with upstream's arguments, refusals and answers. The rules:

1. **People sign through their token.** An officer's signing key is made on the first `found` and
   sealed under a key drawn from the person's approval token (`src/vault.ts`); every later use reads
   the token from its file and unseals the key, and nothing keeps the key between calls. A missing,
   loose or wrong token refuses the use as upstream does (`TokenSignerError`, `token-refused`), and
   a use of a key already made counts as an approval prompt before the token is read, as upstream's
   vault counts it. The secret is in no answer and no record (law H7).
2. **A founding is six records, in the shapes T gives upstream's rows:** the officer as a user of
   the network, the officer's key, the authority, its first administration, the officer, and the
   network (`src/governance/found.ts`). The defaults are upstream's. The authority and the network
   get random UUIDs and the network's hash is H16 of its id. The officer's user id is H16 of the
   officer's public key.
3. **Users are per network.** Upstream keeps each network in its own database, so the founder's
   name can differ between two networks of one peer. vt keeps one store per peer, so its user and
   key records name their network, and a read takes the records of the network it names.
4. **The writer validates as a replica does.** Each founding record is signed, then validated
   against the store with plan 1.3's validators, all six before any is written. The validators of
   the founding concepts take a network's founding as written by the officer who founded its
   authority, and an authority's first administration as its only one until later slices add
   proposals and signatures. Any party may found an authority; what it governs comes with its
   administration.
5. **The daemon's door stays shut to other peers** (`this peer is on no network yet`) until `join`
   gives it the founder's key from an invitation, in a later slice of plan 2.1.
6. **The recent order is upstream's,** a fold of local events (ADR-0001's amendment below): a
   founding adds and opens its network, a read opens it, and a boot reopens each in turn.

## Amendment, 2026-12-11: creating an election on an officer's daemon (plan 2.2, first slice)

The officer daemon serves `create-election` and `elections` with upstream's arguments, refusal
codes, order of checks and answer fields (`vote-cli` at a8b3835). The rules:

1. **One proposal record per election.** Upstream writes an election's fixed details and its first
   revision as rows signed under the authority's `mel` scope, and its ballots later. vt writes both
   parts as one `ELECTION_PROPOSAL` (`src/election/setup.ts`) of the authority record it names. The
   proposer's signature counts; the proposal is current once the `mel` threshold of the
   administration's `mel` officers has signed, which at a founded network's threshold of 1 is at
   once. Co-signatures come with `task-sign`.
2. **The election core's record comes later.** `ELECTION` (`election.ts`) also names the ballots,
   the officers' seal quorum and the TSAs, so it is written from a current proposal once its
   ballots are final, in a later slice. Nothing in the proposal is changed then: a revision is a new
   record that names the one it revises.
3. **The CLI timeline is upstream's rule,** computed by vt: every instant derives from now rounded up
   to a whole second, with the lead, the window and one-minute steps. A replica checks the events'
   order and that the date and the two deadlines agree with it.
4. **A replica validates a proposal** with upstream's keyholder policy and election rules; a
   proposal whose author is not held as one of the authority's `mel` officers waits, since the
   officer's record may arrive after it.
5. **The default registration questions are written with it,** as upstream's `create-election`
   writes them: one `REGISTRATION_FIELD` per question, each of the proposal, all signed under one
   approval, which is what `signatures` counts. All are validated before any is written.
6. **Open against upstream:** an approval token given by value (only `tokenFile` opens the vault),
   and co-signatures at a `mel` threshold above 1.

Rejected: writing upstream's rows one for one as separate records. The election's details and its
first revision are signed together and never apart, so two records would only add a state in which
one is held without the other.

Added the same day, `ballot-submit`: a submitted ballot is one `BALLOT_PROPOSAL` of its election's
proposal, written on or before the ballot deadline by one of the authority's `ceb` officers. It says
whether its submitter signed, which upstream does only above a `ceb` threshold of 1; at a threshold
of 1 the ballot is locked, not confirmed, and the submitter's confirmation task is open, as upstream
answers. The default ballot's needle goes only to a new 0600 file in the peer's `secrets/`, written
after the token opens, and never into an answer. Confirmation comes with `task-sign`.

## Amendment, 2026-12-11: administration changes (plan 2.1, second slice)

The officer daemon serves `propose-admin` and `cancel-admin-change`, and `admin` shows the pending
change and whether this peer may cancel it. The records follow upstream's engine
(`AuthorityEngine.proposeAdmin`, `cancelAdminChange`) in the shapes T gives upstream's rows
(`src/governance/admin.ts`). The rules:

1. **A change is a proposal and a signing session.** The proposal names the next administration
   whole: its roster, sorted as upstream sorts it, its thresholds and the second it takes effect.
   The proposer opens a session on it at the `rad` scope, whose own signature is the proposer's; each
   other officer who signs it adds a cosign. Proposals, sessions, cosigns and cancellations are
   officer signatures, so an agent key never signs them (law H1).
2. **The `rad` quorum of the current administration seals it (D2).** The next administration, its
   generation record, `enacts` the proposal and `answers` the session. A replica admits it once the
   session's signers include as many `rad` holders of the administration current when the session
   opened as that administration's `rad` threshold asks (one when none is set). Until then it waits
   at the door, and a cosign that arrives is checked against the same quorum. Signatures only add,
   so a sealed change stays sealed (E6), as `docs/spec/lean/Quorum.lean` proves of the model.
3. **The delay is a lease to the `rad` holders (D4).** A change takes effect at the second its delay
   ends, and a holder admits no proposal that takes effect sooner than 300 s after it was made, to
   the second, as upstream compares times. Upstream lets a test run shorten the wait with
   `--delay-ms`, and only on a test party; vt does the same: the verbs serve only a test party,
   which writes the delay its run chose (`Doorway.adminDelayMs` of zero for its own writes), and
   every other holder admits none shorter than 300 s. A `rad` officer of the current
   administration may cancel a change before it takes effect, with one signature, as upstream
   allows.
4. **Upstream's one-signature path is the only one a single officer reaches.** At a `rad`
   threshold of one, upstream promotes the change in the same call, and so does vt. Above it, the
   change waits for cosigns, which come with the signature tasks of a later slice.
5. **What upstream checks only on the writer, vt checks on every replica**: the roster keeps
   someone who can change the administration, the time is not too soon, the signers hold the
   scope. What upstream decides by an absence (one pending change at a time) stays the writer's
   check, as it is upstream's, so a replica's admission does not depend on the order records
   arrive in.
6. **A record that acts under an administration waits for it whole.** A proposal, a session, a
   cosign, a cancellation and a promotion each act under one generation: the session names it, and
   the others take the generation current at their stamp among those held. A replica that does not
   hold that generation and every officer its proposal lists (the founder, for the founding one)
   keeps the record waiting rather than refusing it, so the order records arrive in never decides
   what a replica admits (C5). A replica that has not yet received a later generation can admit a
   record made under the earlier one; the row that orders the two is the change itself, proposed
   the full delay before it takes effect, so every replica has it well before it counts. The
   rejected alternative, refusing a record whose generation is not held yet, made the arrival test
   lose valid records whenever an administration's officers came after its first use.
7. **Two generations never take effect in the same second.** Upstream keys a generation by its
   authority and the second it takes effect, and its writes take longer than a second, so two of
   its generations never share one. vt writes faster, so `propose-admin` waits for the next second
   when a generation of the same authority, the founding one included, or another change already
   takes effect in this one. Times compare to the second, as upstream's do; should two generations
   still share a second, the later one made is current. The differential tour found this: a change
   made with no delay in the founding's second was hidden by the founding, which vt then compared
   to the millisecond.

## Amendment, 2026-12-11: officer invitations (plan 2.1, third slice)

An authority pairs with a person it has not met by an invitation, and what that person sends it is
admitted only while the pairing stands (law D1). The records follow upstream's engine
(`AuthorityEngine.createOfficerInvite`, `saveInviteWithSigning`, `resendInvite`, `cancelInvite`,
`InvitationEngine.respondToInvite`, `readInviteChain`), in the shapes T gives upstream's rows
(`src/governance/invite.ts`).

1. **An invitation is an officer's signature.** An officer of the current administration writes
   it for a one-time invitation key, with the name, title and scopes it offers and an expiry an
   hour after it is made. Upstream checks only that the inviter is a current officer, and signs
   the invitation once under `rad` on the assumption that one signature suffices; vt's record
   signature is that one signature, and an agent key alone never gives it (rule 5).
2. **The invitee answers with the invitation key.** An answer's author is the key's holder,
   `invite-key/<key>`, which the directory names once the invitation is held, so only the person
   holding the share can answer. Upstream signs its answer with the same key, and its accept takes
   no approval token; neither does vt's. An acceptance names the user who takes the place, and a
   replica keeps it waiting until it holds that user's record.
3. **Which answer counts is a read, not a refusal.** As upstream's `readInviteChain` reads one: at
   a time, the latest version made by then is the head, and the pairing stands while no answer
   counts yet, the head is not withdrawn, no earlier version was withdrawn after the head was made
   (upstream's backstop), and the expiry is ahead, a canonical second before the fractional expiry
   as upstream compares them. The first answer made while it stood is the one that counts. A
   replica admits an answer on what the answer itself shows: the key, a held invitation, a time
   before the expiry. So the order records arrive in changes neither what is admitted nor which
   answer counts (C5). The rejected alternative refused an answer whose invitation the replica
   held as withdrawn; a withdrawal that arrived after the answer then left replicas disagreeing.
4. **A change adds an officer only once they accepted.** A replica keeps a proposal that adds a
   user waiting until it holds that user's acceptance of an invitation of the authority, made
   before the proposal. `propose-admin` offers only the invitees whose acceptance counts. The
   replica's check is the half that only grows: if a withdrawal made before an acceptance arrives
   after a proposal that relied on it, the proposal stands. Upstream's accepted-invitees read has
   the same race, as it joins every answer whatever the invitation's state.
5. **A resend and a withdrawal are records too.** A resend is a new version of the invitation that
   supersedes the last, unchanged, with the same key and expiry, made before the expiry. A
   withdrawal names the version it withdraws. Either is by the officer who sent the invitation or
   a `rad` officer of the current administration, as upstream's `invite-not-authorized` allows.
   Upstream's `resend-invite` and `cancel-invite` take no approval token, and vt signs every
   officer record with a key the token unseals, so those two verbs wait for a decision on how a
   daemon signs without one (plan 2.1).

Added the same day, `certifications` (plan track 6): it checks its arguments and the election in
upstream's order and reads the election's certifications. A certification names a sealed tally
(`certify.ts`, law E5), and the daemon does not count yet, so the read answers an empty list, as
upstream does before a tally. `certify-election` comes with the daemon's count: before it, the verb
could only refuse, and a served verb must also answer.

## Amendment, 2026-12-11: upstream's unsigned officer writes are private drafts (Risav)

Upstream writes three officer changes with no signature: a proposed election revision
(`revise-election`, and `keyholder-policy` with a new policy, through `adjustElection`) and the
withdrawal of a ballot's confirmation (`withdraw-ballot`). Its replicas take them on the writer's
key membership alone, and other officers see them at once.

vt keeps every shared record signed by a person (item 3). These writes are **drafts on the
officer's own peer**: records in the peer's private draft store, which no courier reads and no other
party receives. A draft names the officer who made it, is not signed, and is never validated as a
shared record. A newer draft of the same change supersedes the older one, as upstream replaces its
outstanding proposal; nothing is overwritten. The officer's own reads (`elections`, `election`,
`keyholder-policy`) show their drafts as upstream shows its unsigned rows, with no signers. A draft
reaches the network only when a person signs it with the token (`task-sign`), and then as a signed
record like any other.

What differs from upstream is registered as X9: another officer sees a draft only once its maker has
signed it. A one-officer run reads the same as upstream.

Rejected, both on the decision card of 2026-12-11:

- **A device agent key signs the draft.** It shares the draft at once, but needs a new binding
  record from person to device, a law for it, and a check on every replica, for writes that still
  wait on a person's signature.
- **Ask for the token anyway.** The simplest code, but upstream refuses a token on these verbs, so
  they would stop being bisimilar for no gain a draft does not already give.

Added the same day, `task-sign` and `tasks` for a ballot's confirmation (plan 2.2). The `ceb`
officers sign a ballot proposal through a signing session, as an administration change is signed at
`rad`: the first signer opens a `SIGNING_SESSION` whose subject is the ballot proposal, at scope
`ceb`, and each later one cosigns it. A submitter who signed at submission counts too. The ballot
is confirmed once as many have signed as the `ceb` threshold asks, a fold over the records. A replica
takes such a session only from a `ceb` officer of the administration current when it opens.
`task-sign --reject` closes the officer's task without the token, which upstream writes unsigned,
so vt keeps the rejection as a private draft (X9). Task keys are `ballot-` and 16 hex digits of a
hash of the ballot proposal's id; the runner compares them as names. Open against upstream: other
kinds of task (an administration change above a `rad` threshold of 1, registrations) and
`tasks --authority`'s device-change requests.

Added the same day, the network revision verbs. Upstream's `propose-network-revision`,
`cancel-network-revision` and `resend-network-revision` write unsigned rows, so vt keeps them as
drafts (X9): a `network_proposal` that revises the live network, numbered one more than the highest
revision under its name, and a `network_proposal_close` for a withdrawal, a resend or an applied
proposal. `network` shows the officer's own open proposal as upstream shows its proposed row.
`apply-network-revision` signs a new `network` record that supersedes the live one, which a replica
takes only from an officer holding `rn` in the current administration at an `rn` threshold of 1, as
upstream's engine refuses above it. A revised network may name an image by its url; the founding
record still names none.
## Amendment, 2026-12-11: the invitation verbs (plan 2.1, third slice, part 2)

The officer daemon serves `invite-officer`, `accept-invite`, `invites` and `tasks` over the
records of the amendment above, with upstream's arguments, refusals and answers in the order
upstream checks them.

1. **A share file carries the invitation key.** `invite-officer` writes the key's secret half to a
   share file as upstream does: a file made once, mode 0600, in a directory only its owner enters,
   outside any repository, named by an absolute path, all checked before the invitation is written
   (`src/verbs/secrets.ts`). The share's fields and their order are upstream's: the secret, the
   key, a signature binding the offered name, title, scopes, type and expiry to the key, then the
   expiry, type, name and title. Upstream's invitation key is secp256k1 and vt's is Ed25519, as
   every vt key is (plan 1.5), so a share opens only on the implementation that made it. The
   runner never crosses one: each side accepts its own shares. `accept-invite` reads a share in
   upstream's two forms, its JSON or the bare secret, with upstream's private-file checks and its
   five fixed share errors.
2. **`invites` lists the invitations that stand now.** One row per officer invitation whose
   pairing stands: its slot, the offered name, an empty title and `answered: false`, as upstream
   shows them. Upstream orders the rows by content id, which neither side chooses, so the runner
   compares the list as a set and a slot as `<slot>`. Authority invitations come with
   `invite-authority`; until then that list is empty.
3. **A task is read, not stored.** An officer has an admin task for each `rad` session on a change
   that needs more than one signature, in the administration the session opened under, when they
   hold `rad` there and have neither opened nor cosigned it. Upstream fans out one task row per
   other holder when the change is proposed and keeps a reached task open; the read gives the same
   list. A task's key is `admin-` and 16 hex of a hash of the session and the officer: vt's own,
   since upstream hashes its task row, which vt does not have. Each only has to name the same
   decision across calls on one peer. A session that can no longer reach its threshold is hidden
   and counted. `tasks --authority` checks upstream's intake binding and lists no device requests
   until registration comes (track 3).
4. **`propose-admin --add` takes an accepted invitee.** Someone whose acceptance counts and who is
   not on the roster is appended to it, under their own user record's name, as upstream's
   `addAcceptedOfficerToRoster` appends them. `admin` lists the same people as `invitees`, under
   the name the invitation offered.
5. **What waits.** `task-sign`, `join`, `mint` and `invite-authority` need a second officer peer
   in the runner, so they come with the next slice. `resend-invite` and `cancel-invite` wait for
   the decision in item 5 of the amendment above.

## Amendment, 2026-12-12: authority invitations, and resending or withdrawing an invitation

1. **`invite-authority`** writes an invitation of type `au` for a one-time key, signed by an
   officer holding `iad` in the current administration, as upstream saves it signed under `iad`.
   It offers a name only, expires an hour on, and is never resent. Its share has upstream's fields
   for an authority invitation: no title. `accept-invite --kind authority` answers it with the
   invitation key; the acceptance names no user, as upstream's answer carries no invoked id.
   `invites` lists every authority invitation with its answer, in record order (upstream's
   `getAuthorityInvites`; the runner compares the list as a set).
2. **`resend-invite` and `cancel-invite` are drafts (X9).** Upstream writes both unsigned and
   takes no token, so they follow the amendment on private drafts: a resend is a new version that
   supersedes the head and a withdrawal names the head, both kept in the officer's draft box.
   `invites` and `accept-invite` on that peer read the drafts with the shared records, so the
   officer's own peer answers as upstream does. An acceptance of a resent invitation answers the
   newest version the network holds. Other officers see neither until a signing path for them
   exists; until then a withdrawn invitation can still be accepted on another officer's peer, and
   only the inviting officer's own peer refuses it.

## Amendment, 2026-12-15: a user's id is its signing key, so the key cannot be replaced

Upstream's `replace-signing-key` revokes the signing key under a vault-held recovery key, adds a
new signing key, and renews the intake key where one is stranded. vt cannot take that step as it
stands. The founding amendment above makes the officer's user id H16 of the officer's public key,
and every user vt founds takes its id the same way (`src/governance/found.ts`): the id other
records cite is derived from the key, not stored beside it. A new signing key would therefore be a
different user, and every record the old user wrote would name a user no peer holds.

So `replace-signing-key` is refused with `signing-key-is-user-id` and changes nothing, registered
as deviation X11 in `docs/spec/deviations.md`. The refusal is a presentation difference, not a
capability loan: the verb is served, its arguments are upstream's, and the test in
`test/verbs/user-keys.test.ts` holds that a refusal rewrites neither the vault nor the user.

Rejected: a directory holding several keys per user, verifying against any of them. Upstream keeps
a random user id with a keyring beside it, and that shape would let a replacement verify history
while the id stays put. It is the right long-term shape if key replacement is wanted, but it
changes what a user id is, the founding records, the directory, and the user history reads, in one
step. Until vt's identity is a stored id, a replacement is a refusal rather than a silent reset.

## Amendment, 2026-12-17: translation is called conversion

T and "translation" undersold what this is for and read as if vt rewrote upstream's meaning. The
map exists to check the bisimulation at the level of state: upstream's stored rows, converted to
vt's records, give the same views. It is called the conversion from now on, and lives in
`src/conversion/` (was `src/translation/`), with `NETWORK_CONVERSION` (was `NETWORK_T`). The amendments
above keep their wording; read T and translation there as the conversion. `@cosys/meta` names the
shape `Translation`, and its `translate`, `translateLog`, `roundTrips` and `commutes` keep their
names; vt imports the type as `Conversion`. "Normalisation" was not used, because it already
names what the differential runner strips from answers (`test/diff/normalise.ts`).
