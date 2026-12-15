import { describe, expect, it } from 'vitest';

import {
  PenLog,
  closedAt,
  commutes,
  conceptKey,
  draftLeak,
  forAll,
  gen,
  isLossy,
  live,
  publishFinal,
  roundTrips,
  sameView,
  strikeRefusal,
  translateLog,
  versions,
  windowOpen,
  type Close,
  type Concept,
  type Rec,
  type Translation,
  type View,
} from './index';
import { logGen, recordGen } from './testing';

const ballot: Concept = {
  name: 'ballot',
  version: 1,
  metatype: 'organisational',
  archetype: 'categorical',
  window: { witnessesNeeded: 2, witnesses: ['tsa-a', 'tsa-b', 'tsa-c'] },
  privateDrafts: true,
  roles: ['strikes'],
};
const KEY = conceptKey(ballot);

const v = (
  id: string,
  stamp: number,
  body: string,
  strikes?: string,
  author = 'ana',
): Rec<string> => ({
  id,
  concept: KEY,
  author,
  stamp,
  entity: 'poll-1',
  refs: strikes ? [{ role: 'strikes', target: strikes }] : [],
  body,
});

const closeAt = (cut: string[], ...times: [string, number][]): Close => ({
  attestations: times.map(([by, at]) => ({ by, at })),
  cut,
});

describe('time: one data model across time (ADR-37 §15)', () => {
  const v1 = v('v1', 1, 'yes');
  const v2 = v('v2', 2, 'no', 'v1');
  const v3 = v('v3', 3, 'abstain', 'v2');

  it('a strike-out names one earlier version of the same entity, author and concept', () => {
    const log = PenLog.of([v1, v2]);
    expect(strikeRefusal(v2, (id) => log.get(id))).toBeNull();
    expect(strikeRefusal(v('x', 0, 'no', 'v1'), (id) => log.get(id))).toMatch(/later version/);
    expect(strikeRefusal(v('x', 5, 'no', 'v9'), (id) => log.get(id))).toMatch(/not held/);
    expect(strikeRefusal(v('x', 5, 'no', 'v1', 'bina'), (id) => log.get(id))).toMatch(
      /another party/,
    );
    const two: Rec = { ...v2, id: 'two', refs: [...v2.refs, { role: 'strikes', target: 'v2' }] };
    expect(strikeRefusal(two, (id) => log.get(id))).toMatch(/names one/);
  });

  it('a malformed strike-out is not a version at all', () => {
    const log = PenLog.of([v1, v2, v('stray', 4, 'no', 'v1', 'bina')]);
    expect(versions(log, KEY, 'poll-1').map((r) => r.id)).toEqual(['v1', 'v2']);
  });

  it('while the window is open the live version is the latest one standing', () => {
    expect(live(PenLog.of([v1]), ballot, KEY, 'poll-1')?.body).toBe('yes');
    expect(live(PenLog.of([v1, v2]), ballot, KEY, 'poll-1')?.body).toBe('no');
    expect(live(PenLog.of([v1, v2, v3]), ballot, KEY, 'poll-1')?.body).toBe('abstain');
    expect(windowOpen(ballot)).toBe(true);
  });

  it('the window closes only by enough declared witnesses, at the need-th earliest time', () => {
    expect(closedAt(ballot, closeAt(['v1'], ['tsa-a', 10]))).toBeNull();
    expect(closedAt(ballot, closeAt(['v1'], ['tsa-a', 10], ['mallory', 1]))).toBeNull();
    expect(closedAt(ballot, closeAt(['v1'], ['tsa-a', 10], ['tsa-b', 12], ['tsa-c', 11]))).toBe(11);
    const noWindow: Concept = { ...ballot, window: undefined } as unknown as Concept;
    expect(closedAt(noWindow, closeAt(['v1'], ['tsa-a', 1], ['tsa-b', 1]))).toBeNull();
  });

  it('after the close only the cut counts: a later version, however stamped, changes nothing', () => {
    const close = closeAt(['v1', 'v2'], ['tsa-a', 10], ['tsa-b', 10]);
    const late = v('late', 3, 'abstain', 'v2');
    const log = PenLog.of([v1, v2, late]);
    expect(windowOpen(ballot, close)).toBe(false);
    expect(live(log, ballot, KEY, 'poll-1', close)?.id).toBe('v2');
  });

  it('law: once sealed, the live version is stable under any further writes', () => {
    const close = closeAt(['v1', 'v2'], ['tsa-a', 10], ['tsa-b', 10]);
    const base = PenLog.of([v1, v2]);
    const extra = gen.array((r) => {
      const stamp = gen.int(0, 6)(r);
      const body = gen.pick(['yes', 'no', 'abstain'])(r);
      const strikes = gen.pick([undefined, 'v1', 'v2'])(r);
      return v(`x${stamp}${body}${strikes ?? ''}`, stamp, body, strikes);
    }, 5);
    forAll('live is stable after the seal', extra, (more) => {
      const after = base.appendAll(more);
      return live(after, ballot, KEY, 'poll-1', close)?.id === 'v2';
    });
  });

  it('law: the live version does not depend on delivery order', () => {
    const g = gen.array((r) => {
      const stamp = gen.int(1, 4)(r);
      const body = gen.pick(['yes', 'no'])(r);
      const prev =
        stamp > 1 ? gen.pick([undefined, `s${stamp - 1}yes`, `s${stamp - 1}no`])(r) : undefined;
      return v(`s${stamp}${body}${prev ? `-${prev}` : ''}`, stamp, body, prev);
    }, 6);
    forAll('live is order free', g, (recs) => {
      const a = live(PenLog.of(recs), ballot, KEY, 'poll-1')?.id ?? null;
      const b = live(PenLog.of([...recs].reverse()), ballot, KEY, 'poll-1')?.id ?? null;
      return a === b;
    });
  });

  it('the final version is published only after the close, as a fresh record naming no draft', () => {
    const log = PenLog.of([v1, v2]);
    const idOf = (r: Omit<Rec<string>, 'id'>) => `final/${r.author}/${r.entity}/${r.body}`;
    expect(
      publishFinal(log, ballot, KEY, 'poll-1', closeAt(['v1', 'v2'], ['tsa-a', 10]), idOf),
    ).toBeNull();
    const out = publishFinal(
      log,
      ballot,
      KEY,
      'poll-1',
      closeAt(['v1', 'v2'], ['tsa-a', 10], ['tsa-b', 10]),
      idOf,
    );
    expect(out).toMatchObject({ id: 'final/ana/poll-1/no', body: 'no', refs: [] });
  });

  it('a shared log that carries a draft is caught', () => {
    const final = { ...v2, id: 'f', refs: [] };
    expect(draftLeak(PenLog.of([final]), KEY)).toBeNull();
    expect(draftLeak(PenLog.of([v2]), KEY)).toMatch(/names a draft/);
    expect(draftLeak(PenLog.of([v1, { ...v2, id: 'f2', refs: [] }]), KEY)).toMatch(/two versions/);
  });
});

describe('nat: translations commute with views (ADR-41 §5)', () => {
  type Reading = number;
  const reading = recordGen('reading@1', gen.int(0, 3));
  const readings = logGen(reading);

  const toCelsius: Translation<Reading, Reading> = {
    name: 'scale by ten',
    concepts: { 'reading@1': 'measure@1' },
    body: (_c, b) => b * 10,
  };
  const withBack: Translation<Reading, Reading> = {
    ...toCelsius,
    back: { name: 'back', concepts: { 'measure@1': 'reading@1' }, body: (_c, b) => b / 10 },
  };
  const total = (concept: string): View<number, Reading> => ({
    name: `total of ${concept}`,
    of: (records) => records.filter((r) => r.concept === concept).reduce((s, r) => s + r.body, 0),
  });

  it('a translation without a back-map is lossy; one with it round-trips', () => {
    expect(isLossy(toCelsius)).toBe(true);
    expect(isLossy(withBack)).toBe(false);
    forAll('round trip', readings, (log) => roundTrips(withBack, log));
    expect(roundTrips(toCelsius, PenLog.of([]))).toBe(false);
  });

  it('law: total then scale equals scale then total', () => {
    forAll('naturality of the total', readings, (log) =>
      commutes(toCelsius, total('reading@1'), total('measure@1'), (x) => x * 10, log),
    );
  });

  it('a translation that breaks the view is caught with a counterexample', () => {
    const clipped: Translation<Reading, Reading> = {
      ...toCelsius,
      body: (_c, b) => Math.min(b, 2) * 10,
    };
    expect(() =>
      forAll('clipped', readings, (log) =>
        commutes(clipped, total('reading@1'), total('measure@1'), (x) => x * 10, log),
      ),
    ).toThrow(/clipped/);
  });

  it('translating a log keeps ids, drops unmapped concepts and maps roles', () => {
    const r1: Rec<number> = {
      id: 'a',
      concept: 'reading@1',
      author: 'ana',
      stamp: 1,
      entity: 'e1',
      refs: [],
      body: 2,
    };
    const r2: Rec<number> = {
      id: 'b',
      concept: 'other@1',
      author: 'ana',
      stamp: 2,
      entity: 'e1',
      refs: [{ role: 'subject', target: 'a' }],
      body: 1,
    };
    const out = translateLog({ ...toCelsius, role: (x) => `t:${x}` }, PenLog.of([r1, r2]));
    expect(out.records().map((r) => [r.id, r.concept, r.body])).toEqual([['a', 'measure@1', 20]]);
  });

  it('two handlers of one theory agree on every log (handler independence)', () => {
    const viaReduce = total('reading@1');
    const viaLoop: View<number, Reading> = {
      name: 'loop',
      of: (records) => {
        let s = 0;
        for (const r of records) if (r.concept === 'reading@1') s += r.body;
        return s;
      },
    };
    forAll('same view', readings, (log) => sameView(viaReduce, viaLoop, log));
  });
});
