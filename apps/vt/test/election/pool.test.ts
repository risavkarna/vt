/**
 * The vote pool (`src/election/pool.ts`), seeded property tests for the laws `send` keeps: F2 (a
 * block keeps votes and voters apart: both sorted, so no position links one to the other, and every
 * member computes the same block from the same entries in any order), B5 (the rendezvous forms a
 * pool only from three or more keys, after a quiet window or a bounded wait while keys keep arriving,
 * never holds a key in two pools, and a mailbox is emptied when its owner takes it) and F3 (as many votes as voters).
 */

import fc from 'fast-check';
import { expect, test } from 'vitest';

import { POOL_MAX, POOL_MIN } from '../../src/election/count';
import {
  POOL_FULL,
  POOL_HOLD_WINDOWS,
  POOL_QUIET_MS_DEFAULT,
  POOL_QUIET_MS_MAX,
  Rendezvous,
  blockRecord,
  consentRecord,
  type Presence,
} from '../../src/election/pool';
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

test('B5: a pool forms from three keys, after a pause, a full topic or a hold, each key once', () => {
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
        const joins: number[] = [];
        // Each key presents once, then everyone keeps polling.
        names.forEach((k, i) => {
          now += gaps[i % gaps.length] ?? 0;
          joins.push(now);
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
          pools.set(p.pool.id, p.pool.members);
          // No pool forms sooner than one of the three rules allows.
          const at = p.pool.at;
          const before = joins.filter((j) => j <= at);
          const pause = at - before.at(-1)! >= quietMs;
          const full = before.length >= POOL_FULL;
          const held = at - joins[POOL_MIN - 1]! >= POOL_HOLD_WINDOWS * quietMs;
          expect(pause || full || held).toBe(true);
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

/** Keys that arrive one every `gapMs` and poll every second until pooled: each one's wait and pool. */
function arrivals(keys: number, gapMs: number, quietMs: number) {
  let now = 0;
  const r = new Rendezvous(() => now);
  const joined = new Map<string, number>();
  const waits: number[] = [];
  const pools = new Map<string, readonly string[]>();
  const end = keys * gapMs + 10 * quietMs;
  for (let next = 0; now <= end; now += 250) {
    for (; next < keys && next * gapMs <= now; next++) joined.set(`k${next}`, now);
    for (const [k, since] of joined) {
      if ((now - since) % 1000 !== 0) continue;
      const p = r.presence('t', k, quietMs);
      if (p.state !== 'formed') continue;
      expect(p.pool.members).toContain(k);
      pools.set(p.pool.id, p.pool.members);
      waits.push(now - since);
      joined.delete(k);
    }
  }
  return { waits: waits.sort((x, y) => x - y), pools: [...pools.values()], left: joined.size };
}

test('B5: pools form while keys keep arriving, at any pace, and nobody is left without one', () => {
  fc.assert(
    fc.property(
      fc.integer({ min: POOL_MIN, max: 120 }),
      // Always sooner than the quiet window, so the topic pauses only after the last key.
      fc.integer({ min: 50, max: POOL_QUIET_MS_DEFAULT - 1000 }),
      (keys, gapMs) => {
        const { waits, pools, left } = arrivals(keys, gapMs, POOL_QUIET_MS_DEFAULT);
        expect(left).toBe(0);
        const all = pools.flat();
        expect(all.length).toBe(keys);
        expect(new Set(all).size).toBe(keys);
        for (const p of pools) {
          expect(p.length).toBeGreaterThanOrEqual(POOL_MIN);
          expect(p.length).toBeLessThanOrEqual(POOL_MAX);
        }
        // At worst a key is the first of three, is among the newest when a pool goes, and waits out
        // the next hold: two holds, less than two windows for the first three, and the polling.
        expect(waits.at(-1)).toBeLessThanOrEqual(
          (2 * POOL_HOLD_WINDOWS + 2) * POOL_QUIET_MS_DEFAULT + 2000,
        );
      },
    ),
    { seed: SEED, numRuns: 100 },
  );
});

test('B5: seventeen keys at once pool evenly after the pause; a full topic does not wait', () => {
  const present = (n: number) => {
    let now = 0;
    const r = new Rendezvous(() => now);
    const names = Array.from({ length: n }, (_, i) => `k${i}`);
    const poll = () => names.map((k) => r.presence('t', k, 1000));
    const pooled = (ps: readonly Presence[]) =>
      [...new Map(ps.flatMap((p) => (p.state === 'formed' ? [[p.pool.id, p.pool]] : [])) as never)]
        .map(([, p]) => (p as { members: readonly string[] }).members.length)
        .sort((x, y) => x - y);
    poll();
    const before = pooled(poll());
    now += 1000;
    poll();
    return [before, pooled(poll())];
  };
  expect(present(POOL_MAX + 1)).toEqual([[], [8, 9]]);
  expect(present(POOL_FULL)).toEqual([[POOL_MAX], [POOL_MIN, POOL_MAX]]);
});

test('B5: one key asking for an endless quiet window holds the others up for 60 s at most', () => {
  let now = 0;
  const r = new Rendezvous(() => now);
  const poll = () =>
    ['a', 'b', 'c'].map((k) => r.presence('t', k, k === 'a' ? 1e15 : 1000).state);
  poll();
  for (; now < POOL_QUIET_MS_MAX; now += 1000) expect(poll()).not.toContain('formed');
  poll();
  expect(poll()).toEqual(['formed', 'formed', 'formed']);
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
