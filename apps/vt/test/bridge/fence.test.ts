/**
 * GotChoices code only in the bridge (vt AGENTS.md rule 4, ADR-0010 §3): a Quereus, Optimystic,
 * Sereus or FRET package is imported under `src/bridge/` and nowhere else in vt's sources, tests or
 * scripts. The tests that run the bridge's boxes through vt's suites import the boxes, never the
 * packages.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..');
const FOREIGN =
  /from\s+['"](@quereus\/|@optimystic\/|@serfab\/|p2p-fret)|import\(\s*['"](@quereus\/|@optimystic\/|@serfab\/|p2p-fret)/;

function* files(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'native') continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.(ts|mts|mjs|js)$/.test(name)) yield path;
  }
}

it('only src/bridge/ imports a GotChoices package', () => {
  const outside = ['src', 'test', 'scripts']
    .flatMap((d) => [...files(join(ROOT, d))])
    .map((p) => relative(ROOT, p))
    .filter((p) => !p.startsWith('src/bridge/') && p !== 'test/bridge/fence.test.ts')
    .filter((p) => FOREIGN.test(readFileSync(join(ROOT, p), 'utf8')));
  expect(outside).toEqual([]);
  const inside = [...files(join(ROOT, 'src', 'bridge'))].filter((p) =>
    FOREIGN.test(readFileSync(p, 'utf8')),
  );
  expect(inside.length).toBeGreaterThan(0);
});
