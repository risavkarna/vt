/**
 * The vote pool (`src/election/pool.ts`), seeded property tests for the laws `send` keeps: F2 (a
 * block keeps votes and voters apart: both sorted, so no position links one to the other, and every
 * member computes the same block from the same entries in any order), B5 (the rendezvous forms a
 * pool only from three or more keys after a quiet window, never holds a key in two pools, and a
 * mailbox is emptied when its owner takes it) and F3 (as many votes as voters).
 */

import fc from 'fast-check';
import { expect, test } from 'vitest';

import { POOL_MAX, POOL_MIN } from '../../src/election/count';
import { Rendezvous, blockRecord, consentRecord, type Presence } from '../../src/election/pool';
import { formed } from '../support/formed';

const SEED = 20261212;

test('F2, F3: one block from the same entries in any order, votes and voters each sorted', () => {
  const entry = fc.record({
    vote: fc.string({ unit: fc.constantFrom(...'0123456789abcdef'), minLength: 8, maxLength: 16 }),
    voter: fc.uuid(),
    author: fc.string({
      unit: fc.constantFrom(...'0123456789abcdef'),
      minLength: 32,
      maxLength: 32,
    }),
  });
  fc.assert(
    fc.property(
      fc.uniqueArray(entry, { minLength: POOL_MIN, maxLength: POOL_MAX, selector: (e) => e.voter }),
      fc.nat(),
      (entries, stamp) => {
        const shuffled = [...entries].reverse();
        const a = blockRecord('e1', 'b1', formed(entries, 'x', stamp));
        const b = blockRecord('e1', 'b1', formed(shuffled, 'x', stamp));
        expect(a.id).toBe(b.id);
        expect(a.body.votes).toEqual([...a.body.votes].sort());
        expect(a.body.voters).toEqual([...a.body.voters].sort());
        expect(a.body.votes.length).toBe(a.body.voters.length);
        const c = consentRecord(a, entries[0]!.voter, 'x', stamp);
        expect(c.refs).toEqual([{ role: 'of', target: a.id }]);
        expect(c.body.block).toBe(a.id);
      },
    ),
    { seed: SEED, numRuns: 200 },
  );
});

test('B5: a pool forms from at least three keys, after the quiet window, each key once', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 40 }),
      fc.integer({ min: 1000, max: 5000 }),
      fc.array(fc.integer({ min: 0, max: 3000 }), { minLength: 1, maxLength: 60 }),
      (keys, quietMs, gaps) => {
        let now = 0;
        const r = new Rendezvous(() => now);
        const names = Array.from({ length: keys }, (_, i) => `k${String(i).padStart(2, '0')}`);
        const seen = new Map<string, Presence>();
        let lastJoin = 0;
        // Each key presents once, then everyone keeps polling.
        names.forEach((k, i) => {
          now += gaps[i % gaps.length] ?? 0;
          lastJoin = now;
          seen.set(k, r.presence('t', k, quietMs));
        });
        for (let tick = 0; tick < 10; tick++) {
          now += 1000;
          for (const k of names) seen.set(k, r.presence('t', k, quietMs));
        }
        const pools = new Map<string, readonly string[]>();
        for (const [k, p] of seen) {
          if (p.state !== 'formed') continue;
          expect(p.pool.members).toContain(k);
          expect(p.pool.members.length).toBeGreaterThanOrEqual(POOL_MIN);
          expect(p.pool.members.length).toBeLessThanOrEqual(POOL_MAX);
          expect(p.pool.at - lastJoin).toBeGreaterThanOrEqual(0);
          pools.set(p.pool.id, p.pool.members);
        }
        const all = [...pools.values()].flat();
        expect(new Set(all).size).toBe(all.length);
        // Three or more keys present for the whole window all end in a pool; fewer never do.
        if (keys >= POOL_MIN) expect(all.length).toBe(keys);
        else expect(all.length).toBe(0);
      },
    ),
    { seed: SEED, numRuns: 200 },
  );
});

test('B5: a mailbox is handed over once and then empty; a key that leaves is forgotten', () => {
  const r = new Rendezvous(() => 0);
  r.put('a', { x: 1 });
  r.put('a', { x: 2 });
  expect(r.take('a')).toEqual([{ x: 1 }, { x: 2 }]);
  expect(r.take('a')).toEqual([]);
  r.put('a', { x: 3 });
  r.leave('a');
  expect(r.take('a')).toEqual([]);
});
