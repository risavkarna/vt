# Plan

Build CoSys `vt` (ADR-0000), bisimilar to upstream `vt` (ADR-0009), keeping the laws in
`spec/laws.md`. Each task names the laws it closes, and is done when those laws pass, the verbs
it builds are `bisimilar` in `spec/verbs.md` (or covered by a deviation row), and the ratchet
test shows the laws off the "not yet" list.

Verbs call engines and engines call the storage and courier boxes, as upstream's verbs call its
engine (ADR-0010, amendment of 2026-12-11). Each track builds the engines its verbs call, named after
upstream's, in vt's own code.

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
      *(2026-12-11, from PR #718: a script runner, `src/script/`, runs a script of verb calls by
      named parties at given times over an in-process world (`src/world.ts`), with settling and pool
      forming as silent internal steps; `npm run script -w vt -- <script.json>` prints one JSON answer
      per step, and `scenarios/full-election.json` runs a whole election as a test. It is not the
      differential runner: its verbs run on the election core, which vt's daemons do not serve yet.
      #718's first pass against upstream (`src/diff/`) gave way to this task's runner.)*
      *(2026-12-15: the recording proves what it is. `test/upstream/read-verbs.json` names the full
      upstream commit, the normaliser version, and a hash of each script; replay refuses mismatches,
      a live run refuses a dirty or moved clone, and `test/diff/integrity.test.ts` checks all of it
      on every run. The transcript was re-recorded live at the pin, `pooled` included, and replays
      green. Deviation verbs (X8 at the pin, X11) are not drawn by the generator; they are served
      and covered by their own verb tests. ADR-0009's amendment of the same day records the format
      and prints every normalisation exemption as a row.)*
- [x] **0.4 The ratchet test.** Fails if a law marked kept has no passing test, if the "not yet" list
      grows, or if a verb marked `bisimilar` stops passing. *(2026-12-10: `test/ratchet.test.ts`,
      against the list in `spec/laws.md` and the statuses in `spec/verbs.md`.)*
      *(2026-12-15: a `keeps` test that checks nothing now fails. `test/support/law.ts` counts
      assertions and `forAll`/`forAllAsync` runs, and refuses a `[<id>]` test that has neither
      after it passes; `test/support/law.test.ts` covers the rule. H5, F4 and G2 came off the
      not-yet list the same day; G3 stays on it because the conversion does not yet cover every
      table a read verb shows, and G1 and G4 rest on model proofs with no code test yet.)*
- [x] **0.5 Personas and TSAs.** Voters A to C, officers 1 to 3 at 2 of 3, keyholders 1 to 3, one
      agent, two TSA doubles (one late, one silent). *(2026-12-10: `test/support/personas.ts`. The
      doubles sit behind the one `Tsa` interface in `src/time/tsa.ts`, since ADR-0003 is still open.)*
      *(2026-12-11: ADR-0003 settled; the witness box takes party stamps and RFC 3161 tokens, the
      latter through vt's own verifier `src/time/rfc3161.ts`, tested against tokens `openssl ts`
      makes, RSA and ECDSA, and fresh ones when openssl is on the path. New law H8.)*
- [x] **0.6 The two box interfaces** (ADR-0010 §1), with an in-process storage box and courier box and
      their conformance suites. Every workflow is written against these from the start. *K3.*
      Track 0's relay link (`src/relay/link.ts`) moves behind the courier box here. *(2026-12-11:
      `src/boxes/storage.ts` and `src/boxes/courier.ts`, with `memoryStorage` and `MemoryHub`. The
      loopback relay is now a courier box (`src/relay/server.ts`, `client.ts`, `wire.ts`): it
      forwards to online parties, keeps mailboxes deleted on collection, and passes the same suite
      as the hub. Suites in `test/boxes/`; K3 is off the not-yet list. Each daemon holds both boxes
      and quarantines what arrives as `unvalidated` until plan 1.3 validates it.)*

- [ ] **0.7 Move the pin to `d57a31a1` (schema version 6).** Record the transcript live at the
      new pin, `pooled` included, and re-derive every deviation and exemption there rather than
      carrying them over unseen.
      *(2026-12-15: the target is available. `feat/vote-integrity` is pushed on both remotes
      (gotchoices and inspirions) at `d57a31a1`, verified by `ls-remote`: schema version 6 and
      the `VoteDispute` table (`a95c8249`, merged as `7c1c85fe`), and the merged results work
      with per-ballot disputed counts (`7ab8c9db`, `eda45a6f`, joined by `d57a31a1`). The pin
      stays at `a8b3835` until this task runs; the branch is not in upstream `main` yet, so the
      recording names the branch commit it was taken at. The move takes with it: the separated
      `registration.qsql` refreshed from the new whole, `VoteDispute` and the per-ballot
      disputed counts in the conversion and tally (replacing the flat per-voter list the pin
      records today, ADR-0010), and a fresh ruling on each deviation at the new pin, X8
      included.)*

## Track 1: records and the store

- [x] **1.1 Concepts.** Read upstream's schema (tda `upstream/gotchoices/votetorrent/`) and declare vt's concepts with metatype and archetype in a `Registry`; closed
      admits at every door. *H3.*
      *(2026-12-10, first slice: `src/schema/upstream-tables.ts` names all 80 upstream tables with what
      each declares about updates and deletes, and a test fails if upstream's schema gains one;
      `src/concepts.ts` declares the election, registration, seal, vote and anchor concepts, and the
      shared registry refuses drafts and final votes.)*
      *(2026-12-11, done: 75 tables map to 60 concepts in three registries (shared, an authority's
      officers, a party's own devices), each `electoral`, `cryptographic` or `organisational`; five
      have no concept and say why; six more concepts are vt's own, under X3 to X5. The rules are ADR-0001's
      amendment of that day. A daemon's courier door now checks its role's registry, and H3 is kept
      by a seeded test across `World.publish`, the world's arrival step and each role's daemon door.)*
- [x] **1.2 Pen-only store.** `PenLog` over a store that offers no overwrite or delete; `penGuard` on
      any SQL. *A4, T1.*
      *(2026-12-15: `PenLog.appendAll` builds a log in one pass with one map copy, where appending
      one record at a time copied the map per record. `PenLog.of` on 8,000 records went from about
      2.27 s to about 1 ms, and `log()`/`view()` over 8,000 records are about 10 ms on the memory
      and SQLite boxes (`npm run read-cost -w vt`, `apps/vt/scripts/read-cost.ts`).)*
      *(2026-12-11, done: each daemon keeps its records in the SQLite box, in `store.sqlite` in its
      peer directory, so what it set aside survives a restart. A4 is kept by a seeded test that
      writes every forbidden form (`UPDATE`, `UPDATE OR REPLACE`, `DELETE`, `REPLACE`,
      `INSERT OR REPLACE`, upsert) against both tables in varied spellings: `penGuard` refuses each,
      and run past it the triggers abort it with nothing changed. A fence test holds SQL to the one
      box. T1 is kept by a seeded test that every step through every door keeps every log: a
      world's parties on either box, each role's daemon door, and a voter's devices.)*
- [x] **1.3 Validate on arrival.** Signature, device chain and validator on every record from any
      source; quarantine. *C5, H4.*
      *(2026-12-11: `src/validation.ts` holds a validator for each of the twelve concepts vt's
      engines write, and `src/door.ts` is the one way a record from another party enters a store.
      A record that names an election or a record the store lacks waits, in no view, and is checked
      again each time the store takes one. Arrivals are taken one at a time. The writer runs the same
      checks. A concept no engine validates yet is refused. The daemons hold the same door with no
      directory, so they refuse every declared record until plan 2.1 puts them on a network. The
      device chain comes with pairing in plan 2.1 (H6 stays on the list). ADR-0002's amendment of
      2026-12-11 records the rules; H4 is off the not-yet list.)*
- [ ] **1.4 Conversion** (called translation until 2026-12-17). The conversion from upstream rows to vt records for every concept the read verbs show,
      with naturality laws. *A2, G1, G3.*
      *(2026-12-11, first slice: `src/translation/` (now `src/conversion/`) reads upstream's rows as records of their tables
      and translates `Authority`, `Network`, `Admin`, `Officer`, `AdminCancellation`,
      `ProposedNetwork` and `RevisionCancellation` to vt's records, with a back-map. Seeded tests hold A2, G1 and G3 for these tables, G3 for the
      `network` and `admin` reads in `src/views/governance.ts` against upstream's reads written from
      its engines' selects. The other tables come with the read verbs that show them; the three
      laws stay on the ratchet until then. ADR-0007's amendment of 2026-12-11.)*
- [x] **1.5 Signing.** Domain-separated signatures over deterministic CBOR; reserved operations refused
      for agent keys. *A1, A3, H1.* Propose the law for intent I4 here: no verb, line or record
      carries a private key (ADR-0000, amendment of 2026-12-10).
      *(2026-12-11: `src/signing.ts`. Each party holds an Ed25519 key through `@cosys/crypto`; the
      world's `Directory` lists each public key as a person's or an agent's. `publish` signs
      `cosys-vt/record/1`, a zero byte, then the record as deterministic CBOR from `@cosys/cbor`
      (floats and null refused); every arrival checks the author's key, that the id is the
      content's hash, and the signature, before the store (C5). An agent key refuses to sign, and
      arrival refuses, the election, a decision, the roll seal, a final vote and the result seal
      (H1). Final votes are signed by the voter and checked before a pool forms. A1, A3, C5 and H1
      came off the ratchet. I4's law is H7, kept: no answer, line or record of a whole election
      carries a secret key. Open: keys kept on a device, and records signed through the daemons.)*

## Track 2: network, officers and elections (verbs in `verbs.md` tracks 1 and 2)

*Engines:* networks and network, authority and its configuration, invitations, users, signing and
signature tasks, elections and election.

- [ ] **2.1 Found, join, invitations, administration.** Quorum seals under threshold policies; the 300 s
      admin change delay as a lease. *D1, D2, D4, E6.*
      *(2026-12-11, first slice: the officer daemon serves `found`, `authority-id`, `network` and
      `admin`. `found` writes the six founding records signed with the officer's key, which the
      person's approval token unseals (`src/vault.ts`), each validated before the store takes it;
      the reads answer from `src/views/governance.ts`. The differential runner draws each verb's own
      arguments, with each side's token file and founded network, and the four verbs are
      `bisimilar`. ADR-0007's amendment records the rules. The laws of this task come with `join`,
      invitations and administration changes.)*
      *(2026-12-11, second slice: `propose-admin` and `cancel-admin-change`, and `admin` shows the
      pending change. A change is a proposal, a `rad` signing session, cosigns and, once the quorum
      of the administration the session opened under has signed, the next administration
      (`src/governance/admin.ts`); every replica validates each record, and one waits for the
      generation it acts under. Upstream's one-officer path promotes at once, and both verbs are
      `bisimilar`. D4 and E6 came off the ratchet; D2 is tested for its AdminSignature facade and
      stays on until the ElectionKey and VoteBlock facades are kept. ADR-0007's amendment records
      the rules. Open: `join`, invitations, `task-sign` and cosigns through the daemon (D1).)*
      *(2026-12-11, third slice, records: officer invitations (`src/governance/invite.ts`). An
      officer writes an invitation for a one-time key; the invitee answers with that key, and the
      answer that counts is the first made while the invitation was neither withdrawn nor expired.
      A change adds an officer only once a replica holds their acceptance. D1 came off the
      ratchet. ADR-0007's amendment records the rules.)*
      *(2026-12-11, third slice, verbs: the officer daemon serves `invite-officer`, `accept-invite`,
      `invites` and `tasks`, all four `bisimilar`; `admin` lists accepted invitees and
      `propose-admin --add` takes one. ADR-0007's second amendment of the day records the share
      file, the task read and what waits. `verbs.md` now opens with a tally by track that the
      ratchet keeps equal to its rows, and the doors law runs the runner's two scripted seeds
      before its 600 draws, so it reaches every verb's answer by construction. Open: `task-sign`, `join`, `mint` and `invite-authority`,
      which need a second officer peer in the runner; `resend-invite` and `cancel-invite`, which
      wait for a decision on how a daemon signs without a token.)*
      *(2026-12-15: `remove-owner` is served, with upstream's last-eight naming, last-owner and self
      blocks and `{key8, removed, ms}` answer, and a daemon test in `test/verbs/owners.test.ts`.
      At the pinned `a8b3835` upstream's removal fails (`remove-owner-failed`), so the verb is a
      deviation there (X8) rather than `bisimilar`: vt completes the removal as upstream does at
      `1261a4c`. `replace-signing-key`
      is refused rather than left todo, registered as deviation X11: a vt user id is H16 of its
      signing key, so a replacement key would be another user and orphan its records. Deviation
      verbs are served and tested directly; the differential generator no longer draws them.)*
- [ ] **2.2 Elections.** Create, revise and confirm, with the revision cut-off as a witness seal. *E4.*
      *(2026-12-11, first slice: the officer daemon serves `create-election` and `elections`. An
      election is one `ELECTION_PROPOSAL` of its authority with upstream's default registration
      questions, current at the `mel` threshold, checked on arrival with upstream's keyholder policy and timeline rules; ADR-0007's amendment of that day
      records the rules and what stays open. `ballot-submit` locks a ballot for confirmation.
      The differential runner's seed 0 is the officer's happy path, so each built verb's answer
      is compared, not only its refusals. Then `election`, `certifications`, and, as private
      drafts on the officer's peer (deviation X9), `revise-election`, `keyholder-policy` and
      `withdraw-ballot`. `task-sign` and `tasks` confirm a ballot through a `ceb` signing
      session. Signing revision drafts and the core's `ELECTION` record come next.)*
      *(Same day: the network revision verbs, proposals as private drafts (X9) and applying as a
      signed `network` record that supersedes the live one, and `revise-user`, a user record
      that supersedes the officer's own.)*

## Track 3: registration (verbs track 3)

*Engines:* registration, association and reassociation, intake.

- [ ] **3.1 to 3.5** Registration requests, decisions as records (`p→a`, `p→r`), associations
      (`p→c→a`, `p→c→r`), registrant lifecycle, disclosure and attestation policies. *B4, C1, A5.*
      *(2026-12-11, first slice: the officer daemon serves the eight registration policy verbs,
      `registration-policy`, `set-registration-field`, `remove-registration-field`,
      `use-default-registration-fields`, `set-disclosure-policy`, `remove-disclosure-policy`,
      `set-attestation-policy` and `remove-attestation-policy` (`src/verbs/registration-policy.ts`
      over `src/election/policy.ts`). Upstream's deletes are retractions and its one attestation row
      a record that supersedes the one before; the view is a fold, the same for any delivery order
      (seeded test). Validators for `disclosure_policy`, `attestation_policy` and `retraction` (of a
      policy record, by a `mel` officer). The differential runner gains written-out scripts beside
      the seeded ones, and the `registration-policy` script reaches every verb's answer; all eight
      are `bisimilar`. Registrants, an input of the confirmation gate, are none until the registrant
      engine writes them.)*
      *(Same day, second slice: `bridge-config`, `set-bridge-url`, `enable-intake` and
      `renew-intake-key` (`src/verbs/intake.ts` over `src/election/intake.ts`). The bridge URL is an
      `intake_policy` of the authority, each revision superseding the one before, by a `vrg`
      officer; the officer's intake key is a `user_encryption_key` it signs, its secret kept at rest
      in write-once files (`src/intake-keys.ts`). Validators for both. All four are `bisimilar`
      (script `intake`). Open: a `vrg` threshold above 1 (co-signed URL), and a stranded key's
      renewal, both after administration and key changes.)*
      *(Same day, third slice: officer `mint` and voter `join` (`src/verbs/join.ts`). A voter's code
      carries the network's founding anchor and a pass the officer's peer holds (`src/cadre.ts`,
      `src/governance/join-code.ts`); the voter's peer sends a request signed with the pass over the
      courier, and stores the network the officer's peer sends back only if its founding records
      hash to the code's digest. Both are `bisimilar` (script `join`), under deviation X8 and
      ADR-0010's amendment on joining. Open: records written after a join reach the voter once
      replication between daemons is built.)*
      *(Same day, fourth slice: the voter's reads on a network it joined, `election`, `timeline`,
      `keyholders`, `registration-fields` and `forget-networks` (`src/verbs/voter-reads.ts`): the
      election upstream's `pickElectionId` picks, its lifecycle from the last passed timeline
      event, and the registration form one question a kind. All five are `bisimilar` (script
      `voter-reads`). `forget-networks` clears the recent list; the joined network stays held.)*
      *(Same day, fifth slice: the registration ceremony's first half, voter `register`,
      `stage-association` and `read-decision`, officer `peer-sync`, `registrations` and
      `association-requests` (`src/verbs/voter-ceremony.ts`, `src/verbs/intake-ceremony.ts` over
      `src/election/ceremony.ts`). The voter signs its registration request with its own key, its
      answers sealed to an officer's intake key, and its association request, and deposits both in
      the mailbox of the officer it joined through; the officer's `peer-sync` takes them through the
      arrival door. Validators for the ceremony's `registration_request` and for
      `association_request`. All six are `bisimilar` (script `ceremony`), under deviation X8 and
      ADR-0010's amendment on the ceremony.)*
      *(Same day, sixth slice: the ceremony's second half, officer `approve` and `refuse`, the
      challenge `peer-sync` issues once a registration is approved and its verdict on the answer,
      and voter `answer-challenge`. Decisions, the challenge and the verdict are signed records
      deposited back to the voter's mailbox; a refusal's reason stays with the officer, its digest
      in the decision. Validators for the ceremony's `registration_decision`,
      `association_decision`, `attestation_challenge` and `attestation_answer`. All three are
      `bisimilar` (script `decisions`). Open: the registrant records an approval publishes, and
      accepting a token attestation in test posture, with associations.)*
      *(Same day, seventh slice: the registrant roster, officer `registrants`, `registrant`,
      `set-registrant-status`, `associations`, `attestation-challenges` and
      `remove-attestation-challenge`. An approval enacts a signed `registrant` and
      `registrant_public`; lifecycle actions supersede the registrant; a removed challenge is
      retracted. Validators for `registrant`, `registrant_public` and the retraction of a
      challenge. All six are `bisimilar` (script `roster`), under deviation X8 and ADR-0010's
      amendment on the roster. The doors law now also runs the happy path and the administration
      tour.)*
      *(Same day, eighth slice: accepted devices. An officer started with
      `--accept-token-attestations` associates a device whose token answer arrives; officer
      `remove-association` and voter `registration-code` are `bisimilar` (script `associated`),
      and the voter's `read-decision` reads `registered` and `indeterminate` as upstream's does.
      Validators for `association` and its retraction. Runner scripts may start a daemon with
      test-posture flags, and the doors law boots that officer the same way.)*
      *(Same day, ninth slice: re-association. The registration code is sealed and bound at
      `register`; officer `reassociations`, `reassociation-review`, `approve-reassociation`,
      `reject-reassociation` and voter `reassociate`, `reassociate-advance`,
      `reassociation-status`, `device-retired` are `bisimilar` (script `reassociated`), under
      deviation X8 and ADR-0010's amendment on re-association. Validators for the re-association
      request, its steps, and an association that supersedes others.)*
      *(Same day, tenth slice: officer `disclosure-preview` is `bisimilar` (script `disclosed`),
      over vt's own salted-leaf commitment (`src/election/disclosure.ts`), with salts derived
      from the intake secret. `bridge-sync` stays open: upstream answers it only with refusals
      until a REST bridge runs.)*
      *(2026-12-12, eleventh slice: officer `access-history` reads the officer peer's own access
      trail, and `transparency-stats` and `network-stats` count requests and relays as upstream's
      do. All three are `bisimilar` (scripts `roster` and `decisions`).)*
      *(Same day, twelfth slice: officer `bridge-sync` is `bisimilar` (script `intake`), against
      fake REST bridges the differential runner serves on loopback; each daemon reaches them by an
      `.example` name through `test/diff/bridge-shim.mjs`. Open: importing a staged request signed
      in upstream's form.)*
      *(Same day, thirteenth slice: voter `eligibility` is `bisimilar` (script `roster`) while the
      window is closed; its open-window checks follow upstream's order over
      `src/election/vote-context.ts`, to be compared once a script opens a window. Track 3 has no
      `todo` row left.)*
      *(2026-12-12, track 5 first slice: voter `cast` and `receipt` are `bisimilar` (script `voted`,
      which pauses until the window opens). The saved vote is sealed under the token on the voter's
      peer, each version a file made once (E3), and never leaves it (C6, F2). `send` waits on the
      election key from DKG and on the pool.)*
      *(2026-12-12, track 5 second slice: voter `send` is `bisimilar` (script `pooled`: two
      keyholders run the DKG, three voters register, cast and send together). The officer's peer is
      the pool's rendezvous; the first voter writes the `VOTE_BLOCK` and each member signs a
      `VOTE_BLOCK_VOTER` with its device key (ADR-0005, amendment of 2026-12-12; laws F2, F3, B5,
      H6). The harness gained voters `v2` and `v3`, calls that run together (`group`) and pauses
      counted from an earlier step.)*
      *(2026-12-12, track 5 third slice: voter `results` is `bisimilar`; script `pooled` now runs
      release, tally and publish and every voter reads the published result. A voter's or
      keyholder's peer checks arriving blocks and consents against each voter's own request key and
      associated devices, as the officer's `peer-sync` does, so every member counts the same three
      ballots.)*
- [ ] **3.6 Registration schema split.** When upstream lands its separate registration schema, follow
      it (decision V3).
- [ ] **3.7 Roll final.** Quorum seal closes registration. *E2.*
      *(2026-12-10, PR #718: `finalRoll` in `src/election/registration.ts` is the first roll a quorum
      signs identically; E2 is kept by a seeded test. Open until the registration engine serves it
      through the daemons.)*

## Track 4: keys (verbs track 4)

*Engines:* keyholder key generation, keys tasks.

- [ ] **4.1 DKG.** Rounds 0 to 4, the evaluator as a fold that gives the same phase for the same rows.
      *F7.*
      *(2026-12-11, first slice: `src/election/keys.ts` over `@cosys/crypto`'s threshold keys (tda
      ADR-03 §F), the FROST DKG upstream also uses. The election names its keyholders and k. Each
      keyholder publishes a commitment and a transport key, seals each other keyholder its round-2
      share, then states the group key; `keyPhase` is a fold over those records, and the key exists
      only when every keyholder states the same one (F7, kept). Keyholder verbs `dkg`, `dkg-status`
      and `release`, voter `keyholders`. Open against upstream's five rounds: the R0 commit-reveal
      (record signatures already bind each package to its election, so a replay into another
      election fails, but attempts and restarts are not modelled), complaints with evidence when a
      share does not open, and round deadlines.)*
      *(Same day, second slice: attempts, complaints and deadlines, as upstream's evaluator rules 5,
      8 and 10 have them. A keyholder whose share from a dealer does not open or fails Feldman's
      check (`dealtShareValid`, ADR-03 §F as amended) publishes `dkg_complaint` with its transport
      secret for the attempt; the attempt ends and the fold leaves out whoever was wrong. At most 3
      attempts; fewer than k left fails. A keyholder silent past `dkgRoundMs` (24 h by default) is
      `overdue` in `dkg-status`, a flag for officers that ends nothing. `test/election/dkg-faults.test.ts`
      keeps F7 over all of it. Still open: the R0 commit-reveal, and officers revoking a keyholder,
      which waits for election revisions (2.2).)*
      *(2026-12-12, third slice: the daemons serve `dkg` and `dkg-status` (`src/verbs/dkg.ts`),
      bisimilar in the written-out `dkg` script with two keyholders. Five rounds as upstream's:
      round 0 `dkg_commit` is a digest of the commitment and transport key, and a round-1 reveal
      counts only if it matches; round 3 is `dkg_ack` or a complaint; round 4 states the key; the
      key is published as `dkg_result` once every keyholder stated it. Each drive posts the rounds
      due now and counts token openings per round as upstream's vault does (0: 1, 1 to 3: 2, 4: 3,
      publishing: 1). The election's keyholders come from the accepted seats of its proposal until
      the election record exists. An officer's peer relays a member's records before it
      acknowledges them, so the next keyholder's call sees them, as upstream's shared strand does.
      Still open: a keyholder's round secrets live only in its daemon's memory, where upstream
      keeps them in its vault, so a keyholder that restarts mid-ceremony cannot finish it and shows
      as overdue; they belong in the peer's sealed secrets.)*
      *(2026-12-12, the share after the ceremony: a keyholder's daemon writes its share once, 0600
      in the peer's `secrets/` (`src/daemon/shares.ts`), the moment it holds it, and a daemon that
      restarts reads it back before a release. The `release` script restarts a keyholder between
      the ceremony and the release, bisimilar with upstream, which keeps it in its vault. Still
      open: the mid-ceremony round secrets, and wrapping the kept share under the token.)*
- [ ] **4.2 Seats.** Officer `invite-keyholder`, keyholder `join`, `accept` and `decline`.
      *(2026-12-11, first slice: `invite-keyholder` writes an INVITATION of type `k` of the election
      proposal (`src/election/keyholders.ts`), signed by an officer of the current administration,
      valid for one of upstream's presets (1, 12, 24, 72 or 168 hours). The private half of the seat
      key goes only into the share, a new 0600 file in the peer's `secrets/`. `keyholder-policy`
      counts these seats. Next: the keyholder's answer to the share, through `join` and `accept`.)*
      *(Same day, second slice: officer and keyholder `join` share one body, upstream's
      `authorityJoin` (`src/verbs/authority-join.ts`), over the voter's join through the code's
      members (X8); the keyholder's verb checks its arguments as upstream's `parseKeyholderArgs`
      does first. A peer that founded a network may not join one (upstream's founder guard).
      `decline` answers a seat no with the share's one-time key; `accept` writes the keyholder's
      user and key records, then the answer naming that user, signed with the share's key. The
      peers do not yet replicate records after the join, so an answer stays on the keyholder's
      peer until the daemons replicate; DKG waits on that too.)*
      *(2026-12-12: the daemons replicate (`src/replication.ts`, law C6). After each verb call and
      each arrival a peer hands every shared record it holds to the parties of its networks that
      lack it: an officer's peer to the members it admitted, a member's peer to the parties it was
      admitted through, so an officer's peer passes one member's writes on to the others. A record
      counts as handed once the courier delivers it. Arrivals are checked against the keys the held
      records name, as a peer's own writes are (C5); a user's first key is taken for a user that an
      acceptance signed with the invitation key names, or that the peer admitted. Authority records,
      drafts and final votes stay on their peer. DKG through the daemons comes next.)*
- [ ] **4.3 Release.** Keyholder `release`, after polls closed are witnessed. *F6, X3.*
      *(2026-12-12, first slice: keyholder `release` through the daemons (`src/verbs/release.ts`),
      bisimilar in the written-out `release` script: arguments, seat, the timeline's
      `releasingKeys` (`window-not-open` past `--wait-ms`), two key openings for a release and none
      for a repeat, and `--await-count`. Before a share leaves, a TSA the election declares must
      have stamped polls closed (X3). On a daemon that TSA is the officer's peer's own witness box
      (`src/daemon/witness.ts`; Risav's choice, 12 Dec): a key in its `secrets/`, declared with each
      election it makes (`election_witness`), stamping polls closed once its clock passes the
      casting close. Upstream's release window opens a minute later, so the stamp is there first.
      Still open: an RFC 3161 TSA behind the same box.)*
      *(Same day, second slice: officer `release-window` (`src/verbs/release-window.ts`), bisimilar
      in the `release` script: a read with no token that waits up to `--wait-ms` for the window,
      checks before k releases that no vote block opens (and, with `--needle-file`, that the needle
      is in none), and waits up to three minutes for `--await-released` releases. Its phase is
      upstream's: `releasing`, then `reconstructable` once k keyholders released.)*

## Track 5: the vote (verbs track 5; ADR-0005)

*Engines:* the voter's side of elections, association and results.

- [ ] **5.1 Private drafts with strike-outs.** *T2, T9.*
      *(2026-12-10, PR #718: `VoterDevice` in `src/election/vote.ts` holds a voter's drafts, each
      striking the last, and syncs them only between that voter's devices; T4 is kept by a seeded
      test. Open until the voter's engine serves it through the daemons.)*
- [ ] **5.2 The witnessed close.** *T3, T5, T6.*
      *(2026-12-10, PR #718: the device fixes its cut once enough declared TSAs stamp the close;
      T3, T5 and T6 have example tests, not yet seeded ones.)*
- [ ] **5.3 The final vote and the common casting period; pools form only then.** *T8, E3, B5, H6.*
      *(2026-12-10, PR #718: `formBlocks` in `src/election/count.ts` forms pools of 3 to 16 from all
      final votes at once, inside the casting period only; F3 is kept by a seeded test.)*
- [ ] **5.4 The anchor.** *T8.*
      *(2026-12-10: `anchor` and `anchorsMatch` record and check the hash; publishing it to a store behind an interface is open.)*

## Track 6: results (verbs track 6)

*Engines:* key release, results and tally publication.

- [x] **6.1 Polls closed seal; key release waits for it.** *E4, F6, F8.*
      *(2026-12-10, PR #718: the polls-closed witness seal is built and the tally waits for it. Key
      release waits for track 4.)*
      *(2026-12-11: a keyholder releases its share only once polls closed are witnessed in its log,
      and a release stamped before that time is never used (F6, kept). Final votes are sealed to the
      group key; the tally opens them once k good released shares rebuild the secret, leaving out a
      share whose point is not its keyholder's verifying share (F8, kept).)*
- [ ] **6.2 Tally, result seal, certification, validation records.** *E5, F5, F9, E8.*
      *(2026-12-10, PR #718: `tally`, a fold in canonical order that is null until polls closed are
      witnessed, and `result`, sealed at an officer quorum on one tally root, are built; B3 is kept by
      a seeded test, and E4, E5 and F5 have example tests. Certification is open.)*
      *(2026-12-11, certification: `src/election/certify.ts`, after upstream's schema version 3. An
      officer proposes a positive or negative certification of the sealed tally's root, with a
      statement of at most 2,000 characters; other officers co-sign it, and it takes effect at the
      officer quorum. One per election: the first proposal to reach quorum stands. Officer verbs
      `certify-election` (co-signs a waiting proposal with the same outcome and statement, or
      proposes) and `certifications`, in the full election scenario. Proposals and co-signs are
      reserved, never signed by an agent key. E5 is kept by a seeded test and comes off the
      not-yet list. Validation records (E8) are open.)*
      *(2026-12-12, through the daemons: officer `tally`, `publish` and `results` and keyholder
      `results` are served, bisimilar on the `release` script's zero-vote election
      (`src/election/results.ts`, `src/verbs/results.ts`). Every peer counts over all it holds: no
      result before k good releases; blocks in id order; a block counts when every voter of it has
      signed consent (VOTE_BLOCK_VOTER), its votes and voters agree in number and no voter of it is
      already counted on the ballot (T8), else its votes are excluded; a vote that does not open to
      answers is invalid. `publish` is one officer's RESULT_SEAL on the tally root, upstream's
      published tally, and `results --require-published` waits for a seal on the root this peer
      computes (F5). The roots are vt's own hashes, compared as ids. Counting real votes waits on
      track 5's `send`, which writes the blocks and consents.)*
      *(2026-12-12, certification through the daemons: `certify-election` and `certifications` read
      the published tally (an officer's RESULT_SEAL on the root the peer counts) and refuse as
      upstream's engine does: `before-certification`, `no-tally`, `already-certified`,
      `certification-pending`. Bisimilar on the `release` script, which now waits for
      `certificationStarts`.)*

## Track 7: the stacks (ADR-0010)

- [x] **7.1 CoSys storage box.** SQLite append-only tables behind `penGuard`; DataFusion for views.
      Passes the storage conformance suite. *A4, K3.*
      *(2026-12-10, SQLite half, PR #718; on main's box interface 2026-12-11: `src/boxes/sqlite.ts`
      passes the storage suite with the in-process box, K3 included; triggers refuse UPDATE, DELETE,
      INSERT OR REPLACE and upserts in the database itself; a box reopened from its file holds what
      it held; the full election scenario answers the same over SQLite boxes as over in-process ones;
      `npm run script -w vt -- <script> --store <dir>` keeps one file per party. DataFusion views are
      open.)*
      *(2026-12-11, DataFusion half: `native/views`, DataFusion 55.2.0 as SOMA pins it (tda ADR-01,
      amended) in a Node addon, `npm run vt:views-addon`. `src/views/views.ts` projects the records a
      view reads into flat tables and runs its SQL, queries only. The first two views are the
      approved voters and the released shares; each equals its fold in `src/election/` on every
      seeded log (`test/views/views.test.ts`, run when the addon is built). Each new read view joins
      with its own SQL and the same law.)*
- [x] **7.2 CoSys courier box.** iroh direct; CouchDB on k3s for mailboxes (deposit, collect, deleted
      on collection). Passes the courier conformance suite. *K2.* *2026-12-11, first half:* CouchDB
      mailboxes (`src/boxes/couch-mailbox.ts`, `withMailboxes`) pass the suite behind the loopback
      relay against a CouchDB double, and against a real server when `VT_COUCHDB_URL` is set. iroh
      direct goes through tda's own `piroh-node` addon (ADR-0010, amendment of the same day).
      *Second half, same day:* `src/boxes/iroh-courier.ts` (`joinIroh`, `PeerDirectory`) with
      CouchDB mailboxes passes the whole suite, the delivery property included, when the addon is
      built (`npm run iroh:addon`, or `VT_IROH_ADDON`); without it that network is left out. Still
      open: vt's own ALPN in `piroh` (the first slice rides `tapp/sync/1`), the directory as the
      parties' signed records, a run against CouchDB on k3s, and the daemons on iroh, whose readback
      then reports direct addresses (a row under X8).
- [ ] **7.3 Bridge storage box.** Quereus and Optimystic in a Sereus strand, behind vt's write fence,
      at the versions ADR-0010's 2026-12-11 amendment pins (Quereus 6.1.1, Optimystic 1.32.0,
      Sereus 2.3.0). *K1, K3.*
      *(2026-12-11, first slice: `src/bridge/quereus-storage.ts`, the storage box over Quereus 6.1.1
      in its memory module, passes the storage conformance suite beside the in-process and SQLite
      boxes, K3 included. `check on update, delete (false)` refuses UPDATE and DELETE in the database
      itself; Quereus 6.1.1 lets `INSERT OR REPLACE` past that check, so `penGuard` alone holds that
      path, and a test records the gap. `src/bridge/` is the bridge package, fenced by
      `test/bridge/fence.test.ts`. Open: Optimystic underneath, the Sereus strand around it, and K1
      through the differential runner.)*
      *(2026-12-15, Parquet slice (ADR-0010 amendment, issue #852 step 1): `src/bridge/parquet-module.ts`
      is a read-only Parquet virtual-table module behind a narrow bridge adapter, proven against
      Quereus 6.1.1's real contract with a fake bridge. Real decoding landed the same day as a Rust
      addon (`native/parquet`, Arrow and Parquet 59.3) behind the same adapter, with `RowFilter`
      row-group pruning and a committed fixture; a live table joins a snapshot table in one database
      in `test/bridge/parquet-addon.test.ts`. Step 2, the compaction manifest, is designed in
      `spec/compaction-manifest.md` with its pure signing and chain module landed; anchoring
      waits on this task's persistence and finality. Steps 3 (bulk sync) and 4 (Flight SQL) are
      requirement specs in `spec/bulk-sync.md` and `spec/flight-sql.md`, no code yet.)*
- [ ] **7.4 Bridge courier box.** Sereus networking with FRET over libp2p. *K2.*
      *(2026-12-11, first slice: `src/bridge/libp2p-courier.ts`, a courier over the client node
      `@optimystic/db-p2p` 1.32.0 builds (libp2p 3 with TCP, Noise and yamux, FRET beside it), on
      vt's own protocol `/cosys-vt/courier/1`. It passes the courier conformance suite, the delivery
      property included, with the iroh courier's `PeerDirectory` and mailboxes in memory. Open:
      routing to a party through FRET instead of a directory, mailboxes in an Optimystic
      collection, and K2 through the differential runner.)
      *(2026-12-15, mailboxes across processes: the daemon's bridge opening now defaults to
      file-backed mailboxes in the stack directory (`FileMailboxes`, `src/bridge/stacks.ts`),
      after the registration retrospect (`docs/review/2026-12-15-bridge-registration-
      retrospect.md`): in-memory per-process mailboxes stranded every deposited ceremony
      request in the depositor's process, and the conformance suite's one shared instance could
      not see it. Owed under K2: a conformance network whose parties hold separate mailbox
      instances over a shared directory, and the same audit for the iroh courier's standalone
      in-memory default before any daemon wires it. Optimystic-collection mailboxes stay the
      rest of this task.)*
- [ ] **7.5 The stacks bisimilar.** The differential runner over vt-on-CoSys, vt-on-bridge and upstream
      `vt`, the same seeded scripts. *K1, K2, G2, G4.*
      *(2026-12-15, selector and first three-way run: `--stack cosys|bridge` on a daemon start (with
      `VT_STACK` for a whole harness run) and on the script runner; bridge opens Quereus storage in
      `src/bridge/stacks.ts` and joins the libp2p courier through a file peer directory.
      `test/diff/three-way.test.ts` runs in-process CoSys and bridge daemons against the upstream
      recording. It stays open: the selection rule excludes scripts with a restarted label (a
      restarted bridge daemon reads an empty store in the Quereus memory slice, 7.3) and pause
      scripts, bridge mailboxes are shared only within a process (7.4), and the readback link
      fields compare as up or down under deviation X8's bridge note. G2 came off the ratchet on
      the storage boxes' cross-box equality; G4 stays open.
      *(2026-12-15, process-level bridge gaps: timing the `pooled` script on `VT_STACK=bridge`
      found two gaps the in-process three-way run cannot see (retrospect of the same date):
      a bridge daemon supplied no founding relays, and its in-memory mailboxes stranded
      deposited ceremony requests across processes. Both fixed the same day. Owed here: the
      seeded scripts through process daemons on the bridge stack under the selection rule
      above, `pooled` in that set on a regular run, and a decision on ceremony requests
      travelling twice (live push quarantined at the officer, deposited copy imported by
      `peer-sync`). Stated slice limits now also say which verbs answer differently because
      of them.)*

- [ ] **7.6 Join cost.** Each party holds what its views read (ADR-0010, interest sets), a re-ask is
      answered by range, and the door verifies on OpenSSL (ADR-0002). *C6, X12.*
      *(2026-12-17, landed: `src/interest.ts` routes the world's publishes and an officer peer's
      join transfer and replication by interest; `join --audit true` asks for everything;
      `src/ranges.ts` answers a re-ask with the differing ranges; `src/ed25519.ts` verifies.
      Measured with `scripts/join-bench.ts`: a join at 64 voters sends 17 records instead of 647
      and the join verb takes 11 ms instead of 165 ms. Open: once casting starts, every consent a
      device signs makes its registrant's chain an ancestor for every voter, so replication after
      casting grows again; next is consents to officers and auditors only, measured on a daemon
      sweep through casting.)* *(Later the same day: closed by 7.7.)*

- [x] **7.7 Voter blocks and the count done once.** A voter receives only its own counted records
      and fetches the rest to recount; a block's votes are opened once, on OpenSSL's ECDH
      (ADR-0010 and ADR-0002, amendments of 2026-12-17). *C6, F5, X12.* *(2026-12-17, landed:
      `countedFor` and `countSetOf` in `src/interest.ts`, `Cadre.fetch`, `openVotes`,
      `blockTimes`, `src/ecies.ts`. At 1,024 voters in the world an election takes 15 s instead of
      38.2 s and a voter holds 37 records at any size. Open: `approve` still scans the log.)*

7.1 and 7.2 can start as soon as track 0 is done; the in-process boxes carry tracks 1 to 6 until then.

## Proofs, alongside every track

- [x] **P.1** `live_perm` and `live_stable_after_seal` in `spec/lean/VoteTime.lean` (needs a
      session that can reach `release.lean-lang.org`). *Done 2026-12-11:* both proved, resting on
      Lean's own axioms only; `npm run vt:lean` compiles the model with warnings as errors and runs
      in `prepush`. These are laws of the model; each leaves the ratchet when a `keeps` test holds vt's code to it.
- [ ] **P.2** One Lean model per state machine, as each track builds it.
      *(2026-12-15: `spec/lean/Seals.lean`: the roll and result quorum seals (payload fixed by
      the first signature, never moved by later steps), the ballot seal (casting never widens the
      sealed ballot set), and the polls-closed witness seal (need-th earliest declared stamp,
      unique, unwitnessed by undeclared stamps alone). The other state machines are still open.)*
      *(2026-12-30: beside them, `Quorum.lean` (E6), `Once.lean` (E3), `Tally.lean` (F9) and
      `Secrecy.lean` (F2, T9), and behaviour models in `spec/spock/`. `spec/verification.md` lists
      every theorem and model.)*
- [ ] **P.3** Once-per-ballot as a linear resource; handler independence; conversion functoriality.
      *(2026-12-30: all three open. `Once.count_nodup` proves that a count never holds a voter twice,
      which is weaker than the linear resource. The papers prove handler independence for bisimilar
      machines. G1 and G4 have no proof yet, so notes above that rest them on model proofs mean the
      ones this task will write.)*
