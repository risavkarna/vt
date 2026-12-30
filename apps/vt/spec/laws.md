# The law catalogue

Each law is written with its quantifier first. *Connective* says which kind of statement it is.
*Kept by* says whether it is proved on the Lean model, tested against the code, or fenced by an API
that cannot express the forbidden path (ADR-0008). `spec/verification.md` lists each theorem and
model with what it assumes; *papers* below means the public proofs it links. *VoteTorrent today* is
the state at `a8b3835`, read from upstream's code; it says where upstream stands, so the bisimulation
(ADR-0009) knows which laws vt keeps that upstream does not. For vt itself every law starts unchecked,
and the ratchet test tracks vt: the list of laws vt does not keep yet only shrinks.

*Conversion* (A2, G1, G3, G4) is the map from upstream's stored rows to vt's records and back,
which checks the bisimulation at the level of state as well as answers (`src/conversion/`).
`@cosys/meta` calls the same shape a `Translation`; vt called it translation until 2026-12-17.

Source: *VoteTorrent composed: a specification as laws* (CoSys, 10 December 2026), chapters 3, 4 and 9.

## A. Records

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| A1 | For every record r and every two peers, encode(r) gives the same bytes (float-free deterministic CBOR), checked against fixed vectors. | put | tested | partly: rows are signed, no shared vectors seen |
| A2 | For every record r, decode(encode(r)) = r. For every VoteTorrent row v, back(conv(v)) = v when converted into CoSys records. | and | tested | not yet: no conversion exists |
| A3 | For every signature, the signed bytes include kind, election id and content, so a signature made for one kind never verifies as another. | not | tested | partly: officer signatures carry a scope |
| A4 | For every log L and step, L ⊆ next(L). A change is a new record that cites the old one. This holds in every schema, the registration schema included: no UPDATE, DELETE or INSERT OR REPLACE anywhere, and the engine refuses them. No pencils, no erasers. | never (no edit) | fenced | not yet: engines in eight files change rows in place (ADR-0001) |
| A5 | For every registrant, the authority's signature binds the digests of its public, selective and private details, so a change to any tier breaks the signature. Added 2026-12-10 for intent I5 (ADR-0000). | and | tested | spec'd: the `Registrant` signature binds the three CIDs (`doc/registration.md`); code not read yet |

## B. Merges, by archetype

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| B1 | Algebraic kinds: for all a, b, c, merge is commutative, associative and idempotent. | and | tested | holds for status and key sets |
| B2 | Monoidal kinds: for all vote sets, combining is associative with the empty set as unit; with distinct ids it is a join. | with | tested | holds by primary key |
| B3 | Numerical kinds: for every log, the tally is a fold that ignores order and duplicates. | and | tested; order and repeats proved for monotone machines (papers: `fold_order`, `recv_dup`) | holds per revision |
| B4 | Categorical kinds: for every chain, each step cites its predecessor and only allowed arrows compose: registration p→a or p→r, association p→c→a or p→c→r. | and | tested | holds: the p→a skip is refused |
| B5 | Ephemeral kinds: for every pool message m, m is in no durable log after its pool ends. | never | fenced | holds by design, not fenced |

## C. Models

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| C1 | For every box B and log L, the state of B is a fold of L, and rebuilding from L gives the live state. | and | tested | holds for workflows; pool timers are ephemeral |
| C2 | For every L ⊆ L′ and monotone kind, view(L) ≤ view(L′). | and | tested | partly: the timeline stage reads the writer's clock |
| C3 | Doors: for every input x, the app, vt and an agent tool give the same records. Bookkeeping times keep only their order; chosen times match exactly. | and | tested (differential) | partly: shared workflows package, no differential checker |
| C4 | Congruence: for every wiring W, if B is bisimilar to B′ then C(W, B) is bisimilar to C(W, B′). | and | proved (papers: `congruence`), then tested | not yet stated |
| C5 | For every replicated row, validation runs before the row enters any view. | not | tested | not yet: schema note 62-48 |
| C6 | Replication converges: for every network, once its peers have handed each other what they hold, every peer holds the shared records its interest names (ADR-0010, interest sets, 2026-12-17), so peers of one interest hold the same records, each taken through its own door (C5), and no authority record, draft or final vote leaves its peer. A user's first key is taken only for a user an acceptance signed by the invitation key names, or one the peer admitted. Added 2026-12-12 with daemon replication (plan 2.2). | and | tested (`test/laws/replication.test.ts`) | holds: strands replicate by cluster majority |

## D. Wiring

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| D1 | For every record sent from u to v, a pairing of u and v stands at send time. | and | tested | holds through InviteSlots and admission |
| D2 | For every composite, outsiders verify one facade: AdminSignature (a quorum of officers per scope), ElectionKey (all keyholders agree, none dissent), VoteBlock (every member signs). | with | tested | holds |
| D3 | The pairing registry has an identity and composes associatively, so a collaboration is again a unit. | and | proved for the papers' registries (`compositor_assoc` and the unit laws); vt has no such operation | not yet stated |
| D4 | For every admin change, effect time ≥ signing time + 300 s. | and | tested | holds (ADMIN_CHANGE_DELAY_MS) |

## E. Seals

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| E1 | For every step that depends on absence, its kind names a seal_rule (quorum, witness or lease). | not | fenced (admits) | not yet: three steps settle by an Optimystic cluster majority |
| E2 | Roll final: no registration counts for an election after a quorum seals the roll. | not | tested | partly: registrationEnds is read from the writer's clock |
| E3 | Once: for every registrant r and ballot b, at most one vote of r on b is counted, settled by a named seal. Before casting, a vote may be revised privately on the voter's own devices, and the last version is the vote: a revision is a strike-out record that names the version it strikes. Nothing is erased (no pencils, no erasers), and the latest unstruck version in the window counts. At the window's seal the latest version becomes the immutable vote, and later versions are refused. One data model covers both states, with time as part of the record. | once | tested | partly: primary key plus cluster majority, no named seal, no edit window |
| E4 | Polls closed: every counted vote is witnessed before close by the network's time-stamping authorities. The same witness law holds wherever the original spec (doc/election.md) asks for TSAs: revisions before the cut-off, key share release, tree nodes, and anomaly records. | not | tested | not yet: TSAs exist but are unchecked |
| E5 | Result: one tally per revision is published under a seal, and certified by a mel quorum. | once | tested | partly: certification holds; publish has one signer |
| E6 | Adding signatures never unseals: quorum is monotone. | and | proved (`quorum_monotone` in `spec/lean/Quorum.lean`), then tested | holds |
| E7 | Once sealed, a claim is positive data, so everything downstream of a seal is monotone again. | and | proved (papers: `sealed_positive`), for a seal whose rule asks for no more as the log grows | holds where seals exist |
| E8 | For every validation, passing or failing, a validation record is in the election's log, readable by every stakeholder, with whatever proof it can give. Added 2026-12-10 for intent I15 (ADR-0000). | and | tested | open: `doc/election.md` asks how the report is built and stored |

## F. Voting

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| F1 | Every member of a counted vote block is an active registrant on the sealed roll. | and | tested | holds in workflows |
| F2 | Secrecy: no record, durable or not, links a registrant to an option. | never | fenced | holds by pool design, not fenced |
| F3 | For every vote block, the number of votes equals the number of voters. | and | tested | holds (VoteBlock, VoteBlockVoter) |
| F4 | Receipt: every voter in a committed block can find that block in the log. | and | tested | holds |
| F5 | For every log, the tally equals the sum of decrypted votes, whatever the order of blocks. | and | tested | holds |
| F6 | Keyholders release shares only after the polls-closed seal is in their log. | and | tested | partly: the daemons' release waits for the officer's witness stamp (`src/verbs/release.ts`); a release record does not yet carry the seal it followed |
| F7 | The election key exists only when all keyholders agree and none dissent, and the DKG evaluator gives the same phase for the same inputs. | and | tested | holds (dkg-evaluator.ts) |
| F8 | Threshold: for an election with threshold k, any k valid released shares give the key whose public half is the published election key, and fewer than k give no information about it. Added 2026-12-10 for intent I9 (ADR-0000). | and | tested | spec'd: k releases before the tally (`doc/election.md`); code not read yet |
| F9 | Correctness: after the release, every voter's own vote entry, nonce included, is among the opened votes of its block exactly once and unaltered. Added 2026-12-10 for intent I10 (ADR-0000). | and | tested | spec'd: the slice check `my-vote` (`doc/encryption-formats.md` §7.2) |

## G. Natural transformations

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| G1 | A conversion of schemas keeps composition: conv(g∘f) = conv(g)∘conv(f), and keeps each kind's archetype. | and | to prove (plan P.3) | not yet: no conversion |
| G2 | Two handlers that keep the effect equations give equal views for every log (for example, two different stores). | and | proved for bisimilar machines (papers: `Bisimilar.trace_eq`), then tested | not yet stated |
| G3 | Views commute with conversion: for every log L, conv(view(L)) = view(conv(L)). | and | tested | not yet |
| G4 | Instances and models move together: a conversion of records comes with a conversion of the handlers that read them. | with | to prove (plan P.3) | not yet |

## H. Fences

| # | Law | Kept by | VoteTorrent today |
| --- | --- | --- | --- |
| H1 | Never: a reserved kind (vote, seal, certification) signed by an agent key alone. Agents draft, people sign. | type of the signing API | not yet stated |
| H2 | Never: a pool message in a durable store. | module boundary | holds, not fenced |
| H3 | Never: a record of a kind the spec does not list. admits(spec, r) is false, so it is refused. | closed-world check at every door | not yet |
| H4 | Never: a replicated row in a view without validation. | store API | not yet |
| H5 | Never: a seal that rests on the writer's clock alone. | seal API takes witnesses | not yet |
| H6 | Never: a counted vote whose voter entry is not signed by a device key associated with its registrant, so no party can vote on behalf of a voter. Added 2026-12-10 for intent I14 (ADR-0000). | validation at every door | spec'd: the schema's `VoterAssociated` check and the validation's device-key rule (`doc/encryption-formats.md` §7.3) |
| H7 | Never: a verb answer, a script line or a record that carries a secret key. The signer offers only `sign`. Added 2026-12-11 for intent I4 (ADR-0000). | signing API, and a test over a whole election | not read yet |
| H8 | Never: a witnessed time read from an RFC 3161 token that does not verify for the stamped digest under the certificate the election pins. Changing any byte of a token either refuses it or leaves its time as it was. Added 2026-12-11 with the verifier (ADR-0003). | the witness box takes RFC 3161 time only from `src/time/rfc3161.ts` | tested, against tokens `openssl ts` makes |

## T. Time-based MACER

| # | Law | Connective | Kept by |
| --- | --- | --- | --- |
| T1 | For every schema, every log L and every step, L ⊆ next(L). | never (no overwrite) | fenced by the engine, proved on the model |
| T2 | Every strike-out names exactly one earlier version of the same entity, signed by the same party. | and | tested |
| T3 | A strike-out is admitted only if its witnessed stamp is before the window's sealed close. | not | tested |
| T4 | For every log, the live version of an entity is the latest unstruck admitted version, whatever the order the records arrived in. | and | proved for a log whose version ids are distinct, as content ids make them (`live_perm` in `spec/lean/VoteTime.lean`) |
| T5 | After the window seal, the live version never changes, for every later extension of the log. | and | proved for every extension whose versions are outside the cut (`live_stable_after_seal`), and for every extension when version ids are distinct and the cut names only versions the log held at the seal (`live_stable_of_distinct_ids`) |
| T6 | A window closes only with stamps from at least NumberRequiredTSAs of the TSAs the record declares. | and | tested |
| T7 | One concept covers open and sealed states: state is a function of the records, the seals and the witnessed time, never a stored flag. | with | tested |
| T8 | For every registrant and ballot, exactly one final vote is cast: the last version in the voter's private graph at the witnessed close. All final votes enter pools in one casting period, and the hash of the sealed final set matches its anchor in any durable store it was published to. | and | proved on the model, tested against the anchor |
| T9 | Never: a vote version other than the final one leaves the voter's own log. Drafts and strike-outs are private to the voter's devices. | never | proved on the model (`draft_never_leaves` in `spec/lean/Secrecy.lean`), then tested |

## K. Stacks (ADR-0010)

| # | Law | Connective | Kept by |
| --- | --- | --- | --- |
| K1 | For every log L and view v, the CoSys storage box and the bridge storage box give the same answer, at every `asOf` cut. | and | tested (conformance suite, then the differential runner) |
| K2 | For every script of sends and every pattern of parties going offline, each party ends holding the same records over the CoSys courier and the bridge courier. | and | tested |
| K3 | Never: a write to any storage box that overwrites or deletes a fact record. | never | fenced (no such operation in the interface; `penGuard` on SQL) and tested on every box in its conformance suite (`test/boxes/storage.test.ts`) |

## Scenarios

A scenario is a law about a workflow: `Scenario<S, A> { given, when, then, otherwise }`. *Otherwise* says what happens when a step is refused, a party is offline, or a device crashes mid-step. Each runs through every door.

| Scenario | Given | When | Then | Otherwise |
| --- | --- | --- | --- | --- |
| Register | An open roll and a person with a key | The person files a RegistrationRequest and an officer decides | One chain p→a or p→r, cited by its decision | A duplicate gets decision d; after the roll seal the request is refused |
| Associate | An active registrant and an authority | Request, confirmation, then officer decision | p→c→a or p→c→r | A direct p→a is refused (B4) |
| Change admin | A threshold policy for the scope | Officers co-sign the change | It takes effect after 300 s, at quorum | Below quorum nothing changes; an AdminCancellation inside the delay stops it |
| Make the key | n keyholders admitted | DKG rounds 0 to 4 run | ElectionKey with all agreeing and none dissenting | A keyholder silent past the 24 h round is flagged overdue and officers decide (upstream 62-139); a complaint that holds leaves out the dealer and one that does not leaves out the complainant, the rest start again, at most 3 attempts, then failed |
| Send a vote | The common casting period open, an eligible voter with a final vote, a pool forming | The voter joins a pool of 3 to 16, adds an encrypted vote, signs the block | One committed block holds the voter's final vote; the voter can find it (F4). Drafts and strike-outs never reach the pool (T9) | Coordinator silent 60 s: dropped. Not signed in 120 s, deadline or already voted: no block, the vote is not cast, the voter is told why |
| Release shares | The polls-closed seal in the log | Each keyholder releases its share | Votes decrypt once enough shares arrive | No seal: no release (F6). A keyholder overdue: flagged, others continue |
| Publish and certify | Shares released, a tally revision | The tally is computed and sealed; officers vote at mel quorum | One certified result, outcome p or n | A second tally for the same revision is refused (E5) |
| Strike out a vote | A draft vote on the voter's own devices, its private window open | The voter strikes out the draft and writes a new version, privately | The struck version stays in the log; the new one is live; at the witnessed close the live version becomes the final vote, the only one cast, in the common casting period (T3 to T9) | A strike-out stamped after the close is refused; with fewer than NumberRequiredTSAs stamps the window stays open | Offline law. For every two devices of one party with the link cut, writes on both converge when the link returns, and the views agree. The exceptions are exactly the sealed steps, which wait for their seal instead of guessing. |

## Offline law

For every two devices of one party with the link cut, writes on both converge when the link returns,
and the views agree. The exceptions are exactly the sealed steps, which wait for their seal instead
of guessing.

## Personas and generators

Personas are parties with their own keys and devices, signing through the production code path:
voters A, B and C (three is the smallest pool); officers 1, 2 and 3 with a threshold of 2 of 3 per
scope; keyholders 1, 2 and 3 (one slow, one dissenting); one agent that drafts requests and reports;
two TSAs (one late, one silent). Generators draw from small sets so collisions are common: 3 voters,
2 ballots, 4 stamps, 2 devices per voter, seeded with Mulberry32.

Races generated on purpose:

- the same final vote sent from two devices of one voter;
- a revocation and a vote for the same registrant at the same stamp;
- a vote stamped exactly at the close;
- a coordinator that goes silent after collecting signatures;
- a keyholder whose clock runs ahead of the TSAs;
- an admin change and its cancellation inside the 300 s delay;
- a strike-out stamped exactly at the window close;
- many strike-outs of one draft from two devices, arriving out of order;
- a TSA that answers late or not at all.

## vt's ratchet

The laws vt does not keep yet. Every other law has a test that keeps it (`keeps('<id>', ...)` in
`test/`), and `test/ratchet.test.ts` fails if a kept law has no such test, if a law on this list
already has one, or if a law kept on `origin/main` goes back on it. A law comes off the list in the
PR whose task closes it. A new law, such as one that fixes a flaw found while formalising, enters the
catalogue and this list together (ADR-0000, amendment of 2026-12-10).

A `keeps` test has to check something. A law test that returns without asserting and without running
a property is green whatever the code does, and it would look exactly like a law kept, so
`test/support/law.ts` refuses one after it passes: a `[<id>]` test must have made an assertion or run
`forAll`/`forAllAsync` at least once (2026-12-15). The check is on evidence, not on shape: a test
whose body is a call that throws fails anyway, and a test that asserts inside a loop over an empty
list is caught, which is the case it exists for.

```ratchet
not yet: A2
not yet: D3
not yet: E7 E8
not yet: G1 G3 G4
```

Kept so far: C3 for the read verbs, through the command line and the in-process door (plan 0.3).
It covers each verb as it is built, since the doors law draws from every verb vt serves.

Kept 2026-12-15: H5 by `test/election/seals.test.ts` (the witness seal against a restated oracle
over seeded stamps, the roll and result seals over distinct officers, an outsider's forged roll
signature sealing nothing); F4 by `test/election/election.test.ts` (every voter in a committed
block finds that block in the log); G2 by `test/boxes/storage.test.ts` (the in-process, SQLite and
Quereus boxes give equal logs, views and as-of cuts over seeded logs) beside the three-way
differential of plan 7.5. G3's tests cover the network and admin reads
(`test/conversion/network.test.ts`) but the conversion does not yet cover every table a read verb
shows, so G3 stays on the list, as do G1 and G4, whose proofs are still to be written (plan P.3) and
which have no code test yet.

Proved on the model, 2026-12-11 (plan P.1): T4 as `live_perm`, for a log whose version ids are
distinct, and T5 as `live_stable_after_seal`, for an extension whose versions are outside the cut,
beside T8's `one_final`, in `spec/lean/VoteTime.lean`. `live_stable_of_distinct_ids` gives T5
for every extension once ids are distinct and the cut names only versions the log held at the seal.
Without distinct ids T5 is false: a later copy of a version in the cut, with another stamp, can
change the live version, so the content ids that make ids distinct carry part of this law. `npm run vt:lean` compiles the model
with warnings as errors, so a `sorry` fails it, and `prepush` runs it after `macer:check`. A proof
on the model does not move the ratchet, which counts only `keeps` tests: each law leaves the list
above when a seeded test holds vt's code to it. T4 left it with the election core below; T5 left it
on 2026-12-14 with the tests named below. The four seals have their model in `spec/lean/Seals.lean`
(2026-12-15, plan P.2): the roll and result seals as one quorum machine whose payload never moves
once a first signature fixes it, the ballot seal whose ballot set casting never widens, and the
polls-closed seal characterised as the need-th earliest declared stamp, unique when it exists and
never witnessed by undeclared stamps alone. Model proofs move no law off the list above: H5 left it
on its code test the same day.

Checked on behaviour models, 2026-12-30, in `spec/spock/` (Spock, a model checker with TLA+'s
semantics; every state of a small model, where Lean proves for all sizes). `set_table.spock` states
the log as a set table: under every order of arrival, with repeats, each machine's log holds the
parents of what it holds and is a function of the set that arrived (A4, C5), and it converges when
delivery is weakly fair (C6). `numbered_log.spock` checks that one numbered log refines it.
`counting.spock` covers E3, E4 and E7: a voter counts once, and under a sealed list the count only
grows towards that list. `result_seal.spock` covers E5 and E6 as signatures travel. When each officer
signs one list, peers agree and a seal stays, but three different first lists leave no quorum. When
an officer may sign again while none is sealed at its peer, two lists can each reach a quorum, which
is the conflict `sealedList` reports. `npm run vt:spock` checks the models and replays seeded runs of
the door, the count and the seal against them. These too move no law off the list.

E2, T4, F3 and B3 are kept on the election core in `src/election/`, by seeded tests in
`test/election/election.test.ts` (from PR #718, 2026-12-11): a sealed roll does not change, the live
draft is the latest unstruck one on every device, every vote block holds as many votes as voters,
and the tally ignores the order records arrive in and any that arrive twice. The script runner
(`src/script/`) drives that core; vt's daemons do not serve its verbs yet, so plan tasks 3.7, 5.1,
5.3 and 6.2 stay open until they do, and they carry these tests with them.

Secrecy, one-vote integrity and tally correctness left the list on 2026-12-14, by seeded tests:
`test/laws/secrecy.test.ts` keeps F2, T9 and H2 (a block keeps votes and voters apart; drafts and
strike-outs stay on the voter's devices; the pool's rendezvous is memory only, and only a block and
its consents are records); `test/laws/counted-votes.test.ts` keeps E3, H6 and F1 (a voter counted
once per ballot, a consent only from the voter or an associated device, every counted voter on the
sealed roll); `test/laws/tally.test.ts` keeps F5 and F9 (the tally is the sum of the opened votes in
any block order, and each voter's own sealed entry appears once and unaltered). The close laws are
kept in `test/election/election.test.ts` and `test/laws/close.test.ts`: T3, T5, T6, T8, and E4's
rule that a block stamped after the witnessed polls-closed time is not counted. Two code fixes came
with them: `formBlocks` now refuses both of two different final votes rather than keeping the last,
and `tally` refuses a block that names one voter twice or is stamped after the witnessed close.

K1 and K2 left the list on 2026-12-14. `test/laws/stacks.test.ts` compares the SQLite box and the
Quereus bridge box directly over seeded records: the same log, the same view, and the same answer
at every as-of cut, beside each box's conformance runs against a `PenLog`. K2 is kept by the courier
suite's delivery test, which runs the same seeded scripts of sends, deposits, collections, leaves
and returns over the in-process hub and the libp2p bridge courier (and the relay and mailbox
couriers), and compares each party's holdings with one reference model. G2, G3 and G4 stay on the
list: G3 and G4 move only as far as the conversion covers, and that is the network and admin tables
today.

H3 is kept at every door a record enters a store by (plan 1.1, 2026-12-11): `World.publish` refuses
a record of an undeclared concept or with an undeclared role, and the world's arrival step and each
role's daemon courier door quarantine it with the registry's reason. The seeded test in
`test/concepts/closed-world.test.ts` checks each door against the declared lists, read without the
registry.

A4 and T1 are kept on the pen-only store (plan 1.2, 2026-12-11), by seeded tests in
`test/store/pen-only.test.ts`. A4: every forbidden write, in every spelling the test draws, is
refused by `penGuard` and, run past it, by the SQLite box's triggers, with nothing changed; and SQL
reaches a database only through that box. T1: every step through every door keeps every log, so a
record held before a step is held after it, unchanged.

C5 and H4 are kept at every door (plan 1.3, 2026-12-11), by seeded tests in
`test/validation/arrival.test.ts`. A record from another party enters a store only through a `Door`
(`src/door.ts`), which runs `validate` (`src/validation.ts`) against what the store holds: the
registry, then the directory and the signature, then the validator of its concept. `World.publish`
runs the same code on the writer. An outsider on the courier hands a party every record of a whole
election, key ceremony included, in a seeded order, among copies altered eight ways. Every valid
record ends in the view and no altered one does, and each held record validates against that view.
Records that arrive all at once, at a store that answers after uneven pauses, end as they would one
at a time. Fourteen mutations of the door and the validators each fail a law with its seed. H6 left
the list on 2026-12-14: `test/laws/counted-votes.test.ts` checks that a consent signed by a key not
associated with the voter, or a block written by it, is refused, and that an association in the
held log makes the same records valid.

D4 and E6 are kept on administration changes (plan 2.1, second slice, 2026-12-11), by seeded tests
in `test/governance/admin.test.ts`. D4: outside a test run a replica admits no change that takes
effect sooner than 300 s after it was made, to the second, and every change it admits leaves that
gap. E6: a change sealed by the `rad` quorum of the administration its session opened under stays
sealed as cosigns arrive, in any order; `spec/lean/Quorum.lean` proves `quorum_monotone` of
the count the validators use. The other quorum seals (registration decisions, the roll) count
signers the same way, as `need <= count`. The same file tests D2 for its AdminSignature facade: the
next administration is admitted exactly when that quorum signed it. D2 stays on the list until its
ElectionKey and VoteBlock facades are kept too. The arrival test (C5) now carries two
administration changes, a cosign and a cancellation, and fifteen mutations of the quorum, the delay
floor and the validators each fail a law with its seed.

D1 is kept on officer invitations (plan 2.1, third slice, 2026-12-11), by seeded tests in
`test/governance/invite.test.ts`. An invitation pairs an authority with a person; the person
answers with the invitation key, and the answer that counts is the first made while the invitation
was neither withdrawn nor expired. Seeded histories of an invitation, its resends, withdrawals and
answers, some made after the expiry, are read as a replay of the same records one at a time reads
them, and every order of arrival admits the same records and counts the same answer. A change adds
an officer only once a replica holds that person's acceptance of an invitation. The arrival test
(C5) now carries an accepted invitation and one resent and withdrawn. Of sixteen mutations of the
validators and the read, fifteen fail a test; the sixteenth, an invitee read that does not check
the counted answer accepted, changes nothing, as a decline names no user.

Kept 2026-12-17, by seeded tests in `test/laws/`. B1 (`merge-kinds.test.ts`): the one algebraic
kind is the cosign, and its signers over a merge of logs are their union, in any order and grouping.
B2 (same file): the monoidal kinds are the final vote and the vote block, and the tally over sets of
blocks is associative with the empty set as its unit. T2 (`strike-outs.test.ts`): every strike two
devices write names one earlier version of the same entity and author, and a malformed strike is
refused and changes no live version. C1 (`test/boxes/storage.test.ts`): a view is a fold of the
log, so a box rebuilt from its log in any order reads the same. B5 (`ephemeral.test.ts`): final votes
live only in the pool, and no registry admits one. C2 (`monotone-views.test.ts`): eleven views over
logs L ⊆ L′ only grow. E1 (`seal-rules.test.ts`): every seal count takes a quorum or a witness rule,
at six call sites, and each settles at its need and not below. T7 (`derived-state.test.ts`): no held
record stores a derived state, and every party, order and clock reads the same results. B4
(`arrows.test.ts`): a registration decision is approve or refuse, and an association's approval
needs its challenge step and the answer held, in any delivery order; the door now waits for both
(`associationArrow` in `src/validation.ts`). D2 (`facades.test.ts`): the election key needs every
keyholder's ceremony records and refuses a dissenting restatement, and a vote block opens to as many
votes as voters only with every consent. C6 is restated for interest sets (ADR-0010, amendment of
2026-12-17) and kept by `interest.test.ts` on the world and on the officer's member rule; a voter
holds its own counted records only, and a recount fetches the rest. F5 is also kept with the count
done once (`count-once.test.ts`): a vote opened on OpenSSL's ECDH is what `openWith` opens, a block
opened once reads back as opening each vote again, and an election counts the same on every read,
with a voter's recount meeting the sealed root. H4's
signature half is kept by `verify.test.ts`: vt's OpenSSL check never admits what noble refuses
(ADR-0002, amendment of 2026-12-17). A5 (`tiers.test.ts`): a registrant binds the
digests of its public tier record and of its selective and private details, so its signature breaks
when any tier changes; the door admits only the public tier its registrant's digest names, and a
lifecycle action keeps the same digests. Before this the public tier was a separate record its
registrant did not name, and the selective and private tiers were bound only through the sealed
envelope's ciphertext in the request.

C4 (`congruence.test.ts`): the storage boxes K1 and G2 hold bisimilar are swapped party by party
inside the whole-election world, and every seeded wiring answers every step, holds the same records
by concept and reads the same results as the all-in-process one, compared as the differential
compares. A box that drops one append in forty fails it. D3 stays on the list: vt's pairings are cadre
admissions, which have no composition operation in the code to test, so the law lives on paper.
E8 stays on it too: a validation record for every validation, passing or failing, needs a decision
on who signs it, where it travels and what it costs before any code.

A2, G1, G3 and G4 stay on the list until the conversion covers every table a read verb shows. The
next family holds upstream's own signatures, CIDs and secp256k1 keys, which vt replaces, so how the
conversion carries them is written up for a decision first
(`docs/review/2026-12-17-conversion-crypto-columns.md`).

E7 stays on the list. Of its two findings (`docs/review/2026-12-17-e7-findings.md`) the first is
settled for the result: a sealed result lists its blocks, so nothing that arrives later moves it
(ADR-0004, amendment of 2026-12-28). The second, one officer signing two rolls, still waits for a
founder decision.

Since 2026-12-28 four tests keep what a review by the Sereus team found missing.
`what-counts.test.ts`: a block without a quorum of stamps from before the close never counts (E4), a
sealed result does not move and two sealed lists are a conflict (E5), and a consent and the removal
of its device may arrive in either order (H6). `waiting.test.ts`: what waits at a door survives a
restart, and an arrival that could not be kept is not acknowledged (C6). `vote-delivery.test.ts`, on
daemons: a vote is `sent` only when an officer holds it, any member delivers the block (C6), and the
voters of a block one member never consented to pool again, sealed afresh, and count once (E3). C6
rests on fair delivery, stated in ADR-0010's amendment of the same date.
