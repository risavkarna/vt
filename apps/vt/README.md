# vt

CoSys's implementation of VoteTorrent's workflows as a headless command line, bisimilar to upstream
VoteTorrent's `vt` and following its core specs, except where it fixes or improves them. Its records
are MACER records and its behaviour is MAVEN. Storage and transport are boxes: CoSys's stack by
default (SQLite, DataFusion, CouchDB on k3s for mailboxes, iroh), with a bridge to Sereus,
Optimystic, Quereus and FRET, the two bisimilar; every step that depends on an absence waits for a named
seal, and nothing stored is ever overwritten or deleted.

vt lives in its own repository, `risavkarna/vt` (Risav, 2026-12-17). Until that day it was the
workspace `apps/vt/` in `cosys-work/tda`; its 290 commits there are the branch `tda-history`, made with
`git subtree split --prefix apps/vt`, and `main` starts from their import on 2026-12-15. The CoSys
packages it runs on (`@cosys/meta`, `@cosys/crypto`, `@cosys/cbor`, and `@cosys/record` and
`@cosys/macer` as meta's development chain) are copies in `packages/`, depended on by name.

## Running it

- `npm run typecheck && npm test` from the repository root: typecheck and every test, including the
  laws, the ratchet and the differential runner against upstream's recorded answers, and
  `npm run vt:lean` for the Lean proofs, `npm run vt:spock` for the behaviour models. Run all four
  before every push.
- `npm run relay -w vt -- --key-file <path>` starts vt's loopback relay; put the
  `RELAY_MULTIADDR=` line it prints in a 0600 `relay.env`.
- `npm run vt -w vt -- <role> start --state <run>/<party>/<label> --relay <relay.env> --party <party>`
  starts a daemon, with its state outside this repository; `npm run vt -w vt -- <role> <verb> --peer <dir>`
  calls it.
- `npm run diff:live -w vt` runs upstream live beside vt, with `VT_UPSTREAM` naming a built clone
  (`docs/baseline.md` says how to build one); `npm run diff:record -w vt` records its answers again.

Start with `docs/adr/0000-what-vt-is.md`, then `docs/adr/0009-bisimulation.md` and `docs/plan.md`.

| Path | What it is |
| --- | --- |
| `docs/adr/` | Decisions, one per topic, Proposed until accepted |
| `docs/plan.md` | The work, in order, each task closed by its laws |
| `spec/verbs.md` | Every upstream `vt` verb, with its track and bisimulation status |
| `spec/deviations.md` | Where vt deliberately differs from upstream, and what is compared instead |
| `spec/laws.md` | The law catalogue A to H and T1 to T9 |
| `spec/time-based-vote.md` | The vote: private drafts, a witnessed close, cast together |
| `spec/verification.md` | What is proved, model checked and tested, what each assumes, and what none of them covers |
| `spec/lean/` | Lean models of the vote's time laws, the quorum, the seals, the count, the tally and private drafts, proved; `npm run vt:lean` checks them |
| `spec/spock/` | Models of how records travel, what counts and how a result is sealed; `npm run vt:spock` checks them and replays the code against them |
| `docs/handoff.md` | The brief for the session that starts the build |
| `docs/baseline.md` | Upstream's baseline and what vt carries so far (plan 0.1) |
| `src/concepts.ts`, `src/schema/upstream-tables.ts` | vt's concepts in three registries, and each of upstream's 80 tables mapped to them or explained (plan 1.1, ADR-0001) |
| `src/verbs/officer.ts`, `src/governance/`, `src/vault.ts` | The officer verbs `found`, `authority-id`, `network` and `admin`: the founding records, the recent order, and the officer's key under the approval token (plan 2.1, ADR-0007) |
| `src/validation.ts`, `src/door.ts` | A validator for each concept vt writes, and the door every record from another party enters a store by (plan 1.3, ADR-0002) |
| `src/conversion/`, `src/views/governance.ts` | The conversion from upstream's rows to vt's records and back, and the `network` and `admin` reads it is checked against (plan 1.4, ADR-0007) |
| `src/election/`, `src/script/` | The election core and a script runner over in-process parties (`npm run script -w vt -- <script.json>`); not yet served by the daemons |
| `scenarios/` | Scripts the runner plays, each also a test |
