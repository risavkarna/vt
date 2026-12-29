# ADR-0009: Bisimulation with upstream vt, and the deviation register

**Status:** Proposed, 2026-12-10.

## The relation

Let U be upstream `vt` and C be CoSys `vt`. A state of each is the set of records its peers hold.
The conversion maps upstream rows to CoSys records (called translation T until 2026-12-17) (ADR-0007, plan task 1.4), written from
upstream's schema, a copy of which is in tda at `upstream/gotchoices/votetorrent/` (Risav, 2026-12-10).

States u of U and c of C are related, u R c, when:

1. for every read verb v, `answer_U(v, u)` and `answer_C(v, c)` are equal after normalisation;
2. `T(view(u)) = view(c)` for every view the read verbs show.

R is a **weak bisimulation**: for every verb call x with the same arguments, if u R c and U steps from
u to u′ on x, then C steps from c to some c′ on x, possibly with internal steps (sync, pool timers,
retries) before and after, and u′ R c′; and the same with U and C swapped. Internal steps are silent.

**Normalisation** removes what neither side chooses: random ids are compared up to a bijection fixed
by the first time each is shown; bookkeeping times keep only their order; peer ids are compared by
their last 8 characters, as upstream already shows them. Times a person or script chooses (deadlines,
`--at` arguments) match exactly. Exit codes match.

## Deviations

A deviation is a place where C fixes or improves the core specs, so U and C may disagree. Each one is
a row in `spec/deviations.md` with:

- its kind: **fix** (upstream breaks a law or its own spec), **improvement** (a new guarantee), or
  **presentation** (same meaning, different wording or shape);
- the verbs it touches;
- what the checker compares instead (for example "C answers `pending` where U answers `published`,
  until the result seal").

The relation above is stated modulo exactly these rows. A difference the checker finds that is not
in the register is a bug in C, or a new deviation that needs its ADR first. A capability upstream has
and C lacks is never a deviation: it is a bug.

## How it is checked

A differential runner drives the same seeded script of verb calls through U and C, each over its own
loopback setup, and compares normalised answers after every call. Scripts come from the personas and
generators in `spec/laws.md`. A failure prints the seed and the shortest failing prefix of the
script. The runner reads upstream at a pinned commit, built from a clone outside this repository.

## Laws

C3 (doors), G2 (handler independence), G3 (views commute with conversion).

## Amendment, 2026-12-10: what the runner compares, from the first build (plan 0.3)

Written with the first slice of the checker, where it had to decide what this ADR left open.

1. **Host measures keep only their kind**, as bookkeeping times do: memory figures (`rssMb`,
   `heapUsedMb`) depend on the host and the runtime, and neither side chooses them.
2. **`verbs` is compared modulo the verbs still `todo`** in `spec/verbs.md`. Both answers are
   cut to the built verbs of the role, and the ratchet checks separately that C serves exactly its
   built verbs. A `todo` verb is still a capability C lacks, so still a bug; the ratchet keeps that
   list shrinking.
3. **A usage text is presentation**: the help and usage blocks compare as "a usage text", while
   one-line refusals (`vt: bad arguments (positional)`) and exit codes match exactly.
4. **Upstream's answers are recorded.** The runner records U's normalised answers for each seed in
   `test/upstream/`, and the pre-push run compares C with that recording, so it needs no upstream
   build. A live run (`npm run diff:live -w vt`, with `VT_UPSTREAM` naming a built clone) compares
   C with U directly and re-records on request. A recording whose script no longer matches its seed
   fails until it is recorded again, which happens whenever a verb is built.
5. **Internal steps** in the runner are waiting for a started daemon's port file and for a stopped
   daemon's process to exit.

Rejected: comparing `verbs` in full and listing every unbuilt verb as a deviation. A missing verb is
not a deviation, and a register of 130 such rows would hide the real ones.

## Amendment, 2026-12-28: a flag's value may start with a dash

The command line took a flag's value from the next word only if that word did not start with a dash.
A pairing's nonce is 16 random bytes in base64url, so about one in 64 could not be passed to
`revoke-browser --nonce`, and the same held for any other random value, such as an owner key.

A word that starts with one dash and has at least two more characters is now the value of the flag
before it (X15). `-n` stays a short option and is refused, and so is a dash word after `--json` or
`--no-x`, which take no value. A word that starts with two dashes is still a flag; such a value is
written `--x=--abc`. New pairing nonces are drawn again until they do not start with a dash, so a
pairing made from now on needs neither rule.

## Amendment, 2026-12-15: what a recording proves, and every exemption as a row

Two things the checker could not answer before: which upstream answers a recording holds, and
which differences the normaliser hides while they are compared.

### The recording is evidence

1. **The commit is recorded in full.** `test/upstream/read-verbs.json` names `upstreamCommit`, the
   40 hexadecimal characters of the clone's `HEAD`, beside the words that name the repository and
   branch. A live run refuses a clone that is not at that commit, and refuses a clone with changes
   to the files it tracks: answers come from a commit, never from a working tree.
2. **The normaliser's version is recorded.** `NORMALISER` in `test/diff/normalise.ts` goes up in the
   commit that changes a rule, and a replay refuses a recording written by another version. Answers
   normalised by a rule that has since changed have to be recorded again, not read as if they still
   matched.
3. **Each run names its script's hash.** `scriptHash` is SHA-256, first 16 hex, over the script's
   steps in canonical form (label, role, verb, flags, group; a pause its length). A recording
   therefore says which argument lists its answers belong to, and the always-run
   `test/diff/integrity.test.ts` checks that hash, that the script is the one today's generator or
   `FIXED` table makes, and that the run has one outcome per step. It runs even when the
   differential is skipped, because none of it needs upstream.

### The exemptions, one row each

Every field and rule below is set aside by the normaliser, and `EXEMPTIONS` in
`test/diff/normalise.ts` is built from these rows. `test/diff/exemptions.test.ts` checks that this
table prints every exemption and no other. Times a person or script chooses (deadlines, `--at`)
and exit codes are not here: they match exactly.

| Fields or rule | Compares as | Why neither side chooses it |
| --- | --- | --- |
| `ms`, `uptimeMs`, `readyMs`, `relayReadyMs`, `createMs`, `proposeMs`, `submitMs`, `joinMs`, `waitMs`, `waitedMs`, `digestMs`, `completeMs`, `detailMs`, `readMs`, `decideMs`, `publishMs`, `medianTimeToDecisionMs`, `castMs`, `sendMs`, `revealMs`, `tallyMs`, `decryptMs` | `<time>` | bookkeeping: how long a call took on this host |
| `rssMb`, `heapUsedMb`, `chars` | `<measure>` | memory is the host's, and a code's length is its own wire form (X8) |
| `peerId8`, `recent0`, `networkHash`, `networkHash8`, `authorityId8`, `me8`, `id8`, `id`, `hash`, `electionId`, `ballotId`, `inviteKey8`, `userId8`, `key`, `task`, `registrantId`, `associationRequestId`, `requestId`, `deviceKeyTag`, `deviceKey8`, `nonce`, `challengeNonce`, `jointKeyTag`, `cid`, `removed`, `viewer8`, `pinned`, `unpinned`, `authority8`, `key8`, `added`, `revoked`, `tallyRoot8`, `blockRoot8`, `agreementSha256`, `tallyRoot` | `#n` | random or key-derived, and each side makes its own: compared up to the order each first shows them |
| `effectiveAt`, `cancelled`, `expiration` | `@n` | a wall-clock instant the run made, compared by which change it names |
| `savedAt`, `votingStartsAt`, `releasingKeysAt`, `syncedAt`, `closedAt`, `date`, `expiresAt`, `receivedAt`, `submittedAt`, `decidedAt`, `timestamp`, `mintedAt`, `lastSeenAt`, `publishedAt`, `certifiedAt` | `<instant>` | an instant an election derives from the clock, or a bookkeeping stamp |
| `officer`, `authority` | `<set>` | an `invites` list, whose order is the order of content ids neither side chooses |
| `slot`, `previous` | `<slot>` | an invitation's key, a hash neither side chooses |
| `needleFile`, `codeFile`, `fingerprintFile`, `shareFile`, `outFile`, `keyFile`, `bundleFile`, `choiceFile` | `<private file>` | a path each side writes in its own run directory |
| `peers` | `<set>` | an authority's peers, where this daemon names itself: its own row is `<self>` |
| `keys` | signing, other, recovery | upstream reads a user's keys in public-key order, which neither side chooses |
| `officers` | `#n each` | id prefixes, as `ids` are |
| `ballots` | `#n each` | ballot ids, which carry the instant each was submitted |
| `timeline` | `<instant>` | an election's events, each compared by its kind, not by when the run reached it |
| `ownerSetTag` | `#n:count` | the digest of the owner set, compared as an id and its count |
| `circuitAddrs`, `members`, `controlConnections` | `1+` | X8: upstream shows one address and one connection per relay transport, vt one |
| `election-<digits>` | `#n in a message` | an engine's message naming an election by the id it derives from the clock |
| `usage:` | `<usage>` | a usage text is presentation; one-line refusals and exit codes still match |
| `verbs` | built verbs | a `todo` verb is not compared until it is built; the ratchet checks the list itself |
| `readyMs=`, `relayReadyMs=`, `ms=` | `=<time>` | a daemon's printed line, field by field, as its JSON is |
