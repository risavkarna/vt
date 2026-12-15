/**
 * Natural transformations on both sides (ADR-41 §5, call M3).
 *
 * On instances: a `Translation` maps one schema's records to another's, keeps relations (so it keeps
 * composition), and must commute with views: `T(view(L)) = view′(T(L))`. A translation both parties
 * co-signed carries a back-map; one without is lossy and read only as a view (ADR-37 §6 as amended).
 *
 * On models: two handlers of one effect theory are interchangeable when they give equal views for
 * every log (handler independence). Swapping a store or a transport is such a map.
 *
 * @module
 */

import type { Rec } from './macer';
import { PenLog } from './log';
import { jsonEquals, read, type View } from './model';

/** A translation from one party's concepts to another's: a natural transformation on records (ADR-41 §5). */
export interface Translation<A = unknown, B = unknown> {
  readonly name: string;
  /** Concept keys of the source mapped to concept keys of the target. */
  readonly concepts: Readonly<Record<string, string>>;
  /** Maps one record's body. The id, author, stamp and entity carry over; relations map by `role`. */
  readonly body: (concept: string, body: A) => B;
  /** Maps a relation role; identity when absent. */
  readonly role?: (role: string) => string;
  /** The back-map, present only when both parties co-signed it. */
  readonly back?: Translation<B, A>;
}

/** A translation with no back-map: its facts are the translating party's, read only as a view. */
export const isLossy = <A, B>(t: Translation<A, B>): boolean => t.back === undefined;

/** Apply a translation to one record; `null` for a concept it does not map. */
export function translate<A, B>(t: Translation<A, B>, r: Rec<A>): Rec<B> | null {
  const to = t.concepts[r.concept];
  if (to === undefined) return null;
  const role = t.role ?? ((x: string) => x);
  return {
    id: r.id,
    concept: to,
    author: r.author,
    stamp: r.stamp,
    entity: r.entity,
    refs: r.refs.map((x) => ({ role: role(x.role), target: x.target })),
    body: t.body(r.concept, r.body),
  };
}

/** Apply a translation to a log, dropping records of concepts it does not map. */
export function translateLog<A, B>(t: Translation<A, B>, log: PenLog<A>): PenLog<B> {
  const out: Rec<B>[] = [];
  for (const r of log.records()) {
    const m = translate(t, r);
    if (m) out.push(m);
  }
  return PenLog.of(out);
}

/**
 * Naturality on one log: reading `before` then mapping the answer equals translating the log then
 * reading `after`.
 */
export function commutes<A, B, X, Y>(
  t: Translation<A, B>,
  before: View<X, A>,
  after: View<Y, B>,
  mapAnswer: (x: X) => Y,
  log: PenLog<A>,
): boolean {
  const left = mapAnswer(read(before, log));
  const right = read(after, translateLog(t, log));
  return (after.equals ?? jsonEquals)(left, right);
}

/** Round trip, for a co-signed translation: `back(T(r)) = r` for every mapped record. */
export function roundTrips<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean {
  if (!t.back) return false;
  for (const r of log.records()) {
    const there = translate(t, r);
    if (!there) continue;
    const home = translate(t.back, there);
    if (!home || !jsonEquals(home, r)) return false;
  }
  return true;
}

/** Handler independence on one log: the two views agree. */
export const sameView = <T, B>(a: View<T, B>, b: View<T, B>, log: PenLog<B>): boolean =>
  (a.equals ?? jsonEquals)(read(a, log), read(b, log));

// Translations as lenses (ADR-37 §12, rules L2 and L3, on the MACER side).
//
// Read as a lens on logs, `get` is `translateLog(t)` and `put(view, over)` is `putLog`: the view's
// records mapped back, beside the records of `over` whose concept `t` does not map. Those records are
// the complement `translateLog` drops, so keeping them is what makes GetPut hold on a whole log, as
// `restore` does for an ADR-02 payload lens. A translation with no back-map is read only (pen-only
// records are never written through a lens), and the law that matters for it is `injective`.

/** The records of `log` whose concept `t` does not map: what `translateLog` drops. */
export function complementOf<A, B>(t: Translation<A, B>, log: PenLog<A>): PenLog<A> {
  return PenLog.of(log.records().filter((r) => t.concepts[r.concept] === undefined));
}

/**
 * Put: a log of the target schema written back through a co-signed translation, over a source log
 * whose unmapped records it keeps. Throws for a translation with no back-map, or for a record the
 * back-map does not map.
 */
export function putLog<A, B>(t: Translation<A, B>, view: PenLog<B>, over: PenLog<A>): PenLog<A> {
  const back = t.back;
  if (!back) throw new Error(`${t.name} has no back-map, so it is read only`);
  const home: Rec<A>[] = [];
  for (const r of view.records()) {
    const m = translate(back, r);
    if (!m) throw new Error(`${back.name} does not map ${r.concept}`);
    home.push(m);
  }
  return complementOf(t, over).appendAll(home);
}

/** GetPut on one log: putting back what was read changes nothing, `put(get(L), L) = L`. */
export function getPut<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean {
  if (!t.back) return false;
  return jsonEquals(putLog(t, translateLog(t, log), log).records(), log.records());
}

/** PutGet on one view and log: reading what was put gives it back, `get(put(V, L)) = V`. */
export function putGet<A, B>(t: Translation<A, B>, view: PenLog<B>, over: PenLog<A>): boolean {
  if (!t.back) return false;
  return jsonEquals(translateLog(t, putLog(t, view, over)).records(), view.records());
}

/** A record with its id left out: what a translation has to keep apart. */
const content = <B>(r: Rec<B>) => ({
  concept: r.concept,
  author: r.author,
  stamp: r.stamp,
  entity: r.entity,
  refs: r.refs,
  body: r.body,
});

/**
 * Injectivity on one log, the law of a read-only translation: two mapped records that differ in
 * anything but their id still differ once translated, so a signature over the old bytes names one
 * translated record.
 */
export function injective<A, B>(t: Translation<A, B>, log: PenLog<A>): boolean {
  const seen = new Map<string, string>();
  for (const r of log.records()) {
    const m = translate(t, r);
    if (!m) continue;
    const there = JSON.stringify(content(m));
    const here = JSON.stringify(content(r));
    const before = seen.get(there);
    if (before !== undefined && before !== here) return false;
    seen.set(there, here);
  }
  return true;
}

/**
 * One concept's body map as a payload lens, in the shape `@cosys/record`'s versions use
 * (`upgrade`, `downgrade`, `loses`), so the ADR-02 lens-law kit checks a MACER translation's bodies
 * too. `upgrade` is the translation, `downgrade` its back-map. Needs a co-signed translation.
 */
export function bodyLens<A extends object, B extends object>(
  t: Translation<A, B>,
  concept: string,
): {
  readonly kind: string;
  readonly upgrade: (a: A) => B;
  readonly downgrade: (b: B) => A;
  readonly loses: readonly string[];
} {
  const to = t.concepts[concept];
  const back = t.back;
  if (to === undefined) throw new Error(`${t.name} does not map ${concept}`);
  if (!back) throw new Error(`${t.name} has no back-map, so it is read only`);
  return {
    kind: `${t.name}:${concept}`,
    upgrade: (a) => t.body(concept, a),
    downgrade: (b) => back.body(to, b),
    loses: [],
  };
}
