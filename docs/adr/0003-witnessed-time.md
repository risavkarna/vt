# ADR-0003: Witnessed time: timestamp authorities wherever the spec asks

**Status:** Proposed, 2026-12-10. From Risav's review comment ("original specs also called for
appropriate use of time stamp authorities where needed").

## Context

`doc/election.md` asks for TSA stamps in five places: revisions before the cut-off, key share release,
signed tree nodes, anomaly records (an early key disclosure proved early), and, by vt's vote
design, the edit window and polls close. The schema records `TimestampAuthorities` and
`NumberRequiredTSAs` on the network and the election, with "TODO: constraint" beside them. No check
reads them. Every deadline today is read from the writer's own `context.now`.

## Decision

1. A deadline is a **witness seal**: at least `NumberRequiredTSAs` stamps from TSAs that the
   immutable election record declares. The writer's clock never closes a window or proves a time.
2. The witnessed time of a seal is the need-th earliest stamp from distinct declared TSAs, so no
   single TSA can move it earlier.
3. The `TimestampAuthorities` constraint is written: a valid array of `{ url }`, and
   `NumberRequiredTSAs` at least 1 for an election that has deadlines.
4. Every replica checks the stamps (ADR-0002), not only the writer.

## Laws

E4, H5, T6. Tested with two TSA personas, one late and one silent.

## Open

Which TSA protocol: RFC 3161 responses, or signed stamps from TSAs that are election parties. The
vt starts with a test double behind one interface and leaves the choice to Risav.
