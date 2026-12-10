# ADR-0000: What CoSys vt is

**Status:** Proposed, 2026-12-10. From Risav, that day: "Do the rest on cosys-work/vt repo instead. It
should have bisimulation with votetorrent vt cli and follow the core specs, except where it is fixing
or improving them."

## Decision

1. **vt is CoSys's own implementation of VoteTorrent's workflows**, as a headless command line with
   officer, keyholder and voter roles. It is a new codebase, not a fork. It uses no GotChoices code
   (Sereus, Quereus, Optimystic, Fret).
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

- **V1. Transport.** CoSys's peer stack (iroh, as in tda ADR-15 and ADR-37), or an in-process
  transport only until the laws hold. Recommended: in-process first; the bisimulation and the laws do
  not need a network, and the transport is a handler swap later (a natural transformation that keeps
  every view, tda ADR-41 §5). *(2026-12-10, the build session: no answer yet, so the build takes the
  recommended option. Upstream's daemons are separate processes that meet through a loopback relay,
  so vt's do too, through its own relay on 127.0.0.1. That relay is the in-process transport with a
  socket in front of it, and nothing leaves the host. Today it only links each daemon; forwarding
  comes with the first verb that sends a record between peers.)*
- **V2. How vt takes `@cosys/meta`.** Settled while vt lives in tda (`apps/vt/`, Risav, 2026-12-10):
  a workspace dependency by name. If vt moves to its own repository, a vendored copy under
  `vendor/meta` with its commit noted, until the package is published.
- **V3. Registration schema.** Upstream is splitting registration into its own schema. vt follows that
  split when it lands upstream (plan task 3.6), not before.
