# Retrospect: the bridge daemon could not register a voter (15 December 2026)

*Why this exists: every gap on our side gets a retrospect and a plan, in the open, before the
work moves on. This one surfaced while timing the three CLIs for
`docs/review/2026-12-15-benchmarks.md`: gotchoices `vt` and CoSys `vt` on the default stack each
completed a full election measured today, and the bridge stack did not. Two gaps, found one
after the other, both ours.*

## What the numbers said

- gotchoices `vt run election` on its loopback relay (10 December baseline, reported):
  1,432 s, `SUMMARY PASS`, 157 checks.
- CoSys `vt`, default stack, the `pooled` script through process daemons (measured today):
  671.8 s wall, 99 steps, completes. Only the script's own probe refusals fail.
- CoSys `vt`, bridge stack, the same `pooled` script (attempted today, re-run after the fixes
  below): 673.8 s wall, 99 steps, completes, with exactly the default stack's failed steps
  (16 to 20, 62 to 65, 82 to 84, the script's own probes). The wall is 2.0 s behind the default
  stack's, on a script whose later timeline pause alone floors both runs at about 670 s; the
  per-step cost difference between the stacks shows in-process (1.38 s against 0.83 s median
  `run()` time for the 66-step script), not in a wall both sides spend waiting for the same
  election clock.

## Gap 1: a bridge daemon could not found a network

`found` refused `bad-arg relays` at step 1. A founding lists the founding daemon's relay
addresses in the network record, and the bridge branch of the daemon supplied none, because no
relay is dialed on that stack. The refusal is correct about the record; the daemon was wrong to
supply an empty list. Fixed the same day: the libp2p courier exposes its own listen address,
and a bridge daemon lists it at founding. Peers still find each other through the stack
directory; the listed address is the node's own reachable contact, which is announced there.

## Gap 2: registration deposits stranded in the voter's process

After gap 1, founding, mint, join and DKG all passed on the bridge stack. Registration did not:
each voter's `registration_request` and `association_request` reached the officer and were
quarantined as `unknown author`, the officer's `peer-sync` imported 0, and approve,
read-decision and cast cascaded into refusals. The bench was stopped at step 65.

The chain, from the officer's store in the bench scratch: quarantine held exactly two records
per voter (the registration and association requests), all `unknown author <voter device id>`.
No user or user-key record for any voter existed in the officer's store, or in the voter's.

That last fact is by design. A voter never writes its own `user` or `user_key` record. Its
ceremony requests carry its device key in the body, travel by courier **deposit** into the
officer party's mailbox, and the officer's `peer-sync` collects them, learns the key from the
request body, and only then can the records validate. Deposit, not send, is the load-bearing
path for the whole registration ceremony, in both directions (the officer deposits decisions
back the same way).

The bridge courier broke that path quietly. Its default mailboxes were in-memory, per courier
instance. A daemon process holds one instance, so a voter's deposit landed in the voter's own
memory under the officer's name, and the officer's `collect()` read a different, empty memory.
The live-sent copies the replicator also pushes did reach the officer, but the arrival door
quarantined them: the officer cannot know the voter's key until `peer-sync` collects the
deposited request that carries it. So the records arrived and were refused, and the copies that
would have been accepted never moved.

Why nothing caught it:

- The courier conformance suite passes the libp2p courier one shared in-memory `Mailboxes` for
  every party in the process. Shared-by-construction is exactly the property production daemon
  processes do not have, so the suite proved deposit semantics for a topology nobody runs.
- The three-way differential runs the bridge stack in process, over the memory hub's shared
  mailboxes. The process-level bridge differential has never run; it sits behind the X8 bridge
  note in the selection rules.
- The `pooled` script had never been run whole on `VT_STACK=bridge`. Today's bench was the
  first run, and it was run for timing, not as a correctness gate.
- `stacks.ts` documented the limit honestly ("mailboxes are shared only within a process"),
  but classified it as a slice limit like restart durability. It was not cosmetic: it broke a
  verb-visible flow, which means the two stacks were not bisimilar for every verb that deposits
  (register, stage-association, answer-challenge, and the officer's decision notices). A limit
  that changes verb outcomes is a correctness gap, and the plan now says so where it states
  limits (plan 7.5 note, ADR-0010 amendment).

## The fix

`FileMailboxes` (`src/bridge/stacks.ts`): mailboxes as files in the stack directory the bridge
daemons already share. One file per record in the party's box directory, named by the SHA-256
of its wire form, written atomically (temporary file, then rename, 0600 in a 0700 tree).
Deposit waits on disk for the collecting party, online or not, as it does in the relay courier's
central mailbox and in CouchDB on the default stack. Collect reads exactly the files it found
and deletes those, so a deposit landing meanwhile stays for the next collection. The limits are
every courier's (`MAILBOX_BYTES` per box, `MAILBOXES` boxes holding anything), and the same
record deposited twice is kept once while two records claiming one id stay apart. A caller that
hands the bridge courier its own mailboxes keeps responsibility for sharing them; the daemon
hands in none and gets the file-backed store.

## Verification

- `test/bridge/file-mailboxes.test.ts`: two bridge couriers over one directory, each with its
  own store instance and nothing shared in memory. Deposits made before the collecting party
  joins are collected by it afterwards, in canonical order; duplicates collapse; two records
  claiming one id both arrive. This test fails on the pre-fix default.
- Smoke, bridge stack: the `pooled` script through voter 1's read-decision. `peer-sync`
  imports 2, approve and read-decision pass; the only failures are the script's DKG probes
  (steps 16 to 20), which fail the same way on the default stack.
- Full bench, bridge stack: 673.768 s wall over 99 steps, failed steps 16 to 20, 62 to 65 and
  82 to 84 only, the same set as the default stack's 671.770 s run. All three voters register,
  are approved, cast, pool, and read the same tallied result; certification passes.
- Courier conformance and bridge fence suites re-run green (see the commit).

## Plan, from the gaps

Recorded in `docs/plan.md` under 7.4 and 7.5, and in ADR-0010's amendment of today:

1. **Process-level bridge differential (7.5).** Run the seeded scripts through process daemons
   with `VT_STACK=bridge` against the recording, under the current selection rule (no restarted
   label, no pause scripts). The in-process three-way run cannot see cross-process courier
   behaviour; this bench found two cross-process gaps in one afternoon. `pooled` joins the
   bridge smoke set on a regular run, not only for timing.
2. **Conformance must not share by construction (7.4).** Add a libp2p network to
   `test/boxes/courier.test.ts` whose parties each get a separate mailbox instance over one
   shared directory, so K2 covers cross-process deposit inside the suite that future couriers
   must pass. A suite that shares the thing under test proves nothing about sharing.
3. **Audit every courier's mailbox default (7.4).** The iroh courier's standalone default is
   also in-memory per instance; today only tests use it, always behind the shared CouchDB
   store, and no daemon path selects it. Before any daemon wires iroh, its mailboxes must be a
   shared store, with a test that deposits across instances. The rule, stated once: a courier
   whose mailboxes a caller must share to be correct says so in its opening, and its daemon
   opening passes a shared store or a file-backed one.
4. **Ceremony requests should not travel twice (7.5, with the differential).** The replicator's
   live push sends registration and association requests to the officer, which quarantines them
   `unknown author` on every stack, before `peer-sync` imports the deposited copies. Harmless
   today because the deposited copy is authoritative, but it fills quarantine with expected
   noise and marks the records handed. Decide with the differential work: either the replicator
   leaves ceremony requests to the deposit path, or the officer's arrival door learns the key
   from the request body as `peer-sync` does. Success measure: zero registration quarantines in
   a bridge `pooled` run.
5. **Mailbox files are transport state (7.4).** Party boxes of departed parties linger until
   collected or the box count limit refuses new ones. That matches the in-memory rule, but on
   disk it deserves one line in the runbook when the bridge stack leaves the test posture:
   whose directory, backed up or not, cleaned when. Interim only: when Optimystic mailboxes
   land (7.4 rest), they sit behind the same `MailboxStore` interface and this store retires.
6. **Classify limits by verb visibility (7.5).** Any stated slice limit gets one more sentence:
   which verbs, if any, answer differently because of it. Cosmetic limits (link form in
   readback) and correctness limits (deposit sharing) were filed alike; they are not alike.
