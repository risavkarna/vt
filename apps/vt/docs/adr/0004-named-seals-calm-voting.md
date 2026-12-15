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
