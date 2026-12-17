/**
 * Law T7: one concept covers open and sealed states. State is a function of the records, the seals
 * and the witnessed time, never a stored flag.
 *
 * Four checks, on the whole-election scenario run through the verbs:
 *
 * - **No stored flag.** No record any party holds carries an open, closed, sealed or final field.
 *   The two `status` fields vt stores are signed acts, not states: a registrant's lifecycle version
 *   (an officer suspends or revokes, as a new version superseding the last) and an officer's step on
 *   an association request. Both are read as the latest act, which is again a function of records.
 * - **Same records, same state.** Every party, holding the same records, reads the same results,
 *   roll and seal; and a log assembled from those records in reverse reads the same. A voter reads
 *   after its results read's fetch of the counted records, as the verb does.
 * - **No reader's clock.** The state reads the same whatever the reader's clock says.
 * - **Open to sealed by adding.** The drafts close and the result seals by adding stamps and
 *   signatures. No record is rewritten on the way: each earlier log is a subset of the later one.
 */

import { readFileSync } from 'node:fs';

import { PenLog, type Rec } from '@cosys/meta';
import { expect, vi } from 'vitest';

import { ASSOCIATION_DECISION, REGISTRANT, key } from '../../src/concepts';
import { result, signResult, tally } from '../../src/election/count';
import { finalRoll } from '../../src/election/registration';
import { resultsOf } from '../../src/election/results';
import { VoterDevice } from '../../src/election/vote';
import { stamp } from '../../src/election/witness';
import { run, type Script } from '../../src/script/script';
import { World } from '../../src/world';
import { keeps } from '../support/law';
import { EID, ELECTION, wholeElection } from '../support/election';

const script = JSON.parse(
  readFileSync(new URL('../../scenarios/full-election.json', import.meta.url), 'utf8'),
) as Script;

/** Fields that would store an open or sealed state in a record. */
const STATE_FIELDS = [
  'open',
  'closed',
  'sealed',
  'final',
  'isOpen',
  'isClosed',
  'isSealed',
  'isFinal',
  'state',
  'phase',
];
/** The signed acts that carry a `status`: each is an officer's decision, read as the latest act. */
const SIGNED_ACTS = new Set([key(REGISTRANT), key(ASSOCIATION_DECISION)]);

const scenario = (async () => {
  const w = new World(script.parties);
  await run(script, w);
  return w;
})();

const electionIds = (log: PenLog): string[] => [
  ...new Set(
    log
      .records()
      .map((r) => (r.body as { election?: unknown } | null)?.election)
      .filter((x): x is string => typeof x === 'string'),
  ),
];

keeps('T7', 'no record a party holds stores an open, closed, sealed or final state', async () => {
  const w = await scenario;
  let seen = 0;
  for (const name of w.names()) {
    for (const r of (await w.log(name)).records()) {
      const body = r.body as Record<string, unknown> | null;
      if (!body || typeof body !== 'object') continue;
      seen++;
      for (const f of STATE_FIELDS) expect(f in body, `${r.concept} stores ${f}`).toBe(false);
      if ('status' in body)
        expect(SIGNED_ACTS.has(r.concept), `${r.concept} stores status`).toBe(true);
    }
  }
  expect(seen).toBeGreaterThan(0);
});

keeps('T7', 'every party, and every order of the same records, reads the same state', async () => {
  const w = await scenario;
  const states: string[] = [];
  for (const name of w.names()) {
    // A voter holds its own counted records only (interest sets, voter blocks); its results read
    // fetches the rest first, so each party reads after that fetch, holding the same records.
    for (const id of electionIds(await w.log(name))) await w.fetchCount(name, id);
    const log = await w.log(name);
    const reversed = PenLog.of<unknown>([...log.records()].reverse());
    for (const l of [log, reversed])
      states.push(JSON.stringify(electionIds(l).map((id) => resultsOf(l, id))));
  }
  expect(new Set(states).size).toBe(1);
  expect(states[0]).toContain('tallied');
});

keeps('T7', 'the state reads the same whatever the reader’s clock says', () => {
  const log = wholeElection({ va: 'asha', vb: 'bimal', vc: 'asha' });
  const read = (): string => {
    const roll = finalRoll(log, ELECTION, EID) as readonly string[];
    return JSON.stringify([roll, result(log, ELECTION, EID, roll), resultsOf(log, EID)]);
  };
  vi.useFakeTimers();
  try {
    vi.setSystemTime(0);
    const early = read();
    vi.setSystemTime(Date.UTC(2099, 0, 1));
    expect(read()).toBe(early);
  } finally {
    vi.useRealTimers();
  }
});

keeps('T7', 'open becomes sealed by adding stamps and signatures, rewriting nothing', () => {
  const subset = (a: PenLog, b: PenLog): boolean => {
    const later = new Map(b.records().map((r) => [r.id, JSON.stringify(r)]));
    return a.records().every((r: Rec) => later.get(r.id) === JSON.stringify(r));
  };

  // The drafts: open, then sealed by two declared stamps.
  const d = new VoterDevice('va', ELECTION, EID);
  d.draft('chair', 'asha', 11);
  const open = PenLog.of<unknown>([stamp('t1', EID, 'drafts_close', 20)]);
  const closed = open.append(stamp('t2', EID, 'drafts_close', 20));
  expect(d.observe(open)).toBe(false);
  expect(d.observe(closed)).toBe(true);
  expect(subset(open, closed)).toBe(true);

  // The result: open before the close, pending, then sealed by officers' signatures.
  const whole = wholeElection({ va: 'asha', vb: 'bimal', vc: 'asha' });
  const roll = finalRoll(whole, ELECTION, EID) as readonly string[];
  const before = PenLog.of(
    whole.records().filter((r) => !(r.body as { event?: string })?.event?.startsWith('polls')),
  );
  expect(result(before, ELECTION, EID, roll).status).toBe('open');
  const t = tally(whole, ELECTION, EID, roll);
  if (!t) throw new Error('the fixture did not count');
  const one = whole.append(signResult('o1', ELECTION, EID, t, 31));
  const two = one.append(signResult('o2', ELECTION, EID, t, 31));
  expect(result(whole, ELECTION, EID, roll).status).toBe('pending');
  expect(result(two, ELECTION, EID, roll).status).toBe('sealed');
  expect(subset(before, whole) && subset(whole, one) && subset(one, two)).toBe(true);
});
