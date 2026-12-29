/**
 * The index behind `liveAssociations`: at every step of a log that grows one record at a time, in
 * any order, it gives what a pass over the whole log gives, and a vote's arrival does not rebuild it.
 */

import { PenLog, type Rec } from '@cosys/meta';
import fc from 'fast-check';
import { expect, test } from 'vitest';

import { ASSOCIATION, RETRACTION, VOTE_BLOCK_VOTER, key } from '../../src/concepts';
import { everDeviceOf, liveAssociations, liveAssociationsOf } from '../../src/election/registrant';
import { userIdOf } from '../../src/governance/found';
import { record } from '../../src/records';

const REGISTRANTS = ['r0', 'r1', 'r2'];

interface Step {
  readonly kind: 'device' | 'move' | 'remove' | 'vote';
  readonly who: number;
  readonly of: number;
}

/** The records of the steps: a move supersedes, and a removal retracts, an earlier association. */
function recordsOf(steps: readonly Step[]): Rec[] {
  const made: Rec[] = [];
  return steps.map((s, i) => {
    const earlier = made.length > 0 ? made[s.of % made.length] : undefined;
    const base = { author: 'o1', stamp: i, entity: `x/${i}` };
    if (s.kind === 'vote' || (s.kind === 'remove' && !earlier))
      return record({ ...base, concept: key(VOTE_BLOCK_VOTER), body: {} });
    if (s.kind === 'remove')
      return record({
        ...base,
        concept: key(RETRACTION),
        refs: [{ role: 'retracts', target: earlier!.id }],
        body: {},
      });
    const a = record({
      ...base,
      concept: key(ASSOCIATION),
      refs: s.kind === 'move' && earlier ? [{ role: 'supersedes', target: earlier.id }] : [],
      body: { registrant: REGISTRANTS[s.who]!, deviceKey: String(i).padStart(64, '0'), expiration: '' },
    });
    made.push(a);
    return a;
  });
}

/** The whole-log pass the index replaces. */
function scanned(log: PenLog): string[] {
  const gone = new Set(
    log
      .records()
      .flatMap((r) =>
        r.refs
          .filter(
            (x) =>
              (r.concept === key(RETRACTION) && x.role === 'retracts') ||
              (r.concept === key(ASSOCIATION) && x.role === 'supersedes'),
          )
          .map((x) => x.target),
      ),
  );
  return log
    .records()
    .filter((r) => r.concept === key(ASSOCIATION) && !gone.has(r.id))
    .map((r) => r.id);
}

const step = fc.record({
  kind: fc.constantFrom<Step['kind']>('device', 'move', 'remove', 'vote'),
  who: fc.nat(REGISTRANTS.length - 1),
  of: fc.nat(50),
});

test('the index gives what a whole-log pass gives, whatever order the records arrive in', () => {
  fc.assert(
    fc.property(
      fc.array(step, { maxLength: 40 }).chain((s) =>
        fc.record({
          steps: fc.constant(s),
          order: fc.shuffledSubarray(
            s.map((_, i) => i),
            { minLength: s.length },
          ),
        }),
      ),
      ({ steps, order }) => {
        const records = recordsOf(steps);
        const door = PenLog.editable();
        let fixed: PenLog = PenLog.empty();
        for (const i of order) {
          door.append(records[i]!);
          fixed = fixed.append(records[i]!);
          for (const log of [door, fixed]) {
            const want = scanned(log);
            const live = liveAssociations(log);
            expect(live.map((r) => r.id)).toEqual(want);
            for (const r of REGISTRANTS)
              expect(liveAssociationsOf(log, r)).toEqual(
                live.filter((a) => a.body.registrant === r),
              );
            // A removed or replaced device stays one its registrant once had, and no one else's.
            for (const a of records.filter((x) => x.concept === key(ASSOCIATION)))
              for (const r of REGISTRANTS) {
                const b = a.body as { registrant: string; deviceKey: string };
                expect(everDeviceOf(log, r, userIdOf(b.deviceKey))).toBe(
                  log.has(a.id) && b.registrant === r,
                );
              }
          }
        }
      },
    ),
    { seed: 20261228, numRuns: 200 },
  );
});

test('a vote leaves the index as it was', () => {
  const [a, b, v] = recordsOf([
    { kind: 'device', who: 0, of: 0 },
    { kind: 'device', who: 1, of: 0 },
    { kind: 'vote', who: 0, of: 0 },
  ]);
  const log = PenLog.editable([a!, b!]);
  const before = liveAssociations(log);
  log.append(v!);
  expect(liveAssociations(log)).toBe(before);
});
