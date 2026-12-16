/**
 * Bundles: several records carried in one courier message.
 *
 * A courier carries one record per `send`, so a sync that hands a peer a thousand records takes a
 * thousand messages, one round trip each. A bundle is itself a record (the same wire shape every
 * courier already carries) whose body holds the records in order; the receiving peer unpacks it
 * and takes each record as an ordinary arrival, through the same door and the same checks.
 *
 * A bundle is packed under a byte budget below the courier's record cap, and a single record too
 * large to share a bundle travels alone as itself.
 *
 * @module
 */

import type { Rec } from '@cosys/meta';

import { isRec, MAX_RECORD_BYTES } from './boxes/courier';
import { record } from './records';

export const BUNDLE = 'cosys-bundle';

/** The wire bytes of the records one bundle may carry, leaving room for its envelope. */
export const BUNDLE_BYTES = Math.min(192 * 1024, MAX_RECORD_BYTES - 8 * 1024);
/** The most records one bundle carries, so tiny records still batch. */
export const BUNDLE_MAX = 256;

/** One courier message: what is handed to `send`, and the records it carries in order. */
export interface Batched {
  readonly wire: Rec;
  readonly records: readonly Rec[];
}

/** The records a bundle carries, or `null` when `r` is not a bundle. */
export function bundleRecords(r: Rec): readonly Rec[] | null {
  if (r.concept !== BUNDLE) return null;
  const b = (r as { body?: unknown }).body;
  if (typeof b !== 'object' || b === null || Array.isArray(b)) return null;
  const records = (b as { records?: unknown }).records;
  return Array.isArray(records) && records.length > 0 && records.every(isRec)
    ? (records as Rec[])
    : null;
}

const bytes = (r: Rec): number => Buffer.byteLength(JSON.stringify(r), 'utf8');

/**
 * Packs records, in their order, into messages that each fit the courier's record cap. A single
 * record over the bundle budget travels as itself, unwrapped.
 */
export function bundled(
  records: readonly Rec[],
  at: { readonly stamp: number; readonly entity: string },
): Batched[] {
  const out: Batched[] = [];
  let chunk: Rec[] = [];
  let size = 0;
  const flush = (unwrapped = false): void => {
    if (chunk.length === 0) return;
    const wire = unwrapped
      ? chunk[0]!
      : record({
          concept: BUNDLE,
          author: 'cadre',
          stamp: at.stamp,
          entity: at.entity,
          body: { records: chunk },
        });
    out.push({ wire, records: chunk });
    chunk = [];
    size = 0;
  };
  for (const r of records) {
    const n = bytes(r);
    if (n > BUNDLE_BYTES) {
      flush();
      chunk = [r];
      size = n;
      flush(true);
      continue;
    }
    if (chunk.length > 0 && (chunk.length >= BUNDLE_MAX || size + n > BUNDLE_BYTES)) flush();
    chunk.push(r);
    size += n;
  }
  flush();
  return out;
}
