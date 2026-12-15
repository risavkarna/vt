/**
 * The access check's guarantees (ADR-44): grants compose without coordination, revocation is a
 * positive record, a record is judged at its own cut, usersets nest, and the walk ends.
 */
import { describe, expect, it } from 'vitest';

import {
  EPOCH,
  GRANT,
  check,
  grantRecord,
  type Namespace,
  type Subject,
  type Tuple,
} from './access';
import { forAll, gen, type Gen } from './laws';
import { PenLog } from './log';
import type { Rec } from './macer';

const idOf = (c: Omit<Rec, 'id'>): string => JSON.stringify([c.concept, c.author, c.stamp, c.body]);

const KEYS = ['ana', 'bina', 'chandra'] as const;
const DOCS = ['doc:1', 'doc:2'] as const;
const TEAMS = ['team:x', 'team:y'] as const;

/** Documents have viewers and editors; an editor views; a document's team members view it. */
const ns: Namespace = {
  doc: {
    viewer: {
      union: [
        { this: true },
        { computed: 'editor' },
        { tupleToUserset: { tupleset: 'team', computed: 'member' } },
      ],
    },
  },
};

const subjectGen: Gen<Subject> = (r) =>
  r() < 0.6 ? { key: gen.pick(KEYS)(r) } : { object: gen.pick(TEAMS)(r), relation: 'member' };
const tupleGen: Gen<Tuple> = (r) => {
  const onTeam = r() < 0.3;
  if (onTeam) return { object: gen.pick(TEAMS)(r), relation: 'member', subject: subjectGen(r) };
  const relation = gen.pick(['viewer', 'editor', 'team'])(r);
  const subject: Subject =
    relation === 'team' ? { object: gen.pick(TEAMS)(r), relation: 'member' } : subjectGen(r);
  return { object: gen.pick(DOCS)(r), relation, subject };
};
const grants: Gen<Rec<Tuple>[]> = (r) =>
  gen.array((q) => grantRecord(tupleGen(q), 'owner', gen.int(1, 4)(q), idOf), 8)(r);
const question: Gen<[string, string, string]> = (r) => [
  gen.pick(KEYS)(r),
  gen.pick(['viewer', 'editor'])(r),
  gen.pick(DOCS)(r),
];

const revoke = (grant: Rec, stamp: number): Rec => ({
  id: `revoke/${grant.id}`,
  concept: GRANT,
  author: 'owner',
  stamp,
  entity: grant.entity,
  refs: [{ role: 'retracts', target: grant.id }],
  body: {},
});
const epoch = (object: string, id: string, stamp: number): Rec => ({
  id,
  concept: EPOCH,
  author: 'owner',
  stamp,
  entity: object,
  refs: [],
  body: { object },
});

describe('grants compose without coordination', () => {
  it('adding grants never turns a yes into a no', () => {
    forAll(
      'monotone grants',
      (r) => ({ a: grants(r), b: grants(r), q: question(r) }),
      ({ a, b, q }) => {
        const small = PenLog.of<unknown>(a);
        const big = small.appendAll(b);
        return !check(small, ns, ...q) || check(big, ns, ...q);
      },
      { runs: 500 },
    );
  });

  it('two replicas holding the same grants in any order agree', () => {
    forAll(
      'replicas agree',
      (r) => {
        const gs = grants(r);
        return { gs, shuffled: gen.deliveries(gs)(r), q: question(r) };
      },
      ({ gs, shuffled, q }) =>
        check(PenLog.of<unknown>(gs), ns, ...q) === check(PenLog.of<unknown>(shuffled), ns, ...q),
      { runs: 300 },
    );
  });
});

describe('rewrites', () => {
  const g = (t: Tuple, stamp = 1) => grantRecord(t, 'owner', stamp, idOf);

  it('an editor views, and a team member views the team’s document, through nested teams', () => {
    const log = PenLog.of<unknown>([
      g({ object: 'doc:1', relation: 'editor', subject: { key: 'ana' } }),
      g({ object: 'doc:1', relation: 'team', subject: { object: 'team:x', relation: 'member' } }),
      g({
        object: 'team:x',
        relation: 'member',
        subject: { object: 'team:y', relation: 'member' },
      }),
      g({ object: 'team:y', relation: 'member', subject: { key: 'chandra' } }),
    ]);
    expect(check(log, ns, 'ana', 'viewer', 'doc:1')).toBe(true);
    expect(check(log, ns, 'chandra', 'viewer', 'doc:1')).toBe(true);
    expect(check(log, ns, 'chandra', 'editor', 'doc:1')).toBe(false);
    expect(check(log, ns, 'bina', 'viewer', 'doc:1')).toBe(false);
    expect(check(log, ns, 'chandra', 'viewer', 'doc:1', { depth: 1 })).toBe(false);
  });

  it('an intersection needs both sides', () => {
    const both: Namespace = {
      doc: { signer: { intersection: [{ computed: 'editor' }, { computed: 'clinician' }] } },
    };
    const log = PenLog.of<unknown>([
      g({ object: 'doc:1', relation: 'editor', subject: { key: 'ana' } }),
      g({ object: 'doc:1', relation: 'clinician', subject: { key: 'ana' } }),
      g({ object: 'doc:1', relation: 'editor', subject: { key: 'bina' } }),
    ]);
    expect(check(log, both, 'ana', 'signer', 'doc:1')).toBe(true);
    expect(check(log, both, 'bina', 'signer', 'doc:1')).toBe(false);
  });

  it('a cycle of teams ends the walk', () => {
    const log = PenLog.of<unknown>([
      g({
        object: 'team:x',
        relation: 'member',
        subject: { object: 'team:y', relation: 'member' },
      }),
      g({
        object: 'team:y',
        relation: 'member',
        subject: { object: 'team:x', relation: 'member' },
      }),
    ]);
    expect(check(log, ns, 'ana', 'member', 'team:x')).toBe(false);
  });
});

describe('revocation is a positive record', () => {
  const grant = grantRecord(
    { object: 'doc:1', relation: 'viewer', subject: { key: 'ana' } },
    'owner',
    1,
    idOf,
  );

  it('a retraction ends a grant, and a record stamped before it is still judged at its own cut', () => {
    const log = PenLog.of<unknown>([grant, revoke(grant, 3)]);
    expect(check(log, ns, 'ana', 'viewer', 'doc:1')).toBe(false);
    expect(check(log, ns, 'ana', 'viewer', 'doc:1', { asOf: 2 })).toBe(true);
  });

  it('in every delivery order, on every replica', () => {
    forAll(
      'revocation holds in any order',
      gen.deliveries([grant, revoke(grant, 3)] as Rec[]),
      (delivered) => !check(PenLog.of<unknown>(delivered), ns, 'ana', 'viewer', 'doc:1'),
    );
  });

  it('a new epoch drops the old epoch’s grants; a grant of the new one counts', () => {
    const old = grantRecord(
      { object: 'authority:A', relation: 'vrg', subject: { key: 'ana' }, epoch: 'e1' },
      'owner',
      1,
      idOf,
    );
    const fresh = grantRecord(
      { object: 'authority:A', relation: 'vrg', subject: { key: 'bina' }, epoch: 'e2' },
      'owner',
      5,
      idOf,
    );
    const log = PenLog.of<unknown>([
      epoch('authority:A', 'e1', 1),
      old,
      epoch('authority:A', 'e2', 5),
      fresh,
    ]);
    expect(check(log, {}, 'ana', 'vrg', 'authority:A', { asOf: 4 })).toBe(true);
    expect(check(log, {}, 'bina', 'vrg', 'authority:A', { asOf: 4 })).toBe(false);
    expect(check(log, {}, 'ana', 'vrg', 'authority:A')).toBe(false);
    expect(check(log, {}, 'bina', 'vrg', 'authority:A')).toBe(true);
  });

  it('a grant naming an epoch that has not started does not count', () => {
    const early = grantRecord(
      { object: 'authority:A', relation: 'vrg', subject: { key: 'ana' }, epoch: 'e1' },
      'owner',
      1,
      idOf,
    );
    const log = PenLog.of<unknown>([early, epoch('authority:A', 'e1', 3)]);
    expect(check(log, {}, 'ana', 'vrg', 'authority:A', { asOf: 2 })).toBe(false);
    expect(check(log, {}, 'ana', 'vrg', 'authority:A', { asOf: 3 })).toBe(true);
  });

  it('records of other concepts are not tuples', () => {
    expect(GRANT).toBe('grant@1');
    const note: Rec = {
      id: 'n',
      concept: 'note@1',
      author: 'ana',
      stamp: 1,
      entity: 'doc:1',
      refs: [],
      body: { object: 'doc:1', relation: 'viewer', subject: { key: 'ana' } },
    };
    expect(check(PenLog.of<unknown>([note]), ns, 'ana', 'viewer', 'doc:1')).toBe(false);
  });
});
