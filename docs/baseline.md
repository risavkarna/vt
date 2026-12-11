# Baseline (plan 0.1)

What upstream `vt` does at the pinned commit, recorded on 10 December 2026 by the build session, and
what CoSys `vt` carries so far. Upstream is `gotchoices/votetorrent`, branch `feat/VoterConnectNetwork`,
commit `a8b3835` ("test(harness): the Public page harness hands its edge node a NodeStorage").

## Building upstream

Upstream is cloned outside this repository and only read. Node 22.23.5, Yarn 4.7.0 through corepack.

```sh
git clone --depth 50 --branch feat/VoterConnectNetwork https://github.com/gotchoices/votetorrent <clone>
cd <clone>                                    # HEAD is a8b3835
corepack yarn workspaces focus @votetorrent/vote-cli p2p-probe-host
for p in vote-core vote-engine workflows vote-cli; do corepack yarn --cwd packages/$p build; done
```

Installing only the two workspaces `vt` needs leaves out the React Native apps. The install took
35 seconds, and the four builds 3, 6, 4 and 5 seconds. Point `VT_UPSTREAM` at `<clone>` for
`npm run diff:live -w vt`.

## What passed upstream

| Check | Result |
| --- | --- |
| The four builds, in order | pass, no errors |
| `vt selfcheck` | `SELFCHECK: PASS 8/8` |
| One daemon per role on a loopback relay | each boots in under a second and prints `VT-DAEMON-READY` |
| `verbs` on each role | 100 officer, 10 keyholder and 22 voter verbs, exactly the rows of `spec/verbs.md` |
| `readback`, an unknown verb, a bad flag, `stop`, a call after `stop` | answered; these answers are what vt is compared with |
| `vt run election` on a loopback relay, default timings | `SUMMARY PASS` after 1,432 s (about 24 minutes): 6 legs and 157 checks pass, none fail. One officer, two keyholders and three voters; three valid votes tallied 1 and 2, the same results on all six peers, a positive certification, and nothing found by the secret scan |

## What vt carries after track 0

- `vt <role> start`, `vt <role> verbs`, `readback` and `stop` for all three roles, bisimilar with
  upstream on four seeded scripts (`test/upstream/read-verbs.json`).
- The relay is vt's own, on 127.0.0.1 only (founder call V1, ADR-0000).
- `vt <role> start` does not take yet: `--colocate`, `--instruments`, `--max-peers`,
  `--ping-interval-ms` and `--ping-timeout-ms`, `--boot-timeout-ms`, `--max-runtime-ms`. It refuses
  them as `not-yet`.
- Not built: `vt run election`, `vt run workflows` and `vt selfcheck`, which are the rehearsal
  orchestrator rather than verbs, and the approval token flags, which arrive with the first
  approval-class verb.
