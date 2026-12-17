import { describe, expect, it } from 'vitest';

import {
  witnessedWithin,
  KERNEL,
  LawFailure,
  METATYPES,
  PenError,
  PenLog,
  Registry,
  coordinationFree,
  doors,
  forAll,
  gen,
  isJoin,
  kernel,
  latestMerge,
  maxMerge,
  mergeLaws,
  monotoneView,
  needsSeal,
  orderFree,
  penGuard,
  penLaw,
  read,
  readAsOf,
  ruleRefusal,
  sealCounts,
  signRefusal,
  sumMerge,
  unionMerge,
  type Concept,
  type Model,
  type Rec,
  type View,
} from './index';
import { logGen, recordGen } from './testing';
import witnessedTime from '../../nep/seal/tests/witnessed-time-vectors.json' with { type: 'json' };

const reading = recordGen('reading@1', gen.int(0, 3));
const readings = logGen(reading);

describe('macer: the registry admits declared concepts only', () => {
  const c: Concept = {
    name: 'reading',
    version: 1,
    metatype: 'medical',
    archetype: 'numerical',
    roles: ['subject'],
  };
  const reg = new Registry([c]);
  const r: Rec = {
    id: 'x',
    concept: 'reading@1',
    author: 'ana',
    stamp: 1,
    entity: 'e1',
    refs: [],
    body: 1,
  };

  it('admits a record of a declared concept', () => expect(reg.admits(r)).toBe(true));
  it('refuses an undeclared concept, with the reason', () =>
    expect(reg.refusal({ ...r, concept: 'nope@1' })).toBe('undeclared concept nope@1'));
  it('refuses a role the concept does not declare', () =>
    expect(reg.refusal({ ...r, refs: [{ role: 'owner', target: 'y' }] })).toMatch(/role owner/));
  it('refuses a concept declared twice', () => expect(() => new Registry([c, c])).toThrow(/twice/));
  it('admits every metatype of the vocabulary, electoral and cryptographic among them (ADR-43)', () => {
    const all = METATYPES.map((metatype, i) => ({ ...c, name: `c${i}`, metatype }));
    expect(new Registry(all).concepts().map((x) => x.metatype)).toEqual([...METATYPES]);
    expect(METATYPES).toContain('electoral');
    expect(METATYPES).toContain('cryptographic');
  });
  it('refuses a metatype or an archetype the vocabularies lack, as the Lean attribute does', () => {
    const geological = { ...c, metatype: 'geological' } as unknown as Concept;
    expect(() => new Registry([geological])).toThrow(/metatype geological is not one of/);
    const fluid = { ...c, archetype: 'fluid' } as unknown as Concept;
    expect(() => new Registry([fluid])).toThrow(/archetype fluid is not one of/);
  });
});

describe('log: pen only', () => {
  it('has no way to change a record under a held id', () => {
    const r: Rec = {
      id: 'a',
      concept: 'reading@1',
      author: 'ana',
      stamp: 1,
      entity: 'e1',
      refs: [],
      body: 1,
    };
    const log = PenLog.of([r]);
    expect(log.append(r).size).toBe(1);
    expect(() => log.append({ ...r, body: 2 })).toThrow(PenError);
  });

  it('only grows, and merges are joins (law)', () => {
    penLaw(readings, gen.array(reading, 4), { seed: 7, runs: 300 });
  });

  it('caches canonical order, keeps logs immutable, and appends a door batch in place', () => {
    const r = (id: string, stamp: number): Rec => ({
      id,
      concept: 'reading@1',
      author: 'ana',
      stamp,
      entity: 'e1',
      refs: [],
      body: stamp,
    });
    const r1 = r('r1', 2);
    const r2 = r('r2', 1);
    const log = PenLog.of([r1, r2]);
    expect(log.records().map((x) => x.id)).toEqual(['r2', 'r1']);
    const next = log.append({ ...r('r3', 3) });
    expect(next).not.toBe(log);
    expect(log.records().map((x) => x.id)).toEqual(['r2', 'r1']);
    expect(next.records().map((x) => x.id)).toEqual(['r2', 'r1', 'r3']);

    const batch = PenLog.editable([r1]);
    const same = batch.append(r2);
    expect(same).toBe(batch);
    expect(batch.records().map((x) => x.id)).toEqual(['r2', 'r1']);
    expect(() => batch.append({ ...r1, body: 99 })).toThrow(PenError);

    // A snapshot does not change as the editable log it came from grows.
    const snapshot = batch.snapshot();
    batch.append(r('r3', 3));
    expect(snapshot.records().map((x) => x.id)).toEqual(['r2', 'r1']);
    expect(batch.records().map((x) => x.id)).toEqual(['r2', 'r1', 'r3']);
    expect(() => snapshot.append(r('r4', 4))).not.toThrow();
    expect(snapshot.size).toBe(2);
    expect(log.snapshot()).toBe(log);
  });

  it('cuts by record time', () => {
    const log = PenLog.of(
      [1, 2, 3].map((t): Rec => ({
        id: `r${t}`,
        concept: 'reading@1',
        author: 'ana',
        stamp: t,
        entity: 'e1',
        refs: [],
        body: t,
      })),
    );
    expect(
      log
        .asOf(2)
        .records()
        .map((r) => r.id),
    ).toEqual(['r1', 'r2']);
  });

  it('the SQL guard refuses every overwrite and delete', () => {
    expect(penGuard('INSERT INTO entries (id) VALUES (?)')).toBeNull();
    expect(penGuard('update entries set body = ? where id = ?')).toMatch(/UPDATE on entries/);
    expect(penGuard('DELETE FROM votes WHERE id = 1')).toMatch(/DELETE on votes/);
    expect(penGuard('INSERT OR REPLACE INTO votes VALUES (1)')).toMatch(/REPLACE/);
    expect(penGuard('REPLACE INTO votes VALUES (1)')).toMatch(/REPLACE on votes/);
    expect(penGuard('INSERT INTO t (a) VALUES (1) ON CONFLICT (a) DO UPDATE SET a = 2')).toMatch(
      /ON CONFLICT/,
    );
    expect(
      penGuard("INSERT INTO notes (t) VALUES ('please update the record') -- delete from x"),
    ).toBeNull();
    expect(penGuard('DELETE FROM app_log WHERE id < 10', ['app_log'])).toBeNull();
  });
});

describe('archetype: each merge is what it claims', () => {
  it('union, max and latest are joins; sum is a commutative monoid', () => {
    mergeLaws('union', unionMerge<number>(), (r) => new Set(gen.array(gen.int(0, 3), 4)(r)));
    mergeLaws('max', maxMerge, gen.int(-3, 3));
    // In a pen log one id names one record, so the id is drawn with its value, never apart from it.
    mergeLaws('latest', latestMerge<number>(), (r) => {
      if (r() < 0.2) return null;
      const stamp = gen.int(1, 3)(r);
      const value = gen.int(0, 2)(r);
      return { stamp, id: `${stamp}:${value}`, value };
    });
    mergeLaws('sum', sumMerge, gen.int(-3, 3));
    expect(isJoin(unionMerge()) && isJoin(maxMerge) && isJoin(latestMerge())).toBe(true);
    expect(isJoin(sumMerge)).toBe(false);
  });

  it('a merge that lies about its equations fails its law, with the seed', () => {
    const minus = {
      empty: 0,
      combine: (a: number, b: number) => a - b,
      commutative: true,
      idempotent: false,
    };
    expect(() => mergeLaws('minus', minus, gen.int(-3, 3))).toThrow(LawFailure);
  });

  it('says when a step needs a seal (ADR-37 §3)', () => {
    expect(needsSeal('numerical')).toBe(false);
    expect(needsSeal('monoidal')).toBe(false);
    expect(needsSeal('monoidal', { bound: true })).toBe(true);
    expect(needsSeal('categorical')).toBe(true);
    expect(needsSeal('categorical', { competingArrowsAgree: true })).toBe(false);
    expect(needsSeal('algebraic', { operationIsJoin: true })).toBe(false);
  });
});

describe('effect: the kernel signature holds every verb (ADR-41 §4)', () => {
  const verbs = [
    'emit',
    'cosign',
    'lease',
    'check_freshness',
    'seal',
    'vote',
    'approve',
    'pay',
    'consent',
    'prescribe',
    'register',
    'book',
    'report',
    'let_deadline_pass',
    'publish',
    'destroy',
    'suspend',
    'infer',
    'answer',
    'notify',
    'strike_out',
  ];

  it('names each verb once, in the ADR order', () =>
    expect(KERNEL.map((o) => o.name)).toEqual(verbs));

  it('a verb that asks for an absence names its seal; only the others are coordination-free', () => {
    for (const o of KERNEL) if (o.seal === null) expect(o.commutative && o.idempotent).toBe(true);
    expect(KERNEL.filter(coordinationFree).map((o) => o.name)).toEqual([
      'emit',
      'cosign',
      'report',
      'infer',
      'answer',
      'notify',
    ]);
  });

  it('agents draft, people sign', () => {
    const vote = kernel.get('vote');
    const infer = kernel.get('infer');
    if (!vote || !infer) throw new Error('kernel is missing a verb');
    expect(signRefusal(vote, { kind: 'agent', key: 'bot' })).toMatch(/reserved/);
    expect(signRefusal(vote, { kind: 'person', key: 'ana' })).toBeNull();
    expect(signRefusal(infer, { kind: 'agent', key: 'bot' })).toBeNull();
  });

  it('a product extends the signature, never redefines a verb', () => {
    expect(() => kernel.extend([{ ...KERNEL[0]!, name: 'emit' }])).toThrow(/twice/);
  });
});

describe('model and view: folds of the log', () => {
  // The latest reading per entity: a monotone box (a join on (stamp, id)).
  const latest: Model<Record<string, { stamp: number; id: string; value: number }>, number> = {
    name: 'latest reading',
    init: {},
    step: (s, r) => {
      const held = s[r.entity];
      const next = latestMerge<number>().combine(held ? held : null, {
        stamp: r.stamp,
        id: r.id,
        value: r.body,
      });
      return next ? { ...s, [r.entity]: next } : s;
    },
  };

  it('reaches one state whatever the delivery order and repeats (law)', () =>
    orderFree(latest, readings, { seed: 3, runs: 300 }));

  const count: View<number, number> = { name: 'count', of: (rs) => rs.length };
  it('a count is monotone along log growth (law)', () =>
    monotoneView(count, (a, b) => a <= b, readings, { seed: 5 }));

  it('reads as of a time', () => {
    const log = PenLog.of(
      [1, 2, 3].map((t): Rec<number> => ({
        id: `r${t}`,
        concept: 'reading@1',
        author: 'ana',
        stamp: t,
        entity: 'e1',
        refs: [],
        body: t,
      })),
    );
    expect(readAsOf(count, log, 2)).toBe(2);
    expect(read(count, log)).toBe(3);
  });
});

describe('seal: rules and when a seal counts', () => {
  it('refuses a malformed rule', () => {
    expect(ruleRefusal({ kind: 'quorum', parties: ['a', 'a'], need: 1 })).toMatch(/twice/);
    expect(ruleRefusal({ kind: 'quorum', parties: ['a', 'b'], need: 3 })).toMatch(/need/);
    expect(ruleRefusal({ kind: 'lease', lessee: 'a', from: 5, until: 5 })).toMatch(/lapse/);
  });

  it('a quorum counts distinct named parties only', () => {
    const rule = { kind: 'quorum', parties: ['a', 'b', 'c'], need: 2 } as const;
    expect(sealCounts(rule, [{ by: 'a' }, { by: 'a' }, { by: 'x' }]).counts).toBe(false);
    expect(sealCounts(rule, [{ by: 'a' }, { by: 'c' }]).counts).toBe(true);
  });

  it("a witness seal's time is the need-th earliest witness, so one witness cannot move it", () => {
    const rule = { kind: 'witness', witnesses: ['tsa1', 'tsa2', 'tsa3'], need: 2 } as const;
    const out = sealCounts(rule, [
      { by: 'tsa1', at: 100 },
      { by: 'tsa2', at: 140 },
      { by: 'tsa3', at: 90 },
      { by: 'me', at: 1 },
    ]);
    expect(out).toEqual({ counts: true, at: 100 });
    expect(sealCounts(rule, [{ by: 'tsa1', at: 100 }]).counts).toBe(false);
  });

  it('adding attestations never unseals (quorum_monotone, law)', () => {
    const rule = { kind: 'quorum', parties: ['a', 'b', 'c'], need: 2 } as const;
    const att = gen.array((r) => ({ by: gen.pick(['a', 'b', 'c', 'x'])(r) }), 5);
    forAll(
      'quorum is monotone',
      gen.tuple(att, att),
      ([xs, ys]) => !sealCounts(rule, xs).counts || sealCounts(rule, [...xs, ...ys]).counts,
    );
  });
});

describe('laws: the kit itself', () => {
  it('replays from its seed and shrinks an array to what fails', () => {
    const law = (xs: number[]) => !xs.includes(3);
    let first: LawFailure | undefined;
    let second: LawFailure | undefined;
    try {
      forAll('no threes', gen.array(gen.int(0, 3), 6), law, { seed: 11 });
    } catch (e) {
      first = e as LawFailure;
    }
    try {
      forAll('no threes', gen.array(gen.int(0, 3), 6), law, { seed: 11 });
    } catch (e) {
      second = e as LawFailure;
    }
    expect(first?.run).toBe(second?.run);
    expect(first?.counterexample).toEqual([3]);
  });

  it('every door agrees, or the law names the input', () => {
    const app = (n: number) => n * 2;
    const cli = (n: number) => n + n;
    doors('double', { app, cli }, gen.int(0, 9));
    expect(() =>
      doors('double', { app, agent: (n: number) => (n === 7 ? 0 : n * 2) }, gen.int(0, 9)),
    ).toThrow(LawFailure);
  });
});

describe('seal: witnessed time (PLAN M63-2)', () => {
  const name = (i: number) => `w${i}`;

  it('gives every shared vector its answer, as nep-seal does', () => {
    expect(witnessedTime.cases.length).toBeGreaterThanOrEqual(10);
    for (const c of witnessedTime.cases) {
      const rule = {
        kind: 'witness',
        witnesses: Array.from({ length: c.witnesses }, (_, i) => name(i)),
        need: c.need,
      } as const;
      const stamps = c.stamps.map(([by, at]) => ({ by: name(by as number), at: at as number }));
      const k = 'keeper' in c ? (c.keeper as [number, number | null]) : undefined;
      const options = {
        ...(k ? { keeper: k[1] === null ? { from: k[0] } : { from: k[0], until: k[1] } } : {}),
        ...('parties' in c ? { parties: (c.parties as number[]).map(name) } : {}),
      };
      expect(witnessedWithin(rule, stamps, c.given, c.lapses ?? undefined, options), c.name).toBe(
        c.within,
      );
    }
  });

  const rule = { kind: 'witness', witnesses: ['w0', 'w1', 'w2'], need: 2 } as const;
  const stamps = gen.array(
    (r) => ({ by: gen.pick(['w0', 'w1', 'w2', 'x'])(r), at: gen.int(0, 40)(r) }),
    6,
  );

  it('only grows as stamps arrive (witnessedWithin_mono, law)', () => {
    forAll(
      'witnessed time is monotone',
      gen.tuple(gen.tuple(stamps, stamps), gen.tuple(gen.int(0, 20), gen.int(10, 40))),
      ([[xs, ys], [from, until]]) =>
        !witnessedWithin(rule, xs, from, until) ||
        witnessedWithin(rule, [...xs, ...ys], from, until),
    );
  });

  it('agrees with the need-th earliest stamp on a window with no start', () => {
    forAll(
      'the count and the sealed time agree before a lapse',
      gen.tuple(stamps, gen.int(0, 40)),
      ([xs, until]) => {
        const out = sealCounts(rule, xs);
        return (
          witnessedWithin(rule, xs, -Infinity, until) ===
          (out.counts && out.at !== undefined && out.at < until)
        );
      },
    );
  });

  it('counts a stamp whatever produced it', () => {
    const signed = [
      { by: 'w0', at: 5, kind: 'signed' },
      { by: 'w1', at: 6 },
    ] as const;
    expect(witnessedWithin(rule, signed, 0, 10)).toBe(true);
  });

  it("reads a lease's window by witnessed time, never the lessee's own", () => {
    const lease = { kind: 'lease', lessee: 'b', from: 10, until: 20 } as const;
    const tsa = { kind: 'witness', witnesses: ['tsa'], need: 1 } as const;
    const signed = [{ by: 'b', at: 15 }];
    expect(sealCounts(lease, signed).counts).toBe(false);
    expect(
      sealCounts(lease, signed, { kind: 'stamps', rule: tsa, stamps: [{ by: 'tsa', at: 25 }] }),
    ).toEqual({ counts: false, reason: 'lease: not witnessed inside the lease' });
    expect(
      sealCounts(lease, signed, { kind: 'stamps', rule: tsa, stamps: [{ by: 'tsa', at: 15 }] }),
    ).toEqual({ counts: true });
    expect(sealCounts(lease, signed, { kind: 'epoch' })).toEqual({ counts: true });
    // The lessee as a witness: its own stamp is the writer's clock (review of PR 728).
    const self = { kind: 'witness', witnesses: ['b', 'tsa'], need: 1 } as const;
    expect(
      sealCounts(lease, signed, { kind: 'stamps', rule: self, stamps: [{ by: 'b', at: 15 }] }),
    ).toEqual({ counts: false, reason: 'lease: not witnessed inside the lease' });
    // A stamp outside the witness rule's own window.
    const stamped = { kind: 'stamps', rule: tsa, stamps: [{ by: 'tsa', at: 15 }] } as const;
    expect(sealCounts(lease, signed, { ...stamped, keeper: { from: 16 } }).counts).toBe(false);
    expect(sealCounts(lease, signed, { ...stamped, keeper: { from: 0, until: 16 } }).counts).toBe(
      true,
    );
    expect(sealCounts(lease, [{ by: 'c', at: 15 }], { kind: 'epoch' }).counts).toBe(false);
    // A witness who later co-signs the lessee's seal: the seal that counted still counts, since
    // only the lessee and the seal's signer never witness it (second review of PR 732).
    const cosigned = [...signed, { by: 'tsa', at: 30 }];
    expect(sealCounts(lease, cosigned, stamped)).toEqual({ counts: true });
  });
});
