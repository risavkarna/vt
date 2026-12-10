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
