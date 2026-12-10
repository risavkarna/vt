# Handoff: start building CoSys vt

Paste the brief below into a new cloud session that has `cosys-work/tda` attached with push access.
vt lives at `apps/vt/` in tda until it has its own repository.

---

You are building `vt`, CoSys's implementation of VoteTorrent's workflows as a headless command line.
It must be bisimilar to upstream VoteTorrent's `vt` CLI (`gotchoices/votetorrent`,
`packages/vote-cli`, branch `feat/VoterConnectNetwork`, commit `a8b3835`) and follow upstream's core
specs (`doc/election.md`, `doc/registration.md`, `doc/administration.md`, `doc/invitations.md`,
`doc/encryption-formats.md`, `doc/architecture.md`), except where a registered deviation fixes or
improves them.

Read, in order: `AGENTS.md`, `docs/adr/0000-what-vt-is.md`, `docs/adr/0009-bisimulation.md`, `docs/adr/0010-storage-and-courier-boxes.md`, the other
ADRs, `docs/spec/deviations.md`, `docs/spec/verbs.md` (132 upstream verbs), `docs/spec/laws.md`, then
`docs/plan.md`. Work down the plan from track 0. Open a PR per task or small group of tasks into tda's
`main`; keep each under about 1,500 changed lines and 40 files, as tda's `AGENTS.md` asks. tda's
pre-push checks apply.

**Before writing code**, check the founder calls in ADR-0000 (V1 and V2 are settled; V3, the
registration schema split, waits for upstream). If Risav has not decided them, take the
recommended option and say so in the PR.

**Upstream's schema** is in tda at `upstream/gotchoices/votetorrent/`: the `.qsql` files only, at
`a8b3835`, never edited. Read it there; clone upstream only for the differential runner.

**Upstream is read only.** Clone it outside this repository at the pinned commit for the
differential runner. Never copy its source here and never open PRs or issues on gotchoices.
GotChoices packages (Sereus, Quereus, Optimystic, FRET) are imported only by the bridge boxes'
package (ADR-0010).

**Stacks.** Storage and transport are reached only through the storage and courier boxes (ADR-0010).
The default is CoSys's stack: SQLite with DataFusion for views, iroh, CouchDB on k3s for mailboxes.
The bridge boxes run over Sereus, Optimystic, Quereus and FRET. The two must be bisimilar, checked by
conformance suites and by the differential runner over both (plan track 7). Write every workflow
against the in-process boxes first.

**`@cosys/meta`** is the tda workspace package `packages/meta` (from PR #716), so vt depends on it by
name, `"@cosys/meta": "0.0.0"`, which settles call V2 while vt lives in tda. It has no dependencies. It holds `PenLog`, `penGuard`, the archetype
merges, `Model` and `View`, the kernel signature, `sealCounts`, the `time` module (strike-outs,
witnessed close, `publishFinal`, `draftLeak`), translations, and the `forAll` law kit.

**Upstream setup** (for the runner): Node 22 and Yarn 4.7 (`corepack enable`), `yarn install`, then build
`vote-core`, `vote-engine`, `workflows` and `vote-cli` in that order (`packages/vote-cli/README.md`).
`vt` refuses a stale build and needs a loopback relay from `packages/p2p-probe-host`; its README
gives the steps and the rules for relay keys and peer ids, which the runner keeps.

**Known blockers.** The Lean toolchain host `release.lean-lang.org` was blocked from CoSys cloud
sessions on 10 December 2026; if it still is, write statements and leave proofs as tasks, and never
mark a proved law as holding. Upstream's separate registration schema had not landed on
10 December 2026.

**Report** after each task: what passed, what failed with its seed, which verbs became `bisimilar`,
and which laws moved on the ratchet.
