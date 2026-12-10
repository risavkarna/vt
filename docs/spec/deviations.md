# Deviation register

Where CoSys `vt` (C) fixes or improves VoteTorrent's core specs, so it may differ from upstream `vt`
(U). The bisimulation (ADR-0009) holds modulo exactly these rows. Upstream commit: `a8b3835`.

| # | Deviation | Kind | ADR | Verbs touched | The checker compares instead |
| --- | --- | --- | --- | --- | --- |
| X1 | Pen only: no stored row is updated or deleted; transitions and removals are records | fix | 0001 | none observable | the views only; stored shapes are not compared |
| X2 | Every replica validates what it receives; bad rows are quarantined | fix | 0002 | reads after a raw replicated row | C never shows a row U's readers would drop; C also lists it under quarantine |
| X3 | Deadlines are witness seals from the declared TSAs, never the writer's clock | fix | 0003 | `revise-election`, `release-window`, `keyholder release`, `voter send` near a deadline; added: `tsa stamp`, served by the TSA doubles | inside the witnessed margin C may answer `waiting for witnesses` where U proceeds |
| X4 | Roll final and result are quorum seals | improvement | 0004 | `publish`, `results`, `certify-election`, registration verbs after the roll closes; added: `officer roll-final` | C answers `pending` until the officer quorum signs where U publishes on one signature |
| X5 | Private drafts, a witnessed close, one common casting period | improvement | 0005 | `voter cast`, `voter send`, `voter receipt`, `results`; added: `voter drafts`, `officer anchor` | `cast` may repeat and each repeat strikes the last draft; `send` is refused outside the casting period; only the final vote is ever sent |
| X6 | Electoral and cryptographic metatypes; CBOR signatures | improvement | 0006 | `export-founding-bundle`, `import-founding-bundle`, `inspect-founding-bundle` | bundles are not exchanged between U and C; each side's own round trip is checked |
| X7 | Agents draft, people sign | improvement | 0007 | reserved verbs called with an agent key | C refuses; U has no agent keys, so the script runs this only against C |
| X8 | Cadre and strand verbs map to CoSys equivalents on the default stack, and reach real cadres and strands on the bridge (ADR-0010) | presentation | 0000, 0010 | `owners`, `add-owner`, `remove-owner`, `owner-key`, `sync-status`, `peer-sync`, `readback` | mapping per verb, written when each verb is built; until then the row says `open` |

Registration schema separation is not a deviation: C follows it when upstream lands it.
