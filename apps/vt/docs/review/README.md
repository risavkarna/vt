# Review notes

The three readings of VoteTorrent that vt's ADRs, plan and laws come from, copied here on
2026-12-11 so they sit beside the code. Each is a Claude Doc; the doc is the original and these are
not edited in this tree. Where a copy and `docs/spec/laws.md` or an ADR differ, the spec and the ADRs
win: they are what vt is built and tested against.

| File | What it is |
| --- | --- |
| `macer-reading.md` | VoteTorrent through MACER: records, seals and state machines. The findings, the seal table and changes 1 to 14. |
| `composition-calm.md` | VoteTorrent as composition: Poly, Org, CALM, MACER and MAVEN. The CALM voting architecture with its four seals (roll, one per ballot, polls closed, result) and the verb table. |
| `laws-booklet.md` | VoteTorrent composed: a specification as laws. The glossary, the laws A to H, scenarios, personas and the ratchet, as first written. |

## Our assessment notes

| File | What it is |
| --- | --- |
| `2026-12-14-assessment.md` | Review of the bisimulation effort on 2026-12-14: verdict, lessons, the Lean proofs now in hand, the first box performance measurements, the prioritized laws (secrecy and one-vote integrity first), the `pooled` recording drift, and the ordered next steps for both tracks. |
| `2026-12-14-note-to-upstream.md` | The assessment written for n8allan and for publication: what the verb comparison found, the 15 laws now held and the 22 that remain, the model and its `T5` counterexample, the storage and courier measurements, the two defects the law tests found, and the one Quereus finding. |
