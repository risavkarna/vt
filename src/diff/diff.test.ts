import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { verbList } from '../cli/verbs';
import { Names, normalise } from './normalise';
import { ADDED_VERBS } from './register';
import { readVerbs } from './run';
import { Upstream } from './upstream';
import { verbReport } from './verbs';

const pinned = JSON.parse(
  readFileSync(new URL('../../docs/spec/upstream-verbs.json', import.meta.url), 'utf8'),
) as { commit: string; roles: Record<string, string[]> };
const deviations = readFileSync(new URL('../../docs/spec/deviations.md', import.meta.url), 'utf8');
const cosys = { officer: verbList('officer'), voter: verbList('voter'), tsa: verbList('tsa') };

describe('normalisation (ADR-0009)', () => {
  it('names random ids by first showing, keeps time order only, drops measurements', () => {
    const a = new Names();
    const id = 'ab'.repeat(32);
    const got = normalise(
      {
        id,
        again: id,
        peerId8: 'kwbsK8Ub',
        createdAt: 900,
        seenAt: 100,
        uptimeMs: 7,
        rssMb: 1,
        ms: 3,
        n: 2,
      },
      a,
    );
    expect(got).toEqual({
      id: '#1',
      again: '#1',
      peerId8: '#2',
      createdAt: 't1',
      seenAt: 't0',
      n: 2,
    });
    expect(normalise({ other: 'cd'.repeat(32), id }, a)).toEqual({ other: '#3', id: '#1' });
  });

  it('two sides with different random ids but the same shape normalise equal', () => {
    const u = normalise({ e: 'a'.repeat(64), xs: ['b'.repeat(64), 'a'.repeat(64)] }, new Names());
    const c = normalise({ e: 'c'.repeat(64), xs: ['d'.repeat(64), 'c'.repeat(64)] }, new Names());
    expect(u).toEqual(c);
  });
});

describe('verbs against upstream at the pinned commit', () => {
  const report = verbReport(pinned.roles, cosys);

  it('every verb C serves that upstream lacks is under a deviation row', () => {
    expect(report.flatMap((r) => r.unregistered)).toEqual([]);
  });

  it('every added verb names a row in deviations.md that mentions it', () => {
    for (const a of ADDED_VERBS) {
      const row = deviations.split('\n').find((l) => l.startsWith(`| ${a.row} |`));
      expect(row, a.row).toBeDefined();
      expect(row, `${a.row} names ${a.role} ${a.verb}`).toContain(`\`${a.role} ${a.verb}\``);
    }
  });

  it('upstream serves 132 verbs; the gap is the build backlog, and it only shrinks', () => {
    const total = Object.values(pinned.roles).reduce((n, vs) => n + vs.length, 0);
    expect(total).toBe(132);
    const served = report.reduce((n, r) => n + r.served.length, 0);
    // Raise this floor as verbs land. A verb that stops being served fails here (plan 0.4).
    expect(served).toBeGreaterThanOrEqual(15);
  });
});

describe('the upstream driver, against a stand-in with the same protocol', () => {
  it('starts each role, reads verbs and readback, and stops them', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'vt-diff-'));
    const fake = fileURLToPath(new URL('./fake-upstream.mjs', import.meta.url));
    const party = join(dir, 'diff-test');
    const got = await readVerbs(new Upstream(fake, join(dir, 'relay.env'), party, 'diff-test'));
    expect(got.upstream['voter']).toEqual(['cast', 'readback', 'register', 'stop']);
    expect(got.codes['voter']).toEqual([0, 0, 2, 0]);
    expect(got.readback['voter']).toEqual({ role: 'voter', label: 'voter-a', peerId8: '#1' });
    const voter = got.report.find((r) => r.role === 'voter');
    expect(voter?.served).toEqual(['cast', 'register']);
    expect(voter?.added).toEqual([{ verb: 'drafts', row: 'X5' }]);
    rmSync(dir, { recursive: true });
  }, 30_000);
});
