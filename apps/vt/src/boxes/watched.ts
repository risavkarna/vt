/**
 * A storage box that remembers what it added, for readers that each take what is new to them: the
 * replicator, so a push reads the records new since the last one rather than the whole log, and the
 * cadre, whose interest index answers a joiner (2026-12-17, 2026-12-18). It offers the same
 * operations as the box it wraps and no others (K3), and adds nothing to what is stored.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import type { StorageBox } from './storage';

export interface Watched<B = unknown> {
  readonly box: StorageBox<B>;
  /** The records added since the last call, in the order they were added: the first reader's. */
  drain(): Rec<B>[];
  /** Another reader: a function giving the records added since its last call. */
  tap(): () => Rec<B>[];
}

export function watched<B = unknown>(inner: StorageBox<B>): Watched<B> {
  const queues: Rec<B>[][] = [];
  const reader = (): (() => Rec<B>[]) => {
    const at = queues.push([]) - 1;
    return () => {
      const out = queues[at] ?? [];
      queues[at] = [];
      return out;
    };
  };
  const box: StorageBox<B> = {
    append: async (record) => {
      const out = await inner.append(record);
      if (out === 'added') for (const q of queues) q.push(record);
      return out;
    },
    log: (asOf) => inner.log(asOf),
    view: (v, asOf) => inner.view(v, asOf),
    quarantine: (record, reason) => inner.quarantine(record, reason),
    quarantined: () => inner.quarantined(),
  };
  return { box, drain: reader(), tap: reader };
}
