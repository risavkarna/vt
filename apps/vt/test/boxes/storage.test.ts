/**
 * The storage box conformance suite (ADR-0010 §4): every storage box passes it before it is wired
 * in. Today that is the in-process box, the SQLite box (plan 7.1) and the bridge's Quereus box (plan
 * 7.3, first slice). K3, that no write overwrites or deletes a record, is kept here for every box,
 * and a box that overwrites is shown failing it.
 */

import { LawFailure, PenLog, gen, readAsOf, type Gen, type Rec, type View } from '@cosys/meta';
import { describe, expect, test } from 'vitest';

import { openSqliteStorage } from '../../src/boxes/sqlite';
import { openQuereusStorage } from '../../src/bridge/quereus-storage';
import { STORAGE_OPS, memoryStorage, type StorageBox } from '../../src/boxes/storage';
import { forAllAsync, keeps } from '../support/law';

type Body = { readonly n: number };

const BOXES: readonly (readonly [string, () => StorageBox<Body> | Promise<StorageBox<Body>>])[] = [
  ['in-process', () => memoryStorage<Body>(() => 0)],
  // In memory, so each draw gets a fresh database; the file-backed box is `test/boxes/sqlite.test.ts`'s.
  ['SQLite', () => openSqliteStorage<Body>(':memory:', () => 0).box],
  // The bridge's first slice: Quereus, in its memory module (plan 7.3).
  ['Quereus (bridge)', async () => (await openQuereusStorage<Body>(() => 0)).box],
];

const CONCEPTS = ['ballot@1', 'vote@1', 'seal@1'] as const;

/** A record from a small pool of ids, so draws often name an id already held. */
const record: Gen<Rec<Body>> = (r) => ({
  id: `r${gen.int(0, 24)(r)}`,
  concept: gen.pick(CONCEPTS)(r),
  author: gen.pick(['k1', 'k2'])(r),
  stamp: gen.int(0, 20)(r),
  entity: `e${gen.int(0, 3)(r)}`,
  refs: gen.int(0, 3)(r) === 0 ? [{ role: 'supersedes', target: `r${gen.int(0, 24)(r)}` }] : [],
  body: { n: gen.int(0, 4)(r) },
});

/** Records with distinct ids: what a log can hold. */
const distinct = (records: readonly Rec<Body>[]): Rec<Body>[] => {
  const seen = new Set<string>();
  return records.filter((x) => !seen.has(x.id) && (seen.add(x.id), true));
};

const byConcept: View<Record<string, number>, Body> = {
  name: 'by-concept',
  of: (records) => {
    const out: Record<string, number> = {};
    for (const x of records) out[x.concept] = (out[x.concept] ?? 0) + x.body.n;
    return out;
  },
};

/** Every function a box offers, own or inherited. */
function operations(box: object): string[] {
  const names = new Set<string>();
  for (let o: object | null = box; o && o !== Object.prototype; o = Object.getPrototypeOf(o))
    for (const k of Object.getOwnPropertyNames(o))
      if (k !== 'constructor' && typeof (box as Record<string, unknown>)[k] === 'function')
        names.add(k);
  return [...names].sort();
}

const json = (x: unknown): string => JSON.stringify(x);

for (const [name, make] of BOXES) {
  describe(`storage box: ${name}`, () => {
    test('offers the storage operations and no others', async () => {
      expect(operations(await make())).toEqual([...STORAGE_OPS].sort());
    });

    test('append adds a record once; the same record again is held', async () => {
      const box = await make();
      const r = record(() => 0.5);
      expect(await box.append(r)).toBe('added');
      expect(await box.append({ ...r })).toBe('held');
      expect(await box.log()).toEqual([r]);
    });

    test('a different record under a held id is refused, and nothing changes', async () => {
      const box = await make();
      const r = record(() => 0.5);
      await box.append(r);
      const before = json(await box.log());
      expect(await box.append({ ...r, body: { n: r.body.n + 1 } })).toEqual({ refused: 'id-held' });
      expect(await box.append({ ...r, stamp: r.stamp + 1 })).toEqual({ refused: 'id-held' });
      expect(json(await box.log())).toBe(before);
    });

    test('the log and every view and as-of cut read as they do on a PenLog', async () => {
      await forAllAsync(
        'storage reads as a PenLog',
        (r) => ({ records: gen.array(record, 30)(r), t: gen.int(-1, 21)(r) }),
        async ({ records, t }) => {
          const box = await make();
          for (const x of records) await box.append(x);
          const log = PenLog.of(distinct(records));
          return (
            json(await box.log()) === json(log.records()) &&
            json(await box.log(t)) === json(log.asOf(t).records()) &&
            json(await box.view(byConcept)) === json(byConcept.of(log.records())) &&
            json(await box.view(byConcept, t)) === json(readAsOf(byConcept, log, t))
          );
        },
        { seed: 7, runs: 100 },
      );
    });

    test('a write through what a box returns, or to what it was given, never reaches what it holds', async () => {
      const box = await make();
      const r = record(() => 0.3);
      await box.append(r);
      const [read] = await box.log();
      // The in-process box hands out a copy; the SQLite box shares one frozen record among its
      // reads (2026-12-17), so this write throws there. Either way the box is unchanged.
      try {
        (read as { body: { n: number } }).body.n = 99;
      } catch (e) {
        expect(e).toBeInstanceOf(TypeError);
      }
      (r as { body: { n: number } }).body.n = 98;
      expect((await box.log())[0]?.body.n).not.toBe(99);
      expect((await box.log())[0]?.body.n).not.toBe(98);
    });

    test('a quarantined record is kept with its reason and read by no view', async () => {
      const box = await make();
      const r = record(() => 0.2);
      await box.quarantine(r, 'unvalidated');
      expect(await box.log()).toEqual([]);
      expect(await box.view(byConcept)).toEqual({});
      expect(await box.quarantined()).toEqual([{ record: r, reason: 'unvalidated', at: 0 }]);
    });

    keeps(
      'K3',
      `${name}: no write overwrites or deletes a record; the log and the quarantine only grow`,
      () => penOnly(make),
    );

    keeps(
      'C1',
      `${name}: a view is a fold of the log, and a box rebuilt from its log in any order reads the same`,
      async () => {
        await forAllAsync(
          'C1: state is a fold of the log',
          (r) => ({
            records: gen.array(record, 30)(r),
            t: gen.int(-1, 21)(r),
            turn: gen.int(0, 29)(r),
          }),
          async ({ records, t, turn }) => {
            const box = await make();
            for (const x of records) await box.append(x);
            const log = await box.log();
            // The view is the fold of the log, and of nothing else the box holds.
            if (json(await box.view(byConcept)) !== json(byConcept.of(log))) return false;
            // Rebuilt from its log alone, rotated and reversed, a fresh box reads the same.
            const rebuilt = await make();
            const k = log.length === 0 ? 0 : turn % log.length;
            for (const x of [...log.slice(k), ...log.slice(0, k)].reverse())
              await rebuilt.append(x);
            return (
              json(await rebuilt.log()) === json(log) &&
              json(await rebuilt.log(t)) === json(await box.log(t)) &&
              json(await rebuilt.view(byConcept)) === json(await box.view(byConcept)) &&
              json(await rebuilt.view(byConcept, t)) === json(await box.view(byConcept, t))
            );
          },
          { seed: 17, runs: 60 },
        );
      },
    );
  });
}

keeps(
  'G2',
  'the CoSys and bridge storage boxes give equal logs, views and as-of cuts for every seeded log',
  async () => {
    await forAllAsync(
      'G2: handler independence of the storage boxes',
      (r) => ({ records: gen.array(record, 30)(r), t: gen.int(-1, 21)(r) }),
      async ({ records, t }) => {
        const logs: string[] = [];
        for (const [, make] of BOXES) {
          const box = await make();
          for (const x of records) await box.append(x);
          logs.push(
            json(await box.log()),
            json(await box.log(t)),
            json(await box.view(byConcept)),
            json(await box.view(byConcept, t)),
          );
        }
        // Every box against the first: in-process, SQLite and Quereus agree on the same log.
        return logs.every((x, i) => i < 4 || x === logs[i % 4]);
      },
      { seed: 11, runs: 60 },
    );
  },
);

/** K3 over seeded runs of appends, repeats and quarantines; throws `LawFailure` with its seed. */
async function penOnly(make: () => StorageBox<Body> | Promise<StorageBox<Body>>): Promise<void> {
  type Step = { readonly op: 'append' | 'again' | 'quarantine'; readonly r: Rec<Body> };
  const step: Gen<Step> = (r) => ({
    op: gen.pick(['append', 'append', 'again', 'quarantine'] as const)(r),
    r: record(r),
  });
  await forAllAsync(
    'K3',
    gen.array(step, 40),
    async (steps) => {
      const box = await make();
      for (const s of steps) {
        const before = await box.log();
        const aside = await box.quarantined();
        if (s.op === 'quarantine') await box.quarantine(s.r, 'test');
        else if (s.op === 'again' && before.length > 0)
          await box.append(before[s.r.stamp % before.length] as Rec<Body>);
        else await box.append(s.r);
        const after = await box.log();
        const kept = new Map(after.map((x) => [x.id, json(x)]));
        // Every record held before is held after, unchanged.
        if (!before.every((x) => kept.get(x.id) === json(x))) return false;
        // The log grew by at most the one record, and only by appending.
        if (after.length - before.length > (s.op === 'quarantine' ? 0 : 1)) return false;
        // What was set aside stays set aside, in its place.
        const asideAfter = await box.quarantined();
        if (json(asideAfter.slice(0, aside.length)) !== json(aside)) return false;
      }
      return true;
    },
    { seed: 3, runs: 60 },
  );
}

describe('K3 catches a box that breaks it', () => {
  /** A box that lets a later record overwrite the one held under its id: what pen only forbids. */
  const pencil = (): StorageBox<Body> => {
    const byId = new Map<string, Rec<Body>>();
    const asLog = () => PenLog.of([...byId.values()]);
    return {
      append: async (r) => {
        const had = byId.has(r.id);
        byId.set(r.id, r);
        return had ? 'held' : 'added';
      },
      log: async (asOf) => (asOf === undefined ? asLog() : asLog().asOf(asOf)).records(),
      view: async (v, asOf) => v.of((asOf === undefined ? asLog() : asLog().asOf(asOf)).records()),
      quarantine: async () => {},
      quarantined: async () => [],
    };
  };

  test('an overwriting box fails K3, with its seed', async () => {
    await expect(penOnly(pencil)).rejects.toBeInstanceOf(LawFailure);
  });
});
