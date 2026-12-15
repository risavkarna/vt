<!-- A copy of the Claude Doc https://claude.ai/artifact/Yb1pcBnLUgWtVPLfsuqPLD, exported as Markdown on 2026-12-11 (revision 24). The doc is the original; this copy is kept beside the code it informed and is not edited here. Embedded diagrams are not exported. -->

# VoteTorrent as composition: Poly, Org, CALM, MACER and MAVEN

Dec 10, 2026 · @Risav Karna

Read through *Collaboration Is Composition*, VoteTorrent is a collaboration of voter, officer and keyholder units whose wiring changes as people register, link devices and pool their votes. Three of its parts are composites that act through one facade: the authority signs through its officer quorum, the keyholders through their joint election key, and each vote pool through one co-signed block. Voting itself is monotone except at four points, and those four points are the seals a CALM voting architecture has to name. The same split, what a verb adds and what absence it asks for, carries over to approving, paying, consenting, prescribing and the other verbs that DailySync.AI and KhojAI handle.

This builds on [VoteTorrent through MACER](https://claude.ai/artifact/MMdfShQVZUAi2ZqiU9me6b), which maps the records and draws the state machines. Here the subject is how the boxes compose. The MAVEN section follows Risav's definition: effects are algebraic effects, and natural transformations are a symmetry across every level of both MACER and MAVEN.

## At a glance

&#91;embedded content: composites with a facade · authority, keyholders, vote pool\]

Each composite is a collaboration that is itself a unit of the larger one, as the paper's theorem on routing maps states: readers check the facade and never the members' wiring.

## Collaboration Is Composition, term by term

Every definition of the paper has a working counterpart in VoteTorrent. The one structural difference is the log: the paper gives each unit its own log and routes records along pairings, while VoteTorrent shares one replicated strand per network and filters what each unit may read.

| Paper | VoteTorrent | Note |
| --- | --- | --- |
| Record `(a, t, κ, I, c)`, id = hash, author signs | A row signed over `Digest('<Kind>', ...)`; some rows content-addressed (`InviteSlot.Cid`, `VoteBlock.Cid`) | Incidences are foreign-key columns, not a role-labelled list |
| Unit | Authority, voter (registrant with a device), keyholder seat, authority peer | Persons appear only as roles: officer, keyholder, registrant |
| Co-signature | `OfficerSignature` on an `AdminSigning` digest; voter consent signatures on a block | Same idea: a further signature is a further record |
| Box, append-only, log-determined | Each app's engine over its replica; `NoUpdate`/`NoDelete` on almost every table | The `UPDATE` transitions (request status, revision number) break append-only at the row level |
| Monotone box (receive rule) | The DKG evaluator; recounting results; the public page | Each computes the same output from the same rows in any order |
| Mailbox (Moore delay) | Strand replication; the voter's staging strand to the authority; the pool rendezvous mailbox | Gives the delay that makes feedback safe |
| Pairing, made in a ceremony | Network join (code plus fingerprint read aloud out of band); registration plus association (voter signs the request, authority signs the record) | The fingerprint check is the out-of-band half of the ceremony |
| Introduction by a third unit | Invitations: an officer proposes, the invitee accepts | Adds nothing until both ends sign |
| Collaboration with changing wiring | New voters, new devices, re-association, vote pools forming and dissolving | Revocation (`RevokesDeviceKey`, registrant revoke) removes a wire |
| Claim type with authority rule | `Registrant` needs a `vrg` quorum; `VoteBlockVoter` needs the device key of an `Association` the authority signed | The second is dependent on a pairing record, like *PayRequest* |
| Accountable key, agents draft, people sign | "Administrators are always people"; automated steps signed by an `AuthorityPeer` registered under the `cap` scope | The `cap` row plays the part of `operated_by` |
| Congruence | The `vt` CLI and the apps run the same `workflows` code; a whole election runs on Node with six daemons | Bisimilar boxes, same composite |
| Trust as a fibration over observers | Each voter checks the network fingerprint; each device recounts and compares to the published tally | The tally is a count, which the paper's grades leave out on purpose; counts belong to the monoidal tally, not to trust |
| Gluing of record sets | Per-ballot blocks glue into the election tally tree; district geometry covers the map | The tally tree is gluing with a sum on top |

## Poly and Org

### Each unit is a dynamical system on its interface

In the paper, a unit `u` with its outgoing mailboxes is a map `S_u y^{S_u} → p_u`. A position of `p_u` is the set of pairings it stands in and the envelopes it holds back, and a direction is the set of envelopes it accepts in a round. For VoteTorrent's units:

| Unit | Position (what it shows the network) | Directions (what it accepts in a round) |
| --- | --- | --- |
| Voter | Its association with the authority, its open requests, ballots saved and not yet sent | Challenge nonces, decisions, pool messages, the election and ballot rows |
| Authority (composite) | Its registrants and associations, open signing sessions, pending administration change | Requests on the staging strand, officer signatures, keyholder rows |
| Keyholder seat | Its binding, the DKG rounds it has sent, whether its share is released | Other keyholders' round messages, the release task |
| Authority peer | The pools it hosts, the requests it has staged | Pool registrations, voter requests |

The routing map `ω` reads the pairings out of these positions. This is why a voter's vote can only travel once its association stands: the voter holds the envelope back until the pairing that routes it is in its own log.

### Three composites with one facade

*What Absence Costs* describes a governing body as a composite collaborator, decentralized inside and acting through one facade outside. VoteTorrent has three:

- **The authority.** Inside, each officer keeps a key and signs sessions. Outside, readers check one thing: an `AdminSignature` row for the session. The facade's rule is `Admin.ThresholdPolicies`, a quorum per scope, set by the administration that the `rad` holders co-signed.
- **The keyholder committee.** Inside, each seat runs DKG rounds and holds one share. Outside, the committee is one public key, `ElectionKey.JointPublicKey`, and it acts only when `k` shares are released. This is the threshold-signature facade the paper names, built from a DKG with no dealer.
- **The vote pool.** Inside, three to sixteen voters merge, inform and sign. Outside, the pool is one record: a `VoteBlock` with a voter row per member, each signed by that member's device key. The pool exists for about a minute and then dissolves.

In the paper's Theorem *Changing wiring as a map of polynomials*, a collaboration is itself a unit of a larger one. Each of these composites is that statement in use: the rest of the election reads the facade and never needs the inner wiring.

### Vote pools are a dynamic organization

The pool is where Org fits best. In Shapiro and Spivak's `Org`, the wiring can be a system of its own: a `[p, q]`-coalgebra that puts out a routing map at each state and updates on what flows through it. The paper's pairing registry is that coalgebra, with sets of pairings as states.

| Org, as the paper uses it | The pool agent |
| --- | --- |
| Registry state: the pairings between groups | The coordinator's member list and each member's `hold` |
| Routing map `ω^Q` put out at a state | Who receives the next `inform` and `form` |
| Update on a flow | `merge`, `merged`, `handover`: the member list after the round |
| Identitor: one group, empty registry | A lone coordinator with no members |
| Compositor: nested registries flatten to their union | Merging pools: the better pool absorbs the other's members (`better` by size, then peer id) |

The paper notes that the two presentations differ after a revocation: a registry routes along pairings shown a round earlier. The pool shows the same effect. A member that has left can still receive a `form`, which is why the agent checks that the block holds its own unaltered entry before it signs, and why a coordinator that goes silent is dropped after 60 s.

## A CALM voting architecture

An election is four phases that only add records, separated by four seals. Inside a phase every device may accept records in any order and reach the same state. Each seal declares a set complete for one question, and after it the question is monotone again: the seal is a record, and later records cannot remove it.

&#91;embedded content: CALM voting · 4 monotone phases, 4 seals\]

- **Seal 1, the roll.** "This registrant may vote" asks that no revocation exists, so it is not monotone. VoteTorrent reads `Registrant.Status = 'a'` when the voter row is written, so a revocation that arrives later on another replica splits the outcome. A sealed roll as of `registrationEnds`, signed by the `vrg` quorum and stamped by a named witness, makes eligibility a positive fact.
- **Seal 2, one vote per ballot.** "This is the registrant's only vote" asks for the absence of another. Either a named party set seals uniqueness per ballot, or the tally declares a rule for duplicates (exclude both, or keep the earlier stamp) and the step needs no coordination. The design's validation invariants already treat duplicates as disputed votes, which favours the rule.
- **Seal 3, polls closed.** This is the example Hellerstein gives of a non-monotone step: a registrar who closes the polls makes an irrevocable commitment. A witness timestamp at `accruingVotes` is that commitment. The threshold key adds a second guard: no one can read a vote until `k` keyholders release, and the release waits for the polls to close, so secrecy rests on the same seal.
- **Seal 4, the result.** "This is the result" asks that no other root counts. Counting is a monoid fold over the sealed block set, so every device reaches the same root; the seal only has to pick that root once. Certification already uses a `mel` quorum; the tally publish could use the same session.

**Settled in review, 10 December.** Three rules tighten this architecture.

- **Pen only.** No store in any schema overwrites or deletes: no pencils, no erasers. Every phase above is append-only by construction, and current state is always a view over the records.
- **Votes have an edit window.** Inside it a voter may strike out a vote and cast again, as often as they like. Each strike-out is a new record that names the version it strikes. The window is capped by time, not by count. Its close is a witness seal that fixes the latest unstruck version as the immutable vote, and Seal 2 counts only after it. This is time-based MACER: one data model across time and states. The vote is the last version the voter settles on. The version graph is private and append-only on the voter's own devices, and never reaches pool or block formation. Only the final vote is cast, by everyone in one common casting period, and everyone in the network takes part in the count. The sealed final set is immutable and can also be anchored in a blockchain or any durable immutable store. In CALM terms this moves Seal 2 into each voter's own box: one vote per ballot holds by construction, because each voter emits exactly one final record.
- **Witnesses are the declared TSAs.** Wherever the original spec asks for them, the election's timestamp authorities (at least NumberRequiredTSAs of them) are the only clock: revision cut-offs, the edit window and polls close, key share release, signed tree nodes and anomaly records. The writer's clock never closes anything.

**How the three rules read in MAVEN.** A strike-out is one more operation in the effect signature. Its equations: striking the same version twice is striking it once, and strike-outs of different versions commute. Inside the window those equations make the live-version view monotone in the log, so it needs no coordination. The window's close changes the handler: before it, the view is "latest unstruck version"; after it, the view is constant. The seal is the natural transformation between those two views, and it commutes with log growth, which is exactly the statement that a sealed vote never changes. Pen only is the fence that keeps every one of these views a fold over records, never a read of a mutable row.

**The same shape for other verbs.** Any verb that allows a correction for a while takes the same three rules:

- a consent withdrawn before a study starts;
- a prescription amended before it is dispensed;
- a booking moved before its slot;
- an expense or leave claim corrected before approval in DailySync;
- a Khoj finding revised before its review checkpoint, with answers given as of the sealed checkpoint.

In each case the correction is a strike-out, the window close is a witnessed seal, and the view after the seal is fixed. The booklet [VoteTorrent composed](https://claude.ai/artifact/RHQ6Pc3meh9DVtY4w64ojx) states these as laws T1 to T7.

Everything a voter does is monotone: casting adds an encrypted vote, consenting adds a signature, checking a receipt reads one. The voter never waits on a seal except to learn the result.

## CALM for other verbs

Voting generalises. Every verb splits into what it adds, which merges in any order, and the absences it asks for, each of which needs one seal. The concept's MACER archetype predicts the split before any code is written: ephemeral verbs ask "not yet lapsed or revoked", monoidal verbs with a bound ask "the bound still holds", and categorical verbs ask "no contrary arrow".

| Verb | Adds (monotone) | Absence it asks for | Seal | Archetype | Where it appears |
| --- | --- | --- | --- | --- | --- |
| Vote | Encrypted votes, consents, blocks | Not revoked, not a second vote, polls closed, one result | Sealed roll, uniqueness seal or rule, witness at close, quorum on the result | Monoidal with a bound | VoteTorrent, VoteTorrent's runoff |
| Approve or reject | The request, each co-signature | No contrary decision | Quorum `seal_rule` | Categorical, no equation between the arrows | VoteTorrent `vrg`/`mel`, DailySync leave and expense, Care referrals |
| Pay, request to pay | Request, the payee's co-signature, receipt | Not paid already; balance stays at or above zero | Co-signature from the account holder, or a lease; idempotency key of who, what, period | Monoidal with a bound | Care *PayRequest*, Xuno payment rails |
| Consent, grant access | The grant | Not revoked | Signed revocation list as of a checkpoint | Ephemeral, retained | Care lab results, Khoj access |
| Prescribe, revise a plan | Each version | This is the latest | Handover co-signed by both shifts | Categorical chain (`supersedes`) | Care, diabetes plans |
| Register, enrol, join | Request, pairing records | Not a duplicate, not revoked | Officer quorum; sealed roll | Categorical plus ephemeral | VoteTorrent, Care clinics |
| Book a slot | The request | Slot still free | Lease to the calendar's owner | Ephemeral plus algebraic interval | Care appointments, DailySync scheduling |
| Report, comment, stand-up | The entry | none | none | Any, merged freely | DailySync S11 |
| Let a deadline pass | Objections, if any | No objection by the deadline | Witness timestamp plus the chair's seal; never an automatic approval | Categorical | DailySync reviews, committees |
| Publish, certify, close an issue | Drafts and endorsements | No other version counts | Quorum or the editor's seal | Categorical | VoteTorrent certification, papers |
| Destroy data | A retention draft | No legal hold | Fresh checkpoint from whoever can place holds, and a second person's co-signature | Ephemeral | Khoj S14, tda holds |
| Suspend, revoke | The suspension | Takes effect per reader | A window paid for with fresh checkpoints | Ephemeral | Offices, devices, VoteTorrent associations |
| Infer (an AI step) | An inference record naming the model and the data used | none, until acted on | An action on it needs a person's signature | Any; agents draft, people sign | DailySync S12, Khoj |
| Answer a question | nothing; it reads | Only when the answer says "none" or "all" | Answer as of a sealed checkpoint, or report unknown | Read side | Khoj S13 |

Every verb in this table is an operation of the kernel's effect signature (see MACER with MAVEN), with the equations its archetype gives. Two rules come out of the table. A verb needs a seal for each absence it asks for and no more, so most of what people do in DailySync and Care needs no coordination at all. And the seal is always a record someone with standing signs, named ahead in a `seal_rule`, which keeps the authority with the parties the question concerns rather than with whoever runs the server.

## DailySync.AI and KhojAI on the same model

DailySync.AI and KhojAI are the same kind of collaboration with different verbs. DailySync is mostly monotone operational work with a few approvals; Khoj is a read side over signed records whose answers must say what they rest on. Both reuse the three composites VoteTorrent already built.

|  | DailySync.AI: operational knowledge base, unified AI | KhojAI: organisational knowledge, R&D tool |
| --- | --- | --- |
| Units | People in roles, teams, the organisation and its branches, each with keys | The same organisation, plus the reader (a person or an agent the person operates) |
| Composite with a facade | The organisation signing through a quorum of its officers, like VoteTorrent's authority | A review panel signing a retention or policy decision |
| Monotone verbs | Stand-ups, reports, comments, data points sent with their purpose, recorded inferences | Retrieval, citation, policy checks that pass |
| Seals | Leave and overtime balances (bounded monoid), approvals (categorical), review deadlines (witness, never auto-approve) | "No document contradicts this" or "all records are covered" (answer as of a checkpoint, else unknown), destruction under a possible hold |
| From VoteTorrent | The officer signing session as the approval seal; threshold policies per scope; the strand's live watches for dashboards | The public page pattern: a reader that recounts from records and compares with what was published |
| Agents | An agent drafts the stand-up summary and signs it with an agent key under `operated_by`; a person signs any approval | Every answer returns each record with its signer and the path that reached it; an inference that is acted on becomes a record |

One transfer is worth building first. VoteTorrent's pool, a short-lived composite that forms, co-signs one record and dissolves, is also how a DailySync meeting produces minutes: attendees merge into a group, the group signs one summary record, and the group ends. Org's registry describes both.

## MACER with MAVEN

MACER types what is written; MAVEN, read here as Models, Actions, Views, Effects and Natural transformations, types what runs. Effects are algebraic effects in full, and natural transformations act on both sides at every level, as one symmetry between the data side and the behaviour side (Risav, 10 December 2026). The rest of this section works that out.

### MAVEN, one line each

- **Model.** A box: `Mealy R (List R)` over a unit's log, or in Poly a map `S y^S → p` on the unit's interface. A composite with a facade is a model too.
- **Action.** An input the model accepts: a record that arrives, which is a direction of `p`. Each action is either an addition to a concept or an arrow of a categorical concept, which is how MACER tells whether it needs a seal.
- **View.** A function of the log, `Φ(L)`, folded by archetype: sum for a monoid, union for a set, path extension for a category. An observer's view is computed from its own fiber.
- **Effect.** `An algebraic effect: an operation from a signature with equations, such as emit a record, ask for a co-signature, take a lease, check freshness, seal, pay or notify. A model is a handler that gives those operations their meaning, and λ(s, r) is what one handler emits`.
- **Natural transformation.** A structure-preserving map at any level, on both sides: between instances (log growth, a lens from an old schema version, a translation between ologs) and between models (a bisimulation, a change of handler, a change of an agent's placement).

### How the two fit

In category terms, a MACER schema is a small category `C` whose objects are concepts and whose arrows are relations. A log is an instance, a functor `I: C → Set` sending each concept to its entities. A natural transformation `I ⇒ J` is a morphism of instances, and the growth of a log, `L ⊆ L'`, is one of them. A monotone view is then one that respects these inclusions, so CALM becomes a statement about which views are functorial along log growth.

| MACER (data) | MAVEN (behaviour) | In VoteTorrent |
| --- | --- | --- |
| Metatype: domain invariants | Constraints every Effect must keep | Electoral: one counted vote per registrant per ballot; temporal: deadlines against a witness |
| Archetype: merge rule | Which Views are monotone and which Actions wait for a seal | Tally sums freely; approve against reject waits for `vrg` |
| Concept: a record kind | The state type a Model folds, and the kinds it reads and emits | The authority model reads `RegistrationRequest`, emits `Registrant` |
| Entity: one record | One state, one Action, one Effect | One `VoteBlockVoter` row |
| Relation: typed link | Wiring: pairings, audiences, routing | `Association` pairs a voter with the authority; the pool registry wires voters |
| Translation between ologs | Natural transformation between models | App and `vt` CLI over the same workflows; old JSON rows read through a lens |

Read this way, a feature is specified in two lines: its concepts with their archetypes (MACER), and the models, actions and views that use them (MAVEN). The seals then follow from the archetypes and need no separate design.

### Effects are algebraic, and the archetype is their equational theory

An algebraic effect is a set of operations with equations, and a handler is a model of that theory. MACER's archetype supplies the equations, so each archetype names an effect theory:

| Archetype | Equations on its operations | What a handler may do |
| --- | --- | --- |
| Algebraic (set-like), numerical | Emitting is commutative and idempotent: a semilattice | Handle in any order, any number of times |
| Monoidal | Associative and commutative with a unit; a bound adds a guard | Handle in any order until the bound is at stake |
| Categorical | Composition, identities and the path equations the concept declares | Commute where an equation says two paths agree |
| Ephemeral | An expiry operation that needs no partner | Let it lapse; renewal is a new operation |
| Any step with no commuting equation | None between the competing operations (approve and reject) | Sequence them by a seal |

CALM then reads as a fact about effect theories: operations whose theory makes them commute and absorb repeats can be handled by any replica in any order, and the seal is the sequencing a handler must add exactly where the theory has no equation. Choosing where an effect is handled (a phone, the strand, a Durable Object, a licensed payment rail) is a change of handler, which is a natural transformation and leaves every view that respects the theory unchanged.

### Natural transformations as the symmetry between the two sides

Each MACER level has a MAVEN partner, and natural transformations move along both at once:

| Level pair | On the data side | On the behaviour side |
| --- | --- | --- |
| Metatype and the invariants of effects | Maps that keep the invariant (unit conversion by table, never a silent currency change) | Handlers that keep the same invariant |
| Archetype and the effect theory | Monoid homomorphisms, functors, lattice maps (ADR-37 §6's translation laws) | Morphisms of effect theories and of their handlers |
| Concept and model | Lenses between concept versions | Bisimulations between models |
| Entity and action | Supersession and log growth (inclusions of instances) | Reindexing an action along a translation |
| Relation and view | Rewiring: pairings added or revoked | View migrations that follow the rewiring |

The symmetry is the algebra and coalgebra pairing. Records and their equations are algebraic (MACER), machines over them are coalgebraic (MAVEN's models), and natural transformations are the arrows that keep the two in step at every level. A feature is correct when its data translations and its behaviour translations commute.

## Open questions

- **MAVEN's definition.** Settled: effects are algebraic effects, and natural transformations act on both sides at every level. The kernel's effect signature holds every supported verb: emit, co-sign, lease, check freshness and seal, and with them vote, approve, pay, consent, prescribe, register, book, report, let a deadline pass, publish, destroy, suspend, infer, answer and notify. Each verb's equations come from its concept's archetype.
- **Shared strand against own logs.** VoteTorrent's single replicated strand per network differs from the paper's per-unit logs. Is the strand one unit whose replicas are its members, or a broadcast pairing among all units? The answer decides whether audience restriction (private registrant tiers) is a view or a wire.

  **Answered from gotchoices/sereus** (240415e, 10 Dec 2026). These are Sereus terms, foreign to CoSys:
  - A **party** is a person or organisation. Its **cadre** is the set of nodes it runs (phone apps, browser tabs, home machines, servers). The cadre shares a private **control database**, signed by the party's owner keys.
  - A **strand** is an invitation-only SQL database shared among parties, on a network of its own. Each member party serves it from its own cadre. Its application is an **sApp**: an app schema signed by its author.
  - Optimystic stores each block of a strand on a **cluster** of nodes (four by default), which approves commits to that block. In offline mode a commit resolves on the writing machine and reaches the others later.
  - **Sereus Fabric** is the whole stack: strands, cadres and peer-to-peer transport.

  Read through the paper:
  - A cadre with its control database is a unit with its device chain.
  - A formation invitation is a pairing ceremony.
  - A closed strand's membership tables are an Org pairing registry.
  - The sApp is the collaboration's signed schema.
  - The strand is one composite unit whose replicas are its members' nodes. Its commits are settled per block by a cluster majority, which is Optimystic's serializable lane; offline mode is the convergent lane.

  Audience restriction is therefore a wire. A closed strand refuses removed members' machines, and its read secret restricts nothing. Where the earlier text says "strand commit" or "cohort majority", read "cluster majority on the blocks written". CoSys uses none of this stack; the mapping only locates VoteTorrent's guarantees.
- **Uniqueness by seal or by rule.** Seal 2 can be a named quorum or a declared rule for duplicates. The rule needs no coordination but widens the disputed count; the seal needs authority peers online during voting.
- **The tally is a count.** The paper keeps counts out of grades and trust on purpose. Voting needs counts, so the boundary needs stating: counts live in a monoidal concept's view, never in an observer's acceptance.
- **Pools in Lean.** The pool agent is a small, finite dynamic organization. It may be the easiest place to assemble the paper's draft note on the registry and the dynamic multicategory as a structure in Lean.

## Sources

- *Collaboration Is Composition* (November 2026), sections on the model, the changing wiring in Poly, the registry in Org, claims as types, composition and order, trust and gluing; source in `cosys-work/tda` at `docs/papers/collaboration-is-composition/`.
- *What Absence Costs* ([v2, doi:10.5281/zenodo.24978085](https://doi.org/10.5281/zenodo.24978085)): seals, sealing together, tiers, governing bodies with a facade, what a suspension costs, and Hellerstein's registrar who closes the polls.
- VoteTorrent at `feat/VoterConnectNetwork`, commit `a8b3835`: [pool-agent.ts](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-engine/src/pool/pool-agent.ts), [votetorrent.qsql](https://github.com/gotchoices/votetorrent/blob/a8b3835/packages/vote-core/schema/votetorrent.qsql), [workflows](https://github.com/gotchoices/votetorrent/tree/a8b3835/packages/workflows/src), [doc/election.md](https://github.com/gotchoices/votetorrent/blob/a8b3835/doc/election.md).
- [VoteTorrent through MACER](https://claude.ai/artifact/MMdfShQVZUAi2ZqiU9me6b), the companion doc; ADR-37 in `cosys-work/tda`; the project's MACER handoff (One Stack S11 to S14 for DailySync and Khoj).
