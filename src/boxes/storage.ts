/**
 * The storage box (ADR-0010 §1): where a party's records are held, pen only, and its views read.
 *
 * Engines reach storage only through this interface, on either stack: SQLite with DataFusion by
 * default, Quereus over Optimystic on the bridge (ADR-0010 §2, §3). It has no way to change or
 * remove a record (law K3, ADR-0001): `append` adds, and a different record under an id the box
 * already holds is refused, not written. `quarantine` sets a record aside with its reason; it is
 * kept, never deleted, and no view reads it.
 *
 * `memoryStorage` is the in-process box, a `PenLog` in memory. Every box passes the conformance
 * suite in `test/boxes/storage.suite.ts` before it is wired in (ADR-0010 §4).
 *
 * @module
 */

import { PenError, PenLog, type Rec, type View } from '@cosys/meta';

/** What `append` did: added the record, found it already held, or refused it. */
export type Appended = 'added' | 'held' | { readonly refused: 'id-held' };

/** A record set aside, with why and when (the box's clock, milliseconds). */
export interface Quarantined<B = unknown> {
  readonly record: Rec<B>;
  readonly reason: string;
  readonly at: number;
}

export interface StorageBox<B = unknown> {
  /** Adds a record. One already held is a no-op; a different record under a held id is refused. */
  append(record: Rec<B>): Promise<Appended>;
  /** Every record held, in canonical order (stamp, then id); with `asOf`, those stamped at or before it. */
  log(asOf?: number): Promise<readonly Rec<B>[]>;
  /** A view of the log, or of its cut as of record time `asOf` (ADR-37 §14). */
  view<T>(v: View<T, B>, asOf?: number): Promise<T>;
  /** Sets a record aside with its reason. Kept for audit; never read by a view. */
  quarantine(record: Rec<B>, reason: string): Promise<void>;
  /** The records set aside, oldest first. */
  quarantined(): Promise<readonly Quarantined<B>[]>;
}

/** The operations a storage box offers: these and no others (K3 is fenced by their absence). */
export const STORAGE_OPS = ['append', 'log', 'view', 'quarantine', 'quarantined'] as const;

/** The in-process storage box: a `PenLog` in memory. Records are copied in and out as JSON. */
export function memoryStorage<B = unknown>(clock: () => number = Date.now): StorageBox<B> {
  let held = PenLog.empty<B>();
  const aside: Quarantined<B>[] = [];
  const cut = (asOf?: number): PenLog<B> => (asOf === undefined ? held : held.asOf(asOf));
  return {
    append: async (record) => {
      let next: PenLog<B>;
      try {
        next = held.append(copy(record));
      } catch (e) {
        if (e instanceof PenError) return { refused: 'id-held' };
        throw e;
      }
      if (next === held) return 'held';
      held = next;
      return 'added';
    },
    log: async (asOf) => cut(asOf).records().map(copy),
    view: async (v, asOf) => v.of(cut(asOf).records().map(copy)),
    quarantine: async (record, reason) => {
      aside.push({ record: copy(record), reason, at: clock() });
    },
    quarantined: async () => aside.map((q) => ({ ...q, record: copy(q.record) })),
  };
}

/** A copy that shares nothing with the caller, as a record read back from any store would. */
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
