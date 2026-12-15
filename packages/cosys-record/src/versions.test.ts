import { describe, expect, it } from 'vitest';

import { assertLossless, assertRoutesAgree, fc, routesUpTo } from './testing/lens-laws';
import { TOMBSTONE_V2 } from './tombstone-lens';
import {
  currentVersion,
  downgradeTo,
  lensGraph,
  readVersions,
  registerLens,
  registerMigration,
  routeBetween,
  upgradeToCurrent,
  versionOf,
  type Payload,
} from './versions';

/** Payload versions and their migration pairs (ADR-02 §4 as amended; PLAN M30-5). */
registerMigration({
  kind: 'test:thing',
  to: 2,
  upgrade: (p) => ({ ...p, v: 2, colour: 'none' }),
  downgrade: ({ v: _v, colour: _c, ...p }) => p,
  loses: ['colour'],
});
registerMigration({
  kind: 'test:thing',
  to: 3,
  upgrade: (p) => ({ ...p, v: 3 }),
  downgrade: (p) => ({ ...p, v: 2 }),
  loses: [],
});

describe('payload versions', () => {
  it('reads an unversioned payload as version 1, and counts a kind’s pairs', () => {
    expect(versionOf({})).toBe(1);
    expect(versionOf({ v: 3 })).toBe(3);
    expect(currentVersion('test:thing')).toBe(3);
    expect(currentVersion('test:unchanged')).toBe(1);
    expect(readVersions()['test:thing']).toBe(3);
  });

  it('upgrades through every pair, and downgrades back to what it was', () => {
    const v1 = { name: 'a' };
    const v3 = upgradeToCurrent('test:thing', v1);
    expect(v3).toEqual({ name: 'a', v: 3, colour: 'none' });
    expect(downgradeTo('test:thing', v3, 1)).toEqual(v1);
    expect(downgradeTo('test:thing', v3, 2)).toEqual({ name: 'a', v: 2, colour: 'none' });
  });

  it('cannot bring down a version newer than it knows, and refuses a pair out of order', () => {
    expect(downgradeTo('test:thing', { v: 9 }, 1)).toBeNull();
    expect(() =>
      registerMigration({
        kind: 'test:other',
        to: 3,
        upgrade: (p) => p,
        downgrade: (p) => p,
        loses: [],
      }),
    ).toThrow(/next version is 2/);
  });
});

/** Versions as a graph (ADR-37 §12 as amended 2026-11-28, rule L3, call S2; PLAN M64-1). */
describe('the version graph', () => {
  // A diamond: 1 → 2 → 4 and 1 → 3 → 4, where both routes add the same two fields.
  const add = (field: string, v: number) => (p: Payload) => ({ ...p, v, [field]: true });
  const drop = (field: string, v: number) => (p: Payload) => {
    const { [field]: _gone, ...rest } = p;
    return v === 1 ? (({ v: _v, ...r }) => r)(rest) : { ...rest, v };
  };
  registerLens({
    kind: 'test:diamond',
    from: 1,
    to: 2,
    upgrade: add('a', 2),
    downgrade: drop('a', 1),
    loses: [],
  });
  registerLens({
    kind: 'test:diamond',
    from: 2,
    to: 4,
    upgrade: add('b', 4),
    downgrade: drop('b', 2),
    loses: [],
  });
  registerLens({
    kind: 'test:diamond',
    from: 1,
    to: 3,
    upgrade: add('b', 3),
    downgrade: drop('b', 1),
    loses: [],
  });
  registerLens({
    kind: 'test:diamond',
    from: 3,
    to: 4,
    upgrade: add('a', 4),
    downgrade: (p) => {
      const { a: _a, ...rest } = p;
      return { ...rest, v: 3 };
    },
    loses: [],
  });

  it('takes the newest version over every edge, and routes by the shortest path', () => {
    expect(currentVersion('test:diamond')).toBe(4);
    expect(routeBetween('test:diamond', 1, 4)).toHaveLength(2);
    expect(routeBetween('test:diamond', 2, 3)).toHaveLength(2);
    expect(routeBetween('test:diamond', 1, 9)).toBeNull();
    expect(upgradeToCurrent('test:diamond', { x: 1 })).toEqual({ x: 1, v: 4, a: true, b: true });
    expect(downgradeTo('test:diamond', { x: 1, v: 4, a: true, b: true }, 1)).toEqual({ x: 1 });
  });

  it('holds two routes between the same versions to the same payload', () => {
    const compared = assertRoutesAgree('test:diamond', [
      { x: 1 },
      { x: 2, v: 4, a: true, b: true },
    ]);
    expect(compared).toBeGreaterThan(0);
    expect(routesUpTo(lensGraph().get('test:diamond')!, 1, 4, 4)).toHaveLength(2);
  });

  it('finds two routes that disagree', () => {
    registerLens({
      kind: 'test:skew',
      from: 1,
      to: 2,
      upgrade: add('a', 2),
      downgrade: drop('a', 1),
      loses: [],
    });
    registerLens({
      kind: 'test:skew',
      from: 1,
      to: 3,
      upgrade: add('z', 3),
      downgrade: drop('z', 1),
      loses: [],
    });
    registerLens({
      kind: 'test:skew',
      from: 2,
      to: 3,
      upgrade: add('a', 3),
      downgrade: drop('a', 2),
      loses: [],
    });
    expect(() => assertRoutesAgree('test:skew', [{ x: 1 }])).toThrow(/disagree/);
  });

  it('refuses a second lens between the same two versions, and a lens from a version to itself', () => {
    expect(() =>
      registerLens({
        kind: 'test:diamond',
        from: 2,
        to: 1,
        upgrade: (p) => p,
        downgrade: (p) => p,
        loses: [],
      }),
    ).toThrow(/already has a lens/);
    expect(() =>
      registerLens({
        kind: 'test:loop',
        from: 2,
        to: 2,
        upgrade: (p) => p,
        downgrade: (p) => p,
        loses: [],
      }),
    ).toThrow(/joins two versions/);
  });

  it('keeps registerMigration as the edge from to - 1', () => {
    const edges = lensGraph().get('test:thing')!;
    expect(edges.map((e) => [e.from, e.to])).toEqual([
      [1, 2],
      [2, 3],
    ]);
  });
});

/** `tombstone`'s lens under the lossless laws, still unregistered (ADR-37 §12; PLAN M56-8, M64-1). */
describe('the tombstone lens', () => {
  const ulid = fc.stringMatching(/^[0-9A-HJKMNP-TV-Z]{26}$/);
  const iso = fc
    .date({
      min: new Date('2000-01-01T00:00:00Z'),
      max: new Date('2100-01-01T00:00:00Z'),
      noInvalidDate: true,
    })
    .map((d) => d.toISOString());
  const v1: fc.Arbitrary<Payload> = fc.record(
    {
      targetId: ulid,
      targetKind: fc.string({ minLength: 1, maxLength: 20 }),
      targetOccurredAt: iso,
    },
    { requiredKeys: ['targetId', 'targetKind'] },
  );

  it('passes both round trips on the tombstones version 1 can name', () => {
    assertLossless(
      TOMBSTONE_V2,
      v1,
      v1.map((p) => TOMBSTONE_V2.upgrade(p)),
    );
    expect(lensGraph().has('tombstone')).toBe(false);
  });
});
