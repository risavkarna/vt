/**
 * ADR-44's first mapping: vt's officers as tuples. For every generated log of administrations and
 * officers, and every user, scope, authority and time, the tuple check and `managersOf` agree on
 * who holds the scope (a bisimulation of the two checks on one script).
 */
import { GLOSSARY, PenLog, conceptKey, forAll, gen, type Gen, type Rec } from '@cosys/meta';
import { describe, expect, it } from 'vitest';

import { ADMIN, OFFICER, authorityRegistry, key, sharedRegistry } from '../../src/concepts';
import { managersOf } from '../../src/election/setup';
import { holdsScope, officerTuples } from '../../src/governance/access';

const AUTHORITIES = ['a1', 'a2'];
const USERS = ['u0', 'u1', 'u2', 'u3'];
const SCOPES = ['mel', 'ceb', 'vrg'] as const;
const TIMES = [10, 20, 30, 40];

/** A log of administrations (one per authority and time, as vt's validation admits) and officers. */
const logs: Gen<PenLog> = (r) => {
  const records: Rec[] = [];
  for (const authority of AUTHORITIES)
    for (const at of TIMES) {
      if (r() < 0.5) continue;
      records.push({
        id: `admin/${authority}/${at}`,
        concept: key(ADMIN),
        author: 'founder',
        stamp: at - gen.int(0, 5)(r),
        entity: authority,
        refs: [],
        body: { authority, effectiveAt: at, thresholds: [{ policy: 'vrg', threshold: 2 }] },
      });
      for (const user of USERS) {
        if (r() < 0.5) continue;
        const scopes = SCOPES.filter(() => r() < 0.5);
        records.push({
          id: `officer/${authority}/${at}/${user}`,
          concept: key(OFFICER),
          author: 'founder',
          stamp: at + gen.int(0, 15)(r),
          entity: authority,
          refs: [],
          body: { authority, admin: at, user, scopes },
        });
      }
    }
  return PenLog.of(records);
};

describe('vt officers as tuples (ADR-44)', () => {
  it('the tuple check and managersOf agree on who holds each scope, at every time', () => {
    forAll(
      'officers bisimilar',
      (r) => ({
        log: logs(r),
        authority: gen.pick(AUTHORITIES)(r),
        user: gen.pick(USERS)(r),
        scope: gen.pick(SCOPES)(r),
        at: gen.int(0, 50)(r),
      }),
      ({ log, authority, user, scope, at }) =>
        holdsScope(officerTuples(log), user, authority, scope, at) ===
        (managersOf(log, authority, at, scope)?.officers.includes(user) ?? false),
      { seed: 44, runs: 1000 },
    );
  });
});

describe('the glossary names vt concepts', () => {
  it('every vt concept a term names is one of vt’s', () => {
    const keys = new Set(
      [sharedRegistry(), authorityRegistry()].flatMap((r) =>
        r.concepts().map((c) => conceptKey(c)),
      ),
    );
    const named = GLOSSARY.flatMap((t) => t.kinds.vt ?? []);
    expect(named.filter((k) => !keys.has(k))).toEqual([]);
  });
});
