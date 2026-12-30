# ADR-0004: Named seals for every step that depends on an absence (CALM voting)

**Status:** Proposed, 2026-12-10. From the MACER reading's seal table and the composition doc's CALM
voting architecture.

## Context

By CALM, a step that only adds runs without coordination, and a step that decides something did not
happen needs a seal. Nine VoteTorrent steps decide an absence. Five already use a seal of a known
shape: officer threshold signing (`AdminSigning`, `OfficerSignature`, `AdminSignature` under
`Admin.ThresholdPolicies`), and the election key that needs every keyholder. Four rest on the
writer's clock or on the strand's commit, which an Optimystic cluster majority approves (four nodes
by default). That majority is not a named set of parties.

## Decision

Every absence step names its `seal_rule`: quorum of named parties, witness, or lease. Voting has four
seals:

| Seal | The absence it decides | Rule |
| --- | --- | --- |
| Roll final | No more registrations count for this election | quorum of officers under the registration scope, at a witnessed time |
| Once per ballot | No second vote of a registrant on a ballot counts | by construction: only the final version is ever cast (ADR-0005) |
| Polls closed | No vote counts after the close | witness (ADR-0003) |
| Result | No other tally root for this revision | quorum of officers under `mel`, the same session as certification |

Key share release waits for the polls-closed seal in the keyholder's own log, not for its clock.
Everything downstream of a seal reads it as positive data, so it is monotone again.

## Laws

E1 to E7, F6, H5.

## Rejected

- **Keep the cluster majority for once-per-ballot.** The cluster is chosen by block placement, not by
  the election, so no voter or officer can name who decided.

## Amendment, 2026-12-28: the result seal lists what it counted

*Context.* A result seal named a root. Each peer recomputed that root from the blocks it held, so a
block arriving after the seal gave another root and a sealed result read as pending again.

*Decision (founder, 2026-12-28).* `RESULT_SEAL` carries `blocks`, the ids of the blocks that count,
and `removals`, the ids of the device removals the officers took into account. The root covers the
counts and the block list. Once a quorum of officers has signed one list, every peer counts that list
and nothing else, so no record that arrives later moves the result. A peer still checks each listed
block for itself: every consent, the witnessed time, and no voter twice. Officers therefore cannot
seal a bad block into the count; a peer that finds one gets another root and reports the mismatch.

Two different lists that each have a quorum are a conflict. The result is then pending on every peer,
since nothing in the records says which came first. `publish` refuses to sign a second list over a
sealed one. It also no longer stops because another officer signed: where the election needs two
officers, the second one's signature is what seals it.

*Limits.* The courier carries records up to 256 KB, so one seal lists about 3,500 blocks: some 56,000
votes with full blocks, and about 10,000 when every block holds three. A larger election needs the
list split over several records under one signed root, which is not built. An officer can leave a
valid block off the list. That is visible, because the voter holds the block and its stamps, but the
code does not raise it.

*Rejected.* Sealing only the root: that is what moved. Refusing blocks after the seal at the door:
peers that see the seal and the block in different orders would hold different logs.
