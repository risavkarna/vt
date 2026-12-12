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

## Amendment, 2026-12-12: the pool the daemons run

Upstream's `send` pools through the authority's rendezvous with sealed envelopes and a former who
collects consent signatures (`vote-engine/src/pool/pool-agent.ts`, `pool-envelope.ts`). vt's
daemons pool the same way, in their own code (`src/election/pool.ts`, `src/pool-wire.ts`,
`src/verbs/send.ts`), so `send` answers as upstream does:

- **The rendezvous is the officer's peer the voter joined through.** It sees throwaway pool keys, a
  topic per ballot and envelopes sealed to a pool key, and nothing else. Its messages travel over
  the courier as messages of no concept: no store keeps them and replication never hands them on.
- **A pool forms on the quiet rule.** Once a ballot's topic has held at least three keys and gained
  none for the quiet window (upstream's `--pool-quiet-ms`, default 10 s), the rendezvous groups them,
  at most sixteen to a pool. Pools form only while voting is open, which keeps decision 4: pools form
  inside the casting period, from whoever is present.
- **The former is the pool's first key.** Each member seals to it its vote, already sealed to the
  election key, with its registrant. The former hands every member the full list.
- **The block is the first voter's.** Records are signed by their author, so the member whose
  registrant sorts first writes the `VOTE_BLOCK` (`count.ts` `BlockBody`), and every member signs a
  `VOTE_BLOCK_VOTER` of it with its device key: upstream's consent signature, one prompt a block. A
  block counts only once every voter it names has consented.
- **A voter signs as its device.** A live association adds its device key to every peer's directory,
  under the user id the key names, so the block and the consents validate at every party.

Rejected: letting the rendezvous write the block (it would hold the voter for each vote), and
letting the former sign the block for all (a record carries one author's signature).
