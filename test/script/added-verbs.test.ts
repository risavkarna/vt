/**
 * Bisimilar unless registered (ADR-0009): every verb the script runner offers is one of upstream's
 * for that role, or is named in `ADDED_VERBS` under a deviation row of `docs/spec/deviations.md` that
 * mentions it.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { ADDED_VERBS } from '../../src/script/added-verbs';
import { VERBS } from '../../src/script/verbs';
import { verbRows } from '../support/catalogue';

const deviations = readFileSync(
  fileURLToPath(new URL('../../docs/spec/deviations.md', import.meta.url)),
  'utf8',
);

/** The deviation table's row for `id`, or `undefined`. */
const row = (id: string): string | undefined =>
  deviations.split('\n').find((l) => l.startsWith(`| ${id} |`));

describe('the script runner’s verbs', () => {
  const upstream = new Set(verbRows().map((r) => `${r.role} ${r.verb}`));
  const added = new Set(ADDED_VERBS.map((a) => `${a.role} ${a.verb}`));

  test('each is upstream’s, or added under a deviation', () => {
    const offered = Object.entries(VERBS).flatMap(([role, verbs]) =>
      Object.keys(verbs).map((verb) => `${role} ${verb}`),
    );
    expect(offered.filter((v) => !upstream.has(v) && !added.has(v))).toEqual([]);
  });

  test('each added verb is one upstream lacks, offered, and named by its deviation row', () => {
    for (const a of ADDED_VERBS) {
      const name = `${a.role} ${a.verb}`;
      expect(upstream.has(name), name).toBe(false);
      expect(Object.keys(VERBS[a.role as keyof typeof VERBS] ?? {}), name).toContain(a.verb);
      expect(row(a.row), name).toContain(`\`${name}\``);
    }
  });
});
