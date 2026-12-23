# The vote under time-based MACER

The state of a vote is never stored. It is computed from the records, the seals and the witnessed
time (T7). Drafts live on the voter's own devices; only the final vote is cast (ADR-0005).

```mermaid
stateDiagram-v2
  [*] --> Open: draft v1
  Open --> Open: strike out vN, draft vN+1
  Open --> Sealed: window close, witnessed by TSAs
  Sealed --> Sealed: later strike-out has no effect
  Sealed --> Cast: final vote enters a pool in the common casting period
  Cast --> Counted: everyone counts together
  Counted --> [*]
```

| From | Arrow (a new record) | To | Guard | Where it lives |
| --- | --- | --- | --- | --- |
| none | draft v1 | Open | registrant on the sealed roll | voter's devices only |
| Open | strike out vN, draft vN+1 | Open | names exactly one earlier version of the same ballot by the same registrant; no limit on count | voter's devices only |
| Open | window close seal | Sealed | stamps from at least `NumberRequiredTSAs` TSAs the election record declares | election log |
| Sealed | strike-out | Sealed | none: a version outside the seal's cut never counts | voter's devices |
| Sealed | final vote | Cast | a fresh record that names no draft; inside the common casting period | pool, then a vote block |
| Cast | tally | Counted | every party counts; one tally root per revision under the result seal | election log |

## Records

| Record | Fields beyond the usual signed header | Relations |
| --- | --- | --- |
| `VoteDraft` | election, ballot, registrant, choice (encrypted to the voter's own key), stamp | `strikes` → at most one earlier `VoteDraft` |
| `WindowClose` | election, revision, TSA stamps, the draft ids it saw per device (its cut) | `seals` → the election revision |
| `FinalVote` | election, ballot, encrypted choice | none to any draft |
| `SetAnchor` | hash of the sealed final set, where it was published | `subject` → the result seal |

`VoteDraft` and the strike-outs are a not-retained private concept: they replicate only between the
voter's own devices and are never offered to a strand. `@cosys/meta`'s `time` module implements
`live`, `closedAt`, `publishFinal` and `draftLeak` for this shape.

## Open questions

- Window close: one election-wide witnessed time just before the casting period (vt's
  assumption), or the start of the casting period itself.
- A voter offline for the whole casting period: no vote, or a late path with its own seal.
