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

E3, T2 to T9. `spec/time-based-vote.md` has the state machine; `spec/lean/VoteTime.lean` has the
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

## Amendment, 2026-12-28: witnessed in time, and sent means held

*Context.* A review by the Sereus team, checked against the code, found that a vote block with too
few witness stamps was counted by the time its own writer gave it, so a block arriving after the
close could still change a result. It also found that `send` answered `sent` when no officer had the
vote, that only a block's first voter uploaded it, and that one member who never consented, or who
was already counted, left up to fifteen others uncounted without telling them.

*Decision (founder, 2026-12-28).*

1. **A block counts only when enough declared TSAs stamped it before the close** (law E4). There is
   no fallback to the writer's time. An officer's TSA stamps a block once every voter in it has
   consented, about 100 ms after the last part arrives, and on its one-second poll. A block's
   witnessed time is therefore the time it was whole.
2. **A vote sent in time and not witnessed in time does not count.** So a voter is told two things.
   `sent` means an officer said it holds the block and this voter's consent. `counted` says whether
   the block counts as things stand.
3. **Every member carries the block.** The first voter signs it and hands it to the others before
   any of them consents. Each member stores and sends the block with its own consent. A member
   without the signed block does not consent.
4. **A lost block sends its voters back to the pool.** If a consent is still missing 30 seconds after
   the block formed, or a voter in it was counted elsewhere, `send` pools again. The vote is sealed
   afresh with a new nonce, because the same sealed text in two blocks would link it to the voters
   the blocks share (law F2). The former leaves out voters the officer says are counted already, and
   no member consents beside one.
5. **A vote no officer holds is `not-sent` with the reason `undelivered`.** Running `send` again asks
   the officer first and offers it what it lacks, whatever the courier said before. It signs nothing
   new unless the earlier block cannot count.
6. **A record signed by a device that was ever the voter's is admitted.** Which consents count is read
   from the whole log: a device removed before the block was witnessed does not count, one removed
   after it does. The order in which a consent and a removal arrive no longer matters. A record from a
   device with no association held waits, and no view reads it.

If an incomplete block becomes whole later, it counts only when none of its voters was counted in a
block witnessed before it, so nobody is counted twice.

*What stays open.* A member who joins pools and never consents still costs the others 30 seconds and
a consent prompt each time. Nothing here identifies or excludes that member. The officer that answers
`counted` can answer falsely, so the answer is a report and not a proof; the proof is the sealed list
(ADR-0004) and the TSA stamps, which a voter receives with its block.

Any peer that can reach the officer can ask `counted`, so it can learn whether a registrant it can
name has voted. Which option was chosen stays hidden. Who voted was already readable by any member
that audits or recounts, since a block names its voters; the question makes it answerable while
voting is open and without a recount. Asking only with a signed pool membership would close that, and
is not built.

*Rejected.* Counting the block's own time when no stamp is there: the writer picks it. Dropping only
the duplicate voter from a block: a block does not say which vote is whose, by design. Letting the
officer write the block: it would hold each voter beside each vote.

## Amendment, 2026-12-29: members no longer receive who sent which vote

The former handed every member the full list, each sealed vote beside its registrant. The keyholders'
released shares reach every voter for the count (law F8), and with them any sealed vote opens, so
each member of a pool could read the others' votes by name. That broke law F2.

This was vt's own mistake. Upstream's former sends a formed block whose votes and voters are already
sorted apart (`formPoolBlock` in `vote-engine/src/pool/pool-block.ts`, read at 1de1de6), and the
amendment of 2026-12-12 above misread it.

- **The former now hands out the formation**: the block's votes and its voters, each sorted on its
  own, with the user that writes the block and its stamp (`src/election/pool.ts` `Formation`). It is
  what the block says and nothing more.
- **A member checks it before it consents** (`formationHolds`): its own vote and registrant are in
  it, no vote or voter is there twice, both lists are sorted, and the first voter's device is the
  author when that voter is the member itself. A formation whose lists are not sorted is refused.
- **Every sealed vote on a ballot has one length.** A sealed vote was as long as its answer, so anyone
  holding a block could tell the answers apart by length while voting was still open, and by name
  where a whole pool answered alike. Votes are now filled to the ballot's longest answer before they
  are sealed (`widestVote` in `src/election/ballots.ts`).
- **What stays open: the former still sees the pairs**, as upstream's does. It gathers them to build
  the block, so one member of each pool can still read the others' votes by name after the count.
  Hiding them from the former too needs a different exchange, such as a mix among the members or by
  the officers, and is not decided.
- **Two formations of nearly the same voters can still tell.** When a pool breaks up and pools again
  without one voter, a member that saw both lists of votes can open both after the count, and the
  difference is that voter's vote. Sealing afresh does not hide it.
- **The wire changed.** A daemon from before this amendment and one from after it do not pool
  together: the member refuses the other's formation and presents again until voting closes.

## Amendment, 2026-12-29 (second): pools also form while voters keep arriving

The quiet rule alone never closes a pool while voters keep arriving sooner than the quiet window. In a
simulation with the default 10 s window and a voter every 5 s, nobody's vote was sent until the last
voter had come, a median wait of about 17 minutes. If they came until voting closed, no vote was sent.

- **A pool also forms without a pause**, once nineteen keys are present (`POOL_FULL`, a largest pool
  and a smallest one), or once at least three have been for three quiet windows
  (`POOL_HOLD_WINDOWS`, 30 s by default). The second rule is for voters who arrive steadily but
  slowly: at one every 9 s, sixteen take more than two minutes to gather.
- **Such a pool leaves the newest three waiting.** If they are the last to come, the quiet rule pools
  them. Closing at sixteen instead would leave a seventeenth voter with nobody to pool with.
- **The quiet window a key asks for counts up to 60 s**, the longest `send` allows. Before, one key
  asking for more held up everyone on the topic.

What it costs: voters who arrive slowly but steadily now pool in smaller groups, three or four at one
every 9 s, where a larger pool hides a vote better. That is the size the quiet rule already gives
voters who arrive just more slowly than the window.

Rejected: closing at sixteen only, which leaves voters at one every 9 s waiting up to about two
minutes, and counting the longest wait from the first voter alone, which would make a pool of three
the moment a third arrived.

## Amendment, 2026-12-30: an officer judges only what is new

*Context.* The wait to vote grew as votes were cast (`docs/review/2026-12-30-voting-wait-traced.md`).
To answer whether a vote counts, an officer's peer read every block, consent, stamp and device it held,
and reused the answer for five times as long as the reading took. To find the blocks to stamp it read
them all again, and then the whole log once for each stamp it wrote.

- **The officer keeps an index of the blocks** (`src/election/block-index.ts`). A new record is judged
  with the blocks it can change: those it names, and those that share a voter with them, directly or
  through others. `judgeBlocks` in `src/election/countable.ts` stays the definition, and results are
  still counted by it. A law test compares the two after every batch, with records in any order.
- **An answer is never reused.** `vote` and `counted` are answered over everything the officer holds
  when it is asked.
- **An officer does not send a record back to the peer that sent it**, and its safety net for parties
  that receive every record checks 256 held records at a time, where it checked and sorted them all.

What counts does not change, nor does anything on the wire.
