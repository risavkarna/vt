# ADR-0000: What CoSys vt is

**Status:** Proposed, 2026-12-10. From Risav, that day: "Do the rest on cosys-work/vt repo instead. It
should have bisimulation with votetorrent vt cli and follow the core specs, except where it is fixing
or improving them."

## Decision

1. **vt is CoSys's own implementation of VoteTorrent's workflows**, as a headless command line with
   officer, keyholder and voter roles. It is a new codebase, not a fork. It uses no GotChoices code,
   except in its bridge boxes (ADR-0010, amended 2026-12-10).
   *(2026-12-10, Risav: storage and transport are boxes. CoSys's stack is the default (SQLite,
   DataFusion, CouchDB on k3s for mailboxes, iroh), with a bridge to Sereus, Optimystic, Quereus and
   FRET, and the two stacks bisimilar. ADR-0010.)*
2. **It is bisimilar to upstream `vt`** (`gotchoices/votetorrent`, `packages/vote-cli`, at
   `feat/VoterConnectNetwork` `a8b3835`): for every verb in `docs/spec/verbs.md`, the same seeded
   script through both gives related answers, and their views agree through a translation of records.
   ADR-0009 defines the relation and how it is checked.
3. **It follows VoteTorrent's core specs** (`doc/election.md`, `doc/registration.md`,
   `doc/administration.md`, `doc/invitations.md`, `doc/encryption-formats.md`, `doc/architecture.md`)
   except where a deviation fixes or improves them. Each deviation is an ADR here and a row in
   `docs/spec/deviations.md`, and the bisimulation is stated modulo exactly those rows.
4. **Its records are MACER records and its behaviour is MAVEN** (cosys-work/tda ADR-37, ADR-41):
   pen only, time-based, with seals named for every step that depends on an absence. `@cosys/meta`
   (tda ADR-42) is its law kit and the home of `PenLog`, the seals and `time`.
5. **Language and runtime:** TypeScript on Node 22, like upstream `vt`, so one script runner drives
   both.

## Founder calls left open

- **V1. Transport.** Settled 2026-12-10 by Risav: iroh with CouchDB mailboxes by default, the
  GotChoices courier through the bridge (ADR-0010). An in-process courier stays as the test double
  every courier box is checked against. *(2026-12-11, the build session: track 0 was built before
  this was settled. Its daemons link to a relay on 127.0.0.1, because `vt <role> start` takes
  `--relay` as upstream's does and `readback` reports the link. The link carries no records. Plan 0.6
  moves it behind the courier box, so that nothing else in vt reaches the network (AGENTS.md rule 4
  as amended).)*
- **V2. How vt takes `@cosys/meta`.** Settled while vt lives in tda (`apps/vt/`, Risav, 2026-12-10):
  a workspace dependency by name. If vt moves to its own repository, a vendored copy under
  `vendor/meta` with its commit noted, until the package is published.
- **V3. Registration schema.** Upstream is splitting registration into its own schema. vt follows that
  split when it lands upstream (plan task 3.6), not before.

## Amendment, 2026-12-10: the voting intent is fixed, the layers under it are not

From Risav, that day: "If during formalization of the workflows and the architecture, any flaws show
up, we will fix and improve on the existing solutions. The intent of how the voting should work is
still sacred and same. Schema and validation layers may differ. And so can everything upstream from
there."

1. **The intent is fixed.** It is upstream's "Overall Requirements" (`doc/architecture.md`), I1 to I15
   below, and what each process in `doc/election.md` is for. No deviation may weaken an intent row.
   A deviation's ADR names the intent rows it touches and the laws that show each still holds.
   ADR-0005 is the pattern: it changes how a vote is cast and keeps I8, I10 and I14.
2. **A flaw is fixed, not copied.** When stating a workflow as laws or as a Lean model shows upstream
   short of the intent or of its own spec, vt fixes it: a deviation of kind fix or improvement, its
   ADR first, then its row, then the law that shows the fix. The bisimulation never asks vt to keep
   a flaw. A new law enters the catalogue and the ratchet's not-yet list together; the ratchet
   allows that, and still refuses a kept law going back on the list.
3. **Schema and validation are vt's own, and so is what is built on them**: record shapes, ids,
   encodings, signatures, and where and how a record is checked. Decision 2 already compares states
   through the translation T, not row by row (X1, X2, X6); this makes that the rule rather than a
   list of exceptions. Where such a difference shows in a verb's answer it still gets a row in
   `docs/spec/deviations.md`, because the row tells the checker what to compare instead, and the row
   needs no case beyond keeping the intent.
4. **What stays:** the bisimulation of decision 2 over the verbs, modulo registered rows, and every
   capability upstream's verbs offer. A missing capability is still a bug (ADR-0009).

| # | Intent (`doc/architecture.md`) | Laws that keep it |
| --- | --- | --- |
| I1 | The election authority advertises and revises an election, with its timeframes and keyholders | E4, T3, T5 |
| I2 | The roll is fixed at the start of the election, or grows until it closes | E2 |
| I3 | District authorities publish and revise ballot templates | T2, T4 |
| I4 | A registrant holds a key pair whose private half stays with them, best in a hardware vault | H7 |
| I5 | Public and private registrant details cannot be changed without detection | A3, A5 |
| I6 | The authority may keep private details; tampering with them changes the hash | A5 |
| I7 | Stakeholders can see the public part of a registration | C1, with the registration read verbs (track 3) |
| I8 | A voter votes without the authority, peers or anyone else learning the choice | F2, T9, B5, H2 |
| I9 | Results need k of the n keyholders' shares, released in the appointed time; fewer reveal nothing | F6, F7, F8 |
| I10 | A voter can verify that their vote is present and correct | F4, F9 |
| I11 | Stakeholders can verify that only eligible voters voted | F1, E2 |
| I12 | Stakeholders can verify the final tally | F5, E5, B3 |
| I13 | Stakeholders can tell which voters voted, but not what for | F1, F2 |
| I14 | No party can vote on behalf of a voter | H6, E3, H1 |
| I15 | Voters may take part in validating the results, and the validation is available to stakeholders | E8 |

A5, E8, F8, F9 and H6 were added to `docs/spec/laws.md` with this amendment, so that every intent row
but I4 has a law; I4 waits for plan 1.5, where vt's keys are built.

*Added 2026-12-11 (plan 1.5):* I4's law is **H7**: no verb answer, script line or record carries a
secret key. vt's `Signer` holds the secret in a private field and offers only `sign`; a test runs the
whole election and finds no party's secret in any answer or stored record. Where a person's key is
kept on a device (a hardware vault where there is one) is the daemon's, and stays open.
