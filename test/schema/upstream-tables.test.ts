import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { UPSTREAM_TABLES } from '../../src/schema/upstream-tables';

// Read only in this test: nothing in vt loads upstream's schema at run time (tda upstream/gotchoices/votetorrent/README.md).
const QSQL = fileURLToPath(
  new URL(
    '../../../../upstream/gotchoices/votetorrent/packages/vote-core/schema/votetorrent.qsql',
    import.meta.url,
  ),
);

const upstreamTables = (): string[] =>
  [...readFileSync(QSQL, 'utf8').matchAll(/^\ttable (\w+)/gm)].map((m) => m[1] as string);

describe("upstream's schema is fully accounted for (plan task 1.1)", () => {
  it('names every upstream table, and no table upstream does not have', () => {
    expect(Object.keys(UPSTREAM_TABLES).sort()).toEqual(upstreamTables().sort());
  });

  it('maps a concept name at most once', () => {
    const concepts = Object.values(UPSTREAM_TABLES).flatMap((t) => (t.concept ? [t.concept] : []));
    expect(new Set(concepts).size).toBe(concepts.length);
  });
});
