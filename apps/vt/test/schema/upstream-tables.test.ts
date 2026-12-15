import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import {
  AUTHORITY_CONCEPTS,
  DEVICE_CONCEPTS,
  FINAL_VOTE,
  SHARED_CONCEPTS,
  VT_OWN,
  authorityRegistry,
  key,
  voteDraft,
  voterRegistry,
} from '../../src/concepts';
import { UPSTREAM_TABLES } from '../../src/schema/upstream-tables';

// Read only in this test: nothing in vt loads upstream's schema at run time (tda upstream/gotchoices/votetorrent/README.md).
const QSQL = fileURLToPath(
  new URL(
    '../../../../upstream/gotchoices/votetorrent/packages/vote-core/schema/votetorrent.qsql',
    import.meta.url,
  ),
);
// The registration section separated into its own file (2026-12-15): a verbatim slice of the
// pinned whole, read alongside it so a separation that drops or invents a table fails here.
const REGISTRATION_QSQL = fileURLToPath(
  new URL(
    '../../../../upstream/gotchoices/votetorrent/packages/vote-core/schema/registration.qsql',
    import.meta.url,
  ),
);

const DEVIATIONS = fileURLToPath(new URL('../../docs/spec/deviations.md', import.meta.url));

const EVERY = [
  ...SHARED_CONCEPTS,
  ...AUTHORITY_CONCEPTS,
  ...DEVICE_CONCEPTS,
  FINAL_VOTE,
  voteDraft({ witnessesNeeded: 1, witnesses: ['t1'] }),
];
const DECLARED = EVERY.map(key);

const tablesIn = (path: string): string[] =>
  [...readFileSync(path, 'utf8').matchAll(/^\ttable (\w+)/gm)].map((m) => m[1] as string);

const upstreamTables = (): string[] => [...new Set([...tablesIn(QSQL), ...tablesIn(REGISTRATION_QSQL)])];

describe("upstream's schema is fully accounted for (plan task 1.1)", () => {
  it('names every upstream table, and no table upstream does not have', () => {
    expect(Object.keys(UPSTREAM_TABLES).sort()).toEqual(upstreamTables().sort());
  });

  it('the separated registration schema adds no table the pinned whole does not have', () => {
    const separated = tablesIn(REGISTRATION_QSQL);
    const whole = new Set(tablesIn(QSQL));
    expect(separated.length).toBeGreaterThan(0);
    expect(new Set(separated).size).toBe(separated.length);
    for (const table of separated) expect(whole.has(table), table).toBe(true);
  });

  it('maps each table to concepts vt declares, or says why it has none', () => {
    for (const [table, t] of Object.entries(UPSTREAM_TABLES)) {
      if ('none' in t) {
        expect(t.none.length, table).toBeGreaterThanOrEqual(60);
        continue;
      }
      expect(t.concepts.length, table).toBeGreaterThan(0);
      for (const c of t.concepts) expect(DECLARED, `${table} → ${c}`).toContain(c);
    }
  });

  it('declares no concept that no table holds, unless a registered deviation brings it', () => {
    const held = new Set(
      Object.values(UPSTREAM_TABLES).flatMap((t) => ('none' in t ? [] : t.concepts)),
    );
    const rows = new Set(
      [...readFileSync(DEVIATIONS, 'utf8').matchAll(/^\| (X\d+) \|/gm)].map((m) => m[1]),
    );
    for (const c of DECLARED) {
      const own = VT_OWN[c.replace(/@\d+$/, '')];
      if (held.has(c))
        expect(own, `${c} is held by a table and also listed as vt's own`).toBeUndefined();
      else {
        expect(own, `${c} is held by no table`).toBeDefined();
        expect(rows, `${c}: deviation ${String(own)}`).toContain(own);
      }
    }
  });

  it('a table that upstream deletes from maps to retraction too, so the removal is a record', () => {
    // From the survey of vote-engine at a8b3835: each signed removal or revocation of a granted fact.
    const deleted = [
      'UserKey',
      'Association',
      'Keyholder',
      'ElectionRegistrant',
      'ElectionRegistrationField',
      'ElectionDisclosurePolicy',
      'ElectionAttestationPolicy',
      'AuthorityPeer',
      'PollingDevice',
      'RegistrationBridgeKey',
    ];
    for (const table of deleted) {
      const t = UPSTREAM_TABLES[table];
      expect(t && 'concepts' in t ? t.concepts : [], table).toContain('retraction@1');
    }
  });

  it('the registries are closed, and no concept is declared by two holders', () => {
    expect(() => authorityRegistry()).not.toThrow();
    expect(() => voterRegistry({ witnessesNeeded: 1, witnesses: ['t1'] })).not.toThrow();
    expect(new Set(DECLARED).size).toBe(DECLARED.length);
    const metatypes = new Set(EVERY.map((c) => c.metatype));
    expect([...metatypes].sort()).toEqual(['cryptographic', 'electoral', 'organisational']);
  });
});
