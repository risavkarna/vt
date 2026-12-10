# Rules for agents working in vt

These add to tda's root `AGENTS.md`, which also binds everything under `apps/vt/`.

1. **Pen only.** No `UPDATE`, `DELETE`, `REPLACE`, `INSERT OR REPLACE` or upsert on a fact record, in
   any store. A change is a new record that names what it changes (ADR-0001).
2. **No step without its law.** Each change names the laws it keeps (`docs/spec/laws.md`): proved in
   Lean, tested with seeded property tests, or fenced by an API that cannot express the forbidden
   path. Never skip, weaken or delete a test to make a law or the differential runner pass.
3. **Bisimilar unless registered.** A difference from upstream `vt` that is not a row in
   `docs/spec/deviations.md` is a bug. A new deviation needs its ADR first.
4. **No GotChoices code** (Sereus, Quereus, Optimystic, Fret), and no upstream source copied into
   this repository. Upstream is read from a pinned clone outside it.
5. **Agents draft, people sign.** Reserved operations (vote, seal, certification, officer signature)
   are never signed by an agent key alone.
6. **Drafts stay private.** No vote draft or strike-out leaves the voter's own devices.
7. A decision goes into the ADR that owns its topic, as a dated amendment; a new topic gets the next
   number, status Proposed.
8. Writing for people (PR bodies, docs): plain sentences, no em dashes.
