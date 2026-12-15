/**
 * Every normalisation exemption is a row on the register (ADR-0009, amendment of 2026-12-15), and
 * this checks that the table in the ADR and `EXEMPTIONS` in `test/diff/normalise.ts` are the same
 * list: nothing is set aside by a rule the document does not print, and nothing is printed that the
 * normaliser does not do.
 */

import { readFileSync } from 'node:fs';

import { expect, test } from 'vitest';

import { EXEMPTIONS } from './normalise';

const ADR = readFileSync(
  new URL('../../docs/adr/0009-bisimulation.md', import.meta.url),
  'utf8',
);

const start = ADR.indexOf('### The exemptions, one row each');
if (start < 0) throw new Error('ADR-0009 has no exemptions section');
const section = ADR.slice(start);
const rows = section
  .split('\n')
  .filter((l) => l.startsWith('| ') && !l.startsWith('| ---') && !l.startsWith('| Fields'));

test('the ADR prints one row per exemption, and no more', () => {
  expect(rows).toHaveLength(EXEMPTIONS.length);
});

test('every field of an exemption is printed as a field', () => {
  for (const e of EXEMPTIONS)
    for (const f of e.fields) expect(section, `${f} (${e.as})`).toContain(`\`${f}\``);
});

test('every exemption prints what it compares as', () => {
  for (const e of EXEMPTIONS)
    expect(
      rows.some((r) => r.includes(`\`${e.fields[0]}\``) && r.includes(e.as)),
      `${e.fields[0]} as ${e.as}`,
    ).toBe(true);
});

test('every exemption says why neither side chooses it', () => {
  for (const e of EXEMPTIONS) {
    expect(e.why.length, e.fields[0]).toBeGreaterThan(20);
    const row = rows.find((r) => r.includes(`\`${e.fields[0]}\``));
    expect(row, e.fields[0]).toContain(e.why);
  }
});
