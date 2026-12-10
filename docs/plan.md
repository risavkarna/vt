# Plan

Build CoSys `vt` (ADR-0000), bisimilar to upstream `vt` (ADR-0009), keeping the laws in
`docs/spec/laws.md`. Each task names the laws it closes, and is done when those laws pass, the verbs
it builds are `bisimilar` in `docs/spec/verbs.md` (or covered by a deviation row), and the ratchet
test shows the laws off the "not yet" list.

The team plans one sprint together at the all-hands meeting. Before it, work starts on tracks 0 and 1
so the meeting plans from results. The order after that follows the election's own timeline.

## Track 0: the harness

- [x] **0.1 Upstream baseline.** Clone `gotchoices/votetorrent` at `a8b3835` outside this repo, build
      `vote-core`, `vote-engine`, `workflows` and `vote-cli` in that order, and run one loopback
      rehearsal (`vt run election`). Record what passes. Never commit upstream code here.
      *(2026-12-10: built in a cloud session. Yarn 4.7.0 from `@yarnpkg/cli-dist` on npm (corepack's
      own download fails through the proxy), with `YARN_HTTPS_PROXY`, `YARN_HTTPS_CA_FILE_PATH` and
      `YARN_ENABLE_SCRIPTS=false`, then `yarn workspaces focus @votetorrent/vote-cli p2p-probe-host`
      and the four builds in order. The loopback relay is `p2p-probe-host/relay-only.mjs`. With the
      defaults (`--lead-ms` 600000) one run passed registration and was cut off by the session's
      10-minute command limit; with `--lead-ms 240000 --window-ms 180000` all six legs passed
      (network, h6-election, h7-accept, h8-dkg, h9-voters, h10-release-decrypt; 154 checks), in about
      13 minutes. Party ids match `^[a-z0-9][a-z0-9-]{2,62}$`.)*
- [x] **0.2 The law kit.** Depend on the workspace package `@cosys/meta` and add `forAll` laws to the test run.
      *(2026-12-10: `apps/vt` is a workspace on `@cosys/meta`; `npm run vt:test` runs in tda's `verify`.)*
- [ ] **0.3 The differential runner.** Drive a seeded script of verb calls through upstream `vt` and
      CoSys `vt`, normalise answers (ADR-0009) and compare after every call. Starts with the read verbs
      `verbs`, `readback`, `stop`. *C3.*
      *(2026-12-10, vt's side: `src/cli/script.ts` runs a script of verb calls by named parties at
      given times over an in-process world, with settling and pool forming as silent internal steps;
      `vt run <script.json>` prints one JSON answer per step; `scenarios/full-election.json` runs a
      whole election and is a test.)*
      *(2026-12-10, first pass against upstream: `vt diff read-verbs --upstream <clone>/packages/vote-cli/dist/bin/vt.js --relay <relay.env> --state <dir>`
      starts upstream's officer, keyholder and voter daemons, reads `verbs` and `readback`, checks an
      unknown verb's exit code, and stops them (`src/diff/`). Run against `a8b3835` the same day:
      exit codes match upstream's table (0, 0, 2, 0 per role); upstream serves 132 verbs (officer
      100, keyholder 10, voter 22), pinned in `docs/spec/upstream-verbs.json`; vt serves 15 of them
      and adds 4 under rows X3 to X5. The 117 missing are the build backlog (ADR-0009: a gap is a
      bug). Normalisation is `src/diff/normalise.ts`. Comparing write verbs needs vt daemons, open.)*
- [ ] **0.4 The ratchet test.** Fails if a law marked kept has no passing test, if the "not yet" list
      grows, or if a verb marked `bisimilar` stops passing.
- [ ] **0.5 Personas and TSAs.** Voters A to C, officers 1 to 3 at 2 of 3, keyholders 1 to 3, one
      agent, two TSA doubles (one late, one silent).
- [x] **0.6 The two box interfaces** (ADR-0010 §1), with an in-process storage box and courier box and
      their conformance suites. Every workflow is written against these from the start. *K3.*
      *(2026-12-10: `src/boxes/`: `StorageBox`, `CourierBox`, the in-process boxes, and `storageConformance` and `courierConformance`, whose laws also fail an overwriting store and a courier that drops mailbox deposits.)*

## Track 1: records and the store

- [ ] **1.1 Concepts.** Read upstream's schema (tda `upstream/gotchoices/votetorrent/`) and declare vt's concepts with metatype and archetype in a `Registry`; closed
      admits at every door. *H3.*
      *(2026-12-10, first slice: `src/schema/upstream-tables.ts` names all 80 upstream tables with what
      each declares about updates and deletes, and a test fails if upstream's schema gains one;
      `src/concepts.ts` declares the election, registration, seal, vote and anchor concepts, and the
      shared registry refuses drafts and final votes. Mapping the other upstream tables is open.)*
- [ ] **1.2 Pen-only store.** `PenLog` over a store that offers no overwrite or delete; `penGuard` on
      any SQL. *A4, T1.*
- [ ] **1.3 Validate on arrival.** Signature, device chain and validator on every record from any
      source; quarantine. *C5, H4.*
- [ ] **1.4 Translation.** T from upstream rows to vt records for every concept the read verbs show,
      with naturality laws. *A2, G1, G3.*
- [ ] **1.5 Signing.** Domain-separated signatures over deterministic CBOR; reserved operations refused
      for agent keys. *A1, A3, H1.*

## Track 2: network, officers and elections (verbs in `verbs.md` tracks 1 and 2)

- [ ] **2.1 Found, join, invitations, administration.** Quorum seals under threshold policies; the 300 s
      admin change delay as a lease. *D1, D2, D4, E6.*
- [ ] **2.2 Elections.** Create, revise and confirm, with the revision cut-off as a witness seal. *E4.*

## Track 3: registration (verbs track 3)

- [ ] **3.1 to 3.5** Registration requests, decisions as records (`p→a`, `p→r`), associations
      (`p→c→a`, `p→c→r`), registrant lifecycle, disclosure and attestation policies. *B4, C1.*
- [ ] **3.6 Registration schema split.** When upstream lands its separate registration schema, follow
      it (decision V3).
- [x] **3.7 Roll final.** Quorum seal closes registration. *E2.*
      *(2026-12-10: `finalRoll` in `src/election/registration.ts`: the first roll a quorum signs identically; law E2 tested.)*

## Track 4: keys (verbs track 4)

- [ ] **4.1 DKG.** Rounds 0 to 4, the evaluator as a fold that gives the same phase for the same rows.
      *F7.*

## Track 5: the vote (verbs track 5; ADR-0005)

- [x] **5.1 Private drafts with strike-outs.** *T2, T9.*
      *(2026-12-10: `VoterDevice` in `src/election/vote.ts`; T2 and T4 tested, drafts sync only between one voter's devices.)*
- [x] **5.2 The witnessed close.** *T3, T5, T6.*
      *(2026-12-10: the device fixes its cut on seeing enough TSA stamps; T3, T5 and T6 tested.)*
- [x] **5.3 The final vote and the common casting period; pools form only then.** *T8, E3, B5.*
      *(2026-12-10: `formBlocks` in `src/election/count.ts`: pools of 3 to 16 from all final votes at once, inside the casting period only; T8, T9, F3 tested.)*
- [ ] **5.4 The anchor.** *T8.*
      *(2026-12-10: `anchor` and `anchorsMatch` record and check the hash; publishing it to a store behind an interface is open.)*

## Track 6: results (verbs track 6)

- [ ] **6.1 Polls closed seal; key release waits for it.** *E4, F6.*
      *(2026-12-10: the polls-closed witness seal is done and the tally waits for it. Key release
      waits for track 4.)*
- [ ] **6.2 Tally, result seal, certification.** *E5, F5.*
      *(2026-12-10: `tally` (a fold in canonical order, null until polls closed are witnessed) and
      `result` (sealed at an officer quorum on one tally root) are done, with B3, E4, E5 and F5 tested.
      Certification is open.)*

## Track 7: the stacks (ADR-0010)

- [ ] **7.1 CoSys storage box.** SQLite append-only tables behind `penGuard`; DataFusion for views.
      Passes the storage conformance suite. *A4, K3.*
      *(2026-12-10, SQLite half: `src/boxes/sqlite.ts` passes the storage conformance laws; triggers
      refuse UPDATE, DELETE, INSERT OR REPLACE and upserts in the database itself; a store reopened
      from its file keeps what it held; the full election scenario answers the same over SQLite boxes
      as over in-process ones; `vt run <script> --store <dir>` keeps one file per party. DataFusion
      views are open.)*
- [ ] **7.2 CoSys courier box.** iroh direct; CouchDB on k3s for mailboxes (deposit, collect, deleted
      on collection). Passes the courier conformance suite. *K2.*
- [ ] **7.3 Bridge storage box.** Quereus and Optimystic in a Sereus strand, behind vt's write fence.
      *K1, K3.*
- [ ] **7.4 Bridge courier box.** Sereus networking with FRET over libp2p. *K2.*
- [ ] **7.5 The stacks bisimilar.** The differential runner over vt-on-CoSys, vt-on-bridge and upstream
      `vt`, the same seeded scripts. *K1, K2, G2, G4.*

7.1 and 7.2 can start as soon as track 0 is done; the in-process boxes carry tracks 1 to 6 until then.

## Proofs, alongside every track

- [ ] **P.1** `live_perm` and `live_stable_after_seal` in `docs/spec/lean/VoteTime.lean` (needs a
      session that can reach `release.lean-lang.org`).
- [ ] **P.2** One Lean model per state machine, as each track builds it.
- [ ] **P.3** Once-per-ballot as a linear resource; handler independence; translation functoriality.
