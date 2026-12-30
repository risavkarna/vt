# Rules for agents working in vt

These are the rules for this repository (since 2026-12-17, when vt left `cosys-work/tda`, whose root
`AGENTS.md` bound it until then and binds it no longer).

1. **Pen only.** No `UPDATE`, `DELETE`, `REPLACE`, `INSERT OR REPLACE` or upsert on a fact record, in
   any store. A change is a new record that names what it changes (ADR-0001).
2. **No step without its law.** Each change names the laws it keeps (`spec/laws.md`): proved in
   Lean, tested with seeded property tests, or fenced by an API that cannot express the forbidden
   path. Never skip, weaken or delete a test to make a law or the differential runner pass.
3. **Bisimilar unless registered.** A difference from upstream `vt` that is not a row in
   `spec/deviations.md` is a bug. A new deviation needs its ADR first.
4. **GotChoices code only in the bridge.** Sereus, Quereus, Optimystic and FRET are imported only by
   the bridge boxes' package (ADR-0010), never elsewhere. No upstream source is copied in, except
   VoteTorrent's `.qsql` schemas, kept for reading at `upstream/gotchoices/votetorrent/` in this repository and never
   edited or loaded at run time (Risav, 2026-12-10). Upstream
   `vt` is read from a pinned clone outside this tree. Storage and the network are reached only
   through the storage and courier boxes.
5. **Agents draft, people sign.** Reserved operations (vote, seal, certification, officer signature)
   are never signed by an agent key alone.
6. **Drafts stay private.** No vote draft or strike-out leaves the voter's own devices.
7. A decision goes into the ADR that owns its topic, as a dated amendment; a new topic gets the next
   number, status Proposed.
8. Writing for people (PR bodies, docs): plain sentences, no em dashes.
9. **Green before every push.** `npm run typecheck`, `npm test`, `npm run vt:lean` and
   `npm run vt:spock` from the root.
10. **A new dependency needs an ADR** (`docs/adr/`), not a note in a commit message.
11. `packages/` holds copies of tda's CoSys packages of the same names. A change to one says so in
    its commit, so tda's copy can take it.
