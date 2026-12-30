/**
 * Indexes over the records of one concept, brought up to date with what was added (2026-12-30).
 *
 * A door keeps one editable log, whose list of a concept's records only gains records, most of them
 * at its end (`PenLog.ofConcept`). An index of such a list is kept beside it and takes in the
 * records added since it was last read, found from the end. Reading the whole list again for each
 * record checked cost every officer more for each voter, the more voters there were.
 *
 * @module
 */

import { targets, type PenLog, type Rec } from '@cosys/meta';

interface Grown<I> {
  readonly seen: Set<Rec>;
  readonly index: I;
}

/**
 * A reader of an index of a concept's records: `make` begins one and `take` adds a record to it. The
 * records are taken in no particular order, so `take` must not depend on one.
 *
 * It answers with one index, or two that hold the records between them: a log that adds a few
 * records to another reads the other's index, and one made of the few.
 */
export function grown<I>(
  concept: string,
  make: () => I,
  take: (index: I, r: Rec) => void,
): (log: PenLog) => readonly I[] {
  const kept = new WeakMap<readonly Rec[], Grown<I>>();
  const read = (log: PenLog): I => {
    const list = log.ofConcept(concept);
    let g = kept.get(list);
    if (!g) kept.set(list, (g = { seen: new Set(), index: make() }));
    for (let i = list.length - 1; g.seen.size < list.length && i >= 0; i--) {
      const r = list[i] as Rec;
      if (g.seen.has(r)) continue;
      g.seen.add(r);
      take(g.index, r);
    }
    return g.index;
  };
  return (log) => {
    const layers = log.layers();
    if (layers === null) return [read(log)];
    const few = make();
    for (const r of layers.own) if (r.concept === concept) take(few, r);
    return [read(layers.base), few];
  };
}

/** The records of a concept that name a record by a role, by that record's id. */
export function naming(concept: string, role: string): (log: PenLog, id: string) => readonly Rec[] {
  const read = grown(
    concept,
    () => new Map<string, Rec[]>(),
    (index, r) => {
      for (const t of new Set(targets(r, role))) {
        const had = index.get(t);
        if (had) had.push(r);
        else index.set(t, [r]);
      }
    },
  );
  return (log, id) => read(log).flatMap((index) => index.get(id) ?? []);
}
