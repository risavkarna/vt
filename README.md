# vt

CoSys's implementation of VoteTorrent's workflows as a headless command line, bisimilar to upstream
VoteTorrent's `vt` and following its core specs, except where it fixes or improves them. Its records
are MACER records and its behaviour is MAVEN. Storage and transport are boxes: CoSys's stack by
default (SQLite, DataFusion, CouchDB on k3s for mailboxes, iroh), with a bridge to Sereus,
Optimystic, Quereus and FRET, the two bisimilar; every step that depends on an absence waits for a named
seal, and nothing stored is ever overwritten or deleted.

For now vt lives in `cosys-work/tda` at `apps/vt/` (Risav, 2026-12-10), until it has a repository of its
own; `git subtree split --prefix apps/vt` then gives that repository its history. It is not a tda
workspace yet: it gets a `package.json` with its first code.

Start with `docs/adr/0000-what-vt-is.md`, then `docs/adr/0009-bisimulation.md` and `docs/plan.md`.

| Path | What it is |
| --- | --- |
| `docs/adr/` | Decisions, one per topic, Proposed until accepted |
| `docs/plan.md` | The work, in order, each task closed by its laws |
| `docs/spec/verbs.md` | Every upstream `vt` verb, with its track and bisimulation status |
| `docs/spec/deviations.md` | Where vt deliberately differs from upstream, and what is compared instead |
| `docs/spec/laws.md` | The law catalogue A to H and T1 to T9 |
| `docs/spec/time-based-vote.md` | The vote: private drafts, a witnessed close, cast together |
| `docs/spec/lean/VoteTime.lean` | Lean statements of the time laws, to prove |
| `docs/handoff.md` | The brief for the session that starts the build |
