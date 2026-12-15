/**
 * The condenser (MA's COND) on a vote log and a set of readings, and the UDM step's deferral.
 */
import { describe, expect, it } from 'vitest';

import {
  latestMerge,
  needsSeal,
  isJoin,
  sumMerge,
  unionMerge,
  type Merge,
  type Stamped,
} from './archetype';
import {
  cond,
  condenseApart,
  type Condenser,
  condenserCoordinationFree,
  coordination,
} from './cond';
import { KERNEL, releases, stepOutcome, type Operation } from './effect';
import { condenserLaws, gen, type Gen } from './laws';
import { PenLog } from './log';
import type { Archetype, Rec } from './macer';
import { read } from './model';
import { AUTHORS, ENTITIES, STAMPS } from './testing';

type Body = { readonly choice: string } | { readonly kind: 'reading' };

const voteOrReading: Gen<Rec<Body>> = (r) => {
  const vote = r() < 0.5;
  const body: Body = vote ? { choice: gen.pick(['yes', 'no', 'abstain'])(r) } : { kind: 'reading' };
  const concept = vote ? 'vote@1' : 'reading@1';
  const author = gen.pick(AUTHORS)(r);
  const entity = gen.pick(ENTITIES)(r);
  const stamp = gen.pick(STAMPS)(r);
  return {
    id: `${concept}/${author}/${entity}/${stamp}/${JSON.stringify(body)}`,
    concept,
    author,
    stamp,
    entity,
    refs: [],
    body,
  };
};
const logs: Gen<PenLog<Body>> = (r) => PenLog.of(gen.array(voteOrReading, 10)(r));

/** Pointwise latest by stamp: a join of maps, as the latest vote per voter is. */
type Latest = ReadonlyMap<string, Stamped<string>>;
const latestPerVoter: Merge<Latest> = {
  empty: new Map(),
  combine: (a, b) => {
    const m = latestMerge<string>();
    const out = new Map(a);
    for (const [k, v] of b) out.set(k, m.combine(out.get(k) ?? null, v) ?? v);
    return out;
  },
  commutative: true,
  idempotent: true,
  equals: (a, b) =>
    JSON.stringify([...a].sort(([x], [y]) => (x < y ? -1 : 1))) ===
    JSON.stringify([...b].sort(([x], [y]) => (x < y ? -1 : 1))),
};
/** Stamped votes whose id names their content, as a record id does. */
const stampedGen: Gen<Latest> = (r) => {
  const out = new Map<string, Stamped<string>>();
  for (const [voter, v] of gen.array((q) => {
    const value = gen.pick(['yes', 'no'])(q);
    const stamp = gen.pick(STAMPS)(q);
    return [gen.pick(AUTHORS)(q), { stamp, id: `${stamp}/${value}`, value }] as const;
  }, 3)(r))
    out.set(voter, latestMerge<string>().combine(out.get(voter) ?? null, v) ?? v);
  return out;
};

/** vt's tally shape: each voter's latest vote counts (law E3's "one counted vote per registrant"). */
const latestVotes = cond<Latest, Body>('latest vote per voter', latestPerVoter, (r) =>
  r.concept === 'vote@1' && 'choice' in r.body
    ? new Map([[r.author, { stamp: r.stamp, id: r.id, value: r.body.choice }]])
    : new Map(),
);

/** A record set's count, as a clinic counts readings: a sum, so each record counts once. */
const readings = cond<number, Body>('readings', sumMerge, (r) =>
  r.concept === 'reading@1' ? 1 : 0,
);

/** Who wrote first: depends on order, so it waits for a seal. */
const firstWins: Merge<string | null> = {
  empty: null,
  combine: (a, b) => a ?? b,
  commutative: false,
  idempotent: true,
};
const firstAuthor = cond<string | null, Body>('first author', firstWins, (r) => r.author);

describe('the condenser', () => {
  it('reads its coordination off the merge', () => {
    expect(coordination(latestVotes)).toBe('free');
    expect(coordination(readings)).toBe('once');
    expect(coordination(firstAuthor)).toBe('sealed');
  });

  it('a join is free: order, repeats and splits do not matter', () => {
    expect(() => condenserLaws(latestVotes, stampedGen, logs, { runs: 300 })).not.toThrow();
  });

  it('a sum counts each record once: on a log, on deliveries deduplicated by id, on a split', () => {
    expect(() => condenserLaws(readings, gen.int(0, 5), logs, { runs: 300 })).not.toThrow();
  });

  it('a sum condensed apart without dropping shared records would count them twice', () => {
    const one = PenLog.of([voteOrReading(() => 0.9)]);
    expect(read(readings, one)).toBe(1);
    expect(condenseApart(readings, one, one)).toBe(1);
    expect(readings.merge.combine(read(readings, one), read(readings, one))).toBe(2);
  });

  it('an order-dependent merge keeps only the merge laws and waits for a seal', () => {
    expect(() => condenserLaws(firstAuthor, gen.pick([null, 'ana', 'bina']), logs)).not.toThrow();
    expect(condenserCoordinationFree(firstAuthor)).toBe(false);
  });

  it("agrees with the archetype's seal rule (ADR-37 §3)", () => {
    const union = cond<ReadonlySet<string>, Body>(
      'authors',
      unionMerge<string>(),
      (r) => new Set([r.author]),
    );
    const check = <A>(c: Condenser<A, Body>, archetype: Archetype) =>
      condenserCoordinationFree(c) ===
      (!needsSeal(archetype, { operationIsJoin: isJoin(c.merge) }) || coordination(c) === 'once');
    expect(check(union, 'algebraic')).toBe(true);
    expect(check(latestVotes, 'algebraic')).toBe(true);
    expect(check(readings, 'monoidal')).toBe(true);
    expect(check(firstAuthor, 'algebraic')).toBe(true);
  });
});

describe('the UDM step: i → r | e | d', () => {
  const opNamed = (name: string): Operation => {
    const o = KERNEL.find((x) => x.name === name);
    if (!o) throw new Error(name);
    return o;
  };
  const rec: Rec = {
    id: 'r1',
    concept: 'note@1',
    author: 'ana',
    stamp: 1,
    entity: 'e1',
    refs: [],
    body: {},
  };

  it('an operation with no seal writes its effect now', () => {
    expect(stepOutcome(opNamed('emit'), 'r1', () => [rec])).toEqual({
      kind: 'effect',
      records: [rec],
    });
  });

  it('an operation with a seal defers, naming the seal and what it waits on, and emits nothing yet', () => {
    let emitted = false;
    const out = stepOutcome(opNamed('vote'), 'ballot-1', () => ((emitted = true), [rec]));
    expect(out).toEqual({
      kind: 'deferral',
      deferral: { op: 'vote', seal: 'witness', awaits: 'ballot-1' },
    });
    expect(emitted).toBe(false);
  });

  it('only a seal of its kind about its subject releases a deferral', () => {
    const d = { op: 'prescribe', seal: 'quorum' as const, awaits: 'rx-7' };
    expect(releases(d, [])).toBe(false);
    expect(releases(d, [{ seal: 'witness', subject: 'rx-7' }])).toBe(false);
    expect(releases(d, [{ seal: 'quorum', subject: 'rx-8' }])).toBe(false);
    expect(releases(d, [{ seal: 'quorum', subject: 'rx-7' }])).toBe(true);
  });

  it('every sealed kernel operation defers and every unsealed one does not', () => {
    for (const o of KERNEL)
      expect(stepOutcome(o, 's', () => []).kind).toBe(o.seal === null ? 'effect' : 'deferral');
  });
});
