/**
 * The pen-only log (ADR-37 §15, call T1; AGENTS.md rule 3 for every schema).
 *
 * A `PenLog` has no way to change or remove a record: `append` and `merge` are its only writes, and
 * both return a new log that holds every record the old one held. Merging is set union by id, so it
 * is commutative, associative and idempotent (a join), and two logs merged in any order agree.
 *
 * `penGuard` is the same rule for a SQL store: it refuses a statement that would overwrite or delete.
 *
 * @module
 */

import type { Rec } from './macer';

/**
 * A log written in pen: records are added and never changed or removed. Every write returns a new
 * log that holds every record the old one held.
 */
export class PenLog<B = unknown> {
  private byId: ReadonlyMap<string, Rec<B>>;
  /** The records in canonical order, sorted once: a fold reads the same log many times. */
  private sorted: Rec<B>[] | null = null;
  /**
   * A log a door takes a batch into. It is the only log whose `append` writes in place, so taking
   * a thousand records does not copy the map a thousand times; it is never handed out.
   */
  private editable: boolean;
  /**
   * The log this one adds a few records to, when it does (2026-12-18): appending to a log of n
   * records then copies the few, not the n. The base is an ordinary log that holds no base of its
   * own, and no ordinary log changes, so this log is as fixed as one with the whole map. Once the
   * records it adds outgrow a few times the square root of the base's size, an append folds them
   * into one map again, so a run of appends costs about √n each.
   */
  private base: PenLog<B> | null;
  /** The records of each concept in canonical order, built on the first `ofConcept`. */
  private concepts: Map<string, Rec<B>[]> | null = null;

  private constructor(
    byId: ReadonlyMap<string, Rec<B>>,
    editable = false,
    base: PenLog<B> | null = null,
  ) {
    this.byId = byId;
    this.editable = editable;
    this.base = base;
  }

  static empty<B = unknown>(): PenLog<B> {
    return new PenLog<B>(new Map());
  }

  static of<B>(records: Iterable<Rec<B>>): PenLog<B> {
    return PenLog.empty<B>().appendAll(records);
  }

  /**
   * A log a door takes a batch into: `append` adds in place, so each record of a set is checked
   * against what came before it without copying the held map per record. Its caller must not keep
   * or share it, and no log it was made from changes.
   */
  static editable<B>(records: Iterable<Rec<B>> = []): PenLog<B> {
    return new PenLog<B>(new Map(), true).appendAll(records);
  }

  /** Adds a record. A record already held (same id) is a no-op; a different record under a held id is refused. */
  append(r: Rec<B>): PenLog<B> {
    return this.appendAll([r]);
  }

  /**
   * Adds each record, one pass and one copy: the held map is copied the first time a record is
   * new, and every later one goes into that copy. Building a log of n records is therefore O(n),
   * where appending one at a time copies the map n times (2026-12-15, a read path measured at
   * 2.27 s for 8,000 records). A record already held is a no-op, and a different record under a
   * held id is refused, as `append` does it.
   */
  appendAll(records: Iterable<Rec<B>>): PenLog<B> {
    if (this.editable) {
      const map = this.byId as Map<string, Rec<B>>;
      let changed = false;
      for (const r of records) {
        const held = map.get(r.id);
        if (held) {
          if (!sameRecord(held, r))
            throw new PenError(`id ${r.id} already holds a different record`);
          continue;
        }
        map.set(r.id, r);
        changed = true;
        if (this.concepts !== null) {
          // Kept in step: most records arrive last in the order, so the place is found from the end.
          const list = this.concepts.get(r.concept);
          if (list === undefined) this.concepts.set(r.concept, [r]);
          else {
            let at = list.length;
            while (at > 0 && canonical(list[at - 1]!, r) > 0) at--;
            list.splice(at, 0, r);
          }
        }
      }
      if (changed) this.sorted = null;
      return this;
    }
    // The records added go beside the base, a log with no base of its own: this one, or its base.
    const base = this.base ?? this;
    let next: Map<string, Rec<B>> | null = null;
    for (const r of records) {
      const held = next?.get(r.id) ?? this.get(r.id);
      if (held) {
        if (!sameRecord(held, r)) throw new PenError(`id ${r.id} already holds a different record`);
        continue;
      }
      next ??= this.base ? new Map(this.byId) : new Map();
      next.set(r.id, r);
    }
    if (next === null) return this;
    if (base.byId.size === 0) return new PenLog(next);
    if (next.size <= 64 || next.size * next.size <= 16 * base.byId.size)
      return new PenLog(next, false, base);
    const all = new Map(base.byId);
    for (const [id, r] of next) all.set(id, r);
    return new PenLog(all);
  }

  /**
   * A read-only copy that does not see later writes to this log: a caller can hold it while the
   * log goes on growing. For an editable log the map is copied; an ordinary log needs no copy.
   */
  snapshot(): PenLog<B> {
    if (!this.editable) return this;
    const copy = new PenLog<B>(new Map(this.byId), false);
    copy.sorted = this.sorted === null ? null : [...this.sorted];
    return copy;
  }

  /**
   * The log this one adds a few records to, and those records, or null when it holds all its records
   * itself. An index kept for the base then serves every log made from it (2026-12-30).
   */
  layers(): { readonly base: PenLog<B>; readonly own: Iterable<Rec<B>> } | null {
    return this.base === null ? null : { base: this.base, own: this.byId.values() };
  }

  /** Set union by id: the join of two logs. */
  merge(other: PenLog<B>): PenLog<B> {
    return this.appendAll(other.records());
  }

  has(id: string): boolean {
    return this.byId.has(id) || (this.base?.has(id) ?? false);
  }

  get(id: string): Rec<B> | undefined {
    return this.byId.get(id) ?? this.base?.get(id);
  }

  get size(): number {
    return this.byId.size + (this.base?.size ?? 0);
  }

  /** Every record, in a canonical order (stamp, then id), so a fold over it is deterministic. */
  records(): Rec<B>[] {
    if (this.sorted !== null) return this.sorted;
    const own = [...this.byId.values()].sort(canonical);
    if (this.base === null) return (this.sorted = own);
    // The base's records are in order already: the two merge in one pass.
    const from = this.base.records();
    const out: Rec<B>[] = new Array<Rec<B>>(from.length + own.length);
    let i = 0;
    let j = 0;
    let k = 0;
    while (i < from.length && j < own.length)
      out[k++] = canonical(from[i]!, own[j]!) <= 0 ? from[i++]! : own[j++]!;
    while (i < from.length) out[k++] = from[i++]!;
    while (j < own.length) out[k++] = own[j++]!;
    return (this.sorted = out);
  }

  /**
   * The records of one concept, in canonical order: what `records().filter(r => r.concept === c)`
   * gives, from an index built once per log (2026-12-18: a check of one record read every record
   * of the log to find a few admin records). A log beside a base merges the base's with its own.
   * The array is shared: a caller does not change it.
   */
  ofConcept(concept: string): readonly Rec<B>[] {
    if (this.concepts === null) {
      this.concepts = new Map();
      if (this.base === null)
        for (const r of this.records()) {
          const list = this.concepts.get(r.concept);
          if (list === undefined) this.concepts.set(r.concept, [r]);
          else list.push(r);
        }
    }
    if (this.base === null) return this.concepts.get(concept) ?? [];
    let out = this.concepts.get(concept);
    if (out === undefined) {
      const from = this.base.ofConcept(concept);
      const own = [...this.byId.values()].filter((r) => r.concept === concept);
      if (own.length === 0) out = from as Rec<B>[];
      else {
        own.sort(canonical);
        out = [];
        let i = 0;
        let j = 0;
        while (i < from.length && j < own.length)
          out.push(canonical(from[i]!, own[j]!) <= 0 ? from[i++]! : own[j++]!);
        while (i < from.length) out.push(from[i++]!);
        while (j < own.length) out.push(own[j++]!);
      }
      this.concepts.set(concept, out);
    }
    return out;
  }

  /** True when every record of this log is in `other`: log growth, `L ⊆ L′`. */
  within(other: PenLog<B>): boolean {
    for (const id of this.byId.keys()) if (!other.has(id)) return false;
    return this.base === null || this.base.within(other);
  }

  /** The cut as of record time `t` (ADR-37 §14): the records stamped at or before `t`. */
  asOf(t: number): PenLog<B> {
    return PenLog.of(this.records().filter((r) => r.stamp <= t));
  }
}

/** Thrown when a write would put a different record under an id the log already holds. */
export class PenError extends Error {
  override readonly name = 'PenError';
}

/** Stamp, then id: the order every fold in this SDK reads in. */
export const canonical = (a: Rec, b: Rec): number =>
  a.stamp - b.stamp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const sameRecord = (a: Rec, b: Rec): boolean =>
  a.concept === b.concept &&
  a.author === b.author &&
  a.stamp === b.stamp &&
  a.entity === b.entity &&
  JSON.stringify(a.refs) === JSON.stringify(b.refs) &&
  JSON.stringify(a.body) === JSON.stringify(b.body);

/**
 * The pen rule for a SQL store: refuses `UPDATE`, `DELETE`, `REPLACE` and `INSERT OR REPLACE`
 * (and `UPSERT`'s `ON CONFLICT ... DO UPDATE`) on any table not listed as exempt. Comments and string
 * literals are stripped before the check, so a word inside them does not trip it.
 * Returns the reason it refuses, or `null`.
 */
export function penGuard(sql: string, exempt: readonly string[] = []): string | null {
  const text = sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .toLowerCase();
  const exempted = (table: string): boolean => exempt.map((e) => e.toLowerCase()).includes(table);
  const checks: [RegExp, string][] = [
    [/(?<!\bdo\s+)\bupdate\s+(?:or\s+\w+\s+)?["`[]?([\w.]+)/g, 'UPDATE'],
    [/\bdelete\s+from\s+["`[]?([\w.]+)/g, 'DELETE'],
    [/\binsert\s+or\s+replace\s+into\s+["`[]?([\w.]+)/g, 'INSERT OR REPLACE'],
    [/\breplace\s+into\s+["`[]?([\w.]+)/g, 'REPLACE'],
  ];
  if (/\bon\s+conflict\b[\s\S]*?\bdo\s+update\b/.test(text)) {
    const into = /\binsert\s+into\s+["`[]?([\w.]+)/.exec(text)?.[1] ?? '';
    if (!exempted(into))
      return `ON CONFLICT DO UPDATE on ${into}: records are written in pen (ADR-37 §15)`;
  }
  for (const [re, verb] of checks) {
    for (const m of text.matchAll(re)) {
      const table = m[1] ?? '';
      if (!exempted(table)) return `${verb} on ${table}: records are written in pen (ADR-37 §15)`;
    }
  }
  return null;
}
