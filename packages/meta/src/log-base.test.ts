/**
 * A log that adds a few records beside a shared base (2026-12-18) answers as one map would: the same
 * records, the same order, the same refusals, and no write to a later log reaches an earlier one.
 * Runs of appends cross the point where the added records fold back into one map.
 */

import { describe, expect, it } from 'vitest';

import { PenError, PenLog, canonical } from './log';
import type { Rec } from './macer';

const rec = (i: number, stamp = i % 97, body = 0): Rec =>
  ({
    id: `r${String(i).padStart(6, '0')}`,
    concept: `c${String(i % 5)}`,
    author: 'a',
    stamp,
    entity: 'e',
    refs: [],
    body,
  }) as unknown as Rec;

function same(log: PenLog, model: Map<string, Rec>): void {
  expect(log.size).toBe(model.size);
  expect(log.records().map((r) => r.id)).toEqual(
    [...model.values()].sort(canonical).map((r) => r.id),
  );
  for (const [id, r] of model) {
    expect(log.has(id)).toBe(true);
    expect(log.get(id)).toBe(r);
  }
  expect(log.has('absent')).toBe(false);
  for (const c of ['c0', 'c1', 'c4', 'none'])
    expect(log.ofConcept(c).map((r) => r.id)).toEqual(
      log
        .records()
        .filter((r) => r.concept === c)
        .map((r) => r.id),
    );
}

describe('a log beside a base', () => {
  it('holds what a map would through runs of appends, and earlier logs keep what they held', () => {
    let s = 7;
    const next = (n: number): number => {
      s = (Math.imul(s, 1103515245) + 12345) >>> 0;
      return s % n;
    };
    const base = PenLog.of(Array.from({ length: 3000 }, (_, i) => rec(i)));
    let log = base;
    const model = new Map(base.records().map((r) => [r.id, r]));
    const kept: [PenLog, Map<string, Rec>][] = [];
    let id = 3000;
    for (let step = 0; step < 400; step++) {
      const batch: Rec[] = [];
      for (let k = next(4) + 1; k > 0; k--) {
        // Mostly new records; now and then one the log holds, which is a no-op.
        const r = next(10) === 0 ? model.get(`r${String(next(id)).padStart(6, '0')}`)! : rec(id++);
        batch.push(r);
      }
      log = step % 2 ? log.appendAll(batch) : batch.reduce((l, r) => l.append(r), log);
      for (const r of batch) model.set(r.id, r);
      if (step % 50 === 0) kept.push([log, new Map(model)]);
      if (step % 37 === 0) same(log, model);
    }
    same(log, model);
    for (const [l, m] of kept) same(l, m);
    same(base, new Map(base.records().map((r) => [r.id, r])));
    expect(base.size).toBe(3000);
    expect(base.within(log)).toBe(true);
    expect(log.within(base)).toBe(false);
  });

  it('refuses a different record under an id the base holds', () => {
    const base = PenLog.of(Array.from({ length: 200 }, (_, i) => rec(i)));
    const beside = base.append(rec(500));
    expect(() => beside.append(rec(3, 3, 1))).toThrow(PenError);
    expect(() => beside.append(rec(500, 500 % 97, 1))).toThrow(PenError);
    expect(beside.append(rec(3))).toBe(beside);
  });

  it('takes a log beside a base into an editable one whole', () => {
    const base = PenLog.of(Array.from({ length: 200 }, (_, i) => rec(i)));
    const beside = base.appendAll([rec(900), rec(901)]);
    const ed = PenLog.editable(beside.records());
    expect(ed.size).toBe(202);
    expect(
      ed
        .snapshot()
        .records()
        .map((r) => r.id),
    ).toEqual(beside.records().map((r) => r.id));
  });

  it('says which log it adds to and which records it adds', () => {
    const base = PenLog.of(Array.from({ length: 200 }, (_, i) => rec(i)));
    expect(base.layers()).toBeNull();
    const layers = base.appendAll([rec(5), rec(900), rec(901)]).layers();
    expect(layers?.base).toBe(base);
    expect([...(layers?.own ?? [])].map((r) => r.id)).toEqual([rec(900).id, rec(901).id]);
  });

  it('keeps an editable log’s concepts in order as records arrive out of order', () => {
    const ed = PenLog.editable(Array.from({ length: 50 }, (_, i) => rec(i)));
    expect(ed.ofConcept('c2').length).toBe(10);
    // Stamps earlier than most held ones, after the index was built.
    ed.appendAll([rec(1000, 3), rec(1001, 96), rec(1002, 0)]);
    const model = new Map(ed.records().map((r) => [r.id, r]));
    same(ed, model);
  });
});
