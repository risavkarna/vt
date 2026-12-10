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
      *(2026-12-10: all four build, `vt selfcheck` passes 8 of 8, and the rehearsal ends
      `SUMMARY PASS`, 157 checks in 24 minutes; recorded in `docs/baseline.md`.)*
- [x] **0.2 The law kit.** Depend on the workspace package `@cosys/meta` and add `forAll` laws to the test run.
      *(2026-12-10: `vt` is a workspace on `@cosys/meta` and `@cosys/crypto`; `keeps(id, ...)` in
      `test/support/law.ts` names a law's test, and `npm run vt:test` runs in `verify`.)*
- [x] **0.3 The differential runner.** Drive a seeded script of verb calls through upstream `vt` and
      CoSys `vt`, normalise answers (ADR-0009) and compare after every call. Starts with the read verbs
      `verbs`, `readback`, `stop`. *C3.*
      *(2026-12-10: four seeded scripts pass live against upstream and replay from
      `test/upstream/read-verbs.json` in every test run; the doors law passes 300 runs on seed 1.
      `readback` and `stop` are `bisimilar` for all three roles; C3 is off the not-yet list.)*
- [x] **0.4 The ratchet test.** Fails if a law marked kept has no passing test, if the "not yet" list
      grows, or if a verb marked `bisimilar` stops passing. *(2026-12-10: `test/ratchet.test.ts`,
      against the list in `docs/spec/laws.md` and the statuses in `docs/spec/verbs.md`.)*
- [x] **0.5 Personas and TSAs.** Voters A to C, officers 1 to 3 at 2 of 3, keyholders 1 to 3, one
      agent, two TSA doubles (one late, one silent). *(2026-12-10: `test/support/personas.ts`. The
      doubles sit behind the one `Tsa` interface in `src/time/tsa.ts`, since ADR-0003 is still open.)*

## Track 1: records and the store

- [ ] **1.1 Concepts.** Declare vt's concepts with metatype and archetype in a `Registry`; closed
      admits at every door. *H3.*
- [ ] **1.2 Pen-only store.** `PenLog` over a store that offers no overwrite or delete; `penGuard` on
      any SQL. *A4, T1.*
- [ ] **1.3 Validate on arrival.** Signature, device chain and validator on every record from any
      source; quarantine. *C5, H4.*
- [ ] **1.4 Translation.** T from upstream rows to vt records for every concept the read verbs show,
      with naturality laws. *A2, G1, G3.*
- [ ] **1.5 Signing.** Domain-separated signatures over deterministic CBOR; reserved operations refused
      for agent keys. *A1, A3, H1.* Propose the law for intent I4 here: no verb, line or record
      carries a private key (ADR-0000, amendment of 2026-12-10).

## Track 2: network, officers and elections (verbs in `verbs.md` tracks 1 and 2)

- [ ] **2.1 Found, join, invitations, administration.** Quorum seals under threshold policies; the 300 s
      admin change delay as a lease. *D1, D2, D4, E6.*
- [ ] **2.2 Elections.** Create, revise and confirm, with the revision cut-off as a witness seal. *E4.*

## Track 3: registration (verbs track 3)

- [ ] **3.1 to 3.5** Registration requests, decisions as records (`p→a`, `p→r`), associations
      (`p→c→a`, `p→c→r`), registrant lifecycle, disclosure and attestation policies. *B4, C1, A5.*
- [ ] **3.6 Registration schema split.** When upstream lands its separate registration schema, follow
      it (decision V3).
- [ ] **3.7 Roll final.** Quorum seal closes registration. *E2.*

## Track 4: keys (verbs track 4)

- [ ] **4.1 DKG.** Rounds 0 to 4, the evaluator as a fold that gives the same phase for the same rows.
      *F7.*

## Track 5: the vote (verbs track 5; ADR-0005)

- [ ] **5.1 Private drafts with strike-outs.** *T2, T9.*
- [ ] **5.2 The witnessed close.** *T3, T5, T6.*
- [ ] **5.3 The final vote and the common casting period; pools form only then.** *T8, E3, B5, H6.*
- [ ] **5.4 The anchor.** *T8.*

## Track 6: results (verbs track 6)

- [ ] **6.1 Polls closed seal; key release waits for it.** *E4, F6, F8.*
- [ ] **6.2 Tally, result seal, certification, validation records.** *E5, F5, F9, E8.*

## Proofs, alongside every track

- [ ] **P.1** `live_perm` and `live_stable_after_seal` in `docs/spec/lean/VoteTime.lean` (needs a
      session that can reach `release.lean-lang.org`).
- [ ] **P.2** One Lean model per state machine, as each track builds it.
- [ ] **P.3** Once-per-ballot as a linear resource; handler independence; translation functoriality.
