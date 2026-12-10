# ADR-0005: The vote under time-based MACER: private drafts, a witnessed close, cast together

**Status:** Proposed, 2026-12-10. From Risav's definitions of that day.

## Context

Risav, 10 December 2026: "Vote is defined as the last vote in the vote time window. Saved in an
append only struct/graph during the window. And as an immutable final version (also recordable in a
blockchain or any durable immutable store)." Refined the same day: "Last vote should be a privately
held concept. Not something that goes all the way to the block formation step. This is held till
before. Votetorrent works much better if all votes are actually cast together by every one at one
time and counted together with everyone participating in the economy."

Today the pool agent (`packages/vote-engine/src/pool/pool-agent.ts`) forms pools continuously: when
full, after 20 s of quiet, or 60 s before close. A vote is final once its block commits.

## Decision

1. **Private drafts.** A voter's versions of a vote live append-only on the voter's own devices. A
   change is a strike-out: a new version that names the version it strikes. Nothing is erased.
   Strike-outs are unlimited while the window is open: capped by time, never by count.
2. **Witnessed close.** The private window closes by a witness seal (ADR-0003). At the close, the
   latest version that no counted version strikes is the voter's final vote. A version stamped after
   the close changes nothing.
3. **Only the final vote leaves the device.** No draft and no strike-out reaches a pool, a block or
   another party. The final vote is a fresh record that names no draft.
4. **Cast together.** Every voter casts in one common casting period. The pool agent forms pools only
   in that period, from the whole electorate at once. This widens each voter's anonymity set and
   removes any advantage of voting early or late.
5. **Counted together.** Everyone in the network takes part in counting. Because one final vote per
   voter is ever cast, the tally needs no rule for superseded votes and no nullifier tags.
6. **Anchored.** The hash of the sealed final set may be published to a blockchain or any durable
   immutable store. The anchor is evidence; the election's own log stays the record.
7. **One data model across time.** "Open", "final" and "struck" are views of the records, the seals
   and the witnessed time, never stored flags.

## Laws

E3, T2 to T9. `docs/spec/time-based-vote.md` has the state machine; `docs/spec/lean/VoteTime.lean` has the
statements to prove.

## Open

- Does a voter's private window close at one election-wide time, or at the start of the casting
  period? vt assumes one witnessed time, just before the casting period opens.
- What a voter's device does if it is offline for the whole casting period.
