/**
 * The storage box (ADR-0010 §1): where a party's records live, pen only, and where views are read.
 *
 * There is no update and no delete: `append` is the only write. A record the registry refuses, or
 * whose validator refuses it, goes to quarantine with its reason and never reaches a view
 * (ADR-0002). Every operation is async, so a box over SQLite, DataFusion or a Sereus strand has the
 * same shape as the in-process one.
 *
 * @module
 */

import type { PenLog, Rec, View } from '@cosys/meta';

/** What happened to an appended record. */
export type Appended =
  | { readonly kind: 'added' }
  | { readonly kind: 'held' }
  | { readonly kind: 'quarantined'; readonly reason: string };

export interface Quarantined {
  readonly record: Rec;
  readonly reason: string;
}

export interface StorageBox {
  /** Adds a record. One already held is `held`; a different record under a held id is refused by throwing. */
  append(r: Rec): Promise<Appended>;
  /** The log, or its cut as of record time `asOf` (ADR-37 §14). Quarantined records are never in it. */
  log(asOf?: number): Promise<PenLog>;
  /** A view of the log, or of its cut. */
  view<T>(v: View<T>, asOf?: number): Promise<T>;
  /** What was refused on arrival, with the reasons. */
  quarantined(): Promise<readonly Quarantined[]>;
}

/** Checks a record on arrival from any source: `null` admits it, a string is the reason it is refused. */
export type Arrival = (r: Rec) => string | null;
