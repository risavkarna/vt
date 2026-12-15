/**
 * Models are boxes (ADR-41 §1): Mealy machines whose state is a fold of their log
 * (`Box R := Mealy R (List R)`, `spec/Macer/Box.lean`), and views are folds over the log.
 *
 * `run` folds a log in its canonical order, so a model is log-determined by construction: two
 * computers holding the same records reach the same state. The law kit checks the stronger claim a
 * monotone model makes, that any arrival order reaches it too (`spec/Macer/AsOf.lean`, `recv_fold`).
 *
 * @module
 */

import type { Rec } from './macer';
import { canonical, type PenLog } from './log';

/** A box: an initial state, a step per record, and what it emits on that step. */
export interface Model<S, B = unknown> {
  readonly name: string;
  readonly init: S;
  readonly step: (state: S, r: Rec<B>) => S;
  /** What the box emits on reading `r` in `state` (the Mealy output). Defaults to nothing. */
  readonly emit?: (state: S, r: Rec<B>) => readonly Rec[];
}

/** The state after reading every record of the log, in canonical order. */
export function run<S, B>(m: Model<S, B>, log: PenLog<B>): S {
  return fold(m, log.records());
}

/** The state after reading `records` in the order given. */
export function fold<S, B>(m: Model<S, B>, records: readonly Rec<B>[]): S {
  let s = m.init;
  for (const r of records) s = m.step(s, r);
  return s;
}

/** The records a model emits reading a log, in order. */
export function outputs<S, B>(m: Model<S, B>, log: PenLog<B>): Rec[] {
  let s = m.init;
  const out: Rec[] = [];
  for (const r of log.records()) {
    if (m.emit) out.push(...m.emit(s, r));
    s = m.step(s, r);
  }
  return out;
}

/** A view: a named fold of a log into an answer (ADR-41 §1). */
export interface View<T, B = unknown> {
  readonly name: string;
  readonly of: (records: readonly Rec<B>[]) => T;
  /** Answer equality, for the laws. Defaults to structural JSON equality. */
  readonly equals?: (a: T, b: T) => boolean;
}

/** A view read from a model's final state. */
export const viewOf = <S, T, B>(
  m: Model<S, B>,
  project: (s: S) => T,
  name = m.name,
): View<T, B> => ({
  name,
  of: (records) => project(fold(m, [...records].sort(canonical))),
});

/** Read a view of a log. */
export const read = <T, B>(v: View<T, B>, log: PenLog<B>): T => v.of(log.records());

/** Read a view as of record time `t` (ADR-37 §14): the cut, then the view. */
export const readAsOf = <T, B>(v: View<T, B>, log: PenLog<B>, t: number): T =>
  v.of(log.asOf(t).records());

/** Structural equality used when a view or merge gives none. */
export const jsonEquals = (a: unknown, b: unknown): boolean =>
  JSON.stringify(normal(a)) === JSON.stringify(normal(b));

const normal = (x: unknown): unknown => {
  if (x instanceof Set)
    return {
      __set: [...x]
        .map(normal)
        .map((v) => JSON.stringify(v))
        .sort(),
    };
  if (x instanceof Map)
    return {
      __map: [...x.entries()].map(([k, v]) => [JSON.stringify(normal(k)), normal(v)]).sort(),
    };
  if (Array.isArray(x)) return x.map(normal);
  if (x && typeof x === 'object') {
    const o = x as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, normal(o[k])]),
    );
  }
  return x;
};
