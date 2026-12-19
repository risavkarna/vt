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
