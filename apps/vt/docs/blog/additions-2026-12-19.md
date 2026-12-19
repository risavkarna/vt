<!-- Paste the section below before "## Conclusion" on risav.dev/vt. -->

## The same waits in the canonical vt CLI (19 December 2026)

My inspirions team is bringing these fixes to the canonical vt CLI. To set its waits beside mine, I ran the canonical CLI on the same laptop with its own election runner, `vt run election`, on its own loopback relay. It ran from the team's `perf/vt-lessons` branch, which carries their 16 December speedups. A voter's join wait runs from its join call to its being associated and eligible. A vote runs from its cast to its send's answer, with the voter's daemon already online. Each figure is the median over the election's voters, with the range beside it.

| Voters | Canonical join | Canonical vote |
| ---: | ---: | ---: |
| 3 | 26.6 s (21.4 to 26.9 s) | 20.6 s (20.4 to 20.7 s) |
| 6 | 66.0 s (14.6 to 87.7 s) | 23.8 s (23.7 to 24.1 s) |

On the risav.dev vt CLI on the same laptop, a join took 0.42 to 0.47 s from 1 voter to 4,096, and a vote 2.0 s at 128 registered voters and 2.1 s at 1,024. That vote time includes starting the voter's daemon.

Between 3 and 6 voters, each voter added about 13 s to a canonical join and about 1 s to a canonical vote. A straight line through those two sizes reaches about five months to join and twelve days to vote at a million voters. Two sizes make a thin base for a line that long, so those two figures show the direction more than the size. The runner takes at most nine voters.

![Median wait to join and to vote, 1 to 1,000,000 voters: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI measured from 1 to 4,096, each extended as a dashed line](img/vt-waits-canon.png)

I also ran the canonical CLI through relay.sereus.org, which is about 280 ms from this laptop. Its keyholders took 94 and 121 s to join, against about 3 s on the local relay, and creating the election took 205 s against 3.4 s. The three voters' joins were refused after six to seven minutes, each voter failing to catch up from the other peers within the runner's time limits, so the election missed its voting window. A 1 MiB transfer between two of my own nodes through the same relay arrived whole, so the relay carries the data. What costs is the round trip: every write that waits for agreement pays the distance to the relay several times. A phone far from its relay pays the same.

<!-- And this paragraph at the end of the Conclusion: -->

On the same laptop the canonical vt CLI made a voter wait 26.6 s to join and 20.6 s to vote at 3 voters, and 66.0 s and 23.8 s at 6; the fixes in this post are the ones my inspirions team is carrying across.

<!-- A second section, after the one above and before "## Conclusion": -->

## Voting at 4,096 and 8,192 voters (19 December 2026)

I ran the same voting test at 4,096 and 8,192 registered voters on a quiet laptop. The voters register and go offline. When voting opens, they come back four at a time for each of four officers, cast and send. At 4,096 voters every vote was sent, none needed a second try, and the median wait was 2.3 s; by window the 95th percentile ran from 3.3 to 8.5 s, and the longest wait was 14.6 s. At 8,192 I stopped the run after 5,121 votes so the canonical CLI's nine-voter run could go first. Over those votes the median wait was 4.6 s and the longest 51 s, and none failed.

| Registered voters | Median wait to vote |
| ---: | ---: |
| 128 | 2.0 s |
| 1,024 | 2.1 s |
| 4,096 | 2.3 s |
| 8,192 (first 5,121 votes) | 4.6 s |

The wait stayed flat up to 4,096 voters and then grew, so something in voting grows with the votes already cast. A straight line through these four sizes gives a voter at a million about five minutes. A straight line through the canonical CLI's two sizes gives twelve days. Joining held its shape: the officers took in all 8,192 voters at a steady 0.16 to 0.18 s each, eight joins at a time.

![Median wait to join and to vote, 1 to 1,000,000 voters: the canonical vt CLI measured at 3 and 6 voters, the risav.dev vt CLI's joins from 1 to 4,096 and its votes from 128 to 8,192, each extended as a dashed straight line](img/vt-waits-8192.png)

<!-- And this paragraph at the end of the Conclusion, after the one above: -->

At a million voters, straight lines through what I measured give a voter about 3 s to join and five minutes to vote on the risav.dev vt CLI, against five months and twelve days on the canonical vt CLI.

<!-- A third section, after the two above and before "## Conclusion": -->

## What changed in the code, the protocol and the schema (19 December 2026)

I wrote up every change behind these numbers for my inspirions team, who are carrying them into the canonical vt CLI: [What changed in the risav.dev vt CLI: code, protocol and schema](https://github.com/risavkarna/vt/blob/main/apps/vt/docs/blog/vt-changes-2026-12-19.pdf). In the code, each whole-log read on a join's path works from an index kept up to date as records arrive, and signatures are checked on Node's OpenSSL. On the wire, each peer receives what its own views read, a join's answer carries a count and digest the joiner checks, and every officer takes intake for the voters it admits. Three record shapes changed: the registrant, the cadre's member file and the voter code. No SQL table changed, and every record goes through the door as before.

<!-- And this line at the end of the References: -->

- Code, protocol and schema changes (19 Dec 2026): `vt-changes-2026-12-19.pdf`.
