/**
 * Range summaries (`src/ranges.ts`): what an officer's peer sends a joiner that holds part of the
 * set covers everything the joiner lacks, sends nothing when it holds all, and a summary that is
 * not one is read as no summary.
 */

import type { Rec } from '@cosys/meta';
import { gen } from '@cosys/meta';
import { expect, test } from 'vitest';

import { differing, parseRanges, rangesOf, widthFor } from '../../src/ranges';
import { record } from '../../src/records';
import { forAll } from '../support/law';

const recs = (n: number): Rec[] =>
  Array.from({ length: n }, (_, i) =>
    record({ concept: 'x@1', author: 'a', stamp: i, entity: `e${String(i)}`, body: { i } }),
  );

test('the ranges sent cover what the joiner lacks, and nothing when it lacks nothing', () => {
  const all = recs(600);
  const runs = forAll(
    'ranges cover',
    (r): [number, number] => [gen.int(0, 600)(r), gen.int(0, 2 ** 30)(r)],
    ([n, salt]) => {
      const set = all.slice(0, 1 + (salt % 599));
      const held = set.filter((_, i) => (i * 2654435761 + salt) % 600 < n);
      const theirs = parseRanges(JSON.parse(JSON.stringify(rangesOf(held, widthFor(set.length)))));
      if (!theirs) return held.length === 0 || false;
      const sent = new Set(differing(set, theirs).map((r) => r.id));
      const have = new Set(held.map((r) => r.id));
      const covers = set.every((r) => have.has(r.id) || sent.has(r.id));
      const quiet = held.length !== set.length || sent.size === 0;
      return covers && quiet;
    },
    { seed: 20261217, runs: 200 },
  );
  expect(runs).toBe(200);
});

test('a summary that is not one is read as none', () => {
  for (const bad of [
    null,
    'x',
    { width: 0, sums: {} },
    { width: 4, sums: {} },
    { width: 1, sums: [] },
    { width: 1, sums: { g: [1, '0123456789abcdef'] } },
    { width: 1, sums: { a: [0, '0123456789abcdef'] } },
    { width: 1, sums: { a: [1, 'short'] } },
    {
      width: 1,
      sums: Object.fromEntries(
        Array.from({ length: 17 }, (_, i) => [i.toString(16), [1, '0'.repeat(16)]]),
      ),
    },
  ])
    expect(parseRanges(bad)).toBeNull();
  expect(widthFor(10)).toBe(1);
  expect(widthFor(1000)).toBe(2);
  expect(widthFor(100_000)).toBe(3);
});
