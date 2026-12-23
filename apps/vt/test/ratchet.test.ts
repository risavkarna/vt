/**
 * The ratchet (plan 0.4, ADR-0008 §4): what vt keeps only grows.
 *
 * - The laws in the `ratchet` block of `spec/laws.md` are the ones vt does not keep yet.
 *   Every other law has a test that keeps it (`keeps('<id>', ...)`), and that test runs in this
 *   same run, so a kept law with a failing test fails the run.
 * - A law on the list whose test already passes comes off it.
 * - A law kept on the base (`origin/main`, or `VT_RATCHET_BASE` for a stacked branch) never goes
 *   back on the list. A law new to the catalogue joins it, unkept, until its test passes: a flaw
 *   found while formalising is fixed with a new law, never by weakening an old one (ADR-0000).
 * - Each role serves exactly the built rows of `spec/verbs.md`, a `bisimilar` row has an
 *   answer in the recorded upstream transcript that vt is compared with, and a row that was
 *   `bisimilar` on the base stays so.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, test } from 'vitest';

import { ROLES } from '../src/ctl/protocol';
import { REGISTRIES } from '../src/verbs/common';
import { builtVerbs, lawIds, notYet, statedTally, tallyOf, verbRows } from './support/catalogue';
import { mergeBase, ratchetBase } from './support/ratchet-base';
import { sayWhySkipped, testRecorded } from './support/recording';
import type { Transcript } from './diff/transcript';

const HERE = fileURLToPath(new URL('.', import.meta.url));

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? testFiles(join(dir, e.name))
      : e.name.endsWith('.test.ts')
        ? [join(dir, e.name)]
        : [],
  );
}

/** The laws some test keeps: the ids named in `keeps('<id>', ...)` calls. */
const tested = new Set(
  testFiles(HERE).flatMap((f) =>
    [...readFileSync(f, 'utf8').matchAll(/\bkeeps\(\s*'([A-Z]\d{1,2})'/g)].map(
      (m) => m[1] as string,
    ),
  ),
);

const BASE = ratchetBase(process.env.VT_RATCHET_BASE, () => mergeBase(HERE));

/**
 * A spec file as the base has it, or `null` where git or the base is not at hand. A base from before
 * the specs left `docs/` (23 December 2026) has them at `apps/vt/docs/spec/`.
 */
function onMain(name: string): string | null {
  for (const dir of ['apps/vt/spec', 'apps/vt/docs/spec']) {
    try {
      return execFileSync('git', ['show', `${BASE}:${dir}/${name}`], {
        cwd: HERE,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      // not at this path in the base; try the next
    }
  }
  return null;
}

describe('ratchet: laws', () => {
  const all = lawIds();
  const pending = notYet();

  test('the catalogue has every law once, A1 to H5 and T1 to T9', () => {
    expect(all.length).toBe(new Set(all).size);
    expect(all).toContain('A1');
    expect(all).toContain('T9');
  });

  test('the not-yet list names laws of the catalogue, each once', () => {
    expect(pending.filter((id) => !all.includes(id))).toEqual([]);
    expect(pending.length).toBe(new Set(pending).size);
  });

  test('every law vt keeps has a test that keeps it', () => {
    expect(all.filter((id) => !pending.includes(id) && !tested.has(id))).toEqual([]);
  });

  test('a law whose test passes is off the not-yet list', () => {
    expect(pending.filter((id) => tested.has(id))).toEqual([]);
  });

  test('a law kept on the base never goes back on the list; a new law may join it', () => {
    const main = onMain('laws.md');
    // Without the base at hand, every law in today's catalogue counts as known and listed.
    const known = lawIds(main ?? undefined);
    const before = main && main.includes('```ratchet') ? notYet(main) : known;
    expect(pending.filter((id) => known.includes(id) && !before.includes(id))).toEqual([]);
  });
});

describe('ratchet: verbs', () => {
  const rows = verbRows();

  test('verbs.md lists every upstream verb once per role', () => {
    expect(rows.length).toBe(132);
    expect(new Set(rows.map((r) => `${r.role} ${r.verb}`)).size).toBe(rows.length);
  });

  test('the tally at the top of verbs.md counts its rows', () => {
    expect(Object.fromEntries(statedTally())).toEqual(Object.fromEntries(tallyOf(rows)));
  });

  test('each role serves exactly its built verbs', () => {
    for (const role of ROLES)
      expect(Object.keys(REGISTRIES[role]).sort()).toEqual(builtVerbs(role, rows));
  });

  sayWhySkipped('"a bisimilar verb has an answer in the recorded upstream transcript"');
  testRecorded('a bisimilar verb has an answer in the recorded upstream transcript', () => {
    const t = JSON.parse(
      readFileSync(join(HERE, 'upstream', 'read-verbs.json'), 'utf8'),
    ) as Transcript;
    const answered = new Set<string>();
    for (const run of [...t.runs, ...(t.fixed ?? [])])
      run.script.forEach((s, i) => {
        if (s.kind === 'call' && run.outcomes[i]?.exit === 0) answered.add(`${s.role} ${s.verb}`);
      });
    const missing = rows.filter(
      (r) => r.status === 'bisimilar' && !answered.has(`${r.role} ${r.verb}`),
    );
    expect(missing).toEqual([]);
  });

  test('a verb that was bisimilar on main stays bisimilar', () => {
    const main = onMain('verbs.md');
    const was = main ? verbRows(main).filter((r) => r.status === 'bisimilar') : [];
    const now = new Set(
      rows.filter((r) => r.status === 'bisimilar').map((r) => `${r.role} ${r.verb}`),
    );
    expect(was.filter((r) => !now.has(`${r.role} ${r.verb}`))).toEqual([]);
  });
});
