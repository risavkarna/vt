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
  private readonly byId: ReadonlyMap<string, Rec<B>>;

  private constructor(byId: ReadonlyMap<string, Rec<B>>) {
    this.byId = byId;
  }

  static empty<B = unknown>(): PenLog<B> {
    return new PenLog<B>(new Map());
  }

  static of<B>(records: Iterable<Rec<B>>): PenLog<B> {
    return PenLog.empty<B>().appendAll(records);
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
    let next: Map<string, Rec<B>> | null = null;
    for (const r of records) {
      const held = (next ?? this.byId).get(r.id);
      if (held) {
        if (!sameRecord(held, r)) throw new PenError(`id ${r.id} already holds a different record`);
        continue;
      }
      next ??= new Map(this.byId);
      next.set(r.id, r);
    }
    return next === null ? this : new PenLog(next);
  }

  /** Set union by id: the join of two logs. */
  merge(other: PenLog<B>): PenLog<B> {
    return this.appendAll(other.records());
  }

  has(id: string): boolean {
    return this.byId.has(id);
  }

  get(id: string): Rec<B> | undefined {
    return this.byId.get(id);
  }

  get size(): number {
    return this.byId.size;
  }

  /** Every record, in a canonical order (stamp, then id), so a fold over it is deterministic. */
  records(): Rec<B>[] {
    return [...this.byId.values()].sort(canonical);
  }

  /** True when every record of this log is in `other`: log growth, `L ⊆ L′`. */
  within(other: PenLog<B>): boolean {
    for (const id of this.byId.keys()) if (!other.has(id)) return false;
    return true;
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
