<!-- A copy of the Claude Doc https://claude.ai/artifact/RHQ6Pc3meh9DVtY4w64ojx, exported as Markdown on 2026-12-11 (revision 36). The doc is the original; this copy is kept beside the code it informed and is not edited here. Embedded diagrams are not exported. -->

# VoteTorrent composed: a specification as laws

Dec 10, 2026 · @Risav Karna

This booklet is a specification. It states, as laws, what VoteTorrent becomes when it is composed with the CoSys records work: MACER says what a record is, MAVEN says what a box does with records, Collaboration Is Composition says how boxes are wired into units, Poly and Org give the category theory under that wiring, and CALM says where coordination is needed and where it is not.

The method is the one in [Specs as Laws](https://risav.dev/specs-as-laws): a spec is a law with hidden quantifiers, and writing the quantifiers down is the whole method. Every law here says who it holds for, which connective it uses, whether it is proved in Lean, tested by seeded property tests or fenced by the architecture, and where VoteTorrent stands on it today.

VoteTorrent facts come from gotchoices/votetorrent, branch feat/VoterConnectNetwork at a8b3835 (7 Dec 2026), read from the schema, the workflows package and the implementation notes. The workings behind each claim are in the two earlier docs: [VoteTorrent through MACER](https://claude.ai/artifact/MMdfShQVZUAi2ZqiU9me6b) and [VoteTorrent as composition](https://claude.ai/artifact/Yb1pcBnLUgWtVPLfsuqPLD). CoSys does not use the GotChoices stack; this booklet reads VoteTorrent and proposes laws it could adopt.

## 1. Introduction: the words this booklet uses

An election is many people writing small signed facts and agreeing, at a few moments, that something is now settled: the roll is final, the polls are closed, this is the result. Most of the work can happen in any order on any device. A few steps cannot, because they depend on something not having happened. This booklet names those steps, says what settles each one, and states the rest as laws that any implementation must keep.

The terms below come from five sources: the Specs as Laws method, the records papers (Collaboration Is Composition, What Absence Costs), the MACER and MAVEN schema, category theory, and VoteTorrent itself. Each is defined once here and used with that meaning everywhere after. Read the first two tables to follow the laws; the rest can be looked up when a term appears.

### 1.1 The method

| Term | Meaning |
| --- | --- |
| Law | A property that must hold for every input in some set. A requirement written as a law can be checked by a machine. |
| Quantifier | The "for every" or "there exists" in front of a law. Most bugs in a spec are a quantifier left unsaid: for every voter, or only for registered ones? |
| Connective | How a law combines facts. **and**, **or**, **with** and **put** are monotone (adding facts never breaks them). **not** needs care. **once** means at most one use. **never** means no path at all. |
| Monotone | A rule whose answer can only grow as facts are added. Monotone rules give the same answer in any order and need no coordination. |
| Property test | A test that draws many inputs from a generator with a fixed seed and checks a law on each: `forAll(gen, law, {seed, runs})`. A failure shrinks to the smallest input that still fails. |
| Generator | A source of test inputs. Generators here draw from small sets (3 voters, 2 ballots, 4 time stamps) so that ties, duplicates and races come up often. |
| Persona | A party in a test, with its own keys and device: a voter, an officer, a keyholder. Personas are parties, so tests use the same signatures as production. |
| Scenario | A law about a workflow, written Given / When / Then / Otherwise. Otherwise says what happens when a step is refused, offline or crashed. |
| Door | An entry point: an app screen, the `vt` CLI, an agent tool. The Doors law says every door does the same thing for the same input. |
| Fence | A law whose quantifier is never, kept by the architecture (a module boundary, a type, a missing API) instead of by a test. |
| Ratchet | A list named `NOT_YET` of laws that do not hold yet. It may only shrink. |
| Proved / tested / fenced | Where a law is kept. Model laws are proved in Lean, code is tested against the model, architecture is fenced. |

### 1.2 Records and boxes

| Term | Meaning | In VoteTorrent |
| --- | --- | --- |
| Record | A signed fact `(a, t, κ, I, c)`: author key, time, kind, inputs it cites, content. Records are never edited; a change is a new record. | A row in the Quereus schema with its signature, such as a VoteBlock or an OfficerSignature. |
| Kind | The type of a record. The kind decides who may sign it and how it merges. | A table: RegistrationRequest, ElectionKey, ElectionTally. |
| Log | The set of records a party holds. Logs only grow. | A peer's replica of the election's tables. |
| Box | A machine that reads records and emits records, and whose state is a function of its log. Formally a Mealy machine, `Box R := Mealy R (List R)` in tda `spec/Macer/Box.lean`. | A workflow in `packages/workflows`, or the pool agent. |
| Log-determined | Two boxes with the same log are in the same state. Restarting from the log rebuilds the state exactly. | Holds for the workflows that read tables; the pool agent keeps timers that are not in the log. |
| View | What a party can see, computed as a fold over its log. | The voter's timeline stage, an officer's queue. |
| Unit | A party, or a group that acts as one, with a key and a role. | A registrant, an officer, an authority, a keyholder group. |
| Co-signature | One record signed by several keys, each signing the same bytes. | OfficerSignature rows gathered into an AdminSignature. |
| Mailbox | A one-step delay between boxes: a record sent now is read next step. It makes wiring safe when boxes run apart. | Replication between peers, and the pool's message relay. |
| Pairing | A standing permission for two units to send each other records. Made in a ceremony or by an introduction. | An InviteSlot accepted; a keyholder admitted to a DKG. |
| Composite and facade | A group of units wired together that shows one key to the outside. The facade is that key. | Three composites: the officer quorum, the keyholder group behind the ElectionKey, and the vote pool behind a VoteBlock. |

### 1.3 MACER: what a record is

MACER is the records meta-schema used in tda (ADR-37). Its five levels go from the most general to the most specific.

| Level | Meaning | In VoteTorrent |
| --- | --- | --- |
| **M**etatype | The domain a record lives in: temporal, monetary, medical, cadastral, organisational. | Elections are organisational, with temporal records for the timeline. |
| **A**rchetype | The shape of a record's data, which fixes how copies merge and whether a seal is needed. Five archetypes: ephemeral (expires, retained or not), numerical (merges by arithmetic), monoidal (merges by an associative operation with a unit), categorical (records are arrows that compose, in the category-theory sense), algebraic (records obey stated equations, such as a join). | Pool messages are ephemeral and not retained. Tallies are numerical. Vote sets are monoidal. Registration and admin chains are categorical. Status and keys are algebraic. |
| **C**oncept | A named kind with its fields and rules, written in Lean when shared by everyone. | Registrant, Ballot, Election, Keyholder. |
| **E**ntity | One thing a concept describes, with a stable id. | One registrant, one election. |
| **R**elation | A typed link between entities. | Registrant to ballot, keyholder to election. |
| Seal | A record that declares that something is now settled, including that something did not happen. Signed by whoever the seal rule names. | AdminSignature at quorum, ElectionKey with no dissent, ElectionCertification. |
| `seal_rule` | Who may seal a kind: a **quorum** of named signers, a **witness** that saw the moment, or a **lease** held for a while. A lease counts as a seal. | Admin.ThresholdPolicies sets quorums per scope (rn, rad, vrg, iad, uai, ceb, mel, cap, ik). |

### 1.4 MAVEN: what a box does

MAVEN is the behaviour side of MACER. MACER describes the data; MAVEN describes the machines that read and write it. The two meet at every level.

| Level | Meaning | In VoteTorrent |
| --- | --- | --- |
| **M**odel | A box, read as a handler of effects. In Poly it is a map `S y^S → p` from its states to its interface p. | The vote-sending workflow, the DKG evaluator, the pool agent. |
| **A**ction | One input record arriving at a box. | A vote submitted, a share released. |
| **V**iew | A fold over the log, chosen by archetype: sum for numerical, join for algebraic, composition for categorical. | The tally, the registrant's status, the timeline stage. |
| **E**ffect | An algebraic effect: an operation together with the equations it obeys. A model handles effects; the archetype supplies the equations. Every verb the kernel supports is an effect in one signature (Chapter 7). | vote, co-sign, seal, publish, let a deadline pass. |
| **N**atural transformation | A structure-keeping translation. It acts on both sides at every level: on instances (one log into another) and on models (one handler into another). | Translating VoteTorrent records into CoSys records and back; swapping the Quereus store for another. |

The pairing is a symmetry. MACER is algebra (how records are built and combined); MAVEN is coalgebra (how machines unfold over records). Natural transformations move between both at once, so a law stated for one side has a mirror on the other.

### 1.5 Category theory, briefly

| Term | Meaning |
| --- | --- |
| Category | Objects and arrows between them that compose. A schema is a category: kinds are objects, references are arrows. |
| Functor | A map between categories that keeps composition. An instance of a schema is a functor from the schema to sets. |
| Natural transformation | A map between two functors that commutes with every arrow. Log growth `L ⊆ L′` is one; so is a faithful translation between schemas. |
| Algebraic effect and handler | An effect is a set of operations with equations (for example, adding a vote twice is the same as adding it once). A handler gives the operations meaning. Two handlers that both satisfy the equations are interchangeable. |
| Poly | The category of polynomial functors. A polynomial `p` lists positions (what a box can show) and, for each, directions (what it can receive). It is the standard language for interfaces of interacting machines. |
| Wiring | A map of polynomials that says which outputs feed which inputs. Changing wiring is itself a map, so a whole collaboration is again a unit. |
| Coalgebra | A machine described by what it does next from each state. Boxes are coalgebras; logs are their traces. |
| Org | The setting in Poly where the wiring itself changes over time, driven by the boxes. A pairing registry is an Org coalgebra. |
| Bisimulation | Two machines are bisimilar when no outside test can tell them apart. Congruence: replacing a box by a bisimilar one leaves the collaboration bisimilar. |
| Lens | A pair of maps, get and put, between a whole and a part. Round-trip laws say a put after a get changes nothing. |
| Gluing | Local views that agree on overlaps combine into one global view (the sheaf condition). |

### 1.6 Coordination

| Term | Meaning |
| --- | --- |
| CALM | Consistency As Logical Monotonicity (Hellerstein and Alvaro). A program has a coordination-free consistent implementation exactly when it is monotone. |
| Join | A merge that is commutative, associative and idempotent. Joins can be applied in any order, any number of times. |
| Absence step | A step that depends on something not having happened: no second vote, no dissent, no late ballot. It is not monotone, so it needs a seal. |
| Quorum | A set of signers big enough that any two such sets overlap. A quorum seal cannot be contradicted by another quorum. |
| Threshold signature | One signature made by any k of n keyholders, checked against one public key. The cryptographic form of a facade. |
| Witness and TSA | A witness signs that a moment happened. A time-stamping authority (TSA) is a witness for time. |
| Lane | Optimystic's two commit paths: `serializable` (quorum) and `convergent` (merge). |
| Pen rule | No pencils, no erasers. Every store in every schema only appends: nothing is overwritten or deleted, and current state is always a view over the records. |
| Strike-out | A correction written in pen: a new record that names the version it strikes. The struck version stays in the log. |
| Edit window | A time span in which strike-outs are allowed, capped by time and not by count. A witness seal at its close turns the latest unstruck version into the immutable record. Time-based MACER: one data model across time and states. |

### 1.7 VoteTorrent terms

| Term | Meaning |
| --- | --- |
| Network and authority | A network is the set of peers for a group of elections. An authority runs elections on it, through officers. |
| Officer and admin | An officer signs for an authority. Admin changes need a quorum of officers by scope and wait `ADMIN_CHANGE_DELAY_MS` (5 minutes) before they take effect. |
| Registrant | A voter on a roll, with status active, suspended or revoked. Registration and association requests pass through officer decisions. |
| Keyholder and DKG | Keyholders jointly make the election key by distributed key generation (DKG): rounds 0 to 4, at most 3 attempts, a 24-hour deadline per round. No single keyholder holds the private key. |
| Election key and release | The public key encrypts votes. After voting, keyholders release their shares so votes can be decrypted and counted. |
| Ballot and timeline | A ballot is a question with its options. The timeline names the stages, from registrationEnds to closed. |
| Pool and vote block | Voters gather in a pool of 3 to 16, each adds an encrypted vote, and every member signs the resulting vote block. The block hides who cast which vote. |
| Tally and certification | The tally counts decrypted votes per revision. Certification is the officers' quorum vote (scope mel) that the tally stands. |
| Quereus, Optimystic, strand | Sereus terms, foreign to CoSys. A party's cadre is the nodes it runs. A strand is an invitation-only SQL database shared among parties on its own network, served by each member's cadre and running a signed app schema (sApp). Quereus is the SQL engine; Optimystic stores each block on a cluster of nodes (four by default) that approves commits to it, and a "strand commit" means that cluster majority. Sereus Fabric is the whole stack. |
| `vt` | The command-line door over the same workflows the apps use. |

## 2. The big picture

&#91;embedded content: the big picture · laws over records, boxes, wiring and seals, with VoteTorrent as the instance\]

Read the picture from the top. The laws hold over every layer. MACER and MAVEN describe the same election from two sides, the data and the machines, and natural transformations move between them. Wiring says which units talk and which groups act as one. CALM splits every step into those that can run anywhere and those that wait for a seal. VoteTorrent is the instance at the bottom.

**Fusing** VoteTorrent with this work means four things, one per layer:

1. Each table becomes a MACER kind with an archetype, so its merge rule and its seal rule are stated, not implied by the store. Every store is written in pen: nothing is overwritten or deleted in any schema, and a correction is a strike-out record, allowed only inside its edit window.
2. Each workflow becomes a MAVEN model that handles one shared effect signature, so the apps, the `vt` CLI and an agent tool are three doors on one handler.
3. The officer quorum, the keyholder group and the vote pool become composites with facades, so the outside sees one key for each.
4. The four steps that depend on absence become named seals, each with a `seal_rule`, so no step settles by a store's commit alone.

**Composing** means the result is again a unit. An election is a collaboration whose facade is its certified result. Other systems pair with it the way they pair with any unit: an organisation's DailySync knowledge base can cite the certified result as a record, and a Khoj study can read the tally view without any access to ballots. The congruence theorem of Collaboration Is Composition makes this safe: swap any box for a bisimilar one and the whole stays bisimilar.

The rest of the booklet states each layer as laws. Chapter 3 is the catalogue. Chapters 4 to 6 say how each law is checked. Chapter 7 is the effect signature, and Chapter 8 lists what VoteTorrent does not keep yet. Chapter 9 sets out time-based MACER (pen only, strike-outs inside windows, witnessed closes), and Chapter 10 translates the Sereus terms VoteTorrent is built on.

## 3. The law catalogue

Each law is written with its quantifier first. The columns say which connective it uses, where it is kept (proved, tested or fenced, from Chapter 6), and where VoteTorrent stands today: **holds**, **partly**, or **not yet**. A law marked not yet goes on the ratchet in Chapter 8.

### A. Records

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| A1 | For every record r and every two peers, `encode(r)` gives the same bytes (float-free deterministic CBOR), checked against fixed vectors. | put | tested | partly: rows are signed, no shared vectors seen |
| A2 | For every record r, `decode(encode(r)) = r`. For every VoteTorrent row v, `back(to(v)) = v` when translated into CoSys records. | and | tested | not yet: no translation exists |
| A3 | For every signature, the signed bytes include kind, election id and content, so a signature made for one kind never verifies as another. | not | tested | partly: officer signatures carry a scope |
| A4 | For every log L and step, `L ⊆ next(L)`. A change is a new record that cites the old one. This holds in every schema, the registration schema included: no UPDATE, DELETE or INSERT OR REPLACE anywhere, and the engine refuses them. No pencils, no erasers. | never (no edit) | fenced | not yet: six engines change rows in place |

### B. Merges, by archetype

These are the equations of the effect theory. Any handler that keeps them may apply records in any order.

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| B1 | Algebraic kinds: for all a, b, c, merge is commutative, associative and idempotent. | and | proved (`join_comm`) | holds for status and key sets |
| B2 | Monoidal kinds: for all vote sets, combining is associative with the empty set as unit; with distinct ids it is a join. | with | proved | holds by primary key |
| B3 | Numerical kinds: for every log, the tally is a fold that ignores order and duplicates. | and | proved (`fold_perm`, `fold_dup`) | holds per revision |
| B4 | Categorical kinds: for every chain, each step cites its predecessor and only allowed arrows compose: registration p→a or p→r, association p→c→a or p→c→r. | and | tested | holds: the p→a skip is refused |
| B5 | Ephemeral kinds: for every pool message m, m is in no durable log after its pool ends. | never | fenced | holds by design, not fenced |

### C. Models

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| C1 | For every box B and log L, the state of B is a fold of L, and rebuilding from L gives the live state. | and | tested | holds for workflows; pool timers are ephemeral |
| C2 | For every L ⊆ L′ and monotone kind, `view(L) ≤ view(L′)`. | and | proved | partly: the timeline stage reads the writer's clock |
| C3 | Doors: for every input x, the app, `vt` and an agent tool give the same records. Bookkeeping times keep only their order; chosen times match exactly. | and | tested (differential) | partly: shared workflows package, no differential checker |
| C4 | Congruence: for every wiring W, if B is bisimilar to B′ then C(W, B) is bisimilar to C(W, B′). | and | proved (CosysCalco) | not yet stated |
| C5 | For every replicated row, validation runs before the row enters any view. | not | tested | not yet: schema note 62-48 |

### D. Wiring

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| D1 | For every record sent from u to v, a pairing of u and v stands at send time. | and | tested | holds through InviteSlots and admission |
| D2 | For every composite, outsiders verify one facade: AdminSignature (a quorum of officers per scope), ElectionKey (all keyholders agree, none dissent), VoteBlock (every member signs). | with | tested | holds |
| D3 | The pairing registry has an identity and composes associatively, so a collaboration is again a unit. | and | proved (on paper) | not yet stated |
| D4 | For every admin change, effect time ≥ signing time + 300 s. | and | tested | holds (`ADMIN_CHANGE_DELAY_MS`) |

### E. Seals

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| E1 | For every step that depends on absence, its kind names a `seal_rule` (quorum, witness or lease). | not | fenced (`admits`) | not yet: three steps settle by an Optimystic cluster majority |
| E2 | Roll final: no registration counts for an election after a quorum seals the roll. | not | tested | partly: registrationEnds is read from the writer's clock |
| E3 | Once: for every registrant r and ballot b, at most one vote of r on b is counted, settled by a named seal. Before casting, a vote may be revised privately on the voter's own devices, and the last version is the vote: a revision is a strike-out record that names the version it strikes. Nothing is erased (no pencils, no erasers), and the latest unstruck version in the window counts. At the window's seal the latest version becomes the immutable vote, and later versions are refused. One data model covers both states, with time as part of the record. | once | tested | partly: primary key plus cluster majority, no named seal, no edit window |
| E4 | Polls closed: every counted vote is witnessed before close by the network's time-stamping authorities. The same witness law holds wherever the original spec (doc/election.md) asks for TSAs: revisions before the cut-off, key share release, tree nodes, and anomaly records. | not | tested | not yet: TSAs exist but are unchecked |
| E5 | Result: one tally per revision is published under a seal, and certified by a mel quorum. | once | tested | partly: certification holds; publish has one signer |
| E6 | Adding signatures never unseals: quorum is monotone. | and | proved (`quorum_monotone`) | holds |
| E7 | Once sealed, a claim is positive data, so everything downstream of a seal is monotone again. | and | proved (`sealed_positive`) | holds where seals exist |

### F. Voting

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| F1 | Every member of a counted vote block is an active registrant on the sealed roll. | and | tested | holds in workflows |
| F2 | Secrecy: no record, durable or not, links a registrant to an option. | never | fenced | holds by pool design, not fenced |
| F3 | For every vote block, the number of votes equals the number of voters. | and | tested | holds (VoteBlock, VoteBlockVoter) |
| F4 | Receipt: every voter in a committed block can find that block in the log. | and | tested | holds |
| F5 | For every log, the tally equals the sum of decrypted votes, whatever the order of blocks. | and | proved (`fold_perm`) | holds |
| F6 | Keyholders release shares only after the polls-closed seal is in their log. | and | tested | partly: release is triggered by the clock |
| F7 | The election key exists only when all keyholders agree and none dissent, and the DKG evaluator gives the same phase for the same inputs. | and | tested | holds (`dkg-evaluator.ts`) |

### G. Natural transformations

| # | Law | Connective | Kept by | VoteTorrent today |
| --- | --- | --- | --- | --- |
| G1 | A translation T of schemas keeps composition: `T(g∘f) = T(g)∘T(f)`, and keeps each kind's archetype. | and | proved | not yet: no translation |
| G2 | Two handlers that keep the effect equations give equal views for every log (for example, two different stores). | and | proved, then tested | not yet stated |
| G3 | Views commute with translation: for every log L, `T(view(L)) = view(T(L))`. | and | tested | not yet |
| G4 | Instances and models move together: a translation of records comes with a translation of the handlers that read them. | with | proved | not yet |

### H. Fences

| # | Law | Kept by | VoteTorrent today |
| --- | --- | --- | --- |
| H1 | Never: a reserved kind (vote, seal, certification) signed by an agent key alone. Agents draft, people sign. | type of the signing API | not yet stated |
| H2 | Never: a pool message in a durable store. | module boundary | holds, not fenced |
| H3 | Never: a record of a kind the spec does not list. `admits(spec, r)` is false, so it is refused. | closed-world check at every door | not yet |
| H4 | Never: a replicated row in a view without validation. | store API | not yet |
| H5 | Never: a seal that rests on the writer's clock alone. | seal API takes witnesses | not yet |

## 4. Scenarios

A scenario is a law about a workflow: `Scenario<S, A> { given, when, then, otherwise }`. Otherwise says what happens when a step is refused, a party is offline, or a device crashes mid-step. Each row below is one scenario; the tests run it through every door.

| Scenario | Given | When | Then | Otherwise |
| --- | --- | --- | --- | --- |
| Register | An open roll and a person with a key | The person files a RegistrationRequest and an officer decides | One chain p→a or p→r, cited by its decision | A duplicate gets decision d; after the roll seal the request is refused |
| Associate | An active registrant and an authority | Request, confirmation, then officer decision | p→c→a or p→c→r | A direct p→a is refused (B4) |
| Change admin | A threshold policy for the scope | Officers co-sign the change | It takes effect after 300 s, at quorum | Below quorum nothing changes; an AdminCancellation inside the delay stops it |
| Make the key | n keyholders admitted | DKG rounds 0 to 4 run | ElectionKey with all agreeing and none dissenting | A missed 24 h round restarts, at most 3 attempts, then failed |
| Send a vote | An open window, an eligible voter, a pool forming | The voter joins a pool of 3 to 16, adds an encrypted vote, signs the block | One committed block holds the vote; the voter can find it (F4). Until the edit window closes the voter may strike out and cast again; the struck version stays in the log | Coordinator silent 60 s: dropped. Not signed in 120 s, deadline or already voted: no block, the vote is not cast, the voter is told why |
| Release shares | The polls-closed seal in the log | Each keyholder releases its share | Votes decrypt once enough shares arrive | No seal: no release (F6). A keyholder overdue: flagged, others continue |
| Publish and certify | Shares released, a tally revision | The tally is computed and sealed; officers vote at mel quorum | One certified result, outcome p or n | A second tally for the same revision is refused (E5) |
| Strike out a vote | A draft vote on the voter's own devices, its private window open | The voter strikes out the draft and writes a new version, privately | The struck version stays in the log; the new one is live; at the witnessed close the live version becomes the final vote, the only one cast, in the common casting period (T3 to T9) | A strike-out stamped after the close is refused; with fewer than NumberRequiredTSAs stamps the window stays open |

**Offline law.** For every two devices of one party with the link cut, writes on both converge when the link returns, and the views agree. The exceptions are exactly the sealed steps, which wait for their seal instead of guessing.

## 5. Personas and generators

Personas are parties: each has its own keys and its own device, and signs with the production code path.

| Persona | Role | Why it is there |
| --- | --- | --- |
| Voters A, B, C | Registrants | Three is the smallest pool, so every pool test is at the edge |
| Officers 1, 2, 3 | Threshold 2 of 3 per scope | Quorum, below quorum and cancellation |
| Keyholders 1, 2, 3 | DKG and release | One can be slow, one can dissent |
| One agent | Drafts requests and reports | The agents-draft, people-sign fence (H1) |
| Two time-stamping authorities | Witnesses | Polls closed and roll final (E2, E4) |

Generators draw from small sets so that collisions are common: 3 voters, 2 ballots, 4 time stamps, 2 devices per voter, seeded with Mulberry32 so a failure replays. The races worth generating on purpose:

- the same vote sent from two devices of one voter;
- a revocation and a vote for the same registrant at the same stamp;
- a vote stamped at the close time exactly;
- a coordinator that goes silent after collecting signatures;
- a keyholder whose clock runs ahead of the TSAs;
- an admin change and its cancellation inside the 300 s delay;
- a strike-out stamped exactly at the window close;
- many strike-outs of one vote from two devices, arriving out of order;
- a TSA that answers late or not at all.

## 6. Proved, tested, fenced

Model laws are proved once in Lean. Code is tested against the model with seeded property tests through every door. Architecture keeps the never-laws by making the forbidden path impossible to write.

| Kept by | Laws | Where |
| --- | --- | --- |
| Proved in Lean | B1 to B3, C2, C4, D3, E6, E7, F5, G1, G2, G4 | Existing: `join_comm`, `fold_perm`, `fold_dup`; CosysCalco congruence and order independence; CosysSocial `calm_social`, `sealed_positive`, `quorum_monotone`. To write: once-per-ballot as a linear resource, handler independence, translation functoriality. |
| Tested | A1 to A3, B4, C1, C3, C5, D1, D2, D4, E2 to E5, F1, F3, F4, F6, F7, G3 | `forAll(gen, law, {seed, runs})` over the personas, run through the apps, `vt` and an agent tool, with a differential checker and a shrinker. VoteTorrent's `vt` coverage run is the starting harness. |
| Fenced | A4, B5, E1, F2, H1 to H5 | Types and module boundaries: an append-only store API, a signing API that refuses agent keys for reserved kinds, a seal API that takes witnesses, a closed `admits` check at every door. |

## 7. The effect signature

Every verb the kernel supports is one operation in one signature. Each comes with its equations; a model is any handler that keeps them. Where the equations make the verb monotone it runs anywhere. Where the verb depends on absence, the last column names the seal it waits for. Voting is one row among many: the same shape covers payments, care and bookings.

| Verb | Equations | Monotone? | Seal it waits for |
| --- | --- | --- | --- |
| emit | Idempotent; commutes with other emits | yes | none |
| co-sign | Idempotent per key; commutes across keys | yes | reaching quorum is the seal |
| lease | At most one holder per thing per interval | no | lease |
| check freshness | A read relative to a witness; idempotent | no | witness |
| seal | Idempotent; after it the claim is positive data | closes a gap | quorum, witness or lease |
| vote | Strike-outs allowed until the window closes, then once per registrant per ballot; commutes with others' votes | no | one vote per ballot, polls closed |
| approve | Idempotent; one decision per request | no | officer quorum |
| pay | Once per payment id; amounts add | no | lease or quorum on the balance |
| consent | Grants add; a withdrawal is a later record | no | the subject's own signature, witnessed |
| prescribe | Once per prescription id; co-signed by the clinician | no | clinician signature; dispense cap |
| register | Adds to a roll | yes until the roll closes | roll final |
| book | One holder per slot | no | lease |
| report | A view emitted as a record; idempotent | yes over sealed inputs | inputs sealed |
| let a deadline pass | Holds once the time is witnessed | no | witness (TSA) |
| publish | Once per revision | no | result seal |
| destroy | A tombstone; idempotent | no | owner's seal under the retention rule |
| suspend | A status window; suspend then resume must be ordered | no | quorum for the scope |
| infer | Same seed and inputs give the same draft; output is a draft only | yes | none; a person signs (H1) |
| answer | Emits a draft answer; idempotent | yes | none |
| notify | At least once; the receiver deduplicates by id | yes | none |
| strike out | Names the version it strikes; idempotent; allowed only while that record's edit window is open | yes inside the window | window close, witnessed by TSAs |

## 8. The ratchet

The laws VoteTorrent does not keep yet. The list may only shrink. Applying this booklet to the current code means working down it in an experimental fork, with each item closed by a passing law.

```ts
export const NOT_YET = [
  'A2 translation round trip, VoteTorrent rows to CoSys records',
  'A4 immutable records in every schema: engine refuses UPDATE and DELETE',
  'E3 vote edit window: strike-outs until a witnessed close',
  'C3 differential checker over app, vt and agent tool',
  'C5 replicated rows re-validated (schema note 62-48)',
  'E1 every absence step names a seal_rule',
  'E2 roll final from a seal, not the writer clock',
  'E3 one vote per ballot as a named seal',
  'E4 TSA witnesses wherever the spec asks (revisions, window close, key release, tree nodes, anomalies)',
  'E5 tally publish under a seal',
  'F6 key release waits for the polls-closed seal',
  'G1 to G4 translation and handler laws',
  'H1 H3 H4 H5 fences',
  'T1 to T9 time-based MACER: pen only, private version graph, witnessed close, cast together, anchor',
] as const;
```

The four seal items (E2 to E5) and C5 change the most behaviour. The translation laws (A2, G1 to G4) are what makes the composition with CoSys real. Which of these go into the first sprint is for the team to decide.

## 9. Time-based MACER: pen, windows and witnesses

The review settled three rules that apply to every schema, not only to votes. Together they give one data model across time and states: a record never changes, and what changes over time is which records count.

**Pen, not pencil.** Every store only appends. No table in any schema takes UPDATE, DELETE or INSERT OR REPLACE, and the engine refuses them, so the rule is fenced as well as tested. Current state is always a view: a fold over the records, by archetype.

**Strike-outs inside a window.** Some records may be corrected for a while. A correction is a strike-out: a new record that names the version it strikes and carries the new content. The struck version stays in the log. The window is capped by time, not by count, so a voter may strike out as often as they like until it closes.

**Witnessed closes.** A window closes by a seal whose time is witnessed by the declared timestamp authorities, at least the required number of them. The writer's clock never closes a window. After the seal, the latest unstruck version is the immutable record, and any later strike-out is refused.

**The vote, defined (Risav, 10 Dec).** A vote is the last version a registrant settles on before casting. The versions are private: they live in an append-only graph in the voter's own log, on the voter's own devices, each version citing the one it strikes. No version reaches a pool, a block or any other party. At the private window's witnessed close the last version becomes the voter's final vote, and only that final vote is cast.

**Cast together, counted together.** VoteTorrent works best when every voter casts at one time: a single casting period in which all final votes enter pools together, and a count in which every participant of the network takes part. Pools then form from the whole electorate at once, which widens each voter's anonymity set and removes the advantage of voting early or late. Because only one final vote per voter ever leaves the voter's device, the tally needs no rule for superseded votes. The sealed final set can also be anchored in a blockchain or any other durable immutable store by publishing its hash; the anchor is evidence, and the election's own log stays the record.

This changes VoteTorrent's pool agent, which today forms pools continuously (when full, after 20 s of quiet, or 60 s before close). Under this design it forms them only in the casting period.

```mermaid
stateDiagram-v2
  [*] --> Open: cast v1
  Open --> Open: strike out vN, cast vN+1
  Open --> Sealed: window close, witnessed by TSAs
  Sealed --> Sealed: later strike-out refused
  Sealed --> Cast: final vote enters a pool in the common casting period
  Cast --> Counted: everyone counts together
  Counted --> [*]
  note right of Open: private to the voter's devices
```

### Where VoteTorrent's spec asks for witnesses

`doc/election.md` already asks for TSA stamps in five places. Each becomes a witness seal checked on every replica.

| Event | What the stamp proves |
| --- | --- |
| Election revision | It was made before the revision cut-off. The TSAs are named in the immutable election record. |
| Edit window close and polls close | No vote version or vote counts after it. |
| Key share release | The share was released in the releasing-keys stage, not early. |
| Signed tree nodes | Each node of the built tree existed at its time. |
| Anomaly records | An early key disclosure is proved early. |

### Laws

| # | Law | Connective | Kept by |
| --- | --- | --- | --- |
| T1 | For every schema, every log L and every step, `L ⊆ next(L)`. | never (no overwrite) | fenced by the engine, proved on the model |
| T2 | Every strike-out names exactly one earlier version of the same entity, signed by the same party. | and | tested |
| T3 | A strike-out is admitted only if its witnessed stamp is before the window's sealed close. | not | tested |
| T4 | For every log, the live version of an entity is the latest unstruck admitted version, whatever the order the records arrived in. | and | proved (as `fold_perm`) |
| T5 | After the window seal, the live version never changes, for every later extension of the log. | and | proved |
| T6 | A window closes only with stamps from at least NumberRequiredTSAs of the TSAs the record declares. | and | tested |
| T7 | One concept covers open and sealed states: state is a function of the records, the seals and the witnessed time, never a stored flag. | with | proved |
| T8 | For every registrant and ballot, exactly one final vote is cast: the last version in the voter's private graph at the witnessed close. All final votes enter pools in one casting period, and the hash of the sealed final set matches its anchor in any durable store it was published to. | and | proved on the model, tested against the anchor |
| T9 | Never: a vote version other than the final one leaves the voter's own log. Drafts and strike-outs are private to the voter's devices. | never | proved for the chosen construction |

The Lean statements to prove in the fork, written in the style of `spec/Macer`:

```lean
-- T4: arrival order does not matter
theorem live_perm (L L' : List Rec) (h : L.Perm L') (e : EntityId) :
  live close L e = live close L' e

-- T5: a sealed version stays live under any extension of the log
theorem live_stable_after_seal (L M : List Rec) (e : EntityId)
  (hs : sealed close L e) :
  live close (L ++ M) e = live close L e
```

### The pattern beyond voting

The same three rules fit every verb that allows a correction for a while: a consent withdrawn before a study starts, a prescription amended before it is dispensed, a booking changed before its slot, an expense claim corrected before approval. In each case the correction is a strike-out, the window close is a witnessed seal, and the view after the seal is fixed.

## 10. Sereus terms, for reading VoteTorrent

VoteTorrent runs on the GotChoices stack, which CoSys does not use. These are its words, from `gotchoices/sereus` (`docs/concepts.md`, 10 Dec 2026), with where each lands in this booklet.

| Sereus term | What it is there | In this booklet |
| --- | --- | --- |
| Party | A person or organisation that takes part in strands. | A unit |
| Cadre | The set of nodes a party runs: phone apps, browser tabs, home machines, servers. | A unit's devices |
| Control database | A party's private database, replicated to its own nodes and changed only under owner-key signatures. | A unit's own log |
| Owner key | A signing key a person holds, which authorizes changes to the control database. | An accountable key |
| Strand | An invitation-only SQL database shared among parties, on a network of its own. | A composite unit with one shared log |
| Formation invitation | The token by which another party joins a strand. | A pairing ceremony |
| Closed strand | A strand that records its members and managers in its own tables. | An Org pairing registry |
| sApp | The app schema a strand runs, signed by its author. | The collaboration's MACER concepts |
| Cluster | The nodes (four by default) that store one block and approve commits to it. | Where uniqueness settles today, by majority |
| Offline mode | A commit resolves on the writing machine and reaches others later. | The convergent lane |
| Stamp and tombstone | A one-off value tying an approval to one row incarnation, and the Revocation row that retires it. Sereus reaps stale local copies. | Under the pen rule, a tombstone is a record and nothing is reaped from the log |
| Sereus Fabric | The whole stack: strands, cadres and peer-to-peer transport. | The platform under VoteTorrent |

## Sources

- Specs as Laws, [risav.dev/specs-as-laws](https://risav.dev/specs-as-laws).
- Collaboration Is Composition, cosys-work/tda `docs/papers/collaboration-is-composition/`.
- What Absence Costs, v2, DOI 10.5281/zenodo.24978085.
- ADR-37, the records meta-schema, and `spec/Macer/Box.lean`, cosys-work/tda.
- gotchoices/votetorrent, branch feat/VoterConnectNetwork at a8b3835: `packages/vote-core/schema/votetorrent.qsql`, `packages/workflows`, `packages/vote-engine` (pool agent, DKG evaluator), `doc/vt-workflow-coverage.md`.
- J. M. Hellerstein and P. Alvaro, Keeping CALM: when distributed consistency is easy, CACM 2020.
- D. Spivak and N. Niu, Polynomial Functors: A Mathematical Theory of Interaction.
- Earlier docs in this series: [VoteTorrent through MACER](https://claude.ai/artifact/MMdfShQVZUAi2ZqiU9me6b) and [VoteTorrent as composition](https://claude.ai/artifact/Yb1pcBnLUgWtVPLfsuqPLD).
