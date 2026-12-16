/**
 * Bundles: several records in one courier message. A bundle stays under the courier's record cap,
 * a record too large for a bundle travels alone, and unpacking returns every record in order.
 */

import { expect, test } from 'vitest';

import { BUNDLE, BUNDLE_BYTES, bundled, bundleRecords } from '../../src/bundles';
import { MAX_RECORD_BYTES } from '../../src/boxes/courier';
import { record } from '../../src/records';

const bodyOf = (id: number, size = 20): { readonly id: number; readonly pad: string } => ({
  id,
  pad: 'x'.repeat(size),
});
const rec = (id: number, size = 20) =>
  record({
    concept: `test/${String(id)}`,
    author: 'a',
    stamp: id,
    entity: 'e',
    body: bodyOf(id, size),
  });

test('bundles pack records in order under the byte cap and unpack to the same set', () => {
  const records = Array.from({ length: 20 }, (_, i) => rec(i, 40_000));
  const batches = bundled(records, { stamp: 1, entity: 'test' });
  expect(batches.length).toBeGreaterThan(1);
  expect(batches.flatMap((b) => b.records)).toEqual(records);
  for (const b of batches) {
    expect(b.wire.concept).toBe(BUNDLE);
    expect(bundleRecords(b.wire)).toEqual(b.records);
    expect(Buffer.byteLength(JSON.stringify(b.wire), 'utf8')).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  }
  // Each ordinary batch stays under the bundle budget.
  for (const b of batches)
    if (b.records.length > 1)
      expect(Buffer.byteLength(JSON.stringify(b.records), 'utf8')).toBeLessThanOrEqual(BUNDLE_BYTES);
});

test('a record over the bundle budget travels alone, unwrapped', () => {
  const big = rec(1, BUNDLE_BYTES + 100);
  expect(Buffer.byteLength(JSON.stringify(big), 'utf8')).toBeLessThanOrEqual(MAX_RECORD_BYTES);
  const small = rec(2);
  const batches = bundled([small, big, small], { stamp: 1, entity: 'test' });
  expect(batches.map((b) => b.records.length)).toEqual([1, 1, 1]);
  expect(batches[1]).toEqual({ wire: big, records: [big] });
  expect(bundleRecords(big)).toBeNull();
});

test('bundling no records sends no message, and a malformed bundle is not read as one', () => {
  expect(bundled([], { stamp: 1, entity: 'test' })).toEqual([]);
  const bad = record({ concept: BUNDLE, author: 'a', stamp: 1, entity: 'e', body: { records: [] } });
  expect(bundleRecords(bad)).toBeNull();
  const wrong = record({
    concept: BUNDLE,
    author: 'a',
    stamp: 1,
    entity: 'e',
    body: { records: [{ id: 'not-a-record' }] },
  });
  expect(bundleRecords(wrong)).toBeNull();
});
