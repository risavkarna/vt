/**
 * A storage box that remembers what it added, for one reader to take: the replicator, so a push
 * reads the records new since the last one rather than the whole log (2026-12-17). It offers the
 * same operations as the box it wraps and no others (K3), and adds nothing to what is stored.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import type { StorageBox } from './storage';

export interface Watched<B = unknown> {
  readonly box: StorageBox<B>;
  /** The records added since the last call, in the order they were added. */
  drain(): Rec<B>[];
}

export function watched<B = unknown>(inner: StorageBox<B>): Watched<B> {
  let added: Rec<B>[] = [];
  const box: StorageBox<B> = {
    append: async (record) => {
      const out = await inner.append(record);
      if (out === 'added') added.push(record);
      return out;
    },
    log: (asOf) => inner.log(asOf),
    view: (v, asOf) => inner.view(v, asOf),
    quarantine: (record, reason) => inner.quarantine(record, reason),
    quarantined: () => inner.quarantined(),
  };
  return {
    box,
    drain: () => {
      const out = added;
      added = [];
      return out;
    },
  };
}
